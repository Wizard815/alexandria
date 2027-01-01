// Battle board shapes and geometry (Base System). The battle board itself is part of the maps addon
// (features/battlemap): it keeps where tokens stand. What other parts need from it, without importing it, lives here:
// the types, distances on squares and hexes, a stat block's speed, and readBoard, which asks the maps addon (when it
// is in use and on in that world) for the board a fight is on. Minerva plays creature turns from it.
import type { Deps } from '../app.ts';
import type { WorldSettings } from './policy.ts';
import { isPartOn } from './liveparts.ts';
import { partOffIn } from './worldaddons.ts';

export type Side = 'friend' | 'foe' | 'neutral';
export type Diagonals = 'five' | 'alternate' | 'euclid';
/** The board's cells: squares, or hexes with a point up (rows) or a flat side up (columns). */
export type GridKind = 'square' | 'hex-pointy' | 'hex-flat';
/** How distance is counted: a diagonal rule on squares, or hex steps. */
export type Measure = Diagonals | 'hex-pointy' | 'hex-flat';

export interface BoardToken {
  id: string;
  name: string;
  /** Center, in squares from the map's top left corner. */
  x: number;
  y: number;
  /** Size in squares (1 for a Medium creature). */
  w: number;
  h: number;
  hidden: boolean;
  /** What the VTT says the token is to the party (Foundry's disposition), when it says. */
  side: Side | null;
  /** The Alexandria player the token belongs to, when the bridge knows. */
  account: string | null;
}

export interface Board {
  source: string;
  id: string;
  name: string;
  /** Squares across and down, when known. */
  cols: number | null;
  rows: number | null;
  /** Feet in one square. */
  feet: number;
  /** When a token last moved (or the board last came in). */
  at: string;
  tokens: BoardToken[];
  /** Whether Alexandria can move a token on this board (the VTT moves it). */
  canMove: boolean;
  /** Square cells unless it says hex (Alexandria's own map grid). On hexes x and y are in hex widths across. */
  grid?: GridKind;
}

export const boardKey = (b: { source: string; id: string }) => `${b.source}:${b.id}`;

// ---- geometry ----

export type Box = { x: number; y: number; w: number; h: number };

/** Empty squares between two tokens on each axis (0 when they touch). */
export function gapOf(a: Box, b: Box): { gx: number; gy: number } {
  const gx = Math.max(0, Math.round(Math.abs(a.x - b.x) - (a.w + b.w) / 2));
  const gy = Math.max(0, Math.round(Math.abs(a.y - b.y) - (a.h + b.h) / 2));
  return { gx, gy };
}

/** Squares to walk, by the diagonal rule. */
export function walk(gx: number, gy: number, rule: Diagonals): number {
  const hi = Math.max(gx, gy), lo = Math.min(gx, gy);
  if (rule === 'alternate') return hi + Math.floor(lo / 2);
  if (rule === 'euclid') return Math.round(Math.hypot(gx, gy));
  return hi;
}

// Hexes: x and y are in board units where one step across is 1 (a pointy-top hex is 1 wide; flat-top columns are 1
// apart). Hex (0,0) sits in the top left corner, touching both edges. Distances count hex steps: neighbours are 5 ft.
const R3 = Math.sqrt(3);
const hexSize = (k: 'hex-pointy' | 'hex-flat') => (k === 'hex-pointy' ? 1 / R3 : 2 / 3);
const hexOrigin = (k: 'hex-pointy' | 'hex-flat') => { const z = hexSize(k); return k === 'hex-pointy' ? { x: 0.5, y: z } : { x: z, y: (R3 / 2) * z }; };
const isHex = (m: Measure): m is 'hex-pointy' | 'hex-flat' => m === 'hex-pointy' || m === 'hex-flat';

