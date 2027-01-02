// Battle simulator (features/dryrun: arena, roster, run): the rules the fights follow, creatures read from stat blocks,
// heroes read from sheets, and the GM-only routes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { run } from '../src/core/db.ts';
import { averageDice, fight, simulateArena, type Battle, type Unit } from '../src/features/dryrun/arena.ts';
import { creatureFrom, damageIn, spellPower } from '../src/features/dryrun/roster.ts';
import { cleanBattle, knobNow, runMany, tactics, tweak } from '../src/features/dryrun/run.ts';
import { srd } from '../src/features/spells/store.ts';

const hero = (o: Partial<Unit> = {}): Unit => ({ id: 'h', name: 'Hero', side: 'party', ac: 15, hp: 40, speed: 30, powers: [{ name: 'Sword', kind: 'attack', toHit: 5, range: 5, dmg: [{ dice: '1d8+3', type: 'slashing' }] }], ...o });
const beast = (o: Partial<Unit> = {}): Unit => ({ id: 'b', name: 'Beast', side: 'foe', ac: 13, hp: 40, speed: 30, powers: [{ name: 'Claw', kind: 'attack', toHit: 5, range: 5, dmg: [{ dice: '1d8+3', type: 'slashing' }] }], ...o });
const on = (units: Unit[], o: Partial<Battle> = {}): Battle => ({ field: { cols: 20, rows: 12 }, units, ...o });

test('TestDryRun_ArenaSameSeedSameFight', () => {
  const b = on([hero(), beast({ ac: 15 })]);
  assert.deepEqual(fight(b, 5, true), fight(b, 5, true));
  assert.notDeepEqual(fight(b, 5, true).log, fight(b, 6, true).log);
  const o = simulateArena(b, 400);
  assert.ok(o.win > 35 && o.win < 65, `even sides, even odds: ${o.win}`);
  assert.equal(Math.round(o.win + o.lose + o.left + o.unfinished), 100);
  assert.equal(fight(b, o.watch.best).outcome, 'party');
  assert.equal(fight(b, o.watch.worst).outcome, 'foes');
});

test('TestDryRun_ArenaDamageMatchesTheMath', () => {
  // +5 against AC 13 hits on 8 to 20 (13 of 20), one of them a critical that doubles the dice.
  const o = simulateArena(on([hero({ at: [5, 5] }), beast({ at: [6, 5], hp: 9999, powers: [{ name: 'Nothing', kind: 'attack', toHit: -10, range: 5, dmg: [] }] })], { maxRounds: 10 }), 600);
  const perTurn = o.units[0].dealt / 10, want = (13 / 20) * 7.5 + (1 / 20) * 4.5;
  assert.ok(Math.abs(perTurn - want) < 0.25, `${perTurn} a turn, expected about ${want}`);
});

test('TestDryRun_ArenaImmunityWardsAndHeight', () => {
  const immune = simulateArena(on([hero(), beast({ immune: ['slashing'] })]), 60);
  assert.equal(immune.units[0].dealt, 0, 'immune takes nothing');
  const mage = hero({ mana: 99, spellMod: 4, powers: [{ name: 'Bolt', kind: 'save', spell: 2, mana: 1, save: 'dex', dc: 15, range: 90, dmg: [{ dice: '4d6', type: 'fire' }] }] });
  assert.equal(simulateArena(on([mage, beast({ ward: [{ within: 120, stops: 2 }] })]), 60).units[0].dealt, 0, 'the ward stops 2nd level');
  assert.ok(simulateArena(on([mage, beast({ ward: [{ within: 120, stops: 1 }] })]), 60).units[0].dealt > 0, 'and lets it through when it only stops 1st');
  const high = simulateArena(on([hero(), beast({ fly: true, hover: 10, powers: [{ name: 'Lash', kind: 'attack', toHit: 5, range: 15, dmg: [{ dice: '1d8+3', type: 'force' }] }] })]), 60);
  assert.equal(high.win, 0, 'a sword cannot reach 10 feet up');
});

test('TestDryRun_ArenaWallsStopWalkersNotGhosts', () => {
  const walls = Array.from({ length: 12 }, (_, y) => `10,${y}`);
  const field = { cols: 20, rows: 12, walls };
  const shut = simulateArena({ field, units: [hero({ at: [3, 5] }), beast({ at: [16, 5] })] }, 40);
  assert.equal(shut.unfinished, 100, 'nobody gets through a full wall');
  const ghost = { field, units: [hero({ at: [3, 5] }), beast({ at: [16, 5], phases: true })] };
  assert.ok(simulateArena(ghost, 40).units[0].taken > 0, 'a ghost does');
  const inWall = new Set(walls);
  for (let seed = 1; seed < 15; seed++) for (const e of fight(ghost, seed, true).log) if (e.kind === 'move') { const [x, y] = e.path!.at(-1)!; assert.ok(!inWall.has(`${x},${y}`), 'and never stops inside'); }
});

