// The turn-based fight (alexandria/fight.mjs): node --test code-mods/delve-game/test/fight.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, current, dying, fightResult, fightView, newFight, reachable, reachOf, setCond, unit } from '../alexandria/fight.mjs';
import { cleanFx, fxForPlayers } from '../alexandria/index.mjs';
import { heroStats } from '../alexandria/rules.mjs';

const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };
const hero = (id, extra = {}) => ({ id, kind: 'pc', name: id, look: 1, hp: 20, maxHp: 20, ac: 14, attack: { name: 'Longsword', hit: 5, damage: '1d8+3', from: 'sheet' }, heal: null, potions: [], ...extra });
const foe = (name, extra = {}) => ({ name, look: 2, hp: 7, ac: 12, hit: 4, damage: '1d6+2', ...extra });

test('initiative: players keep the dive roll, foes roll; highest first', () => {
  const st = newFight({ heroes: [hero('a'), hero('b')], foes: [foe('Goblin')], init: { a: 25, b: 3 }, ai: false, rng: seq(0.5) });
  assert.equal(st.order[0], 'h-a');
  assert.equal(unit(st, 'h-a').initBy, 'player');
  assert.equal(unit(st, 'f-0').initBy, 'computer');
  assert.equal(current(st).id, 'h-a');
  assert.ok(st.walls.length >= 3);
});

test('reach: melee 1, bows 16, cantrips 12', () => {
  assert.equal(reachOf({ name: 'Longsword', from: 'sheet' }), 1);
  assert.equal(reachOf({ name: 'Shortbow', from: 'sheet' }), 16);
  assert.equal(reachOf({ name: 'Fire Bolt', from: 'spell' }), 12);
});

test('a hero walks up and hits; the turn passes; won when the last foe falls', () => {
  const st = newFight({ heroes: [hero('a')], foes: [foe('Goblin', { hp: 3 })], init: { a: 30 }, ai: false, rng: seq(0.9) });
  const u = current(st);
  assert.throws(() => act(st, 'f-0', { end: true }), /turn/);
  const far = reachable(st, u, 6);
  assert.ok(far.size > 5);
  // the goblin is 10 cells away: out of reach this turn
  assert.throws(() => act(st, u.id, { attack: { target: 'f-0' } }), /reach/);
  st.units.find((x) => x.id === 'f-0').x = 5;
  st.units.find((x) => x.id === 'f-0').y = u.y;
  act(st, u.id, { attack: { target: 'f-0' } }, seq(0.9));
  assert.equal(st.status, 'won');
  assert.ok(st.log.some((l) => l.kind === 'move') && st.log.some((l) => l.kind === 'hit' || l.kind === 'crit'));
  assert.equal(fightResult(st).foes[0].down, true);
});

test("the foes' mind closes in and hits the weakest it can reach", () => {
  const st = newFight({ heroes: [hero('a', { hp: 20 }), hero('b', { hp: 4 })], foes: [foe('Orc', { hp: 15 })], init: { a: 1, b: 1 }, ai: true, rng: seq(0.95, 0.5) });
  // the orc goes first (d20 0.95 -> 20 + 1), steps in and swings at whoever is weakest in reach
  const swing = st.log.find((l) => (l.kind === 'hit' || l.kind === 'crit' || l.kind === 'miss') && l.unit === 'f-0');
  assert.ok(st.log.some((l) => l.kind === 'move' && l.unit === 'f-0'));
  if (swing) assert.equal(swing.target, 'h-b');
  assert.equal(current(st).side, 'hero');
});

test('potions: own first, then the stash; used ones are listed for the Apply card', () => {
  const st = newFight({ heroes: [hero('a', { hp: 5, potions: [{ itemId: 'itm_1', qty: 1, dice: '2d4+2' }] })], foes: [foe('Rat')], init: { a: 30 }, stash: [{ itemId: 'itm_s', qty: 1, dice: '2d4+2' }], ai: false, rng: seq(0.5) });
  act(st, 'h-a', { potion: {} });
  assert.ok(unit(st, 'h-a').hp > 5);
  assert.deepEqual(st.used, [{ itemId: 'itm_1', hero: 'a' }]);
  const r = fightResult(st);
  assert.equal(r.heroes[0].start, 5);
});

