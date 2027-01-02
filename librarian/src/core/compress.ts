// Smaller replies: JSON and text answers go out gzipped, and the web app's own files go out compressed from memory (each
// file is compressed once, off the main thread). Only whole replies are touched: anything that streams (live updates,
// audio, downloads, model answers) has called write() or sendFile() and passes through as it was.
//
// The API takes its token from a header a web page on another site cannot add, so a stranger cannot make a browser ask
// again and again and learn a secret from the size of the answers (the known risk of compressing private replies).
// Turn it off with ALX_COMPRESS=off, e.g. when a proxy in front should do it instead.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';

const gzip = promisify(zlib.gzip) as (b: Buffer, o: zlib.ZlibOptions) => Promise<Buffer>;
const brotli = promisify(zlib.brotliCompress) as (b: Buffer, o: zlib.BrotliOptions) => Promise<Buffer>;

/** Below this the headers cost as much as is saved. */
const MIN = 1400;
/** Up to this size gzip takes well under a millisecond: done in place. Larger replies go to a worker thread. */
const INLINE = 16 * 1024;
const TEXT = /^(text\/(?!event-stream)|application\/(json|javascript|manifest\+json|xml)|image\/svg\+xml)/i;

export const compressionOn = () => !/^(off|0|false|no)$/i.test(process.env.ALX_COMPRESS ?? '');

/** The encodings a request takes, by name (a q=0 is a no). */
function takes(req: Request, enc: 'br' | 'gzip'): boolean {
  return String(req.headers['accept-encoding'] ?? '').split(',').some((p) => { const [n, ...q] = p.trim().toLowerCase().split(';'); return n === enc && !q.some((x) => /^\s*q=0(\.0*)?\s*$/.test(x)); });
}

export function compressReplies() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!compressionOn() || req.method === 'HEAD' || !takes(req, 'gzip')) return next();
    const end = res.end;
    res.end = function (this: Response, ...args: any[]): any {
      res.end = end;
      const [chunk, enc] = args;
      const plain = () => end.apply(res, args as any);
      if (res.headersSent || (typeof chunk !== 'string' && !Buffer.isBuffer(chunk))) return plain();
      if (res.statusCode === 204 || res.statusCode === 206 || res.statusCode === 304 || res.getHeader('Content-Encoding') || /no-transform/.test(String(res.getHeader('Cache-Control') ?? ''))) return plain();
      if (!TEXT.test(String(res.getHeader('Content-Type') ?? ''))) return plain();
      const body = typeof chunk === 'string' ? Buffer.from(chunk, typeof enc === 'string' ? enc as BufferEncoding : 'utf8') : chunk;
      if (body.length < MIN) return plain();
      res.vary('Accept-Encoding');
      const send = (z: Buffer) => { res.setHeader('Content-Encoding', 'gzip'); res.setHeader('Content-Length', z.length); end.call(res, z as any, undefined as any); };
      if (body.length <= INLINE) { send(zlib.gzipSync(body, { level: 5 })); return res; }
      gzip(body, { level: 5 }).then((z) => { if (!res.headersSent && !res.destroyed) send(z); }, () => { if (!res.headersSent && !res.destroyed) end.call(res, body as any, undefined as any); });
      return res;
    } as typeof res.end;
    next();
  };
}

// ---- files of the web app and of addon packages ----

const FILE_TYPES: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
const MAX_FILE = 8 * 1024 * 1024;
const KEEP = 400;
const packed = new Map<string, Promise<Buffer>>();

/**
 * Sends a script, style, svg or JSON file compressed, if the browser takes it. False: not for this file or this request, send
 * it the usual way. Headers already set on the reply (caching, security) stay.
 */
export async function sendPacked(req: Request, res: Response, file: string): Promise<boolean> {
  const type = FILE_TYPES[path.extname(file).toLowerCase()];
  if (!type || !compressionOn() || (req.method !== 'GET' && req.method !== 'HEAD') || req.headers.range) return false;
  const enc = takes(req, 'br') ? 'br' : takes(req, 'gzip') ? 'gzip' : null;
  if (!enc) return false;
  let st: fs.Stats;
  try { st = await fs.promises.stat(file); } catch { return false; }
  if (!st.isFile() || st.size < MIN || st.size > MAX_FILE) return false;
  const tag = `${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}`;
  const key = `${enc}|${file}|${tag}`;
  let job = packed.get(key);
  if (!job) {
    job = fs.promises.readFile(file).then((b) => (enc === 'br' ? brotli(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length } }) : gzip(b, { level: 7 })));
    packed.set(key, job);
    job.catch(() => packed.delete(key));
    while (packed.size > KEEP) packed.delete(packed.keys().next().value!);
  }
  let body: Buffer;
  try { body = await job; } catch { return false; }
  if (res.headersSent || res.destroyed) return true;
  res.vary('Accept-Encoding');
  res.setHeader('ETag', `W/"${tag}"`);
  if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', type);
  if (req.fresh) { res.status(304).end(); return true; }
  res.setHeader('Content-Encoding', enc);
  res.setHeader('Content-Length', body.length);
  if (req.method === 'HEAD') res.end(); else res.end(body);
  return true;
}

/** sendPacked for the files of one folder, in front of express.static. `headers` sets the same headers static would. */
export function packedFiles(dir: string, headers: (res: Response, file: string) => void) {
  const root = path.resolve(dir);
  return async (req: Request, res: Response, next: NextFunction) => {
    let p: string;
    try { p = decodeURIComponent(req.path); } catch { return next(); }
    // A dot file, or anything that would climb out, is left to express.static, which refuses it.
    if (!FILE_TYPES[path.extname(p).toLowerCase()] || p.includes('\0') || p.includes('\\') || p.split('/').some((s) => s.startsWith('.'))) return next();
    const file = path.join(root, p);
    if (!file.startsWith(root + path.sep)) return next();
    try {
      const st = await fs.promises.stat(file).catch(() => null);
      if (!st?.isFile()) return next();
      headers(res, file);
      if (!(await sendPacked(req, res, file))) next();
    } catch (e) { next(e); }
  };
}
