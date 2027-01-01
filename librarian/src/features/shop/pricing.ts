// Every price a shop shows is worked out here and nowhere else, in this order:
//   1. the item's cost in copper (shop_items.cost_cp, always at the world's
//      standard prices)
//   2. the world's level (worldPricePct) x the town's level (liveTownPct)
//   3. the shop's markup -> listPrice; a line's own price replaces 1 to 3
//   4. the player's reputation and best deal -> personalPrice
//   5. what a keeper pays for things players sell -> worldUsual, sellUnit
// tidyCp rounds a worked-out price to coins people would really ask for.
//
// To scale a whole world's money, change worldPricePct: stock, drafts, haggles
// and sales all follow. To change how prices are rounded, change tidyCp.
import { type DB, one } from '../../core/db.ts';
import { townPriceHooks } from '../../core/hooks.ts';
import { parseJson } from '../../core/util.ts';

interface Marked { markup_pct: number }
interface OwnPrice { price_cp: number | null }
interface Costed { cost_cp: number | null }

/** A price without odd coppers: whole gold from 100 gp, whole silver from 10 gp, exact below that. Anything with a price costs at least 1 cp. */
export const tidyCp = (cp: number) => { const step = cp >= 10_000 ? 100 : cp >= 1000 ? 10 : 1; return cp > 0 ? Math.max(1, Math.round(cp / step) * step) : 0; };

/** The world's price level in percent (setting shopWorldPricePct): +60 means everything costs 1.6 times the standard price. */
export const worldPricePct = (db: DB, worldId: string): number => { const v = Number(parseJson<Record<string, unknown>>(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings, {}).shopWorldPricePct ?? 0); return Number.isFinite(v) ? Math.max(-90, Math.min(500, Math.round(v))) : 0; };
/** Two price levels as one percent (they multiply: +60% world, +20% town = +92%). */
export const levelPct = (worldPct: number, townPct: number) => Math.round(((100 + worldPct) * (100 + townPct)) / 100 - 100);
/**
 * A town's own level as it stands now: the GM's price_pct, then whatever a hook adds (a code mod's living economy,
 * core/hooks.ts townPrices), multiplied together like the world and town levels.
 */
export const liveTownPct = (db: DB, worldId: string, town: { id: string; name: string; price_pct: number; location_page_id?: string | null } | null) =>
  town ? levelPct(town.price_pct ?? 0, townPriceHooks(db, worldId, { id: town.id, name: town.name, pageId: town.location_page_id ?? null })) : 0;

/** The list price of one, in copper: a line's own price, else cost x level x markup. null: not for sale. */
export function listPrice(pct: number, shop: Marked, st: OwnPrice, it: Costed): number | null {
  if (st.price_cp !== null && st.price_cp !== undefined) return st.price_cp;
  if (it.cost_cp === null || it.cost_cp === undefined) return null;
  if (!pct && !shop.markup_pct) return it.cost_cp;
  return tidyCp((it.cost_cp * (100 + pct) * (100 + shop.markup_pct)) / 10_000);
}
/** The same, with the level last and optional. */
export const unitPrice = (shop: Marked, st: OwnPrice, it: Costed, pct = 0): number | null => listPrice(pct, shop, st, it);

/** What one player pays: the list price less their reputation discount and their deal. Never below 10% of list. */
export function personalPrice(list: number, repPct: number, dealPct: number): number {
  const off = Math.max(-50, Math.min(90, repPct + dealPct));
  return off ? tidyCp((list * (100 - off)) / 100) : list;
}

/** What an item usually costs in this world, before any town or shop. */
export const worldUsual = (db: DB, worldId: string, costCp: number) => { const pct = worldPricePct(db, worldId); return pct ? tidyCp((costCp * (100 + pct)) / 100) : costCp; };
/** What a keeper pays for one: a share of its usual price in this world, or of what this shop charges when that is less (so a shop's own list price is never beaten; a well-liked haggler can still come out a little ahead, and the GM approves each sale). */
export const sellUnit = (usualCp: number, shopCp: number, pct: number) => Math.floor((Math.min(usualCp, shopCp) * pct) / 100);

/** A town's price level in words, for players (the numbers are already in the prices they see). */
export const priceWord = (pct: number) => (pct <= -15 ? 'cheap' : pct < -4 ? 'a little cheap' : pct <= 4 ? 'fair' : pct <= 15 ? 'a little dear' : pct <= 40 ? 'dear' : 'steep');