test('players do not get the foes\' numbers', () => {
  const st = newFight({ heroes: [hero('a')], foes: [foe('Rat')], ai: false, rng: seq(0.3) });
  const v = fightView(st, false);
  assert.equal(v.units.find((u) => u.id === 'f-0').opts, undefined);
  assert.ok(fightView(st, true).units.find((u) => u.id === 'f-0').opts);
});

test("players never get a foe's hit points, only how it looks", () => {
  const st = newFight({ heroes: [hero('a')], foes: [foe('Ogre', { hp: 40 })], init: { a: 30 }, ai: false, rng: seq(0.3) });
  const f = unit(st, 'f-0');
  f.seenHp = 40; // what the Combat tracker was last told
  const seen = (hp) => { f.hp = hp; return fightView(st, false).units.find((u) => u.id === 'f-0'); };
  assert.deepEqual([40, 39, 20, 10, 0].map((hp) => seen(hp).health), [4, 3, 2, 1, 0]);
  const v = seen(23);
  for (const k of ['hp', 'max', 'seenHp', 'ac', 'save', 'opts']) assert.ok(!(k in v), k);
  assert.equal(fightView(st, true).units.find((u) => u.id === 'f-0').hp, 23, 'the GM does');
});

test('a health check uses the action; 12 or more shows the foe for the rest of the fight', () => {
  const st = newFight({ heroes: [hero('a', { insight: 3 })], foes: [foe('Ogre', { hp: 40 }), foe('Rat')], init: { a: 30 }, ai: false, rng: seq(0.3) });
  const view = (id) => fightView(st, false).units.find((u) => u.id === id);
  const again = () => { while (current(st).id !== 'h-a') act(st, current(st).id, { end: true }, seq(0.3)); };
  assert.throws(() => act(st, 'h-a', { insight: { target: 'h-a' } }), /foe/);
  act(st, 'h-a', { insight: { target: 'f-0' } }, seq(0.35)); // 8 + 3 = 11
  assert.notEqual(current(st).id, 'h-a', 'the turn is used');
  assert.equal(view('f-0').hp, undefined);
  again();
  act(st, 'h-a', { insight: { target: 'f-0' } }, seq(0.4)); // 9 + 3 = 12
  assert.deepEqual([view('f-0').hp, view('f-0').max, view('f-0').ac, view('f-1').hp], [40, 40, undefined, undefined]);
  unit(st, 'f-0').hp = 31;
  assert.equal(view('f-0').hp, 31, 'it keeps up');
  again();
  assert.throws(() => act(st, 'h-a', { insight: { target: 'f-0' } }), /already/);
  assert.equal(current(st).id, 'h-a', 'asking again costs nothing');
});

