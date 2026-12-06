// What each character wove on the Weaving bench (weave.ts): every pair they
// tried, what it made (or nothing), and how many weaves they have used since
// their last long rest. A pair that made a spell is that spell's found recipe.
import { type DB, all, one, run } from '../../core/db.ts';
import { id, now } from '../../core/util.ts';

export const WEAVE_SCHEMA = `
CREATE TABLE IF NOT EXISTS spells_weaves (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  pair TEXT NOT NULL,
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  result_id TEXT,
  hint TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  UNIQUE (world_id, account_id, pair)
);
CREATE INDEX IF NOT EXISTS spells_weaves_found ON spells_weaves(world_id, account_id, result_id);
CREATE TABLE IF NOT EXISTS spells_weave_use (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (world_id, account_id)
);
`;

export interface Weave { id: string; accountId: string; a: string; b: string; resultId: string | null; hint: string; at: string; way: 'up' | 'side' }
const row = (x: any): Weave => ({ id: x.id, accountId: x.account_id, a: x.a, b: x.b, resultId: x.result_id ?? null, hint: x.hint ?? '', at: x.at, way: String(x.pair).endsWith('@side') ? 'side' : 'up' });

/** The same key whichever way round the two are laid; a sideways weave of the pair is a pair of its own ("@side"). */
export const pairKey = (a: string, b: string, way: 'up' | 'side' = 'up') => [a, b].sort().join('+') + (way === 'side' ? '@side' : '');

export const weaves = (db: DB, worldId: string, accountId: string): Weave[] =>
  all<any>(db, 'SELECT * FROM spells_weaves WHERE world_id = ? AND account_id = ? ORDER BY at, rowid', worldId, accountId).map(row);

export function triedPair(db: DB, worldId: string, accountId: string, a: string, b: string, way: 'up' | 'side' = 'up'): Weave | null {
  const x = one<any>(db, 'SELECT * FROM spells_weaves WHERE world_id = ? AND account_id = ? AND pair = ?', worldId, accountId, pairKey(a, b, way));
  return x ? row(x) : null;
}

/** The found recipe for a spell, if this character wove it (the first time they did). */
export function foundRecipe(db: DB, worldId: string, accountId: string, spellId: string): Weave | null {
  const x = one<any>(db, 'SELECT * FROM spells_weaves WHERE world_id = ? AND account_id = ? AND result_id = ? ORDER BY at, rowid LIMIT 1', worldId, accountId, spellId);
  return x ? row(x) : null;
}

export function saveWeave(db: DB, worldId: string, accountId: string, a: string, b: string, resultId: string | null, hint: string, way: 'up' | 'side' = 'up'): Weave {
  const w: Weave = { id: id('wv_'), accountId, a, b, resultId, hint, at: now(), way };
  // A pair that made nothing may be tried again later (a higher casting level, more spells known): it replaces the miss.
  run(db, `INSERT INTO spells_weaves (id, world_id, account_id, pair, a, b, result_id, hint, at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(world_id, account_id, pair) DO UPDATE SET result_id = excluded.result_id, hint = excluded.hint, at = excluded.at`, w.id, worldId, accountId, pairKey(a, b, way), a, b, resultId, hint, w.at);
  return triedPair(db, worldId, accountId, a, b, way) ?? w;
}

/** The GM takes a found recipe (or a tried pair) back. */
export const deleteWeave = (db: DB, worldId: string, wid: string) => run(db, 'DELETE FROM spells_weaves WHERE world_id = ? AND id = ?', worldId, wid);

export const weavesUsed = (db: DB, worldId: string, accountId: string): number =>
  one<any>(db, 'SELECT used FROM spells_weave_use WHERE world_id = ? AND account_id = ?', worldId, accountId)?.used ?? 0;

export function useWeave(db: DB, worldId: string, accountId: string) {
  run(db, 'INSERT INTO spells_weave_use (world_id, account_id, used) VALUES (?,?,1) ON CONFLICT(world_id, account_id) DO UPDATE SET used = used + 1', worldId, accountId);
}

/** A long rest gives the weaves back. */
export const weaveLongRest = (db: DB, worldId: string, accountId: string) => run(db, 'UPDATE spells_weave_use SET used = 0 WHERE world_id = ? AND account_id = ?', worldId, accountId);
