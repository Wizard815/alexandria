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
import { presetMinutes } from '../src/features/clock/api.ts';
import { DEFAULT_SETTINGS } from '../src/core/policy.ts';
import { checkHooks, critRoll, damageMatches, dcOf, rollKind, rollMatches } from '../src/features/mods/hooks.ts';
import { checkMod } from '../src/features/mods/format.ts';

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
  assert.deepEqual(switchChanges({ sheetHitDiceLong: 'all' }), [{ id: 'long-rest-hit-dice', label: 'Hit dice back on a long rest', value: 'all', says: 'all of them' }]);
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

test('TestModSwitches_FullHitDiceKeepsAllOnAHalfWorld', async () => {
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { sheetHitDiceLong: 'half' });
  await on('full-hit-dice');
  assert.equal((await settings()).sheetHitDiceLong, 'all');
  await on('full-hit-dice', false);
  assert.equal((await settings()).sheetHitDiceLong, 'half', "off again: the world's own choice is back");
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { sheetHitDiceLong: 'all' });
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

test('TestModHooks_CheckedFieldByFieldWithPlainErrors', () => {
  const ok1 = checkHooks([{ id: 'flank', on: 'roll', if: { kind: 'attack', word: 'Flank' }, do: { bonus: '$bonus' } }], (n) => n === 'bonus', () => false);
  assert.deepEqual(ok1.errors, []);
  assert.deepEqual(ok1.hooks[0].if, { kind: ['attack'], word: 'flank' });
  const bad = checkHooks([
    { id: 'x', on: 'explode', do: [{ chat: 'boom' }] },
    { id: 'y', on: 'damage', if: { natural: 20 }, do: [{ bonus: 2 }, { counter: { resource: 'nope', add: 1 } }, { rm: true }] },
  ], () => false, () => false).errors.join(' | ');
  assert.match(bad, /hooks\[0\]\.on must be roll, damage, foesHalfDown/);
  assert.match(bad, /hooks\[1\]\.if\.natural does not work with on "damage"/);
  assert.match(bad, /bonus only works on a roll/);
  assert.match(bad, /"nope" is not a counter of this mod/);
  assert.match(bad, /"rm" is not something a hook can do/);
  // A whole mod with hooks checks and says what it touches.
  const { mod, errors } = checkMod({ id: 'flankers', name: 'Flankers', options: { bonus: { type: 'int', default: 2, min: 1, max: 5, label: 'Bonus' } }, hooks: ok1.hooks });
  assert.deepEqual(errors, []);
  assert.equal(mod!.hooks.length, 1);
});

test('TestModHooks_PureRollAndDamageRules', () => {
  assert.equal(rollKind('attack flank', true), 'attack');
  assert.equal(rollKind('longsword damage crit', false), 'damage');
  assert.equal(rollKind('stealth', true), 'check');
  assert.equal(rollKind('dex save', true), 'save');
  const fumble = { id: 'f', on: 'roll' as const, label: '', if: { kind: ['attack' as const], natural: [1] }, do: [{ chat: 'x' }] };
  assert.equal(rollMatches(fumble, { kind: 'attack', natural: 1, total: 6, note: 'attack', who: 'pc', name: 'J' }, {}), true);
  assert.equal(rollMatches(fumble, { kind: 'attack', natural: 2, total: 7, note: 'attack', who: 'pc', name: 'J' }, {}), false);
  const crit = critRoll({ expr: '2d6+3', terms: [{ term: '+2d6', dice: [1, 2], sum: 3 }, { term: '+3', dice: [], sum: 3 }], total: 6, note: '' }, 'maxPlusRoll', () => 1);
  assert.equal(crit.roll.total, 18);
  assert.equal(critRoll({ expr: '1d8', terms: [{ term: '+1d8', dice: [3], sum: 3 }], total: 3, note: '' }, 'max', () => 1).roll.total, 8);
  assert.equal(critRoll({ expr: '1d8', terms: [{ term: '+1d8', dice: [3], sum: 3 }], total: 3, note: '' }, 'double', () => 5).roll.total, 8);
  const massive = { id: 'm', on: 'damage' as const, label: '', if: { amountAtLeast: 'half' as const }, do: [{ gmnote: 'x' }] };
  const hit = (amount: number, before: number, after: number) => ({ who: 'pc' as const, name: 'J', amount, maxHp: 30, hpBefore: before, hpAfter: after, crit: false });
  assert.equal(damageMatches(massive, hit(15, 30, 15)), true);
  assert.equal(damageMatches(massive, hit(14, 30, 16)), false);
  const bloodied = { id: 'b', on: 'damage' as const, label: '', if: { crossedHalf: true }, do: [{ chat: 'x' }] };
  assert.equal(damageMatches(bloodied, hit(10, 20, 10)), true);
  assert.equal(damageMatches(bloodied, hit(5, 14, 9)), false, 'already below half');
  assert.equal(damageMatches(bloodied, hit(30, 20, -10)), false, 'down is not bloodied');
});

