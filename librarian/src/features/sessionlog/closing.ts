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
import { recapWaiting } from '../../core/recapwait.ts';
import { gather, resolveRange } from './api.ts';
import { startDraft } from './drafts.ts';

export const CLOSING_SCHEMA = `
  CREATE TABLE IF NOT EXISTS session_closing (
    world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
    since TEXT NOT NULL,
    chat_session_id TEXT,
    audio_session_id TEXT,
    draft_id TEXT,
    from_at TEXT,
    title TEXT,
    parts INTEGER NOT NULL DEFAULT 1,
    continuing INTEGER NOT NULL DEFAULT 0
  );
`;

export function closingMigrate(db: DB) {
  const cols = all<{ name: string }>(db, 'PRAGMA table_info(session_closing)').map((c) => c.name);
  if (!cols.includes('draft_id')) db.exec('ALTER TABLE session_closing ADD COLUMN draft_id TEXT');
  // Carrying on with a session that waits for its recap: when its first part began, its name, how many parts it has had,
  // and whether the next part is running (1: started, 2: something happened in it).
  if (!cols.includes('from_at')) db.exec('ALTER TABLE session_closing ADD COLUMN from_at TEXT');
  if (!cols.includes('title')) db.exec('ALTER TABLE session_closing ADD COLUMN title TEXT');
  if (!cols.includes('parts')) db.exec('ALTER TABLE session_closing ADD COLUMN parts INTEGER NOT NULL DEFAULT 1');
  if (!cols.includes('continuing')) db.exec('ALTER TABLE session_closing ADD COLUMN continuing INTEGER NOT NULL DEFAULT 0');
}

export interface Closing { ending: boolean; since: string | null; live: boolean; waitsForRecap: boolean; draftId: string | null; drafting: boolean; /** The model gave nothing: the draft is only what was recorded. */ modelFailed: boolean; /** What a new session has to wait for, and the part carrying on would be. */ waiting: { title: string; nextPart: number } | null }
export interface Closed { since: string | null; how: 'recap' | 'as-is' | 'auto'; draftId: string | null; chatSessionId: string | null; audioSessionId: string | null }

export function waitsForRecap(db: DB, worldId: string): boolean {
  const row = one<{ settings: string }>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId);
  try { return featureSetting<boolean>(JSON.parse(row?.settings || '{}'), 'recapClosesSession') !== false; } catch { return true; }
}

