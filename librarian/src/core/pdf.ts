// A small PDF reader (Base System: Handwriting intake reads with it, and demos and tests make PDFs with makePdf):
// how many pages a PDF has, a fingerprint of each page, the page's own picture when it is a scan (one JPEG on the
// page), and the date the PDF was made. No drawing: Handwriting draws pages with pdftoppm. Pure TypeScript, no packages.
//
// The fingerprint is what lets a new version of the same notebook re-read only the pages that changed. It is a hash
// of what the page draws (its content streams and everything its resources point at, followed by value, never by
// object number), so a reMarkable export that renumbers every object still matches page for page.
//
// What it reads: classic and compressed (object stream) PDFs, incremental updates (the last definition of an object
// wins), inherited resources. What it does not: encrypted PDFs (refused with a clear message).
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';

export type PdfValue =
  | null | boolean | number
  | { t: 'name'; v: string }
  | { t: 'str'; v: Buffer }
  | { t: 'ref'; n: number; g: number }
  | PdfValue[]
  | PdfDict;
export interface PdfDict { t: 'dict'; v: Record<string, PdfValue> }
interface PdfObject { value: PdfValue; stream?: Buffer }

export interface PdfPage {
  /** 1-based. */
  n: number;
  /** sha256 of what the page draws. Equal on two versions: the page did not change. */
  hash: string;
  /** The page's picture when it is a scan: one JPEG covers the page. */
  jpeg: Buffer | null;
  /** Degrees the page is turned when shown (/Rotate). */
  rotate: number;
}
export interface PdfInfo { pages: PdfPage[]; created: string | null; title: string | null }

export class PdfError extends Error {}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

