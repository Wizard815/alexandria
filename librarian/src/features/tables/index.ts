// Random tables and decks: the GM's own roll tables (any die, d66, 2d6, or weights), rows that roll on other tables
// ([[Gems]], 2x [[Gems]]) and dice inside the text (`1d6`), pasted imports, and card decks with a draw pile, a
// discard pile, cards face up on the table and a private hand per player. Other addons roll on these by name
// (rollTableByName), so Delve, Weather, Rumours and Factions use tables the GM can swap for their own.
//
//   GET    /api/worlds/:world/tables                     tables + decks (players: party ones only)
//   POST   /api/worlds/:world/tables/t                   { name, die, rows, tags?, visibility? } (GM)
//   GET    /api/worlds/:world/tables/t/:id               one table
//   PATCH  /api/worlds/:world/tables/t/:id               any of the fields (GM)
//   DELETE /api/worlds/:world/tables/t/:id               (GM)
//   POST   /api/worlds/:world/tables/t/:id/roll          { value?, to?: 'me' | 'chat', channel? } -> result
//   POST   /api/worlds/:world/tables/roll                { name, value?, to? } -> roll by name (MCP)
//   POST   /api/worlds/:world/tables/import              { text, name? } -> a preview table and notes, nothing saved (GM)
//   POST   /api/worlds/:world/tables/starters            install the starter tables and deck (GM; existing names skipped)
//   POST   /api/worlds/:world/tables/d                   { name, cards, visibility?, playerDraw? } (GM)
//   GET    /api/worlds/:world/tables/d/:id               the deck, with the caller's own hand
//   PATCH  /api/worlds/:world/tables/d/:id               name, cards, visibility, playerDraw (GM)
//   DELETE /api/worlds/:world/tables/d/:id               (GM)
//   POST   /api/worlds/:world/tables/d/:id/shuffle       { all?: true } discard (or everything) back in and shuffle (GM)
//   POST   /api/worlds/:world/tables/d/:id/draw          { count?, to?: 'me' | 'table' | <account id> } (GM; players to 'me' when playerDraw)
//   POST   /api/worlds/:world/tables/d/:id/discard       { cardId } from the caller's hand or the table (GM: from anywhere)
//
// Chat: "/table gems" rolls a table by name, "/draw fortune" draws a card face up. Live event `tables` on any change
// (GM and party lists refetch); a hand changing sends `tables` to that player and the GM only.
import { Router } from 'express';
import { randomInt } from 'node:crypto';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone, gmAnd } from '../../core/events.ts';
import { HttpError, id as newId, now, parseJson, str } from '../../core/util.ts';
import { ctx, me } from '../../routes/_shared.ts';
import type { Viewer } from '../../core/policy.ts';
import { addCommandResolver, postChat } from '../sessionchat/hooks.ts';
import { DICE, calls, cleanRows, gaps, importText, roll, type Die, type Result, type Row, type TableData } from './engine.ts';
import { STARTER_DECKS, STARTER_TABLES } from './starters.ts';

const schema = `
CREATE TABLE IF NOT EXISTS tables_tables (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  die TEXT NOT NULL,
  rows TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'gm',
  source TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tables_tables_name ON tables_tables (world_id, name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS tables_decks (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  cards TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT '{}',
  visibility TEXT NOT NULL DEFAULT 'gm',
  player_draw INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tables_decks_name ON tables_decks (world_id, name COLLATE NOCASE);
`;

const MAX_TABLES = 500;
const MAX_DECKS = 100;
const MAX_CARDS = 200;
const VIS = ['gm', 'party'] as const;

interface TRow { id: string; world_id: string; name: string; die: string; rows: string; tags: string; visibility: string; source: string; updated_at: string }
interface DRow { id: string; world_id: string; name: string; cards: string; state: string; visibility: string; player_draw: number; updated_at: string }
interface Card { id: string; text: string }
interface DeckState { draw: string[]; discard: string[]; table: string[]; hands: Record<string, string[]> }

