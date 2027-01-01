// The 5e table layer's rules (alexandria/srd5e.mjs), without a sidecar. node --test alexandria/test/srd5e.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as t from '../srd5e.mjs';

test('the SRD numbers: XP and proficiency by CR, the budget per character', () => {
  assert.equal(t.xpOf(0.25), 50);
  assert.equal(t.xpOf(10), 5900);
  assert.equal(t.xpOf(30), 155000);
  assert.equal(t.proficiencyOf(4), 2);
  assert.equal(t.proficiencyOf(5), 3);
  assert.equal(t.proficiencyOf(17), 6);
  assert.equal(t.budget([1, 1, 1, 1], 'moderate'), 300);
  assert.equal(t.budget([5, 5, 5, 5], 'high'), 4400);
  assert.throws(() => t.budget([1], 'deadly'));
  assert.equal(t.difficultyOf(250, [1, 1, 1, 1]), 'moderate');
  assert.equal(t.difficultyOf(500, [1, 1, 1, 1]), 'above high');
  assert.equal(t.snapCr(0.3), 0.25);
  assert.ok(t.CREDIT.some((c) => c.includes('SRD 5.1') && c.includes('Creative Commons')), 'the SRD is credited');
  assert.equal(t.INDEX.license, 'CC-BY-4.0');
});

test('the index holds names, CR and costs, not rules text', () => {
  const g = t.monster('monster-goblin');
  assert.equal(g.name, 'Goblin');
  assert.equal(g.cr, 0.25);
  assert.equal(g.xp, 50);
  for (const m of t.INDEX.monsters) assert.deepEqual(Object.keys(m).sort(), ['ac', 'cr', 'hp', 'id', 'name', 'size', 'subtype', 'type', 'xp']);
  for (const i of t.INDEX.items) assert.deepEqual(Object.keys(i).sort(), ['category', 'gp', 'id', 'name']);
});

test('a sim person becomes the strongest SRD person of their kind that fits', () => {
  assert.equal(t.crOfPower(3), 0);
  assert.equal(t.crOfPower(12), 3);
  assert.equal(t.crOfPower(9), 1);
  const knight = t.npcBlock({ id: 'p1', name: 'Ser A', role: 'commoner', class: 'knight', power: 12 });
  assert.equal(knight.stat_block, 'Knight');
  assert.equal(knight.compendium, 'monster-knight');
  const young = t.npcBlock({ id: 'p2', name: 'B', role: 'commoner', class: 'knight', power: 5 });
  assert.equal(young.stat_block, 'Guard', 'a weak knight-born is a guard');
  const lord = t.npcBlock({ id: 'p3', name: 'C', role: 'lord', class: '', power: 5 });
  assert.equal(lord.stat_block, 'Noble');
  const linked = t.npcBlock({ id: 'p4', name: 'D', role: 'lord', power: 5 }, t.settingsOf(), { 'person:p4': 'monster-archmage' });
  assert.equal(linked.stat_block, 'Archmage');
  assert.equal(linked.why, 'linked by the GM');
});

test('monsters are only guessed by their plain name; the rest waits for the GM', () => {
  assert.equal(t.guessMonster('goblins').name, 'Goblin');
  assert.equal(t.guessMonster('trolls').name, 'Troll');
  assert.equal(t.guessMonster('giant_rats').name, 'Giant Rat');
  assert.equal(t.guessMonster('wolves').name, 'Wolf');
  assert.equal(t.guessMonster('barrow_dead'), null);
  assert.equal(t.guessMonster('deep_things'), null);
  assert.equal(t.kindBlock('side:x', 'deep_things', 'Deep Things', {}), null);
  assert.equal(t.kindBlock('side:x', 'deep_things', '', { 'side:x': 'monster-gibbering-mouther' }).stat_block, 'Gibbering Mouther');
  const s = t.suggest(1, 2);
  assert.ok(s.length > 0 && s.every((m) => m.cr >= 1 && m.cr <= 2));
});

