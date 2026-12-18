// node --test code-mods/delve-game/test/rules.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FOES, FOE_LOOKS, average, cleanFoe, cleanNpc, heroStats, matchFoe, parseDice, potionDice } from '../alexandria/rules.mjs';
import { cleanFx } from '../alexandria/index.mjs';

test('dice', () => {
  assert.deepEqual(parseDice('2d6+3 slashing'), { n: 2, sides: 6, plus: 3 });
  assert.deepEqual(parseDice('1d8 - 1'), { n: 1, sides: 8, plus: -1 });
  assert.deepEqual(parseDice('d4'), { n: 1, sides: 4, plus: 0 });
  assert.deepEqual(parseDice('7'), { n: 0, sides: 0, plus: 7 });
  assert.equal(parseDice('none'), null);
  assert.equal(average('2d6+3'), 10);
});

test('foes match encounter text, longest word first, GM foes before defaults', () => {
  assert.equal(matchFoe('2d4 giant rats scurry', DEFAULT_FOES).name, 'Giant rat');
  assert.equal(matchFoe('A goblin patrol (1d4+1)', DEFAULT_FOES).name, 'Goblin');
  assert.equal(matchFoe('the wind howls', DEFAULT_FOES), null);
  const own = [{ name: 'Mud goblin', words: 'goblin', look: 3 }];
  assert.equal(matchFoe('3 goblins', [...own, ...DEFAULT_FOES]).name, 'Mud goblin');
  for (const f of DEFAULT_FOES) assert.ok(f.look >= 0 && f.look < FOE_LOOKS && parseDice(f.damage), f.name);
});

test('cleanFoe and cleanNpc check fields', () => {
  assert.throws(() => cleanFoe({ name: '' }), /name/);
  assert.throws(() => cleanFoe({ name: 'X', damage: 'lots' }), /damage/);
  assert.deepEqual(cleanFoe({ name: ' Bog  hag ', hp: 9999, ac: '15', hit: 4, damage: '2d6+2', words: 'Hag, HAGS!' }), { name: 'Bog hag', look: 0, hp: 999, ac: 15, hit: 4, damage: '2d6+2', words: 'hag hags' });
  const n = cleanNpc({ name: 'Brin', maxHp: 20, hp: 50, damage: '1d8+2' });
  assert.equal(n.hp, 20);
  assert.match(n.id, /^npc-/);
});

test('hero stats from a D&D Beyond style character module and the pack', () => {
  const ch = { level: 5, prof: 3, ac: 16, hp: { max: 38, now: 38 }, attacks: [{ name: 'Longsword', hit: 7, damage: '1d8+4' }, { name: 'Dagger', hit: 7, damage: '1d4+4' }], spells: [], slots: [] };
  const s = heroStats({ vitals: { hp: 30, maxHp: 38 }, character: ch, items: [{ id: 'i1', name: 'Potion of Healing', qty: 2 }, { id: 'i2', name: 'Rope', qty: 1 }] });
  assert.equal(s.hp, 30);
  assert.equal(s.ac, 16);
  assert.equal(s.attack.name, 'Longsword');
  assert.deepEqual(s.potions, [{ itemId: 'i1', name: 'Potion of Healing', qty: 2, dice: '2d4+2' }]);

  // a cleric: cantrip scaled at level 5, a heal with slots
  const cl = heroStats({ character: { level: 5, prof: 3, spellAttack: 7, spells: [{ name: 'Sacred Flame', level: 0 }, { name: 'Cure Wounds', level: 1 }], slots: [{ level: 1, max: 4, used: 1 }] } });
  assert.equal(cl.attack.name, 'Sacred Flame');
  assert.equal(cl.attack.damage, '2d8');
  assert.equal(cl.heal.name, 'Cure Wounds');
  assert.equal(cl.heal.dice, '1d8+4');

  // no sheet: a weapon from the pack, then fists
  assert.equal(heroStats({ items: [{ id: 'w', name: '+1 Shortsword', qty: 1 }] }).attack.damage, '1d6+4');
  assert.equal(heroStats({}).attack.name, 'Fists');
  assert.equal(potionDice('Potion of Greater Healing'), '4d4+4');
  assert.equal(potionDice('Potion of Climbing'), null);
});

test('cleanFx keeps numbers only', () => {
  const fx = cleanFx({ kind: 'fight', win: true, rounds: 3, text: 'secret', heroes: [{ id: 'a', look: 99, hp: 10, maxHp: 12, name: 'x' }], foes: [{ look: 2, hp: 7 }], blows: [[0, 0, 0, 5, 0], [1, 0, 0, 'x', 1], [1, 2]] });
  assert.equal(fx.text, undefined);
  assert.equal(fx.heroes[0].look, 29);
  assert.equal(fx.heroes[0].name, undefined);
  assert.deepEqual(fx.blows, [[0, 0, 0, 5, 0], [1, 0, 0, 0, 1]]);
});
