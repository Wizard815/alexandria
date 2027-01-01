// The tagger's maths, kept apart from the database so tests can check it alone.
//
// Zero-shot: CLAP puts a track and a line of text ("calm music for resting by a campfire") in the same space, so their
// cosine says how well the words fit. Raw cosines are small and differ from tag to tag, so each tag is judged against
// the library: a track is "calm" when it is clearly calmer than the library's usual track. z is how many spreads above
// the library's mean the track sits, and sure(z) turns that into a 0..1 sureness.
//
// Learned: once the GM has fixed a tag on enough tracks (MIN_YES yes and MIN_NO no), a small logistic regression is
// trained for that tag on the track's vector plus its zero-shot z. It starts from the zero-shot answer and only moves
// as far as the GM's fixes push it, so a few fixes never throw the whole tag off.

export const APPLY = 0.7;
export const MAYBE = 0.4;
export const MIN_YES = 5;
export const MIN_NO = 5;

// z = 1.5 (clearly above the library) gives about 0.79, z = 0.7 about 0.5, the library's mean about 0.23.
const Z_GAIN = 1.7;
const Z_BIAS = -1.2;

export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
export const sure = (z: number) => sigmoid(Z_GAIN * z + Z_BIAS);

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

export function unit(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  const n = Math.hypot(...Array.from(v)) || 1;
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** Mean and spread of a list (the spread never below `floor`, so a library of near-equal tracks does not blow up). */
export function stats(xs: number[], floor = 0.01): { mean: number; sd: number } {
  if (!xs.length) return { mean: 0, sd: floor };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
  return { mean, sd: Math.max(floor, Math.sqrt(v)) };
}

/** A trained head: p = sigmoid(b + a·z + w·vector). */
export interface Head { b: number; a: number; w: Float32Array }

export const headP = (h: Head, z: number, vec: ArrayLike<number>) => sigmoid(h.b + h.a * z + dot(h.w, vec));

/**
 * Train one tag's head on the GM's fixes. Starts at the zero-shot answer (a = Z_GAIN, b = Z_BIAS, w = 0) and is held
 * near it (the pull is `lambda`), so it bends towards the fixes without forgetting what the words meant.
 */
export function trainHead(rows: { z: number; vec: ArrayLike<number>; yes: boolean }[], o: { steps?: number; rate?: number; lambda?: number } = {}): Head & { accuracy: number } {
  const dims = rows[0]?.vec.length ?? 0;
  const h: Head = { b: Z_BIAS, a: Z_GAIN, w: new Float32Array(dims) };
  const steps = o.steps ?? 300, rate = o.rate ?? 0.5, lambda = o.lambda ?? 0.02;
  const n = rows.length || 1;
  // Yes and no count the same however many of each the GM gave.
  const yes = rows.filter((r) => r.yes).length, no = rows.length - yes;
  const weight = (r: { yes: boolean }) => (r.yes ? rows.length / (2 * Math.max(1, yes)) : rows.length / (2 * Math.max(1, no)));
  const gw = new Float32Array(dims);
  for (let s = 0; s < steps; s++) {
    let gb = 0, ga = 0;
    gw.fill(0);
    for (const r of rows) {
      const e = (headP(h, r.z, r.vec) - (r.yes ? 1 : 0)) * weight(r);
      gb += e; ga += e * r.z;
      for (let i = 0; i < dims; i++) gw[i] += e * r.vec[i];
    }
    h.b -= rate * (gb / n + lambda * (h.b - Z_BIAS));
    h.a -= rate * (ga / n + lambda * (h.a - Z_GAIN));
    for (let i = 0; i < dims; i++) h.w[i] -= rate * (gw[i] / n + lambda * h.w[i]);
  }
  const right = rows.filter((r) => (headP(h, r.z, r.vec) >= 0.5) === r.yes).length;
  return { ...h, accuracy: rows.length ? right / rows.length : 0 };
}

export function headToBlob(h: Head): Uint8Array {
  const f = new Float32Array(2 + h.w.length);
  f[0] = h.b; f[1] = h.a; f.set(h.w, 2);
  return new Uint8Array(f.buffer.slice(0));
}
export function headFromBlob(b: Uint8Array): Head {
  const f = new Float32Array(b.byteLength / 4);
  new Uint8Array(f.buffer).set(b);
  return { b: f[0], a: f[1], w: f.slice(2) };
}

/** How unsure the tagger is about a track: the number of tags in the maybe band, then how close the nearest is to the middle. */
export function doubt(ps: number[]): number {
  let maybes = 0, closest = 1;
  for (const p of ps) {
    if (p >= MAYBE && p < APPLY) maybes++;
    closest = Math.min(closest, Math.abs(p - (MAYBE + APPLY) / 2));
  }
  return maybes + (1 - closest);
}
