// The app's 3D dice (the dice tray over every roll made in the app, and the tavern's tables): real solids, every face drawn in 3D (a d4 tetrahedron, a d6 cube with pips, a d8
// octahedron, a d10 trapezohedron, a d12 dodecahedron, a d20 icosahedron). Each face is an element placed in space
// with matrix3d; the die drops, tumbles about a random axis and lands with the rolled face towards you, lit from the
// upper left. Pure CSS 3D and a small animation loop, no library. Reduced motion, or html[data-still] (the accessibility addon): the die just appears at
// rest. A device set to plain numbers (lib/dicelook.ts) gets a flat tile with the number.
import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { noMotion, useDiceLook } from '../lib/dicelook.ts';
import './dice3d.css';

type Size = 'sm' | 'md' | 'lg';
const PX: Record<Size, number> = { sm: 26, md: 42, lg: 60 };
type V = [number, number, number];
type M = number[]; // 3 x 3, row-major

const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V): V => mul(a, 1 / Math.hypot(...a));
const mm = (a: M, b: M): M => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]));
const mv = (a: M, v: V): V => [a[0] * v[0] + a[1] * v[1] + a[2] * v[2], a[3] * v[0] + a[4] * v[1] + a[5] * v[2], a[6] * v[0] + a[7] * v[1] + a[8] * v[2]];
/** Rotation about a unit axis (Rodrigues). */
const rot = (u: V, t: number): M => {
  const c = Math.cos(t), s = Math.sin(t), k = 1 - c, [x, y, z] = u;
  return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
};

const PHI = (1 + Math.sqrt(5)) / 2;
function vertsFor(sides: number): V[] {
  const sg = [1, -1];
  if (sides === 4) return [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
  if (sides === 6) return sg.flatMap((a) => sg.flatMap((b) => sg.map((c) => [a, b, c] as V)));
  if (sides === 8) return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  if (sides === 10) {
    const H = 1.15, c = Math.cos(Math.PI / 5), z0 = (H * (1 - c)) / (1 + c);
    const out: V[] = [[0, -H, 0], [0, H, 0]];
    for (let k = 0; k < 5; k++) {
      const a = (k * 2 * Math.PI) / 5, b = a + Math.PI / 5;
      out.push([Math.cos(a), -z0, Math.sin(a)], [Math.cos(b), z0, Math.sin(b)]);
    }
    return out;
  }
  if (sides === 12) {
    const out: V[] = sg.flatMap((a) => sg.flatMap((b) => sg.map((c) => [a, b, c] as V)));
    for (const a of sg) for (const b of sg) out.push([0, a / PHI, b * PHI], [a / PHI, b * PHI, 0], [a * PHI, 0, b / PHI]);
    return out;
  }
  const out: V[] = [];
  for (const a of sg) for (const b of sg) out.push([0, a, b * PHI], [a, b * PHI, 0], [a * PHI, 0, b]);
  return out; // 20: the icosahedron
}

interface Face { pts: [number, number][]; m: string; n: V; e1: V; e2: V; value: number; r: number }
interface Solid { faces: Face[]; half: number }

/** The faces of a convex solid from its corners: every plane through three corners with all the others behind it.
 *  Corners are scaled so the solid fits a unit sphere; everything below is in those units. */
function solidFor(sides: number): Solid {
  const raw = vertsFor(sides);
  const R = Math.max(...raw.map((v) => Math.hypot(...v)));
  const vs = raw.map((v) => mul(v, 1 / R));
  const planes: { n: V; d: number; idx: number[] }[] = [];
  for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) for (let k = j + 1; k < vs.length; k++) {
    let n = cross(sub(vs[j], vs[i]), sub(vs[k], vs[i]));
    if (Math.hypot(...n) < 1e-9) continue;
    n = norm(n);
    let d = dot(n, vs[i]);
    if (d < 0) { n = mul(n, -1); d = -d; }
    if (vs.some((v) => dot(n, v) > d + 1e-6)) continue;
    if (planes.some((p) => dot(p.n, n) > 1 - 1e-6)) continue;
    planes.push({ n, d, idx: vs.map((_, q) => q).filter((q) => Math.abs(dot(n, vs[q]) - d) < 1e-6) });
  }
  const faces: Face[] = planes.map((p) => {
    const ctr = mul(p.idx.reduce((a, q) => add(a, vs[q]), [0, 0, 0] as V), 1 / p.idx.length);
    // The face's "up" (CSS -y) points at its first corner, so numbers sit upright (a d10 kite points at its pole).
    let e2 = mul(norm(sub(vs[p.idx[0]], ctr)), -1);
    let e1 = cross(e2, p.n);
    const around = (a: V, b: V) => p.idx.map((q) => { const d = sub(vs[q], ctr); return [dot(d, a), dot(d, b)] as [number, number]; })
      .map((xy, q) => ({ xy, q, a: Math.atan2(xy[1], xy[0]) })).sort((x, y) => x.a - y.a);
    let order = around(e1, e2);
    if (sides === 6) {
      // A cube face sits square: "up" points at the middle of an edge, so the pips line up with it.
      const mid = mul(add(vs[p.idx[order[0].q]], vs[p.idx[order[1].q]]), 0.5);
      e2 = mul(norm(sub(mid, ctr)), -1);
      e1 = cross(e2, p.n);
      order = around(e1, e2);
    }
    const pts = order.map((o) => o.xy);
    const m = [...e1, 0, ...e2, 0, ...p.n, 0].join(',');
    return { pts, m: `${m}|${ctr.join(',')}`, n: p.n, e1, e2, value: 0, r: Math.max(...pts.map((xy) => Math.hypot(...xy))) };
  });
  // Numbers: opposite faces add up to sides + 1, as on real dice.
  let next = 1;
  for (const f of faces) {
    if (f.value) continue;
    f.value = next++;
    const opp = faces.find((g) => !g.value && dot(g.n, f.n) < -1 + 1e-6);
    if (opp) opp.value = faces.length + 1 - f.value;
  }
  if (new Set(faces.map((f) => f.value)).size !== faces.length) faces.forEach((f, i) => { f.value = i + 1; });
  return { faces, half: Math.max(...faces.map((f) => f.r)) };
}
const CACHE = new Map<number, Solid>();
const solid = (sides: number) => { if (!CACHE.has(sides)) CACHE.set(sides, solidFor(sides)); return CACHE.get(sides)!; };
/** Which solids exist; other dice (d100 and odd ones) are drawn as a d20 with their number. */
export const solidSides = (sides: number) => ([4, 6, 8, 10, 12, 20].includes(sides) ? sides : 20);

