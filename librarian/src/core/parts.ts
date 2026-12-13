// Parts: every feature folder carries a feature.json that says what it is, which version it is, which addon it
// belongs to and which other parts it needs (with a version range). This is step 1 of making Alexandria a small
// Base System plus addons, plugins and rules: the needs are written down and checked, nothing is switched off yet.
//
// Words (Wizard, 2026-12-10): Base System = what every world has; Addon = a part a world can turn off (was "mod");
// Plugin = an addon that lives under another (was "sub-mod"); Rules = house rules (rule files in mods/).
//
//   { "name": "Player sheet", "version": "1.0.0", "kind": "base" | "addon" | "plugin",
//     "addon": "player-sheet", "addonName": "Player sheet", "parent"?: "<part id>",
//     "requires": { "<part id>": "^1" }, "worksWith"?: { "<part id>": "^1" } }
//
// kind base = always on in every world; addon = a part a world will be able to turn off; plugin = an addon that
// lives under another (its `parent`, which it also needs). `addon` groups several parts into one addon a GM sees
// (Minerva is agent + minerva + active + ...). Version ranges use the same reader as rules (features/mods/semver.ts).
import fs from 'node:fs';
import path from 'node:path';
import { parseRange, parseVer, satisfies } from '../features/mods/semver.ts';

export type PartKind = 'base' | 'addon' | 'plugin';
export interface PartManifest {
  id: string;
  name: string;
  version: string;
  kind: PartKind;
  /** The addon this part belongs to, as a GM sees it (several parts can share one). */
  addon: string;
  addonName: string;
  /** A plugin's parent part. */
  parent: string | null;
  /** Part id → version range. Needed: without them this part does not load. */
  requires: Record<string, string>;
  /** Part id → version range. Used when present, never needed. */
  worksWith: Record<string, string>;
  /** Where it came from: a built-in feature folder or an approved code mod. */
  source: 'built-in' | 'code-mod';
}

const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const KINDS: readonly PartKind[] = ['base', 'addon', 'plugin'];

function ranges(v: unknown, what: string, errs: string[]): Record<string, string> {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) { errs.push(`${what} must be an object of part id: version range`); return {}; }
  const out: Record<string, string> = {};
  for (const [k, r] of Object.entries(v)) {
    if (!ID.test(k)) { errs.push(`${what}: "${k}" is not a part id`); continue; }
    if (typeof r !== 'string' || !parseRange(r)) { errs.push(`${what}.${k}: "${String(r)}" is not a version range (like "^1", ">=1.2" or "*")`); continue; }
    out[k] = r.trim() || '*';
  }
  return out;
}

/** Reads one manifest object. Throws with every problem at once. */
export function readPartManifest(id: string, o: any, source: PartManifest['source'] = 'built-in'): PartManifest {
  const errs: string[] = [];
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`${id}: feature.json must be an object`);
  const str = (v: unknown, what: string, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : (errs.push(`${what} must be text (1 to ${max} characters)`), ''));
  const name = str(o.name, 'name', 80);
  const version = str(o.version, 'version', 20);
  if (version && !parseVer(version)) errs.push(`version must look like 1.0.0`);
  const kind = KINDS.includes(o.kind) ? (o.kind as PartKind) : (errs.push(`kind must be one of ${KINDS.join(', ')}`), 'addon' as PartKind);
  const addon = typeof o.addon === 'string' && ID.test(o.addon) ? o.addon : (errs.push('addon must be an addon id (lowercase letters, digits, dashes)'), id);
  const addonName = typeof o.addonName === 'string' && o.addonName.trim() ? o.addonName.trim().slice(0, 80) : name;
  const parent = o.parent === undefined || o.parent === null ? null : typeof o.parent === 'string' && ID.test(o.parent) ? o.parent : (errs.push('parent must be a part id'), null);
  if (kind === 'plugin' && !parent) errs.push('a plugin needs a parent');
  if (kind !== 'plugin' && parent) errs.push('only a plugin has a parent');
  const requires = ranges(o.requires, 'requires', errs);
  const worksWith = ranges(o.worksWith, 'worksWith', errs);
  if (requires[id] || worksWith[id]) errs.push('a part cannot need itself');
  for (const k of Object.keys(worksWith)) if (requires[k]) errs.push(`${k} cannot be in both requires and worksWith`);
  // A plugin always needs its parent.
  if (parent && !requires[parent]) requires[parent] = '*';
  for (const k of Object.keys(o)) if (!['name', 'version', 'kind', 'addon', 'addonName', 'parent', 'requires', 'worksWith', '$schema'].includes(k)) errs.push(`"${k}" is not a manifest field`);
  if (errs.length) throw new Error(`${id}/feature.json: ${errs.join('; ')}`);
  return { id, name, version, kind, addon, addonName, parent, requires, worksWith, source };
}

