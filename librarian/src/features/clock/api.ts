// The world clock, as a typed module other features import (the broker, the
// session log...). It reads and writes the clock_* tables directly and
// announces changes on the hub. Routes live in index.ts and use only this.
import type { DB } from '../../core/db.ts';
import { one, all, run, tx } from '../../core/db.ts';
import type { EventHub } from '../../core/events.ts';
import { gmOnly, everyone } from '../../core/events.ts';
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import { clockHooks } from '../../core/hooks.ts';
import {
  BUILTIN_CALENDARS, MAX_MINUTES, MINUTES_PER_DAY, WAKE_HOUR, dateToMinutes, moonPhase, nextMainPhases, formatDate, formatDay, minutesToDate, nextDayAt, nextHour, normalizeCalendar, remapDate, yearLength,
  type CalendarDef, type DateInput, type DateParts,
} from './calendar.ts';

export { formatDate, formatDay, minutesToDate, dateToMinutes, normalizeCalendar, BUILTIN_CALENDARS };
export type { CalendarDef, DateInput, DateParts };

export type Preset = 'short-rest' | 'long-rest' | 'next-day';
export type LongRestMode = '8h' | 'morning';
/** How long rests take: standard 5e, or gritty realism (a short rest 8 hours, a long rest 7 days; house rule gritty-rests). */
export type RestLength = 'standard' | 'gritty';
export type Role = 'gm' | 'player' | 'guest';
export const EVENT_KINDS = ['holiday', 'deadline', 'travel', 'rest', 'session', 'quest', 'reminder', 'custom'] as const;
/**
 * Who may see an event: 'gm' every GM, 'party' everyone in the world, 'private' its maker plus the people in
 * sharedWith (account ids, and 'gm' for every GM). Players make 'private' or 'party' events only.
 */
export const VISIBILITIES = ['gm', 'party', 'private'] as const;
export type Visibility = (typeof VISIBILITIES)[number];
/** The person asking: role alone (a server-side caller) never sees anyone's private events. */
export interface Who { role: Role; accountId: string | null }
const whoOf = (v: Role | Who): Who => (typeof v === 'string' ? { role: v, accountId: null } : v);
export const UPCOMING_CHOICES = [3, 7, 30] as const;
const MAX_ADVANCE = 365 * 1000 * MINUTES_PER_DAY;

export interface ClockNow {
  minutes: number;
  date: DateParts;
  /** e.g. "3 Frostmoot 1492 AR · evening" */
  label: string;
}
export interface LogEntry {
  id: string; at: string; accountId: string | null; accountName: string | null;
  kind: 'advance' | 'set' | 'calendar' | 'undo'; reason: string;
  beforeMinutes: number; afterMinutes: number; beforeLabel: string; afterLabel: string;
  undone: boolean; undoes: string | null; undoable: boolean;
}
export interface WorldEvent {
  id: string; title: string; description: string; start: number; end: number | null;
  visibility: Visibility; repeat: 'yearly' | null; kind: string; startLabel: string; endLabel: string | null;
  startDate: DateParts; endDate: DateParts | null;
  createdBy: string | null;
  createdByName: string | null;
  /** For 'private' events: the account ids it is shared with, and 'gm' when every GM may see it. */
  sharedWith: string[];
  /** Lower-case labels for finding events, e.g. "harbour", "cult". */
  tags: string[];
  /** Set when a viewer is known: is it theirs, and may they change or remove it? */
  mine?: boolean; canEdit?: boolean; canDelete?: boolean;
}
export interface Occurrence extends WorldEvent { occursAt: number; occursEnd: number | null; occursLabel: string; daysAway: number }

function ensure(db: DB, worldId: string) {
  let row = one<any>(db, 'SELECT * FROM clock_worlds WHERE world_id = ?', worldId);
  if (!row) {
    if (!one(db, 'SELECT 1 FROM worlds WHERE id = ?', worldId)) throw new HttpError(404, 'World not found');
    const def = BUILTIN_CALENDARS.harptos;
    run(db, 'INSERT OR IGNORE INTO clock_worlds (world_id, calendar, calendar_source, minutes, updated_at) VALUES (?, ?, ?, ?, ?)',
      worldId, JSON.stringify(def), 'builtin:harptos', 8 * 60, now());
    row = one<any>(db, 'SELECT * FROM clock_worlds WHERE world_id = ?', worldId);
  }
  return row;
}

export function getCalendar(db: DB, worldId: string): { definition: CalendarDef; source: string } {
  const row = ensure(db, worldId);
  return { definition: parseJson<CalendarDef>(row.calendar, BUILTIN_CALENDARS.harptos), source: row.calendar_source };
}

function nowFrom(def: CalendarDef, minutes: number): ClockNow {
  return { minutes, date: minutesToDate(def, minutes), label: formatDate(def, minutes) };
}

export function getClock(db: DB, worldId: string): ClockNow {
  const row = ensure(db, worldId);
  return nowFrom(parseJson<CalendarDef>(row.calendar, BUILTIN_CALENDARS.harptos), row.minutes);
}

/** Everyone in the world may see the date, so this is sent to all. */
function announce(hub: EventHub | null, worldId: string, clock: ClockNow) {
  hub?.emit(worldId, 'clock', clock, everyone);
}

