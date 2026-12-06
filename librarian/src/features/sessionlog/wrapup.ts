// The session wrap-up: one GM page for the session that just ended (or is ending). It shows the recap the model
// drafted, the table chat and the recording, and the day-by-day log, and it is where the GM leaves notes for the
// next sessions. A note goes into the session cache (features/sessioncache): Minerva's shelf ('gm'), every player's
// Squire shelf, or one player's, so the assistants read it from the next session on.
//   for the coming sessions  keep = 0: leaves the live shelf after two sessions nobody used it (like any cache note)
//   always (world note)      keep = 1: stays on the shelf
import type { Deps } from '../../app.ts';
import { all, one, run, type DB } from '../../core/db.ts';
import { HttpError } from '../../core/util.ts';
import { memberIds, names } from '../../routes/_shared.ts';
import { formatDate, getCalendar, getClock } from '../clock/api.ts';
import { GM_SHELF, LIVE, keepNote } from '../sessioncache/store.ts';
import { draftOut } from './api.ts';
import { closingState } from './closing.ts';

const NOTE_SOURCE = 'next:';
const tryOne = <T>(db: DB, sql: string, ...a: unknown[]): T | null => { try { return one<T>(db, sql, ...a) ?? null; } catch { return null; } };
const tryAll = <T>(db: DB, sql: string, ...a: unknown[]): T[] => { try { return all<T>(db, sql, ...a); } catch { return []; } };

export interface WrapNote { key: string; title: string; text: string; keep: boolean; for: string; forName: string; updatedAt: string }

/** Who a note is for: 'gm' (Minerva), 'players' (every player's Squire) or one player's account id. */
function shelvesFor(db: DB, worldId: string, who: unknown): { target: string; shelves: string[] } {
  const players = memberIds(db, worldId, ['player', 'guest']);
  if (who === undefined || who === null || who === '' || who === GM_SHELF) return { target: GM_SHELF, shelves: [GM_SHELF] };
  if (who === 'players') return { target: 'players', shelves: players };
  if (typeof who === 'string' && players.includes(who)) return { target: who, shelves: [who] };
  throw new HttpError(400, "for must be 'gm', 'players' or a player's account id");
}

/** The GM's notes for the next sessions, one per title and audience. */
export function wrapNotes(db: DB, worldId: string): WrapNote[] {
  const nm = names(db, worldId);
  const rows = tryAll<any>(db, `SELECT title, text, keep, source, MAX(updated_at) AS at FROM session_cache WHERE world_id = ? AND session_id = ? AND by = 'gm' AND source LIKE '${NOTE_SOURCE}%' GROUP BY source, lower(title) ORDER BY at DESC`, worldId, LIVE);
  return rows.map((r) => {
    const target = String(r.source).slice(NOTE_SOURCE.length);
    return { key: `${target}|${r.title}`, title: r.title, text: r.text, keep: r.keep === 1, for: target, forName: target === GM_SHELF ? 'Minerva (you)' : target === 'players' ? 'Every player' : nm[target] ?? 'A player', updatedAt: r.at };
  });
}

/** Add a note (or update the one with the same title for the same people). */
export function addWrapNote(db: DB, worldId: string, b: { title?: unknown; text?: unknown; for?: unknown; keep?: unknown }): WrapNote[] {
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (!text) throw new HttpError(400, 'Write the note first');
  const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : text.split(/[.\n!?]/)[0].slice(0, 60).trim() || 'Note for next session';
  const { target, shelves } = shelvesFor(db, worldId, b.for);
  if (!shelves.length) throw new HttpError(409, 'This world has no players yet');
  for (const a of shelves) keepNote(db, worldId, a, { title, text, source: NOTE_SOURCE + target, keep: b.keep === true, by: 'gm' });
  return wrapNotes(db, worldId);
}

export function dropWrapNote(db: DB, worldId: string, key: unknown): WrapNote[] {
  const k = typeof key === 'string' ? key : '';
  const i = k.indexOf('|');
  if (i < 1) throw new HttpError(400, 'key is required');
  run(db, `DELETE FROM session_cache WHERE world_id = ? AND session_id = ? AND by = 'gm' AND source = ? AND lower(title) = lower(?)`, worldId, LIVE, NOTE_SOURCE + k.slice(0, i), k.slice(i + 1));
  return wrapNotes(db, worldId);
}

/** Everything about the session that ended: the closing state, the recap, the table chat, the recording, the world date. */
export function wrapUp(d: Deps, worldId: string) {
  const db = d.db;
  const closing = closingState(db, worldId);
  const row = tryOne<any>(db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  const chatRow = row?.chat_session_id
    ? tryOne<any>(db, 'SELECT * FROM sessionchat_sessions WHERE id = ?', row.chat_session_id)
    : tryOne<any>(db, 'SELECT * FROM sessionchat_sessions WHERE world_id = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 1', worldId);
  const recRow = row?.audio_session_id
    ? tryOne<any>(db, 'SELECT * FROM audio_sessions WHERE id = ?', row.audio_session_id)
    : tryOne<any>(db, 'SELECT * FROM audio_sessions WHERE world_id = ? AND stopped_at IS NOT NULL ORDER BY stopped_at DESC LIMIT 1', worldId);
  const draftRow = row?.draft_id
    ? tryOne<any>(db, 'SELECT * FROM sessionlog_drafts WHERE id = ? AND world_id = ?', row.draft_id, worldId)
    : tryOne<any>(db, 'SELECT * FROM sessionlog_drafts WHERE world_id = ? ORDER BY created_at DESC LIMIT 1', worldId);
  const draft = draftRow ? draftOut(db, draftRow) : null;
  let worldDate = '';
  try { worldDate = formatDate(getCalendar(db, worldId).definition, getClock(db, worldId).minutes); } catch { /* no clock */ }
  return {
    closing,
    chat: chatRow ? {
      id: chatRow.id, title: chatRow.title, startedAt: chatRow.started_at, endedAt: chatRow.ended_at,
      messages: tryOne<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM sessionchat_messages WHERE session_id = ? AND deleted_at IS NULL', chatRow.id)?.n ?? 0,
    } : null,
    recording: recRow ? {
      id: recRow.id, name: recRow.name, startedAt: recRow.started_at, stoppedAt: recRow.stopped_at,
      lines: tryOne<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM audio_lines WHERE session_id = ?', recRow.id)?.n ?? 0,
    } : null,
    recap: draft ? { id: draft.id, title: draft.title, markdown: draft.markdown, version: draft.version, approvedAt: draft.approvedAt, entryId: draft.entryId, dateStatus: draft.dateStatus, timeline: draft.timeline, usedModel: draft.usedModel } : null,
    worldDate,
    players: memberIds(db, worldId, ['player', 'guest']).map((id) => ({ id, name: names(db, worldId)[id] ?? id })),
    notes: wrapNotes(db, worldId),
  };
}
