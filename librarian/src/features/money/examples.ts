// What things cost, for the Money page: a short list of goods, magic, crafting and services at book price. The page
// puts the world's price level on top. Goods come from the module whose prices the GM picked (or the world's own item
// database when an item is in it); magic, crafting and services the modules do not hold come from the SRD 5.2.1
// (CC-BY-4.0), page numbers below.
import type { DB } from '../../core/db.ts';
import { priceBook } from '../../core/money.ts';
import { DEFAULT_MODULE, available, enabledIds, leftOut, moduleDoc } from '../modules/store.ts';

const UNIT: Record<string, number> = { pp: 1000, gp: 100, ep: 50, sp: 10, cp: 1 };
const gp = (n: number) => n * 100;
const norm = (s: string) => s.toLowerCase().replace(/’/g, "'").trim();

export interface Example { name: string; cp: number; note?: string; /** Where the price is from: the module's name, "Your item list" (a price that differs from it), "Item list" (the module has none) or "SRD 5.2". */ from: string }
export interface ExampleGroup { id: 'goods' | 'magic' | 'crafting' | 'services'; title: string; rows: Example[] }

/** A module's listed prices by lower-case item name, in copper. */
export function modulePrices(db: DB, worldId: string, moduleId: string): { name: string; costs: Map<string, { name: string; cp: number }> } | null {
  const m = moduleDoc(db, worldId, moduleId);
  if (!m) return null;
  const skip = leftOut(db, worldId, moduleId);
  const costs = new Map<string, { name: string; cp: number }>();
  for (const t of m.doc.terms) {
    if (t.kind !== 'item' || skip.has(t.id)) continue;
    const c = (t.data as any)?.cost;
    if (c && typeof c.quantity === 'number' && c.quantity > 0 && UNIT[c.unit] && !costs.has(norm(t.term))) costs.set(norm(t.term), { name: t.term, cp: Math.round(c.quantity * UNIT[c.unit]) });
  }
  return { name: m.doc.name, costs };
}

/** The modules a GM can take prices from: enabled in this world, with at least one price. */
export function priceModules(db: DB, worldId: string): { id: string; name: string; prices: number }[] {
  const known = new Set(available(db, worldId).map((m) => m.id));
  const out: { id: string; name: string; prices: number }[] = [];
  for (const id of enabledIds(db, worldId)) {
    const p = known.has(id) ? modulePrices(db, worldId, id) : null;
    if (p?.costs.size) out.push({ id, name: p.name, prices: p.costs.size });
  }
  return out;
}

/** The module whose prices are the standard: the GM's pick while it is on, else the first enabled one with prices, else the SRD 5.2. */
export function basisOf(db: DB, worldId: string, picked: string): string {
  const list = priceModules(db, worldId);
  return list.find((m) => m.id === picked)?.id ?? list[0]?.id ?? DEFAULT_MODULE;
}

