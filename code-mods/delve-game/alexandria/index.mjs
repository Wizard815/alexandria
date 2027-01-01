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
//   PUT .../map/:run      { rooms: { id: { from, kind } } } (GM) the dungeon plan: which room opens off which, kinds
//   POST .../vote/:run    { room } (players) where they want to go; the GM sees the votes and moves the party
//   GET/PUT .../looks[/:who]  30 hero looks, one per player (players their own, the GM anyone's)
//   GET/POST/PUT/DELETE .../foes[/:id]  (GM) the Foes list: 16 defaults (rules.mjs) plus the GM's own
//   GET/PUT .../party/:run  who dives, companions (GM), fight stats from sheets and packs (GM; a player their own)
//   GET/POST/PUT .../fight/:run, POST .../fight/:run/act|cond|end   the turn-based board (fight.mjs)
//   POST .../apply/:aid     (GM) after a fight: spent spell slots and changed conditions onto a player's sheet
//
// Live event `delve` on a move, so every open Delve page (and game) catches up.

import { randomUUID } from 'node:crypto';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, normalize, extname, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRAFT_SCHEMA, cleanDraft, draftMessages, gatherSources, tableRows } from './draft.mjs';
import { act as fightAct, current as fightCurrent, dying, fightResult, fightView, healthOf, newFight, setCond, unit as fightUnit } from './fight.mjs';
import { CONTENTS, DOORS, PREMADE, TEMPLATES, asTemplate, checkDraft, generate } from './templates.mjs';
import { BOARD_ONLY, CONDITIONS, CUSTOM, DEFAULT_FOES, FOE_LOOKS, LOOKS, ROOM_KINDS, cleanFoe, cleanNpc, heroStats, lookOf, potionDice } from './rules.mjs';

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
  );
  CREATE TABLE IF NOT EXISTS delve_game_looks (
    world_id TEXT NOT NULL,
    who TEXT NOT NULL,
    look INTEGER NOT NULL,
    PRIMARY KEY (world_id, who)
  );
  CREATE TABLE IF NOT EXISTS delve_game_foes (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL,
    name TEXT NOT NULL,
    look INTEGER NOT NULL DEFAULT 0,
    hp INTEGER NOT NULL,
    ac INTEGER NOT NULL,
    hit INTEGER NOT NULL,
    damage TEXT NOT NULL,
    words TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS delve_game_source (
    run_id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL,
    page_id TEXT NOT NULL,
    page_title TEXT NOT NULL,
    table_name TEXT NOT NULL DEFAULT '',
    saved_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS delve_game_ideas (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL,
    by_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    sprite TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    answer TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE TABLE IF NOT EXISTS delve_game_sprites (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    world_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    png TEXT NOT NULL,
    by_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS delve_game_templates (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL,
    name TEXT NOT NULL,
    blurb TEXT NOT NULL DEFAULT '',
    level INTEGER NOT NULL DEFAULT 1,
    draft TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`;

// Columns added after 0.1.0: the run's party (who is not diving, companions), the dungeon plan (which room opens off
// which, room kinds) and the players' votes for where to go next.
function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(delve_game_state)').all().map((c) => c.name);
  for (const c of ['party', 'rooms', 'votes', 'fight']) if (!cols.includes(c)) db.exec(`ALTER TABLE delve_game_state ADD COLUMN ${c} TEXT NOT NULL DEFAULT '{}'`);
  // 0.5: a foe's saving throw bonus and the condition its hit gives ({ save, rider })
  const foeCols = db.prepare('PRAGMA table_info(delve_game_foes)').all().map((c) => c.name);
  if (!foeCols.includes('extra')) db.exec("ALTER TABLE delve_game_foes ADD COLUMN extra TEXT NOT NULL DEFAULT '{}'");
}

const one = (d, sql, ...p) => d.db.prepare(sql).get(...p);
const all = (d, sql, ...p) => d.db.prepare(sql).all(...p);
const run = (d, sql, ...p) => d.db.prepare(sql).run(...p);
const json = (s, dflt) => { try { const v = JSON.parse(s ?? ''); return v && typeof v === 'object' ? v : dflt; } catch { return dflt; } };
const now = () => new Date().toISOString();

const viewer = (res) => res.locals?.w?.viewer ?? { role: 'guest', accountId: '' };
const worldOf = (res) => res.locals?.w?.world?.id;
const me = (res) => String(viewer(res).accountId ?? viewer(res).id ?? '');
const isGM = (res) => viewer(res).role === 'gm';
const fail = (status, error) => Object.assign(new Error(error), { status });

/** A route that answers its return value (or promise) as JSON, and a thrown fail(...) as { error } with its status. */
function handler(fn) {
  const oops = (res, e) => {
    if (!res.headersSent) res.status(e.status ?? 500).json({ error: e.status ? e.message : 'Something went wrong in the delve game mod' });
    if (!e.status) console.error('delve-game:', e);
  };
  return (req, res) => {
    try {
      const out = fn(req, res);
      if (out && typeof out.then === 'function') {
        out.then((v) => { if (v !== undefined && !res.headersSent) res.json(v); }, (e) => oops(res, e));
      } else if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e) {
      oops(res, e);
    }
  };
}

/** One of this world's own routes, as the person asking (their token or cookie), like core features do (selfCall). */
async function selfCall(req, method, path, body) {
  const base = req.baseUrl.replace(/\/codemods\/delve-game$/, '');
  const auth = String(req.headers.authorization ?? '');
  const r = await fetch(`http://127.0.0.1:${req.socket.localPort}${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : { Cookie: String(req.headers.cookie ?? '') }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(r.status >= 400 && r.status < 600 ? r.status : 502, String(j?.error ?? `${path}: ${r.status}`));
  return j;
}

/**
 * Each player's page in the world's spell book (features/spells), for the party's fight numbers: the spells they
 * know, their spell level and casting ability, and in a world that casts with mana (the MANA house rule) their pool,
 * the cost table and each spell's own cost. Asked as the caller, so a player gets only their own. A world without
 * the spell book (or a player without a page) gets nothing here, and the sheet's own spells and slots count.
 */
async function booksOf(req, res, d) {
  const out = {};
  let book;
  try { book = await selfCall(req, 'GET', '/spells'); } catch { return out; }
  const w = worldOf(res);
  const ids = all(d, "SELECT account_id AS id FROM members WHERE world_id = ? AND role = 'player'", w).map((x) => x.id)
    .filter((id) => isGM(res) || id === me(res));
  for (const aid of ids) {
    let c;
    try { c = await selfCall(req, 'GET', `/spells/characters/${encodeURIComponent(aid)}`); } catch { continue; }
    const score = c?.castingAbility ? Number(c.abilities?.[c.castingAbility]) : NaN;
    const mana = book?.mana?.on && c?.mana?.on && c.mana.max != null
      ? { now: c.mana.now ?? c.mana.max, max: c.mana.max, top: c.mana.maxCastLevel ?? null, costs: book.mana.costs, over: book.mana.overdraw === true }
      : null;
    out[aid] = {
      names: (Array.isArray(c?.known) ? c.known : []).map((s) => ({ name: String(s?.name ?? ''), cost: s?.manaCost ?? null })).filter((s) => s.name),
      level: c?.level ?? null, castMod: Number.isFinite(score) ? Math.floor((score - 10) / 2) : null, mana,
    };
  }
  return out;
}

/** cleanFoe/cleanNpc throw plain messages: a 400 here. */
const bad = (fn) => { try { return fn(); } catch (e) { throw fail(400, e.message); } };

export const built = () => existsSync(join(WEB_DIR, 'index.html')) && existsSync(join(WEB_DIR, 'index.wasm'));

/** The run, if it is in this world and the viewer may see it (players: running delves only, as the Delve addon). */
function runOf(d, res, runId) {
  let r;
  try { r = one(d, 'SELECT id, status, depth FROM delve_runs WHERE id = ? AND world_id = ?', runId, worldOf(res)); } catch { throw fail(409, 'The Delve addon is not installed'); }
  if (!r || (!isGM(res) && r.status !== 'running')) throw fail(404, 'No such delve');
  return r;
}

const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
const ints = (a, max, lo, hi) => (Array.isArray(a) ? a.slice(0, max).map((v) => int(v, lo, hi)) : []);

/**
 * A quick fight's replay: numbers only (never the encounter's text, which is the GM's). The GM's game sends every
 * blow, so players watching see exactly the same fight. Blows are [from (0 hero, 1 foe), who, target, amount, kind]
 * with kind 0 hit, 1 miss, 2 heal, 3 potion, 4 crit.
 */
export function cleanFx(fx) {
  if (!fx || typeof fx !== 'object') return {};
  return {
    id: String(fx.id ?? '').slice(0, 60), kind: fx.kind === 'fight' ? 'fight' : 'none', room: String(fx.room ?? '').slice(0, 60),
    win: fx.win === true, rounds: int(fx.rounds, 0, 99),
    heroes: (Array.isArray(fx.heroes) ? fx.heroes : []).slice(0, 12).map((h) => ({ id: String(h?.id ?? '').slice(0, 60), look: lookOf(h?.look, LOOKS), hp: int(h?.hp, -999, 9999), maxHp: int(h?.maxHp, 1, 9999) })),
    foes: (Array.isArray(fx.foes) ? fx.foes : []).slice(0, 8).map((f) => ({ look: lookOf(f?.look, FOE_LOOKS), hp: int(f?.hp, 1, 9999) })),
    blows: (Array.isArray(fx.blows) ? fx.blows : []).slice(0, 400).map((b) => ints(b, 5, -1, 9999)).filter((b) => b.length === 5),
  };
}

/**
 * The replay as a player (who: their account id) gets it: hit points for their own hero only. The foes and the other
 * heroes have how hurt they look (healthOf), at the start and as a sixth number on each blow or heal that lands on them.
 */
export function fxForPlayers(fx, who = '') {
  if (!Array.isArray(fx?.foes) || !Array.isArray(fx?.blows)) return fx;
  const heroes = Array.isArray(fx.heroes) ? fx.heroes : [];
  const side = (list) => list.map((u) => ({ now: u.hp, max: u.maxHp ?? u.hp, own: !!who && u.id === who }));
  const H = side(heroes), F = side(fx.foes);
  return {
    ...fx, foes: fx.foes.map((f) => ({ look: f.look })),
    heroes: heroes.map((h, i) => (H[i].own ? h : { id: h.id, look: h.look, health: healthOf(h.hp, h.maxHp) })),
    blows: fx.blows.map((b) => {
      const [from, , target, amount, kind] = b;
      if (kind === 1) return b;
      const heals = kind === 2 || kind === 3, t = (from === 0 && !heals ? F : H)[target];
      if (!t) return b;
      t.now = heals ? Math.min(t.max, Math.max(0, t.now) + amount) : Math.max(0, t.now - amount);
      return t.own ? b : [...b, healthOf(t.now, t.max)];
    }),
  };
}

function rowOf(d, runId) {
  return one(d, 'SELECT * FROM delve_game_state WHERE run_id = ?', runId);
}

function saveRow(d, runId, worldId, patch) {
  const prev = rowOf(d, runId);
  const v = {
    at_room: prev?.at_room ?? '', fx: prev?.fx ?? '{}', party: prev?.party ?? '{}', rooms: prev?.rooms ?? '{}', votes: prev?.votes ?? '{}', fight: prev?.fight ?? '{}', ...patch,
  };
  run(d, `INSERT INTO delve_game_state (run_id, world_id, at_room, fx, party, rooms, votes, fight, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET at_room = excluded.at_room, fx = excluded.fx, party = excluded.party, rooms = excluded.rooms,
    votes = excluded.votes, fight = excluded.fight, updated_at = excluded.updated_at`, runId, worldId, v.at_room, v.fx, v.party, v.rooms, v.votes, v.fight, now());
  try { d.hub.emit(worldId, 'delve', {}, () => true); } catch { /* a live event never breaks a move */ }
}

const nameOf = (d, worldId, aid) => {
  const m = one(d, 'SELECT a.display_name, m.character_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.account_id = ?', worldId, aid);
  return m ? m.character_name || m.display_name : '?';
};

/** Who votes for which room, by room: { roomId: [names] } (everyone sees the names, like a show of hands). */
function votesOut(d, worldId, row) {
  const out = {};
  for (const [aid, room] of Object.entries(json(row?.votes, {}))) (out[room] ??= []).push(nameOf(d, worldId, aid));
  return out;
}

/** The dungeon plan: { roomId: { from, kind } } for rooms that still exist. */
function roomsOut(d, runId, row, gm = true) {
  const states = new Map(all(d, 'SELECT id, state FROM delve_rooms WHERE run_id = ?', runId).map((x) => [x.id, x.state]));
  const ids = new Set(states.keys());
  const out = {};
  const plan = json(row?.rooms, {});
  const been = (id) => states.has(id) && states.get(id) !== 'unexplored';
  const unfound = (id) => plan[id]?.door === 'secret' && !plan[id].open && !been(id);
  // rooms only reached through a secret door nobody has found are as unknown to players as the door itself
  const behind = (id) => {
    for (let at = plan[id]?.from, n = 0; at && n < 60 && !been(at); at = plan[at]?.from, n++) if (unfound(at)) return true;
    return false;
  };
  // (a room with no 'opens off' in the plan is placed by the game, so its neighbours are not known here)
  const near = (id) => been(id) || !plan[id]?.from || !!plan[id]?.open || been(plan[id]?.from) || (plan[id]?.links ?? []).some(been) || Object.entries(plan).some(([o, x]) => been(o) && x?.links?.includes(id));
  for (const [id, v] of Object.entries(plan)) {
    if (!ids.has(id)) continue;
    const door = DOORS.includes(v?.door) ? v.door : (Number(v?.lock) || 0) > 0 ? 'locked' : 'open';
    // a secret door nobody has found: players' maps keep its place (so nothing moves when it is found) but do not
    // show it, and they do not learn its kind or links
    if (!gm && (unfound(id) || (!been(id) && !(v?.links ?? []).some(been) && behind(id)))) { out[id] = { from: v?.from && ids.has(v.from) && v.from !== id ? v.from : '', kind: 'room', hidden: true }; continue; }
    // a room further on: its place on the map only, until the party stands next to it
    if (!gm && !near(id)) { out[id] = { from: v?.from && ids.has(v.from) && v.from !== id ? v.from : '', kind: 'room' }; continue; }
    out[id] = { from: v?.from && ids.has(v.from) && v.from !== id ? v.from : '', kind: !gm && !been(id) ? 'room' : ROOM_KINDS.includes(v?.kind) ? v.kind : 'room', door };
    // a locked door into the room: its DC is the Game Master's; everyone sees that it is locked, and when it opens
    const lock = Number(v?.lock) || 0;
    if (lock > 0) Object.assign(out[id], gm ? { lock, open: !!v.open } : { locked: true, open: !!v.open });
    const links = (Array.isArray(v?.links) ? v.links : []).filter((x) => ids.has(x) && x !== id);
    if (links.length) out[id].links = links;
    // what is in it: the Game Master's
    if (gm && CONTENTS.includes(v?.content) && v.content !== 'empty') out[id].content = v.content;
    if (gm && v?.foes) out[id].foes = String(v.foes);
  }
  // players: no links to rooms they cannot see
  if (!gm) for (const v of Object.values(out)) if (v.links) v.links = v.links.filter((x) => out[x] && !out[x].hidden);
  return out;
}

function stateOut(d, runId, worldId, gm = true, who = '') {
  const s = rowOf(d, runId);
  // the same order as the Delve addon lists rooms, so the map is laid out the same for everyone
  const order = all(d, 'SELECT id FROM delve_rooms WHERE run_id = ? ORDER BY ord, name', runId).map((x) => x.id);
  return { runId, atRoom: s?.at_room ?? '', order, fx: gm ? json(s?.fx, {}) : fxForPlayers(json(s?.fx, {}), who), rooms: roomsOut(d, runId, s, gm), votes: votesOut(d, worldId, s), fighting: !!json(s?.fight, {}).v };
}

/**
 * A picture a player gives: a 16 x 16 PNG as base64 (a data: URL is fine), at most 4 KB. Only the PNG header is read;
 * the picture is drawn by the game and shown to others only after the GM approves it.
 */
export function cleanSprite(v) {
  const b64 = String(v ?? '').replace(/^data:image\/png;base64,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+=*$/.test(b64)) throw new Error('The picture must be a PNG');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > 4096) throw new Error('The picture is too big: a 16 x 16 PNG is a few hundred bytes');
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length < 33 || sig.some((x, i) => buf[i] !== x) || buf.toString('latin1', 12, 16) !== 'IHDR') throw new Error('The picture must be a PNG');
  if (buf.readUInt32BE(16) !== 16 || buf.readUInt32BE(20) !== 16) throw new Error('The picture must be 16 x 16 pixels');
  return buf.toString('base64');
}

// ---- looks, foes, party ----

function looksOf(d, worldId) {
  return Object.fromEntries(all(d, 'SELECT who, look FROM delve_game_looks WHERE world_id = ?', worldId).map((x) => [x.who, x.look]));
}

function foesOf(d, worldId) {
  const own = all(d, 'SELECT * FROM delve_game_foes WHERE world_id = ? ORDER BY name', worldId)
    .map((f) => ({ id: f.id, name: f.name, look: f.look, hp: f.hp, ac: f.ac, hit: f.hit, damage: f.damage, words: f.words, ...foeExtra(f.extra), own: true }));
  return [...own, ...DEFAULT_FOES.filter((f) => !own.some((o) => o.name.toLowerCase() === f.name.toLowerCase())).map((f) => ({ ...f, own: false }))];
}

/** A foe's 0.5 extras kept as JSON: { save?, rider? }. */
const foeExtra = (s) => { const x = json(s, {}); return { ...(Number.isFinite(x.save) ? { save: x.save } : {}), ...(x.rider ? { rider: x.rider } : {}) }; };
const extraOf = (f) => JSON.stringify({ ...(f.save !== undefined ? { save: f.save } : {}), ...(f.rider ? { rider: f.rider } : {}) });

function characterOf(d, worldId, aid) {
  let row;
  try { row = one(d, 'SELECT hp, max_hp, conditions, modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, aid); } catch { return { vitals: {}, character: null }; }
  const mods = json(row?.modules, []);
  const ch = Array.isArray(mods) ? mods.find((m) => m?.type === 'character')?.data ?? null : null;
  // the Counters module holds the spell slots the player ticks in play ("Spell slots L1")
  const counters = Array.isArray(mods) ? mods.filter((m) => m?.type === 'counters').flatMap((m) => (Array.isArray(m.data?.entries) ? m.data.entries : [])) : [];
  const conds = (() => { try { return JSON.parse(row?.conditions ?? '[]'); } catch { return []; } })();
  return { vitals: { hp: row?.hp ?? undefined, maxHp: row?.max_hp ?? undefined, conditions: Array.isArray(conds) ? conds : [] }, character: ch, counters };
}

/**
 * Takes spent spell slots off a sheet (the GM's Apply card after a fight): the Counters rows ("Spell slots L2",
 * "Pact slots (L3)") when the sheet has them, else the Character module's own slots. spent: { '1': n, pact: n }.
 */
function spendSlots(d, worldId, aid, spent) {
  const row = one(d, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, aid);
  const mods = json(row?.modules, null);
  if (!Array.isArray(mods)) return [];
  const want = (k) => Math.max(0, Math.min(20, Math.round(Number(spent?.[k]) || 0)));
  const done = [];
  let hit = false;
  for (const m of mods.filter((x) => x?.type === 'counters' && Array.isArray(x.data?.entries))) {
    for (const e of m.data.entries) {
      const label = String(e?.label ?? '');
      const lv = (/l(\d)/i.exec(label) ?? [])[1];
      if (!lv || !/^(spell slots l\d|pact slots)/i.test(label)) continue;
      hit = true;
      const n = /^pact/i.test(label) ? want('pact') : want(lv);
      if (n) { e.value = Math.max(0, (Number(e.value) || 0) - n); done.push(`${label} -${n}`); }
    }
  }
  if (!hit) {
    const ch = mods.find((x) => x?.type === 'character')?.data;
    for (const sl of Array.isArray(ch?.slots) ? ch.slots : []) {
      const n = want(String(sl.level));
      if (n) { sl.used = Math.min(Number(sl.max) || 0, (Number(sl.used) || 0) + n); done.push(`L${sl.level} -${n}`); }
    }
    if (ch?.pact && want('pact')) { ch.pact.used = Math.min(Number(ch.pact.max) || 0, (Number(ch.pact.used) || 0) + want('pact')); done.push(`pact -${want('pact')}`); }
  }
  if (done.length) run(d, 'UPDATE sheets SET modules = ?, updated_at = ? WHERE world_id = ? AND account_id = ?', JSON.stringify(mods), now(), worldId, aid);
  return done;
}

function itemsOf(d, worldId, owner) {
  try {
    return all(d, "SELECT id, name, qty FROM items WHERE world_id = ? AND owner = ? AND (status IS NULL OR status = 'approved') ORDER BY name", worldId, owner);
  } catch {
    return all(d, 'SELECT id, name, qty FROM items WHERE world_id = ? AND owner = ? ORDER BY name', worldId, owner);
  }
}

/**
 * The run's party: every player in the world who is diving (the GM can leave some out) and the GM's companions.
 * The GM gets fight stats (from sheets and inventories); a player gets names and looks, and their own stats.
 */
function partyOut(d, res, runId, books = {}) {
  const w = worldOf(res);
  const row = rowOf(d, runId);
  const party = json(row?.party, {});
  const out = new Set(Array.isArray(party.out) ? party.out : []);
  const looks = looksOf(d, w);
  const players = all(d, `SELECT a.id, a.display_name, m.character_name FROM members m JOIN accounts a ON a.id = m.account_id
    WHERE m.world_id = ? AND m.role = 'player' ORDER BY a.display_name`, w);
  const gm = isGM(res);
  const heroes = [];
  players.forEach((p, i) => {
    const h = { id: p.id, kind: 'pc', name: p.character_name || p.display_name, look: looks[p.id] ?? (i * 7) % LOOKS, diving: !out.has(p.id), mine: p.id === me(res) };
    if (gm || h.mine) Object.assign(h, heroStats({ ...characterOf(d, w, p.id), items: itemsOf(d, w, p.id), book: books[p.id] ?? null }));
    heroes.push(h);
  });
  for (const n of Array.isArray(party.npcs) ? party.npcs : []) {
    const h = { id: n.id, kind: 'npc', name: n.name, look: n.look, diving: n.diving !== false, mine: false };
    if (gm) Object.assign(h, { level: 1, hp: n.hp, maxHp: n.maxHp, ac: n.ac, attack: { name: 'Attack', hit: n.hit, damage: n.damage, from: 'npc' }, heal: null, potions: [], personId: n.personId });
    heroes.push(h);
  }
  const stash = itemsOf(d, w, 'party');
  return {
    runId, heroes, init: party.init ?? {}, disarmed: party.disarmed ?? [],
    stash: stash.map((it) => ({ id: it.id, name: it.name, qty: it.qty })),
    // healing potions in the party stash: anyone diving can drink one
    stashPotions: stash.map((it) => ({ itemId: it.id, name: it.name, qty: it.qty, dice: potionDice(it.name) })).filter((p) => p.dice && p.qty > 0),
  };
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
  migrate,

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
    // The delve itself is the players' and the GM's; so is its game.
    r.use((_req, res, next) => (['gm', 'player'].includes(viewer(res).role) ? next() : res.status(403).json({ error: 'Players only' })));
    const W = (res) => worldOf(res);
    const gmOnly = (res, why) => { if (!isGM(res)) throw fail(403, why); };

    r.get('/info', handler(() => ({ version: MANIFEST.version, built: built(), play: `${PLAY_PATH}index.html`, looks: LOOKS, foeLooks: FOE_LOOKS, roomKinds: ROOM_KINDS })));

    // ---- where the party stands, the last quick fight, the dungeon plan, votes ----
    r.get('/state/:run', handler((req, res) => stateOut(d, runOf(d, res, String(req.params.run)).id, W(res), isGM(res), me(res))));
    r.put('/state/:run', handler((req, res) => {
      gmOnly(res, 'Only the Game Master moves the party');
      const x = runOf(d, res, String(req.params.run));
      const b = req.body ?? {};
      const patch = {};
      if (b.atRoom !== undefined) {
        const at = String(b.atRoom ?? '');
        if (at && !one(d, 'SELECT 1 FROM delve_rooms WHERE id = ? AND run_id = ?', at, x.id)) throw fail(400, "atRoom must be one of this delve's rooms");
        patch.at_room = at;
        patch.votes = '{}'; // the party moved: the show of hands starts over
      }
      if (b.fx !== undefined) patch.fx = JSON.stringify(cleanFx(b.fx));
      saveRow(d, x.id, W(res), patch);
      return stateOut(d, x.id, W(res), isGM(res), me(res));
    }));

    // The dungeon plan (GM): { rooms: { roomId: { from: roomId | '', kind } } }. `from` is the room it opens off; the
    // game lays the map out from it (rooms with none hang off the room before them).
    r.put('/map/:run', handler((req, res) => {
      gmOnly(res, 'Only the Game Master plans the dungeon');
      const x = runOf(d, res, String(req.params.run));
      const ids = new Set(all(d, 'SELECT id FROM delve_rooms WHERE run_id = ?', x.id).map((v) => v.id));
      const prev = json(rowOf(d, x.id)?.rooms, {});
      const next = { ...prev };
      for (const [id, v] of Object.entries(req.body?.rooms ?? {})) {
        if (!ids.has(id)) throw fail(400, `No room ${id} in this delve`);
        const from = String(v?.from ?? prev[id]?.from ?? '');
        if (from && (!ids.has(from) || from === id)) throw fail(400, 'A room opens off another room of this delve');
        const kind = String(v?.kind ?? prev[id]?.kind ?? 'room');
        if (!ROOM_KINDS.includes(kind)) throw fail(400, `kind must be one of ${ROOM_KINDS.join(', ')}`);
        const lock = v?.lock !== undefined ? int(v.lock, 0, 30) : Number(prev[id]?.lock) || 0;
        const open = v?.open !== undefined ? !!v.open : !!prev[id]?.open;
        const door = String(v?.door ?? prev[id]?.door ?? (lock ? 'locked' : 'open'));
        if (!DOORS.includes(door)) throw fail(400, `door must be one of ${DOORS.join(', ')}`);
        const links = v?.links !== undefined ? (Array.isArray(v.links) ? v.links.map(String) : []) : prev[id]?.links ?? [];
        if (links.some((l) => !ids.has(l) || l === id)) throw fail(400, 'links must be other rooms of this delve');
        const content = String(v?.content ?? prev[id]?.content ?? 'empty');
        if (!CONTENTS.includes(content)) throw fail(400, `content must be one of ${CONTENTS.join(', ')}`);
        const foes = String(v?.foes ?? prev[id]?.foes ?? '').slice(0, 200);
        // a secret door is found like a lock is opened (open: true); it keeps its search DC in lock
        next[id] = { from, kind, door, ...(lock || door === 'secret' ? { lock: lock || 12, open } : {}), ...(links.length ? { links: [...new Set(links)].slice(0, 3) } : {}), ...(content !== 'empty' ? { content } : {}), ...(foes ? { foes } : {}) };
      }
      // no loops: following `from` must end
      for (const id of Object.keys(next)) {
        const seen = new Set();
        for (let at = id; at; at = next[at]?.from) {
          if (seen.has(at)) throw fail(400, 'Those rooms open off each other in a loop');
          seen.add(at);
        }
      }
      saveRow(d, x.id, W(res), { rooms: JSON.stringify(next) });
      return stateOut(d, x.id, W(res), isGM(res), me(res));
    }));

    // A player's vote for where the party goes next ({ room } or { room: '' } to take it back).
    r.post('/vote/:run', handler((req, res) => {
      const x = runOf(d, res, String(req.params.run));
      if (viewer(res).role !== 'player') throw fail(403, 'Only players vote; the Game Master moves the party');
      const room = String(req.body?.room ?? '');
      if (room && !one(d, 'SELECT 1 FROM delve_rooms WHERE id = ? AND run_id = ?', room, x.id)) throw fail(400, "room must be one of this delve's rooms");
      const votes = json(rowOf(d, x.id)?.votes, {});
      if (room) votes[me(res)] = room; else delete votes[me(res)];
      saveRow(d, x.id, W(res), { votes: JSON.stringify(votes) });
      return stateOut(d, x.id, W(res), isGM(res), me(res));
    }));

    // ---- looks: 30 hero looks, one per player per world; NPC companions have theirs in the party ----
    r.get('/looks', handler((req, res) => ({ count: LOOKS, mine: looksOf(d, W(res))[me(res)] ?? null, all: looksOf(d, W(res)) })));
    r.put('/looks/:who', handler((req, res) => {
      const who = req.params.who === 'me' ? me(res) : String(req.params.who);
      if (who !== me(res)) gmOnly(res, 'You can only change your own look');
      if (!one(d, 'SELECT 1 FROM members WHERE world_id = ? AND account_id = ?', W(res), who)) throw fail(404, 'Not in this world');
      const look = Number(req.body?.look);
      const custom = look >= CUSTOM && one(d, "SELECT 1 FROM delve_game_sprites WHERE n = ? AND world_id = ? AND kind = 'hero'", look - CUSTOM, W(res));
      if (!Number.isInteger(look) || look < 0 || (look >= LOOKS && !custom)) throw fail(400, `look must be 0 to ${LOOKS - 1}, or a hero picture of this world`);
      run(d, 'INSERT INTO delve_game_looks (world_id, who, look) VALUES (?, ?, ?) ON CONFLICT(world_id, who) DO UPDATE SET look = excluded.look', W(res), who, look);
      try { d.hub.emit(W(res), 'delve', {}, () => true); } catch { /* fine */ }
      return { who, look };
    }));

    // ---- foes: the defaults plus the GM's own (same name = the GM's replaces the default) ----
    r.get('/foes', handler((req, res) => {
      gmOnly(res, 'Foes are the Game Master\'s');
      return { foes: foesOf(d, W(res)), looks: FOE_LOOKS };
    }));
    r.post('/foes', handler((req, res) => {
      gmOnly(res, 'Foes are the Game Master\'s');
      const f = bad(() => cleanFoe(req.body));
      if ((one(d, 'SELECT COUNT(*) AS n FROM delve_game_foes WHERE world_id = ?', W(res))?.n ?? 0) >= 300) throw fail(400, 'That is a lot of foes: 300 at most');
      const id = `foe-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
      run(d, 'INSERT INTO delve_game_foes (id, world_id, name, look, hp, ac, hit, damage, words, extra, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, W(res), f.name, f.look, f.hp, f.ac, f.hit, f.damage, f.words, extraOf(f), now());
      res.status(201);
      return { id, ...f, own: true };
    }));
    r.put('/foes/:id', handler((req, res) => {
      gmOnly(res, 'Foes are the Game Master\'s');
      const f = bad(() => cleanFoe(req.body));
      const hit = run(d, 'UPDATE delve_game_foes SET name = ?, look = ?, hp = ?, ac = ?, hit = ?, damage = ?, words = ?, extra = ?, updated_at = ? WHERE id = ? AND world_id = ?',
        f.name, f.look, f.hp, f.ac, f.hit, f.damage, f.words, extraOf(f), now(), String(req.params.id), W(res));
      if (!hit.changes) throw fail(404, 'No such foe (default foes are changed by adding one with the same name)');
      return { id: String(req.params.id), ...f, own: true };
    }));
    r.delete('/foes/:id', handler((req, res) => {
      gmOnly(res, 'Foes are the Game Master\'s');
      run(d, 'DELETE FROM delve_game_foes WHERE id = ? AND world_id = ?', String(req.params.id), W(res));
      return { ok: true };
    }));

    // ---- the party: who dives, companions, and the fight stats from sheets and packs ----
    r.get('/party/:run', handler(async (req, res) => { const x = runOf(d, res, String(req.params.run)); return partyOut(d, res, x.id, await booksOf(req, res, d)); }));
    // GM: { out: [accountId] (players not diving), npcs: [{ id?, name, look, hp, maxHp, ac, hit, damage, personId?, diving? }] }
    // or { npcHp: { npcId: hp } } after a fight.
    r.put('/party/:run', handler(async (req, res) => {
      gmOnly(res, 'Only the Game Master sets up the party');
      const x = runOf(d, res, String(req.params.run));
      const b = req.body ?? {};
      const party = json(rowOf(d, x.id)?.party, {});
      if (b.out !== undefined) {
        const players = new Set(all(d, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'", W(res)).map((m) => m.account_id));
        party.out = (Array.isArray(b.out) ? b.out : []).map(String).filter((a) => players.has(a));
      }
      if (b.npcs !== undefined) {
        if (!Array.isArray(b.npcs) || b.npcs.length > 8) throw fail(400, 'npcs must be a list of up to 8 companions');
        party.npcs = bad(() => b.npcs.map((n, i) => ({ ...cleanNpc(n, i), diving: n?.diving !== false })));
      }
      // initiative, once per dive: { heroId: total } (the players' rolls, or the computer's for companions)
      if (b.init && typeof b.init === 'object') {
        party.init = { ...(party.init ?? {}) };
        for (const [k, v] of Object.entries(b.init)) if (v === null) delete party.init[k]; else party.init[String(k).slice(0, 60)] = int(v, -10, 60);
      }
      // found traps the party disarmed (the Delve addon has found and sprung; disarmed is the mod's)
      if (Array.isArray(b.disarmed)) party.disarmed = [...new Set([...(party.disarmed ?? []), ...b.disarmed.map(String)])].slice(0, 200);
      if (b.npcHp && typeof b.npcHp === 'object') {
        party.npcs = (party.npcs ?? []).map((n) => (b.npcHp[n.id] !== undefined ? { ...n, hp: int(b.npcHp[n.id], 0, n.maxHp) } : n));
      }
      saveRow(d, x.id, W(res), { party: JSON.stringify(party) });
      return partyOut(d, res, x.id, await booksOf(req, res, d));
    }));

    // ---- turn-based fights (fight.mjs): the mod keeps the fight and rolls every die ----
    const fightOf = (runId) => { const f = json(rowOf(d, runId)?.fight, {}); return f?.v ? f : null; };
    // One call at a time per delve: a call loads the fight, talks to the Combat tracker, then saves it, and another one in
    // between would be lost (or a fight ended twice, with two Apply cards).
    const queue = new Map();
    const oneAtATime = (fn) => handler((req, res) => {
      const k = String(req.params.run);
      const p = (queue.get(k) ?? Promise.resolve()).then(() => fn(req, res));
      const tail = p.catch(() => {}).then(() => { if (queue.get(k) === tail) queue.delete(k); });
      queue.set(k, tail);
      return p;
    });
    const saveFight = (runId, w, f) => saveRow(d, runId, w, { fight: f ? JSON.stringify(f) : '{}' });
    // The Combat tracker shows the fight: everyone is added when it starts with the board's initiative, foes' and
    // companions' hit points follow, everyone's conditions show as effects, the tracker's turn follows the board's
    // (and the Combat page's Next ends the board's turn, see GET below), and they are taken off when it ends.
    // Players' own hit points stay on their sheets until the GM applies the fight.
    const fxOf = (u) => (u.conds ?? []).map((c) => ({ name: c.name.replace(/^\w/, (x) => x.toUpperCase()), ...(c.rounds ? { rounds: c.rounds } : {}) }));
    const trackerTurn = async (req) => {
      const v = await selfCall(req, 'GET', '/live/combat');
      return { ids: (v?.combatants ?? []).map((x) => x.id), turn: Number(v?.turn) || 0, active: !!v?.active };
    };
    const tracker = async (req, f, what) => {
      try {
        if (what === 'start') {
          f.cb = {};
          for (const id of f.order) {
            const u = fightUnit(f, id);
            const body = u.kind === 'pc' ? { name: u.name, accountId: u.ref, initiative: u.init } : { name: u.name, initiative: u.init, hp: u.hp, maxHp: u.max, ac: u.ac, monster: true };
            f.cb[id] = (await selfCall(req, 'POST', '/live/combatants', body)).id;
          }
          await selfCall(req, 'PUT', '/live/combat', { active: true, round: 1, turn: 0 });
        } else if (what === 'hp') {
          for (const u of f.units) {
            if (!f.cb?.[u.id]) continue;
            try {
              const fx = JSON.stringify(fxOf(u));
              // the tracker marks a foe at 0 Defeated by itself (or takes it off): its effects are left alone then
              const put = { ...(u.kind !== 'pc' && u.hp !== u.seenHp ? { hp: u.hp } : {}), ...(fx !== (u.seenFx ?? '[]') && !(u.kind !== 'pc' && u.hp <= 0) ? { effects: fxOf(u) } : {}) };
              if (!Object.keys(put).length) continue;
              await selfCall(req, 'PATCH', `/live/combatants/${f.cb[u.id]}`, put);
              if ('hp' in put) u.seenHp = u.hp;
              if ('effects' in put) u.seenFx = fx;
            } catch (e) {
              // taken off the Combat page (by hand, or "remove defeated"): the rest still follows
              if (e.status === 404) delete f.cb[u.id];
            }
          }
          // whose turn: the tracker sorts by its own rules, so find the board's current one in its list
          if (f.status === 'on') {
            const t = await trackerTurn(req);
            const at = t.ids.indexOf(f.cb?.[f.order[f.turn]]);
            if (at >= 0 && (at !== t.turn || f.round !== f.tRound)) await selfCall(req, 'PUT', '/live/combat', { turn: at, round: Math.max(1, f.round) });
            f.tTurn = at;
            f.tRound = f.round;
          }
        } else if (what === 'end') {
          for (const cid of Object.values(f.cb ?? {})) await selfCall(req, 'DELETE', `/live/combatants/${cid}`).catch(() => {});
          await selfCall(req, 'PUT', '/live/combat', { active: false });
        }
      } catch { /* the tracker is a mirror: a fight never stops for it */ }
    };
    // The GM pressed Next on the Combat page: the board's turn ends too (one step each time it moved).
    const followTracker = async (req, f) => {
      if (!f || f.status !== 'on' || !f.cb || f.tTurn === undefined || f.tTurn < 0) return false;
      let t;
      try { t = await trackerTurn(req); } catch { return false; }
      if (!t.active || t.turn === f.tTurn) return false;
      const u = fightCurrent(f);
      if (!u || dying(u) || t.ids[t.turn] === f.cb[u.id]) return false;
      try { fightAct(f, u.id, { end: true }); } catch { return false; }
      return true;
    };
    const fightOut = (res, f) => ({ fight: fightView(f, isGM(res), me(res)), ...(f && f.status !== 'on' && isGM(res) ? { result: fightResult(f) } : {}) });
    r.get('/fight/:run', oneAtATime(async (req, res) => {
      const x = runOf(d, res, String(req.params.run));
      const f = fightOf(x.id);
      if (isGM(res) && f) {
        // a player's move can't change the Combat tracker (that is the GM's): the GM's game, which looks every second,
        // brings it up to date; then a Next pressed on the Combat page ends the board's turn
        let changed = false;
        if (f.trackerStale) { await tracker(req, f, 'hp'); delete f.trackerStale; changed = true; }
        if (await followTracker(req, f)) { await tracker(req, f, 'hp'); changed = true; }
        if (changed) saveFight(x.id, W(res), f);
      }
      return fightOut(res, f);
    }));
    // { foes: [{ name, look, hp, ac, hit, damage }], ai } -> a new fight in the room the party is in
    r.post('/fight/:run', oneAtATime(async (req, res) => {
      gmOnly(res, 'Only the Game Master starts a fight');
      const x = runOf(d, res, String(req.params.run));
      if (fightOf(x.id)?.status === 'on') throw fail(409, 'A fight is going on: end it first');
      const foes = (Array.isArray(req.body?.foes) ? req.body.foes : []).slice(0, 14).map((f) => bad(() => cleanFoe(f)));
      if (!foes.length) throw fail(400, 'A fight needs a foe');
      const p = partyOut(d, res, x.id, await booksOf(req, res, d));
      const heroes = p.heroes.filter((h) => h.diving);
      if (!heroes.length) throw fail(400, 'Nobody is diving');
      const f = newFight({ heroes, foes, init: p.init, stash: p.stashPotions, room: `${x.id}:${rowOf(d, x.id)?.at_room ?? ''}`, ai: req.body?.ai !== false });
      f.id = randomUUID();
      await tracker(req, f, 'start');
      await tracker(req, f, 'hp');
      saveFight(x.id, W(res), f);
      res.status(201);
      return fightOut(res, f);
    }));
    // { ai } (GM): the foes' mind on or off
    r.put('/fight/:run', oneAtATime((req, res) => {
      gmOnly(res, 'Only the Game Master runs the foes');
      const x = runOf(d, res, String(req.params.run));
      const f = fightOf(x.id);
      if (!f) throw fail(404, 'No fight');
      if (req.body?.ai !== undefined) f.ai = !!req.body.ai;
      saveFight(x.id, W(res), f);
      return fightOut(res, f);
    }));
    // { unit, move | attack | heal | potion | insight | dash | end }: a player runs their own hero, the GM runs anyone
    r.post('/fight/:run/act', oneAtATime(async (req, res) => {
      const x = runOf(d, res, String(req.params.run));
      const f = fightOf(x.id);
      if (!f) throw fail(404, 'No fight');
      const u = fightUnit(f, String(req.body?.unit ?? ''));
      if (!u) throw fail(404, 'No such fighter');
      if (!isGM(res) && !(u.kind === 'pc' && u.ref === me(res))) throw fail(403, 'You run your own hero');
      try { fightAct(f, u.id, req.body ?? {}); } catch (e) { throw fail(e.status ?? 400, e.message); }
      if (isGM(res)) await tracker(req, f, 'hp'); else f.trackerStale = true;
      saveFight(x.id, W(res), f);
      return fightOut(res, f);
    }));
    // { unit, name, rounds?, off? } (GM): put a condition on anyone, or take it off, at any time
    r.post('/fight/:run/cond', oneAtATime(async (req, res) => {
      gmOnly(res, 'Only the Game Master sets conditions');
      const x = runOf(d, res, String(req.params.run));
      const f = fightOf(x.id);
      if (!f) throw fail(404, 'No fight');
      try { setCond(f, req.body?.unit, req.body ?? {}); } catch (e) { throw fail(e.status ?? 400, e.message); }
      await tracker(req, f, 'hp');
      saveFight(x.id, W(res), f);
      return fightOut(res, f);
    }));
    // { spent: { '1': n, pact: n, mana: n }, add: [conditions], remove: [conditions] } (GM, the Apply card): spell slots (or mana) used in
    // a fight come off the sheet, and conditions the fight gave or ended go on or off it (through the sheet's own
    // vitals route, so its log says so); the sheet's other conditions (exhaustion, charmed...) stay
    r.post('/apply/:aid', handler(async (req, res) => {
      gmOnly(res, 'The Game Master applies a fight');
      const aid = String(req.params.aid);
      if (!one(d, "SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'player'", W(res), aid)) throw fail(404, 'No such player');
      // each fight goes on a sheet once: a second press, or a second window, changes nothing
      const fight = String(req.body?.fight ?? '').slice(0, 60);
      const mark = fight && `${fight}:${aid}`;
      const runId = fight && req.body?.run ? runOf(d, res, String(req.body.run)).id : '';
      const marks = () => json(rowOf(d, runId)?.party, {});
      if (runId) {
        const p = marks();
        if ((p.applied ?? []).includes(mark)) return { ok: true, already: true, slots: [], conditions: null };
        saveRow(d, runId, W(res), { party: JSON.stringify({ ...p, applied: [...(p.applied ?? []), mark].slice(-60) }) });
      }
      const done = [];
      // mana goes off the spell book's pool through its own route, so the spells log says so
      const mana = Math.max(0, Math.min(99999, Math.round(Number(req.body?.spent?.mana) || 0)));
      let manaLeft = null;
      if (mana) {
        // refused (not enough left): nothing was taken yet, so the GM can press Apply again
        const m = await selfCall(req, 'POST', `/spells/characters/${encodeURIComponent(aid)}/mana`, { delta: -mana, note: String(req.body?.note ?? 'Lantern Deep fight').slice(0, 200) }).catch((e) => {
          if (runId) { const p = marks(); saveRow(d, runId, W(res), { party: JSON.stringify({ ...p, applied: (p.applied ?? []).filter((k) => k !== mark) }) }); }
          throw e;
        });
        manaLeft = m?.mana?.now ?? m?.now ?? null;
        done.push(`mana -${mana}`);
      }
      done.push(...spendSlots(d, W(res), aid, req.body?.spent ?? {}));
      if (done.length) try { d.hub.emit(W(res), 'sheet', { accountId: aid }, (v) => v.role === 'gm' || v.accountId === aid); } catch { /* fine */ }
      const list = (v) => (Array.isArray(v) ? v.map((c) => String(c).toLowerCase().trim()).filter((c) => CONDITIONS.includes(c) && !BOARD_ONLY.includes(c)) : []);
      const add = list(req.body?.add), remove = list(req.body?.remove);
      let conditions = null;
      if (add.length || remove.length) {
        const had = characterOf(d, W(res), aid).vitals.conditions ?? [];
        const kept = had.filter((c) => !remove.includes(String(c).toLowerCase().trim()));
        for (const c of add) if (!kept.some((k) => String(k).toLowerCase().trim() === c)) kept.push(c.replace(/^\w/, (x) => x.toUpperCase()));
        await selfCall(req, 'POST', `/sheet/${encodeURIComponent(aid)}/vitals`, { conditions: kept, note: String(req.body?.note ?? 'Lantern Deep fight').slice(0, 200) });
        conditions = kept;
      }
      return { ok: true, slots: done, conditions, ...(mana ? { mana: manaLeft } : {}) };
    }));
    // The GM ends it (won, lost, or the party runs): the result goes back for the Apply card; the fight is cleared.
    r.post('/fight/:run/end', oneAtATime(async (req, res) => {
      gmOnly(res, 'Only the Game Master ends a fight');
      const x = runOf(d, res, String(req.params.run));
      const f = fightOf(x.id);
      if (!f) throw fail(404, 'No fight');
      if (f.status === 'on') { f.status = req.body?.fled ? 'fled' : 'stopped'; }
      saveFight(x.id, W(res), null);
      await tracker(req, f, 'end');
      return { result: { ...fightResult(f), fight: f.id ?? '' } };
    }));

    // ---- player ideas: a foe, an item or a picture (16 x 16 PNG) for the GM to take or leave ----
    r.get('/sprites', handler((req, res) => ({
      sprites: all(d, 'SELECT n, kind, name, png FROM delve_game_sprites WHERE world_id = ? ORDER BY n LIMIT 300', W(res)).map((x) => ({ look: CUSTOM + x.n, kind: x.kind, name: x.name, png: x.png })),
    })));
    r.get('/ideas', handler((req, res) => {
      const rows = isGM(res)
        ? all(d, "SELECT * FROM delve_game_ideas WHERE world_id = ? AND (status = 'pending' OR decided_at > ?) ORDER BY created_at DESC LIMIT 100", W(res), new Date(Date.now() - 14 * 864e5).toISOString())
        : all(d, 'SELECT * FROM delve_game_ideas WHERE world_id = ? AND by_id = ? ORDER BY created_at DESC LIMIT 50', W(res), me(res));
      return { ideas: rows.map((x) => ({ id: x.id, by: nameOf(d, W(res), x.by_id), byId: x.by_id, kind: x.kind, ...json(x.data, {}), sprite: x.sprite, status: x.status, answer: x.answer, at: x.created_at })) };
    }));
    r.post('/ideas', handler((req, res) => {
      if (!['player', 'gm'].includes(viewer(res).role)) throw fail(403, 'Only people in this world can suggest things');
      const b = req.body ?? {};
      const kind = String(b.kind ?? '');
      if (!['foe', 'item', 'look'].includes(kind)) throw fail(400, 'kind must be foe, item or look');
      const name = String(b.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!name) throw fail(400, 'Give it a name');
      const sprite = b.sprite ? bad(() => cleanSprite(b.sprite)) : null;
      if (kind === 'look' && !sprite) throw fail(400, 'A look needs a 16 x 16 picture');
      const data = { name, note: String(b.note ?? '').trim().slice(0, 500) };
      if (kind === 'foe') Object.assign(data, bad(() => { const f = cleanFoe({ ...b, name }); return { hp: f.hp, ac: f.ac, hit: f.hit, damage: f.damage, words: f.words, look: f.look }; }));
      if ((one(d, "SELECT COUNT(*) AS n FROM delve_game_ideas WHERE world_id = ? AND by_id = ? AND status = 'pending'", W(res), me(res))?.n ?? 0) >= 10) throw fail(429, 'You have 10 ideas waiting already: give the Game Master a moment');
      const id = `idea-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
      run(d, 'INSERT INTO delve_game_ideas (id, world_id, by_id, kind, data, sprite, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, W(res), me(res), kind, JSON.stringify(data), sprite, now());
      try { d.hub.emit(W(res), 'delve', {}, () => true); } catch { /* fine */ }
      res.status(201);
      return { id, status: 'pending' };
    }));
    r.post('/ideas/:id/:verdict', handler(async (req, res) => {
      gmOnly(res, 'Only the Game Master decides');
      const x = one(d, "SELECT * FROM delve_game_ideas WHERE id = ? AND world_id = ? AND status = 'pending'", String(req.params.id), W(res));
      if (!x) throw fail(404, 'No such idea waiting');
      const verdict = String(req.params.verdict);
      if (!['approve', 'reject'].includes(verdict)) throw fail(404, 'approve or reject');
      const answer = String(req.body?.answer ?? '').trim().slice(0, 300);
      const data = { ...json(x.data, {}), ...(req.body?.data && typeof req.body.data === 'object' ? req.body.data : {}) };
      let out = {};
      if (verdict === 'approve') {
        const pic = x.sprite ? run(d, 'INSERT INTO delve_game_sprites (world_id, kind, name, png, by_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', W(res), x.kind === 'foe' ? 'foe' : 'hero', String(data.name).slice(0, 80), x.sprite, x.by_id, now()) : null;
        const look = pic ? CUSTOM + Number(pic.lastInsertRowid) : undefined;
        if (x.kind === 'look') {
          run(d, 'INSERT INTO delve_game_looks (world_id, who, look) VALUES (?, ?, ?) ON CONFLICT(world_id, who) DO UPDATE SET look = excluded.look', W(res), x.by_id, look);
          out = { look };
        } else if (x.kind === 'foe') {
          const f = bad(() => cleanFoe({ ...data, look: look ?? data.look }));
          const fid = `foe-${Date.now().toString(36)}`;
          run(d, 'INSERT INTO delve_game_foes (id, world_id, name, look, hp, ac, hit, damage, words, extra, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', fid, W(res), f.name, f.look, f.hp, f.ac, f.hit, f.damage, f.words, extraOf(f), now());
          out = { foe: fid };
        } else {
          const owner = String(req.body?.owner ?? 'party');
          const it = await selfCall(req, 'POST', '/inventory', { owner, name: data.name, note: data.note, reason: `An idea from ${nameOf(d, W(res), x.by_id)}` });
          out = { item: it.id };
        }
      }
      run(d, 'UPDATE delve_game_ideas SET status = ?, answer = ?, data = ?, decided_at = ? WHERE id = ?', verdict === 'approve' ? 'approved' : 'rejected', answer, JSON.stringify(data), now(), x.id);
      try { d.hub.emit(W(res), 'delve', {}, () => true); } catch { /* fine */ }
      return { id: x.id, status: verdict === 'approve' ? 'approved' : 'rejected', ...out };
    }));

    // ---- dungeons from templates (GM, 0.7): a template filled in, a premade dungeon, or one the GM kept ----
    // Everything gives a draft (the same as "from a page"), checked against the 5e XP budget; saving is /draft/save.
    const tplList = (w) => ({
      templates: TEMPLATES.map((t) => ({ id: t.id, name: t.name, blurb: t.blurb, rooms: t.rooms.length })),
      premade: PREMADE.map((p) => ({ id: p.id, name: p.name, blurb: p.blurb, level: p.level, rooms: p.draft.rooms.length })),
      own: all(d, 'SELECT id, name, blurb, level, draft FROM delve_game_templates WHERE world_id = ? ORDER BY name', w).map((t) => ({ id: t.id, name: t.name, blurb: t.blurb, level: t.level, rooms: json(t.draft, {}).rooms?.length ?? 0 })),
    });
    r.get('/templates', handler((req, res) => { gmOnly(res, 'Only the Game Master makes delves'); return tplList(W(res)); }));
    // { id, size?, level?, party?, seed? } -> { draft, check }
    r.post('/templates/draft', handler((req, res) => {
      gmOnly(res, 'Only the Game Master makes delves');
      const b = req.body ?? {};
      const id = String(b.id ?? '');
      const level = int(b.level ?? 1, 1, 20);
      const party = int(b.party ?? 4, 1, 8);
      let draft;
      const tpl = TEMPLATES.find((t) => t.id === id);
      if (tpl) draft = generate(tpl, { size: ['small', 'medium', 'large'].includes(b.size) ? b.size : 'small', level, party, seed: String(b.seed ?? Date.now()).slice(0, 40) });
      else {
        const pre = PREMADE.find((p) => p.id === id);
        const own = pre ? null : one(d, 'SELECT draft FROM delve_game_templates WHERE id = ? AND world_id = ?', id, W(res));
        if (!pre && !own) throw fail(404, 'No such template');
        draft = structuredClone(pre ? pre.draft : json(own.draft, {}));
      }
      draft = cleanDraft(draft);
      return { draft, check: checkDraft(draft, { level, party, foes: foesOf(d, W(res)) }) };
    }));
    // { draft, level?, party? } -> the XP check again, after the GM's edits
    r.post('/templates/check', handler((req, res) => {
      gmOnly(res, 'Only the Game Master makes delves');
      return checkDraft(cleanDraft(req.body?.draft), { level: int(req.body?.level ?? 1, 1, 20), party: int(req.body?.party ?? 4, 1, 8), foes: foesOf(d, W(res)) });
    }));
    // keep a delve (as it is now: rooms, plan, traps, its encounter table) or a draft as one of the world's templates
    r.post('/templates', handler((req, res) => {
      gmOnly(res, 'Only the Game Master keeps templates');
      const w = W(res);
      let draft;
      if (req.body?.runId) {
        const x = { ...runOf(d, res, String(req.body.runId)) };
        Object.assign(x, one(d, 'SELECT name, place, encounter_table FROM delve_runs WHERE id = ?', x.id));
        const plan = json(rowOf(d, x.id)?.rooms, {});
        const rms = all(d, 'SELECT id, name, notes FROM delve_rooms WHERE run_id = ? ORDER BY ord, name', x.id);
        const nameOf = Object.fromEntries(rms.map((m) => [m.id, m.name]));
        let encounters = [];
        try {
          const enc = x.encounter_table ? one(d, 'SELECT rows FROM tables_tables WHERE world_id = ? AND name = ?', w, x.encounter_table) : null;
          if (enc) encounters = (JSON.parse(enc.rows) ?? []).map((t) => String(t?.text ?? '')).filter(Boolean);
        } catch { encounters = []; }
        draft = {
          name: x.name, place: x.place ?? '', cleared: false, encounters, signs: [], foes: [],
          rooms: rms.map((m) => {
            const p = plan[m.id] ?? {};
            return { name: m.name, notes: m.notes ?? '', from: nameOf[p.from] ?? '', kind: p.kind ?? 'room', state: 'unexplored', loot: [], lock: Number(p.lock) || 0, door: p.door, links: (p.links ?? []).map((l) => nameOf[l]).filter(Boolean), content: p.content, foes: p.foes ?? '' };
          }),
          traps: all(d, 'SELECT name, room_id, trigger_text, check_text, effect FROM delve_traps WHERE run_id = ?', x.id).map((t) => ({ name: t.name, room: nameOf[t.room_id] ?? '', trigger: t.trigger_text ?? '', check: t.check_text ?? '', effect: t.effect ?? '' })),
        };
      } else draft = req.body?.draft;
      draft = asTemplate(cleanDraft(draft));
      if (!draft.rooms.length) throw fail(400, 'A template needs at least one room');
      const name = String(req.body?.name ?? draft.name).replace(/\s+/g, ' ').trim().slice(0, 80) || draft.name;
      const id = `tpl-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
      run(d, 'INSERT INTO delve_game_templates (id, world_id, name, blurb, level, draft, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, w, name, String(req.body?.blurb ?? '').slice(0, 300), int(req.body?.level ?? 1, 1, 20), JSON.stringify(draft), now());
      return { id, ...tplList(w) };
    }));
    r.delete('/templates/:id', handler((req, res) => {
      gmOnly(res, 'Only the Game Master keeps templates');
      run(d, 'DELETE FROM delve_game_templates WHERE id = ? AND world_id = ?', String(req.params.id), W(res));
      return tplList(W(res));
    }));

    // ---- make a delve from a page (GM): the world's model drafts, the GM reviews, saving uses the Delve routes ----
    // Pages to start from: dungeon-looking ones first, or a search.
    r.get('/pages', handler((req, res) => {
      gmOnly(res, 'Only the Game Master makes delves');
      const q = String(req.query.q ?? '').trim().slice(0, 100);
      if (q) return { pages: d.library.search(W(res), q, viewer(res), 20).map((h) => ({ id: h.id, title: h.title, path: h.path })) };
      const pages = all(d, `SELECT id, title, path FROM pages WHERE world_id = ? AND (path LIKE '%ungeon%' OR title LIKE '%ungeon%' OR title LIKE '%crypt%' OR title LIKE '%ruin%'
        OR title LIKE '%tomb%' OR title LIKE '%cave%' OR title LIKE '%lair%' OR title LIKE '%heart%' OR title LIKE '%spire%' OR title LIKE '%mound%') ORDER BY path LIMIT 60`, W(res));
      return { pages };
    }));
    r.post('/draft', handler(async (req, res) => {
      gmOnly(res, 'Only the Game Master makes delves');
      const sources = gatherSources(d.db, d.library, W(res), String(req.body?.pageId ?? ''));
      if (!sources) throw fail(404, 'No such page');
      if (!d.askJson) throw fail(501, 'This Alexandria cannot lend code mods its model (update it)');
      let existing = null;
      if (req.body?.runId) {
        const x = runOf(d, res, String(req.body.runId));
        existing = { rooms: all(d, 'SELECT name, notes, state FROM delve_rooms WHERE run_id = ? ORDER BY ord', x.id), traps: all(d, 'SELECT name FROM delve_traps WHERE run_id = ?', x.id).map((t) => t.name) };
      }
      const raw = await d.askJson('gm', draftMessages(sources, existing), { schema: DRAFT_SCHEMA, maxTokens: 6000 });
      if (!raw) throw fail(502, 'The model gave no usable answer: try again, or check Admin → Models');
      return { draft: cleanDraft(raw), sources: sources.map((x) => ({ id: x.id, title: x.title, role: x.role })) };
    }));
    // { draft, pageId, runId? } -> the delve (new, or the refreshed one: rooms, traps and foes are added or updated, never removed)
    r.post('/draft/save', handler(async (req, res) => {
      gmOnly(res, 'Only the Game Master makes delves');
      const w = W(res);
      const dr = cleanDraft(req.body?.draft);
      if (!dr.rooms.length) throw fail(400, 'A delve needs at least one room');
      const page = one(d, 'SELECT id, title FROM pages WHERE id = ? AND world_id = ?', String(req.body?.pageId ?? ''), w);
      let runId = req.body?.runId ? runOf(d, res, String(req.body.runId)).id : '';
      const src = runId ? one(d, 'SELECT * FROM delve_game_source WHERE run_id = ?', runId) : null;
      // the encounter and sign tables: their own, named after the dungeon
      const free = (base) => { let n = base.slice(0, 70); for (let i = 2; one(d, 'SELECT 1 FROM tables_tables WHERE world_id = ? AND name = ?', w, n); i++) n = `${base.slice(0, 66)} ${i}`; return n; };
      let encName = src?.table_name || '';
      const enc = dr.encounters.length ? tableRows(dr.encounters) : null;
      if (enc) {
        const had = encName ? one(d, 'SELECT id FROM tables_tables WHERE world_id = ? AND name = ?', w, encName) : null;
        if (had) await selfCall(req, 'PATCH', `/tables/t/${had.id}`, { die: enc.die, rows: enc.rows });
        else { encName = free(`${dr.name} encounters`); await selfCall(req, 'POST', '/tables/t', { name: encName, die: enc.die, rows: enc.rows, tags: ['delve'], source: page ? `From ${page.title}` : 'Delve draft' }); }
      }
      let signName = '';
      if (dr.signs.length && !runId) {
        signName = free(`${dr.name} signs`);
        const sg = tableRows(dr.signs);
        await selfCall(req, 'POST', '/tables/t', { name: signName, die: sg.die, rows: sg.rows, tags: ['delve'], source: page ? `From ${page.title}` : 'Delve draft' });
      }
      let run_ = null;
      if (!runId) {
        run_ = await selfCall(req, 'POST', '/delve/d', { name: dr.name, place: dr.place, ...(encName ? { encounterTable: encName } : {}), ...(signName ? { signTable: signName } : {}) });
        runId = run_.id;
      } else if (encName) await selfCall(req, 'PATCH', `/delve/d/${runId}`, { encounterTable: encName });
      // rooms: by name; loot goes in the room's notes for the GM (the game's Loot button puts it in the stash)
      const noteOf = (r) => `${r.notes}${r.loot.length ? `${r.notes ? ' ' : ''}Loot: ${r.loot.join(', ')}.` : ''}`.slice(0, 1000);
      const ids = Object.fromEntries(all(d, 'SELECT id, name FROM delve_rooms WHERE run_id = ?', runId).map((x) => [x.name.toLowerCase(), x.id]));
      for (const r of dr.rooms) {
        if (!ids[r.name.toLowerCase()]) {
          const after = await selfCall(req, 'POST', `/delve/d/${runId}/rooms`, { name: r.name, notes: noteOf(r) });
          ids[r.name.toLowerCase()] = after.rooms.find((x) => x.name === r.name)?.id;
        } else await selfCall(req, 'PATCH', `/delve/d/${runId}/rooms/${ids[r.name.toLowerCase()]}`, { notes: noteOf(r) });
        if (r.state === 'cleared' || dr.cleared) await selfCall(req, 'PATCH', `/delve/d/${runId}/rooms/${ids[r.name.toLowerCase()]}`, { state: 'cleared' });
      }
      const haveTraps = new Set(all(d, 'SELECT name FROM delve_traps WHERE run_id = ?', runId).map((t) => t.name.toLowerCase()));
      for (const t of dr.traps) {
        if (haveTraps.has(t.name.toLowerCase())) continue;
        await selfCall(req, 'POST', `/delve/d/${runId}/traps`, { name: t.name, trigger: t.trigger, check: t.check, effect: t.effect, roomId: ids[t.room.toLowerCase()] || null });
      }
      // the plan: which room opens off which, kinds
      const plan = json(rowOf(d, runId)?.rooms, {});
      // a page's draft says nothing about doors, loops, contents or waiting foes: on a refresh, what the GM set stays
      const said = new Map((Array.isArray(req.body?.draft?.rooms) ? req.body.draft.rooms : []).map((r) => [String(r?.name ?? '').trim().toLowerCase(), r ?? {}]));
      for (const r of dr.rooms) {
        const had = plan[ids[r.name.toLowerCase()]] ?? {};
        const raw = said.get(r.name.toLowerCase()) ?? {};
        const keep = (k) => src && had[k] !== undefined && raw[k] === undefined;
        const door = keep('door') ? had.door : r.door ?? (r.lock ? 'locked' : 'open');
        const lock = (keep('lock') || (keep('door') && !r.lock) ? had.lock : r.lock) || (['secret', 'locked', 'stuck'].includes(door) ? 12 : 0);
        const links = keep('links') ? had.links : (r.links ?? []).map((n) => ids[n.toLowerCase()]).filter(Boolean);
        const content = keep('content') ? had.content : r.content;
        const foes = keep('foes') ? had.foes : r.foes;
        plan[ids[r.name.toLowerCase()]] = {
          from: r.from ? ids[r.from.toLowerCase()] ?? '' : '', kind: r.kind, door, ...(lock ? { lock, open: !!had.open } : {}),
          ...(links?.length ? { links } : {}), ...(content && content !== 'empty' ? { content } : {}), ...(foes ? { foes } : {}),
        };
      }
      saveRow(d, runId, w, { rooms: JSON.stringify(plan) });
      // foes: the GM's own list (one with the same name is updated)
      let foesAdded = 0;
      for (const f of dr.foes) {
        const had = one(d, 'SELECT id FROM delve_game_foes WHERE world_id = ? AND lower(name) = lower(?)', w, f.name);
        if (had) run(d, 'UPDATE delve_game_foes SET look = ?, hp = ?, ac = ?, hit = ?, damage = ?, words = ?, extra = CASE WHEN ? = \'{}\' THEN extra ELSE ? END, updated_at = ? WHERE id = ?', f.look, f.hp, f.ac, f.hit, f.damage, f.words, extraOf(f), extraOf(f), now(), had.id);
        else {
          run(d, 'INSERT INTO delve_game_foes (id, world_id, name, look, hp, ac, hit, damage, words, extra, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            `foe-${Date.now().toString(36)}${foesAdded}`, w, f.name, f.look, f.hp, f.ac, f.hit, f.damage, f.words, extraOf(f), now());
          foesAdded++;
        }
      }
      if (page) {
        run(d, `INSERT INTO delve_game_source (run_id, world_id, page_id, page_title, table_name, saved_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(run_id) DO UPDATE SET page_id = excluded.page_id, page_title = excluded.page_title, table_name = excluded.table_name, saved_at = excluded.saved_at`, runId, w, page.id, page.title, encName, now());
      }
      return { runId, rooms: dr.rooms.length, foes: dr.foes.length, traps: dr.traps.length };
    }));
    r.get('/source/:run', handler((req, res) => {
      gmOnly(res, 'Only the Game Master sees where a delve came from');
      const x = runOf(d, res, String(req.params.run));
      const s = one(d, 'SELECT page_id, page_title, saved_at FROM delve_game_source WHERE run_id = ?', x.id);
      return s ? { pageId: s.page_id, title: s.page_title, savedAt: s.saved_at } : { pageId: null };
    }));

    return r;
  },
};
