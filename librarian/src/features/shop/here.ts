// Where the party is, for shops: one town (a shop location) per world. When the
// party arrives in a town, every shop bound to it opens (or shows its closed
// sign, or stays as it is: each shop's "when the party is here" setting); the
// town they left hides its shops again. The GM moves the party on the Shops
// page, the assistant with set_party_location, and other features (the travel
// log, the session log) from code:
//
//   import { arriveAt } from '../shop/index.ts';
//   arriveAt(d, worldId, { pageId }, { by: accountId, via: 'travel' }); // or { townId } or { name: 'Brindle' }, or null to leave
//
// See docs/SHOPS.md "Where the party is".
import type { Deps } from '../../app.ts';
import { type DB, all, one, run, tx } from '../../core/db.ts';
import { HttpError, now } from '../../core/util.ts';
import { arrivedHooks } from '../../core/hooks.ts';
import { getClock } from '../clock/api.ts';
import type { TownRow } from './market.ts';
import { liveTownPct, playerVisible, priceWord, type ShopRow } from './shops.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS shop_here (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  town_id TEXT,
  since_min INTEGER,
  via TEXT NOT NULL DEFAULT 'gm',
  by_id TEXT,
  at TEXT NOT NULL
);
`;

/** What a shop does when the party arrives in its town. "stay": the GM opens it by hand. */
export const HERE_STATUSES = ['open', 'closed', 'stay'] as const;
export type HereStatus = (typeof HERE_STATUSES)[number];

const cols = (db: DB, t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
export function migrate(db: DB) {
  if (!cols(db, 'shops').includes('here_status')) db.exec(`ALTER TABLE shops ADD COLUMN here_status TEXT NOT NULL DEFAULT 'open'`);
  // Opening hours on the world clock (core/hours.ts); '{}' is open all day and night.
  if (!cols(db, 'shops').includes('hours')) db.exec(`ALTER TABLE shops ADD COLUMN hours TEXT NOT NULL DEFAULT '{}'`);
}

interface HereRow { world_id: string; town_id: string | null; since_min: number | null; via: string; by_id: string | null; at: string }

/** The town the party is in now, or null. */
export function partyTown(db: DB, worldId: string): (TownRow & { via: string; since_min: number | null; at: string }) | null {
  const h = one<HereRow>(db, 'SELECT * FROM shop_here WHERE world_id = ?', worldId);
  if (!h?.town_id) return null;
  const t = one<TownRow>(db, 'SELECT * FROM shop_towns WHERE id = ? AND world_id = ?', h.town_id, worldId);
  return t ? { ...t, via: h.via, since_min: h.since_min, at: h.at } : null;
}

/** A town by its id, its location page, or its name (case and punctuation ignored). */
export function findTown(db: DB, worldId: string, q: { townId?: string | null; pageId?: string | null; name?: string | null }): TownRow | null {
  if (q.townId) return one<TownRow>(db, 'SELECT * FROM shop_towns WHERE id = ? AND world_id = ?', q.townId, worldId) ?? null;
  if (q.pageId) return one<TownRow>(db, 'SELECT * FROM shop_towns WHERE location_page_id = ? AND world_id = ? ORDER BY name LIMIT 1', q.pageId, worldId) ?? null;
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const want = q.name ? key(q.name) : '';
  if (!want) return null;
  return all<TownRow>(db, 'SELECT * FROM shop_towns WHERE world_id = ?', worldId).find((t) => key(t.name) === want) ?? null;
}

export interface Moved { town: TownRow | null; left: TownRow | null; opened: string[]; closed: string[]; hidden: string[] }

/**
 * The party is in this town now (null: on the road, in no town). Shops of the town they left that follow the party are
 * hidden; shops of the new town open or show closed, per their "when the party is here" setting. Shops set to "stay",
 * and shops with no town (the general list), are never touched. Emits the live events and writes the audit log.
 */
export function setPartyTown(d: Deps, worldId: string, townId: string | null, o: { by?: string | null; via?: string } = {}): Moved {
  const { db } = d;
  const town = townId ? one<TownRow>(db, 'SELECT * FROM shop_towns WHERE id = ? AND world_id = ?', townId, worldId) ?? null : null;
  if (townId && !town) throw new HttpError(404, 'Town not found');
  const prev = partyTown(db, worldId);
  const out: Moved = { town, left: prev && prev.id !== town?.id ? prev : null, opened: [], closed: [], hidden: [] };
  const changed: { s: ShopRow; was: boolean }[] = [];
  const set = (s: ShopRow, status: 'open' | 'closed' | 'hidden') => {
    if (s.status === status) return;
    run(db, 'UPDATE shops SET status = ?, updated_at = ? WHERE id = ?', status, now(), s.id);
    changed.push({ s: { ...s, status }, was: playerVisible(s) });
    (status === 'open' ? out.opened : status === 'closed' ? out.closed : out.hidden).push(s.name);
  };
  tx(db, () => {
    if (out.left) for (const s of all<ShopRow>(db, `SELECT * FROM shops WHERE town_id = ? AND here_status <> 'stay'`, out.left.id)) set(s, 'hidden');
    if (town) for (const s of all<ShopRow>(db, `SELECT * FROM shops WHERE town_id = ? AND here_status <> 'stay'`, town.id)) set(s, s.here_status === 'closed' ? 'closed' : 'open');
    run(db, `INSERT INTO shop_here (world_id, town_id, since_min, via, by_id, at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(world_id) DO UPDATE SET town_id = excluded.town_id, since_min = excluded.since_min, via = excluded.via, by_id = excluded.by_id, at = excluded.at`,
    worldId, town?.id ?? null, getClock(db, worldId).minutes, String(o.via ?? 'gm').slice(0, 20), o.by ?? null, now());
    const detail = `${town ? `arrived in ${town.name}` : 'left town'}${out.left ? ` (left ${out.left.name})` : ''}: ${out.opened.length} opened, ${out.closed.length} closed, ${out.hidden.length} hidden`;
    run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, o.by ?? null, 'shop.here', detail.slice(0, 500), now());
  });
  for (const { s, was } of changed) d.hub.emit(worldId, 'shop', { id: s.id }, (v) => v.role === 'gm' || (v.role === 'player' && (playerVisible(s) || was)));
  // Players hear the town's public name only; the GM gets the id.
  d.hub.emit(worldId, 'shop-here', { town: town ? { name: town.name } : null }, (v) => v.role === 'player');
  d.hub.emit(worldId, 'shop-here', { townId: town?.id ?? null, name: town?.name ?? null, via: o.via ?? 'gm' }, (v) => v.role === 'gm');
  d.hub.emit(worldId, 'shop-towns', {}, (v) => v.role === 'gm');
  if ((prev?.id ?? null) !== (town?.id ?? null)) arrivedHooks(db, worldId, town ? { id: town.id, name: town.name, pageId: town.location_page_id ?? null } : null, String(o.via ?? 'gm'));
  return out;
}

/** For other features: move the party by town id, location page or town name; null leaves town. Null when no town matches. */
export function arriveAt(d: Deps, worldId: string, where: { townId?: string | null; pageId?: string | null; name?: string | null } | null, o: { by?: string | null; via?: string } = {}): Moved | null {
  if (!where) return setPartyTown(d, worldId, null, o);
  const t = findTown(d.db, worldId, where);
  return t ? setPartyTown(d, worldId, t.id, o) : null;
}

/** What a player may know of where the party is: the town's name, its public description and its prices in words. */
export const hereForPlayer = (db: DB, worldId: string) => {
  const t = partyTown(db, worldId);
  return t ? { name: t.name, description: t.description, prices: priceWord(liveTownPct(db, worldId, t)) } : null;
};
