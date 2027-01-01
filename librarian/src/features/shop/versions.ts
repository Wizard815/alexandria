// The magic items a rules module lists as one entry with "rarity varies" (a +1, +2 or +3 weapon, a healing potion by
// strength, a spell scroll of any spell) turned into items a shop can put a price on: "Longsword, +1", "Potion of
// Healing (greater)", "Spell Scroll: Fireball". Without them those entries have no price, so no shop ever stocked a +1
// sword, a stronger healing potion or a scroll above level 1. Built-in modules only (items.ts moduleItems). Prices are
// our own, inside the same rarity bands as the rest of the item database. Pure: no database.
import type { Term } from '../modules/format.ts';
import type { ItemRarity, ItemType, NewItem } from './items.ts';

type Made = Pick<NewItem, 'name' | 'type' | 'category' | 'rarity' | 'costCp' | 'weight' | 'description' | 'properties' | 'attunement' | 'tags'> & { sourceRef: string };

/** Tags that mark a family of near-identical items, so the shop generator can weigh the family as a whole. */
export const SCROLL_TAG = 'spell-scroll';
export const PLUS_TAG = 'plus-item';

const gp = (n: number) => Math.round(n * 100);
const RARITY_UP: ItemRarity[] = ['uncommon', 'rare', 'very rare', 'legendary'];

/** By spell level, 0 to 9: rarity, price in gp, save DC and attack bonus. */
export const SCROLL_LEVELS: [ItemRarity, number, number, number][] = [
  ['common', 30, 13, 5], ['common', 50, 13, 5], ['uncommon', 120, 13, 5], ['uncommon', 200, 15, 7], ['rare', 700, 15, 7],
  ['rare', 1500, 17, 9], ['very rare', 5000, 17, 9], ['very rare', 9000, 18, 10], ['very rare', 16000, 18, 10], ['legendary', 45000, 19, 11],
];

function scroll(t: Term): Made | null {
  const data: any = t.data && typeof t.data === 'object' ? t.data : {};
  const level = Number(data.level);
  if (!Number.isInteger(level) || level < 0 || level > 9) return null;
  const [rarity, cost, dc, atk] = SCROLL_LEVELS[level];
  const classes = Array.isArray(data.classes) ? data.classes.join(', ') : '';
  return {
    name: `Spell Scroll: ${t.term}`, type: 'scroll', category: 'Scroll', rarity, costCp: gp(cost), weight: null, attunement: false, tags: [SCROLL_TAG],
    properties: [level === 0 ? 'Cantrip' : `Level ${level} spell`, String(data.school ?? ''), classes, `save DC ${dc}, attack +${atk}`].filter(Boolean).join('; '),
    description: `${String(t.summary ?? '').trim()}\n\nRead it to cast ${t.term} once, if the spell is on your spell list. The scroll is used up.`.trim(),
    sourceRef: `scroll:${t.id}`,
  };
}

const PLUS_GP = { hit: [400, 3500, 35000], armor: [3500, 35000, 120000], ammo: [50, 500, 5000] };

/** +1, +2 and +3 versions of a plain weapon, armor, shield or kind of ammunition. */
function plus(it: Made): Made[] {
  const ammo = it.type === 'ammunition';
  const armor = it.type === 'armor';
  const prices = ammo ? PLUS_GP.ammo : armor ? PLUS_GP.armor : PLUS_GP.hit;
  // One arrow, bolt or bullet at a time: the plain ones come in bundles.
  const base = ammo ? it.name.replace(/^(Arrow|Bolt|Bullet|Needle)s\b/, '$1') : it.name;
  const what = armor || it.type === 'shield' ? 'AC' : 'attack and damage rolls';
  return [1, 2, 3].map((n) => ({
    ...it, name: `${base}, +${n}`, rarity: RARITY_UP[armor ? n : n - 1], costCp: gp(prices[n - 1]) + (ammo ? 0 : it.costCp ?? 0), tags: [PLUS_TAG],
    weight: ammo ? null : it.weight,
    description: `${ammo ? 'One magic piece' : 'Magic'}: +${n} to ${what}${armor || it.type === 'shield' ? ` while you ${armor ? 'wear' : 'hold'} it, on top of its usual bonus` : ' made with it'}.${ammo ? ' Its magic is spent when it hits.' : ''}${it.description ? `\n\n${it.description}` : ''}`,
    sourceRef: `plus${n}:${it.sourceRef}`,
  }));
}