test('an encounter: the sim\'s band against the party', () => {
  const g = t.kindBlock('side:goblins', 'goblins', 'Goblins', {});
  const e = t.encounter(g, 4, [1, 1, 1, 1]);
  assert.equal(e.xp, 200);
  assert.equal(e.difficulty, 'low');
  assert.deepEqual(e.fits, { low: 4, moderate: 6, high: 8 });
  const big = t.encounter(g, 40, [1, 1, 1, 1]);
  assert.match(big.note, /40/);
  assert.equal(t.encounter(null, 3, [1]).xp, null);
});

const THREATS = { day: 30, region: 'north', place: '', risings: [],
  lairs: [{ place: 'cave', place_name: 'Cave', region: 'north', side: 'goblins', side_name: 'Goblins', kind: 'monster', heads: 16, in_range: false }],
  bands: [
    { id: 'g1', side: 'trolls', side_name: 'Trolls', side_kind: 'monster', kind: 'raiders', job: 'raid', at: 'ford', at_name: 'Ford', target_name: 'Mill', heads: 2, hostile_to_travellers: true },
    { id: 'g2', side: 'free', side_name: 'Free', side_kind: 'free', kind: 'caravan', job: 'trade', at: 'ford', at_name: 'Ford', target_name: 'Port', heads: 6, hostile_to_travellers: false }] };

test('a region\'s table is who is really out there, on d100', () => {
  const tb = t.regionTable(THREATS, t.settingsOf({ party: [3, 3, 3, 3] }));
  assert.equal(tb.rows.length, 3);
  assert.equal(tb.rows[0].d100[0], 1);
  assert.equal(tb.rows.at(-1).d100[1], 100);
  for (let i = 1; i < tb.rows.length; i++) assert.equal(tb.rows[i].d100[0], tb.rows[i - 1].d100[1] + 1);
  assert.equal(tb.rows[0].stat.stat_block, 'Goblin');
  assert.equal(tb.rows[0].heads, 4, 'a quarter of the lair goes out');
  assert.equal(tb.rows[2].hostile, false, 'a caravan is a meeting, not a fight');
  assert.equal(t.pick(tb, 100), tb.rows.at(-1));
  assert.equal(t.pick(tb, 1), tb.rows[0]);
});

test('travel at a 5e pace over the sim\'s roads', () => {
  const route = { from_name: 'A', to_name: 'C', days: 3, legs: [
    { a_name: 'A', b_name: 'B', days: 1, by: 'road', terrain: 'plains', closed: false, lairs: [], bands: [] },
    { a_name: 'B', b_name: 'C', days: 2, by: 'road', terrain: 'forest', closed: false, lairs: [{ side_name: 'Goblins', place_name: 'Cave', heads: 20 }], bands: [THREATS.bands[0]] }] };
  const n = t.travel(route, t.settingsOf());
  assert.equal(n.miles, 72);
  assert.equal(n.days, 3);
  assert.equal(n.legs[0].encounter_chance_per_day, 0);
  assert.ok(n.legs[1].encounter_chance_per_day > 0.5 && n.legs[1].encounter_chance_per_day < 0.95);
  assert.equal(n.legs[1].threats.length, 2);
  const f = t.travel(route, t.settingsOf(), 'fast');
  assert.equal(f.days, 2.4);
  assert.equal(t.travel(route, t.settingsOf(), 'slow').days, 4);
  assert.match(f.pace_effect, /Perception/);
  assert.throws(() => t.travel(route, t.settingsOf(), 'gallop'));
});

test('shops: SRD prices times how dear the goods are in that town', () => {
  const market = { place: 'ford', relative: 1.2, goods: { iron: 2, grain: 0.6 } };
  const s = t.shopList(market, t.settingsOf());
  const sword = s.items.find((i) => i.name === 'Longsword');
  assert.equal(sword.srd_gp, 15);
  assert.equal(sword.gp, 30);
  assert.equal(sword.dear, 'scarce here');
  assert.equal(s.categories.Weapon.by, 'iron');
  const rope = s.items.find((i) => i.compendium.startsWith('item-rope'));
  assert.ok(rope && Math.abs(rope.gp - rope.srd_gp * 1.2) < 0.02, 'no cloth or rope here: the town\'s level');
  assert.equal(t.shopList({ goods: { iron: 9 } }, t.settingsOf()).items.find((i) => i.name === 'Longsword').gp, 45, 'at most 3x');
});

