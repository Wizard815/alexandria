// Lantern Deep for Alexandria: a code mod (Alexandria's docs/CODE_MODS.md) that shows the Delve addon as a little
// video game. The game is a Godot project (../game), built for the web into ../web; this mod serves those files and
// remembers the one thing the Delve addon does not: which room the party stands in (and the last quick fight, so
// players watching see it too). Every move in the game is one of the Delve addon's own routes: turns, rooms, traps,
// lights. Nothing here changes a delve.
//
// Install: this folder is in the repo's code-mods/ (copy it to /data/code-mods in Docker); approve it under
// Admin > Code mods, restart. The Delve page then gets a Game view. Needs the Delve addon.
//
// Routes:
//   GET /codemod-games/delve-game/<file>                    the built game (index.html, index.wasm, ...), public files
//   GET /api/worlds/:world/codemods/delve-game/info         { version, built, play }: is the game there to show
//   GET /api/worlds/:world/codemods/delve-game/state/:run   { runId, atRoom, order, fx } (players too: order is the
//                                                            rooms' ids only, so their map is laid out like the GM's)
//   PUT /api/worlds/:world/codemods/delve-game/state/:run   { atRoom?, fx? } (GM) where the party stands, the last fight
//
// Live event `delve` on a move, so every open Delve page (and game) catches up.

import { readFileSync, statSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, normalize, extname, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ID = 'delve-game';
const HERE = dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = normalize(join(HERE, '..', 'web'));
const MANIFEST = JSON.parse(readFileSync(new URL('../codemod.json', import.meta.url), 'utf8'));
export const PLAY_PATH = `/codemod-games/${ID}/`;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm',
  '.pck': 'application/octet-stream', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon',
};

// The exported page boots the engine from an inline script (and the config listener in export_presets.cfg); nothing
// is loaded from anywhere else, and the game never evals.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'; form-action 'none'";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS delve_game_state (
    run_id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL,
    at_room TEXT NOT NULL DEFAULT '',
    fx TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );`;

const one = (d, sql, ...p) => d.db.prepare(sql).get(...p);
const all = (d, sql, ...p) => d.db.prepare(sql).all(...p);
const run = (d, sql, ...p) => d.db.prepare(sql).run(...p);

const viewer = (res) => res.locals?.w?.viewer ?? { role: 'guest', accountId: '' };
const worldOf = (res) => res.locals?.w?.world?.id;
const isGM = (res) => viewer(res).role === 'gm';
const fail = (status, error) => Object.assign(new Error(error), { status });

/** A route that answers its return value as JSON, and a thrown fail(...) as { error } with its status. */
function handler(fn) {
  return (req, res) => {
    try {
      const out = fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e) {
      if (!res.headersSent) res.status(e.status ?? 500).json({ error: e.status ? e.message : 'Something went wrong in the delve game mod' });
      if (!e.status) console.error('delve-game:', e);
    }
  };
}

export const built = () => existsSync(join(WEB_DIR, 'index.html')) && existsSync(join(WEB_DIR, 'index.wasm'));

/** The run, if it is in this world and the viewer may see it (players: running delves only, as the Delve addon). */
function runOf(d, res, runId) {
  let r;
  try { r = one(d, 'SELECT id, status FROM delve_runs WHERE id = ? AND world_id = ?', runId, worldOf(res)); } catch { throw fail(409, 'The Delve addon is not installed'); }
  if (!r || (!isGM(res) && r.status !== 'running')) throw fail(404, 'No such delve');
  return r;
}

/** A quick fight's replay data: numbers only (never the encounter's text, which is the GM's). */
export function cleanFx(fx) {
  if (!fx || typeof fx !== 'object') return {};
  const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
  return {
    id: String(fx.id ?? '').slice(0, 60), kind: fx.kind === 'fight' ? 'fight' : 'none', n: int(fx.n, 1, 6), tile: int(fx.tile, 0, 131),
    heroes: int(fx.heroes, 1, 8), level: int(fx.level, 1, 99), seed: int(fx.seed, 0, 0xffffffff), room: String(fx.room ?? '').slice(0, 60),
  };
}

function stateOut(d, runId) {
  const s = one(d, 'SELECT * FROM delve_game_state WHERE run_id = ?', runId);
  // the same order as the Delve addon lists rooms, so the map is laid out the same for everyone
  const order = all(d, 'SELECT id FROM delve_rooms WHERE run_id = ? ORDER BY ord, name', runId).map((x) => x.id);
  let fx = {};
  try { fx = JSON.parse(s?.fx ?? '{}'); } catch { /* none */ }
  return { runId, atRoom: s?.at_room ?? '', order, fx };
}

// Files are read once and kept (the wasm also gzipped once): the game is a few files that change only on reinstall.
const cache = new Map();
function file(name) {
  if (cache.has(name)) return cache.get(name);
  const full = normalize(join(WEB_DIR, name));
  if (!full.startsWith(WEB_DIR + sep)) return null;
  let st;
  try { st = statSync(full); } catch { return null; }
  if (!st.isFile()) return null;
  const body = readFileSync(full);
  const type = TYPES[extname(full)] ?? 'application/octet-stream';
  const zip = /\.(wasm|js|pck|html)$/.test(full) ? gzipSync(body, { level: 6 }) : null;
  const out = { body, zip, type, etag: `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"` };
  cache.set(name, out);
  return out;
}

