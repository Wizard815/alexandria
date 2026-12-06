// Speech to text on this device (the world's speechToText is 'device' or 'auto'). The recording engine hands every
// chunk it uploads to `deviceStt.take()`: when this device can keep up, the chunk is uploaded with `wait=1` and its
// text follows; otherwise (no model, a failure, or more than a few chunks behind) the server is told to do it, so the
// transcript never has a gap. Nothing here loads until a session actually records with on-device speech to text.
//
// Which engine: WebGPU when the browser has a usable GPU (Whisper base; tiny on phones), else WebAssembly on the CPU
// (Moonshine tiny: its work grows with the length of the speech, where Whisper always encodes a padded 30 s window, so
// on a processor it runs several times faster for the same words). The world's mode says what the GM allows ('auto'
// uses a device only with WebGPU); each person picks, for their own device, the graphics card, the processor, the
// server, or automatic (SttChoice). A device only ever transcribes its own mic.
import { useSyncExternalStore } from 'react';
import { voicePrints, type VoicePrint } from './voice.ts';

export type SttMode = 'server' | 'device' | 'auto';
export type SttState = 'off' | 'unsupported' | 'loading' | 'ready' | 'running' | 'behind' | 'error';
export interface SttView {
  mode: SttMode;
  /** off: the server transcribes (by mode, or this device opted out); unsupported: cannot here; loading, ready, running, behind, error. */
  state: SttState;
  backend: '' | 'webgpu' | 'wasm' | 'native';
  model: string;
  /** Download progress of the model, 0..1, while loading. */
  progress: number | null;
  /** Processing time over audio time, averaged over recent chunks (0.2 = five times faster than real time). */
  rtf: number | null;
  /** Chunks waiting for this device. */
  backlog: number;
  /** Chunks this device transcribed, and chunks it handed to the server, this session. */
  done: number;
  handed: number;
  note: string;
  /** Live words: what this device's mic is saying right now, before its transcript line arrives (null: none). */
  live: { text: string; done: boolean; at: number } | null;
}

const CHOICE = 'alx.audio.sttLocal';
const LIVE_WORDS = 'alx.audio.liveWords';
/** How long the last live words stay up after a pause, unless the line itself comes in first. */
export const LIVE_HOLD_MS = 9000;
/** This device's own choice: automatic (the GM's mode decides), the graphics card, the processor, or the server. */
export type SttChoice = 'auto' | 'gpu' | 'cpu' | 'off';
export const STT_CHOICE_LABELS: Record<SttChoice, string> = { auto: 'Automatic', gpu: 'My graphics card', cpu: 'My processor', off: 'Let the server do it' };
/** The models by engine. Moonshine gives no word times: the worker cuts its audio at pauses instead (see stt.worker.ts). */
export const DEVICE_MODELS = {
  gpu: { id: 'onnx-community/whisper-base_timestamped', small: 'onnx-community/whisper-tiny_timestamped', words: true },
  cpu: { id: 'onnx-community/moonshine-tiny-ONNX', small: 'onnx-community/moonshine-tiny-ONNX', words: false },
} as const;
/** Which engine a device uses for a world mode, its own choice and what it has: null means the server does its mic. */
export function pickEngine(mode: SttMode, choice: SttChoice, cap: { webgpu: boolean; wasm: boolean; native?: NativeInfo | null }): { backend: 'webgpu' | 'wasm' | 'native' } | { none: string } {
  // Inside the desktop app its own engine (whisper.cpp on all the processor's cores, or the graphics card) beats the
  // browser's on both counts, so it takes every choice it can serve.
  const n = cap.native?.available ? cap.native : null;
  if (n && choice !== 'off' && (choice !== 'gpu' || n.gpu || !cap.webgpu)) return { backend: 'native' };
  if (mode === 'server') return { none: '' };
  if (choice === 'off') return { none: 'This device is set to let the server transcribe' };
  if (choice === 'gpu') return cap.webgpu ? { backend: 'webgpu' } : { none: 'No graphics card the browser can use, so the server transcribes this mic' };
  if (choice === 'cpu') return cap.wasm ? { backend: 'wasm' } : { none: 'This browser cannot run a speech model' };
  if (cap.webgpu) return { backend: 'webgpu' };
  if (mode === 'device' && cap.wasm) return { backend: 'wasm' };
  return { none: mode === 'auto' ? 'No usable GPU here, so the server transcribes this mic (pick My processor to do it here)' : 'This browser cannot run a speech model' };
}
const BEHIND = 3;
const safe = <T,>(f: () => T, fallback: T): T => { try { return f(); } catch { return fallback; } };

