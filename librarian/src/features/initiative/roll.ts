// Initiative rolls and what a critical one does. Pure: no database, no I/O,
// so the maths, the prompt and the sort order are tested with a fixed RNG.
import type { Effect } from '../../core/combatRules.ts';

export const CRIT_MODES = ['manual', 'natural', 'off'] as const;
export type CritMode = (typeof CRIT_MODES)[number];
export const CRIT_EFFECTS = ['mark', 'order', 'edge'] as const;
export type CritEffect = (typeof CRIT_EFFECTS)[number];
/** high: a critical success (a natural 20); low: a critical fail (a natural 1). */
export type Crit = 'high' | 'low';

export interface InitRoll { d20: number; mod: number | null; total: number; text: string }

/** One d20 from an RNG that gives [0, 1). */
export const d20 = (rng: () => number = Math.random): number => 1 + Math.min(19, Math.floor(rng() * 20));

/** "+2", "-1", "+0". */
export const signed = (n: number): string => (n < 0 ? `${n}` : `+${n}`);

/** How a roll reads on screen: "17 (d20 15 +2)", or "15 (d20 15)" when the modifier is not known. */
export const rollText = (die: number, mod: number | null): string => `${clampTotal(die + (mod ?? 0))} (d20 ${die}${mod === null ? '' : ` ${signed(mod)}`})`;

/** Initiative lives in -20..60 like the tracker's field. */
const clampTotal = (n: number) => Math.max(-20, Math.min(60, n));

/** Roll initiative: a d20 plus the modifier when Alexandria knows it. */
export function rollInit(mod: number | null, rng: () => number = Math.random): InitRoll {
  const die = d20(rng);
  return { d20: die, mod, total: clampTotal(die + (mod ?? 0)), text: rollText(die, mod) };
}

/** The crit a bare d20 face shows, if any. */
export const naturalCrit = (die: number | null | undefined): Crit | null => (die === 20 ? 'high' : die === 1 ? 'low' : null);

/** Whether the "Crit?" prompt opens by itself after the Roll button rolled this face. Only in Natural 20 / 1 mode. */
export const asksAfterRoll = (mode: CritMode, die: number): boolean => mode === 'natural' && naturalCrit(die) !== null;

/** Where a crit puts the creature in the order: 1 ahead of everyone, -1 behind everyone, 0 by its total. */
export const rankFor = (effect: CritEffect, crit: Crit | null): number => (effect === 'order' && crit ? (crit === 'high' ? 1 : -1) : 0);

export const EDGE_HIGH = 'Advantage on first attack';
export const EDGE_LOW = 'Off guard';

/**
 * The conditions a crit gives under "advantage / off guard": a natural 20 has advantage on its first attack (it lapses
 * at the end of its first turn if unused), a natural 1 starts off guard until its turn starts. Any earlier crit
 * condition is taken off first, so changing or clearing the crit never leaves one behind. Set on the creature's own
 * turn, the advantage lasts through its next one instead.
 */
export function edgeEffects(effects: Effect[], selfId: string, effect: CritEffect, crit: Crit | null, itsTurnNow = false): Effect[] {
  const rest = effects.filter((e) => e.name !== EDGE_HIGH && e.name !== EDGE_LOW);
  if (effect !== 'edge' || !crit) return rest;
  return [...rest, crit === 'high' ? { name: EDGE_HIGH, until: { of: selfId, at: 'end', skip: itsTurnNow } } : { name: EDGE_LOW, until: { of: selfId, at: 'start' } }];
}

/** The tracker's order: crit rank first, then the total, then the name. Same as the SQL in core/combatView.ts. */
export function sortOrder<T extends { name: string; initiative: number; init_rank?: number | null }>(list: T[]): T[] {
  return [...list].sort((a, b) => (b.init_rank ?? 0) - (a.init_rank ?? 0) || b.initiative - a.initiative || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** A modifier typed on a sheet ("+2", "2", "−1"), or null. */
export function parseMod(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v !== 'string') return null;
  const m = /^\s*([+\-−–]?)\s*(\d{1,2})\s*$/.exec(v);
  if (!m) return null;
  const n = Number(m[2]);
  return m[1] && m[1] !== '+' ? -n : n;
}
