// The built-in runner: the Prompt Shield model on this gateway's own CPU, in a worker thread, with no other server.
//
// Nothing is bundled. The model's weights are CC BY-NC 4.0 (non-commercial), so the admin downloads them with a button
// that shows those terms (POST /api/admin/promptshield/download), or puts the files in ALX_SHIELD_DIR (an offline
// server). Files: config.json, tokenizer.json, model.safetensors (FP32, about 100 MB), under
// $ALX_DATA_DIR/models/prompt-shield by default.
//
// Like every other model outside a session, it loads on first use and unloads after a few idle minutes
// (ALX_SHIELD_IDLE_MS, default 10 minutes). The worker threads (ALX_SHIELD_THREADS) share one copy of the weights:
// about 100 MB plus a little per thread while loaded.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import type { Deps } from '../../app.ts';
import { UnigramTokenizer } from './tokenizer.ts';
import { tokenWindows } from './windows.ts';

export const SHIELD_REPO_DEFAULT = 'muse-models/Muse-Prompt-Shield-1.5-25M';
export const SHIELD_LICENSE = { name: 'CC BY-NC 4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/', card: `https://huggingface.co/${SHIELD_REPO_DEFAULT}` };
export const SHIELD_FILES = ['config.json', 'tokenizer.json', 'model.safetensors'] as const;
const MAX_BYTES = 600 * 1024 * 1024;

export const shieldRepo = (d: Deps) => String(d.env.ALX_SHIELD_REPO || SHIELD_REPO_DEFAULT).trim();
export const shieldDir = (d: Deps): string | null => d.env?.ALX_SHIELD_DIR || (d.dataDir ? path.join(d.dataDir, 'models', 'prompt-shield') : null);
export const filesPresent = (d: Deps) => { const dir = shieldDir(d); return !!dir && SHIELD_FILES.every((f) => fs.existsSync(path.join(dir, f))); };

interface Pending { resolve: (v: Record<string, number>[]) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
interface Slot { w: Worker; busy: number }

/** Worker threads: ALX_SHIELD_THREADS, default one less than the cores (at most 4). Each takes a share of the windows. */
export const threadsFor = (env: Record<string, string | undefined>) => {
  const n = Number(env.ALX_SHIELD_THREADS);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 16) : Math.max(1, Math.min(4, os.availableParallelism() - 1));
};

class BuiltIn {
  private slots: Slot[] = [];
  private ready: Promise<void> | null = null;
  private tok: UnigramTokenizer | null = null;
  private maxTokens = 512;
  private pending = new Map<number, Pending>();
  private next = 1;
  private idle: NodeJS.Timeout | null = null;
  loadMs: number | null = null;
  lastError: string | null = null;
  labels: string[] = [];
  threads = 0;
  download: { state: 'idle' | 'downloading' | 'done' | 'failed'; file?: string; bytes?: number; error?: string; at?: string } = { state: 'idle' };

  get loaded() { return this.loadMs !== null && this.slots.length > 0; }

