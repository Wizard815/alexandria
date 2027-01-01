// Taking files in: a new document from a PDF or a photo, a new version of one (a notebook exported again, a photo
// added or taken again), and the folders the GM switched on (a reMarkable/Scrybble or Obsidian vault that is already a
// library source, and the watched folder under ALX_DATA_DIR). A new version only re-reads the pages that changed.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { HttpError, id as newId, now } from '../../core/util.ts';
import { effectiveConfig } from '../../intake/connections.ts';
import { vaultDir } from '../../intake/connectors/markdown.ts';
import { PdfError, readPdf } from '../../core/pdf.ts';
import { sniff } from './images.ts';
import { type Doc, type NewPage, addVersion, docDir, fileOf, guessSession, log, pagesOf, sha } from './store.ts';

export const DEFAULT_MAX_MB = 60;
export const maxBytes = (d: Deps) => Math.max(1, Number(d.env.ALX_HANDWRITING_MAX_MB) || DEFAULT_MAX_MB) * 1024 * 1024;
const EXT: Record<string, string> = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' };

export interface NewDoc {
  worldId: string; ownerId: string; gm: boolean; name: string; title?: string; bytes: Buffer;
  origin?: 'upload' | 'folder' | 'watch'; sourceId?: string | null; sourcePath?: string | null; stamp?: string | null;
  sessionId?: string | null; date?: string | null; level?: string;
}

const kindOf = (b: Buffer) => {
  const k = sniff(b);
  if (!k) throw new HttpError(415, 'Send a PDF or a photo (JPEG, PNG, WebP or GIF)');
  return k;
};

function pdfPages(b: Buffer): { pages: NewPage[]; created: string | null; title: string | null } {
  try {
    const info = readPdf(b);
    return { pages: info.pages.map((p) => ({ n: p.n, hash: p.hash, src: null, srcKind: null })), created: info.created, title: info.title };
  } catch (e) {
    if (e instanceof PdfError) throw new HttpError(422, e.message);
    throw e;
  }
}

/** A new document from one PDF or one photo. Its pages wait in the queue. */
export function newDoc(d: Deps, o: NewDoc): Doc {
  if (o.bytes.length > maxBytes(d)) throw new HttpError(413, `That file is over ${Math.round(maxBytes(d) / 1048576)} MB`);
  if (!o.bytes.length) throw new HttpError(400, 'Send the file as the request body');
  const kind = kindOf(o.bytes);
  const id = newId('hw_');
  const dir = docDir(d, o.worldId, id);
  const parsed = kind === 'pdf' ? pdfPages(o.bytes) : null;
  const base = path.basename(o.name || (kind === 'pdf' ? 'notes.pdf' : 'photo.jpg')).slice(0, 200);
  const title = (o.title?.trim() || parsed?.title?.trim() || base.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[_-]+/g, ' ')).slice(0, 200) || 'Handwritten notes';
  const date = o.date ?? parsed?.created ?? now();
  const session = o.sessionId ?? guessSession(d, o.worldId, date);
  fs.mkdirSync(dir, { recursive: true });
  run(d.db, `INSERT INTO handwriting_docs (id, world_id, owner_id, gm, title, kind, file_name, origin, source_id, source_path, source_stamp, version, level, share, session_id, session_how, doc_date, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'me', ?, ?, ?, ?, ?)`,
    id, o.worldId, o.ownerId, o.gm ? 1 : 0, title, kind === 'pdf' ? 'pdf' : 'photos', base, o.origin ?? 'upload', o.sourceId ?? null, o.sourcePath ?? null, o.stamp ?? null,
    o.gm && o.level && ['gm', 'party', 'classified'].includes(o.level) ? o.level : 'gm', session, session ? (o.sessionId ? 'picked' : 'guessed') : null, date, now(), now());
  const doc = one<Doc>(d.db, 'SELECT * FROM handwriting_docs WHERE id = ?', id)!;
  try {
    if (kind === 'pdf') {
      fs.writeFileSync(fileOf(d, doc, 'v1.pdf'), o.bytes);
      addVersion(d, doc, { file: 'v1.pdf', hash: sha(o.bytes), pages: parsed!.pages, note: 'first upload' });
    } else {
      const src = `src-${randomBytes(6).toString('hex')}.${EXT[kind]}`;
      fs.writeFileSync(fileOf(d, doc, src), o.bytes);
      addVersion(d, doc, { file: null, hash: sha(o.bytes), pages: [{ n: 1, hash: sha(o.bytes), src, srcKind: kind }], note: 'first photo' });
    }
  } catch (e) {
    run(d.db, 'DELETE FROM handwriting_docs WHERE id = ?', id);
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  const pages = pagesOf(d, doc).length;
  log(d, doc, `"${doc.title}" came in (${pages} ${pages === 1 ? 'page' : 'pages'}, ${o.origin ?? 'upload'})`);
  return one<Doc>(d.db, 'SELECT * FROM handwriting_docs WHERE id = ?', id)!;
}