test('TestModHooks_RollsInChatGetTheTableRules', async () => {
  const CH = `/api/worlds/${W}/sessionchat`;
  await ok('POST', `${CH}/sessions/start`, T.gm, { title: 'Hook night' });
  await on('flanking-bonus');
  await on('brutal-crits');
  const roll = async (body: string) => { const r = (await ok('POST', `${CH}/chat/table`, T.jess, { body })).roll; return typeof r === 'string' ? JSON.parse(r) : r; };
  const flank = await roll('/roll d20+5 attack flank');
  const d20 = flank.terms[0].dice[0];
  assert.equal(flank.total, d20 + 7);
  assert.match(flank.note, /\+2 Flanking/);
  const plain = await roll('/roll d20+5 attack');
  assert.equal(plain.total, plain.terms[0].dice[0] + 5, 'no flank word, no bonus');
  const brutal = await roll('/roll 2d6+3 damage crit');
  const dice = brutal.terms[0].dice.reduce((a: number, b: number) => a + b, 0);
  assert.equal(brutal.total, dice + 12 + 3);
  await ok('PUT', `${M()}/flanking-bonus/options`, T.gm, { options: { bonus: 4 } });
  const flank4 = await roll('/roll d20 attack flank');
  assert.equal(flank4.total, flank4.terms[0].dice[0] + 4);
  await on('flanking-bonus', false);
  await on('brutal-crits', false);
});

test('TestModHooks_MarginAgainstTheDcInTheRollsWords', () => {
  assert.equal(dcOf('stealth dc15'), 15);
  assert.equal(dcOf('save DC 12'), 12);
  assert.equal(dcOf('attack vs 17'), 17);
  assert.equal(dcOf('attack'), null);
  const no = () => false;
  const ok1 = checkHooks([{ id: 'cost', on: 'roll', if: { margin: { atLeast: -3, below: 0 } }, do: [{ chat: '{name} misses DC {dc} by {by} ({margin})' }] }], no, no);
  assert.deepEqual(ok1.errors, []);
  assert.match(checkHooks([{ id: 'x', on: 'roll', if: { margin: {} }, do: [{ chat: 'x' }] }], no, no).errors.join(), /needs atLeast, below or both/);
  assert.match(checkHooks([{ id: 'x', on: 'damage', if: { margin: { atLeast: 1 } }, do: [{ chat: 'x' }] }], no, no).errors.join(), /does not work with on "damage"/);
  const facts = (total: number, note: string) => ({ kind: 'check' as const, natural: 10, total, note, who: 'pc' as const, name: 'J' });
  const h = ok1.hooks[0];
  assert.equal(rollMatches(h, facts(13, 'dc15'), {}), true, 'missed by 2');
  assert.equal(rollMatches(h, facts(15, 'dc15'), {}), false, 'met the DC');
  assert.equal(rollMatches(h, facts(11, 'dc15'), {}), false, 'missed by 4');
  assert.equal(rollMatches(h, facts(13, 'no dc here'), {}), false, 'no DC, no match');
});

test('TestModHooks_DegreesOfSuccessSaysHowFar', async () => {
  const CH = `/api/worlds/${W}/sessionchat`;
  const running = (await ok('GET', `${CH}/sessions/current`, T.gm).catch(() => null))?.session;
  if (!running) await ok('POST', `${CH}/sessions/start`, T.gm, { title: 'Degrees night' }).catch(() => null);
  await on('degrees-of-success');
  const say = async (body: string) => { await ok('POST', `${CH}/chat/table`, T.jess, { body }); await new Promise((r) => setTimeout(r, 30)); return (await ok('GET', `${CH}/chat/table`, T.gm)).messages.at(-1).body as string; };
  assert.match(await say('/roll 1d1+19 stealth dc10'), /beats DC 10 by 10: a big win/);
  assert.match(await say('/roll 1d1+12 stealth dc15'), /misses DC 15 by 2: so close/);
  assert.match(await say('/roll 1d1+3 stealth dc15'), /misses DC 15 by 11: it goes badly/);
  assert.match(await say('/roll 1d1+12 attack vs 14'), /misses by 1: a glancing blow/);
  await on('degrees-of-success', false);
});

