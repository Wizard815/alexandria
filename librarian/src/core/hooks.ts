// Where features let house rules step in (features/mods/hooks.ts holds the rules' side). A feature that rolls dice or
// applies damage calls these; the mods feature registers the runner for a database when its routes start. With no
// runner (a test app without mods, or a world with no hooks) every call is a no-op and nothing changes.
//
// This is also the seam a code mod would use later: a runner gets facts and returns changes, never the database.
import type { DB } from './db.ts';

export interface HookRoll { expr: string; terms: { term: string; dice: number[]; kept?: number[]; sum: number }[]; total: number; note: string }
export interface RollAuthor { accountId: string; role: string }
export interface DamageEvent {
  combatantId: string; name: string; accountId: string | null; isPc: boolean;
  amount: number; maxHp: number | null; hpBefore: number | null; hpAfter: number | null; crit: boolean;
  /** Players can't see this creature: what a rule says about it goes to the GM, never to the chat. */
  hidden?: boolean;
}
export interface HookEffect { name: string; rounds?: number }

export interface HookRunner {
  /** A roll about to be posted: may change it; `after` runs once the message is in the chat. */
  roll?(worldId: string, roll: HookRoll, author: RollAuthor): { roll: HookRoll; after: (() => void)[] } | null;
  /** Damage just applied in the combat tracker: tags to add to the creature, and what to do after it is saved. */
  damage?(worldId: string, ev: DamageEvent): { tags: HookEffect[]; after: (() => void)[] } | null;
  /** The last foe that fell brought the fallen to half or more of the foes. */
  foesHalfDown?(worldId: string): (() => void)[];
  /** The world clock moved (forward, back, or a new calendar). Told after it is saved; never changes the clock. */
  clockPassed?(worldId: string, fromMinutes: number, toMinutes: number): void;
  /** The party arrived in a town (null: left town). Told after the shops opened and closed. */
  arrived?(worldId: string, town: HookTown | null, via: string): void;
  /** A town's prices: a percent to add on top of the world and town price levels (+25 = a quarter dearer), or null. */
  townPrices?(worldId: string, town: HookTown): number | null;
}

/** A town as hooks see it (features/shop). */
export interface HookTown { id: string; name: string; pageId: string | null }

/** What code hooks may say: a line in the running session's table chat (as the GM), or a note only the GM sees. */
export interface HookKit { chat(worldId: string, text: string): void; gmNote(worldId: string, text: string): void }

const RUNNERS = new WeakMap<object, HookRunner[]>();
export function addHookRunner(db: DB, r: HookRunner) { const l = RUNNERS.get(db) ?? []; l.push(r); RUNNERS.set(db, l); }
export function removeHookRunner(db: DB, r: HookRunner) { const l = RUNNERS.get(db); if (l) RUNNERS.set(db, l.filter((x) => x !== r)); }
const runners = (db: DB) => RUNNERS.get(db) ?? [];
/** Later, once the caller's own message or response is out (so a hook's chat line comes after the roll). */
export const later = (fns: (() => void)[]) => { if (fns.length) setImmediate(() => { for (const f of fns) { try { f(); } catch { /* a hook's follow-up never breaks the roll */ } } }); };

export function rollHooks(db: DB, worldId: string, roll: HookRoll, author: RollAuthor): { roll: HookRoll; after: (() => void)[] } {
  let cur = roll;
  const after: (() => void)[] = [];
  for (const r of runners(db)) {
    if (!r.roll) continue;
    try { const out = r.roll(worldId, cur, author); if (out) { cur = out.roll; after.push(...out.after); } } catch { /* a broken rule never stops a roll */ }
  }
  return { roll: cur, after };
}

export function damageHooks(db: DB, worldId: string, ev: DamageEvent): { tags: HookEffect[]; after: (() => void)[] } {
  const tags: HookEffect[] = [];
  const after: (() => void)[] = [];
  for (const r of runners(db)) {
    if (!r.damage) continue;
    try { const out = r.damage(worldId, ev); if (out) { tags.push(...out.tags); after.push(...out.after); } } catch { /* ignore */ }
  }
  return { tags, after };
}

export function foesHalfDownHooks(db: DB, worldId: string): (() => void)[] {
  const after: (() => void)[] = [];
  for (const r of runners(db)) if (r.foesHalfDown) { try { after.push(...r.foesHalfDown(worldId)); } catch { /* ignore */ } }
  return after;
}

/** The clock moved: every runner is told; a broken one never stops the clock. */
export function clockHooks(db: DB, worldId: string, from: number, to: number) {
  if (from === to) return;
  for (const r of runners(db)) if (r.clockPassed) { try { r.clockPassed(worldId, from, to); } catch { /* ignore */ } }
}

export function arrivedHooks(db: DB, worldId: string, town: HookTown | null, via: string) {
  for (const r of runners(db)) if (r.arrived) { try { r.arrived(worldId, town, via); } catch { /* ignore */ } }
}

/** Every runner's price change for a town, added up and held to -90..+500 percent. 0 with none. */
export function townPriceHooks(db: DB, worldId: string, town: HookTown): number {
  let pct = 0;
  for (const r of runners(db)) {
    if (!r.townPrices) continue;
    try { const v = r.townPrices(worldId, town); if (typeof v === 'number' && Number.isFinite(v)) pct += v; } catch { /* ignore */ }
  }
  return Math.max(-90, Math.min(500, Math.round(pct)));
}
