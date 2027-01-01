// The rumour table (alexandria/rumours5e.mjs), without a sidecar. node --test alexandria/test/rumours5e.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as r from '../rumours5e.mjs';

// News items as the sidecar gives them (GET /w/<id>/events, names filled in).
const ev = (id, day, place, text, more = {}) => ({ id, day, date: `day ${day}`, place, place_name: place.replace(/_/g, ' '), region: 'north_vale', kind: 'tale', text, vis: ['all'], salience: 0.5, ...more });
const NEWS = [
  ev(1, 30, 'oakford', 'the mill at oakford burns'),
  ev(2, 29, 'brightwater', '40 coins are stolen from the brightwater treasury', { region: 'south_march' }),
  ev(3, 10, 'oakford', 'Aldric of oakford marries Bea', { agent: 'aldric', faction: 'red_hand' }),
  ev(4, 30, 'oakford', 'the Red Hand plots to kill the lord', { secret: true }),
  ev(5, 30, 'oakford', 'a GM-only beat', { vis: ['gm'] }),
  ev(6, 30, 'oakford', 'waiting for the Game Master', { state: 'waiting' }),
  ev(7, 30, 'oakford', 'hidden by the Game Master', { state: 'hidden' }),
  ev(8, 30, 'oakford', 'flagged gm only', { gm_only: true }),
];
const SET = { names: { aldric: 'Aldric', red_hand: 'Red Hand' }, region: 'north_vale' };

const faces = (t) => {
  const out = [];
  for (const row of t.rows) {
    const [lo, hi = lo] = row.roll.split('-').map(Number);
    for (let n = lo; n <= hi; n++) out.push(n);
  }
  return out;
};

test('secret, GM-only, hidden and unreviewed items never appear', () => {
  const t = r.rumourTable(NEWS, { die: 20, place: 'oakford', today: 30, settings: SET, rand: r.seededRand(1) });
  const ids = t.rows.map((x) => x.source_event_id);
  for (const id of [4, 5, 6, 7, 8]) assert.ok(!ids.includes(id), `item ${id} is kept out`);
  const all = JSON.stringify(t);
  for (const w of ['plots to kill', 'GM-only beat', 'waiting for', 'hidden by', 'flagged']) assert.ok(!all.includes(w));
  // With News you approve on, only shown items count.
  const rv = r.rumourTable([ev(1, 30, 'oakford', 'a shown thing', { state: 'shown' }), ev(2, 30, 'oakford', 'an unmarked thing')],
    { die: 6, place: 'oakford', today: 30, settings: { review: true } });
  assert.deepEqual(rv.rows.map((x) => x.source_event_id).filter((x) => x !== null), [1]);
});

test('every die size: the rows cover 1..N exactly, once each', () => {
  for (const die of r.DICE) {
    for (const news of [[], NEWS, Array.from({ length: 30 }, (_, i) => ev(100 + i, 30 - (i % 5), 'oakford', `thing ${i}`))]) {
      const t = r.rumourTable(news, { die, place: 'oakford', today: 30, settings: SET, rand: r.seededRand(2) });
      assert.deepEqual(faces(t), Array.from({ length: die }, (_, i) => i + 1), `d${die} with ${news.length} items`);
      assert.ok(t.rows.length <= die);
    }
  }
  assert.throws(() => r.rumourTable(NEWS, { die: 7 }));
});

test('the same seed gives the same table and the same roll', () => {
  const make = () => r.rumourTable(NEWS, { die: 8, place: 'oakford', today: 60, settings: SET, rand: r.seededRand(42) });
  assert.deepEqual(make(), make());
  const t = make();
  assert.deepEqual(r.rollRumour(t, r.seededRand(7)), r.rollRumour(t, r.seededRand(7)));
  assert.ok(t.rows.includes(r.rollRumour(t, r.seededRand(9))));
  assert.equal(r.rollRumour(t, () => 0).roll.split('-')[0], '1');
  assert.ok(t.rows.at(-1) === r.rollRumour(t, () => 0.9999));
});

test('only old or far items are garbled; fresh near ones are told as they are', () => {
  const t = r.rumourTable(NEWS, { die: 8, place: 'oakford', today: 30, settings: SET, rand: r.seededRand(3) });
  const by = Object.fromEntries(t.rows.map((x) => [x.source_event_id, x]));
  assert.equal(by[1].garbled, false, 'today, here');
  assert.equal(by[1].text, 'The mill at oakford burns');
  assert.equal(by[3].garbled, true, '20 days old');
  assert.ok(by[3].text.includes('one of the Red Hand') || by[3].text.includes('somewhere in north vale'));
  // brightwater is in another region (5 days by the kit's guess): heard only once the news had time to travel.
  assert.ok(!by[2], 'one day old and 5 days away: not reached yet');
  const later = r.rumourTable(NEWS, { die: 8, place: 'oakford', today: 40, settings: SET, rand: r.seededRand(3) });
  const far = later.rows.find((x) => x.source_event_id === 2);
  assert.equal(far.garbled, true);
  assert.ok(/\b(80|120) coins/.test(far.text) || far.text.includes('somewhere in south march'), far.text);
  // Newer first.
  assert.deepEqual(t.rows.filter((x) => x.source_event_id !== null).map((x) => x.source_event_id), [1, 3]);
});

test('a garbled rumour has a truth note saying what really happened', () => {
  const t = r.rumourTable(NEWS, { die: 10, place: 'oakford', today: 60, settings: SET, rand: r.seededRand(5) });
  const g = t.rows.filter((x) => x.garbled);
  assert.ok(g.length >= 2);
  for (const row of g) {
    const src = NEWS.find((e) => e.id === row.source_event_id);
    assert.ok(row.truth_note.startsWith('Garbled'), row.truth_note);
    assert.ok(row.truth_note.includes(src.text), 'the true text is in the note');
    assert.notEqual(row.text.toLowerCase(), src.text.toLowerCase());
  }
  for (const row of t.rows) assert.ok(row.truth_note && !/D&D|\bDM\b/.test(row.truth_note + row.text));
});

test('no news: a sensible table of "nothing new" rows', () => {
  for (const news of [[], undefined, [ev(4, 1, 'oakford', 'secret', { secret: true })]]) {
    const t = r.rumourTable(news, { die: 6, place: 'oakford', rand: r.seededRand(1) });
    assert.equal(t.rows.length, 3);
    assert.deepEqual(t.rows.map((x) => x.roll), ['1-2', '3-4', '5-6']);
    for (const row of t.rows) {
      assert.equal(row.source_event_id, null);
      assert.equal(row.garbled, false);
      assert.ok(row.text.length > 10);
    }
    assert.ok(r.rollRumour(t, r.seededRand(1)));
  }
});

test('names used come only from the items and the settings, never made up', () => {
  const lone = [ev(9, 1, 'oakford', 'Aldric of oakford marries Bea', { agent: 'aldric', faction: 'red_hand', region: '' })];
  const t = r.rumourTable(lone, { die: 6, place: 'oakford', today: 40, rand: r.seededRand(1) });
  // No names map and no region: no side name to swap to, no region to blur to, no numbers: told as it is.
  assert.equal(t.rows[0].garbled, false);
  assert.equal(t.rows[0].text, 'Aldric of oakford marries Bea');
});