test('TestDryRun_ArenaTraitsChangeTheOdds', () => {
  const win = (b: Battle) => simulateArena(b, 400).win;
  const wolves = (pack: boolean) => on([hero({ hp: 60 }), ...[1, 2, 3].map((n) => beast({ id: `w${n}`, name: `Wolf ${n}`, hp: 11, packTactics: pack }))]);
  assert.ok(win(wolves(true)) < win(wolves(false)), 'pack tactics helps the pack');
  const caster = (mr: boolean) => on([hero({ mana: 99, powers: [{ name: 'Burst', kind: 'save', spell: 1, mana: 1, save: 'dex', dc: 14, range: 60, dmg: [{ dice: '3d6', type: 'fire' }] }] }), beast({ magicResistance: mr })]);
  assert.ok(win(caster(true)) < win(caster(false)), 'so does Magic Resistance');
  // Legendary actions work without a leader, and the fight goes on until every foe is down.
  const legend = simulateArena(on([hero({ hp: 200 }), beast({ legendary: 3, powers: [...beast().powers, { name: 'Tail', kind: 'attack', cost: 'legendary', points: 1, toHit: 5, range: 5, dmg: [{ dice: '1d6', type: 'bludgeoning' }] }] }), beast({ id: 'c', name: 'Cub', hp: 5 })]), 50);
  assert.ok(legend.units[1].by.find((p) => p.name === 'Tail')!.uses > 0);
  assert.ok(fight(on([hero({ hp: 400 }), beast({ leader: true, hp: 1 }), beast({ id: 'c', hp: 60 })]), 3).tally.c.hpLeft === 0, 'the last foe has to fall too');
  const mixed = beast({ powers: [{ name: 'Both', kind: 'attack', range: 5, combo: [{ power: 'Claw', hits: 2 }, { power: 'Bite', hits: 1 }], dmg: [] }, beast().powers[0], { name: 'Bite', kind: 'attack', toHit: 5, range: 5, dmg: [{ dice: '1d10', type: 'piercing' }] }] });
  const m = simulateArena(on([hero({ hp: 200 }), mixed]), 40).units[1].by;
  assert.ok(['Claw', 'Bite'].every((n) => m.find((p) => p.name === 'Both') && fight(on([hero({ hp: 200 }), mixed]), 2).tally.b.by[n] > 0), 'a mixed Multiattack makes both attacks');
});

test('TestDryRun_CreatureFromStatBlock', () => {
  const srd2014 = JSON.parse(fs.readFileSync(new URL('../src/features/modules/data/srd-2014.json', import.meta.url), 'utf8')).terms.filter((t: any) => t.kind === 'monster');
  const get = (n: string) => srd2014.find((t: any) => t.term === n);
  const troll = get('Troll');
  for (const data of [troll.data, null]) {
    const { unit } = creatureFrom('Troll', troll.text, data);
    assert.deepEqual([unit.ac, unit.hp, unit.size, unit.speed, unit.regen], [15, 84, 2, 30, 10], data ? 'from the data' : 'from the page text');
    assert.deepEqual(unit.powers[0].combo, [{ power: 'Bite', hits: 1 }, { power: 'Claw', hits: 2 }]);
  }
  const dragon = creatureFrom('Adult Red Dragon', get('Adult Red Dragon').text, get('Adult Red Dragon').data).unit;
  assert.ok(dragon.fly && dragon.immune!.includes('fire') && dragon.resistances === 3 && dragon.legendary === 3);
  const breath = dragon.powers.find((p) => p.name === 'Fire Breath')!;
  assert.deepEqual([breath.save, breath.dc, breath.half, breath.recharge, averageDice(breath.dmg![0].dice)], ['dex', 21, true, 5, 63]);
  assert.ok(creatureFrom('Ghost', get('Ghost').text, get('Ghost').data).unit.phases);
  // Every creature in the book makes a battle the simulator accepts.
  for (const t of srd2014) { const { unit } = creatureFrom(t.term, t.text, t.data); assert.ok(unit.powers.some((p) => p.kind !== 'heal'), t.term); cleanBattle(on([hero(), unit])); }
  // Nothing to read: numbers from a usual creature, and it says so.
  const bare = creatureFrom('Mystery', '', null, { hp: 80 });
  assert.equal(bare.unit.hp, 80);
  assert.ok(bare.notes.some((n) => /No AC/.test(n)) && bare.notes.some((n) => /No attack/.test(n)));
  assert.deepEqual(damageIn('Hit: 13 (1d10 + 8) Slashing damage plus 5 (2d4) Fire damage.'), [{ dice: '1d10+8', type: 'slashing' }, { dice: '2d4', type: 'fire' }]);
});

