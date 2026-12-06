// House rules that change Alexandria itself (1.5.3): switches (mods/switches.ts) carried by shipped rules' presets,
// gritty rests on the clock, long-rest refills on the sheet, hidden death saves in the players' turn order, and
// triggers on the clock's Next day.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { shippedMod } from '../src/features/mods/catalog.ts';
import { SWITCHES, ruleSwitches, switchChanges, switchPresets, switchesOf } from '../src/features/mods/switches.ts';
import { refillHitDice } from '../src/features/sheet/rest.ts';
import { presetMinutes } from '../src/features/clock/api.ts';
import { DEFAULT_SETTINGS } from '../src/core/policy.ts';

let base = '';
let server: any;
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
const settings = () => ok('GET', `/api/worlds/${W}/settings`, T.gm);
const on = (id: string, v = true) => ok('PUT', `${M()}/${id}/enabled`, T.gm, { on: v });

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-switches-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Switchmoor', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name === 'jess' ? 'Jessamine' : 'Tomas' });
    T[name] = j.token;
    ID[name] = j.account.id;
  }
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestModSwitches_EverySwitchIsARealSettingAndRoundTrips', () => {
  for (const sw of SWITCHES) {
    assert.ok(sw.setting in DEFAULT_SETTINGS, `${sw.id}: ${sw.setting} is a world setting`);
    for (const v of sw.values) {
      const { presets } = switchPresets({ [sw.id]: v.value });
      assert.deepEqual(switchesOf(presets), { [sw.id]: v.value }, `${sw.id}=${v.value}`);
    }
  }
  assert.throws(() => switchPresets({ 'rest-length': 'forever' }), /How long rests take can be standard, gritty/);
  assert.deepEqual(switchChanges({ restRefillHitDice: 'all' }), [{ id: 'long-rest-hit-dice', label: 'Hit dice back on a long rest', value: 'all', says: 'all of them' }]);
});

test('TestModSwitches_RuleWordsPointToTheirSwitch', () => {
  const pick = (t: string) => Object.fromEntries(ruleSwitches(t).map((x) => [x.id, x.value]));
  assert.equal(pick('Gritty realism: a long rest takes 7 days')['rest-length'], 'gritty');
  assert.equal(pick('You get all your hit dice back on a long rest')['long-rest-hit-dice'], 'all');
  assert.equal(pick('The GM rolls death saves in secret')['death-saves'], 'on');
});

test('TestModSwitches_ShippedRulesCarryTheirSwitches', () => {
  const sw = (id: string) => switchesOf(shippedMod(id)!.mod.presets);
  assert.deepEqual(sw('gritty-rests'), { 'rest-length': 'gritty' });
  assert.deepEqual(sw('full-hit-dice'), { 'long-rest-hit-dice': 'all' });
  assert.deepEqual(sw('rest-recovery'), { 'long-rest-hp': 'all', 'long-rest-hit-dice': 'half' });
  assert.deepEqual(sw('hidden-death-saves'), { 'death-saves': 'on' });
  assert.deepEqual(sw('bloodied'), { 'monster-health': 'words' });
});

test('TestModSwitches_PureRestRules', () => {
  // Gritty: 8 hours for a short rest; a long rest wakes on the morning seven days on.
  assert.equal(presetMinutes('short-rest', 0, 'morning', 'gritty'), 480);
  assert.equal(presetMinutes('long-rest', 0, '8h', 'gritty'), 7 * 24 * 60);
  const evening = 21 * 60;
  assert.equal((evening + presetMinutes('long-rest', evening, 'morning', 'gritty')) % (24 * 60), 7 * 60);
  assert.equal(Math.floor((evening + presetMinutes('long-rest', evening, 'morning', 'gritty')) / (24 * 60)), 7);
  const e = [{ label: 'Hit dice (d10)', value: 1, max: 6 }, { label: 'Rage', value: 0, max: 3 }];
  assert.deepEqual(refillHitDice(e, 'half').entries.map((x) => x.value), [4, 0]);
  assert.deepEqual(refillHitDice(e, 'all').entries.map((x) => x.value), [6, 0]);
  assert.equal(refillHitDice([{ label: 'Hit dice (d6)', value: 1, max: 1 }], 'half').changed, false);
  assert.equal(refillHitDice(e, 'none').changed, false);
});

test('TestModSwitches_GrittyRestsMoveTheClockAndComeOffCleanly', async () => {
  const C = `/api/worlds/${W}/clock`;
  await ok('POST', C + '/set', T.gm, { year: 1492, month: 2, day: 10, hour: 21, minute: 0 });
  await on('gritty-rests');
  assert.equal((await settings()).restLength, 'gritty');
  const short = await ok('POST', C + '/advance', T.gm, { preset: 'short-rest' });
  assert.deepEqual([short.date.day, short.date.hour], [11, 5]);
  const long = await ok('POST', C + '/advance', T.gm, { preset: 'long-rest' });
  assert.deepEqual([long.date.day, long.date.hour], [17, 7]);
  // The rule shows what it changes, to players too.
  const mine = (await ok('GET', M(), T.jess)).mods.find((m: any) => m.id === 'gritty-rests');
  assert.deepEqual(mine.changes.map((c: any) => c.says), ['a short rest 8 hours, a long rest 7 days']);
  await on('gritty-rests', false);
  assert.equal((await settings()).restLength, 'standard');
  const back = await ok('POST', C + '/advance', T.gm, { preset: 'short-rest' });
  assert.deepEqual([back.date.day, back.date.hour], [17, 8]);
});