test('TestModHooks_CombatDamageTagsAndSays', async () => {
  const L = `/api/worlds/${W}/live`;
  const CH = `/api/worlds/${W}/sessionchat`;
  await on('bloodied');
  const add = async (name: string, hp: number) => { await ok('POST', `${L}/combatants`, T.gm, { name, monster: true, initiative: 5, hp, maxHp: hp }); return (await ok('GET', `${L}/combat`, T.gm)).combatants.find((c: any) => c.name === name).id; };
  const ogre = await add('Ogre', 20);
  await ok('PATCH', `${L}/combatants/${ogre}`, T.gm, { damage: 12 });
  const seen = (await ok('GET', `${L}/combat`, T.tom)).combatants.find((c: any) => c.name === 'Ogre');
  assert.ok(seen.effects.some((e: any) => e.name === 'Bloodied'), 'tagged for everyone');
  await new Promise((r) => setTimeout(r, 30));
  const chat = await ok('GET', `${CH}/chat/table`, T.gm);
  assert.equal(chat.messages.at(-1).body, 'Ogre is bloodied!');
  await ok('PATCH', `${L}/combatants/${ogre}`, T.gm, { damage: 2 });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await ok('GET', `${CH}/chat/table`, T.gm)).messages.filter((m: any) => m.body === 'Ogre is bloodied!').length, 1, 'once, when it crosses half');
  await on('bloodied', false);
});

test('TestModAudience_GmOnlyPlayerOnlyAndTable', async () => {
  // Checks: a GM rule shows nothing to players; a player rule cannot change the world.
  assert.match(checkMod({ id: 'a', name: 'A', audience: 'gm', sheet: { title: 'x', resources: [] } }).errors.join(), /cannot show a card on player sheets/);
  assert.match(checkMod({ id: 'b', name: 'B', audience: 'player', presets: { trackWeight: true } }).errors.join(), /cannot have them/);
  assert.match(checkMod({ id: 'c', name: 'C', audience: 'everyone' }).errors.join(), /audience must be table, gm or player/);

  const secret = { kit: 2, id: 'gm-secret', name: 'GM secret dice', version: '1.0.0', audience: 'gm', summary: 'GM rolls say a note.',
    rules: [{ term: 'Secret', text: 'Only the GM knows.' }],
    hooks: [{ id: 'note', on: 'roll', if: { natural: [20] }, do: [{ gmnote: 'twenty' }] }] };
  const lucky = { kit: 2, id: 'my-lucky-bonus', name: 'Lucky charm', version: '1.0.0', audience: 'player', summary: '+1 to attacks for whoever carries the charm.',
    hooks: [{ id: 'lucky', label: 'Lucky', on: 'roll', if: { kind: ['attack'] }, do: [{ bonus: 1 }] }] };
  for (const mod of [secret, lucky]) { await ok('POST', `${M()}/import`, T.gm, { mod }); await on(mod.id); }

  const seen = async (who: string) => (await ok('GET', M(), T[who])).mods;
  assert.equal((await seen('jess')).some((m: any) => m.id === 'gm-secret'), false, 'players never see a GM rule');
  assert.equal((await seen('gm')).find((m: any) => m.id === 'gm-secret').audience, 'gm');
  const glossary = JSON.stringify(await ok('GET', `${M()}/rules`, T.gm));
  assert.ok(glossary.includes('gm-secret'));
  assert.ok(!JSON.stringify(await ok('GET', `${M()}/rules`, T.jess)).includes('gm-secret'), 'nor its rule text');

  // The player rule: off for everyone until each player turns it on.
  assert.equal((await seen('jess')).find((m: any) => m.id === 'my-lucky-bonus').mine, false);
  const CH = `/api/worlds/${W}/sessionchat`;
  const roll = async (who: string, body: string) => { const r = (await ok('POST', `${CH}/chat/table`, T[who], { body })).roll; return typeof r === 'string' ? JSON.parse(r) : r; };
  let r = await roll('jess', '/roll d20 attack');
  assert.equal(r.total, r.terms[0].dice[0]);
  await ok('PUT', `${M()}/my-lucky-bonus/mine`, T.jess, { on: true });
  r = await roll('jess', '/roll d20 attack');
  assert.equal(r.total, r.terms[0].dice[0] + 1, 'on for Jess');
  r = await roll('tom', '/roll d20 attack');
  assert.equal(r.total, r.terms[0].dice[0], 'still off for Tom');
  assert.deepEqual((await seen('gm')).find((m: any) => m.id === 'my-lucky-bonus').playersOn, [ID.jess]);
  // A table rule cannot be turned on by a player; a player rule the GM has not allowed cannot either.
  assert.equal((await call('PUT', `${M()}/gm-secret/mine`, T.jess, { on: true })).status, 400);
  await on('my-lucky-bonus', false);
  assert.equal((await call('PUT', `${M()}/my-lucky-bonus/mine`, T.tom, { on: true })).status, 409);
  r = await roll('jess', '/roll d20 attack');
  assert.equal(r.total, r.terms[0].dice[0], 'the GM turning it off stops it for everyone');
});