/** The manifest in a feature folder. Throws when it is missing or bad. */
export function loadPartManifest(dir: string, id: string): PartManifest {
  const file = path.join(dir, 'feature.json');
  if (!fs.existsSync(file)) throw new Error(`features/${id} has no feature.json (see docs/PARTS.md)`);
  let o: unknown;
  try { o = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e: any) { throw new Error(`features/${id}/feature.json is not JSON: ${e?.message ?? e}`); }
  return readPartManifest(id, o);
}

export interface PartsCheck {
  /** Must be fixed: a needed part is missing or its version is out of range. Stops the start. */
  errors: string[];
  /** A Base System part that needs an addon: these keep an addon from being turned off. Steps 2 and 3 clear them. */
  baseNeedsAddon: { part: string; needs: string }[];
  /** Groups of parts that need each other in a loop (largest first). None of them can be turned off alone. */
  knots: string[][];
}

/** Checks the whole set: needs present and in range, base needs, loops. */
export function checkParts(parts: PartManifest[]): PartsCheck {
  const by = new Map(parts.map((p) => [p.id, p]));
  const errors: string[] = [];
  const baseNeedsAddon: PartsCheck['baseNeedsAddon'] = [];
  for (const p of parts) {
    for (const [dep, range] of Object.entries(p.requires)) {
      const d = by.get(dep);
      if (!d) { errors.push(`${p.id} needs ${dep}, which is not installed`); continue; }
      if (!satisfies(d.version, range)) errors.push(`${p.id} needs ${dep} ${range}, but ${dep} is ${d.version}`);
      if (p.kind === 'base' && d.kind !== 'base') baseNeedsAddon.push({ part: p.id, needs: dep });
    }
    for (const [dep, range] of Object.entries(p.worksWith)) {
      const d = by.get(dep);
      if (d && !satisfies(d.version, range)) errors.push(`${p.id} works with ${dep} ${range}, but ${dep} is ${d.version}`);
    }
    if (p.parent && !by.has(p.parent)) errors.push(`${p.id} is a plugin of ${p.parent}, which is not installed`);
  }
  return { errors, baseNeedsAddon, knots: loops(parts) };
}

// Strongly connected groups (Tarjan), only those of two or more parts.
function loops(parts: PartManifest[]): string[][] {
  const by = new Map(parts.map((p) => [p.id, p]));
  let n = 0;
  const idx = new Map<string, number>(), low = new Map<string, number>(), on = new Set<string>(), st: string[] = [];
  const out: string[][] = [];
  const visit = (v: string) => {
    idx.set(v, n); low.set(v, n); n++; st.push(v); on.add(v);
    for (const w of Object.keys(by.get(v)!.requires)) {
      if (!by.has(w)) continue;
      if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const g: string[] = [];
      let w: string;
      do { w = st.pop()!; on.delete(w); g.push(w); } while (w !== v);
      if (g.length > 1) out.push(g.sort());
    }
  };
  for (const p of parts) if (!idx.has(p.id)) visit(p.id);
  return out.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

/** Everything a part pulls in, itself included (what turning it on would turn on). */
export function closureOf(parts: PartManifest[], id: string): string[] {
  const by = new Map(parts.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const walk = (x: string) => { if (seen.has(x) || !by.has(x)) return; seen.add(x); for (const d of Object.keys(by.get(x)!.requires)) walk(d); };
  walk(id);
  return [...seen].sort();
}

/** Every part that needs this one, directly or not (what turning it off would turn off). */
export function dependentsOf(parts: PartManifest[], id: string): string[] {
  return parts.filter((p) => p.id !== id && closureOf(parts, p.id).includes(id)).map((p) => p.id).sort();
}
