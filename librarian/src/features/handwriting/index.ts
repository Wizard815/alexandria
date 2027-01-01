// Handwriting intake: handwritten pages (a PDF, phone photos, a reMarkable/Scrybble or Obsidian folder, the watched
// folder) read by Oracle into searchable notes, for the GM and for players. The house rule that switches it on is
// mods/handwriting-intake.alxmod.json. See docs/HANDWRITING.md.
//
// - store.ts:  tables, versions, who sees what, the library page
// - ingest.ts: uploads, new versions (only changed pages are read again), folders
// - reader.ts: the reading queue, the prompt and the spelling hint
// - pdf.ts, images.ts: PDF pages and photo fixes
// - feed.ts:   the session log's extra source
import fs from 'node:fs';
import express, { Router } from 'express';
import type { Request, Response } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { featureSetting } from '../../core/policy.ts';
import { jobConfig } from '../../core/ai.ts';
import { HttpError, id as newId, now, oneOf, str } from '../../core/util.ts';
import { ctx, isGM, me, settings } from '../../routes/_shared.ts';
import { mintTicket, readTicket } from '../../core/ticket.ts';
import { visionCheck } from '../models/sight.ts';
import { FOLDER_KINDS, folderOf, maxBytes, newDoc, newVersion, scanSource } from './ingest.ts';
import { tools } from './images.ts';
import { drain, resetReading, wakeWaiting, NO_MODEL } from './reader.ts';
import { addLogSource } from '../sessionlog/hooks.ts';
import { setPaperReader } from '../spells/changes.ts';
import { handwrittenForLog } from './feed.ts';
import {
  type Doc, type Page, LEVELS, SCHEMA, SHARES, audienceOf, canRead, canWrite, docDir, docFor, docStatus, fileOf, log, logFor, pageOut, pagesOf,
  publish, sessionInfo, textOf, unsure, versionsOf,
} from './store.ts';

const W = (res: Response) => ctx(res).world.id;
const viewer = (res: Response) => ctx(res).viewer;

function requireOn(_req: Request, res: Response, next: () => void) {
  const s = settings(res);
  if (featureSetting<boolean>(s, 'handwritingOn') !== true) throw new HttpError(403, 'Handwriting intake is off in this world (the Game Master turns it on under House rules)');
  if (viewer(res).role === 'player' && featureSetting<boolean>(s, 'handwritingPlayers') === false) throw new HttpError(403, 'In this world only the Game Master reads handwriting in');
  next();
}

const imageUrl = (doc: Doc, p: Page, accountId: string) => `/api/media/handwriting/${mintTicket({ w: doc.world_id, k: 'handwriting', f: p.id, a: accountId })}`;

function summary(d: Deps, doc: Doc, accountId: string) {
  const pages = pagesOf(d, doc);
  const count = (s: string) => pages.filter((p) => p.status === s).length;
  const words = pages.reduce((n, p) => n + unsure(textOf(p)), 0);
  const out: any = {
    id: doc.id, title: doc.title, kind: doc.kind, fileName: doc.file_name, origin: doc.origin, gm: doc.gm === 1, version: doc.version,
    status: docStatus(pages, doc), pages: pages.length,
    counts: { pending: count('pending'), reading: count('reading'), review: count('review'), done: count('done'), failed: count('failed'), waiting: count('waiting') },
    unsure: words, error: pages.find((p) => p.status === 'failed' || p.status === 'waiting')?.error ?? null,
    session: sessionInfo(d, doc.world_id, doc.session_id), sessionHow: doc.session_how, date: doc.doc_date,
    enabled: doc.enabled === 1, feedsLog: doc.feeds_log === 1, savedAt: doc.saved_at, savedVersion: doc.saved_version,
    pageId: doc.page_id, createdAt: doc.created_at, updatedAt: doc.updated_at,
    cover: pages[0] && pages[0].image ? imageUrl(doc, pages[0], accountId) : null,
  };
  if (doc.gm) { out.level = doc.level; out.sourcePath = doc.source_path; }
  else { out.share = doc.share; out.owner = doc.owner_id; }
  if (doc.owner_id === accountId || doc.gm) out.note = doc.note;
  return out;
}