/** Pips on a d6 face, as positions on a 3 x 3 grid. */
const PIPS: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const LIGHT = norm([-0.45, -0.7, 0.75]);
const tilt = (k: number): M => mm(rot([1, 0, 0], -0.32 * k), rot([0, 1, 0], 0.38 * k));
/** A d20's faces are so close together that the full tilt would turn a neighbour towards you instead of the rolled one. */
const TILT = tilt(1), TILT20 = tilt(0.4);
const seedOf = (s: string) => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; };

export function Die3D({ sides, v, size = 'md', rollKey = '', on, onClick, loaded, label }: { sides: number; v: number; size?: Size; rollKey?: string; on?: boolean; onClick?: () => void; loaded?: boolean; label: string }) {
  const px = PX[size];
  const plain = useDiceLook() === 'plain';
  const kind = solidSides(sides);
  const sol = solid(kind);
  const scale = px * 0.46; // pixels per unit: the solid spans about 92% of the box
  const body = useRef<HTMLSpanElement>(null);
  const shadow = useRef<HTMLSpanElement>(null);
  const faceEls = useRef<(HTMLSpanElement | null)[]>([]);
  // The face that shows the roll: for dice bigger than the solid (d100), any face, with the number written on it.
  const shown = useMemo(() => sol.faces.find((f) => f.value === v) ?? sol.faces[0], [sol, v]);
  const rest = useMemo<M>(() => mm(kind === 20 ? TILT20 : TILT, [...shown.e1, ...shown.e2, ...shown.n]), [shown, kind]);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const paint = (r: M, lift: number) => {
      el.style.transform = `translateY(${-lift * px}px) matrix3d(${r[0]},${r[3]},${r[6]},0,${r[1]},${r[4]},${r[7]},0,${r[2]},${r[5]},${r[8]},0,0,0,0,1)`;
      sol.faces.forEach((f, i) => { const n = mv(r, f.n); const fe = faceEls.current[i]; if (fe) fe.style.filter = `brightness(${(0.5 + 0.6 * Math.max(0, dot(n, LIGHT))).toFixed(3)})`; });
      if (shadow.current) { shadow.current.style.opacity = String(Math.max(0.15, 1 - lift * 0.45)); shadow.current.style.transform = `scale(${Math.max(0.35, 1 - lift * 0.3)})`; }
    };
    if (noMotion()) { paint(rest, 0); return; }
    const r0 = seedOf(rollKey), r1 = seedOf(`${rollKey}~`), r2 = seedOf(`~${rollKey}`);
    const axis = norm([r0 - 0.5, r1 - 0.5, r2 - 0.5 || 0.1]);
    const turns = (2.2 + r0 * 1.6) * Math.PI * 2;
    const delay = r1 * 140, dur = 1050;
    let start = 0, raf = 0;
    const tick = (now: number) => {
      if (!start) start = now;
      const t = Math.min(1, Math.max(0, (now - start - delay) / dur));
      const spin = 1 - Math.pow(1 - t, 3);
      // Drop for the first 55%, one bounce, then rest.
      const lift = t < 0.55 ? 0.9 * (1 - (t / 0.55) ** 2) : t < 0.85 ? 0.22 * Math.sin(((t - 0.55) / 0.3) * Math.PI) : 0;
      paint(mm(rest, rot(axis, turns * (1 - spin))), lift);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [rollKey, rest, sol, px, plain]);
  const style = { '--px': `${px}px`, '--s': `${scale}px` } as CSSProperties;
  const content = plain ? <span aria-hidden="true">{v}</span> : (
    <>
      <span ref={shadow} className="tv3-shadow" aria-hidden="true" />
      <span ref={body} className="tv3-body" aria-hidden="true">
        {sol.faces.map((f, i) => {
          // Each face is an element the size of its own outline, drawn by an SVG polygon (no clip-path: it breaks
          // in 3D in some browsers), centred on the outline's box and placed in space by matrix3d.
          const xs = f.pts.map((p) => p[0]), ys = f.pts.map((p) => p[1]);
          const x0 = Math.min(...xs), y0 = Math.min(...ys), bw = Math.max(...xs) - x0, bh = Math.max(...ys) - y0;
          const cx = x0 + bw / 2, cy = y0 + bh / 2;
          const [rot3, c0] = f.m.split('|');
          const ctr = c0.split(',').map(Number);
          const t = [0, 1, 2].map((k) => ((ctr[k] + f.e1[k] * cx + f.e2[k] * cy) * scale).toFixed(2)).join(',');
          const w = bw * scale, h = bh * scale;
          const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='${x0} ${y0} ${bw} ${bh}' preserveAspectRatio='none'><defs><radialGradient id='g' cx='50%' cy='45%' r='70%'><stop offset='0' stop-color='%23fffaf0'/><stop offset='0.6' stop-color='%23efe3c6'/><stop offset='1' stop-color='%23d6c398'/></radialGradient></defs><polygon points='${f.pts.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`).join(' ')}' fill='url(%23g)' stroke='%23b9a06c' stroke-width='${(0.02).toFixed(3)}' stroke-linejoin='round'/></svg>`;
          // The number sits on the face's centre (the middle of its corners), not the middle of its box.
          const lx = ((0 - x0) / bw) * 100, ly = ((0 - y0) / bh) * 100;
          return (
            <span key={i} ref={(e) => { faceEls.current[i] = e; }} className={`tv3-face${kind === 6 ? ' pips' : ''}`}
              style={{ width: w, height: h, marginLeft: -w / 2, marginTop: -h / 2, backgroundImage: `url("data:image/svg+xml,${svg.replace(/"/g, "'").replace(/</g, '%3C').replace(/>/g, '%3E')}")`, transform: `matrix3d(${rot3},${t},1)` }}>
              {kind === 6 ? Array.from({ length: 9 }, (_, q) => <i key={q} className={PIPS[f === shown ? Math.min(6, Math.max(1, v)) : f.value]?.includes(q) ? 'pip' : ''} />)
                : <b style={{ left: `${lx}%`, top: `${ly}%`, fontSize: Math.max(7, f.r * scale * (kind === 4 ? 0.7 : kind === 20 ? 0.62 : 0.55)) }}>{f === shown ? v : f.value}</b>}
            </span>
          );
        })}
      </span>
    </>
  );
  const cls = `tv3 ${size}${on ? ' on' : ''}${loaded ? ' loaded' : ''}${plain ? ' plain' : ''} d${kind}`;
  if (onClick) return <button type="button" className={cls} style={style} aria-pressed={!!on} aria-label={`${label}${on ? ', picked to re-roll' : ''}`} onClick={onClick}>{content}</button>;
  return <span className={cls} style={style} role="img" aria-label={label}>{content}</span>;
}
