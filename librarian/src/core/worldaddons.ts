// Which addon packages each world uses (docs/ADDONS.md, "Addons per world"). The gateway (this server, its admin)
// installs and updates packages for everyone; each world's GM picks which of them their world has. A person in a
// world gets the Base System plus that world's addons, nothing else: the server answers an addon's world routes only
// in worlds that have it on, and the browser is sent only those addons' code.
//
// A new world starts with the Base System alone. When a package is installed for the first time, existing worlds get
// it on only if it came with the image (it was part of the app they already had); one the admin adds later is off
// until a GM turns it on.
import type { DB } from './db.ts';
import { all, one, run } from './db.ts';

export const WORLD_ADDONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS world_addons (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  addon_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (world_id, addon_id)
);
CREATE TABLE IF NOT EXISTS addons_seen (addon_id TEXT PRIMARY KEY, at TEXT NOT NULL);
`;

const cache = new WeakMap<DB, Map<string, Set<string>>>();
const ready = new WeakSet<DB>();

function ensure(db: DB) {
  if (ready.has(db)) return;
  db.exec(WORLD_ADDONS_SCHEMA);
  ready.add(db);
}

/** The addon packages a world has on. */
export function worldAddons(db: DB, worldId: string): Set<string> {
  ensure(db);
  let m = cache.get(db);
  if (!m) { m = new Map(); cache.set(db, m); }
  let s = m.get(worldId);
  if (!s) {
    s = new Set(all<{ addon_id: string }>(db, 'SELECT addon_id FROM world_addons WHERE world_id = ?', worldId).map((r) => r.addon_id));
    m.set(worldId, s);
  }
  return s;
}

export function setWorldAddon(db: DB, worldId: string, addonId: string, on: boolean) {
  ensure(db);
  if (on) run(db, 'INSERT OR IGNORE INTO world_addons (world_id, addon_id, at) VALUES (?, ?, ?)', worldId, addonId, new Date().toISOString());
  else run(db, 'DELETE FROM world_addons WHERE world_id = ? AND addon_id = ?', worldId, addonId);
  cache.get(db)?.delete(worldId);
}

/** The worlds that have each addon on. */
export function addonWorlds(db: DB): Map<string, string[]> {
  ensure(db);
  const out = new Map<string, string[]>();
  for (const r of all<{ addon_id: string; world_id: string }>(db, 'SELECT addon_id, world_id FROM world_addons ORDER BY world_id')) {
    const l = out.get(r.addon_id);
    if (l) l.push(r.world_id); else out.set(r.addon_id, [r.world_id]);
  }
  return out;
}

/**
 * Packages the server has not seen before: a bundled one (it came with the image, so the worlds had it already) goes
 * on in every existing world; any other starts off everywhere. Each package is seen once, so a GM's choice sticks.
 */
export function seedNewAddons(db: DB, installed: { id: string; from: string }[]) {
  ensure(db);
  const now = new Date().toISOString();
  for (const a of installed) {
    if (one(db, 'SELECT 1 AS x FROM addons_seen WHERE addon_id = ?', a.id)) continue;
    if (a.from === 'bundled') run(db, 'INSERT OR IGNORE INTO world_addons (world_id, addon_id, at) SELECT id, ?, ? FROM worlds', a.id, now);
    run(db, 'INSERT INTO addons_seen (addon_id, at) VALUES (?, ?)', a.id, now);
  }
  cache.delete(db);
}

// Which addon a part comes with (features/registry.ts sets this: only parts loaded from a package count; parts compiled
// into the build are on in every world).
let addonOf: (featureId: string) => string | null = () => null;
let ruleAddonOf: (ruleId: string) => string | null = () => null;
export function setPartAddon(fn: (featureId: string) => string | null, rules: (ruleId: string) => string | null) { addonOf = fn; ruleAddonOf = rules; }
export const addonOfPart = (featureId: string) => addonOf(featureId);

/** The addon a part comes with when this world does not have it on (its routes, rules and hooks are off here); else null. */
export function partOffIn(db: DB, worldId: string, featureId: string): string | null {
  const a = addonOf(featureId);
  if (!a) return null;
  try { return worldAddons(db, worldId).has(a) ? null : a; } catch { return null; }
}

/** Is this house rule off in this world because the addon it comes with (as a part's rule or a file in its package) is? */
export function ruleOffIn(db: DB, worldId: string, ruleId: string, featureId?: string): boolean {
  if (featureId && partOffIn(db, worldId, featureId)) return true;
  const a = ruleAddonOf(ruleId);
  if (!a) return false;
  try { return !worldAddons(db, worldId).has(a); } catch { return false; }
}
