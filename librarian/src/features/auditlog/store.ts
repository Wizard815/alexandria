// The session audit log's store: entries in, cleaned and cut; reads, the session report and the export.
import type { DB } from '../../core/db.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { featureSetting, DEFAULT_SETTINGS, type WorldSettings } from '../../core/policy.ts';
import type { TrailEntry, TrailLevel } from '../../core/trail.ts';
import { now, parseJson } from '../../core/util.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS auditlog_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  world_id TEXT,
  session_id TEXT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  account_id TEXT,
  role TEXT,
  status INTEGER,
  ms INTEGER,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS auditlog_world_at ON auditlog_entries (world_id, at);
CREATE INDEX IF NOT EXISTS auditlog_world_session ON auditlog_entries (world_id, session_id, id);
`;

export const KINDS = ['request', 'error', 'model', 'action', 'event', 'client', 'note', 'report', 'server'] as const;
export const LEVELS: readonly TrailLevel[] = ['info', 'warn', 'error'];

/** Longest text kept in one field, and the most JSON kept for one entry's detail. */
const MAX_TEXT = 600;
const MAX_DETAIL = 4000;
/** Keys whose values are never kept: passwords, keys, tokens, pictures and sound. */
const SECRET = /pass(word)?|secret|token|api.?key|authori[sz]ation|cookie|^key$|private/i;
const BULKY = /^(data|image|picture|audio|blob|base64|dataUrl|png|jpe?g|webp|file)$/i;
/**
 * Fields that carry what someone wrote (a page, a note, a chat line). In what changes and events carry, these and any
 * long text are kept as their length only: the log must never become another copy of the world's text, least of all
 * classified text (docs/SECURITY.md), which lives only in its page.
 */
const PROSE = /^(body|markdown|md|text|content|description|notes?|summary|message|prompt|answer|reply|recap|transcript|html|lines?|gmnotes?|secret)$/i;
const SHORT_TEXT = 80;

/**
 * What the safety tools promise nobody is told (docs/SAFETY_TOOLS.md): who paused the table, who drew a line, who sent a
 * check-in without their name. These requests are kept, and shown when an older version kept them, with no name on them
 * and nothing of what was sent.
 */
const NAMELESS = /^[A-Z]+ \/+safety(\/|$)/i;
export const nameless = (e: { kind: string; name: string }): boolean => (e.kind === 'request' || e.kind === 'error') && NAMELESS.test(e.name);
const namelessDetail = (e: { kind: string; detail?: any }) => (e.kind === 'error' ? e.detail : { ...(e.detail?.write !== undefined ? { write: e.detail.write } : {}), withheld: 'the safety tools never say who' });

/** In what a player sent, the short words worth keeping: which thing, which kind, how. Never a name, a title or a search. */
const PLAIN_KEY = /(id|ids)$|^(kind|type|mode|status|visibility|level|owner|scope|board|action|decision|category|channel|format|unit|skill|ability|session|day|since|until|page|limit|sort|order)$/i;
const PLAIN = /^[\w:.-]{0,64}$/;
/**
 * What a player sent, for the GM to read: what kind of change it was, never the words. A title of an "only me" note, a chat
 * between two players or a question to their own assistant is as private as its text (docs/SECURITY.md).
 */
function wordless(v: unknown, key = ''): unknown {
  if (typeof v === 'string') return !v || /^\[\d+ chars of text\]$/.test(v) || (PLAIN_KEY.test(key) && PLAIN.test(v)) ? v : `[${v.length} chars of text]`;
  if (Array.isArray(v)) return v.map((x) => wordless(x, key));
  if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) return Object.fromEntries(Object.entries(v).slice(0, 41).map(([k, x]) => [k, SECRET.test(k) ? '[hidden]' : wordless(x, k)]));
  return v;
}
const fromPlayer = (e: { kind: string; role?: string | null }) => e.kind === 'request' && !!e.role && e.role !== 'gm';
const playerDetail = (x: any) => (x?.cut ? { cut: true } : x && typeof x === 'object' ? { ...x, ...(x.query !== undefined ? { query: wordless(x.query) } : {}), ...(x.body !== undefined ? { body: wordless(x.body) } : {}) } : x);

/**
 * A copy that is safe and small to keep: secrets replaced, long text and lists cut, depth limited. `prose`: what a
 * change or event carried, so written text is kept as its length (see PROSE); errors keep their words.
 */
export function clean(v: unknown, depth = 0, prose = false): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v === 'string') {
    if (/^data:[^;]+;base64,/.test(v)) return `[${v.slice(5, v.indexOf(';'))} ${v.length} chars]`;
    if (prose && v.length > SHORT_TEXT) return `[${v.length} chars of text]`;
    return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}… (${v.length} chars)` : v;
  }
  if (typeof v !== 'object') return v;
  // Bytes (an uploaded file) are kept as their size: never walked one by one.
  if (ArrayBuffer.isView(v)) return `[${v.byteLength} bytes]`;
  if (v instanceof ArrayBuffer) return `[${v.byteLength} bytes]`;
  if (depth >= 5) return Array.isArray(v) ? `[${v.length} items]` : '{…}';
  if (Array.isArray(v)) {
    const out = v.slice(0, 20).map((x) => clean(x, depth + 1, prose));
    if (v.length > 20) out.push(`… ${v.length - 20} more`);
    return out;
  }
  const out: Record<string, unknown> = {};
  let n = 0;
  // for...in stops at 40 keys without listing a huge object's keys first.
  for (const k in v as Record<string, unknown>) {
    if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
    if (++n > 40) { out['…'] = 'more keys'; break; }
    const x = (v as Record<string, unknown>)[k];
    if (SECRET.test(k)) out[k] = '[hidden]';
    else if (BULKY.test(k) && typeof x === 'string' && x.length > 200) out[k] = `[${x.length} chars]`;
    else if (prose && PROSE.test(k) && typeof x === 'string') out[k] = x ? `[${x.length} chars of text]` : '';
    else out[k] = clean(x, depth + 1, prose);
  }
  return out;
}

