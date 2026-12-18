// Parts (core/parts.ts): every feature folder has a feature.json with its version, kind (base / addon / plugin), the
// addon it belongs to and what it needs. The needs must match the code: a part that imports another must list it.
// Base System parts that still need addons are ratcheted, so the list can only shrink. Admin → Parts reads them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkParts, closureOf, dependentsOf, loadPartManifest, readPartManifest, type PartManifest } from '../src/core/parts.ts';

const featuresDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'features');
const folders = fs.readdirSync(featuresDir, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.') && fs.existsSync(path.join(featuresDir, e.name, 'index.ts')))
  .map((e) => e.name).sort();
const parts = folders.map((n) => loadPartManifest(path.join(featuresDir, n), n));

// What a folder's code imports from other feature folders (static and dynamic imports, any depth).
function importsOf(id: string): Set<string> {
  const out = new Set<string>();
  const walk = (dir: string, depth: number) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, depth + 1); continue; }
      if (!e.name.endsWith('.ts')) continue;
      const up = '../'.repeat(depth + 1).replace(/\./g, '\\.');
      const re = new RegExp(`(?:from|import)\\s*\\(?\\s*['"]${up}([a-z0-9]+)/`, 'g');
      for (const m of fs.readFileSync(p, 'utf8').matchAll(re)) if (m[1] !== id && folders.includes(m[1])) out.add(m[1]);
    }
  };
  walk(path.join(featuresDir, id), 0);
  return out;
}

test('TestParts_EveryFeatureHasAManifest', () => {
  assert.ok(parts.length >= 60, `found ${parts.length} parts`);
  for (const p of parts) assert.ok(['base', 'addon', 'plugin'].includes(p.kind), p.id);
});

test('TestParts_NeedsMatchTheCode', () => {
  const wrong: string[] = [];
  for (const p of parts) {
    const used = importsOf(p.id);
    for (const u of used) if (!p.requires[u] && !p.worksWith[u]) wrong.push(`${p.id} imports ${u} but its feature.json does not list it`);
    for (const r of Object.keys(p.requires)) if (!used.has(r) && r !== p.parent) wrong.push(`${p.id} lists ${r} in requires but never uses it`);
  }
  assert.deepEqual(wrong, []);
});

test('TestParts_TheWholeSetFits', () => {
  assert.deepEqual(checkParts(parts).errors, []);
});

// Base System parts that still need an addon (2026-12-10). Steps 2 and 3 of the plan remove these; a new one fails
// here, because it would make that addon impossible to turn off. Remove a line when its link is gone.
const KNOWN_BASE_NEEDS = [
  // search>bible: the bulk index build (embeddings + story bible in one job) lives in search; splitting embeddings out
  // into the Story memory addon removes it.
  'search>bible',
];

test('TestParts_BaseNeedsOnlyShrink', () => {
  const now = checkParts(parts).baseNeedsAddon.map((x) => `${x.part}>${x.needs}`).sort();
  const added = now.filter((x) => !KNOWN_BASE_NEEDS.includes(x));
  assert.deepEqual(added, [], 'a Base System part gained a need on an addon');
  const gone = KNOWN_BASE_NEEDS.filter((x) => !now.includes(x));
  assert.deepEqual(gone, [], 'a known link is gone: remove it from KNOWN_BASE_NEEDS');
});

const mk = (id: string, o: Record<string, unknown> = {}): PartManifest => readPartManifest(id, { name: id, version: '1.0.0', kind: 'addon', addon: id, ...o });

test('TestParts_ManifestErrors', () => {
  assert.throws(() => readPartManifest('x', { name: 'X', version: 'one', kind: 'core', addon: 'X!' }), /version must look like 1\.0\.0.*kind must be one of base, addon, plugin.*addon must be an addon id/);
  assert.throws(() => mk('x', { kind: 'plugin' }), /a plugin needs a parent/);
  assert.throws(() => mk('x', { parent: 'y' }), /only a plugin has a parent/);
  assert.throws(() => mk('x', { requires: { x: '^1' } }), /cannot need itself/);
  assert.throws(() => mk('x', { requires: { y: 'soon' } }), /not a version range/);
  assert.throws(() => mk('x', { requires: { y: '^1' }, worksWith: { y: '^1' } }), /both requires and worksWith/);
  assert.throws(() => mk('x', { colour: 'red' }), /"colour" is not a manifest field/);
  // A plugin needs its parent even when requires leaves it out.
  assert.equal(mk('mana', { kind: 'plugin', parent: 'spells' }).requires.spells, '*');
});

test('TestParts_CheckFindsMissingAndOutOfRange', () => {
  const set = [mk('spells', { version: '2.1.0' }), mk('mana', { kind: 'plugin', parent: 'spells', requires: { spells: '^1', sheet: '*' } })];
  const c = checkParts(set);
  assert.deepEqual(c.errors.sort(), ['mana needs sheet, which is not installed', 'mana needs spells ^1, but spells is 2.1.0']);
});

test('TestParts_BaseNeedsAddonKnotsAndClosure', () => {
  const set = [
    readPartManifest('library', { name: 'L', version: '1.0.0', kind: 'base', addon: 'world', requires: { chat: '^1' } }),
    mk('chat', { requires: { sheet: '^1' } }),
    mk('sheet', { requires: { chat: '^1' } }),
    mk('combat', { requires: { sheet: '^1' } }),
  ];
  const c = checkParts(set);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.baseNeedsAddon, [{ part: 'library', needs: 'chat' }]);
  assert.deepEqual(c.knots, [['chat', 'sheet']]);
  assert.deepEqual(closureOf(set, 'combat'), ['chat', 'combat', 'sheet']);
  assert.deepEqual(dependentsOf(set, 'sheet'), ['chat', 'combat', 'library']);
});