test('TestModSwitches_LongRestRefillsHpAndHitDice', async () => {
  const S = `/api/worlds/${W}/sheet`;
  await ok('PUT', `${S}/me/modules`, T.jess, { modules: [{ id: 'counters', type: 'counters', title: 'Counters', data: { entries: [{ id: 'c1', label: 'Hit dice (d8)', value: 1, max: 5 }] } }] });
  await ok('POST', `${S}/me/vitals`, T.jess, { maxHp: 30, hp: 12 });
  const rest = () => ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { preset: 'long-rest' });
  const sheet = async () => { const s = await ok('GET', `${S}/me`, T.jess); return { hp: s.vitals?.hp ?? s.hp, dice: s.modules.find((m: any) => m.type === 'counters').data.entries[0].value }; };
  await rest();
  assert.deepEqual(await sheet(), { hp: 12, dice: 1 }, 'off by default: nothing changes by itself');
  await on('rest-recovery');
  await rest();
  assert.deepEqual(await sheet(), { hp: 30, dice: 3 }, 'all HP, half the hit dice (2 of 5)');
  // Full hit dice on top: all of them; off again, the recovery rule's half is back.
  await on('full-hit-dice');
  await ok('POST', `${S}/me/vitals`, T.jess, { hp: 5 });
  await rest();
  assert.deepEqual(await sheet(), { hp: 30, dice: 5 });
  await on('full-hit-dice', false);
  assert.equal((await settings()).restRefillHitDice, 'half');
  const log = await ok('GET', `${S}/log`, T.gm);
  assert.ok(JSON.stringify(log).includes('Long rest (house rule)'), 'the HP change is logged with its reason');
  await on('rest-recovery', false);
  assert.deepEqual([(await settings()).restRefillHp, (await settings()).restRefillHitDice], ['none', 'none']);
});

test('TestModSwitches_HiddenDeathSavesShowOnlyDownToPlayers', async () => {
  const L = `/api/worlds/${W}/live`;
  const pc = await ok('POST', `${L}/combatants`, T.gm, { accountId: ID.jess, name: 'Jessamine', initiative: 12, hp: 0, maxHp: 30 });
  const cid = pc.id ?? pc.combatant?.id ?? (await ok('GET', `${L}/combat`, T.gm)).combatants.find((c: any) => c.account_id === ID.jess).id;
  await ok('PATCH', `${L}/combatants/${cid}`, T.gm, { deathSaves: { successes: 3, failures: 0, stable: true, dead: false }, hp: 0 });
  const seen = async () => (await ok('GET', `${L}/combat`, T.tom)).combatants.find((c: any) => c.name === 'Jessamine');
  assert.equal((await seen()).down, 'stable');
  await on('hidden-death-saves');
  const hidden = await seen();
  assert.equal(hidden.down, 'down');
  assert.ok(!hidden.effects.some((e: any) => /stable/i.test(e.name)), 'no Stable tag for players');
  const gm = (await ok('GET', `${L}/combat`, T.gm)).combatants.find((c: any) => c.account_id === ID.jess);
  assert.equal(gm.death_saves.stable, true, 'the GM still sees the saves');
  await on('hidden-death-saves', false);
  assert.equal((await seen()).down, 'stable');
});

test('TestModSwitches_NextDayRunsTriggers', async () => {
  const mod = {
    kit: 2, id: 'daily-grit', name: 'Daily grit', version: '1.0.0', summary: 'One grit point each new day.',
    resources: [{ id: 'grit', label: 'Grit', icon: 'fa-fist-raised', max: 3, start: 0 }],
    triggers: [{ on: 'nextDay', resource: 'grit', add: 1 }],
    sheet: { title: 'Grit', resources: ['grit'] },
  };
  await ok('POST', `${M()}/import`, T.gm, { mod });
  await on('daily-grit');
  const grit = async () => (await ok('GET', `${M()}/counters`, T.gm)).players.find((p: any) => p.accountId === ID.tom).mods['daily-grit'][0].value;
  assert.equal(await grit(), 0);
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { preset: 'next-day' });
  assert.equal(await grit(), 1);
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { preset: 'short-rest' });
  assert.equal(await grit(), 1, 'a rest is not a new day');
});

test('TestModSwitches_TheGmListsSwitchesWithTheirValueNow', async () => {
  const list = (await ok('GET', `${M()}/switches`, T.gm)).switches;
  assert.equal(list.find((s: any) => s.id === 'rest-length').now, 'standard');
  assert.ok(!('words' in list[0]));
  assert.equal((await call('GET', `${M()}/switches`, T.jess)).status, 403);
});