export function detailText(v: unknown, prose = false): string | null {
  if (v === undefined || v === null) return null;
  let s: string;
  try { s = JSON.stringify(clean(v, 0, prose)); } catch { return null; }
  if (s === '{}' || s === '[]') return null;
  return s.length > MAX_DETAIL ? JSON.stringify({ cut: true, start: s.slice(0, MAX_DETAIL) }) : s;
}

// ---- what a world keeps -------------------------------------------------------------------------------------------

export interface LogPrefs { on: boolean; detail: 'full' | 'light'; reads: 'problems' | 'all'; slowMs: number; days: number }

export function prefsOf(s: WorldSettings): LogPrefs {
  return {
    on: featureSetting<boolean>(s, 'auditLog') !== false,
    detail: featureSetting<string>(s, 'auditLogDetail') === 'light' ? 'light' : 'full',
    reads: featureSetting<string>(s, 'auditLogReads') === 'all' ? 'all' : 'problems',
    slowMs: Number(featureSetting<number>(s, 'auditLogSlowMs') ?? 2000) || 2000,
    days: Number(featureSetting<number>(s, 'auditLogDays') ?? 30) || 30,
  };
}

/** Event types that only say "something changed somewhere" many times a minute: kept as a count, never one by one. */
const CHATTY_EVENTS = new Set(['presence', 'transcript-partial', 'thought', 'audio-level', 'typing']);

/**
 * The writer for one database: entries wait a moment and go in together, so a busy table never waits on the log.
 * World settings and the running session are looked up at most every few seconds.
 */
export class Recorder {
  private queue: { worldId: string | null; at: string; e: TrailEntry }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private prefs = new Map<string, { p: LogPrefs; at: number }>();
  private sessions = new Map<string, { id: string | null; at: number }>();
  private chatty = new Map<string, number>();
  /** True when text repeats classified content of a page (set by wire() from the library); such detail is not kept. */
  classified: (text: string) => boolean = () => false;
  private db: DB;
  constructor(db: DB) { this.db = db; }

