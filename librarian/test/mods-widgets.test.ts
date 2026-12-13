// Mods in the phone's home-screen widget: the widgets part of a mod file, the panels each viewer gets (core/panels.ts)
// and pressing their buttons, which a widget key can reach, so every press is checked again.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { checkMod } from '../src/features/mods/format.ts';
import { panelsFor, pressPanel } from '../src/core/panels.ts';

let base = '';
let server: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const M = () => `/api/worlds/${W}/mods`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-widgets-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Widgetmoor', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' });
  T.jess = j.token;
  ID.jess = j.account.id;
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });


test('TestModWidgets_FileChecksWhatAPanelShows', () => {
  const base = { kit: 2, id: 'wp', name: 'Widget points', resources: [{ id: 'pt', label: 'Point', max: 3, start: 1 }], actions: [{ id: 'give', label: 'Give', by: 'gm', resource: 'pt', add: 1 }, { id: 'spend', label: 'Spend', by: 'owner', resource: 'pt', add: -1 }] };
  const good = checkMod({ ...base, widgets: [{ id: 'pts', title: 'Points', show: [{ resource: 'pt' }, { action: 'spend' }] }] });
  assert.deepEqual(good.errors, []);
  assert.equal(good.mod!.widgets[0].place, 'own');
  assert.ok(good.mod!.permissions.length >= 0);
  const bad = (w: unknown) => checkMod({ ...base, widgets: [w] }).errors.join(' | ');
  assert.match(bad({ id: 'x', title: 'X', show: [{ resource: 'nope' }] }), /not one of this rule's resources/);
  assert.match(bad({ id: 'x', title: 'X', show: [{ action: 'give' }] }), /must be a player's own action/);
  assert.match(bad({ id: 'x', title: 'X', place: 'lockscreen', show: [{ resource: 'pt' }] }), /place must be one of/);
  assert.match(bad({ id: 'x', title: 'X', show: [] }), /at least one thing/);
  assert.match(bad({ id: 'x', title: 'X', show: [{ action: 'spend' }, { action: 'spend' }, { action: 'spend' }] }), /at most 2/);
  // A roll button can be placed on the phone, too.
  const roll = checkMod({ ...base, rolls: [{ id: 'r', label: 'Lucky swing', mode: 'advantage', places: ['phone'] }] });
  assert.deepEqual(roll.errors, []);
});

test('TestModWidgets_PanelsForPlayerAndGM', async () => {
  await ok('PUT', `${M()}/luck-points/enabled`, T.gm, { on: true });
  await ok('PUT', `${M()}/inspiration-rerolls/enabled`, T.gm, { on: true });
  const mine = panelsFor(deps, W, ID.jess, false);
  const luck = mine.find((p) => p.id === 'mod:luck-points:luck')!;
  assert.ok(luck, JSON.stringify(mine.map((p) => p.id)));
  assert.equal(luck.place, 'own');
  assert.equal(luck.lines[0].label, 'Luck points');
  assert.equal(typeof luck.lines[0].max, 'number');
  assert.deepEqual(luck.buttons, [{ id: 'act:use', label: 'Use' }]);
  const rr = mine.find((p) => p.id === 'mod:inspiration-rerolls:rerolls')!;
  assert.equal(rr.place, 'character');
  assert.equal(rr.buttons.length, 0);
  // The GM sees every player's counters and gets no buttons.
  const gm = panelsFor(deps, W, ID.gm, true).find((p) => p.id === 'mod:luck-points:luck')!;
  assert.match(gm.lines[0].label, /^Jessamine|^jess/i);
  assert.equal(gm.buttons.length, 0);
  // A mod that is off has no panel.
  await ok('PUT', `${M()}/inspiration-rerolls/enabled`, T.gm, { on: false });
  assert.ok(!panelsFor(deps, W, ID.jess, false).some((p) => p.id.startsWith('mod:inspiration-rerolls')));
});

test('TestModWidgets_PressIsCheckedAgain', async () => {
  const before = panelsFor(deps, W, ID.jess, false).find((p) => p.id === 'mod:luck-points:luck')!.lines[0].now!;
  const r = pressPanel(deps, W, ID.jess, 'mod:luck-points:luck', 'act:use', false);
  assert.ok(r.ok, r.text);
  assert.equal(panelsFor(deps, W, ID.jess, false).find((p) => p.id === 'mod:luck-points:luck')!.lines[0].now, before - 1);
  assert.equal(pressPanel(deps, W, ID.gm, 'mod:luck-points:luck', 'act:use', true).ok, false, 'the GM holds no luck');
  assert.equal(pressPanel(deps, W, ID.jess, 'mod:luck-points:luck', 'act:give', false).ok, false, 'not a button on the panel');
  assert.equal(pressPanel(deps, W, ID.jess, 'mod:luck-points:nope', 'act:use', false).ok, false);
  assert.equal(pressPanel(deps, W, ID.jess, 'mod:no-such-mod:luck', 'act:use', false).ok, false);
  assert.equal(pressPanel(deps, W, ID.jess, 'other:x', 'y', false).ok, false);
  await ok('PUT', `${M()}/luck-points/enabled`, T.gm, { on: false });
  assert.match(pressPanel(deps, W, ID.jess, 'mod:luck-points:luck', 'act:use', false).text, /off/);
});

test('TestModWidgets_HouseRuleRollOnThePhone', async () => {
  await ok('POST', `${M()}/homebrew`, T.gm, { name: 'Phone strike', text: 'You can make one weapon attack with your bonus action, at disadvantage.', roll: { label: 'Bonus attack', kind: 'attack', mode: 'disadvantage', places: ['phone'] } });
  const p = panelsFor(deps, W, ID.jess, false).find((x) => x.id === 'mod:hb-phone-strike:roll-roll')!;
  assert.ok(p, 'a phone roll makes a panel');
  assert.deepEqual(p.buttons, [{ id: 'roll:roll', label: 'Bonus attack' }]);
  assert.match(pressPanel(deps, W, ID.jess, p.id, 'roll:roll', false).text, /No session is running/);
  await ok('POST', `/api/worlds/${W}/sessionchat/sessions/start`, T.gm, { title: 'Phone night' });
  const r = pressPanel(deps, W, ID.jess, p.id, 'roll:roll', false);
  assert.ok(r.ok, r.text);
  assert.match(r.text, /Bonus attack at disadvantage \(Phone strike\): \d+/);
});
