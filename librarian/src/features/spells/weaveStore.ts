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
  c TEXT,
  cat TEXT,
  arcana INTEGER,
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
  high INTEGER NOT NULL DEFAULT 0,
  arcana_d20 INTEGER,
  arcana_bonus INTEGER,
  arcana_total INTEGER,
  PRIMARY KEY (world_id, account_id)
);
CREATE TABLE IF NOT EXISTS spells_pick_offers (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  ids TEXT NOT NULL,
  d20 INTEGER,
  bonus INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  taken INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id, n)
);
`;

export interface Weave { id: string; accountId: string; a: string; b: string; c: string | null; cat: string | null; arcana: number | null; resultId: string | null; hint: string; at: string; way: 'up' | 'side' }
const row = (x: any): Weave => ({ id: x.id, accountId: x.account_id, a: x.a, b: x.b, c: x.c ?? null, cat: x.cat ?? null, arcana: x.arcana ?? null, resultId: x.result_id ?? null, hint: x.hint ?? '', at: x.at, way: String(x.pair).endsWith('@side') ? 'side' : 'up' });

/** The same key whichever way round the two are laid; a sideways weave of the pair is a pair of its own ("@side"). */
export const pairKey = (a: string, b: string, way: 'up' | 'side' = 'up', c: string | null = null) => [a, b, ...(c ? [c] : [])].sort().join('+') + (way === 'side' ? '@side' : '');

/** Older worlds: the third spell's column and the count of high tries today. */
export function migrateWeave(db: DB) {
  const cols = (t: string) => all<any>(db, `PRAGMA table_info(${t})`).map((x) => x.name);
  const wc = cols('spells_weaves');
  if (!wc.includes('c')) run(db, 'ALTER TABLE spells_weaves ADD COLUMN c TEXT');
  if (!wc.includes('cat')) run(db, 'ALTER TABLE spells_weaves ADD COLUMN cat TEXT');
  if (!wc.includes('arcana')) run(db, 'ALTER TABLE spells_weaves ADD COLUMN arcana INTEGER');
  const uc = cols('spells_weave_use');
  if (!uc.includes('high')) run(db, 'ALTER TABLE spells_weave_use ADD COLUMN high INTEGER NOT NULL DEFAULT 0');
  for (const k of ['arcana_d20', 'arcana_bonus', 'arcana_total']) if (!uc.includes(k)) run(db, `ALTER TABLE spells_weave_use ADD COLUMN ${k} INTEGER`);
  if (!cols('spells_pick_offers').includes('taken')) run(db, 'ALTER TABLE spells_pick_offers ADD COLUMN taken INTEGER NOT NULL DEFAULT 0');
}

export const weaves = (db: DB, worldId: string, accountId: string): Weave[] =>
  all<any>(db, 'SELECT * FROM spells_weaves WHERE world_id = ? AND account_id = ? ORDER BY at, rowid', worldId, accountId).map(row);

export function triedPair(db: DB, worldId: string, accountId: string, a: string, b: string, way: 'up' | 'side' = 'up', c: string | null = null): Weave | null {
  const x = one<any>(db, 'SELECT * FROM spells_weaves WHERE world_id = ? AND account_id = ? AND pair = ?', worldId, accountId, pairKey(a, b, way, c));
  return x ? row(x) : null;
}

/** The found recipe for a spell, if this character wove it (the first time they did). */
export function foundRecipe(db: DB, worldId: string, accountId: string, spellId: string): Weave | null {
  const x = one<any>(db, 'SELECT * FROM spells_weaves WHERE world_id = ? AND account_id = ? AND result_id = ? ORDER BY at, rowid LIMIT 1', worldId, accountId, spellId);
  return x ? row(x) : null;
}

export function saveWeave(db: DB, worldId: string, accountId: string, a: string, b: string, resultId: string | null, hint: string, way: 'up' | 'side' = 'up', c: string | null = null, extra: { cat?: string | null; arcana?: number | null } = {}): Weave {
  const w: Weave = { id: id('wv_'), accountId, a, b, c, cat: extra.cat ?? null, arcana: extra.arcana ?? null, resultId, hint, at: now(), way };
  // A pair that made nothing may be tried again later (a higher casting level, more spells known): it replaces the miss.
  run(db, `INSERT INTO spells_weaves (id, world_id, account_id, pair, a, b, c, cat, arcana, result_id, hint, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(world_id, account_id, pair) DO UPDATE SET result_id = excluded.result_id, hint = excluded.hint, at = excluded.at, cat = excluded.cat, arcana = excluded.arcana`, w.id, worldId, accountId, pairKey(a, b, way, c), a, b, c, w.cat, w.arcana, resultId, hint, w.at);
  return triedPair(db, worldId, accountId, a, b, way, c) ?? w;
}

/** The GM takes a found recipe (or a tried pair) back. */
export const deleteWeave = (db: DB, worldId: string, wid: string) => run(db, 'DELETE FROM spells_weaves WHERE world_id = ? AND id = ?', worldId, wid);

export const weavesUsed = (db: DB, worldId: string, accountId: string): number =>
  one<any>(db, 'SELECT used FROM spells_weave_use WHERE world_id = ? AND account_id = ?', worldId, accountId)?.used ?? 0;

/** Spend `n` weaves (a high try also counts toward the once-a-day limit). */
export function useWeave(db: DB, worldId: string, accountId: string, n = 1, high = false) {
  run(db, 'INSERT INTO spells_weave_use (world_id, account_id, used, high) VALUES (?,?,?,?) ON CONFLICT(world_id, account_id) DO UPDATE SET used = used + excluded.used, high = high + excluded.high', worldId, accountId, n, high ? 1 : 0);
}
export const highUsed = (db: DB, worldId: string, accountId: string): number =>
  one<any>(db, 'SELECT high FROM spells_weave_use WHERE world_id = ? AND account_id = ?', worldId, accountId)?.high ?? 0;

/** A long rest gives the weaves back. */
export const weaveLongRest = (db: DB, worldId: string, accountId: string) => run(db, 'UPDATE spells_weave_use SET used = 0, high = 0, arcana_d20 = NULL, arcana_bonus = NULL, arcana_total = NULL WHERE world_id = ? AND account_id = ?', worldId, accountId);

/** The day's Arcana roll for weaving (Wizard 2026-12-06: one roll a day, not one a try), cleared on a long rest. */
export function dayArcana(db: DB, worldId: string, accountId: string): { d20: number | null; bonus: number; total: number } | null {
  const x = one<any>(db, 'SELECT arcana_d20, arcana_bonus, arcana_total FROM spells_weave_use WHERE world_id = ? AND account_id = ?', worldId, accountId);
  return x && x.arcana_total !== null && x.arcana_total !== undefined ? { d20: x.arcana_d20 ?? null, bonus: x.arcana_bonus ?? 0, total: x.arcana_total } : null;
}
export const saveDayArcana = (db: DB, worldId: string, accountId: string, r: { d20: number | null; bonus: number; total: number }) =>
  run(db, 'INSERT INTO spells_weave_use (world_id, account_id, used, high, arcana_d20, arcana_bonus, arcana_total) VALUES (?,?,0,0,?,?,?) ON CONFLICT(world_id, account_id) DO UPDATE SET arcana_d20 = excluded.arcana_d20, arcana_bonus = excluded.arcana_bonus, arcana_total = excluded.arcana_total', worldId, accountId, r.d20, r.bonus, r.total);

/** A level-up pick's offer: the spells that came to mind on the check rolled for pick number `n` (one roll per pick). */
export interface PickOffer { n: number; ids: string[]; d20: number | null; bonus: number; total: number; taken: number; at: string }
export function pickOffer(db: DB, worldId: string, accountId: string, n: number): PickOffer | null {
  const x = one<any>(db, 'SELECT * FROM spells_pick_offers WHERE world_id = ? AND account_id = ? AND n = ?', worldId, accountId, n);
  if (!x) return null;
  let ids: string[] = [];
  try { ids = JSON.parse(x.ids); } catch { ids = []; }
  return { n: x.n, ids: Array.isArray(ids) ? ids.map(String) : [], d20: x.d20 ?? null, bonus: x.bonus, total: x.total, taken: x.taken ?? 0, at: x.at };
}
export function savePickOffer(db: DB, worldId: string, accountId: string, o: Omit<PickOffer, 'at' | 'taken'> & { taken?: number }): PickOffer {
  const at = now();
  const taken = o.taken ?? 0;
  run(db, 'INSERT OR REPLACE INTO spells_pick_offers (world_id, account_id, n, ids, d20, bonus, total, taken, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', worldId, accountId, o.n, JSON.stringify(o.ids), o.d20, o.bonus, o.total, taken, at);
  return { ...o, taken, at };
}
/** A pick was taken from the list: the rest of the list stays (until a weave's Arcana roll draws a new one). */
export function takeFromOffer(db: DB, worldId: string, accountId: string, spellId: string) {
  const o = pickOffer(db, worldId, accountId, 0);
  if (!o) return;
  run(db, 'UPDATE spells_pick_offers SET ids = ?, taken = taken + 1 WHERE world_id = ? AND account_id = ? AND n = 0', JSON.stringify(o.ids.filter((x) => x !== spellId)), worldId, accountId);
}
