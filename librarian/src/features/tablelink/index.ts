// Table Link: Arkenforge and real minis on the battle board. Arkenforge is a desktop app with no web API, so a small
// companion app runs beside it on the GM's PC (client/tablelink.mjs, Node 22+, no installs) and talks to this server
// with a link key (alx_tl_..., made on GM → Setup → Table Link). Two ways in, both local to the GM's PC:
//
//   - Material Plane: the companion connects straight to the Material Plane sensor over the home network (the same
//     WebSocket Foundry's module uses) and sends where each IR base stands on the TV (0..4095 across and down). Each
//     base id gets a name here (a player character or a creature), and the TV view's grid (squares across and down,
//     which square is top left) turns that into board squares. Minis keep their last place when their light goes off.
//   - Screen look: when the GM (or Minerva) asks, the companion takes a picture of the screen Arkenforge's player view
//     is on (the TV) and sends it; the vision model (Oracle) lists the tokens and the square each stands on. For digital
//     tokens moved in Arkenforge (by mouse or by its IR touch frame), which no file or API reports live.
//
// Both land on one battle board, "Arkenforge table" (source tablelink); a base wins over a screen look for the same
// name. Alexandria cannot move Arkenforge's tokens (nor real minis): creature turn cards say where to move them.
//
//   GET  /api/tablelink/tablelink.mjs   the companion app (no key)
//   POST /api/tablelink/hello           companion: {version, sensor, screen} → {world, look: bool}
//   PUT  /api/tablelink/bases           companion: {bases: [{id, x, y}]} raw sensor positions (Material Plane, TUIO markers)
//   PUT  /api/tablelink/touches         companion: {touches: [{x, y}]} what an IR touch frame feels now (TUIO 2Dcur)
//   POST /api/tablelink/look            companion: the screen picture (image/png or image/jpeg body)
//   GET  /api/worlds/:w/tablelink       GM: status, bases seen, last look
//   POST /api/worlds/:w/tablelink/key   GM: a new key (the old one stops) · DELETE: unlink
//   POST /api/worlds/:w/tablelink/look  GM (or Minerva): ask the companion for a screen look
//   POST /api/worlds/:w/tablelink/picture?kind=photo|game|screen  GM: read a picture sent from any device (a phone
//                                        photo of the table, a 3D game screenshot): photos and games get their own board
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { Router, type Express, type Request, type Response } from 'express';
import type { Deps } from '../../app.ts';
import { chat, ModelUnavailable } from '../../core/ai.ts';
import { requireGM } from '../../core/auth.ts';
import { type DB, all, one, run } from '../../core/db.ts';
import { gmOnly } from '../../core/events.ts';
import { DEFAULT_SETTINGS, featureSetting, type WorldSettings } from '../../core/policy.ts';
import { HttpError, now, parseJson, secret, sha256 } from '../../core/util.ts';
import { COMBAT_ORDER } from '../../core/combatView.ts';
import { ctx, me } from '../../routes/_shared.ts';
import { creatureSizes, putBoard, type BoardToken } from '../battlemap/board.ts';
import { visionCheck } from '../models/sight.ts';
import { cornersFromMarkers, decode, drawGrid, encodePng, findMarkers, markerSvg, shrink, solve, type Pt } from './picture.ts';
import type { Feature } from '../types.ts';

export const COMPANION_VERSION = '1.1.0';
const KEY_PREFIX = 'alx_tl_';
const ONLINE_MS = 20_000;
/** Material Plane reports positions from 0 to 4095 across and down the screen it was calibrated to. */
const SENSOR_SPAN = 4096;
const BOARD = 'table';
const here = path.dirname(fileURLToPath(import.meta.url));