const dataOf = (r: TRow): TableData => ({ name: r.name, die: r.die as Die, rows: parseJson<Row[]>(r.rows, []) });
const canSee = (v: Viewer, visibility: string) => v.role === 'gm' || visibility === 'party';

const tableOut = (r: TRow, full = true) => {
  const t = dataOf(r);
  return {
    id: r.id, name: r.name, die: r.die, tags: parseJson<string[]>(r.tags, []), visibility: r.visibility, source: r.source,
    rowCount: t.rows.length, calls: calls(t.rows), updatedAt: r.updated_at,
    ...(full ? { rows: t.rows, problems: gaps(t) } : {}),
  };
};

const shuffled = <T,>(a: T[]): T[] => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = randomInt(0, i + 1); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const freshState = (cards: Card[]): DeckState => ({ draw: shuffled(cards.map((c) => c.id)), discard: [], table: [], hands: {} });

function deckOut(r: DRow, v: Viewer) {
  const cards = parseJson<Card[]>(r.cards, []);
  const st = parseJson<DeckState>(r.state, freshState(cards));
  const byId = new Map(cards.map((c) => [c.id, c]));
  const pick = (ids: string[]) => ids.map((i) => byId.get(i)).filter(Boolean) as Card[];
  const handCounts = Object.fromEntries(Object.entries(st.hands).map(([k, h]) => [k, h.length]));
  return {
    id: r.id, name: r.name, visibility: r.visibility, playerDraw: !!r.player_draw, updatedAt: r.updated_at,
    size: cards.length, drawCount: st.draw.length, discardCount: st.discard.length,
    table: pick(st.table), discardTop: st.discard.length ? pick([st.discard[st.discard.length - 1]])[0] : null,
    myHand: pick(st.hands[v.accountId] ?? []), handCounts,
    ...(v.role === 'gm' ? { cards, hands: Object.fromEntries(Object.entries(st.hands).map(([k, h]) => [k, pick(h)])), discard: pick(st.discard) } : {}),
  };
}

// ---- for other features ----

/** A table of this world by name (case-insensitive), or null. */
export function findTable(db: DB, worldId: string, name: string): TableData | null {
  const r = one<TRow>(db, 'SELECT * FROM tables_tables WHERE world_id = ? AND name = ? COLLATE NOCASE', worldId, name.trim());
  return r ? dataOf(r) : null;
}

/** Roll a world's table by name, following [[calls]] into the world's other tables. Null when there is no such table. */
export function rollTableByName(db: DB, worldId: string, name: string, opts: { value?: number } = {}): Result | null {
  const t = findTable(db, worldId, name);
  return t ? roll(t, (n) => findTable(db, worldId, n), opts) : null;
}

