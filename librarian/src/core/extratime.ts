// Extra time for one player on timed prompts (quick events, timed encounter steps). An addon says how much longer a
// person gets as a factor (Accessibility kit: 1.5, 2 or 3 times, allowed by the GM); with no addon everyone gets the
// plain timer. Kept free of feature imports, like core/alerts.ts. A source that throws counts as no extra time.
import type { DB } from './db.ts';
import { isPartOn } from './liveparts.ts';
import { partOffIn } from './worldaddons.ts';

export const MAX_TIME_FACTOR = 4;
export type TimeFactor = (db: DB, worldId: string, accountId: string) => number;
let source: { part: string; factor: TimeFactor } | null = null;
/** `part` is the feature id of the addon: the factor counts only while that addon runs and is on in the world. */
export function setTimeFactor(part: string, factor: TimeFactor): void { source = { part, factor }; }

/** How many times the plain timer this person gets: 1 (the usual) to MAX_TIME_FACTOR. */
export function timeFactor(db: DB, worldId: string, accountId: string): number {
  if (!source || !isPartOn(source.part)) return 1;
  try {
    if (partOffIn(db, worldId, source.part)) return 1;
    const f = source.factor(db, worldId, accountId);
    return Number.isFinite(f) ? Math.min(MAX_TIME_FACTOR, Math.max(1, f)) : 1;
  } catch { return 1; }
}

/** A timed quick event as this person gets it: their own closing time and length (null when it has no timer). */
export function timerFor(db: DB, worldId: string, accountId: string, ev: { closes_at: string | null; timer_s: number | null }): { closes_at: string | null; timer_s: number | null } {
  const f = ev.closes_at && ev.timer_s ? timeFactor(db, worldId, accountId) : 1;
  if (f === 1) return { closes_at: ev.closes_at, timer_s: ev.timer_s };
  const secs = Math.round(ev.timer_s! * f);
  return { closes_at: new Date(Date.parse(ev.closes_at!) + (secs - ev.timer_s!) * 1000).toISOString(), timer_s: secs };
}
