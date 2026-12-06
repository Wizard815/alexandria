// Ending a session in two steps. When the table chat ends or the last
// recording stops, the world goes into "ending": the session is over for the
// players, but the after-session work waits until the GM approves the recap
// (a session log draft on Prep → Recaps), so it runs on what the GM signed off
// rather than the moment the microphones stop.
//
// As soon as the session is ending, the model drafts the recap (createDraft, no edit). The GM edits and approves it on
// Recaps, or presses "Approve the recap as is" to take the model's version unchanged. Either way the GM approves it.
//
// Approval emits the server-only hub event
// 'session-closed'. The after-session work listens for that one event:
//   - the session cache seal (features/sessioncache)
//   - the after-session embed / story bible batch (features/search/schedule.ts)
//   - the Squire notebook embeds (features/playerhelp/notebook.ts)
// 'session-end' still fires when the table chat ends, for house rule triggers.
//
// World setting recapClosesSession (default true): false closes the session
// as soon as it ends, the behaviour before the ending state.
import type { Deps } from '../../app.ts';
import { all, one, run, type DB } from '../../core/db.ts';
import { gmOnly } from '../../core/events.ts';
import { featureSetting } from '../../core/policy.ts';
import { HttpError, now } from '../../core/util.ts';
import { worldInSession } from '../bible/when.ts';
import { createDraft } from './drafts.ts';

export const CLOSING_SCHEMA = `
  CREATE TABLE IF NOT EXISTS session_closing (
    world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
    since TEXT NOT NULL,
    chat_session_id TEXT,
    audio_session_id TEXT,
    draft_id TEXT
  );
`;

export function closingMigrate(db: DB) {
  const cols = all<{ name: string }>(db, 'PRAGMA table_info(session_closing)').map((c) => c.name);
  if (!cols.includes('draft_id')) db.exec('ALTER TABLE session_closing ADD COLUMN draft_id TEXT');
}

export interface Closing { ending: boolean; since: string | null; live: boolean; waitsForRecap: boolean; draftId: string | null; drafting: boolean }
export interface Closed { since: string | null; how: 'recap' | 'as-is' | 'auto'; draftId: string | null; chatSessionId: string | null; audioSessionId: string | null }

export function waitsForRecap(db: DB, worldId: string): boolean {
  const row = one<{ settings: string }>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId);
  try { return featureSetting<boolean>(JSON.parse(row?.settings || '{}'), 'recapClosesSession') !== false; } catch { return true; }
}

export function closingState(db: DB, worldId: string): Closing {
  const row = one<any>(db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  return { ending: !!row, since: row?.since ?? null, live: worldInSession(db, worldId), waitsForRecap: waitsForRecap(db, worldId), draftId: row?.draft_id ?? null, drafting: drafting.has(worldId) };
}

/** Recaps the model is drafting now, by world. */
const drafting = new Map<string, Promise<string | null>>();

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
  void autoDraft(d, worldId).catch((e) => console.error('session closing: drafting the recap failed', e?.message ?? e));
}

/** The model drafts the recap of the ending session (once), for the GM to edit and approve. Returns the draft id. */
export function autoDraft(d: Deps, worldId: string): Promise<string | null> {
  const busy = drafting.get(worldId);
  if (busy) return busy;
  const row = one<any>(d.db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  if (!row) return Promise.resolve(null);
  if (row.draft_id && one(d.db, 'SELECT 1 FROM sessionlog_drafts WHERE id = ?', row.draft_id)) return Promise.resolve(row.draft_id as string);
  const work = (async () => {
    let title = 'Session summary';
    try { const t = row.chat_session_id && one<{ title: string }>(d.db, 'SELECT title FROM sessionchat_sessions WHERE id = ?', row.chat_session_id)?.title; if (t && t !== 'Game night') title = t; } catch { /* no chat feature */ }
    const did = await createDraft(d, worldId, {}, title, null, 'drafted when the session ended');
    run(d.db, 'UPDATE session_closing SET draft_id = ? WHERE world_id = ?', did, worldId);
    return did;
  })().finally(() => {
    drafting.delete(worldId);
    d.hub.emit(worldId, 'sessionlog', { action: 'drafted' }, gmOnly);
    tell(d, worldId);
  });
  drafting.set(worldId, work);
  tell(d, worldId);
  return work;
}

const audit = (db: DB, worldId: string, by: string, action: string, detail = '') => run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, by, action, detail.slice(0, 500), now());

/** The GM signs off a recap: it is kept as approved, and a session that is ending closes. Returns whether it closed. */
export function approveDraft(d: Deps, worldId: string, draftId: string, by: string, how: 'recap' | 'as-is' = 'recap'): boolean {
  run(d.db, 'UPDATE sessionlog_drafts SET approved_at = COALESCE(approved_at, ?), updated_at = ? WHERE id = ? AND world_id = ?', now(), now(), draftId, worldId);
  const closed = closeSession(d, worldId, how, draftId);
  audit(d.db, worldId, by, 'sessionlog.approve', `${draftId}${how === 'as-is' ? ' as drafted' : ''}${closed ? ' (session closed)' : ''}`);
  return closed;
}

/** "Approve the recap as is": the model's draft for the ending session, unchanged (drafted now if it is not there yet). */
export async function approveAsIs(d: Deps, worldId: string, by: string): Promise<string> {
  if (!one(d.db, 'SELECT 1 FROM session_closing WHERE world_id = ?', worldId)) throw new HttpError(409, 'No session is ending');
  const did = await autoDraft(d, worldId);
  if (!did) throw new HttpError(409, 'No session is ending');
  approveDraft(d, worldId, did, by, 'as-is');
  return did;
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
