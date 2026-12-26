// Weather from the Auto-Life living world: the source switch, the sidecar's weather turned into ladder steps, regions
// matched by name, a sidecar that fails falls back to the dice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { CLIMATES } from '../src/features/weather/climates.ts';
import { skyLabel } from '../src/features/weather/autolife.ts';
import { getClock } from '../src/features/clock/api.ts';

let base = '';
let server: any;
let db: any;
let tmp = '';
const T: Record<string, string> = {};
let W = '';
const A = (p = '') => `/api/worlds/${W}/weather${p}`;
// The fake sidecar: what it says today, and whether it is up.
let sim: any = { on: true, regions: { north: { temp: -6, rain: 4, fall: 8, snow: 30, storm: true }, south_coast: { temp: 24, rain: 0, snow: 0, storm: false } } };
let up = true;
const seen: string[] = [];
const fakeFetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (u.startsWith('http://sim.test')) {
    seen.push(u);
    if (!up) throw new Error('connect ECONNREFUSED');
    if (u.includes('/weather')) return new Response(JSON.stringify(sim), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404 });
  }
  return fetch(url, init);
}) as typeof fetch;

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
const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
// The mod's clockPassed sync: the living world reaches the clock a little after the clock moves.
const syncSim = (lagMs: number) => setTimeout(() => {
  db.prepare('UPDATE auto_life_worlds SET synced_minutes = ? WHERE world_id = ?').run(getClock(db, W).minutes, W);
}, lagMs);

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-weather-al-'));
  const made = createApp({ noScheduler: true, fetch: fakeFetch, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_AUTO_LIFE_URL: 'http://sim.test', ALX_AUTO_LIFE_TOKEN: 'test-token', ALX_WEATHER_SIM_WAIT_MS: '600' } });
  db = made.deps.db;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gmId = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Frostmere', gmAccountId: gmId })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).token;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('Weather_SkyLabel: the sim\'s weather picks the closest step of each ladder', () => {
  const t = CLIMATES.temperate.tracks;
  assert.equal(skyLabel({ temp: -5, rain: 3, fall: 8, snow: 20, storm: true }, t.winter), 'Blizzard');
  assert.equal(skyLabel({ temp: -5, rain: 3, fall: 8, snow: 20, storm: false }, t.winter), 'Heavy snow');
  assert.equal(skyLabel({ temp: 18, rain: 0, snow: 0, storm: true }, t.summer), 'Thunderstorm');
  assert.equal(skyLabel({ temp: 15, rain: 7, snow: 0, storm: false }, t.spring), 'Steady rain');
  assert.equal(skyLabel({ temp: 31, rain: 0, snow: 0, storm: false }, t.summer), 'Clear and hot');
  assert.equal(skyLabel({ temp: 38, rain: 0, snow: 0, storm: false }, CLIMATES.arid.tracks.summer), 'Scorching');
  // A spring ladder has no snow: the nearest wet step, never fog.
  assert.equal(skyLabel({ temp: -1, rain: 7, fall: 6.9, snow: 10, storm: false }, t.spring), 'Steady rain');
  assert.equal(skyLabel({ temp: -1, rain: 1, fall: 1, snow: 2, storm: false }, t.spring), 'Drizzle');
  assert.equal(skyLabel({ temp: 30, rain: 0, snow: 0, storm: true }, CLIMATES.arid.tracks.summer), 'Sandstorm');
  // Every answer is on the ladder it was asked about.
  for (const c of Object.values(CLIMATES)) for (const l of Object.values(c.tracks)) for (const x of [{ temp: 20, rain: 30, snow: 0, storm: false }, { temp: -10, rain: 0, snow: 0, storm: false }, { temp: 10, rain: 0, snow: 0, storm: true }]) {
    const got = skyLabel(x, l);
    assert.ok(got && l.some((s) => s.label === got), `${got} on ${l.map((s) => s.label)}`);
  }
});