function entryOut(db: DB, r: any, liveLater: boolean): LogEntry {
  return {
    id: r.id, at: r.at, accountId: r.account_id, accountName: r.account_name ?? null, kind: r.kind, reason: r.reason,
    beforeMinutes: r.before_minutes, afterMinutes: r.after_minutes, beforeLabel: r.before_label, afterLabel: r.after_label,
    undone: !!r.undone, undoes: r.undoes, undoable: !r.undone && r.kind !== 'undo' && !liveLater,
  };
}

function writeLog(db: DB, worldId: string, by: string | null, kind: string, reason: string, before: number, after: number, beforeLabel: string, afterLabel: string, extra: { calendarBefore?: string | null; eventShift?: number; undoes?: string } = {}): string {
  const lid = id('clk_');
  run(db, 'INSERT INTO clock_log (id, world_id, at, account_id, kind, reason, before_minutes, after_minutes, before_label, after_label, calendar_before, event_shift, undoes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    lid, worldId, now(), by, kind, reason.slice(0, 500), before, after, beforeLabel, afterLabel, extra.calendarBefore ?? null, extra.eventShift ?? 0, extra.undoes ?? null);
  return lid;
}

export function getLogEntry(db: DB, worldId: string, logId: string): LogEntry {
  const r = one<any>(db, 'SELECT l.*, a.display_name AS account_name FROM clock_log l LEFT JOIN accounts a ON a.id = l.account_id WHERE l.id = ? AND l.world_id = ?', logId, worldId);
  if (!r) throw new HttpError(404, 'Log entry not found');
  return entryOut(db, r, hasLiveLater(db, worldId, r));
}

function hasLiveLater(db: DB, worldId: string, r: any): boolean {
  return !!one(db, "SELECT 1 FROM clock_log WHERE world_id = ? AND rowid > (SELECT rowid FROM clock_log WHERE id = ?) AND undone = 0 AND kind != 'undo'", worldId, r.id);
}

export function listLog(db: DB, worldId: string, limit = 100): LogEntry[] {
  const rows = all<any>(db, 'SELECT l.*, a.display_name AS account_name FROM clock_log l LEFT JOIN accounts a ON a.id = l.account_id WHERE l.world_id = ? ORDER BY l.rowid DESC LIMIT ?', worldId, Math.min(Math.max(limit, 1), 500));
  // Newest first: an entry is undoable only when nothing live came after it.
  let live = false;
  return rows.map((r) => {
    const e = entryOut(db, r, live);
    if (!r.undone && r.kind !== 'undo') live = true;
    return e;
  });
}

function move(db: DB, hub: EventHub | null, worldId: string, to: number, kind: 'advance' | 'set', reason: string, by: string | null): LogEntry {
  const row = ensure(db, worldId);
  const def = parseJson<CalendarDef>(row.calendar, BUILTIN_CALENDARS.harptos);
  const lid = tx(db, () => {
    run(db, 'UPDATE clock_worlds SET minutes = ?, updated_at = ? WHERE world_id = ?', to, now(), worldId);
    return writeLog(db, worldId, by, kind, reason, row.minutes, to, formatDate(def, row.minutes), formatDate(def, to));
  });
  announce(hub, worldId, nowFrom(def, to));
  clockHooks(db, worldId, row.minutes, to);
  return getLogEntry(db, worldId, lid);
}

/** Move the clock forward by a number of minutes. */
export function advance(db: DB, hub: EventHub | null, worldId: string, minutes: number, reason: string, byAccountId: string | null): LogEntry {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_ADVANCE) throw new HttpError(400, 'minutes must be a whole number above zero');
  const cur = ensure(db, worldId).minutes as number;
  return move(db, hub, worldId, cur + minutes, 'advance', reason, byAccountId);
}

/** Jump to a date (forward or back). Hour and minute default to the current time of day. */
export function setDate(db: DB, hub: EventHub | null, worldId: string, date: DateInput, reason: string, byAccountId: string | null): LogEntry {
  const row = ensure(db, worldId);
  const def = parseJson<CalendarDef>(row.calendar, BUILTIN_CALENDARS.harptos);
  const cur = minutesToDate(def, row.minutes);
  let to: number;
  try {
    to = dateToMinutes(def, { ...date, hour: date.hour ?? cur.hour, minute: date.minute ?? (date.hour === undefined ? cur.minute : 0) });
  } catch (e: any) {
    throw new HttpError(400, e.message);
  }
  return move(db, hub, worldId, to, 'set', reason, byAccountId);
}

/** How many minutes a rest or "next day" moves the clock from where it is now. */
export function presetMinutes(preset: Preset, minutes: number, longRestMode: LongRestMode = 'morning', restLength: RestLength = 'standard'): number {
  switch (preset) {
    case 'short-rest': return restLength === 'gritty' ? 8 * 60 : 60;
    case 'long-rest':
      // Gritty: seven days, waking on the morning of the seventh (or exactly 7 × 24 hours with 8-hour rests).
      if (restLength === 'gritty') return longRestMode === '8h' ? 7 * 24 * 60 : nextHour(minutes + 6 * 24 * 60, WAKE_HOUR) - minutes;
      return longRestMode === '8h' ? 8 * 60 : nextHour(minutes, WAKE_HOUR) - minutes;
    case 'next-day': return nextDayAt(minutes, WAKE_HOUR) - minutes;
  }
}
export const PRESET_REASON: Record<Preset, string> = { 'short-rest': 'Short rest', 'long-rest': 'Long rest', 'next-day': 'Next day' };