export interface TvGrid { cols: number; rows: number; left: number; top: number; feet: number }
const settingsOf = (db: DB, w: string): WorldSettings => ({ ...DEFAULT_SETTINGS, ...parseJson(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', w)?.settings ?? '{}', {}) });

/** The TV view's grid: squares across and down (down 0: a 16:9 TV), and the map square at its top left corner. */
export function gridOf(s: WorldSettings): TvGrid {
  const g = featureSetting<any>(s, 'tablelinkGrid') ?? {};
  const cols = Number(g.cols) > 0 ? Number(g.cols) : 24;
  return { cols, rows: Number(g.rows) > 0 ? Number(g.rows) : Math.round(cols * 9 / 16 * 10) / 10, left: Number(g.left) || 0, top: Number(g.top) || 0, feet: Number(g.feet) > 0 ? Number(g.feet) : 5 };
}
function validateGrid(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('tablelinkGrid: {cols, rows, left, top, feet}');
  const g = v as any;
  for (const k of Object.keys(g)) if (!['cols', 'rows', 'left', 'top', 'feet'].includes(k)) throw new Error(`tablelinkGrid: unknown key ${k}`);
  if (g.cols !== undefined && !(Number(g.cols) >= 1 && Number(g.cols) <= 200)) throw new Error('tablelinkGrid.cols: 1 to 200 squares');
  if (g.rows !== undefined && !(Number(g.rows) >= 0 && Number(g.rows) <= 200)) throw new Error('tablelinkGrid.rows: 0 (from the TV shape) to 200 squares');
  for (const k of ['left', 'top']) if (g[k] !== undefined && !(Math.abs(Number(g[k])) <= 2000)) throw new Error(`tablelinkGrid.${k}: a square number`);
  if (g.feet !== undefined && !(Number(g.feet) > 0 && Number(g.feet) <= 100)) throw new Error('tablelinkGrid.feet: feet in one square');
}
/** Base id → who the mini is ("Brindle", "Goblin 2"). */
function validateBases(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('tablelinkBases: {"<base id>": "<name>"}');
  const e = Object.entries(v as Record<string, unknown>);
  if (e.length > 200) throw new Error('tablelinkBases: at most 200 bases');
  for (const [k, n] of e) {
    if (!/^\d{1,6}$/.test(k)) throw new Error('tablelinkBases: base ids are numbers');
    if (typeof n !== 'string' || n.length > 80) throw new Error('tablelinkBases: each name is up to 80 characters');
  }
}

interface Link { world_id: string; key_hash: string; prefix: string; created_by: string; created_at: string; last_seen_at: string | null; version: string | null; sensor: string | null; screen: string | null; bases: string; touches: string; look: string; look_wanted: number; look_note: string | null; look_at: string | null }
interface Base { id: string; x: number; y: number; at: string }
interface Seen { name: string; x: number; y: number; w: number }
/** A touch from an IR frame (TUIO 2Dcur): a mini standing in the beams. `slot` stays while it stays put. */
interface Touch { slot: number; name: string; x: number; y: number }

function linkFromKey(db: DB, req: Request): Link {
  const h = req.get('authorization') ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token.startsWith(KEY_PREFIX)) throw new HttpError(401, 'Send the Table Link key');
  const l = one<Link>(db, 'SELECT * FROM tablelink_links WHERE key_hash = ?', sha256(token));
  if (!l) throw new HttpError(401, 'That Table Link key is not valid (made a new one?)');
  if (!one(db, "SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'gm'", l.world_id, l.created_by)) throw new HttpError(403, 'The GM who made this key no longer runs the world');
  run(db, 'UPDATE tablelink_links SET last_seen_at = ? WHERE world_id = ?', now(), l.world_id);
  return l;
}

/** Raw sensor position (0..4095 over the TV) to board squares. */
export function sensorToSquares(g: TvGrid, x: number, y: number): { x: number; y: number } {
  return { x: g.left + (x / SENSOR_SPAN) * g.cols, y: g.top + (y / SENSOR_SPAN) * g.rows };
}

/**
 * New touches from an IR frame: each takes the name of the touch it replaces (within 2 squares of one from before:
 * a mini nudged, or lifted and put back), else of the screen-look token under it, else "Mini <n>".
 */
export function nameTouches(g: TvGrid, old: Touch[], fresh: { x: number; y: number }[], look: Seen[]): Touch[] {
  const sq = (t: { x: number; y: number }) => sensorToSquares(g, t.x, t.y);
  const left = [...old];
  let next = Math.max(0, ...old.map((t) => t.slot)) + 1;
  const used = new Set<string>();
  return fresh.slice(0, 100).map((f) => {
    const p = sq(f);
    let best = -1, bd = 2;
    left.forEach((o, i) => { const q = sq(o); const dd = Math.hypot(q.x - p.x, q.y - p.y); if (dd <= bd) { bd = dd; best = i; } });
    if (best >= 0) { const o = left.splice(best, 1)[0]; used.add(o.name); return { slot: o.slot, name: o.name, x: f.x, y: f.y }; }
    let name = '';
    let ld = 1.5;
    for (const t of look) { const dd = Math.hypot(g.left + t.x - p.x, g.top + t.y - p.y); if (dd <= ld && !used.has(t.name)) { ld = dd; name = t.name; } }
    const slot = next++;
    if (!name) name = `Mini ${slot}`;
    used.add(name);
    return { slot, name, x: f.x, y: f.y };
  });
}

/** The board from the bases and the last screen look: a named base wins over a look of the same name. */
export function rebuild(d: Deps, worldId: string): boolean {
  const l = one<Link>(d.db, 'SELECT * FROM tablelink_links WHERE world_id = ?', worldId);
  if (!l) return false;
  const s = settingsOf(d.db, worldId);
  const g = gridOf(s);
  const names = featureSetting<Record<string, string>>(s, 'tablelinkBases') ?? {};
  const tokens: BoardToken[] = [];
  // A base or a touch is one point, the middle of the mini: how big the mini is comes from the creature's stat block
  // (a Large ogre covers 2 x 2 squares), else from the last screen look.
  const sizes = creatureSizes(d.db, worldId);
  for (const t of parseJson<Seen[]>(l.look, [])) if (t.w > 1 && !sizes.has(t.name.toLowerCase())) sizes.set(t.name.toLowerCase(), t.w);
  const sz = (n: string) => sizes.get(n.toLowerCase()) ?? 1;
  for (const b of parseJson<Base[]>(l.bases, [])) {
    const p = sensorToSquares(g, b.x, b.y);
    const name = names[b.id]?.trim() || `Base ${b.id}`;
    tokens.push({ id: `base:${b.id}`, name, x: p.x, y: p.y, w: sz(name), h: sz(name), hidden: false, side: null, account: null });
  }
  for (const t of parseJson<Touch[]>(l.touches ?? '[]', [])) {
    const p = sensorToSquares(g, t.x, t.y);
    tokens.push({ id: `touch:${t.slot}`, name: t.name, x: p.x, y: p.y, w: sz(t.name), h: sz(t.name), hidden: false, side: null, account: null });
  }
  const have = new Set(tokens.map((t) => t.name.toLowerCase()));
  parseJson<Seen[]>(l.look, []).forEach((t, i) => {
    if (have.has(t.name.toLowerCase())) return;
    tokens.push({ id: `look:${i}`, name: t.name, x: g.left + t.x, y: g.top + t.y, w: t.w || 1, h: t.w || 1, hidden: false, side: null, account: null });
  });
  const changed = putBoard(d.db, worldId, 'tablelink', { id: BOARD, name: 'Arkenforge table', cols: g.left + g.cols, rows: g.top + g.rows, feet: g.feet, canMove: false }, tokens);
  if (changed) d.hub.emit(worldId, 'battlemap', { kind: 'board' }, gmOnly);
  return changed;
}

/**
 * What a picture is: a top-down screen (the TV's player view, a VTT), a photo of a real table taken at an angle (a phone
 * or a webcam over the table), or a screenshot of a 3D game. Top-down pictures are read on the TV grid; the other two
 * on a grid the model lays over the floor, counted from the front left, which is enough for who is next to whom.
 */
export type LookKind = 'screen' | 'photo' | 'game';
export const LOOK_KINDS: LookKind[] = ['screen', 'photo', 'game'];
export const lookKind = (v: unknown): LookKind => (LOOK_KINDS.includes(v as LookKind) ? (v as LookKind) : 'screen');

const PERSPECTIVE = (kind: 'photo' | 'game') => [
  kind === 'photo'
    ? 'You read a photo of a real tabletop battle (miniatures on a battle mat or terrain), taken with a camera at an angle, for a Game Master.'
    : 'You read a screenshot of a 3D game or 3D virtual tabletop showing a battle, seen from a tilted camera, for a Game Master.',
  'Lay a grid of 5-foot squares over the floor: use the printed or drawn grid when there is one; otherwise a person-size figure fills one square.',
  'Column 1 is the left-most square of the front row (nearest the camera), counting right; row 1 is the front row, counting away from the camera. Squares further away look smaller: count them, do not measure pixels.',
  'Also give how many squares the grid area has across (cols) and away (rows), and the four corners of that grid area in the picture, as [x, y] from 0 to 1000 across and down the picture: front-left, front-right, back-right, back-left.',
  'For each figure also give "foot": the [x, y] point (0 to 1000) where it stands on the floor, the middle of its base.',
];

const MARKED = (kind: 'photo' | 'game', cols: number, rows: number) => [
  kind === 'photo'
    ? 'You read a photo of a real tabletop battle (miniatures on a battle mat), taken at an angle, for a Game Master.'
    : 'You read a screenshot of a 3D game showing a battle, seen from a tilted camera, for a Game Master.',
  `A yellow grid of ${cols} x ${rows} squares is drawn over the floor. The numbers along the front edge (nearest the camera, repeated small along the back edge) are columns 1 to ${cols} from the left; the numbers along the left edge are rows 1 to ${rows}, row 1 at the front.`,
  'For each figure find the yellow square its base stands on: follow the grid lines from the numbers, do not guess from the figure\'s head.',
  'Also give "foot": the [x, y] point (0 to 1000 across and down the picture) where it stands on the floor, the middle of its base.',
];

const LOOK_PROMPT = (g: TvGrid, names: string[], kind: LookKind = 'screen', marked?: { cols: number; rows: number }) => [
  ...(kind === 'screen' ? [
    'You read a picture of a tabletop battle map shown on a TV (a screenshot of the player view), for a Game Master.',
    `The picture shows a square grid ${g.cols} squares across and ${g.rows} down. Column 1 is the left edge, row 1 the top edge.`,
  ] : marked ? MARKED(kind, marked.cols, marked.rows) : PERSPECTIVE(kind)),
  'col and row are the top-left square a figure covers; size is how many squares wide it is (1 for Medium or smaller, 2 for a Large creature covering 2 x 2 squares, 3 Huge, 4 Gargantuan).',
  'List every creature token or miniature on the map, and the square it stands on.',
  names.length ? `The creatures in the fight are: ${names.join(', ')}. Use those names when a token matches one (by its label, picture or color); otherwise a short plain name like "wolf".` : 'Name each by its label, or a short plain name like "wolf".',
  kind === 'screen' ? 'Answer only with JSON: {"tokens":[{"name":"","col":1,"row":1,"size":1}]}.' : marked ? 'Answer only with JSON: {"tokens":[{"name":"","col":1,"row":1,"size":1,"foot":[0,0]}]}.' : 'Answer only with JSON: {"cols":10,"rows":8,"corners":[[0,0],[0,0],[0,0],[0,0]],"tokens":[{"name":"","col":1,"row":1,"size":1,"foot":[0,0]}]}.',
].join('\n');

/** Ask the vision model where the tokens are on a screen picture; the result goes on the board. */
// Tuning knobs for the where-is-everything eval (env only; defaults are what the eval picked).
const LOOK_TWICE = process.env.ALX_LOOK_TWICE !== '0';
const MARKED_BY = process.env.ALX_LOOK_MARKED_BY === 'foot' ? 'foot' : 'square';

export async function readLook(d: Deps, worldId: string, image: Buffer, mime: string, kind: LookKind = 'screen'): Promise<{ tokens: Seen[]; note: string; cols?: number; rows?: number }> {
  const check = await visionCheck(d);
  if (!check.model || check.sees === 'no') return { tokens: [], note: check.why };
  const g = gridOf(settingsOf(d.db, worldId));
  const names = all<any>(d.db, `SELECT name FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId).map((c) => c.name).slice(0, 40);
  // A photo or 3D view with the four corner markers on the mat: the grid's corners are exact, so the grid is drawn
  // onto the picture (numbered) and each figure is placed on the flattened floor from where its base stands.
  let marked: { cols: number; rows: number; corners: Pt[] } | null = null;
  const img0 = kind !== 'screen' ? decode(image, mime) : null;
  const img = img0 && shrink(img0);
  if (img) {
    const corners = cornersFromMarkers(findMarkers(img));
    const rows = g.rows || Math.round((g.cols * 9) / 16);
    if (corners) marked = { cols: g.cols, rows, corners: corners.map(([x, y]) => [(x / img.width) * 1000, (y / img.height) * 1000] as Pt) };
  }
  const say = kind === 'screen' ? 'The table now.' : kind === 'photo' ? 'A photo of the table now.' : 'The game now.';
  const ask = async (m: typeof marked): Promise<any> => {
    let pic = image, type = mime;
    if (m && img) { pic = encodePng(drawGrid(img, m.corners.map(([x, y]) => [(x / 1000) * img.width, (y / 1000) * img.height] as Pt), m.cols, m.rows)); type = 'image/png'; }
    const r = await chat(d, 'vision', { messages: [{ role: 'system', content: LOOK_PROMPT(g, names, kind, m ?? undefined) }, { role: 'user', content: say, images: [`data:${type};base64,${pic.toString('base64')}`] }], json: true, maxTokens: 1500, temperature: 0 });
    let out: any = null;
    try { out = JSON.parse(r.content.slice(r.content.indexOf('{'), r.content.lastIndexOf('}') + 1)); } catch { /* not JSON */ }
    if (m && out && typeof out === 'object') { out.cols = m.cols; out.rows = m.rows; out.corners = m.corners; }
    return out;
  };
  let j: any = null;
  let second = false;
  try {
    j = await ask(marked);
    // No markers: the model's own corners lay the grid for a second look, now with numbered squares to read.
    if (!marked && img && LOOK_TWICE && floorFrom(j?.corners, Number(j?.cols), Number(j?.rows))) {
      const m = { cols: Math.round(Number(j.cols)), rows: Math.round(Number(j.rows)), corners: j.corners.map((p: any) => [Number(p[0]), Number(p[1])] as Pt) };
      const j2 = await ask(m);
      if (Array.isArray(j2?.tokens) && j2.tokens.length) { j = j2; marked = m; second = true; }
    }
  } catch (e) {
    if (e instanceof ModelUnavailable) return { tokens: [], note: `The vision model did not answer: ${String(e.message).slice(0, 160)}` };
    throw e;
  }
  // A photo or a 3D view: when the model gave the grid area's corners and where each figure stands, the floor is
  // flattened (a homography) and the squares worked out from that, which beats counting squares far from the camera.
  const span0 = (v: unknown) => { const n = Math.round(Number(v)); return n >= 1 && n <= 200 ? n : 0; };
  const flatFloor = kind !== 'screen' && span0(j?.cols) && span0(j?.rows) ? floorFrom(j?.corners, span0(j.cols), span0(j.rows)) : null;
  let flattened = 0;
  const tokens: Seen[] = (Array.isArray(j?.tokens) ? j.tokens : []).slice(0, 60).map((t: any) => {
    const sizeOf = Math.max(1, Math.min(6, Math.round(Number(t?.size) || 1)));
    const name = String(t?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const col = Math.round(Number(t?.col)), row = Math.round(Number(t?.row));
    // On a drawn grid the numbered square wins; the foot point is the fallback (and the only way without markers).
    const labeled = MARKED_BY === 'square' && marked && col >= 1 && row >= 1 && col <= marked.cols && row <= marked.rows;
    const foot = !labeled && flatFloor && Array.isArray(t?.foot) ? flatFloor(Number(t.foot[0]), Number(t.foot[1])) : null;
    if (foot && foot.x > -0.5 && foot.y > -0.5 && foot.x < span0(j.cols) + 0.5 && foot.y < span0(j.rows) + 0.5) {
      flattened++;
      // Snap to the square (or square corner, for an even size) the base is on.
      const snap = (v: number) => (sizeOf % 2 === 1 ? Math.floor(v) + 0.5 : Math.round(v));
      return { name, x: snap(Math.max(0, foot.x)), y: snap(Math.max(0, foot.y)), w: sizeOf, ok: true };
    }
    const maxC = kind === 'screen' ? g.cols + 1 : 200, maxR = kind === 'screen' ? g.rows + 1 : 200;
    return { name, x: col - 1 + sizeOf / 2, y: row - 1 + sizeOf / 2, w: sizeOf, ok: col >= 1 && row >= 1 && col <= maxC && row <= maxR };
  }).filter((t: any) => t.name && t.ok).map(({ ok: _ok, ...t }: any) => t);
  const span = (v: unknown, hi: number) => { const n = Math.round(Number(v)); return n >= 1 && n <= hi ? n : undefined; };
  const what = kind === 'screen' ? 'token' : 'figure';
  return { tokens, note: `${check.model} saw ${tokens.length} ${what}${tokens.length === 1 ? '' : 's'}${second ? ' (second look on a drawn grid)' : marked ? ' (corner markers found, grid drawn)' : ''}${flattened ? ` (${flattened} placed from the flattened floor)` : ''}`, ...(kind === 'screen' ? {} : { cols: span(j?.cols, 200), rows: span(j?.rows, 200) }) };
}

/**
 * The floor from the grid area's four corners (front-left, front-right, back-right, back-left, 0-1000 in the picture):
 * a picture point to squares (x across from the left, y away from the front). Null for corners that make no shape.
 */
export function floorFrom(corners: unknown, cols: number, rows: number): ((x: number, y: number) => { x: number; y: number } | null) | null {
  if (!Array.isArray(corners) || corners.length !== 4) return null;
  const src = corners.map((p: any) => (Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [NaN, NaN]));
  if (src.some((p) => !p.every((v) => Number.isFinite(v) && v >= -200 && v <= 1200))) return null;
  // A real quadrilateral: every turn the same way (convex), not a line or a bow tie.
  const cross = src.map((p, i) => { const q = src[(i + 1) % 4], r = src[(i + 2) % 4]; return (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]); });
  if (!(cross.every((c) => c > 1) || cross.every((c) => c < -1))) return null;
  const H = solve(src, [[0, 0], [cols, 0], [cols, rows], [0, rows]]);
  if (!H) return null;
  return (x, y) => {
    const w = H[6] * x + H[7] * y + 1;
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(w) < 1e-9) return null;
    return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
  };
}

const PICTURE_BOARD = 'picture';
/**
 * A photo of a real table or a 3D game screenshot: its own board ("Table picture"), on the grid the model laid over the
 * floor. Rows count away from the camera, so the board is seen from the camera's side; distances are what matter.
 */
export function putPicture(d: Deps, worldId: string, kind: LookKind, out: { tokens: Seen[]; cols?: number; rows?: number }) {
  const cols = Math.max(out.cols ?? 0, ...out.tokens.map((t) => Math.ceil(t.x + t.w / 2)));
  const rows = Math.max(out.rows ?? 0, ...out.tokens.map((t) => Math.ceil(t.y + t.w / 2)));
  const changed = putBoard(d.db, worldId, 'tablelink', { id: PICTURE_BOARD, name: kind === 'game' ? '3D game screenshot' : 'Photo of the table', cols: cols || null, rows: rows || null, feet: 5, canMove: false },
    out.tokens.map((t, i) => ({ id: `pic:${i}`, name: t.name, x: t.x, y: t.y, w: t.w || 1, h: t.w || 1 })));
  if (changed) d.hub.emit(worldId, 'battlemap', { kind: 'board' }, gmOnly);
  return changed;
}

function appRoutes(app: Express, d: Deps) {
  const { db } = d;
  // The companion app itself: a plain script, nothing secret in it.
  app.get('/api/tablelink/tablelink.mjs', (_req, res) => {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tablelink.mjs"');
    res.send(fs.readFileSync(path.join(here, 'client', 'tablelink.mjs'), 'utf8'));
  });
  const r = Router();
  r.use((req, res, next) => { (res as any).locals.tl = linkFromKey(db, req); next(); });
  const L = (res: Response) => (res as any).locals.tl as Link;

  r.post('/hello', (req, res) => {
    const l = L(res);
    const b = req.body ?? {};
    const was = l.last_seen_at && Date.now() - Date.parse(l.last_seen_at) < ONLINE_MS;
    run(db, 'UPDATE tablelink_links SET version = ?, sensor = ?, screen = ? WHERE world_id = ?', String(b.version ?? '').slice(0, 20) || null, String(b.sensor ?? '').slice(0, 120) || null, String(b.screen ?? '').slice(0, 120) || null, l.world_id);
    if (!was) d.hub.emit(l.world_id, 'tablelink', {}, gmOnly);
    const w = one<any>(db, 'SELECT name FROM worlds WHERE id = ?', l.world_id);
    res.json({ world: w?.name ?? '', version: COMPANION_VERSION, look: !!l.look_wanted });
  });

  r.put('/bases', (req, res) => {
    const l = L(res);
    const list = (Array.isArray(req.body?.bases) ? req.body.bases : []).slice(0, 200);
    const old = new Map(parseJson<Base[]>(l.bases, []).map((b) => [b.id, b]));
    for (const b of list) {
      const id = String(b?.id ?? '').replace(/\D/g, '').slice(0, 6);
      const x = Number(b?.x), y = Number(b?.y);
      if (!id || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > SENSOR_SPAN || y > SENSOR_SPAN) continue;
      old.set(id, { id, x, y, at: now() });
    }
    run(db, 'UPDATE tablelink_links SET bases = ? WHERE world_id = ?', JSON.stringify([...old.values()]), l.world_id);
    rebuild(d, l.world_id);
    res.json({ ok: true, bases: old.size });
  });

  r.put('/touches', (req, res) => {
    const l = L(res);
    const fresh = (Array.isArray(req.body?.touches) ? req.body.touches : []).map((t: any) => ({ x: Number(t?.x), y: Number(t?.y) }))
      .filter((t: any) => Number.isFinite(t.x) && Number.isFinite(t.y) && t.x >= 0 && t.y >= 0 && t.x <= SENSOR_SPAN && t.y <= SENSOR_SPAN);
    const list = nameTouches(gridOf(settingsOf(db, l.world_id)), parseJson<Touch[]>(l.touches ?? '[]', []), fresh, parseJson<Seen[]>(l.look, []));
    run(db, 'UPDATE tablelink_links SET touches = ? WHERE world_id = ?', JSON.stringify(list), l.world_id);
    rebuild(d, l.world_id);
    res.json({ ok: true, touches: list.map((t) => ({ slot: t.slot, name: t.name })) });
  });

  r.post('/look', express.raw({ type: ['image/png', 'image/jpeg'], limit: '15mb' }), async (req, res, next) => {
    try {
      const l = L(res);
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length < 100) throw new HttpError(400, 'Send the screen picture as image/png or image/jpeg');
      run(db, "UPDATE tablelink_links SET look_wanted = 0, look_note = 'Reading the picture…' WHERE world_id = ?", l.world_id);
      d.hub.emit(l.world_id, 'tablelink', {}, gmOnly);
      const kind = lookKind(req.query.kind);
      const out = await readLook(d, l.world_id, body, String(req.get('content-type') ?? 'image/png').split(';')[0], kind);
      if (kind === 'screen') {
        run(db, 'UPDATE tablelink_links SET look = ?, look_note = ?, look_at = ? WHERE world_id = ?', JSON.stringify(out.tokens), out.note, now(), l.world_id);
        rebuild(d, l.world_id);
      } else {
        // A webcam over the table, or the 3D game's window: its own board, not the TV grid.
        run(db, 'UPDATE tablelink_links SET look_note = ?, look_at = ? WHERE world_id = ?', `${kind === 'photo' ? 'Camera' : '3D game'}: ${out.note}`, now(), l.world_id);
        putPicture(d, l.world_id, kind, out);
      }
      d.hub.emit(l.world_id, 'tablelink', {}, gmOnly);
      res.json({ ok: true, tokens: out.tokens.length, note: out.note });
    } catch (e) { next(e); }
  });
  app.use('/api/tablelink', r);
}

function worldRoutes(d: Deps) {
  const { db } = d;
  const r = Router();
  const W = (res: Response) => ctx(res).world.id;
  r.use(requireGM);
  r.get('/', (_req, res) => {
    const w = W(res);
    const l = one<Link>(db, 'SELECT * FROM tablelink_links WHERE world_id = ?', w);
    const s = settingsOf(db, w);
    const names = featureSetting<Record<string, string>>(s, 'tablelinkBases') ?? {};
    const g = gridOf(s);
    res.json({
      key: l ? { prefix: l.prefix, createdAt: l.created_at } : null,
      online: !!l?.last_seen_at && Date.now() - Date.parse(l.last_seen_at) < ONLINE_MS,
      lastSeenAt: l?.last_seen_at ?? null, version: l?.version ?? null, latestVersion: COMPANION_VERSION,
      sensor: l?.sensor ?? null, screen: l?.screen ?? null,
      grid: g,
      bases: (l ? parseJson<Base[]>(l.bases, []) : []).map((b) => { const p = sensorToSquares(g, b.x, b.y); return { id: b.id, name: names[b.id] ?? '', x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, at: b.at }; }),
      names,
      touches: (l ? parseJson<Touch[]>(l.touches ?? '[]', []) : []).map((t) => { const p = sensorToSquares(g, t.x, t.y); return { slot: t.slot, name: t.name, x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }; }),
      look: l ? { wanted: !!l.look_wanted, note: l.look_note, at: l.look_at, tokens: parseJson<Seen[]>(l.look, []) } : null,
      download: '/api/tablelink/tablelink.mjs',
      picture: (() => { const b = one<any>(db, "SELECT name, moved_at, tokens FROM board_pushed WHERE world_id = ? AND source = 'tablelink' AND board_id = 'picture'", w); return b ? { name: b.name, at: b.moved_at, tokens: parseJson<any[]>(b.tokens, []).map((t) => ({ name: t.name, x: t.x, y: t.y, w: t.w })) } : null; })(),
    });
  });
  r.post('/key', (_req, res) => {
    const w = W(res);
    const key = secret(KEY_PREFIX);
    run(db, `INSERT INTO tablelink_links (world_id, key_hash, prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (world_id) DO UPDATE SET key_hash = excluded.key_hash, prefix = excluded.prefix, created_by = excluded.created_by, created_at = excluded.created_at, last_seen_at = NULL`,
    w, sha256(key), key.slice(0, KEY_PREFIX.length + 4), me(res), now());
    run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', w, me(res), 'tablelink.key', '', now());
    res.status(201).json({ key });
  });
  r.delete('/key', (_req, res) => {
    const w = W(res);
    run(db, 'DELETE FROM tablelink_links WHERE world_id = ?', w);
    run(db, "DELETE FROM board_pushed WHERE world_id = ? AND source = 'tablelink'", w);
    res.json({ ok: true });
  });
  // Ask the companion for a screen look (it asks every few seconds). A new base name or grid redraws the board now.
  r.post('/look', (_req, res) => {
    const w = W(res);
    const l = one<Link>(db, 'SELECT last_seen_at FROM tablelink_links WHERE world_id = ?', w);
    if (!l) throw new HttpError(409, 'Table Link is not set up: make a key and start the companion on the GM\'s PC');
    run(db, "UPDATE tablelink_links SET look_wanted = 1, look_note = 'Waiting for the companion…' WHERE world_id = ?", w);
    d.hub.emit(w, 'tablelink', {}, gmOnly);
    res.status(202).json({ queued: true, online: !!l.last_seen_at && Date.now() - Date.parse(l.last_seen_at) < ONLINE_MS });
  });
  r.post('/redraw', (_req, res) => { rebuild(d, W(res)); res.json({ ok: true }); });
  // The four corner markers to print and lay on the mat's grid corners (a photo then finds the grid exactly).
  r.get('/markers', (_req, res) => {
    const where = ['front-left', 'front-right', 'back-right', 'back-left'];
    res.json({ markers: [0, 1, 2, 3].map((id) => ({ id, where: where[id], svg: markerSvg(id) })).filter((m) => m.svg) });
  });
  // A picture the GM sends (a phone photo of the table, a 3D game screenshot, a VTT screenshot): no companion needed.
  r.post('/picture', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '21mb' }), async (req, res, next) => {
    try {
      const w = W(res);
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length < 100) throw new HttpError(400, 'Send the picture as image/png, image/jpeg or image/webp');
      const kind = lookKind(req.query.kind ?? 'photo');
      const out = await readLook(d, w, body, String(req.get('content-type') ?? 'image/jpeg').split(';')[0], kind);
      if (kind === 'screen') {
        const l = one<Link>(db, 'SELECT world_id FROM tablelink_links WHERE world_id = ?', w);
        if (!l) throw new HttpError(409, 'A top-down screen picture goes on the Table Link TV grid: make a key first, or send it as a photo');
        run(db, 'UPDATE tablelink_links SET look = ?, look_note = ?, look_at = ? WHERE world_id = ?', JSON.stringify(out.tokens), out.note, now(), w);
        rebuild(d, w);
      } else putPicture(d, w, kind, out);
      d.hub.emit(w, 'tablelink', {}, gmOnly);
      res.json({ ok: true, kind, note: out.note, cols: out.cols ?? null, rows: out.rows ?? null, tokens: out.tokens.map((t) => ({ name: t.name, col: Math.round(t.x - t.w / 2 + 1), row: Math.round(t.y - t.w / 2 + 1), size: t.w })) });
    } catch (e) { next(e); }
  });
  return r;
}

const feature: Feature = {
  id: 'tablelink',
  schema: `
    CREATE TABLE IF NOT EXISTS tablelink_links (
      world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
      key_hash TEXT NOT NULL UNIQUE,
      prefix TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT,
      version TEXT,
      sensor TEXT,
      screen TEXT,
      bases TEXT NOT NULL DEFAULT '[]',
      touches TEXT NOT NULL DEFAULT '[]',
      look TEXT NOT NULL DEFAULT '[]',
      look_wanted INTEGER NOT NULL DEFAULT 0,
      look_note TEXT,
      look_at TEXT
    );
  `,
  settings: {
    // The TV view's grid: squares across (cols) and down (rows, 0: from a 16:9 TV), the map square at its top left, feet per square.
    tablelinkGrid: { type: 'json', default: { cols: 24, rows: 0, left: 0, top: 0, feet: 5 }, validate: validateGrid },
    // Material Plane base id → the name of the mini on it (a player character or a creature).
    tablelinkBases: { type: 'json', default: {}, validate: validateBases },
  },
  migrate: (db) => {
    const cols = (db.prepare('PRAGMA table_info(tablelink_links)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('touches')) db.exec("ALTER TABLE tablelink_links ADD COLUMN touches TEXT NOT NULL DEFAULT '[]'");
  },
  worldMount: 'tablelink',
  worldRoutes,
  appRoutes,
  mcpTools: [
    { name: 'tablelink_status', gmOnly: true, description: 'Table Link (Arkenforge and real minis on the GM\'s PC): is the companion app running, the Material Plane bases it sees and whose mini is on each, the TV grid, and the last screen look.', props: {}, call: () => ({ method: 'GET', path: '/tablelink' }) },
    { name: 'look_at_table', write: true, description: 'Ask Table Link to take a picture of the Arkenforge player view (the TV) and read where every token stands, so the battle board is up to date before a creature turn. Takes a few seconds; read_board after.', props: {}, call: () => ({ method: 'POST', path: '/tablelink/look', body: {} }) },
  ],
};
export default feature;
