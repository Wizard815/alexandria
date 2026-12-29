// A shop generation template passes its guide to the shop generator (features/shop/gen.ts). The guide text weights the
// item picks without a model and understands directives such as "12 items", "markup 20%", "no magic", "max rarity rare";
// with a chat model it is the brief. Imported from gen.ts, not the shop feature's index.ts (that would be an import cycle).
// The templates route reaches it through templates/shopmaker.ts (the shop registers it in index.ts).
import type { Deps } from '../../app.ts';
import { generateShop, type ShopDraft, type ShopOpts } from './gen.ts';
import { guideText } from '../templates/spec.ts';
import type { Template } from '../templates/store.ts';
import { KIND_LABEL, SHOP_KINDS } from '../templates/shopblocks.ts';

const KINDS: [RegExp, string][] = [
  [/\b(scribe|scrolls?|spell ?shop|spells|scriptorium|bookseller)/i, 'scribe'], [/\b(craftsm[ae]n|artisan|workshop|crafter|commission)/i, 'craftsman'],
  [/\barmou?r(er|y)?\b/i, 'armorer'], [/\b(weaponsmith|bladesmith|bowyer|fletcher|weapons?)\b/i, 'weaponsmith'],
  [/\b((black)?smith|forge)/i, 'blacksmith'], [/\b(alchem|apothec|herb|potion|remed)/i, 'alchemist'], [/\b(enchant|rune(smith|carver))/i, 'enchanter'], [/\b(curio|trinket|oddit|knick)/i, 'curio'], [/\b(magic|arcane|wizard)/i, 'magic'],
  [/\b(tavern|inn|alehouse)/i, 'tavern'], [/\b(fence|pawn|black ?market|second-hand|salvage)/i, 'fence'], [/\b(general|store|provision|supply|trading)/i, 'general'],
];
/** The shop generator's kind for a template's free-text shop type ("apothecary" is alchemist); undefined lets it choose. */
export const shopKindFor = (type: string): string | undefined => SHOP_KINDS.find((k) => k === type.trim().toLowerCase() || KIND_LABEL[k].toLowerCase() === type.trim().toLowerCase()) ?? KINDS.find(([re]) => re.test(type))?.[1];

/** The guide the shop generator reads: the template's whole text (type, guide, stock, prices). */
export const shopGuide = (t: Template): string => guideText(t);

/** A shop draft made with the template's guide. Nothing is saved: the GM saves or stocks it on the Shops page. */
export async function generateShopWithTemplate(d: Deps, worldId: string, t: Template, opts: ShopOpts = {}): Promise<ShopDraft> {
  const sp: any = t.spec;
  const kind = opts.kind ?? shopKindFor(String(sp.shopType ?? ''));
  const stock = Array.isArray(sp.stock) ? sp.stock.map(String) : [];
  return generateShop(d, worldId, { ...(kind ? { kind } : {}), ...(stock.length ? { stock } : {}), ...opts }, shopGuide(t));
}