/** Whether this browser could run a speech model, and how. Cheap: asks for a GPU adapter, loads nothing. */
export async function sttCapability(): Promise<{ webgpu: boolean; f16: boolean; wasm: boolean; mobile: boolean; workers: boolean }> {
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  let webgpu = false; let f16 = false;
  try {
    const gpu = (navigator as any).gpu;
    const a = gpu ? await gpu.requestAdapter() : null;
    if (a && !a.isFallbackAdapter && !a.info?.isFallbackAdapter) { webgpu = true; f16 = !!a.features?.has?.('shader-f16'); }
  } catch { /* no GPU */ }
  return { webgpu, f16, wasm: typeof WebAssembly === 'object', mobile, workers: typeof Worker === 'function' };
}

interface Job { id: number; blob: Blob; durMs: number; resolve: (r: Result) => void }
type Result = { ok: true; words?: { word: string; start: number; end: number }[]; segments?: { text: string; start: number; end: number }[]; ms: number; voices?: VoicePrint[] } | { ok: false; error: string };

class DeviceStt {
  view: SttView = { mode: 'server', state: 'off', backend: '', model: '', progress: null, rtf: null, backlog: 0, done: 0, handed: 0, note: '', live: null };
  private liveOwner: string | null = null;
  private liveClear: ReturnType<typeof setTimeout> | undefined;
  private subs = new Set<() => void>();
  private worker: Worker | null = null;
  private ready: Promise<boolean> | null = null;
  private queue: Job[] = [];
  private running = false;
  private nextId = 1;
  private waiting = new Map<number, (r: Result) => void>();
  private rtfs: number[] = [];
  private behind = false;

  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  getView = () => this.view;
  private set(p: Partial<SttView>) { this.view = { ...this.view, ...p }; for (const f of this.subs) f(); }

  /** This device's own choice (players can keep their phone's battery). 'on' (from before the choice had four values) is automatic. */
  get choice(): SttChoice { return safe(() => { const v = localStorage.getItem(CHOICE); return v === 'gpu' || v === 'cpu' || v === 'off' ? v : 'auto'; }, 'auto'); }
  /** Change it: a session that is recording switches now (frees or loads the model). */
  async setChoice(v: SttChoice) {
    safe(() => localStorage.setItem(CHOICE, v), undefined);
    const mode = this.view.mode;
    const live = this.lastAssets !== undefined && mode !== 'server';
    const assets = this.lastAssets ?? null;
    this.halt(v === 'off' ? 'This device is set to let the server transcribe' : '', 'off');
    if (live) await this.start(mode, assets);
  }
  private lastAssets: { lib: string; models: string } | null | undefined = undefined;
  /** Kept for older callers: anything but 'off'. */
  get allowed() { return this.choice !== 'off'; }
  setAllowed(v: boolean) { void this.setChoice(v ? 'auto' : 'off'); }

  /** Live words on (this device's own setting, on unless turned off). */
  get liveWords(): boolean { return safe(() => localStorage.getItem(LIVE_WORDS) !== '0', true); }
  setLiveWords(v: boolean) {
    safe(() => localStorage.setItem(LIVE_WORDS, v ? '1' : '0'), undefined);
    if (!v) { this.worker?.postMessage({ type: 'live-reset' }); this.setLive(null); }
    for (const f of this.subs) f();
  }
  /**
   * One mic on this device feeds live words (the first to ask, until it lets go). `audio` is 16 kHz mono, about
   * 100 ms at a time, and only while that mic is being transcribed (not muted, and the key held for hold-to-talk).
   */
  feedLive(owner: string, audio: Float32Array) {
    if (this.liveOwner && this.liveOwner !== owner) return;
    if (!this.worker || !this.liveWords || !this.active) return;
    this.liveOwner = owner;
    this.worker.postMessage({ type: 'live', audio }, [audio.buffer]);
  }
  /** That mic stopped or went quiet on purpose (muted, key let go): drop what was half heard. */
  releaseLive(owner: string) {
    if (this.liveOwner !== owner) return;
    this.liveOwner = null;
    this.worker?.postMessage({ type: 'live-reset' });
    if (this.view.live && !this.view.live.done) this.setLive(null);
  }
  /** A transcript line from this device's own speaker arrived: the live words it stood for can go. */
  lineArrived() { if (this.view.live?.done) this.setLive(null); }
  private onLive(text: string, done: boolean) {
    clearTimeout(this.liveClear);
    if (!text && done) { this.setLive(null); return; }
    this.setLive({ text, done, at: Date.now() });
    if (done) this.liveClear = setTimeout(() => { if (this.view.live?.done) this.setLive(null); }, LIVE_HOLD_MS);
  }
  /**
   * Live words also go to this browser's other windows of the app (the desktop app's see-through overlay is its own
   * window, and only the main window records), never off this device.
   */
  private bc: BroadcastChannel | null = (() => {
    if (typeof BroadcastChannel !== 'function') return null;
    const c = new BroadcastChannel('alx-live-words');
    c.onmessage = (e) => { if (!this.worker) this.set({ live: e.data ?? null }); };
    return c;
  })();
  private setLive(live: SttView['live']) { this.set({ live }); try { this.bc?.postMessage(live); } catch { /* closed */ } }