test("a player gets their own hero's numbers, nobody else's, and only their own rolls", () => {
  const foes = [foe('Wolf', { hp: 60, hit: 30, rider: { cond: 'poisoned', save: 'con', dc: 17 } })];
  const caster = { spells: ['bless'], slots: { 1: 3 }, spellDc: 15, spellHit: 7, saves: { con: 4 }, medicine: 5, insight: 6 };
  const st = newFight({ heroes: [hero('a', caster), hero('b', { ...caster, hp: 9 })], foes, init: { a: 30, b: 25 }, ai: false, rng: seq(0.3) });
  Object.assign(unit(st, 'f-0'), { x: 1, y: unit(st, 'h-b').y });
  unit(st, 'h-a').x = 1;
  unit(st, 'h-a').y = unit(st, 'h-b').y + 1;
  act(st, 'h-a', { attack: { target: 'f-0' } }, seq(0.5));
  act(st, 'h-b', { attack: { target: 'f-0' } }, seq(0.5));
  act(st, 'f-0', { attack: { target: 'h-b' } }, seq(0.3)); // hits and poisons b, who rolls a save against the wolf's DC
  const v = fightView(st, false, 'a');
  const [mine, pal, wolf] = ['h-a', 'h-b', 'f-0'].map((id) => v.units.find((u) => u.id === id));
  assert.ok(mine.hp === 20 && mine.ac === 14 && mine.opts.length && mine.slots[1] === 3, 'their own is whole');
  const SEEN = ['id', 'side', 'ref', 'kind', 'name', 'look', 'x', 'y', 'init', 'down', 'fled', 'health', 'conds', 'ds'];
  for (const u of [pal, wolf]) assert.deepEqual(Object.keys(u).filter((k) => !SEEN.includes(k)), [], u.id);
  assert.ok(pal.health < 4 && pal.conds.some((c) => c.name === 'poisoned'), 'how the others look still shows');
  const rolls = v.log.filter((l) => ['hit', 'crit', 'miss', 'save'].includes(l.kind));
  assert.deepEqual(new Set(rolls.map((l) => l.unit)), new Set(['h-a', 'h-b', 'f-0']));
  for (const l of rolls) {
    assert.equal(l.total !== undefined, l.unit === 'h-a', JSON.stringify(l));
    assert.equal(l.face !== undefined, l.unit === 'h-a', JSON.stringify(l));
  }
  for (const k of ['start', 'stash', 'used']) assert.ok(v[k] === undefined, k);
  for (const k of ['"dc"', '"repeat"']) assert.ok(!JSON.stringify({ ...v, units: [pal, wolf] }).includes(k), k);
  const all = fightView(st, true);
  assert.ok(all.units.every((u) => u.hp !== undefined && u.ac) && all.log.some((l) => l.unit === 'f-0' && l.total), 'the GM gets everything');
  // someone with no hero in the fight gets nobody's numbers
  assert.ok(fightView(st, false).units.every((u) => u.hp === undefined));
});

test("a quick fight's replay gives a player their own hero's hit points only", () => {
  const fx = cleanFx({ id: 'x', kind: 'fight', foes: [{ look: 1, hp: 20 }], heroes: [{ id: 'a', look: 1, hp: 10, maxHp: 20 }, { id: 'b', look: 2, hp: 20, maxHp: 20 }], blows: [[1, 0, 0, 3, 0], [1, 0, 1, 12, 0], [0, 0, 1, 50, 2], [1, 0, 1, 0, 1]] });
  const p = fxForPlayers(fx, 'a');
  assert.deepEqual(p.heroes, [{ id: 'a', look: 1, hp: 10, maxHp: 20 }, { id: 'b', look: 2, health: 4 }]);
  assert.deepEqual(p.blows, [[1, 0, 0, 3, 0], [1, 0, 1, 12, 0, 2], [0, 0, 1, 50, 2, 4], [1, 0, 1, 0, 1]]);
});

test("a quick fight's replay gives players no foe's hit points", () => {
  const fx = cleanFx({ id: 'x', kind: 'fight', heroes: [], foes: [{ look: 1, hp: 20 }], blows: [[0, 0, 0, 10, 0], [0, 0, 0, 0, 1], [1, 0, 0, 3, 0], [0, 0, 0, 12, 4]] });
  const p = fxForPlayers(fx);
  assert.deepEqual(p.foes, [{ look: 1 }]);
  assert.deepEqual(p.blows, [[0, 0, 0, 10, 0, 2], [0, 0, 0, 0, 1], [1, 0, 0, 3, 0], [0, 0, 0, 12, 4, 0]]);
  assert.deepEqual(fxForPlayers({}), {});
});

test('Insight comes from the sheet', () => {
  assert.equal(heroStats({ character: { level: 5, prof: 3, abilities: { wis: 16 }, skills: [{ name: 'Insight' }] } }).insight, 6);
});

test('a whole fight with the mind on ends', () => {
  const st = newFight({ heroes: [hero('a'), hero('b', { attack: { name: 'Fire Bolt', hit: 5, damage: '1d10', from: 'spell' } })], foes: [foe('Goblin'), foe('Goblin'), foe('Wolf', { hp: 11 })], ai: true, rng: Math.random });
  for (let i = 0; i < 200 && st.status === 'on'; i++) {
    const u = current(st);
    if (dying(u)) { act(st, u.id, { deathSave: true }); continue; }
    const target = st.units.find((x) => x.side === 'foe' && !x.down && !x.fled);
    try { act(st, u.id, { attack: { target: target.id } }); } catch {
      // too far: walk toward it, then end the turn
      const cells = [...reachable(st, u, 6).values()].sort((p, q) => Math.abs(p.at(-1)[0] - target.x) - Math.abs(q.at(-1)[0] - target.x));
      const [x, y] = cells[0].at(-1);
      if (x !== u.x || y !== u.y) act(st, u.id, { move: [x, y] });
      act(st, u.id, { end: true });
    }
  }
  assert.notEqual(st.status, 'on');
});

