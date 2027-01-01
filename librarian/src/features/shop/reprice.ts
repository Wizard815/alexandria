// The item database as the Base System's price book (core/money.ts): what an item costs here, and taking another game
// module's prices as the standard. Only rows still at a book price change; a price the GM set stays.
import type { Deps } from '../../app.ts';
import { type DB, all, run, tx } from '../../core/db.ts';
import { available, enabledIds } from '../modules/store.ts';
import { ensureSeeded, moduleItems, nameKey } from './items.ts';

const bookOf = (db: DB, worldId: string, moduleId: string): Map<string, number> => {
  const out = new Map<string, number>();
  try { for (const x of moduleItems(db, worldId, moduleId)) if (x.costCp !== null && !out.has(nameKey(x.name))) out.set(nameKey(x.name), x.costCp); } catch { /* the module is gone */ }
  return out;
};

export function costs(db: DB, worldId: string, names: string[]): Map<string, number> {
  ensureSeeded(db, worldId, enabledIds(db, worldId));
  const byKey = new Map(names.map((n) => [nameKey(n), n]));
  const out = new Map<string, number>();
  const keys = [...byKey.keys()];
  if (!keys.length) return out;
  for (const r of all<{ name_key: string; cost_cp: number }>(db, `SELECT name_key, cost_cp FROM shop_items WHERE world_id = ? AND cost_cp IS NOT NULL AND name_key IN (${keys.map(() => '?').join(',')})`, worldId, ...keys)) out.set(byKey.get(r.name_key)!, r.cost_cp);
  return out;
}

export function rebase(d: Deps, worldId: string, moduleId: string): number {
  const { db } = d;
  ensureSeeded(db, worldId, enabledIds(db, worldId));
  const next = bookOf(db, worldId, moduleId);
  // Every book this world could have taken prices from, on or off: a price in none of them is the GM's own.
  const books = new Map(available(db, worldId).map((m) => [m.id, bookOf(db, worldId, m.id)]));
  const inABook = (key: string, cp: number) => [...books.values()].some((b) => b.get(key) === cp);
  let n = 0;
  tx(db, () => {
    for (const r of all<{ id: string; name_key: string; cost_cp: number; updated_by: string | null }>(db, `SELECT id, name_key, cost_cp, updated_by FROM shop_items WHERE world_id = ? AND source <> 'custom' AND cost_cp IS NOT NULL`, worldId)) {
      const to = next.get(r.name_key);
      if (to === undefined || to === r.cost_cp) continue;
      // Edited by someone, to a price no book has: it stays.
      if (r.updated_by !== null && !inABook(r.name_key, r.cost_cp)) continue;
      run(db, 'UPDATE shop_items SET cost_cp = ? WHERE id = ?', to, r.id);
      n++;
    }
  });
  if (n) d.hub.emit(worldId, 'shop-items', {}, (v) => v.role === 'gm');
  return n;
}

// The bundled SRD 5.2 data once had 15 prices that differ from the book (a longbow for 5 gp). Item databases filled
// from it are put right, row by row: only rows from that module nobody has edited, still at the wrong price,
// and only in worlds that take their prices from that module: another standard may really say 5 gp.
const WRONG: Record<string, [number, number]> = {
  "Alchemist's Fire": [2500, 5000], Basket: [200, 40], Bedroll: [200, 100], Blanket: [500, 50], Caltrops: [200, 100], Chest: [5000, 500],
  "Clothes, Traveler's": [500, 200], 'Component Pouch': [200, 2500], Dart: [500, 5], 'Hand Crossbow': [2500, 7500], Javelin: [500, 50],
  Longbow: [500, 5000], Parchment: [300, 10], "Poisoner's Kit": [500, 5000], Spear: [500, 100],
};
const HERE = `world_id IN (SELECT id FROM worlds WHERE COALESCE(json_extract(settings, '$.moneyPriceModule'), '') IN ('', 'dnd-2024'))`;
const WEAPONS = ['Dart', 'Hand Crossbow', 'Javelin', 'Longbow', 'Spear'];
export function correctPrices(db: DB) {
  tx(db, () => {
    for (const [name, [was, is]] of Object.entries(WRONG)) {
      run(db, `UPDATE shop_items SET cost_cp = ? WHERE source = 'dnd-2024' AND updated_by IS NULL AND name_key = ? AND cost_cp = ? AND ${HERE}`, is, nameKey(name), was);
      // The +1, +2 and +3 versions carry the plain weapon's price on top of their own (400, 3,500 and 35,000 gp).
      if (WEAPONS.includes(name)) for (const [i, magic] of [40_000, 350_000, 3_500_000].entries()) run(db, `UPDATE shop_items SET cost_cp = ? WHERE source = 'dnd-2024' AND updated_by IS NULL AND name_key = ? AND cost_cp = ? AND ${HERE}`, magic + is, nameKey(`${name}, +${i + 1}`), magic + was);
    }
  });
}
