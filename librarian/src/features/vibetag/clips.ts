// Cutting a track into the clips Bard listens to: three 10-second clips (at 20%, 50% and 80% of the track), decoded by
// ffmpeg to 48 kHz mono float32. A short track gives one clip of what it has (padded with silence to the same length).
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { LISTEN_RATE } from '../../core/ai.ts';

export const CLIP_SECONDS = 10;
const SPOTS = [0.2, 0.5, 0.8];

/** Where each clip starts, in seconds. Unknown or short length: one clip from the start. */
export function clipStarts(duration: number | null): number[] {
  if (duration === null || !Number.isFinite(duration) || duration < CLIP_SECONDS * 3) return [0];
  return SPOTS.map((p) => Math.round(Math.max(0, Math.min(duration - CLIP_SECONDS, duration * p - CLIP_SECONDS / 2)) * 100) / 100);
}

/**
 * A key for the file's content, cheap for big files: its size plus the first and last 64 KB. A file that is moved or
 * renamed keeps its key, so Bard never listens to it twice; a file that is re-encoded gets a new one.
 */
export function fileKey(abs: string): string {
  const fd = fs.openSync(abs, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const h = createHash('sha1').update(String(size));
    const n = Math.min(65_536, size);
    const head = Buffer.alloc(n);
    fs.readSync(fd, head, 0, n, 0);
    h.update(head);
    if (size > n) { const tail = Buffer.alloc(n); fs.readSync(fd, tail, 0, n, size - n); h.update(tail); }
    return h.digest('hex').slice(0, 32);
  } finally { fs.closeSync(fd); }
}

const ffmpegBin = (env: Record<string, string | undefined>) => env.ALX_FFMPEG || 'ffmpeg';
const ffprobeBin = (env: Record<string, string | undefined>) => env.ALX_FFPROBE || 'ffprobe';

/** The track's length in seconds (ffprobe), or null when it cannot tell. */
export function probeDuration(abs: string, env: Record<string, string | undefined> = process.env): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(ffprobeBin(env), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', abs], { timeout: 30_000 }, (err, out) => {
      const n = Number(String(out ?? '').trim());
      resolve(err || !Number.isFinite(n) || n <= 0 ? null : n);
    });
  });
}

/** One clip as 48 kHz mono float32, exactly CLIP_SECONDS long (silence fills a short track). */
export function decodeClip(abs: string, start: number, env: Record<string, string | undefined> = process.env, signal?: AbortSignal): Promise<Float32Array> {
  const want = CLIP_SECONDS * LISTEN_RATE;
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBin(env), ['-hide_banner', '-v', 'error', '-ss', String(start), '-t', String(CLIP_SECONDS), '-i', abs, '-vn', '-ac', '1', '-ar', String(LISTEN_RATE), '-f', 'f32le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'], signal });
    const parts: Buffer[] = [];
    let got = 0;
    let errText = '';
    p.stdout.on('data', (c: Buffer) => { if (got < want * 4) { parts.push(c); got += c.length; } });
    p.stderr.on('data', (c: Buffer) => { if (errText.length < 400) errText += c.toString(); });
    p.on('error', (e: any) => reject(e?.code === 'ENOENT' ? new Error('ffmpeg is not installed (the music tagger needs it to read audio)') : e));
    p.on('close', (code) => {
      if (code !== 0 && !got) return reject(new Error(`ffmpeg could not read the file: ${errText.trim().slice(0, 200) || `exit ${code}`}`));
      const raw = Buffer.concat(parts);
      const n = Math.min(want, Math.floor(raw.length / 4));
      if (!n) return reject(new Error('ffmpeg found no audio in the file'));
      const out = new Float32Array(want);
      // Copy through bytes: the Buffer may not start on a 4-byte boundary.
      new Uint8Array(out.buffer).set(raw.subarray(0, n * 4));
      resolve(out);
    });
  });
}

/** Mean of several vectors, scaled to length 1 (what a track sounds like overall). */
export function meanUnit(vs: number[][]): number[] {
  if (!vs.length) return [];
  const m = new Array(vs[0].length).fill(0);
  for (const v of vs) for (let i = 0; i < m.length; i++) m[i] += v[i] / vs.length;
  const len = Math.hypot(...m) || 1;
  return m.map((x) => x / len);
}

export const toBlob = (v: number[]) => Buffer.from(new Float32Array(v).buffer);
export const fromBlob = (b: Uint8Array): number[] => { const f = new Float32Array(b.byteLength / 4); new Uint8Array(f.buffer).set(b); return Array.from(f); };