/**
 * A new version of a document. A PDF is replaced as a whole; for photos, `page` takes that page again and no page
 * adds the photo at the end. Pages that did not change keep what was read and fixed. Returns the pages to read.
 */
export function newVersion(d: Deps, doc: Doc, bytes: Buffer, o: { page?: number | null; name?: string; stamp?: string | null; note?: string } = {}): number[] {
  if (bytes.length > maxBytes(d)) throw new HttpError(413, `That file is over ${Math.round(maxBytes(d) / 1048576)} MB`);
  if (!bytes.length) throw new HttpError(400, 'Send the file as the request body');
  const kind = kindOf(bytes);
  let changed: number[];
  if (doc.kind === 'pdf') {
    if (kind !== 'pdf') throw new HttpError(415, 'This document is a PDF: send its new PDF');
    const last = one<any>(d.db, 'SELECT hash FROM handwriting_versions WHERE doc_id = ? ORDER BY n DESC LIMIT 1', doc.id);
    if (last?.hash === sha(bytes)) return [];
    const parsed = pdfPages(bytes);
    const file = `v${doc.version + 1}-${randomBytes(3).toString('hex')}.pdf`;
    fs.writeFileSync(fileOf(d, doc, file), bytes);
    changed = addVersion(d, doc, { file, hash: sha(bytes), pages: parsed.pages, note: o.note ?? 'new version' });
  } else {
    if (kind === 'pdf') throw new HttpError(415, 'This document is photos: send a photo (or upload the PDF as a new document)');
    const cur = pagesOf(d, doc);
    const src = `src-${randomBytes(6).toString('hex')}.${EXT[kind]}`;
    fs.writeFileSync(fileOf(d, doc, src), bytes);
    const mine: NewPage = { n: 0, hash: sha(bytes), src, srcKind: kind };
    const pages: NewPage[] = cur.map((p) => ({ n: p.n, hash: p.hash, src: p.src, srcKind: p.src_kind, image: p.image, mime: p.mime }));
    if (o.page) {
      if (!pages.some((p) => p.n === o.page)) throw new HttpError(404, 'There is no such page');
      pages.splice(pages.findIndex((p) => p.n === o.page), 1, { ...mine, n: o.page });
    } else pages.push({ ...mine, n: pages.length + 1 });
    changed = addVersion(d, doc, { file: null, hash: sha(Buffer.from(pages.map((p) => p.hash).join(','))), pages, note: o.note ?? (o.page ? `page ${o.page} taken again` : `page ${pages.length} added`) });
  }
  if (o.stamp !== undefined) run(d.db, 'UPDATE handwriting_docs SET source_stamp = ? WHERE id = ?', o.stamp, doc.id);
  log(d, doc, `"${doc.title}" version ${doc.version}: ${changed.length ? `page${changed.length > 1 ? 's' : ''} ${changed.join(', ')} to read` : 'no page changed'}`);
  return changed;
}

// ---- folders ----------------------------------------------------------------------------------------

/** Library sources whose files are on this server: a Markdown/Obsidian vault folder. */
export const FOLDER_KINDS = ['markdown-folder', 'vault', 'obsidian-sync'];
const FILE_RE = /\.(pdf|png|jpe?g|webp)$/i;
const MAX_FILES = 2000;