const variant = (sourceRef: string, name: string, type: ItemType, rarity: ItemRarity, cost: number, description: string, more: Partial<Made> = {}): Made =>
  ({ name, type, category: '', rarity, costCp: gp(cost), weight: null, description, properties: '', attunement: false, tags: [], sourceRef: `${sourceRef}:${name}`, ...more });

const HEALING: [string, ItemRarity, number, string][] = [['', 'common', 50, '2d4 + 2'], [' (greater)', 'uncommon', 150, '4d4 + 4'], [' (superior)', 'rare', 750, '8d4 + 8'], [' (supreme)', 'very rare', 7500, '10d4 + 20']];
const GIANTS: [string, number, ItemRarity, number, ItemRarity, number][] = [
  ['hill', 21, 'uncommon', 200, 'rare', 4000], ['frost or stone', 23, 'rare', 600, 'very rare', 15000], ['fire', 25, 'rare', 1200, 'very rare', 30000],
  ['cloud', 27, 'very rare', 8000, 'legendary', 70000], ['storm', 29, 'legendary', 30000, 'legendary', 120000],
];

/** The priced versions a built-in module's entries stand for. `items` are the module's items as fromTerm() reads them. */
export function versionsOf(terms: Term[], items: Made[]): Made[] {
  const varies = items.filter((x) => x.rarity === 'varies');
  const has = (re: RegExp) => varies.find((x) => re.test(x.name));
  const out: Made[] = [];
  const families: [RegExp, ItemType][] = [[/^weapon\b/i, 'weapon'], [/^armor\b/i, 'armor'], [/^shield\b/i, 'shield'], [/^ammunition\b/i, 'ammunition']];
  for (const [re, type] of families) {
    // The 5.1 rules fold a +1 shield into no entry of its own; the weapon entry stands in for it.
    if (!has(re) && !(type === 'shield' && has(/^armor\b/i))) continue;
    for (const it of items) if (it.type === type && it.rarity === 'mundane' && it.costCp !== null) out.push(...plus(it));
  }
  const heal = has(/^potions? of healing$/i);
  if (heal) for (const [w, rarity, cost, hp] of HEALING) out.push(variant(heal.sourceRef, `Potion of Healing${w}`, 'potion', rarity, cost, `Drink it to regain ${hp} Hit Points. The red liquid glimmers when shaken.`, { weight: 0.5 }));
  const pot = has(/^potion of giant strength$/i);
  const belt = has(/^belt of giant strength$/i);
  for (const [g, str, pr, pc, br, bc] of GIANTS) {
    if (pot) out.push(variant(pot.sourceRef, `Potion of Giant Strength (${g})`, 'potion', pr, pc, `Drink it and your Strength is ${str} for 1 hour. No effect if it is already that high.`));
    if (belt) out.push(variant(belt.sourceRef, `Belt of Giant Strength (${g})`, 'wondrous item', br, bc, `While you wear it, your Strength is ${str}. No effect if it is already that high.`, { attunement: true }));
  }
  const war = has(/^wand of the war mage\b/i);
  if (war) for (const n of [1, 2, 3]) out.push(variant(war.sourceRef, `Wand of the War Mage, +${n}`, 'wand', RARITY_UP[n - 1], PLUS_GP.hit[n - 1], `+${n} to spell attack rolls while you hold it, and your spell attacks ignore Half Cover.`, { attunement: true }));
  if (has(/^spell scroll$/i)) for (const t of terms) { const s = t.kind === 'spell' ? scroll(t) : null; if (s) out.push(s); }
  return out;
}
