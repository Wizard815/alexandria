// Problem reports: anyone at the table (GM or player) presses the flag in the corner, says what went wrong, and the
// report goes to the GM with that person's recent error log: what their app saw (errors, failed calls, the pages they
// were on) and what the server logged for them in the minutes before. The GM fixes it later and marks it fixed.
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { id as newId, now, parseJson } from '../../core/util.ts';
import { featureSetting, DEFAULT_SETTINGS, type WorldSettings } from '../../core/policy.ts';
import { clean, entries, nameless, type Entry } from './store.ts';

export const REPORTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS auditlog_reports (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  session_id TEXT,
  account_id TEXT,
  role TEXT,
  at TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'bug',
  summary TEXT NOT NULL,
  page TEXT,
  client TEXT,
  server TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS auditlog_reports_world ON auditlog_reports (world_id, status, at);
`;

export const CATEGORIES = ['bug', 'slow', 'wrong', 'idea', 'other'] as const;
export type Category = typeof CATEGORIES[number];
export const STATUSES = ['open', 'fixed', 'wontfix'] as const;
export const CATEGORY_LABEL: Record<Category, string> = { bug: 'Something broke', slow: 'Slow or stuck', wrong: 'Wrong information', idea: 'Idea', other: 'Other' };

/** What a person's app sends with a report: its own recent errors, failed calls and pages (cut and cleaned). */
export interface ClientLog { recent?: unknown[]; pages?: unknown[]; screen?: string; app?: string; version?: string; online?: boolean }

export interface Report {
  id: string; at: string; sessionId: string | null; accountId: string | null; who: string | null; role: string | null;
  category: Category; summary: string; page: string | null; status: string; note: string; updatedAt: string | null;
  client: ClientLog | null; server: Entry[];
}

/** How far back the server-side part of a report looks, and how much of it is kept. */
const SERVER_WINDOW_MS = 15 * 60_000;
const SERVER_MAX = 40;

/** The person's own entries before the report: their problems first, then what they did, newest first. */
export function serverSlice(db: DB, worldId: string, accountId: string): Entry[] {
  const from = new Date(Date.now() - SERVER_WINDOW_MS).toISOString();
  const mine = entries(db, { worldId, from }, { limit: 500 }).filter((e) => e.accountId === accountId && e.kind !== 'report');
  const problems = mine.filter((e) => e.level !== 'info');
  const rest = mine.filter((e) => e.level === 'info');
  return [...problems, ...rest].slice(0, SERVER_MAX).sort((a, b) => b.id - a.id);
}

/** A report names its sender, so it never carries what the safety tools promise not to tell (a Pause that failed on their screen). */
function withoutSafety(c: ClientLog): ClientLog {
  if (!Array.isArray(c.recent)) return c;
  return { ...c, recent: c.recent.filter((x: any) => !nameless({ kind: 'request', name: `${String(x?.method ?? 'GET')} ${String(x?.path ?? '').replace(/^\/api\/worlds\/[^/]+/, '')}` })) };
}

export function addReport(db: DB, r: { worldId: string; sessionId: string | null; accountId: string; role: string; category: Category; summary: string; page: string | null; client: ClientLog | null }): string {
  const id = newId('rep_');
  const server = serverSlice(db, r.worldId, r.accountId);
  run(db, 'INSERT INTO auditlog_reports (id, world_id, session_id, account_id, role, at, category, summary, page, client, server) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, r.worldId, r.sessionId, r.accountId, r.role, now(), r.category, r.summary, r.page, r.client ? JSON.stringify(clean(withoutSafety(r.client))) : null, JSON.stringify(server));
  return id;
}

function names(db: DB, worldId: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of all<any>(db, 'SELECT a.id, a.username, a.display_name, m.character_name FROM accounts a JOIN members m ON m.account_id = a.id AND m.world_id = ?', worldId)) {
    out[m.id] = m.character_name ? `${m.display_name || m.username} (${m.character_name})` : (m.display_name || m.username);
  }
  return out;
}

const toReport = (r: any, who: Record<string, string>, full: boolean): Report => ({
  id: r.id, at: r.at, sessionId: r.session_id, accountId: r.account_id, who: r.account_id ? who[r.account_id] ?? null : null, role: r.role,
  category: r.category, summary: r.summary, page: r.page, status: r.status, note: r.note, updatedAt: r.updated_at,
  client: full ? parseJson(r.client, null) : null, server: full ? parseJson<Entry[]>(r.server, []).filter((e) => !nameless(e)) : [],
});

export function listReports(db: DB, worldId: string, opts: { status?: string | null; sessionId?: string | null; limit?: number } = {}): Report[] {
  const parts = ['world_id = ?'];
  const args: unknown[] = [worldId];
  if (opts.status) { parts.push('status = ?'); args.push(opts.status); }
  if (opts.sessionId) { parts.push('session_id = ?'); args.push(opts.sessionId); }
  const who = names(db, worldId);
  return all<any>(db, `SELECT * FROM auditlog_reports WHERE ${parts.join(' AND ')} ORDER BY at DESC LIMIT ?`, ...args, Math.min(500, opts.limit ?? 100)).map((r) => toReport(r, who, true));
}

export function getReport(db: DB, worldId: string, id: string): Report | null {
  const r = one<any>(db, 'SELECT * FROM auditlog_reports WHERE id = ? AND world_id = ?', id, worldId);
  return r ? toReport(r, names(db, worldId), true) : null;
}

export function setReport(db: DB, worldId: string, id: string, patch: { status?: string; note?: string }): boolean {
  const r = one<any>(db, 'SELECT status, note FROM auditlog_reports WHERE id = ? AND world_id = ?', id, worldId);
  if (!r) return false;
  run(db, 'UPDATE auditlog_reports SET status = ?, note = ?, updated_at = ? WHERE id = ?', patch.status ?? r.status, patch.note ?? r.note, now(), id);
  return true;
}

/** Days a closed report (fixed or won't fix) is kept after it was closed; 0 keeps them all. Open reports always stay. */
export function reportDays(s: WorldSettings): number {
  const n = Number(featureSetting<number>(s, 'auditReportDays') ?? 180);
  return Number.isFinite(n) && n >= 0 ? n : 180;
}

/** Drop closed reports whose world keeps them for fewer days than they have been closed. Open reports are never dropped. */
export function pruneReports(db: DB): number {
  let n = 0;
  for (const w of all<{ id: string; settings: string }>(db, 'SELECT id, settings FROM worlds')) {
    const days = reportDays({ ...DEFAULT_SETTINGS, ...parseJson(w.settings, {}) } as WorldSettings);
    if (!days) continue;
    const before = new Date(Date.now() - days * 86_400_000).toISOString();
    n += run(db, `DELETE FROM auditlog_reports WHERE world_id = ? AND status != 'open' AND COALESCE(updated_at, at) < ?`, w.id, before);
  }
  return n;
}

// ---- every world, for the server's admin -----------------------------------------------------------------------------

/** A report as an admin sees it: which world it came from, and nothing that quotes a secret page (see guardReport). */
export interface AdminReport extends Report { worldId: string; world: string; hidden: boolean; noteHidden: boolean }

const HIDDEN = '[Hidden: this quotes a secret page. Read it in that world\'s Audit log.]';

/**
 * An admin is not always the GM of the world a report came from, so classified text stays in its page: a summary or
 * note that quotes one is replaced, and app or server lines that quote one are dropped (docs/AUDIT_LOG.md).
 */
export function guardReport(r: Report, isSecret: (text: string) => boolean): Report & { hidden: boolean; noteHidden: boolean } {
  const summaryHidden = isSecret(r.summary);
  const noteHidden = !!r.note && isSecret(r.note);
  const keep = (x: unknown) => !isSecret(typeof x === 'string' ? x : JSON.stringify(x) ?? '');
  const client = r.client ? { ...r.client, recent: Array.isArray(r.client.recent) ? r.client.recent.filter(keep) : r.client.recent } : null;
  return { ...r, summary: summaryHidden ? HIDDEN : r.summary, note: noteHidden ? HIDDEN : r.note, client, server: r.server.filter(keep), hidden: summaryHidden || noteHidden, noteHidden };
}

export interface WorldReports { id: string; name: string; open: number; total: number }

/** Each world that has reports, with how many are open. */
export function reportWorlds(db: DB): WorldReports[] {
  return all<any>(db, `SELECT w.id, w.name, sum(CASE WHEN r.status = 'open' THEN 1 ELSE 0 END) AS open, count(r.id) AS total
    FROM auditlog_reports r JOIN worlds w ON w.id = r.world_id GROUP BY w.id ORDER BY open DESC, w.name`)
    .map((w) => ({ id: w.id, name: w.name, open: Number(w.open), total: Number(w.total) }));
}

/** Reports from every world, newest first (or one world's), guarded for the admin. */
export function listAllReports(db: DB, isSecret: (text: string) => boolean, opts: { status?: string | null; worldId?: string | null; limit?: number } = {}): AdminReport[] {
  const parts = ['1 = 1'];
  const args: unknown[] = [];
  if (opts.status) { parts.push('r.status = ?'); args.push(opts.status); }
  if (opts.worldId) { parts.push('r.world_id = ?'); args.push(opts.worldId); }
  const who = new Map<string, Record<string, string>>();
  const namesOf = (w: string) => { if (!who.has(w)) who.set(w, names(db, w)); return who.get(w)!; };
  return all<any>(db, `SELECT r.*, w.name AS world_name FROM auditlog_reports r JOIN worlds w ON w.id = r.world_id WHERE ${parts.join(' AND ')} ORDER BY r.at DESC LIMIT ?`, ...args, Math.min(500, opts.limit ?? 100))
    .map((r) => ({ ...guardReport(toReport(r, namesOf(r.world_id), true), isSecret), worldId: r.world_id, world: r.world_name }));
}

/** One report from any world, guarded for the admin. */
export function getAnyReport(db: DB, id: string, isSecret: (text: string) => boolean): AdminReport | null {
  const r = one<any>(db, 'SELECT r.*, w.name AS world_name FROM auditlog_reports r JOIN worlds w ON w.id = r.world_id WHERE r.id = ?', id);
  return r ? { ...guardReport(toReport(r, names(db, r.world_id), true), isSecret), worldId: r.world_id, world: r.world_name } : null;
}

export const openCount = (db: DB, worldId: string): number => Number(one<{ n: number }>(db, `SELECT count(*) AS n FROM auditlog_reports WHERE world_id = ? AND status = 'open'`, worldId)?.n ?? 0);

/** One report as text to fix from: what the person said, then their app's log and the server's. */
export function reportMarkdown(r: Report, world: string): string {
  const out = [
    `# Problem report: ${CATEGORY_LABEL[r.category] ?? r.category}`, '',
    `World: ${world} · From: ${r.who ?? 'someone'} (${r.role ?? '?'}) · ${r.at}${r.page ? ` · Page: ${r.page}` : ''} · Status: ${r.status}`, '',
    '## What they said', '', r.summary, '',
  ];
  if (r.note) out.push('## GM note', '', r.note, '');
  const c = r.client;
  if (c) {
    out.push('## Their app', '');
    if (c.screen || c.app || c.version) out.push(`${[c.app, c.version, c.screen, c.online === false ? 'offline' : ''].filter(Boolean).join(' · ')}`, '');
    const pages = Array.isArray(c.pages) ? c.pages : [];
    if (pages.length) out.push(`Pages before: ${pages.map((p: any) => (typeof p === 'object' && p ? p.path : p)).join(' → ')}`, '');
    const recent = Array.isArray(c.recent) ? c.recent : [];
    if (recent.length) { out.push('```json', JSON.stringify(recent, null, 2).slice(0, 6000), '```', ''); } else out.push('No errors in their app before the report.', '');
  }
  out.push('## Server log for them (15 minutes before)', '');
  if (!r.server.length) out.push('Nothing logged for them.');
  for (const e of r.server) out.push(`- ${e.at} [${e.level}] ${e.kind} ${e.name}${e.status ? ` → ${e.status}` : ''}${e.ms ? ` (${e.ms} ms)` : ''}${e.level !== 'info' && e.detail ? `\n  \`${JSON.stringify(e.detail).slice(0, 400)}\`` : ''}`);
  return out.join('\n') + '\n';
}
