// Handwriting intake: the tables, files on disk, versions, who may see what, and how a set of pages becomes a library
// page (a GM's) or stays the owner's own notes (a player's).
//
// Who sees what:
// - A GM's document (an upload, a library folder, the watched folder) is GM-only (`level` gm) until the GM makes the
//   whole thing player-visible (`party`), or ticks single lines on a gm one: the library page is then party-level and
//   every other line sits in a <!-- gm --> block, so the player copy the library builds has only the ticked lines.
//   `classified` pages are never sent to any model (the owner types them).
// - A player's document is theirs alone (`share` me): not the GM, not other players. `gm` sends it to the GM (read
//   only); `party` also saves it as a party page in the library. Nothing of the GM's is ever put in it.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { safePagePath } from '../../core/library.ts';
import type { Viewer } from '../../core/policy.ts';
import { HttpError, id as newId, now } from '../../core/util.ts';
import { names } from '../../routes/_shared.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS handwriting_docs (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gm INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT 'upload',
  source_id TEXT,
  source_path TEXT,
  source_stamp TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  level TEXT NOT NULL DEFAULT 'gm',
  share TEXT NOT NULL DEFAULT 'me',
  session_id TEXT,
  session_how TEXT,
  doc_date TEXT,
  feeds_log INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  page_id TEXT,
  saved_at TEXT,
  saved_version INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS handwriting_docs_world ON handwriting_docs (world_id, owner_id);
