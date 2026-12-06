// Voice profiles: which person a voice is, for lines a shared mic heard (the table's mic, a phone in the middle).
//
// A device that records turns each ~1.5 s of speech into a voice print (256 numbers from a small speaker model,
// WeSpeaker ResNet34, run in the browser like the speech model) and sends the prints with its text. The server keeps
// one profile per person per world: the average of their prints. It learns a profile by itself from a person's own
// mic while the splicer says that mic's owner is talking (no setup), or from "Teach my voice" (a short reading on the
// audio page) for someone with no mic of their own. A line only a shared mic made is then given to the person whose
// profile its prints are closest to, and a line that holds two voices is cut where the voice changes.
//
// Prints are numbers, not sound: they cannot be played back. A person can forget their profile at any time; the GM
// turns the whole thing on or off (transcriptVoices, off by default).
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { now } from '../../core/util.ts';
import type { MergedLine } from './merge.ts';

export const VOICE_DIM = 256;
/** A print is this long (ms) at most; the device sends one per stretch of speech this long. */
export const VOICE_WIN_MS = 1500;
/** Tuned on the recorded rooms (see docs/MODELS.md): closer than this to a profile, and clearly closer than to the next. */
export const VOICE = { min: 0.42, margin: 0.05, learnCap: 400, minLearned: 6 };

export const VOICES_SCHEMA = `
CREATE TABLE IF NOT EXISTS audio_voices (
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  vec TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  taught INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id)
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
  for (let i = 0; i < VOICE_DIM; i++) v[i] = (b.readInt8(i)) / 127;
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

export interface Profile { account: string; vec: Float32Array; n: number; taught: boolean }
export function profiles(db: DB, worldId: string): Profile[] {
  return all<any>(db, 'SELECT account_id, vec, n, taught FROM audio_voices WHERE world_id = ?', worldId)
    .map((r) => ({ account: r.account_id, vec: unit(Float32Array.from(JSON.parse(r.vec))), n: r.n, taught: !!r.taught }))
    .filter((p) => p.n >= VOICE.minLearned || p.taught);
}
export function profileOf(db: DB, worldId: string, account: string): { n: number; taught: boolean; updatedAt: string } | null {
  const r = one<any>(db, 'SELECT n, taught, updated_at FROM audio_voices WHERE world_id = ? AND account_id = ?', worldId, account);
  return r ? { n: r.n, taught: !!r.taught, updatedAt: r.updated_at } : null;
}

/** Adds prints to a person's profile (a running average, newer prints count more once it is full). */
export function learn(db: DB, worldId: string, account: string, prints: Float32Array[], taught = false) {
  if (!prints.length) return;
  const r = one<any>(db, 'SELECT vec, n, taught FROM audio_voices WHERE world_id = ? AND account_id = ?', worldId, account);
  const sum = r ? Float32Array.from(JSON.parse(r.vec)) : new Float32Array(VOICE_DIM);
  let n = r?.n ?? 0;
  // Prints read on purpose weigh as much as a few minutes of play, so a few seconds of a noisy table do not undo them.
  for (const p of prints) {
    const w = Math.min(n, VOICE.learnCap);
    for (let i = 0; i < VOICE_DIM; i++) sum[i] = (sum[i] * w + p[i]) / (w + 1);
    n++;
  }
  const vec = JSON.stringify(Array.from(unit(sum), (x) => Math.round(x * 1e5) / 1e5));
  if (r) run(db, 'UPDATE audio_voices SET vec = ?, n = ?, taught = ?, updated_at = ? WHERE world_id = ? AND account_id = ?', vec, n, r.taught || taught ? 1 : 0, now(), worldId, account);
  else run(db, 'INSERT INTO audio_voices (world_id, account_id, vec, n, taught, updated_at) VALUES (?, ?, ?, ?, ?, ?)', worldId, account, vec, n, taught ? 1 : 0, now());
}
export function forget(db: DB, worldId: string, account: string) { run(db, 'DELETE FROM audio_voices WHERE world_id = ? AND account_id = ?', worldId, account); }

/** The person a print (or the average of a few) is, or null when no profile is clearly closest. */
export function matchPrint(ps: Profile[], v: Float32Array, away?: Set<string>): { account: string; score: number } | null {
  if (!ps.length) return null;
  const sc = ps.map((p) => ({ account: p.account, score: cosine(v, p.vec) })).sort((a, b) => b.score - a.score);
  const [a, b] = sc;
  if (a.score < VOICE.min || away?.has(a.account)) return null;
  if (b && a.score - b.score < VOICE.margin) return null;
  return a;
}

export interface Print { t: number; mic: string; v: Float32Array; l: number }

/**
 * A line a shared mic made, cut where the voice changes, each part with its person (null: nobody clearly).
 * Each word takes the voice of the print nearest it in time (the loudest mic's print for that stretch); a voice must
 * hold for two words or more to start a part of its own. `away`: people who cannot have said it (their own mic was on
 * and not close); a voice nearest one of theirs is nobody's.
 */
export function splitByVoice(l: MergedLine, prints: Print[], ps: Profile[], away?: Set<string>): { line: MergedLine; account: string | null }[] {
  const near = prints.filter((p) => p.t + VOICE_WIN_MS >= l.start - 200 && p.t <= l.end + 200);
  if (!near.length || !ps.length) return [{ line: l, account: null }];
  // One print per stretch: the loudest mic's.
  const byT = new Map<number, Print>();
  for (const p of near) { const k = Math.round(p.t / 500); const o = byT.get(k); if (!o || p.l > o.l) byT.set(k, p); }
  const best = [...byT.values()].sort((a, b) => a.t - b.t).map((p) => ({ ...p, who: matchPrint(ps, p.v, away)?.account ?? null }));
  const whoAt = (t: number) => {
    let pick = best[0];
    for (const p of best) if (Math.abs(p.t + VOICE_WIN_MS / 2 - t) < Math.abs(pick.t + VOICE_WIN_MS / 2 - t)) pick = p;
    return pick.who;
  };
  const tags = l.words.map((w) => whoAt((w.s + w.e) / 2));
  // Unknown words take the voice before them (or after, at the start).
  for (let i = 1; i < tags.length; i++) if (tags[i] === null) tags[i] = tags[i - 1];
  for (let i = tags.length - 2; i >= 0; i--) if (tags[i] === null) tags[i] = tags[i + 1];
  // A one-word voice in the middle of another is noise.
  for (let i = 1; i < tags.length - 1; i++) if (tags[i] !== tags[i - 1] && tags[i] !== tags[i + 1] && tags[i - 1] === tags[i + 1]) tags[i] = tags[i - 1];
  // The whole line's prints together, when its words do not split: steadier than any one print.
  if (new Set(tags).size <= 1) {
    const avg = new Float32Array(VOICE_DIM);
    for (const p of best) for (let i = 0; i < VOICE_DIM; i++) avg[i] += p.v[i];
    return [{ line: l, account: matchPrint(ps, unit(avg), away)?.account ?? tags[0] ?? null }];
  }
  const out: { line: MergedLine; account: string | null }[] = [];
  let i = 0;
  while (i < l.words.length) {
    let j = i;
    while (j + 1 < l.words.length && tags[j + 1] === tags[i]) j++;
    const words = l.words.slice(i, j + 1);
    out.push({ line: { ...l, start: words[0].s, end: words[words.length - 1].e, words, text: words.map((w) => w.w).join(' ') }, account: tags[i] });
    i = j + 1;
  }
  return out;
}
