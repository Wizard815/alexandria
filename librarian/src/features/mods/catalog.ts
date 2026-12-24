// Every house rule that ships with Alexandria. They live as rule files in the
// repo's `mods/` folder (or ALX_MODS_DIR): each `*.alxmod.json` there, a rule
// or a package of rules, is a built-in rule. A feature claims the ones that
// switch it on by id in its `houseRules` (the spells feature: spell points,
// the simple mana pool and spell crafting) and may also declare a rule inline.
// Kept apart from index.ts so the feature registry can fill it while it loads
// without an import cycle.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMod, unpack, type ModFile } from './format.ts';

export interface Shipped { mod: ModFile; feature: string; file?: string; dir?: string }

const here = path.dirname(fileURLToPath(import.meta.url));
/** The folder of built-in rule files: the repo's mods/ (in the Docker image /app/mods). */
export const MODS_DIR = path.resolve(process.env.ALX_MODS_DIR || path.join(here, '../../../../mods'));

const shipped = new Map<string, Shipped>();
const files = new Map<string, { mod: ModFile; file: string; dir: string }>();

/** Read every rule file in the folder. A broken file is skipped with a warning so one bad drop-in never stops the server. */
export function loadModsDir(dir = MODS_DIR): { loaded: string[]; problems: string[] } {
  const loaded: string[] = [];
  const problems: string[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.alxmod.json')).sort(); } catch { return { loaded, problems }; }
  for (const name of names) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch (e: any) { problems.push(`${name}: ${e.message}`); continue; }
    const { mods, errors } = unpack(text);
    if (!mods.length) { problems.push(`${name}: ${errors.join('; ')}`); continue; }
    for (const mod of mods) {
      if (files.has(mod.id) || shipped.has(mod.id)) { problems.push(`${name}: house rule ${mod.id} already exists`); continue; }
      files.set(mod.id, { mod, file: name, dir });
      loaded.push(mod.id);
    }
  }
  for (const p of problems) console.warn(`[house rules] ${p}`);
  return { loaded, problems };
}

/** Register a feature's house rules: an id names a file in mods/, an object is a rule declared in code. */
export function addHouseRules(feature: string, raws: unknown[]) {
  for (const raw of raws) {
    if (typeof raw === 'string') {
      const f = files.get(raw);
      if (!f) throw new Error(`features/${feature}: house rule ${raw} is not in ${MODS_DIR}`);
      files.delete(raw);
      shipped.set(raw, { mod: f.mod, feature, file: f.file, dir: f.dir });
      continue;
    }
    const { mod, errors } = checkMod(raw);
    if (!mod) throw new Error(`features/${feature}: a house rule is not a valid mod: ${errors.join('; ')}`);
    if (shipped.has(mod.id) || files.has(mod.id)) throw new Error(`features/${feature}: house rule ${mod.id} already exists`);
    shipped.set(mod.id, { mod, feature });
  }
}

/** Claimed rules first, then the folder's other rules (the mod kit's own and any drop-in). */
export const shippedMods = (): Shipped[] => [...shipped.values(), ...[...files.values()].map((f) => ({ mod: f.mod, feature: 'mods', file: f.file }))];
export const shippedMod = (id: string): Shipped | undefined => shipped.get(id) ?? (files.has(id) ? { mod: files.get(id)!.mod, feature: 'mods', file: files.get(id)!.file } : undefined);

loadModsDir();

/** Drop rules an addon brought, when it is turned off, removed or replaced (core/addons.ts). Worlds keep their settings. */
export function forgetRules(ids: string[]) { for (const id of ids) { shipped.delete(id); files.delete(id); } }
/**
 * A feature leaves (its addon turned off, removed or replaced): rules it declared in code go, and rule files it claimed
 * go back to being plain rule files, unless they came from one of `ownDirs` (its own package's rules), which go too.
 */
export function releaseRules(feature: string, ownDirs: string[] = []) {
  for (const [id, s] of [...shipped]) {
    if (s.feature !== feature) continue;
    shipped.delete(id);
    if (s.file && s.dir && !ownDirs.includes(s.dir)) files.set(id, { mod: s.mod, file: s.file, dir: s.dir });
  }
}

// ---- targets: the parts of Alexandria a rule can be built for --------------------------------------------------------