export function advancePreset(db: DB, hub: EventHub | null, worldId: string, preset: Preset, longRestMode: LongRestMode, reason: string, by: string | null, restLength: RestLength = 'standard'): LogEntry {
  const cur = ensure(db, worldId).minutes as number;
  const entry = advance(db, hub, worldId, presetMinutes(preset, cur, longRestMode, restLength), reason || PRESET_REASON[preset], by);
  // Server-side listeners only (no viewer gets it): features that refill things on a rest, such as mana (features/spells).
  if (preset !== 'next-day') hub?.emit(worldId, 'rest', { kind: preset === 'long-rest' ? 'long' : 'short' }, () => false);
  // Next day: house rules may count it (a trigger or timer on nextDay, features/mods).
  else hub?.emit(worldId, 'next-day', {}, () => false);
  return entry;
}

/** The game-clock minute at which a wait that starts now is over (for the broker). */
export function addMinutesForWait(db: DB, worldId: string, amount: number, unit: 'minutes' | 'hours' | 'days' = 'minutes'): number {
  const mult = unit === 'days' ? MINUTES_PER_DAY : unit === 'hours' ? 60 : 1;
  return (ensure(db, worldId).minutes as number) + Math.max(0, Math.round(amount * mult));
}

/** Replace the calendar. The current date is kept (clamped to fit) and events move with it. */
export function setCalendar(db: DB, hub: EventHub | null, worldId: string, def: CalendarDef, source: string, reason: string, by: string | null, newDate?: DateInput | null): { clock: ClockNow; entry: LogEntry } {
  const row = ensure(db, worldId);
  const old = parseJson<CalendarDef>(row.calendar, BUILTIN_CALENDARS.harptos);
  let to: number;
  try {
    to = newDate
      ? dateToMinutes(def, { hour: minutesToDate(old, row.minutes).hour, minute: minutesToDate(old, row.minutes).minute, ...newDate })
      : remapDate(old, def, row.minutes);
  } catch (e: any) {
    throw new HttpError(400, e.message);
  }
  const shift = to - row.minutes;
  const lid = tx(db, () => {
    run(db, 'UPDATE clock_worlds SET calendar = ?, calendar_source = ?, minutes = ?, updated_at = ? WHERE world_id = ?', JSON.stringify(def), source, to, now(), worldId);
    if (shift) run(db, 'UPDATE clock_events SET start_minutes = start_minutes + ?, end_minutes = CASE WHEN end_minutes IS NULL THEN NULL ELSE end_minutes + ? END WHERE world_id = ?', shift, shift, worldId);
    return writeLog(db, worldId, by, 'calendar', reason || `Calendar: ${def.name}`, row.minutes, to, formatDate(old, row.minutes), formatDate(def, to), { calendarBefore: row.calendar, eventShift: shift });
  });
  const clock = nowFrom(def, to);
  announce(hub, worldId, clock);
  clockHooks(db, worldId, row.minutes, to);
  hub?.emit(worldId, 'world-event', { action: 'reload' }, everyone);
  return { clock, entry: getLogEntry(db, worldId, lid) };
}

/** Undo the newest live change. Older ones must wait until the later ones are undone. */
export function undo(db: DB, hub: EventHub | null, worldId: string, logId: string, byAccountId: string | null): LogEntry {
  const r = one<any>(db, 'SELECT * FROM clock_log WHERE id = ? AND world_id = ?', logId, worldId);
  if (!r) throw new HttpError(404, 'Log entry not found');
  if (r.kind === 'undo') throw new HttpError(400, 'An undo cannot be undone; set the date instead');
  if (r.undone) throw new HttpError(409, 'Already undone');
  if (hasLiveLater(db, worldId, r)) throw new HttpError(409, 'Undo the later changes first');
  const row = ensure(db, worldId);
  const cur = parseJson<CalendarDef>(row.calendar, BUILTIN_CALENDARS.harptos);
  const back = r.calendar_before ? parseJson<CalendarDef>(r.calendar_before, cur) : cur;
  const lid = tx(db, () => {
    if (r.calendar_before) {
      run(db, "UPDATE clock_worlds SET calendar = ?, calendar_source = 'custom' WHERE world_id = ?", r.calendar_before, worldId);
      if (r.event_shift) run(db, 'UPDATE clock_events SET start_minutes = start_minutes - ?, end_minutes = CASE WHEN end_minutes IS NULL THEN NULL ELSE end_minutes - ? END WHERE world_id = ?', r.event_shift, r.event_shift, worldId);
    }
    run(db, 'UPDATE clock_worlds SET minutes = ?, updated_at = ? WHERE world_id = ?', r.before_minutes, now(), worldId);
    run(db, 'UPDATE clock_log SET undone = 1 WHERE id = ?', r.id);
    return writeLog(db, worldId, byAccountId, 'undo', `Undid: ${r.reason || r.kind}`, row.minutes, r.before_minutes, formatDate(cur, row.minutes), formatDate(back, r.before_minutes), { undoes: r.id });
  });
  announce(hub, worldId, nowFrom(back, r.before_minutes));
  clockHooks(db, worldId, row.minutes, r.before_minutes);
  if (r.calendar_before) hub?.emit(worldId, 'world-event', { action: 'reload' }, everyone);
  return getLogEntry(db, worldId, lid);
}

