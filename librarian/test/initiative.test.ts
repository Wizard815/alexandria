// Initiative rolls with a crit check: the roll maths with a fixed RNG, the
// "Crit?" prompt only on a natural 20 or 1 in that mode, the turn order for
// each crit effect, and a player rolling only for their own character.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { one, run } from '../src/core/db.ts';
import { dice } from '../src/features/initiative/index.ts';
import { EDGE_HIGH, EDGE_LOW, asksAfterRoll, edgeEffects, parseMod, rankFor, rollInit, sortOrder } from '../src/features/initiative/roll.ts';

let base = '';
let server: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const I = () => `/api/worlds/${W}/initiative`;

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
/** An RNG that gives this d20 face. */
const face = (n: number) => () => (n - 1) / 20 + 0.01;
const order = async () => (await ok('GET', `/api/worlds/${W}/live/combat`, T.gm)).combatants.map((x: any) => x.name);
const clear = async () => { for (const x of (await ok('GET', `/api/worlds/${W}/live/combat`, T.gm)).combatants) await ok('DELETE', `/api/worlds/${W}/live/combatants/${x.id}`, T.gm); await ok('PUT', `/api/worlds/${W}/live/combat`, T.gm, { active: false, round: 1, turn: 0 }); };
const add = async (name: string, extra: Record<string, unknown> = {}) => (await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name, monster: true, ...extra })).id as string;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-initiative-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Dicehold', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name === 'jess' ? 'Jessamine' : 'Tomas' });
    T[name] = j.token;
    ID[name] = j.account.id;
  }
});