// ---- 0.5: death saves, conditions, spells from the sheet ----
// act with the same dice as the fight's start (set R in each test)
let R = Math.random;
const go = (st, id, a) => act(st, id, a, R);
const put = (st, id, x, y) => { const u = unit(st, id); u.x = x; u.y = y; return u; };

/** End turns (a dying hero rolls instead) until it is `id`'s turn. */
const until = (st, id) => { for (let i = 0; i < 30 && current(st).id !== id; i++) go(st, current(st).id, dying(current(st)) ? { deathSave: true } : { end: true }); assert.equal(current(st).id, id); };

test('death saves: a hero at 0 is dying, rolls on their turn, three successes and they are stable', () => {
  const st = newFight({ heroes: [hero('a', { hp: 3 }), hero('b')], foes: [foe('Orc', { hp: 30, hit: 20, damage: '5' })], init: { a: 30, b: 2 }, ai: false, rng: seq(0.5) }); R = seq(0.5);
  until(st, 'f-0');
  put(st, 'f-0', 1, unit(st, 'h-a').y);
  go(st, 'f-0', { attack: { target: 'h-a' } });
  const a = unit(st, 'h-a');
  assert.equal(a.hp, 0);
  assert.ok(dying(a));
  assert.equal(st.status, 'on', 'b still stands');
  until(st, 'h-a');
  assert.throws(() => go(st, 'h-a', { end: true }), /death save/);
  go(st, 'h-a', { deathSave: true }); // 0.5 -> 11: a success
  assert.deepEqual(a.ds, { s: 1, f: 0 });
  for (let i = 0; i < 2; i++) { until(st, 'h-a'); go(st, 'h-a', { deathSave: true }); }
  assert.equal(a.ds.stable, true);
  assert.ok(!dying(a));
  assert.equal(fightResult(st).heroes[0].ds.stable, true);
  // a stable hero no longer takes turns
  assert.throws(() => until(st, 'h-a'));
});

test('death saves: a hit on a dying hero is a failure, from next to them a crit (two); a 20 gets them up; damage of max HP kills', () => {
  const st = newFight({ heroes: [hero('a', { hp: 0 }), hero('b')], foes: [foe('Orc', { hp: 30, hit: 20, damage: '3' })], init: { a: 30, b: 2 }, ai: false, rng: seq(0.5) }); R = seq(0.5);
  assert.ok(dying(unit(st, 'h-a')), 'comes in dying at 0 HP');
  until(st, 'f-0');
  put(st, 'f-0', 1, unit(st, 'h-a').y);
  go(st, 'f-0', { attack: { target: 'h-a' } });
  assert.equal(unit(st, 'h-a').ds.f, 2, 'a hit from next to a dying hero is a crit: two failures');
  // a natural 20 on the death save: back up with 1 HP
  const st2 = newFight({ heroes: [hero('a', { hp: 0 }), hero('b')], foes: [foe('Orc')], init: { a: 30, b: 2 }, ai: false, rng: seq(0.99) }); R = seq(0.99);
  until(st2, 'h-a');
  go(st2, 'h-a', { deathSave: true });
  assert.equal(unit(st2, 'h-a').hp, 1);
  assert.equal(unit(st2, 'h-a').down, false);
  // massive damage: what is left after 0 is at least max HP
  const st3 = newFight({ heroes: [hero('a', { hp: 5, maxHp: 10 }), hero('b')], foes: [foe('Ogre', { hit: 20, damage: '20' })], init: { a: 1, b: 1 }, ai: false, rng: seq(0.5) }); R = seq(0.5);
  until(st3, 'f-0');
  put(st3, 'f-0', 1, unit(st3, 'h-a').y);
  go(st3, 'f-0', { attack: { target: 'h-a' } });
  assert.equal(unit(st3, 'h-a').ds.dead, true);
});