/** The hex a point is in (axial q, r). */
export function hexAt(k: 'hex-pointy' | 'hex-flat', x: number, y: number): { q: number; r: number } {
  const o = hexOrigin(k), z = hexSize(k), px = x - o.x, py = y - o.y;
  const fq = k === 'hex-pointy' ? ((R3 / 3) * px - py / 3) / z : ((2 / 3) * px) / z;
  const fr = k === 'hex-pointy' ? ((2 / 3) * py) / z : (-px / 3 + (R3 / 3) * py) / z;
  const fs = -fq - fr;
  let q = Math.round(fq), r = Math.round(fr);
  const s = Math.round(fs);
  const dq = Math.abs(q - fq), dr = Math.abs(r - fr), ds = Math.abs(s - fs);
  if (dq > dr && dq > ds) q = -r - s; else if (dr > ds) r = -q - s;
  return { q: q + 0, r: r + 0 };
}

/** A hex's center in board units. */
export function hexCenter(k: 'hex-pointy' | 'hex-flat', q: number, r: number): { x: number; y: number } {
  const o = hexOrigin(k), z = hexSize(k);
  return k === 'hex-pointy' ? { x: o.x + z * (R3 * q + (R3 / 2) * r), y: o.y + z * 1.5 * r } : { x: o.x + z * 1.5 * q, y: o.y + z * ((R3 / 2) * q + R3 * r) };
}

const hexSteps = (a: { q: number; r: number }, b: { q: number; r: number }) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
/** Rings a creature fills past its center hex: 0 up to Medium, 1 for Large and Huge, 2 for Gargantuan. */
const hexReach = (t: Box) => (t.w >= 4 ? 2 : t.w >= 2 ? 1 : 0);
/** Empty hexes between two tokens. */
const hexGap = (k: 'hex-pointy' | 'hex-flat', a: Box, b: Box) => Math.max(0, hexSteps(hexAt(k, a.x, a.y), hexAt(k, b.x, b.y)) - hexReach(a) - hexReach(b) - 1);

/** Distance in feet between two tokens, as 5e counts it: two creatures side by side are 5 ft apart. */
export function feetBetween(a: Box, b: Box, feet: number, rule: Measure): number {
  if (isHex(rule)) return (hexGap(rule, a, b) + 1) * feet;
  const g = gapOf(a, b);
  return (walk(g.gx, g.gy, rule) + 1) * feet;
}

/** Next to each other (within 5 ft, or one cell on a bigger grid). */
export const adjacent = (a: Box, b: Box, rule: Measure = 'five') => {
  if (isHex(rule)) return hexGap(rule, a, b) === 0;
  const g = gapOf(a, b);
  return g.gx === 0 && g.gy === 0;
};

const inside = (x: number, y: number, self: Box, cols?: number | null, rows?: number | null) =>
  (cols ? x - self.w / 2 >= -0.01 && x + self.w / 2 <= cols + 0.01 : true) && (rows ? y - self.h / 2 >= -0.01 && y + self.h / 2 <= rows + 0.01 : true);

/** stepToward on hexes: one neighbour at a time, the one that closes (or opens) the gap most. */
function hexStep(k: 'hex-pointy' | 'hex-flat', self: Box, other: Box, o: { budget: number; stopAt: number; feet: number; away?: boolean; cols?: number | null; rows?: number | null }) {
  const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  let at = hexAt(k, self.x, self.y);
  const start = hexCenter(k, at.q, at.r);
  let x = start.x, y = start.y, walked = 0;
  const far = (px: number, py: number) => hexGap(k, { ...self, x: px, y: py }, other);
  for (let i = 0; i < Math.floor(o.budget / o.feet); i++) {
    const cur = far(x, y);
    if (!o.away && (cur + 1) * o.feet <= o.stopAt) break;
    let best: { q: number; r: number; x: number; y: number; g: number } | null = null;
    for (const [dq, dr] of DIRS) {
      const q = at.q + dq, r = at.r + dr, c = hexCenter(k, q, r);
      if (!inside(c.x, c.y, self, o.cols, o.rows)) continue;
      const g = far(c.x, c.y);
      if (o.away ? g > cur && (!best || g > best.g) : g < cur && (!best || g < best.g)) best = { q, r, ...c, g };
    }
    if (!best) break;
    at = { q: best.q, r: best.r }; x = best.x; y = best.y; walked += o.feet;
  }
  return { x, y, walked };
}

