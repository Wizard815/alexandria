// Turning what was uploaded into pictures a vision model can read.
//
// - A PDF page is drawn by pdftoppm (poppler-utils; the Docker image has it). Without it, a page that is a scan (one
//   JPEG covers it) is sent as that JPEG; any other page waits with a notice that says what to install.
// - A photo is turned upright (its EXIF orientation, plus any turn the owner asked for), made grey with a little more
//   contrast, and made no bigger than 2000 px, by ffmpeg (the Docker image has it) or ImageMagick. Without either it
//   is sent as it is: the app already turns and shrinks photos in the browser before they are uploaded.
//
// Tools run with an argument list (never a shell) on files in the feature's own folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { Deps } from '../../app.ts';

export type Kind = 'pdf' | 'jpeg' | 'png' | 'webp' | 'gif';
export const MIME: Record<Exclude<Kind, 'pdf'>, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

/** What the bytes are, from their first bytes (never the name alone). */
export function sniff(b: Buffer): Kind | null {
  if (b.subarray(0, 1024).indexOf('%PDF-') >= 0) return 'pdf';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  return null;
}

/** The EXIF orientation of a JPEG (1 to 8; 1 is upright). */
export function exifOrientation(b: Buffer): number {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 < b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    if (marker === 0xe1 && b.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
      const t = i + 10;
      const le = b.toString('latin1', t, t + 2) === 'II';
      const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
      const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
      if (t + 8 > b.length) return 1;
      const ifd = t + u32(t + 4);
      if (ifd + 2 > b.length) return 1;
      const n = u16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 12 > b.length) break;
        if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
      }
      return 1;
    }
    if (marker === 0xda) break; // the picture starts: no EXIF before it
    i += 2 + len;
  }
  return 1;
}

/** ffmpeg filters that undo an EXIF orientation and then turn the picture `extra` degrees clockwise. */
export function orientFilters(orientation: number, extra = 0): string[] {
  const o: Record<number, string[]> = { 1: [], 2: ['hflip'], 3: ['hflip', 'vflip'], 4: ['vflip'], 5: ['transpose=0'], 6: ['transpose=1'], 7: ['transpose=3'], 8: ['transpose=2'] };
  const turn: Record<number, string[]> = { 0: [], 90: ['transpose=1'], 180: ['hflip', 'vflip'], 270: ['transpose=2'] };
  return [...(o[orientation] ?? []), ...(turn[((extra % 360) + 360) % 360] ?? [])];
}

// ---- which tools this server has ----------------------------------------------------------------

export interface Tools { pdf: 'pdftoppm' | 'embedded'; photo: 'ffmpeg' | 'magick' | 'none' }
let cached: { at: number; tools: Tools; key: string } | null = null;

function has(bin: string, args: string[]): Promise<boolean> {
  return new Promise((ok) => {
    try { execFile(bin, args, { timeout: 8000 }, (err: any) => ok(!err || (err.code !== 'ENOENT' && typeof err.code !== 'string'))); } catch { ok(false); }
  });
}
const bins = (d: Pick<Deps, 'env'>) => ({
  pdftoppm: d.env.ALX_PDFTOPPM_BIN || 'pdftoppm',
  ffmpeg: d.env.ALX_FFMPEG_BIN || 'ffmpeg',
  magick: d.env.ALX_MAGICK_BIN || '',
});

/**
 * The tools found (looked up once every 10 minutes). ALX_HANDWRITING_PDF=embedded and ALX_HANDWRITING_PHOTO=none
 * turn them off (tests, or a server where they misbehave).
 */
