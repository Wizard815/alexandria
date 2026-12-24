// Weather and Sky: the ladder walk, new days on the world clock, seasons, regions by the party's place, locks,
// nudges, re-rolls, the driver seam and the light cues.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { CLIMATES, seasonOf, stepFor } from '../src/features/weather/climates.ts';
import { setWeatherDriver, weatherNow } from '../src/features/weather/index.ts';

let base = '';
let server: any;
let db: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const A = (p = '') => `/api/worlds/${W}/weather${p}`;

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-weather-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  db = made.deps.db;
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Rainford', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' });
  T.jess = j.token;
  ID.jess = j.account.id;
  const inv2 = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const k = await ok('POST', '/api/join', undefined, { code: inv2.code, username: 'kit', password: 'player pass 456', characterName: 'Kit' });
  T.kit = k.token;
  ID.kit = k.account.id;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });





test('Weather_Ladder: 2d6 steps, seasons from the calendar or the month, every ladder has a mild and a bad end', () => {
  assert.deepEqual([2, 3, 4, 5, 7, 9, 10, 11, 12].map(stepFor), [-2, -1, -1, 0, 0, 0, 1, 1, 2]);
  assert.equal(seasonOf('Midwinter', 6, 12), 'winter', 'the calendar name wins');
  assert.equal(seasonOf(null, 1, 12), 'winter');
  assert.equal(seasonOf(null, 4, 12), 'spring');
  assert.equal(seasonOf(null, 7, 12), 'summer');
  assert.equal(seasonOf(null, 10, 12), 'autumn');
  for (const [k, c] of Object.entries(CLIMATES)) for (const [s, l] of Object.entries(c.tracks)) {
    assert.ok(l.length >= 5, `${k} ${s}`);
    assert.ok(l.some((x) => x.severe) || l.some((x) => x.travel !== 'normal'), `${k} ${s} has something to worry about`);
  }
});

test('Weather_NewDays: the first look starts the clock, a new day rolls once, a week jump rolls at most seven days', async () => {
  const first = await ok('GET', A(), T.jess);
  assert.equal(first.regions.length, 1);
  assert.equal(first.regions[0].name, 'Everywhere');
  assert.equal(first.regions[0].ladder, undefined, 'players do not get the ladder');
  const rid = first.regions[0].id;
  assert.equal((await ok('GET', A(`/regions/${rid}/days`), T.gm)).length, 0);
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 24 * 60 });
  await ok('GET', A(), T.gm);
  assert.equal((await ok('GET', A(`/regions/${rid}/days`), T.gm)).length, 1);
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 30 * 24 * 60 });
  await ok('GET', A(), T.gm);
  assert.equal((await ok('GET', A(`/regions/${rid}/days`), T.gm)).length, 8, 'one, then at most seven more');
  const jessDays = await ok('GET', A(`/regions/${rid}/days`), T.jess);
  assert.equal(jessDays[0].how, undefined, 'players do not see the dice');
});

test('Weather_GmControls: lock holds the weather, nudge and set move it, a re-roll replaces today only', async () => {
  const g = await ok('GET', A(), T.gm);
  const rid = g.regions[0].id;
  const set = await ok('POST', A(`/regions/${rid}/set`), T.gm, { label: g.regions[0].ladder[1].label });
  assert.equal(set.today.label, g.regions[0].ladder[1].label);
  assert.equal((await call('POST', A(`/regions/${rid}/set`), T.gm, { label: 'Raining frogs' })).status, 400);
  const worse = await ok('POST', A(`/regions/${rid}/nudge`), T.gm, { dir: 1 });
  assert.equal(worse.today.label, g.regions[0].ladder[2].label);
  await ok('PATCH', A(`/regions/${rid}`), T.gm, { locked: true });
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 3 * 24 * 60 });
  const held = (await ok('GET', A(), T.gm)).regions[0];
  assert.equal(held.today.label, worse.today.label, 'a locked region keeps its weather');
  const days = (await ok('GET', A(`/regions/${rid}/days`), T.gm)).length;
  await ok('POST', A(`/regions/${rid}/roll`), T.gm, {});
  await ok('POST', A(`/regions/${rid}/roll`), T.gm, {});
  assert.equal((await ok('GET', A(`/regions/${rid}/days`), T.gm)).length, days, 're-rolling twice still leaves one line for today');
  assert.equal((await ok('GET', A(), T.gm)).regions[0].locked, true, 'a re-roll keeps the lock');
  assert.equal((await call('POST', A(`/regions/${rid}/nudge`), T.jess, { dir: 1 })).status, 403);
});

test('Weather_RegionsAndDriver: the party region follows its place, a driver picks the weather, the last region stays', async () => {
  const desert = await ok('POST', A('/regions'), T.gm, { name: 'The Dunes', climate: 'arid', places: ['Sandport'] });
  assert.equal(desert.climateLabel, 'Arid (desert, steppe)');
  assert.equal((await call('POST', A('/regions'), T.gm, { name: 'the dunes' })).status, 409);
  assert.equal((await call('POST', A('/regions'), T.gm, { name: 'Moon', climate: 'lunar' })).status, 400);
  db.prepare("INSERT INTO travel_state (world_id, place_label, updated_at) VALUES (?, 'Sandport', ?) ON CONFLICT (world_id) DO UPDATE SET place_label = excluded.place_label").run(W, new Date().toISOString());
  assert.equal((await ok('GET', A(), T.jess)).here, desert.id);
  const severe = CLIMATES.arid.tracks[desert.season as 'spring'].find((s) => s.severe)!.label;
  setWeatherDriver((_db, _w, r) => (r.name === 'The Dunes' ? severe : null));
  try {
    await ok('POST', A(`/regions/${desert.id}/roll`), T.gm, {});
    assert.equal(weatherNow(db, W)!.label, severe);
    assert.equal(weatherNow(db, W)!.region, 'The Dunes');
  } finally { setWeatherDriver(null); }
  const cues = await ok('GET', `/api/worlds/${W}/lights/cues`, T.gm);
  assert.ok(cues.some((c: any) => c.key === 'weather-severe'));
  await ok('DELETE', A(`/regions/${desert.id}`), T.gm);
  const last = (await ok('GET', A(), T.gm)).regions[0].id;
  assert.equal((await call('DELETE', A(`/regions/${last}`), T.gm)).status, 409);
});
