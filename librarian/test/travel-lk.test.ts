// The party's pin on a LegendKeeper map: linked once, moved by Alexandria (PATCH pos), and read back when someone drags
// it in LegendKeeper. LegendKeeper is a fake here that speaks the v3 features API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { run } from '../src/core/db.ts';
import { fromLatLng, toLatLng } from '../src/features/travel/lk.ts';

const LK = 'https://www.legendkeeper.com/api/v3/projects/proj1';
let base = '', tmp = '', W = '', gm = '', player = '';
let server: any, made: any;
const calls: { method: string; url: string; body: any }[] = [];
// The map image spans lat 0..90, lng 0..160 (Leaflet simple CRS).
const pin = { id: 'pin_party', type: 'pin', name: 'The party', pos: [45, 80] as [number, number] };
const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const fake = (async (input: any, init?: any) => {
  const url = String(input);
  const method = String(init?.method ?? 'GET');
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method, url, body });
  if (url === `${LK}/resources/res_map/docs`) return json(200, { data: [{ id: 'doc_main', name: 'Main', type: 'page' }, { id: 'doc_map', name: 'Map', type: 'map' }], hasMore: false });
  if (url === `${LK}/resources/res_map/docs/doc_map`) return json(200, { id: 'doc_map', type: 'map', mapImage: { url: 'https://x/map.png', width: 1600, height: 900, bounds: [[0, 0], [90, 160]] } });
  if (url === `${LK}/resources/res_map/docs/doc_map/features` && method === 'POST') { pin.pos = body.pos; return json(201, { ...pin, ...body, id: 'pin_party' }); }
  if (url === `${LK}/resources/res_map/docs/doc_map/features/pin_party`) {
    if (method === 'PATCH') pin.pos = body.pos;
    return json(200, pin);
  }
  return json(404, { code: 'NOT_FOUND' });
}) as typeof fetch;

async function call(method: string, url: string, token: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  return { status: r.status, body: j };
}
const ok = async (method: string, url: string, token: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-travel-lk-'));
  made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fake, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const admin = (await call('POST', '/api/setup', '', { username: 'wizard', password: 'correct horse battery' })).body.token;
  const gmId = (await ok('POST', '/api/admin/accounts', admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  gm = (await call('POST', '/api/auth/login', '', { username: 'gamemaster', password: 'gm password 123' })).body.token;
  W = (await ok('POST', '/api/admin/worlds', admin, { name: 'Pinholm', gmAccountId: gmId })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, gm, { role: 'player' });
  player = (await call('POST', '/api/join', '', { code: inv.code, username: 'ana', password: 'player pass 123', characterName: 'Ana' })).body.token;
  const db = made.deps.db;
  run(db, 'INSERT INTO sources (id, world_id, kind, name, config, default_visibility) VALUES (?, ?, ?, ?, ?, ?)', 'src_lk', W, 'legendkeeper-api', 'My LK', JSON.stringify({ apiUrl: LK, apiKey: 'lk_key_1234' }), 'gm');
  run(db, "INSERT INTO intake_images (id, world_id, source_id, external_id, mime, size, data, page_external, at, kind) VALUES ('img1', ?, 'src_lk', 'res_map#mapimg', 'image/png', 1, x'00', 'res_map', ?, 'map')", W, new Date().toISOString());
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TravelLk_LatLng: a spot and its LegendKeeper position turn into each other', () => {
  const b: [[number, number], [number, number]] = [[0, 0], [90, 160]];
  assert.deepEqual(toLatLng(b, { x: 25, y: 10 }), [81, 40]);
  assert.deepEqual(fromLatLng(b, [81, 40]), { x: 25, y: 10 });
});

test('TravelLk_PinBothWays: link makes a shield pin at the party, moves push, a drag in LegendKeeper pulls back', async () => {
  const B = `/api/worlds/${W}/travel`;
  await ok('PUT', `${B}/where`, gm, { placeLabel: 'Harbour', mapId: 'world', x: 25, y: 10 });
  assert.equal((await call('POST', `${B}/lk`, player, { mapId: 'world', pic: 'imp:img1' })).status, 403);
  assert.equal((await call('POST', `${B}/lk`, gm, { mapId: 'world', pic: 'world.png' })).status, 400, 'only a source map');
  const link = await ok('POST', `${B}/lk`, gm, { mapId: 'world', pic: 'imp:img1' });
  assert.equal(link.featureId, 'pin_party');
  const made1 = calls.find((c) => c.method === 'POST' && c.url.endsWith('/features'))!;
  assert.equal(made1.body.iconShape, 'shield');
  assert.deepEqual(made1.body.pos, [81, 40], 'the new pin stands where the party is');
  // Moving the party in Alexandria moves the pin.
  await ok('PUT', `${B}/where`, gm, { mapId: 'world', x: 50, y: 50, keepPlace: true, log: false });
  for (let i = 0; i < 20 && pin.pos[1] !== 80; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(pin.pos, [45, 80], 'PATCHed to the middle');
  // Someone drags the pin in LegendKeeper; Pull brings the party marker there and keeps the place name.
  pin.pos = [9, 144];
  const pulled = await ok('POST', `${B}/lk/pull`, gm);
  assert.equal(pulled.applied, true);
  assert.deepEqual({ x: pulled.where.x, y: pulled.where.y }, { x: 90, y: 90 });
  assert.equal(pulled.where.placeLabel, 'Harbour');
  // The pull itself does not echo a PATCH back.
  const patches = calls.filter((c) => c.method === 'PATCH').length;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, patches);
  const again = await ok('POST', `${B}/lk/pull`, gm);
  assert.equal(again.applied, false, 'nothing new');
  assert.equal((await ok('GET', B, gm)).legendKeeper.featureId, 'pin_party');
  assert.equal((await ok('GET', B, player)).legendKeeper, undefined, 'players do not see the link');
  await ok('DELETE', `${B}/lk`, gm);
  assert.equal((await ok('GET', B, gm)).legendKeeper, null);
});
