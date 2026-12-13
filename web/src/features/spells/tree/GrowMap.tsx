// Copied from Wizard815/DND-Spell-Tree src/tree/GrowMap.tsx by scripts/sync-alexandria.sh: change it there.
// The character's own growing tree, for the Weaving bench. The character sits
// at the centre with the spells they started with (or were taught any other
// way) on a ring around them, grouped by school. Each spell they wove
// sprouts between the two spells that made it, one step further out, so no
// two characters grow the same shape. Found recipes not yet learned show
// dashed; a study in progress shows its share filled. Tap a spell to open it.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ELEMENT_COLOR, SCHOOL_COLOR } from './treeCss.ts';
import { STATUS_LABEL } from './TreeGraph.tsx';
import type { BenchState, TreeSpell } from './types.ts';

export const GROW_CSS = `
.gm { position: relative; border: 1px solid var(--line); border-radius: 14px; background: radial-gradient(120% 100% at 50% 45%, #2a2360, #14112a 70%); overflow: hidden; }
.gm-box { overflow: auto; height: clamp(360px, 64vh, 760px); touch-action: pan-x pan-y; -webkit-overflow-scrolling: touch; }
.gm-box svg { display: block; margin: auto; }
.gm-tools { position: absolute; right: 8px; top: 8px; display: flex; gap: 6px; z-index: 1; }
.gm-tools button { min-width: 40px; min-height: 40px; border-radius: 10px; border: 1px solid #6a63a0; background: rgba(20,17,42,.85); color: #efe8d6; font: inherit; font-size: 18px; cursor: pointer; }
.gm-tools button:focus-visible { outline: 2px solid #f2c14e; outline-offset: 2px; }
.gm-key { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: #cfc8e6; padding: 6px 10px 8px; border-top: 1px solid #3a3470; }
.gm-key i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 4px; vertical-align: -1px; }
.gm g[role="button"] { cursor: pointer; outline: none; }
.gm g[role="button"]:focus-visible circle.gm-hit { stroke: #f2c14e; stroke-width: 2; stroke-opacity: 1; }
.gm-empty { color: #cfc8e6; text-align: center; padding: 40px 16px; margin: 0; }
`;

const colorOf = (s: TreeSpell) => ELEMENT_COLOR[s.lines[0]] ?? SCHOOL_COLOR[s.school] ?? SCHOOL_COLOR.Others;
const esc = (t: string) => (t.length > 22 ? `${t.slice(0, 21)}…` : t);

interface Node { id: string; x: number; y: number; d: number; root: boolean }

/** Lay out the growing tree: roots on a ring around (0, 0), each woven spell one step past its further parent, between the two. */
export function growLayout(roots: TreeSpell[], found: { aId?: string; bId?: string; cId?: string; spellId: string }[]) {
  const R0 = Math.max(130, (roots.length * 62) / (2 * Math.PI));
  const STEP = 105;
  const P = new Map<string, Node>();
  roots.forEach((s, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, roots.length);
    P.set(s.id, { id: s.id, x: Math.cos(a) * R0, y: Math.sin(a) * R0, d: R0, root: true });
  });
  const edges: { from: string; to: string }[] = [];
  const twins = new Map<string, number>();
  // A recipe can only sprout once both parents are placed: go round until nothing more places (parents found later).
  let left = found.filter((f) => f.aId && f.bId);
  for (let pass = 0; pass < 12 && left.length; pass++) {
    const next: typeof left = [];
    for (const f of left) {
      const pa = P.get(f.aId!), pb = P.get(f.bId!);
      if (!pa || !pb) { next.push(f); continue; }
      edges.push({ from: f.aId!, to: f.spellId });
      if (f.bId !== f.aId) edges.push({ from: f.bId!, to: f.spellId });
      if (f.cId && P.has(f.cId)) edges.push({ from: f.cId, to: f.spellId });
      if (P.has(f.spellId)) continue;
      let mx = pa.x / pa.d + pb.x / pb.d, my = pa.y / pa.d + pb.y / pb.d;
      let len = Math.hypot(mx, my);
      if (len < 0.2) { const a = Math.atan2(pa.y, pa.x) + Math.PI / 2; mx = Math.cos(a); my = Math.sin(a); len = 1; }
      const d = Math.max(pa.d, pb.d) + STEP;
      // Several spells from the same two parents fan out around the one direction instead of landing on one spot.
      const k = [f.aId, f.bId].sort().join('+');
      const n = (twins.get(k) ?? 0); twins.set(k, n + 1);
      if (n) { const a = Math.atan2(my, mx) + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * (70 / d); mx = Math.cos(a); my = Math.sin(a); len = 1; }
      P.set(f.spellId, { id: f.spellId, x: (mx / len) * d, y: (my / len) * d, d, root: false });
    }
    if (next.length === left.length) break;
    left = next;
  }
  // Keep sprouts apart: push overlapping ones along their ring; roots stay put.
  const ns = [...P.values()];
  const MIN = 62;
  for (let it = 0; it < 60; it++) for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
    const A = ns[i], B = ns[j];
    const dx = B.x - A.x, dy = B.y - A.y, dd = Math.hypot(dx, dy) || 0.01;
    if (dd >= MIN) continue;
    const k = (MIN - dd) / 2 / dd;
    if (!A.root) { A.x -= dx * k; A.y -= dy * k; }
    if (!B.root) { B.x += dx * k; B.y += dy * k; }
    for (const N of [A, B]) if (!N.root) { const l = Math.hypot(N.x, N.y) || 1; N.x = (N.x / l) * N.d; N.y = (N.y / l) * N.d; }
  }
  return { nodes: P, edges, R0 };
}