test('downtime at the town\'s prices', () => {
  const market = { relative: 1, goods: { iron: 1 } };
  const c = t.downtimeQuote('crafting', { item: 'Longsword', market });
  assert.equal(c.days, 3);
  assert.equal(c.materials_gp, 7.5);
  assert.equal(t.downtimeQuote('crafting', { item: 'Longsword', market, helpers: 3 }).days, 1);
  assert.equal(t.downtimeQuote('training', { market }).cost_gp, 250);
  assert.equal(t.downtimeQuote('researching', { days: 5, market: { relative: 2, goods: {} } }).cost_gp, 10);
  assert.ok(t.downtimeQuote('dancing', {}).error);
  assert.ok(t.downtimeQuote('crafting', { item: 'No Such Thing' }).error);
});

test('standing: the sim\'s opinions on the -3..+3 scale', () => {
  assert.equal(t.standingOf(0), 0);
  assert.equal(t.standingOf(80), 3);
  assert.equal(t.standingOf(-40), -2);
  const s = t.standings([{ side: 'crown', side_name: 'Crown', people: 10, know_party: 2, feeling: 6, lord_name: 'King', lord_feeling: 40 }]);
  assert.equal(s[0].standing, 1, 'the two who know the party like it at 30');
  assert.equal(s[0].lord_standing, 2);
});

test('a dungeon stocked by CR from its floors', () => {
  const d = { id: 'hill', place_name: 'Old Fort', rank: 'C', rank_index: 3, ranks: 7, floors: 2, floors_cleared: 1, boss_alive: true, top: 'troll',
    floor_list: [{ floor: 1, terrain: 'cave', heads: { goblin: 6 } }, { floor: 2, terrain: 'deep', heads: { goblin: 2, troll: 1, mystery_thing: 3 } }] };
  const s = t.stockDungeon(d, t.settingsOf({ party: [5, 5, 5, 5] }));
  assert.equal(s.floors.length, 2);
  assert.equal(s.floors[0].cleared, true);
  assert.equal(s.floors[0].xp, 300);
  assert.equal(s.floors[1].rows.find((r) => r.kind === 'troll').boss, true);
  assert.equal(s.floors[1].xp, 100 + 1800);
  assert.deepEqual(s.to_link.map((x) => x.kind), ['mystery_thing']);
  assert.ok(s.to_link[0].suggest.every((m) => m.cr >= s.band.lo && m.cr <= s.band.hi));
  assert.equal(t.rankBand({ rank: 'C' }, t.settingsOf({ rank_cr: { C: [4, 6] } })).lo, 4);
  const low = t.rankBand({ rank: 'F', rank_index: 0, ranks: 7 });
  const top = t.rankBand({ rank: 'S', rank_index: 6, ranks: 7 });
  assert.equal(low.lo, 0.25);
  assert.equal(top.hi, 20);
});

test('the recap is facts: headlines, the party\'s records, XP', () => {
  const r = t.recap({ since: 10, today: 17, news: [{ day: 12, text: 'Mill burns', place_name: 'Mill' }], log: ['beat the trolls'], fights: [{ what: 'trolls', xp: 1800 }], levels: [5, 5, 5] });
  assert.equal(r.days, 7);
  assert.equal(r.headlines[0].text, 'Mill burns');
  assert.equal(r.xp_total, 1800);
  assert.equal(r.xp_each, 600);
});

test('the engine\'s own kinds: a bandit side is the SRD bandit, patrols are guards and one row a side', () => {
  assert.equal(t.kindBlock('side:outlaws', 'outlaws', 'Outlaws', {}, 'bandit').stat_block, 'Bandit');
  assert.equal(t.kindBlock('side:barrow_dead', 'barrow_dead', 'Barrow Dead', {}, 'monster'), null, 'a monster side is the world\'s: the GM links it');
  const patrols = { day: 1, lairs: [], bands: [1, 2, 3].map((i) => ({ id: 'p' + i, side: 'crown', side_name: 'Crown', side_kind: 'kingdom', kind: 'patrol', job: 'travel', at_name: 'T' + i, heads: 5 + i, hostile_to_travellers: false })) };
  const tb = t.regionTable(patrols);
  assert.equal(tb.rows.length, 1);
  assert.match(tb.rows[0].what, /3 on the roads/);
  assert.equal(tb.rows[0].stat.stat_block, 'Guard');
  assert.equal(tb.rows[0].heads, 8);
});

