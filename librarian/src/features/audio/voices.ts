// Voices on a shared mic: lines only the table mic heard are told apart by voice, as "Voice 1" to "Voice 9" for the
// session, and "Unknown" when the voice is unclear (too short, a mix, background).
//
// A device that records turns each ~1.5 s of speech into a voice print (256 numbers from a small speaker model,
// WeSpeaker ResNet34, run in the browser like the speech model) and sends the prints with its text. The server keeps
// up to nine voices per session (table audio_session_voices): the average print of each. A table-mic line goes to the
// voice its prints are closest to, a voice clearly unlike all of them starts the next number, and a line that holds
// two voices is cut where the voice changes. No names and nothing kept beyond the session. People with their own mic
// are still named by their mic, as before. The GM turns it on (transcriptVoices, off by default).
// Named profiles (learn a person, Teach my voice) are planned for 1.5.3, on branch claude/voice-profiles-1.5.3.
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import type { MergedLine } from './merge.ts';

export const VOICE_DIM = 256;
/** A print covers this long (ms); the device sends one per stretch of speech this long. */
export const VOICE_WIN_MS = 1500;
export const MAX_VOICES = 9;
export const UNKNOWN = 'Unknown';
/**
 * Tuned on the recorded rooms (see docs/MODELS.md). `min`/`margin`: a stretch is a voice when it is this close to it
 * and clearly closer than to the next. `fresh`: farther than this from every voice (on two prints or more) starts a
 * new one.
 */
export const VOICE = { min: 0.55, margin: 0.05, fresh: 0.5, agree: 0.3 };

export const VOICES_SCHEMA = `
CREATE TABLE IF NOT EXISTS audio_session_voices (
  session_id TEXT NOT NULL REFERENCES audio_sessions(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  vec TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, idx)
);
`;
export function migrateVoices(db: DB) {
  db.exec(VOICES_SCHEMA);
  const cols = (db.prepare('PRAGMA table_info(audio_chunks)').all() as any[]).map((c) => c.name);
  if (!cols.includes('voices')) db.exec('ALTER TABLE audio_chunks ADD COLUMN voices TEXT');
}

/** One print as sent: int8 per number, base64. */
export function decodePrint(b64: string): Float32Array | null {
  if (typeof b64 !== 'string' || b64.length > 400) return null;
  const b = Buffer.from(b64, 'base64');
  if (b.length !== VOICE_DIM) return null;
  const v = new Float32Array(VOICE_DIM);
  for (let i = 0; i < VOICE_DIM; i++) v[i] = b.readInt8(i) / 127;
  return unit(v);
}
export function encodePrint(v: ArrayLike<number>): string {
  const u = unit(Float32Array.from(v));
  const b = Buffer.alloc(VOICE_DIM);
  const peak = Math.max(1e-9, ...Array.from(u, Math.abs));
  for (let i = 0; i < VOICE_DIM; i++) b.writeInt8(Math.round((u[i] / peak) * 127), i);
  return b.toString('base64');
}
export function unit(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}
export const cosine = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
export const meanPrint = (vs: Float32Array[]) => { const m = new Float32Array(VOICE_DIM); for (const v of vs) for (let i = 0; i < VOICE_DIM; i++) m[i] += v[i]; return unit(m); };

/** What a device sent with a chunk's text: [{ t: seconds into the chunk, e: print }] → [[ms since session start, print]]. */
export function parseVoices(body: unknown, chunkStart: number, spanSec: number): [number, string][] | null {
  if (!Array.isArray(body)) return null;
  const out: [number, string][] = [];
  for (const x of body.slice(0, 60)) {
    const t = Number((x as any)?.t);
    const e = (x as any)?.e;
    if (!Number.isFinite(t) || t < -1 || t > spanSec + 1 || !decodePrint(e)) continue;
    out.push([Math.round(chunkStart + t * 1000), e]);
  }
  return out.length ? out : null;
}

