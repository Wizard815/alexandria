// Atlas import: the Azgaar JSON, Azgaar .map and Watabou readers on small hand-made files, and the GM routes that
// preview and make places, routes, regions and shop places, skip what exists, and refuse players.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all } from '../src/core/db.ts';
import { AtlasError, parseAtlas, sizeOf, terrainOfBiome } from '../src/features/atlas/parse.ts';

// A 1000 x 500 pixel map, 2 miles to a pixel. Cell ids: 10 Brindle, 20 Oskar, 15 and 16 along a trail, 30 Saltgate.
const BIOMES = { i: [0, 1, 2, 3, 4, 5], name: ['Marine', 'Hot desert', 'Grassland', 'Temperate deciduous forest', 'Taiga', 'Wetland'] };
const cells = Array.from({ length: 40 }, (_, i) => ({ i, h: 30, biome: 2 }));
cells[15] = { i: 15, h: 30, biome: 3 }; cells[16] = { i: 16, h: 75, biome: 4 };
const azgaar = () => ({
  info: { version: '1.99', mapName: 'Saltmarsh Reach', width: 1000, height: 500 },
  settings: { distanceUnit: 'mi', distanceScale: '2', populationRate: 1000, urbanization: 1 },
  biomesData: BIOMES,
  pack: {
    cells,
    burgs: [
      {},
      { i: 1, name: 'Brindle', cell: 10, x: 100, y: 100, state: 1, culture: 1, capital: 1, port: 0, population: 12.5, type: 'Generic', plaza: 1, walls: 1 },
      { i: 2, name: 'Oskar', cell: 20, x: 300, y: 100, state: 1, culture: 1, capital: 0, port: 1, population: 0.12, type: 'Naval', plaza: 0 },
      { i: 3, name: 'Saltgate', cell: 30, x: 600, y: 400, state: 2, culture: 2, capital: 1, port: 0, population: 3, type: 'Highland', plaza: 1 },
      { i: 4, name: 'Ghost Town', cell: 31, x: 10, y: 10, state: 1, removed: true, population: 5 },
    ],
    routes: [
      { i: 0, group: 'roads', points: [[100, 100, 10], [200, 100, 12], [300, 100, 20]] },
      { i: 1, group: 'trails', points: [[300, 100, 20], [300, 200, 15], [300, 300, 16], [600, 400, 30]] },
      { i: 2, group: 'searoutes', points: [[100, 100, 10], [100, 300, 0]] },
      { i: 3, group: 'roads', points: [[5, 5, 0]] },
    ],
    states: [{ i: 0, name: 'Neutrals' }, { i: 1, name: 'Marsh', fullName: 'Kingdom of Marsh', formName: 'Kingdom', capital: 1 }, { i: 2, name: 'Gate', fullName: 'Gate League', formName: 'League', capital: 3 }, { i: 3, name: 'Lost', removed: true }],
    provinces: [{ i: 0 }, { i: 1, name: 'Reach', fullName: 'Reach Province', state: 1, formName: 'Province' }],
  },
});
const withProvince = () => { const a = azgaar(); (a.pack.cells[10] as any).province = 1; return a; };

test('Atlas_parser: azgaar places, population, size, region and biome', () => {
  const a = parseAtlas(withProvince(), { unit: 'miles' });
  assert.equal(a.source, 'azgaar');
  assert.equal(a.name, 'Saltmarsh Reach');
  assert.deepEqual(a.places.map((p) => p.name), ['Brindle', 'Oskar', 'Saltgate']); // the removed burg and the empty slot are gone
  const [b, o, s] = a.places;
  assert.equal(b.population, 12500); assert.equal(b.size, 'city'); assert.equal(b.market, true); assert.equal(b.capital, true);
  assert.equal(b.region, 'Kingdom of Marsh'); assert.equal(b.province, 'Reach Province'); assert.equal(b.biome, 'Grassland');
  assert.equal(o.population, 120); assert.equal(o.size, 'hamlet'); assert.equal(o.port, true);
  assert.equal(s.region, 'Gate League');
  assert.equal(b.x, 10); assert.equal(b.y, 20); // percent of 1000 x 500
  assert.equal(a.aspect, 2);
  assert.match(b.note, /population about 12,500/);
});