/** The documents this viewer may read: a GM the GM's and what players sent; a player their own. */
function listFor(d: Deps, res: Response): Doc[] {
  const v = viewer(res);
  const rows = v.role === 'gm'
    ? all<Doc>(d.db, "SELECT * FROM handwriting_docs WHERE world_id = ? AND (gm = 1 OR share IN ('gm', 'party')) ORDER BY updated_at DESC", W(res))
    : all<Doc>(d.db, 'SELECT * FROM handwriting_docs WHERE world_id = ? AND gm = 0 AND owner_id = ? ORDER BY updated_at DESC', W(res), v.accountId);
  return rows.filter((x) => canRead(x, v));
}

const emit = (d: Deps, doc: Doc) => d.hub.emit(doc.world_id, 'handwriting', { docId: doc.id }, audienceOf(doc));
const touch = (d: Deps, doc: Doc) => run(d.db, 'UPDATE handwriting_docs SET updated_at = ? WHERE id = ?', now(), doc.id);
const reload = (d: Deps, doc: Doc) => one<Doc>(d.db, 'SELECT * FROM handwriting_docs WHERE id = ?', doc.id)!;

/** Reads the queue; with ?wait=1 the answer waits for it (scripts and tests). */
async function kick(d: Deps, req: Request) {
  const p = drain(d);
  if (req.query.wait === '1' || req.query.wait === 'true') await p;
}

/** After a change to a saved document: its library page (or the shared page) follows. */
function republish(d: Deps, doc: Doc, by: string) {
  if (doc.saved_at) publish(d, doc, by);
}

