// Session Zero and Safety Tools: a lines-and-veils checklist each person fills in privately (fine, veil = may happen
// off-screen, line = never), a table summary that names topics but never people, the GM's session zero answers, an
// anonymous Pause any member can press (the screen dims for everyone, music and ambience duck, the lights can change),
// and a short check-in after each session. The table's lines and veils go into every assistant's context
// (core/notes.ts), so Minerva and each Squire steer clear of them.
//
//   GET    /api/worlds/:world/safety                    everything this viewer may see
//   GET    /api/worlds/:world/safety/summary            { lines, veils, questions } (MCP)
//   PUT    /api/worlds/:world/safety/mine               { answers?: { <topicId>: fine|veil|line|'' }, note?, anonymous?, done? }
//   POST   /api/worlds/:world/safety/topics             { label, group? } (GM)
//   PATCH  /api/worlds/:world/safety/topics/:id         { label?, group? } (GM)
//   DELETE /api/worlds/:world/safety/topics/:id         (GM)
//   POST   /api/worlds/:world/safety/starters           add the starter topics and questions that are missing (GM)
//   PUT    /api/worlds/:world/safety/questions          { questions: [{ q, a }] } (GM)
//   POST   /api/worlds/:world/safety/pause              { kind?: pause|skip } any member; nobody is told who pressed it
//   POST   /api/worlds/:world/safety/resume             (GM)
//   POST   /api/worlds/:world/safety/checkin            { title? } open a check-in now (GM; one opens by itself when a session closes)
//   DELETE /api/worlds/:world/safety/checkin            close it (GM)
//   POST   /api/worlds/:world/safety/checkin/answer     { mood: good|okay|talk, note?, anonymous? } (players)
//
// Live event `safety` (no data) on every change; the app refetches.
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone } from '../../core/events.ts';
import { addAlertSource } from '../../core/alerts.ts';
import { addAssistantNote } from '../../core/notes.ts';
import { HttpError, id as newId, now, parseJson, str } from '../../core/util.ts';
import { ctx } from '../../routes/_shared.ts';
import { currentSession } from '../sessionchat/chat.ts';
import { sendSound } from '../sound/send.ts';
import { addLightHook, lightCue } from '../lights/hooks.ts';
import { STARTER_QUESTIONS, STARTER_TOPICS } from './topics.ts';

const schema = `
CREATE TABLE IF NOT EXISTS safety_topics (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  grp TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  ord INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS safety_topics_label ON safety_topics (world_id, label COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS safety_answers (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  topic_id TEXT NOT NULL REFERENCES safety_topics(id) ON DELETE CASCADE,
  level TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id, topic_id)
);
CREATE TABLE IF NOT EXISTS safety_people (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  anonymous INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id)
);
CREATE TABLE IF NOT EXISTS safety_world (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  seeded INTEGER NOT NULL DEFAULT 0,
  questions TEXT NOT NULL DEFAULT '[]',
  paused INTEGER NOT NULL DEFAULT 0,
  pause_kind TEXT NOT NULL DEFAULT '',
  paused_at TEXT,
  volumes TEXT NOT NULL DEFAULT '{}',
  checkin_id TEXT,
  checkin_title TEXT NOT NULL DEFAULT '',
  checkin_at TEXT
);
CREATE TABLE IF NOT EXISTS safety_checkins (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  checkin_id TEXT NOT NULL,
  account_id TEXT,
  mood TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS safety_checkin_done (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  checkin_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  PRIMARY KEY (world_id, checkin_id, account_id)
);
`;

export const LEVELS = ['fine', 'veil', 'line'] as const;
export type Level = (typeof LEVELS)[number];
const RANK: Record<string, number> = { '': 0, fine: 1, veil: 2, line: 3 };
const MOODS = ['good', 'okay', 'talk'] as const;
const MAX_TOPICS = 120;
const PAUSE_GAP_MS = 10_000;

interface Topic { id: string; grp: string; label: string; ord: number }
interface WorldRow { world_id: string; seeded: number; questions: string; paused: number; pause_kind: string; paused_at: string | null; volumes: string; checkin_id: string | null; checkin_title: string; checkin_at: string | null }