  prefsFor(worldId: string): LogPrefs {
    const c = this.prefs.get(worldId);
    if (c && Date.now() - c.at < 5000) return c.p;
    const row = one<{ settings: string }>(this.db, 'SELECT settings FROM worlds WHERE id = ?', worldId);
    const p = prefsOf({ ...DEFAULT_SETTINGS, ...parseJson(row?.settings, {}) } as WorldSettings);
    this.prefs.set(worldId, { p, at: Date.now() });
    return p;
  }

  /** Forget what was looked up: settings changed or a session started or ended. */
  forget(worldId: string) { this.prefs.delete(worldId); this.sessions.delete(worldId); }

  sessionOf(worldId: string): string | null {
    const c = this.sessions.get(worldId);
    if (c && Date.now() - c.at < 3000) return c.id;
    let sid: string | null = null;
    try { sid = one<{ id: string }>(this.db, 'SELECT id FROM sessionchat_sessions WHERE world_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1', worldId)?.id ?? null; } catch { /* no table chat */ }
    this.sessions.set(worldId, { id: sid, at: Date.now() });
    return sid;
  }

  /** Should this entry be kept, by the world's settings? */
  keeps(e: TrailEntry): boolean {
    if (!e.worldId) return true;
    const p = this.prefsFor(e.worldId);
    if (!p.on) return e.kind === 'note' || e.kind === 'report';
    if (e.kind === 'request') {
      const write = !!(e.detail as any)?.write;
      const problem = (e.status ?? 0) >= 400 || (e.ms ?? 0) >= p.slowMs;
      if (!write && !problem && p.reads !== 'all') return false;
      if (problem && e.level === 'info') e.level = 'warn';
    }
    return true;
  }

  add(e: TrailEntry) {
    if (e.kind === 'event' && e.worldId && CHATTY_EVENTS.has(String((e.detail as any)?.type ?? ''))) {
      const k = `${e.worldId}|${(e.detail as any).type}`;
      this.chatty.set(k, (this.chatty.get(k) ?? 0) + 1);
      return this.soon();
    }
    if (!this.keeps(e)) return;
    if (nameless(e)) e = { ...e, accountId: null, role: null, detail: namelessDetail(e) };
    if (e.worldId && this.prefsFor(e.worldId).detail === 'light' && e.kind !== 'error' && e.kind !== 'client' && e.kind !== 'note' && e.kind !== 'report' && e.level !== 'error') {
      const d = e.detail as any;
      e = { ...e, detail: d && typeof d === 'object' ? { ...(d.write !== undefined ? { write: d.write } : {}), ...(d.type ? { type: d.type } : {}), ...(d.job ? { job: d.job } : {}) } : undefined };
    }
    this.queue.push({ worldId: e.worldId, at: now(), e });
    if (this.queue.length >= 200) this.flush(); else this.soon();
  }

  private soon() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 400);
    this.timer.unref?.();
  }

  /** Detail as stored: cleaned, written text cut for changes and events, and nothing kept that repeats classified text. */
  private detailOf(e: TrailEntry): string | null {
    const t = detailText(fromPlayer(e) ? playerDetail(e.detail) : e.detail, e.kind === 'request' || e.kind === 'event' || e.kind === 'action');
    if (t && this.classified(t)) return JSON.stringify({ withheld: 'repeats classified text, which is kept only in its page' });
    return t;
  }

  /** Write what waits (reads call this first, so they see everything up to now). */
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const batch = this.queue.splice(0);
    for (const [k, n] of this.chatty) {
      const [worldId, type] = k.split('|');
      if (this.prefsFor(worldId).on) batch.push({ worldId, at: now(), e: { worldId, kind: 'event', name: `event ${type}`, detail: { type, times: n, note: 'counted, not kept one by one' } } });
    }
    this.chatty.clear();
    if (!batch.length) return;
    try {
      tx(this.db, () => {
        for (const { worldId, at, e } of batch) {
          run(this.db, 'INSERT INTO auditlog_entries (world_id, session_id, at, kind, name, level, account_id, role, status, ms, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            worldId, worldId ? this.sessionOf(worldId) : null, at, e.kind, String(e.name).slice(0, 200), e.level ?? 'info', e.accountId ?? null, e.role ?? null,
            e.status ?? null, e.ms === undefined || e.ms === null ? null : Math.round(e.ms), this.detailOf(e));
        }
      });
    } catch { /* a closed database (a test that ended) */ }
  }
}

