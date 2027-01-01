// A shop template built from blocks (Shops → Templates, Blocks and Tree views): each block is one choice (the kind,
// one item it always stocks, how many items, a markup, a rarity cap, no magic, a theme, the keeper's manner, price
// notes, a free note). The blocks are kept in the template so the GM can edit them again, and turned here into what
// the shop generator reads: shopType, stock (names), guide (its directives: "12 items", "markup 20%", "max rarity
// rare", "no magic") and priceNotes. Pure: no database.
// The shop kinds (the Shop addon re-exports them from shop/shops.ts).
export const SHOP_KINDS = ['general', 'blacksmith', 'weaponsmith', 'armorer', 'alchemist', 'enchanter', 'magic', 'scribe', 'craftsman', 'curio', 'tavern', 'fence'] as const;
export type ShopKind = (typeof SHOP_KINDS)[number];
export const KIND_LABEL: Record<ShopKind, string> = { general: 'General store', blacksmith: 'Blacksmith', weaponsmith: 'Weaponsmith', armorer: 'Armorer', alchemist: 'Alchemist (potions)', enchanter: 'Enchanter', magic: 'Magic shop', scribe: 'Spell scribe (scrolls)', craftsman: 'Master craftsman', curio: 'Trinkets and curios', tavern: 'Tavern shop', fence: 'Fence' };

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

// ---- a plain sentence -> blocks ("Describe the shop"), with no model ----

const KIND_WORDS: [RegExp, ShopKind][] = [
  [/\b(spell ?scribe|scribes?|scrolls?|scriptorium|spell ?shop|spells? for sale|bookseller)\b/, 'scribe'],
  [/\b(craftsm[ae]n|artisans?|workshop|crafter|commissions?|leatherworker|jeweller|jeweler|carpenter|tinker|glassblower|luthier)\b/, 'craftsman'],
  [/\b(armou?rers?|armou?ry|armou?r shop)\b/, 'armorer'],
  [/\b(weaponsmiths?|bladesmiths?|bowyers?|fletchers?|weapons? shop)\b/, 'weaponsmith'],
  [/\b(blacksmiths?|smithy|forge)\b/, 'blacksmith'],
  [/\b(alchemists?|apothecar(?:y|ies)|potions?|herbalists?|remedies)\b/, 'alchemist'],
  [/\b(enchanters?|enchanting|runesmiths?|runecarvers?)\b/, 'enchanter'],
  [/\b(magic shop|magic items?|arcane|wizard'?s? shop)\b/, 'magic'],
  [/\b(fences?|pawn ?shop|pawnbrokers?|black ?market|thieves'? market|stolen)\b/, 'fence'],
  [/\b(curios?|trinkets?|oddities|knick-?knacks)\b/, 'curio'],
  [/\b(tavern|inn|alehouse)\b/, 'tavern'],
  [/\b(general store|provisions?|supplies|trading post|outfitters?)\b/, 'general'],
];
const NUMBERS: Record<string, number> = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, 'a dozen': 12 };

/**
 * Blocks from a GM's plain description, e.g. "a pricey elven scroll shop, about 10 things, nothing above rare, always
 * has a Spellbook, run by a nervous gnome". Reads the kind, a count, a markup or discount, a rarity cap, "no magic",
 * item names found in the world's item database, the keeper ("run by ...", "owned by ..."), and keeps the rest as the
 * theme. Pure and offline; the GM checks and edits the blocks before saving.
 */
export function blocksFromText(text: string, itemNames: string[] = []): ShopBlock[] {
  const raw = String(text ?? '').trim().slice(0, 2000);
  const t = raw.toLowerCase();
  const out: ShopBlock[] = [];
  const kind = KIND_WORDS.find(([re]) => re.test(t))?.[1];
  out.push({ kind: 'kind', text: kind ?? 'general' });
  // Items it always stocks: names from the item database that appear in the text, longest first.
  const found: string[] = [];
  let rest = ` ${t} `;
  for (const n of [...itemNames].filter((x) => x.length >= 4).sort((a, b) => b.length - a.length)) {
    const k = n.toLowerCase();
    const at = rest.indexOf(k);
    if (at < 0 || /[a-z]/.test(rest[at - 1] ?? '') || /[a-z]/.test(rest[at + k.length] ?? '')) continue;
    found.push(n);
    rest = rest.slice(0, at) + ' '.repeat(k.length) + rest.slice(at + k.length);
    if (found.length >= 30) break;
  }
  // Kind words alone ("potion", "scroll") are not items unless named fully; keep what the database matched.
  for (const n of found) out.push({ kind: 'item', text: n });
  const num = /\b(\d{1,2}|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|a dozen)\s+(?:items?|things|wares|pieces|lines)\b/.exec(t);
  if (num) out.push({ kind: 'count', text: '', n: /^\d/.test(num[1]) ? Number(num[1]) : NUMBERS[num[1]] });
  const pct = /\b(\d{1,3})\s*%\s*(markup|more|dearer|over|above|cheaper|off|discount|less|below)/.exec(t) ?? /\b(markup|discount)\s*(?:of)?\s*(\d{1,3})\s*%?/.exec(t);
  if (pct) {
    const n = Number(/\d/.test(pct[1]) ? pct[1] : pct[2]);
    const word = /\d/.test(pct[1]) ? pct[2] : pct[1];
    out.push({ kind: 'markup', text: '', n: /cheaper|off|discount|less|below/.test(word) ? -n : n });
  } else if (/\b(pricey|expensive|overpriced|dear|steep)\b/.test(t)) out.push({ kind: 'markup', text: '', n: 20 });
  else if (/\b(cheap|bargains?|discount|budget)\b/.test(t)) out.push({ kind: 'markup', text: '', n: -15 });
  if (/\b(no magic|nothing magical|mundane only|only mundane|non-?magical)\b/.test(t)) out.push({ kind: 'nomagic', text: '' });
  else {
    const r = /\b(?:nothing (?:above|over|rarer than)|up to|max(?:imum)?(?: rarity)?|at most)\s+(very rare|uncommon|common|rare|legendary)\b/.exec(t)
      ?? /\b(very rare|uncommon|common|rare|legendary)\s+(?:at most|max(?:imum)?|tops)\b/.exec(t);
    if (r) out.push({ kind: 'rarity', text: r[1] });
  }
  const keeper = /\b(?:run|owned|kept|tended|managed) by\s+([^.,;]{3,120})/.exec(raw);
  if (keeper) out.push({ kind: 'keeper', text: keeper[1].trim() });
  out.push({ kind: 'theme', text: raw.slice(0, 600) });
  return out;
}