  /** Is this device transcribing right now (a chunk taken now would wait for this device's text)? */
  get active() { return (this.view.state === 'ready' || this.view.state === 'running') && !this.behind; }

  /**
   * A session is recording with this world mode. Loads the model when this device should transcribe (and can).
   * `assets` is what /audio/stt/assets returned (null: the server does not serve the model files).
   */
  async start(mode: SttMode, assets: { lib: string; models: string } | null) {
    this.set({ mode, done: 0, handed: 0, backlog: 0, note: '' });
    this.behind = false;
    this.lastAssets = assets;
    if (mode === 'server') return this.halt('', 'off');
    if (this.choice === 'off') return this.halt('This device is set to let the server transcribe', 'off');
    if (this.ready) { await this.ready; return; }
    const [cap, native] = await Promise.all([sttCapability(), nativeInfo()]);
    if (!assets) return this.halt('This server does not serve speech models', 'unsupported');
    if (!cap.workers && !native) return this.halt('This browser cannot run a speech model', 'unsupported');
    const picked = pickEngine(mode, this.choice, { ...cap, native });
    if ('none' in picked) return this.halt(picked.none, 'unsupported');
    const backend = picked.backend;
    if (backend === 'native') return this.startNative(assets, native!);
    const kind = DEVICE_MODELS[backend === 'webgpu' ? 'gpu' : 'cpu'];
    const model = cap.mobile ? kind.small : kind.id;
    const name = model.replace(/^onnx-community\//, '').replace(/(_timestamped|-ONNX)$/, '');
    const dtype = backend === 'wasm' ? 'q8' : cap.f16 ? { encoder_model: 'fp16', decoder_model_merged: 'q4f16' } : { encoder_model: 'fp32', decoder_model_merged: 'q4' };
    this.set({ state: 'loading', backend, model: name, progress: 0, note: '' });
    this.ready = new Promise<boolean>((resolve) => {
      try {
        const w = new Worker(new URL('./stt.worker.ts', import.meta.url), { type: 'module' });
        this.worker = w;
        w.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'progress') this.set({ progress: Math.max(0, Math.min(1, m.pct)) });
          else if (m.type === 'ready') { this.set({ state: 'ready', progress: null }); resolve(true); }
          else if (m.type === 'error') { this.fail(`The speech model did not load: ${m.message}`); resolve(false); }
          else if (m.type === 'live') this.onLive(String(m.text ?? ''), !!m.done);
          else if (m.type === 'result') { const f = this.waiting.get(m.id); this.waiting.delete(m.id); f?.(m.ok ? { ok: true, words: m.words, segments: m.segments, ms: m.ms } : { ok: false, error: m.error ?? 'failed' }); }
        };
        w.onerror = (e) => { e.preventDefault?.(); this.fail('The speech model stopped working'); resolve(false); };
        w.postMessage({ type: 'load', lib: assets.lib, models: assets.models, model, device: backend, dtype, words: kind.words });
      } catch (err: any) { this.fail(String(err?.message ?? err)); resolve(false); }
    });
    await this.ready;
  }

  /** The desktop app's engine: it downloads the model from this server once, then keeps it in the app's data folder. */
  private native = false;
  private async startNative(assets: { models: string }, info: NativeInfo) {
    const inv = tauriInvoke()!;
    this.native = true;
    this.set({ state: 'loading', backend: 'native', model: info.model ? nativeName(info.model) : 'whisper.cpp', progress: 0, note: '' });
    this.ready = (async () => {
      const poll = setInterval(() => { void nativeInfo().then((i) => { if (i && this.view.state === 'loading' && i.progress !== null) this.set({ progress: Math.max(0, Math.min(1, i.progress)) }); }); }, 500);
      try {
        const i: NativeInfo = await inv('native_stt_load', { models: assets.models, file: '' });
        if (!this.native) return false;
        this.set({ state: 'ready', progress: null, model: i.model ? nativeName(i.model) : 'whisper.cpp' });
        return true;
      } catch (err: any) {
        if (this.native) this.fail(`The app's speech model did not load: ${String(err?.message ?? err)}`);
        return false;
      } finally { clearInterval(poll); }
    })();
    await this.ready;
  }
  private get engineOn() { return !!this.worker || (this.native && this.view.state !== 'error' && this.view.state !== 'off'); }
  /** One chunk through the app's engine. Samples go as raw bytes (a JSON array of floats would be ten times bigger). */
  private async runNative(audio: Float32Array): Promise<Result> {
    const inv = tauriInvoke();
    if (!inv) return { ok: false, error: 'The app went away' };
    try {
      const r = await inv('native_stt_run', new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength), { headers: this.hint ? { 'x-prompt': this.hint } : {} });
      return { ok: true, words: (r.words ?? []).map((w: any) => ({ word: String(w.word), start: Number(w.start), end: Number(w.end) })), ms: Number(r.ms) || 0 };
    } catch (err: any) { return { ok: false, error: String(err?.message ?? err) }; }
  }
  /** Names every player may read (the server's /hint), handed to the app's engine as a spelling hint. */
  private hint = '';
  setHint(text: string) { this.hint = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 300); }

  private fail(note: string) {
    this.worker?.terminate();
    this.worker = null;
    this.native = false;
    for (const f of this.waiting.values()) f({ ok: false, error: note });
    this.waiting.clear();
    for (const j of this.queue.splice(0)) j.resolve({ ok: false, error: note });
    this.liveOwner = null;
    this.set({ state: 'error', note, progress: null, backlog: 0, live: null });
  }

  /** The session stopped (or the mode is server): free the model. */
  stop(note = '', state: SttState = 'off') { this.lastAssets = undefined; this.halt(note, state); }

  /** Free the model but stay ready to start again (a changed choice mid-session). */
  private halt(note = '', state: SttState = 'off') {
    this.worker?.terminate();
    this.worker = null;
    this.native = false;
    this.ready = null;
    for (const f of this.waiting.values()) f({ ok: false, error: 'stopped' });
    this.waiting.clear();
    for (const j of this.queue.splice(0)) j.resolve({ ok: false, error: 'stopped' });
    this.running = false;
    clearTimeout(this.liveClear);
    this.liveOwner = null;
    this.set({ state, note, progress: null, backlog: 0, live: null, ...(state === 'off' || state === 'unsupported' ? { backend: '', model: '' } : {}) });
  }

  /** Transcribe one chunk (resolves with its words, or not ok: the caller then hands it to the server). */
  transcribe(blob: Blob, durMs: number): Promise<Result> {
    return new Promise((resolve) => {
      this.queue.push({ id: this.nextId++, blob, durMs, resolve });
      this.set({ backlog: this.queue.length + (this.running ? 1 : 0) });
      void this.pump();
    });
  }

  /** Record that a chunk went to the server instead (counted for the status line). */
  handedOver() { this.set({ handed: this.view.handed + 1 }); }

  private async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length && this.engineOn) {
        // More than a few chunks behind: the oldest waiting ones go to the server, this device catches up.
        if (this.queue.length > BEHIND) {
          this.behind = true;
          for (const j of this.queue.splice(0, this.queue.length - 1)) j.resolve({ ok: false, error: 'behind' });
          this.set({ state: 'behind', note: 'This device is falling behind; the server is taking some chunks' });
        }
        const job = this.queue.shift()!;
        this.set({ backlog: this.queue.length + 1, state: this.behind ? 'behind' : 'running' });
        let audio: Float32Array;
        try { audio = await decode16k(job.blob); } catch { job.resolve({ ok: false, error: 'This browser could not decode the audio' }); continue; }
        const vp = voicePrints.wanted ? voicePrints.prints(audio) : null;
        const r = this.native ? await this.runNative(audio) : await new Promise<Result>((resolve) => { const id = job.id; this.waiting.set(id, resolve); this.worker?.postMessage({ type: 'run', id, audio }, [audio.buffer]); });
        if (r.ok) {
          this.rtfs.push(r.ms / Math.max(1, job.durMs));
          if (this.rtfs.length > 8) this.rtfs.shift();
          const rtf = this.rtfs.reduce((a, b) => a + b, 0) / this.rtfs.length;
          this.set({ rtf: Math.round(rtf * 100) / 100, done: this.view.done + 1 });
          // Caught up again, and fast enough to stay so.
          if (this.behind && this.queue.length <= 1 && rtf < 0.9) { this.behind = false; this.set({ note: '' }); }
        }
        if (r.ok && vp) r.voices = await vp;
        job.resolve(r);
      }
    } finally {
      this.running = false;
      if (this.engineOn && this.view.state !== 'error') this.set({ backlog: this.queue.length, state: this.behind ? 'behind' : this.queue.length ? 'running' : 'ready' });
    }
  }
}

