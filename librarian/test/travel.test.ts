// Party travel: where the party is, routes with terrain and distance from the map scale, proposals the party votes
// on, Travel a day (map, clock, log), points of interest found on the way, the players' travel log, and the session
// log reading it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { planOf, pointAt, travelSettings, distToPath } from '../src/features/travel/store.ts';

let base = '';
let server: any;
let tmp = '';
let made: any;
const T: Record<string, string> = {};
let W = '';
const B = () => `/api/worlds/${W}/travel`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-travel-'));
  made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gmId = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Roadholm', gmAccountId: gmId })).id;
  for (const n of ['ana', 'bo', 'cy']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    T[n] = (await ok('POST', '/api/join', undefined, { code: inv.code, username: n, password: 'player pass 123', characterName: n.toUpperCase() })).token;
  }
  // The whole map is 240 miles wide; 10% of the width is 24 miles, a day on the road.
  await ok('PUT', `/api/worlds/${W}/map/scale`, T.gm, { pic: 'imp:atlas', width: 240, unit: 'miles' });
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TravelPlan_TerrainAndUnits: mountains take twice as long, a km scale on a miles world converts', () => {
  const ts = travelSettings({});
  assert.equal(ts.perDay, 24);
  const p = planOf([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], [{ terrain: 'road' }, { terrain: 'mountains' }], 1, 240, ts);
  assert.equal(Math.round(p.dist!), 48);
  assert.equal(Math.round(p.days! * 10) / 10, 3, 'one day of road and two of mountains');
  assert.deepEqual(pointAt([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], p, 2).at, { x: 15, y: 0 }, 'halfway up the mountain leg after two days');
  const km = travelSettings({ travelUnit: 'km', travelPace: 'fast' });
  assert.equal(km.perDay, 50);
  const typed = planOf([{ x: 0, y: 0 }, { x: 50, y: 50 }], [{ terrain: 'river-up', dist: 40 }], 1, null, ts);
  assert.equal(typed.dist, 40, 'a typed distance needs no scale');
  assert.equal(typed.days, 2.5);
  assert.ok(distToPath({ x: 5, y: 2 }, [{ x: 0, y: 0 }, { x: 10, y: 0 }], 1) < 0.021);
});

