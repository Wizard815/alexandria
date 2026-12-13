// A grid on Alexandria's own map: squares or hexes, which the GM picks per map picture, and tokens ("pieces") on it.
// With a grid set, the map is a battle board of its own (source 'alexandria'), so a fight needs no VTT: Minerva
// reads where each piece stands and can move them, players drag their own.
//
// Pieces are map pins (kind 'pin') with data.piece = { side, size, account, at }: they keep the map's rules for who
// sees them (visibility, hidden by the GM, fog). Their x and y stay 0-100 like every mark; the grid turns them into
// cells. A cell is `cols` across the picture; the picture's shape (aspect, width / height) gives the rows.
//
//   GET    /battlemap/grid?map=&pic=   the grid of one map picture (everyone: players draw it too)
//   PUT    /battlemap/grid             {map, pic, kind, cols, offX, offY, feet, aspect, opacity, players} (GM)
//   POST   /battlemap/pieces           {map, pic, x, y, label, side, size, account} a new piece, snapped to a cell
//   PUT    /battlemap/pieces/:id       {pic, x, y} move it (the GM, or the player it belongs to)
//   PATCH  /battlemap/pieces/:id       {label, side, size, account} (GM)
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { canSee } from '../../core/policy.ts';
import { HttpError, id, now, oneOf, parseJson, str } from '../../core/util.ts';
import { ctx, isGM, me, settings } from '../../routes/_shared.ts';
import { addBoardSource, hexAt, hexCenter, type Board, type BoardToken, type GridKind, type Side } from './board.ts';

export const GRID_SCHEMA = `
  CREATE TABLE IF NOT EXISTS map_grids (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    map_id TEXT NOT NULL,
    pic TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'none',
    cols REAL NOT NULL DEFAULT 24,
    off_x REAL NOT NULL DEFAULT 0,
    off_y REAL NOT NULL DEFAULT 0,
    feet REAL NOT NULL DEFAULT 5,
    aspect REAL NOT NULL DEFAULT 1.6,
    opacity REAL NOT NULL DEFAULT 0.35,
    players INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (world_id, map_id, pic)
  );
`;

export type GridChoice = 'none' | GridKind;
const KINDS: GridChoice[] = ['none', 'square', 'hex-pointy', 'hex-flat'];
const SIDES: Side[] = ['friend', 'foe', 'neutral'];
const SIZES = [0.5, 1, 2, 3, 4];

export interface MapGrid { mapId: string; pic: string; kind: GridChoice; cols: number; offX: number; offY: number; feet: number; aspect: number; opacity: number; players: boolean; at: string | null }

const DEFAULT = (mapId: string, pic: string): MapGrid => ({ mapId, pic, kind: 'none', cols: 24, offX: 0, offY: 0, feet: 5, aspect: 1.6, opacity: 0.35, players: true, at: null });
const fromRow = (r: any): MapGrid => ({ mapId: r.map_id, pic: r.pic, kind: KINDS.includes(r.kind) ? r.kind : 'none', cols: r.cols, offX: r.off_x, offY: r.off_y, feet: r.feet, aspect: r.aspect, opacity: r.opacity, players: !!r.players, at: r.updated_at });

export function gridOf(d: Deps, w: string, mapId: string, pic: string): MapGrid {
  const r = one<any>(d.db, 'SELECT * FROM map_grids WHERE world_id = ? AND map_id = ? AND pic = ?', w, mapId, pic);
  return r ? fromRow(r) : DEFAULT(mapId, pic);
}

const clampNum = (v: unknown, f: string, lo: number, hi: number, dflt: number) => {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new HttpError(400, `${f} must be a number from ${lo} to ${hi}`);
  return Math.round(n * 10_000) / 10_000;
};

/** Cells down the picture. */
export const rowsOf = (g: MapGrid) => g.cols / g.aspect;
/** A point on the picture (0-100) in board units (cells from the grid's top left). */
export const toBoard = (g: MapGrid, x: number, y: number) => ({ x: (x / 100) * g.cols - g.offX, y: (y / 100) * rowsOf(g) - g.offY });
export const toPicture = (g: MapGrid, x: number, y: number) => ({ x: ((x + g.offX) / g.cols) * 100, y: ((y + g.offY) / rowsOf(g)) * 100 });

/** The center of the cell a board point is in; a piece bigger than one cell sits on cell corners. */
export function snapCell(kind: GridKind, x: number, y: number, size = 1): { x: number; y: number } {
  if (kind === 'square') {
    const odd = Math.round(size) % 2 === 1 || size < 1;
    const f = (v: number) => (odd ? Math.floor(v) + 0.5 : Math.round(v));
    return { x: f(x), y: f(y) };
  }
  const h = hexAt(kind, x, y);
  return hexCenter(kind, h.q, h.r);
}

