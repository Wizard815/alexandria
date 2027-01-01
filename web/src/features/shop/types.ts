import type { Hours } from '../../ui/HoursField.tsx';
// Shapes the Shop API answers with (librarian/src/features/shop).
export interface Keeper { name?: string; race?: string; role?: string; look?: string; voice?: string; personality?: string; secret?: string; pageId?: string | null }
export interface Line {
  id: string; name: string; type: string; category: string; rarity: string; weight: number | null; description: string; properties: string;
  attunement: boolean; source: string; attribution: string; priceCp: number | null; qty: number | null; unlimited: boolean;
  // A player's own: the price before their reputation and deal, and the deal's percent.
  listPriceCp?: number | null; dealPct?: number; haggled?: boolean;
  // GM only
  itemId?: string; priceOverrideCp?: number | null; costCp?: number | null; baseQty?: number | null; hidden?: boolean; gmNote?: string; gmNotes?: string;
}
export interface Shop {
  id: string; name: string; kind: string; kindLabel: string; group?: string; description: string; status: 'hidden' | 'closed' | 'open';
  /** In the town the party is in now (Shops list). */
  here?: boolean;
  /** Players: what it takes to get in, and whether they are in. */
  door?: { kind: EntryKind; feeCp: number | null; hint: string; inside: boolean } | null;
  /** GM: the door rule (with the code word) and who is in. */
  hours?: Hours | { label: string; always: boolean }; openNow?: boolean; closesInMin?: number | null; afterHours?: string | null; sign?: string;
  entry?: Entry; entries?: { accountId: string; how: string; at: string }[];
  keeper: Keeper | null; location: { id: string; title: string } | null; stock: Line[]; stockCount?: number; sellPct?: number | null;
  town?: { id?: string; name: string; description?: string; prices: string; pricePct?: number } | null; haggles?: boolean;
  you?: { standing: string; repPct: number; temper?: 'none' | 'tight' | 'fair' | 'keen'; deals: Deal[] };
  // GM only
  townId?: string | null; goldCp?: number | null; barterPct?: number; hereStatus?: HereStatus; gen?: Record<string, unknown>;
  // GM only
  locationPageId?: string | null; markupPct?: number; haggle?: string; gmNotes?: string; restock?: { rule: 'manual' | 'days'; days: number; at: string | null };
}
export interface Deal { id: string; stockId: string | null; line: string | null; pct: number; source: string; status: string; expiresMin: number | null; at: string; accountId?: string; name?: string; askedPct?: number | null; note?: string }
export interface Town { id: string; name: string; size: string; pricePct: number; prices: string; description: string; gmNotes: string; locationPageId: string | null; shops: { id: string; name: string; status: string; hereStatus?: HereStatus }[]; here?: boolean }
/** What a shop does when the party arrives in its town. */
export type HereStatus = 'open' | 'closed' | 'stay';
export const HERE_LABEL: Record<HereStatus, string> = { open: 'Opens', closed: 'Shows closed', stay: 'Leave as is' };
/** Where the party is: the GM gets the town id, players its public name. */
export interface Here { townId?: string; name: string; via?: string; at?: string; description?: string; prices?: string }
/** A shop template block (Shops → Templates). */
export interface TplBlock { kind: string; text: string; n?: number }
export interface ShopTemplate { id: string; name: string; description: string; enabled: boolean; version: number; shopType: string; kind: string | null; stock: string[]; guide: string; priceNotes: string; blocks: TplBlock[] | null; updatedAt: string }
export interface Memory {
  goldCp: number | null; barterPct: number; repEffect: number;
  players: { accountId: string; name: string; rep: number; standing: string; repPct: number; spentCp: number; soldCp: number; purchases: number; hagglesWon: number; hagglesLost: number; note: string; lastAt: string | null }[];
  deals: Deal[];
}
export interface ShopConfig { haggle?: boolean; repEffect?: number; worldPricePct?: number; haggleRoll?: boolean; haggleDcAdd?: number; approval: boolean; sellBack: boolean; sellPct: number; partyPay: boolean; coins: 'gsc' | 'all' | 'gold'; kinds: { id: string; label: string }[]; groups?: { id: string; label: string }[]; sizes: string[]; model?: boolean; types?: string[]; rarities?: string[]; starters?: Record<string, string[]> }
export interface Order { id: string; kind: 'buy' | 'sell'; shopId: string; shopName: string; itemName: string; qty: number; unitCp: number; totalCp: number; from: 'self' | 'party' | null; to: 'me' | 'party'; status: string; by: string; byName: string; at: string; decidedAt: string | null }
export interface Item {
  id: string; name: string; type: string; category: string; rarity: string; costCp: number | null; weight: number | null; description: string; properties: string;
  attunement: boolean; source: string; sourceLabel: string; sourceRef: string | null; attribution: string; tags: string[]; gmNotes: string; updatedAt: string;
}

export const STATUS_LABEL: Record<string, string> = { hidden: 'Hidden', closed: 'Closed', open: 'Open' };
export const statusChip = (s: string) => (s === 'open' ? 'chip green' : s === 'closed' ? 'chip gold' : 'chip red');
export const rarityLabel = (r: string) => (r === 'mundane' ? '' : r.replace(/^./, (c) => c.toUpperCase()));

export type EntryKind = 'none' | 'fee' | 'password' | 'secret';
export interface Entry { kind: EntryKind; feeCp?: number; password?: string; hint?: string }
export const ENTRY_LABEL: Record<EntryKind, string> = { none: 'Walk in', fee: 'Entry fee', password: 'Code word', secret: 'Secret way (you let them in)' };

const KIND_ICON: Record<string, string> = { general: 'fa-basket-shopping', blacksmith: 'fa-hammer', weaponsmith: 'fa-khanda', armorer: 'fa-shield-halved', alchemist: 'fa-flask', enchanter: 'fa-wand-sparkles', magic: 'fa-hat-wizard', scribe: 'fa-scroll', craftsman: 'fa-screwdriver-wrench', curio: 'fa-gem', tavern: 'fa-beer-mug-empty', fence: 'fa-mask' };
export const kindIcon = (kind: string) => KIND_ICON[kind] ?? 'fa-store';
/** What one player pays for a list price with this many percent off, rounded as the server does (shop/pricing.ts personalPrice and tidyCp). */
export function lessPct(listCp: number, off: number): number {
  const o = Math.max(-50, Math.min(90, off));
  const cp = (listCp * (100 - o)) / 100;
  const step = !o ? 1 : cp >= 10_000 ? 100 : cp >= 1000 ? 10 : 1;
  return cp > 0 ? Math.max(1, Math.round(cp / step) * step) : 0;
}