test('TravelRoute_VoteDayPoiArrive: players vote a route in, the party travels day by day, finds a POI and arrives', async () => {
  // A player proposes; their own proposal is their yes. Majority of three players is two.
  const prop = await ok('POST', `${B()}/routes`, T.ana, { name: 'The pass', mapId: 'world', pic: 'imp:atlas', aspect: 1, toLabel: 'Greystone', points: [{ x: 10, y: 50 }, { x: 20, y: 50 }, { x: 30, y: 50 }], legs: [{ terrain: 'road' }, { terrain: 'mountains' }] });
  assert.equal(prop.status, 'proposed');
  assert.equal(prop.votes.yes, 1);
  assert.equal(prop.votes.needed, 2);
  assert.equal(Math.round(prop.days), 3);
  assert.equal((await call('POST', `${B()}/day`, T.gm, {})).status, 400, 'no route yet');
  // A hidden POI on the mountain leg that holds the party up half a day.
  const poi = await ok('POST', `${B()}/pois`, T.gm, { name: 'Rockslide', x: 25, y: 51, radius: 3, hidden: true, extraDays: 0.5, gmNote: 'Goblins pushed it', place: 'mountains' });
  assert.equal(poi.hidden, true);
  assert.equal((await ok('GET', `${B()}/pois`, T.bo)).length, 0, 'players do not see a hidden POI');
  const voted = await ok('POST', `${B()}/routes/${prop.id}/vote`, T.bo, { yes: true });
  assert.equal(voted.status, 'active', 'two of three said yes');
  let where = await ok('GET', `${B()}/where`, T.cy);
  assert.equal(where.route.toLabel, 'Greystone');
  assert.deepEqual([where.x, where.y], [10, 50]);
  // Day 1: the road leg.
  const clock0 = (await ok('GET', `/api/worlds/${W}/clock`, T.gm)).minutes;
  let day = await ok('POST', `${B()}/day`, T.gm, {});
  assert.equal(Math.round(day.where.x), 20);
  assert.equal(day.near.length, 0);
  assert.equal((await ok('GET', `/api/worlds/${W}/clock`, T.gm)).minutes - clock0, 1440, 'a day on the clock');
  assert.ok((await ok('GET', `${B()}/log`, T.ana)).some((l: any) => /Day 1 on the road to Greystone: about 24\.0 miles along the road/.test(l.text)), 'the log tells the real distance and terrain');
  // Day 2: half the mountain leg, past the rockslide.
  day = await ok('POST', `${B()}/day`, T.gm, {});
  assert.equal(day.near.length, 1);
  assert.equal(day.near[0].name, 'Rockslide');
  assert.equal(day.route.delay, 0.5);
  const playerLog = await ok('GET', `${B()}/log`, T.ana);
  assert.ok(!playerLog.some((l: any) => /Rockslide/.test(l.text)), 'the hidden POI stays out of the players’ log');
  assert.ok((await ok('GET', `${B()}/log`, T.gm)).some((l: any) => /Rockslide/.test(l.text) && l.visibility === 'gm'));
  await ok('POST', `${B()}/pois/${poi.id}/reveal`, T.gm);
  const seen = await ok('GET', `${B()}/pois`, T.ana);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].gmNote, undefined, 'the secret stays with the GM');
  // Day 3 is eaten half by the delay; day 4 arrives.
  day = await ok('POST', `${B()}/day`, T.gm, {});
  assert.equal(day.arrived, false);
  day = await ok('POST', `${B()}/day`, T.gm, {});
  assert.equal(day.arrived, true);
  where = await ok('GET', `${B()}/where`, T.ana);
  assert.equal(where.placeLabel, 'Greystone');
  assert.equal(where.route, null);
  // The assistants' shelves know where the party is.
  const cache = made.deps.db.prepare("SELECT text FROM session_cache WHERE world_id = ? AND account_id = 'gm' AND title = 'Where the party is'").get(W) as any;
  assert.match(cache.text, /Greystone/);
});

