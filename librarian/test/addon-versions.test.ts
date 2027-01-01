// Addon versions (scripts/addons/versions.mjs): a server installs an addon again only when its version is new, so a
// packaged addon whose code changes must raise its version. This fails when the code under an addon changed and
// its version did not, or when versions.json was not written after a raise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: a plain .mjs script shared with the build
import { compareVersions } from '../../scripts/addons/versions.mjs';

test('TestAddonVersions_ChangedCodeRaisesTheVersion', () => {
  const { changed, lowered } = compareVersions();
  assert.deepEqual([...changed, ...lowered], [],
    'Raise the "version" in one of these addons\' feature.json files, then run node scripts/addons/versions.mjs --write');
});

test('TestAddonVersions_RecordIsWritten', () => {
  const { stale } = compareVersions();
  assert.deepEqual(stale, [], 'Run node scripts/addons/versions.mjs --write and commit scripts/addons/versions.json');
});

test('TestAddonVersions_DetectsAChangeUnderTheSameVersion', () => {
  const now = { crew: { version: '1.0.0', sha: 'b' }, tavern: { version: '1.0.1', sha: 'c' } };
  const rec = { crew: { version: '1.0.0', sha: 'a' }, tavern: { version: '1.0.0', sha: 'a' }, gone: { version: '1.0.0', sha: 'a' } };
  const r = compareVersions(now, rec);
  assert.deepEqual(r.changed, ['crew: code changed but the version is still 1.0.0']);
  assert.deepEqual(r.stale, ['tavern: raised from 1.0.0 to 1.0.1, not recorded yet', 'gone: recorded but no longer packaged']);
});