export default {
  id: ID,
  schema: SCHEMA,

  appRoutes(app) {
    app.use(PLAY_PATH, (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const name = decodeURIComponent(req.path.replace(/^\/+/, '')) || 'index.html';
      const f = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(name) && !name.includes('..') ? file(name) : null;
      if (!f) return next();
      res.setHeader('Content-Type', f.type);
      res.setHeader('ETag', f.etag);
      res.setHeader('Cache-Control', f.type.startsWith('text/html') ? 'no-cache' : 'public, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Alexandria answers X-Frame-Options: DENY everywhere; the game is meant to sit in a frame on Alexandria's own pages.
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Content-Security-Policy', CSP);
      if (req.headers['if-none-match'] === f.etag) return res.status(304).end();
      if (f.zip && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        return res.end(req.method === 'HEAD' ? undefined : f.zip);
      }
      res.end(req.method === 'HEAD' ? undefined : f.body);
    });
  },

  worldRoutes(d) {
    const r = d.Router();
    r.get('/info', handler(() => ({ version: MANIFEST.version, built: built(), play: `${PLAY_PATH}index.html` })));
    r.get('/state/:run', handler((req, res) => stateOut(d, runOf(d, res, String(req.params.run)).id)));
    r.put('/state/:run', handler((req, res) => {
      if (!isGM(res)) throw fail(403, 'Only the Game Master moves the party');
      const x = runOf(d, res, String(req.params.run));
      const b = req.body ?? {};
      const prev = one(d, 'SELECT * FROM delve_game_state WHERE run_id = ?', x.id);
      let at = prev?.at_room ?? '';
      if (b.atRoom !== undefined) {
        at = String(b.atRoom ?? '');
        if (at && !one(d, 'SELECT 1 FROM delve_rooms WHERE id = ? AND run_id = ?', at, x.id)) throw fail(400, "atRoom must be one of this delve's rooms");
      }
      const fx = b.fx !== undefined ? JSON.stringify(cleanFx(b.fx)) : prev?.fx ?? '{}';
      run(d, `INSERT INTO delve_game_state (run_id, world_id, at_room, fx, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET at_room = excluded.at_room, fx = excluded.fx, updated_at = excluded.updated_at`, x.id, worldOf(res), at, fx, new Date().toISOString());
      try { d.hub.emit(worldOf(res), 'delve', {}, () => true); } catch { /* a live event never breaks a move */ }
      return stateOut(d, x.id);
    }));
    return r;
  },
};
