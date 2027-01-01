// The session audit log: a record of what Alexandria did in a world, kept so the GM can check after a session that
// everything went well, or find what went wrong and when. GM only.
//
// What goes in (core/trail.ts feeds it):
// - requests: every change anyone made (method, path, who, status, time taken, the cleaned body), and reads that
//   failed or were slow (every read with auditLogReads = all);
// - errors: crashes on the server with the first lines of the stack, and errors in someone's app (browser or phone)
//   that the web app sends here;
// - model calls: which job, model, how long, and failures (no prompt, no answer);
// - GM actions from the world's action log, and every live event the table heard (chatty ones counted, not kept);
// - notes: moments the GM marks ("the map froze just now");
// - server: warnings and errors the server printed while it ran.
// Secrets (passwords, keys, tokens) are never kept and long text is cut (store.ts clean()). Each entry carries the
// table session that was running, so a session reads as one piece.
//
// GET    /api/worlds/:world/auditlog                      entries, newest first (?session ?from ?to ?kind ?level ?q ?before ?after ?limit)
// GET    /api/worlds/:world/auditlog/sessions             the table sessions with how many entries, errors and warnings each has
// GET    /api/worlds/:world/auditlog/report               the health report of a session or span (?session ?from ?to)
// GET    /api/worlds/:world/auditlog/export               a download (?session ?format=ndjson|json|md, ?wrap=1 as JSON)
// POST   /api/worlds/:world/auditlog/note    {text}       the GM marks a moment
// POST   /api/worlds/:world/auditlog/client  {message,…}  an error in someone's app (any member, a few a minute)
// POST   /api/worlds/:world/auditlog/report  {category, summary, page, client}  the flag in the corner: anyone tells the GM
//        what went wrong; the report keeps their app's recent log and the server's log for them (reports.ts)
// GET    /api/worlds/:world/auditlog/reports              problem reports (?status=open|fixed|wontfix ?session)
// GET    /api/worlds/:world/auditlog/reports/:id          one report; ?format=md gives {file, text} to fix from
// PATCH  /api/worlds/:world/auditlog/reports/:id {status, note}  the GM marks it fixed (or won't fix) with a note
// DELETE /api/worlds/:world/auditlog         ?before      the GM clears the log (all of it, or older than a date)
// GET    /api/admin/auditlog/reports        ?status ?world  the server admin: reports from every world (secrets hidden)
// GET    /api/admin/auditlog/reports/:id    ?format=md      one, guarded the same way
// PATCH  /api/admin/auditlog/reports/:id    {status, note}  mark it fixed from the admin page
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import type { Feature } from '../types.ts';
import type { Auth } from '../../core/auth.ts';
import { requireGM } from '../../core/auth.ts';
import { all, run } from '../../core/db.ts';
import { classifiedMatch } from '../../core/levels.ts';
import { addTrailSink, trail, type TrailEntry } from '../../core/trail.ts';
import { HttpError, int, isoDate, oneOf, str } from '../../core/util.ts';
import { ctx } from '../../routes/_shared.ts';
import { RELEASE, VERSION } from '../../version.ts';
import { CATEGORIES, REPORTS_SCHEMA, STATUSES, addReport, getAnyReport, getReport, listAllReports, listReports, openCount, pruneReports, reportMarkdown, reportWorlds, setReport, type Category } from './reports.ts';
import { gmOnly, type Audience } from '../../core/events.ts';
import { featureSetting, type Viewer } from '../../core/policy.ts';
import { settings } from '../../routes/_shared.ts';
import { KINDS, SCHEMA, entries, markdown, prune, recorderOf, report, sessionSpan, sessions, type Range } from './store.ts';

const ascii = (s: string) => s.replace(/[^A-Za-z0-9 ._-]+/g, '-').slice(0, 80) || 'audit-log';

/** Does this text quote a page marked secret? (The same check the log uses before it keeps a detail.) */
const secretCheck = (d: Deps) => (text: string) => { const idx = d.library.classifiedGrams?.(); return !!idx?.size && classifiedMatch(text, idx) !== null; };