const snapPicture = (g: MapGrid, x: number, y: number, size: number) => {
  if (g.kind === 'none') return { x, y };
  const b = toBoard(g, x, y);
  const c = snapCell(g.kind, b.x, b.y, size);
  const p = toPicture(g, c.x, c.y);
  return { x: Math.min(100, Math.max(0, Math.round(p.x * 100) / 100)), y: Math.min(100, Math.max(0, Math.round(p.y * 100) / 100)) };
};

const W = (res: any) => ctx(res).world.id;
const mapKey = (v: unknown) => str(v, 'map', { max: 60 });
const picKey = (v: unknown) => str(v ?? 'none', 'pic', { max: 200 }) || 'none';

function pieceRow(d: Deps, w: string, markId: string) {
  const m = one<any>(d.db, "SELECT * FROM map_marks WHERE world_id = ? AND id = ? AND kind = 'pin'", w, markId);
  const data = m ? parseJson<any>(m.data, {}) : null;
  if (!m || !data?.piece) throw new HttpError(404, 'No such token');
  return { m, data };
}

/** Tell the screens a piece changed (each reloads its marks, and gets only what it may see). */
const told = (d: Deps, w: string, m: any) => {
  d.hub.emit(w, 'map-mark', { id: m.id, map_id: m.map_id }, (v) => canSee(v, m.visibility, m.author_id));
  d.hub.emit(w, 'battlemap', { kind: 'move' }, (v) => v.role === 'gm');
};

export function gridRoutes(d: Deps) {
  const r = Router();
  r.get('/grid', (req, res) => {
    const g = gridOf(d, W(res), mapKey(req.query.map ?? 'world'), picKey(req.query.pic));
    // A grid the GM keeps to themselves is not drawn for players (pieces still snap to it).
    res.json(!isGM(res) && !g.players ? { ...g, hidden: true } : g);
  });
  r.put('/grid', (req, res) => {
    if (!isGM(res)) throw new HttpError(403, 'Only the GM sets the grid');
    const w = W(res);
    const b = req.body ?? {};
    const mapId = mapKey(b.map ?? 'world'), pic = picKey(b.pic);
    const cur = gridOf(d, w, mapId, pic);
    const g: MapGrid = {
      mapId, pic,
      kind: b.kind === undefined ? cur.kind : oneOf(b.kind, 'kind', KINDS),
      cols: clampNum(b.cols, 'cols', 2, 300, cur.cols),
      offX: clampNum(b.offX, 'offX', -1, 1, cur.offX),
      offY: clampNum(b.offY, 'offY', -1, 1, cur.offY),
      feet: clampNum(b.feet, 'feet', 0.5, 1000, cur.feet),
      aspect: clampNum(b.aspect, 'aspect', 0.1, 10, cur.aspect),
      opacity: clampNum(b.opacity, 'opacity', 0, 1, cur.opacity),
      players: b.players === undefined ? cur.players : b.players !== false,
      at: now(),
    };
    run(d.db, `INSERT INTO map_grids (world_id, map_id, pic, kind, cols, off_x, off_y, feet, aspect, opacity, players, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (world_id, map_id, pic) DO UPDATE SET kind = excluded.kind, cols = excluded.cols, off_x = excluded.off_x, off_y = excluded.off_y, feet = excluded.feet,
        aspect = excluded.aspect, opacity = excluded.opacity, players = excluded.players, updated_at = excluded.updated_at`,
      w, mapId, pic, g.kind, g.cols, g.offX, g.offY, g.feet, g.aspect, g.opacity, g.players ? 1 : 0, g.at);
    d.hub.emit(w, 'map-grid', { mapId, pic }, () => true);
    d.hub.emit(w, 'battlemap', { kind: 'grid' }, (v) => v.role === 'gm');
    res.json(g);
  });

  r.post('/pieces', (req, res) => {
    const c = ctx(res);
    const w = c.world.id;
    const b = req.body ?? {};
    const gm = isGM(res);
    if (c.viewer.role !== 'gm' && c.viewer.role !== 'player') throw new HttpError(403, 'Sign in as a player or the GM');
    if (!gm && !settings(res).mapPins) throw new HttpError(403, 'Pins are off for this world');
    const mapId = mapKey(b.map ?? 'world');
    const g = gridOf(d, w, mapId, picKey(b.pic));
    const size = SIZES.includes(Number(b.size)) ? Number(b.size) : 1;
    const x = Number(b.x), y = Number(b.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 100 || y < 0 || y > 100) throw new HttpError(400, 'x and y are 0 to 100 across and down the picture');
    // A player places only their own token, on the party's side.
    const account = gm ? (typeof b.account === 'string' && b.account ? b.account.slice(0, 60) : null) : me(res);
    const side: Side = gm ? (SIDES.includes(b.side) ? b.side : 'foe') : 'friend';
    const visibility = gm ? oneOf(b.visibility, 'visibility', ['party', 'gm'] as const, 'party') : 'party';
    const p = snapPicture(g, x, y, size);
    const data = { ...p, label: str(b.label, 'label', { max: 80, optional: true }) || 'Token', piece: { side, size, account, at: now() } };
    const m = { id: id('mk_'), world_id: w, map_id: mapId, author_id: me(res), kind: 'pin', data, visibility, created_at: now() };
    run(d.db, 'INSERT INTO map_marks (id, world_id, map_id, author_id, kind, data, visibility, hidden_by_gm, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)', m.id, w, mapId, m.author_id, 'pin', JSON.stringify(data), visibility, m.created_at);
    told(d, w, m);
    res.status(201).json(m);
  });

  r.put('/pieces/:id', (req, res) => {
    const w = W(res);
    const { m, data } = pieceRow(d, w, String(req.params.id));
    if (!isGM(res) && !(data.piece.account && data.piece.account === me(res))) throw new HttpError(403, 'You can only move your own token');
    const x = Number(req.body?.x), y = Number(req.body?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 100 || y < 0 || y > 100) throw new HttpError(400, 'x and y are 0 to 100 across and down the picture');
    const p = snapPicture(gridOf(d, w, m.map_id, picKey(req.body?.pic)), x, y, data.piece.size ?? 1);
    run(d.db, 'UPDATE map_marks SET data = ? WHERE id = ?', JSON.stringify({ ...data, ...p, piece: { ...data.piece, at: now() } }), m.id);
    told(d, w, m);
    res.json({ ok: true, ...p });
  });

  r.patch('/pieces/:id', (req, res) => {
    if (!isGM(res)) throw new HttpError(403, 'Only the GM changes a token');
    const w = W(res);
    const { m, data } = pieceRow(d, w, String(req.params.id));
    const b = req.body ?? {};
    const piece = { ...data.piece };
    if (b.side !== undefined) piece.side = oneOf(b.side, 'side', SIDES);
    if (b.size !== undefined) { if (!SIZES.includes(Number(b.size))) throw new HttpError(400, `size is one of ${SIZES.join(', ')} cells`); piece.size = Number(b.size); }
    if (b.account !== undefined) piece.account = typeof b.account === 'string' && b.account ? b.account.slice(0, 60) : null;
    const label = b.label === undefined ? data.label : str(b.label, 'label', { max: 80, optional: true }) || 'Token';
    run(d.db, 'UPDATE map_marks SET data = ? WHERE id = ?', JSON.stringify({ ...data, label, piece }), m.id);
    told(d, w, m);
    res.json({ ok: true });
  });
  return r;
}

