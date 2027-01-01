// The Encounters addon drafts a quick event from a quick event template (POST /templates/:id/event). Templates are
// part of the generators and do not import encounters: encounters registers its drafter here, and the route answers
// 409 without it.
import type { Deps } from '../../app.ts';
import { isPartOn } from '../../core/liveparts.ts';
import { partOffIn } from '../../core/worldaddons.ts';
import type { Place } from '../../core/places.ts';

export type EventDrafter = (d: Deps, prompt: string, worldName: string, o: { kind: 'event'; guide: string; places: Place[] }) => Promise<unknown>;
let drafter: { part: string; draft: EventDrafter } | null = null;

export function setEventDrafter(part: string, draft: EventDrafter) { drafter = { part, draft }; }

/** The quick event drafter for this world, or null when the Encounters addon is not here (or off in this world). */
export function eventDrafterFor(d: Deps, worldId: string): EventDrafter | null {
  if (!drafter || !isPartOn(drafter.part) || partOffIn(d.db, worldId, drafter.part)) return null;
  return drafter.draft;
}