/** Parses one PDF value at `at`; returns it and where it ended. */
class Lexer {
  readonly b: Buffer;
  at: number;
  constructor(b: Buffer, at = 0) { this.b = b; this.at = at; }
  skip() {
    const b = this.b;
    while (this.at < b.length) {
      const c = b[this.at];
      if (WS.has(c)) { this.at++; continue; }
      if (c === 0x25) { while (this.at < b.length && b[this.at] !== 0x0a && b[this.at] !== 0x0d) this.at++; continue; } // % comment
      break;
    }
  }
  private word(): string {
    const s = this.at;
    while (this.at < this.b.length && !WS.has(this.b[this.at]) && !DELIM.has(this.b[this.at])) this.at++;
    return this.b.toString('latin1', s, this.at);
  }
  value(depth = 0): PdfValue {
    if (depth > 64) throw new PdfError('This PDF nests too deeply');
    this.skip();
    const b = this.b;
    const c = b[this.at];
    if (c === undefined) throw new PdfError('This PDF ends too early');
    if (c === 0x2f) { this.at++; return { t: 'name', v: this.word().replace(/#([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))) }; }
    if (c === 0x3c && b[this.at + 1] === 0x3c) {
      this.at += 2;
      const out: Record<string, PdfValue> = {};
      for (;;) {
        this.skip();
        if (b[this.at] === 0x3e && b[this.at + 1] === 0x3e) { this.at += 2; return { t: 'dict', v: out }; }
        if (this.at >= b.length) throw new PdfError('A dictionary in this PDF never ends');
        const k = this.value(depth + 1);
        if (!k || typeof k !== 'object' || Array.isArray(k) || k.t !== 'name') { this.at++; continue; }
        out[k.v] = this.value(depth + 1);
      }
    }
    if (c === 0x3c) {
      const end = b.indexOf(0x3e, this.at);
      if (end < 0) throw new PdfError('A string in this PDF never ends');
      let hex = b.toString('latin1', this.at + 1, end).replace(/[^0-9a-f]/gi, '');
      if (hex.length % 2) hex += '0';
      this.at = end + 1;
      return { t: 'str', v: Buffer.from(hex, 'hex') };
    }
    if (c === 0x28) return { t: 'str', v: this.literal() };
    if (c === 0x5b) {
      this.at++;
      const out: PdfValue[] = [];
      for (;;) {
        this.skip();
        if (b[this.at] === 0x5d) { this.at++; return out; }
        if (this.at >= b.length) throw new PdfError('An array in this PDF never ends');
        out.push(this.value(depth + 1));
      }
    }
    if (DELIM.has(c)) { this.at++; return null; }
    const w = this.word();
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    const num = Number(w);
    if (w !== '' && Number.isFinite(num)) {
      // "12 0 R" is a reference.
      if (/^\d+$/.test(w)) {
        const save = this.at;
        this.skip();
        const g = this.word();
        if (/^\d+$/.test(g)) {
          this.skip();
          if (this.b[this.at] === 0x52 && (this.at + 1 >= this.b.length || WS.has(this.b[this.at + 1]) || DELIM.has(this.b[this.at + 1]))) { this.at++; return { t: 'ref', n: num, g: Number(g) }; }
        }
        this.at = save;
      }
      return num;
    }
    if (!w) this.at++;
    return null;
  }
  private literal(): Buffer {
    const b = this.b;
    this.at++;
    const out: number[] = [];
    let depth = 1;
    while (this.at < b.length) {
      const c = b[this.at++];
      if (c === 0x5c) {
        const e = b[this.at++];
        const map: Record<number, number> = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c, 0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c };
        if (e in map) out.push(map[e]);
        else if (e >= 0x30 && e <= 0x37) {
          let o = e - 0x30;
          for (let i = 0; i < 2 && b[this.at] >= 0x30 && b[this.at] <= 0x37; i++) o = o * 8 + (b[this.at++] - 0x30);
          out.push(o & 0xff);
        } else if (e === 0x0d) { if (b[this.at] === 0x0a) this.at++; } else if (e !== 0x0a) out.push(e);
        continue;
      }
      if (c === 0x28) depth++;
      if (c === 0x29 && --depth === 0) break;
      out.push(c);
    }
    return Buffer.from(out);
  }
}

const isDict = (v: PdfValue | undefined): v is PdfDict => !!v && typeof v === 'object' && !Array.isArray(v) && (v as any).t === 'dict';
const isRef = (v: PdfValue | undefined): v is { t: 'ref'; n: number; g: number } => !!v && typeof v === 'object' && !Array.isArray(v) && (v as any).t === 'ref';
const nameOf = (v: PdfValue | undefined): string | null => (v && typeof v === 'object' && !Array.isArray(v) && (v as any).t === 'name' ? (v as any).v : null);
const names = (v: PdfValue | undefined): string[] => (Array.isArray(v) ? v.map(nameOf).filter((x): x is string => !!x) : nameOf(v) ? [nameOf(v)!] : []);

const MAX_OBJECTS = 200_000;

/** Every object in the file, the last definition of each number winning. */
function readObjects(buf: Buffer): Map<number, PdfObject> {
  const objs = new Map<number, PdfObject>();
  const text = buf.toString('latin1');
  const re = /(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
  let m: RegExpExecArray | null;
  const streams: { n: number; o: PdfObject }[] = [];
  while ((m = re.exec(text))) {
    if (objs.size > MAX_OBJECTS) throw new PdfError('This PDF has too many parts to read');
    const n = Number(m[1]);
    const lx = new Lexer(buf, m.index + m[0].length);
    let value: PdfValue;
    try { value = lx.value(); } catch { continue; }
    lx.skip();
    let stream: Buffer | undefined;
    if (text.startsWith('stream', lx.at)) {
      let s = lx.at + 6;
      if (buf[s] === 0x0d) s++;
      if (buf[s] === 0x0a) s++;
      const len = isDict(value) && typeof value.v.Length === 'number' ? value.v.Length : -1;
      let e = -1;
      if (len >= 0 && s + len <= buf.length && /^\s*endstream/.test(text.slice(s + len, s + len + 20))) e = s + len;
      if (e < 0) {
        const at = text.indexOf('endstream', s);
        e = at < 0 ? buf.length : at;
        while (e > s && (buf[e - 1] === 0x0a || buf[e - 1] === 0x0d)) e--;
      }
      stream = buf.subarray(s, e);
      re.lastIndex = Math.max(re.lastIndex, e);
    } else re.lastIndex = Math.max(re.lastIndex, lx.at);
    const o: PdfObject = { value, ...(stream ? { stream } : {}) };
    objs.set(n, o);
    if (stream && isDict(value) && nameOf(value.v.Type) === 'ObjStm') streams.push({ n, o });
  }
  // Objects packed in object streams (compressed PDFs). A plain definition later in the file still wins.
  for (const { o } of streams) {
    const d = o.value as PdfDict;
    let data: Buffer;
    try { data = decode(o.stream!, d); } catch { continue; }
    const count = Number(d.v.N) || 0;
    const first = Number(d.v.First) || 0;
    const head = new Lexer(data, 0);
    const pairs: [number, number][] = [];
    for (let i = 0; i < count && i < 100_000; i++) {
      const a = head.value(), b = head.value();
      if (typeof a !== 'number' || typeof b !== 'number') break;
      pairs.push([a, b]);
    }
    for (const [n, off] of pairs) {
      if (objs.has(n)) continue;
      try { objs.set(n, { value: new Lexer(data, first + off).value() }); } catch { /* a broken entry */ }
    }
  }
  return objs;
}

/** A stream's bytes with its filters taken off (Flate only; others are returned as they are). */
function decode(stream: Buffer, d: PdfDict): Buffer {
  const f = names(d.v.Filter);
  if (!f.length) return stream;
  if (f.length === 1 && (f[0] === 'FlateDecode' || f[0] === 'Fl')) {
    try { return zlib.inflateSync(stream); } catch { return zlib.inflateSync(stream, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); }
  }
  return stream;
}

const MAX_PAGES = 500;

/** Reads a PDF: its pages in reading order, each with a fingerprint and (for a scan) its picture. */
export function readPdf(buf: Buffer): PdfInfo {
  if (buf.subarray(0, 1024).indexOf('%PDF-') < 0) throw new PdfError('This is not a PDF');
  const objs = readObjects(buf);
  const get = (v: PdfValue | undefined, hops = 0): PdfValue | undefined => (isRef(v) && hops < 32 ? get(objs.get(v.n)?.value, hops + 1) : v);
  const text = buf.toString('latin1');
  const last = (re: RegExp) => { let m: RegExpExecArray | null, out: RegExpExecArray | null = null; while ((m = re.exec(text))) out = m; return out; };
  if (last(/\/Encrypt\s+\d+\s+\d+\s+R/g) || last(/\/Encrypt\s*<</g)) throw new PdfError('This PDF is locked with a password; save an unlocked copy and upload that');
  const rootRef = last(/\/Root\s+(\d+)\s+\d+\s+R/g);
  let root = rootRef ? get({ t: 'ref', n: Number(rootRef[1]), g: 0 }) : undefined;
  if (!isDict(root)) root = [...objs.values()].map((o) => o.value).find((v) => isDict(v) && nameOf(v.v.Type) === 'Catalog');
  const pageDicts: { d: PdfDict; res: PdfValue | undefined; rotate: number }[] = [];
  const seen = new Set<PdfDict>();
  const walk = (node: PdfValue | undefined, res: PdfValue | undefined, rotate: number, depth: number) => {
    const d = get(node);
    if (!isDict(d) || seen.has(d) || depth > 50 || pageDicts.length >= MAX_PAGES) return;
    seen.add(d);
    const r = d.v.Resources !== undefined ? d.v.Resources : res;
    const rot = typeof get(d.v.Rotate) === 'number' ? (get(d.v.Rotate) as number) : rotate;
    const kids = get(d.v.Kids);
    if (nameOf(d.v.Type) === 'Pages' || Array.isArray(kids)) { for (const k of Array.isArray(kids) ? kids : []) walk(k, r, rot, depth + 1); return; }
    pageDicts.push({ d, res: r, rotate: rot });
  };
  if (isDict(root)) walk(root.v.Pages, undefined, 0, 0);
  // No page tree found (a broken file): the page objects in the order they are in the file.
  if (!pageDicts.length) for (const o of objs.values()) if (isDict(o.value) && nameOf(o.value.v.Type) === 'Page' && pageDicts.length < MAX_PAGES) pageDicts.push({ d: o.value, res: o.value.v.Resources, rotate: 0 });
  if (!pageDicts.length) throw new PdfError('No pages were found in this PDF');

  // What a value draws, followed by value (object numbers left out), as bytes for the hash.
  const feed = (h: ReturnType<typeof createHash>, v: PdfValue | undefined, visiting: Set<number>, depth: number) => {
    if (depth > 40) return;
    if (isRef(v)) {
      if (visiting.has(v.n)) { h.update('@loop'); return; }
      const o = objs.get(v.n);
      if (!o) { h.update('@missing'); return; }
      visiting.add(v.n);
      feed(h, o.value, visiting, depth + 1);
      if (o.stream) {
        // The decoded bytes: the same drawing compressed another way is the same page.
        let data = o.stream;
        if (isDict(o.value)) { try { data = decode(o.stream, o.value); } catch { /* keep the raw bytes */ } }
        h.update(`@stream${data.length}:`); h.update(data);
      }
      visiting.delete(v.n);
      return;
    }
    if (v === null || v === undefined) { h.update('n'); return; }
    if (typeof v === 'number' || typeof v === 'boolean') { h.update(`${v};`); return; }
    if (Array.isArray(v)) { h.update('['); for (const x of v) feed(h, x, visiting, depth + 1); h.update(']'); return; }
    if (v.t === 'name') { h.update(`/${v.v};`); return; }
    if (v.t === 'str') { h.update(`(${v.v.length}:`); h.update(v.v); h.update(')'); return; }
    if (v.t === 'dict') {
      h.update('<<');
      for (const k of Object.keys(v.v).sort()) {
        if (k === 'Parent' || k === 'Annots' || k === 'StructParents' || k === 'B' || k === 'Metadata' || k === 'PieceInfo' || k === 'LastModified' || k === 'Length' || k === 'Filter' || k === 'DecodeParms') continue;
        h.update(`/${k}=`);
        feed(h, v.v[k], visiting, depth + 1);
      }
      h.update('>>');
    }
  };

  const pages: PdfPage[] = pageDicts.map(({ d, res, rotate }, i) => {
    const h = createHash('sha256');
    h.update('contents:'); feed(h, d.v.Contents, new Set(), 0);
    h.update('resources:'); feed(h, res, new Set(), 0);
    h.update(`box:`); feed(h, d.v.MediaBox ?? null, new Set(), 0);
    h.update(`rotate:${rotate}`);
    return { n: i + 1, hash: h.digest('hex'), jpeg: scanPicture(res), rotate: ((rotate % 360) + 360) % 360 };
  });

  /** The largest JPEG among the page's pictures, when it is the page (a scan or a phone-made PDF). */
  function scanPicture(res: PdfValue | undefined): Buffer | null {
    const r = get(res);
    const xo = isDict(r) ? get(r.v.XObject) : undefined;
    if (!isDict(xo)) return null;
    let best: Buffer | null = null;
    for (const v of Object.values(xo.v)) {
      if (!isRef(v)) continue;
      const o = objs.get(v.n);
      if (!o?.stream || !isDict(o.value) || nameOf(o.value.v.Subtype) !== 'Image') continue;
      const f = names(o.value.v.Filter);
      if (f.length !== 1 || f[0] !== 'DCTDecode') continue;
      if (o.stream[0] !== 0xff || o.stream[1] !== 0xd8) continue;
      if (!best || o.stream.length > best.length) best = o.stream;
    }
    return best;
  }

  const infoRef = last(/\/Info\s+(\d+)\s+\d+\s+R/g);
  const info = infoRef ? get({ t: 'ref', n: Number(infoRef[1]), g: 0 }) : undefined;
  const str = (v: PdfValue | undefined) => {
    const x = get(v);
    if (!x || typeof x !== 'object' || Array.isArray(x) || x.t !== 'str') return null;
    const b = x.v;
    return b[0] === 0xfe && b[1] === 0xff ? Buffer.from(b.subarray(2)).swap16().toString('utf16le') : b.toString('latin1');
  };
  return { pages, created: pdfDate(str(isDict(info) ? info.v.CreationDate : undefined) ?? str(isDict(info) ? info.v.ModDate : undefined)), title: (isDict(info) ? str(info.v.Title) : null)?.slice(0, 200) || null };
}

/** "D:20261120193000+01'00'" as an ISO time; null when it is not one. */
export function pdfDate(s: string | null): string | null {
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(String(s ?? '').trim());
  if (!m) return null;
  const [, y, mo = '01', d = '01', h = '00', mi = '00', se = '00', z, zh = '00', zm = '00'] = m;
  const off = z === '+' || z === '-' ? `${z}${zh}:${zm}` : 'Z';
  const t = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${se}${off}`);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Width, height and colour channels of a JPEG (its SOF marker), or null. */
export function jpegInfo(b: Uint8Array): { w: number; h: number; comps: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8], comps: b[i + 9] };
    i += 2 + len;
  }
  return null;
}

/** A tiny PDF with one page per text (tests and the demo): each page draws its text, and may carry a JPEG as its picture. */
export function makePdf(pages: { text: string; jpeg?: Buffer }[], opts: { compress?: boolean; created?: string; font?: string } = {}): Buffer {
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (b: Buffer | string) => { const x = typeof b === 'string' ? Buffer.from(b, 'latin1') : b; parts.push(x); size += x.length; };
  const obj = (n: number, body: string, stream?: Buffer) => {
    offsets[n] = size;
    push(`${n} 0 obj\n${body}\n`);
    if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
    push('endobj\n');
  };
  push('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n');
  const n = pages.length;
  // 1 catalog, 2 pages, 3 font, 4 info, then per page: page, content, (image)
  const pageNums: number[] = [];
  let next = 5;
  const plan = pages.map((p) => { const page = next++; const content = next++; const img = p.jpeg ? next++ : 0; pageNums.push(page); return { ...p, page, content, img }; });
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${pageNums.map((x) => `${x} 0 R`).join(' ')}] >>`);
  obj(3, `<< /Type /Font /Subtype /Type1 /BaseFont /${(opts.font ?? 'Helvetica').replace(/[^A-Za-z-]/g, '')} >>`);
  obj(4, `<< /Producer (Alexandria test) /CreationDate (${opts.created ?? 'D:20261120193000Z'}) >>`);
  for (const p of plan) {
    const lines = p.text.split('\n').map((l) => `(${l.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj T*`).join(' ');
    const draw = Buffer.from(`${p.img ? 'q 595 0 0 842 0 0 cm /Im1 Do Q\n' : ''}BT /F1 18 Tf 26 TL 60 770 Td ${lines} ET`, 'latin1');
    const xo = p.img ? ` /XObject << /Im1 ${p.img} 0 R >>` : '';
    obj(p.page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >>${xo} >> /Contents ${p.content} 0 R >>`);
    const body = opts.compress ? zlib.deflateSync(draw) : draw;
    obj(p.content, `<< /Length ${body.length}${opts.compress ? ' /Filter /FlateDecode' : ''} >>`, body);
    const ji = p.img ? jpegInfo(p.jpeg!) : null;
    if (p.img) obj(p.img, `<< /Type /XObject /Subtype /Image /Width ${ji?.w ?? 8} /Height ${ji?.h ?? 8} /ColorSpace /${ji?.comps === 3 ? 'DeviceRGB' : ji?.comps === 4 ? 'DeviceCMYK' : 'DeviceGray'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg!.length} >>`, p.jpeg!);
  }
  const xref = size;
  push(`xref\n0 ${next}\n0000000000 65535 f \n`);
  for (let i = 1; i < next; i++) push(`${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${next} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}
