// The square or hex grid on Alexandria's own map (features/battlemap/grid.ts on the server), and its tokens ("pieces").
// The grid lives in cells: `cols` across the picture, rows from the picture's shape. Hex sizes match the server:
// one step across is 1 (pointy-top hexes are 1 wide, flat-top columns are 1 apart), hex (0,0) in the top left corner.
import { useEffect, useMemo, useState } from 'react';
import { useLoad, useWorld } from './world.tsx';
import { Field } from '../ui/index.tsx';
import type { Mark } from '../pages/player/mapParts.tsx';

export type GridKind = 'none' | 'square' | 'hex-pointy' | 'hex-flat';
export interface MapGrid { mapId: string; pic: string; kind: GridKind; cols: number; offX: number; offY: number; feet: number; aspect: number; opacity: number; players: boolean; hidden?: boolean }
export type Side = 'friend' | 'foe' | 'neutral';
export interface Piece { side: Side; size: number; account: string | null }

export const GRID_KINDS: [GridKind, string][] = [['none', 'No grid'], ['square', 'Squares'], ['hex-pointy', 'Hexes, point up'], ['hex-flat', 'Hexes, flat side up']];
export const SIZES: [number, string][] = [[0.5, 'Tiny'], [1, 'Small or Medium'], [2, 'Large'], [3, 'Huge'], [4, 'Gargantuan']];
export const SIDE_LABEL: Record<Side, string> = { friend: 'Party', foe: 'Enemy', neutral: 'Neutral' };

/** The grid of one map picture, live. */
export function useMapGrid(mapId: string, pic: string) {
  const { w } = useWorld();
  return useLoad<MapGrid | null>(() => w.call('GET', `/battlemap/grid?map=${encodeURIComponent(mapId)}&pic=${encodeURIComponent(pic)}`).catch(() => null), [w, mapId, pic], ['map-grid']);
}

const R3 = Math.sqrt(3);
const hexSize = (k: 'hex-pointy' | 'hex-flat') => (k === 'hex-pointy' ? 1 / R3 : 2 / 3);
function hexCenter(k: 'hex-pointy' | 'hex-flat', q: number, r: number) {
  const z = hexSize(k);
  const o = k === 'hex-pointy' ? { x: 0.5, y: z } : { x: z, y: (R3 / 2) * z };
  return k === 'hex-pointy' ? { x: o.x + z * (R3 * q + (R3 / 2) * r), y: o.y + z * 1.5 * r } : { x: o.x + z * 1.5 * q, y: o.y + z * ((R3 / 2) * q + R3 * r) };
}

/** The grid lines as one SVG path, in cells (before the offset). */
export function gridPath(g: Pick<MapGrid, 'kind' | 'cols' | 'aspect'>): string {
  const cols = g.cols, rows = g.cols / g.aspect;
  const out: string[] = [];
  const f = (n: number) => Math.round(n * 1000) / 1000;
  if (g.kind === 'square') {
    for (let i = -1; i <= Math.ceil(cols) + 1; i++) out.push(`M${i} -1V${f(rows + 1)}`);
    for (let j = -1; j <= Math.ceil(rows) + 1; j++) out.push(`M-1 ${j}H${f(cols + 1)}`);
    return out.join('');
  }
  if (g.kind !== 'hex-pointy' && g.kind !== 'hex-flat') return '';
  const k = g.kind, z = hexSize(k);
  const corners = Array.from({ length: 6 }, (_, i) => { const a = (Math.PI / 180) * (60 * i - (k === 'hex-pointy' ? 30 : 0)); return [z * Math.cos(a), z * Math.sin(a)]; });
  const span = Math.ceil(cols + rows * 2) + 4;
  for (let q = -span; q <= span; q++) for (let r = -span; r <= span; r++) {
    const c = hexCenter(k, q, r);
    if (c.x < -1 || c.y < -1 || c.x > cols + 1 || c.y > rows + 1) continue;
    out.push(`M${corners.map(([x, y]) => `${f(c.x + x)} ${f(c.y + y)}`).join('L')}Z`);
  }
  return out.join('');
}

