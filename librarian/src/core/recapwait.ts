// A session whose recap the GM has not approved yet. While one waits, no new session starts: the GM finishes that recap,
// or carries on as the next part of the same session, which always works. The rows are the session log's
// (features/sessionlog/closing.ts); without that addon nothing ever waits.
import { one, run, type DB } from './db.ts';
import { featureSetting } from './policy.ts';
import { HttpError } from './util.ts';

/** The table chat is open or a recording is on (the same 12 hour limit as features/bible/when.ts, an addon the base can't count on). */
function live(db: DB, worldId: string): boolean {
  const since = new Date(Date.now() - 12 * 3_600_000).toISOString();
  return ["audio_sessions WHERE stopped_at IS NULL", "sessionchat_sessions WHERE ended_at IS NULL"].some((t) => {
    try { return !!one(db, `SELECT 1 FROM ${t} AND world_id = ? AND started_at > ?`, worldId, since); } catch { return false; }
  });
}

/** The word a client acts on when a start is refused because a recap waits. */
export const RECAP_WAITING = 'recap-waiting';

/** The session waiting for its recap and the part that would come next, or null when a new session may start. */
export function recapWaiting(db: DB, worldId: string): { title: string; nextPart: number } | null {
  try {
    const row = one<{ title: string | null; parts: number }>(db, 'SELECT title, parts FROM session_closing WHERE world_id = ?', worldId);
    // Live: the other half (table chat or recording) is still on, or the session already goes on as its next part.
    if (!row || live(db, worldId)) return null;
    const w = one<{ settings: string }>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId);
    if (featureSetting<boolean>(JSON.parse(w?.settings || '{}'), 'recapClosesSession') === false) return null;
    return { title: row.title || 'Game night', nextPart: row.parts + 1 };
  } catch { return null; } // no session log
}

/**
 * Before a session or a recording starts: refuses while a recap waits, unless the GM carries on with that session.
 * Returns the name for the next part, or null when it is a session of its own.
 */
export function startOrContinue(db: DB, worldId: string, carryOn: boolean): string | null {
  const wait = recapWaiting(db, worldId);
  if (!wait) return null;
  if (!carryOn) throw new HttpError(409, `The recap of "${wait.title}" is waiting. Approve it first, or carry on as part ${wait.nextPart} of that session.`, RECAP_WAITING);
  run(db, 'UPDATE session_closing SET continuing = 1 WHERE world_id = ?', worldId);
  return `${wait.title}, part ${wait.nextPart}`;
}
