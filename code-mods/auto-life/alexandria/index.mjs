// Auto-Life TTRPG for Alexandria: a code mod (Alexandria's docs/CODE_MODS.md) that keeps a living world running behind a
// table. The world itself runs in the Auto-Life sidecar (server/life_server.gd in this repo); this mod only links an
// Alexandria world to one there, moves it on when the world clock moves, and hands each viewer what they may know.
// The sim is the only truth: nothing here invents or changes world state, it only asks the sidecar.
//
// Install: clone this repo as a folder in Alexandria's code mods folder (ALX_CODE_MODS_DIR, /data/code-mods in Docker),
// approve it under Admin > Code mods, restart, then turn on the "Auto-Life living world" house rule in a world.
// Server settings (environment): ALX_AUTO_LIFE_URL (the sidecar, default http://127.0.0.1:8095), ALX_AUTO_LIFE_TOKEN
// (the sidecar's LIFE_TOKEN), ALX_AUTO_LIFE_PARTY (the party id players count as, default "main").
//
// Routes, at /api/worlds/:world/codemods/auto-life/ (the house rule must be on):
//   GET  status                 GM: the link, the date, the kit's features, the arcs. Others: the date only.
//   POST link   { world: "continent" | "vale", seed } or { data }   (GM) make the living world for this world
//   POST unlink { delete }      (GM) stop following the clock; delete: true also deletes the sim's world
//   POST sync                   (GM) catch up with the world clock now
//   POST advance { days }       (GM) move the living world on by hand (the clock is not moved)
//   GET  news   ?limit&since_day   what the viewer may know, newest first (the GM: everything)
//   GET  digest ?place&since_day&count   "since you were here" for a place, most important first
//   GET  arcs                   (GM) every arc and how it stands
//   POST push / complete / learn   (GM) a deed of the players bending a beat / a quest they did / a party learns of an arc
//   GET  places                 (GM) the sim's places, and which Alexandria town each is matched to
//   POST places/map { town, place }   (GM) match an Alexandria town (shop town id) to a sim place (place: "" clears it)
//   GET  jobs   ?place&reach    the job board at a sim place (default: where the party is)
//   GET  market ?place          (GM) prices at a sim place against the base
//   GET  here   ?place          the place card (default: where the party is): weather, roads snowed shut, town states,
//                               people and notables, draws, dungeons, hidden places hinted (players: only known ones)
//   GET  dungeons               every dungeon (players: no claim or timers)
//   GET  weather                today's weather per region and the roads closed by snow
//   POST reveal { place, who }  (GM) a party learns the way to a hidden place
//   POST fame { draw, x, why }  (GM) a deed makes a draw (shrine, inn, relic) more or less famous
//   POST dungeon { id, floors | boss: true, by }   (GM) the party cleared floors of a dungeon or beat its boss
//   POST state { target, state, why | end }        (GM) start or end a timed state on a town (famine, boom, unrest...)
//   GET  director               (GM) the GM's hand: its log, NPC goals, and the people, sides and towns to pick from
//   POST director/act { kind, args, why, secret }        (GM) it happens now: death, assassinate, marry, move, join,
//                               owner, war, peace, aggression, set_lord, unrest, thought, memory, mood, money, trait...
//   POST director/goal { agent, kind, target, why, secret, by_day }   (GM) someone works toward it on their own
//   POST director/drop { goal } (GM)   POST director/beat { text, in_days | day, place, roles, do, protect, secret }
//   GET  builder ?layers=1      (GM) the world builder's draft for this world (the sidecar's /w/<id>/builder)
//   GET  builder/exports        (GM) this world's LegendKeeper sources that have an uploaded .lk export
//   GET  builder/preview        (GM) the draft's layers, roads and places as a picture ({ png } base64)
//   POST builder/<op>           (GM) lk ({ source } = a LegendKeeper source's uploaded export, or { lk } base64, and
//                               map), image, settings, scale, paint, place, roads, road, build. build makes the living
//                               world from the draft and links it (like link). See server/life_builder_service.gd.
//
// Plugins (codemod.json "plugins", switched per world by the GM on the Mods page, Alexandria's codemod_plugins table):
//   news      players hear the living world's news and "since you were here" (off: the GM still sees everything)
//   arrivals  when the party arrives in a matched town, the GM gets what happened there since their last visit
//   srd5e     5e table tools (alexandria/table5e.mjs, routes 5e/...): stat blocks, encounter tables, travel, prices,
//             downtime, standing, dungeons by CR, the session recap
//   market    shop prices in matched towns follow the sim's market there (Alexandria's townPrices hook)
//   jobs      the town's job board (contracts the sim posts) for the GM and players, and the auto_life_jobs tool
//   arcs      the GM's levers on arcs: arcs, push, complete, learn
// Hooks (Alexandria core/hooks.ts): clockPassed syncs at once (a slow timer still catches up anything missed),
// arrived and townPrices as above. Health (Admin → Code mods) asks the sidecar's /health.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHITECT_SCHEMA, makeArchitect } from './architect.mjs';
import { TABLE5E_SCHEMA, table5eRoutes, table5eTools } from './table5e.mjs';