/** The grid drawn over the map picture (under the marks). */
export function GridLayer({ grid }: { grid: MapGrid | null | undefined }) {
  const d = useMemo(() => (grid && grid.kind !== 'none' ? gridPath(grid) : ''), [grid?.kind, grid?.cols, grid?.aspect]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!grid || grid.kind === 'none' || grid.hidden || !d) return null;
  const rows = grid.cols / grid.aspect;
  const a = Math.max(0.05, Math.min(1, grid.opacity));
  return (
    <svg data-testid="map-grid" data-kind={grid.kind} aria-hidden="true" viewBox={`0 0 ${grid.cols} ${rows}`} preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
      <g transform={`translate(${-grid.offX} ${-grid.offY})`} fill="none">
        <path d={d} stroke={`rgba(10,12,18,${a})`} strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
        <path d={d} stroke={`rgba(237,227,207,${a})`} strokeWidth={1} vectorEffect="non-scaling-stroke" />
      </g>
    </svg>
  );
}

/** Pieces drawn like VTT tokens: the mark layer reads data.token. Size is a share of the map's width. */
export function withPieces(marks: Mark[], grid: MapGrid | null | undefined): Mark[] {
  const cols = grid && grid.kind !== 'none' ? grid.cols : 24;
  return marks.map((m) => {
    const p = (m.data as any).piece as Piece | undefined;
    if (!p || m.data.token) return m;
    const disposition = p.side === 'friend' ? 1 : p.side === 'foe' ? -1 : 0;
    return { ...m, data: { ...m.data, token: { scene: '', id: m.id, actor: null, account: p.account, size: (p.size || 1) / cols, disposition, player: !!p.account } } };
  });
}
export const pieceOf = (m: Mark): Piece | null => ((m.data as any).piece as Piece | undefined) ?? null;

/** GM: the grid's settings, shown live on the map while they change. */
export function GridPanel({ grid, aspect, onDraft, onSave, busy }: { grid: MapGrid | null; aspect: number; onDraft: (g: MapGrid | null) => void; onSave: (g: MapGrid) => void; busy: boolean }) {
  const [g, setG] = useState<MapGrid | null>(grid);
  useEffect(() => { setG(grid); onDraft(null); }, [grid]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!g) return null;
  const set = (patch: Partial<MapGrid>) => { const next = { ...g, ...patch, aspect }; setG(next); onDraft(next); };
  const changed = JSON.stringify({ ...g, aspect: 0 }) !== JSON.stringify({ ...grid, aspect: 0 });
  const cell = g.kind.startsWith('hex') ? 'hex' : 'square';
  return (
    <section className="card" aria-labelledby="grid-h" data-testid="map-grid-panel">
      <h3 id="grid-h">Grid</h3>
      <p className="small muted">Per map picture. With a grid, tokens snap to it and this map is a battle board: Minerva measures from it in a fight.</p>
      <Field label="Cells">
        <select aria-label="Grid" data-testid="grid-kind" value={g.kind} onChange={(e) => set({ kind: e.target.value as GridKind })}>
          {GRID_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </Field>
      {g.kind !== 'none' && (
        <>
          <Field label={`${cell === 'hex' ? 'Hexes' : 'Squares'} across the picture`}>
            <input type="number" data-testid="grid-cols" min={2} max={300} step={0.5} value={g.cols} onChange={(e) => set({ cols: Math.min(300, Math.max(2, Number(e.target.value) || 2)) })} />
          </Field>
          <Field label={`Feet per ${cell}`}>
            <input type="number" min={0.5} max={1000} step={0.5} value={g.feet} onChange={(e) => set({ feet: Math.max(0.5, Number(e.target.value) || 5) })} />
          </Field>
          <label className="row small" style={{ gap: 6 }}>Shift across <input type="range" min={-0.5} max={0.5} step={0.01} value={g.offX} aria-label="Shift the grid across" onChange={(e) => set({ offX: Number(e.target.value) })} /></label>
          <label className="row small" style={{ gap: 6 }}>Shift down <input type="range" min={-0.5} max={0.5} step={0.01} value={g.offY} aria-label="Shift the grid down" onChange={(e) => set({ offY: Number(e.target.value) })} /></label>
          <label className="row small" style={{ gap: 6 }}>Lines <input type="range" min={0.05} max={1} step={0.05} value={g.opacity} aria-label="How strong the lines are" onChange={(e) => set({ opacity: Number(e.target.value) })} /></label>
          <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={g.players} onChange={(e) => set({ players: e.target.checked })} /> Players see the grid</label>
        </>
      )}
      <div className="row">
        <button type="button" className="btn small primary" data-testid="grid-save" disabled={busy || !changed} onClick={() => onSave({ ...g, aspect })}>Save grid</button>
        {changed && <button type="button" className="btn small ghost" onClick={() => { setG(grid); onDraft(null); }}>Undo changes</button>}
      </div>
    </section>
  );
}
