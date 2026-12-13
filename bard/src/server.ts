// Bard: Alexandria's music listener. A small HTTP service that runs a CLAP model (audio + text in one space) on CPU
// and answers with vectors. Alexandria cuts the clips (ffmpeg) and keeps the vectors; Bard only listens.
//
//   GET  /health                       { ok, model, loaded, models }
//   POST /clap/audio?model=&clips=N    body: raw little-endian float32 PCM, mono, 48 kHz (N clips of equal length, end
//                                      to end); answers { model, dims, embeddings: number[][], ms }
//   POST /clap/text                    { texts: string[], model? } -> { model, dims, embeddings: number[][], ms }
//
// It runs in its own container (glibc: onnxruntime-node does not load on Alpine) so the main image stays small.
// Settings: BARD_PORT (8095), BARD_MODEL (Xenova/larger_clap_music_and_speech), BARD_IDLE_MS (600000: unload after
// 10 idle minutes, 0 = never), BARD_API_KEY (optional bearer key), BARD_CACHE_DIR (where models are downloaded).
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { MODELS, resolveModel, splitClips, SAMPLE_RATE, MAX_CLIP_SECONDS, MAX_CLIPS } from './models.ts';

const PORT = Number(process.env.BARD_PORT ?? 8095);
const DEFAULT_MODEL = resolveModel(process.env.BARD_MODEL) ?? MODELS['music-speech'];
const IDLE_MS = Math.max(0, Number(process.env.BARD_IDLE_MS ?? 600_000) || 0);
const KEY = process.env.BARD_API_KEY ?? '';
const MAX_BODY = MAX_CLIPS * MAX_CLIP_SECONDS * SAMPLE_RATE * 4 + 1024;

type TF = typeof import('@huggingface/transformers');
interface Loaded { id: string; processor: any; audio: any; tokenizer: any; text: any; lastUsed: number }

let tf: TF | null = null;
const loaded = new Map<string, Promise<Loaded>>();

async function lib(): Promise<TF> {
  if (!tf) {
    tf = await import('@huggingface/transformers');
    if (process.env.BARD_CACHE_DIR) tf.env.cacheDir = process.env.BARD_CACHE_DIR;
  }
  return tf;
}

function load(id: string): Promise<Loaded> {
  let p = loaded.get(id);
  if (!p) {
    p = (async () => {
      const t = await lib();
      const [processor, audio, tokenizer, text] = await Promise.all([
        t.AutoProcessor.from_pretrained(id),
        t.ClapAudioModelWithProjection.from_pretrained(id, { device: 'cpu', dtype: 'fp32' }),
        t.AutoTokenizer.from_pretrained(id),
        t.ClapTextModelWithProjection.from_pretrained(id, { device: 'cpu', dtype: 'fp32' }),
      ]);
      return { id, processor, audio, tokenizer, text, lastUsed: Date.now() };
    })();
    loaded.set(id, p);
    p.catch(() => { if (loaded.get(id) === p) loaded.delete(id); });
  }
  return p;
}

async function unload(id: string) {
  const p = loaded.get(id);
  if (!p) return;
  loaded.delete(id);
  try { const m = await p; await Promise.allSettled([m.audio.dispose?.(), m.text.dispose?.()]); } catch { /* it never loaded */ }
}

// One model call at a time: CLAP already uses every core, and two at once only make both slower.
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => { const r = queue.then(fn, fn); queue = r.catch(() => undefined); return r; };

const rows = (t: any): number[][] => { const [n, dims] = t.dims as number[]; const out: number[][] = []; for (let i = 0; i < n; i++) out.push(Array.from(t.data.subarray(i * dims, (i + 1) * dims) as Float32Array)); return out; };

async function embedAudio(id: string, clips: Float32Array[]) {
  return serial(async () => {
    const m = await load(id);
    m.lastUsed = Date.now();
    const out: number[][] = [];
    for (const c of clips) {
      const inputs = await m.processor(c);
      const { audio_embeds } = await m.audio(inputs);
      out.push(...rows(audio_embeds));
    }
    m.lastUsed = Date.now();
    return out;
  });
}