test('Atlas_parser: routes get distances in the world unit and terrain from biome and height', () => {
  const mi = parseAtlas(azgaar(), { unit: 'miles' });
  const road = mi.routes.find((r) => r.group === 'roads')!;
  assert.equal(road.name, 'Road: Brindle to Oskar');
  assert.deepEqual(road.legs.map((l) => [l.terrain, l.dist]), [['road', 200], ['road', 200]]);
  assert.equal(road.dist, 400);
  const trail = mi.routes.find((r) => r.group === 'trails')!;
  assert.equal(trail.name, 'Trail: Oskar to Saltgate');
  // first leg crosses cell 15 (forest), the second cell 16 (height 75, mountains); the last has no special cell, so a plain trail
  assert.deepEqual(trail.legs.map((l) => l.terrain), ['forest', 'mountains', 'trail']);
  assert.equal(mi.routes.find((r) => r.group === 'searoutes')!.legs[0].terrain, 'sea');
  assert.equal(mi.routes.length, 3); // the one-point route is left out
  assert.ok(mi.warnings.some((w) => /fewer than two points/.test(w)));
  const km = parseAtlas(azgaar(), { unit: 'km' });
  assert.equal(km.routes[0].dist, Math.round(400 * 1.609344 * 100) / 100);
});

test('Atlas_parser: states and provinces become regions with their towns counted', () => {
  const a = parseAtlas(withProvince());
  assert.deepEqual(a.regions.map((r) => [r.kind, r.name, r.places]), [['state', 'Kingdom of Marsh', 2], ['state', 'Gate League', 1], ['province', 'Reach Province', 1]]);
  assert.equal(a.regions[0].capital, 'Brindle');
  assert.equal(a.regions[2].parent, 'Kingdom of Marsh');
});

test('Atlas_parser: a long route is thinned but keeps its length; units convert; odd files are refused', () => {
  const a = azgaar();
  a.pack.routes = [{ i: 0, group: 'roads', points: Array.from({ length: 401 }, (_, k) => [k, 50, 0]) } as any];
  const r = parseAtlas(a).routes[0];
  assert.ok(r.points.length <= 100);
  assert.equal(r.dist, 800); // 400 px at 2 mi
  const leagues = azgaar(); leagues.settings.distanceUnit = 'lg'; leagues.settings.distanceScale = '1';
  assert.equal(parseAtlas(leagues).routes.find((x) => x.group === 'roads')!.dist, 3 * 200); // 200 px, 3 miles a league
  const noScale = azgaar(); delete (noScale.settings as any).distanceScale;
  const ns = parseAtlas(noScale);
  assert.equal(ns.routes[0].dist, null); assert.ok(ns.warnings.some((w) => /distance scale/.test(w)));
  assert.throws(() => parseAtlas('hello'), AtlasError);
  assert.throws(() => parseAtlas('{"a":'), AtlasError);
  assert.throws(() => parseAtlas({ type: 'Topology' }), /pack/);
  assert.equal(sizeOf(50), 'hamlet'); assert.equal(sizeOf(100000), 'metropolis'); assert.equal(terrainOfBiome('Tropical rainforest'), 'forest');
});

test('Atlas_parser: an Azgaar .map file is read by the shape of its lines', () => {
  const j = azgaar();
  const map = ['1.99.00|2026-01-01|seed|1000|500|123', 'mi|2|sq mi|ft|2|c|100|label|0.2|#fff|1|1|1000|1|x', '#fff', 'biomes', 'notes', '<svg/>',
    JSON.stringify(j.pack.burgs), JSON.stringify(j.pack.routes), JSON.stringify(j.pack.states.map((s: any) => ({ ...s, diplomacy: [] }))), '[1,2,3]'].join('\r\n');
  const a = parseAtlas(map, { fileName: 'Saltmarsh.map' });
  assert.equal(a.source, 'azgaar-map'); assert.equal(a.name, 'Saltmarsh');
  assert.equal(a.places.length, 3); assert.equal(a.routes.length, 3);
  assert.equal(a.routes.find((r) => r.group === 'roads')!.dist, 400);
  assert.equal(a.routes.find((r) => r.group === 'trails')!.legs[0].terrain, 'trail'); // no biomes in a .map
  assert.deepEqual(a.regions.map((r) => r.name), ['Kingdom of Marsh', 'Gate League']);
  assert.ok(a.warnings.some((w) => /biome/.test(w)));
});

