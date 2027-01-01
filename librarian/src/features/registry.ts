// Finds every feature (src/features/<id>/index.ts, default export Feature) and wires it in. See types.ts.
//
// Three kinds of parts join here: the folders compiled into this build (the Base System, plus any addon the base still
// needs), approved code mods (core/codemods.ts), and addon packages installed in the addons folder (core/addons.ts,
// docs/ADDONS.md). Packages can be installed, turned off, updated and removed while the server runs: the live part of
// that is attachAddon/detachAddon below, called by features/addons.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { DB } from '../core/db.ts';
import { registerSettings } from '../core/policy.ts';
import type { Feature } from './types.ts';
import { addHouseRules, forgetRules, loadModsDir, releaseRules, setFeatureIds } from './mods/catalog.ts';
import { codeModFailed, loadCodeMods, loadedCodeMod } from '../core/codemods.ts';
import { checkParts, loadPartManifest, readPartManifest, type PartManifest } from '../core/parts.ts';
import {
  AddonError, addonLoadQuery, addonPartRoot, baseVersion, bundledPackages, fitsBase, forgetPartRoot, hookAddonImports, installedManifest, packageFile, prune, readPackage,
  readState, sameContent, unpackTo, versionDir, writeState, type AddonManifest,
} from '../core/addons.ts';
import { parseVer, satisfies } from './mods/semver.ts';
import { cmpVersions } from './addons/sources.ts';
import { setPartInUse } from '../core/liveparts.ts';
import { setPartAddon } from '../core/worldaddons.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

async function importFeature(dir: string, n: string, query = ''): Promise<Feature> {
  const mod = await import(pathToFileURL(path.join(dir, 'index.ts')).href + query);
  const f: Feature = mod.default;
  if (!f || typeof f !== 'object' || !f.id) throw new Error(`features/${n}/index.ts must default-export a Feature with an id`);
  // Every part says its version, its mod and what it needs (core/parts.ts); a missing or bad feature.json stops the start.
  f.part = loadPartManifest(dir, n);
  return f;
}