const ID = 'auto-life';
const MINUTES_PER_DAY = 1440;
const MAX_DAYS = 3650;
const SYNC_EVERY_MS = 30 * 60 * 1000;
// The plugins and their defaults, from codemod.json (Alexandria keeps the GM's choices in codemod_plugins).
const MANIFEST = JSON.parse(readFileSync(new URL('../codemod.json', import.meta.url), 'utf8'));
const PLUGINS = Object.fromEntries((MANIFEST.plugins ?? []).map((p) => [p.id, p.default !== false]));

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS auto_life_worlds (
    world_id TEXT PRIMARY KEY,
    life_id TEXT NOT NULL,
    synced_minutes INTEGER NOT NULL,
    linked_at TEXT NOT NULL,
    last_error TEXT
  );
  CREATE TABLE IF NOT EXISTS auto_life_places (
    world_id TEXT NOT NULL,
    town_id TEXT NOT NULL,
    place TEXT NOT NULL,
    PRIMARY KEY (world_id, town_id)
  );
  CREATE TABLE IF NOT EXISTS auto_life_visits (
    world_id TEXT NOT NULL,
    place TEXT NOT NULL,
    day INTEGER NOT NULL,
    PRIMARY KEY (world_id, place)
  );
  CREATE TABLE IF NOT EXISTS auto_life_news_marks (
    world_id TEXT NOT NULL,
    event_id INTEGER NOT NULL,
    state TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (world_id, event_id)
  );` + ARCHITECT_SCHEMA + TABLE5E_SCHEMA;

const one = (d, sql, ...p) => d.db.prepare(sql).get(...p);
const run = (d, sql, ...p) => d.db.prepare(sql).run(...p);
const all = (d, sql, ...p) => d.db.prepare(sql).all(...p);

/** Is the house rule on in this world? */
export function ruleOn(d, worldId) {
  try { return one(d, 'SELECT enabled FROM mods WHERE world_id = ? AND id = ?', worldId, ID)?.enabled === 1; } catch { return false; }
}

/** Is one of this mod's plugins on in this world? (Alexandria's codemod_plugins; a world with no row has the default.) */
export function pluginOn(d, worldId, plugin) {
  if (!(plugin in PLUGINS)) return false;
  try {
    const r = one(d, 'SELECT enabled FROM codemod_plugins WHERE world_id = ? AND mod = ? AND plugin = ?', worldId, ID, plugin);
    return r ? r.enabled === 1 : PLUGINS[plugin];
  } catch { return PLUGINS[plugin]; }
}

/** The world clock now, in minutes (0 for a world whose clock never moved). */
export function clockMinutes(d, worldId) {
  try { return Number(one(d, 'SELECT minutes FROM clock_worlds WHERE world_id = ?', worldId)?.minutes ?? 0); } catch { return 0; }
}

/** The sim's id for an Alexandria world. */
export const lifeId = (worldId) => ('alx-' + String(worldId).replace(/[^A-Za-z0-9_-]/g, '_')).slice(0, 64);

const BUILDER_OPS = new Set(['lk', 'image', 'settings', 'scale', 'paint', 'place', 'roads', 'road', 'lore', 'build']);
/** Where Alexandria keeps a LegendKeeper source's uploaded .lk export (features/connections, lkexport.ts), if it has one. */
function lkExportFile(d, sourceId) {
  if (!d.dataDir) return null;
  const f = join(d.dataDir, 'lk-exports', `${String(sourceId).replace(/[^\w-]/g, '_')}.json.gz`);
  return existsSync(f) ? f : null;
}

const link = (d, worldId) => one(d, 'SELECT * FROM auto_life_worlds WHERE world_id = ?', worldId);
const gmNote = (d, worldId, text) => { try { d.hub.emit(worldId, 'mods-note', { mod: ID, text: text.slice(0, 400) }, (v) => v.role === 'gm'); } catch { /* a note never breaks anything */ } };

class SidecarError extends Error {}

/** One request to the sidecar: the answer's JSON, or a SidecarError saying what went wrong. */
export async function sidecar(d, method, path, body) {
  const base = (d.env.ALX_AUTO_LIFE_URL || 'http://127.0.0.1:8095').replace(/\/$/, '');
  const headers = { 'content-type': 'application/json' };
  if (d.env.ALX_AUTO_LIFE_TOKEN) headers['x-life-token'] = d.env.ALX_AUTO_LIFE_TOKEN;
  let res;
  try {
    res = await (d.fetch ?? fetch)(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(180000) });
  } catch (e) {
    throw new SidecarError(`The Auto-Life sidecar is not reachable at ${base} (${e?.cause?.code ?? e?.name ?? 'error'})`);
  }
  let out = {};
  try { out = await res.json(); } catch { /* an empty or broken answer */ }
  // The sidecar's own refusals (a bad request, a step out of order) keep their status; anything else is a 502.
  if (!res.ok) throw Object.assign(new SidecarError(out?.error ?? `The sidecar answered ${res.status}`), { status: res.status >= 400 && res.status < 500 && res.status !== 401 ? res.status : 502 });
  return out;
}

// One sync at a time per world: a clock that moves twice fast must not advance the sim twice for the same days.
const busy = new Map();

/** Catch the living world up with the world clock: whole days passed since it was last synced. */
export function sync(d, worldId) {
  const prev = busy.get(worldId) ?? Promise.resolve();
  const next = prev.then(() => syncNow(d, worldId)).catch(() => null);
  busy.set(worldId, next);
  next.finally(() => { if (busy.get(worldId) === next) busy.delete(worldId); });
  return next;
}

async function syncNow(d, worldId) {
  const row = link(d, worldId);
  if (!row || !ruleOn(d, worldId)) return null;
  const minutes = clockMinutes(d, worldId);
  if (minutes < row.synced_minutes) {
    // The clock went back. The living world does not go back in time; it counts on from here.
    run(d, 'UPDATE auto_life_worlds SET synced_minutes = ? WHERE world_id = ?', minutes, worldId);
    gmNote(d, worldId, 'Auto-Life: the world clock went back. The living world keeps what happened and counts on from the new date.');
    return { days: 0 };
  }
  const days = Math.min(MAX_DAYS, Math.floor((minutes - row.synced_minutes) / MINUTES_PER_DAY));
  if (days <= 0) return { days: 0 };
  try {
    // The Architect (architect.mjs) lives the days in steps and looks at the world between them; off, it's one step.
    const out = await architect().live(d, worldId, row, days, (n) => sidecar(d, 'POST', `/w/${row.life_id}/advance`, { days: n }));
    run(d, 'UPDATE auto_life_worlds SET synced_minutes = ?, last_error = NULL WHERE world_id = ?', row.synced_minutes + days * MINUTES_PER_DAY, worldId);
    gmNote(d, worldId, `Auto-Life: the world lived ${days} day${days === 1 ? '' : 's'} (${out.events ?? 0} things happened${out.looks ? `; the Architect looked ${out.looks} time${out.looks === 1 ? '' : 's'}` : ''}). See the living world's news.`);
    void refreshMarkets(d, worldId);
    return { days, ...out };
  } catch (e) {
    run(d, 'UPDATE auto_life_worlds SET last_error = ? WHERE world_id = ?', String(e.message).slice(0, 300), worldId);
    gmNote(d, worldId, `Auto-Life could not catch up: ${e.message}`);
    throw e;
  }
}

// --- Places, prices, arrivals ------------------------------------------------------------------------------------------
// Alexandria's towns (the shop feature's) are matched to the sim's places: by the GM (places/map), else by name. Hooks
// are synchronous, so prices come from a cache filled after every sync and on arrival.

const placesCache = new Map(); // worldId -> [{ id, name, market }]
const marketCache = new Map(); // `${worldId}|${place}` -> index (1 = base prices)

async function placesOf(d, worldId) {
  const row = link(d, worldId);
  if (!row) return [];
  const out = (await sidecar(d, 'GET', `/w/${row.life_id}/places`)).places ?? [];
  placesCache.set(worldId, out);
  return out;
}

/** The sim place an Alexandria town is: the GM's match, else a place whose id or name is the town's name. Null if none. */
export function placeFor(d, worldId, town) {
  if (!town) return null;
  const m = one(d, 'SELECT place FROM auto_life_places WHERE world_id = ? AND town_id = ?', worldId, town.id);
  if (m) return m.place;
  const list = placesCache.get(worldId);
  if (!list) { placesOf(d, worldId).catch(() => {}); return null; }
  const key = String(town.name ?? '').trim().toLowerCase();
  return list.find((p) => p.id.toLowerCase() === key || String(p.name).toLowerCase() === key)?.id ?? null;
}

/** A place the GM or a tool named (?place): a sim place id, or a place or Alexandria town name in any case. Throws a
 *  400 that lists the places when nothing matches, so "Millbrook" works as well as "millbrook". */
async function placeOf(d, worldId, given) {
  const want = String(given ?? '').trim();
  if (!want) return '';
  const list = placesCache.get(worldId) ?? await placesOf(d, worldId);
  if (list.some((p) => p.id === want)) return want;
  const key = want.toLowerCase();
  const hit = list.find((p) => p.id.toLowerCase() === key || String(p.name).toLowerCase() === key);
  if (hit) return hit.id;
  let town = null;
  try { town = one(d, 'SELECT id, name FROM shop_towns WHERE world_id = ? AND (id = ? OR lower(name) = ?)', worldId, want, key); } catch { /* no shops part */ }
  const viaTown = town ? placeFor(d, worldId, town) : null;
  if (viaTown) return viaTown;
  throw fail(400, `no place '${want}' in the living world (places: ${list.map((p) => p.name || p.id).slice(0, 40).join(', ')})`);
}

async function marketAt(d, worldId, place) {
  const row = link(d, worldId);
  if (!row || !place) return null;
  try {
    const m = await sidecar(d, 'GET', `/w/${row.life_id}/market?place=${q(place)}`);
    marketCache.set(`${worldId}|${place}`, Number(m.relative ?? m.index) || 1);
    return m;
  } catch { marketCache.delete(`${worldId}|${place}`); return null; }
}

/** After the world lived some days: fresh prices for every place a town is matched to (or has been priced). */
async function refreshMarkets(d, worldId) {
  if (!pluginOn(d, worldId, 'market')) return;
  const places = new Set(all(d, 'SELECT place FROM auto_life_places WHERE world_id = ?', worldId).map((r) => r.place));
  for (const k of marketCache.keys()) if (k.startsWith(worldId + '|')) places.add(k.slice(worldId.length + 1));
  for (const p of places) await marketAt(d, worldId, p);
}

/** The sim's price level at a town as a percent for Alexandria's shops (+30 = 30% dearer), held to -30..+60. It is
 *  the town against the rest of the living world (the sidecar's "relative"), so only local scarcity or plenty shows:
 *  a siege or a bad harvest, not the sim's overall drift. */
export function townPricePct(d, worldId, town) {
  if (!link(d, worldId) || !pluginOn(d, worldId, 'market')) return null;
  const place = placeFor(d, worldId, town);
  if (!place) return null;
  const idx = marketCache.get(`${worldId}|${place}`);
  if (idx === undefined) { void marketAt(d, worldId, place); return null; }
  return Math.max(-30, Math.min(60, Math.round((idx - 1) * 100)));
}

