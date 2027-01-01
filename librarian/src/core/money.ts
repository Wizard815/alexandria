// The world's money (Base System): which coins it uses and how dear things are. The money part (features/money) owns
// the page and the settings; anything that shows or works out a price reads them here.
//
// Settings on the world:
//   coins              which coins are in use: 'gsc', 'all', 'gold', or a list like 'pp,gp,sp,cp'
//   shopWorldPricePct  the price level: +60 = everything costs 1.6 times the book price (the name is from when it was
//                      the Shop's own setting; it stays so every world keeps its value)
//   moneyLoot          rolled treasure follows the price level too
//   moneyPriceModule   the game module whose prices are the standard ('' = the first one with prices)
import type { Deps } from '../app.ts';
import { type DB, one } from './db.ts';
import { parseJson } from './util.ts';
import { isPartOn } from './liveparts.ts';
import { partOffIn } from './worldaddons.ts';

export const COIN_CP = { pp: 1000, gp: 100, ep: 50, sp: 10, cp: 1 } as const;
export type CoinKey = keyof typeof COIN_CP;
export const COIN_KEYS = Object.keys(COIN_CP) as CoinKey[];
const NAMED: Record<string, CoinKey[]> = { gsc: ['gp', 'sp', 'cp'], all: COIN_KEYS, gold: ['gp'] };

/** The coins a world uses, largest first. Anything unreadable is gold, silver and copper. */
export function coinList(mode: unknown): CoinKey[] {
  const m = String(mode ?? 'gsc');
  if (NAMED[m]) return NAMED[m];
  const got = m.split(',').map((x) => x.trim());
  const out = COIN_KEYS.filter((k) => got.includes(k));
  return out.length ? out : NAMED.gsc;
}

/** The coins setting as stored; throws when it is not a set of coins. The older names stay as they are. */
export function cleanCoins(v: unknown): string {
  if (typeof v === 'string' && NAMED[v]) return v;
  const got = typeof v === 'string' ? v.split(',').map((x) => x.trim()) : [];
  if (!got.length || got.some((x) => !COIN_KEYS.includes(x as CoinKey))) throw new Error('coins must be gsc, all, gold, or a list of pp, gp, ep, sp, cp');
  const list = COIN_KEYS.filter((k) => got.includes(k));
  return Object.keys(NAMED).find((n) => NAMED[n].join() === list.join()) ?? list.join(',');
}

/** An amount in the world's coins, like "12 gp, 5 sp". What the smallest coin cannot pay shows as a decimal of it. */
export function coinsText(cp: number, mode: unknown, sep = ', '): string {
  const list = coinList(mode);
  const small = list[list.length - 1];
  let n = Math.abs(Math.round(cp));
  const parts: string[] = [];
  for (const k of list) {
    const q = k === small ? n / COIN_CP[k] : Math.floor(n / COIN_CP[k]);
    if (q) parts.push(`${q.toLocaleString('en-US', { maximumFractionDigits: 3 })} ${k}`);
    n -= Math.floor(q) * COIN_CP[k];
  }
  return (cp < 0 ? '-' : '') + (parts.join(sep) || `0 ${small}`);
}

/** A price as people quote it: "15 gp", never "1 pp, 5 gp". Platinum and electrum are for purses, unless gold is not in use. */
export const priceMode = (mode: unknown): string => { const l = coinList(mode); return l.includes('gp') ? l.filter((k) => k !== 'pp' && k !== 'ep').join(',') : l.join(','); };

export const PRICE_MIN = -90;
export const PRICE_MAX = 500;
const worldSettings = (db: DB, worldId: string) => parseJson<Record<string, unknown>>(one<{ settings: string }>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings, {});
/** The price level from a world's settings, as a percent on top of book prices. */
export const priceLevelOf = (s: object): number => { const v = Number((s as Record<string, unknown>).shopWorldPricePct ?? 0); return Number.isFinite(v) ? Math.max(PRICE_MIN, Math.min(PRICE_MAX, Math.round(v))) : 0; };
export const priceLevel = (db: DB, worldId: string): number => priceLevelOf(worldSettings(db, worldId));
/** The level rolled treasure follows: the price level when the GM ties them together, else none. */
export const lootLevelOf = (s: object): number => ((s as Record<string, unknown>).moneyLoot === true ? priceLevelOf(s) : 0);
export const lootLevel = (db: DB, worldId: string): number => lootLevelOf(worldSettings(db, worldId));

/** A book price at a price level, in copper: whole gold from 100 gp, whole silver from 10 gp, and never free. */
export function atLevel(cp: number, pct: number): number {
  if (!pct || cp <= 0) return cp;
  const v = (cp * (100 + pct)) / 100;
  const step = v >= 10_000 ? 100 : v >= 1000 ? 10 : 1;
  return Math.max(1, Math.round(v / step) * step);
}

// ---- the world's own price list (a seam: the item database is part of the Shop addon) ----
export interface PriceBook {
  part: string;
  /** What these items cost in this world before the price level, by lower-case name; names it does not have are left out. */
  costs(db: DB, worldId: string, names: string[]): Map<string, number>;
  /** This module's prices are the standard now: change the items still at a book price. How many changed. */
  rebase(d: Deps, worldId: string, moduleId: string): number;
}
let book: PriceBook | null = null;
export function setPriceBook(b: PriceBook) { book = b; }

// ---- a game module was turned on, off or removed (a seam: the money part follows it, the modules part only says so) ----
let follow: ((d: Deps, worldId: string) => void) | null = null;
export function onModulesChanged(fn: (d: Deps, worldId: string) => void) { follow = fn; }
export function modulesChanged(d: Deps, worldId: string) { follow?.(d, worldId); }
export const priceBook = (db: DB, worldId: string): PriceBook | null => (book && isPartOn(book.part) && !partOffIn(db, worldId, book.part) ? book : null);