let featureIds = new Set<string>();
/** Addon id (feature.json "addon") → its name, and whether any of its parts is on this server. */
let addons = new Map<string, string>();
/** Feature id → the name of the addon it belongs to, for labels. */
let addonNameOfFeature = new Map<string, string>();
export function setFeatureIds(ids: string[], parts: { id: string; addon: string; addonName: string }[] = []) {
  featureIds = new Set(ids);
  addons = new Map(parts.filter((p) => p.addon).map((p) => [p.addon, p.addonName || p.addon]));
  addonNameOfFeature = new Map(parts.filter((p) => p.addonName).map((p) => [p.id, p.addonName]));
}

/** Addons other threads are building that rules may already name in worksWith: known, just not on this server yet. */
export const PENDING_ADDONS: Record<string, string> = {
  'random-tables': 'Random tables and decks',
  'quest-log': 'Quest Log and Job Board',
  'safety-tools': 'Session Zero and Safety Tools',
  'scene-challenges': 'Scene challenges',
  'weather-sky': 'Weather and Sky',
  'rumour-mill': 'Rumour Mill and Broadsheet',
  'living-factions': 'Living Factions',
  delve: 'Delve',
  'auto-life': 'Auto-Life',
};

/** Target names people write → the feature that provides it. Parts of the core (no feature) are always there. */
const TARGETS: Record<string, { label: string; feature?: string }> = {
  sheet: { label: 'Player sheet', feature: 'sheet' },
  codex: { label: 'Codex (spells)', feature: 'spells' },
  spells: { label: 'Codex (spells)', feature: 'spells' },
  chat: { label: 'Session chat', feature: 'sessionchat' },
  clock: { label: 'World clock', feature: 'clock' },
  calendar: { label: 'World calendar', feature: 'clock' },
  shop: { label: 'Shops', feature: 'shop' },
  map: { label: 'Map', feature: 'fog' },
  encounters: { label: 'Encounters', feature: 'encounters' },
  stage: { label: 'Stage', feature: 'stage' },
  assistant: { label: 'Assistant', feature: 'agent' },
  table: { label: 'GM Table' },
  combat: { label: 'Combat tracker' },
  inventory: { label: 'Inventory' },
  library: { label: 'Library' },
  // Parts every world has (a rule's own parts, not features): naming them never blocks a rule.
  hooks: { label: 'Hooks' },
  rolls: { label: 'Dice rolls' },
  rests: { label: 'Rests', feature: 'clock' },
  records: { label: 'Records' },
  counters: { label: 'Counters' },
  presets: { label: 'Switches' },
  switches: { label: 'Switches' },
};

/**
 * Is this target here, for a world whose game modules are `gameModules`? A name is, in order: a named part above, a
 * game module, a feature, an addon (feature.json "addon"), another rule (`worldMods`: the world's rule ids → whether
 * it is on; without it, the shipped rules count as there) or an addon still being built.
 */
export function targetInfo(id: string, gameModules: string[], worldMods?: Map<string, boolean>): { id: string; label: string; ok: boolean; kind?: 'part' | 'game' | 'feature' | 'addon' | 'mod' | 'pending' | 'unknown' } {
  const t = TARGETS[id];
  if (t) return { id, label: t.label, ok: !t.feature || featureIds.has(t.feature), kind: 'part' };
  if (gameModules.includes(id)) return { id, label: id, ok: true, kind: 'game' };
  if (featureIds.has(id)) return { id, label: addonNameOfFeature.get(id) ?? id, ok: true, kind: 'feature' };
  if (addons.has(id)) return { id, label: addons.get(id)!, ok: true, kind: 'addon' };
  const m = shippedMod(id);
  if (m || worldMods?.has(id)) return { id, label: m?.mod.name ?? id, ok: worldMods ? !!worldMods.get(id) : true, kind: 'mod' };
  if (PENDING_ADDONS[id]) return { id, label: PENDING_ADDONS[id], ok: false, kind: 'pending' };
  return { id, label: id, ok: false, kind: 'unknown' };
}

/** Is `id` a name targets can resolve to anything at all (a check for typos in shipped rules)? */
export const knownTarget = (id: string) => targetInfo(id, []).kind !== 'unknown';

