// The battle board: where every token stands, read from whichever map the table plays on (Foundry VTT, Roll20,
// Owlbear Rodeo, or Arkenforge and real minis through Table Link), so Minerva can play a creature's turn from real
// positions: who it can reach, who is in range, who has a friend standing next to them.
//
// Two kinds of source:
// - pull: a feature that already keeps tokens (Foundry keeps them as map pins) registers addBoardSource and is
//   asked for its boards when someone reads the board;
// - push: a bridge sends its whole board (putBoard), kept in board_pushed, and picks up moves with takeMoves.
//
// Positions are in grid squares (token centers, 0,0 the top left corner of the map), sizes in squares. One square
// is `feet` feet (5 by default). Distances follow the world's diagonal rule (boardDiagonals): every diagonal 5 ft
// (the 5e default), 5-10-5, or straight-line. Walls and difficult terrain are not known: distances are as the crow
// flies, which the model is told.
import type { Deps } from '../../app.ts';
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { featureSetting } from '../../core/policy.ts';
import { now, parseJson } from '../../core/util.ts';
import type { WorldSettings } from '../../core/policy.ts';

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

export interface BoardSource {
  name: string;
  label: string;
  boards: (d: Deps, worldId: string) => Board[];
  /** Move one token; x and y in squares. Throws an HttpError the route passes on. */
  move?: (d: Deps, worldId: string, boardId: string, tokenId: string, x: number, y: number) => void;
}

const SOURCES = new Map<string, BoardSource>();
const LABELS: Record<string, string> = { alexandria: 'Alexandria map', foundry: 'Foundry VTT', roll20: 'Roll20', owlbear: 'Owlbear Rodeo', tablelink: 'Table Link' };

/** A feature that keeps its own tokens offers them here (an addon hook: the board never imports the VTT features). */
export function addBoardSource(s: BoardSource) { SOURCES.set(s.name, s); LABELS[s.name] = s.label; }
export const sourceLabel = (s: string) => LABELS[s] ?? s;

export const BOARD_SCHEMA = `
  CREATE TABLE IF NOT EXISTS board_pushed (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    board_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    cols REAL,
    rows REAL,
    feet REAL NOT NULL DEFAULT 5,
    tokens TEXT NOT NULL DEFAULT '[]',
    can_move INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    moved_at TEXT NOT NULL,
    PRIMARY KEY (world_id, source, board_id)
  );
  CREATE TABLE IF NOT EXISTS board_moves (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    board_id TEXT NOT NULL,
    token_id TEXT NOT NULL,
    x REAL NOT NULL,
    y REAL NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (world_id, source, board_id, token_id)
  );
  CREATE TABLE IF NOT EXISTS board_links (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    combatant_id TEXT NOT NULL,
    token_key TEXT NOT NULL,
    PRIMARY KEY (world_id, combatant_id)
  );
`;

const num = (v: unknown, lo: number, hi: number): number | null => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };
const text = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const SIDES: Side[] = ['friend', 'foe', 'neutral'];

/** One token as a bridge sent it, checked. Null when it has no id or no position. */
export function cleanToken(t: any): BoardToken | null {
  const id = text(t?.id, 80);
  const x = num(t?.x, -1000, 10000), y = num(t?.y, -1000, 10000);
  if (!id || x === null || y === null) return null;
  return {
    id, name: text(t?.name, 80) || 'Token', x, y,
    w: num(t?.w, 0.1, 30) ?? 1, h: num(t?.h ?? t?.w, 0.1, 30) ?? 1,
    hidden: t?.hidden === true,
    side: SIDES.includes(t?.side) ? t.side : null,
    account: typeof t?.account === 'string' && t.account ? t.account.slice(0, 60) : null,
  };
}