/** Make a table if the world has none by that name (other addons seed their defaults with this). Returns its id. */
export function ensureTable(db: DB, worldId: string, t: TableData & { tags?: string[]; visibility?: 'gm' | 'party'; source?: string }): string {
  const cur = one<{ id: string }>(db, 'SELECT id FROM tables_tables WHERE world_id = ? AND name = ? COLLATE NOCASE', worldId, t.name);
  if (cur) return cur.id;
  const tid = newId('tbl_');
  run(db, 'INSERT INTO tables_tables (id, world_id, name, die, rows, tags, visibility, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    tid, worldId, t.name, t.die, JSON.stringify(t.rows), JSON.stringify(t.tags ?? []), t.visibility ?? 'gm', t.source ?? '', now(), now());
  return tid;
}

/** "Gems (d6: 5): a clear topaz (32 gp)". */
export const resultLine = (r: Result) => `${r.table} (${r.roll}): ${r.text}`;

const feature: Feature = {
  id: 'tables',
  schema,
  worldMount: 'tables',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    const W = (res: any) => ctx(res).world.id;
    const V = (res: any) => ctx(res).viewer;
    const changed = (w: string) => d.hub.emit(w, 'tables', {}, everyone);
    const bad = (fn: () => any) => { try { return fn(); } catch (e: any) { if (e instanceof HttpError) throw e; throw new HttpError(400, e?.message ?? String(e)); } };

    const nameOf = (v: unknown) => { const n = str(v, 'name', { max: 80 }).trim(); if (!n) throw new HttpError(400, 'name is required'); if (/[[\]]/.test(n)) throw new HttpError(400, 'A name cannot hold [ or ]'); return n; };
    const dieOf = (v: unknown): Die => { const s = String(v ?? '').toLowerCase(); if (!(DICE as readonly string[]).includes(s)) throw new HttpError(400, `die must be one of ${DICE.join(', ')}`); return s as Die; };
    const visOf = (v: unknown, fallback = 'gm') => { const s = String(v ?? fallback); if (!(VIS as readonly string[]).includes(s)) throw new HttpError(400, 'visibility must be gm or party'); return s; };
    const tagsOf = (v: unknown) => (Array.isArray(v) ? v.map((t) => String(t).trim().toLowerCase().slice(0, 30)).filter(Boolean).slice(0, 12) : []);
    const taken = (w: string, table: 'tables_tables' | 'tables_decks', name: string, except = '') => !!one(db, `SELECT 1 FROM ${table} WHERE world_id = ? AND name = ? COLLATE NOCASE AND id != ?`, w, name, except);

    const tableRow = (res: any, tid: string) => {
      const t = one<TRow>(db, 'SELECT * FROM tables_tables WHERE id = ? AND world_id = ?', tid, W(res));
      if (!t || !canSee(V(res), t.visibility)) throw new HttpError(404, 'No such table');
      return t;
    };
    /** Players' rolls only follow calls into party tables, so a party table never reveals a GM one. */
    const lookupFor = (w: string, v: Viewer) => (n: string) => {
      const t = one<TRow>(db, 'SELECT * FROM tables_tables WHERE world_id = ? AND name = ? COLLATE NOCASE', w, n);
      return t && canSee(v, t.visibility) ? dataOf(t) : null;
    };
    const doRoll = (res: any, t: TRow, b: any) => {
      const v = V(res);
      const value = b?.value === undefined || b?.value === null || b?.value === '' ? undefined : Math.round(Number(b.value));
      if (value !== undefined && !Number.isFinite(value)) throw new HttpError(400, 'value must be a number');
      const result = roll(dataOf(t), lookupFor(W(res), v), { value });
      if (b?.to === 'chat') {
        const channel = b.channel === 'party' ? 'party' : 'table';
        postChat(d, W(res), channel, v.accountId, v.role, `🎲 ${resultLine(result)}`);
      }
      return result;
    };

    r.get('/', requirePlayerOrGM, (_req, res) => {
      const v = V(res);
      const tables = all<TRow>(db, 'SELECT * FROM tables_tables WHERE world_id = ? ORDER BY name COLLATE NOCASE', W(res)).filter((t) => canSee(v, t.visibility));
      const decks = all<DRow>(db, 'SELECT * FROM tables_decks WHERE world_id = ? ORDER BY name COLLATE NOCASE', W(res)).filter((x) => canSee(v, x.visibility));
      res.json({ dice: DICE, tables: tables.map((t) => tableOut(t, false)), decks: decks.map((x) => deckOut(x, v)) });
    });

    r.post('/t', requireGM, (req, res) => {
      const w = W(res);
      const b = req.body ?? {};
      if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM tables_tables WHERE world_id = ?', w)!.n >= MAX_TABLES) throw new HttpError(409, `A world holds at most ${MAX_TABLES} tables`);
      const name = nameOf(b.name);
      if (taken(w, 'tables_tables', name)) throw new HttpError(409, `There is already a table called ${name}`);
      const die = dieOf(b.die);
      const rows = bad(() => cleanRows(b.rows ?? [], die));
      const tid = newId('tbl_');
      run(db, 'INSERT INTO tables_tables (id, world_id, name, die, rows, tags, visibility, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        tid, w, name, die, JSON.stringify(rows), JSON.stringify(tagsOf(b.tags)), visOf(b.visibility), str(b.source, 'source', { max: 200, optional: true }), now(), now());
      changed(w);
      res.status(201).json(tableOut(one<TRow>(db, 'SELECT * FROM tables_tables WHERE id = ?', tid)!));
    });

    r.get('/t/:id', requirePlayerOrGM, (req, res) => res.json(tableOut(tableRow(res, String(req.params.id)))));

    r.patch('/t/:id', requireGM, (req, res) => {
      const w = W(res);
      const cur = tableRow(res, String(req.params.id));
      const b = req.body ?? {};
      const name = b.name === undefined ? cur.name : nameOf(b.name);
      if (taken(w, 'tables_tables', name, cur.id)) throw new HttpError(409, `There is already a table called ${name}`);
      const die = b.die === undefined ? (cur.die as Die) : dieOf(b.die);
      const rows = b.rows === undefined && b.die === undefined ? parseJson<Row[]>(cur.rows, []) : bad(() => cleanRows(b.rows ?? parseJson<Row[]>(cur.rows, []), die));
      run(db, 'UPDATE tables_tables SET name = ?, die = ?, rows = ?, tags = ?, visibility = ?, updated_at = ? WHERE id = ?',
        name, die, JSON.stringify(rows), b.tags === undefined ? cur.tags : JSON.stringify(tagsOf(b.tags)), b.visibility === undefined ? cur.visibility : visOf(b.visibility), now(), cur.id);
      changed(w);
      res.json(tableOut(one<TRow>(db, 'SELECT * FROM tables_tables WHERE id = ?', cur.id)!));
    });

    r.delete('/t/:id', requireGM, (req, res) => {
      const cur = tableRow(res, String(req.params.id));
      run(db, 'DELETE FROM tables_tables WHERE id = ?', cur.id);
      changed(W(res));
      res.json({ ok: true });
    });

    r.post('/t/:id/roll', requirePlayerOrGM, (req, res) => res.json(doRoll(res, tableRow(res, String(req.params.id)), req.body)));

    r.post('/roll', requirePlayerOrGM, (req, res) => {
      const name = str(req.body?.name, 'name', { max: 80 }).trim();
      const t = one<TRow>(db, 'SELECT * FROM tables_tables WHERE world_id = ? AND name = ? COLLATE NOCASE', W(res), name);
      if (!t || !canSee(V(res), t.visibility)) throw new HttpError(404, `No table called ${name}`);
      res.json(doRoll(res, t, req.body));
    });

    r.post('/import', requireGM, (req, res) => {
      const text = str(req.body?.text, 'text', { max: 100_000 });
      const out = importText(text, str(req.body?.name, 'name', { max: 80, optional: true }) || 'Imported table');
      res.json({ table: { ...out.table, rows: out.table.rows.slice(0, 500) }, notes: out.notes, taken: taken(W(res), 'tables_tables', out.table.name) });
    });

    r.post('/starters', requireGM, (_req, res) => {
      const w = W(res);
      const added: string[] = [];
      for (const s of STARTER_TABLES) {
        if (taken(w, 'tables_tables', s.name)) continue;
        const rows: Row[] = s.rows.map((x) => (typeof x === 'string' ? { min: 1, max: 1, text: x, weight: 1 } : { min: x[0], max: x[1], text: x[2], weight: 1 }));
        ensureTable(db, w, { name: s.name, die: s.die, rows, tags: s.tags, visibility: s.visibility, source: 'Alexandria starter' });
        added.push(s.name);
      }
      for (const s of STARTER_DECKS) {
        if (taken(w, 'tables_decks', s.name)) continue;
        const cards = s.cards.map((text) => ({ id: newId('crd_'), text }));
        run(db, 'INSERT INTO tables_decks (id, world_id, name, cards, state, visibility, player_draw, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          newId('dck_'), w, s.name, JSON.stringify(cards), JSON.stringify(freshState(cards)), s.visibility, s.playerDraw ? 1 : 0, now(), now());
        added.push(s.name);
      }
      if (added.length) changed(w);
      res.json({ added });
    });

    // ---- decks ----
    const cardsOf = (v: unknown, keep: Card[] = []): Card[] => {
      if (!Array.isArray(v)) throw new HttpError(400, 'cards must be a list');
      if (v.length > MAX_CARDS) throw new HttpError(400, `A deck holds at most ${MAX_CARDS} cards`);
      const known = new Map(keep.map((c) => [c.id, c]));
      return v.map((c: any, i: number) => {
        const text = String(typeof c === 'string' ? c : c?.text ?? '').trim().slice(0, 600);
        if (!text) throw new HttpError(400, `Card ${i + 1} has no text`);
        const cid = typeof c === 'object' && c?.id && known.has(String(c.id)) ? String(c.id) : newId('crd_');
        return { id: cid, text };
      });
    };
    const deckRow = (res: any, did: string) => {
      const x = one<DRow>(db, 'SELECT * FROM tables_decks WHERE id = ? AND world_id = ?', did, W(res));
      if (!x || !canSee(V(res), x.visibility)) throw new HttpError(404, 'No such deck');
      return x;
    };
    const save = (x: DRow, st: DeckState, cards?: Card[]) => run(db, 'UPDATE tables_decks SET state = ?, cards = COALESCE(?, cards), updated_at = ? WHERE id = ?', JSON.stringify(st), cards ? JSON.stringify(cards) : null, now(), x.id);
    const stateOf = (x: DRow) => parseJson<DeckState>(x.state, freshState(parseJson<Card[]>(x.cards, [])));
    const deckChanged = (w: string, x: DRow, handOwners: string[] = []) => {
      if (x.visibility === 'party' || handOwners.length) d.hub.emit(w, 'tables', { deck: x.id }, x.visibility === 'party' ? everyone : gmAnd(...handOwners));
      else d.hub.emit(w, 'tables', { deck: x.id }, gmAnd());
    };

    r.post('/d', requireGM, (req, res) => {
      const w = W(res);
      const b = req.body ?? {};
      if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM tables_decks WHERE world_id = ?', w)!.n >= MAX_DECKS) throw new HttpError(409, `A world holds at most ${MAX_DECKS} decks`);
      const name = nameOf(b.name);
      if (taken(w, 'tables_decks', name)) throw new HttpError(409, `There is already a deck called ${name}`);
      const cards = cardsOf(b.cards ?? []);
      const did = newId('dck_');
      run(db, 'INSERT INTO tables_decks (id, world_id, name, cards, state, visibility, player_draw, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        did, w, name, JSON.stringify(cards), JSON.stringify(freshState(cards)), visOf(b.visibility), b.playerDraw ? 1 : 0, now(), now());
      changed(w);
      res.status(201).json(deckOut(one<DRow>(db, 'SELECT * FROM tables_decks WHERE id = ?', did)!, V(res)));
    });

    r.get('/d/:id', requirePlayerOrGM, (req, res) => res.json(deckOut(deckRow(res, String(req.params.id)), V(res))));

    r.patch('/d/:id', requireGM, (req, res) => {
      const w = W(res);
      const x = deckRow(res, String(req.params.id));
      const b = req.body ?? {};
      const name = b.name === undefined ? x.name : nameOf(b.name);
      if (taken(w, 'tables_decks', name, x.id)) throw new HttpError(409, `There is already a deck called ${name}`);
      let cards = parseJson<Card[]>(x.cards, []);
      let st = stateOf(x);
      if (b.cards !== undefined) {
        cards = cardsOf(b.cards, cards);
        const ids = new Set(cards.map((c) => c.id));
        const placed = new Set([...st.draw, ...st.discard, ...st.table, ...Object.values(st.hands).flat()]);
        st = {
          draw: [...st.draw.filter((i) => ids.has(i)), ...shuffled(cards.filter((c) => !placed.has(c.id)).map((c) => c.id))],
          discard: st.discard.filter((i) => ids.has(i)), table: st.table.filter((i) => ids.has(i)),
          hands: Object.fromEntries(Object.entries(st.hands).map(([k, h]) => [k, h.filter((i) => ids.has(i))])),
        };
      }
      run(db, 'UPDATE tables_decks SET name = ?, cards = ?, state = ?, visibility = ?, player_draw = ?, updated_at = ? WHERE id = ?',
        name, JSON.stringify(cards), JSON.stringify(st), b.visibility === undefined ? x.visibility : visOf(b.visibility), b.playerDraw === undefined ? x.player_draw : (b.playerDraw ? 1 : 0), now(), x.id);
      changed(w);
      res.json(deckOut(one<DRow>(db, 'SELECT * FROM tables_decks WHERE id = ?', x.id)!, V(res)));
    });

    r.delete('/d/:id', requireGM, (req, res) => {
      const x = deckRow(res, String(req.params.id));
      run(db, 'DELETE FROM tables_decks WHERE id = ?', x.id);
      changed(W(res));
      res.json({ ok: true });
    });

    r.post('/d/:id/shuffle', requireGM, (req, res) => {
      const x = deckRow(res, String(req.params.id));
      const st = stateOf(x);
      const owners = Object.keys(st.hands);
      const next: DeckState = req.body?.all
        ? freshState(parseJson<Card[]>(x.cards, []))
        : { ...st, draw: shuffled([...st.draw, ...st.discard]), discard: [] };
      save(x, next);
      deckChanged(W(res), x, req.body?.all ? owners : []);
      res.json(deckOut(one<DRow>(db, 'SELECT * FROM tables_decks WHERE id = ?', x.id)!, V(res)));
    });

    r.post('/d/:id/draw', requirePlayerOrGM, (req, res) => {
      const w = W(res);
      const v = V(res);
      const x = deckRow(res, String(req.params.id));
      const b = req.body ?? {};
      const count = Math.max(1, Math.min(10, Math.round(Number(b.count ?? 1)) || 1));
      let to = String(b.to ?? (v.role === 'gm' ? 'table' : 'me'));
      if (to === 'me') to = v.accountId;
      if (v.role !== 'gm' && (!x.player_draw || to !== v.accountId)) throw new HttpError(403, 'Only the GM draws from this deck');
      if (to !== 'table' && !one(db, 'SELECT 1 FROM members WHERE world_id = ? AND account_id = ?', w, to)) throw new HttpError(400, 'to must be me, table, or a member of this world');
      const st = stateOf(x);
      if (st.draw.length < count) throw new HttpError(409, st.draw.length ? `Only ${st.draw.length} card${st.draw.length === 1 ? '' : 's'} left; shuffle the discard back in` : 'The deck is empty; shuffle the discard back in');
      const drawn = st.draw.splice(0, count);
      if (to === 'table') st.table.push(...drawn); else (st.hands[to] ??= []).push(...drawn);
      save(x, st);
      deckChanged(w, x, to === 'table' ? [] : [to]);
      const byId = new Map(parseJson<Card[]>(x.cards, []).map((c) => [c.id, c]));
      res.json({ drawn: drawn.map((i) => byId.get(i)), to, deck: deckOut(one<DRow>(db, 'SELECT * FROM tables_decks WHERE id = ?', x.id)!, v) });
    });

    r.post('/d/:id/discard', requirePlayerOrGM, (req, res) => {
      const v = V(res);
      const x = deckRow(res, String(req.params.id));
      const cid = str(req.body?.cardId, 'cardId', { max: 40 });
      const st = stateOf(x);
      const own = st.hands[v.accountId] ?? [];
      let owner = '';
      if (own.includes(cid)) { st.hands[v.accountId] = own.filter((i) => i !== cid); owner = v.accountId; }
      else if (v.role === 'gm' && st.table.includes(cid)) st.table = st.table.filter((i) => i !== cid);
      else if (v.role === 'gm') {
        const holder = Object.keys(st.hands).find((k) => st.hands[k].includes(cid));
        if (!holder) throw new HttpError(404, 'That card is not in a hand or on the table');
        st.hands[holder] = st.hands[holder].filter((i) => i !== cid);
        owner = holder;
      } else throw new HttpError(404, 'That card is not in your hand');
      st.discard.push(cid);
      save(x, st);
      deckChanged(W(res), x, owner ? [owner] : []);
      res.json(deckOut(one<DRow>(db, 'SELECT * FROM tables_decks WHERE id = ?', x.id)!, v));
    });

    return r;
  },
  mcpTools: [
    { name: 'list_tables', description: 'List the world\'s random tables and card decks (name, die, tags, who can see them). Players see only party tables and decks.', props: {}, call: () => ({ method: 'GET', path: '/tables' }) },
    { name: 'roll_table', description: 'Roll on a random table by name. Rows can roll on other tables and roll dice in their text. to "chat" also posts the result in session chat as the caller.', props: { name: { type: 'string' }, to: { type: 'string', enum: ['me', 'chat'] } }, required: ['name'], call: (a) => ({ method: 'POST', path: '/tables/roll', body: a }) },
    { name: 'make_table', write: true, description: 'Make a random table. die is one of d4 d6 d8 d10 d12 d20 d100 d66 2d6 3d6 weights. rows: [{min, max, text}] (weights tables: [{text, weight}]). A row text may roll on another table with [[Name]] or 2x [[Name]], and roll dice with `1d6`.', props: { name: { type: 'string' }, die: { type: 'string', enum: [...DICE] }, rows: { type: 'array', items: { type: 'object' } }, tags: { type: 'array', items: { type: 'string' } }, visibility: { type: 'string', enum: ['gm', 'party'] } }, required: ['name', 'die', 'rows'], call: (a) => ({ method: 'POST', path: '/tables/t', body: a }) },
    { name: 'draw_card', write: true, description: 'Draw cards from a deck by deck id: to "table" (face up for everyone who can see the deck) or to a player\'s account id (their private hand).', props: { deckId: { type: 'string' }, count: { type: 'integer' }, to: { type: 'string' } }, required: ['deckId'], call: (a) => ({ method: 'POST', path: `/tables/d/${encodeURIComponent(a.deckId)}/draw`, body: { count: a.count, to: a.to } }) },
  ],
};

// "/table gems" and "/draw fortune" in session chat. A player only reaches party tables and decks they may draw from.
addCommandResolver((d, call) => {
  if (call.word !== 'table' && call.word !== 'draw') return null;
  const name = call.args.join(' ');
  if (!name) return { body: call.word === 'table' ? '(Type /table and a table name, e.g. /table gems)' : '(Type /draw and a deck name)' };
  const v = call.viewer;
  if (call.word === 'table') {
    const t = one<TRow>(d.db, 'SELECT * FROM tables_tables WHERE world_id = ? AND name = ? COLLATE NOCASE', call.worldId, name);
    if (!t || !canSee(v, t.visibility)) return { body: `(No table called ${name})` };
    const res = roll(dataOf(t), (n) => { const o = one<TRow>(d.db, 'SELECT * FROM tables_tables WHERE world_id = ? AND name = ? COLLATE NOCASE', call.worldId, n); return o && canSee(v, o.visibility) ? dataOf(o) : null; });
    return { body: `🎲 ${resultLine(res)}` };
  }
  const x = one<DRow>(d.db, 'SELECT * FROM tables_decks WHERE world_id = ? AND name = ? COLLATE NOCASE', call.worldId, name);
  if (!x || !canSee(v, x.visibility) || (v.role !== 'gm' && !x.player_draw)) return { body: `(No deck called ${name} you can draw from)` };
  const cards = parseJson<Card[]>(x.cards, []);
  const st = parseJson<DeckState>(x.state, freshState(cards));
  const top = st.draw.shift();
  if (!top) return { body: `(${x.name} is empty; the GM can shuffle it)` };
  st.table.push(top);
  run(d.db, 'UPDATE tables_decks SET state = ?, updated_at = ? WHERE id = ?', JSON.stringify(st), now(), x.id);
  d.hub.emit(call.worldId, 'tables', { deck: x.id }, x.visibility === 'party' ? everyone : gmAnd());
  return { body: `🃏 ${x.name}: ${cards.find((c) => c.id === top)?.text ?? '?'}` };
});

export default feature;
