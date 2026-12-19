/**
 * Picture helpers for Table Link looks, all open source and run on the server's CPU:
 * - decode PNG (pngjs, MIT) and JPEG (jpeg-js, BSD-3) to RGBA;
 * - find ArUco markers (js-aruco2, MIT; ARUCO_MIP_36h12 dictionary) printed on the mat's four corners, which give the
 *   exact grid corners of a photo taken at an angle;
 * - draw the grid back onto the picture, numbered along its edges, so the vision model reads labeled squares instead
 *   of counting lines far from the camera.
 * Marker ids 0, 1, 2, 3 = front-left, front-right, back-right, back-left grid corner (the marker's middle on the corner).
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let libs: { AR: any; PNG: any; jpeg: any } | null | undefined;
function load() {
  if (libs !== undefined) return libs;
  try {
    libs = { AR: require('js-aruco2/src/aruco.js').AR, PNG: require('pngjs').PNG, jpeg: require('jpeg-js') };
  } catch {
    libs = null; // not installed: looks still work, without markers and the drawn grid
  }
  return libs;
}

export interface Rgba { width: number; height: number; data: Uint8Array }
export type Pt = [number, number];

const MAX_PIXELS = 40_000_000;

export function decode(image: Buffer, mime: string): Rgba | null {
  const L = load();
  if (!L) return null;
  try {
    if (/png/.test(mime) || image.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) {
      const p = L.PNG.sync.read(image);
      return { width: p.width, height: p.height, data: p.data };
    }
    if (/jpe?g/.test(mime) || (image[0] === 0xff && image[1] === 0xd8)) {
      const j = L.jpeg.decode(image, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 512 });
      return { width: j.width, height: j.height, data: j.data };
    }
  } catch { /* a broken or huge picture: read it without help */ }
  return null;
}

export function encodePng(img: Rgba): Buffer {
  const L = load()!;
  const p = new L.PNG({ width: img.width, height: img.height });
  p.data = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  return L.PNG.sync.write(p);
}

/** Shrink so the long side is at most `max` pixels (markers are found faster, models get a sane size). */
export function shrink(img: Rgba, max = 1600): Rgba {
  const k = Math.max(img.width, img.height) / max;
  if (k <= 1) return img;
  const w = Math.round(img.width / k), h = Math.round(img.height / k), out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(img.width - 1, Math.floor(x * k)), sy = Math.min(img.height - 1, Math.floor(y * k));
    out.set(img.data.subarray((sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4), (y * w + x) * 4);
  }
  return { width: w, height: h, data: out };
}

/** Every ArUco marker in the picture: id and middle, in pixels. */
export function findMarkers(img: Rgba): { id: number; at: Pt; side: number }[] {
  const L = load();
  if (!L) return [];
  try {
    const det = new L.AR.Detector({ dictionaryName: 'ARUCO_MIP_36h12' });
    const found = det.detect({ width: img.width, height: img.height, data: img.data });
    return found.map((m: any) => {
      const c = m.corners as { x: number; y: number }[];
      const side = Math.hypot(c[0].x - c[1].x, c[0].y - c[1].y);
      return { id: m.id, at: [c.reduce((s, p) => s + p.x, 0) / 4, c.reduce((s, p) => s + p.y, 0) / 4] as Pt, side };
    });
  } catch {
    return [];
  }
}

/** The grid's corners (front-left, front-right, back-right, back-left) from markers 0-3, or null without all four. */
export function cornersFromMarkers(ms: { id: number; at: Pt }[]): Pt[] | null {
  const pick = [0, 1, 2, 3].map((id) => ms.find((m) => m.id === id)?.at);
  return pick.every(Boolean) ? (pick as Pt[]) : null;
}

/** The SVG of marker `id`, to print (the page offers the four corner markers). */
export function markerSvg(id: number): string | null {
  const L = load();
  if (!L || !Number.isInteger(id) || id < 0 || id > 249) return null;
  return new L.AR.Dictionary('ARUCO_MIP_36h12').generateSVG(id);
}

