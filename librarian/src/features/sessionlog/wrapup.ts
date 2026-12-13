// The session wrap-up: one GM page for the session that just ended (or is ending). It shows the recap the model
// drafted, the table chat and the recording, and the day-by-day log, and it is where the GM leaves notes for the
// next sessions. A note goes into the session cache (features/sessioncache): Minerva's shelf ('gm'), every player's
// Squire shelf, or one player's, so the assistants read it from the next session on.
//   for the coming sessions  keep = 0: leaves the live shelf after two sessions nobody used it (like any cache note)
//   always (world note)      keep = 1: stays on the shelf
import type { Deps } from '../../app.ts';
import { all, one, run, type DB } from '../../core/db.ts';
import { chatJson } from '../../core/ai.ts';
import { HttpError, now } from '../../core/util.ts';
import { memberIds, names } from '../../routes/_shared.ts';
import { formatDate, getCalendar, getClock } from '../clock/api.ts';
import { GM_SHELF, LIVE, keepNote } from '../sessioncache/store.ts';
import { draftOut } from './api.ts';
import { closingState } from './closing.ts';

const NOTE_SOURCE = 'next:';
const tryOne = <T>(db: DB, sql: string, ...a: unknown[]): T | null => { try { return one<T>(db, sql, ...a) ?? null; } catch { return null; } };
const tryAll = <T>(db: DB, sql: string, ...a: unknown[]): T[] => { try { return all<T>(db, sql, ...a); } catch { return []; } };

export interface WrapNote {
  key: string; title: string; text: string; keep: boolean; for: string; forName: string; updatedAt: string;
  /** How often the assistant used it (all its shelves), when it last did, and how many sessions it went unused. */
  uses: number; usedAt: string | null; idle: number;
  /** What the last Check notes said about it (cleared when the note is edited): settled, changed or ok. */
  check: { verdict: 'settled' | 'changed' | 'ok'; reason: string; at: string } | null;
}

export const WRAP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS sessionlog_note_checks (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    note_key TEXT NOT NULL,
    verdict TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL,
    PRIMARY KEY (world_id, note_key)
  );