CREATE TABLE IF NOT EXISTS handwriting_versions (
  doc_id TEXT NOT NULL REFERENCES handwriting_docs(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  file TEXT,
  hash TEXT NOT NULL,
  pages INTEGER NOT NULL,
  changed TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  PRIMARY KEY (doc_id, n)
);
CREATE TABLE IF NOT EXISTS handwriting_pages (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES handwriting_docs(id) ON DELETE CASCADE,
  world_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  n INTEGER NOT NULL,
  hash TEXT NOT NULL,
  src TEXT,
  src_kind TEXT,
  image TEXT,
  mime TEXT,
  turn INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  text TEXT,
  edited TEXT,
  visible TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  read_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  UNIQUE (doc_id, version, n)
);
CREATE INDEX IF NOT EXISTS handwriting_pages_status ON handwriting_pages (status);
CREATE TABLE IF NOT EXISTS handwriting_sources (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  source_id TEXT,
  folder TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  by_id TEXT,
  last_scan_at TEXT,
  last_error TEXT,
  files INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS handwriting_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  owner_id TEXT,
  gm INTEGER NOT NULL DEFAULT 0,
  doc_id TEXT,
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS handwriting_log_world ON handwriting_log (world_id, id);
`;

export type Status = 'pending' | 'reading' | 'review' | 'done' | 'failed' | 'waiting';
export const LEVELS = ['gm', 'party', 'classified'] as const;
export const SHARES = ['me', 'gm', 'party'] as const;

export interface Doc {
  id: string; world_id: string; owner_id: string; gm: number; title: string; kind: 'pdf' | 'photos'; file_name: string; origin: string;
  source_id: string | null; source_path: string | null; source_stamp: string | null; version: number; level: string; share: string;
  session_id: string | null; session_how: string | null; doc_date: string | null; feeds_log: number; enabled: number; note: string;
  page_id: string | null; saved_at: string | null; saved_version: number | null; created_at: string; updated_at: string;
}
export interface Page {
  id: string; doc_id: string; world_id: string; version: number; n: number; hash: string; src: string | null; src_kind: string | null;
  image: string | null; mime: string | null; turn: number; status: Status; error: string | null; text: string | null; edited: string | null;
  visible: string; model: string | null; read_at: string | null; attempts: number;
}

// ---- files ----------------------------------------------------------------------------------------

export const docDir = (d: Deps, worldId: string, docId: string) => {
  if (!d.dataDir) throw new HttpError(503, 'This server has no data folder (ALX_DATA_DIR) to keep handwriting in');
  return path.join(d.dataDir, 'handwriting', worldId, docId);
};
export const fileOf = (d: Deps, doc: Pick<Doc, 'world_id' | 'id'>, name: string) => path.join(docDir(d, doc.world_id, doc.id), path.basename(name));
export const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

// ---- access ---------------------------------------------------------------------------------------

/**
 * May this viewer read the document? A GM reads the GM's documents and what a player sent them or shared; a player
 * reads only their own. A model asking for the GM (MCP, the assistant's tools) never gets a classified one.
 */
export function canRead(doc: Doc, v: Viewer): boolean {
  if (v.role === 'gm') {
    if (doc.gm) return !(v.audience && doc.level === 'classified');
    return doc.share === 'gm' || doc.share === 'party';
  }
  return v.role === 'player' && !doc.gm && doc.owner_id === v.accountId;
}
/** May this viewer change it? Only its owner side: the GM for a GM's document, the player for their own. */
export function canWrite(doc: Doc, v: Viewer): boolean {
  if (v.audience) return false;
  return v.role === 'gm' ? doc.gm === 1 : v.role === 'player' && !doc.gm && doc.owner_id === v.accountId;
}

export function docFor(d: Deps, worldId: string, id: unknown, v: Viewer, write = false): Doc {
  const doc = one<Doc>(d.db, 'SELECT * FROM handwriting_docs WHERE id = ? AND world_id = ?', String(id ?? ''), worldId);
  if (!doc || !canRead(doc, v) || (write && !canWrite(doc, v))) throw new HttpError(404, 'Not found');
  return doc;
}

/** Who gets a live event about a document: the same people who may read it. */
export const audienceOf = (doc: Doc) => (v: Viewer) => canRead(doc, { ...v, audience: undefined });

// ---- log ------------------------------------------------------------------------------------------

export function log(d: Deps, doc: Pick<Doc, 'world_id' | 'owner_id' | 'gm' | 'id'> | { world_id: string; owner_id: string | null; gm: number; id: null }, message: string, level: 'info' | 'error' = 'info') {
  run(d.db, 'INSERT INTO handwriting_log (world_id, owner_id, gm, doc_id, level, message, at) VALUES (?, ?, ?, ?, ?, ?, ?)', doc.world_id, doc.owner_id, doc.gm, doc.id, level, message.slice(0, 500), now());
  // Keep the last 2000 lines per world.
  run(d.db, 'DELETE FROM handwriting_log WHERE world_id = ? AND id <= (SELECT id FROM handwriting_log WHERE world_id = ? ORDER BY id DESC LIMIT 1 OFFSET 2000)', doc.world_id, doc.world_id);
}

/** The log lines this viewer may read: a GM the GM side's, a player their own. */
export function logFor(d: Deps, worldId: string, v: Viewer, docId?: string) {
  const rows = v.role === 'gm'
    ? all<any>(d.db, `SELECT * FROM handwriting_log WHERE world_id = ? AND gm = 1 ${docId ? 'AND doc_id = ?' : ''} ORDER BY id DESC LIMIT 200`, worldId, ...(docId ? [docId] : []))
    : all<any>(d.db, `SELECT * FROM handwriting_log WHERE world_id = ? AND gm = 0 AND owner_id = ? ${docId ? 'AND doc_id = ?' : ''} ORDER BY id DESC LIMIT 200`, worldId, v.accountId, ...(docId ? [docId] : []));
  return rows.map((r) => ({ at: r.at, level: r.level, docId: r.doc_id, message: r.message }));
}

// ---- pages ----------------------------------------------------------------------------------------

export const pagesOf = (d: Deps, doc: Pick<Doc, 'id' | 'version'>, version = doc.version) =>
  all<Page>(d.db, 'SELECT * FROM handwriting_pages WHERE doc_id = ? AND version = ? ORDER BY n', doc.id, version);

/** The page's text: the owner's fix when there is one, else what Oracle read. */
export const textOf = (p: Pick<Page, 'edited' | 'text'>) => (p.edited ?? p.text ?? '');
export const unsure = (t: string) => (t.match(/\[\?\]/g) ?? []).length;
export const visibleLines = (p: Pick<Page, 'visible'>): number[] => {
  try { const v = JSON.parse(p.visible); return Array.isArray(v) ? v.filter((x) => Number.isInteger(x) && x >= 0) : []; } catch { return []; }
};

/** The state of a document from its pages. */
export function docStatus(pages: Pick<Page, 'status'>[], doc: Pick<Doc, 'saved_version' | 'version'>): Status {
  const has = (s: Status) => pages.some((p) => p.status === s);
  if (has('reading')) return 'reading';
  if (has('pending')) return 'pending';
  if (has('failed')) return 'failed';
  if (has('waiting')) return 'waiting';
  if (has('review') || doc.saved_version !== doc.version) return 'review';
  return 'done';
}

export interface NewPage { n: number; hash: string; src: string | null; srcKind: string | null; image?: string | null; mime?: string | null }

/**
 * Adds a version: pages whose fingerprint matches the same page of the version before keep what was read and fixed
 * (and their picture); the others are read again. Returns the page numbers that will be read.
 */
export function addVersion(d: Deps, doc: Doc, v: { file: string | null; hash: string; pages: NewPage[]; note?: string }): number[] {
  const prev = one<any>(d.db, 'SELECT MAX(n) AS n FROM handwriting_versions WHERE doc_id = ?', doc.id)?.n as number | null;
  const n = (prev ?? 0) + 1;
  const old = prev ? new Map(pagesOf(d, doc, prev).map((p) => [p.n, p])) : new Map<number, Page>();
  const changed: number[] = [];
  for (const p of v.pages) {
    const was = old.get(p.n);
    const same = !!was && was.hash === p.hash && was.status !== 'failed';
    if (!same) changed.push(p.n);
    run(d.db, `INSERT INTO handwriting_pages (id, doc_id, world_id, version, n, hash, src, src_kind, image, mime, turn, status, error, text, edited, visible, model, read_at, attempts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId('hwp_'), doc.id, doc.world_id, n, p.n, p.hash, p.src, p.srcKind,
      same ? was!.image : p.image ?? null, same ? was!.mime : p.mime ?? null, same ? was!.turn : 0,
      same ? (was!.status === 'done' ? 'done' : was!.status === 'reading' ? 'pending' : was!.status) : 'pending', same ? was!.error : null,
      same ? was!.text : null, same ? was!.edited : null, same ? was!.visible : '[]', same ? was!.model : null, same ? was!.read_at : null, 0);
  }
  run(d.db, 'INSERT INTO handwriting_versions (doc_id, n, file, hash, pages, changed, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', doc.id, n, v.file, v.hash, v.pages.length, JSON.stringify(changed), v.note ?? '', now());
  run(d.db, 'UPDATE handwriting_docs SET version = ?, updated_at = ? WHERE id = ?', n, now(), doc.id);
  doc.version = n;
  return changed;
}