export async function tools(d: Pick<Deps, 'env'>): Promise<Tools> {
  const key = JSON.stringify([d.env.ALX_HANDWRITING_PDF, d.env.ALX_HANDWRITING_PHOTO, bins(d)]);
  if (cached && cached.key === key && Date.now() - cached.at < 10 * 60_000) return cached.tools;
  const b = bins(d);
  const pdf: Tools['pdf'] = d.env.ALX_HANDWRITING_PDF === 'embedded' ? 'embedded' : (await has(b.pdftoppm, ['-v'])) ? 'pdftoppm' : 'embedded';
  let photo: Tools['photo'] = 'none';
  if (d.env.ALX_HANDWRITING_PHOTO !== 'none') {
    if (d.env.ALX_HANDWRITING_PHOTO !== 'magick' && await has(b.ffmpeg, ['-hide_banner', '-version'])) photo = 'ffmpeg';
    else {
      for (const bin of b.magick ? [b.magick] : ['magick', 'convert']) {
        if (await has(bin, ['-version'])) { photo = 'magick'; magickBin = bin; break; }
      }
    }
  }
  cached = { at: Date.now(), tools: { pdf, photo }, key };
  return cached.tools;
}
let magickBin = 'magick';
export const forgetTools = () => { cached = null; };

const exec = (bin: string, args: string[], timeout = 120_000) => new Promise<void>((ok, fail) => {
  execFile(bin, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, _out, stderr) => (err ? fail(new Error(`${path.basename(bin)}: ${String(stderr || err.message).replace(/\s+/g, ' ').slice(0, 200)}`)) : ok()));
});

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'alx-hw-'));

/** Draws one page of a PDF as a PNG, the longer side at most `long` px. */
export async function renderPage(d: Pick<Deps, 'env'>, pdfFile: string, n: number, long = 1800): Promise<Buffer> {
  const dir = scratch();
  try {
    const out = path.join(dir, 'page');
    await exec(bins(d).pdftoppm, ['-f', String(n), '-l', String(n), '-scale-to', String(long), '-png', '-singlefile', pdfFile, out]);
    return fs.readFileSync(`${out}.png`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * A photo ready for reading: upright, grey, a little more contrast, at most 2000 px. `turn` is the owner's extra turn
 * (90, 180, 270 clockwise). Returns the input unchanged (with a note) when there is no tool.
 */
export async function fixPhoto(d: Pick<Deps, 'env'>, bytes: Buffer, kind: Exclude<Kind, 'pdf'>, turn = 0): Promise<{ bytes: Buffer; mime: string; note: string | null }> {
  const t = await tools(d);
  const orientation = kind === 'jpeg' ? exifOrientation(bytes) : 1;
  if (t.photo === 'none') {
    const off = orientation !== 1 || turn ? 'This server has no ffmpeg or ImageMagick to turn the photo upright' : null;
    return { bytes, mime: MIME[kind], note: off };
  }
  const dir = scratch();
  try {
    const src = path.join(dir, `in.${kind === 'jpeg' ? 'jpg' : kind}`);
    const out = path.join(dir, 'out.jpg');
    fs.writeFileSync(src, bytes);
    if (t.photo === 'ffmpeg') {
      const vf = [...orientFilters(orientation, turn), 'format=gray', 'eq=contrast=1.25:brightness=0.02', "scale='if(gt(iw,ih),min(2000,iw),-2)':'if(gt(iw,ih),-2,min(2000,ih))'"].join(',');
      await exec(bins(d).ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-noautorotate', '-i', src, '-vf', vf, '-frames:v', '1', '-q:v', '3', out]);
    } else {
      await exec(magickBin, [src, '-auto-orient', ...(turn ? ['-rotate', String(turn)] : []), '-colorspace', 'Gray', '-normalize', '-resize', '2000x2000>', '-quality', '88', out]);
    }
    return { bytes: fs.readFileSync(out), mime: 'image/jpeg', note: null };
  } catch (e: any) {
    return { bytes, mime: MIME[kind], note: `The photo could not be fixed up (${String(e?.message ?? e).slice(0, 120)}); it was read as it is` };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** A PDF page that is a scan, turned as asked (only when a photo tool is here; otherwise as it is). */
export async function turnPicture(d: Pick<Deps, 'env'>, bytes: Buffer, kind: Exclude<Kind, 'pdf'>, turn: number): Promise<{ bytes: Buffer; mime: string }> {
  if (!turn) return { bytes, mime: MIME[kind] };
  const r = await fixPhoto(d, bytes, kind, turn);
  return { bytes: r.bytes, mime: r.mime };
}