async function embedText(id: string, texts: string[]) {
  return serial(async () => {
    const m = await load(id);
    m.lastUsed = Date.now();
    const inputs = m.tokenizer(texts, { padding: true, truncation: true });
    const { text_embeds } = await m.text(inputs);
    m.lastUsed = Date.now();
    return rows(text_embeds);
  });
}

class Bad extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

function readBody(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(new Bad(413, `The body is over ${max} bytes`)); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

const authorized = (req: http.IncomingMessage) => {
  if (!KEY) return true;
  const got = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(KEY);
  return got.length === want.length && timingSafeEqual(got, want);
};

const send = (res: http.ServerResponse, status: number, body: unknown) => {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
};

const pickModel = (asked: unknown): string => {
  if (asked === undefined || asked === null || asked === '' || asked === 'default') return DEFAULT_MODEL;
  const id = resolveModel(String(asked));
  if (!id) throw new Bad(400, `Unknown model "${String(asked).slice(0, 80)}". Known: ${Object.keys(MODELS).join(', ')}`);
  return id;
};

export const server = http.createServer(async (req, res) => {
  const t0 = performance.now();
  try {
    const url = new URL(req.url ?? '/', 'http://bard');
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, model: DEFAULT_MODEL, loaded: [...loaded.keys()], models: MODELS, sampleRate: SAMPLE_RATE, maxClipSeconds: MAX_CLIP_SECONDS });
    }
    if (!authorized(req)) throw new Bad(401, 'Wrong or missing API key');
    if (req.method === 'POST' && url.pathname === '/clap/audio') {
      const id = pickModel(url.searchParams.get('model'));
      const body = await readBody(req, MAX_BODY);
      const clips = splitClips(body, Number(url.searchParams.get('clips') ?? 1));
      const embeddings = await embedAudio(id, clips);
      return send(res, 200, { model: id, dims: embeddings[0]?.length ?? 0, embeddings, ms: Math.round(performance.now() - t0) });
    }
    if (req.method === 'POST' && url.pathname === '/clap/text') {
      const body = await readBody(req, 1_000_000);
      let j: any;
      try { j = JSON.parse(body.toString('utf8')); } catch { throw new Bad(400, 'The body must be JSON'); }
      const texts = j?.texts;
      if (!Array.isArray(texts) || !texts.length || texts.length > 512 || texts.some((t: unknown) => typeof t !== 'string' || !t.trim() || t.length > 500)) throw new Bad(400, 'texts must be 1 to 512 strings of 1 to 500 characters');
      const id = pickModel(j.model);
      const embeddings = await embedText(id, texts);
      return send(res, 200, { model: id, dims: embeddings[0]?.length ?? 0, embeddings, ms: Math.round(performance.now() - t0) });
    }
    throw new Bad(404, 'Not found');
  } catch (e: any) {
    const status = typeof e?.status === 'number' ? e.status : 500;
    if (status === 500) console.error('[bard]', e);
    if (!res.headersSent) send(res, status, { error: String(e?.message ?? e).slice(0, 300) });
  }
});

// Idle models are unloaded so Bard holds no memory between tagging runs.
const sweeper = IDLE_MS ? setInterval(async () => {
  for (const [id, p] of loaded) {
    try { const m = await p; if (Date.now() - m.lastUsed > IDLE_MS) { await unload(id); console.log(`[bard] unloaded ${id} after ${Math.round(IDLE_MS / 1000)} idle seconds`); } } catch { /* failed load: already dropped */ }
  }
}, Math.min(IDLE_MS, 60_000)) : null;
sweeper?.unref();

export const listen = (port = PORT) => server.listen(port, () => console.log(`[bard] listening on :${port}, default model ${DEFAULT_MODEL}`));