// ---- drawing ----
const FONT: Record<string, string[]> = {
  '0': ['111', '101', '101', '101', '111'], '1': ['010', '110', '010', '010', '111'], '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'], '4': ['101', '101', '111', '001', '001'], '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'], '7': ['111', '001', '010', '010', '010'], '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
};
type Color = [number, number, number];
function dot(img: Rgba, x: number, y: number, c: Color, a = 1) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  for (let k = 0; k < 3; k++) img.data[i + k] = Math.round(img.data[i + k] * (1 - a) + c[k] * a);
}
function line(img: Rgba, a: Pt, b: Pt, c: Color, width = 2) {
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]));
  for (let s = 0; s <= n; s++) {
    const x = a[0] + ((b[0] - a[0]) * s) / Math.max(1, n), y = a[1] + ((b[1] - a[1]) * s) / Math.max(1, n);
    for (let dx = -width / 2; dx < width / 2; dx++) for (let dy = -width / 2; dy < width / 2; dy++) dot(img, x + dx, y + dy, c, 0.85);
  }
}
function label(img: Rgba, text: string, at: Pt, px: number) {
  const s = Math.max(2, Math.round(px / 5)), w = text.length * 4 * s - s, h = 5 * s;
  const x0 = Math.round(at[0] - w / 2), y0 = Math.round(at[1] - h / 2);
  for (let y = -s; y < h + s; y++) for (let x = -s; x < w + s; x++) dot(img, x0 + x, y0 + y, [255, 255, 255], 0.9);
  [...text].forEach((ch, i) => FONT[ch]?.forEach((row, ry) => [...row].forEach((bit, rx) => {
    if (bit === '1') for (let yy = 0; yy < s; yy++) for (let xx = 0; xx < s; xx++) dot(img, x0 + i * 4 * s + rx * s + xx, y0 + ry * s + yy, [0, 0, 0]);
  })));
}

/**
 * Draw the grid between the four corners (pixels; front-left, front-right, back-right, back-left) onto a copy of the
 * picture: lines every square, column numbers 1.. along the front edge (smaller along the back), row numbers 1.. along the left edge.
 */
export function drawGrid(img: Rgba, corners: Pt[], cols: number, rows: number): Rgba {
  const out: Rgba = { width: img.width, height: img.height, data: new Uint8Array(img.data) };
  const H = toPicture(corners, cols, rows);
  if (!H) return out;
  const c: Color = [255, 220, 0];
  for (let i = 0; i <= cols; i++) line(out, H(i, 0), H(i, rows), c);
  for (let r = 0; r <= rows; r++) line(out, H(0, r), H(cols, r), c);
  const cell = Math.hypot(...(H(1, 0).map((v, k) => v - H(0, 0)[k]) as Pt));
  const px = Math.max(10, Math.min(28, cell * 0.35));
  for (let i = 0; i < cols; i++) { label(out, String(i + 1), H(i + 0.5, -0.45), px); label(out, String(i + 1), H(i + 0.5, rows + 0.35), px * 0.6); }
  for (let r = 0; r < rows; r++) label(out, String(r + 1), H(-0.45, r + 0.5), Math.max(10, Math.min(28, px * (1 - r / (rows * 2)))));
  return out;
}

/** Floor squares (x across, y away from the front) to picture pixels, from the four corners. */
export function toPicture(corners: Pt[], cols: number, rows: number): ((x: number, y: number) => Pt) | null {
  const H = solve([[0, 0], [cols, 0], [cols, rows], [0, rows]], corners);
  if (!H) return null;
  return (x, y) => { const w = H[6] * x + H[7] * y + 1; return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w]; };
}

/** Homography taking 4 src points to 4 dst points (8 x 8 solve). */
export function solve(src: number[][], dst: number[][]): number[] | null {
  const A: number[][] = [], b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-9) return null;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  return b.map((v, i) => v / A[i][i]);
}