test('stabilize (Medicine DC 10) and healing bring a dying friend back', () => {
  const mk = () => {
    const st = newFight({ heroes: [hero('a', { hp: 0 }), hero('b', { medicine: 5, potions: [{ itemId: 'p', qty: 1, dice: '4' }] })], foes: [foe('Rat')], init: { a: 30, b: 20 }, ai: false, rng: seq(0.3) }); R = seq(0.3);
    const a = unit(st, 'h-a');
    put(st, 'h-b', a.x + 1, a.y);
    until(st, 'h-b');
    return st;
  };
  const st = mk();
  go(st, 'h-b', { stabilize: { target: 'h-a' } }); // 0.3 -> 7 + 5 = 12
  assert.equal(unit(st, 'h-a').ds.stable, true);
  const st2 = mk();
  go(st2, 'h-b', { potion: { target: 'h-a' } });
  assert.equal(unit(st2, 'h-a').hp, 4);
  assert.equal(unit(st2, 'h-a').ds, null);
});

test('conditions: prone gives advantage up close, a paralyzed foe loses its turn and is crit up close; rounds run out', () => {
  const st = newFight({ heroes: [hero('a')], foes: [foe('Orc', { hp: 99, ac: 30 })], init: { a: 30 }, ai: false, rng: seq(0.6, 0.1) }); R = seq(0.6, 0.1);
  put(st, 'f-0', 1, unit(st, 'h-a').y);
  setCond(st, 'f-0', { name: 'prone' });
  go(st, 'h-a', { attack: { target: 'f-0' } });
  const swing = st.log.findLast((l) => l.kind === 'miss' || l.kind === 'hit' || l.kind === 'crit');
  assert.equal(swing.mode, 'adv');
  // the orc stands up on its turn with half its move
  assert.ok(st.log.some((l) => l.kind === 'stand' && l.unit === 'f-0'));
  go(st, 'f-0', { end: true });
  setCond(st, 'f-0', { name: 'paralyzed', rounds: 1 });
  unit(st, 'f-0').ac = 5;
  go(st, 'h-a', { attack: { target: 'f-0' } });
  assert.equal(st.log.findLast((l) => l.kind === 'hit' || l.kind === 'crit').kind, 'crit');
  // the orc's turn is lost to the paralysis, which then wears off
  assert.ok(st.log.some((l) => l.kind === 'skip' && l.unit === 'f-0'));
  assert.ok(!unit(st, 'f-0').conds.some((c) => c.name === 'paralyzed'));
  assert.equal(current(st).id, 'h-a');
  assert.throws(() => setCond(st, 'f-0', { name: 'sleepy' }), /condition/);
});

test("a wolf's bite knocks prone on a failed Strength save; sheet conditions come in", () => {
  const st = newFight({ heroes: [hero('a', { saves: { str: -5 }, conditions: ['poisoned'] })], foes: [foe('Wolf', { hit: 20, damage: '1', rider: { cond: 'prone', save: 'str', dc: 11 } })], init: { a: 1 }, ai: false, rng: seq(0.95, 0.2) }); R = seq(0.2);
  put(st, 'f-0', 1, unit(st, 'h-a').y);
  until(st, 'f-0');
  go(st, 'f-0', { attack: { target: 'h-a' } });
  assert.ok(st.log.some((l) => l.kind === 'cond' && l.cond === 'prone' && l.unit === 'h-a'));
  const r = fightResult(st);
  assert.deepEqual(r.heroes[0].sheetConds, ['poisoned']);
});