const worldRow = (db: DB, w: string): WorldRow => {
  run(db, 'INSERT OR IGNORE INTO safety_world (world_id) VALUES (?)', w);
  return one<WorldRow>(db, 'SELECT * FROM safety_world WHERE world_id = ?', w)!;
};

/** Add the starter topics and questions the world lacks. Returns how many topics were added. */
function seed(db: DB, w: string): number {
  let added = 0;
  tx(db, () => {
    const base = one<{ n: number }>(db, 'SELECT COALESCE(MAX(ord), 0) AS n FROM safety_topics WHERE world_id = ?', w)!.n;
    STARTER_TOPICS.forEach((t, i) => {
      if (one(db, 'SELECT 1 FROM safety_topics WHERE world_id = ? AND label = ? COLLATE NOCASE', w, t.label)) return;
      run(db, 'INSERT INTO safety_topics (id, world_id, grp, label, ord, created_at) VALUES (?, ?, ?, ?, ?, ?)', newId('stp_'), w, t.group, t.label, base + i + 1, now());
      added++;
    });
    const row = worldRow(db, w);
    const qs = parseJson<{ q: string; a: string }[]>(row.questions, []);
    for (const q of STARTER_QUESTIONS) if (!qs.some((x) => x.q.toLowerCase() === q.toLowerCase())) qs.push({ q, a: '' });
    run(db, 'UPDATE safety_world SET seeded = 1, questions = ? WHERE world_id = ?', JSON.stringify(qs), w);
  });
  return added;
}
const topicsOf = (db: DB, w: string): Topic[] => {
  if (!worldRow(db, w).seeded) seed(db, w);
  return all<Topic>(db, 'SELECT id, grp, label, ord FROM safety_topics WHERE world_id = ? ORDER BY ord, label', w);
};

/** The table's level per topic: the strictest of everyone's answers. Never says whose. */
export function summary(db: DB, w: string): { topicId: string; label: string; group: string; level: Level | '' }[] {
  const strict = new Map<string, string>();
  for (const a of all<{ topic_id: string; level: string }>(db, 'SELECT topic_id, level FROM safety_answers WHERE world_id = ?', w)) {
    if ((RANK[a.level] ?? 0) > (RANK[strict.get(a.topic_id) ?? ''] ?? 0)) strict.set(a.topic_id, a.level);
  }
  return topicsOf(db, w).map((t) => ({ topicId: t.id, label: t.label, group: t.grp, level: (strict.get(t.id) ?? '') as Level | '' }));
}

/** "Lines: …  Veils: …" for the assistants, or ''. */
export function safetyNote(db: DB, w: string): string {
  const s = summary(db, w);
  const lines = s.filter((x) => x.level === 'line').map((x) => x.label);
  const veils = s.filter((x) => x.level === 'veil').map((x) => x.label);
  if (!lines.length && !veils.length) return '';
  const out = ['The table\'s safety tools (agreed by the players; follow them in everything you write, recaps and suggestions included):'];
  if (lines.length) out.push(`Lines, never include these, not even in passing: ${lines.join('; ')}.`);
  if (veils.length) out.push(`Veils, these may happen off-screen but are never described: ${veils.join('; ')}.`);
  return out.join('\n');
}

const members = (db: DB, w: string) => all<{ account_id: string; role: string }>(db, 'SELECT account_id, role FROM members WHERE world_id = ?', w);