test('TravelLog_PlayerReview: a player’s arrival waits for the GM, a plain note does not; the session log reads it', async () => {
  const note = await ok('POST', `${B()}/log`, T.bo, { text: 'Bo bought rope in Greystone.' });
  assert.equal(note.status, 'ok');
  const arr = await ok('POST', `${B()}/log`, T.cy, { kind: 'arrive', text: 'We reached the Mill.', placeLabel: 'Old Mill' });
  assert.equal(arr.status, 'pending');
  assert.equal((await ok('GET', `${B()}/where`, T.gm)).placeLabel, 'Greystone', 'not moved yet');
  assert.equal((await ok('GET', B(), T.gm)).pending.length, 1);
  assert.equal((await call('POST', `${B()}/log/${arr.id}/accept`, T.bo)).status, 403);
  await ok('POST', `${B()}/log/${arr.id}/accept`, T.gm);
  const fixed = await ok('PATCH', `${B()}/log/${note.id}`, T.bo, { text: 'Bo bought rope and a lantern in Greystone.' });
  assert.equal(fixed.text, 'Bo bought rope and a lantern in Greystone.');
  assert.equal((await call('PATCH', `${B()}/log/${note.id}`, T.cy, { text: 'mine now' })).status, 404, 'not your entry');
  await ok('PATCH', `${B()}/log/${arr.id}`, T.gm, { text: 'Reached the Old Mill at dusk.' });
  assert.equal((await ok('GET', `${B()}/where`, T.gm)).placeLabel, 'Old Mill');
  const { gather } = await import('../src/features/sessionlog/api.ts');
  const g = gather(made.deps.db, W, { from: '1970-01-01T00:00:00.000Z', to: new Date(Date.now() + 1000).toISOString(), sessionIds: [] } as any);
  assert.ok(g.travel!.some((t: string) => /Set out .*Greystone/.test(t)));
  assert.ok(g.travel!.some((t: string) => /Old Mill/.test(t)));
  assert.ok(!g.travel!.some((t: string) => /Rockslide \(players do not know/.test(t)), 'GM-only lines stay out');
});

test('TravelRoute_RulesAndRights: GM-only drafts, turning down, rights and settings', async () => {
  const draft = await ok('POST', `${B()}/routes`, T.gm, { visibility: 'gm', points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] });
  assert.ok(!(await ok('GET', B(), T.ana)).routes.some((r: any) => r.id === draft.id), 'a GM draft is not shown to players');
  assert.equal((await call('POST', `${B()}/routes/${draft.id}/approve`, T.ana)).status, 403);
  const p = await ok('POST', `${B()}/routes`, T.ana, { points: [{ x: 1, y: 1 }, { x: 5, y: 5 }], legs: [{ terrain: 'swamp' }] });
  await ok('POST', `${B()}/routes/${p.id}/vote`, T.bo, { yes: false });
  const no = await ok('POST', `${B()}/routes/${p.id}/vote`, T.cy, { yes: false });
  assert.equal(no.status, 'rejected', 'two of three said no');
  assert.equal((await call('POST', `${B()}/routes`, T.ana, { points: [{ x: 1, y: 1 }], legs: [] })).status, 400);
  assert.equal((await call('POST', `${B()}/routes`, T.ana, { points: [{ x: 1, y: 1 }, { x: 2, y: 2 }], legs: [{ terrain: 'lava' }] })).status, 400);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { travelApprove: 'gm', travelPlayersPropose: false });
  assert.equal((await call('POST', `${B()}/routes`, T.ana, { points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] })).status, 403);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { travelPlayersPropose: true, travelTerrain: { swamp: 3 } });
  const slow = await ok('POST', `${B()}/routes`, T.ana, { pic: 'imp:atlas', aspect: 1, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], legs: [{ terrain: 'swamp' }] });
  assert.equal(Math.round(slow.days), 3, 'the GM made swamps three times slower');
  const v = await ok('POST', `${B()}/routes/${slow.id}/vote`, T.bo, { yes: true });
  assert.equal(v.status, 'proposed', 'only the GM approves in this world');
  assert.equal((await call('PATCH', `/api/worlds/${W}/settings`, T.gm, { travelTerrain: { lava: 2 } })).status, 400);
  // Moving the party by hand leaves the route.
  await ok('POST', `${B()}/routes/${slow.id}/approve`, T.gm);
  const moved = await ok('PUT', `${B()}/where`, T.gm, { placeLabel: 'Fenwick', x: 40, y: 40 });
  assert.equal(moved.placeLabel, 'Fenwick');
  assert.equal(moved.route, null);
  assert.equal((await call('PUT', `${B()}/where`, T.ana, { placeLabel: 'Home' })).status, 403);
});