/** The folder a handwriting source reads, or a reason it cannot. */
export function folderOf(d: Deps, worldId: string, s: { kind: string; source_id: string | null; folder: string }): { dir: string | null; error: string | null } {
  const sub = String(s.folder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (sub.split('/').some((x) => x === '..' || x.startsWith('.'))) return { dir: null, error: 'That subfolder is not allowed' };
  try {
    let root: string;
    if (s.kind === 'watch') {
      if (!d.dataDir) return { dir: null, error: 'This server has no data folder (ALX_DATA_DIR)' };
      root = path.join(d.dataDir, 'handwriting-inbox', worldId);
      fs.mkdirSync(root, { recursive: true });
    } else {
      const src = one<any>(d.db, 'SELECT * FROM sources WHERE id = ? AND world_id = ?', s.source_id, worldId);
      if (!src) return { dir: null, error: 'That library source is gone' };
      if (!FOLDER_KINDS.includes(src.kind)) return { dir: null, error: 'That library source has no folder on this server' };
      const cfg = effectiveConfig(d.db, src);
      root = vaultDir(d.vaultsDir, String(cfg.folder ?? ''));
    }
    const dir = sub ? path.join(root, sub) : root;
    if (!path.resolve(dir).startsWith(path.resolve(root))) return { dir: null, error: 'That subfolder is not allowed' };
    return { dir, error: null };
  } catch (e: any) { return { dir: null, error: String(e?.message ?? e).slice(0, 200) }; }
}

function* walk(dir: string, rel = '', depth = 0): Generator<string> {
  if (depth > 8) return;
  let names: fs.Dirent[] = [];
  try { names = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return; }
  for (const e of names.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) yield* walk(dir, r, depth + 1);
    else if (e.isFile() && FILE_RE.test(e.name)) yield r;
  }
}

/** The GM account a folder's documents belong to: who added the source, else the world's GM. */
function gmOf(d: Deps, worldId: string, by: string | null): string | null {
  if (by && one(d.db, "SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'gm'", worldId, by)) return by;
  return one<any>(d.db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'gm' LIMIT 1", worldId)?.account_id ?? null;
}

/** Looks through one source: new files become documents, changed files new versions. Files switched off are left alone. */
export function scanSource(d: Deps, worldId: string, sourceId: string): { found: number; added: number; updated: number; error: string | null } {
  const s = one<any>(d.db, 'SELECT * FROM handwriting_sources WHERE id = ? AND world_id = ?', sourceId, worldId);
  if (!s) throw new HttpError(404, 'Not found');
  const { dir, error } = folderOf(d, worldId, s);
  const out = { found: 0, added: 0, updated: 0, error };
  const owner = gmOf(d, worldId, s.by_id);
  if (!owner && !error) out.error = 'This world has no Game Master to own the notes';
  if (dir && !out.error) {
    if (!fs.existsSync(dir)) out.error = 'The folder is not there (yet)';
    else {
      const seen = new Map(all<any>(d.db, 'SELECT * FROM handwriting_docs WHERE world_id = ? AND source_id = ?', worldId, s.id).map((x) => [x.source_path, x as Doc]));
      let n = 0;
      for (const rel of walk(dir)) {
        if (++n > MAX_FILES) break;
        out.found++;
        const abs = path.join(dir, rel);
        let st: fs.Stats;
        try { st = fs.statSync(abs); } catch { continue; }
        if (st.size > maxBytes(d)) continue;
        const stamp = `${st.size}:${Math.round(st.mtimeMs)}`;
        const doc = seen.get(rel);
        if (doc && (doc.source_stamp === stamp || !doc.enabled)) continue;
        try {
          const bytes = fs.readFileSync(abs);
          if (!doc) {
            newDoc(d, { worldId, ownerId: owner!, gm: true, name: path.basename(rel), bytes, origin: s.kind === 'watch' ? 'watch' : 'folder', sourceId: s.id, sourcePath: rel, stamp, date: new Date(st.mtimeMs).toISOString() });
            out.added++;
          } else {
            if (doc.kind === 'photos') {
              // A photo file that changed is that one page again.
              newVersion(d, doc, bytes, { page: 1, stamp, note: 'the file changed' });
            } else newVersion(d, doc, bytes, { stamp, note: 'the file changed' });
            run(d.db, 'UPDATE handwriting_docs SET source_stamp = ? WHERE id = ?', stamp, doc.id);
            out.updated++;
          }
        } catch (e: any) {
          log(d, { world_id: worldId, owner_id: owner, gm: 1, id: doc?.id ?? null } as any, `${rel}: ${String(e?.message ?? e).slice(0, 200)}`, 'error');
        }
      }
    }
  }
  run(d.db, 'UPDATE handwriting_sources SET last_scan_at = ?, last_error = ?, files = ? WHERE id = ?', now(), out.error, out.found, s.id);
  return out;
}