/** A bridge's whole board: replaces what it sent before. Returns whether any token moved, came or went. */
export function putBoard(db: DB, worldId: string, source: string, b: { id: string; name?: string; cols?: number | null; rows?: number | null; feet?: number | null; canMove?: boolean }, tokens: unknown[]): boolean {
  const list = (Array.isArray(tokens) ? tokens : []).slice(0, 400).map(cleanToken).filter((t): t is BoardToken => !!t);
  const id = text(b.id, 80) || 'board';
  const old = one<any>(db, 'SELECT tokens, moved_at FROM board_pushed WHERE world_id = ? AND source = ? AND board_id = ?', worldId, source, id);
  const key = (l: BoardToken[]) => JSON.stringify(l.map((t) => [t.id, Math.round(t.x * 10), Math.round(t.y * 10), t.hidden]).sort());
  const changed = !old || key(parseJson<BoardToken[]>(old.tokens, [])) !== key(list);
  const at = now();
  run(db, `INSERT INTO board_pushed (world_id, source, board_id, name, cols, rows, feet, tokens, can_move, updated_at, moved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (world_id, source, board_id) DO UPDATE SET name = excluded.name, cols = excluded.cols, rows = excluded.rows, feet = excluded.feet, tokens = excluded.tokens, can_move = excluded.can_move, updated_at = excluded.updated_at, moved_at = excluded.moved_at`,
    worldId, source, id, text(b.name, 120), num(b.cols, 1, 2000), num(b.rows, 1, 2000), num(b.feet, 0.5, 1000) ?? 5, JSON.stringify(list), b.canMove ? 1 : 0, at, changed ? at : old.moved_at);
  return changed;
}

/** A bridge's boards it no longer has (a scene closed): gone from the board list. */
export function dropBoards(db: DB, worldId: string, source: string, keep: string[] = []) {
  for (const r of all<any>(db, 'SELECT board_id FROM board_pushed WHERE world_id = ? AND source = ?', worldId, source)) if (!keep.includes(r.board_id)) {
    run(db, 'DELETE FROM board_pushed WHERE world_id = ? AND source = ? AND board_id = ?', worldId, source, r.board_id);
    run(db, 'DELETE FROM board_moves WHERE world_id = ? AND source = ? AND board_id = ?', worldId, source, r.board_id);
  }
}

/** Moves Alexandria asked a push bridge to make, taken off the queue. */
export function takeMoves(db: DB, worldId: string, source: string): { board: string; token: string; x: number; y: number }[] {
  const rows = all<any>(db, 'SELECT * FROM board_moves WHERE world_id = ? AND source = ? ORDER BY at', worldId, source);
  if (rows.length) run(db, 'DELETE FROM board_moves WHERE world_id = ? AND source = ?', worldId, source);
  return rows.map((r) => ({ board: r.board_id, token: r.token_id, x: r.x, y: r.y }));
}

function pushedBoards(db: DB, worldId: string): Board[] {
  return all<any>(db, 'SELECT * FROM board_pushed WHERE world_id = ? ORDER BY moved_at DESC', worldId).map((r) => ({
    source: r.source, id: r.board_id, name: r.name || sourceLabel(r.source), cols: r.cols, rows: r.rows, feet: r.feet || 5,
    at: r.moved_at, tokens: parseJson<BoardToken[]>(r.tokens, []), canMove: !!r.can_move,
  }));
}

