// A shop template built from blocks (Shops → Templates, Blocks and Tree views): each block is one choice (the kind,
// one item it always stocks, how many items, a markup, a rarity cap, no magic, a theme, the keeper's manner, price
// notes, a free note). The blocks are kept in the template so the GM can edit them again, and turned here into what
// the shop generator reads: shopType, stock (names), guide (its directives: "12 items", "markup 20%", "max rarity
// rare", "no magic") and priceNotes. Pure: no database.
import { KIND_LABEL, SHOP_KINDS, type ShopKind } from './shops.ts';

export interface ShopBlock { kind: string; text: string; n?: number }
export const BLOCK_KINDS = ['kind', 'item', 'count', 'markup', 'rarity', 'nomagic', 'theme', 'keeper', 'price', 'note'] as const;
const RARITIES = ['common', 'uncommon', 'rare', 'very rare', 'legendary'];

export function specFromBlocks(blocks: ShopBlock[]): { shopType: string; stock: string[]; guide: string; priceNotes: string; blocks: ShopBlock[] } {
  let shopType = '';
  const stock: string[] = [];
  const guide: string[] = [];
  const price: string[] = [];
  for (const b of blocks) {
    const t = String(b.text ?? '').trim();
    const n = Number(b.n);
    switch (b.kind) {
      case 'kind': shopType = (SHOP_KINDS as readonly string[]).includes(t) ? KIND_LABEL[t as ShopKind] : t; break;
      case 'item': if (t && !stock.some((x) => x.toLowerCase() === t.toLowerCase())) stock.push(t.slice(0, 80)); break;
      case 'count': if (Number.isFinite(n) && n >= 1) guide.push(`${Math.min(60, Math.round(n))} items`); break;
      case 'markup': if (Number.isFinite(n) && n !== 0) guide.push(n > 0 ? `markup ${Math.round(n)}%` : `discount ${Math.min(90, Math.round(-n))}%`); break;
      case 'rarity': if (RARITIES.includes(t.toLowerCase())) guide.push(`max rarity ${t.toLowerCase()}`); break;
      case 'nomagic': guide.push('no magic'); break;
      case 'theme': if (t) guide.push(t); break;
      case 'keeper': if (t) guide.push(`Keeper: ${t}`); break;
      case 'price': if (t) price.push(t); break;
      case 'note': if (t) guide.push(t); break;
    }
  }
  return { shopType: shopType.slice(0, 60), stock: stock.slice(0, 30), guide: guide.join('\n').slice(0, 4000), priceNotes: price.join(' ').slice(0, 500), blocks };
}

/** The text the generator reads from a shop template's spec (its kind is passed on its own, its stock as names). */
export const guideOf = (sp: { shopType?: string; guide?: string; priceNotes?: string }) =>
  [sp.shopType ? `Shop type: ${sp.shopType}.` : '', sp.guide ?? '', sp.priceNotes ? `Prices: ${sp.priceNotes}` : ''].filter(Boolean).join('\n');