test('TravelPois_Suggest: without a model, Minerva’s POI button still gives drafts along the route', async () => {
  const rt = await ok('POST', `${B()}/routes`, T.gm, { pic: 'imp:atlas', aspect: 1, points: [{ x: 40, y: 40 }, { x: 60, y: 40 }], legs: [{ terrain: 'forest' }], activate: true });
  assert.equal(rt.status, 'active');
  const s = await ok('POST', `${B()}/pois/suggest`, T.gm, { count: 3 });
  assert.equal(s.usedModel, false);
  assert.equal(s.drafts.length, 3);
  assert.ok(s.drafts.every((p: any) => p.x >= 38 && p.x <= 62));
  // The danger comes with a save for one player, the mystery with a check the GM runs.
  const web = s.drafts.find((p: any) => p.kind === 'danger');
  assert.equal(web.trigger.what, 'check');
  assert.equal(web.trigger.who, 'one');
  assert.match(web.triggerText, /save DC 12 for one player/);
  assert.equal(s.drafts.find((p: any) => p.kind === 'mystery').trigger.mode, 'ask');
  const saved = await ok('POST', `${B()}/pois`, T.gm, { pois: s.drafts });
  assert.equal(saved.length, 3);
  assert.equal(saved.find((p: any) => p.kind === 'danger').trigger.check.kind, 'save', 'kept drafts keep their trigger');
  assert.equal(saved[0].madeBy, 'agent');
  const around = await ok('GET', `${B()}/around`, T.gm);
  assert.equal(around.where.terrain, 'forest');
  assert.ok(around.places.some((p: any) => p.id === 'woods'));
  assert.equal((await call('POST', `${B()}/pois/suggest`, T.ana, {})).status, 403);
});

test('TravelShops_Arrive: arriving in a town opens it for shops, leaving on a route leaves it', async (t) => {
  const shop: any = await import('../src/features/shop/index.ts');
  if (typeof shop.arriveAt !== 'function') { t.skip('the shops "where the party is" part is not in this build'); return; }
  await ok('POST', `/api/worlds/${W}/shop/towns`, T.gm, { name: 'Brindle' });
  await ok('PUT', `${B()}/where`, T.gm, { placeLabel: 'Brindle', x: 70, y: 70 });
  assert.equal((await ok('GET', `/api/worlds/${W}/shop/here`, T.gm)).here?.name, 'Brindle', 'the party is in Brindle for the shops');
  await ok('POST', `${B()}/routes`, T.gm, { points: [{ x: 70, y: 70 }, { x: 80, y: 70 }], legs: [{ terrain: 'road', dist: 10 }], toLabel: 'Nowhere', activate: true });
  assert.equal((await ok('GET', `/api/worlds/${W}/shop/here`, T.gm)).here, null, 'setting out leaves town');
});

test('TravelComments_AndPresence: talk under a proposal, take your own words back; live pointers are checked, never stored', async () => {
  const p = await ok('POST', `${B()}/routes`, T.ana, { points: [{ x: 5, y: 5 }, { x: 9, y: 9 }], toLabel: 'The ford' });
  let v = await ok('POST', `${B()}/routes/${p.id}/comments`, T.bo, { text: 'Too close to the orc camp' });
  v = await ok('POST', `${B()}/routes/${p.id}/comments`, T.ana, { text: 'The river is faster though' });
  assert.deepEqual(v.comments.map((c: any) => c.text), ['Too close to the orc camp', 'The river is faster though']);
  assert.equal(v.comments[1].by, 'You');
  const bos = v.comments[0].id;
  assert.equal((await call('DELETE', `${B()}/routes/${p.id}/comments/${bos}`, T.ana)).status, 404, 'not your words');
  await ok('DELETE', `${B()}/routes/${p.id}/comments/${bos}`, T.bo);
  assert.equal((await call('POST', `${B()}/routes/${p.id}/comments`, T.bo, { text: '' })).status, 400);
  const secret = await ok('POST', `${B()}/routes`, T.gm, { visibility: 'gm', points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] });
  assert.equal((await call('POST', `${B()}/routes/${secret.id}/comments`, T.ana, { text: 'hm' })).status, 404, 'a GM draft takes no player comments');
  await ok('POST', `${B()}/presence`, T.ana, { mapId: 'world', x: 10, y: 20, draft: [{ x: 1, y: 1 }, { x: 3, y: 3 }], legs: ['forest'] });
  await ok('POST', `${B()}/presence`, T.ana, { mapId: 'world', gone: true });
  assert.equal((await call('POST', `${B()}/presence`, T.ana, { mapId: 'world', x: 500, y: 1 })).status, 400);
  assert.equal((await call('POST', `${B()}/presence`, T.ana, { mapId: 'world', x: 1, y: 1, legs: ['lava'] })).status, 400);
});