// ---- Events ----

const tagsOf = (r: any): string[] => { const v = parseJson<unknown>(r.tags ?? '[]', []); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; };
const shares = (r: any): string[] => { const v = parseJson<unknown>(r.shared_with ?? '[]', []); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; };

function creatorRole(db: DB, worldId: string, r: any): Role | null {
  if (!r.created_by) return null;
  return (one<{ role: Role }>(db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', worldId, r.created_by)?.role) ?? null;
}

/** What a viewer may see of an event. */
export function canSeeEvent(who: Role | Who, r: { visibility: string; created_by: string | null; shared_with?: string | null }): boolean {
  const w = whoOf(who);
  if (r.visibility === 'party') return true;
  if (r.visibility === 'gm') return w.role === 'gm';
  if (r.visibility !== 'private' || !w.accountId) return false;
  if (r.created_by === w.accountId) return true;
  const s = shares(r);
  return s.includes(w.accountId) || (w.role === 'gm' && s.includes('gm'));
}

/**
 * Changing an event: its maker always may. A GM may change any event no player made (other GMs', the session log's)
 * and may remove any event they can see, a player's included; a player never touches anyone else's.
 */
function rights(db: DB, worldId: string, who: Who, r: any): { canEdit: boolean; canDelete: boolean } {
  if (!canSeeEvent(who, r)) return { canEdit: false, canDelete: false };
  if (who.accountId && r.created_by === who.accountId) return { canEdit: true, canDelete: true };
  if (who.role !== 'gm') return { canEdit: false, canDelete: false };
  const maker = creatorRole(db, worldId, r);
  return { canEdit: maker !== 'player' && maker !== 'guest', canDelete: true };
}

function eventOut(db: DB, worldId: string, def: CalendarDef, r: any, who?: Who): WorldEvent {
  const name = r.created_by ? one<{ display_name: string }>(db, 'SELECT display_name FROM accounts WHERE id = ?', r.created_by)?.display_name ?? null : null;
  const out: WorldEvent = {
    id: r.id, title: r.title, description: r.description, start: r.start_minutes, end: r.end_minutes, visibility: r.visibility,
    repeat: r.repeat_rule ?? null, kind: r.kind, startLabel: formatDate(def, r.start_minutes), endLabel: r.end_minutes === null ? null : formatDate(def, r.end_minutes),
    startDate: minutesToDate(def, r.start_minutes), endDate: r.end_minutes === null ? null : minutesToDate(def, r.end_minutes), createdBy: r.created_by,
    createdByName: name, sharedWith: r.visibility === 'private' ? shares(r) : [], tags: tagsOf(r),
  };
  if (who) Object.assign(out, { mine: !!who.accountId && r.created_by === who.accountId }, rights(db, worldId, who, r));
  return out;
}

export function getEvent(db: DB, worldId: string, eventId: string, viewer: Role | Who): WorldEvent {
  const who = whoOf(viewer);
  const r = one<any>(db, 'SELECT * FROM clock_events WHERE id = ? AND world_id = ?', eventId, worldId);
  // An event someone may not see answers "not found", the same as one that does not exist.
  if (!r || !canSeeEvent(who, r)) throw new HttpError(404, 'Event not found');
  return eventOut(db, worldId, getCalendar(db, worldId).definition, r, who.accountId ? who : undefined);
}

export interface EventInput {
  title?: unknown; description?: unknown; start?: unknown; end?: unknown; visibility?: unknown; repeat?: unknown; kind?: unknown;
  /** For 'private' events: account ids in this world, and 'gm' for every GM. */
  sharedWith?: unknown;
  /** Labels to find it by (up to 12, each up to 40 characters). */
  tags?: unknown;
  /** Alternative to end: minutes after start. */
  durationMinutes?: unknown;
}

function when(def: CalendarDef, v: unknown, field: string): number {
  if (typeof v === 'number' && Number.isInteger(v)) {
    if (Math.abs(v) > MAX_MINUTES) throw new HttpError(400, `${field} is too far from year 0 of the calendar`);
    return v;
  }
  if (v && typeof v === 'object') {
    try { return dateToMinutes(def, v as DateInput); } catch (e: any) { throw new HttpError(400, `${field}: ${e.message}`); }
  }
  throw new HttpError(400, `${field} must be minutes or a date like {year, month, day, hour, minute}`);
}
export const parseWhen = when;

function cleanEvent(db: DB, worldId: string, def: CalendarDef, body: EventInput, cur: any | null, who: Who | null) {
  const out: Record<string, any> = {};
  const has = (k: keyof EventInput) => body[k] !== undefined;
  if (has('title') || !cur) {
    const t = typeof body.title === 'string' ? body.title.trim() : '';
    if (!t) throw new HttpError(400, 'title is required');
    if (t.length > 200) throw new HttpError(400, 'title is longer than 200 characters');
    out.title = t;
  }
  if (has('description')) {
    if (typeof body.description !== 'string' || body.description.length > 5000) throw new HttpError(400, 'description must be text up to 5000 characters');
    out.description = body.description;
  }
  if (has('start') || !cur) out.start_minutes = when(def, body.start, 'start');
  const start = out.start_minutes ?? cur.start_minutes;
  if (has('end')) out.end_minutes = body.end === null ? null : when(def, body.end, 'end');
  else if (has('durationMinutes')) {
    const n = body.durationMinutes;
    if (n === null) out.end_minutes = null;
    else if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > MAX_ADVANCE) throw new HttpError(400, 'durationMinutes must be a whole number');
    else out.end_minutes = start + (n as number);
  }
  const end = 'end_minutes' in out ? out.end_minutes : cur?.end_minutes ?? null;
  if (end !== null && end < start) throw new HttpError(400, 'An event cannot end before it starts');
  const player = !!who && who.role !== 'gm';
  if (has('visibility') || !cur) {
    const v = body.visibility ?? (player ? 'private' : 'gm');
    if (!(VISIBILITIES as readonly unknown[]).includes(v)) throw new HttpError(400, "visibility must be 'gm', 'party' or 'private'");
    if (player && v === 'gm') throw new HttpError(400, "Players make 'private' events (shared with whoever they pick) or 'party' events; only a GM makes GM-only events");
    out.visibility = v;
  }
  const vis = out.visibility ?? cur?.visibility;
  if (has('sharedWith') || 'visibility' in out) {
    const raw = body.sharedWith === undefined || body.sharedWith === null ? (cur && vis === 'private' ? shares(cur) : []) : body.sharedWith;
    if (!Array.isArray(raw) || raw.length > 50 || !raw.every((x) => typeof x === 'string')) throw new HttpError(400, "sharedWith must be a list of account ids (and 'gm')");
    const list = [...new Set(raw as string[])];
    if (vis !== 'private' && list.length) throw new HttpError(400, "sharedWith is only for 'private' events");
    const members = new Set(all<{ account_id: string }>(db, 'SELECT account_id FROM members WHERE world_id = ?', worldId).map((m) => m.account_id));
    for (const x of list) if (x !== 'gm' && !members.has(x)) throw new HttpError(400, `sharedWith: ${x} is not in this world`);
    out.shared_with = JSON.stringify(list);
  }
  if (has('tags')) {
    const raw = body.tags === null ? [] : typeof body.tags === 'string' ? body.tags.split(',') : body.tags;
    if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) throw new HttpError(400, 'tags must be a list of words');
    const list = [...new Set((raw as string[]).map((t) => t.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, ' ')).filter(Boolean))];
    if (list.length > 12) throw new HttpError(400, 'Up to 12 tags');
    if (list.some((t) => t.length > 40)) throw new HttpError(400, 'A tag is at most 40 characters');
    out.tags = JSON.stringify(list);
  }
  if (has('repeat')) {
    if (body.repeat !== null && body.repeat !== 'yearly' && body.repeat !== 'none') throw new HttpError(400, "repeat must be 'yearly' or empty");
    out.repeat_rule = body.repeat === 'yearly' ? 'yearly' : null;
  }
  if (has('kind') || !cur) {
    const k = body.kind ?? 'custom';
    if (!(EVENT_KINDS as readonly unknown[]).includes(k)) throw new HttpError(400, `kind must be one of: ${EVENT_KINDS.join(', ')}`);
    out.kind = k;
  }
  return out;
}