`;
const lkey = (k: string) => k.toLowerCase();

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
  const checks = new Map(tryAll<any>(db, 'SELECT * FROM sessionlog_note_checks WHERE world_id = ?', worldId).map((c) => [c.note_key as string, c]));
  const rows = tryAll<any>(db, `SELECT title, text, keep, source, MAX(updated_at) AS at, SUM(uses) AS uses, MAX(used_at) AS used_at, MIN(idle) AS idle FROM session_cache WHERE world_id = ? AND session_id = ? AND by = 'gm' AND source LIKE '${NOTE_SOURCE}%' GROUP BY source, lower(title) ORDER BY at DESC`, worldId, LIVE);
  return rows.map((r) => {
    const target = String(r.source).slice(NOTE_SOURCE.length);
    const key = `${target}|${r.title}`;
    const c = checks.get(lkey(key));
    return {
      key, title: r.title, text: r.text, keep: r.keep === 1, for: target, forName: target === GM_SHELF ? 'Minerva (you)' : target === 'players' ? 'Every player' : nm[target] ?? 'A player', updatedAt: r.at,
      uses: Number(r.uses ?? 0), usedAt: r.used_at ?? null, idle: Number(r.idle ?? 0),
      check: c ? { verdict: c.verdict, reason: c.reason, at: c.at } : null,
    };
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

function removeNote(db: DB, worldId: string, key: unknown): number {
  const k = typeof key === 'string' ? key : '';
  const i = k.indexOf('|');
  if (i < 1) throw new HttpError(400, 'key is required');
  const removed = run(db, `DELETE FROM session_cache WHERE world_id = ? AND session_id = ? AND by = 'gm' AND source = ? AND lower(title) = lower(?)`, worldId, LIVE, NOTE_SOURCE + k.slice(0, i), k.slice(i + 1));
  try { run(db, 'DELETE FROM sessionlog_note_checks WHERE world_id = ? AND note_key = ?', worldId, lkey(k)); } catch { /* table not there */ }
  return removed;
}

export function dropWrapNote(db: DB, worldId: string, key: unknown): WrapNote[] {
  removeNote(db, worldId, key);
  return wrapNotes(db, worldId);
}

/** Change a note: its text, title, who it is for, or keep. The old one goes from every shelf it was on. */
export function editWrapNote(db: DB, worldId: string, key: unknown, b: { title?: unknown; text?: unknown; for?: unknown; keep?: unknown }): WrapNote[] {
  const old = wrapNotes(db, worldId).find((n) => lkey(n.key) === lkey(String(key ?? '')));
  if (!old) throw new HttpError(404, 'Note not found');
  const next = { title: b.title ?? old.title, text: b.text ?? old.text, for: b.for ?? old.for, keep: b.keep === undefined ? old.keep : b.keep === true };
  shelvesFor(db, worldId, next.for); // a wrong `for` fails before anything is removed
  removeNote(db, worldId, old.key);
  return addWrapNote(db, worldId, next);
}

/**
 * Check notes: the chat model reads the newest recap and says, per note, whether the session settled it (it no longer
 * applies), changed it (it needs an edit), or left it as it was. Nothing is removed; the GM decides. One model call.
 */
export async function checkWrapNotes(d: Deps, worldId: string): Promise<{ checked: number; flagged: number; recap: string | null; notes: WrapNote[] }> {
  const db = d.db;
  const notes = wrapNotes(db, worldId);
  if (!notes.length) return { checked: 0, flagged: 0, recap: null, notes };
  const row = tryOne<any>(db, 'SELECT * FROM session_closing WHERE world_id = ?', worldId);
  const dr = (row?.draft_id && tryOne<any>(db, 'SELECT * FROM sessionlog_drafts WHERE id = ?', row.draft_id))
    || tryOne<any>(db, 'SELECT * FROM sessionlog_drafts WHERE world_id = ? ORDER BY created_at DESC LIMIT 1', worldId);
  const recap = dr ? draftOut(db, dr) : null;
  if (!recap?.markdown.trim()) throw new HttpError(409, 'There is no recap to check the notes against yet');
  const list = notes.map((n, i) => `${i + 1}. [${n.forName}${n.keep ? ', world note' : ''}] ${n.title}: ${n.text}`).join('\n');
  const out = await chatJson<{ notes?: { n?: number; verdict?: string; reason?: string }[] }>(d, 'chat', [
    { role: 'system', content: 'You help a tabletop Game Master keep notes for the next sessions up to date. Given the recap of the latest session and the notes, decide for each note: "settled" if the recap shows it is done or no longer true (a debt paid, a quest finished, a person dead), "changed" if it still matters but the recap changed something in it (say what), or "ok" if the recap does not touch it. When unsure, say "ok". Answer with JSON only: {"notes": [{"n": note number, "verdict": "settled" | "changed" | "ok", "reason": one short sentence}]}' },
    { role: 'user', content: `RECAP (${recap.title}):\n${recap.markdown.slice(0, 12_000)}\n\nNOTES:\n${list}` },
  ], undefined, { noThink: true });
  if (!out) throw new HttpError(503, 'No chat model answered. Check the notes by hand, or try again when the model is up.');
  let flagged = 0;
  const at = now();
  for (const v of out.notes ?? []) {
    const n = notes[Number(v.n) - 1];
    const verdict = v.verdict === 'settled' || v.verdict === 'changed' ? v.verdict : 'ok';
    if (!n) continue;
    if (verdict !== 'ok') flagged++;
    run(db, `INSERT INTO sessionlog_note_checks (world_id, note_key, verdict, reason, at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (world_id, note_key) DO UPDATE SET verdict = excluded.verdict, reason = excluded.reason, at = excluded.at`, worldId, lkey(n.key), verdict, String(v.reason ?? '').slice(0, 300), at);
  }
  return { checked: notes.length, flagged, recap: recap.title, notes: wrapNotes(db, worldId) };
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