// The music and ambience volumes before a pause, so Resume puts them back. Only a volume change: nothing restarts.
type Volumes = { music?: number; layers?: Record<string, number> };
const soundNow = (d: Deps, w: string) => {
  const st = one<{ music: string | null; ambience: string | null }>(d.db, 'SELECT music, ambience FROM sound_state WHERE world_id = ?', w);
  return { music: parseJson<any>(st?.music, null), ambience: parseJson<any>(st?.ambience, null) };
};
function setVolumes(d: Deps, w: string, pick: (ch: string, cur: number) => number, fadeMs: number): Volumes {
  const out: Volumes = {};
  try {
    const { music, ambience } = soundNow(d, w);
    if (music?.url) {
      const was = typeof music.volume === 'number' ? music.volume : 0.7;
      out.music = was;
      sendSound(d, w, { channel: 'music', action: 'set', url: music.url, id: music.id, volume: pick('music', was), loop: !!music.loop, fadeMs, target: music.target ?? 'table' });
    }
    for (const l of Array.isArray(ambience?.layers) ? ambience.layers : []) {
      if (!l?.url) continue;
      const was = typeof l.volume === 'number' ? l.volume : 0.5;
      (out.layers ??= {})[l.kind] = was;
      sendSound(d, w, { channel: 'ambience', action: 'set', url: l.url, id: l.id, layer: l.kind, volume: pick(`layer:${l.kind}`, was), loop: true, fadeMs, target: ambience.target ?? 'table' });
    }
  } catch { /* no sound set up */ }
  return out;
}
const duck = (d: Deps, w: string) => setVolumes(d, w, (_ch, v) => Math.min(v, 0.1), 800);
const unduck = (d: Deps, w: string, before: Volumes) => setVolumes(d, w, (ch, v) => (ch === 'music' ? before.music : before.layers?.[ch.slice(6)]) ?? v, 1500);

/** Open a check-in for the session that just closed (or a GM-made one). Replaces an open one. */
export function openCheckin(d: Deps, w: string, title: string) {
  worldRow(d.db, w);
  run(d.db, 'UPDATE safety_world SET checkin_id = ?, checkin_title = ?, checkin_at = ? WHERE world_id = ?', newId('sck_'), title.slice(0, 120), now(), w);
  d.hub.emit(w, 'safety', {}, everyone);
}

const lastPause = new Map<string, number>();

addLightHook({ key: 'safety-pause', label: 'The table is paused', from: 'Safety tools', color: '#3050ff' });
addLightHook({ key: 'safety-resume', label: 'The table goes on after a pause', from: 'Safety tools', color: '#ffffff' });
addAssistantNote((db, w) => { try { return safetyNote(db, w); } catch { return ''; } });
// A player who has not filled in the checklist, or has a check-in waiting, sees it on their glance and phone.
addAlertSource((d, w, slug, accountId, isGM) => {
  if (isGM) return [];
  const row = one<WorldRow>(d.db, 'SELECT * FROM safety_world WHERE world_id = ?', w);
  if (!row) return [];
  const out = [];
  if (row.checkin_id && !one(d.db, 'SELECT 1 FROM safety_checkin_done WHERE world_id = ? AND checkin_id = ? AND account_id = ?', w, row.checkin_id, accountId)) {
    out.push({ id: `safety-checkin-${row.checkin_id}`, kind: 'request' as const, title: 'How did the last session feel?', body: 'A quick check-in, three taps. You can answer without your name.', path: `/w/${slug}/safety` });
  }
  return out;
});

