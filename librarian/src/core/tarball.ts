// Addon packages (.alxaddon) are gzip'd tar files (ustar). Small and in memory: an addon is a few megabytes at most.
// Reading is strict on purpose: regular files only, no absolute paths, no "..", no links, so a package can never
// write outside the folder it is unpacked into.
import zlib from 'node:zlib';

export interface TarFile { name: string; data: Buffer }

const octal = (n: number, len: number) => n.toString(8).padStart(len - 1, '0') + '\0';

function header(name: string, size: number): Buffer {
  const b = Buffer.alloc(512);
  let prefix = '';
  let nm = name;
  if (Buffer.byteLength(nm) > 100) {
    let at = -1;
    for (let i = nm.length - 1; i > 0; i--) if (nm[i] === '/' && i <= 155 && nm.length - i - 1 <= 100) { at = i; break; }
    if (at < 0) throw new Error(`path too long for a package: ${name}`);
    prefix = nm.slice(0, at);
    nm = nm.slice(at + 1);
  }
  b.write(nm, 0, 100);
  b.write(octal(0o644, 8), 100);
  b.write(octal(0, 8), 108);
  b.write(octal(0, 8), 116);
  b.write(octal(size, 12), 124);
  b.write(octal(0, 12), 136); // mtime 0: the same files make the same package (same sha256)
  b.write('        ', 148);
  b.write('0', 156);
  b.write('ustar\0', 257);
  b.write('00', 263);
  b.write(prefix, 345, 155);
  let sum = 0;
  for (const x of b) sum += x;
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return b;
}

/** Files (sorted by name) to a .tar.gz buffer. */
export function packTarGz(files: TarFile[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    parts.push(header(f.name, f.data.length), f.data);
    const pad = (512 - (f.data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts), { level: 9 });
}

export const safeName = (n: string) => !!n && !n.startsWith('/') && !n.includes('\\') && !n.includes('\0') && n.split('/').every((s) => s && s !== '.' && s !== '..');

/** A .tar.gz buffer to its files. Throws on anything that is not a plain file with a safe relative path. */
export function unpackTarGz(buf: Buffer, maxBytes = 64 * 1024 * 1024): TarFile[] {
  let tar: Buffer;
  try { tar = zlib.gunzipSync(buf, { maxOutputLength: maxBytes }); } catch (e: any) { throw new Error(`not a package (gzip): ${e.message}`); }
  const out: TarFile[] = [];
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const str = (a: number, l: number) => h.subarray(a, a + l).toString('utf8').replace(/\0.*$/s, '');
    const name = (str(345, 155) ? `${str(345, 155)}/` : '') + str(0, 100);
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    if (!Number.isFinite(size) || size < 0) throw new Error(`bad size for ${name}`);
    off += 512;
    if (type === '5') { off += Math.ceil(size / 512) * 512; continue; } // folders are implied by file paths
    if (type !== '0' && type !== '\0') throw new Error(`${name}: only plain files are allowed in a package`);
    const clean = name.replace(/^\.\//, '');
    if (!safeName(clean)) throw new Error(`unsafe path in package: ${name}`);
    if (off + size > tar.length) throw new Error(`${name} is cut short`);
    out.push({ name: clean, data: Buffer.from(tar.subarray(off, off + size)) });
    off += Math.ceil(size / 512) * 512;
  }
  return out;
}
