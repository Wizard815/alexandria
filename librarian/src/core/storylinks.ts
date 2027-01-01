// Story links: how the quest log, factions, rumours and scene challenges act on each other without importing each
// other. Each ships as its own addon package, so a direct import would make them need one another in a loop and none
// could start. A part offers its actions when it loads; the others call them through storyLink. An action whose part
// is not running, or is off in that world, throws: callers treat that as "that addon is not here".
import type { Deps } from '../app.ts';
import { isPartOn } from './liveparts.ts';
import { HttpError } from './util.ts';
import { partOffIn } from './worldaddons.ts';

type D = Pick<Deps, 'db' | 'hub'>;

export interface StoryLinks {
  /** Makes a quest and returns its id. */
  createQuest: (d: D, worldId: string, b: { title: string; summary?: string; status?: 'rumoured' | 'posted' | 'active' | 'done' | 'failed' | 'dropped'; placeLabel?: string; source?: string; gmNotes?: string; visibility?: 'gm' | 'party' }, by?: string | null) => string;
  /** Ticks a quest step and/or writes a line in its log. False when the quest or step is gone. */
  questOutcome: (d: D, worldId: string, questId: string, o: { stepId?: string; done?: boolean; text: string }) => boolean;
  /** Starts a rumour and returns its id. */
  addRumour: (d: D, worldId: string, b: { text: string; truth?: string; truthNote?: string; town?: string; source?: string; about?: string | null; status?: string; origin?: string }) => string;
  /** Moves the party's standing with a faction. False when it is gone. */
  shiftStanding: (d: D, worldId: string, factionId: string, by: number, note: string) => boolean;
  /** Moves the party's standing with a person. False when they are gone. */
  shiftPersonStanding: (d: D, worldId: string, personId: string, by: number, note: string) => boolean;
}

const offers = new Map<keyof StoryLinks, { part: string; fn: StoryLinks[keyof StoryLinks] }>();

/** A part offers its actions as it loads. A newer version of the part replaces the older one's. */
export function offerStoryLinks(part: string, fns: Partial<StoryLinks>) {
  for (const [k, fn] of Object.entries(fns)) offers.set(k as keyof StoryLinks, { part, fn });
}

/** Another part's action in this world. Throws 409 when that part is not running or is off there. */
export function storyLink<K extends keyof StoryLinks>(d: D, worldId: string, name: K): StoryLinks[K] {
  const o = offers.get(name);
  if (!o || !isPartOn(o.part) || partOffIn(d.db, worldId, o.part)) throw new HttpError(409, 'The addon this needs is not on in this world', 'addon-off');
  return o.fn as StoryLinks[K];
}
