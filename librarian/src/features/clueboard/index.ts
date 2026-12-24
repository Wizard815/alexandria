// Clue boards: notes as a detective's cork board. Cards (a note, a thread, a clue, a person, a place, a session) pinned
// anywhere, and red string between any two on the same board. A thread needs no arc: it branches by string.
//
// Three kinds of board, named by `board`:
// - 'gm': the GM's own (their plans). Only the GM.
// - 'party': one shared by the whole table. Players and the GM read and write it.
// - a player's account id ('me' from the player): that player's own theories. The player writes it; the GM may read it
//   (so the GM sees what the table has worked out); no other player sees it.
// "Pin up threads" brings open threads onto a board once each: the hooks and every goal onto the GM's board, a player's
// own goals onto theirs (a card keeps the page it came from in `ref`).
// A card may link to a library page (Biblio articles are library pages too) or a Compendium entry. The link is checked
// when it is pinned (only something the pinner can read) and again for every reader: someone who cannot read the target
// sees that a link is there, never its name. Links reach a library page, a Compendium entry, a note of Minerva's vault (a
// player: only their own journal, notes and goals; the GM: any) or a map mark (as the map shows it to that reader).
// Pinning up threads ties a goal that branches from another (fm.parent) to it with string, so quests spider out.
// Live event `clueboard` ({ board }) only to those who may read that board.
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { requirePlayerOrGM } from '../../core/auth.ts';
import { everyone, gmAnd, gmOnly, type Audience } from '../../core/events.ts';
import { HttpError, id as newId, int, now, str } from '../../core/util.ts';
import { ctx, isGM, me, settings } from '../../routes/_shared.ts';
import { threadsOf } from '../minerva/context.ts';
import { listPages, readPage } from '../minerva/vault.ts';
import { visibleMarks } from '../../core/marks.ts';
import { entries as compendiumEntries } from '../compendium/store.ts';

const schema = `
CREATE TABLE IF NOT EXISTS clue_cards (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  board TEXT NOT NULL DEFAULT 'gm',
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL DEFAULT '',
  x INTEGER NOT NULL DEFAULT 0,
  y INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS clue_cards_board ON clue_cards (world_id, board);
CREATE TABLE IF NOT EXISTS clue_strings (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  board TEXT NOT NULL DEFAULT 'gm',
  a TEXT NOT NULL REFERENCES clue_cards(id) ON DELETE CASCADE,
  b TEXT NOT NULL REFERENCES clue_cards(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS clue_strings_board ON clue_strings (world_id, board);
`;

export const KINDS = ['note', 'thread', 'clue', 'person', 'place', 'session'] as const;
/** The board's size in board units; cards are kept inside it. */
export const BOARD = { w: 2400, h: 1600 };
const MAX_CARDS = 400; // per board
const MAX_STRINGS = 800;

interface Card { id: string; board: string; kind: string; title: string; text: string; ref: string; link_kind: string | null; link_id: string | null; x: number; y: number; updated_at: string }
export const LINK_KINDS = ['page', 'compendium', 'note', 'mark'] as const;
/** `page` (note: the vault page's library id, for the GM) and `map` (mark: which map) say where the link opens. */
type Link = { kind: string; id: string; title: string; page?: string; map?: string } | { kind: string; hidden: true } | null;
interface Str { id: string; a: string; b: string; label: string }
const cardOut = (c: Card, link: Link = null) => ({ id: c.id, kind: c.kind, title: c.title, text: c.text, ref: c.ref || null, link, x: c.x, y: c.y, updatedAt: c.updated_at });

/** Pin a card on the GM's or the party's board from another addon (a clue a scene challenge turned up). Placed in a loose
 *  grid after the cards already there; nothing happens on a full board. `ref` marks where it came from, so it is pinned once. */