// Each line: what the page calls it, the names it goes by in the modules, and its SRD 5.2.1 price for a module without it.
type Line = [string, string[], number, string?];
const GOODS: Line[] = [
  ['Torch', ['torch'], 1], ['Rations, one day', ['rations', 'rations (1 day)'], 50], ['Backpack', ['backpack'], gp(2)],
  ['Rope', ['rope', 'rope, hempen (50 feet)'], gp(1)], ['Dagger', ['dagger'], gp(2)], ['Shield', ['shield'], gp(10)],
  ['Longsword', ['longsword'], gp(15)], ['Longbow', ['longbow'], gp(50)], ['Chain mail', ['chain mail'], gp(75)], ['Plate armor', ['plate armor'], gp(1500)],
];
// SRD 5.2.1 p. 206 values by rarity; p. 95 the healing potion; a scroll sells for double its scribing cost (p. 103).
const MAGIC: Line[] = [
  ['Potion of Healing', ['potion of healing'], gp(50), 'common'], ['Scroll, level 1 spell', ['spell scroll: shield', 'spell scroll, level 1'], gp(50), 'common'],
  ['Scroll of Fireball, level 3', ['spell scroll: fireball'], gp(300), 'uncommon'], ['Bag of Holding', ['bag of holding'], gp(400), 'uncommon'],
  ['+1 longsword', ['longsword, +1'], gp(415), 'uncommon'], ['Flame Tongue', ['flame tongue'], gp(4000), 'rare'],
  ['Staff of Power', ['staff of power'], gp(40_000), 'very rare'],
];
// SRD 5.2.1 pp. 100-102.
const SERVICES: [string, number, string?][] = [
  ['Mug of ale', 4], ['Modest meal', 10], ['Modest inn room', 50, 'a night'], ['Wealthy inn room', gp(2), 'a night'],
  ['Laborer or porter', 20, 'a day'], ['Skilled hireling', gp(2), 'a day'], ['Messenger', 2, 'a mile'], ['Stabling', 50, 'a day'], ['Riding horse', gp(75)],
  ['Level 1 spell cast for you', gp(50)], ['Level 3 spell cast for you', gp(300)],
];
// SRD 5.2.1 pp. 103 and 206: raw materials.
const CRAFTING: [string, number, string][] = [
  ['Brew a Potion of Healing', gp(25), '1 day'], ['Scribe a level 1 scroll', gp(25), '1 day'], ['Scribe a level 3 scroll', gp(150), '5 days'],
  ['Make an uncommon magic item', gp(200), '10 days'], ['Make a rare magic item', gp(2000), '50 days'],
];

export function examples(db: DB, worldId: string, basis: string): ExampleGroup[] {
  const mod = modulePrices(db, worldId, basis);
  const lines = [...GOODS, ...MAGIC];
  const own = priceBook(db, worldId)?.costs(db, worldId, lines.flatMap((l) => l[1])) ?? new Map<string, number>();
  const price = ([name, names, book, note]: Line): Example => {
    const inMod = names.map((n) => mod?.costs.get(n)).find(Boolean);
    const mine = names.map((n) => own.get(n)).find((v) => v !== undefined);
    if (mine !== undefined && mine !== inMod?.cp) return { name, cp: mine, note, from: inMod ? 'Your item list' : 'Item list' };
    return inMod ? { name, cp: inMod.cp, note, from: mod!.name } : { name, cp: book, note, from: 'SRD 5.2' };
  };
  const goods = GOODS.map(price);
  // A module of another kind (a sci-fi or homebrew list) may hold none of these: a few of its own things then lead.
  if (mod && !GOODS.some((l) => l[1].some((n) => mod.costs.has(n))) && mod.costs.size) {
    const all = [...mod.costs.values()].sort((a, b) => a.cp - b.cp || a.name.localeCompare(b.name));
    const at = [...new Set([0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => Math.round(f * (all.length - 1))))];
    goods.splice(0, goods.length, ...at.map((i) => ({ name: all[i].name, cp: all[i].cp, from: mod.name })));
  }
  const cost = (n: string) => GOODS.filter((l) => l[0] === n).map(price)[0];
  const half = (n: string): Example => { const x = cost(n); return { name: `Materials for ${n.toLowerCase()}`, cp: Math.max(1, Math.floor(x.cp / 2)), note: `${Math.ceil(x.cp / 1000)} days`, from: x.from }; };
  return [
    { id: 'goods', title: 'Everyday goods', rows: goods },
    { id: 'magic', title: 'Magic items', rows: MAGIC.map(price) },
    { id: 'crafting', title: 'Crafting', rows: [half('Longsword'), half('Plate armor'), ...CRAFTING.map(([name, cp, note]) => ({ name, cp, note, from: 'SRD 5.2' }))] },
    { id: 'services', title: 'Services', rows: SERVICES.map(([name, cp, note]) => ({ name, cp, note, from: 'SRD 5.2' })) },
  ];
}
