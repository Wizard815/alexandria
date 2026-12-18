// The nightly leak check runs once per local day, at or after ALX_LEAK_CHECK_AT (default 04:00, like the model batch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leakCheckDue } from '../src/features/gateway/index.ts';

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

test('leak check: not before 04:00 local', () => {
  assert.equal(leakCheckDue(null, at(13, 3, 59)), false);
});

test('leak check: due at 04:00 with no earlier run', () => {
  assert.equal(leakCheckDue(null, at(13, 4, 0)), true);
});

test('leak check: once per local day', () => {
  assert.equal(leakCheckDue(at(13, 4, 5).toISOString(), at(13, 23, 0)), false);
  assert.equal(leakCheckDue(at(12, 4, 5).toISOString(), at(13, 4, 0)), true);
});

test('leak check: a run before 04:00 the same day does not count', () => {
  assert.equal(leakCheckDue(at(13, 1, 0).toISOString(), at(13, 4, 0)), true);
});

test('leak check: an unreadable last start counts as never', () => {
  assert.equal(leakCheckDue('not a date', at(13, 5, 0)), true);
});
