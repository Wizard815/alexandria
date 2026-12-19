// The turn-based fight (alexandria/fight.mjs): node --test code-mods/delve-game/test/fight.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, current, fightResult, fightView, newFight, reachable, reachOf, unit } from '../alexandria/fight.mjs';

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
  act(st, u.id, { attack: { target: 'f-0' } });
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

test('a whole fight with the mind on ends', () => {
  const st = newFight({ heroes: [hero('a'), hero('b', { attack: { name: 'Fire Bolt', hit: 5, damage: '1d10', from: 'spell' } })], foes: [foe('Goblin'), foe('Goblin'), foe('Wolf', { hp: 11 })], ai: true, rng: Math.random });
  for (let i = 0; i < 200 && st.status === 'on'; i++) {
    const u = current(st);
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
