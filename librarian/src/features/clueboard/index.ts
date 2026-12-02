// The clue board: the GM's session notes as a detective's cork board. Cards (a note, a thread, a clue, a person, a place,
// a session) pinned anywhere on the board, and red string between any two. A thread needs no arc: it is a card, and it
// branches by tying string to the next idea. "Pin up threads" brings the open hooks and players' goals from the
// campaign memory onto the board once each (a card keeps the page it came from in `ref`).
//
// GM only, all of it: the board holds the GM's plans. Live event `clueboard` (GM only).
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { requireGM } from '../../core/auth.ts';
import { gmOnly } from '../../core/events.ts';
import { HttpError, id as newId, int, now, str } from '../../core/util.ts';
import { ctx } from '../../routes/_shared.ts';
import { threadsOf } from '../minerva/context.ts';

const schema = `
CREATE TABLE IF NOT EXISTS clue_cards (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL DEFAULT '',
  x INTEGER NOT NULL DEFAULT 0,
  y INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS clue_cards_world ON clue_cards (world_id);
CREATE TABLE IF NOT EXISTS clue_strings (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  a TEXT NOT NULL REFERENCES clue_cards(id) ON DELETE CASCADE,
  b TEXT NOT NULL REFERENCES clue_cards(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS clue_strings_world ON clue_strings (world_id);
`;

export const KINDS = ['note', 'thread', 'clue', 'person', 'place', 'session'] as const;
/** The board's size in board units; cards are kept inside it. */
export const BOARD = { w: 2400, h: 1600 };
const MAX_CARDS = 400;
const MAX_STRINGS = 800;

interface Card { id: string; kind: string; title: string; text: string; ref: string; x: number; y: number; updated_at: string }
interface Str { id: string; a: string; b: string; label: string }
const cardOut = (c: Card) => ({ id: c.id, kind: c.kind, title: c.title, text: c.text, ref: c.ref || null, x: c.x, y: c.y, updatedAt: c.updated_at });

