// Finds every feature (src/features/<id>/index.ts, default export Feature)
// and wires it in. See types.ts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { DB } from '../core/db.ts';
import { registerSettings } from '../core/policy.ts';
import type { Feature } from './types.ts';
import { addHouseRules, setFeatureIds } from './mods/catalog.ts';
import { codeModFailed, loadCodeMods } from '../core/codemods.ts';
import { checkParts, loadPartManifest, readPartManifest, type PartManifest } from '../core/parts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

async function load(): Promise<Feature[]> {
  const dirs = fs.readdirSync(here, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.'))
    .map((e) => e.name)
    .filter((n) => fs.existsSync(path.join(here, n, 'index.ts')))
    .sort();
  const out: Feature[] = [];
  for (const n of dirs) {
    const mod = await import(pathToFileURL(path.join(here, n, 'index.ts')).href);
    const f: Feature = mod.default;
    if (!f || typeof f !== 'object' || !f.id) throw new Error(`features/${n}/index.ts must default-export a Feature with an id`);
    // Every part says its version, its mod and what it needs (core/parts.ts); a missing or bad feature.json stops the start.
    f.part = loadPartManifest(path.join(here, n), n);
    out.push(f);
  }
  return out;
}

const BUILT_IN: Feature[] = await load();

// Settings are registered once, at load, so DEFAULT_SETTINGS includes them everywhere.
for (const f of BUILT_IN) if (f.settings) registerSettings(f.id, f.settings);
// House rules the features ship (spell points, spell crafting, ...), checked once; a bad one stops the start like a bad feature.
for (const f of BUILT_IN) if (f.houseRules?.length) addHouseRules(f.id, f.houseRules);

// Code mods the server admin approved (core/codemods.ts) join the built-in parts, with the same contract. A code mod
// whose settings clash or whose house rules do not check is left out (its error shows on Admin → Code mods).
const CODE: Feature[] = [];
for (const f of await loadCodeMods(new Set(BUILT_IN.map((x) => x.id)))) {
  try {
    if (f.settings) registerSettings(f.id, f.settings);
    if (f.houseRules?.length) addHouseRules(f.id, f.houseRules);
    CODE.push(f);
  } catch (e: any) { codeModFailed(f.id.replace(/^code-/, ''), e?.message ?? String(e)); }
}
export const FEATURES: Feature[] = [...BUILT_IN, ...CODE];

// A code mod is a part too: an addon of its own.
for (const f of CODE) if (!f.part) f.part = readPartManifest(f.id, { name: f.id, version: '1.0.0', kind: 'addon', addon: f.id }, 'code-mod');
export const PARTS: PartManifest[] = FEATURES.map((f) => f.part!);
// Needs that are missing or out of range stop the start, like a bad feature. Base System parts that still need addons
// and loops between parts are reported on Admin → Parts; they are what the next steps of the plan untangle.
export const PARTS_CHECK = checkParts(PARTS);
if (PARTS_CHECK.errors.length) throw new Error(`Alexandria's parts do not fit together:\n- ${PARTS_CHECK.errors.join('\n- ')}`);
// The parts of Alexandria a house rule can be built for (targets.builtFor).
setFeatureIds(FEATURES.map((f) => f.id));

/** Tables and columns for every feature. Called by createApp after openDb. */
export function applyFeatureSchemas(db: DB) {
  for (const f of FEATURES) {
    if (f.schema) db.exec(f.schema);
    f.migrate?.(db);
  }
}

/** MCP tools of Alexandria's built-in parts (always offered, subject to each tool's own who-flags). */
export const featureMcpTools = () => BUILT_IN.flatMap((f) => f.mcpTools ?? []);
/** Code mods (core/codemods.ts) that bring MCP tools, with the house rules that switch them on per world. */
export const codeModMcpTools = () => CODE.filter((f) => f.mcpTools?.length).map((f) => ({
  id: f.id,
  rules: (f.houseRules ?? []).map((r: any) => (typeof r === 'string' ? r : r?.id)).filter((x): x is string => typeof x === 'string'),
  tools: f.mcpTools!,
}));
export const featureDataDirs = () => [...new Set(FEATURES.flatMap((f) => f.dataDirs ?? []))];
