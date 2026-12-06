// Ending a session in two steps. When the table chat ends or the last
// recording stops, the world goes into "ending": the session is over for the
// players, but the after-session work waits until the GM approves the recap
// (a session log draft on Prep → Recaps), so it runs on what the GM signed off
// rather than the moment the microphones stop.
//
// Approval (or "Close without a recap") emits the server-only hub event
// 'session-closed'. The after-session work listens for that one event:
//   - the session cache seal (features/sessioncache)
//   - the after-session embed / story bible batch (features/search/schedule.ts)
//   - the Squire notebook embeds (features/playerhelp/notebook.ts)
// 'session-end' still fires when the table chat ends, for house rule triggers.
//
// World setting recapClosesSession (default true): false closes the session
// as soon as it ends, the behaviour before the ending state.
import type { Deps } from '../../app.ts';
import { one, run, type DB } from '../../core/db.ts';
import { gmOnly } from '../../core/events.ts';
import { featureSetting } from '../../core/policy.ts';
import { now } from '../../core/util.ts';
import { worldInSession } from '../bible/when.ts';

export const CLOSING_SCHEMA = `
  CREATE TABLE IF NOT EXISTS session_closing (
    world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
    since TEXT NOT NULL,
    chat_session_id TEXT,
    audio_session_id TEXT
  );
`;

export interface Closing { ending: boolean; since: string | null; live: boolean; waitsForRecap: boolean }
export interface Closed { since: string | null; how: 'recap' | 'skipped' | 'auto'; draftId: string | null; chatSessionId: string | null; audioSessionId: string | null }

export function waitsForRecap(db: DB, worldId: string): boolean {
  const row = one<{ settings: string }>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId);
  try { return featureSetting<boolean>(JSON.parse(row?.settings || '{}'), 'recapClosesSession') !== false; } catch { return true; }
}

export function closingState(db: DB, worldId: string): Closing {
  const row = one<any>(db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  return { ending: !!row, since: row?.since ?? null, live: worldInSession(db, worldId), waitsForRecap: waitsForRecap(db, worldId) };
}

const tell = (d: Deps, worldId: string) => d.hub.emit(worldId, 'session-closing', closingState(d.db, worldId), gmOnly);

/** Finish the session: the after-session work runs on the 'session-closed' event. Returns false when nothing was ending. */
export function closeSession(d: Deps, worldId: string, how: Closed['how'], draftId: string | null = null): boolean {
  const row = one<any>(d.db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  if (!row && how !== 'auto') return false;
  run(d.db, 'DELETE FROM session_closing WHERE world_id = ?', worldId);
  const out: Closed = { since: row?.since ?? null, how, draftId, chatSessionId: row?.chat_session_id ?? null, audioSessionId: row?.audio_session_id ?? null };
  d.hub.emit(worldId, 'session-closed', out, () => false); // server listeners only
  tell(d, worldId);
  return true;
}

/** A recording stopped or the table chat ended. Once nothing is live, the world is ending (or closes now, by the setting). */
export function sessionEnded(d: Deps, worldId: string, ids: { chat?: string | null; audio?: string | null } = {}) {
  run(d.db, `INSERT INTO session_closing (world_id, since, chat_session_id, audio_session_id) VALUES (?, ?, ?, ?)
    ON CONFLICT (world_id) DO UPDATE SET chat_session_id = COALESCE(excluded.chat_session_id, chat_session_id), audio_session_id = COALESCE(excluded.audio_session_id, audio_session_id)`,
  worldId, now(), ids.chat ?? null, ids.audio ?? null);
  if (worldInSession(d.db, worldId)) return; // the other half (chat or recording) is still on: wait for it
  if (!waitsForRecap(d.db, worldId)) { closeSession(d, worldId, 'auto'); return; }
  tell(d, worldId);
}

const lastRecording = (db: DB, worldId: string): string | null => {
  try { return one<{ id: string }>(db, 'SELECT id FROM audio_sessions WHERE world_id = ? AND stopped_at IS NOT NULL ORDER BY stopped_at DESC LIMIT 1', worldId)?.id ?? null; } catch { return null; }
};

/** Listen for the end of a session. Returns a stop function. */
export function startClosing(d: Deps): () => void {
  const off = d.hub.tap((w: string, type: string, data: any) => {
    try {
      if (type === 'recording' && data?.on === false) sessionEnded(d, w, { audio: data?.sessionId ?? lastRecording(d.db, w) });
      else if (type === 'session-end') sessionEnded(d, w, { chat: data?.sessionId ?? null });
    } catch (e: any) { console.error('session closing failed', e?.message ?? e); }
  });
  return typeof off === 'function' ? off : () => {};
}
