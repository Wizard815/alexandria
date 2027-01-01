// Travel hazards on a road leg (alexandria/hazards5e.mjs), without a sidecar. node --test alexandria/test/hazards5e.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as z from '../hazards5e.mjs';

const ids = (list) => list.map((h) => h.id).sort();
const leg = (o) => ({ a: 'x', b: 'y', a_name: 'X', b_name: 'Y', days: 1, by: 'road', terrain: '', region: 'r', closed: false, ...o });

test('a land brings its hazards, each saying why', () => {
  const hs = z.legHazards(leg({ terrain: 'mountains' }));
  assert.deepEqual(ids(hs), ['climbing', 'difficult-terrain', 'falling']);
  for (const h of hs) assert.deepEqual(h.why, ['terrain mountains']);
  const sea = z.legHazards(leg({ by: 'sea', terrain: 'coast' }));
  assert.deepEqual(ids(sea), ['suffocating', 'swimming']);
  assert.deepEqual(sea.find((h) => h.id === 'swimming').why, ['terrain coast', 'by sea']);
  assert.deepEqual(ids(z.legHazards(leg({ terrain: 'tundra' }))), ['difficult-terrain', 'food']);
});

test('season and weather add hazards, with the numbers that brought them', () => {
  const winter = z.legHazards(leg({ terrain: 'tundra' }), { season: 'winter' });
  assert.deepEqual(winter.find((h) => h.id === 'temperature').why, ['season winter']);
  const snowy = z.legHazards(leg({ terrain: 'plains' }), { weather: { temp: -14, snow: 12, fall: 0, storm: true } });
  assert.deepEqual(ids(snowy), ['difficult-terrain', 'temperature']);
  assert.match(snowy[0].why[0], /^weather snow \(12 cm lying\)$/);
  const hot = z.legHazards(leg({ terrain: 'plains', region: 'south' }), { weather: { on: true, regions: { south: { temp: 35, snow: 0 } } } });
  assert.deepEqual(ids(hot), ['temperature', 'water']);
  assert.deepEqual(z.legUnruled(leg({}), { storm: true }).length, 1, 'a storm is weather the Game Master rules');
  assert.deepEqual(z.legHazards(leg({ terrain: 'plains' }), { weather: { on: false } }), []);
});

test('the Game Master overrides the map per world', () => {
  const settings = { hazards: { plains: ['obscured'], mountains: [] }, cold_c: 0 };
  assert.deepEqual(ids(z.legHazards(leg({ terrain: 'plains' }), { settings })), ['obscured']);
  assert.deepEqual(z.legHazards(leg({ terrain: 'mountains' }), { settings }), [], 'an empty list turns a land off');
  assert.deepEqual(ids(z.legHazards(leg({ terrain: 'forest' }), { settings })), ['difficult-terrain', 'obscured'], 'the rest keep the default');
  assert.deepEqual(ids(z.legHazards(leg({ terrain: 'plains' }), { settings, weather: { temp: -1 } })), ['obscured', 'temperature']);
  assert.throws(() => z.legHazards(leg({ terrain: 'plains' }), { settings: { hazards: { plains: ['extreme-cold'] } } }), /no SRD hazard/);
});

test('an unknown land brings nothing', () => {
  assert.deepEqual(z.legHazards(leg({ terrain: 'crystal_wastes', by: 'portal' })), []);
  assert.deepEqual(z.legHazards(leg({ terrain: '', by: '' }), { season: 'winter' }), []);
  assert.deepEqual(z.legHazards({}), []);
});

test('every hazard cites its SRD edition and a card that exists', () => {
  assert.ok(z.HAZARDS.hazards.length >= 8);
  for (const h of z.HAZARDS.hazards) {
    assert.ok(h.srd.length > 0 && h.srd.every((s) => s === '5.1' || s === '5.2.1'), `${h.id} names its SRD`);
    assert.ok(h.refs.length > 0 && h.refs.every((r) => /^(rule|condition)-/.test(r.id) && h.srd.includes(r.srd)), `${h.id} names its card`);
    assert.ok(h.summary.length < 260, `${h.id} is a summary, not rules text`);
  }
  assert.deepEqual(z.hazard('falling').srd, ['5.1', '5.2.1']);
  assert.equal(z.hazard('water').save.dc, 15);
  for (const ids_ of Object.values(z.HAZARD_MAP)) for (const id of ids_) assert.ok(z.hazard(id), `the map's ${id} is an SRD hazard`);
  for (const by of Object.values(z.SEASON_MAP)) for (const list of Object.values(by)) for (const id of list) assert.ok(z.hazard(id));
  assert.ok(z.GAPS.some((g) => g.topic === 'extreme cold'), 'what the SRD files lack is said');
});

test('a route adds its legs up', () => {
  const route = { from: 'a', to: 'c', from_name: 'A', to_name: 'C', days: 5, legs: [
    leg({ a: 'a', b: 'b', days: 2, terrain: 'forest' }),
    leg({ a: 'b', b: 'c', days: 3, terrain: 'mountains', by: 'mountain', closed: true }),
  ] };
  const r = z.routeHazards(route, { season: 'winter' });
  assert.equal(r.legs.length, 2);
  assert.equal(r.legs[1].closed, true);
  const dt = r.hazards.find((h) => h.id === 'difficult-terrain');
  assert.deepEqual(dt.legs, [0, 1]);
  assert.equal(dt.days, 5);
  assert.deepEqual(dt.why, ['terrain forest', 'terrain mountains', 'by mountain']);
  const t = r.hazards.find((h) => h.id === 'temperature');
  assert.deepEqual([t.legs, t.days, t.why], [[1], 3, ['season winter']]);
  assert.deepEqual(z.routeHazards({}).legs, []);
});

test('the SRD is credited, and nothing shown names another game', () => {
  assert.equal(z.HAZARDS.license, 'CC-BY-4.0');
  assert.ok(z.CREDIT.some((c) => c.includes('SRD 5.1') && c.includes('Creative Commons')));
  assert.ok(z.CREDIT.some((c) => c.includes('SRD 5.2.1') && c.includes('Creative Commons')));
  const r = z.routeHazards({ legs: [leg({ terrain: 'hills' })] });
  assert.deepEqual(r.credit, z.CREDIT);
  const shown = JSON.stringify({ ...z.HAZARDS, attribution: [] }) + JSON.stringify({ ...r, credit: [] });
  assert.doesNotMatch(shown, /D&D|\bDM\b|Dungeon Master/);
});
