// The tavern's regulars: NPC gamblers the GM keeps between games. Each has a
// purse (by tier, from Casino_manager's tiers), a temperament, a Sleight of
// Hand bonus and an optional tell. Generated ones come from these lists; the
// GM can also seat a library person, or write one by hand.
import type { Rng, Temperament } from './engine.ts';
import { TEMPERAMENTS } from './engine.ts';

export const TIERS = ['pauper', 'commoner', 'merchant', 'wealthy', 'noble', 'high-roller'] as const;
export type Tier = (typeof TIERS)[number];
export const TIER_LABEL: Record<Tier, string> = { pauper: 'Pauper', commoner: 'Commoner', merchant: 'Merchant', wealthy: 'Wealthy', noble: 'Noble', 'high-roller': 'High roller' };
/** Purse ranges in gold, as the casino manager had them (tier 0 to 4, and Rare). */
export const TIER_GP: Record<Tier, [number, number]> = { pauper: [1, 20], commoner: [21, 50], merchant: [51, 100], wealthy: [101, 200], noble: [201, 1000], 'high-roller': [200, 5000] };

const FIRST = ['Tharion', 'Kaelis', 'Lyra', 'Drexar', 'Zorath', 'Fynar', 'Elira', 'Brann', 'Odessa', 'Merrick', 'Sable', 'Tobin', 'Wren', 'Garrick', 'Isolde', 'Pell', 'Rusk', 'Marta', 'Quill', 'Hobb', 'Yara', 'Corwin', 'Nessa', 'Dagny'];
const LAST = ['Duskwind', 'Stormveil', 'Nightbane', 'Ironfang', 'Shadeleaf', 'Cobblestone', 'Ashgrove', 'Thistle', 'Blackwater', 'Copperpot', 'Hollowell', 'Saltbriar'];
const RACES = ['human', 'elf', 'dwarf', 'halfling', 'tiefling', 'goliath', 'half-orc', 'dragonborn', 'half-elf', 'gnome'];
const TRADES = ['dockhand', 'caravan guard', 'retired sailor', 'spice merchant', 'tanner', 'off-duty soldier', 'travelling bard', 'moneylender', 'stablehand', 'candle maker', 'smuggler', 'priest on leave'];
const TELLS = [
  'drums their fingers on the table when a roll goes their way',
  'touches a lucky coin before every roll',
  'goes very still and stops talking when bluffing',
  'blows on the dice twice when the hand is weak',
  'keeps glancing at their sleeve between rolls',
  'laughs a little too loudly after a bad roll',
  'swaps the cup to the left hand before a big push',
];

export interface NpcDraft { name: string; blurb: string; tier: Tier; purseCp: number; temperament: Temperament; sleight: number; tell: string }

/** A fresh gambler of a tier (or a random one). Purses are whole gold. */
export function genNpc(rng: Rng, tier?: Tier, temperament?: Temperament): NpcDraft {
  const t = tier ?? TIERS[rng.int(0, TIERS.length - 2)];
  const [lo, hi] = TIER_GP[t];
  const temp = temperament ?? TEMPERAMENTS[rng.int(0, 9) < 1 ? 4 : rng.int(0, 3)];
  return {
    name: `${FIRST[rng.int(0, FIRST.length - 1)]} ${LAST[rng.int(0, LAST.length - 1)]}`,
    blurb: `A ${RACES[rng.int(0, RACES.length - 1)]} ${TRADES[rng.int(0, TRADES.length - 1)]}.`,
    tier: t, purseCp: rng.int(lo, hi) * 100, temperament: temp,
    sleight: temp === 'cheat' ? rng.int(3, 7) : rng.int(0, 3),
    tell: rng.int(1, 3) === 1 || temp === 'cheat' ? TELLS[rng.int(0, TELLS.length - 1)] : '',
  };
}