/** Every board Alexandria knows of in this world, newest move first. */
export function allBoards(d: Deps, worldId: string): Board[] {
  const out: Board[] = [...pushedBoards(d.db, worldId)];
  for (const s of SOURCES.values()) {
    try { out.push(...s.boards(d, worldId)); } catch (e: any) { console.warn(`battle board: ${s.name} failed: ${e?.message ?? e}`); }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

export const boardKey = (b: { source: string; id: string }) => `${b.source}:${b.id}`;

/** The board the fight is on: the one the GM pinned (battleBoard), else the one whose tokens moved last. */
export function currentBoard(d: Deps, worldId: string, s: WorldSettings): Board | null {
  const list = allBoards(d, worldId).filter((b) => b.tokens.length);
  const pin = featureSetting<string>(s, 'battleBoard') ?? '';
  if (pin) return list.find((b) => boardKey(b) === pin) ?? null;
  return list[0] ?? null;
}

/** Move a token through its source. x and y in squares. */
export function moveToken(d: Deps, worldId: string, b: Board, tokenId: string, x: number, y: number) {
  const s = SOURCES.get(b.source);
  if (s?.move) return s.move(d, worldId, b.id, tokenId, x, y);
  if (!b.canMove) throw Object.assign(new Error(`${sourceLabel(b.source)} tokens cannot be moved from Alexandria`), { status: 409 });
  run(d.db, `INSERT INTO board_moves (world_id, source, board_id, token_id, x, y, at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (world_id, source, board_id, token_id) DO UPDATE SET x = excluded.x, y = excluded.y, at = excluded.at`, worldId, b.source, b.id, tokenId, x, y, now());
  // The board shows the move at once; the bridge's next send confirms it.
  const row = one<any>(d.db, 'SELECT tokens FROM board_pushed WHERE world_id = ? AND source = ? AND board_id = ?', worldId, b.source, b.id);
  if (row) {
    const list = parseJson<BoardToken[]>(row.tokens, []).map((t) => (t.id === tokenId ? { ...t, x, y } : t));
    run(d.db, 'UPDATE board_pushed SET tokens = ?, moved_at = ? WHERE world_id = ? AND source = ? AND board_id = ?', JSON.stringify(list), now(), worldId, b.source, b.id);
  }
}

// ---- geometry ----

type Box = { x: number; y: number; w: number; h: number };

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

export const diagonalsOf = (s: WorldSettings): Diagonals => { const v = featureSetting<string>(s, 'boardDiagonals'); return v === 'alternate' || v === 'euclid' ? v : 'five'; };
/** How this board counts distance: hex steps on a hex grid, else the world's diagonal rule. */
export const ruleFor = (b: { grid?: GridKind } | null | undefined, s: WorldSettings): Measure => (b?.grid === 'hex-pointy' || b?.grid === 'hex-flat' ? b.grid : diagonalsOf(s));

// ---- how big each creature is (a base or an IR touch is a point; a Large mini covers 2 x 2 squares) ----

const SIZE_SQUARES: Record<string, number> = { tiny: 1, small: 1, medium: 1, large: 2, huge: 3, gargantuan: 4 };
/** Combatant name (lower case) → squares wide, from the size word at the top of the stat block saved with it. */
export function creatureSizes(db: DB, worldId: string): Map<string, number> {
  const out = new Map<string, number>();
  let rows: any[] = [];
  try { rows = all<any>(db, 'SELECT c.name, p.body FROM combatants c JOIN pages p ON p.id = c.statblock_page AND p.world_id = c.world_id WHERE c.world_id = ?', worldId); } catch { return out; }
  for (const r of rows) {
    const m = /\b(tiny|small|medium|large|huge|gargantuan)\b/i.exec(String(r.body ?? '').slice(0, 600));
    if (m) out.set(String(r.name).toLowerCase(), SIZE_SQUARES[m[1].toLowerCase()]);
  }
  return out;
}

// ---- who is who: tokens to combatants ----

export interface Combatantish { id: string; name: string; account_id?: string | null; is_pc?: boolean }

const baseName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+\d+$/, '').replace(/\s+/g, ' ').trim();
const fullName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Which token is which combatant: a link the GM set, then the player's own token, then the same name, then
 * numbered names ("Goblin 2") to tokens of the base name, in order. Tokens nobody fights as are left out.
 */
export function matchTokens(db: DB, worldId: string, board: Board, list: Combatantish[]): Map<string, BoardToken> {
  const out = new Map<string, BoardToken>();
  const used = new Set<string>();
  const take = (c: Combatantish, t: BoardToken | undefined) => { if (t && !used.has(t.id) && !out.has(c.id)) { out.set(c.id, t); used.add(t.id); } };
  const links = new Map(all<any>(db, 'SELECT combatant_id, token_key FROM board_links WHERE world_id = ?', worldId).map((r) => [r.combatant_id, r.token_key]));
  const pre = `${boardKey(board)}:`;
  for (const c of list) {
    const k = links.get(c.id);
    if (k?.startsWith(pre)) take(c, board.tokens.find((t) => t.id === k.slice(pre.length)));
  }
  for (const c of list) if (c.account_id) take(c, board.tokens.find((t) => t.account === c.account_id && !used.has(t.id)));
  for (const c of list) take(c, board.tokens.find((t) => !used.has(t.id) && fullName(t.name) === fullName(c.name)));
  // Numbered creatures to same-named tokens, both in a stable order.
  const groups = new Map<string, Combatantish[]>();
  for (const c of list) if (!out.has(c.id)) { const b = baseName(c.name); groups.set(b, [...(groups.get(b) ?? []), c]); }
  for (const [b, cs] of groups) {
    const toks = board.tokens.filter((t) => !used.has(t.id) && baseName(t.name) === b).sort((p, q) => (p.name === q.name ? (p.id < q.id ? -1 : 1) : p.name < q.name ? -1 : 1));
    [...cs].sort((p, q) => (p.name < q.name ? -1 : 1)).forEach((c, i) => take(c, toks[i]));
  }
  return out;
}

export function setLink(db: DB, worldId: string, combatantId: string, tokenKey: string | null) {
  if (!tokenKey) { run(db, 'DELETE FROM board_links WHERE world_id = ? AND combatant_id = ?', worldId, combatantId); return; }
  run(db, 'INSERT INTO board_links (world_id, combatant_id, token_key) VALUES (?, ?, ?) ON CONFLICT (world_id, combatant_id) DO UPDATE SET token_key = excluded.token_key', worldId, combatantId, tokenKey);
}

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