export interface Voice { label: string; idx: number; vec: Float32Array; n: number }
export function sessionVoices(db: DB, sessionId: string): Voice[] {
  return all<any>(db, 'SELECT idx, vec, n FROM audio_session_voices WHERE session_id = ? ORDER BY idx', sessionId)
    .map((r) => ({ label: `Voice ${r.idx}`, idx: r.idx, vec: unit(Float32Array.from(JSON.parse(r.vec))), n: r.n }));
}
/** Adds prints to a voice (a running average), or starts voice `idx`. */
export function addToVoice(db: DB, sessionId: string, idx: number, prints: Float32Array[]) {
  if (!prints.length) return;
  const r = one<any>(db, 'SELECT vec, n FROM audio_session_voices WHERE session_id = ? AND idx = ?', sessionId, idx);
  const sum = r ? Float32Array.from(JSON.parse(r.vec)) : new Float32Array(VOICE_DIM);
  let n = r?.n ?? 0;
  for (const p of prints) { for (let i = 0; i < VOICE_DIM; i++) sum[i] = (sum[i] * n + p[i]) / (n + 1); n++; }
  const vec = JSON.stringify(Array.from(unit(sum), (x) => Math.round(x * 1e5) / 1e5));
  if (r) run(db, 'UPDATE audio_session_voices SET vec = ?, n = ? WHERE session_id = ? AND idx = ?', vec, n, sessionId, idx);
  else run(db, 'INSERT INTO audio_session_voices (session_id, idx, vec, n) VALUES (?, ?, ?, ?)', sessionId, idx, vec, n);
}

/** The voice a print (or the average of a few) is, or null when none is clearly closest. */
export function matchPrint(vs: Voice[], v: Float32Array): { voice: Voice; score: number } | null {
  if (!vs.length) return null;
  const sc = vs.map((x) => ({ voice: x, score: cosine(v, x.vec) })).sort((a, b) => b.score - a.score);
  const [a, b] = sc;
  if (a.score < VOICE.min) return null;
  if (b && a.score - b.score < VOICE.margin) return null;
  return a;
}
/** True when prints are clearly nobody heard so far: a new voice. They must agree with each other (one voice, not a mix). */
export function isNewVoice(vs: Voice[], prints: Float32Array[]): boolean {
  if (prints.length < 2) return false;
  const m = meanPrint(prints);
  if (prints.some((p) => cosine(p, m) < 0.55)) return false;
  for (let i = 0; i < prints.length; i++) for (let j = i + 1; j < prints.length; j++) if (cosine(prints[i], prints[j]) < VOICE.agree) return false;
  return vs.every((x) => cosine(m, x.vec) < VOICE.fresh);
}

export interface Print { t: number; mic: string; v: Float32Array; l: number }
/** One print per stretch of a line (the loudest mic's), in time order. */
export function linePrints(l: { start: number; end: number }, prints: Print[]): Print[] {
  const byT = new Map<number, Print>();
  for (const p of prints) {
    if (p.t + VOICE_WIN_MS < l.start - 200 || p.t > l.end + 200) continue;
    const k = Math.round(p.t / 500);
    const o = byT.get(k);
    if (!o || p.l > o.l) byT.set(k, p);
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

export interface VoicePart { line: MergedLine; voice: Voice | null; prints: Print[] }
/**
 * A line a shared mic made, cut where the voice changes, each part with its voice (null: none clearly) and its prints.
 * Each word takes the voice of the print nearest it in time; a voice must hold for two words or more.
 */
export function splitByVoice(l: MergedLine, prints: Print[], vs: Voice[]): VoicePart[] {
  const best = linePrints(l, prints).map((p) => ({ p, who: matchPrint(vs, p.v)?.voice ?? null }));
  if (!best.length) return [{ line: l, voice: null, prints: [] }];
  const mid = (x: Print) => x.t + VOICE_WIN_MS / 2;
  const near = (t: number) => { let pick = best[0]; for (const b of best) if (Math.abs(mid(b.p) - t) < Math.abs(mid(pick.p) - t)) pick = b; return pick; };
  const tags = l.words.map((w) => near((w.s + w.e) / 2).who);
  for (let i = 1; i < tags.length; i++) if (tags[i] === null) tags[i] = tags[i - 1];
  for (let i = tags.length - 2; i >= 0; i--) if (tags[i] === null) tags[i] = tags[i + 1];
  for (let i = 1; i < tags.length - 1; i++) if (tags[i] !== tags[i - 1] && tags[i] !== tags[i + 1] && tags[i - 1] === tags[i + 1]) tags[i] = tags[i - 1];
  const all = best.map((b) => b.p);
  // One voice throughout (or none): the whole line's prints together are steadier than any one.
  if (new Set(tags).size <= 1) return [{ line: l, voice: matchPrint(vs, meanPrint(all.map((p) => p.v)))?.voice ?? tags[0] ?? null, prints: all }];
  const out: VoicePart[] = [];
  let i = 0;
  while (i < l.words.length) {
    let j = i;
    while (j + 1 < l.words.length && tags[j + 1] === tags[i]) j++;
    const words = l.words.slice(i, j + 1);
    const part = { ...l, start: words[0].s, end: words[words.length - 1].e, words, text: words.map((w) => w.w).join(' ') };
    out.push({ line: part, voice: tags[i], prints: all.filter((p) => mid(p) >= part.start - 300 && mid(p) <= part.end + 300) });
    i = j + 1;
  }
  return out;
}