/** Tell people about an event change: each viewer hears only about events they may see, and loses one they no longer may. */
function announceEvent(db: DB, hub: EventHub | null, worldId: string, def: CalendarDef, after: any | null, before: any | null, created = false) {
  if (!hub) return;
  hub.emitPer(worldId, 'world-event', (v) => {
    const who: Who = { role: v.role as Role, accountId: v.accountId };
    const is = !!after && canSeeEvent(who, after), was = !!before && canSeeEvent(who, before);
    if (is) return { action: was && !created ? 'updated' : 'created', event: eventOut(db, worldId, def, after, who) };
    if (was) return { action: 'deleted', event: { id: before.id } };
    return null;
  });
}

/** Put an event on the calendar. With `who` (a person through the API) the visibility rules for their role apply. */
export function addEvent(db: DB, hub: EventHub | null, worldId: string, body: EventInput, by: string | null, who: Who | null = null): WorldEvent {
  const def = getCalendar(db, worldId).definition;
  const e = cleanEvent(db, worldId, def, body, null, who);
  const eid = id('evt_');
  run(db, 'INSERT INTO clock_events (id, world_id, title, description, start_minutes, end_minutes, visibility, repeat_rule, kind, created_by, created_at, shared_with, tags) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    eid, worldId, e.title, e.description ?? '', e.start_minutes, e.end_minutes ?? null, e.visibility, e.repeat_rule ?? null, e.kind, by, now(), e.shared_with ?? '[]', e.tags ?? '[]');
  const row = one<any>(db, 'SELECT * FROM clock_events WHERE id = ?', eid);
  announceEvent(db, hub, worldId, def, row, null, true);
  return eventOut(db, worldId, def, row, who ?? undefined);
}

function rowFor(db: DB, worldId: string, eventId: string, who: Who | null, need: 'canEdit' | 'canDelete') {
  const cur = one<any>(db, 'SELECT * FROM clock_events WHERE id = ? AND world_id = ?', eventId, worldId);
  if (!cur || (who && !canSeeEvent(who, cur))) throw new HttpError(404, 'Event not found');
  if (who && !rights(db, worldId, who, cur)[need]) throw new HttpError(403, need === 'canEdit' ? 'Only the person who made this event can change it' : 'Only the person who made this event or a GM can remove it');
  return cur;
}

export function updateEvent(db: DB, hub: EventHub | null, worldId: string, eventId: string, body: EventInput, who: Who | null = null): WorldEvent {
  const def = getCalendar(db, worldId).definition;
  const cur = rowFor(db, worldId, eventId, who, 'canEdit');
  const e = cleanEvent(db, worldId, def, body, cur, who);
  const sets = Object.keys(e);
  if (sets.length) run(db, `UPDATE clock_events SET ${sets.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...sets.map((k) => e[k]), eventId);
  const after = one<any>(db, 'SELECT * FROM clock_events WHERE id = ?', eventId);
  announceEvent(db, hub, worldId, def, after, cur);
  return eventOut(db, worldId, def, after, who ?? undefined);
}

export function deleteEvent(db: DB, hub: EventHub | null, worldId: string, eventId: string, who: Who | null = null) {
  const def = getCalendar(db, worldId).definition;
  const cur = rowFor(db, worldId, eventId, who, 'canDelete');
  run(db, 'DELETE FROM clock_events WHERE id = ?', eventId);
  announceEvent(db, hub, worldId, def, null, cur);
}

/**
 * Events (with repeats unrolled) that overlap [from, to], in time order.
 * Only the events this role may see are even read from the table.
 */
export function listEvents(db: DB, worldId: string, viewer: Role | Who, from: number, to: number, limit = 500): Occurrence[] {
  const who = whoOf(viewer);
  const def = getCalendar(db, worldId).definition;
  const nowMin = ensure(db, worldId).minutes as number;
  const seen = who.role === 'gm' ? "visibility IN ('gm', 'party')" : "visibility = 'party'";
  const rows = (who.accountId
    ? all<any>(db, `SELECT * FROM clock_events WHERE world_id = ? AND (${seen} OR (visibility = 'private' AND (created_by = ? OR EXISTS (SELECT 1 FROM json_each(shared_with) WHERE value IN (?, ?)))))`, worldId, who.accountId, who.accountId, who.role === 'gm' ? 'gm' : who.accountId)
    : all<any>(db, `SELECT * FROM clock_events WHERE world_id = ? AND ${seen}`, worldId)
  ).filter((r) => canSeeEvent(who, r));
  const yl = yearLength(def) * MINUTES_PER_DAY;
  const out: Occurrence[] = [];
  const today = Math.floor(nowMin / MINUTES_PER_DAY);
  for (const r of rows) {
    const base = eventOut(db, worldId, def, r, who.accountId ? who : undefined);
    const dur = r.end_minutes === null ? 0 : r.end_minutes - r.start_minutes;
    const push = (s: number) => out.push({ ...base, occursAt: s, occursEnd: r.end_minutes === null ? null : s + dur, occursLabel: formatDate(def, s), daysAway: Math.floor(s / MINUTES_PER_DAY) - today });
    if (r.repeat_rule === 'yearly') {
      const k0 = Math.max(0, Math.ceil((from - dur - r.start_minutes) / yl));
      const k1 = Math.floor((to - r.start_minutes) / yl);
      for (let k = k0; k <= k1 && k - k0 < 200; k++) push(r.start_minutes + k * yl);
    } else if (r.start_minutes <= to && (r.end_minutes ?? r.start_minutes) >= from) push(r.start_minutes);
  }
  return out.sort((a, b) => a.occursAt - b.occursAt || a.title.localeCompare(b.title)).slice(0, limit);
}

// ---- Month view (the calendar page) and moons ----

export interface MonthDay {
  day: number; weekday: string | null; season: string | null; today: boolean; past: boolean;
  /** Each moon at midday. */
  moons: { name: string; phase: string; fraction: number }[];
}
export interface MonthView {
  calendarName: string; year: number; yearLabel: string; month: number; monthName: string; intercalary: boolean;
  /** Minutes at 00:00 on day 1, so a page can place events by day. */
  startMinutes: number;
  weekdays: string[];
  /** Weekday column (0-based) of day 1; null for festival days outside the week. */
  firstWeekday: number | null;
  days: MonthDay[]; events: Occurrence[];
  /** What happened, from published session logs, on these days. */
  log: LogLine[];
  prev: { year: number; month: number }; next: { year: number; month: number };
  today: { year: number; month: number; day: number };
}

/** One month of the world calendar: every day with its weekday and moons, and the events this viewer may see. */
export function monthView(db: DB, worldId: string, viewer: Role | Who, year: number, month: number): MonthView {
  const def = getCalendar(db, worldId).definition;
  const nowMin = ensure(db, worldId).minutes as number;
  let start: number;
  try { start = dateToMinutes(def, { year, month, day: 1 }); } catch (e: any) { throw new HttpError(400, e.message); }
  const m = def.months[month - 1];
  const todayNo = Math.floor(nowMin / MINUTES_PER_DAY);
  const days: MonthDay[] = [];
  for (let i = 0; i < m.days; i++) {
    const at = start + i * MINUTES_PER_DAY;
    const p = minutesToDate(def, at);
    const dayNo = Math.floor(at / MINUTES_PER_DAY);
    days.push({ day: i + 1, weekday: p.weekday, season: p.season, today: dayNo === todayNo, past: dayNo < todayNo, moons: (def.moons ?? []).map((mo) => moonPhase(mo, at + 12 * 60)) });
  }
  const end = start + m.days * MINUTES_PER_DAY - 1;
  const len = def.months.length;
  const prev = month > 1 ? { year, month: month - 1 } : { year: year - 1, month: len };
  const next = month < len ? { year, month: month + 1 } : { year: year + 1, month: 1 };
  const first = days[0].weekday;
  const t = minutesToDate(def, nowMin);
  return {
    calendarName: def.name, year, yearLabel: def.yearSuffix ? `${year} ${def.yearSuffix}` : String(year), month, monthName: m.name, intercalary: !!m.intercalary, startMinutes: start,
    weekdays: def.weekdays, firstWeekday: first === null ? null : def.weekdays.indexOf(first), days,
    events: listEvents(db, worldId, viewer, start, end), log: sessionLogLines(db, worldId, start, end), prev, next, today: { year: t.year, month: t.month, day: t.day },
  };
}

// ---- What happened (published session logs) ----

export interface LogLine {
  id: string; minutes: number; label: string; kind: string; text: string; who: string | null; whoName: string | null;
  entryId: string; session: number; sessionTitle: string;
}

/**
 * The day-by-day lines of published session logs between two world minutes. Only published entries count: the GM
 * approves a session log before any of it reaches the calendar. Published entries are for everyone in the world.
 */
export function sessionLogLines(db: DB, worldId: string, from: number, to: number): LogLine[] {
  let rows: any[] = [];
  try {
    rows = all<any>(db, 'SELECT id, number, title, timeline FROM sessionlog_entries WHERE world_id = ? AND unpublished_at IS NULL AND world_to_minutes >= ? - 525600 AND world_from_minutes <= ? + 525600', worldId, from, to);
  } catch { return []; /* no session log table */ }
  const def = getCalendar(db, worldId).definition;
  const nm = new Map(all<any>(db, 'SELECT a.id, COALESCE(m.character_name, a.display_name) AS n FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ?', worldId).map((r) => [r.id as string, r.n as string]));
  const out: LogLine[] = [];
  for (const r of rows) {
    for (const x of parseJson<any[]>(r.timeline ?? '[]', [])) {
      if (!x || !Number.isInteger(x.minutes) || x.minutes < from || x.minutes > to) continue;
      out.push({ id: String(x.id), minutes: x.minutes, label: formatDate(def, x.minutes), kind: String(x.kind), text: String(x.text), who: x.who ?? null, whoName: x.who ? nm.get(x.who) ?? null : null, entryId: r.id, session: r.number, sessionTitle: r.title });
    }
  }
  return out.sort((a, b) => a.minutes - b.minutes);
}

// ---- Any run of days (year, week and day views) ----

export interface RangeDay extends MonthDay { year: number; month: number; monthName: string; start: number; intercalary: boolean; weekdayIndex: number | null }
export const MAX_RANGE_DAYS = 800;

/** `count` days from the day holding `from` (world minutes): each day with its moons, and the events and log lines in them. */
export function daysView(db: DB, worldId: string, viewer: Role | Who, from: number, count: number) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_RANGE_DAYS) throw new HttpError(400, `days must be a whole number from 1 to ${MAX_RANGE_DAYS}`);
  if (!Number.isInteger(from) || Math.abs(from) > MAX_MINUTES) throw new HttpError(400, 'from is out of range');
  const def = getCalendar(db, worldId).definition;
  const nowMin = ensure(db, worldId).minutes as number;
  const todayNo = Math.floor(nowMin / MINUTES_PER_DAY);
  const first = Math.floor(from / MINUTES_PER_DAY) * MINUTES_PER_DAY;
  const days: RangeDay[] = [];
  for (let i = 0; i < count; i++) {
    const at = first + i * MINUTES_PER_DAY;
    const p = minutesToDate(def, at);
    const dayNo = at / MINUTES_PER_DAY;
    days.push({
      day: p.day, month: p.month, year: p.year, monthName: p.monthName, start: at, intercalary: p.intercalary, weekday: p.weekday,
      weekdayIndex: p.weekday === null ? null : def.weekdays.indexOf(p.weekday), season: p.season, today: dayNo === todayNo, past: dayNo < todayNo,
      moons: (def.moons ?? []).map((mo) => moonPhase(mo, at + 12 * 60)),
    });
  }
  const end = first + count * MINUTES_PER_DAY - 1;
  return {
    calendarName: def.name, weekdays: def.weekdays, months: def.months.map((m) => ({ name: m.name, days: m.days, intercalary: !!m.intercalary })), yearSuffix: def.yearSuffix ?? null,
    from: first, to: end, days, events: listEvents(db, worldId, viewer, first, end, 2000), log: sessionLogLines(db, worldId, first, end), now: nowMin,
  };
}

/** World minutes at 00:00 of day 1 of a year. */
export function yearStart(db: DB, worldId: string, year: number): number {
  try { return dateToMinutes(getCalendar(db, worldId).definition, { year, month: 1, day: 1 }); } catch (e: any) { throw new HttpError(400, e.message); }
}

// ---- Search ----

/**
 * Events this viewer may see whose title, details or tags match `q` (all words), or that carry `tag`, and published
 * session log lines that match. Repeating events are listed once, at their first date.
 */
export function searchCalendar(db: DB, worldId: string, viewer: Role | Who, opts: { q?: string; tag?: string; kind?: string; limit?: number }) {
  const who = whoOf(viewer);
  const words = String(opts.q ?? '').toLowerCase().split(/\s+/).map((w) => w.replace(/^#/, '')).filter(Boolean).slice(0, 8);
  const tag = String(opts.tag ?? '').trim().toLowerCase().replace(/^#/, '');
  if (!words.length && !tag && !opts.kind) throw new HttpError(400, 'Give q (words), tag or kind');
  if (opts.kind && !(EVENT_KINDS as readonly unknown[]).includes(opts.kind)) throw new HttpError(400, `kind must be one of: ${EVENT_KINDS.join(', ')}`);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const def = getCalendar(db, worldId).definition;
  const today = Math.floor((ensure(db, worldId).minutes as number) / MINUTES_PER_DAY);
  const rows = all<any>(db, 'SELECT * FROM clock_events WHERE world_id = ? ORDER BY start_minutes', worldId).filter((r) => canSeeEvent(who, r));
  const hay = (r: any) => `${r.title} ${r.description} ${tagsOf(r).join(' ')}`.toLowerCase();
  const events = rows.filter((r) => (!tag || tagsOf(r).includes(tag)) && (!opts.kind || r.kind === opts.kind) && words.every((w) => hay(r).includes(w)))
    .slice(0, limit).map((r) => ({ ...eventOut(db, worldId, def, r, who.accountId ? who : undefined), daysAway: Math.floor(r.start_minutes / MINUTES_PER_DAY) - today }));
  const log = words.length && !tag && !opts.kind
    ? sessionLogLines(db, worldId, -MAX_MINUTES, MAX_MINUTES).filter((l) => words.every((w) => `${l.text} ${l.whoName ?? ''}`.toLowerCase().includes(w))).slice(0, limit)
    : [];
  return { events, log };
}

/** Every tag on events this viewer may see, with how many events carry it. */
export function listTags(db: DB, worldId: string, viewer: Role | Who): { tag: string; count: number }[] {
  const who = whoOf(viewer);
  const n = new Map<string, number>();
  for (const r of all<any>(db, "SELECT visibility, created_by, shared_with, tags FROM clock_events WHERE world_id = ? AND tags != '[]'", worldId)) {
    if (!canSeeEvent(who, r)) continue;
    for (const t of tagsOf(r)) n.set(t, (n.get(t) ?? 0) + 1);
  }
  return [...n].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** The next new, quarter and full moons of every moon, with their dates. */
export function moonsAhead(db: DB, worldId: string, perMoon = 4) {
  const def = getCalendar(db, worldId).definition;
  const nowMin = ensure(db, worldId).minutes as number;
  const today = Math.floor(nowMin / MINUTES_PER_DAY);
  return {
    now: minutesToDate(def, nowMin).moons,
    next: nextMainPhases(def, nowMin, perMoon).map((p) => ({ ...p, label: formatDate(def, p.minutes), daysAway: Math.floor(p.minutes / MINUTES_PER_DAY) - today })),
  };
}

// ---- Per-person preferences ----

export function getUpcomingDays(db: DB, worldId: string, accountId: string): number {
  const r = one<{ upcoming_days: number }>(db, 'SELECT upcoming_days FROM clock_prefs WHERE world_id = ? AND account_id = ?', worldId, accountId);
  return r?.upcoming_days ?? 7;
}
export function setUpcomingDays(db: DB, worldId: string, accountId: string, days: unknown): number {
  if (!(UPCOMING_CHOICES as readonly unknown[]).includes(days)) throw new HttpError(400, `upcomingDays must be one of ${UPCOMING_CHOICES.join(', ')}`);
  run(db, 'INSERT INTO clock_prefs (world_id, account_id, upcoming_days) VALUES (?,?,?) ON CONFLICT(world_id, account_id) DO UPDATE SET upcoming_days = excluded.upcoming_days', worldId, accountId, days);
  return days as number;
}

/** Today's events and those in the next `days` world days. */
export function upcoming(db: DB, worldId: string, role: Role | Who, days: number) {
  const clock = getClock(db, worldId);
  const dayStart = Math.floor(clock.minutes / MINUTES_PER_DAY) * MINUTES_PER_DAY;
  const todayEnd = dayStart + MINUTES_PER_DAY - 1;
  const today = listEvents(db, worldId, role, dayStart, todayEnd);
  const later = listEvents(db, worldId, role, todayEnd + 1, todayEnd + days * MINUTES_PER_DAY).filter((e) => e.occursAt > todayEnd);
  return { ...clock, days, today, upcoming: later };
}

// ---- Intake calendars (written by the intake feature; the table may not exist yet) ----

export interface SourceCalendar { sourceId: string; externalId: string; name: string; definition: CalendarDef | null; current: { year: number; month: number; day: number } | null }
export function sourceCalendars(db: DB, worldId: string): SourceCalendar[] {
  try {
    const rows = all<any>(db, 'SELECT source_id, external_id, name, definition, visibility, current FROM intake_calendars WHERE world_id = ? ORDER BY name COLLATE NOCASE, external_id', worldId);
    return rows.map((r) => {
      let definition: CalendarDef | null = null;
      try { definition = normalizeCalendar(JSON.parse(r.definition)); } catch { /* unusable calendar: listed but not selectable */ }
      return { sourceId: r.source_id, externalId: r.external_id, name: r.name, definition, current: parseJson(r.current, null) };
    });
  } catch {
    return [];
  }
}