const boardId = (g: { mapId: string; pic: string }) => `${g.mapId}|${g.pic}`;

addBoardSource({
  name: 'alexandria',
  label: 'Alexandria map',
  boards: (d, w) => {
    const out: Board[] = [];
    let grids: any[] = [];
    try { grids = all<any>(d.db, "SELECT * FROM map_grids WHERE world_id = ? AND kind != 'none'", w); } catch { return out; }
    for (const g of grids.map(fromRow)) {
      if (g.kind === 'none') continue;
      const marks = all<any>(d.db, "SELECT * FROM map_marks WHERE world_id = ? AND map_id = ? AND kind = 'pin' AND json_extract(data, '$.piece') IS NOT NULL", w, g.mapId);
      let at = g.at ?? '';
      const tokens: BoardToken[] = marks.map((m) => {
        const x = parseJson<any>(m.data, {});
        const p = toBoard(g, Number(x.x), Number(x.y));
        const size = Number(x.piece?.size) || 1;
        const when = x.piece?.at ?? m.created_at;
        if (when > at) at = when;
        return { id: m.id, name: String(x.label ?? 'Token'), x: p.x, y: p.y, w: size, h: size, hidden: !!m.hidden_by_gm || m.visibility === 'gm', side: SIDES.includes(x.piece?.side) ? x.piece.side : null, account: x.piece?.account ?? null };
      });
      const label = g.pic === 'none' ? '' : g.pic.startsWith('lib:') ? ' (library picture)' : ' (source picture)';
      out.push({ source: 'alexandria', id: boardId(g), name: `Map ${g.mapId}${label}`, cols: g.cols, rows: rowsOf(g), feet: g.feet, at, tokens, canMove: true, grid: g.kind });
    }
    return out;
  },
  move: (d, w, bid, tokenId, x, y) => {
    const i = bid.indexOf('|');
    const g = gridOf(d, w, bid.slice(0, i), bid.slice(i + 1));
    if (g.kind === 'none') throw new HttpError(404, 'That map has no grid');
    const { m, data } = pieceRow(d, w, tokenId);
    if (m.map_id !== g.mapId) throw new HttpError(404, 'No such token on that map');
    const c = snapCell(g.kind, x, y, data.piece.size ?? 1);
    const p = toPicture(g, c.x, c.y);
    if (p.x < 0 || p.x > 100 || p.y < 0 || p.y > 100) throw new HttpError(400, 'That cell is off the map');
    run(d.db, 'UPDATE map_marks SET data = ? WHERE id = ?', JSON.stringify({ ...data, x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, piece: { ...data.piece, at: now() } }), m.id);
    told(d, w, m);
  },
});