test('TravelPlans_LaterAndSwap: plans wait for later, a voted route is chosen not travelled, the active one sets out, swap turns it round', async () => {
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { travelApprove: 'majority', travelPlayersPropose: true, travelPlayerLog: 'review' });
  // Leave any route from earlier tests behind.
  await ok('PUT', `${B()}/where`, T.gm, { placeLabel: 'Riverford', mapId: 'world', x: 10, y: 20 });
  const later = await ok('POST', `${B()}/plans`, T.cy, { fromLabel: 'Riverford', toLabel: 'Saltmarsh', note: 'After the festival' });
  assert.equal(later.name, 'To Saltmarsh');
  assert.equal(later.status, 'open');
  const now_ = await ok('POST', `${B()}/plans`, T.gm, { name: 'Up the Glimmer', fromLabel: 'Riverford', toLabel: 'Highwater' });
  // A route for the later plan: voted in, it becomes that plan's route, and nobody moves.
  const r1 = await ok('POST', `${B()}/routes`, T.ana, { planId: later.id, pic: 'imp:atlas', aspect: 1, points: [{ x: 10, y: 20 }, { x: 10, y: 40 }], legs: [{ terrain: 'road' }] });
  assert.equal(r1.toLabel, 'Saltmarsh', 'takes the plan destination');
  const chosen = await ok('POST', `${B()}/routes/${r1.id}/vote`, T.bo, { yes: true });
  assert.equal(chosen.status, 'chosen');
  let ov = await ok('GET', B(), T.cy);
  assert.equal(ov.where.placeLabel, 'Riverford', 'the party did not leave');
  assert.equal(ov.where.route, null);
  assert.equal(ov.plans.find((p: any) => p.id === later.id).routeId, r1.id);
  assert.equal((await call('POST', `${B()}/plans/${later.id}/activate`, T.ana)).status, 403, 'only the GM picks the trip');
  // The river plan: 48 miles upstream (2 days at 1.5x = 3 days).
  const r2 = await ok('POST', `${B()}/routes`, T.gm, { planId: now_.id, pic: 'imp:atlas', aspect: 1, points: [{ x: 10, y: 20 }, { x: 20, y: 20 }, { x: 30, y: 20 }], legs: [{ terrain: 'river-up' }, { terrain: 'river-up' }] });
  await ok('POST', `${B()}/routes/${r2.id}/approve`, T.gm, {});
  await ok('POST', `${B()}/plans/${now_.id}/activate`, T.gm);
  ov = await ok('GET', B(), T.gm);
  assert.equal(ov.where.plan.id, now_.id);
  assert.equal(ov.where.x, 10, 'marker at the start');
  // Travel a day sets out on the chosen route.
  const d1 = await ok('POST', `${B()}/day`, T.gm, { days: 1.5, clock: false });
  assert.equal(d1.route.status, 'active');
  assert.equal(d1.where.x, 20, 'half way up the river');
  // Swap direction: the river now runs with them; the spot stays, the distance left is the distance done.
  const sw = await ok('POST', `${B()}/plans/${now_.id}/reverse`, T.gm);
  assert.equal(sw.fromLabel, 'Highwater');
  assert.equal(sw.toLabel, 'Riverford');
  ov = await ok('GET', B(), T.gm);
  const back = ov.routes.find((r: any) => r.id === r2.id);
  assert.deepEqual(back.legs.map((l: any) => l.terrain), ['river-down', 'river-down']);
  assert.equal(back.toLabel, 'Riverford');
  assert.ok(Math.abs(back.at.x - 20) < 0.01, 'still at the same spot');
  assert.ok(Math.abs(back.left - 0.75) < 0.01, '24 miles downstream at 0.75x is 0.75 days');
  // Pausing for the later plan keeps the river trip where it was.
  await ok('POST', `${B()}/plans/${later.id}/activate`, T.gm);
  ov = await ok('GET', B(), T.gm);
  assert.equal(ov.plans.find((p: any) => p.id === now_.id).status, 'open');
  assert.equal(ov.routes.find((r: any) => r.id === r2.id).status, 'chosen');
  assert.ok(ov.plans.find((p: any) => p.id === now_.id).started);
  await ok('POST', `${B()}/plans/${now_.id}/activate`, T.gm);
  const d2 = await ok('POST', `${B()}/day`, T.gm, { days: 1, clock: false });
  assert.equal(d2.arrived, true);
  assert.equal(d2.where.placeLabel, 'Riverford');
  ov = await ok('GET', B(), T.gm);
  assert.equal(ov.plans.find((p: any) => p.id === now_.id).status, 'done');
  assert.ok(ov.log.some((l: any) => /Back on the road/.test(l.text)));
  // A player deletes their own plan only while no route is chosen.
  assert.equal((await call('DELETE', `${B()}/plans/${later.id}`, T.cy)).status, 403);
  await ok('DELETE', `${B()}/plans/${later.id}`, T.gm);
});