test('spells from the sheet: slots are spent (lowest first), areas hit everyone in them, sleep and hold person', () => {
  const sheet = heroStats({ character: { level: 5, prof: 3, spellDc: 15, spellAttack: 7, spells: [{ name: 'Fireball', level: 3 }, { name: 'Magic Missile', level: 1 }, { name: 'Sleep', level: 1 }, { name: 'Hold Person', level: 2 }, { name: 'Bless', level: 1 }, { name: 'Healing Word', level: 1 }], abilities: { con: 14 }, saves: ['con'] }, counters: [{ label: 'Spell slots L1', value: 2, max: 4 }, { label: 'Spell slots L2', value: 1, max: 3 }, { label: 'Spell slots L3', value: 2, max: 2 }] });
  assert.equal(sheet.spells.length, 6);
  assert.deepEqual(sheet.slots, { 1: 2, 2: 1, 3: 2 });
  assert.equal(sheet.saves.con, 5);
  const mage = { ...hero('m'), ...sheet, hp: 20, maxHp: 20 };
  const st = newFight({ heroes: [mage, hero('b')], foes: [foe('Goblin', { hp: 30 }), foe('Goblin', { hp: 30 }), foe('Rat', { hp: 3 })], init: { m: 30, b: 1 }, ai: false, rng: seq(0.2) }); R = seq(0.2);
  put(st, 'f-0', 6, 1); put(st, 'f-1', 7, 1); put(st, 'f-2', 6, 6);
  assert.throws(() => go(st, 'h-m', { cast: { spell: 'fireball' } }), /cell/);
  go(st, 'h-m', { cast: { spell: 'fireball', cell: [6, 1] } });
  const m = unit(st, 'h-m');
  assert.equal(m.slots[3], 1);
  assert.deepEqual(m.spent, { 3: 1 });
  assert.ok(unit(st, 'f-0').hp < 30 && unit(st, 'f-1').hp < 30, 'both goblins in the blast');
  assert.equal(unit(st, 'f-2').hp, 3, 'the rat is outside it');
  // round 2: hold person at 2nd level on a goblin (a failed Wisdom save, 0.2 -> 5)
  while (current(st).id !== 'h-m') go(st, current(st).id, { end: true });
  go(st, 'h-m', { cast: { spell: 'hold person', target: 'f-0' } });
  assert.ok(unit(st, 'f-0').conds.some((c) => c.name === 'paralyzed' && c.conc));
  assert.deepEqual(m.conc, { spell: 'Hold Person' });
  assert.equal(m.slots[2], 0);
  // concentration: damage and a failed Constitution save end it, and the paralysis with it
  m.saves.con = -10;
  unit(st, 'f-1').opts[0].hit = 20;
  while (current(st).id !== 'f-1') go(st, current(st).id, { end: true });
  put(st, 'f-1', m.x + 1, m.y);
  go(st, 'f-1', { attack: { target: 'h-m' } });
  assert.equal(m.conc, null);
  assert.ok(!unit(st, 'f-0').conds.some((c) => c.name === 'paralyzed'));
  // no slot of that level left
  while (current(st).id !== 'h-m') go(st, current(st).id, { end: true });
  assert.throws(() => go(st, 'h-m', { cast: { spell: 'hold person', target: 'f-0', level: 2 } }), /slot/);
  go(st, 'h-m', { cast: { spell: 'magic missile', target: 'f-2' } });
  assert.ok(unit(st, 'f-2').down, 'three darts never miss');
  assert.equal(m.slots[1], 1);
  assert.deepEqual(fightResult(st).heroes[0].spent, { 1: 1, 2: 1, 3: 1 });
});

test('sleep puts the weakest to sleep first; damage wakes them', () => {
  const sheet = heroStats({ character: { level: 1, spellDc: 13, spellAttack: 5, spells: ['Sleep'] }, counters: [{ label: 'Spell slots L1', value: 1 }] });
  const st = newFight({ heroes: [{ ...hero('m'), ...sheet, hp: 10, maxHp: 10 }], foes: [foe('Rat', { hp: 4 }), foe('Ogre', { hp: 59 })], init: { m: 30 }, ai: false, rng: seq(0.5) }); R = seq(0.5);
  put(st, 'f-0', 6, 3); put(st, 'f-1', 7, 3);
  go(st, 'h-m', { cast: { spell: 'sleep', cell: [6, 3] } });
  assert.ok(unit(st, 'f-0').conds.some((c) => c.name === 'unconscious'));
  assert.ok(!unit(st, 'f-1').conds.some((c) => c.name === 'unconscious'), 'the ogre has too many hit points');
});

