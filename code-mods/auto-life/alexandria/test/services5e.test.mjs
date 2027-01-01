// The 5e table layer's services (alexandria/services5e.mjs), without a sidecar. node --test alexandria/test/services5e.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as s from '../services5e.mjs';

const even = { place: 'ford', relative: 1, index: 1, goods: { food: 1, iron: 1 }, goods_relative: { food: 1, iron: 1 } };

test('at a factor of 1 every price is the SRD\'s', () => {
  const l = s.servicesList(even);
  assert.equal(l.rows.length, s.SERVICES.services.length + s.SERVICES.food_lodging.length);
  for (const r of l.rows) {
    assert.equal(r.factor, 1);
    assert.equal(r.gp, r.srd_gp);
  }
  assert.equal(l.rows.find((r) => r.id === 'item-rations-1-day').gp, 0.5);
  assert.equal(l.rows.find((r) => r.id === 'hire-skilled').gp, 1);
});

test('the factor is clamped to 0.5..3', () => {
  const dear = s.servicesList({ relative: 9, goods_relative: { grain: 10, ale: 10 } });
  for (const r of dear.rows) assert.equal(r.factor, 3);
  assert.equal(dear.rows.find((r) => r.id === 'item-stabling-1-day').gp, 1.5);
  const cheap = s.servicesList({ relative: 0.1, goods_relative: { grain: 0.01 } });
  for (const r of cheap.rows) assert.equal(r.factor, 0.5);
  assert.equal(cheap.rows.find((r) => r.id === 'item-rations-1-day').dear, 'cheap here');
});

test('food follows the town\'s food goods (their geometric mean), not its price level', () => {
  const l = s.servicesList({ relative: 2, goods_relative: { grain: 0.5, ale: 2, iron: 3 } }, {}, { kind: 'food' });
  assert.equal(l.rows.length, 1);
  assert.equal(l.rows[0].factor, 1, 'sqrt(0.5 * 2)');
  assert.equal(l.rows[0].by, 'grain, ale');
  const own = s.servicesList({ relative: 1, goods_relative: { iron: 2 } }, { service_goods: { food: ['iron'] } }, { kind: 'food' });
  assert.equal(own.rows[0].factor, 2, 'the Game Master can change which goods count');
});

test('with no matching goods or wage signal, a row falls back to the town\'s price level', () => {
  const l = s.servicesList({ relative: 1.5, goods_relative: { iron: 3 } });
  for (const r of l.rows) {
    assert.equal(r.factor, 1.5);
    assert.match(r.by, /price level/);
  }
  assert.equal(s.servicesList({ index: 2 }).rows[0].factor, 2, 'index when there is no relative');
  assert.equal(s.servicesList(null).rows[0].factor, 1, 'no market: SRD prices');
});

test('hired hands follow the town\'s wages when the market carries them', () => {
  const l = s.servicesList({ relative: 2, wages: 1.25, goods_relative: { food: 1 } }, {}, { kind: 'services' });
  assert.deepEqual(l.rows.map((r) => r.kind).sort(), ['skilled', 'untrained']);
  for (const r of l.rows) {
    assert.equal(r.factor, 1.25);
    assert.match(r.by, /wages/);
  }
});

test('hire totals: count times days times the day rate here, with a breakdown', () => {
  const sk = s.hireQuote({ skilled: true, count: 3, days: 4, market: even });
  assert.equal(sk.gp_per_day, 1);
  assert.equal(sk.total_gp, 12);
  const un = s.hireQuote({ skilled: false, count: 2, days: 5, market: { relative: 1.5 } });
  assert.equal(un.srd_gp_per_day, 0.2, 'two of the SRD\'s laborer half days');
  assert.equal(un.gp_per_day, 0.3);
  assert.equal(un.total_gp, 3);
  assert.equal(un.breakdown.length, 3);
  assert.ok(un.breakdown.every((b) => typeof b === 'string' && b.length));
  assert.equal(s.hireQuote({ count: 0, days: 10 }).total_gp, 0);
});

test('every row says where its price and its factor came from', () => {
  for (const r of s.servicesList({ relative: 1.2, goods_relative: { grain: 0.8 } }).rows) {
    assert.ok(r.source.startsWith('SRD 5.1'), r.id);
    assert.ok(r.by, r.id);
    assert.equal(r.from_note, 'SRD 5.1 price; the town factor is the kit\'s estimate');
  }
  assert.equal(s.hireQuote({ market: even }).from_note, s.FROM_NOTE);
});

test('the SRD 5.1 is credited and the data holds names and prices only', () => {
  assert.equal(s.SERVICES.license, 'CC-BY-4.0');
  assert.ok(s.CREDIT.some((c) => c.includes('SRD 5.1') && c.includes('Creative Commons')));
  assert.deepEqual(s.servicesList(even).credit, s.CREDIT);
  for (const r of [...s.SERVICES.services, ...s.SERVICES.food_lodging]) assert.deepEqual(Object.keys(r).sort(), ['gp', 'id', 'kind', 'name', 'source', 'unit']);
});

test('shown text never names another brand', () => {
  const text = JSON.stringify([s.servicesList({ relative: 2, wages: 1.1 }), s.hireQuote({ skilled: true, count: 2, days: 2 })]);
  assert.doesNotMatch(text, /D&D|\bDM\b/);
});