/** The party arrived in a town: the GM hears what happened there since their last visit (the sim's digest). */
export async function arrived(d, worldId, town) {
  const row = link(d, worldId);
  if (!row || !town || !pluginOn(d, worldId, 'arrivals')) return null;
  if (!placesCache.has(worldId)) await placesOf(d, worldId).catch(() => {});
  const place = placeFor(d, worldId, town);
  if (!place) return null;
  const st = await sidecar(d, 'GET', `/w/${row.life_id}/status`);
  const last = one(d, 'SELECT day FROM auto_life_visits WHERE world_id = ? AND place = ?', worldId, place);
  run(d, 'INSERT INTO auto_life_visits (world_id, place, day) VALUES (?, ?, ?) ON CONFLICT(world_id, place) DO UPDATE SET day = excluded.day', worldId, place, st.day);
  if (pluginOn(d, worldId, 'market')) void marketAt(d, worldId, place);
  // A first visit still tells what happened there since the living world began, so a town the rebels took before the
  // party ever came is not a surprise to the GM.
  const since = last ? last.day : 0;
  const dg = (await sidecar(d, 'GET', `/w/${row.life_id}/digest?place=${q(place)}&since_day=${q(since)}&count=3&who=gm`)).digest ?? [];
  const lines = dg.map((e) => e.text).filter(Boolean);
  const when = last ? `since the party was last in ${town.name} (${st.day - since} days)` : `in ${town.name} before the party's first visit`;
  gmNote(d, worldId, lines.length
    ? `Auto-Life, ${when}: ${lines.join(' · ')}`
    : `Auto-Life: nothing worth telling happened ${when}.`);
  // Conspiracies: the leads the party could find here (the GM decides if they do).
  let leads = [];
  if (pluginOn(d, worldId, 'plots')) {
    leads = (await sidecar(d, 'GET', `/w/${row.life_id}/plots/here?place=${q(place)}`).catch(() => ({ leads: [] }))).leads ?? [];
    if (leads.length) gmNote(d, worldId, `Auto-Life, leads in ${town.name} the party could find: ${leads.slice(0, 4).map((l) => `${l.text} (${l.how}, ${l.name})`).join(' · ')}`);
  }
  return { place, since, first: !last, digest: dg, leads };
}

/** A new world in place of the old one (a link, the world builder): what was kept about the old one goes. */
function freshWorld(d, worldId) {
  run(d, 'DELETE FROM auto_life_visits WHERE world_id = ?', worldId);
  // Event ids start again in a new world: the GM's show and hide marks were for the old one.
  run(d, 'DELETE FROM auto_life_news_marks WHERE world_id = ?', worldId);
  // The Architect's briefs and moves were about the old world's people and days.
  run(d, 'DELETE FROM auto_life_moves WHERE world_id = ?', worldId);
  run(d, 'DELETE FROM auto_life_runs WHERE world_id = ?', worldId);
  run(d, 'UPDATE auto_life_architect SET last_day = NULL WHERE world_id = ?', worldId);
  placesCache.delete(worldId);
  for (const k of [...marketCache.keys()]) if (k.startsWith(worldId + '|')) marketCache.delete(k);
}

// --- Routes ---------------------------------------------------------------------------------------------------------

const viewer = (res) => res.locals?.w?.viewer ?? { role: 'guest', accountId: '' };
const worldOf = (res) => res.locals?.w?.world?.id;
const isGM = (res) => viewer(res).role === 'gm';
/** Who the asker is, for the sim's "may know": the GM, else the party and the asker's own account. */
const whoOf = (d, res) => (isGM(res) ? 'gm' : [d.env.ALX_AUTO_LIFE_PARTY || 'main', viewer(res).accountId].filter(Boolean).join(','));
const q = (v) => encodeURIComponent(String(v ?? ''));

function handler(fn) {
  return (req, res) => {
    Promise.resolve().then(() => fn(req, res)).then((out) => { if (out !== undefined && !res.headersSent) res.json(out); }).catch((e) => {
      if (res.headersSent) return;
      if (e instanceof SidecarError) res.status(e.status ?? 502).json({ error: e.message });
      else res.status(e.status ?? 500).json({ error: e.message ?? 'error' });
    });
  };
}

const fail = (status, message) => Object.assign(new Error(message), { status });
const needPlugin = (d, res, plugin, gmToo = false) => {
  if ((gmToo || !isGM(res)) && !pluginOn(d, worldOf(res), plugin)) throw fail(409, `The "${plugin}" part of Auto-Life is off in this world (Mods → Living world)`);
};
/** Where the party is, as a sim place (Alexandria's shop_here), or null. */
const partyPlace = (d, worldId) => {
  try {
    const t = one(d, 'SELECT t.id, t.name FROM shop_here h JOIN shop_towns t ON t.id = h.town_id WHERE h.world_id = ?', worldId);
    return t ? placeFor(d, worldId, t) : null;
  } catch { return null; }
};
/** partyPlace, after loading the sim's places when nothing has asked for them yet (right after a restart). */
const partyPlaceNow = async (d, worldId) => {
  if (!placesCache.has(worldId)) await placesOf(d, worldId).catch(() => {});
  return partyPlace(d, worldId);
};
const needGM = (res) => { if (!isGM(res)) throw fail(403, 'Only the Game Master can do that'); };
let ARCH = null;
const architect = () => (ARCH ??= makeArchitect({ one, run, all, sidecar, gmNote, pluginOn }));