const watabou = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', id: 'values', name: 'Mudford', population: 640, seed: 1 },
    { type: 'GeometryCollection', id: 'buildings', geometries: [{}, {}, {}] },
    { type: 'GeometryCollection', id: 'squares', geometries: [{}] },
    { type: 'Feature', id: 'walls' },
    { type: 'GeometryCollection', id: 'gates', geometries: [{}, {}] },
  ],
};
test('Atlas_parser: a Watabou settlement is one place with a market', () => {
  const a = parseAtlas(watabou);
  assert.equal(a.source, 'watabou');
  assert.equal(a.places.length, 1);
  const p = a.places[0];
  assert.equal(p.name, 'Mudford'); assert.equal(p.size, 'village'); assert.equal(p.market, true); assert.equal(p.walls, true);
  assert.match(p.note, /walled, 2 gates/);
  assert.equal(parseAtlas({ type: 'FeatureCollection', features: [] }, { fileName: 'Dunmere_city.json' }).places[0].name, 'Dunmere city');
});

// ---- the routes ----

let base = ''; let server: any; let tmp = ''; let deps: any; let W = '';
const T: Record<string, string> = {};
async function call(method: string, url: string, token?: string, body?: unknown, type = 'application/json') {
  const raw = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const r = await fetch(base + url, { method, headers: { 'Content-Type': type, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: raw });
  const t = await r.text(); let json: any = t; try { json = JSON.parse(t); } catch { /* text */ }
  return { status: r.status, body: json };
}
const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); assert.ok(r.status < 300, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const w = (p: string) => `/api/worlds/${W}${p}`;
const file = (j: unknown) => JSON.stringify(j);

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-atlas-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Saltmarsh', gmAccountId: gm })).id;
  const inv = await ok('POST', w('/invites'), T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Brindle' })).token;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('Atlas_routes: the house rule must be on, and only the GM may use it', async () => {
  const off = await call('POST', w('/atlas/preview'), T.gm, file(withProvince()), 'text/plain');
  assert.equal(off.status, 409);
  assert.ok((await call('GET', w('/atlas'), T.gm)).body.on === false);
  await ok('PUT', w('/mods/atlas-import/enabled'), T.gm, { on: true });
  assert.ok((await call('GET', w('/atlas'), T.gm)).body.on === true);
  for (const p of ['/atlas/preview', '/atlas/import']) assert.ok([401, 403, 404].includes((await call('POST', w(p), T.jess, file(azgaar()), 'text/plain')).status));
  assert.ok([401, 403, 404].includes((await call('GET', w('/atlas'), T.jess)).status));
});

test('Atlas_routes: preview says what would be made and changes nothing', async () => {
  const p = await ok('POST', w('/atlas/preview'), T.gm, file(withProvince()), 'text/plain');
  assert.equal(p.map, 'Saltmarsh Reach');
  assert.deepEqual(p.places.new.map((x: any) => x.name), ['Brindle', 'Oskar', 'Saltgate']);
  assert.equal(p.routes.new.length, 3);
  assert.deepEqual(p.shops.new, ['Brindle', 'Saltgate']);
  assert.equal(p.regions.new.length, 3);
  assert.equal(all(deps.db, 'SELECT id FROM travel_pois WHERE world_id = ?', W).length, 0);
  assert.equal(all(deps.db, 'SELECT id FROM travel_routes WHERE world_id = ?', W).length, 0);
  assert.equal((await call('POST', w('/atlas/preview'), T.gm, 'not a map', 'text/plain')).status, 400);
  assert.equal((await call('POST', w('/atlas/preview'), T.gm, { nothing: 1 })).status, 400);
});

