// Delve: turns on the world clock, the encounter die on the run's tables, lights that burn down, rooms,
// restocking, traps, the weather at the entrance and what players never see.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { burn, checkFace } from '../src/features/delve/index.ts';

let base = '';
let server: any;
let db: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const A = (p = '') => `/api/worlds/${W}/delve${p}`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-delve-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  db = made.deps.db;
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Cryptford', gmAccountId: ID.gm })).id;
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








test('Delve_Rules: the encounter die and lights burning down', () => {
  assert.deepEqual([1, 2, 3, 6].map(checkFace), ['encounter', 'sign', null, null]);
  const lights = [{ id: 'a', label: 'Torch', kind: 'torch', owner: null, turnsLeft: 2, lit: true }, { id: 'b', label: 'Glow', kind: 'everburning', owner: null, turnsLeft: 0, lit: true }, { id: 'c', label: 'Spare', kind: 'torch', owner: null, turnsLeft: 6, lit: false }];
  const one = burn(lights, 1);
  assert.deepEqual(one.low.map((l) => l.id), ['a']);
  const two = burn(lights, 1);
  assert.deepEqual(two.out.map((l) => l.id), ['a']);
  assert.equal(lights[0].lit, false);
  assert.equal(lights[1].lit, true, 'an everburning light never goes out');
  assert.equal(lights[2].turnsLeft, 6, 'an unlit torch does not burn');
});

test('Delve_TurnsMoveTheClockAndRollEncounters: each turn is 10 minutes, checks every 2 turns use the run\'s tables, players see only party lines', async () => {
  const before = (await ok('GET', `/api/worlds/${W}/clock`, T.gm)).clock?.minutes ?? (await ok('GET', `/api/worlds/${W}/clock`, T.gm)).minutes;
  await ok('POST', `/api/worlds/${W}/tables/t`, T.gm, { name: 'Always trouble', die: 'd4', rows: [{ min: 1, max: 4, text: 'Goblins, `1d4+2` of them' }] });
  await ok('POST', `/api/worlds/${W}/tables/t`, T.gm, { name: 'Always signs', die: 'd4', rows: [{ min: 1, max: 4, text: 'Fresh claw marks' }] });
  const d = await ok('POST', A('/d'), T.gm, { name: 'The Sunken Crypt', encounterTable: 'Always trouble', signTable: 'Always signs', checkEvery: 1 });
  assert.equal(d.nextCheckIn, 1);
  assert.ok((await ok('GET', `/api/worlds/${W}/tables`, T.gm)).tables.some((t: any) => t.name === 'Delve encounters'), 'the starter encounter table is there');
  const t = await ok('POST', A(`/d/${d.id}/turn`), T.gm, { action: 'rest' });
  assert.equal(t.run.turns, 6);
  assert.equal(t.rolls.length, 6, 'one check per turn with checkEvery 1');
  for (const r of t.rolls) {
    if (r.result === 'encounter') assert.match(r.text, /^Goblins, \d+ of them$/);
    if (r.result === 'sign') assert.equal(r.text, 'Fresh claw marks');
  }
  const clock = await ok('GET', `/api/worlds/${W}/clock`, T.gm);
  const after = clock.clock?.minutes ?? clock.minutes;
  assert.equal(after - before, 60, 'six turns of ten minutes');
  const p = (await ok('GET', A(), T.jess)).runs[0];
  assert.ok(!JSON.stringify(p).includes('Goblins'), 'encounter rolls stay with the GM');
  assert.ok(!JSON.stringify(p).includes('Fresh claw marks'));
  assert.ok(p.log.some((l: any) => l.text.startsWith('The party rests')));
  assert.equal((await call('POST', A(`/d/${d.id}/turn`), T.jess, {})).status, 403);
});

