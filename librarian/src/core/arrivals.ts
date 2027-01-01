// The party arrives somewhere (Base System seam). Travel tells this when the party's place changes, and addons that
// care (the Shop opens the shops of the town the party is in) listen, without travel importing them.
import type { Deps } from '../app.ts';
import { isPartOn } from './liveparts.ts';
import { partOffIn } from './worldaddons.ts';

/** Where: a place page, or else a place name; null for open country (the party left the town it was in). */
export type Where = { pageId?: string | null; name?: string | null } | null;
export interface Arrival {
  part: string;
  /** Truthy when the place matched something (a town). */
  arrive(d: Deps, worldId: string, where: Where, o: { by?: string | null; via?: string }): unknown;
}
const listeners = new Map<string, Arrival>();
export function addArrival(a: Arrival) { listeners.set(a.part, a); }

/** Tell every listener on in this world; true when any matched the place. A listener that throws is skipped. */
export function arrive(d: Deps, worldId: string, where: Where, o: { by?: string | null; via?: string }): boolean {
  let hit = false;
  for (const a of listeners.values()) {
    if (!isPartOn(a.part) || partOffIn(d.db, worldId, a.part)) continue;
    try { if (a.arrive(d, worldId, where, o)) hit = true; } catch { /* a listener never breaks travel */ }
  }
  return hit;
}