export default function GrowMap({ spells, bench, sel, onPick, dim }: { spells: TreeSpell[]; bench: BenchState | null; sel: string | null; onPick: (id: string) => void; dim?: (s: TreeSpell) => boolean }) {
  const byId = useMemo(() => new Map(spells.map((s) => [s.id, s])), [spells]);
  const found = useMemo(() => (bench?.found ?? []).filter((f) => byId.has(f.spellId)), [bench, byId]);
  const woven = useMemo(() => new Set(found.filter((f) => f.aId).map((f) => f.spellId)), [found]);
  // A level-up recipe grew from no spell: it sits with the roots, dashed, until it is learned.
  const picked = useMemo(() => new Set(found.filter((f) => f.pick).map((f) => f.spellId)), [found]);
  // A spell a GM recipe teaches sprouts from the known spells the recipe names, the same way a woven one does.
  const taught = useMemo(() => {
    const byName = new Map(spells.map((s) => [s.name.toLowerCase(), s]));
    const out: { aId: string; bId: string; spellId: string }[] = [];
    for (const s of spells) {
      if (woven.has(s.id) || s.status === 'dark' || s.status === 'hidden' || !s.from.length) continue;
      const ps = s.from.map((n) => byName.get(n.toLowerCase())).filter((p): p is TreeSpell => !!p && p.id !== s.id && (p.status === 'known' || p.status === 'gift'));
      if (ps.length) out.push({ aId: ps[0].id, bId: (ps[1] ?? ps[0]).id, spellId: s.id });
    }
    return out;
  }, [spells, woven]);
  const sprouts = useMemo(() => [...found.filter((f) => f.aId), ...taught], [found, taught]);
  // Roots: what the character has that nothing on the map grew (their first spells, gifts), by school then level.
  const roots = useMemo(() => {
    const grown = new Set(taught.map((t) => t.spellId));
    // A spell a scroll opens connects to nothing yet: it sits with the roots, dashed, until it is learned.
    const scroll = (s: TreeSpell) => (s.status === 'learn' || s.status === 'locked') && /^Scroll: /.test(s.from[0] ?? '');
    return spells.filter((s) => (s.status === 'known' || s.status === 'gift' || s.status === 'studying' || s.status === 'stopped' || scroll(s) || picked.has(s.id)) && !woven.has(s.id) && !grown.has(s.id))
      .sort((a, b) => a.school.localeCompare(b.school) || a.level - b.level || a.name.localeCompare(b.name));
  }, [spells, woven, taught, picked]);
  const { nodes, edges, R0 } = useMemo(() => growLayout(roots, sprouts), [roots, sprouts]);
  const [zoom, setZoom] = useState(1);
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const size = () => setW(el.clientWidth);
    const ro = new ResizeObserver(size);
    ro.observe(el);
    size();
    return () => ro.disconnect();
  }, []);

  const ns = [...nodes.values()];
  // Room for the labels, which run sideways off each spell.
  const padX = 210, padY = 70;
  const xs = ns.map((p) => p.x), ys = ns.map((p) => p.y);
  const x1 = Math.min(...xs, -R0) - padX, x2 = Math.max(...xs, R0) + padX, y1 = Math.min(...ys, -R0) - padY, y2 = Math.max(...ys, R0) + padY;
  const vw = x2 - x1, vh = y2 - y1;
  // Labels stay readable: on a small screen the tree is drawn larger than the box and the box scrolls, centred on you.
  // The whole tree fits the box when it can; past that a floor keeps the names readable, and the box scrolls.
  const maxH = Math.max(360, Math.min(760, (typeof window === 'undefined' ? 900 : window.innerHeight) * 0.64));
  const fit = Math.min(1, w / vw, maxH / vh);
  const scale = Math.max(fit, w < 600 ? 0.9 : 0.5) * zoom;
  const sw = vw * scale, sh = vh * scale;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.scrollLeft = -x1 * scale - el.clientWidth / 2;
    el.scrollTop = -y1 * scale - el.clientHeight / 2;
  }, [x1, y1, scale]);

  if (!roots.length && !sprouts.length) return <div className="gm"><style>{GROW_CSS}</style><p className="gm-empty">Your tree grows from the spells you know. Learn a cantrip or a 1st-level spell, then weave two on the Weaving bench.</p></div>;

  const curve = (a: Node, b: Node) => { const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; return `M${a.x} ${a.y} Q ${mx * 0.92} ${my * 0.92} ${b.x} ${b.y}`; };
  const rings = [...new Set(ns.map((p) => Math.round(p.d)))];
  const key = (id: string) => (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(id); } };
  return (
    <div className="gm">
      <style>{GROW_CSS}</style>
      <div className="gm-tools">
        <button type="button" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.5, +(z / 1.25).toFixed(2)))}>−</button>
        <button type="button" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(3, +(z * 1.25).toFixed(2)))}>+</button>
      </div>
      <div className="gm-box" ref={box} style={{ height: Math.max(300, Math.min(maxH, Math.ceil(sh) + 4)) }}>
        <svg width={sw} height={sh} viewBox={`${x1} ${y1} ${vw} ${vh}`} role="group" aria-label={`Your spell tree: ${sprouts.length} spell${sprouts.length === 1 ? '' : 's'} grown from ${roots.length} you started with`}>
          {rings.map((d) => <circle key={d} r={d} fill="none" stroke="#efe8d6" strokeOpacity={0.06} />)}
          {roots.map((s) => { const p = nodes.get(s.id)!; return <line key={`r${s.id}`} x1={0} y1={0} x2={p.x} y2={p.y} stroke="#3a3470" strokeWidth={1.5} opacity={0.7} />; })}
          {edges.map((e, i) => { const a = nodes.get(e.from), b = nodes.get(e.to), t = byId.get(e.to); return a && b && t ? <path key={i} d={curve(a, b)} fill="none" stroke={colorOf(t)} strokeWidth={2.6} opacity={t.status === 'known' || t.status === 'gift' ? 0.85 : 0.45} strokeDasharray={t.status === 'known' || t.status === 'gift' ? undefined : '6 6'} /> : null; })}
          <circle r={28} fill="#f2c14e" opacity={0.2} /><circle r={16} fill="#f2c14e" />
          <text y={46} textAnchor="middle" fontSize={15} fill="#f2c14e">You</text>
          {ns.map((p) => {
            const s = byId.get(p.id);
            if (!s) return null;
            const have = s.status === 'known' || s.status === 'gift';
            const rr = p.root ? 10 : 12;
            const c = colorOf(s);
            const fill = have ? (p.root ? '#3a3470' : c) : '#120f26';
            const stroke = sel === s.id ? '#ffffff' : have && !p.root ? '#f2c14e' : c;
            const leftSide = p.x < -4;
            const pct = s.study ? Math.max(0, Math.min(1, s.study.banked / Math.max(1, s.study.needed))) : 0;
            return (
              <g key={s.id} role="button" tabIndex={0} aria-pressed={sel === s.id} aria-label={`${s.name}, ${s.level ? `Level ${s.level}` : 'Cantrip'}, ${STATUS_LABEL[s.status]}`}
                onClick={() => onPick(s.id)} onKeyDown={key(s.id)} opacity={dim?.(s) ? 0.3 : 1}>
                <title>{`${s.name}: ${s.level ? `level ${s.level}` : 'cantrip'} ${s.school}${s.lines[0] ? `, ${s.lines[0]}` : ''} · ${STATUS_LABEL[s.status]}`}</title>
                <circle className="gm-hit" cx={p.x} cy={p.y} r={24} fill="transparent" stroke="transparent" />
                <circle cx={p.x} cy={p.y} r={rr} fill={fill} stroke={stroke} strokeWidth={sel === s.id ? 4 : p.root ? 2 : 3} strokeDasharray={have || s.study ? undefined : '4 3'} />
                {s.study && <circle cx={p.x} cy={p.y} r={rr + 6} fill="none" stroke="#f2c14e" strokeWidth={3} strokeDasharray={`${2 * Math.PI * (rr + 6) * pct} 999`} transform={`rotate(-90 ${p.x} ${p.y})`} />}
                {have && !p.root && <circle cx={p.x} cy={p.y} r={rr + 6} fill="none" stroke="#f2c14e" strokeOpacity={0.25} />}
                <text x={p.x + (leftSide ? -rr - 8 : rr + 8)} y={p.y + 5} fontSize={15} fill={p.root ? '#cfc8e6' : have ? '#efe8d6' : '#b9b1d6'} textAnchor={leftSide ? 'end' : 'start'}
                  style={{ paintOrder: 'stroke', stroke: '#14112a', strokeWidth: 4 }}>
                  {esc(s.name)}<tspan fill="#9d95c4" fontSize={13}>{s.level ? ` L${s.level}` : ''}</tspan>
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="gm-key" aria-hidden="true">
        <span><i style={{ background: '#3a3470', border: '2px solid #b9b1d6' }} />Where you started</span>
        <span><i style={{ background: '#f2c14e' }} />Woven and learned</span>
        <span><i style={{ border: '2px dashed #b9b1d6' }} />Recipe or scroll found, not learned</span>
      </div>
    </div>
  );
}
