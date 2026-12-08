// The world clock: the in-world date and time, the calendar it runs on,
// events on that calendar, and a log of every change. See api.ts for the
// module other features import.
import { Router } from 'express';
import type { Feature } from '../types.ts';
import { requireGM } from '../../core/auth.ts';
import { featureSetting } from '../../core/policy.ts';
import { HttpError, id, now } from '../../core/util.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { gmOnly } from '../../core/events.ts';
import { ctx, isGM, me, settings } from '../../routes/_shared.ts';
import * as clock from './api.ts';
import { BUILTIN_CALENDARS, MINUTES_PER_DAY, dateToMinutes, normalizeCalendar } from './calendar.ts';

const enc = encodeURIComponent;
const S = (description: string) => ({ type: 'string', description });
const N = (description: string) => ({ type: 'integer', description });
const DATE = { type: 'object', description: 'In-world date: { year, month (1-based), day, hour?, minute? }', properties: { year: { type: 'integer' }, month: { type: 'integer' }, day: { type: 'integer' }, hour: { type: 'integer' }, minute: { type: 'integer' } }, required: ['year', 'month', 'day'] };
const AFTER = { type: 'object', description: 'Instead of start: how long from now, e.g. { amount: 3, unit: "months" }', properties: { amount: { type: 'integer' }, unit: { type: 'string', enum: ['days', 'weeks', 'months'] } }, required: ['amount', 'unit'] };
const TAGS = { type: 'array', items: { type: 'string' }, description: 'Labels to find it by later, e.g. ["cult", "harbour"]' };
const SHARED = { type: 'array', items: { type: 'string' }, description: "For private events: account ids of who else may see it (from list_members), and 'gm' for the GM" };
const role = (res: any) => ctx(res).viewer.role as clock.Role;
/** The person asking, for the event visibility rules (private events, who may change what). */
const who = (res: any): clock.Who => ({ role: role(res), accountId: ctx(res).viewer.accountId });
/** Guests read the calendar; players and GMs put things on it. */
const requireMember = (_req: any, res: any, next: any) => (role(res) === 'guest' ? next(new HttpError(403, 'Guests can read the calendar but not add to it')) : next());

/** The minutes of "amount days/weeks/months from now" in this world's calendar; months keep the day (or the month's last). */
function afterNow(db: any, worldId: string, after: any): number {
  const amount = after?.amount, unit = after?.unit;
  if (!Number.isInteger(amount) || amount < 0 || amount > 1200) throw new HttpError(400, 'after.amount must be a whole number from 0 to 1200');
  const now = clock.getClock(db, worldId);
  if (unit === 'days') return now.minutes + amount * MINUTES_PER_DAY;
  if (unit === 'weeks') return now.minutes + amount * 7 * MINUTES_PER_DAY;
  if (unit !== 'months') throw new HttpError(400, "after.unit must be 'days', 'weeks' or 'months'");
  const def = clock.getCalendar(db, worldId).definition;
  const len = def.months.length;
  const idx = now.date.month - 1 + amount;
  const year = now.date.year + Math.floor(idx / len);
  const month = (idx % len) + 1;
  return dateToMinutes(def, { year, month, day: Math.min(now.date.day, def.months[month - 1].days), hour: now.date.hour, minute: now.date.minute });
}

/** Minutes, or "year-month-day" in the world's calendar (start of that day). */
function queryWhen(v: unknown, def: ReturnType<typeof clock.getCalendar>['definition'], field: string): number | null {
  if (v === undefined || v === '') return null;
  const s = String(v);
  if (/^-?\d+$/.test(s)) return Number(s);
  const m = /^(-?\d+)-(\d+)-(\d+)$/.exec(s);
  if (m) {
    try { return dateToMinutes(def, { year: +m[1], month: +m[2], day: +m[3] }); } catch (e: any) { throw new HttpError(400, `${field}: ${e.message}`); }
  }
  throw new HttpError(400, `${field} must be minutes or year-month-day`);
}

