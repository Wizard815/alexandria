// What the world's item database says about items, for the assistants (Base System seam). The item database is part
// of the Shop addon; the assistant harness asks here and gets nothing when the addon is not here (or off in a world).
import type { DB } from './db.ts';
import { isPartOn } from './liveparts.ts';
import { partOffIn } from './worldaddons.ts';

export interface ItemHints { tools: string[]; text: string; items: string[] }
export interface ItemFacts {
  /** The part that registers it (the shop). */
  part: string;
  /** Items a GM's message names: a line for the prompt and the tools that work on them. */
  hints(db: DB, worldId: string, text: string): ItemHints;
  /** Item name (lower case) → one line on what it is, for the items a player holds. */
  held(db: DB, worldId: string, names: string[]): Map<string, string>;
}
let facts: ItemFacts | null = null;
export function setItemFacts(f: ItemFacts) { facts = f; }
const on = (db: DB, worldId: string) => !!facts && isPartOn(facts.part) && !partOffIn(db, worldId, facts.part);

export function itemHints(db: DB, worldId: string, text: string): ItemHints {
  return on(db, worldId) ? facts!.hints(db, worldId, text) : { tools: [], text: '', items: [] };
}
export function heldItemFacts(db: DB, worldId: string, names: string[]): Map<string, string> {
  return on(db, worldId) ? facts!.held(db, worldId, names) : new Map();
}