  private start(d: Deps, dir: string): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const t0 = performance.now();
      const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
      this.tok = new UnigramTokenizer(JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8')));
      this.maxTokens = Number(config.max_position_embeddings) || 512;
      // One copy of the weights for every thread.
      const file = fs.readFileSync(path.join(dir, 'model.safetensors'));
      const weights = new SharedArrayBuffer(file.byteLength);
      new Uint8Array(weights).set(file);
      const n = threadsFor(d.env);
      const started = Array.from({ length: n }, () => new Promise<Slot>((resolve, reject) => {
        const w = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { config, weights } });
        w.unref();
        const slot: Slot = { w, busy: 0 };
        const first = (m: any) => {
          w.off('message', first);
          if (m?.ready) { this.labels = m.labels; w.on('message', (x) => this.answer(slot, x)); resolve(slot); } else reject(new Error(m?.error ?? 'The Prompt Shield worker did not start'));
        };
        w.on('message', first);
        w.on('error', (e) => { this.lastError = e.message; reject(e); this.failAll(e); this.stop(); });
        w.on('exit', () => { if (this.slots.includes(slot)) { this.failAll(new Error('A Prompt Shield worker stopped')); this.stop(); } });
      }));
      try { this.slots = await Promise.all(started); } catch (e) { this.lastError = (e as Error).message; this.stop(); for (const p of started) void p.then((s) => s.w.terminate(), () => {}); throw e; }
      this.threads = n;
      this.loadMs = Math.round(performance.now() - t0);
      this.lastError = null;
    })();
    return this.ready;
  }

  private answer(slot: Slot, m: { id: number; probs?: Record<string, number>[]; error?: string }) {
    slot.busy = Math.max(0, slot.busy - 1);
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(m.error)); else p.resolve(m.probs ?? []);
  }

  private failAll(e: Error) { for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(e); this.pending.delete(id); } }

  stop() {
    const slots = this.slots;
    this.slots = []; this.ready = null; this.loadMs = null; this.threads = 0;
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    for (const s of slots) void s.w.terminate();
  }

  private send(windows: number[][], timeoutMs: number): Promise<Record<string, number>[]> {
    const slot = this.slots.reduce((a, b) => (b.busy < a.busy ? b : a));
    slot.busy++;
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('The Prompt Shield took too long')); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      slot.w.postMessage({ id, windows });
    });
  }

  /**
   * Scores per text: one label → probability map per window. Windows of 510 tokens; `overlap` tokens shared with the
   * next (default half a window). At most `maxWindows` a text: the first and last always, evenly spread ones between.
   */
  async score(d: Deps, texts: string[], o: { timeoutMs?: number; maxWindows?: number; overlap?: number } = {}): Promise<Record<string, number>[][]> {
    const dir = shieldDir(d);
    if (!dir || !filesPresent(d)) throw new Error('The Prompt Shield model is not downloaded (Admin → Models → Prompt Shield)');
    await this.start(d, dir);
    if (this.idle) clearTimeout(this.idle);
    const tok = this.tok!;
    const size = Math.max(16, this.maxTokens - 2);
    const step = Math.max(1, size - Math.min(size - 1, o.overlap ?? Math.floor(size / 2)));
    const perText = texts.map((t) => {
      let wins = tokenWindows(tok.encode(t), size, step);
      if (o.maxWindows && wins.length > o.maxWindows) { const k = o.maxWindows, n = wins.length; wins = Array.from({ length: k }, (_, i) => wins[Math.round((i * (n - 1)) / Math.max(1, k - 1))]); }
      return wins.map((w) => [tok.bos, ...w, tok.eos]);
    });
    // Every window of every text, spread over the threads; short texts go together.
    const flat = perText.flat();
    const groups: number[][][] = Array.from({ length: Math.min(this.slots.length, flat.length) }, () => []);
    flat.forEach((w, i) => groups[i % groups.length].push(w));
    const answers = await Promise.all(groups.map((g) => this.send(g, o.timeoutMs ?? 60_000)));
    const back: Record<string, number>[] = new Array(flat.length);
    answers.forEach((a, gi) => a.forEach((p, k) => { back[k * groups.length + gi] = p; }));
    const out: Record<string, number>[][] = [];
    let at = 0;
    for (const t of perText) { out.push(back.slice(at, at + t.length)); at += t.length; }
    const idleMs = Number(d.env.ALX_SHIELD_IDLE_MS ?? 600_000);
    if (Number.isFinite(idleMs) && idleMs > 0) { this.idle = setTimeout(() => { if (!this.pending.size) this.stop(); }, idleMs); this.idle.unref(); }
    return out;
  }

  /** Fetches the three files from Hugging Face (once; again only when asked). */
  async fetchFiles(d: Deps): Promise<void> {
    const dir = shieldDir(d);
    if (!dir) throw new Error('This server has no data folder to keep the model in (set ALX_DATA_DIR or ALX_SHIELD_DIR)');
    if (this.download.state === 'downloading') return;
    this.download = { state: 'downloading', at: new Date().toISOString() };
    try {
      fs.mkdirSync(dir, { recursive: true });
      const repo = shieldRepo(d);
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`ALX_SHIELD_REPO "${repo}" is not a Hugging Face repo name`);
      for (const f of SHIELD_FILES) {
        this.download = { ...this.download, file: f, bytes: 0 };
        const r = await d.fetch(`https://huggingface.co/${repo}/resolve/main/${f}`, { redirect: 'follow' } as RequestInit);
        if (!r.ok || !r.body) throw new Error(`${f}: HTTP ${r.status}`);
        const tmp = path.join(dir, `${f}.part`);
        const out = fs.createWriteStream(tmp);
        let n = 0;
        try {
          for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) {
            n += chunk.length;
            if (n > MAX_BYTES) throw new Error(`${f} is larger than ${MAX_BYTES >> 20} MB`);
            if (!out.write(chunk)) await new Promise<void>((res) => out.once('drain', () => res()));
            this.download.bytes = n;
          }
        } finally { await new Promise<void>((res) => out.end(() => res())); }
        fs.renameSync(tmp, path.join(dir, f));
      }
      fs.writeFileSync(path.join(dir, 'SOURCE.txt'), `${repo}\nLicence: ${SHIELD_LICENSE.name} (${SHIELD_LICENSE.url})\nDownloaded ${new Date().toISOString()}\n`);
      this.stop(); // the next scan loads the new files
      this.download = { state: 'done', at: new Date().toISOString() };
    } catch (e) {
      this.download = { state: 'failed', error: (e as Error).message, at: new Date().toISOString() };
      throw e;
    }
  }
}

export const builtIn = new BuiltIn();