/** Did this event go to people at the table but not to every GM (a chat between players, a mark only its author sees)? The GM reads the log, so its data stays out. */
function notForGm(d: Deps, worldId: string, audience: Audience): boolean {
  if (audience({ accountId: '', role: 'gm' })) return false;
  const members = all<{ account_id: string; role: Viewer['role'] }>(d.db, 'SELECT account_id, role FROM members WHERE world_id = ?', worldId).map((m) => ({ m, hears: audience({ accountId: m.account_id, role: m.role }) }));
  return members.some((x) => x.hears) && members.some((x) => x.m.role === 'gm' && !x.hears);
}

/** Wire the log to this app's database and event hub, once per app (tests make many). */
const wired = new WeakSet<object>();
export function wire(d: Deps) {
  if (wired.has(d.db)) return;
  wired.add(d.db);
  const rec = recorderOf(d.db);
  rec.classified = secretCheck(d);
  addTrailSink(d.db, (e) => rec.add(e));
  d.hub.tap((worldId, type, data, audience) => {
    if (type === 'settings') rec.forget(worldId);
    if (type === 'chat-session' || type === 'session-start' || type === 'session-closed') { rec.flush(); rec.forget(worldId); }
    rec.add({ worldId, kind: 'event', name: `event ${type}`, detail: { type, data: audience && notForGm(d, worldId, audience) ? '[not for the GM]' : data } });
  });
}

/** Server-wide warnings and errors printed while it runs, and crashes that nothing caught. Not in tests. */
function watchServer(d: Deps): () => void {
  const was = { error: console.error, warn: console.warn };
  let inside = false;
  const say = (level: 'warn' | 'error') => (...args: unknown[]) => {
    (level === 'error' ? was.error : was.warn).apply(console, args);
    if (inside) return;
    inside = true;
    try {
      const err = args.find((a) => a instanceof Error) as Error | undefined;
      const text = args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ');
      trail(d.db, { worldId: null, kind: 'server', name: text.slice(0, 120) || level, level, detail: { text: text.slice(0, 1000), ...(err?.stack ? { stack: err.stack.split('\n').slice(0, 8).join('\n') } : {}) } });
    } finally { inside = false; }
  };
  console.error = say('error');
  console.warn = say('warn');
  const crash = (kind: string) => (e: unknown) => trail(d.db, { worldId: null, kind: 'server', name: `${kind}: ${String((e as any)?.message ?? e).slice(0, 100)}`, level: 'error', detail: { stack: String((e as any)?.stack ?? e).split('\n').slice(0, 10).join('\n') } });
  const onRej = crash('unhandled rejection');
  process.on('unhandledRejection', onRej);
  trail(d.db, { worldId: null, kind: 'server', name: `started Alexandria ${VERSION}`, detail: { version: VERSION, release: RELEASE, node: process.version } });
  return () => { console.error = was.error; console.warn = was.warn; process.off('unhandledRejection', onRej); };
}

/** The span a request asks for: a session, or from/to; server-wide entries in it only for the admin. */
function rangeOf(d: Deps, req: any, res: any): Range {
  const c = ctx(res);
  const sessionId = typeof req.query.session === 'string' && req.query.session ? str(req.query.session, 'session', { max: 80 }) : null;
  const from = req.query.from ? isoDate(req.query.from, 'from') : null;
  const to = req.query.to ? isoDate(req.query.to, 'to') : null;
  // A scribe key never carries admin rights, even on an admin's account.
  const auth = res.locals.auth as Auth | undefined;
  const isAdmin = !!auth?.account?.is_admin && auth.via !== 'scribe_key';
  if (sessionId && !sessionSpan(d.db, c.world.id, sessionId)) throw new HttpError(404, 'No such session in this world');
  return { worldId: c.world.id, sessionId, from, to, withServer: isAdmin && req.query.server !== '0' };
}