async function load(): Promise<Feature[]> {
  const dirs = fs.readdirSync(here, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.'))
    .map((e) => e.name)
    .filter((n) => fs.existsSync(path.join(here, n, 'index.ts')))
    .sort();
  const out: Feature[] = [];
  for (const n of dirs) out.push(await importFeature(path.join(here, n), n));
  return out;
}

const BUILT_IN: Feature[] = await load();
const builtInIds = new Set(BUILT_IN.map((f) => f.id));

// Settings are registered once, at load, so DEFAULT_SETTINGS includes them everywhere.
const settingsDone = new Set<string>();
const settingsOnce = (f: Feature) => { if (f.settings && !settingsDone.has(f.id)) { registerSettings(f.id, f.settings); settingsDone.add(f.id); } };
for (const f of BUILT_IN) settingsOnce(f);
// House rules the features ship (spell points, spell crafting, ...), checked once; a bad one stops the start like a bad feature.
for (const f of BUILT_IN) if (f.houseRules?.length) addHouseRules(f.id, f.houseRules);

// Code mods the server admin approved (core/codemods.ts) join the built-in parts, with the same contract. A code mod
// whose settings clash or whose house rules do not check is left out (its error shows on Admin → Code mods).
const CODE: Feature[] = [];
for (const f of await loadCodeMods(builtInIds)) {
  try {
    settingsOnce(f);
    if (f.houseRules?.length) addHouseRules(f.id, f.houseRules);
    CODE.push(f);
  } catch (e: any) { codeModFailed(f.id.replace(/^code-/, ''), e?.message ?? String(e)); }
}
// A code mod is a part too: an addon of its own.
// Its name, version and needs come from its codemod.json; each plugin it lists is a part of its own under it.
const PLUGIN_PARTS: PartManifest[] = [];
for (const f of CODE) {
  const m = loadedCodeMod(f.id.replace(/^code-/, ''))?.manifest;
  const ver = m && parseVer(m.version) ? m.version : '1.0.0';
  if (!f.part) f.part = readPartManifest(f.id, { name: m?.name ?? f.id, version: ver, kind: 'addon', addon: f.id, addonName: m?.name ?? f.id, requires: m?.requires, worksWith: m?.worksWith }, 'code-mod');
  for (const p of m?.plugins ?? []) PLUGIN_PARTS.push(readPartManifest(`${f.id}-${p.id}`, { name: p.name, version: ver, kind: 'plugin', parent: f.id, addon: f.id, addonName: m!.name }, 'code-mod'));
}

/** Every part in use. Addon packages add to it and take from it while the server runs. */
export const FEATURES: Feature[] = [...BUILT_IN, ...CODE];
for (const f of FEATURES) setPartInUse(f.id, f);

// ---- addon packages ------------------------------------------------------------------------------------------------

export interface LoadedAddon { manifest: AddonManifest; features: Feature[]; rules: string[]; skippedParts: string[] }
// The live host (app.ts) mounts parts that arrive after start; set by createApp.
let host: AddonHost | null = null;

/** Addon packages loaded in this process, by id. */
export const ADDONS = new Map<string, LoadedAddon>();
// A part loaded from an addon or plugin package is on only in the worlds that have that package on (core/worldaddons.ts).
setPartAddon((fid) => {
  for (const a of ADDONS.values()) if (a.manifest.kind !== 'rules' && a.features.some((f) => f.id === fid)) return a.manifest.id;
  return null;
}, (rid) => {
  for (const a of ADDONS.values()) if (a.manifest.kind !== 'rules' && a.rules.includes(rid)) return a.manifest.id;
  return null;
});
/** Why an installed addon is not running (needs missing, base too old, its code threw). */
export const ADDON_PROBLEMS = new Map<string, string>();
/** Addons whose parts are compiled into this build (the Base System still needs them): id → version. */
export const BUILT_IN_ADDONS = new Map<string, string>();
for (const f of BUILT_IN) if (f.part && f.part.kind !== 'base') {
  const v = BUILT_IN_ADDONS.get(f.part.addon);
  if (!v || cmpVersions(v, f.part.version) < 0) BUILT_IN_ADDONS.set(f.part.addon, f.part.version);
}

/** The version of an addon that is here now (a package in use, or compiled in), or null. */
export function addonVersion(id: string): string | null {
  return ADDONS.get(id)?.manifest.version ?? BUILT_IN_ADDONS.get(id) ?? null;
}
/** What a package needs that is not here, in words; [] when it can run. */
export function missingNeeds(m: AddonManifest, extra: Map<string, string> = new Map()): string[] {
  const out: string[] = [];
  if (!fitsBase(m)) out.push(`the Base System ${m.base} (this server runs ${baseVersion()})`);
  for (const [id, range] of Object.entries(m.needs)) {
    const v = extra.get(id) ?? addonVersion(id);
    if (!v) out.push(`${id} ${range}`);
    else if (!satisfies(v, range)) out.push(`${id} ${range} (here: ${v})`);
  }
  if (m.kind === 'plugin' && m.parent && !(extra.get(m.parent) ?? addonVersion(m.parent))) out.push(`its parent addon ${m.parent}`);
  return out;
}

const rulesDirOf = (m: AddonManifest) => path.join(versionDir(m.id, m.version), 'rules');

/** Imports an installed package's server parts and reads its rules. Nothing is mounted yet. */
async function loadAddon(m: AddonManifest): Promise<LoadedAddon> {
  hookAddonImports();
  const root = versionDir(m.id, m.version);
  const rulesDir = rulesDirOf(m);
  const features: Feature[] = [];
  const skippedParts: string[] = [];
  const serverRoot = path.join(root, 'server');
  const query = addonLoadQuery(m);
  for (const p of m.parts) if (!builtInIds.has(p)) addonPartRoot(p, serverRoot);
  for (const p of m.parts) {
    // Running from source (or a build that still compiles this part in): the built-in copy is the one in use.
    if (builtInIds.has(p)) { skippedParts.push(p); continue; }
    const f = await importFeature(path.join(serverRoot, 'features', p), p, query);
    if (f.id !== p) throw new AddonError(`server/features/${p} exports a feature with id ${f.id}`);
    features.push(f);
  }
  const rules = fs.existsSync(rulesDir) ? loadModsDir(rulesDir).loaded : [];
  return { manifest: m, features, rules, skippedParts };
}

/** Joins a loaded addon to the parts in use: settings, house rules, then the live host mounts it (when there is one). */
function attach(a: LoadedAddon, host: AddonHost | null) {
  const others = FEATURES.filter((f) => !a.features.some((x) => x.id === f.id));
  const check = checkParts([...others, ...a.features].map((f) => f.part!));
  const mine = check.errors.filter((e) => a.features.some((f) => e.includes(f.id)));
  if (mine.length) throw new AddonError(mine.join('; '));
  for (const f of a.features) {
    settingsOnce(f);
    releaseRules(f.id, [rulesDirOf(a.manifest)]);
    if (f.houseRules?.length) addHouseRules(f.id, f.houseRules);
  }
  for (const f of a.features) {
    const i = FEATURES.findIndex((x) => x.id === f.id);
    if (i >= 0) { host?.unmount(FEATURES[i]); FEATURES[i] = f; } else FEATURES.push(f);
    setPartInUse(f.id, f);
    host?.mount(f);
  }
  ADDONS.set(a.manifest.id, a);
  ADDON_PROBLEMS.delete(a.manifest.id);
  setFeatureIds(FEATURES.map((f) => f.id), FEATURES.map((f) => f.part!));
}

/** Takes an addon's parts out of use: their routes stop answering, background work stops, its rules are hidden. */
export function detachAddon(id: string) {
  const a = ADDONS.get(id);
  if (!a) return;
  for (const f of a.features) {
    const i = FEATURES.indexOf(f);
    if (i >= 0) FEATURES.splice(i, 1);
    setPartInUse(f.id, null);
    host?.unmount(f);
    releaseRules(f.id, [rulesDirOf(a.manifest)]);
    forgetPartRoot(f.id);
  }
  forgetRules(a.rules);
  ADDONS.delete(id);
  setFeatureIds(FEATURES.map((f) => f.id), FEATURES.map((f) => f.part!));
}

/** Loads and attaches the version state.json names for an addon (start-up and live). */
export async function attachAddon(id: string): Promise<void> {
  const st = readState().addons[id];
  if (!st?.on) return;
  const m = installedManifest(id, st.version);
  if (!m) { ADDON_PROBLEMS.set(id, `version ${st.version} is not in the addons folder`); return; }
  const missing = missingNeeds(m);
  if (missing.length) { ADDON_PROBLEMS.set(id, `needs ${missing.join(', ')}`); return; }
  const old = ADDONS.get(id);
  // The version in use gives up its rule files first, so the new version's files (same ids) can take their place.
  if (old) forgetRules(old.rules);
  let a: LoadedAddon | null = null;
  try {
    a = await loadAddon(m);
    if (old) {
      // Parts the new version dropped leave; the rest are swapped in place by attach.
      for (const f of old.features) if (!a.features.some((x) => x.id === f.id)) { const i = FEATURES.indexOf(f); if (i >= 0) FEATURES.splice(i, 1); setPartInUse(f.id, null); host?.unmount(f); }
    }
    attach(a, host);
  } catch (e: any) {
    if (a) forgetRules(a.rules);
    // The version that was running goes on running, rules and all.
    if (old) { const dir = path.join(versionDir(id, old.manifest.version), 'rules'); if (fs.existsSync(dir)) loadModsDir(dir); }
    ADDON_PROBLEMS.set(id, `did not load: ${e?.message ?? e}`);
  }
}

/** Installs a package's bytes into the addons folder and records it in state.json. Returns the manifest. */
export function installPackage(buf: Buffer, from: string, opts: { turnOn?: boolean } = {}): AddonManifest {
  const { manifest, files } = readPackage(buf);
  unpackTo(manifest, files);
  fs.writeFileSync(packageFile(manifest.id, manifest.version), buf);
  const s = readState();
  const prev = s.addons[manifest.id];
  s.addons[manifest.id] = {
    version: manifest.version, on: opts.turnOn ?? prev?.on ?? true,
    previous: prev && prev.version !== manifest.version ? prev.version : prev?.previous ?? null,
    from, at: new Date().toISOString(),
  };
  s.removed = s.removed.filter((x) => x !== manifest.id);
  writeState(s);
  prune(manifest.id, [manifest.version, s.addons[manifest.id].previous]);
  return manifest;
}

/**
 * Start-up: install the bundled packages the admin has not removed (a newer bundled version replaces an older bundled
 * one; an addon installed from elsewhere is left alone), then attach every installed addon that is on, in needs order.
 */
async function startAddons() {
  for (const { file, buf } of bundledPackages()) {
    try {
      const { manifest } = readPackage(buf);
      const s = readState();
      if (s.removed.includes(manifest.id)) continue;
      const cur = s.addons[manifest.id];
      // One the admin installed from elsewhere stays. A bundled one is replaced by another version, and by the same
      // version when its files changed (a new image whose addon code changed without a version bump).
      if (cur && cur.from !== 'bundled') continue;
      if (cur && cur.version === manifest.version && sameContent(installedManifest(manifest.id, cur.version), manifest)) continue;
      installPackage(buf, 'bundled');
    } catch (e: any) { console.warn(`[addons] bundled ${file}: ${e.message}`); }
  }
  const s = readState();
  const ids = Object.keys(s.addons).filter((id) => s.addons[id].on);
  // Needs first: keep passing over the list while something attaches.
  let left = ids;
  for (let round = 0; left.length && round <= ids.length; round++) {
    const next: string[] = [];
    for (const id of left) {
      await attachAddon(id);
      if (!ADDONS.has(id)) next.push(id);
    }
    if (next.length === left.length) break;
    left = next;
  }
  for (const id of left) if (!ADDON_PROBLEMS.has(id)) ADDON_PROBLEMS.set(id, 'did not load');
  for (const [id, why] of ADDON_PROBLEMS) console.warn(`[addons] ${id}: ${why}`);
}
await startAddons();

export const PARTS = (): PartManifest[] => [...FEATURES.map((f) => f.part!), ...PLUGIN_PARTS];
// Needs that are missing or out of range stop the start, like a bad feature. Base System parts that still need addons
// and loops between parts are reported on Admin → Parts; they are what the next steps of the plan untangle.
const startCheck = checkParts(PARTS());
if (startCheck.errors.length) throw new Error(`Alexandria's parts do not fit together:\n- ${startCheck.errors.join('\n- ')}`);
export const partsCheck = () => checkParts(PARTS());
// The parts of Alexandria a house rule can be built for (targets.builtFor), and the addons they belong to.
setFeatureIds(FEATURES.map((f) => f.id), FEATURES.map((f) => f.part!));

// ---- the live host: app.ts mounts parts; addons that arrive later are mounted the same way ---------------------------

export interface AddonHost {
  /** Tables, routes, hooks and background work for one part. */
  mount(f: Feature): void;
  /** Stops its background work (its routes stop answering by themselves, core/liveparts.ts). */
  unmount(f: Feature): void;
}
export function setAddonHost(h: AddonHost | null) { host = h; }

/** Tables and columns for every feature. Called by createApp after openDb. */
export function applyFeatureSchemas(db: DB) {
  for (const f of FEATURES) applyFeatureSchema(db, f);
}
export function applyFeatureSchema(db: DB, f: Feature) {
  if (f.schema) db.exec(f.schema);
  f.migrate?.(db);
}

/** MCP tools of Alexandria's built-in parts (always offered, subject to each tool's own who-flags). */
export const featureMcpTools = () => BUILT_IN.flatMap((f) => f.mcpTools ?? []);
/** MCP tools of addons that came as packages, by part: offered only in the worlds where that part is on. */
export const packagedMcpTools = () => [...ADDONS.values()].flatMap((a) => a.features).filter((f) => f.mcpTools?.length).map((f) => ({ id: f.id, tools: f.mcpTools! }));
/** Code mods (core/codemods.ts) that bring MCP tools, with the house rules that switch them on per world. */
export const codeModMcpTools = () => CODE.filter((f) => f.mcpTools?.length).map((f) => ({
  id: f.id,
  rules: (f.houseRules ?? []).map((r: any) => (typeof r === 'string' ? r : r?.id)).filter((x): x is string => typeof x === 'string'),
  tools: f.mcpTools!,
}));
export const featureDataDirs = () => [...new Set(FEATURES.flatMap((f) => f.dataDirs ?? []))];