test('shop prices against the same good elsewhere, when the sidecar says', () => {
  const s = t.shopList({ relative: 1, goods: { iron: 5 }, goods_relative: { iron: 1.1 } });
  assert.equal(s.items.find((i) => i.name === 'Longsword').gp, 16.5);
});

test('a category\'s price is the mean of its goods there, not the dearest one', () => {
  const s = t.shopList({ relative: 1, goods_relative: { cloth: 0.5, salt: 2, timber: 4 } });
  assert.equal(s.categories['Adventuring Gear'].factor, 1.59);
  assert.equal(s.categories.Weapon.by, 'the town\'s price level', 'weapons need iron, not timber');
});

test('a band named for its side reads plainly', () => {
  const tb = t.regionTable({ day: 1, lairs: [], bands: [{ id: 'x', side: 'deep_things', side_name: 'Deep Things', side_kind: 'monster', kind: 'deep_things', job: 'roam', at_name: 'Mine', heads: 5, hostile_to_travellers: true },
    { id: 'y', side: 'trolls', side_name: 'Trolls', side_kind: 'monster', kind: 'raiders', job: 'raid', at_name: 'Ford', heads: 2, hostile_to_travellers: true }] });
  assert.equal(tb.rows[0].what, 'a band of Deep Things (roaming) near Mine');
  assert.equal(tb.rows[1].what, 'Trolls raiders (raiding) near Ford');
});

test('the engine\'s danger, a band part way along a road, rough numbers in far regions', () => {
  const quiet = { days: 1, bands: [], lairs: [] };
  assert.equal(t.encounterChance(quiet), 0);
  assert.ok(t.encounterChance({ ...quiet, danger: 0.4 }) > 0.4, 'a road where raids happened this week is risky even with nobody on it now');
  assert.ok(t.encounterChance({ ...quiet, danger: 5 }) <= 0.95, 'danger is clamped, the chance capped');
  assert.equal(t.whereBand({ at: 'a', at_name: 'Ash', to: 'b', to_name: 'Birch', t: 0.4 }), 'between Ash and Birch (40% of the way)');
  assert.equal(t.whereBand({ at: 'a', at_name: 'Ash', to: 'b', t: 0 }), 'near Ash');
  assert.equal(t.dangerWord(0.05), 'quiet');
  assert.equal(t.dangerWord(0.8), 'deadly');
  const band = { side: 'orcs', side_name: 'Orcs', side_kind: 'monster', kind: 'orcs', job: 'raid', at: 'a', at_name: 'Ash', to: 'b', to_name: 'Birch', t: 0.5, heads: 5, hostile_to_travellers: true, rough: true };
  const tab = t.regionTable({ day: 9, lairs: [], bands: [band], danger: 0.3, rough: true });
  assert.ok(tab.rows[0].what.includes('between Ash and Birch') && tab.rows[0].rough);
  assert.equal(tab.danger_word, 'unsettled');
  assert.ok(tab.rough_note.startsWith('rough'));
  assert.equal(t.regionTable({ day: 9, lairs: [], bands: [{ ...band, rough: false }], danger: -1 }).rough_note, undefined, 'not rough, no note; no one danger for the whole world');
  const route = { from_name: 'Ash', to_name: 'Birch', danger: 0.2, rough: true, legs: [{ a_name: 'Ash', b_name: 'Birch', by: 'road', terrain: 'plains', days: 1, danger: 0.2, rough: true, lairs: [], bands: [band] }] };
  const tr = t.travel(route, t.settingsOf());
  assert.ok(tr.legs[0].threats[0].includes('between Ash and Birch') && tr.legs[0].rough && tr.legs[0].danger_word === 'unsettled' && tr.rough_note);
});