test('TestDryRun_SpellsBecomePowers', () => {
  const spell = (n: string) => srd().spells.find((s) => s.name === n)!;
  const as = (n: string, level = 5) => spellPower(spell(n), { dc: 15, hit: 7, mod: 4, level, costs: [0, 2, 3, 5, 6, 7, 9, 11, 13, 15] });
  assert.deepEqual(as('Fireball'), { name: 'Fireball', spell: 3, mana: 5, kind: 'save', save: 'dex', dc: 15, dmg: [{ dice: '8d6', type: 'fire' }], range: 150, half: true, area: 20 });
  assert.equal(as('Fire Bolt', 11)!.dmg![0].dice, '3d10');
  assert.equal(as('Scorching Ray')!.hits, 3);
  assert.deepEqual([as('Healing Word')!.heal, as('Healing Word')!.cost, as('Cure Wounds')!.range], ['2d4+4', 'bonus', 5]);
  assert.equal(as('Hold Person')!.condition, 'stunned');
  assert.equal(as('Spirit Guardians')!.sustain, true);
  assert.equal(as('Mage Hand'), null);
});

test('TestDryRun_KnobsAndTactics', async () => {
  const b = on([hero({ hp: 80 }), beast(), beast({ id: 'b~2', name: 'Beast 2' })]);
  assert.deepEqual([knobNow(b, 'b', 'count'), knobNow(b, 'b', 'hp'), knobNow(b, 'b', 'toHit')], [2, 40, 5]);
  assert.ok(tweak(b, 'b', 'hp', 90).units.slice(1).every((u) => u.hp === 90), 'copies change together');
  const four = tweak(b, 'b', 'count', 4).units.filter((u) => u.side === 'foe');
  assert.equal(new Set(four.map((u) => u.id)).size, 4);
  assert.equal(averageDice(tweak(b, 'b', 'damage', 200).units[1].powers[0].dmg![0].dice), 15.5, '7.5 doubled, rounded to a whole number');
  assert.ok((await runMany(tweak(b, 'b', 'count', 4), 200)).win < (await runMany(tweak(b, 'b', 'count', 1), 200)).win);
  const ways = await tactics(b, 'b', 60);
  assert.ok(ways.length >= 4 && ways.every((w, i) => !i || w.win >= ways[i - 1].win), 'the way that hurts the party most comes first');
});

test('TestDryRun_BadBattlesSayWhy', () => {
  const bad = (v: unknown, re: RegExp) => assert.throws(() => cleanBattle(v), re);
  bad(null, /Send battle/);
  bad(on([beast()]), /party/);
  bad(on([hero()]), /no creature/);
  bad(on([hero(), beast({ id: 'h' })]), /share the id/);
  bad(on([hero(), beast({ powers: [] })]), /no attack/);
  bad(on([hero(), beast({ powers: [{ name: 'Odd', kind: 'attack', range: 5, toHit: 1, dmg: [{ dice: 'lots', type: 'fire' }] }] })]), /not dice/);
  bad(on(Array.from({ length: 41 }, (_, i) => beast({ id: `b${i}` }))), /Up to 40/);
  const c = cleanBattle({ field: { cols: 9999, rows: 'x', walls: ['1,1', 'oops'] }, units: [hero({ hp: 1e9 }), beast()] });
  assert.deepEqual([c.field, c.units[0].hp], [{ cols: 60, rows: 20, walls: ['1,1'] }, 9999]);
});

// ---- the routes ----

