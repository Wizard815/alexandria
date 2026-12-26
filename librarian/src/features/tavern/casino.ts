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

// ---- buildings with set tables --------------------------------------------------------------------------------------
// A building (a casino, a tavern, an inn, a gambling den) can follow a layout: its own list of tables and games, rather
// than tables rolled from its size. A table's `npcs` says who sits there besides the players:
//   null  the crowd fills it (the usual),   0  nobody: just the House (players only),   n  at most n gamblers.
// Ready-made layouts come from mods (content.tavernBuildings); the GM can save a building's tables as a layout too.

export const KINDS = ['casino', 'tavern', 'inn', 'den', 'hall'] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABEL: Record<Kind, string> = { casino: 'Casino', tavern: 'Tavern', inn: 'Inn', den: 'Gambling den', hall: 'Gambling hall' };

export interface LayoutTable { game: string; name?: string; highLimit?: boolean; npcs?: number | null }
export interface Building {
  id: string; name: string; summary?: string; kind: Kind;
  people?: number; size?: Size; legal?: boolean; townGp?: number; highPct?: number;
  hours?: { always?: boolean; from?: number | string; to?: number | string };
  tables: LayoutTable[];
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** One table of a layout, checked. Throws on a bad entry. */
export function cleanLayoutTable(raw: unknown): LayoutTable {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const game = str(o.game, 60);
  if (!game) throw new Error('Each table needs a game');
  const out: LayoutTable = { game };
  const name = str(o.name, 60);
  if (name) out.name = name;
  if (o.highLimit) out.highLimit = true;
  if (o.npcs === null || o.npcs === undefined || o.npcs === '' || o.npcs === 'crowd') out.npcs = null;
  else {
    const n = Math.round(Number(o.npcs));
    if (!Number.isFinite(n) || n < 0 || n > 10) throw new Error('Gamblers at a table: none (0) to 10, or the crowd');
    out.npcs = n;
  }
  return out;
}

export function cleanLayout(raw: unknown): LayoutTable[] {
  if (!Array.isArray(raw)) throw new Error('A layout is a list of tables');
  if (!raw.length) throw new Error('A layout needs at least one table');
  if (raw.length > LIMITS_CASINO.tables) throw new Error(`A building holds up to ${LIMITS_CASINO.tables} tables`);
  return raw.map(cleanLayoutTable);
}

/** A ready-made building, from a mod or saved by the GM. Throws on a bad entry. */
export function parseBuilding(raw: unknown): Building {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = str(o.id, 60).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const name = str(o.name, 60);
  if (!id || !name) throw new Error('A building needs an id and a name');
  const kind = (KINDS as readonly string[]).includes(o.kind as string) ? (o.kind as Kind) : 'casino';
  const b: Building = { id, name, kind, tables: cleanLayout(o.tables) };
  const summary = str(o.summary, 240);
  if (summary) b.summary = summary;
  const int = (v: unknown, lo: number, hi: number) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= lo && x <= hi ? x : undefined; };
  const people = int(o.people, 2, LIMITS_CASINO.people); if (people) b.people = people;
  if ((SIZES as readonly string[]).includes(o.size as string)) b.size = o.size as Size;
  if (typeof o.legal === 'boolean') b.legal = o.legal;
  const townGp = int(o.townGp, 1, LIMITS_CASINO.townGp); if (townGp) b.townGp = townGp;
  const highPct = int(o.highPct, 0, 100); if (highPct !== undefined) b.highPct = highPct;
  if (o.hours && typeof o.hours === 'object') b.hours = o.hours as Building['hours'];
  return b;
}

/** The size that fits a number of tables (for buildings made from a layout). */
export const sizeForTables = (n: number): Size => (n <= SIZE_TABLES.den[1] ? 'den' : n <= SIZE_TABLES.hall[1] ? 'hall' : 'grand');
