// The Alexandria code mod against a real sidecar (Godot), with Alexandria's parts it uses stood in: its SQLite tables
// (mods, clock_worlds), its event hub and Express's Router. Run by test.sh (needs GODOT and LIFE_RUN_DIR, a copy of
// the repo with the engine fetched). node --test alexandria/test/*.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import mod, { sync, lifeId } from '../index.mjs';

const RUN = process.env.LIFE_RUN_DIR;
const GODOT = process.env.GODOT;
const PORT = 20000 + Math.floor(Math.random() * 20000);
const TOKEN = 'test-token';
let server;

function fakeRouter() {
  const stack = [];
  const r = {
    use(fn) { stack.push({ fn }); },
    get(p, fn) { stack.push({ m: 'GET', p, fn }); },
    post(p, fn) { stack.push({ m: 'POST', p, fn }); },
    put(p, fn) { stack.push({ m: 'PUT', p, fn }); },
    call(method, p, { body = {}, query = {}, role = 'gm', accountId = 'acc1', world = 'w1' } = {}) {
      return new Promise((resolve, reject) => {
        const res = {
          locals: { w: { viewer: { role, accountId }, world: { id: world } } }, statusCode: 200, headersSent: false,
          status(c) { this.statusCode = c; return this; },
          json(o) { this.body = o; this.headersSent = true; resolve(this); },
        };
        const req = { body, query, params: {} };
        const match = (l) => {
          if (l.p === p) return true;
          if (!l.p.includes(':')) return false;
          const names = [];
          const re = new RegExp('^' + l.p.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$');
          const m = re.exec(p);
          if (m) names.forEach((n, k) => { req.params[n] = m[k + 1]; });
          return !!m;
        };
        const layers = stack.filter((l) => !l.m || (l.m === method && match(l)));
        let i = 0;
        const next = () => { const l = layers[i++]; if (!l) return reject(new Error('no route ' + p)); l.fn(req, res, next); };
        next();
        setTimeout(() => reject(new Error('timeout ' + p)), 120000).unref();
      });
    },
  };
  return r;
}

function deps(url = `http://127.0.0.1:${PORT}`) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE mods (world_id TEXT, id TEXT, enabled INTEGER, PRIMARY KEY (world_id, id));
           CREATE TABLE clock_worlds (world_id TEXT PRIMARY KEY, minutes INTEGER NOT NULL DEFAULT 0);
           CREATE TABLE codemod_plugins (world_id TEXT, mod TEXT, plugin TEXT, enabled INTEGER, PRIMARY KEY (world_id, mod, plugin));
           CREATE TABLE shop_towns (id TEXT PRIMARY KEY, world_id TEXT, name TEXT);
           CREATE TABLE shop_here (world_id TEXT PRIMARY KEY, town_id TEXT);`);
  db.exec(mod.schema);
  const taps = [];
  const notes = [];
  const hub = { tap(fn) { taps.push(fn); return () => taps.splice(taps.indexOf(fn), 1); }, emit(w, type, data) { notes.push({ w, type, data }); } };
  const d = { db, hub, env: { ALX_AUTO_LIFE_URL: url, ALX_AUTO_LIFE_TOKEN: TOKEN }, fetch, Router: fakeRouter, taps, notes };
  return d;
}
const setClock = (d, w, minutes) => d.db.prepare('INSERT INTO clock_worlds (world_id, minutes) VALUES (?, ?) ON CONFLICT(world_id) DO UPDATE SET minutes = excluded.minutes').run(w, minutes);
const ruleOnFor = (d, w) => d.db.prepare('INSERT OR REPLACE INTO mods (world_id, id, enabled) VALUES (?, ?, 1)').run(w, 'auto-life');

before(async () => {
  assert.ok(RUN && GODOT, 'needs LIFE_RUN_DIR and GODOT (bash test.sh sets them)');
  const data = mkdtempSync(path.join(tmpdir(), 'life-bridge-'));
  server = spawn(GODOT, ['--headless', '--path', RUN, '-s', 'server/life_server.gd'], { env: { ...process.env, LIFE_PORT: String(PORT), LIFE_TOKEN: TOKEN, LIFE_BIND: '127.0.0.1', LIFE_DATA: data }, stdio: 'ignore' });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('the sidecar did not start');
});
after(() => server?.kill());

test('the house rule gates everything; the GM links a world', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  assert.equal((await r.call('GET', '/status')).statusCode, 409, 'off until the rule is on');
  ruleOnFor(d, 'w1');
  assert.deepEqual((await r.call('GET', '/status')).body, { linked: false });
  assert.equal((await r.call('POST', '/link', { role: 'player', body: { world: 'vale' } })).statusCode, 403, 'players cannot link');
  setClock(d, 'w1', 500);
  const res = await r.call('POST', '/link', { body: { world: 'vale', seed: 2 } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.lifeId, lifeId('w1'));
  assert.equal(d.db.prepare('SELECT synced_minutes FROM auto_life_worlds WHERE world_id = ?').get('w1').synced_minutes, 500, 'synced from the clock as it is now');
});

test('the clock moving moves the living world: whole days, once', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'w2');
  await r.call('POST', '/link', { world: 'w2', body: { world: 'vale', seed: 3 } });
  const stop = mod.start(d);
  setClock(d, 'w2', 3 * 1440 + 100);
  for (const t of d.taps) t('w2', 'clock', {});
  for (const t of d.taps) t('w2', 'clock', {});
  await sync(d, 'w2');
  const st = (await r.call('GET', '/status', { world: 'w2' })).body;
  assert.equal(st.day, 3, 'three whole days lived, not six');
  assert.ok(d.notes.some((n) => n.type === 'mods-note' && /lived 3 days/.test(n.data.text)), 'the GM gets a note');
  const player = (await r.call('GET', '/status', { world: 'w2', role: 'player' })).body;
  assert.deepEqual(Object.keys(player).sort(), ['date', 'day', 'linked'], 'players get the date only');
  setClock(d, 'w2', 1440);
  await sync(d, 'w2');
  assert.equal((await r.call('GET', '/status', { world: 'w2' })).body.day, 3, 'a clock going back does not undo the world');
  assert.ok(d.notes.some((n) => /went back/.test(n.data.text)));
  stop();
});

test('news: the GM sees a secret plot, players do not until they learn of it', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'w3');
  const vale = JSON.parse(readFileSync(path.join(RUN, 'tests/data/fantasy_vale.json'), 'utf8'));
  vale.arcs = [{ id: 'cult', secret: true, beats: [{ id: 'b', day: 2, text: 'the cult meets', place: 'kingsreach' }, { id: 'c', day: 200, text: 'the summoning' }] }];
  assert.equal((await r.call('POST', '/link', { world: 'w3', body: { data: vale } })).statusCode, 200);
  assert.equal((await r.call('POST', '/advance', { world: 'w3', body: { days: 5 } })).statusCode, 200);
  const gm = (await r.call('GET', '/news', { world: 'w3', query: { limit: 200 } })).body.events;
  const pl = (await r.call('GET', '/news', { world: 'w3', role: 'player', query: { limit: 200 } })).body.events;
  assert.ok(gm.some((e) => e.arc === 'cult'), 'the GM sees it');
  assert.ok(!pl.some((e) => e.arc === 'cult'), 'players do not');
  assert.equal((await r.call('GET', '/arcs', { world: 'w3', role: 'player' })).statusCode, 403);
  assert.equal((await r.call('GET', '/arcs', { world: 'w3' })).body.arcs[0].id, 'cult');
  assert.equal((await r.call('POST', '/learn', { world: 'w3', body: { arc: 'cult', who: 'main' } })).statusCode, 200);
  const push = await r.call('POST', '/push', { world: 'w3', body: { arc: 'cult', beat: 'c', deed: 1.5, relevance: 'beat', by: 'main' } });
  assert.ok(push.body.hold < 1, 'a deed bends the beat');
  const digest = await r.call('GET', '/digest', { world: 'w3', role: 'player', query: { place: 'kingsreach' } });
  assert.equal(digest.statusCode, 200);
  assert.ok(Array.isArray(digest.body.digest));
});

test('news you approve: players hear only what the GM showed; off, they hear it at once', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'w9');
  assert.equal((await r.call('POST', '/link', { world: 'w9', body: { world: 'vale', seed: 3 } })).statusCode, 200);
  await r.call('POST', '/advance', { world: 'w9', body: { days: 30 } });
  d.db.prepare("INSERT INTO shop_towns (id, world_id, name) VALUES ('t9', 'w9', 'Kingsreach')").run();
  d.db.prepare("INSERT OR REPLACE INTO shop_here (world_id, town_id) VALUES ('w9', 't9')").run();
  const heard = (await r.call('GET', '/news', { world: 'w9', role: 'player', query: { limit: 200 } })).body.events;
  assert.ok(heard.length > 0, 'off: players hear what reached them');
  plugin(d, 'w9', 'review', true);
  assert.equal((await r.call('GET', '/news', { world: 'w9', role: 'player' })).body.events.length, 0, 'on: nothing until the GM shows it');
  assert.equal((await r.call('GET', '/news/review', { world: 'w9', role: 'player' })).statusCode, 403);
  const v = (await r.call('GET', '/news/review', { world: 'w9' })).body;
  assert.ok(v.on && v.waiting.length > 0 && v.shown.length === 0);
  const [a, b] = v.waiting;
  assert.equal((await r.call('POST', '/news/review', { world: 'w9', body: { state: 'shown', ids: [a.id] } })).body.count, 1);
  await r.call('POST', '/news/review', { world: 'w9', body: { state: 'hidden', ids: [b.id] } });
  const now = (await r.call('GET', '/news', { world: 'w9', role: 'player', query: { limit: 200 } })).body.events.map((e) => e.id);
  assert.ok(!now.includes(b.id), 'a hidden one stays away');
  assert.ok(now.every((id) => id === a.id), JSON.stringify(now));
  const after = (await r.call('GET', '/news/review', { world: 'w9' })).body;
  assert.ok(after.shown.some((e) => e.id === a.id) && after.hidden.some((e) => e.id === b.id));
  await r.call('POST', '/news/review', { world: 'w9', body: { state: 'shown', all: true } });
  assert.equal((await r.call('GET', '/news/review', { world: 'w9' })).body.waiting.length, 0, 'show all');
  assert.equal((await r.call('POST', '/news/review', { world: 'w9', body: { state: 'shown' } })).statusCode, 400);
});

test('a sidecar that is down is a clear 502, not a crash', async () => {
  const d = deps('http://127.0.0.1:1');
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'w4');
  const res = await r.call('POST', '/link', { world: 'w4', body: { world: 'vale' } });
  assert.equal(res.statusCode, 502);
  assert.match(res.body.error, /not reachable/);
});

test('the MCP tools call the mod routes', () => {
  const names = mod.mcpTools.map((t) => t.name);
  assert.deepEqual(names, ['auto_life_news', 'auto_life_digest', 'auto_life_jobs', 'auto_life_builder', 'auto_life_here', 'auto_life_dungeons', 'auto_life_weather', 'auto_life_record', 'auto_life_director', 'auto_life_mind', 'auto_life_sway', 'auto_life_architect', 'auto_life_news_review', 'auto_life_realms', 'auto_life_feel', 'auto_life_causes', 'auto_life_plots', 'auto_life_status', 'auto_life_arcs', 'auto_life_push',
    'auto_life_5e_npc', 'auto_life_5e_encounters', 'auto_life_5e_travel', 'auto_life_5e_shop', 'auto_life_5e_downtime', 'auto_life_5e_standing', 'auto_life_5e_dungeon', 'auto_life_5e_link', 'auto_life_5e_fight', 'auto_life_5e_rumours', 'auto_life_5e_services', 'auto_life_5e_recap']);
  assert.ok(mod.mcpTools.filter((t) => t.name.startsWith('auto_life_5e')).every((t) => t.gmOnly), '5e tools are GM only');
  const b = mod.mcpTools.find((t) => t.name === 'auto_life_builder');
  assert.ok(b.write && b.gmOnly);
  assert.deepEqual(b.call({ op: 'view' }), { method: 'GET', path: '/codemods/auto-life/builder' });
  assert.deepEqual(b.call({ op: 'road', args: { a: 'x', b: 'y' } }), { method: 'POST', path: '/codemods/auto-life/builder/road', body: { a: 'x', b: 'y' } });
  assert.equal(mod.mcpTools[0].call({ limit: 5 }).path, '/codemods/auto-life/news?limit=5&since_day=0&min=0.3');
  assert.ok(mod.mcpTools.find((t) => t.name === 'auto_life_push').write);
});

const plugin = (d, w, p, on) => d.db.prepare('INSERT OR REPLACE INTO codemod_plugins (world_id, mod, plugin, enabled) VALUES (?, ?, ?, ?)').run(w, 'auto-life', p, on ? 1 : 0);

test('towns match places; the party arriving tells the GM what changed; prices and jobs follow the sim', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'w5');
  assert.equal((await r.call('POST', '/link', { world: 'w5', body: { world: 'vale', seed: 5 } })).statusCode, 200);
  d.db.prepare("INSERT INTO shop_towns (id, world_id, name) VALUES ('t1', 'w5', 'Millbrook'), ('t2', 'w5', 'Somewhere Else')").run();
  const pl = (await r.call('GET', '/places', { world: 'w5' })).body;
  assert.ok(pl.places.some((p) => p.id === 'millbrook' && p.market), JSON.stringify(pl.places.slice(0, 3)));
  assert.deepEqual(pl.towns.map((t) => [t.name, t.place, t.matched]), [['Millbrook', 'millbrook', false], ['Somewhere Else', null, false]], 'matched by name');
  assert.equal((await r.call('GET', '/places', { world: 'w5', role: 'player' })).statusCode, 403);
  assert.equal((await r.call('POST', '/places/map', { world: 'w5', body: { town: 't2', place: 'nowhere' } })).statusCode, 400);
  assert.equal((await r.call('POST', '/places/map', { world: 'w5', body: { town: 't2', place: 'kingsreach' } })).body.place, 'kingsreach');
  const hooks = mod.hooks(d, { chat() {}, gmNote() {} });
  // A GM names places as they read: a place or town name in any case works, a wrong one lists the places.
  assert.equal((await r.call('GET', '/here', { world: 'w5', query: { place: 'Millbrook' } })).body.place, 'millbrook');
  assert.equal((await r.call('GET', '/market', { world: 'w5', query: { place: 'MILLBROOK' } })).body.place, 'millbrook');
  const bad = await r.call('GET', '/digest', { world: 'w5', query: { place: 'Nowhere' } });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body.error, /places: .*millbrook/i);
  // First visit: what happened there before the party came; then the world lives a while; the second visit gets
  // what happened since.
  const first = await mod.__arrived(d, 'w5', { id: 't1', name: 'Millbrook' });
  assert.equal(first.first, true);
  assert.ok(d.notes.some((n) => /before the party's first visit/.test(n.data.text)), JSON.stringify(d.notes.map((n) => n.data.text)));
  await r.call('POST', '/advance', { world: 'w5', body: { days: 40 } });
  const again = await mod.__arrived(d, 'w5', { id: 't1', name: 'Millbrook' });
  assert.equal(again.place, 'millbrook');
  assert.ok(d.notes.some((n) => /since the party was last in Millbrook|nothing worth telling/.test(n.data.text)));
  // Prices: the first ask fills the cache (null now), then the sim's level comes through.
  hooks.townPrices('w5', { id: 't1', name: 'Millbrook' });
  await r.call('GET', '/market', { world: 'w5', query: { place: 'millbrook' } });
  const pct = hooks.townPrices('w5', { id: 't1', name: 'Millbrook' });
  assert.equal(typeof pct, 'number');
  assert.ok(pct >= -50 && pct <= 200);
  plugin(d, 'w5', 'market', false);
  assert.equal(hooks.townPrices('w5', { id: 't1', name: 'Millbrook' }), null, 'living markets off: no change to prices');
  // Jobs: where the party is (shop_here), for players too; off: a clear 409.
  d.db.prepare("INSERT OR REPLACE INTO shop_here (world_id, town_id) VALUES ('w5', 't1')").run();
  const jobs = await r.call('GET', '/jobs', { world: 'w5', role: 'player' });
  assert.equal(jobs.statusCode, 200, JSON.stringify(jobs.body));
  assert.equal(jobs.body.place, 'millbrook');
  assert.ok(Array.isArray(jobs.body.jobs));
  plugin(d, 'w5', 'jobs', false);
  assert.equal((await r.call('GET', '/jobs', { world: 'w5' })).statusCode, 409);
  plugin(d, 'w5', 'news', false);
  assert.equal((await r.call('GET', '/news', { world: 'w5', role: 'player' })).statusCode, 409, 'news off: players hear nothing');
  assert.equal((await r.call('GET', '/news', { world: 'w5' })).statusCode, 200, 'the GM still sees it');
});

test('clockPassed syncs at once; health reports the sidecar', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'w6');
  await r.call('POST', '/link', { world: 'w6', body: { world: 'vale', seed: 6 } });
  setClock(d, 'w6', 2 * 1440 + 10);
  mod.hooks(d, {}).clockPassed('w6', 0, 2 * 1440 + 10);
  await sync(d, 'w6');
  assert.equal((await r.call('GET', '/status', { world: 'w6' })).body.day, 2);
  const h = await mod.health(d);
  assert.equal(h.ok, true, h.detail);
  assert.match(h.detail, /worlds in memory/);
  assert.equal((await mod.health(deps('http://127.0.0.1:1'))).ok, false);
});

test('the world builder: GM only, reads an export Alexandria kept, refuses to build an empty draft', async () => {
  const d = deps();
  d.dataDir = mkdtempSync(path.join(tmpdir(), 'alx-data-'));
  d.db.exec("CREATE TABLE sources (id TEXT PRIMARY KEY, world_id TEXT, kind TEXT, name TEXT)");
  d.db.prepare("INSERT INTO sources VALUES ('src_1', 'wb', 'legendkeeper-mcp', 'My world')").run();
  const exp = { resources: [{ id: 'r', name: 'Atlas', documents: [{ id: 'd', type: 'map', map: { min_x: 0, max_x: 100, min_y: -100, max_y: 0, max_zoom: 0 },
    content: { pins: [{ id: 'p1', type: 'pin', name: 'Townville', pos: [-20, 30] }, { id: 'p2', type: 'pin', name: 'Hamlet', pos: [-60, 70] }] } }] }] };
  mkdirSync(path.join(d.dataDir, 'lk-exports'), { recursive: true });
  writeFileSync(path.join(d.dataDir, 'lk-exports', 'src_1.json.gz'), gzipSync(JSON.stringify(exp)));
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wb');
  assert.equal((await r.call('GET', '/builder', { role: 'player', world: 'wb' })).statusCode, 403, 'players cannot see the draft');
  assert.deepEqual((await r.call('GET', '/builder/exports', { world: 'wb' })).body, { exports: [{ source: 'src_1', name: 'My world' }] });
  const lk = await r.call('POST', '/builder/lk', { world: 'wb', body: { source: 'src_1' } });
  assert.equal(lk.statusCode, 200, JSON.stringify(lk.body));
  assert.equal(lk.body.map, 'Atlas');
  assert.equal(lk.body.pins, 2);
  assert.equal((await r.call('POST', '/builder/lk', { world: 'wb', body: { source: 'src_nope' } })).statusCode, 404, 'only this world\'s sources');
  assert.equal((await r.call('POST', '/builder/build', { world: 'wb' })).statusCode, 409, 'no picture yet: nothing to build');
  assert.equal((await r.call('POST', '/builder/explode', { world: 'wb' })).statusCode, 404, 'unknown steps are refused');
  const view = await r.call('GET', '/builder', { world: 'wb' });
  assert.equal(view.body.map.name, 'Atlas');
});

test('the engine\'s newer parts: a place card, dungeons, weather, the GM\'s levers', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wv');
  assert.equal((await r.call('POST', '/link', { world: 'wv', body: { world: 'continent', seed: 2 } })).statusCode, 200);
  assert.equal((await r.call('POST', '/advance', { world: 'wv', body: { days: 20 } })).statusCode, 200);
  assert.equal((await r.call('GET', '/here', { world: 'wv' })).statusCode, 409, 'no party place yet and no ?place');
  const places = (await r.call('GET', '/places', { world: 'wv' })).body.places;
  const town = places.find((p) => p.market).id;
  const card = await r.call('GET', '/here', { world: 'wv', query: { place: town } });
  assert.equal(card.statusCode, 200, JSON.stringify(card.body));
  assert.ok(card.body.weather && Array.isArray(card.body.dungeons));
  assert.equal((await r.call('GET', '/here', { world: 'wv', role: 'player', query: { place: town } })).statusCode, 403, 'players only see where the party is');
  const dl = await r.call('GET', '/dungeons', { world: 'wv', role: 'player' });
  assert.ok(dl.body.dungeons.length > 0 && !('holder' in dl.body.dungeons[0]));
  assert.ok((await r.call('GET', '/weather', { world: 'wv' })).body.on);
  assert.equal((await r.call('POST', '/state', { world: 'wv', role: 'player', body: { target: town, state: 'boom' } })).statusCode, 403);
  const st = await r.call('POST', '/state', { world: 'wv', body: { target: town, state: 'boom', why: 'a fair' } });
  assert.equal(st.statusCode, 200, JSON.stringify(st.body));
  assert.ok(d.notes.some((n) => n.type === 'mods-note' && /started boom/.test(n.data.text)));
  assert.equal((await r.call('POST', '/reveal', { world: 'wv', body: { place: town } })).statusCode, 404, 'a town is not hidden');
});

test('the GM\'s hand: GM only; acts, goals and beats reach the sim; the GM gets a note', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wd');
  assert.equal((await r.call('POST', '/link', { world: 'wd', body: { world: 'vale', seed: 3 } })).statusCode, 200);
  assert.equal((await r.call('GET', '/director', { world: 'wd', role: 'player' })).statusCode, 403);
  const v = await r.call('GET', '/director', { world: 'wd' });
  assert.ok(v.body.people.some((p) => p.id === 'king'));
  const t = await r.call('POST', '/director/act', { world: 'wd', body: { kind: 'thought', args: { of: 'jarl', about: 'king', value: -50, why: 'an old insult' } } });
  assert.equal(t.statusCode, 200, JSON.stringify(t.body));
  assert.equal((await r.call('POST', '/director/act', { world: 'wd', body: { kind: 'nope', args: {} } })).statusCode, 400);
  assert.equal((await r.call('POST', '/director/goal', { world: 'wd', body: { agent: 'young_hero', kind: 'go', target: 'southport' } })).statusCode, 200);
  assert.equal((await r.call('POST', '/director/beat', { world: 'wd', body: { text: 'a storm of war', in_days: 5, do: { do: 'aggression', faction: 'crown', value: 0.8 } } })).statusCode, 200);
  assert.equal((await r.call('POST', '/director/explode', { world: 'wd' })).statusCode, 404);
  assert.ok(d.notes.some((n) => /Director: thought/.test(n.data.text)));
});

test('the Architect looks every few days, nudges at once, and big moves wait for the GM', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wa');
  await r.call('POST', '/link', { world: 'wa', body: { world: 'vale', seed: 3 } });
  const asked = [];
  // A stand-in model: it reads the brief and answers with a nudge, a big move and a move it may not make.
  d.ai = {
    json: async (job, messages) => {
      asked.push({ job, user: messages[1].content });
      return { summary: 'The vale is restless.', hooks: ['The reeve wants help'],
        moves: [
          { op: 'act', kind: 'thought', args: { of: 'reeve', about: 'king', value: -40, why: 'taxes' }, why: 'stir the reeve' },
          { op: 'act', kind: 'death', args: { agent: 'trader_2', force: true }, why: 'a shock', secret: true },
          { op: 'act', kind: 'explode', args: {}, why: 'nope' },
        ] };
    },
  };
  assert.equal((await r.call('PUT', '/architect', { world: 'wa', body: { intent: 'Build toward the reeve rising against the king.', every: 7 } })).statusCode, 200);
  assert.equal((await r.call('PUT', '/architect', { world: 'wa', body: { mode: 'sometimes' } })).statusCode, 400, 'unknown modes are refused');
  setClock(d, 'wa', 14 * 1440);
  const out = await sync(d, 'wa');
  assert.equal(out.looks, 2, 'two looks in fourteen days, one every seven');
  assert.equal(asked[0].job, 'gm', "the GM's model by default");
  assert.match(asked[0].user, /reeve rising against the king/, "the GM's story notes go with every look");
  assert.match(asked[0].user, /reeve \(/, 'with the ids it may use');
  const v = (await r.call('GET', '/architect', { world: 'wa' })).body;
  assert.equal(v.runs.length, 2);
  assert.equal(v.runs[0].summary, 'The vale is restless.');
  assert.deepEqual(v.runs[0].hooks, ['The reeve wants help']);
  assert.ok(v.moves.some((m) => m.body.kind === 'thought' && m.state === 'done'), 'the nudge happened at once (half mode)');
  assert.equal(v.waiting.filter((m) => m.body.kind === 'death').length, 2, 'the deaths wait for the GM');
  assert.ok(!v.waiting.concat(v.moves).some((m) => m.body.kind === 'explode'), 'a move it may not make is dropped');
  assert.ok(v.waiting.every((m) => m.body.args.force === undefined), 'the Architect can never force past protections');
  // The GM says yes to one and no to the other.
  const [a, b] = v.waiting;
  const ok = await r.call('POST', `/architect/moves/${a.id}/approve`, { world: 'wa' });
  assert.equal(ok.body.state, 'done', JSON.stringify(ok.body));
  assert.equal((await r.call('POST', `/architect/moves/${b.id}/deny`, { world: 'wa' })).body.state, 'denied');
  assert.equal((await r.call('POST', `/architect/moves/${a.id}/approve`, { world: 'wa' })).statusCode, 409, 'a move is done once');
  assert.ok(d.notes.some((n) => /Architect/.test(n.data?.text ?? '') && /restless/.test(n.data.text)), 'the GM gets the summary as a note');
  assert.equal((await r.call('GET', '/architect', { world: 'wa', role: 'player' })).statusCode, 403, 'players never see it');
  // Off: one advance, no looks.
  await r.call('PUT', '/architect', { world: 'wa', body: { mode: 'off' } });
  setClock(d, 'wa', 28 * 1440);
  assert.equal((await sync(d, 'wa')).looks, 0);
  assert.equal(asked.length, 2);
});

test("minds: Minerva reads an NPC and records the party swaying them", async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wm');
  await r.call('POST', '/link', { world: 'wm', body: { world: 'vale', seed: 3 } });
  const m = await r.call('GET', '/mind', { world: 'wm', query: { person: 'reeve' } });
  assert.equal(m.statusCode, 200, JSON.stringify(m.body));
  assert.ok(m.body.traits && m.body.toward_party.feeling === 'neutral');
  assert.equal((await r.call('GET', '/mind', { world: 'wm', role: 'player', query: { person: 'reeve' } })).statusCode, 403, "an NPC's mind is the GM's");
  const s = await r.call('POST', '/sway', { world: 'wm', body: { person: 'reeve', approach: 'persuade', roll_total: 19, dc: 12, why: 'promised to fix the bridge' } });
  assert.equal(s.statusCode, 200, JSON.stringify(s.body));
  assert.ok(s.body.delta > 10 && s.body.feeling !== 'hateful');
  assert.equal((await r.call('POST', '/sway', { world: 'wm', body: { person: 'reeve', approach: 'persuade' } })).statusCode, 400, 'a roll is needed');
  assert.equal((await r.call('POST', '/sway', { world: 'wm', role: 'player', body: { person: 'reeve', approach: 'persuade', roll_total: 20, dc: 5 } })).statusCode, 403, 'players cannot sway by hand');
  const b = await r.call('POST', '/sway', { world: 'wm', body: { person: 'reeve', approach: 'bribe', coins: 40 } });
  assert.equal(b.statusCode, 200, 'a bribe needs only coins');
  d.db.prepare('INSERT INTO codemod_plugins (world_id, mod, plugin, enabled) VALUES (?, ?, ?, 0)').run('wm', 'auto-life', 'minds');
  assert.equal((await r.call('GET', '/mind', { world: 'wm', query: { person: 'reeve' } })).statusCode, 409, 'off with its plugin');
});

test('conspiracies: the GM starts a plot by names, the party finds leads, players see only their ledger', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wp');
  assert.equal((await r.call('POST', '/link', { world: 'wp', body: { world: 'vale', seed: 4 } })).statusCode, 200);
  assert.equal((await r.call('POST', '/plots/add', { world: 'wp', role: 'player', body: {} })).statusCode, 403, 'players cannot start plots');
  const add = await r.call('POST', '/plots/add', { world: 'wp', body: { name: 'The Mill Oath', leader: 'Reeve', members: ['captain'], goal: { kind: 'take', target: 'MILLBROOK' }, days: 90, secret: 'for his son' } });
  assert.equal(add.statusCode, 200, JSON.stringify(add.body));
  const plot = add.body.plot;
  assert.equal((await r.call('POST', '/plots/add', { world: 'wp', body: { leader: 'reeve', goal: { kind: 'take', target: 'Atlantis' } } })).statusCode, 400, 'an unknown town is refused');
  const gm = (await r.call('GET', '/plots', { world: 'wp' })).body.plots;
  assert.equal(gm[0].goal.target_id, 'millbrook');
  assert.equal(gm[0].secret, 'for his son');
  const lead = await r.call('POST', '/plots/lead', { world: 'wp', body: { plot, text: 'A sealed letter in the mill', place: 'Millbrook', how: 'document', points_to: 'reeve' } });
  assert.equal(lead.statusCode, 200, JSON.stringify(lead.body));
  assert.equal((await r.call('GET', '/plots', { world: 'wp', role: 'player' })).body.plots.length, 0, 'players see nothing before a lead is found');
  // The party arrives in Millbrook: the GM hears which leads wait there.
  plugin(d, 'wp', 'arrivals', true);
  d.db.prepare("INSERT INTO shop_towns (id, world_id, name) VALUES ('tp', 'wp', 'Millbrook')").run();
  d.db.prepare("INSERT OR REPLACE INTO shop_here (world_id, town_id) VALUES ('wp', 'tp')").run();
  const arr = await mod.__arrived(d, 'wp', { id: 'tp', name: 'Millbrook' });
  assert.ok(arr.leads.some((l) => l.lead === lead.body.lead.id), JSON.stringify(arr.leads));
  assert.ok(d.notes.some((n) => /leads in Millbrook/.test(n.data.text)));
  const here = (await r.call('GET', '/plots/here', { world: 'wp' })).body;
  assert.equal(here.place, 'millbrook');
  const found = await r.call('POST', '/plots/find', { world: 'wp', body: { plot, lead: lead.body.lead.id } });
  assert.equal(found.statusCode, 200, JSON.stringify(found.body));
  assert.ok(found.body.exposure > 0.4);
  const led = (await r.call('GET', '/plots', { world: 'wp', role: 'player' })).body.plots;
  assert.equal(led.length, 1);
  assert.equal(led[0].leads.length, 1);
  assert.ok(!('secret' in led[0]) && !('members' in led[0]) && !('points_to' in led[0].leads[0]), 'players never see who is behind it');
  plugin(d, 'wp', 'plots', false);
  assert.equal((await r.call('GET', '/plots', { world: 'wp', role: 'player' })).statusCode, 409, 'off: players get no ledger');
  assert.equal((await r.call('POST', '/plots/expose', { world: 'wp', body: { plot } })).statusCode, 200, 'the GM still can');
  assert.equal((await r.call('POST', '/plots/nope', { world: 'wp' })).statusCode, 404);
  const t = mod.mcpTools.find((x) => x.name === 'auto_life_plots');
  assert.ok(t.write && t.gmOnly);
  assert.deepEqual(t.call({ op: 'add', leader: 'reeve', kind: 'kill', target: 'king' }).body.goal, { kind: 'kill', target: 'king' });
});

test('causes: the GM sets a cause by names and lights it; players are kept out', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wc');
  assert.equal((await r.call('POST', '/link', { world: 'wc', body: { world: 'vale', seed: 4 } })).statusCode, 200);
  assert.equal((await r.call('GET', '/causes', { world: 'wc', role: 'player' })).statusCode, 403);
  const add = await r.call('POST', '/causes/add', { world: 'wc', body: { want: 'defend', against: 'Goblins', fed_by: { raid: 3 }, draws: { roles: ['merchant'] } } });
  assert.equal(add.statusCode, 200, JSON.stringify(add.body));
  const add2 = await r.call('POST', '/causes/add', { world: 'wc', body: { want: 'revenge', against: 'Jarl' } });
  assert.equal(add2.statusCode, 200, JSON.stringify(add2.body));
  assert.equal((await r.call('POST', '/causes/spark', { world: 'wc', body: { cause: add.body.cause, place: 'MILLBROOK', heat: 9 } })).statusCode, 200);
  assert.equal((await r.call('POST', '/causes/spark', { world: 'wc', body: { cause: add.body.cause, place: 'Atlantis' } })).statusCode, 400);
  const v = (await r.call('GET', '/causes', { world: 'wc' })).body;
  const c = v.causes.find((x) => x.id === add.body.cause);
  assert.equal(c.against_id, 'goblins');
  assert.equal(c.hot[0].place_id, 'millbrook');
  assert.equal(v.causes.find((x) => x.id === add2.body.cause).against_id, 'jarl');
  plugin(d, 'wc', 'causes', false);
  assert.equal((await r.call('GET', '/causes', { world: 'wc' })).statusCode, 409, 'off with its plugin');
});

test('feel sliders: the GM moves one; players are kept out', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wf');
  assert.equal((await r.call('POST', '/link', { world: 'wf', body: { world: 'vale', seed: 4 } })).statusCode, 200);
  assert.equal((await r.call('GET', '/macros', { world: 'wf', role: 'player' })).statusCode, 403);
  const v = (await r.call('GET', '/macros', { world: 'wf' })).body.sliders;
  assert.ok(v.some((x) => x.id === 'war' && x.value === 1), JSON.stringify(v));
  const set = await r.call('PUT', '/macros', { world: 'wf', body: { values: { war: 1.5 } } });
  assert.equal(set.statusCode, 200, JSON.stringify(set.body));
  assert.equal(set.body.sliders.find((x) => x.id === 'war').value, 1.5);
  assert.equal((await r.call('PUT', '/macros', { world: 'wf', body: {} })).statusCode, 400);
  assert.ok(d.notes.some((n) => /feel: war 1.5/.test(n.data.text)));
  assert.deepEqual(mod.mcpTools.find((t) => t.name === 'auto_life_feel').call({ op: 'set', values: { war: 2 } }), { method: 'PUT', path: '/codemods/auto-life/macros', body: { values: { war: 2 } } });
});

test('the world at a glance: sides, the chronicle and stories, GM only', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'wr');
  assert.equal((await r.call('POST', '/link', { world: 'wr', body: { world: 'vale', seed: 4 } })).statusCode, 200);
  await r.call('POST', '/advance', { world: 'wr', body: { days: 20 } });
  assert.equal((await r.call('GET', '/realms', { world: 'wr', role: 'player' })).statusCode, 403);
  const v = (await r.call('GET', '/realms', { world: 'wr' })).body;
  assert.ok(v.sides.some((s) => s.id === 'crown' && s.towns.length > 0), JSON.stringify(v.sides.slice(0, 2)));
  assert.ok(Array.isArray(v.chronicle) && Array.isArray(v.stories));
});

test('5e table tools: stat blocks, encounters, travel, shops, downtime, standing, dungeons, recap (GM only)', async () => {
  const d = deps();
  const r = mod.worldRoutes(d);
  ruleOnFor(d, 'w5');
  assert.equal((await r.call('POST', '/link', { world: 'w5', body: { world: 'continent', seed: 7 } })).statusCode, 200);
  await r.call('POST', '/advance', { world: 'w5', body: { days: 60 } });
  const call = (m, p, o = {}) => r.call(m, p, { world: 'w5', ...o });
  assert.equal((await call('GET', '/5e/encounters', { role: 'player', query: { region: '' } })).statusCode, 403, 'players are kept out');
  plugin(d, 'w5', 'srd5e', false);
  assert.equal((await call('GET', '/5e/settings')).statusCode, 409, 'off when the part is off');
  plugin(d, 'w5', 'srd5e', true);
  assert.equal((await call('POST', '/5e/settings', { body: { party: [3, 3, 4, 4] } })).body.settings.party.length, 4);
  assert.equal((await call('POST', '/5e/settings', { body: { party: [30] } })).statusCode, 400);
  assert.equal((await call('POST', '/5e/settings', { body: { wizardry: 1 } })).statusCode, 400);

  const enc = (await call('GET', '/5e/encounters', { query: { region: '*' } })).body;
  assert.ok(enc.rows.length > 0, 'the continent has someone out there');
  assert.equal(enc.rows.at(-1).d100[1], 100);
  const gob = enc.rows.find((x) => x.side === 'Goblins' || /goblin/i.test(x.side));
  if (gob) assert.equal(gob.stat.stat_block, 'Goblin', 'goblins are the SRD goblin by name');
  const rolled = (await call('GET', '/5e/encounters', { query: { region: '*', roll: '1' } })).body;
  const near = (await call('GET', '/5e/encounters', { query: { place: enc.rows[0].where || '', days: '0.1' } }));
  assert.ok(near.statusCode === 200 || near.statusCode === 400, 'around a place with a small reach answers');
  assert.ok(rolled.roll >= 1 && rolled.roll <= 100 && rolled.result);

  const unknown = enc.rows.find((x) => x.hostile && !x.stat);
  if (unknown) {
    const side = (await call('GET', '/5e/encounters', { query: { region: '' } })).body.rows.find((x) => x.what === unknown.what);
    assert.equal(side.fight.difficulty, 'no stat block: the GM links one');
  }
  assert.equal((await call('POST', '/5e/links', { body: { key: 'side:barrow_dead', monster: 'Zombie' } })).body.compendium, 'monster-zombie');
  assert.equal((await call('POST', '/5e/links', { body: { key: 'side:x', monster: 'Not A Monster' } })).statusCode, 400);
  assert.equal((await call('POST', '/5e/links', { body: { key: 'bad key', monster: 'Zombie' } })).statusCode, 400);
  assert.ok((await call('GET', '/5e/links')).body.links.some((l) => l.key === 'side:barrow_dead' && l.stat_block === 'Zombie'));

  const places = (await call('GET', '/places')).body.places;
  const towns = places.filter((p) => p.market);
  const a = towns[0];
  let tr = null;
  for (const b of towns.slice(1)) { tr = await call('GET', '/5e/travel', { query: { from: a.name ?? a.id, to: b.id, pace: 'fast' } }); if (tr.statusCode === 200) break; }
  assert.equal(tr.statusCode, 200, JSON.stringify(tr.body));
  assert.equal(tr.body.pace, 'fast');
  assert.ok(tr.body.legs.length >= 1 && tr.body.miles > 0 && tr.body.chance_of_a_hostile_meeting >= 0);
  assert.equal((await call('GET', '/5e/travel', { query: { from: a.id, to: towns[1].id, pace: 'gallop' } })).statusCode, 400);
  assert.ok(tr.body.danger >= 0 && tr.body.danger <= 1 && tr.body.legs.every((l) => Array.isArray(l.hazards) && l.danger >= 0), 'travel: the engine\'s danger, and hazards per leg');
  assert.ok(Array.isArray(tr.body.hazards) && Array.isArray(tr.body.hazards_not_in_srd) && typeof tr.body.season === 'string');

  const rum = (await call('GET', '/5e/rumours', { query: { place: a.id, die: '6' } })).body;
  assert.equal(rum.die, 6);
  assert.ok(rum.rows.length >= 3 && rum.rows.every((x) => typeof x.text === 'string' && x.truth_note), JSON.stringify(rum).slice(0, 400));
  assert.ok((await call('GET', '/5e/rumours', { query: { place: a.id, roll: '1' } })).body.result);
  assert.equal((await call('GET', '/5e/rumours', { query: { place: a.id, die: '7' } })).statusCode, 400);
  assert.equal((await call('GET', '/5e/rumours', { role: 'player', query: { place: a.id } })).statusCode, 403, 'rumours with the truth are GM only');
  const sv = (await call('GET', '/5e/services', { query: { place: a.id } })).body;
  assert.ok(sv.rows.length > 0 && sv.rows.every((x) => x.gp > 0 && x.source), JSON.stringify(sv).slice(0, 300));
  const hire = (await call('GET', '/5e/hire', { query: { place: a.id, skilled: '1', count: '2', days: '3' } })).body;
  assert.ok(hire.total_gp > 0, JSON.stringify(hire));

  const shop = (await call('GET', '/5e/shop', { query: { place: a.id, category: 'Weapon' } })).body;
  assert.ok(shop.items.length > 0 && shop.items.every((i) => i.category === 'Weapon' && i.gp > 0));
  const craft = (await call('GET', '/5e/downtime', { query: { activity: 'crafting', item: 'Longsword', place: a.id } })).body;
  assert.ok(craft.days >= 1 && craft.materials_gp > 0, JSON.stringify(craft));
  assert.equal((await call('GET', '/5e/downtime', { query: { activity: 'juggling', place: a.id } })).statusCode, 400);

  const npcs = (await call('GET', '/5e/npc', { query: { place: a.id } })).body;
  assert.ok(Array.isArray(npcs.npcs));
  const lords = (await call('GET', '/director')).body.people.filter((p) => p.role === 'lord');
  const one = (await call('GET', '/5e/npc', { query: { agent: lords[0].name } })).body.npc;
  assert.ok(one.compendium.startsWith('monster-') && one.cr >= 0, JSON.stringify(one));

  await call('POST', '/sway', { body: { of: lords[0].id, approach: 'gift', coins: 50 } });
  const st = (await call('GET', '/5e/standing')).body.sides;
  assert.ok(st.length > 0 && st.every((x) => x.standing >= -3 && x.standing <= 3));

  const dl = (await call('GET', '/5e/dungeon')).body.dungeons;
  assert.ok(Array.isArray(dl));
  if (dl.length) assert.ok((await call('GET', '/5e/dungeon', { query: { id: dl[0].id } })).body.band);

  assert.equal((await call('POST', '/5e/fight', { body: { what: 'goblin ambush', monster: 'Goblin', heads: 6 } })).body.xp, 300);
  const rc = (await call('GET', '/5e/recap')).body;
  assert.equal(rc.xp_total, 300);
  assert.equal(rc.xp_each, 75);
  assert.ok(Array.isArray(rc.headlines));
  const closed = (await call('POST', '/5e/recap/close')).body.session_day;
  await call('POST', '/advance', { body: { days: 1 } });
  const rc2 = (await call('GET', '/5e/recap')).body;
  assert.equal(rc2.since_day, closed);
  assert.equal(rc2.xp_total, 0, 'a new session starts with no fights');
  assert.ok((await call('GET', '/5e/credits')).body.credits.some((c) => c.includes('SRD 5.1')));
});
