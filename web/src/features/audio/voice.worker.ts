// Voice prints on this device, for telling voices apart on the table mic (librarian features/audio/voices.ts). The
// model (WeSpeaker ResNet34, about 26 MB) comes from the librarian like the speech model, and only when that is on.
//
// Messages in:  { type: 'load', lib, models, model }   { type: 'prints', id, audio: Float32Array (16 kHz) }
// Messages out: { type: 'ready', ms }  { type: 'error', message }  { type: 'prints', id, prints: { t, e }[], ms }
//               (t: seconds into the audio, e: the print as 256 signed bytes, base64)

interface Ctx { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null; location: Location }
const ctx = self as unknown as Ctx;
const RATE = 16000;
/** One print per this many seconds of speech: long enough to tell voices apart, short enough to follow a turn. */
const WIN = 1.5;
let model: any = null;
let proc: any = null;
let turn: Promise<unknown> = Promise.resolve();
const norm = (r: RequestInfo | URL) => String(typeof r === 'string' || r instanceof URL ? r : r.url).replace(/\/api\/stt\/[^/]+\/models\//, '/api/stt/_/models/');

async function load(m: { lib: string; models: string; model: string }) {
  const origin = ctx.location.origin;
  const T: any = await import(/* @vite-ignore */ new URL(`${m.lib}transformers.min.js`, origin).href);
  T.env.allowLocalModels = false;
  T.env.allowRemoteModels = true;
  T.env.remoteHost = new URL(m.models, origin).href;
  T.env.remotePathTemplate = '{model}/resolve/{revision}/';
  T.env.backends.onnx.wasm = { ...(T.env.backends.onnx.wasm ?? {}), wasmPaths: new URL(m.lib, origin).href, proxy: false };
  const store = typeof caches !== 'undefined' ? await caches.open('alx-stt-models').catch(() => null) : null;
  T.env.useBrowserCache = false;
  if (store) {
    T.env.useCustomCache = true;
    T.env.customCache = { match: (r: RequestInfo) => store.match(norm(r)), put: (r: RequestInfo, res: Response) => store.put(norm(r), res) };
  }
  [model, proc] = await Promise.all([T.AutoModel.from_pretrained(m.model, { device: 'wasm', dtype: 'fp32' }), T.AutoProcessor.from_pretrained(m.model)]);
}

/** Windows of WIN seconds that are mostly speech (20 ms frames well over the quiet parts). */
export function voicedWindows(audio: Float32Array): number[] {
  const frame = RATE * 0.02;
  const n = Math.floor(audio.length / frame);
  const rms: number[] = [];
  for (let i = 0; i < n; i++) { let s = 0; for (let k = i * frame; k < (i + 1) * frame; k++) s += audio[k] * audio[k]; rms.push(Math.sqrt(s / frame)); }
  const sorted = [...rms].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? 0;
  const floor = sorted[Math.floor(sorted.length * 0.2)] ?? 0;
  const on = Math.max(0.008, floor * 3, loud * 0.2);
  const per = Math.round(WIN / 0.02);
  const out: number[] = [];
  for (let a = 0; a + per <= n; ) {
    let v = 0;
    for (let i = a; i < a + per; i++) if (rms[i] >= on) v++;
    if (v >= per * 0.5) { out.push(a * frame); a += per; } else a += Math.round(per / 3);
  }
  return out;
}

async function prints(audio: Float32Array): Promise<{ t: number; e: string }[]> {
  const out: { t: number; e: string }[] = [];
  for (const s of voicedWindows(audio)) {
    const inp = await proc(audio.subarray(s, s + WIN * RATE));
    const res = await model(inp);
    const v: Float32Array = (Object.values(res)[0] as any).data;
    let peak = 1e-9;
    for (const x of v) peak = Math.max(peak, Math.abs(x));
    let bin = '';
    for (const x of v) bin += String.fromCharCode(Math.round((x / peak) * 127) & 0xff);
    out.push({ t: Math.round((s / RATE) * 1000) / 1000, e: btoa(bin) });
  }
  return out;
}

ctx.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m?.type === 'load') {
    const t0 = performance.now();
    try { await load(m); ctx.postMessage({ type: 'ready', ms: Math.round(performance.now() - t0) }); } catch (err: any) { model = null; ctx.postMessage({ type: 'error', message: String(err?.message ?? err).slice(0, 200) }); }
    return;
  }
  if (m?.type === 'prints') {
    const t0 = performance.now();
    const job = turn.then(async () => {
      try { ctx.postMessage({ type: 'prints', id: m.id, prints: model ? await prints(m.audio) : [], ms: Math.round(performance.now() - t0) }); } catch { ctx.postMessage({ type: 'prints', id: m.id, prints: [], ms: 0 }); }
    });
    turn = job.catch(() => null);
  }
};