const recorders = new WeakMap<DB, Recorder>();
export const recorderOf = (db: DB): Recorder => {
  let r = recorders.get(db);
  if (!r) recorders.set(db, (r = new Recorder(db)));
  return r;
};

/** Drop what is older than each world's keep days; server-wide entries go after 30 days. Returns rows removed. */
export function prune(db: DB): number {
  let n = 0;
  for (const w of all<{ id: string; settings: string }>(db, 'SELECT id, settings FROM worlds')) {
    const p = prefsOf({ ...DEFAULT_SETTINGS, ...parseJson(w.settings, {}) } as WorldSettings);
    n += run(db, 'DELETE FROM auditlog_entries WHERE world_id = ? AND at < ?', w.id, new Date(Date.now() - p.days * 86_400_000).toISOString());
  }
  n += run(db, 'DELETE FROM auditlog_entries WHERE world_id IS NULL AND at < ?', new Date(Date.now() - 30 * 86_400_000).toISOString());
  return n;
}

// ---- reading -------------------------------------------------------------------------------------------------------

export interface Entry { id: number; at: string; sessionId: string | null; kind: string; name: string; level: string; accountId: string | null; who: string | null; role: string | null; status: number | null; ms: number | null; detail: unknown; server: boolean }

export interface Range { worldId: string; sessionId?: string | null; from?: string | null; to?: string | null; withServer?: boolean }

/** The session's span (started to ended, or to now), for picking the server-wide entries made while it ran. */
export function sessionSpan(db: DB, worldId: string, sessionId: string): { from: string; to: string | null; title: string } | null {
  try {
    const s = one<any>(db, 'SELECT title, started_at, ended_at FROM sessionchat_sessions WHERE id = ? AND world_id = ?', sessionId, worldId);
    return s ? { from: s.started_at, to: s.ended_at, title: s.title } : null;
  } catch { return null; }
}

function where(db: DB, r: Range): { sql: string; args: unknown[] } {
  const parts: string[] = [];
  const args: unknown[] = [];
  let from = r.from ?? null;
  let to = r.to ?? null;
  if (r.sessionId) {
    const span = sessionSpan(db, r.worldId, r.sessionId);
    if (span) { from = from ?? span.from; to = to ?? span.to; }
  }
  const worldPart = r.sessionId ? '(world_id = ? AND session_id = ?)' : '(world_id = ?)';
  args.push(r.worldId);
  if (r.sessionId) args.push(r.sessionId);
  if (r.withServer) {
    const span: string[] = ['world_id IS NULL'];
    if (from) { span.push('at >= ?'); }
    if (to) { span.push('at <= ?'); }
    parts.push(`(${worldPart} OR (${span.join(' AND ')}))`);
    if (from) args.push(from);
    if (to) args.push(to);
  } else parts.push(worldPart);
  if (!r.sessionId) {
    if (from) { parts.push('at >= ?'); args.push(from); }
    if (to) { parts.push('at <= ?'); args.push(to); }
  }
  return { sql: parts.join(' AND '), args };
}

function names(db: DB, worldId: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of all<any>(db, 'SELECT a.id, a.username, a.display_name, m.character_name FROM accounts a LEFT JOIN members m ON m.account_id = a.id AND m.world_id = ?', worldId)) {
    out[m.id] = m.character_name ? `${m.display_name || m.username} (${m.character_name})` : (m.display_name || m.username);
  }
  return out;
}

function toEntry(r: any, who: Record<string, string>): Entry {
  const e: Entry = {
    id: r.id, at: r.at, sessionId: r.session_id, kind: r.kind, name: r.name, level: r.level, accountId: r.account_id,
    who: r.account_id ? who[r.account_id] ?? null : null, role: r.role, status: r.status, ms: r.ms, detail: parseJson(r.detail, null), server: r.world_id === null,
  };
  return nameless(e) ? { ...e, accountId: null, who: null, role: null, detail: namelessDetail(e) } : fromPlayer(e) ? { ...e, detail: playerDetail(e.detail) } : e;
}

