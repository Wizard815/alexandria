// Casinos: a place the GM sets up once (how many people, how many high rollers, what money the town has, how big,
// legal or not), filled with a crowd of NPC gamblers and a set of tables. Pure helpers here: the crowd, the tables,
// the rules a legal house and an illegal den play by, and who moves where between games. index.ts stores and runs them.
import type { Rng, Temperament } from './engine.ts';
import { TIERS, TIER_GP, genNpc, type NpcDraft, type Tier } from './npcs.ts';

export const SIZES = ['den', 'hall', 'grand'] as const;
export type Size = (typeof SIZES)[number];
export const SIZE_LABEL: Record<Size, string> = { den: 'Den', hall: 'Hall', grand: 'Grand' };
/** How many tables each size has (low, high), and whether it has a high-limit room. */
export const SIZE_TABLES: Record<Size, [number, number]> = { den: [1, 2], hall: [3, 5], grand: [6, 10] };
export const LIMITS_CASINO = { people: 120, townGp: 100000, tables: 10 };

export interface CasinoSetup { name: string; place: string; people: number; highPct: number; townGp: number; size: Size; legal: boolean; tables?: number }

/** The tier whose purse range holds this many gold (the closest one). */
export function tierFor(gp: number): Tier {
  for (const t of TIERS.slice(0, -1)) if (gp <= TIER_GP[t][1]) return t;
  return gp >= 1000 ? 'high-roller' : 'noble';
}

/**
 * The crowd: `people` gamblers. Low rollers carry about the town's average (a quarter to twice it); high rollers
 * ten to fifty times it. An illegal den draws more cheats.
 */
export function crowd(rng: Rng, c: Pick<CasinoSetup, 'people' | 'highPct' | 'townGp' | 'legal'>): (NpcDraft & { high: boolean })[] {
  const highs = Math.round((c.people * c.highPct) / 100);
  return Array.from({ length: c.people }, (_, i) => {
    const high = i < highs;
    const gp = Math.max(1, Math.round(high ? c.townGp * (10 + rng.int(0, 40)) : c.townGp * (0.25 + rng.int(0, 175) / 100)));
    const cheat = rng.int(1, 100) <= (c.legal ? 4 : 20);
    const temp: Temperament | undefined = cheat ? 'cheat' : high && rng.int(1, 3) === 1 ? 'reckless' : undefined;
    const g = genNpc(rng, tierFor(gp), temp);
    return { ...g, purseCp: gp * 100, high };
  });
}

/** The rules a house plays by. Legal: limits, guards, a tax on big wins. Illegal: no limits, a cocked die now and then, raids. */
export function houseRules(c: Pick<CasinoSetup, 'legal' | 'townGp'>, highLimit: boolean) {
  const limitGp = Math.max(1, Math.round(c.townGp * (highLimit ? 20 : 2)));
  return c.legal
    ? { options: { maxBetCp: limitGp * 100, houseWatch: 5, cheatChance: 5, houseBias: 0 }, taxPct: 5 }
    : { options: { maxBetCp: null, houseWatch: 1, cheatChance: 25, houseBias: 6 }, taxPct: 0 };
}

/** What a table asks to sit down: a buy-in or stakes scaled to the town (ten times that in the high-limit room). */
export function stakesFor(townGp: number, highLimit: boolean) {
  const base = Math.max(10, Math.round(townGp * 5)); // copper: 5% of the town's average gold
  const k = highLimit ? 10 : 1;
  return { buyInCp: base * k, minCp: Math.max(1, Math.round(base / 5)) * k, maxCp: base * 4 * k };
}

/** The tables of a new casino: a spread of the games it has, the last one the high-limit room in a Hall or Grand. */
export function tablePlan(rng: Rng, gameIds: string[], size: Size, count?: number): { gameId: string; highLimit: boolean }[] {
  const [lo, hi] = SIZE_TABLES[size];
  const n = Math.max(lo, Math.min(hi, Math.round(count ?? (lo + hi) / 2)));
  const order = [...gameIds];
  for (let i = order.length - 1; i > 0; i--) { const j = rng.int(0, i); [order[i], order[j]] = [order[j], order[i]]; }
  return Array.from({ length: n }, (_, i) => ({ gameId: order[i % order.length], highLimit: size !== 'den' && i === n - 1 }));
}

export interface Mover { npcId: string; name: string; purseCp: number; high: boolean; wonCp: number }
/**
 * Between games: who stays, who goes home broke, who wanders off and who heads for the high-limit room.
 * Returns the ones who stay and a line for each one who leaves.
 */
export function shuffleCrowd(rng: Rng, seated: Mover[], needCp: number, highLimit: boolean, hasHighRoom: boolean): { stay: Mover[]; lines: string[]; toHigh: string[] } {
  const stay: Mover[] = [], lines: string[] = [], toHigh: string[] = [];
  for (const m of seated) {
    if (m.purseCp < needCp) { lines.push(`${m.name} is out of coin and goes home.`); continue; }
    if (!highLimit && hasHighRoom && (m.high || m.wonCp > needCp * 5) && rng.int(1, 100) <= 40) { lines.push(`${m.name} heads for the high-limit room.`); toHigh.push(m.npcId); continue; }
    if (rng.int(1, 100) <= 25) { lines.push(`${m.name} gets up and wanders to another table.`); continue; }
    stay.push(m);
  }
  return { stay, lines, toHigh };
}