let base = '', server: any, tmp = '', W = '', deps: any;
const T: Record<string, string> = {}, ID: Record<string, string> = {};
async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => { const r = await call(method, url, token, body); assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-arena-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Arenaford', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const jess = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' });
  T.jess = jess.token; ID.jess = jess.account?.id ?? (await ok('GET', '/api/me', T.jess)).account.id;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestDryRun_ArenaRoutes', async () => {
  const D = `/api/worlds/${W}/dryrun/arena`;
  assert.equal((await call('GET', `${D}/setup`, T.gm)).status, 409, 'off until the GM turns it on');
  await ok('PUT', `/api/worlds/${W}/mods/encounter-dry-run/enabled`, T.gm, { on: true });
  for (const [m, p] of [['GET', 'setup'], ['GET', 'creatures'], ['GET', 'creature?name=Ogre'], ['POST', 'read'], ['POST', 'run'], ['POST', 'replay'], ['POST', 'sweep'], ['POST', 'tactics'], ['POST', 'ask']]) assert.equal((await call(m, `${D}/${p}`, T.jess, m === 'POST' ? {} : undefined)).status, 403, `${p} is GM only`);

  // A bare sheet says what was guessed; a filled one is used.
  const bare = await ok('GET', `${D}/setup`, T.gm);
  assert.equal(bare.battle.units[0].name, 'Jessamine');
  assert.ok(bare.notes.pc1.some((n: string) => /hit points/.test(n)) && bare.notes.pc1.some((n: string) => /No weapon/.test(n)));
  run(deps.db, 'INSERT OR REPLACE INTO spells_chars (world_id, account_id, class, level, abilities, casting_ability, updated_at) VALUES (?,?,?,?,?,?,?)', W, ID.jess, 'Wizard', 9, JSON.stringify({ str: 8, dex: 14, con: 14, int: 18, wis: 12, cha: 10 }), 'int', new Date().toISOString());
  for (const id of ['srd:fireball', 'srd:mage-hand']) run(deps.db, 'INSERT INTO spells_known (world_id, account_id, spell_id, how, at) VALUES (?,?,?,?,?)', W, ID.jess, id, 'gm', new Date().toISOString());
  await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Ogre 1', monster: true, initiative: 5, hp: 50, maxHp: 50 });
  await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Ogre 2', monster: true, initiative: 4, hp: 50, maxHp: 50 });
  const s = await ok('GET', `${D}/setup`, T.gm);
  const jess = s.battle.units[0], ogres = s.battle.units.slice(1);
  const ball = jess.powers.find((p: any) => p.name === 'Fireball');
  assert.deepEqual([ball.dc, jess.mana, jess.style.stand, jess.saves.int], [16, 57, 'ranged', 4]);
  assert.ok(s.notes.pc1.some((n: string) => /Mage Hand/.test(n)));
  assert.deepEqual(ogres.map((u: any) => [u.id, u.name, u.hp]), [['foe-ogre', 'Ogre 1', 50], ['foe-ogre~2', 'Ogre 2', 50]]);

  const odds = await ok('POST', `${D}/run`, T.gm, { battle: s.battle, runs: 60 });
  assert.equal(odds.runs, 60);
  const film = await ok('POST', `${D}/replay`, T.gm, { battle: s.battle, seed: odds.watch.typical });
  assert.ok(film.log.length > 5 && film.log.some((e: any) => e.path));
  const sweep = await ok('POST', `${D}/sweep`, T.gm, { battle: s.battle, unit: 'foe-ogre', knob: 'count', values: [0, 1, 4], runs: 60 });
  assert.deepEqual([sweep.now, sweep.points[0].win], [2, 100]);
  assert.ok(sweep.points[1].win >= sweep.points[2].win);
  assert.equal((await call('POST', `${D}/sweep`, T.gm, { battle: s.battle, unit: 'foe-ogre', knob: 'charm', values: [1, 2] })).status, 400);
  assert.equal((await call('POST', `${D}/run`, T.gm, { battle: { units: [] } })).status, 400);
  assert.equal((await ok('GET', `${D}/creature?name=ogre`, T.gm)).unit.name, 'Ogre');
  assert.equal((await call('GET', `${D}/creature?name=Nobody`, T.gm)).status, 404);
  assert.ok((await ok('GET', `${D}/creatures?q=ogre`, T.gm)).creatures.some((c: any) => c.name === 'Ogre'));
  assert.ok((await ok('POST', `${D}/tactics`, T.gm, { battle: s.battle, unit: 'foe-ogre', runs: 20 })).ways.length >= 4);

  const asked = await ok('POST', `${D}/ask`, T.gm, { creature: 'Ogre', count: 2, runs: 80, versions: [{ label: 'Tougher', changes: { hp: 200, damage: 200 } }] });
  assert.equal(asked.versions.length, 2);
  assert.ok(asked.versions[1].partyWins <= asked.versions[0].partyWins);
  assert.deepEqual(asked.versions[1].changed, ['Hit points 68 to 200', 'Damage, percent 100 to 200']);
});