// A few app errors a minute per person: a page stuck in a loop must not fill the log.
const clientHits = new Map<string, { n: number; at: number }>();
function clientAllowed(key: string): boolean {
  const t = Date.now();
  const h = clientHits.get(key);
  if (!h || t - h.at > 60_000) { clientHits.set(key, { n: 1, at: t }); return true; }
  return ++h.n <= 20;
}

// A few reports an hour per person: the flag is for telling, not for spamming the GM.
const reportHits = new Map<string, number[]>();
function reportAllowed(key: string): boolean {
  const t = Date.now();
  const hits = (reportHits.get(key) ?? []).filter((x) => t - x < 3_600_000);
  if (hits.length >= 10) { reportHits.set(key, hits); return false; }
  hits.push(t);
  reportHits.set(key, hits);
  return true;
}

function routes(d: Deps) {
  wire(d);
  const rec = recorderOf(d.db);
  const r = Router({ mergeParams: true });

  // Any member's app reports its own errors (window.onerror, a failed promise, a page that broke).
  r.post('/client', (req, res) => {
    const c = ctx(res);
    if (!clientAllowed(`${c.world.id}|${c.viewer.accountId}`)) return res.status(202).json({ ok: false, reason: 'too many' });
    const b = req.body ?? {};
    const kind = oneOf(b.kind, 'kind', ['error', 'rejection', 'render', 'console', 'network'] as const, 'error');
    const message = str(b.message ?? 'Unknown error', 'message', { max: 2000 }) || 'Unknown error';
    trail(d.db, {
      worldId: c.world.id, kind: 'client', name: `${kind}: ${message.slice(0, 120)}`, level: kind === 'console' ? 'warn' : 'error', accountId: c.viewer.accountId, role: c.viewer.role,
      detail: { message, stack: typeof b.stack === 'string' ? b.stack.slice(0, 3000) : undefined, page: typeof b.page === 'string' ? b.page.slice(0, 300) : undefined, app: typeof b.app === 'string' ? b.app.slice(0, 200) : undefined, ua: String(req.headers['user-agent'] ?? '').slice(0, 200), version: typeof b.version === 'string' ? b.version.slice(0, 40) : undefined },
    });
    res.status(202).json({ ok: true });
  });

  // The flag in the corner: what went wrong, in the person's words, with their recent log.
  r.post('/report', (req, res) => {
    const c = ctx(res);
    const who = featureSetting<string>(settings(res), 'auditReportButton');
    if (who === 'off' || (who === 'gm' && c.viewer.role !== 'gm')) throw new HttpError(403, 'Problem reports are switched off in this world');
    const b = req.body ?? {};
    const summary = (str(b.summary, 'summary', { max: 2000 }) ?? '').trim();
    if (summary.length < 3) throw new HttpError(400, 'Say in a few words what went wrong');
    if (!reportAllowed(`${c.world.id}|${c.viewer.accountId}`)) throw new HttpError(429, 'That is a lot of reports in an hour. Tell the GM at the table, or try again later.');
    const category = oneOf(b.category ?? 'bug', 'category', CATEGORIES) as Category;
    const page = typeof b.page === 'string' ? b.page.slice(0, 300) : null;
    const client = b.client && typeof b.client === 'object' && !Array.isArray(b.client) ? b.client : null;
    rec.flush();
    const id = addReport(d.db, { worldId: c.world.id, sessionId: rec.sessionOf(c.world.id), accountId: c.viewer.accountId, role: c.viewer.role, category, summary, page, client });
    trail(d.db, { worldId: c.world.id, kind: 'report', name: `report: ${summary.slice(0, 100)}`, level: 'warn', accountId: c.viewer.accountId, role: c.viewer.role, detail: { reportId: id, category, page } });
    rec.flush();
    d.hub.emit(c.world.id, 'audit-report', { id, open: openCount(d.db, c.world.id) }, gmOnly);
    res.status(201).json({ ok: true, id });
  });

  r.use(requireGM);

  r.get('/reports', (req, res) => {
    const status = req.query.status ? oneOf(req.query.status, 'status', STATUSES) : null;
    const session = typeof req.query.session === 'string' && req.query.session ? req.query.session.slice(0, 80) : null;
    const c = ctx(res);
    const limit = int(req.query.limit, 'limit', { min: 1, max: 500, optional: true }) ?? 100;
    res.json({ reports: listReports(d.db, c.world.id, { status, sessionId: session, limit }), open: openCount(d.db, c.world.id) });
  });

  r.get('/reports/:id', (req, res) => {
    const c = ctx(res);
    const rep = getReport(d.db, c.world.id, String(req.params.id));
    if (!rep) throw new HttpError(404, 'No such report');
    if (req.query.format === 'md') return res.json({ file: `${ascii(`problem report ${rep.at.slice(0, 16).replace(':', '-')} ${rep.who ?? ''}`)}.md`, type: 'text/markdown', text: reportMarkdown(rep, c.world.name) });
    res.json(rep);
  });

  r.patch('/reports/:id', (req, res) => {
    const c = ctx(res);
    const status = req.body?.status !== undefined ? oneOf(req.body.status, 'status', STATUSES) : undefined;
    const note = req.body?.note !== undefined ? str(req.body.note, 'note', { max: 2000, optional: true }) : undefined;
    if (!setReport(d.db, c.world.id, String(req.params.id), { status, note })) throw new HttpError(404, 'No such report');
    d.hub.emit(c.world.id, 'audit-report', { id: req.params.id, open: openCount(d.db, c.world.id) }, gmOnly);
    res.json(getReport(d.db, c.world.id, String(req.params.id)));
  });

  r.get('/', (req, res) => {
    rec.flush();
    const kind = req.query.kind ? oneOf(req.query.kind, 'kind', KINDS) : null;
    const level = req.query.level ? oneOf(req.query.level, 'level', ['warn', 'error'] as const) : null;
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim().slice(0, 100) : null;
    res.json({
      entries: entries(d.db, rangeOf(d, req, res), {
        kind, level, q, before: int(req.query.before, 'before', { min: 1, optional: true }), after: int(req.query.after, 'after', { min: 0, optional: true }) || null,
        limit: int(req.query.limit, 'limit', { min: 1, max: 1000, optional: true }) ?? 200,
      }),
    });
  });

  r.get('/sessions', (_req, res) => { rec.flush(); res.json({ sessions: sessions(d.db, ctx(res).world.id), prefs: rec.prefsFor(ctx(res).world.id) }); });

  r.get('/report', (req, res) => { rec.flush(); res.json(report(d.db, rangeOf(d, req, res))); });

  r.get('/export', (req, res) => {
    rec.flush();
    const c = ctx(res);
    const range = rangeOf(d, req, res);
    const format = oneOf(req.query.format ?? 'ndjson', 'format', ['ndjson', 'json', 'md'] as const);
    const span = range.sessionId ? sessionSpan(d.db, c.world.id, range.sessionId) : null;
    const title = span?.title ?? (range.from || range.to ? `${range.from ?? 'start'} to ${range.to ?? 'now'}` : 'Everything kept');
    const base = ascii(`audit ${c.world.slug} ${title}`);
    const meta = { world: c.world.name, title, version: VERSION, release: RELEASE, session: range.sessionId, exportedAt: new Date().toISOString() };
    // ?wrap=1: the file as JSON ({file, type, text}) for the web app, which saves it itself.
    const send = (ext: string, type: string, text: string) => {
      // A model (MCP, the agent's tools) always gets JSON, so its answer goes through the classified check (core/auth.ts).
      if (req.query.wrap === '1' || c.viewer.audience === 'ai') return res.json({ file: `${base}.${ext}`, type, text });
      res.setHeader('Content-Type', `${type}; charset=utf-8`);
      res.setHeader('Content-Disposition', `attachment; filename="${base}.${ext}"`);
      return res.send(text);
    };
    if (format === 'md') return send('md', 'text/markdown', markdown(d.db, range, { world: c.world.name, title, version: VERSION }));
    const list = entries(d.db, range, { limit: 5000 }).reverse();
    if (format === 'json') return send('json', 'application/json', JSON.stringify({ ...meta, report: report(d.db, range), entries: list }, null, 1));
    return send('ndjson', 'application/x-ndjson', [JSON.stringify({ meta }), ...list.map((e) => JSON.stringify(e))].join('\n') + '\n');
  });

  r.post('/note', (req, res) => {
    const c = ctx(res);
    const text = str(req.body?.text ?? 'Something looked wrong here', 'text', { max: 500 }) || 'Something looked wrong here';
    const e: TrailEntry = { worldId: c.world.id, kind: 'note', name: text.slice(0, 120), level: 'warn', accountId: c.viewer.accountId, role: 'gm', detail: { text, page: typeof req.body?.page === 'string' ? req.body.page.slice(0, 300) : undefined } };
    trail(d.db, e);
    rec.flush();
    res.status(201).json({ ok: true });
  });

  r.delete('/', (req, res) => {
    rec.flush();
    const c = ctx(res);
    const before = req.query.before ? isoDate(req.query.before, 'before') : null;
    const n = before ? run(d.db, 'DELETE FROM auditlog_entries WHERE world_id = ? AND at < ?', c.world.id, before) : run(d.db, 'DELETE FROM auditlog_entries WHERE world_id = ?', c.world.id);
    res.json({ removed: n });
  });

  return r;
}