export function pinCard(d: Pick<Deps, 'db' | 'hub'>, worldId: string, board: 'gm' | 'party', c: { kind?: string; title: string; text?: string; ref: string }): string | null {
  const have = one<{ id: string }>(d.db, 'SELECT id FROM clue_cards WHERE world_id = ? AND board = ? AND ref = ?', worldId, board, c.ref);
  if (have) return have.id;
  const n = one<{ n: number }>(d.db, 'SELECT COUNT(*) AS n FROM clue_cards WHERE world_id = ? AND board = ?', worldId, board)!.n;
  if (n >= MAX_CARDS) return null;
  const id = newId('clu_');
  const at = now();
  const kind = (KINDS as readonly string[]).includes(c.kind ?? '') ? c.kind! : 'clue';
  run(d.db, 'INSERT INTO clue_cards (id, world_id, board, kind, title, text, ref, x, y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, worldId, board, kind, c.title.slice(0, 120), (c.text ?? '').slice(0, 2000), c.ref.slice(0, 300), 80 + (n % 8) * 260, 80 + Math.floor(n / 8) % 6 * 220, at, at);
  d.hub.emit(worldId, 'clueboard', { board }, board === 'gm' ? gmOnly : everyone);
  return id;
}

const feature: Feature = {
  id: 'clueboard',
  schema,
  migrate(db) {
    try {
      const cols = (db.prepare('PRAGMA table_info(clue_cards)').all() as any[]).map((c) => c.name);
      if (!cols.includes('link_kind')) db.exec('ALTER TABLE clue_cards ADD COLUMN link_kind TEXT');
      if (!cols.includes('link_id')) db.exec('ALTER TABLE clue_cards ADD COLUMN link_id TEXT');
    } catch { /* table not made yet */ }
  },
  worldMount: 'clueboard',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    r.use(requirePlayerOrGM);
    const W = (res: any) => ctx(res).world.id;
    const viewer = (res: any) => ctx(res).viewer as { role: string; accountId: string };
    const isPlayer = (res: any, id: string) => !!one(db, "SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'player'", W(res), id);
    /** Which board a request names, and whether this viewer may change it. Guests get nothing. */
    const boardOf = (res: any, v: unknown): { board: string; write: boolean } => {
      const who = viewer(res);
      const b = String(v ?? '').trim() || (who.role === 'gm' ? 'gm' : 'me');
      if (who.role === 'gm') {
        if (b === 'gm' || b === 'party') return { board: b, write: true };
        if (b !== 'me' && isPlayer(res, b)) return { board: b, write: false };
        throw new HttpError(404, 'No such board');
      }
      if (who.role !== 'player') throw new HttpError(403, 'Only players and the GM have clue boards');
      if (b === 'party') return { board: 'party', write: true };
      if (b === 'me' || b === who.accountId) return { board: who.accountId, write: true };
      throw new HttpError(403, 'That board is not yours');
    };
    const writable = (res: any, v: unknown) => { const b = boardOf(res, v); if (!b.write) throw new HttpError(403, 'You can look at this board but not change it'); return b.board; };
    const audience = (board: string): Audience => (board === 'gm' ? gmOnly : board === 'party' ? everyone : gmAnd(board));
    const changed = (res: any, board: string) => d.hub.emit(W(res), 'clueboard', { board: board === 'gm' || board === 'party' ? board : 'player' }, audience(board));
    const kindOf = (v: unknown) => {
      const k = str(v, 'kind', { max: 20 });
      if (!(KINDS as readonly string[]).includes(k)) throw new HttpError(400, `kind must be one of ${KINDS.join(', ')}`);
      return k;
    };
    const titleOf = (v: unknown) => { const t = str(v, 'title', { max: 120 }).trim(); if (!t) throw new HttpError(400, 'title is required'); return t; };
    const textOf = (v: unknown) => str(v, 'text', { max: 4000, optional: true }).trim();
    const xOf = (v: unknown) => int(v ?? 0, "x", { min: 0, max: BOARD.w }) ?? 0;
    const yOf = (v: unknown) => int(v ?? 0, "y", { min: 0, max: BOARD.h }) ?? 0;
    /** A card the viewer may change. Someone who may not even read its board gets a 404, as if it were not there. */
    const cardIn = (res: any, id: unknown) => {
      const c = one<Card>(db, 'SELECT * FROM clue_cards WHERE id = ? AND world_id = ?', String(id ?? ''), W(res));
      let ok: { board: string; write: boolean } | null = null;
      try { if (c) ok = boardOf(res, c.board); } catch { ok = null; }
      if (!c || !ok || ok.board !== c.board) throw new HttpError(404, 'No such card on the board');
      if (!ok.write) throw new HttpError(403, 'You can look at this board but not change it');
      return c;
    };
    const count = (res: any, table: string, board: string) => one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table} WHERE world_id = ? AND board = ?`, W(res), board)!.n;
    const add = (res: any, board: string, c: { kind: string; title: string; text: string; ref: string; x: number; y: number; link?: { kind: string; id: string } | null }) => {
      if (count(res, 'clue_cards', board) >= MAX_CARDS) throw new HttpError(400, `A board holds at most ${MAX_CARDS} cards`);
      const id = newId('clu_');
      const at = now();
      run(db, 'INSERT INTO clue_cards (id, world_id, board, kind, title, text, ref, link_kind, link_id, x, y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, W(res), board, c.kind, c.title, c.text, c.ref, c.link?.kind ?? null, c.link?.id ?? null, c.x, c.y, at, at);
      return one<Card>(db, 'SELECT * FROM clue_cards WHERE id = ?', id)!;
    };

    /** What a link points at, as this viewer may see it: its title, or only that it is hidden. One resolver per request. */
    const linker = (res: any) => {
      const v = ctx(res).viewer;
      let comp: Map<string, string> | null = null;
      const pageTitle = (id: string): string | null => { try { return String((d.library.get(W(res), id, v) as any)?.title ?? '') || null; } catch { return null; } };
      const compTitle = (id: string): string | null => {
        if (!comp) comp = new Map(compendiumEntries(db, W(res), { gm: isGM(res), accountId: me(res), settings: settings(res) }).map((e) => [e.id, e.name]));
        return comp.get(id) ?? null;
      };
      /** A vault note: the GM reads every one; a player only their own (journal, notes, goals), and only its player copy. */
      const note = (rel: string): Link => {
        const gm = isGM(res);
        if (!gm && !rel.startsWith(`players/${me(res)}/`)) return null;
        const p = readPage(d, W(res), rel);
        if (!p) return null;
        if (!gm) { try { if (!d.library.liftedCopy(W(res), p.id)) return null; } catch { return null; } }
        return { kind: 'note', id: rel, title: p.title, ...(gm ? { page: p.id } : {}) };
      };
      /** A map mark, only if the map shows it to this reader (its visibility, the GM hiding it, the fog). */
      const mark = (id: string): Link => {
        const row = one<{ map_id: string }>(db, 'SELECT map_id FROM map_marks WHERE world_id = ? AND id = ?', W(res), id);
        if (!row) return null;
        const m = visibleMarks(d, W(res), v as any, row.map_id).find((x: any) => x.id === id);
        if (!m) return null;
        const label = String(m.data?.label || m.data?.text || '').trim().slice(0, 80);
        return { kind: 'mark', id, title: label || `A ${m.kind} on the ${row.map_id} map`, map: row.map_id };
      };
      return (kind: string | null, id: string | null): Link => {
        if (!kind || !id) return null;
        if (kind === 'note') return note(id) ?? { kind, hidden: true };
        if (kind === 'mark') return mark(id) ?? { kind, hidden: true };
        const title = kind === 'page' ? pageTitle(id) : kind === 'compendium' ? compTitle(id) : null;
        return title ? { kind, id, title } : { kind, hidden: true };
      };
    };
    /** A link from a write: null clears it; otherwise it must be something the writer can read. */
    const linkOf = (res: any, v: unknown): { kind: string; id: string } | null => {
      if (v === null) return null;
      const o = (v ?? {}) as { kind?: unknown; id?: unknown };
      const kind = str(o.kind, 'link.kind', { max: 20 });
      if (!(LINK_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, `link.kind must be one of ${LINK_KINDS.join(', ')}`);
      const id = str(o.id, 'link.id', { max: 300 }).trim();
      const got = linker(res)(kind, id);
      if (!got || 'hidden' in got) throw new HttpError(400, 'Nothing to link to there');
      return { kind, id };
    };

    r.get('/', (req, res) => {
      const { board, write } = boardOf(res, req.query.board);
      res.json({
        kinds: KINDS, board: BOARD, which: board === 'gm' || board === 'party' ? board : 'player', canWrite: write,
        cards: (() => { const link = linker(res); return all<Card>(db, 'SELECT * FROM clue_cards WHERE world_id = ? AND board = ? ORDER BY created_at', W(res), board).map((c) => cardOut(c, link(c.link_kind, c.link_id))); })(),
        strings: all<Str>(db, 'SELECT id, a, b, label FROM clue_strings WHERE world_id = ? AND board = ? ORDER BY created_at', W(res), board),
      });
    });

    r.post('/cards', (req, res) => {
      const b = req.body ?? {};
      const board = writable(res, b.board);
      const link = b.link === undefined ? null : linkOf(res, b.link);
      const c = add(res, board, { kind: kindOf(b.kind ?? 'note'), title: titleOf(b.title), text: textOf(b.text), ref: '', x: xOf(b.x), y: yOf(b.y), link });
      changed(res, board);
      res.status(201).json(cardOut(c, linker(res)(c.link_kind, c.link_id)));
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
        link: b.link === undefined ? (cur.link_kind && cur.link_id ? { kind: cur.link_kind, id: cur.link_id } : null) : linkOf(res, b.link),
      };
      run(db, 'UPDATE clue_cards SET kind = ?, title = ?, text = ?, link_kind = ?, link_id = ?, x = ?, y = ?, updated_at = ? WHERE id = ?', next.kind, next.title, next.text, next.link?.kind ?? null, next.link?.id ?? null, next.x, next.y, now(), cur.id);
      changed(res, cur.board);
      const after = one<Card>(db, 'SELECT * FROM clue_cards WHERE id = ?', cur.id)!;
      res.json(cardOut(after, linker(res)(after.link_kind, after.link_id)));
    });

    r.delete('/cards/:id', (req, res) => {
      const cur = cardIn(res, req.params.id);
      run(db, 'DELETE FROM clue_strings WHERE world_id = ? AND (a = ? OR b = ?)', W(res), cur.id, cur.id);
      run(db, 'DELETE FROM clue_cards WHERE id = ?', cur.id);
      changed(res, cur.board);
      res.json({ ok: true });
    });

    r.post('/strings', (req, res) => {
      const b = req.body ?? {};
      const a = cardIn(res, b.a);
      const z = cardIn(res, b.b);
      if (a.id === z.id) throw new HttpError(400, 'Tie the string to two different cards');
      if (a.board !== z.board) throw new HttpError(400, 'Both cards must be on the same board');
      if (one(db, 'SELECT 1 FROM clue_strings WHERE world_id = ? AND ((a = ? AND b = ?) OR (a = ? AND b = ?))', W(res), a.id, z.id, z.id, a.id)) throw new HttpError(400, 'Those two are already tied together');
      if (count(res, 'clue_strings', a.board) >= MAX_STRINGS) throw new HttpError(400, `A board holds at most ${MAX_STRINGS} strings`);
      const id = newId('cls_');
      run(db, 'INSERT INTO clue_strings (id, world_id, board, a, b, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, W(res), a.board, a.id, z.id, str(b.label, 'label', { max: 80, optional: true }).trim(), now());
      changed(res, a.board);
      res.status(201).json(one<Str>(db, 'SELECT id, a, b, label FROM clue_strings WHERE id = ?', id));
    });

    r.delete('/strings/:id', (req, res) => {
      const s = one<Str & { board: string }>(db, 'SELECT * FROM clue_strings WHERE id = ? AND world_id = ?', String(req.params.id), W(res));
      if (!s) throw new HttpError(404, 'No such string');
      cardIn(res, s.a); // the same check as for its cards
      run(db, 'DELETE FROM clue_strings WHERE id = ?', s.id);
      changed(res, s.board);
      res.json({ ok: true });
    });

    /** Pin up open threads not on the board yet, in rows along the top: every hook and goal for the GM, a player's own goals for them. */
    r.post('/pin-threads', (req, res) => {
      const board = writable(res, req.body?.board ?? req.query.board);
      if (board === 'party') throw new HttpError(400, 'Each player pins their own threads; the party board is for what you put up together');
      const have = new Set(all<{ ref: string }>(db, "SELECT ref FROM clue_cards WHERE world_id = ? AND board = ? AND ref != ''", W(res), board).map((c) => c.ref));
      const threads: { title: string; rel: string; heat: string; kind: 'hook' | 'goal'; parent?: string }[] = board === 'gm' ? threadsOf(d, W(res))
        : listPages(d, W(res), `players/${board}/goals/`).map((g) => ({ title: g.title, rel: g.rel, heat: String(g.fm.heat ?? 'ongoing'), kind: 'goal' as const, parent: typeof g.fm.parent === 'string' ? g.fm.parent : '' }));
      const fresh = threads.filter((t) => !have.has(t.rel));
      // New cards go after the ones already up (rows of 8), and a branch just under the card it grew from.
      const placed = new Map(all<{ ref: string; x: number; y: number }>(db, "SELECT ref, x, y FROM clue_cards WHERE world_id = ? AND board = ? AND ref != ''", W(res), board).map((c) => [c.ref, { x: c.x, y: c.y }]));
      let slot = count(res, 'clue_cards', board);
      const added = [...fresh].sort((a, b) => Number(!!a.parent) - Number(!!b.parent)).map((t) => {
        const up = t.parent ? placed.get(t.parent) : undefined;
        const spot = up ? { x: Math.min(BOARD.w - 220, up.x + 60), y: Math.min(BOARD.h - 160, up.y + 200) } : { x: 40 + (slot % 8) * 280, y: Math.min(BOARD.h - 160, 40 + Math.floor(slot / 8) * 220) };
        if (!up) slot++;
        const c = add(res, board, { kind: 'thread', title: t.title.slice(0, 120), text: `${t.kind === 'hook' ? 'A hook' : 'A player\'s goal'}, ${t.heat}.`, ref: t.rel, link: { kind: 'note', id: t.rel }, ...spot });
        placed.set(t.rel, { x: c.x, y: c.y });
        return c;
      });
      // A goal that branches from another: red string from the one it grew out of, unless they are tied already.
      const byRef = new Map(all<{ id: string; ref: string }>(db, "SELECT id, ref FROM clue_cards WHERE world_id = ? AND board = ? AND ref != ''", W(res), board).map((c) => [c.ref, c.id]));
      let tied = 0;
      for (const t of threads) {
        const a = t.parent ? byRef.get(t.parent) : undefined, b = byRef.get(t.rel);
        if (!a || !b || a === b) continue;
        if (one(db, 'SELECT 1 FROM clue_strings WHERE world_id = ? AND ((a = ? AND b = ?) OR (a = ? AND b = ?))', W(res), a, b, b, a)) continue;
        if (count(res, 'clue_strings', board) >= MAX_STRINGS) break;
        run(db, 'INSERT INTO clue_strings (id, world_id, board, a, b, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', newId('cls_'), W(res), board, a, b, 'branches', now());
        tied++;
      }
      if (added.length || tied) changed(res, board);
      const link = linker(res);
      res.json({ added: added.length, tied, cards: added.map((c) => cardOut(c, link(c.link_kind, c.link_id))) });
    });
    return r;
  },
  mcpTools: [
    { name: 'read_clue_board', gmOnly: true, description: 'Read a clue board (notes as a detective board): every card (note, thread, clue, person, place, session) and the strings tying cards together. board: "gm" (the GM\'s own, default), "party" (the table\'s shared board) or a player\'s account id (their own board, read only).', props: { board: { type: 'string' } }, call: (a) => ({ method: 'GET', path: `/clueboard?board=${encodeURIComponent(String(a.board ?? 'gm'))}` }) },
    { name: 'add_clue_card', write: true, gmOnly: true, description: 'Pin a card on a clue board. board "gm" (default) or "party". kind is note, thread, clue, person, place or session. x 0-2400, y 0-1600 (optional). link: { kind: "page" (a library page id), "compendium" (an entry id), "note" (a Minerva vault path, e.g. players/<id>/goals/X.md) or "mark" (a map mark id), id } to tie the card to what it is about.', props: { board: { type: 'string', enum: ['gm', 'party'] }, link: { type: 'object', properties: { kind: { type: 'string', enum: [...LINK_KINDS] }, id: { type: 'string' } } }, kind: { type: 'string', enum: [...KINDS] }, title: { type: 'string' }, text: { type: 'string' }, x: { type: 'integer' }, y: { type: 'integer' } }, required: ['title'], call: (a) => ({ method: 'POST', path: '/clueboard/cards', body: a }) },
    { name: 'tie_clue_cards', write: true, gmOnly: true, description: 'Tie red string between two cards on the same clue board (by card id), with an optional short label.', props: { a: { type: 'string' }, b: { type: 'string' }, label: { type: 'string' } }, required: ['a', 'b'], call: (a) => ({ method: 'POST', path: '/clueboard/strings', body: a }) },
    // The player's own board, for their helper: their theories, never anyone else's.
    { name: 'read_my_clue_board', playerOnly: true, description: 'Read your own clue board (board "me", default) or the party\'s shared one (board "party"): cards and the strings between them.', props: { board: { type: 'string', enum: ['me', 'party'] } }, call: (a) => ({ method: 'GET', path: `/clueboard?board=${a.board === 'party' ? 'party' : 'me'}` }) },
    { name: 'add_my_clue_card', playerOnly: true, selfAction: true, description: 'Pin a card on your own clue board (or the party\'s, board "party"): a note, thread, clue, person, place or session you want to remember. link: { kind: "page", "compendium", "note" (one of your own journal, note or goal paths) or "mark" (a map mark id), id } ties it to something you can read.', props: { board: { type: 'string', enum: ['me', 'party'] }, link: { type: 'object', properties: { kind: { type: 'string', enum: [...LINK_KINDS] }, id: { type: 'string' } } }, kind: { type: 'string', enum: [...KINDS] }, title: { type: 'string' }, text: { type: 'string' } }, required: ['title'], call: (a) => ({ method: 'POST', path: '/clueboard/cards', body: { ...a, board: a.board === 'party' ? 'party' : 'me' } }) },
    { name: 'tie_my_clue_cards', playerOnly: true, selfAction: true, description: 'Tie red string between two cards on your own (or the party\'s) clue board, by card id, with an optional label.', props: { a: { type: 'string' }, b: { type: 'string' }, label: { type: 'string' } }, required: ['a', 'b'], call: (a) => ({ method: 'POST', path: '/clueboard/strings', body: a }) },
  ],
};
export default feature;