test('Atlas_routes: import makes places, routes, regions and shop places; a second import adds nothing', async () => {
  const r = await ok('POST', w('/atlas/import?filename=reach.json'), T.gm, file(withProvince()), 'text/plain');
  assert.deepEqual(r.made, { places: 3, routes: 3, regions: 3, shops: 2 });
  const pois = all<any>(deps.db, 'SELECT * FROM travel_pois WHERE world_id = ? ORDER BY name', W);
  assert.deepEqual(pois.map((p) => p.name), ['Brindle', 'Oskar', 'Saltgate']);
  assert.ok(pois.every((p) => p.kind === 'settlement' && p.hidden === 1 && p.map_id === 'world'));
  assert.equal(pois[0].place, 'city');
  const routes = all<any>(deps.db, 'SELECT * FROM travel_routes WHERE world_id = ? ORDER BY name', W);
  assert.equal(routes.length, 3);
  assert.ok(routes.every((x) => x.visibility === 'gm' && x.status === 'proposed' && x.aspect === 2));
  const trail = routes.find((x) => x.name === 'Trail: Oskar to Saltgate');
  assert.deepEqual(JSON.parse(trail.legs).map((l: any) => l.terrain), ['forest', 'mountains', 'trail']);
  assert.equal(all(deps.db, 'SELECT id FROM shop_towns WHERE world_id = ?', W).length, 2);

  // The Travel overview reads the routes with their distance from the legs, no map scale needed.
  const ov = await ok('GET', w('/travel'), T.gm);
  const road = ov.routes.find((x: any) => x.name === 'Road: Brindle to Oskar');
  assert.equal(road.dist, 400); assert.ok(road.days > 0);
  // Players see neither the hidden places nor the GM-only drafts.
  const pv = await ok('GET', w('/travel'), T.jess);
  assert.equal(pv.pois.length, 0); assert.equal(pv.routes.length, 0);

  const again = await ok('POST', w('/atlas/import'), T.gm, file(withProvince()), 'text/plain');
  assert.deepEqual(again.made, { places: 0, routes: 0, regions: 0, shops: 0 });
  assert.equal(again.places.skipped.length, 3);
  assert.equal(all(deps.db, 'SELECT id FROM travel_pois WHERE world_id = ?', W).length, 3);
  assert.equal(all(deps.db, 'SELECT id FROM shop_towns WHERE world_id = ?', W).length, 2);

  const status = await ok('GET', w('/atlas'), T.gm);
  assert.equal(status.imports.length, 1); assert.equal(status.regions.length, 3);
});

test('Atlas_routes: options pick what is made; a JSON body works; Watabou lands in the middle', async () => {
  const x = await ok('POST', w('/atlas/import'), T.gm, { data: watabou, options: { mapId: 'mudford', reveal: true } });
  assert.deepEqual(x.made, { places: 1, routes: 0, regions: 0, shops: 1 }); // Mudford has a market square; the shop town is new too
  const p = all<any>(deps.db, "SELECT * FROM travel_pois WHERE world_id = ? AND name = 'Mudford'", W)[0];
  assert.equal(p.map_id, 'mudford'); assert.equal(p.hidden, 0); assert.equal(p.x, 50);
  const small = azgaar(); small.pack.burgs.push({ i: 5, name: 'Reedham', cell: 33, x: 700, y: 50, state: 1, population: 0.4, plaza: 1 } as any);
  const y = await ok('POST', w('/atlas/import?routes=0&regions=0&shops=0&minPopulation=1000&mapId=world'), T.gm, file(small), 'text/plain');
  assert.deepEqual(y.made, { places: 0, routes: 0, regions: 0, shops: 0 }); // Reedham (400) is under the cut, the others exist
  const z = await ok('POST', w('/atlas/import?routes=0&regions=0&shops=0&mapId=other'), T.gm, file(small), 'text/plain');
  assert.equal(z.made.places, 4); assert.equal(z.made.routes, 0);
  assert.equal((await call('POST', w('/atlas/import?mapId=bad%20id'), T.gm, file(small), 'text/plain')).status, 400);
});