export const versionsOf = (d: Deps, docId: string) =>
  all<any>(d.db, 'SELECT n, pages, changed, note, at FROM handwriting_versions WHERE doc_id = ? ORDER BY n DESC', docId)
    .map((v) => ({ n: v.n, pages: v.pages, changed: JSON.parse(v.changed || '[]'), note: v.note, at: v.at }));

// ---- sessions -------------------------------------------------------------------------------------

/** The game session nearest the date the notes were written (within two days), or null. */
export function guessSession(d: Deps, worldId: string, date: string | null): string | null {
  if (!date) return null;
  const t = Date.parse(date);
  if (Number.isNaN(t)) return null;
  const rows = all<any>(d.db, "SELECT id, starts_at, ends_at FROM cal_sessions WHERE world_id = ? AND status != 'cancelled'", worldId);
  let best: { id: string; gap: number } | null = null;
  for (const s of rows) {
    const a = Date.parse(s.starts_at), b = Date.parse(s.ends_at) || a;
    const gap = t >= a && t <= b ? 0 : Math.min(Math.abs(t - a), Math.abs(t - b));
    if (gap <= 2 * 86_400_000 && (!best || gap < best.gap)) best = { id: s.id, gap };
  }
  return best?.id ?? null;
}

export function sessionInfo(d: Deps, worldId: string, sid: string | null) {
  if (!sid) return null;
  const s = one<any>(d.db, 'SELECT id, title, starts_at FROM cal_sessions WHERE id = ? AND world_id = ?', sid, worldId);
  return s ? { id: s.id, title: s.title, startsAt: s.starts_at } : null;
}

// ---- the library page -----------------------------------------------------------------------------

/** Written text never opens or closes a hidden block, or starts a hidden comment, by accident. */
export const safeLine = (s: string) => s.replace(/<!--/g, '<\\!--').replace(/-->/g, '--\\>').replace(/%%/g, '%\\%');