test('Weather_FromAutoLife: a linked world follows the sim each new day; unknown regions and a dead sidecar keep the dice', async () => {
  const first = await ok('GET', A(), T.gm);
  assert.equal(first.source, 'dice');
  assert.equal(first.autoLife.linked, false);
  assert.equal((await call('PUT', A('/source'), T.gm, { source: 'auto-life' })).status, 409, 'not linked yet');
  assert.equal((await call('PUT', A('/source'), T.jess, { source: 'dice' })).status, 403);
  assert.equal((await call('PUT', A('/source'), T.gm, { source: 'moon' })).status, 400);
  // The Auto-Life mod's link (its own table).
  db.exec('CREATE TABLE IF NOT EXISTS auto_life_worlds (world_id TEXT PRIMARY KEY, life_id TEXT NOT NULL, synced_minutes INTEGER NOT NULL, linked_at TEXT NOT NULL, last_error TEXT)');
  db.prepare('INSERT INTO auto_life_worlds VALUES (?, ?, 0, ?, NULL)').run(W, 'life-1', new Date().toISOString());
  const north = await ok('POST', A('/regions'), T.gm, { name: 'North', climate: 'cold' });
  await ok('POST', A('/regions'), T.gm, { name: 'Middle Reach', climate: 'temperate' });
  await ok('PUT', A('/source'), T.gm, { source: 'auto-life' });
  await wait();
  assert.ok(seen.some((u) => u.includes('/w/life-1/weather')), 'switching asks the living world for today at once');
  seen.length = 0;
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 24 * 60 });
  syncSim(200);
  await ok('GET', A(), T.gm);
  await wait(60);
  assert.ok(!seen.some((u) => u.includes('/w/life-1/weather')), 'waits for the living world to reach today');
  await wait(350);
  assert.ok(seen.some((u) => u.includes('/w/life-1/weather')), 'asked the sidecar');
  assert.equal((await ok('GET', A(), T.gm)).autoLife.error, null);
  const now = await ok('GET', A(), T.gm);
  const n = now.regions.find((r: any) => r.id === north.id);
  const want = skyLabel(sim.regions.north, n.ladder.map((x: any) => ({ label: x.label })) as any);
  assert.equal(n.today.label, want, 'North follows the sim');
  const days = await ok('GET', A(`/regions/${north.id}/days`), T.gm);
  assert.equal(days[0].how, 'Auto-Life');
  const mid = now.regions.find((r: any) => r.name === 'Middle Reach');
  assert.match((await ok('GET', A(`/regions/${mid.id}/days`), T.gm))[0].how, /2d6/, 'a region the sim does not know rolls dice');
  // The sim changes its mind; Ask again redoes today.
  sim = { on: true, regions: { north: { temp: -2, rain: 0, snow: 10, storm: false } } };
  const again = await ok('POST', A('/source/pull'), T.gm);
  assert.equal(again.ok, true);
  assert.equal(again.regions.find((r: any) => r.id === north.id).today.label, skyLabel(sim.regions.north, n.ladder as any));
  // The living world does not catch up in time: its weather is used anyway, and the GM is told it is late.
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 24 * 60 });
  await ok('GET', A(), T.gm);
  await wait(900);
  const late = await ok('GET', A(), T.gm);
  assert.match(late.autoLife.error, /not reached today/);
  assert.equal((await ok('GET', A(`/regions/${north.id}/days`), T.gm))[0].how, 'Auto-Life');
  syncSim(0);
  await wait(20);
  // A dead sidecar: the next day falls back to the dice and the GM sees why.
  up = false;
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 24 * 60 });
  syncSim(0);
  await wait(20);
  await ok('GET', A(), T.gm);
  await wait();
  const dead = await ok('GET', A(), T.gm);
  assert.match(dead.autoLife.error, /not reachable|ECONNREFUSED|sidecar/i);
  assert.match((await ok('GET', A(`/regions/${north.id}/days`), T.gm))[0].how, /2d6/);
  assert.equal((await ok('GET', A(), T.jess)).source, undefined, 'players do not see the source');
  await ok('PUT', A('/source'), T.gm, { source: 'dice' });
});