export interface Filter { kind?: string | null; level?: string | null; q?: string | null; before?: number | null; after?: number | null; limit?: number }

export function entries(db: DB, r: Range, f: Filter = {}): Entry[] {
  const w = where(db, r);
  const parts = [w.sql];
  const args = [...w.args];
  if (f.kind) { parts.push('kind = ?'); args.push(f.kind); }
  if (f.level === 'warn') parts.push(`level IN ('warn', 'error')`);
  else if (f.level === 'error') parts.push(`level = 'error'`);
  if (f.q) { parts.push('(name LIKE ? OR detail LIKE ?)'); args.push(`%${f.q}%`, `%${f.q}%`); }
  if (f.before) { parts.push('id < ?'); args.push(f.before); }
  if (f.after) { parts.push('id > ?'); args.push(f.after); }
  const limit = Math.max(1, Math.min(5000, f.limit ?? 200));
  const order = f.after ? 'ASC' : 'DESC';
  const rows = all<any>(db, `SELECT * FROM auditlog_entries WHERE ${parts.join(' AND ')} ORDER BY id ${order} LIMIT ?`, ...args, limit);
  const who = names(db, r.worldId);
  return rows.map((x) => toEntry(x, who));
}

export interface SessionRow { id: string; title: string; startedAt: string; endedAt: string | null; entries: number; errors: number; warnings: number }

export function sessions(db: DB, worldId: string, limit = 30): SessionRow[] {
  let list: any[] = [];
  try { list = all<any>(db, 'SELECT id, title, started_at, ended_at FROM sessionchat_sessions WHERE world_id = ? ORDER BY started_at DESC LIMIT ?', worldId, limit); } catch { return []; }
  return list.map((s) => {
    const c = one<any>(db, `SELECT count(*) AS n, sum(CASE WHEN level = 'error' THEN 1 ELSE 0 END) AS e, sum(CASE WHEN level = 'warn' THEN 1 ELSE 0 END) AS w FROM auditlog_entries WHERE world_id = ? AND session_id = ?`, worldId, s.id);
    return { id: s.id, title: s.title, startedAt: s.started_at, endedAt: s.ended_at, entries: Number(c?.n ?? 0), errors: Number(c?.e ?? 0), warnings: Number(c?.w ?? 0) };
  });
}

// ---- the report ----------------------------------------------------------------------------------------------------

export interface Group { name: string; kind: string; count: number; firstAt: string; lastAt: string; sample: unknown; status: number | null }

export interface Report {
  verdict: 'clean' | 'look' | 'problems' | 'empty';
  lines: string[];
  from: string | null;
  to: string | null;
  total: number;
  byKind: Record<string, number>;
  byLevel: Record<string, number>;
  errors: Group[];
  warnings: Group[];
  slow: { name: string; ms: number; at: string; who: string | null }[];
  models: { job: string; calls: number; failed: number; avgMs: number; maxMs: number }[];
  events: { type: string; count: number }[];
  people: { accountId: string; who: string | null; requests: number; problems: number }[];
  notes: { at: string; text: string; who: string | null }[];
  /** Problem reports people sent (the flag in the corner) in this span. */
  reports: { id: string; at: string; who: string | null; summary: string; status: string; category: string }[];
}

function group(rows: Entry[]): Group[] {
  const m = new Map<string, Group>();
  for (const r of rows) {
    const k = `${r.kind}|${r.name}|${r.status ?? ''}`;
    const g = m.get(k);
    if (g) { g.count++; if (r.at < g.firstAt) g.firstAt = r.at; if (r.at > g.lastAt) { g.lastAt = r.at; } }
    else m.set(k, { name: r.name, kind: r.kind, count: 1, firstAt: r.at, lastAt: r.at, sample: r.detail, status: r.status });
  }
  return [...m.values()].sort((a, b) => b.count - a.count || (a.lastAt < b.lastAt ? 1 : -1)).slice(0, 30);
}