function routes(d: Deps): Router {
  const r = Router({ mergeParams: true });
  const body = express.raw({ type: () => true, limit: maxBytes(d) });
  const doc = (res: Response, id: unknown, write = false) => docFor(d, W(res), id, viewer(res), write);

  // What the page shows: the queue, the notices, and what this viewer may do.
  r.get('/', requireOn, async (_req, res) => {
    const c = ctx(res);
    const t = await tools(d);
    const vision = jobConfig(d, 'vision') ? await visionCheck(d) : null;
    const docs = listFor(d, res).map((x) => summary(d, x, c.viewer.accountId));
    const queue: Record<string, number> = { pending: 0, reading: 0, review: 0, done: 0, failed: 0, waiting: 0 };
    for (const x of docs) queue[x.status]++;
    res.json({
      on: true, canUpload: c.viewer.role !== 'guest' && !c.viewer.audience, max: maxBytes(d),
      vision: vision ? { ready: vision.sees !== 'no', model: vision.model, why: vision.why } : { ready: false, model: null, why: NO_MODEL },
      tools: { pdf: t.pdf, photo: t.photo }, queue, docs,
      sessions: all<any>(d.db, "SELECT id, title, starts_at FROM cal_sessions WHERE world_id = ? AND status != 'cancelled' ORDER BY starts_at DESC LIMIT 60", W(res)).map((s) => ({ id: s.id, title: s.title, startsAt: s.starts_at })),
    });
  });

  r.get('/docs', requireOn, (_req, res) => res.json(listFor(d, res).map((x) => summary(d, x, me(res)))));

  // A new document: the body is the PDF or the photo. ?name= the file name, ?title=, ?session=, ?level= (GM).
  r.post('/docs', requirePlayerOrGM, requireOn, body, async (req, res) => {
    const c = ctx(res);
    if (c.viewer.audience) throw new HttpError(403, 'Handwriting is uploaded in the app');
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const session = req.query.session ? String(req.query.session) : null;
    if (session && !one(d.db, 'SELECT 1 FROM cal_sessions WHERE id = ? AND world_id = ?', session, c.world.id)) throw new HttpError(400, 'That session is not in this world');
    const made = newDoc(d, {
      worldId: c.world.id, ownerId: c.viewer.accountId, gm: isGM(res), name: String(req.query.name ?? ''), title: req.query.title ? String(req.query.title).slice(0, 200) : undefined,
      bytes, sessionId: session, level: req.query.level ? String(req.query.level) : undefined,
    });
    emit(d, made);
    await kick(d, req);
    res.status(201).json(summary(d, reload(d, made), me(res)));
  });

  // A new version: a PDF replaces the whole file; a photo is added at the end, or takes page ?page= again.
  r.post('/docs/:id/file', requirePlayerOrGM, requireOn, body, async (req, res) => {
    const x = doc(res, req.params.id, true);
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const page = req.query.page ? Number(req.query.page) : null;
    if (page !== null && !(Number.isInteger(page) && page >= 1)) throw new HttpError(400, 'page must be a page number');
    const changed = newVersion(d, x, bytes, { page });
    touch(d, x);
    emit(d, x);
    await kick(d, req);
    res.json({ ...summary(d, reload(d, x), me(res)), changed });
  });

  // One document with its pages (?version= an older version, read only), its versions and its log.
  r.get('/docs/:id', requireOn, (req, res) => {
    const x = doc(res, req.params.id);
    const v = viewer(res);
    const version = req.query.version ? Number(req.query.version) : x.version;
    if (!Number.isInteger(version) || version < 1 || version > x.version) throw new HttpError(404, 'There is no such version');
    const owner = canWrite(x, v);
    res.json({
      ...summary(d, x, v.accountId), canEdit: owner && version === x.version, viewing: version,
      pages: pagesOf(d, x, version).map((p) => pageOut(p, p.image || p.src ? imageUrl(x, p, v.accountId) : null, owner)),
      versions: versionsOf(d, x.id), log: logFor(d, W(res), v, x.id).slice(0, 50),
      ...(x.gm ? {} : { ownerName: one<any>(d.db, 'SELECT COALESCE(m.character_name, a.display_name) AS n FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.account_id = ?', W(res), x.owner_id)?.n ?? null }),
    });
  });

  // The text alone (for the assistant: "turn this into an NPC page").
  r.get('/docs/:id/text', requireOn, (req, res) => {
    const x = doc(res, req.params.id);
    const pages = pagesOf(d, x);
    res.json({ id: x.id, title: x.title, session: sessionInfo(d, x.world_id, x.session_id), date: x.doc_date, ...(x.gm ? { level: x.level } : { from: 'a player' }), pageId: x.page_id, pages: pages.map((p) => ({ n: p.n, status: p.status, text: textOf(p) })) });
  });

  // Title, session, the switch, the session-log feed, the note for Oracle; a GM's level.
  r.patch('/docs/:id', requirePlayerOrGM, requireOn, (req, res) => {
    const x = doc(res, req.params.id, true);
    const b = req.body ?? {};
    if (b.title !== undefined) run(d.db, 'UPDATE handwriting_docs SET title = ? WHERE id = ?', str(b.title, 'title', { max: 200 }), x.id);
    if (b.sessionId !== undefined) {
      const sid = b.sessionId === null || b.sessionId === '' ? null : String(b.sessionId);
      if (sid && !one(d.db, 'SELECT 1 FROM cal_sessions WHERE id = ? AND world_id = ?', sid, x.world_id)) throw new HttpError(400, 'That session is not in this world');
      run(d.db, 'UPDATE handwriting_docs SET session_id = ?, session_how = ? WHERE id = ?', sid, sid ? 'picked' : null, x.id);
    }
    if (b.enabled !== undefined) run(d.db, 'UPDATE handwriting_docs SET enabled = ? WHERE id = ?', b.enabled ? 1 : 0, x.id);
    if (b.feedsLog !== undefined) run(d.db, 'UPDATE handwriting_docs SET feeds_log = ? WHERE id = ?', b.feedsLog ? 1 : 0, x.id);
    if (b.note !== undefined) run(d.db, 'UPDATE handwriting_docs SET note = ? WHERE id = ?', str(b.note, 'note', { max: 500, optional: true }) ?? '', x.id);
    if (b.level !== undefined) {
      if (!x.gm) throw new HttpError(400, 'A player shares their notes with Share');
      run(d.db, 'UPDATE handwriting_docs SET level = ? WHERE id = ?', oneOf(b.level, 'level', LEVELS), x.id);
      // A classified document is never read by a model: its waiting pages say so.
      if (b.level === 'classified') run(d.db, "UPDATE handwriting_pages SET status = 'waiting', error = ? WHERE doc_id = ? AND status IN ('pending', 'failed', 'waiting')", 'Classified pages are never sent to any model. Type the text in yourself.', x.id);
      else if (x.level === 'classified') run(d.db, "UPDATE handwriting_pages SET status = 'pending', error = NULL WHERE doc_id = ? AND status = 'waiting'", x.id);
    }
    touch(d, x);
    const now_ = reload(d, x);
    republish(d, now_, me(res));
    if (b.enabled !== undefined) log(d, now_, `"${now_.title}" switched ${b.enabled ? 'on' : 'off'}`);
    emit(d, now_);
    void drain(d);
    res.json(summary(d, reload(d, x), me(res)));
  });

  r.delete('/docs/:id', requirePlayerOrGM, requireOn, (req, res) => {
    const x = doc(res, req.params.id, true);
    // A player's shared page goes with it; a GM's library page stays in the library (delete it there).
    if (!x.gm && x.page_id && one(d.db, 'SELECT 1 FROM pages WHERE id = ?', x.page_id)) d.library.remove(x.world_id, x.page_id);
    run(d.db, 'DELETE FROM handwriting_docs WHERE id = ?', x.id);
    try { fs.rmSync(docDir(d, x.world_id, x.id), { recursive: true, force: true }); } catch { /* gone */ }
    log(d, { ...x, id: null } as any, `"${x.title}" deleted`);
    emit(d, x);
    res.status(204).end();
  });

  const pageOf = (x: Doc, n: unknown) => {
    const p = one<Page>(d.db, 'SELECT * FROM handwriting_pages WHERE doc_id = ? AND version = ? AND n = ?', x.id, x.version, Number(n));
    if (!p) throw new HttpError(404, 'There is no such page');
    return p;
  };

  // Fix a page: its text, and (GM, a gm document) which lines players may read: numbers, 'all' or 'none'.
  r.put('/docs/:id/pages/:n', requirePlayerOrGM, requireOn, (req, res) => {
    const x = doc(res, req.params.id, true);
    const p = pageOf(x, req.params.n);
    const b = req.body ?? {};
    if (b.text !== undefined) {
      const t = typeof b.text === 'string' ? b.text.replace(/\r\n?/g, '\n').slice(0, 40_000) : (() => { throw new HttpError(400, 'text must be text'); })();
      run(d.db, "UPDATE handwriting_pages SET edited = ?, status = CASE WHEN status IN ('done', 'review') THEN status ELSE 'review' END, error = CASE WHEN status IN ('done', 'review') THEN error ELSE NULL END WHERE id = ?", t, p.id);
    }
    if (b.visible !== undefined) {
      if (!x.gm) throw new HttpError(400, 'A player shares their notes with Share');
      const lines = textOf({ ...p, edited: b.text !== undefined ? String(b.text) : p.edited }).split('\n').length;
      const v = b.visible === 'all' ? [...Array(lines).keys()] : b.visible === 'none' ? [] : Array.isArray(b.visible) ? b.visible : null;
      if (!v || !v.every((n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < lines)) throw new HttpError(400, "visible must be line numbers (from 0), 'all' or 'none'");
      run(d.db, 'UPDATE handwriting_pages SET visible = ? WHERE id = ?', JSON.stringify([...new Set(v as number[])].sort((a, b2) => a - b2)), p.id);
    }
    touch(d, x);
    republish(d, reload(d, x), me(res));
    emit(d, x);
    const fresh = one<Page>(d.db, 'SELECT * FROM handwriting_pages WHERE id = ?', p.id)!;
    res.json(pageOut(fresh, fresh.image || fresh.src ? imageUrl(x, fresh, me(res)) : null, true));
  });

  // Read one page again (?turn: 90, 180 or 270 more clockwise first). Oracle's new reading replaces the fix.
  r.post('/docs/:id/pages/:n/reread', requirePlayerOrGM, requireOn, async (req, res) => {
    const x = doc(res, req.params.id, true);
    const p = pageOf(x, req.params.n);
    const turn = req.body?.turn === undefined ? 0 : Number(req.body.turn);
    if (![0, 90, 180, 270].includes(turn)) throw new HttpError(400, 'turn must be 0, 90, 180 or 270');
    const nextTurn = (p.turn + turn) % 360;
    run(d.db, "UPDATE handwriting_pages SET status = 'pending', error = NULL, edited = NULL, turn = ?, image = CASE WHEN ? = turn THEN image ELSE NULL END WHERE id = ?", nextTurn, nextTurn, p.id);
    log(d, x, `Page ${p.n} sent to be read again${turn ? ` (turned ${turn}°)` : ''}`);
    touch(d, x);
    emit(d, x);
    await kick(d, req);
    const fresh = one<Page>(d.db, 'SELECT * FROM handwriting_pages WHERE id = ?', p.id)!;
    res.json(pageOut(fresh, fresh.image || fresh.src ? imageUrl(x, fresh, me(res)) : null, true));
  });

  // Failed and waiting pages back in the queue.
  r.post('/docs/:id/retry', requirePlayerOrGM, requireOn, async (req, res) => {
    const x = doc(res, req.params.id, true);
    const n = x.level === 'classified' ? 0 : run(d.db, "UPDATE handwriting_pages SET status = 'pending', error = NULL WHERE doc_id = ? AND version = ? AND status IN ('failed', 'waiting')", x.id, x.version);
    if (n) log(d, x, `${n} page${n > 1 ? 's' : ''} sent to be read again`);
    emit(d, x);
    await kick(d, req);
    res.json(summary(d, reload(d, x), me(res)));
  });

  // Save after review: a GM's document becomes (or updates) its library page; a player's stays in their notes.
  r.post('/docs/:id/save', requirePlayerOrGM, requireOn, (req, res) => {
    const x = doc(res, req.params.id, true);
    run(d.db, "UPDATE handwriting_pages SET status = 'done' WHERE doc_id = ? AND version = ? AND status = 'review'", x.id, x.version);
    run(d.db, 'UPDATE handwriting_docs SET saved_at = ?, saved_version = version, updated_at = ? WHERE id = ?', now(), now(), x.id);
    const fresh = reload(d, x);
    const out = publish(d, fresh, me(res));
    log(d, fresh, `"${fresh.title}" saved${out.path ? ` as ${out.path}` : ' to my notes'}`);
    emit(d, fresh);
    res.json({ ...summary(d, reload(d, x), me(res)), path: out.path });
  });

  // A player shares their own notes: me (only me), gm (send to the Game Master, read only), party (everyone, as a library page).
  r.post('/docs/:id/share', requirePlayerOrGM, requireOn, (req, res) => {
    const x = doc(res, req.params.id, true);
    if (x.gm) throw new HttpError(400, "A Game Master's notes are shown to players with their level, or line by line");
    const to = oneOf(req.body?.to, 'to', SHARES);
    run(d.db, 'UPDATE handwriting_docs SET share = ?, updated_at = ? WHERE id = ?', to, now(), x.id);
    const fresh = reload(d, x);
    // Sharing saves it (the party page is made from the text as it is now); taking it back removes the page.
    if (to === 'party' && !fresh.saved_at) run(d.db, 'UPDATE handwriting_docs SET saved_at = ?, saved_version = version WHERE id = ?', now(), x.id);
    const out = publish(d, reload(d, x), me(res));
    log(d, fresh, to === 'me' ? `"${fresh.title}" is only mine again` : to === 'gm' ? `"${fresh.title}" sent to the Game Master` : `"${fresh.title}" shared with the party${out.path ? ` (${out.path})` : ''}`);
    // The old and the new audience both hear about it.
    d.hub.emit(x.world_id, 'handwriting', { docId: x.id }, (v) => audienceOf(x)(v) || audienceOf(fresh)(v));
    res.json(summary(d, reload(d, x), me(res)));
  });

  // Search the handwriting this viewer may read.
  r.get('/search', requireOn, (req, res) => {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    if (q.length < 2) return void res.json([]);
    const out: any[] = [];
    for (const x of listFor(d, res)) {
      for (const p of pagesOf(d, x)) {
        const t = textOf(p);
        const at = t.toLowerCase().indexOf(q);
        if (at < 0) continue;
        out.push({ docId: x.id, title: x.title, page: p.n, snippet: t.slice(Math.max(0, at - 60), at + q.length + 80) });
        if (out.length >= 50) break;
      }
      if (out.length >= 50) break;
    }
    res.json(out);
  });

  r.get('/log', requireOn, (_req, res) => res.json(logFor(d, W(res), viewer(res))));

  // ---- sources (GM): library folders and the watched folder, each with its switch ----
  const sourceOut = (s: any) => {
    const lib = s.source_id ? one<any>(d.db, 'SELECT name, kind FROM sources WHERE id = ?', s.source_id) : null;
    const where = folderOf(d, W2(s), s);
    return {
      id: s.id, kind: s.kind, sourceId: s.source_id, name: s.kind === 'watch' ? 'Watched folder' : lib?.name ?? 'A library source', libraryKind: lib?.kind ?? null,
      folder: s.folder, enabled: s.enabled === 1, lastScanAt: s.last_scan_at, lastError: s.last_error ?? where.error, files: s.files,
      ...(s.kind === 'watch' && where.dir ? { path: where.dir } : {}),
      docs: (one<any>(d.db, 'SELECT COUNT(*) AS n FROM handwriting_docs WHERE source_id = ?', s.id)?.n as number) ?? 0,
    };
  };
  const W2 = (s: any) => String(s.world_id);
  r.get('/sources', requireGM, requireOn, (_req, res) => {
    const rows = all<any>(d.db, 'SELECT * FROM handwriting_sources WHERE world_id = ? ORDER BY created_at', W(res));
    const libs = all<any>(d.db, 'SELECT id, name, kind FROM sources WHERE world_id = ? ORDER BY name', W(res)).filter((s) => FOLDER_KINDS.includes(s.kind));
    res.json({ sources: rows.map(sourceOut), folderSources: libs.map((s) => ({ id: s.id, name: s.name, kind: s.kind })), hasWatch: rows.some((s) => s.kind === 'watch') });
  });
  r.post('/sources', requireGM, requireOn, (req, res) => {
    const c = ctx(res);
    const kind = oneOf(req.body?.kind, 'kind', ['library', 'watch'] as const);
    const folder = str(req.body?.folder ?? '', 'folder', { max: 300, optional: true }) ?? '';
    let sourceId: string | null = null;
    if (kind === 'library') {
      const s = one<any>(d.db, 'SELECT id, kind FROM sources WHERE id = ? AND world_id = ?', String(req.body?.sourceId ?? ''), c.world.id);
      if (!s) throw new HttpError(404, 'That library source is not in this world');
      if (!FOLDER_KINDS.includes(s.kind)) throw new HttpError(400, 'Only a Markdown or Obsidian folder source has files on this server');
      sourceId = s.id;
    } else if (one(d.db, "SELECT 1 FROM handwriting_sources WHERE world_id = ? AND kind = 'watch'", c.world.id)) throw new HttpError(409, 'This world already has its watched folder');
    const where = folderOf(d, c.world.id, { kind, source_id: sourceId, folder });
    if (!where.dir) throw new HttpError(400, where.error ?? 'That folder cannot be read');
    const id = newId('hws_');
    run(d.db, 'INSERT INTO handwriting_sources (id, world_id, kind, source_id, folder, enabled, by_id, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)', id, c.world.id, kind, sourceId, folder, me(res), now());
    log(d, { world_id: c.world.id, owner_id: me(res), gm: 1, id: null }, `Folder added: ${kind === 'watch' ? 'the watched folder' : 'a library source'}${folder ? ` (${folder})` : ''}`);
    res.status(201).json(sourceOut(one<any>(d.db, 'SELECT * FROM handwriting_sources WHERE id = ?', id)));
  });
  const sourceRow = (res: Response, id: unknown) => {
    const s = one<any>(d.db, 'SELECT * FROM handwriting_sources WHERE id = ? AND world_id = ?', String(id), W(res));
    if (!s) throw new HttpError(404, 'Not found');
    return s;
  };
  r.patch('/sources/:sid', requireGM, requireOn, (req, res) => {
    const s = sourceRow(res, req.params.sid);
    if (req.body?.enabled !== undefined) run(d.db, 'UPDATE handwriting_sources SET enabled = ? WHERE id = ?', req.body.enabled ? 1 : 0, s.id);
    if (req.body?.folder !== undefined) {
      const folder = str(req.body.folder, 'folder', { max: 300, optional: true }) ?? '';
      const where = folderOf(d, W(res), { ...s, folder });
      if (!where.dir) throw new HttpError(400, where.error ?? 'That folder cannot be read');
      run(d.db, 'UPDATE handwriting_sources SET folder = ? WHERE id = ?', folder, s.id);
    }
    void drain(d);
    res.json(sourceOut(sourceRow(res, s.id)));
  });
  r.delete('/sources/:sid', requireGM, requireOn, (req, res) => {
    const s = sourceRow(res, req.params.sid);
    // Its documents stay (with their pages and versions); they are no longer looked for.
    run(d.db, 'UPDATE handwriting_docs SET source_id = NULL WHERE source_id = ?', s.id);
    run(d.db, 'DELETE FROM handwriting_sources WHERE id = ?', s.id);
    res.status(204).end();
  });
  r.post('/sources/:sid/scan', requireGM, requireOn, async (req, res) => {
    const s = sourceRow(res, req.params.sid);
    if (!s.enabled) throw new HttpError(409, 'Switch this folder on first');
    const out = scanSource(d, W(res), s.id);
    d.hub.emit(W(res), 'handwriting', { source: s.id }, (v) => v.role === 'gm');
    await kick(d, req);
    res.json({ ...out, source: sourceOut(sourceRow(res, s.id)) });
  });

  return r;
}

/** Background work: folders looked through every 5 minutes, waiting pages woken when a model is attached, the queue read. */
function start(d: Deps) {
  resetReading(d.db);
  let ticks = 0;
  const tick = () => {
    ticks++;
    try {
      const worlds = all<any>(d.db, 'SELECT id, settings FROM worlds').filter((w) => { try { return JSON.parse(w.settings || '{}').handwritingOn === true; } catch { return false; } });
      if (ticks % 5 === 1) for (const w of worlds) for (const s of all<any>(d.db, 'SELECT id FROM handwriting_sources WHERE world_id = ? AND enabled = 1', w.id)) { try { scanSource(d, w.id, s.id); } catch { /* recorded on the source */ } }
    } catch { /* the next tick tries again */ }
    void wakeWaiting(d).catch(() => 0).then(() => drain(d));
  };
  const t = setInterval(tick, 60_000);
  const first = setTimeout(tick, 15_000);
  return () => { clearInterval(t); clearTimeout(first); };
}

// The session log's draft and the spell import read handwritten pages through these, without importing handwriting.
addLogSource('handwritten', 'handwriting', handwrittenForLog);
setPaperReader('handwriting', (d, worldId, docId, viewer, accountId, gm) => {
  const doc = one<Doc>(d.db, 'SELECT * FROM handwriting_docs WHERE id = ? AND world_id = ?', docId, worldId);
  // A player's own page; the GM's view of a page a player shared, or their own.
  if (!doc || !canRead(doc, viewer) || (!gm && doc.owner_id !== accountId)) return null;
  return pagesOf(d, doc).map(textOf).join('\n');
});

const feature: Feature = {
  id: 'handwriting',
  schema: SCHEMA,
  settings: {
    handwritingOn: { type: 'boolean', default: false },
    handwritingPlayers: { type: 'boolean', default: true },
  },
  worldMount: 'handwriting',
  worldRoutes: routes,
  dataDirs: ['handwriting', 'handwriting-inbox'],
  houseRules: ['handwriting-intake'],
  // Page pictures for <img> tags: /api/media/handwriting/<ticket>, checked again on every use.
  appRoutes: (app, d) => {
    app.get('/api/media/handwriting/:ticket', (req, res) => {
      const t = readTicket(String(req.params.ticket));
      if (!t || t.k !== 'handwriting') throw new HttpError(404, 'Not found');
      const m = one<{ role: string }>(d.db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', t.w, t.a);
      const p = m && one<Page>(d.db, 'SELECT * FROM handwriting_pages WHERE id = ? AND world_id = ?', t.f, t.w);
      const x = p && one<Doc>(d.db, 'SELECT * FROM handwriting_docs WHERE id = ?', p.doc_id);
      if (!m || !p || !x || !canRead(x, { accountId: t.a, role: m.role as any })) throw new HttpError(404, 'Not found');
      const name = p.image ?? p.src;
      const file = name ? fileOf(d, x, name) : '';
      if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Not found');
      const mime = p.image ? p.mime ?? 'image/png' : p.src_kind === 'png' ? 'image/png' : p.src_kind === 'webp' ? 'image/webp' : p.src_kind === 'gif' ? 'image/gif' : 'image/jpeg';
      res.setHeader('Content-Type', mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      res.send(fs.readFileSync(file));
    });
  },
  mcpTools: [
    {
      name: 'handwriting_list', gmOnly: true,
      description: "GM: the handwritten notes read in (title, status, pages, session, level, and notes players sent the GM). Read one with handwriting_read.",
      props: {}, call: () => ({ method: 'GET', path: '/handwriting/docs' }),
    },
    {
      name: 'handwriting_read', gmOnly: true,
      description: "GM: the text of one handwritten document, page by page ([?] marks a word Oracle could not read). To turn it into an NPC page or a quest, write that page with save_page; it waits for the GM's approval like any other change.",
      props: { id: { type: 'string', description: 'The id from handwriting_list' } }, required: ['id'],
      call: ({ id }) => ({ method: 'GET', path: `/handwriting/docs/${encodeURIComponent(String(id ?? ''))}/text` }),
    },
  ],
  start,
};
export default feature;
