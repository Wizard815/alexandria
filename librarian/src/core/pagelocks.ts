// Locked pages (features/locks makes the locks; the library enforces them here, so a lock holds in every list, search,
// link, file, assistant and live event, and keeps holding when the addon that made it is off).
//
// A locked page is stored at the GM-only level whatever its source, an edit or an audience says (`level` remembers the
// level it goes back to), so none of the players' copies or search indexes exist for it. The people it is open to read
// their player copy the same way a shared page is read (Library.liftedInfo):
//   a player's own page   its owner
//   a page behind a code  whoever opened it (locks_open): one account, or '*' for the whole party
// `inside`: the lock also covers the pages inside this one, and ones a later sync puts there.
// Every check fails closed: a missing table means no locks, a page marked broker or classified opens for nobody.
import { type DB, all, one, run } from './db.ts';
import { type Level, isLevel } from './levels.ts';

export const LOCKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS locks_pages (
  page_id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  owner_id TEXT,
  thing_id TEXT,
  inside INTEGER NOT NULL DEFAULT 0,
  level TEXT NOT NULL,
  revealed INTEGER NOT NULL DEFAULT 0,
  source_id TEXT,
  external_id TEXT,
  by_id TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS locks_pages_world ON locks_pages (world_id);
CREATE INDEX IF NOT EXISTS locks_pages_source ON locks_pages (source_id, external_id);
CREATE TABLE IF NOT EXISTS locks_open (
  thing_id TEXT NOT NULL,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (thing_id, account_id)
);
`;

export interface PageLock { page_id: string; world_id: string; owner_id: string | null; thing_id: string | null; level: string; revealed: number }

export function lockOf(db: DB, pageId: string): PageLock | null {
  try { return one<PageLock>(db, 'SELECT page_id, world_id, owner_id, thing_id, level, revealed FROM locks_pages WHERE page_id = ?', pageId) ?? null; } catch { return null; }
}

/** The ids of every locked page of a world. */
export function lockedPages(db: DB, worldId: string, only?: string): Set<string> {
  try { return new Set(all<{ page_id: string }>(db, `SELECT page_id FROM locks_pages WHERE world_id = ? ${only ? 'AND page_id = ?' : ''}`, worldId, ...(only ? [only] : [])).map((r) => r.page_id)); } catch { return new Set(); }
}

/** The level to store for a page that would get `level`: GM-only while it is locked, and the level it would have is remembered. */
export function levelWithLock(db: DB, pageId: string, level: Level): Level {
  const l = lockOf(db, pageId);
  if (!l) return level;
  if (l.level !== level) run(db, 'UPDATE locks_pages SET level = ? WHERE page_id = ?', level, pageId);
  // Its owner showed it to everyone: it stays shown whatever its source says, unless it is marked broker or classified since.
  if (l.owner_id && l.revealed && (level === 'gm' || level === 'party')) return 'party';
  return level === 'classified' ? 'classified' : 'gm';
}

/** A source's page that was deleted and came back under a new id keeps its lock, and who opened it. */
export function relinkLock(db: DB, sourceId: string, externalId: string, pageId: string): void {
  let old: { page_id: string } | undefined;
  try { old = one<{ page_id: string }>(db, 'SELECT page_id FROM locks_pages WHERE source_id = ? AND external_id = ? AND page_id <> ?', sourceId, externalId, pageId) ?? undefined; } catch { return; }
  if (!old) return;
  run(db, 'UPDATE locks_pages SET page_id = ? WHERE page_id = ?', pageId, old.page_id);
  try { run(db, 'UPDATE locks_things SET page_id = ? WHERE page_id = ?', pageId, old.page_id); } catch { /* not installed */ }
}

/** A source's page that is inside a locked page (whose lock covers what is inside it) is locked the same way, from its first save. */
export function inheritLock(db: DB, worldId: string, sourceId: string, externalId: string, parentExternal: string | null | undefined, pageId: string, at: string): void {
  if (!parentExternal || lockOf(db, pageId)) return;
  try {
    const up = one<any>(db, 'SELECT owner_id, thing_id, by_id FROM locks_pages WHERE world_id = ? AND source_id = ? AND external_id = ? AND inside = 1', worldId, sourceId, parentExternal);
    if (up) run(db, "INSERT INTO locks_pages (page_id, world_id, owner_id, thing_id, inside, level, source_id, external_id, by_id, at) VALUES (?, ?, ?, ?, 1, 'gm', ?, ?, ?, ?)", pageId, worldId, up.owner_id, up.thing_id, sourceId, externalId, up.by_id, at);
  } catch { /* not installed */ }
}

/** The locked pages open to one player: their own, and the ones they (or the party) opened. */
export function openLocked(db: DB, worldId: string, accountId: string, only?: string): Set<string> {
  const out = new Set<string>();
  if (!accountId) return out;
  try {
    if (one<{ role: string }>(db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', worldId, accountId)?.role !== 'player') return out;
    for (const r of all<any>(db, `SELECT l.page_id, l.level, p.visibility, p.marker_level FROM locks_pages l JOIN pages p ON p.id = l.page_id AND p.world_id = l.world_id
      WHERE l.world_id = ? ${only ? 'AND l.page_id = ?' : ''} AND (l.owner_id = ? OR (l.owner_id IS NULL AND EXISTS (SELECT 1 FROM locks_open o WHERE o.thing_id = l.thing_id AND o.account_id IN (?, '*'))))`,
    worldId, ...(only ? [only] : []), accountId, accountId)) if (lockable(r)) out.add(r.page_id);
  } catch { /* fail closed */ }
  return out;
}

/** May a lock open this page for a player at all? Never a page that is, or is marked, broker or classified. */
export const lockable = (r: { level?: unknown; visibility?: unknown; marker_level?: unknown }): boolean =>
  isLevel(r.level) && (r.level === 'party' || r.level === 'gm') && (r.visibility === 'gm' || r.visibility === 'party') && (r.marker_level == null || r.marker_level === 'party');