/** The Markdown of a set of pages: `## Page N` sections; on a gm document with ticked lines, the rest in GM blocks. */
export function composeBody(pages: Pick<Page, 'n' | 'text' | 'edited' | 'visible'>[], mode: 'all' | 'lines' | 'none'): string {
  const out: string[] = [];
  for (const p of pages) {
    const lines = textOf(p).replace(/\r\n?/g, '\n').split('\n').map(safeLine);
    const empty = !lines.join('').trim();
    if (mode !== 'lines') { out.push(`## Page ${p.n}`, '', empty ? '_Nothing was read on this page yet._' : lines.join('\n'), ''); continue; }
    const vis = new Set(visibleLines(p));
    if (empty || !lines.some((_l, i) => vis.has(i))) { out.push('<!-- gm -->', `## Page ${p.n}`, '', lines.join('\n'), '<!-- /gm -->', ''); continue; }
    out.push(`## Page ${p.n}`, '');
    let hidden: string[] = [];
    const flush = () => { if (hidden.length) { out.push('<!-- gm -->', ...hidden, '<!-- /gm -->'); hidden = []; } };
    lines.forEach((l, i) => { if (vis.has(i)) { flush(); out.push(l); } else hidden.push(l); });
    flush();
    out.push('');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : null);

function frontmatter(d: Deps, doc: Doc, pages: Page[]) {
  const s = sessionInfo(d, doc.world_id, doc.session_id);
  const models = [...new Set(pages.map((p) => p.model).filter(Boolean))];
  return {
    source: doc.file_name || doc.title,
    method: models.length ? `Oracle (${models.join(', ')})` : 'typed',
    date: day(doc.doc_date) ?? day(doc.created_at),
    tags: ['handwriting'],
    handwriting: doc.id,
    ...(s ? { session: `${s.title} (${day(s.startsAt)})` } : {}),
  };
}

function uniquePath(d: Deps, worldId: string, want: string, keepId: string | null): string {
  const base = want.replace(/\.md$/i, '');
  for (let i = 1; i < 100; i++) {
    const p = safePagePath(`${base}${i > 1 ? ` (${i})` : ''}.md`);
    const pg = one<any>(d.db, 'SELECT id FROM pages WHERE world_id = ? AND path = ?', worldId, p);
    if (!pg || pg.id === keepId) return p;
  }
  return safePagePath(`${base} ${newId()}.md`);
}
const cleanTitle = (t: string) => t.replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Handwritten notes';

/** The level a GM document's library page has. */
export function gmPageMode(doc: Doc, pages: Page[]): { visibility: string; mode: 'all' | 'lines' | 'none' } {
  if (doc.level === 'classified') return { visibility: 'classified', mode: 'none' };
  if (doc.level === 'party') return { visibility: 'party', mode: 'all' };
  return pages.some((p) => visibleLines(p).length) ? { visibility: 'party', mode: 'lines' } : { visibility: 'gm', mode: 'none' };
}

/**
 * Saves the document where it belongs: a GM's as a library page (its level, or line by line); a player's shared with
 * the party as a party page under Handwriting/<character>/; a player's own (or sent to the GM) nowhere but here.
 */
export function publish(d: Deps, doc: Doc, by: string): { pageId: string | null; path: string | null } {
  const pages = pagesOf(d, doc);
  const existing = doc.page_id ? one<any>(d.db, 'SELECT id, path FROM pages WHERE id = ? AND world_id = ?', doc.page_id, doc.world_id) : null;
  if (!doc.gm && doc.share !== 'party') {
    if (existing) d.library.remove(doc.world_id, existing.id);
    run(d.db, 'UPDATE handwriting_docs SET page_id = NULL WHERE id = ?', doc.id);
    return { pageId: null, path: null };
  }
  const fm = frontmatter(d, doc, pages);
  let visibility = 'party', body: string;
  let want: string;
  if (doc.gm) {
    const m = gmPageMode(doc, pages);
    visibility = m.visibility;
    body = composeBody(pages, m.mode);
    want = `Handwriting/${cleanTitle(doc.title)}.md`;
  } else {
    body = composeBody(pages, 'all');
    const who = names(d.db, doc.world_id)[doc.owner_id] ?? 'A player';
    want = `Handwriting/${cleanTitle(who)}/${cleanTitle(doc.title)}.md`;
  }
  // The page keeps its place once made (the GM may have moved it); a new one gets a free name.
  const p = existing?.path ?? uniquePath(d, doc.world_id, want, null);
  const saved = d.library.save(doc.world_id, { path: p, title: doc.title.slice(0, 200), body, frontmatter: { ...fm, visibility }, visibility }, by);
  run(d.db, 'UPDATE handwriting_docs SET page_id = ? WHERE id = ?', saved.id, doc.id);
  doc.page_id = saved.id;
  return { pageId: saved.id, path: saved.path };
}

/** A page row as the owner (or the GM reading a shared one) sees it. */
export function pageOut(p: Page, url: string | null, owner: boolean) {
  const text = textOf(p);
  return {
    n: p.n, status: p.status, error: p.error, text, read: p.text, edited: p.edited !== null, unsure: unsure(text),
    visible: visibleLines(p), model: p.model, readAt: p.read_at, turn: p.turn, url, ...(owner ? { attempts: p.attempts } : {}),
  };
}