const feature: Feature = {
  id: 'clock',
  schema: `
    CREATE TABLE IF NOT EXISTS clock_worlds (
      world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
      calendar TEXT NOT NULL,
      calendar_source TEXT NOT NULL DEFAULT 'builtin:harptos',
      minutes INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS clock_log (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      at TEXT NOT NULL,
      account_id TEXT,
      kind TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      before_minutes INTEGER NOT NULL,
      after_minutes INTEGER NOT NULL,
      before_label TEXT NOT NULL DEFAULT '',
      after_label TEXT NOT NULL DEFAULT '',
      calendar_before TEXT,
      event_shift INTEGER NOT NULL DEFAULT 0,
      undone INTEGER NOT NULL DEFAULT 0,
      undoes TEXT
    );
    CREATE INDEX IF NOT EXISTS clock_log_world ON clock_log(world_id);
    CREATE TABLE IF NOT EXISTS clock_events (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      start_minutes INTEGER NOT NULL,
      end_minutes INTEGER,
      visibility TEXT NOT NULL DEFAULT 'gm' CHECK (visibility IN ('gm', 'party', 'private')),
      repeat_rule TEXT,
      kind TEXT NOT NULL DEFAULT 'custom',
      created_by TEXT,
      created_at TEXT NOT NULL,
      shared_with TEXT NOT NULL DEFAULT '[]',
      tags TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS clock_events_world ON clock_events(world_id, start_minutes);
    CREATE TABLE IF NOT EXISTS clock_someday (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS clock_someday_world ON clock_someday(world_id);
    CREATE TABLE IF NOT EXISTS clock_prefs (
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      upcoming_days INTEGER NOT NULL DEFAULT 7,
      PRIMARY KEY (world_id, account_id)
    );
  `,
  // Before private events, visibility allowed only 'gm' and 'party': rebuild the table once to widen the check.
  migrate: (db) => {
    const sql = one<{ sql: string }>(db, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'clock_events'")?.sql ?? '';
    if (sql && sql.includes("'private'") && !sql.includes('tags')) db.exec("ALTER TABLE clock_events ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
    if (!sql || sql.includes("'private'")) return;
    tx(db, () => db.exec(`
      ALTER TABLE clock_events RENAME TO clock_events_old;
      CREATE TABLE clock_events (
        id TEXT PRIMARY KEY,
        world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        start_minutes INTEGER NOT NULL,
        end_minutes INTEGER,
        visibility TEXT NOT NULL DEFAULT 'gm' CHECK (visibility IN ('gm', 'party', 'private')),
        repeat_rule TEXT,
        kind TEXT NOT NULL DEFAULT 'custom',
        created_by TEXT,
        created_at TEXT NOT NULL,
        shared_with TEXT NOT NULL DEFAULT '[]',
        tags TEXT NOT NULL DEFAULT '[]'
      );
      INSERT INTO clock_events (id, world_id, title, description, start_minutes, end_minutes, visibility, repeat_rule, kind, created_by, created_at)
        SELECT id, world_id, title, description, start_minutes, end_minutes, visibility, repeat_rule, kind, created_by, created_at FROM clock_events_old;
      DROP TABLE clock_events_old;
      CREATE INDEX IF NOT EXISTS clock_events_world ON clock_events(world_id, start_minutes);
    `));
  },
  settings: {
    longRestMode: { type: 'enum', values: ['8h', 'morning'], default: 'morning' },
    // House rule gritty-rests sets it to gritty (a short rest 8 hours, a long rest 7 days).
    restLength: { type: 'enum', values: ['standard', 'gritty'], default: 'standard' },
  },
  worldMount: 'clock',
  worldRoutes: (d) => {
    const r = Router();
    const { db, hub } = d;
    const wid = (res: any) => ctx(res).world.id as string;
    const snapshot = (res: any) => {
      const cal = clock.getCalendar(db, wid(res));
      return { ...clock.getClock(db, wid(res)), calendar: cal.definition, calendarSource: cal.source };
    };

    r.get('/', (_req, res) => {
      const out: any = snapshot(res);
      if (isGM(res)) {
        out.longRestMode = featureSetting(settings(res), 'longRestMode');
        out.restLength = featureSetting(settings(res), 'restLength');
        out.builtins = Object.entries(BUILTIN_CALENDARS).map(([key, def]) => ({ key, name: def.name }));
        out.sources = clock.sourceCalendars(db, wid(res)).map((s) => ({ sourceId: s.sourceId, externalId: s.externalId, name: s.name, usable: !!s.definition, current: s.current }));
      }
      res.json(out);
    });

    r.put('/calendar', requireGM, (req, res) => {
      const b = req.body ?? {};
      let def; let source: string; let current: { year: number; month: number; day: number } | null = null;
      try {
        if (typeof b.builtin === 'string') {
          def = BUILTIN_CALENDARS[b.builtin];
          if (!def) throw new HttpError(400, `builtin must be one of: ${Object.keys(BUILTIN_CALENDARS).join(', ')}`);
          source = `builtin:${b.builtin}`;
        } else if (b.source && typeof b.source === 'object') {
          const s = clock.sourceCalendars(db, wid(res)).find((x) => x.sourceId === b.source.sourceId && x.externalId === b.source.externalId);
          if (!s) throw new HttpError(404, 'That source calendar was not found');
          if (!s.definition) throw new HttpError(400, 'That source calendar cannot be used as it is');
          def = s.definition;
          source = `source:${s.sourceId}:${s.externalId}`;
          if (b.applyCurrent && s.current) current = s.current;
        } else {
          def = normalizeCalendar(b.definition);
          source = 'custom';
        }
      } catch (e: any) {
        if (e instanceof RangeError) throw new HttpError(400, e.message);
        throw e;
      }
      const result = clock.setCalendar(db, hub, wid(res), def, source, typeof b.reason === 'string' ? b.reason : '', me(res), current);
      res.json({ ...snapshot(res), entry: result.entry });
    });

    r.post('/advance', requireGM, (req, res) => {
      const b = req.body ?? {};
      const reason = typeof b.reason === 'string' ? b.reason : '';
      let entry;
      if (b.preset !== undefined) {
        if (!['short-rest', 'long-rest', 'next-day'].includes(b.preset)) throw new HttpError(400, 'preset must be short-rest, long-rest or next-day');
        entry = clock.advancePreset(db, hub, wid(res), b.preset, featureSetting<clock.LongRestMode>(settings(res), 'longRestMode'), reason, me(res), featureSetting<clock.RestLength>(settings(res), 'restLength'));
      } else {
        entry = clock.advance(db, hub, wid(res), b.minutes, reason, me(res));
      }
      res.json({ ...snapshot(res), entry });
    });

    r.post('/set', requireGM, (req, res) => {
      const b = req.body ?? {};
      const date = b.date ?? b;
      const entry = clock.setDate(db, hub, wid(res), { year: date.year, month: date.month, day: date.day, hour: date.hour, minute: date.minute }, typeof b.reason === 'string' ? b.reason : '', me(res));
      res.json({ ...snapshot(res), entry });
    });

    r.get('/log', requireGM, (req, res) => res.json(clock.listLog(db, wid(res), Number(req.query.limit) || 100)));
    r.post('/log/:id/undo', requireGM, (req, res) => {
      const entry = clock.undo(db, hub, wid(res), String(req.params.id), me(res));
      res.json({ ...snapshot(res), entry });
    });

    r.get('/events', (req, res) => {
      const def = clock.getCalendar(db, wid(res)).definition;
      const nowMin = clock.getClock(db, wid(res)).minutes;
      const from = queryWhen(req.query.from, def, 'from') ?? Math.floor(nowMin / MINUTES_PER_DAY) * MINUTES_PER_DAY;
      const to = queryWhen(req.query.to, def, 'to') ?? from + 30 * MINUTES_PER_DAY;
      res.json(clock.listEvents(db, wid(res), who(res), from, to));
    });
    r.get('/events/:id', (req, res) => res.json(clock.getEvent(db, wid(res), String(req.params.id), who(res))));
    // Players add their own events too: private (shared with whoever they pick) or for the party.
    r.post('/events', requireMember, (req, res) => {
      const b = { ...(req.body ?? {}) };
      // "after": { amount, unit: days|weeks|months } from the world's current date and hour, for "in 3 months".
      if (b.start === undefined && b.after !== undefined) b.start = afterNow(db, wid(res), b.after);
      delete b.after;
      res.status(201).json(clock.addEvent(db, hub, wid(res), b, me(res), who(res)));
    });
    r.patch('/events/:id', requireMember, (req, res) => res.json(clock.updateEvent(db, hub, wid(res), String(req.params.id), req.body ?? {}, who(res))));
    r.delete('/events/:id', requireMember, (req, res) => { clock.deleteEvent(db, hub, wid(res), String(req.params.id), who(res)); res.json({ ok: true }); });

    // One month of the calendar page: days, weekdays, moons and the events this person may see. Default: this month.
    r.get('/month', (req, res) => {
      const now = clock.getClock(db, wid(res)).date;
      const num = (v: unknown, d: number, f: string) => {
        if (v === undefined || v === '') return d;
        const n = Number(v);
        if (!Number.isInteger(n)) throw new HttpError(400, `${f} must be a whole number`);
        return n;
      };
      res.json(clock.monthView(db, wid(res), who(res), num(req.query.year, now.year, 'year'), num(req.query.month, now.month, 'month')));
    });
    // Any run of days, for the year, week and day views: from (minutes or year-month-day; default today) and days.
    r.get('/days', (req, res) => {
      const def = clock.getCalendar(db, wid(res)).definition;
      const nowMin = clock.getClock(db, wid(res)).minutes;
      const year = req.query.year === undefined ? null : Number(req.query.year);
      if (year !== null && !Number.isInteger(year)) throw new HttpError(400, 'year must be a whole number');
      const from = year !== null ? clock.yearStart(db, wid(res), year) : queryWhen(req.query.from, def, 'from') ?? nowMin;
      const days = req.query.days === undefined ? (year !== null ? def.months.reduce((n, m) => n + m.days, 0) : 7) : Number(req.query.days);
      res.json(clock.daysView(db, wid(res), who(res), from, days));
    });
    r.get('/search', (req, res) => {
      const lim = req.query.limit === undefined ? undefined : Number(req.query.limit);
      res.json(clock.searchCalendar(db, wid(res), who(res), { q: req.query.q as string | undefined, tag: req.query.tag as string | undefined, kind: (req.query.kind as string) || undefined, limit: lim }));
    });
    r.get('/tags', (_req, res) => res.json(clock.listTags(db, wid(res), who(res))));
    r.get('/moons', (req, res) => {
      const n = req.query.count === undefined ? 4 : Number(req.query.count);
      if (!Number.isInteger(n) || n < 1 || n > 24) throw new HttpError(400, 'count must be a whole number from 1 to 24');
      res.json(clock.moonsAhead(db, wid(res), n));
    });

    // "Someday": things the GM wants to happen with no date yet. GM-only; dating one turns it into a world event.
    r.get('/someday', requireGM, (_req, res) => res.json(all<any>(db, 'SELECT id, title, created_at FROM clock_someday WHERE world_id = ? ORDER BY created_at, rowid', wid(res))));
    r.post('/someday', requireGM, (req, res) => {
      const t = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      if (!t) throw new HttpError(400, 'title is required');
      if (t.length > 200) throw new HttpError(400, 'title is longer than 200 characters');
      const row = { id: id('sdy_'), title: t, created_at: now() };
      run(db, 'INSERT INTO clock_someday (id, world_id, title, created_at) VALUES (?, ?, ?, ?)', row.id, wid(res), row.title, row.created_at);
      hub.emit(wid(res), 'clock-someday', { action: 'created', id: row.id }, gmOnly);
      res.status(201).json(row);
    });
    r.delete('/someday/:id', requireGM, (req, res) => {
      const done = run(db, 'DELETE FROM clock_someday WHERE id = ? AND world_id = ?', String(req.params.id), wid(res));
      if (!done) throw new HttpError(404, 'Not found');
      hub.emit(wid(res), 'clock-someday', { action: 'deleted', id: String(req.params.id) }, gmOnly);
      res.json({ ok: true });
    });
    r.get('/prefs', (_req, res) => res.json({ upcomingDays: clock.getUpcomingDays(db, wid(res), me(res)) }));
    r.put('/prefs', (req, res) => res.json({ upcomingDays: clock.setUpcomingDays(db, wid(res), me(res), req.body?.upcomingDays) }));
    r.get('/upcoming', (req, res) => {
      const asked = req.query.days === undefined ? clock.getUpcomingDays(db, wid(res), me(res)) : Number(req.query.days);
      if (!Number.isInteger(asked) || asked < 1 || asked > 366) throw new HttpError(400, 'days must be a whole number from 1 to 366');
      res.json(clock.upcoming(db, wid(res), who(res), asked));
    });
    return r;
  },
  mcpTools: [
    { name: 'get_world_date', description: "The world's current in-world date and time, weekday, season, moon phases and the calendar in use.", props: {}, call: () => ({ method: 'GET', path: '/clock' }) },
    {
      name: 'list_world_events',
      description: "In-world events on the world calendar (holidays, deadlines, quests, travel, people's own plans). Give days for \"today and the next N days\", or from and to (minutes since the calendar epoch, or year-month-day). Each person only ever sees the events they may: players see party events, their own and ones shared with them.",
      props: { days: N('Today and the next N days'), from: S('Start: minutes or year-month-day'), to: S('End: minutes or year-month-day') },
      call: (a) => (a.days ? { method: 'GET', path: `/clock/upcoming?days=${enc(String(a.days))}` } : { method: 'GET', path: `/clock/events?${[a.from && `from=${enc(String(a.from))}`, a.to && `to=${enc(String(a.to))}`].filter(Boolean).join('&')}` }),
    },
    {
      name: 'world_calendar_month',
      description: "One month of the world calendar: every day's weekday and moon phases, and the events the caller may see. Omit year and month for the current month.",
      props: { year: N('Year'), month: N('Month (1-based)') },
      call: (a) => ({ method: 'GET', path: `/clock/month?${[a.year !== undefined && `year=${enc(String(a.year))}`, a.month !== undefined && `month=${enc(String(a.month))}`].filter(Boolean).join('&')}` }),
    },
    {
      name: 'world_calendar_days',
      description: "A run of days on the world calendar (a week, a day, a whole year): each day's date, weekday and moons, the events the caller may see, and log (what the party did each day, from published session logs). Give year for a whole year, or from (year-month-day) and days (default 7).",
      props: { year: N('A whole year'), from: S('First day: year-month-day'), days: N('How many days (1-800)') },
      call: (a) => ({ method: 'GET', path: `/clock/days?${[a.year !== undefined && `year=${enc(String(a.year))}`, a.from && `from=${enc(String(a.from))}`, a.days !== undefined && `days=${enc(String(a.days))}`].filter(Boolean).join('&')}` }),
    },
    {
      name: 'search_world_events',
      description: 'Find world calendar events by words (title, details, tags), by tag or by kind, and lines of published session logs that match the words (where the party went, what they did). Only what the caller may see.',
      props: { q: S('Words to find'), tag: S('A tag, e.g. "cult"'), kind: { type: 'string', enum: [...clock.EVENT_KINDS] } },
      call: (a) => ({ method: 'GET', path: `/clock/search?${[a.q && `q=${enc(String(a.q))}`, a.tag && `tag=${enc(String(a.tag))}`, a.kind && `kind=${enc(String(a.kind))}`].filter(Boolean).join('&')}` }),
    },
    { name: 'list_event_tags', description: 'The tags used on world calendar events the caller may see, with counts.', props: {}, call: () => ({ method: 'GET', path: '/clock/tags' }) },
    {
      name: 'next_moon_phases',
      description: 'Each moon now, and the dates of its next new moon, first quarter, full moon and last quarter. Use for "when is the next full moon".',
      props: { count: N('Phases per moon (default 4)') },
      call: (a) => ({ method: 'GET', path: `/clock/moons${a.count ? `?count=${enc(String(a.count))}` : ''}` }),
    },
    {
      name: 'advance_world_time', write: true,
      description: "Move the world clock forward: give minutes, or a preset ('short-rest' +1 hour, 'long-rest' per the world's setting, 'next-day' to 07:00). Logged with your reason and undoable by the GM.",
      props: { minutes: N('Minutes to move forward'), preset: { type: 'string', enum: ['short-rest', 'long-rest', 'next-day'] }, reason: S('Why, e.g. "Traveled to Saltmarsh"') },
      call: (a) => ({ method: 'POST', path: '/clock/advance', body: { minutes: a.minutes, preset: a.preset, reason: a.reason } }),
    },
    {
      name: 'add_world_event', write: true,
      description: "Put an event on the world calendar, at start or after an amount of days, weeks or months from now. visibility: gm (GMs only, the default), party (everyone), or private with sharedWith (account ids from list_members, for a secret only some players know). Use kind quest for a quest's deadline or start.",
      props: { title: S('Title'), description: S('Details'), start: DATE, after: AFTER, end: DATE, durationMinutes: N('Alternative to end'), visibility: { type: 'string', enum: ['gm', 'party', 'private'] }, sharedWith: SHARED, tags: TAGS, repeat: { type: 'string', enum: ['yearly'] }, kind: { type: 'string', enum: [...clock.EVENT_KINDS] } },
      required: ['title'],
      call: (a) => ({ method: 'POST', path: '/clock/events', body: a }),
    },
    {
      name: 'update_world_event', write: true,
      description: 'Change a world event (title, details, date, who sees it). A GM may change any event a player did not make; only the maker changes a player\'s event.',
      props: { id: S('Event id (evt_...)'), title: S('Title'), description: S('Details'), start: DATE, end: DATE, durationMinutes: N('Alternative to end'), visibility: { type: 'string', enum: ['gm', 'party', 'private'] }, sharedWith: SHARED, tags: TAGS, kind: { type: 'string', enum: [...clock.EVENT_KINDS] } },
      required: ['id'],
      call: ({ id: eid, ...rest }) => ({ method: 'PATCH', path: `/clock/events/${enc(String(eid))}`, body: rest }),
    },
    {
      name: 'remove_world_event', write: true,
      description: 'Take an event off the world calendar. A GM may remove any event they can see.',
      props: { id: S('Event id (evt_...)') }, required: ['id'],
      call: (a) => ({ method: 'DELETE', path: `/clock/events/${enc(String(a.id))}` }),
    },
    // The player's own calendar, for the in-app helper: the server still checks every change against the rules above.
    {
      name: 'my_add_calendar_event', playerOnly: true, selfAction: true,
      description: "Put the player's own event on the world calendar when they ask (a plan, a reminder, a quest deadline). visibility private (default: only them, plus anyone in sharedWith; add 'gm' to let the GM see it) or party (everyone).",
      props: { title: S('Title'), description: S('Details'), start: DATE, after: AFTER, durationMinutes: N('How long, in minutes'), visibility: { type: 'string', enum: ['private', 'party'] }, sharedWith: SHARED, tags: TAGS, kind: { type: 'string', enum: [...clock.EVENT_KINDS] } },
      required: ['title'],
      call: (a) => ({ method: 'POST', path: '/clock/events', body: { visibility: 'private', ...a } }),
    },
    {
      name: 'my_update_calendar_event', playerOnly: true, selfAction: true,
      description: "Change one of the player's own calendar events (mine: true in list_world_events), e.g. move it or share it.",
      props: { id: S('Event id (evt_...)'), title: S('Title'), description: S('Details'), start: DATE, durationMinutes: N('How long, in minutes'), visibility: { type: 'string', enum: ['private', 'party'] }, sharedWith: SHARED, tags: TAGS, kind: { type: 'string', enum: [...clock.EVENT_KINDS] } },
      required: ['id'],
      call: ({ id: eid, ...rest }) => ({ method: 'PATCH', path: `/clock/events/${enc(String(eid))}`, body: rest }),
    },
    {
      name: 'my_remove_calendar_event', playerOnly: true, selfAction: true,
      description: "Remove one of the player's own calendar events when they ask.",
      props: { id: S('Event id (evt_...)') }, required: ['id'],
      call: (a) => ({ method: 'DELETE', path: `/clock/events/${enc(String(a.id))}` }),
    },
    { name: 'list_someday_events', description: 'World events the GM wants to happen but has not dated yet (GM only).', props: {}, call: () => ({ method: 'GET', path: '/clock/someday' }) },
    { name: 'add_someday_event', write: true, description: 'Keep a world event with no date yet, for the GM to date later (GM only).', props: { title: S('What will happen') }, required: ['title'], call: (a) => ({ method: 'POST', path: '/clock/someday', body: { title: a.title } }) },
    { name: 'remove_someday_event', write: true, description: 'Drop an undated world event (after dating it with add_world_event, or when it will not happen).', props: { id: S('Someday id (sdy_...)') }, required: ['id'], call: (a) => ({ method: 'DELETE', path: `/clock/someday/${enc(String(a.id))}` }) },
  ],
};
export default feature;
