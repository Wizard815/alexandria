// The Base System build (scripts/addons/graph.mjs, build.mjs; docs/ADDONS.md): which addons ship as packages is read
// from the code. Once an addon has left the base it must stay out, so a new import from the base into it fails here
// instead of silently pulling it back into every build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: a plain .mjs script shared with the build
import { planSplit } from '../../scripts/addons/graph.mjs';

// Addons that ship as packages (2026-12-14). Add to this list as more are untangled; never take one off.
const PACKAGED = ['accessibility-kit', 'audit-log', 'biblio', 'clueboard', 'collections', 'crew', 'delve', 'discord', 'downtime', 'encounter-dry-run', 'encounters', 'foundry', 'lights', 'living-factions', 'maps', 'open5e', 'oracle', 'owlbear', 'play-by-post', 'polyglot', 'quest-log', 'random-tables', 'roll20', 'rumour-mill', 'safety-tools', 'scene-challenges', 'shop', 'tablelink', 'tavern', 'weather-sky'];

test('TestAddonSplit_PackagedAddonsStayOutOfTheBase', () => {
  const plan = planSplit();
  const out = new Set(plan.packaged.map((a: any) => a.id));
  const back = PACKAGED.filter((id) => !out.has(id)).map((id) => {
    const h = plan.held.find((a: any) => a.id === id);
    return `${id} is compiled into the Base System again: ${h ? `${h.via} -> ${h.because}` : 'unknown'}`;
  });
  assert.deepEqual(back, []);
});

test('TestAddonSplit_NoBasePartIsPackaged', () => {
  const plan = planSplit();
  for (const a of plan.packaged) for (const p of a.parts) assert.notEqual(plan.parts.get(p).kind, 'base', `${p} is a Base System part but would ship in ${a.id}`);
});

test('TestAddonSplit_NoLoopsAndEveryNeedIsThere', () => {
  // The server starts a package once everything it needs runs, so packages that need each other would never start.
  // Addons that act on each other go through a seam in core (core/storylinks.ts) instead of an import.
  const plan = planSplit();
  const needs = new Map<string, string[]>(plan.packaged.map((a: any) => [a.id, [...a.needs] as string[]]));
  const here = new Set<string>(plan.held.map((a: any) => a.id));
  let left = [...needs.keys()];
  for (let n = -1; n !== left.length;) {
    n = left.length;
    left = left.filter((id) => { const ok = needs.get(id)!.every((x) => here.has(x)); if (ok) here.add(id); return !ok; });
  }
  assert.deepEqual(left.map((id) => `${id} needs ${needs.get(id)!.filter((x) => !here.has(x)).join(', ')}`), []);
});