/** A living-world person by id or by name (the Director's people list, any case). */
async function personId(d, row, who) {
  const x = String(who ?? '').trim();
  if (!x) throw fail(400, 'Say who: a person\'s id or name');
  // A sidecar that is down says so (a 502), not "no such person".
  const v = await sidecar(d, 'GET', `/w/${row.life_id}/director?all=1`);
  const people = v.people ?? [];
  const low = x.toLowerCase();
  const name = (p) => String(p.name).toLowerCase();
  let hit = people.find((p) => p.id === x) ?? people.find((p) => name(p) === low)
    ?? people.find((p) => name(p).startsWith(low)) ?? people.find((p) => name(p).includes(low));
  if (!hit) {
    // "the reeve of Millbrook": a word of it that is someone's id, name or role there.
    const words = low.split(/[^a-z0-9_']+/).filter((w) => w.length >= 3 && !['the', 'and', 'of'].includes(w));
    const at = words.find((w) => people.some((p) => String(p.at_name ?? p.at).toLowerCase() === w));
    const pool = at ? people.filter((p) => String(p.at_name ?? p.at).toLowerCase() === at) : people;
    hit = words.map((w) => pool.find((p) => p.id === w || name(p).split(/\s+/).includes(w)) ?? pool.find((p) => String(p.role).toLowerCase() === w)).find(Boolean);
  }
  if (!hit) throw fail(404, `No living-world person matches "${x}". auto_life_director op view lists them.`);
  return hit.id;
}

const needLink = (d, res) => { const row = link(d, worldOf(res)); if (!row) throw fail(409, 'This world has no living world yet: the GM links one first (POST link)'); return row; };

function routes(d) {
  try { d.db.exec(SCHEMA); } catch { /* the registry made it already */ }
  const r = d.Router();
  r.use((req, res, next) => {
    if (!ruleOn(d, worldOf(res))) return res.status(409).json({ error: 'Turn on the "Auto-Life living world" house rule under Mods first' });
    next();
  });

  r.get('/status', handler(async (_req, res) => {
    const row = link(d, worldOf(res));
    if (!row) return { linked: false };
    const st = await sidecar(d, 'GET', `/w/${row.life_id}/status`);
    if (!isGM(res)) return { linked: true, day: st.day, date: st.date };
    return { linked: true, lifeId: row.life_id, linkedAt: row.linked_at, lastError: row.last_error, syncedMinutes: row.synced_minutes, clockMinutes: clockMinutes(d, worldOf(res)), ...st };
  }));

  r.post('/link', handler(async (req, res) => {
    needGM(res);
    const b = req.body ?? {};
    const body = b.data && typeof b.data === 'object' ? { data: b.data } : { world: String(b.world ?? 'continent') };
    if (b.seed !== undefined) body.seed = Number(b.seed) | 0;
    const w = worldOf(res);
    const id = lifeId(w);
    const out = await sidecar(d, 'POST', `/w/${id}/create`, body);
    run(d, `INSERT INTO auto_life_worlds (world_id, life_id, synced_minutes, linked_at, last_error) VALUES (?, ?, ?, ?, NULL)
      ON CONFLICT(world_id) DO UPDATE SET life_id = excluded.life_id, synced_minutes = excluded.synced_minutes, linked_at = excluded.linked_at, last_error = NULL`,
    w, id, clockMinutes(d, w), new Date().toISOString());
    freshWorld(d, w);
    return { linked: true, lifeId: id, ...out };
  }));

  // ---- the engine's newer parts: weather, hidden places, draws, dungeons, timed states, people ----
  r.get('/here', handler(async (req, res) => {
    const row = needLink(d, res);
    const place = (await placeOf(d, worldOf(res), req.query?.place)) || (await partyPlaceNow(d, worldOf(res))) || '';
    if (!place) throw fail(409, 'The party is not in a town the living world knows: match the town to a place first, or give ?place');
    if (!isGM(res) && req.query?.place && place !== (await partyPlaceNow(d, worldOf(res)))) throw fail(403, 'Players see the place the party is in');
    return sidecar(d, 'GET', `/w/${row.life_id}/here?place=${q(place)}&who=${q(whoOf(d, res))}`);
  }));
  r.get('/dungeons', handler(async (_req, res) => { const row = needLink(d, res); return sidecar(d, 'GET', `/w/${row.life_id}/dungeons?who=${q(whoOf(d, res))}`); }));
  r.get('/weather', handler(async (_req, res) => { const row = needLink(d, res); return sidecar(d, 'GET', `/w/${row.life_id}/weather`); }));
  for (const what of ['reveal', 'fame', 'dungeon', 'state']) {
    r.post('/' + what, handler(async (req, res) => {
      needGM(res);
      const row = needLink(d, res);
      const body = { ...(req.body ?? {}) };
      if ((what === 'reveal' || what === 'dungeon') && !body.who && !body.by) body[what === 'reveal' ? 'who' : 'by'] = d.env.ALX_AUTO_LIFE_PARTY || 'main';
      const out = await sidecar(d, 'POST', `/w/${row.life_id}/${what}`, body);
      gmNote(d, worldOf(res), `Auto-Life: ${what === 'reveal' ? `the party now knows the way to ${body.place}` : what === 'fame' ? `${body.draw} is ${Number(body.x) < 0 ? 'less' : 'more'} famous` : what === 'dungeon' ? (body.boss ? `the boss of ${body.id} is beaten` : `floors cleared in ${body.id}`) : `${body.end ? 'ended' : 'started'} ${body.state} at ${body.target}`}`);
      return out;
    }));
  }

  // ---- the GM's hand: acts, NPC goals, story beats ----
  // ---- minds: who an NPC is, how they feel about the party, and the table swaying them (Minerva's tools) ----
  r.get('/mind', handler(async (req, res) => {
    needGM(res); // where someone is and why they feel so is the GM's to know
    needPlugin(d, res, 'minds', true);
    const row = needLink(d, res);
    const party = `party:${d.env.ALX_AUTO_LIFE_PARTY || 'main'}`;
    const id = await personId(d, row, req.query?.person ?? req.query?.agent);
    return sidecar(d, 'GET', `/w/${row.life_id}/mind?agent=${q(id)}&who=${q(isGM(res) ? 'gm' : 'main')}&about=${q(party)}`);
  }));
  r.post('/sway', handler(async (req, res) => {
    needGM(res);
    needPlugin(d, res, 'minds', true);
    const row = needLink(d, res);
    const b = req.body ?? {};
    const total = Number(b.roll_total); const dc = Number(b.dc);
    const coinsOnly = ['bribe', 'gift'].includes(b.approach) && !Number.isFinite(total);
    if (!coinsOnly && (!Number.isFinite(total) || !Number.isFinite(dc))) throw fail(400, 'roll_total and dc are needed (the check the player rolled)');
    const of = await personId(d, row, b.person ?? b.of);
    const about = b.about ? (String(b.about).startsWith('party:') ? String(b.about) : await personId(d, row, b.about)) : `party:${d.env.ALX_AUTO_LIFE_PARTY || 'main'}`;
    const out = await sidecar(d, 'POST', `/w/${row.life_id}/sway`, { of, about, approach: b.approach, margin: coinsOnly ? 0 : Math.round(total - dc), coins: Number(b.coins) || 0, why: String(b.why ?? '').slice(0, 200), by: String(b.by ?? 'the party').slice(0, 60), toward: Number(b.toward) < 0 ? -1 : 1 });
    gmNote(d, worldOf(res), `Auto-Life: ${out.note} (${b.approach}${coinsOnly ? '' : `, ${total} vs DC ${dc}`}): now ${out.feeling} (${out.delta >= 0 ? '+' : ''}${out.delta})`);
    return out;
  }));

  architect().mount(r, d, { handler, needGM, needLink, worldOf, fail });

  r.get('/director', handler(async (req, res) => { needGM(res); const row = needLink(d, res); return sidecar(d, 'GET', `/w/${row.life_id}/director${req.query?.all ? '?all=1' : ''}`); }));
  r.post('/director/:op', handler(async (req, res) => {
    needGM(res);
    const row = needLink(d, res);
    const op = String(req.params.op);
    if (!['act', 'goal', 'drop', 'beat'].includes(op)) throw fail(404, `No director step "${op}"`);
    const out = await sidecar(d, 'POST', `/w/${row.life_id}/director/${op}`, req.body ?? {});
    const b = req.body ?? {};
    gmNote(d, worldOf(res), `Auto-Life Director: ${op === 'act' ? b.kind : op === 'goal' ? (out?.note || `${b.agent} now works to ${b.kind} ${b.target}`) : op === 'beat' ? `story beat "${b.text ?? ''}"` : 'goal dropped'}${b.secret ? ' (secret)' : ''}`);
    return out;
  }));

  // ---- the world at a glance (GM): every side, the chronicle of big events, the stories people tell ----
  r.get('/realms', handler(async (req, res) => {
    needGM(res);
    const row = needLink(d, res);
    return sidecar(d, 'GET', `/w/${row.life_id}/realms?limit=${q(Math.max(1, Math.min(300, Number(req.query?.limit) || 30)))}`);
  }));

  // ---- feel sliders: each moves many of the sim's rules at once (lives matter, war, chaos, gossip, groups, monsters) ----
  r.get('/macros', handler(async (req, res) => {
    needGM(res);
    needPlugin(d, res, 'feel', true);
    const row = needLink(d, res);
    return sidecar(d, 'GET', `/w/${row.life_id}/macros`);
  }));
  r.put('/macros', handler(async (req, res) => {
    needGM(res);
    needPlugin(d, res, 'feel', true);
    const row = needLink(d, res);
    const values = req.body?.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw fail(400, 'values { slider: number } are needed');
    const out = await sidecar(d, 'POST', `/w/${row.life_id}/macros`, { values });
    gmNote(d, worldOf(res), `Auto-Life feel: ${Object.entries(values).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    return out;
  }));

  // ---- causes and groups: like-minded people find each other (a militia, a warband, a cult) and act together ----
  r.get('/causes', handler(async (req, res) => {
    needGM(res);
    needPlugin(d, res, 'causes', true);
    const row = needLink(d, res);
    return sidecar(d, 'GET', `/w/${row.life_id}/causes`);
  }));
  r.post('/causes/:op', handler(async (req, res) => {
    needGM(res);
    needPlugin(d, res, 'causes', true);
    const row = needLink(d, res);
    const op = String(req.params.op);
    if (!['add', 'spark', 'disband'].includes(op)) throw fail(404, `No causes step "${op}"`);
    const b = { ...(req.body ?? {}) };
    const w = worldOf(res);
    if (op === 'add' && b.against) {
      // A side (by id or name) or a person.
      const v = await sidecar(d, 'GET', `/w/${row.life_id}/director?all=1`);
      const low = String(b.against).trim().toLowerCase();
      const side = (v.factions ?? []).find((f) => f.id === b.against || String(f.name).toLowerCase() === low);
      b.against = side ? side.id : await personId(d, row, b.against);
    }
    if (op === 'spark') b.place = await placeOf(d, w, b.place);
    const out = await sidecar(d, 'POST', `/w/${row.life_id}/causes/${op}`, b);
    gmNote(d, w, `Auto-Life causes: ${op === 'add' ? out.note : op === 'spark' ? `${b.cause} lit in ${b.place}` : `${b.group} broken up`}`);
    return out;
  }));

  // ---- conspiracies with leads: hidden plots that grow on their own, and the traces the party can find ----
  r.get('/plots', handler(async (req, res) => {
    needPlugin(d, res, 'plots');
    const row = needLink(d, res);
    // Players get the party's leads ledger: only the leads it found, under "an unknown plot" until it is half exposed.
    return sidecar(d, 'GET', `/w/${row.life_id}/plots?who=${q(isGM(res) ? 'gm' : (d.env.ALX_AUTO_LIFE_PARTY || 'main'))}`);
  }));
  r.get('/plots/here', handler(async (req, res) => {
    needGM(res);
    const row = needLink(d, res);
    const place = req.query?.place ? await placeOf(d, worldOf(res), req.query.place) : await partyPlaceNow(d, worldOf(res));
    if (!place) throw fail(400, 'place is needed (the party is not in a town the living world knows)');
    return { place, ...(await sidecar(d, 'GET', `/w/${row.life_id}/plots/here?place=${q(place)}`)) };
  }));
  r.post('/plots/:op', handler(async (req, res) => {
    needGM(res);
    const row = needLink(d, res);
    const op = String(req.params.op);
    if (!['add', 'lead', 'find', 'expose', 'drop'].includes(op)) throw fail(404, `No plot step "${op}"`);
    const b = { ...(req.body ?? {}) };
    const w = worldOf(res);
    if (op === 'add') {
      b.leader = await personId(d, row, b.leader);
      b.members = await Promise.all((Array.isArray(b.members) ? b.members : []).slice(0, 20).map((m) => personId(d, row, m)));
      const g = { ...(b.goal ?? {}) };
      if (!g.kind && b.kind) { g.kind = b.kind; g.target = b.target; }
      g.target = ['kill', 'turn'].includes(g.kind) ? await personId(d, row, g.target) : await placeOf(d, w, g.target);
      b.goal = g;
      b.leads = (Array.isArray(b.leads) ? b.leads : []).slice(0, 20);
    }
    if (op === 'lead') {
      if (b.points_to) b.points_to = await personId(d, row, b.points_to);
      if (b.place) b.place = await placeOf(d, w, b.place);
    }
    if (op === 'find' && !b.by) b.by = `party:${d.env.ALX_AUTO_LIFE_PARTY || 'main'}`;
    const out = await sidecar(d, 'POST', `/w/${row.life_id}/plots/${op}`, b);
    gmNote(d, w, `Auto-Life conspiracies: ${op === 'add' ? out.note : op === 'lead' ? `a lead for ${b.plot}: "${String(b.text ?? '').slice(0, 80)}"` : op === 'find' ? `the party found a lead (exposure ${Math.round((out.exposure ?? 0) * 100)}%${out.exposed ? ': the plot is exposed' : ''})` : op === 'expose' ? `${b.plot} is exposed` : `${b.plot} dropped`}`);
    if (op === 'find' || op === 'expose') try { d.hub.emit(w, 'mods-news', { mod: ID }, () => true); } catch { /* a ping never breaks anything */ }
    return out;
  }));

  // ---- the world builder: a world from the GM's LegendKeeper export and its map picture only (owner 2026-12-13) ----
  r.get('/builder', handler(async (req, res) => { needGM(res); return sidecar(d, 'GET', `/w/${lifeId(worldOf(res))}/builder${req.query?.layers === '1' ? '?layers=1' : ''}`); }));
  r.get('/builder/preview', handler(async (_req, res) => { needGM(res); return sidecar(d, 'GET', `/w/${lifeId(worldOf(res))}/builder/preview`); }));
  r.get('/builder/lore', handler(async (_req, res) => { needGM(res); return sidecar(d, 'GET', `/w/${lifeId(worldOf(res))}/builder/lore`); }));
  r.get('/builder/exports', handler(async (_req, res) => {
    needGM(res);
    let rows = [];
    try { rows = all(d, "SELECT id, name, kind FROM sources WHERE world_id = ? AND kind LIKE 'legendkeeper%' ORDER BY name", worldOf(res)); } catch { /* no sources table */ }
    return { exports: rows.filter((s) => lkExportFile(d, s.id)).map((s) => ({ source: s.id, name: s.name })) };
  }));
  r.post('/builder/:op', handler(async (req, res) => {
    needGM(res);
    const op = String(req.params.op);
    if (!BUILDER_OPS.has(op)) throw fail(404, `No builder step "${op}"`);
    const w = worldOf(res);
    const id = lifeId(w);
    let body = req.body ?? {};
    if (op === 'lk' && body.source) {
      // The export the GM already uploaded to a LegendKeeper source of this world (Alexandria keeps it gzipped).
      const ok = one(d, "SELECT id FROM sources WHERE id = ? AND world_id = ? AND kind LIKE 'legendkeeper%'", String(body.source), w);
      const file = ok && lkExportFile(d, ok.id);
      if (!file) throw fail(404, 'That LegendKeeper source has no uploaded .lk export');
      body = { lk: readFileSync(file).toString('base64'), map: body.map ?? '' };
    }
    const out = await sidecar(d, 'POST', `/w/${id}/builder/${op}`, body);
    if (op === 'build') {
      run(d, `INSERT INTO auto_life_worlds (world_id, life_id, synced_minutes, linked_at, last_error) VALUES (?, ?, ?, ?, NULL)
        ON CONFLICT(world_id) DO UPDATE SET life_id = excluded.life_id, synced_minutes = excluded.synced_minutes, linked_at = excluded.linked_at, last_error = NULL`,
      w, id, clockMinutes(d, w), new Date().toISOString());
      freshWorld(d, w);
      return { linked: true, lifeId: id, ...out };
    }
    return out;
  }));

  r.post('/unlink', handler(async (req, res) => {
    needGM(res);
    const row = needLink(d, res);
    if (req.body?.delete === true) await sidecar(d, 'POST', `/w/${row.life_id}/delete`, {});
    run(d, 'DELETE FROM auto_life_worlds WHERE world_id = ?', worldOf(res));
    return { linked: false, deleted: req.body?.delete === true };
  }));

  r.post('/sync', handler(async (_req, res) => { needGM(res); needLink(d, res); return (await sync(d, worldOf(res))) ?? { days: 0 }; }));

  r.post('/advance', handler(async (req, res) => {
    needGM(res);
    const row = needLink(d, res);
    const days = Number(req.body?.days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw fail(400, `days must be a whole number from 1 to ${MAX_DAYS}`);
    // Days by hand are lived like any others: the Architect looks between steps when it's on.
    return architect().live(d, worldOf(res), row, days, (n) => sidecar(d, 'POST', `/w/${row.life_id}/advance`, { days: n }));
  }));

  r.get('/news', handler(async (req, res) => {
    needPlugin(d, res, 'news');
    const row = needLink(d, res);
    // Players hear what has travelled to where the party is (plus what was told to them), not the whole world.
    const here = isGM(res) ? '' : (await partyPlaceNow(d, worldOf(res))) ?? '';
    const limit = Math.max(1, Math.min(500, Number(req.query?.limit) || 30));
    const review = !isGM(res) && pluginOn(d, worldOf(res), 'review');
    // With "News you approve" on, players get only what the GM showed: ask for more, keep the shown ones.
    const out = await sidecar(d, 'GET', `/w/${row.life_id}/events?who=${q(whoOf(d, res))}&limit=${q(review ? 500 : limit)}&since_day=${q(req.query?.since_day ?? 0)}&place=${q(here)}&min_salience=${q(Math.max(0, Math.min(1, Number(req.query?.min) || 0)))}`);
    if (review) {
      const shown = new Set(all(d, "SELECT event_id FROM auto_life_news_marks WHERE world_id = ? AND state = 'shown'", worldOf(res)).map((m) => m.event_id));
      out.events = (out.events ?? []).filter((e) => shown.has(e.id)).slice(0, limit);
    }
    return isGM(res) ? out : { ...out, place: here || null, ...(here ? {} : { note: 'The party is not in a town the living world knows, so only news told to you shows here.' }) };
  }));

  // ---- News you approve: what players could hear, waiting for the GM to show or hide it ----
  r.get('/news/review', handler(async (req, res) => {
    needGM(res);
    const row = needLink(d, res);
    const w = worldOf(res);
    const party = d.env.ALX_AUTO_LIFE_PARTY || 'main';
    const evs = (await sidecar(d, 'GET', `/w/${row.life_id}/events?who=${q(party)}&place=*&limit=${q(Math.min(500, Number(req.query?.limit) || 100))}&since_day=${q(req.query?.since_day ?? 0)}`)).events ?? [];
    const marks = new Map(all(d, 'SELECT event_id, state FROM auto_life_news_marks WHERE world_id = ?', w).map((m) => [m.event_id, m.state]));
    const list = evs.map((e) => ({ ...e, state: marks.get(e.id) ?? 'waiting' }));
    return { on: pluginOn(d, w, 'review'), waiting: list.filter((e) => e.state === 'waiting'), shown: list.filter((e) => e.state === 'shown').slice(0, 30), hidden: list.filter((e) => e.state === 'hidden').slice(0, 30) };
  }));
  r.post('/news/review', handler(async (req, res) => {
    needGM(res);
    const row = needLink(d, res);
    const w = worldOf(res);
    const b = req.body ?? {};
    const state = b.state === 'hidden' ? 'hidden' : b.state === 'waiting' ? 'waiting' : 'shown';
    let ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(Number.isInteger) : [];
    if (b.all === true) {
      // Every event still waiting (the GM's "show all" or "hide all").
      const party = d.env.ALX_AUTO_LIFE_PARTY || 'main';
      const evs = (await sidecar(d, 'GET', `/w/${row.life_id}/events?who=${q(party)}&place=*&limit=500`)).events ?? [];
      const marked = new Set(all(d, 'SELECT event_id FROM auto_life_news_marks WHERE world_id = ?', w).map((m) => m.event_id));
      ids = evs.map((e) => e.id).filter((id) => !marked.has(id));
    }
    if (!ids.length) throw fail(400, 'ids (event ids) or all: true is needed');
    const at = new Date().toISOString();
    for (const id of ids.slice(0, 500)) {
      if (state === 'waiting') run(d, 'DELETE FROM auto_life_news_marks WHERE world_id = ? AND event_id = ?', w, id);
      else run(d, 'INSERT INTO auto_life_news_marks (world_id, event_id, state, at) VALUES (?, ?, ?, ?) ON CONFLICT(world_id, event_id) DO UPDATE SET state = excluded.state, at = excluded.at', w, id, state, at);
    }
    if (state === 'shown') try { d.hub.emit(w, 'mods-news', { mod: ID }, () => true); } catch { /* a ping never breaks anything */ }
    return { state, count: Math.min(ids.length, 500) };
  }));

  r.get('/digest', handler(async (req, res) => {
    needPlugin(d, res, 'news');
    const row = needLink(d, res);
    if (!req.query?.place) throw fail(400, 'place is needed');
    const place = await placeOf(d, worldOf(res), req.query.place);
    return sidecar(d, 'GET', `/w/${row.life_id}/digest?place=${q(place)}&since_day=${q(req.query.since_day ?? 0)}&count=${q(req.query.count ?? 10)}&who=${q(whoOf(d, res))}`);
  }));

  r.get('/arcs', handler(async (_req, res) => {
    needGM(res);
    needPlugin(d, res, 'arcs', true);
    const row = needLink(d, res);
    const st = await sidecar(d, 'GET', `/w/${row.life_id}/status`);
    return { arcs: st.arcs ?? [] };
  }));

  for (const what of ['push', 'complete', 'learn']) {
    r.post('/' + what, handler(async (req, res) => {
      needGM(res);
      needPlugin(d, res, 'arcs', true);
      const row = needLink(d, res);
      const b = req.body ?? {};
      if (!b.arc) throw fail(400, 'arc is needed');
      return sidecar(d, 'POST', `/w/${row.life_id}/${what}`, b);
    }));
  }
  r.get('/places', handler(async (_req, res) => {
    needGM(res);
    needLink(d, res);
    const w = worldOf(res);
    const places = await placesOf(d, w);
    const matched = all(d, 'SELECT town_id AS town, place FROM auto_life_places WHERE world_id = ?', w);
    let towns = [];
    try { towns = all(d, 'SELECT id, name FROM shop_towns WHERE world_id = ? ORDER BY name', w); } catch { /* no shops part */ }
    return { places, towns: towns.map((t) => ({ ...t, place: placeFor(d, w, t), matched: matched.some((m) => m.town === t.id) })), party: partyPlace(d, w) };
  }));

  r.post('/places/map', handler(async (req, res) => {
    needGM(res);
    needLink(d, res);
    const w = worldOf(res);
    const town = String(req.body?.town ?? '');
    const place = String(req.body?.place ?? '');
    if (!town) throw fail(400, 'town is needed (a shop town id)');
    if (!place) { run(d, 'DELETE FROM auto_life_places WHERE world_id = ? AND town_id = ?', w, town); return { town, place: null }; }
    const places = placesCache.get(w) ?? await placesOf(d, w);
    if (!places.some((p) => p.id === place)) throw fail(400, `no place '${place}' in the living world`);
    run(d, 'INSERT INTO auto_life_places (world_id, town_id, place) VALUES (?, ?, ?) ON CONFLICT(world_id, town_id) DO UPDATE SET place = excluded.place', w, town, place);
    void marketAt(d, w, place);
    return { town, place };
  }));

  r.get('/jobs', handler(async (req, res) => {
    needPlugin(d, res, 'jobs', true);
    const row = needLink(d, res);
    const place = (await placeOf(d, worldOf(res), req.query?.place)) || (await partyPlaceNow(d, worldOf(res)));
    if (!place) return { place: null, jobs: [], note: 'The party is not in a town the living world knows. Match the town to a place first.' };
    const out = await sidecar(d, 'GET', `/w/${row.life_id}/jobs?place=${q(place)}&reach=${q(req.query?.reach ?? 0)}`);
    return { place, ...out };
  }));

  r.get('/market', handler(async (req, res) => {
    needGM(res);
    needLink(d, res);
    const place = (await placeOf(d, worldOf(res), req.query?.place)) || (await partyPlaceNow(d, worldOf(res)));
    if (!place) throw fail(400, 'place is needed');
    return (await marketAt(d, worldOf(res), place)) ?? { place, index: null };
  }));

  // ---- 5e table tools (plugin srd5e): stat blocks, encounters, travel, shops, downtime, standing, dungeons, recap ----
  table5eRoutes(d, r, { one, run, all, handler, fail, needGM, needLink, needPlugin, pluginOn, sidecar, q, placeOf, partyPlaceNow, marketAt, personId, worldOf });
  return r;
}

// --- The feature -----------------------------------------------------------------------------------------------------

const path = (p) => `/codemods/${ID}/${p}`;

export default {
  id: ID,
  schema: SCHEMA,
  houseRules: [{
    kit: 2, id: ID, name: 'Auto-Life living world', version: MANIFEST.version, author: 'Zenth',
    summary: 'The world lives on between sessions: rulers rise and fall, plots move, news travels. Run by the Auto-Life sidecar.',
    rules: [{ term: 'Living world (house rule)', text: 'When days pass on the world clock, the world **lives them**: the Auto-Life simulation moves its people, realms and plots on, and what reaches you comes as news and rumour.' }],
    assistant: {
      // Always: the world's people live in the sim, so every talk with an NPC may need it (minds, sway).
      always: true,
      words: ['living world', 'auto-life', 'news', 'rumour', 'rumor', 'persuade', 'persuasion', 'intimidate', 'deceive', 'bribe', 'npc'],
      gm: 'Auto-Life is on: the world lives on as the clock moves. Use auto_life_news, auto_life_digest and auto_life_arcs for what the simulation did; never invent world events it did not report. Before you voice a living-world NPC, read auto_life_mind and play them as they really feel. When the party persuades, threatens, lies to, inspires, bribes or gifts an NPC and a check was rolled, record it with auto_life_sway (the total and the DC); the world remembers. auto_life_architect shows what the Architect saw and wants to do.',
      player: 'At this table the world lives on between sessions. auto_life_news says what you have heard; it can be wrong, as rumours are.',
    },
  }],
  hooks: (d) => ({
    clockPassed: (worldId, from, to) => { if (to > from && link(d, worldId)) void sync(d, worldId); },
    arrived: (worldId, town) => { if (town) arrived(d, worldId, town).catch((e) => gmNote(d, worldId, `Auto-Life: ${e.message}`)); },
    townPrices: (worldId, town) => townPricePct(d, worldId, town),
  }),
  health: async (d) => {
    const base = (d.env.ALX_AUTO_LIFE_URL || 'http://127.0.0.1:8095').replace(/\/$/, '');
    try {
      const r = await (d.fetch ?? fetch)(base + '/health', { signal: AbortSignal.timeout(3000) });
      const h = await r.json();
      return { ok: !!h.ok, detail: `sidecar at ${base}: ${h.loaded ?? '?'} of ${(h.worlds ?? []).length} worlds in memory, kit ${h.kit ?? '?'}, engine ${String(h.engine ?? '?').slice(0, 7)}` };
    } catch (e) { return { ok: false, detail: `the sidecar is not reachable at ${base} (${e?.cause?.code ?? e?.name ?? 'error'})` }; }
  },
  start: (d) => {
    try { d.db.exec(SCHEMA); } catch { /* the registry made it already */ }
    // Older Alexandria without the clockPassed hook: follow the clock event instead (a sync with no days to live is a no-op).
    const untap = d.hub.tap((worldId, type) => { if (type === 'clock' && link(d, worldId)) sync(d, worldId); });
    const timer = setInterval(() => {
      for (const row of all(d, 'SELECT world_id FROM auto_life_worlds')) sync(d, row.world_id);
    }, SYNC_EVERY_MS);
    timer.unref?.();
    return () => { untap(); clearInterval(timer); };
  },
  worldRoutes: (d) => routes(d),
  /** Tests: the arrival handler, awaited. */
  __arrived: arrived,
  mcpTools: [
    { name: 'auto_life_news', description: 'What has happened in the living world (Auto-Life) that the caller may know, newest first. For a player, only what reached them, as it is told.',
      props: { limit: { type: 'integer', description: 'How many (default 30)' }, since_day: { type: 'integer', description: 'Only from this sim day on' }, min: { type: 'number', description: 'Leave out the small things below this weight, 0..1 (default 0.3; 0 for everything)' } },
      call: (a) => ({ method: 'GET', path: path(`news?limit=${q(a.limit ?? 30)}&since_day=${q(a.since_day ?? 0)}&min=${q(a.min ?? 0.3)}`) }) },
    { name: 'auto_life_digest', description: 'Since you were last at a place: what happened there, the most important first (only what the caller may know).',
      props: { place: { type: 'string', description: "The sim's place id" }, since_day: { type: 'integer', description: 'The sim day they were last there' } }, required: ['place'],
      call: (a) => ({ method: 'GET', path: path(`digest?place=${q(a.place)}&since_day=${q(a.since_day ?? 0)}`) }) },
    { name: 'auto_life_jobs', description: "The job board where the party is (or at a living-world place): the jobs the living world's towns posted, with rewards. Real jobs only; never invent one.",
      props: { place: { type: 'string', description: "A sim place id; leave out for where the party is" }, reach: { type: 'integer', description: 'Also boards up to this many days away' } },
      call: (a) => ({ method: 'GET', path: path(`jobs?place=${q(a.place ?? '')}&reach=${q(a.reach ?? 0)}`) }) },
    { name: 'auto_life_builder', description: "The world builder: the living world is built only from the GM's LegendKeeper export and its map picture. Layers on a grid over the map (water, height 1-255, biome 0 water 1 plains 2 forest 3 hills 4 mountains 5 snow 6 desert 7 wetland), places from the map's pins, roads over the land. op view: the draft (places, roads, grid size, settings). lore_view: the first guess of sides, people, town owners and goods from the export's tags and Facts, each with why. lore { kind: side|person|town, id, set {...} | remove: true | reset: true } fixes one. Edits: paint { layer, cells [[x,y]] or rect [x0,y0,x1,y1], value }, place { name, kind, at [x,y] pixels } or { id, kind } or { id, remove: true }, road { a, b, by: road|sea, days } or { a, b, remove: true }, roads {} (propose again; the GM's own roads are kept), scale { a, b, km }, settings { km_per_day, peak_m, ... }. Never build: the GM builds.", write: true, gmOnly: true,
      props: { op: { type: 'string', enum: ['view', 'lore_view', 'lore', 'paint', 'place', 'road', 'roads', 'scale', 'settings'] }, args: { type: 'object', description: 'The step\'s fields' } }, required: ['op'],
      call: (a) => (a.op === 'view' ? { method: 'GET', path: path('builder') } : a.op === 'lore_view' ? { method: 'GET', path: path('builder/lore') } : { method: 'POST', path: path(`builder/${a.op}`), body: a.args ?? {} }) },
    { name: 'auto_life_here', description: "What the living world says about a place right now (default: where the party is): the weather and roads snowed shut, a town's states (famine, boom, unrest...), its people and named notables, what draws visitors there, dungeons, and (GM) hidden places nearby. Players only get the party's place and what they could see.",
      props: { place: { type: 'string', description: "A sim place id; leave out for where the party is" } },
      call: (a) => ({ method: 'GET', path: path(`here?place=${q(a.place ?? '')}`) }) },
    { name: 'auto_life_dungeons', description: 'The living world\'s dungeons: place, rank, floors and how many are cleared, the boss (GM also: who holds it, neglect, breaks).', props: {},
      call: () => ({ method: 'GET', path: path('dungeons') }) },
    { name: 'auto_life_weather', description: "Today's weather in each region of the living world, and the roads closed by snow.", props: {},
      call: () => ({ method: 'GET', path: path('weather') }) },
    { name: 'auto_life_record', description: "Record what the party did in the living world. kind reveal { place }: they found or learned the way to a hidden place. kind fame { draw, x (-1..1), why }: a deed made a draw more or less famous. kind dungeon { id, floors | boss: true }: they cleared floors or beat the boss. kind state { target, state, why | end: true }: start or end a town state. Only what really happened at the table.", write: true, gmOnly: true,
      props: { kind: { type: 'string', enum: ['reveal', 'fame', 'dungeon', 'state'] }, args: { type: 'object' } }, required: ['kind'],
      call: (a) => ({ method: 'POST', path: path(a.kind), body: a.args ?? {} }) },
    { name: 'auto_life_director', description: "The GM's hand on the living world (it's the GM's story). op view: the log, NPC goals, people, sides and towns. op act { kind, args, why, secret }: it happens now. kinds: death { agent }, assassinate { target, by?, hired_by?, fee? } (a blade is bought and goes), marry { a, b }, move { agent, to }, join { agent, faction }, owner { place, faction }, war/peace { a, b }, aggression { faction, value }, set_lord { faction, agent }, thought { of, about, value -100..100, why } (a reason in someone's head), memory { agent, text }, mood { agent, value, why }, money { agent | place, coins }, trait { agent, trait, value 0..1 }, role { agent, role }, add_person { id, name, role, faction, home }. op goal { agent, kind: go|kill|marry|join|meet, target, why, secret, by_day }: they work toward it by road. op beat { text, in_days, place, roles { role: agent }, do (engine action: war, peace, death, set_lord, aggression, unrest, event), protect [roles], secret }: a planned story moment. Only what the GM asked for.", write: true, gmOnly: true,
      props: { op: { type: 'string', enum: ['view', 'act', 'goal', 'drop', 'beat'] }, args: { type: 'object', description: 'The fields of the step (act: { kind, args, why, secret })' } }, required: ['op'],
      call: (a) => (a.op === 'view' ? { method: 'GET', path: path('director') } : { method: 'POST', path: path(`director/${a.op}`), body: a.args ?? {} }) },
    { name: 'auto_life_mind', description: "Read a living-world NPC's mind before you play them: who they are, where they are, how they feel about the party and why, their traits (greed, bravery, loyalty, honor, ambition 0..1), what drives them, who they love and hate and why, their money, fame and power, and what they remember. Voice them from this, not from a guess.", gmOnly: true,
      props: { person: { type: 'string', description: "The NPC's id or name" } }, required: ['person'],
      call: (a) => ({ method: 'GET', path: path(`mind?person=${encodeURIComponent(a.person ?? '')}`) }) },
    { name: 'auto_life_sway', description: "The party works on a living-world NPC's mind and a check was rolled: record it. approach persuade|intimidate|deceive|inspire (needs roll_total and dc), bribe|gift (needs coins; a roll is optional). The NPC's own nature decides how far they move (greedy people take bribes, brave ones shrug off threats, loyal ones won't turn on their own lord); a bad miss backfires. about: the party (default) or another person, with toward -1 to turn them against that person. Only for a roll that really happened at the table; never roll for the players.", write: true, gmOnly: true,
      props: { person: { type: 'string', description: "The NPC's id or name" }, approach: { type: 'string', enum: ['persuade', 'intimidate', 'deceive', 'inspire', 'bribe', 'gift'] }, roll_total: { type: 'number' }, dc: { type: 'number' }, coins: { type: 'number' }, about: { type: 'string', description: 'Whom the feeling is about: default the party; or a person id or name' }, toward: { type: 'number', description: '1 (default): warmer toward about; -1: against about' }, why: { type: 'string', description: 'What the party said or did, in a few words' } },
      required: ['person', 'approach'],
      call: (a) => ({ method: 'POST', path: path('sway'), body: a }) },
    { name: 'auto_life_architect', description: "The Architect: a model that looks at the living world every few days and steers it through the Director, following the GM's story notes. op view: its settings, its last briefs (summary and adventure hooks), the moves it made and the ones waiting for the GM. op look: look now. op notes { intent }: set the GM's story notes (what the story builds toward, what must not happen). op mode { mode: off|suggest|half|auto }. op approve|deny { id }: a waiting move.", write: true, gmOnly: true,
      props: { op: { type: 'string', enum: ['view', 'look', 'notes', 'mode', 'approve', 'deny'] }, intent: { type: 'string' }, mode: { type: 'string', enum: ['off', 'suggest', 'half', 'auto'] }, id: { type: 'number' } }, required: ['op'],
      call: (a) => (a.op === 'view' ? { method: 'GET', path: path('architect') }
        : a.op === 'look' ? { method: 'POST', path: path('architect/look'), body: {} }
          : a.op === 'notes' ? { method: 'PUT', path: path('architect'), body: { intent: a.intent ?? '' } }
            : a.op === 'mode' ? { method: 'PUT', path: path('architect'), body: { mode: a.mode } }
              : { method: 'POST', path: path(`architect/moves/${Number(a.id)}/${a.op}`), body: {} }) },
    { name: 'auto_life_news_review', description: "News you approve (when that part is on, players hear living-world news only after the GM shows it). op view: the news waiting, shown and hidden, with ids. op show|hide { ids }: show it to the players or keep it from them; all: true for everything waiting. Only what the GM asked for.", write: true, gmOnly: true,
      props: { op: { type: 'string', enum: ['view', 'show', 'hide'] }, ids: { type: 'array', items: { type: 'number' } }, all: { type: 'boolean' } }, required: ['op'],
      call: (a) => (a.op === 'view' ? { method: 'GET', path: path('news/review') }
        : { method: 'POST', path: path('news/review'), body: { state: a.op === 'hide' ? 'hidden' : 'shown', ids: a.ids ?? [], all: a.all === true } }) },
    { name: 'auto_life_realms', description: "The living world at a glance (GM): every side with its lord, towns, lairs, people, wars, laws and relics; the chronicle of big events (wars, towns taken, lords dying); the stories people tell (the rise of a nobody, a turncoat, a fallen hero); and any monster risings. Read this before planning a session or answering 'what is going on in the world'.", gmOnly: true,
      props: { limit: { type: 'integer', description: 'How many chronicle lines (default 30)' } },
      call: (a) => ({ method: 'GET', path: path(`realms?limit=${q(a.limit ?? 30)}`) }) },
    { name: 'auto_life_feel', description: "Feel sliders: each moves many of the living world's rules at once. lethality (Lives matter: heroes falling, deaths in battle), war (how often armies march, defections, revolts), chaos (laws, price shocks, unrest), gossip (how fast news travels), groups (how fast causes catch fire and plots recruit), monsters (rules that name it). 1 is the world as built; each has its own range. op view: the sliders and what they move. op set { values { slider: number } }. Only what the GM asked for.", write: true, gmOnly: true,
      props: { op: { type: 'string', enum: ['view', 'set'] }, values: { type: 'object' } }, required: ['op'],
      call: (a) => (a.op === 'set' ? { method: 'PUT', path: path('macros'), body: { values: a.values ?? {} } } : { method: 'GET', path: path('macros') }) },
    { name: 'auto_life_causes', description: "Causes and groups: like-minded living-world people find each other and act together. Events feed a cause's heat in a town; where it burns, people whose traits, role and grudges fit it follow it, and an ambitious one forms a group (militia, warband, cult, company...). defend/protect groups stand guard at home, revenge groups go after their target, rebel groups stir unrest. op view: every cause, where it is hot, and every group. op add { want defend|protect|revenge|rebel|conquer|profit|faith|explore|survive, against (a side or a person), fed_by { event kind: heat }, traits { trait: weight }, roles [], forms, min_members, name }. op spark { cause, place, heat }: light it in a town. op disband { group, why }. Only what the GM asked for.", write: true, gmOnly: true,
      props: { op: { type: 'string', enum: ['view', 'add', 'spark', 'disband'] }, want: { type: 'string' }, against: { type: 'string' }, fed_by: { type: 'object' }, traits: { type: 'object' }, roles: { type: 'array', items: { type: 'string' } }, forms: { type: 'string' }, min_members: { type: 'number' }, name: { type: 'string' }, cause: { type: 'string' }, place: { type: 'string' }, heat: { type: 'number' }, group: { type: 'string' }, why: { type: 'string' } },
      required: ['op'],
      call: (a) => (a.op === 'view' ? { method: 'GET', path: path('causes') }
        : { method: 'POST', path: path(`causes/${a.op}`), body: a.op === 'add' ? { want: a.want, against: a.against, fed_by: a.fed_by ?? {}, draws: { traits: a.traits ?? {}, roles: a.roles ?? [] }, forms: a.forms, min_members: a.min_members, name: a.name } : a }) },
    { name: 'auto_life_plots', description: "Conspiracies with leads: hidden plots in the living world that grow, recruit and strike on their own, and the traces (leads) the party can find. op view: every plot (leader, goal, members, progress, exposure, leads with ids; for a player, only the leads the party found). op here { place? }: leads waiting where the party is. op add { name, leader, kind kill|take|rebel|turn|steal, target (a person for kill/turn, else a town), members, days, secret }. op lead { plot, text, points_to, place, how witness|rumour|document|watch }. op find { plot, lead }: the party found it at the table (raises exposure). op expose { plot, why } | drop { plot }. Only what the GM asked for or what really happened at the table; never invent a plot.", write: true, gmOnly: true,
      props: { op: { type: 'string', enum: ['view', 'here', 'add', 'lead', 'find', 'expose', 'drop'] }, plot: { type: 'string' }, lead: { type: 'string' }, name: { type: 'string' }, leader: { type: 'string' }, kind: { type: 'string', enum: ['kill', 'take', 'rebel', 'turn', 'steal'] }, target: { type: 'string' }, members: { type: 'array', items: { type: 'string' } }, days: { type: 'number' }, secret: { type: 'string' }, text: { type: 'string' }, points_to: { type: 'string' }, place: { type: 'string' }, how: { type: 'string', enum: ['witness', 'rumour', 'document', 'watch'] }, why: { type: 'string' } },
      required: ['op'],
      call: (a) => (a.op === 'view' ? { method: 'GET', path: path('plots') }
        : a.op === 'here' ? { method: 'GET', path: path(`plots/here${a.place ? `?place=${encodeURIComponent(a.place)}` : ''}`) }
          : { method: 'POST', path: path(`plots/${a.op}`), body: a.op === 'add' ? { name: a.name, leader: a.leader, goal: { kind: a.kind, target: a.target }, members: a.members ?? [], days: a.days, secret: a.secret } : a }) },
    { name: 'auto_life_status', description: "The living world's date, its kit features and whether it is in step with the world clock.", gmOnly: true, props: {},
      call: () => ({ method: 'GET', path: path('status') }) },
    { name: 'auto_life_arcs', description: 'Every arc, plot and quest in the living world and how it stands (on track, wobbling, rerouted, turned, done).', gmOnly: true, props: {},
      call: () => ({ method: 'GET', path: path('arcs') }) },
    { name: 'auto_life_push', description: "Record a deed of the players that bends an arc beat (the sim works out by how much). deed: 0 failed, 0.5 partial, 1 done, 1.5 brilliant; relevance: beat, main or side.", write: true, gmOnly: true,
      props: { arc: { type: 'string' }, beat: { type: 'string' }, deed: { type: 'number' }, relevance: { type: 'string', enum: ['beat', 'main', 'side'] }, by: { type: 'string', description: 'Who did it (a party or character id)' }, why: { type: 'string' }, against: { type: 'boolean', description: 'true (default): against the beat; false: making it surer' } },
      required: ['arc', 'beat'],
      call: (a) => ({ method: 'POST', path: path('push'), body: a }) },
    ...table5eTools(path, q),
  ],
};