/**
 * Where a token ends after moving up to `budget` feet toward (or, with away, from) another, stopping once it is
 * within `stopAt` feet. Returns the new center and the feet it walked.
 */
export function stepToward(self: Box, other: Box, o: { budget: number; stopAt: number; feet: number; rule: Measure; away?: boolean; cols?: number | null; rows?: number | null }): { x: number; y: number; walked: number } {
  if (isHex(o.rule)) return hexStep(o.rule, self, other, o);
  const rule = o.rule;
  const sq = Math.max(0, Math.floor(o.budget / o.feet));
  const dirX = Math.sign(other.x - self.x) * (o.away ? -1 : 1), dirY = Math.sign(other.y - self.y) * (o.away ? -1 : 1);
  let x = self.x, y = self.y, walked = 0;
  for (let i = 0; i < sq; i++) {
    const cur = feetBetween({ ...self, x, y }, other, o.feet, rule);
    if (!o.away && cur <= o.stopAt) break;
    const g = gapOf({ ...self, x, y }, other);
    // Close the bigger gap first (a diagonal step closes both under the 5 ft rule).
    const nx = x + (o.away || g.gx > 0 ? dirX : 0), ny = y + (o.away || g.gy > 0 ? dirY : 0);
    const inX = o.cols ? nx - self.w / 2 >= 0 && nx + self.w / 2 <= o.cols : true;
    const inY = o.rows ? ny - self.h / 2 >= 0 && ny + self.h / 2 <= o.rows : true;
    const tx = inX ? nx : x, ty = inY ? ny : y;
    if (tx === x && ty === y) break;
    const cost = walk(Math.abs(tx - x), Math.abs(ty - y), rule) * o.feet;
    if (walked + cost > o.budget) break;
    x = tx; y = ty; walked += cost;
  }
  return { x, y, walked };
}

// ---- who is who ----

export interface Combatantish { id: string; name: string; account_id?: string | null; is_pc?: boolean }

/** The board a fight is on, its tokens matched to combatants, and how it counts distance. */
export interface BoardRead { board: Board; matched: Map<string, BoardToken>; rule: Measure }
export interface BoardReader {
  /** The part that registers it (the battle board). */
  part: string;
  read(d: Deps, worldId: string, s: WorldSettings, list: Combatantish[]): BoardRead | null;
  label(source: string): string;
}
let reader: BoardReader | null = null;
export function setBoardReader(r: BoardReader) { reader = r; }
/** The fight's board, or null when there is none or the maps addon is not here (or off in this world). */
export function readBoard(d: Deps, worldId: string, s: WorldSettings, list: Combatantish[]): BoardRead | null {
  if (!reader || !isPartOn(reader.part) || partOffIn(d.db, worldId, reader.part)) return null;
  return reader.read(d, worldId, s, list);
}
export const boardLabel = (source: string) => reader?.label(source) ?? source;

// ---- reading a stat block for the board ----

/** Speed in feet: the fastest way it moves (walk, fly, swim, climb), 30 when the stat block does not say. */
export function speedOf(text: string, data?: any): number {
  const sp = data?.speed;
  if (sp && typeof sp === 'object') {
    const v = Object.values(sp).map((x) => (typeof x === 'number' ? x : parseInt(String(x), 10))).filter((n) => Number.isFinite(n) && n > 0) as number[];
    if (v.length) return Math.max(...v);
  }
  if (typeof sp === 'number' && sp > 0) return sp;
  const line = /\bSpeed\b[*:_\s]*([^\n]{0,120})/i.exec(text)?.[1] ?? (typeof sp === 'string' ? sp : '');
  const all = [...line.matchAll(/(\d+)\s*(?:ft|feet)/gi)].map((m) => Number(m[1]));
  return all.length ? Math.max(...all) : 30;
}