/** Server admin, /api/admin/auditlog: problem reports from every world, to fix bugs without opening each world. */
function adminRoutes(d: Deps) {
  const r = Router();
  const isSecret = secretCheck(d);
  r.get('/reports', (req, res) => {
    const status = req.query.status ? oneOf(req.query.status, 'status', STATUSES) : null;
    const world = typeof req.query.world === 'string' && req.query.world ? req.query.world.slice(0, 80) : null;
    const limit = int(req.query.limit, 'limit', { min: 1, max: 500, optional: true }) ?? 100;
    const worlds = reportWorlds(d.db);
    res.json({ reports: listAllReports(d.db, isSecret, { status, worldId: world, limit }), worlds, open: worlds.reduce((n, w) => n + w.open, 0) });
  });
  r.get('/reports/:id', (req, res) => {
    const rep = getAnyReport(d.db, String(req.params.id), isSecret);
    if (!rep) throw new HttpError(404, 'No such report');
    if (req.query.format === 'md') return res.json({ file: `${ascii(`problem report ${rep.world} ${rep.at.slice(0, 16).replace(':', '-')} ${rep.who ?? ''}`)}.md`, type: 'text/markdown', text: reportMarkdown(rep, rep.world) });
    res.json(rep);
  });
  r.patch('/reports/:id', (req, res) => {
    const id = String(req.params.id);
    const rep = getAnyReport(d.db, id, isSecret);
    if (!rep) throw new HttpError(404, 'No such report');
    const status = req.body?.status !== undefined ? oneOf(req.body.status, 'status', STATUSES) : undefined;
    // A note the admin can't read (it quotes a secret page) is never overwritten from here.
    if (req.body?.note !== undefined && rep.noteHidden) throw new HttpError(409, 'This note quotes a secret page; change it in that world\'s Audit log');
    const note = req.body?.note !== undefined ? str(req.body.note, 'note', { max: 2000, optional: true }) : undefined;
    setReport(d.db, rep.worldId, id, { status, note });
    d.hub.emit(rep.worldId, 'audit-report', { id, open: openCount(d.db, rep.worldId) }, gmOnly);
    res.json(getAnyReport(d.db, id, isSecret));
  });
  return r;
}

