// Problem reports: anyone at the table (GM or player) presses the flag in the corner, says what went wrong, and the
// report goes to the GM with that person's recent error log: what their app saw (errors, failed calls, the pages they
// were on) and what the server logged for them in the minutes before. The GM fixes it later and marks it fixed.
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { id as newId, now, parseJson } from '../../core/util.ts';
import { clean, entries, type Entry } from './store.ts';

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

export function addReport(db: DB, r: { worldId: string; sessionId: string | null; accountId: string; role: string; category: Category; summary: string; page: string | null; client: ClientLog | null }): string {
  const id = newId('rep_');
  const server = serverSlice(db, r.worldId, r.accountId);
  run(db, 'INSERT INTO auditlog_reports (id, world_id, session_id, account_id, role, at, category, summary, page, client, server) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, r.worldId, r.sessionId, r.accountId, r.role, now(), r.category, r.summary, r.page, r.client ? JSON.stringify(clean(r.client)) : null, JSON.stringify(server));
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
  client: full ? parseJson(r.client, null) : null, server: full ? parseJson(r.server, []) : [],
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
