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
//   PUT  /api/tablelink/bases           companion: {bases: [{id, x, y}]} raw sensor positions
//   POST /api/tablelink/look            companion: the screen picture (image/png or image/jpeg body)
//   GET  /api/worlds/:w/tablelink       GM: status, bases seen, last look
//   POST /api/worlds/:w/tablelink/key   GM: a new key (the old one stops) · DELETE: unlink
//   POST /api/worlds/:w/tablelink/look  GM (or Minerva): ask the companion for a screen look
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
import { putBoard, type BoardToken } from '../battlemap/board.ts';
import { visionCheck } from '../fog/vision.ts';
import type { Feature } from '../types.ts';

export const COMPANION_VERSION = '1.0.0';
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

interface Link { world_id: string; key_hash: string; prefix: string; created_by: string; created_at: string; last_seen_at: string | null; version: string | null; sensor: string | null; screen: string | null; bases: string; look: string; look_wanted: number; look_note: string | null; look_at: string | null }
interface Base { id: string; x: number; y: number; at: string }
interface Seen { name: string; x: number; y: number; w: number }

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

/** The board from the bases and the last screen look: a named base wins over a look of the same name. */
export function rebuild(d: Deps, worldId: string): boolean {
  const l = one<Link>(d.db, 'SELECT * FROM tablelink_links WHERE world_id = ?', worldId);
  if (!l) return false;
  const s = settingsOf(d.db, worldId);
  const g = gridOf(s);
  const names = featureSetting<Record<string, string>>(s, 'tablelinkBases') ?? {};
  const tokens: BoardToken[] = [];
  for (const b of parseJson<Base[]>(l.bases, [])) {
    const p = sensorToSquares(g, b.x, b.y);
    tokens.push({ id: `base:${b.id}`, name: names[b.id]?.trim() || `Base ${b.id}`, x: p.x, y: p.y, w: 1, h: 1, hidden: false, side: null, account: null });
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

const LOOK_PROMPT = (g: TvGrid, names: string[]) => [
  'You read a picture of a tabletop battle map shown on a TV (a screenshot of the player view), for a Game Master.',
  `The picture shows a square grid ${g.cols} squares across and ${g.rows} down. Column 1 is the left edge, row 1 the top edge.`,
  'List every creature token or miniature on the map, and the square its center is on. Big creatures: the number of squares wide in "size".',
  names.length ? `The creatures in the fight are: ${names.join(', ')}. Use those names when a token matches one (by its label, picture or color); otherwise a short plain name like "wolf".` : 'Name each by its label, or a short plain name like "wolf".',
  'Answer only with JSON: {"tokens":[{"name":"","col":1,"row":1,"size":1}]}.',
].join('\n');

/** Ask the vision model where the tokens are on a screen picture; the result goes on the board. */
export async function readLook(d: Deps, worldId: string, image: Buffer, mime: string): Promise<{ tokens: Seen[]; note: string }> {
  const check = await visionCheck(d);
  if (!check.model || check.sees === 'no') return { tokens: [], note: check.why };
  const g = gridOf(settingsOf(d.db, worldId));
  const names = all<any>(d.db, `SELECT name FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId).map((c) => c.name).slice(0, 40);
  let content = '';
  try {
    const r = await chat(d, 'vision', { messages: [{ role: 'system', content: LOOK_PROMPT(g, names) }, { role: 'user', content: 'The table now.', images: [`data:${mime};base64,${image.toString('base64')}`] }], json: true, maxTokens: 1200, temperature: 0 });
    content = r.content;
  } catch (e) {
    if (e instanceof ModelUnavailable) return { tokens: [], note: `The vision model did not answer: ${String(e.message).slice(0, 160)}` };
    throw e;
  }
  let j: any = null;
  try { j = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)); } catch { /* not JSON */ }
  const tokens: Seen[] = (Array.isArray(j?.tokens) ? j.tokens : []).slice(0, 60).map((t: any) => {
    const col = Math.round(Number(t?.col)), row = Math.round(Number(t?.row)), size = Math.max(1, Math.min(6, Math.round(Number(t?.size) || 1)));
    return { name: String(t?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80), x: col - 1 + size / 2, y: row - 1 + size / 2, w: size, ok: col >= 1 && row >= 1 && col <= g.cols + 1 && row <= g.rows + 1 };
  }).filter((t: any) => t.name && t.ok).map(({ ok: _ok, ...t }: any) => t);
  return { tokens, note: `${check.model} saw ${tokens.length} token${tokens.length === 1 ? '' : 's'}` };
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

  r.post('/look', express.raw({ type: ['image/png', 'image/jpeg'], limit: '15mb' }), async (req, res, next) => {
    try {
      const l = L(res);
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length < 100) throw new HttpError(400, 'Send the screen picture as image/png or image/jpeg');
      run(db, "UPDATE tablelink_links SET look_wanted = 0, look_note = 'Reading the picture…' WHERE world_id = ?", l.world_id);
      d.hub.emit(l.world_id, 'tablelink', {}, gmOnly);
      const out = await readLook(d, l.world_id, body, String(req.get('content-type') ?? 'image/png').split(';')[0]);
      run(db, 'UPDATE tablelink_links SET look = ?, look_note = ?, look_at = ? WHERE world_id = ?', JSON.stringify(out.tokens), out.note, now(), l.world_id);
      rebuild(d, l.world_id);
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
      look: l ? { wanted: !!l.look_wanted, note: l.look_note, at: l.look_at, tokens: parseJson<Seen[]>(l.look, []) } : null,
      download: '/api/tablelink/tablelink.mjs',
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
  worldMount: 'tablelink',
  worldRoutes,
  appRoutes,
  mcpTools: [
    { name: 'tablelink_status', gmOnly: true, description: 'Table Link (Arkenforge and real minis on the GM\'s PC): is the companion app running, the Material Plane bases it sees and whose mini is on each, the TV grid, and the last screen look.', props: {}, call: () => ({ method: 'GET', path: '/tablelink' }) },
    { name: 'look_at_table', write: true, description: 'Ask Table Link to take a picture of the Arkenforge player view (the TV) and read where every token stands, so the battle board is up to date before a creature turn. Takes a few seconds; read_board after.', props: {}, call: () => ({ method: 'POST', path: '/tablelink/look', body: {} }) },
  ],
};
export default feature;
