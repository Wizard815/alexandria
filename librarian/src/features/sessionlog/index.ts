// The session log (PLAN §8): GM drafts of a session summary built from the
// transcript (players' lines only), combat, loot, coin, the broker and the
// world clock; review with versions; a proposed date change; a leak check;
// publishing to players, who only ever see published entries.
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM } from '../../core/auth.ts';
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { gmOnly } from '../../core/events.ts';
import { HttpError, id, now, str } from '../../core/util.ts';
import { ctx, isGM, me } from '../../routes/_shared.ts';
import { addEvent, advance, deleteEvent, formatDate, getCalendar, getClock, updateEvent } from '../clock/api.ts';
import type { Feature } from '../types.ts';
import { cleanProposal, draftOut, entryOut, reviseSummary, type DateProposal } from './api.ts';
import { CLOSING_SCHEMA, approveAsIs, approveDraft, closingState, closingMigrate, startClosing } from './closing.ts';
import { keepModelText, startDraft, writeAgain } from './drafts.ts';
import { GaveUp, limited, stopWriting, whileWorking, writingState } from './writing.ts';
import { WRAP_SCHEMA, addWrapNote, checkWrapNotes, dropWrapNote, editWrapNote, wrapUp } from './wrapup.ts';
import { fullLeakCheck, leakCheck, rareTermCheck } from './leak.ts';
import { buildTimeline, cleanTimeline, readTimeline, sortItems, type TimelineItem } from './timeline.ts';

const audit = (db: DB, worldId: string, accountId: string, action: string, detail = '') => { run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now()); };
const MAX_MD = 100_000;

