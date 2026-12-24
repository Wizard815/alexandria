// Atlas import, the writing half: what a parsed atlas would make in this world (the preview) and making it. A name that
// already exists is skipped, so importing the same file again changes nothing.
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { id as newId, now } from '../../core/util.ts';
import type { Atlas, AtlasPlace, AtlasRegion, AtlasRoute } from './parse.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS atlas_regions (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  form TEXT NOT NULL DEFAULT '',
  capital TEXT NOT NULL DEFAULT '',
  parent TEXT NOT NULL DEFAULT '',
  places INTEGER NOT NULL DEFAULT 0,
  population INTEGER,
  map_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS atlas_regions_world ON atlas_regions (world_id, kind);
CREATE TABLE IF NOT EXISTS atlas_imports (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  map_name TEXT NOT NULL,
  source TEXT NOT NULL,
  map_id TEXT NOT NULL,
  made TEXT NOT NULL,
  by TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS atlas_imports_world ON atlas_imports (world_id, at);
`;

export const MAX_POIS = 500; // the travel feature's own cap
export interface Options {
  mapId: string;
  /** Show the new places to players at once (default: hidden until the GM reveals them). */
  reveal: boolean;
  /** Routes as GM-only drafts (default) or put to the party. */
  routeVisibility: 'gm' | 'party';
  places: boolean; routes: boolean; regions: boolean; shops: boolean;
  /** Leave out places with fewer people than this. */
  minPopulation: number;
  /** Leave out sea routes. */
  seaRoutes: boolean;
}
export const DEFAULTS: Options = { mapId: 'world', reveal: false, routeVisibility: 'gm', places: true, routes: true, regions: true, shops: true, minPopulation: 0, seaRoutes: true };

export interface Plan {
  map: string; source: string; mapId: string; unit: string; scale: number | null;
  places: { make: AtlasPlace[]; skip: string[]; over: number };
  routes: { make: AtlasRoute[]; skip: string[] };
  regions: { make: AtlasRegion[]; skip: string[] };
  shops: { make: AtlasPlace[]; skip: string[] };
  warnings: string[];
}

const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const hasTable = (db: DB, t: string) => !!one(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", t);

/** What importing would make and what it would skip as already there. Changes nothing. */
export function planImport(db: DB, w: string, a: Atlas, o: Options): Plan {
  const warnings = [...a.warnings];
  const split = <T extends { name: string }>(items: T[], have: Set<string>): { make: T[]; skip: string[] } => {
    const make: T[] = []; const skip: string[] = []; const seen = new Set(have);
    for (const it of items) { const k = key(it.name); if (seen.has(k)) skip.push(it.name); else { seen.add(k); make.push(it); } }
    return { make, skip };
  };

  const poiHave = new Set(all<{ name: string }>(db, 'SELECT name FROM travel_pois WHERE world_id = ? AND map_id = ?', w, o.mapId).map((r) => key(r.name)));
  const wanted = o.places ? a.places.filter((p) => (p.population ?? Infinity) >= o.minPopulation) : [];
  const p = split(wanted, poiHave);
  const room = Math.max(0, MAX_POIS - (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM travel_pois WHERE world_id = ?', w)?.n ?? 0));
  let over = 0;
  if (p.make.length > room) {
    over = p.make.length - room;
    p.make = [...p.make].sort((x, y) => (y.population ?? 0) - (x.population ?? 0)).slice(0, room);
    warnings.push(`A world holds at most ${MAX_POIS} points of interest: the ${over} smallest place${over === 1 ? '' : 's'} left out. Raise "smallest place" to choose which.`);
  }

  const routeHave = new Set(all<{ name: string }>(db, 'SELECT name FROM travel_routes WHERE world_id = ?', w).map((r) => key(r.name)));
  const routes = split(o.routes ? a.routes.filter((r) => o.seaRoutes || r.group !== 'searoutes') : [], routeHave);

  const regionHave = new Set(all<{ kind: string; name: string }>(db, 'SELECT kind, name FROM atlas_regions WHERE world_id = ?', w).map((r) => `${r.kind}:${key(r.name)}`));
  const regions: Plan['regions'] = { make: [], skip: [] };
  if (o.regions) for (const r of a.regions) { const k = `${r.kind}:${key(r.name)}`; if (regionHave.has(k)) regions.skip.push(r.name); else { regionHave.add(k); regions.make.push(r); } }

  const shops: Plan['shops'] = { make: [], skip: [] };
  if (o.shops) {
    if (!hasTable(db, 'shop_towns')) warnings.push('Shops are not installed in this server, so no shop places are made.');
    else {
      const have = new Set(all<{ name: string }>(db, 'SELECT name FROM shop_towns WHERE world_id = ?', w).map((r) => key(r.name)));
      const s = split(wanted.filter((x) => x.market), have);
      shops.make = s.make; shops.skip = s.skip;
    }
  }
  return {
    map: a.name, source: a.source, mapId: o.mapId, unit: a.unit, scale: a.scale,
    places: { make: p.make, skip: p.skip, over }, routes, regions, shops, warnings,
  };
}

const BIOME_PLACE: Record<string, 'village' | 'town' | 'city'> = { hamlet: 'village', village: 'village', town: 'town', city: 'city', metropolis: 'city' };

export interface Made { places: number; routes: number; regions: number; shops: number }

/** Makes what planImport said it would. */
export function applyImport(db: DB, w: string, a: Atlas, plan: Plan, o: Options, by: string | null): Made {
  const at = now();
  const made: Made = { places: 0, routes: 0, regions: 0, shops: 0 };
  tx(db, () => {
    for (const p of plan.places.make) {
      run(db, 'INSERT INTO travel_pois (id, world_id, map_id, x, y, radius, name, kind, note, gm_note, effect, extra_days, place, template_id, page_id, hidden, made_by, created_at, updated_at, trig) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        newId('poi_'), w, plan.mapId, p.x, p.y, p.size === 'hamlet' || p.size === 'village' ? 1.5 : 2.5, p.name.slice(0, 120), 'settlement', p.note, `Imported from ${a.name} (${a.source}).`, '', 0,
        BIOME_PLACE[p.size] ?? 'town', null, null, o.reveal ? 0 : 1, 'atlas', at, at, '');
      made.places++;
    }
    for (const r of plan.routes.make) {
      run(db, 'INSERT INTO travel_routes (id, world_id, map_id, pic, aspect, name, points, legs, to_label, to_page_id, status, visibility, progress, extra_days, passed, note, proposed_by, created_at, updated_at, plan_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        newId('tr_'), w, plan.mapId, 'none', a.aspect, r.name.slice(0, 120), JSON.stringify(r.points), JSON.stringify(r.legs.map((l) => (l.dist == null ? { terrain: l.terrain } : { terrain: l.terrain, dist: l.dist }))),
        r.to.slice(0, 120), null, 'proposed', o.routeVisibility, 0, 0, '[]', `Imported from ${a.name}.`, by, at, at, null);
      made.routes++;
    }
    for (const g of plan.regions.make) {
      run(db, 'INSERT INTO atlas_regions (id, world_id, kind, name, form, capital, parent, places, population, map_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        newId('reg_'), w, g.kind, g.name, g.form, g.capital, g.parent, g.places, g.population, a.name, at);
      made.regions++;
    }
    for (const s of plan.shops.make) {
      run(db, 'INSERT INTO shop_towns (id, world_id, name, size, price_pct, description, gm_notes, location_page_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        newId('twn_'), w, s.name.slice(0, 120), s.size, s.capital ? 5 : 0, `${s.size[0].toUpperCase()}${s.size.slice(1)}${s.region ? ` in ${s.region}` : ''}, with a market.`, `Imported from ${a.name} (${a.source}).`, null, at, at);
      made.shops++;
    }
    if (made.places + made.routes + made.regions + made.shops > 0) {
      run(db, 'INSERT INTO atlas_imports (id, world_id, map_name, source, map_id, made, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId('ati_'), w, a.name.slice(0, 120), a.source, plan.mapId, JSON.stringify(made), by, at);
      run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', w, by, 'atlas.import', `${a.name}: ${made.places} places, ${made.routes} routes, ${made.regions} regions, ${made.shops} shop places`.slice(0, 500), at);
    }
  });
  return made;
}