export function closingState(db: DB, worldId: string): Closing {
  const row = one<any>(db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  return { ending: !!row, since: row?.since ?? null, live: worldInSession(db, worldId), waitsForRecap: waitsForRecap(db, worldId), draftId: row?.draft_id ?? null, drafting: drafting.has(worldId), modelFailed: !!row?.draft_id && !!one(db, 'SELECT 1 FROM sessionlog_drafts WHERE id = ? AND used_model = 0 AND model_error IS NOT NULL AND current_version = 1', row.draft_id), waiting: recapWaiting(db, worldId) };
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

/** How long the draft waits for the last words of a recording that just stopped. */
const LAST_WORDS_MS = 60_000;

/** The table chat and the recording a closing row names: when each began and ended. */
function partsOf(db: DB, row: { chat_session_id?: string | null; audio_session_id?: string | null } | null | undefined): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  const add = (sql: string, sid: string | null | undefined) => {
    if (!sid) return;
    try { const s = one<{ a: string; b: string | null }>(db, sql, sid); if (s) out.push({ from: s.a, to: s.b ?? now() }); } catch { /* that feature is not there */ }
  };
  add('SELECT started_at AS a, ended_at AS b FROM sessionchat_sessions WHERE id = ?', row?.chat_session_id);
  add('SELECT started_at AS a, stopped_at AS b FROM audio_sessions WHERE id = ?', row?.audio_session_id);
  return out;
}
const firstOf = (xs: string[]): string | null => (xs.length ? xs.reduce((a, b) => (a <= b ? a : b)) : null);
const lastOf = (xs: string[]): string | null => (xs.length ? xs.reduce((a, b) => (a >= b ? a : b)) : null);

/** When a fight last changed, by world. Combat keeps no history, so this is how a night that was only a fight counts. */
const fought = new Map<string, number>();

/** Something was said or done at the table in this time. When in doubt yes: a recap too many is easy to approve, one too few is lost. */
function happened(db: DB, worldId: string, from: string, to: string): boolean {
  const any = (sql: string, ...args: string[]) => { try { return !!one(db, sql, ...args); } catch { return false; } };
  if (any('SELECT 1 FROM sessionchat_messages WHERE world_id = ? AND at >= ? AND at <= ? AND deleted_at IS NULL', worldId, from, to)) return true;
  if ((fought.get(worldId) ?? 0) >= Date.parse(from)) return true;
  if (any("SELECT 1 FROM audit a JOIN members m ON m.world_id = a.world_id AND m.account_id = a.account_id WHERE a.world_id = ? AND a.at >= ? AND a.at <= ? AND m.role = 'player'", worldId, from, to)) return true;
  try {
    const range = resolveRange(db, worldId, { from, to });
    if (range.sessionIds.some((sid) => heard(db, sid))) return true;
    const g = gather(db, worldId, range);
    return [g.playerLines, g.gmLines, g.coin, g.loot, g.broker, g.clock, g.notes, g.meetings, g.handwritten, g.moments, g.travel].some((x) => !!x?.length);
  } catch (e: any) { console.error('session closing: looking for what happened failed', e?.message ?? e); return true; }
}

/**
 * A recording stopped or the table chat ended. Once nothing is live, the world is ending (or closes now, by the setting).
 * A session where nothing happened leaves everything as it was: no recap of its own, and one still waiting keeps waiting.
 * While a recap waits nothing starts except its next part (core/recapwait.ts), so what ends then belongs to that session.
 */
export function sessionEnded(d: Deps, worldId: string, ids: { chat?: string | null; audio?: string | null } = {}) {
  const parts = partsOf(d.db, { chat_session_id: ids.chat, audio_session_id: ids.audio });
  const from = firstOf(parts.map((p) => p.from));
  const to = lastOf(parts.map((p) => p.to));
  if (!from || !to || happened(d.db, worldId, from, to)) {
    run(d.db, `INSERT INTO session_closing (world_id, since, chat_session_id, audio_session_id, from_at, title) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (world_id) DO UPDATE SET chat_session_id = COALESCE(excluded.chat_session_id, chat_session_id), audio_session_id = COALESCE(excluded.audio_session_id, audio_session_id),
        from_at = MIN(COALESCE(from_at, excluded.from_at), COALESCE(excluded.from_at, from_at)),
        title = CASE WHEN continuing = 0 THEN COALESCE(title, excluded.title) ELSE title END, continuing = CASE WHEN continuing = 0 THEN 0 ELSE 2 END`,
    worldId, now(), ids.chat ?? null, ids.audio ?? null, from, chatTitle(d.db, ids.chat));
  }
  if (worldInSession(d.db, worldId)) return; // the other half (chat or recording) is still on: wait for it
  if (!one(d.db, 'SELECT 1 FROM session_closing WHERE world_id = ?', worldId)) return; // nothing happened
  run(d.db, 'UPDATE session_closing SET parts = parts + (continuing = 2), continuing = 0 WHERE world_id = ?', worldId);
  if (!waitsForRecap(d.db, worldId)) { closeSession(d, worldId, 'auto'); return; }
  tell(d, worldId);
  draftSoon(d, worldId);
}

/** The name the GM gave the table chat's session, if any. */
function chatTitle(db: DB, sid: string | null | undefined): string | null {
  try { const t = sid ? one<{ title: string }>(db, 'SELECT title FROM sessionchat_sessions WHERE id = ?', sid)?.title : null; return t && t !== 'Game night' ? t : null; } catch { return null; }
}

/** Draft the recap in the background. One being written now (the first half, before a break) is finished first, then looked at again. */
function draftSoon(d: Deps, worldId: string) {
  void Promise.resolve(drafting.get(worldId)).catch(() => null).then(() => autoDraft(d, worldId)).catch((e) => console.error('session closing: drafting the recap failed', e?.message ?? e));
}

/** The last words of a recording that just stopped: chunks still on their way, being transcribed, or waiting to be put in lines. */
async function lastWords(d: Deps, sessionId: string | null) {
  try {
    const s = sessionId ? one<{ stopped_at: string | null }>(d.db, 'SELECT stopped_at FROM audio_sessions WHERE id = ?', sessionId) : null;
    if (!s?.stopped_at || Date.now() - Date.parse(s.stopped_at) > LAST_WORDS_MS || !one(d.db, 'SELECT 1 FROM audio_chunks WHERE session_id = ?', sessionId)) return;
    const n = Number(d.env.ALX_AUDIO_MERGE_MS ?? 5000);
    const merge = Number.isFinite(n) && n >= 0 ? n : 5000;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await sleep(merge);
    const until = Date.now() + LAST_WORDS_MS;
    while (Date.now() < until && one(d.db, "SELECT 1 FROM audio_chunks WHERE session_id = ? AND status IN ('awaiting', 'pending', 'queued')", sessionId)) await sleep(250);
    await sleep(merge + 100);
  } catch { /* no audio feature */ }
}

/** The model drafts the recap of the ending session, for the GM to edit and approve: once, and again when the session went on in another part. Returns the draft id. */
export function autoDraft(d: Deps, worldId: string): Promise<string | null> {
  const busy = drafting.get(worldId);
  if (busy) return busy;
  const row = one<any>(d.db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  if (!row) return Promise.resolve(null);
  const old = row.draft_id ? one<any>(d.db, 'SELECT * FROM sessionlog_drafts WHERE id = ?', row.draft_id) : null;
  const ended = lastOf(partsOf(d.db, row).map((p) => p.to));
  if (old && (!ended || ended <= old.to_at)) return Promise.resolve(old.id as string);
  const work = (async () => {
    await lastWords(d, row.audio_session_id);
    const base = row.title || chatTitle(d.db, row.chat_session_id) || 'Session summary';
    const title = row.parts > 1 ? `${base} (parts 1 to ${row.parts})` : base;
    // This session only (from its first part on): without a start the draft would take in everything since the last published entry.
    const from = firstOf([...partsOf(d.db, row).map((p) => p.from), ...(row.from_at ? [row.from_at as string] : []), ...(old ? [old.from_at as string] : [])]);
    // The earlier part's draft stays on Recaps next to this one, so the GM can pick.
    const { id: did, done } = startDraft(d, worldId, { ...(from ? { from } : {}), ...(ended ? { to: ended } : {}) }, title, null, 'drafted when the session ended');
    // The GM can open, edit and approve it from here on, while the model still writes.
    run(d.db, 'UPDATE session_closing SET draft_id = ? WHERE world_id = ?', did, worldId);
    tell(d, worldId);
    await done;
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

/** This draft is about the session that waits: the one drafted for it, or any other covering part of its time (an earlier part, one the GM made). */
function aboutTheWaiting(db: DB, worldId: string, draftId: string): boolean {
  const row = one<any>(db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  if (!row) return false;
  if (row.draft_id === draftId) return true;
  const dr = one<{ from_at: string; to_at: string }>(db, 'SELECT from_at, to_at FROM sessionlog_drafts WHERE id = ?', draftId);
  const parts = partsOf(db, row);
  const from = firstOf([...parts.map((p) => p.from), ...(row.from_at ? [row.from_at as string] : [])]) ?? row.since;
  const to = lastOf(parts.map((p) => p.to)) ?? row.since;
  return !!dr && dr.to_at >= from && dr.from_at <= to;
}

/** The GM signs off a recap: it is kept as approved, and the session it is about closes if it was ending. Returns whether it closed. */
export function approveDraft(d: Deps, worldId: string, draftId: string, by: string, how: 'recap' | 'as-is' = 'recap'): boolean {
  run(d.db, 'UPDATE sessionlog_drafts SET approved_at = COALESCE(approved_at, ?), updated_at = ? WHERE id = ? AND world_id = ?', now(), now(), draftId, worldId);
  const closed = aboutTheWaiting(d.db, worldId, draftId) && closeSession(d, worldId, how, draftId);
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

/** Something was said in this recording. */
const heard = (db: DB, sessionId: unknown): boolean => {
  try { return !!one(db, 'SELECT 1 FROM audio_lines WHERE session_id = ?', String(sessionId ?? '')) || !!one(db, 'SELECT 1 FROM audio_chunks WHERE session_id = ?', String(sessionId ?? '')); } catch { return false; }
};

/** Listen for the end of a session. Returns a stop function. */
export function startClosing(d: Deps): () => void {
  const off = d.hub.tap((w: string, type: string, data: any) => {
    try {
      if (type === 'combat') fought.set(w, Date.now());
      else if (type === 'recording' && data?.on === false) sessionEnded(d, w, { audio: data?.sessionId ?? lastRecording(d.db, w) });
      // A recording nobody stopped, closed after a long silence (audio/summary.ts), ends the session like one the GM stopped,
      // unless nobody said a word in it and no table chat is waiting: there is nothing to recap.
      else if (type === 'audio-closed' && (heard(d.db, data?.sessionId) || one(d.db, 'SELECT 1 FROM session_closing WHERE world_id = ?', w))) sessionEnded(d, w, { audio: data?.sessionId ?? null });
      else if (type === 'session-end') sessionEnded(d, w, { chat: data?.sessionId ?? null });
    } catch (e: any) { console.error('session closing failed', e?.message ?? e); }
  });
  // The server stopped before the recap was drafted: draft it now.
  for (const r of all<{ world_id: string }>(d.db, 'SELECT world_id FROM session_closing WHERE draft_id IS NULL')) if (!worldInSession(d.db, r.world_id)) draftSoon(d, r.world_id);
  return typeof off === 'function' ? off : () => {};
}