test('Delve_Lights: a player lights their own torch, it gutters and goes out, only its owner or the GM changes it', async () => {
  const d = (await ok('GET', A(), T.gm)).runs[0];
  await ok('PATCH', A(`/d/${d.id}`), T.gm, { checkEvery: 0 });
  const lit = await ok('POST', A(`/d/${d.id}/lights`), T.jess, { kind: 'torch', label: "Jess's torch" });
  const torch = lit.lights.find((l: any) => l.label === "Jess's torch");
  assert.equal(torch.turnsLeft, 6);
  assert.equal((await call('PATCH', A(`/d/${d.id}/lights/${torch.id}`), T.kit, { lit: false })).status, 403);
  for (let i = 0; i < 5; i++) await ok('POST', A(`/d/${d.id}/turn`), T.gm, { action: 'explore' });
  const low = await ok('GET', A(`/d/${d.id}`), T.jess);
  assert.ok(low.log.some((l: any) => l.text === "Jess's torch is guttering: one turn left."));
  await ok('POST', A(`/d/${d.id}/turn`), T.gm, {});
  const out = await ok('GET', A(`/d/${d.id}`), T.jess);
  assert.equal(out.lights.find((l: any) => l.id === torch.id).lit, false);
  assert.ok(out.log.some((l: any) => l.text === "Jess's torch goes out."));
  assert.equal((await call('PATCH', A(`/d/${d.id}/lights/${torch.id}`), T.jess, { lit: true })).status, 409, 'burnt out');
  const cues = await ok('GET', `/api/worlds/${W}/lights/cues`, T.gm);
  assert.ok(['delve-encounter', 'delve-light-low', 'delve-light-out'].every((k) => cues.some((c: any) => c.key === k)));
});

test('Delve_RoomsRestockAndTraps: players see explored rooms and found traps only; cleared rooms can restock', async () => {
  const d = (await ok('GET', A(), T.gm)).runs[0];
  await ok('POST', A(`/d/${d.id}/rooms`), T.gm, { name: 'Ossuary', notes: 'The lich hides here' });
  await ok('POST', A(`/d/${d.id}/rooms`), T.gm, { name: 'Well room' });
  let run = await ok('GET', A(`/d/${d.id}`), T.gm);
  const oss = run.rooms.find((r: any) => r.name === 'Ossuary');
  assert.equal((await ok('GET', A(`/d/${d.id}`), T.jess)).rooms.length, 0, 'unexplored rooms are hidden');
  await ok('POST', A(`/d/${d.id}/rooms/${oss.id}/enter`), T.gm, {});
  const pv = await ok('GET', A(`/d/${d.id}`), T.jess);
  assert.deepEqual(pv.rooms.map((r: any) => r.name), ['Ossuary']);
  assert.equal(pv.rooms[0].notes, undefined);
  await ok('PATCH', A(`/d/${d.id}/rooms/${oss.id}`), T.gm, { state: 'cleared' });
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 8 * 24 * 60 });
  let restocked = false;
  for (let i = 0; i < 40 && !restocked; i++) {
    const e = await ok('POST', A(`/d/${d.id}/rooms/${oss.id}/enter`), T.gm, {});
    if (e.restocked) restocked = true;
    else await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 8 * 24 * 60 });
  }
  assert.ok(restocked, 'a 1 in 3 chance comes up within 40 tries');
  assert.equal((await ok('GET', A(`/d/${d.id}`), T.jess)).rooms[0].state, 'cleared', 'players do not see a restock until they meet it');
  // The GM marks a room restocked by hand: no line for the players either.
  await ok('PATCH', A(`/d/${d.id}/rooms/${oss.id}`), T.gm, { state: 'cleared' });
  await ok('PATCH', A(`/d/${d.id}/rooms/${oss.id}`), T.gm, { state: 'restocked' });
  assert.ok(!/restocked/.test(JSON.stringify(await ok('GET', A(`/d/${d.id}`), T.jess))), 'players never read that a room was restocked');
  assert.ok((await ok('GET', A(`/d/${d.id}`), T.gm)).log.some((l: any) => l.text === 'Ossuary: restocked.'));
  const tr = await ok('POST', A(`/d/${d.id}/traps`), T.gm, { name: 'Scything blade', check: 'DEX save DC 14', effect: '2d10 slashing', initiative: 15, roomId: oss.id });
  const trap = tr.traps[0];
  assert.equal((await ok('GET', A(`/d/${d.id}`), T.jess)).traps.length, 0);
  const sprung = await ok('POST', A(`/d/${d.id}/traps/${trap.id}/spring`), T.gm, {});
  assert.equal(sprung.initiative, 15);
  const seen = (await ok('GET', A(`/d/${d.id}`), T.jess)).traps[0];
  assert.equal(seen.effect, '2d10 slashing');
  assert.equal(seen.check, undefined);
  await ok('POST', A(`/d/${d.id}/end`), T.gm, {});
  assert.equal((await ok('GET', A(), T.jess)).runs.length, 0, 'an ended delve leaves the players\' list');
  run = await ok('GET', A(`/d/${d.id}`), T.gm);
  assert.equal(run.status, 'ended');
});