const feature: Feature = {
  id: 'auditlog',
  schema: SCHEMA + REPORTS_SCHEMA,
  settings: {
    /** Keep the log at all (on by default; notes the GM marks are kept even when off). */
    auditLog: { type: 'boolean', default: true },
    /** full keeps what each change and event carried (cleaned); light keeps only what happened, where and how it went. */
    auditLogDetail: { type: 'enum', default: 'full', values: ['full', 'light'] },
    /** problems keeps reads only when they failed or were slow; all keeps every read too (a busy table: many rows). */
    auditLogReads: { type: 'enum', default: 'problems', values: ['problems', 'all'] },
    /** A request that takes this long or longer counts as slow (a warning). */
    auditLogSlowMs: { type: 'int', default: 2000, min: 100, max: 120_000 },
    /** Who sees the flag in the corner to report a problem: everyone, only the GM, or no one. */
    auditReportButton: { type: 'enum', default: 'everyone', values: ['everyone', 'gm', 'off'] },
    /** Entries older than this many days are dropped. */
    auditLogDays: { type: 'int', default: 30, min: 1, max: 365 },
    /** Problem reports marked fixed or won't fix are dropped this many days after; open ones stay. 0 keeps them all. */
    auditReportDays: { type: 'int', default: 180, min: 0, max: 3650 },
  },
  worldMount: 'auditlog',
  worldRoutes: routes,
  adminMount: 'auditlog',
  adminRoutes,
  start: (d) => {
    wire(d);
    const unwatch = watchServer(d);
    prune(d.db); pruneReports(d.db);
    const t = setInterval(() => { try { prune(d.db); pruneReports(d.db); } catch { /* next hour */ } }, 3_600_000);
    t.unref();
    return () => { clearInterval(t); unwatch(); recorderOf(d.db).flush(); };
  },
  mcpTools: [
    {
      name: 'audit_report',
      description: 'The session audit log\'s health report for one table session (or the last ones): a verdict (clean, look, problems), errors grouped with a sample, warnings, slow requests, model calls that failed, errors in players\' apps and moments the Game Master marked. Use it to check a session went well or to find a bug. Get session ids from audit_sessions.',
      gmOnly: true, props: { session: { type: 'string', description: 'Session id; leave out for everything kept.' } },
      call: (a) => ({ method: 'GET', path: `/auditlog/report${a?.session ? `?session=${encodeURIComponent(a.session)}` : ''}` }),
    },
    {
      name: 'audit_problem_reports',
      description: 'Problem reports people sent with the flag in the corner: what they said went wrong, when, on which page, with their app\'s recent errors and the server\'s log for them. Filter by status (open, fixed, wontfix).',
      gmOnly: true, props: { status: { type: 'string', enum: [...STATUSES] } },
      call: (a) => ({ method: 'GET', path: `/auditlog/reports${a?.status ? `?status=${a.status}` : ''}` }),
    },
    {
      name: 'audit_sessions',
      description: 'Table sessions in the audit log, newest first, with how many entries, errors and warnings each has.',
      gmOnly: true, props: {},
      call: () => ({ method: 'GET', path: '/auditlog/sessions' }),
    },
    {
      name: 'audit_entries',
      description: 'Entries of the session audit log, newest first: requests, errors (with stack), model calls, GM actions, live events, app errors and notes. Filter by session, kind, level (warn = warnings and errors) or words.',
      gmOnly: true,
      props: {
        session: { type: 'string' }, kind: { type: 'string', enum: [...KINDS] }, level: { type: 'string', enum: ['warn', 'error'] },
        q: { type: 'string', description: 'Words in the name or detail' }, limit: { type: 'number', description: 'At most 200' },
      },
      call: (a) => {
        const q = new URLSearchParams();
        for (const k of ['session', 'kind', 'level', 'q']) if (a?.[k]) q.set(k, String(a[k]));
        q.set('limit', String(Math.min(200, Number(a?.limit) || 50)));
        return { method: 'GET', path: `/auditlog?${q}` };
      },
    },
  ],
};

export default feature;
