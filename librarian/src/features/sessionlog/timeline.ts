// The day-by-day log of a session: where the party went and what people did,
// each line on the in-world date it happened. Built from the app's own records
// (world clock changes with their reasons, travel the GM accepted, NPC
// encounters, downtime work), kept on the draft for the GM to edit, and
// published with the session log. Only published lines reach the calendar.
import type { DB } from '../../core/db.ts';
import { all, one } from '../../core/db.ts';
import { HttpError, id, parseJson } from '../../core/util.ts';
import { names } from '../../routes/_shared.ts';
import { getClock } from '../clock/api.ts';

export const TIMELINE_KINDS = ['went', 'did', 'met', 'rest'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];
export interface TimelineItem {
  id: string;
  /** In-world minutes (the world clock) when it happened. */
  minutes: number;
  kind: TimelineKind;
  text: string;
  /** The person it is about; null for the whole party. */
  who: string | null;
}
export const MAX_ITEMS = 200;

const GOING = /\b(travel\w*|went|go(es|ing)? to|walk\w*|rode|ride|riding|sail\w*|arriv\w*|journey\w*|head(ed|ing)? (to|for|into|back)|reach\w*|march\w*|fl(ew|y|ying) to|ported|teleport\w*|back to|into the|to the)\b/i;
const REST = /^(short|long) rest\b/i;

/** The world clock's minute at a real time, from the clock log (undone changes left out). */
export function worldMinuteAt(db: DB, worldId: string, iso: string): number {
  const before = one<{ after_minutes: number }>(db, "SELECT after_minutes FROM clock_log WHERE world_id = ? AND at <= ? AND undone = 0 AND kind != 'undo' ORDER BY at DESC, rowid DESC LIMIT 1", worldId, iso);
  if (before) return before.after_minutes;
  const after = one<{ before_minutes: number }>(db, "SELECT before_minutes FROM clock_log WHERE world_id = ? AND at > ? AND undone = 0 AND kind != 'undo' ORDER BY at, rowid LIMIT 1", worldId, iso);
  return after ? after.before_minutes : getClock(db, worldId).minutes;
}

const tryAll = <T>(db: DB, sql: string, ...args: unknown[]): T[] => { try { return all<T>(db, sql, ...args); } catch { return []; } };

/** Lines for a session from the records made between `from` and `to` (real times). */
export function buildTimeline(db: DB, worldId: string, from: string, to: string): TimelineItem[] {
  const nm = names(db, worldId);
  const out: TimelineItem[] = [];
  const add = (minutes: number, kind: TimelineKind, text: string, who: string | null = null) => {
    const t = text.trim().replace(/\s+/g, ' ').slice(0, 300);
    if (t) out.push({ id: id('tl_'), minutes, kind, text: t, who });
  };
  // World clock changes with a reason: travel and activities the GM (or the assistant) logged as time passed.
  for (const c of tryAll<any>(db, "SELECT reason, before_minutes, after_minutes FROM clock_log WHERE world_id = ? AND kind IN ('advance', 'set') AND undone = 0 AND at >= ? AND at <= ? ORDER BY rowid", worldId, from, to)) {
    const reason = String(c.reason ?? '').trim();
    if (!reason || /^(next day|date set|session log)$/i.test(reason)) continue;
    add(Math.min(c.before_minutes, c.after_minutes), REST.test(reason) ? 'rest' : GOING.test(reason) ? 'went' : 'did', reason);
  }
  // NPCs met in the app (encounters).
  for (const e of tryAll<any>(db, "SELECT account_id, npc_name, source, created_at FROM encounters WHERE world_id = ? AND status != 'cancelled' AND created_at >= ? AND created_at <= ? ORDER BY created_at", worldId, from, to)) {
    add(worldMinuteAt(db, worldId, e.created_at), 'met', `${nm[e.account_id] ?? 'Someone'} met ${e.npc_name}${e.source === 'wander' ? ' while wandering' : ''}`, e.account_id);
  }
  // Downtime: what each person started or finished (on the world date it was logged).
  for (const l of tryAll<any>(db, "SELECT account_id, task_name, kind, world_minutes, at FROM downtime_log WHERE world_id = ? AND undone = 0 AND kind IN ('start', 'complete') AND at >= ? AND at <= ? ORDER BY at", worldId, from, to)) {
    if (!l.task_name) continue;
    add(l.world_minutes ?? worldMinuteAt(db, worldId, l.at), 'did', `${nm[l.account_id] ?? 'Someone'} ${l.kind === 'complete' ? 'finished' : 'started'} ${l.task_name}`, l.account_id);
  }
  return sortItems(out).slice(0, MAX_ITEMS);
}

export const sortItems = (xs: TimelineItem[]) => [...xs].sort((a, b) => a.minutes - b.minutes);
export const readTimeline = (raw: unknown): TimelineItem[] => { const v = parseJson<unknown>(typeof raw === 'string' ? raw : '[]', []); return Array.isArray(v) ? (v as TimelineItem[]) : []; };

/** Check a list the GM (or the assistant) sent: kinds, text, people in this world. */
export function cleanTimeline(db: DB, worldId: string, raw: unknown): TimelineItem[] {
  if (!Array.isArray(raw)) throw new HttpError(400, 'items must be a list');
  if (raw.length > MAX_ITEMS) throw new HttpError(400, `At most ${MAX_ITEMS} lines`);
  const members = new Set(all<{ account_id: string }>(db, 'SELECT account_id FROM members WHERE world_id = ?', worldId).map((m) => m.account_id));
  return sortItems(raw.map((x: any, i: number) => {
    const n = `items[${i}]`;
    if (!x || typeof x !== 'object') throw new HttpError(400, `${n} must be an object`);
    if (!Number.isInteger(x.minutes) || Math.abs(x.minutes) > 4e13) throw new HttpError(400, `${n}.minutes must be a whole number (world clock minutes)`);
    const kind = x.kind ?? 'did';
    if (!(TIMELINE_KINDS as readonly unknown[]).includes(kind)) throw new HttpError(400, `${n}.kind must be one of: ${TIMELINE_KINDS.join(', ')}`);
    const text = typeof x.text === 'string' ? x.text.trim().replace(/\s+/g, ' ') : '';
    if (!text || text.length > 300) throw new HttpError(400, `${n}.text must be 1 to 300 characters`);
    const who = x.who === undefined || x.who === null || x.who === '' ? null : String(x.who);
    if (who && !members.has(who)) throw new HttpError(400, `${n}.who is not in this world`);
    return { id: typeof x.id === 'string' && /^tl_[\w-]{1,40}$/.test(x.id) ? x.id : id('tl_'), minutes: x.minutes, kind, text, who };
  }));
}
