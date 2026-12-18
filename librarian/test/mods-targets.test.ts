// What a rule's targets (builtFor / worksWith) can name: parts, features, addons, other rules and addons still being
// built. Every shipped rule must only name things that exist, so a typo in a mod file is caught here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../src/features/registry.ts';
import { PENDING_ADDONS, knownTarget, shippedMods, targetInfo } from '../src/features/mods/catalog.ts';

test('Mods: targets resolve features, addons, rules and pending addons with their names', () => {
  assert.deepEqual(targetInfo('sheet', []).ok, true);
  const travel = targetInfo('travel', []);
  assert.equal(travel.kind, 'feature');
  assert.equal(travel.label, 'Party travel');
  const addon = targetInfo('mod-manager', []);
  assert.equal(addon.kind, 'addon');
  const rule = targetInfo('hirelings', []);
  assert.deepEqual([rule.kind, rule.label, rule.ok], ['mod', 'Hirelings', true]);
  assert.equal(targetInfo('hirelings', [], new Map([['hirelings', false]])).ok, false, 'a rule that is off is not there yet');
  const pending = targetInfo('random-tables', []);
  assert.deepEqual([pending.kind, pending.label, pending.ok], ['pending', PENDING_ADDONS['random-tables'], false]);
  assert.equal(targetInfo('no-such-part', []).kind, 'unknown');
});

test('Mods: every shipped rule names only targets that exist', () => {
  const bad: string[] = [];
  for (const { mod } of shippedMods()) {
    for (const t of [...mod.targets.builtFor, ...mod.targets.worksWith]) if (!knownTarget(t)) bad.push(`${mod.id}: ${t}`);
    for (const t of mod.conflicts) if (!shippedMods().some((s) => s.mod.id === t)) bad.push(`${mod.id}: conflicts ${t}`);
  }
  assert.deepEqual(bad, []);
});