test('TravelZones_TriggersAndTime: entering a POI sends a check to one player, an ask trigger waits for the GM, time passes with part of it travel', async () => {
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { travelApprove: 'gm', travelAdvanceClock: true });
  await ok('PUT', `${B()}/where`, T.gm, { placeLabel: 'Eastgate', mapId: 'world', x: 50, y: 80 });
  // A road east: 24 miles (one travel day) per 10% of the width.
  const rt = await ok('POST', `${B()}/routes`, T.gm, { pic: 'imp:atlas', aspect: 1, points: [{ x: 50, y: 80 }, { x: 70, y: 80 }], legs: [{ terrain: 'road' }], toLabel: 'Fenmoor', activate: true });
  assert.equal(rt.status, 'active');
  // A rope bridge 5% along: one player makes a Dexterity save. A shrine further on asks the GM first.
  const bridge = await ok('POST', `${B()}/pois`, T.gm, { name: 'Rope bridge', x: 55, y: 80, radius: 2, trigger: { what: 'check', who: 'one', check: { kind: 'save', skill: 'Dexterity', dc: 13 } } });
  assert.match(bridge.triggerText, /Dexterity save DC 13 for one player at random, once/);
  const shrine = await ok('POST', `${B()}/pois`, T.gm, { name: 'Shrine', x: 62, y: 80, radius: 1, trigger: { what: 'check', mode: 'ask', who: 'party', check: { kind: 'notice', skill: 'Perception', dc: 15 } } });
  assert.equal((await call('POST', `${B()}/pois`, T.gm, { name: 'Bad', x: 1, y: 1, trigger: { what: 'check', who: 'list', ids: ['nobody'] } })).status, 400);
  const clock0 = (await ok('GET', `/api/worlds/${W}/clock`, T.gm)).minutes;
  // Six hours pass, four of them on the road: half a travel day, 12 miles, past the bridge.
  const t1 = await ok('POST', `${B()}/time`, T.gm, { hours: 6, travelHours: 4 });
  assert.ok(Math.abs(t1.where.x - 55) < 0.01, `half a day along (${t1.where.x})`);
  assert.equal((await ok('GET', `/api/worlds/${W}/clock`, T.gm)).minutes - clock0, 360, 'the clock moved the whole six hours');
  assert.equal(t1.moved.triggers.length, 1);
  assert.equal(t1.moved.triggers[0].status, 'sent', JSON.stringify(t1.moved.triggers));
  const quick = await ok('GET', `/api/worlds/${W}/quick-events`, T.gm);
  const q = quick.find((e: any) => e.title === 'Rope bridge');
  assert.ok(q, 'the check went out');
  assert.equal(q.audience.length, 1, 'to one player');
  assert.equal(q.dc, 13);
  // On to the shrine: it waits for the GM.
  const d2 = await ok('POST', `${B()}/day`, T.gm, { days: 1, clock: false });
  assert.deepEqual(d2.triggers.map((t: any) => [t.name, t.status]), [['Shrine', 'waiting']]);
  const ov = await ok('GET', B(), T.gm);
  assert.equal(ov.triggers.length, 1);
  assert.equal((await ok('GET', B(), T.ana)).triggers, undefined, 'players do not see waiting triggers');
  await ok('POST', `${B()}/triggers/${ov.triggers[0].id}/run`, T.gm);
  assert.ok((await ok('GET', `/api/worlds/${W}/quick-events`, T.gm)).some((e: any) => e.title === 'Shrine' && e.skill === 'Perception'));
  assert.equal((await ok('GET', B(), T.gm)).triggers.length, 0);
  // Once: going back over the bridge by hand does not send it again; a changed trigger is armed again.
  const n0 = (await ok('GET', `/api/worlds/${W}/quick-events`, T.gm)).length;
  const back = await ok('PUT', `${B()}/where`, T.gm, { mapId: 'world', x: 55, y: 80, keepPlace: true, log: false });
  assert.equal(back.triggers, undefined);
  await ok('PATCH', `${B()}/pois/${bridge.id}`, T.gm, { trigger: { what: 'check', who: 'party', check: { kind: 'save', skill: 'Strength', dc: 10 } } });
  await ok('PUT', `${B()}/where`, T.gm, { mapId: 'world', x: 40, y: 40, keepPlace: true, log: false });
  const again = await ok('PUT', `${B()}/where`, T.gm, { mapId: 'world', x: 55.5, y: 80, keepPlace: true, log: false });
  assert.equal(again.triggers?.[0]?.status, 'sent', 'dragging the marker into the zone fires the new trigger');
  assert.equal((await ok('GET', `/api/worlds/${W}/quick-events`, T.gm)).length, n0 + 1);
  // A story event: a random one that fits the POI's place goes to the party.
  const camp = await ok('POST', `${B()}/pois`, T.gm, { name: 'Bandit camp', x: 90, y: 10, place: 'woods', trigger: { what: 'event' } });
  const fired = await ok('POST', `${B()}/pois/${camp.id}/fire`, T.gm);
  assert.match(fired.text, /Bandit camp: a random woods event sent to the party/i);
});