const feature: Feature = {
  id: 'safety',
  schema,
  worldMount: 'safety',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    const W = (res: any) => ctx(res).world.id;
    const V = (res: any) => ctx(res).viewer;
    const changed = (w: string) => d.hub.emit(w, 'safety', {}, everyone);
    const levelOf = (v: unknown, f: string): Level | '' => { const s = String(v ?? ''); if (s !== '' && !(LEVELS as readonly string[]).includes(s)) throw new HttpError(400, `${f} must be fine, veil, line or empty`); return s as Level | ''; };
    const labelOf = (v: unknown) => { const s = str(v, 'label', { max: 80 }).trim(); if (!s) throw new HttpError(400, 'label is required'); return s; };

    r.get('/', requirePlayerOrGM, (_req, res) => {
      const w = W(res);
      const v = V(res);
      const topics = topicsOf(db, w);
      const row = worldRow(db, w);
      const mine = one<any>(db, 'SELECT * FROM safety_people WHERE world_id = ? AND account_id = ?', w, v.accountId);
      const myAnswers = Object.fromEntries(all<{ topic_id: string; level: string }>(db, 'SELECT topic_id, level FROM safety_answers WHERE world_id = ? AND account_id = ?', w, v.accountId).map((a) => [a.topic_id, a.level]));
      const out: any = {
        levels: LEVELS,
        topics: topics.map((t) => ({ id: t.id, label: t.label, group: t.grp })),
        mine: { answers: myAnswers, note: mine?.note ?? '', anonymous: !!mine?.anonymous, done: !!mine?.done_at },
        summary: summary(db, w),
        questions: parseJson(row.questions, []),
        state: { paused: !!row.paused, kind: row.pause_kind, at: row.paused_at, live: !!currentSession(db, w) },
        checkin: row.checkin_id ? { id: row.checkin_id, title: row.checkin_title, at: row.checkin_at, answered: !!one(db, 'SELECT 1 FROM safety_checkin_done WHERE world_id = ? AND checkin_id = ? AND account_id = ?', w, row.checkin_id, v.accountId) } : null,
      };
      if (v.role === 'gm') {
        const people = all<any>(db, 'SELECT * FROM safety_people WHERE world_id = ?', w);
        const byAcc = new Map(people.map((p) => [p.account_id, p]));
        out.people = members(db, w).filter((m) => m.role !== 'gm').map((m) => {
          const p = byAcc.get(m.account_id);
          const anon = !!p?.anonymous;
          return {
            accountId: m.account_id, done: !!p?.done_at, anonymous: anon,
            // An anonymous answer counts in the summary, but the GM does not see it per person.
            answers: anon ? null : Object.fromEntries(all<{ topic_id: string; level: string }>(db, 'SELECT topic_id, level FROM safety_answers WHERE world_id = ? AND account_id = ?', w, m.account_id).map((a) => [a.topic_id, a.level])),
            note: anon ? '' : p?.note ?? '',
          };
        });
        if (row.checkin_id) {
          out.checkinAnswers = all<any>(db, 'SELECT account_id, mood, note, created_at FROM safety_checkins WHERE world_id = ? AND checkin_id = ? ORDER BY created_at', w, row.checkin_id)
            .map((c) => ({ accountId: c.account_id, mood: c.mood, note: c.note, at: c.created_at }));
          out.checkinWaiting = members(db, w).filter((m) => m.role !== 'gm' && !one(db, 'SELECT 1 FROM safety_checkin_done WHERE world_id = ? AND checkin_id = ? AND account_id = ?', w, row.checkin_id, m.account_id)).length;
        }
      }
      res.json(out);
    });

    r.get('/summary', requirePlayerOrGM, (_req, res) => {
      const w = W(res);
      const s = summary(db, w);
      res.json({
        lines: s.filter((x) => x.level === 'line').map((x) => x.label),
        veils: s.filter((x) => x.level === 'veil').map((x) => x.label),
        questions: parseJson<{ q: string; a: string }[]>(worldRow(db, w).questions, []).filter((x) => x.a),
        paused: !!worldRow(db, w).paused,
      });
    });

    r.put('/mine', requirePlayerOrGM, (req, res) => {
      const w = W(res);
      const v = V(res);
      const b = req.body ?? {};
      const known = new Set(topicsOf(db, w).map((t) => t.id));
      tx(db, () => {
        if (b.answers !== undefined) {
          if (typeof b.answers !== 'object' || b.answers === null || Array.isArray(b.answers)) throw new HttpError(400, 'answers must map topic ids to fine, veil or line');
          for (const [tid, lv] of Object.entries(b.answers)) {
            if (!known.has(tid)) throw new HttpError(400, 'answers can only name this world\'s topics');
            const level = levelOf(lv, `answers.${tid}`);
            if (!level) run(db, 'DELETE FROM safety_answers WHERE world_id = ? AND account_id = ? AND topic_id = ?', w, v.accountId, tid);
            else run(db, 'INSERT INTO safety_answers (world_id, account_id, topic_id, level) VALUES (?, ?, ?, ?) ON CONFLICT (world_id, account_id, topic_id) DO UPDATE SET level = excluded.level', w, v.accountId, tid, level);
          }
        }
        const cur = one<any>(db, 'SELECT * FROM safety_people WHERE world_id = ? AND account_id = ?', w, v.accountId);
        const note = b.note === undefined ? cur?.note ?? '' : str(b.note, 'note', { max: 1000, optional: true });
        const anon = b.anonymous === undefined ? cur?.anonymous ?? 0 : b.anonymous ? 1 : 0;
        const done = b.done === undefined ? cur?.done_at ?? null : b.done ? cur?.done_at ?? now() : null;
        run(db, 'INSERT INTO safety_people (world_id, account_id, note, anonymous, done_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (world_id, account_id) DO UPDATE SET note = excluded.note, anonymous = excluded.anonymous, done_at = excluded.done_at, updated_at = excluded.updated_at',
          w, v.accountId, note, anon, done, now());
      });
      changed(w);
      res.json({ ok: true });
    });

    r.post('/topics', requireGM, (req, res) => {
      const w = W(res);
      topicsOf(db, w);
      if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM safety_topics WHERE world_id = ?', w)!.n >= MAX_TOPICS) throw new HttpError(409, `A world holds at most ${MAX_TOPICS} topics`);
      const label = labelOf(req.body?.label);
      if (one(db, 'SELECT 1 FROM safety_topics WHERE world_id = ? AND label = ? COLLATE NOCASE', w, label)) throw new HttpError(409, `${label} is already on the list`);
      const ord = one<{ n: number }>(db, 'SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM safety_topics WHERE world_id = ?', w)!.n;
      const tid = newId('stp_');
      run(db, 'INSERT INTO safety_topics (id, world_id, grp, label, ord, created_at) VALUES (?, ?, ?, ?, ?, ?)', tid, w, str(req.body?.group, 'group', { max: 40, optional: true }) || 'Our table', label, ord, now());
      changed(w);
      res.status(201).json({ id: tid, label });
    });

    r.patch('/topics/:id', requireGM, (req, res) => {
      const w = W(res);
      const t = one<Topic>(db, 'SELECT * FROM safety_topics WHERE id = ? AND world_id = ?', String(req.params.id), w);
      if (!t) throw new HttpError(404, 'No such topic');
      const label = req.body?.label === undefined ? t.label : labelOf(req.body.label);
      if (one(db, 'SELECT 1 FROM safety_topics WHERE world_id = ? AND label = ? COLLATE NOCASE AND id != ?', w, label, t.id)) throw new HttpError(409, `${label} is already on the list`);
      run(db, 'UPDATE safety_topics SET label = ?, grp = ? WHERE id = ?', label, req.body?.group === undefined ? t.grp : str(req.body.group, 'group', { max: 40 }), t.id);
      changed(w);
      res.json({ ok: true });
    });

    r.delete('/topics/:id', requireGM, (req, res) => {
      const w = W(res);
      run(db, 'DELETE FROM safety_answers WHERE world_id = ? AND topic_id = ?', w, String(req.params.id));
      const n = run(db, 'DELETE FROM safety_topics WHERE id = ? AND world_id = ?', String(req.params.id), w);
      if (!n) throw new HttpError(404, 'No such topic');
      changed(w);
      res.json({ ok: true });
    });

    r.post('/starters', requireGM, (_req, res) => {
      const added = seed(db, W(res));
      changed(W(res));
      res.json({ added });
    });

    r.put('/questions', requireGM, (req, res) => {
      const w = W(res);
      const qs = req.body?.questions;
      if (!Array.isArray(qs) || qs.length > 40) throw new HttpError(400, 'questions must be a list of at most 40');
      const clean = qs.map((x: any, i: number) => {
        const q = String(x?.q ?? '').trim().slice(0, 200);
        if (!q) throw new HttpError(400, `Question ${i + 1} is empty`);
        return { q, a: String(x?.a ?? '').trim().slice(0, 1000) };
      });
      worldRow(db, w);
      run(db, 'UPDATE safety_world SET questions = ? WHERE world_id = ?', JSON.stringify(clean), w);
      changed(w);
      res.json({ questions: clean });
    });

    r.post('/pause', requirePlayerOrGM, (req, res) => {
      const w = W(res);
      const kind = req.body?.kind === 'skip' ? 'skip' : 'pause';
      const row = worldRow(db, w);
      if (row.paused) return res.json({ paused: true, already: true });
      const last = lastPause.get(w) ?? 0;
      if (Date.now() - last < PAUSE_GAP_MS) return res.json({ paused: false, already: true });
      lastPause.set(w, Date.now());
      // Who pressed it is never stored or sent: the GM sees only that the table is paused.
      const volumes = duck(d, w);
      run(db, 'UPDATE safety_world SET paused = 1, pause_kind = ?, paused_at = ?, volumes = ? WHERE world_id = ?', kind, now(), JSON.stringify(volumes), w);
      lightCue(d, w, 'safety-pause');
      changed(w);
      res.json({ paused: true });
    });

    r.post('/resume', requireGM, (_req, res) => {
      const w = W(res);
      const row = worldRow(db, w);
      if (!row.paused) return res.json({ paused: false });
      unduck(d, w, parseJson<Volumes>(row.volumes, {}));
      run(db, 'UPDATE safety_world SET paused = 0, pause_kind = \'\', paused_at = NULL, volumes = \'{}\' WHERE world_id = ?', w);
      lightCue(d, w, 'safety-resume');
      changed(w);
      res.json({ paused: false });
    });

    r.post('/checkin', requireGM, (req, res) => {
      openCheckin(d, W(res), str(req.body?.title, 'title', { max: 120, optional: true }) || `Check-in, ${new Date().toISOString().slice(0, 10)}`);
      res.json({ ok: true });
    });

    r.delete('/checkin', requireGM, (_req, res) => {
      run(db, 'UPDATE safety_world SET checkin_id = NULL, checkin_title = \'\', checkin_at = NULL WHERE world_id = ?', W(res));
      changed(W(res));
      res.json({ ok: true });
    });

    r.post('/checkin/answer', requirePlayerOrGM, (req, res) => {
      const w = W(res);
      const v = V(res);
      const row = worldRow(db, w);
      if (!row.checkin_id) throw new HttpError(409, 'There is no check-in open');
      const mood = String(req.body?.mood ?? '');
      if (!(MOODS as readonly string[]).includes(mood)) throw new HttpError(400, 'mood must be good, okay or talk');
      if (one(db, 'SELECT 1 FROM safety_checkin_done WHERE world_id = ? AND checkin_id = ? AND account_id = ?', w, row.checkin_id, v.accountId)) throw new HttpError(409, 'You already answered this check-in');
      tx(db, () => {
        run(db, 'INSERT INTO safety_checkin_done (world_id, checkin_id, account_id) VALUES (?, ?, ?)', w, row.checkin_id, v.accountId);
        run(db, 'INSERT INTO safety_checkins (id, world_id, checkin_id, account_id, mood, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          newId('sca_'), w, row.checkin_id, req.body?.anonymous ? null : v.accountId, mood, str(req.body?.note, 'note', { max: 1000, optional: true }), now());
      });
      changed(w);
      res.json({ ok: true });
    });

    return r;
  },
  // A check-in opens by itself when a session closes (the GM approved the recap, sessionlog/closing.ts).
  start: (d: Deps) => {
    const off = d.hub.tap((w: string, type: string) => {
      if (type !== 'session-closed') return;
      try { if (one(d.db, 'SELECT 1 FROM safety_world WHERE world_id = ? AND seeded = 1', w)) openCheckin(d, w, `After the session of ${new Date().toISOString().slice(0, 10)}`); }
      catch (e: any) { console.error('safety: check-in failed', e?.message ?? e); }
    });
    return typeof off === 'function' ? off : () => {};
  },
  mcpTools: [
    { name: 'safety_summary', description: 'The table\'s safety tools: lines (never include), veils (only off-screen) and the GM\'s session zero answers (tone, character death, PvP...). Never says which player asked for what. Check it before writing a scene, an event or a recap with dark content.', props: {}, call: () => ({ method: 'GET', path: '/safety/summary' }) },
  ],
};

export default feature;