export function report(db: DB, r: Range): Report {
  const rows = entries(db, r, { limit: 5000 });
  const byKind: Record<string, number> = {};
  const byLevel: Record<string, number> = { info: 0, warn: 0, error: 0 };
  for (const x of rows) { byKind[x.kind] = (byKind[x.kind] ?? 0) + 1; byLevel[x.level] = (byLevel[x.level] ?? 0) + 1; }
  const errors = group(rows.filter((x) => x.level === 'error' && x.kind !== 'request'));
  // A failed request also wrote an 'error' entry with the stack when it was a crash; list the request only when it was not.
  const crashKeys = new Set(rows.filter((x) => x.kind === 'error').map((x) => x.name));
  errors.push(...group(rows.filter((x) => x.level === 'error' && x.kind === 'request' && !crashKeys.has(x.name))));
  errors.sort((a, b) => b.count - a.count);
  const warnings = group(rows.filter((x) => x.level === 'warn'));
  const slow = rows.filter((x) => x.kind === 'request' && x.ms !== null).sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0)).slice(0, 10)
    .filter((x) => (x.ms ?? 0) >= 1000).map((x) => ({ name: x.name, ms: x.ms!, at: x.at, who: x.who }));
  const mj = new Map<string, { job: string; calls: number; failed: number; total: number; maxMs: number }>();
  for (const x of rows.filter((y) => y.kind === 'model')) {
    const job = String((x.detail as any)?.job ?? x.name.split(' ')[0]);
    const g = mj.get(job) ?? { job, calls: 0, failed: 0, total: 0, maxMs: 0 };
    g.calls++; if (x.level === 'error') g.failed++; g.total += x.ms ?? 0; g.maxMs = Math.max(g.maxMs, x.ms ?? 0);
    mj.set(job, g);
  }
  const ev = new Map<string, number>();
  for (const x of rows.filter((y) => y.kind === 'event')) { const t = String((x.detail as any)?.type ?? x.name.replace(/^event /, '')); ev.set(t, (ev.get(t) ?? 0) + Number((x.detail as any)?.times ?? 1)); }
  const pp = new Map<string, { accountId: string; who: string | null; requests: number; problems: number }>();
  for (const x of rows.filter((y) => y.kind === 'request' && y.accountId)) {
    const g = pp.get(x.accountId!) ?? { accountId: x.accountId!, who: x.who, requests: 0, problems: 0 };
    g.requests++; if (x.level !== 'info') g.problems++;
    pp.set(x.accountId!, g);
  }
  const reports = rows.filter((x) => x.kind === 'report').map((x) => {
    const rid = String((x.detail as any)?.reportId ?? '');
    const row = rid ? one<any>(db, 'SELECT summary, status, category FROM auditlog_reports WHERE id = ? AND world_id = ?', rid, r.worldId) : undefined;
    return { id: rid, at: x.at, who: x.who, summary: row?.summary ?? x.name.replace(/^report: /, ''), status: row?.status ?? 'open', category: row?.category ?? 'bug' };
  });
  const notes = rows.filter((x) => x.kind === 'note').map((x) => ({ at: x.at, text: String((x.detail as any)?.text ?? x.name), who: x.who })).reverse();
  const nErr = errors.reduce((s, g) => s + g.count, 0);
  const nWarn = warnings.reduce((s, g) => s + g.count, 0);
  const models = [...mj.values()].map((g) => ({ job: g.job, calls: g.calls, failed: g.failed, avgMs: g.calls ? Math.round(g.total / g.calls) : 0, maxMs: g.maxMs })).sort((a, b) => b.calls - a.calls);
  const lines: string[] = [];
  if (!rows.length) lines.push('Nothing was logged in this span.');
  else {
    lines.push(nErr ? `${nErr} error${nErr === 1 ? '' : 's'} in ${errors.length} kind${errors.length === 1 ? '' : 's'}: worst is "${errors[0].name}" (${errors[0].count}×).` : 'No errors.');
    if (nWarn) lines.push(`${nWarn} warning${nWarn === 1 ? '' : 's'} (refused, not found, or slow): most often "${warnings[0].name}".`);
    const failedModels = models.filter((m) => m.failed);
    if (failedModels.length) lines.push(`Model calls failed: ${failedModels.map((m) => `${m.job} ${m.failed} of ${m.calls}`).join(', ')}.`);
    else if (models.length) lines.push(`Every model call answered (${models.reduce((s, m) => s + m.calls, 0)} calls).`);
    const client = byKind.client ?? 0;
    if (client) lines.push(`${client} error${client === 1 ? '' : 's'} in someone's app (browser or phone).`);
    if (slow.length) lines.push(`Slowest: ${slow[0].name} took ${(slow[0].ms / 1000).toFixed(1)} s.`);
    if (notes.length) lines.push(`${notes.length} moment${notes.length === 1 ? '' : 's'} marked by the GM.`);
    const open = reports.filter((x) => x.status === 'open').length;
    if (reports.length) lines.push(`${reports.length} problem report${reports.length === 1 ? '' : 's'} from the table${open ? ` (${open} still open)` : ''}.`);
  }
  const verdict: Report['verdict'] = !rows.length ? 'empty' : nErr || (byKind.client ?? 0) ? 'problems' : nWarn || notes.length || reports.length ? 'look' : 'clean';
  return {
    verdict, lines, from: rows.at(-1)?.at ?? null, to: rows[0]?.at ?? null, total: rows.length, byKind, byLevel, errors, warnings, slow, models,
    events: [...ev.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count).slice(0, 25),
    people: [...pp.values()].sort((a, b) => b.requests - a.requests), notes, reports,
  };
}