const feature: Feature = {
  id: 'clueboard',
  schema,
  worldMount: 'clueboard',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    r.use(requireGM);
    const W = (res: any) => ctx(res).world.id;
    const changed = (res: any) => d.hub.emit(W(res), 'clueboard', {}, gmOnly);
    const kindOf = (v: unknown) => {
      const k = str(v, 'kind', { max: 20 });
      if (!(KINDS as readonly string[]).includes(k)) throw new HttpError(400, `kind must be one of ${KINDS.join(', ')}`);
      return k;
    };
    const titleOf = (v: unknown) => { const t = str(v, 'title', { max: 120 }).trim(); if (!t) throw new HttpError(400, 'title is required'); return t; };
    const textOf = (v: unknown) => str(v, 'text', { max: 4000, optional: true }).trim();
    const xOf = (v: unknown) => int(v ?? 0, "x", { min: 0, max: BOARD.w }) ?? 0;
    const yOf = (v: unknown) => int(v ?? 0, "y", { min: 0, max: BOARD.h }) ?? 0;
    const cardIn = (res: any, id: unknown) => {
      const c = one<Card>(db, 'SELECT * FROM clue_cards WHERE id = ? AND world_id = ?', String(id ?? ''), W(res));
      if (!c) throw new HttpError(404, 'No such card on the board');
      return c;
    };
    const count = (res: any, table: string) => one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table} WHERE world_id = ?`, W(res))!.n;
    const add = (res: any, c: { kind: string; title: string; text: string; ref: string; x: number; y: number }) => {
      if (count(res, 'clue_cards') >= MAX_CARDS) throw new HttpError(400, `A board holds at most ${MAX_CARDS} cards`);
      const id = newId('clu_');
      const at = now();
      run(db, 'INSERT INTO clue_cards (id, world_id, kind, title, text, ref, x, y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, W(res), c.kind, c.title, c.text, c.ref, c.x, c.y, at, at);
      return one<Card>(db, 'SELECT * FROM clue_cards WHERE id = ?', id)!;
    };

    r.get('/', (_req, res) => {
      res.json({
        kinds: KINDS, board: BOARD,
        cards: all<Card>(db, 'SELECT * FROM clue_cards WHERE world_id = ? ORDER BY created_at', W(res)).map(cardOut),
        strings: all<Str>(db, 'SELECT id, a, b, label FROM clue_strings WHERE world_id = ? ORDER BY created_at', W(res)),
      });
    });

    r.post('/cards', (req, res) => {
      const b = req.body ?? {};
      const c = add(res, { kind: kindOf(b.kind ?? 'note'), title: titleOf(b.title), text: textOf(b.text), ref: '', x: xOf(b.x), y: yOf(b.y) });
      changed(res);
      res.status(201).json(cardOut(c));
    });

    r.patch('/cards/:id', (req, res) => {
      const cur = cardIn(res, req.params.id);
      const b = req.body ?? {};
      const next = {
        kind: b.kind === undefined ? cur.kind : kindOf(b.kind),
        title: b.title === undefined ? cur.title : titleOf(b.title),
        text: b.text === undefined ? cur.text : textOf(b.text),
        x: b.x === undefined ? cur.x : xOf(b.x),
        y: b.y === undefined ? cur.y : yOf(b.y),
      };
      run(db, 'UPDATE clue_cards SET kind = ?, title = ?, text = ?, x = ?, y = ?, updated_at = ? WHERE id = ?', next.kind, next.title, next.text, next.x, next.y, now(), cur.id);
      changed(res);
      res.json(cardOut(one<Card>(db, 'SELECT * FROM clue_cards WHERE id = ?', cur.id)!));
    });

    r.delete('/cards/:id', (req, res) => {
      const cur = cardIn(res, req.params.id);
      run(db, 'DELETE FROM clue_strings WHERE world_id = ? AND (a = ? OR b = ?)', W(res), cur.id, cur.id);
      run(db, 'DELETE FROM clue_cards WHERE id = ?', cur.id);
      changed(res);
      res.json({ ok: true });
    });

    r.post('/strings', (req, res) => {
      const b = req.body ?? {};
      const a = cardIn(res, b.a);
      const z = cardIn(res, b.b);
      if (a.id === z.id) throw new HttpError(400, 'Tie the string to two different cards');
      if (one(db, 'SELECT 1 FROM clue_strings WHERE world_id = ? AND ((a = ? AND b = ?) OR (a = ? AND b = ?))', W(res), a.id, z.id, z.id, a.id)) throw new HttpError(400, 'Those two are already tied together');
      if (count(res, 'clue_strings') >= MAX_STRINGS) throw new HttpError(400, `A board holds at most ${MAX_STRINGS} strings`);
      const id = newId('cls_');
      run(db, 'INSERT INTO clue_strings (id, world_id, a, b, label, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, W(res), a.id, z.id, str(b.label, 'label', { max: 80, optional: true }).trim(), now());
      changed(res);
      res.status(201).json(one<Str>(db, 'SELECT id, a, b, label FROM clue_strings WHERE id = ?', id));
    });

    r.delete('/strings/:id', (req, res) => {
      const n = run(db, 'DELETE FROM clue_strings WHERE id = ? AND world_id = ?', String(req.params.id), W(res));
      if (!n) throw new HttpError(404, 'No such string');
      changed(res);
      res.json({ ok: true });
    });

    /** Pin up every open hook and player goal from the campaign memory that is not on the board yet, in a row along the top. */
    r.post('/pin-threads', (_req, res) => {
      const have = new Set(all<{ ref: string }>(db, "SELECT ref FROM clue_cards WHERE world_id = ? AND ref != ''", W(res)).map((c) => c.ref));
      const fresh = threadsOf(d, W(res)).filter((t) => !have.has(t.rel));
      const added = fresh.map((t, i) => add(res, { kind: 'thread', title: t.title.slice(0, 120), text: `${t.kind === 'hook' ? 'A hook' : 'A player\'s goal'}, ${t.heat}.`, ref: t.rel, x: 40 + (i % 8) * 280, y: 40 + Math.floor(i / 8) * 220 }));
      if (added.length) changed(res);
      res.json({ added: added.length, cards: added.map(cardOut) });
    });
    return r;
  },
  mcpTools: [
    { name: 'read_clue_board', description: 'Read the GM\'s clue board (session notes as a detective board): every card (note, thread, clue, person, place, session) and the strings tying cards together. GM only.', props: {}, call: () => ({ method: 'GET', path: '/clueboard' }) },
    { name: 'add_clue_card', write: true, description: 'Pin a card on the GM\'s clue board. kind is note, thread, clue, person, place or session. x 0-2400, y 0-1600 (optional).', props: { kind: { type: 'string', enum: [...KINDS] }, title: { type: 'string' }, text: { type: 'string' }, x: { type: 'integer' }, y: { type: 'integer' } }, required: ['title'], call: (a) => ({ method: 'POST', path: '/clueboard/cards', body: a }) },
    { name: 'tie_clue_cards', write: true, description: 'Tie red string between two cards on the GM\'s clue board (by card id), with an optional short label.', props: { a: { type: 'string' }, b: { type: 'string' }, label: { type: 'string' } }, required: ['a', 'b'], call: (a) => ({ method: 'POST', path: '/clueboard/strings', body: a }) },
  ],
};
export default feature;