test('TravelHidden_NotNamedToPlayers: a check from a place the players do not know leaves its name out, and so does the active GM-only plan', async () => {
  const den = await ok('POST', `${B()}/pois`, T.gm, { name: 'Zz ambush den', x: 5, y: 5, hidden: true, trigger: { what: 'check', who: 'party', check: { kind: 'notice', skill: 'Perception', dc: 12 } } });
  await ok('POST', `${B()}/pois/${den.id}/fire`, T.gm);
  const got = (await ok('GET', `/api/worlds/${W}/quick-events`, T.ana))[0];
  assert.deepEqual([got.title, got.prompt], ['Something nearby', 'Something nearby: make a Perception check.']);
  await ok('POST', `${B()}/pois/${den.id}/reveal`, T.gm);
  await ok('POST', `${B()}/pois/${den.id}/fire`, T.gm);
  assert.ok((await ok('GET', `/api/worlds/${W}/quick-events`, T.ana)).some((x: any) => x.title === 'Zz ambush den'), 'once found, it is named');

  const plan = await ok('POST', `${B()}/plans`, T.gm, { name: 'Zz into the trap', toLabel: 'Highwater', visibility: 'gm' });
  await ok('POST', `${B()}/plans/${plan.id}/activate`, T.gm);
  for (const u of ['', '/where', '/plans']) assert.ok(!JSON.stringify(await ok('GET', B() + u, T.ana)).includes('Zz into'), u);
  assert.equal((await ok('GET', `${B()}/where`, T.gm)).plan.name, 'Zz into the trap');
});