/** A bug report to read or hand to someone who will fix it: the report, then every problem with its detail. */
export function markdown(db: DB, r: Range, meta: { world: string; title: string; version: string }): string {
  const rep = report(db, r);
  const out: string[] = [`# Audit log: ${meta.title}`, '', `World: ${meta.world} · Alexandria ${meta.version} · ${rep.from ?? '?'} to ${rep.to ?? '?'}`, '', `**Verdict: ${rep.verdict}**`, ''];
  for (const l of rep.lines) out.push(`- ${l}`);
  const section = (title: string, gs: Group[]) => {
    if (!gs.length) return;
    out.push('', `## ${title}`, '');
    for (const g of gs) {
      out.push(`### ${g.name} (${g.kind}${g.status ? `, ${g.status}` : ''}) × ${g.count}`, '', `First ${g.firstAt}, last ${g.lastAt}`, '');
      if (g.sample) out.push('```json', JSON.stringify(g.sample, null, 2).slice(0, 2500), '```', '');
    }
  };
  section('Errors', rep.errors);
  section('Warnings', rep.warnings);
  if (rep.models.length) { out.push('', '## Model calls', '', '| Job | Calls | Failed | Avg ms | Max ms |', '| --- | --- | --- | --- | --- |'); for (const m of rep.models) out.push(`| ${m.job} | ${m.calls} | ${m.failed} | ${m.avgMs} | ${m.maxMs} |`); }
  if (rep.slow.length) { out.push('', '## Slowest requests', ''); for (const s of rep.slow) out.push(`- ${s.at} ${s.name}: ${s.ms} ms${s.who ? ` (${s.who})` : ''}`); }
  if (rep.notes.length) { out.push('', '## Moments the GM marked', ''); for (const n of rep.notes) out.push(`- ${n.at}: ${n.text}`); }
  if (rep.reports.length) { out.push('', '## Problem reports', ''); for (const p of rep.reports) out.push(`- ${p.at} [${p.status}] ${p.who ?? 'someone'}: ${p.summary.replace(/\s+/g, ' ').slice(0, 300)}`); }
  const around = entries(db, r, { level: 'warn', limit: 300 }).reverse();
  if (around.length) { out.push('', '## Every problem, in order', ''); for (const e of around) out.push(`- ${e.at} [${e.level}] ${e.kind} ${e.name}${e.status ? ` → ${e.status}` : ''}${e.ms ? ` (${e.ms} ms)` : ''}${e.who ? ` by ${e.who}` : ''}`); }
  return out.join('\n') + '\n';
}
