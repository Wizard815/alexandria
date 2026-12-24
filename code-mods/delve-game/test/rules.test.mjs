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

import { cleanDraft, draftMessages, tableRows, gatherSources } from '../alexandria/draft.mjs';
import { cleanSprite } from '../alexandria/index.mjs';

test('a model draft is checked: rooms, joins, traps, foes', () => {
  const d = cleanDraft({
    name: 'Crusted Spire', place: 'Desert', cleared: false,
    rooms: [{ name: 'Gate', notes: 'Sand', from: '', kind: 'hall', state: 'unexplored', loot: ['Old key'] }, { name: 'Gate', notes: 'dupe' },
      { name: 'Heart', notes: 'Guess: the core', from: 'Nowhere', kind: 'volcano', state: 'cleared', loot: [] }, { name: 'Nest', from: 'Gate', kind: 'lair' }],
    encounters: ['1 Tumblebane', ''], signs: ['Dry wind'],
    traps: [{ name: 'Sand pit', room: 'Nest', trigger: 'step', check: 'DEX DC 13', effect: '2d6' }, { name: 'Lost', room: 'Elsewhere' }],
    foes: [{ name: 'Tumblebane', words: 'tumble', hp: 136, ac: 19, hit: 7, damage: '2d10+4 and 1d6', look: 14, note: 'DR 18 as AC 19' }, { name: 'Bad', damage: 'many' }, { name: '' }],
  });
  assert.equal(d.rooms.length, 3);
  assert.equal(d.rooms[1].from, '', 'a join to a room that is not there is dropped');
  assert.equal(d.rooms[1].kind, 'room');
  assert.equal(d.rooms[1].state, 'cleared');
  assert.equal(d.rooms[2].from, 'Gate');
  assert.equal(d.traps[1].room, '');
  assert.deepEqual(d.encounters, ['1 Tumblebane']);
  assert.equal(d.foes.length, 2);
  assert.equal(d.foes[0].damage, '2d10+4 and 1d6');
  assert.equal(d.foes[1].damage, '1d6+2', 'damage that is not dice gets a stand-in');
  assert.match(draftMessages([{ title: 'P', role: 'the dungeon page', path: 'x', text: 'hello' }])[1].content, /hello/);
});

test('table rows fit the smallest die', () => {
  const t = tableRows(['a', 'b', 'c', 'd', 'e']);
  assert.equal(t.die, 'd6');
  assert.equal(t.rows[0].max - t.rows[0].min, 1);
  assert.equal(t.rows.at(-1).max, 6);
});

test('sources: the page, what it links, what mentions it', () => {
  const pages = [
    { id: 'p1', world_id: 'w', title: 'Crusted Spire', path: 'Dungeons/Crusted Spire', body: 'A spire. See [[Tumble Mound]] and the Dive Scanners.' },
    { id: 'p2', world_id: 'w', title: 'Tumble Mound', path: 'Dungeons/Tumble Mound', body: 'Tumblebane statblock' },
    { id: 'p3', world_id: 'w', title: 'Session 4', path: 'Sessions/Session 4', body: 'We went to the Crusted Spire and fled.' },
    { id: 'p4', world_id: 'w', title: 'Unrelated', path: 'x', body: 'nothing' },
  ];
  const db = { prepare: (sql) => ({
    get: (...p) => pages.find((x) => x.id === p[0] && (p.length < 2 || x.world_id === p[1])),
    all: (...p) => pages.filter((x) => x.world_id === p[0] && x.id !== p[1]),
  }) };
  const library = { search: () => [{ id: 'p3', path: 'Sessions/Session 4' }, { id: 'p4', path: 'x' }] };
  const s = gatherSources(db, library, 'w', 'p1');
  assert.deepEqual(s.map((x) => x.id), ['p1', 'p2', 'p3']);
  assert.equal(gatherSources(db, library, 'w', 'nope'), null);
});

test('a player picture must be a small 16 x 16 PNG', () => {
  const png = (w, h) => {
    const b = Buffer.alloc(40);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
    b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return b.toString('base64');
  };
  assert.equal(cleanSprite(`data:image/png;base64,${png(16, 16)}`), png(16, 16));
  assert.throws(() => cleanSprite(png(32, 32)), /16 x 16/);
  assert.throws(() => cleanSprite(Buffer.from('GIF89a').toString('base64')), /PNG/);
  assert.throws(() => cleanSprite(Buffer.alloc(5000).toString('base64')), /too big/);
});