const feature: Feature = {
  id: 'sessionlog',
  schema: `
    CREATE TABLE IF NOT EXISTS sessionlog_drafts (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT 'Session summary',
      audio_session_id TEXT,
      from_at TEXT NOT NULL,
      to_at TEXT NOT NULL,
      world_start_minutes INTEGER NOT NULL DEFAULT 0,
      current_version INTEGER NOT NULL DEFAULT 1,
      gm_notes TEXT NOT NULL DEFAULT '',
      used_model INTEGER NOT NULL DEFAULT 0,
      proposal TEXT,
      date_status TEXT NOT NULL DEFAULT 'none',
      date_applied TEXT,
      entry_id TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessionlog_drafts_world ON sessionlog_drafts(world_id, created_at);
    CREATE TABLE IF NOT EXISTS sessionlog_versions (
      id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES sessionlog_drafts(id) ON DELETE CASCADE,
      n INTEGER NOT NULL,
      markdown TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (draft_id, n)
    );
    CREATE TABLE IF NOT EXISTS sessionlog_entries (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      draft_id TEXT,
      version_n INTEGER,
      summary TEXT NOT NULL,
      session_at TEXT NOT NULL,
      world_from_minutes INTEGER NOT NULL,
      world_to_minutes INTEGER NOT NULL,
      world_from_label TEXT NOT NULL DEFAULT '',
      world_to_label TEXT NOT NULL DEFAULT '',
      event_id TEXT,
      published_at TEXT NOT NULL,
      published_by TEXT,
      unpublished_at TEXT,
      UNIQUE (world_id, number)
    );
  ` + CLOSING_SCHEMA + WRAP_SCHEMA,
  settings: { recapClosesSession: { type: 'boolean', default: true } },
  // When the table chat ends or the recording stops, the world is "ending" until the GM approves the recap (closing.ts).
  start: (d: Deps) => startClosing(d),
  // The day-by-day log (where people went, what they did), on drafts for the GM to edit and on published entries.
  migrate: (db) => {
    for (const t of ['sessionlog_drafts', 'sessionlog_entries']) {
      const cols = all<{ name: string }>(db, `PRAGMA table_info(${t})`).map((c) => c.name);
      if (!cols.includes('timeline')) db.exec(`ALTER TABLE ${t} ADD COLUMN timeline TEXT NOT NULL DEFAULT '[]'`);
    }
    const cols = all<{ name: string }>(db, 'PRAGMA table_info(sessionlog_drafts)').map((c) => c.name);
    if (!cols.includes('model_error')) db.exec('ALTER TABLE sessionlog_drafts ADD COLUMN model_error TEXT');
    if (!cols.includes('approved_at')) db.exec('ALTER TABLE sessionlog_drafts ADD COLUMN approved_at TEXT');
    closingMigrate(db);
  },
  worldMount: 'sessionlog',
  worldRoutes: (d: Deps) => {
    const db = d.db;
    const r = Router();

    const draftRow = (worldId: string, did: string) => {
      const row = one<any>(db, 'SELECT * FROM sessionlog_drafts WHERE id = ? AND world_id = ?', did, worldId);
      if (!row) throw new HttpError(404, 'Draft not found');
      return row;
    };
    const addVersion = (draftId: string, markdown: string, note: string, by: string | null) => {
      const n = (one<any>(db, 'SELECT MAX(n) AS n FROM sessionlog_versions WHERE draft_id = ?', draftId)?.n ?? 0) + 1;
      run(db, 'INSERT INTO sessionlog_versions (id, draft_id, n, markdown, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)', id('slv_'), draftId, n, markdown, note, by, now());
      run(db, 'UPDATE sessionlog_drafts SET current_version = ?, updated_at = ? WHERE id = ?', n, now(), draftId);
      return n;
    };
    const md = (v: unknown) => {
      if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, 'markdown is required');
      if (v.length > MAX_MD) throw new HttpError(400, 'markdown is too long');
      return v;
    };

    /** Entries reach players only as published; GMs see all of them. */
    const announce = (worldId: string, action: 'published' | 'unpublished', row: any) => {
      d.hub.emit(worldId, 'sessionlog', { action, entry: { ...entryOut(row), draftId: row.draft_id } }, gmOnly);
      if (action === 'published') d.hub.emit(worldId, 'sessionlog', { action, entry: entryOut(row) }, (v) => v.role !== 'gm');
      else d.hub.emit(worldId, 'sessionlog', { action, entry: { id: row.id } }, (v) => v.role !== 'gm');
    };

    const approve = (worldId: string, row: any, by: string) => { stopWriting(row.id); return approveDraft(d, worldId, row.id, by); };

    // ---- the ending session (GM only) ----
    r.get('/closing', requireGM, (_req, res) => res.json(closingState(db, ctx(res).world.id)));
    // The wrap-up page: the session that ended, its recap, and the GM's notes for the next sessions (session cache).
    r.get('/wrapup', requireGM, (_req, res) => res.json(wrapUp(d, ctx(res).world.id)));
    r.post('/wrapup/notes', requireGM, (req, res) => {
      const c = ctx(res);
      const notes = addWrapNote(db, c.world.id, req.body ?? {});
      audit(db, c.world.id, me(res), 'sessionlog.note', String(req.body?.for ?? 'gm'));
      d.hub.emit(c.world.id, 'wrapup', { notes: notes.length }, gmOnly);
      res.status(201).json({ notes });
    });
    r.put('/wrapup/notes', requireGM, (req, res) => {
      const c = ctx(res);
      const notes = editWrapNote(db, c.world.id, req.query.key, req.body ?? {});
      d.hub.emit(c.world.id, 'wrapup', { notes: notes.length }, gmOnly);
      res.json({ notes });
    });
    // The model reads the newest recap and flags the notes it settled or changed. Nothing is removed.
    r.post('/wrapup/notes/check', requireGM, async (_req, res) => {
      const c = ctx(res);
      const out = await checkWrapNotes(d, c.world.id);
      d.hub.emit(c.world.id, 'wrapup', { notes: out.notes.length }, gmOnly);
      res.json(out);
    });
    r.delete('/wrapup/notes', requireGM, (req, res) => {
      const c = ctx(res);
      const notes = dropWrapNote(db, c.world.id, req.query.key);
      d.hub.emit(c.world.id, 'wrapup', { notes: notes.length }, gmOnly);
      res.json({ notes });
    });
    // Approve the model's recap as it is (no edit): finishes the ending session. Drafts it first if it is not there yet.
    r.post('/closing/close', requireGM, async (_req, res) => {
      const c = ctx(res);
      const did = await approveAsIs(d, c.world.id, me(res));
      res.json({ ...closingState(db, c.world.id), draftId: did });
    });

    r.get('/', (_req, res) => {
      const c = ctx(res);
      const gm = isGM(res);
      const rows = all<any>(db, `SELECT * FROM sessionlog_entries WHERE world_id = ? ${gm ? '' : 'AND unpublished_at IS NULL'} ORDER BY number DESC`, c.world.id);
      res.json(rows.map((x) => (gm ? { ...entryOut(x), draftId: x.draft_id } : entryOut(x))));
    });

    // ---- drafts (GM only) ----
    r.get('/drafts', requireGM, (_req, res) => {
      const rows = all<any>(db, 'SELECT * FROM sessionlog_drafts WHERE world_id = ? ORDER BY created_at DESC', ctx(res).world.id);
      res.json(rows.map((x) => { const o = draftOut(db, x); return { id: o.id, title: o.title, version: o.version, dateStatus: o.dateStatus, entryId: o.entryId, approvedAt: o.approvedAt, usedModel: o.usedModel, writing: o.writing, from: o.from, to: o.to, createdAt: o.createdAt, updatedAt: o.updatedAt }; }));
    });

    r.post('/drafts', requireGM, async (req, res) => {
      const c = ctx(res);
      const title = typeof req.body?.title === 'string' && req.body.title.trim() ? str(req.body.title, 'title', { max: 200 }) : 'Session summary';
      const { id: did, done } = startDraft(d, c.world.id, req.body ?? {}, title, me(res));
      // background: the draft is there now, from the data, and the model's text follows with a 'sessionlog' event.
      if (req.body?.background === true) done.catch((e) => console.error('session log: drafting failed', e?.message ?? e)); else await done;
      audit(db, c.world.id, me(res), 'sessionlog.draft', did);
      res.status(201).json(draftOut(db, draftRow(c.world.id, did), true));
    });

    r.get('/drafts/:id', requireGM, (req, res) => res.json(draftOut(db, draftRow(ctx(res).world.id, String(req.params.id)), true)));

    r.put('/drafts/:id', requireGM, (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      if (req.body?.title !== undefined) run(db, 'UPDATE sessionlog_drafts SET title = ?, updated_at = ? WHERE id = ?', str(req.body.title, 'title', { max: 200 }), now(), row.id);
      if (req.body?.markdown !== undefined) addVersion(row.id, md(req.body.markdown), 'edited by hand', me(res));
      res.json(draftOut(db, draftRow(c.world.id, row.id), true));
    });

    r.delete('/drafts/:id', requireGM, (req, res) => {
      const row = draftRow(ctx(res).world.id, String(req.params.id));
      stopWriting(row.id);
      run(db, 'DELETE FROM sessionlog_drafts WHERE id = ?', row.id);
      res.json({ ok: true });
    });

    r.post('/drafts/:id/revise', requireGM, async (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      const instruction = str(req.body?.instruction, 'instruction', { max: 2000 });
      const cur = draftOut(db, row).markdown;
      const changed = () => d.hub.emit(c.world.id, 'sessionlog', { action: 'drafted', draftId: row.id }, gmOnly);
      try {
        await whileWorking(row.id, 'revise', async () => {
          changed();
          const next = await limited(d, row.id, 'revise', (signal) => reviseSummary(d, cur, instruction, signal));
          keepModelText(d, row.id, row.current_version, next, `revised: ${instruction.slice(0, 80)}`, me(res));
        });
      } catch (e) {
        if (e instanceof GaveUp) throw new HttpError(e.stopped ? 409 : 504, `${e.message} The recap is as it was.`);
        throw e;
      } finally { changed(); }
      res.json(draftOut(db, draftRow(c.world.id, row.id), true));
    });

    // Stop the model on this draft: what is written so far stays, and the GM goes on by hand.
    r.post('/drafts/:id/stop', requireGM, (req, res) => {
      const row = draftRow(ctx(res).world.id, String(req.params.id));
      res.json({ stopped: stopWriting(row.id) });
    });

    // Ask the model (again) to write this draft, in the background, as a new version.
    r.post('/drafts/:id/write', requireGM, (req, res) => {
      const row = draftRow(ctx(res).world.id, String(req.params.id));
      if (writingState(row.id)) throw new HttpError(409, 'The model is already working on this recap.');
      if (row.entry_id) throw new HttpError(409, 'This recap is published. Make a new draft instead.');
      writeAgain(d, row).catch((e) => console.error('session log: drafting failed', e?.message ?? e));
      res.status(202).json(draftOut(db, draftRow(row.world_id, row.id), true));
    });

    r.post('/drafts/:id/restore', requireGM, (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      const n = Number(req.body?.version);
      const v = one<any>(db, 'SELECT * FROM sessionlog_versions WHERE draft_id = ? AND n = ?', row.id, n);
      if (!v) throw new HttpError(404, 'Version not found');
      addVersion(row.id, v.markdown, `restored version ${n}`, me(res));
      res.json(draftOut(db, draftRow(c.world.id, row.id), true));
    });

    r.get('/drafts/:id/versions/:n', requireGM, (req, res) => {
      const row = draftRow(ctx(res).world.id, String(req.params.id));
      const v = one<any>(db, 'SELECT * FROM sessionlog_versions WHERE draft_id = ? AND n = ?', row.id, Number(req.params.n));
      if (!v) throw new HttpError(404, 'Version not found');
      res.json({ n: v.n, note: v.note, createdAt: v.created_at, markdown: v.markdown });
    });

    // The day-by-day log: the GM edits the lines (or rebuilds them from the records) before publishing.
    // Once published, the day by day is edited live: the published entry (and so the calendar) follows the draft.
    const liveTimeline = (worldId: string, row: any) => {
      const t = one<any>(db, 'SELECT timeline FROM sessionlog_drafts WHERE id = ?', row.id)?.timeline ?? '[]';
      const n = run(db, 'UPDATE sessionlog_entries SET timeline = ? WHERE world_id = ? AND draft_id = ? AND unpublished_at IS NULL', t, worldId, row.id);
      if (n) d.hub.emit(worldId, 'sessionlog', { action: 'timeline', draftId: row.id }, () => true);
    };
    /** New lines go straight to the players once the session is out, so they are checked first like the summary was (words only, no model). */
    const mayGoLive = (worldId: string, row: any, items: TimelineItem[], force: boolean) => {
      const live = one<any>(db, 'SELECT timeline FROM sessionlog_entries WHERE world_id = ? AND draft_id = ? AND unpublished_at IS NULL', worldId, row.id);
      if (!live || force) return;
      const had = new Set(readTimeline(live.timeline).map((x) => x.text));
      const text = items.filter((x) => !had.has(x.text)).map((x) => x.text).join('\n\n');
      if (!text) return;
      const phrases = leakCheck(db, worldId, text);
      const found = [...phrases, ...rareTermCheck(db, worldId, text, phrases)];
      if (found.length) throw new HttpError(409, `This session is already published, and a line of the day by day repeats GM-only text: "${found[0].text.slice(0, 120)}". Reword that line first.`);
    };
    r.put('/drafts/:id/timeline', requireGM, (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      const items = cleanTimeline(db, c.world.id, req.body?.items);
      mayGoLive(c.world.id, row, items, req.body?.force === true);
      run(db, 'UPDATE sessionlog_drafts SET timeline = ?, updated_at = ? WHERE id = ?', JSON.stringify(items), now(), row.id);
      liveTimeline(c.world.id, row);
      res.json(draftOut(db, draftRow(c.world.id, row.id), true));
    });
    r.post('/drafts/:id/timeline/rebuild', requireGM, (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      // Lines the GM wrote by hand stay; the ones built from the records are made again.
      const built = buildTimeline(db, c.world.id, row.from_at, row.to_at);
      const travel = readTimeline(row.timeline).filter((x) => x.id.startsWith('tl_man') || x.id.startsWith('tl_trv'));
      mayGoLive(c.world.id, row, built, req.body?.force === true);
      run(db, 'UPDATE sessionlog_drafts SET timeline = ?, updated_at = ? WHERE id = ?', JSON.stringify(sortItems([...built, ...travel])), now(), row.id);
      liveTimeline(c.world.id, row);
      res.json(draftOut(db, draftRow(c.world.id, row.id), true));
    });

    // Approve the recap: what finishes an ending session. Publishing approves it too.
    r.post('/drafts/:id/approve', requireGM, (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      if (!draftOut(db, row).markdown.trim()) throw new HttpError(400, 'The summary is empty');
      const closed = approve(c.world.id, row, me(res));
      res.json({ ...draftOut(db, draftRow(c.world.id, row.id), true), sessionClosed: closed });
    });

    // Accept (or edit, or decline) the proposed date change. Nothing moves without this.
    r.post('/drafts/:id/date', requireGM, (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      if (row.date_status === 'accepted') throw new HttpError(409, 'The date change was already applied');
      if (req.body?.accept === false) {
        run(db, "UPDATE sessionlog_drafts SET date_status = 'declined', updated_at = ? WHERE id = ?", now(), row.id);
        return res.json(draftOut(db, draftRow(c.world.id, row.id), true));
      }
      const prop: DateProposal | null = row.proposal ? JSON.parse(row.proposal) : null;
      const b = req.body ?? {};
      // From the assistant: with no proposal on the draft it may only set the time the GM gave (minutes); it never
      // "accepts" a change that is not there. The GM still approves whatever it proposes.
      if (b.requireProposal === true && (!prop || row.date_status !== 'pending') && b.minutes === undefined) throw new HttpError(409, 'This draft proposes no date change, so there is nothing to accept. Give the time to set (minutes), or use advance_world_time.');
      const merged = cleanProposal({
        minutes: b.minutes ?? prop?.minutes,
        reason: b.reason ?? prop?.reason ?? '',
        travel: b.travel === undefined ? prop?.travel : b.travel,
        rests: b.rests === undefined ? prop?.rests : b.rests,
      });
      if (!merged) throw new HttpError(400, 'minutes must be a whole number above zero');
      let reason = merged.reason;
      if (merged.travel && !/travel/i.test(reason)) reason = `Travel ${merged.travel.from || '?'} to ${merged.travel.to || '?'}${merged.travel.route ? ` via ${merged.travel.route}` : ''}${reason ? `: ${reason}` : ''}`;
      const before = getClock(db, c.world.id).minutes;
      const entry = advance(db, d.hub, c.world.id, merged.minutes, reason || 'Session log', me(res));
      const after = before + merged.minutes;
      if (merged.travel) {
        addEvent(db, d.hub, c.world.id, {
          title: `Travel: ${merged.travel.from || '?'} to ${merged.travel.to || '?'}`, description: [merged.travel.route && `Route: ${merged.travel.route}`, merged.travel.days && `${merged.travel.days} days`].filter(Boolean).join('. '),
          start: before, end: after, visibility: 'party', kind: 'travel',
        }, me(res));
      }
      for (const rest of merged.rests ?? []) {
        addEvent(db, d.hub, c.world.id, { title: rest.kind === 'long' ? 'Long rest' : 'Short rest', start: before + (rest.minutesIn ?? merged.minutes), visibility: 'party', kind: 'rest' }, me(res));
      }
      const tl: TimelineItem[] = readTimeline(row.timeline);
      if (merged.travel) tl.push({ id: `tl_trv${Date.now().toString(36)}`, minutes: before, kind: 'went', text: `Travelled from ${merged.travel.from || '?'} to ${merged.travel.to || '?'}${merged.travel.route ? ` by ${merged.travel.route}` : ''}`, who: null });
      for (const [i, rest] of (merged.rests ?? []).entries()) tl.push({ id: `tl_trv${Date.now().toString(36)}r${i}`, minutes: before + (rest.minutesIn ?? merged.minutes), kind: 'rest', text: rest.kind === 'long' ? 'Long rest' : 'Short rest', who: null });
      run(db, "UPDATE sessionlog_drafts SET date_status = 'accepted', date_applied = ?, proposal = ?, timeline = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...merged, reason, logId: entry.id, before, after }), JSON.stringify(merged), JSON.stringify(sortItems(tl)), now(), row.id);
      audit(db, c.world.id, me(res), 'sessionlog.date', `${row.id} +${merged.minutes}m`);
      res.json(draftOut(db, draftRow(c.world.id, row.id), true));
    });

    /** Everything of a draft that players read once it is out: the title, the summary and the day by day. */
    const readable = (row: any) => { const o = draftOut(db, row); return [o.title, o.markdown, ...readTimeline(row.timeline).map((t) => t.text)].join('\n\n'); };
    r.get('/drafts/:id/leakcheck', requireGM, async (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      const { overlaps, audited, judges } = await fullLeakCheck(d, c.world.id, readable(row));
      res.json({ overlaps, blocked: overlaps.some((o) => o.aside), audited, judges });
    });

    r.post('/drafts/:id/publish', requireGM, async (req, res) => {
      const c = ctx(res);
      const row = draftRow(c.world.id, String(req.params.id));
      const draft = draftOut(db, row);
      if (!draft.markdown.trim()) throw new HttpError(400, 'The summary is empty');
      const { overlaps } = await fullLeakCheck(d, c.world.id, readable(row));
      const asides = overlaps.filter((o) => o.aside);
      if (asides.length) {
        res.status(409).json({ error: 'The summary repeats words from an aside. Asides are never published; remove these passages.', overlaps, blocked: true, forceAllowed: false });
        return;
      }
      if (overlaps.length && req.body?.force !== true) {
        res.status(409).json({ error: 'The summary repeats GM-only text. Fix these passages, or publish anyway.', overlaps, blocked: false, forceAllowed: true });
        return;
      }
      if (overlaps.length) audit(db, c.world.id, me(res), 'sessionlog.publish_forced', `${row.id} ${overlaps.length} overlaps`);

      const def = getCalendar(db, c.world.id).definition;
      const clock = getClock(db, c.world.id);
      const startMin = Math.min(row.world_start_minutes, clock.minutes);
      const endMin = clock.minutes;
      const existing = row.entry_id ? one<any>(db, 'SELECT * FROM sessionlog_entries WHERE id = ?', row.entry_id) : null;
      const number = existing?.number ?? ((one<any>(db, 'SELECT MAX(number) AS n FROM sessionlog_entries WHERE world_id = ?', c.world.id)?.n ?? 0) + 1);
      const eid = existing?.id ?? id('sle_');
      // A session event on the in-world date, so the calendar shows it.
      const ev = { title: /^session\b/i.test(String(draft.title).trim()) ? draft.title : `Session ${number}: ${draft.title}`, description: '', start: startMin, end: endMin > startMin ? endMin : null, visibility: 'party', kind: 'session' };
      let eventId: string | null = existing?.event_id ?? null;
      try {
        if (eventId) updateEvent(db, d.hub, c.world.id, eventId, ev);
        else eventId = addEvent(db, d.hub, c.world.id, ev, me(res)).id;
      } catch (e: any) {
        if (e?.status !== 404) throw e;
        eventId = addEvent(db, d.hub, c.world.id, ev, me(res)).id;
      }
      tx(db, () => {
        if (existing) {
          run(db, 'UPDATE sessionlog_entries SET title = ?, version_n = ?, summary = ?, world_from_minutes = ?, world_to_minutes = ?, world_from_label = ?, world_to_label = ?, event_id = ?, published_at = ?, published_by = ?, unpublished_at = NULL, timeline = ? WHERE id = ?',
            draft.title, draft.version, draft.markdown, startMin, endMin, formatDate(def, startMin), formatDate(def, endMin), eventId, now(), me(res), row.timeline ?? '[]', eid);
        } else {
          run(db, 'INSERT INTO sessionlog_entries (id, world_id, number, title, draft_id, version_n, summary, session_at, world_from_minutes, world_to_minutes, world_from_label, world_to_label, event_id, published_at, published_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            eid, c.world.id, number, draft.title, row.id, draft.version, draft.markdown, row.from_at, startMin, endMin, formatDate(def, startMin), formatDate(def, endMin), eventId, now(), me(res));
          run(db, 'UPDATE sessionlog_entries SET timeline = ? WHERE id = ?', row.timeline ?? '[]', eid);
        }
        run(db, 'UPDATE sessionlog_drafts SET entry_id = ?, updated_at = ? WHERE id = ?', eid, now(), row.id);
      });
      const out = one<any>(db, 'SELECT * FROM sessionlog_entries WHERE id = ?', eid);
      audit(db, c.world.id, me(res), 'sessionlog.publish', `${eid} #${number}`);
      announce(c.world.id, 'published', out);
      const closed = approve(c.world.id, draftRow(c.world.id, row.id), me(res));
      res.json({ ...entryOut(out), draftId: row.id, overlaps, sessionClosed: closed });
    });

    r.post('/:id/unpublish', requireGM, (req, res) => {
      const c = ctx(res);
      const e = one<any>(db, 'SELECT * FROM sessionlog_entries WHERE id = ? AND world_id = ?', String(req.params.id), c.world.id);
      if (!e) throw new HttpError(404, 'Entry not found');
      if (e.event_id) { try { deleteEvent(db, d.hub, c.world.id, e.event_id); } catch { /* already gone */ } }
      run(db, 'UPDATE sessionlog_entries SET unpublished_at = ?, event_id = NULL WHERE id = ?', now(), e.id);
      const out = one<any>(db, 'SELECT * FROM sessionlog_entries WHERE id = ?', e.id);
      audit(db, c.world.id, me(res), 'sessionlog.unpublish', e.id);
      announce(c.world.id, 'unpublished', out);
      res.json({ ...entryOut(out), draftId: out.draft_id });
    });

    r.get('/:id', (req, res) => {
      const c = ctx(res);
      const e = one<any>(db, 'SELECT * FROM sessionlog_entries WHERE id = ? AND world_id = ?', String(req.params.id), c.world.id);
      // A player gets "not found" for an unpublished entry, the same as for one that does not exist.
      if (!e || (!isGM(res) && e.unpublished_at !== null)) throw new HttpError(404, 'Entry not found');
      res.json(isGM(res) ? { ...entryOut(e), draftId: e.draft_id } : entryOut(e));
    });

    return r;
  },
  mcpTools: [
    { name: 'list_session_log_drafts', gmOnly: true, description: 'GM: the session log drafts waiting for review (title, version, whether the proposed date change is pending).', props: {}, call: () => ({ method: 'GET', path: '/sessionlog/drafts' }) },
    { name: 'read_session_log_draft', gmOnly: true, description: 'GM: one draft: its Markdown summary, the proposed date change and the versions.', props: { draftId: { type: 'string' } }, required: ['draftId'], call: (a) => ({ method: 'GET', path: `/sessionlog/drafts/${encodeURIComponent(String(a.draftId))}` }) },
    { name: 'edit_session_log_draft', write: true, description: 'GM: replace the draft text and/or title (kept as a new version).', props: { draftId: { type: 'string' }, markdown: { type: 'string' }, title: { type: 'string' } }, required: ['draftId'], call: (a) => ({ method: 'PUT', path: `/sessionlog/drafts/${encodeURIComponent(String(a.draftId))}`, body: { markdown: a.markdown, title: a.title } }) },
    { name: 'decide_session_date', write: true, description: "GM: accept (optionally with other minutes or a reason) or decline the in-world date change a draft proposes. Accept only what the draft proposes (dateStatus pending); with no proposal, say so, unless the GM gave the time (then pass minutes). Accepting moves the world clock.", props: { draftId: { type: 'string' }, accept: { type: 'boolean', description: 'false declines' }, minutes: { type: 'integer', description: 'Override the proposed minutes' }, reason: { type: 'string' } }, required: ['draftId'], call: (a) => ({ method: 'POST', path: `/sessionlog/drafts/${encodeURIComponent(String(a.draftId))}/date`, body: { accept: a.accept !== false, minutes: a.minutes, reason: a.reason, requireProposal: true } }) },
    {
      name: 'edit_session_log_timeline', write: true,
      description: "GM: replace a draft's day-by-day log (where the party went, what people did, who they met), published with the session log onto the world calendar. items: [{minutes (world clock minutes, see get_world_date), kind: went|did|met|rest, text, who (account id from list_members, or null for the party)}]. Read the draft first and keep its lines you do not change.",
      props: { draftId: { type: 'string' }, items: { type: 'array', items: { type: 'object', properties: { minutes: { type: 'integer' }, kind: { type: 'string', enum: ['went', 'did', 'met', 'rest'] }, text: { type: 'string' }, who: { type: 'string' } }, required: ['minutes', 'text'] } } },
      required: ['draftId', 'items'],
      call: (a) => ({ method: 'PUT', path: `/sessionlog/drafts/${encodeURIComponent(String(a.draftId))}/timeline`, body: { items: a.items } }),
    },
    { name: 'approve_session_recap', write: true, description: 'GM: approve a recap draft without publishing it. When a session is ending (the table chat ended or the recording stopped), this finishes it and the after-session work runs (session cache, the embed and story bible batch). Publishing approves too.', props: { draftId: { type: 'string' } }, required: ['draftId'], call: (a) => ({ method: 'POST', path: `/sessionlog/drafts/${encodeURIComponent(String(a.draftId))}/approve` }) },
    { name: 'session_closing_state', gmOnly: true, description: 'GM: whether the last session is still ending (waiting for its recap to be approved), since when, and the recap draft the model wrote for it (draftId).', props: {}, call: () => ({ method: 'GET', path: '/sessionlog/closing' }) },
    { name: 'session_wrapup', gmOnly: true, description: "GM: the session that just ended: whether it is still ending, the recap draft, the table chat and the recording, the world date, and the GM's notes for the next sessions.", props: {}, call: () => ({ method: 'GET', path: '/sessionlog/wrapup' }) },
    { name: 'add_next_session_note', write: true, description: "GM: leave a note for the next sessions. It goes into the session cache, so the assistants read it from then on. for: 'gm' (Minerva), 'players' (every player's Squire) or a player's account id. keep: true for a world note that always stays; otherwise it leaves after two sessions nobody used it.", props: { text: { type: 'string' }, title: { type: 'string' }, for: { type: 'string' }, keep: { type: 'boolean' } }, required: ['text'], call: (a) => ({ method: 'POST', path: '/sessionlog/wrapup/notes', body: { text: a.text, title: a.title, for: a.for, keep: a.keep === true } }) },
    { name: 'publish_session_log', write: true, description: 'GM: publish a draft to the players as the next session log entry. Refused if it repeats GM asides; GM-only overlaps need force.', props: { draftId: { type: 'string' }, force: { type: 'boolean' } }, required: ['draftId'], call: (a) => ({ method: 'POST', path: `/sessionlog/drafts/${encodeURIComponent(String(a.draftId))}/publish`, body: { force: a.force === true ? true : undefined } }) },
    { name: 'list_session_log', description: 'The session log: published summaries of past sessions, newest first, with the in-world dates they cover. Players only ever see published entries.', props: {}, call: () => ({ method: 'GET', path: '/sessionlog' }) },
    {
      name: 'draft_session_summary', write: true,
      description: "Draft a summary of a session for the GM to review (never published by this tool). Built from the players' transcript, combat, loot, coin, purchases and clock changes. Give audioSessionId, or from/to (ISO date-times).",
      props: { audioSessionId: { type: 'string', description: 'The audio session to summarise' }, from: { type: 'string', description: 'Start, ISO date-time' }, to: { type: 'string', description: 'End, ISO date-time' }, title: { type: 'string' } },
      call: (a) => ({ method: 'POST', path: '/sessionlog/drafts', body: { audioSessionId: a.audioSessionId, from: a.from, to: a.to, title: a.title } }),
    },
  ],
};
export default feature;