test('a mana world (0.6): spell-book spells cast with mana (own cost, more for a higher level), within the pool and top level', () => {
  const sheet = heroStats({
    counters: [{ label: 'Spell slots L1', value: 4, max: 4 }],
    book: { names: [{ name: 'Magic Missile', cost: null }, { name: 'Hold Person', cost: 4 }, { name: 'Fire Bolt' }], level: 5, castMod: 3,
      mana: { now: 9, max: 20, top: 2, costs: [0, 2, 3, 5, 6, 7, 9, 11, 13, 15] } },
  });
  assert.deepEqual(sheet.slots, {}, 'a mana world has no slots');
  assert.equal(sheet.mana.now, 9);
  assert.deepEqual(sheet.spells.map((s) => [s.key, s.mana]), [['magic missile', 2], ['hold person', 4]]);
  assert.equal(sheet.spellHit, 6, 'proficiency 3 + the casting ability');
  assert.equal(sheet.attack.name, 'Fire Bolt', 'a known cantrip is an attack');
  const mage = { ...hero('m'), ...sheet, hp: 20, maxHp: 20 };
  const st = newFight({ heroes: [mage, hero('b')], foes: [foe('Goblin', { hp: 40 }), foe('Rat', { hp: 3 })], init: { m: 30, b: 1 }, ai: false, rng: seq(0.2) }); R = seq(0.2);
  put(st, 'f-1', 3, 3);
  const m = unit(st, 'h-m');
  assert.throws(() => go(st, 'h-m', { cast: { spell: 'magic missile', target: 'f-1', level: 3 } }), /mana/, 'above the top level');
  go(st, 'h-m', { cast: { spell: 'magic missile', target: 'f-1', level: 2 } });
  assert.equal(m.mana.now, 6, '2 for magic missile + 1 for casting it a level higher');
  until(st, 'h-m');
  go(st, 'h-m', { cast: { spell: 'hold person', target: 'f-0' } });
  assert.equal(m.mana.now, 2, 'the spell\'s own cost');
  until(st, 'h-m');
  assert.throws(() => go(st, 'h-m', { cast: { spell: 'hold person', target: 'f-0' } }), /Not enough mana/);
  assert.deepEqual(fightResult(st).heroes[0].spent, { mana: 7 });
});

test('a stable hero who is hurt is dying again; a blast reaches a dying one; foes\' saves show no numbers to players', () => {
  const wiz = hero('w', { spells: [{ key: 'fireball', name: 'Fireball' }] });
  const st = newFight({ heroes: [hero('a', { hp: 0 }), wiz], foes: [foe('Goblin')], init: { a: 20, w: 30 }, ai: false, rng: seq(0.5) });
  const a = unit(st, 'h-a');
  a.ds = { s: 3, f: 0, stable: true };
  const f = unit(st, 'f-0');
  f.x = a.x + 1; f.y = a.y;
  while (current(st).id !== 'f-0') act(st, current(st).id, { end: true });
  act(st, 'f-0', { attack: { target: 'h-a' } }, seq(0.9));
  assert.ok(!a.ds.stable && a.ds.f >= 1, JSON.stringify(a.ds));
  st.log.push({ n: 999, kind: 'save', unit: 'f-0', ab: 'wis', dc: 13, face: 7, total: 14, ok: true });
  const e = fightView(st, false).log.at(-1);
  assert.deepEqual([e.ok, e.total, e.face, fightView(st, true).log.at(-1).total], [true, undefined, undefined, 14]);
});

test('a stunned caster loses concentration', () => {
  const st = newFight({ heroes: [hero('a')], foes: [foe('Goblin')], init: { a: 30 }, ai: false, rng: seq(0.5) });
  unit(st, 'h-a').conc = { spell: 'Bless' };
  setCond(st, 'h-a', { name: 'stunned', rounds: 1 });
  assert.equal(unit(st, 'h-a').conc, null);
});

test('a fight where nobody can act does not run for ever', () => {
  const st = newFight({ heroes: [hero('a')], foes: [foe('Goblin')], init: { a: 30 }, ai: true, rng: seq(0.5) });
  setCond(st, 'f-0', { name: 'restrained' });
  setCond(st, 'h-a', { name: 'paralyzed' });
  act(st, 'h-a', { end: true }, seq(0.5));
  assert.equal(st.status, 'on');
});