test('TestModEditor_EditingAShippedRuleMakesTheWorldsCopy', async () => {
  await on('gritty-rests');
  const f = (await ok('GET', `${M()}/gritty-rests/file`, T.gm)).file;
  // Only the short rest is gritty now: the editor's switch changes the preset; the copy takes the original's place.
  const saved = await ok('PUT', `${M()}/gritty-rests/file`, T.gm, { mod: { ...f, hooks: [{ id: 'camp', on: 'roll', if: { word: 'camp' }, do: [{ chat: '{name} sets up camp' }] }] } });
  assert.equal(saved.id, 'gritty-rests-edit');
  assert.equal(saved.copiedFrom, 'gritty-rests');
  assert.equal(saved.name, 'Gritty realism rests (edited)');
  const list = (await ok('GET', M(), T.gm)).mods;
  assert.equal(list.find((m: any) => m.id === 'gritty-rests').enabled, false);
  assert.equal(list.find((m: any) => m.id === 'gritty-rests-edit').enabled, true);
  assert.equal((await settings()).restLength, 'gritty', 'the copy carries the switch');
  // Editing the copy again replaces it in place; a new switch value applies at once.
  const again = await ok('PUT', `${M()}/gritty-rests-edit/file`, T.gm, { mod: { ...f, id: 'gritty-rests-edit', name: 'My rests', presets: { restLength: 'standard' } } });
  assert.equal(again.id, 'gritty-rests-edit');
  assert.equal((await settings()).restLength, 'standard');
  assert.equal((await call('PUT', `${M()}/gritty-rests-edit/file`, T.gm, { mod: { ...f, id: 'other-id' } })).status, 400);
  assert.equal((await call('PUT', `${M()}/gritty-rests-edit/file`, T.gm, { mod: { ...f, id: 'gritty-rests-edit', hooks: [{ id: 'x', on: 'nope', do: [] }] } })).status, 400);
  assert.equal((await call('PUT', `${M()}/gritty-rests-edit/file`, T.jess, { mod: f })).status, 403);
  await ok('DELETE', `${M()}/gritty-rests-edit`, T.gm);
  // No chat model in tests: the assistant says so plainly.
  const ask = await call('POST', `${M()}/bloodied/ask`, T.gm, { request: 'also tag Bloodied for 2 rounds' });
  assert.equal(ask.status, 409);
  assert.match(JSON.stringify(ask.body), /No chat model/);
});

test('hook check: a roll bonus with no if, and unknown {placeholders}, are errors', async () => {
  const { checkHooks } = await import('../src/features/mods/hooks.ts');
  const no = () => false;
  const a = checkHooks([{ id: 'flank', on: 'roll', do: [{ bonus: 2 }] }], no, no);
  assert.ok(a.errors.some((e) => e.includes('every roll')));
  const b = checkHooks([{ id: 'flank', on: 'roll', if: { word: 'flank' }, do: [{ chat: 'Flanking: +{option:bonus} for {name}' }] }], no, no);
  assert.ok(b.errors.some((e) => e.includes('{option:bonus}')));
  const c = checkHooks([{ id: 'flank', on: 'roll', if: { word: 'flank' }, do: [{ bonus: '$bonus' }, { chat: '{name} flanks for +{bonus}' }] }], (k) => k === 'bonus', no);
  assert.deepEqual(c.errors, []);
});