/** A recorded chunk (webm/ogg) as 16 kHz mono samples, the rate Whisper listens at. */
// ---- the desktop app's own engine (desktop/src-tauri/src/stt.rs) ----

export interface NativeInfo { available: boolean; gpu: string; threads: number; model: string | null; progress: number | null; error: string | null }
type TauriInvoke = (cmd: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<any>;
const tauriInvoke = (): TauriInvoke | null => (typeof window !== 'undefined' ? ((window as any).__TAURI_INTERNALS__?.invoke as TauriInvoke | undefined) ?? null : null);
/** What the app's engine can do here; null in a browser, an older app, or one built without it. */
export async function nativeInfo(): Promise<NativeInfo | null> {
  const inv = tauriInvoke();
  if (!inv) return null;
  try { const i = await inv('native_stt_info'); return i?.available ? (i as NativeInfo) : null; } catch { return null; }
}
const nativeName = (file: string) => file.replace(/^ggml-/, '').replace(/\.bin$/, '').replace(/-q\d_\d$/, '');

export async function decode16k(blob: Blob): Promise<Float32Array> {
  const OAC = window.OfflineAudioContext ?? (window as any).webkitOfflineAudioContext;
  const ctx = new OAC(1, 16000, 16000);
  const buf: AudioBuffer = await ctx.decodeAudioData(await blob.arrayBuffer());
  if (buf.sampleRate === 16000 && buf.numberOfChannels === 1) return buf.getChannelData(0).slice();
  const off = new OAC(1, Math.max(1, Math.ceil(buf.duration * 16000)), 16000);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  return (await off.startRendering()).getChannelData(0).slice();
}

export const deviceStt = new DeviceStt();
export const useDeviceStt = () => useSyncExternalStore(deviceStt.subscribe, deviceStt.getView);

export const STT_MODE_LABELS: Record<SttMode, string> = {
  server: 'On the server',
  device: 'On each device',
  auto: 'Auto (device when it has a GPU)',
};

/** A short line for a mic's speech to text, as the GM sees it. */
export function sttLine(s: { mode: SttMode; device: null | { state: string; backend: string; model: string; rtf: number | null; backlog: number; progress: number | null; note: string }; chunks: { device: number; server: number; awaiting: number; pending: number } } | undefined): { where: 'device' | 'server' | 'loading'; text: string } {
  if (!s) return { where: 'server', text: '' };
  const c = s.chunks;
  const counts = `${c.device} on device, ${c.server} on server${c.awaiting ? `, ${c.awaiting} waiting` : ''}`;
  const d = s.device;
  if (s.mode === 'server' || !d || d.state === 'off' || d.state === 'unsupported' || d.state === 'error') {
    const why = s.mode === 'server' ? '' : d?.note ? ` (${d.note})` : d ? '' : ' (no report from the device yet)';
    return { where: 'server', text: `Server${why} · ${counts}` };
  }
  if (d.state === 'loading') return { where: 'loading', text: `Loading ${d.model || 'the model'} on the device${d.progress !== null ? ` (${Math.round(d.progress * 100)}%)` : ''}` };
  const speed = d.rtf !== null ? ` · ${d.rtf <= 0 ? '—' : `${(1 / Math.max(0.01, d.rtf)).toFixed(d.rtf > 0.5 ? 1 : 0)}× real time`}` : '';
  return { where: 'device', text: `Device · ${d.backend === 'native' ? 'App (whisper.cpp)' : d.backend === 'webgpu' ? 'GPU (WebGPU)' : 'CPU (WASM)'} · ${d.model}${speed}${d.state === 'behind' ? ' · behind, server helping' : ''} · ${counts}` };
}