after(() => { dice.rng = Math.random; server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestInitiative_RollMathsWithAFixedRng', () => {
  assert.deepEqual(rollInit(2, face(15)), { d20: 15, mod: 2, total: 17, text: '17 (d20 15 +2)' });
  assert.deepEqual(rollInit(-1, face(10)), { d20: 10, mod: -1, total: 9, text: '9 (d20 10 -1)' });
  assert.deepEqual(rollInit(0, face(20)), { d20: 20, mod: 0, total: 20, text: '20 (d20 20 +0)' });
  // Unknown modifier: the bare d20.
  assert.deepEqual(rollInit(null, face(1)), { d20: 1, mod: null, total: 1, text: '1 (d20 1)' });
  // The edges of the RNG still give 1 and 20.
  assert.equal(rollInit(null, () => 0).d20, 1);
  assert.equal(rollInit(null, () => 0.999999).d20, 20);
  // Every face turns up, and only 1..20.
  const seen = new Set<number>();
  for (let i = 0; i < 2000; i++) seen.add(rollInit(null, () => i / 2000).d20);
  assert.deepEqual([...seen].sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.deepEqual(['+2', '2', '-1', '−3', ' +0 ', 'x', '', '+2d'].map(parseMod), [2, 2, -1, -3, 0, null, null, null]);
});

test('TestInitiative_PromptOnlyOnANatural20Or1InThatMode', () => {
  for (let f = 1; f <= 20; f++) {
    assert.equal(asksAfterRoll('natural', f), f === 1 || f === 20, `natural mode, face ${f}`);
    assert.equal(asksAfterRoll('manual', f), false, 'manual mode asks from the Crit? switch, not after a roll');
    assert.equal(asksAfterRoll('off', f), false);
  }
});

test('TestInitiative_SortOrderForEachEffect', () => {
  // A: 18. B: a natural 20 for 14 in all. C: a natural 1 for 21 in all. D: 10, no crit.
  const base = [{ name: 'A', initiative: 18, crit: null }, { name: 'B', initiative: 14, crit: 'high' }, { name: 'C', initiative: 21, crit: 'low' }, { name: 'D', initiative: 10, crit: null }] as const;
  const sorted = (effect: 'mark' | 'order' | 'edge') => sortOrder(base.map((x) => ({ ...x, init_rank: rankFor(effect, x.crit) }))).map((x) => x.name);
  assert.deepEqual(sorted('mark'), ['C', 'A', 'B', 'D'], 'a mark leaves the order by total');
  assert.deepEqual(sorted('order'), ['B', 'A', 'D', 'C'], 'a natural 20 goes first, a natural 1 last');
  assert.deepEqual(sorted('edge'), ['C', 'A', 'B', 'D'], 'advantage / off guard leaves the order by total');
  const fx = edgeEffects([{ name: 'Prone' }], 'b', 'edge', 'high');
  assert.deepEqual(fx, [{ name: 'Prone' }, { name: EDGE_HIGH, until: { of: 'b', at: 'end', skip: false } }]);
  assert.deepEqual(edgeEffects(fx, 'b', 'edge', 'low'), [{ name: 'Prone' }, { name: EDGE_LOW, until: { of: 'b', at: 'start' } }], 'a changed crit swaps the condition');
  assert.deepEqual(edgeEffects(fx, 'b', 'edge', null), [{ name: 'Prone' }], 'a cleared crit takes it off');
  assert.deepEqual(edgeEffects([{ name: 'Prone' }], 'b', 'mark', 'high'), [{ name: 'Prone' }], 'only the edge effect adds conditions');
});

test('TestInitiative_RollButtonAndTheHouseRule', async () => {
  await clear();
  // Rule off: the Roll button works, but nothing asks.
  dice.rng = face(20);
  const off = await ok('POST', `${I()}/roll`, T.gm, { name: 'Dock thug' });
  assert.equal(off.d20, 20);
  assert.equal(off.ask, false);
  assert.deepEqual(await ok('GET', I(), T.gm), { on: false, mode: 'off', effect: 'mark' });

  const mods = await ok('GET', `/api/worlds/${W}/mods`, T.gm);
  const rule = mods.mods.find((m: any) => m.id === 'initiative-crits');
  assert.ok(rule, 'the rule ships from mods/initiative-crits.alxmod.json');
  assert.equal(rule.feature, 'initiative');
  await ok('PUT', `/api/worlds/${W}/mods/initiative-crits/enabled`, T.gm, { on: true });
  assert.deepEqual(await ok('GET', I(), T.jess), { on: true, mode: 'natural', effect: 'mark' });

  // Natural mode: the prompt comes up on a 20 and a 1, never on anything else.
  const thug = await add('Dock thug', { initiative: 5 });
  for (const [f, asks] of [[20, true], [1, true], [12, false], [19, false], [2, false]] as const) {
    dice.rng = face(f);
    const r = await ok('POST', `${I()}/roll`, T.gm, { combatant: thug });
    assert.equal(r.ask, asks, `face ${f}`);
    assert.equal(r.combatant.ask, asks, 'the prompt waits on the combatant until the GM answers');
    assert.equal(r.combatant.initiative, f, 'an unknown creature rolls a bare d20');
    assert.equal(r.combatant.text, `${f} (d20 ${f})`);
  }
  // Manual mode: no prompt after a roll; the GM sets the crit from the Crit? switch.
  await ok('PUT', `/api/worlds/${W}/mods/initiative-crits/options`, T.gm, { options: { critMode: 'manual' } });
  dice.rng = face(20);
  assert.equal((await ok('POST', `${I()}/roll`, T.gm, { combatant: thug })).ask, false);
  const marked = await ok('PUT', `${I()}/${thug}`, T.gm, { crit: 'high' });
  assert.equal(marked.combatant.crit, 'high');
  // Players see the mark in the turn order.
  const pv = await ok('GET', `/api/worlds/${W}/live/combat`, T.jess);
  assert.equal(pv.combatants.find((x: any) => x.id === thug).crit, 'high');
  // A new roll clears the old crit.
  dice.rng = face(9);
  assert.equal((await ok('POST', `${I()}/roll`, T.gm, { combatant: thug })).combatant.crit, null);
  await ok('PUT', `/api/worlds/${W}/mods/initiative-crits/options`, T.gm, { options: { critMode: 'natural' } });

  // Roll all: monsters and NPCs, player characters only when asked, never one the player rolled.
  const jessC = (await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Jessamine', accountId: ID.jess, initiative: 3 })).id;
  dice.rng = face(20);
  const all1 = await ok('POST', `${I()}/roll-all`, T.gm, {});
  assert.deepEqual(all1.rolled.map((x: any) => x.combatant.id), [thug]);
  assert.deepEqual(all1.asks, [thug]);
  const all2 = await ok('POST', `${I()}/roll-all`, T.gm, { pcs: true });
  assert.deepEqual(all2.rolled.map((x: any) => x.combatant.id).sort(), [thug, jessC].sort());
  // Dismissing the prompt leaves no crit.
  const dis = await ok('PUT', `${I()}/${thug}`, T.gm, { dismiss: true });
  assert.equal(dis.combatant.ask, false);
  assert.equal(dis.combatant.crit, null);
  await clear();
});

test('TestInitiative_TurnOrderForEachEffect', async () => {
  await clear();
  const setEffect = (critEffect: string) => ok('PUT', `/api/worlds/${W}/mods/initiative-crits/options`, T.gm, { options: { critEffect } });
  const a = await add('Archer', { initiative: 18 });
  const b = await add('Brute', { initiative: 0 });
  const c = await add('Cultist', { initiative: 0 });
  const d = await add('Dog', { initiative: 10 });
  // Rolls kept from the add form: Brute a natural 20 for 14, Cultist a natural 1 for 21.
  assert.equal((await ok('PUT', `${I()}/${b}`, T.gm, { d20: 20, mod: -6 })).combatant.text, '14 (d20 20 -6)');
  assert.equal((await ok('PUT', `${I()}/${c}`, T.gm, { d20: 1, mod: 20 })).combatant.text, '21 (d20 1 +20)');
  const crits = async () => { await ok('PUT', `${I()}/${b}`, T.gm, { crit: 'high' }); await ok('PUT', `${I()}/${c}`, T.gm, { crit: 'low' }); };

  await setEffect('mark');
  await crits();
  assert.deepEqual(await order(), ['Cultist', 'Archer', 'Brute', 'Dog']);

  await setEffect('order');
  await crits();
  assert.deepEqual(await order(), ['Brute', 'Archer', 'Dog', 'Cultist']);
  // Whose turn it is follows the same order.
  await ok('PUT', `/api/worlds/${W}/live/combat`, T.gm, { active: true, round: 1, turn: 0 });
  const next = await ok('POST', `/api/worlds/${W}/live/combat/next`, T.gm);
  assert.equal(next.combatants[next.turn % next.combatants.length].name, 'Archer');
  await ok('PUT', `/api/worlds/${W}/live/combat`, T.gm, { active: false, round: 1, turn: 0 });

  await setEffect('edge');
  await crits();
  let gm = await ok('GET', `/api/worlds/${W}/live/combat`, T.gm);
  assert.deepEqual(gm.combatants.map((x: any) => x.name), ['Cultist', 'Archer', 'Brute', 'Dog'], 'edge keeps the order by total');
  const fx = (name: string) => gm.combatants.find((x: any) => x.name === name).effects.map((e: any) => e.name);
  assert.deepEqual(fx('Brute'), [EDGE_HIGH]);
  assert.deepEqual(fx('Cultist'), [EDGE_LOW]);
  assert.deepEqual(fx('Archer'), []);
  // Off guard clears at the start of their turn: the Cultist goes first, so it ends as the fight starts.
  gm = await ok('PUT', `/api/worlds/${W}/live/combat`, T.gm, { active: true, round: 1, turn: 0 });
  assert.deepEqual(fx('Cultist'), []);
  assert.deepEqual(fx('Brute'), [EDGE_HIGH]);
  // The advantage lapses at the end of the Brute's first turn: Cultist -> Archer -> Brute -> Dog.
  await ok('POST', `/api/worlds/${W}/live/combat/next`, T.gm);
  await ok('POST', `/api/worlds/${W}/live/combat/next`, T.gm);
  gm = await ok('POST', `/api/worlds/${W}/live/combat/next`, T.gm);
  assert.deepEqual(fx('Brute'), [], 'gone once its turn ended');
  // The marks stay for the whole encounter.
  assert.equal(gm.combatants.find((x: any) => x.name === 'Brute').init_crit, 'high');
  assert.equal(gm.combatants.find((x: any) => x.name === 'Cultist').init_crit, 'low');
  void a; void d;
  await setEffect('mark');
  await clear();
});

test('TestInitiative_PlayerRollsOnlyForTheirOwnCharacter', async () => {
  await clear();
  // Jess's sheet says Initiative +3.
  run(deps.db, `INSERT INTO sheets (world_id, account_id, conditions, modules, updated_at) VALUES (?, ?, '[]', ?, ?)
    ON CONFLICT (world_id, account_id) DO UPDATE SET modules = excluded.modules`, W, ID.jess, JSON.stringify([{ id: 'stats', type: 'stats', title: 'Stats', wide: false, private: false, collapsed: false, data: { entries: [{ id: 's1', label: 'Initiative', value: '+3' }] } }]), new Date().toISOString());
  // Not in the fight yet: nothing to roll.
  assert.deepEqual(await ok('GET', `${I()}/mine`, T.jess), { combatant: null, canRoll: false });
  assert.equal((await call('POST', `${I()}/mine/roll`, T.jess)).status, 404);
  const jessC = (await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Jessamine', accountId: ID.jess, initiative: 0 })).id;
  const tomC = (await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Tomas', accountId: ID.tom, initiative: 0 })).id;
  const goblin = await add('Goblin', { initiative: 7 });
  const mine = await ok('GET', `${I()}/mine`, T.jess);
  assert.equal(mine.combatant.id, jessC);
  assert.equal(mine.canRoll, true);

  dice.rng = face(10);
  const r = await ok('POST', `${I()}/mine/roll`, T.jess, { combatant: tomC });
  assert.equal(r.combatant.id, jessC, 'a combatant in the body is ignored: the server rolls for the caller');
  assert.equal(r.text, '13 (d20 10 +3)', 'the modifier comes from her sheet');
  // Once only.
  assert.equal((await call('POST', `${I()}/mine/roll`, T.jess)).status, 409);
  assert.equal((await ok('GET', `${I()}/mine`, T.jess)).canRoll, false);
  // The GM routes refuse a player: no rolling for someone else, no crits, no Roll all.
  assert.equal((await call('POST', `${I()}/roll`, T.jess, { combatant: tomC })).status, 403);
  assert.equal((await call('POST', `${I()}/roll`, T.jess, { combatant: goblin })).status, 403);
  assert.equal((await call('PUT', `${I()}/${tomC}`, T.jess, { d20: 20 })).status, 403);
  assert.equal((await call('PUT', `${I()}/${jessC}`, T.jess, { crit: 'high' })).status, 403);
  assert.equal((await call('POST', `${I()}/roll-all`, T.jess, { pcs: true })).status, 403);
  // Tom's own roll is untouched and still his to make.
  const tom = await ok('GET', `${I()}/mine`, T.tom);
  assert.equal(tom.combatant.id, tomC);
  assert.equal(tom.canRoll, true);
  assert.equal(tom.combatant.d20, null);
  // A player's own roll is never re-rolled by Roll all.
  dice.rng = face(4);
  const all = await ok('POST', `${I()}/roll-all`, T.gm, { pcs: true });
  assert.deepEqual(all.rolled.map((x: any) => x.combatant.id).sort(), [tomC, goblin].sort());
  assert.equal((await ok('GET', `${I()}/mine`, T.jess)).combatant.initiative, 13);
  // A hidden character is not shown to its player either.
  await ok('PATCH', `/api/worlds/${W}/live/combatants/${tomC}`, T.gm, { hidden: true });
  assert.deepEqual(await ok('GET', `${I()}/mine`, T.tom), { combatant: null, canRoll: false });
  await clear();
});

test('TestInitiative_PlayerTapsTheTableRoll', async () => {
  await clear();
  run(deps.db, `INSERT INTO sheets (world_id, account_id, conditions, modules, updated_at) VALUES (?, ?, '[]', ?, ?)
    ON CONFLICT (world_id, account_id) DO UPDATE SET modules = excluded.modules`, W, ID.jess, JSON.stringify([{ id: 'stats', type: 'stats', title: 'Stats', wide: false, private: false, collapsed: false, data: { entries: [{ id: 's1', label: 'Initiative', value: '+3' }] } }]), new Date().toISOString());
  await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Jessamine', accountId: ID.jess, initiative: 0 });
  assert.equal((await ok('GET', `${I()}/mine`, T.jess)).mod, 3, 'the bonus shows before the roll');
  assert.equal((await call('POST', `${I()}/mine/roll`, T.jess, { d20: 21 })).status, 400);
  const r = await ok('POST', `${I()}/mine/roll`, T.jess, { d20: 17 });
  assert.equal(r.text, '20 (d20 17 +3)', 'the face rolled at the table plus the sheet bonus');
  // A one-off on top (a potion): the player's own bonus wins and the log says the sheet's.
  await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Tomas', accountId: ID.tom, initiative: 0 });
  const t = await ok('POST', `${I()}/mine/roll`, T.tom, { d20: 10, bonus: 5 });
  assert.equal(t.text, '15 (d20 10 +5)');
  assert.match(String(one<any>(deps.db, "SELECT detail FROM audit WHERE action = 'initiative.player_roll' ORDER BY rowid DESC LIMIT 1")?.detail), /sheet says/);
  await clear();
});

test('TestInitiative_PlayersFirstOption', async () => {
  await clear();
  await add('Ogre', { initiative: 15 });
  await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Jessamine', accountId: ID.jess, initiative: 15 });
  await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Tomas', accountId: ID.tom, initiative: 3 });
  const setPF = (v: string) => ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { initPlayersFirst: v });
  await setPF('off');
  assert.deepEqual(await order(), ['Jessamine', 'Ogre', 'Tomas'], 'by roll, then name');
  await add('Aboleth', { initiative: 15 });
  assert.deepEqual(await order(), ['Aboleth', 'Jessamine', 'Ogre', 'Tomas']);
  await setPF('ties');
  assert.deepEqual(await order(), ['Jessamine', 'Aboleth', 'Ogre', 'Tomas'], 'a player wins a tie');
  await setPF('always');
  assert.deepEqual(await order(), ['Jessamine', 'Tomas', 'Aboleth', 'Ogre'], 'every player first');
  await setPF('off');
  await clear();
});

test('TestCombatReveal_AcAndHealthOnlyWhenTheGmShowsThem', async () => {
  await clear();
  const ogre = await add('Ogre', { initiative: 8, hp: 40, maxHp: 59, ac: 11 });
  const seen = async (who = 'jess') => (await ok('GET', `/api/worlds/${W}/live/combat`, T[who])).combatants.find((x: any) => x.id === ogre);
  let o = await seen();
  assert.equal(o.revealedAc, undefined, 'AC hidden by default');
  assert.equal(o.health, 'Hurt', 'health as the world setting (words)');
  assert.equal((await call('PUT', `/api/worlds/${W}/combat-reveal/${ogre}`, T.jess, { ac: 'exact' })).status, 403);
  await ok('PUT', `/api/worlds/${W}/combat-reveal/${ogre}`, T.gm, { ac: 'exact', hp: 'exact' });
  o = await seen();
  assert.equal(o.revealedAc, '11');
  assert.equal(o.health, '40/59');
  await ok('PUT', `/api/worlds/${W}/combat-reveal/${ogre}`, T.gm, { ac: 'range', hp: 'max' });
  o = await seen();
  const [lo, hi] = o.revealedAc.split('–').map(Number);
  assert.ok(lo <= 11 && 11 <= hi && hi - lo === 4, `a range that holds the AC: ${o.revealedAc}`);
  assert.equal((await seen()).revealedAc, o.revealedAc, 'the range does not jump about');
  assert.equal(o.health, 'Max 59 HP');
  await ok('PUT', `/api/worlds/${W}/combat-reveal/${ogre}`, T.gm, { hp: 'bar' });
  assert.equal((await seen()).health, '68');
  await ok('PUT', `/api/worlds/${W}/combat-reveal/${ogre}`, T.gm, { ac: 'hidden', hp: 'none' });
  o = await seen();
  assert.equal(o.revealedAc, undefined);
  assert.equal(o.health, null);
  assert.equal((await call('PUT', `/api/worlds/${W}/combat-reveal/${ogre}`, T.gm, { ac: 'everything' })).status, 400);
  // Down shows for everyone.
  await ok('PATCH', `/api/worlds/${W}/live/combatants/${ogre}`, T.gm, { hp: 0 });
  assert.equal((await seen()).down, 'down');
  await clear();
});

test('TestCombatReveal_AlliesSeeEachOthersHealthWhenTheGmAllows', async () => {
  await clear();
  const tomC = (await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Tomas', accountId: ID.tom, initiative: 3, hp: 12, maxHp: 24 })).id;
  const fromJess = async () => (await ok('GET', `/api/worlds/${W}/live/combat`, T.jess)).combatants.find((x: any) => x.id === tomC);
  assert.equal((await fromJess()).health, null, 'off by default');
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { combatAllyHealth: 'bar' });
  assert.equal((await fromJess()).health, '50');
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { combatAllyHealth: 'exact' });
  assert.equal((await fromJess()).health, '12/24');
  await ok('PATCH', `/api/worlds/${W}/live/combatants/${tomC}`, T.gm, { damage: 30 });
  assert.equal((await fromJess()).down, 'dying');
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { combatAllyHealth: 'none' });
  await clear();
});
