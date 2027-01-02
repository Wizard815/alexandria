// Locks and Hidden Finds (docs/LOCKS.md).
//   A player's own pages   The GM gives a page to a player: only that player (and the GM) can read it. The player sets a PIN
//                          or password; anyone in the world who enters it, such as from a guest account, reads the pages
//                          there and then. Nothing is kept on the account that entered it.
//   Hidden parts           The GM gives a hidden part of a page (a secret block, hidden facts) to a player: it shows on that
//                          page for them alone (core/pageparts.ts).
//   Revealing              A player can show their own page or part to every player and guest, and hide it again.
//   Locked doors           The GM locks a page behind a code word or a small puzzle. Players see that it is there, under the
//                          name on the door; the right answer opens it for the party, or for who found it.
//   Hidden finds           Small marks the GM hides on pages of the library and the app. Touching one (or every one, for a
//                          find in pieces), then solving its puzzle if it has one, gives the reward.
// The library keeps a locked page out of every list, search, link and assistant (core/pagelocks.ts). Here: what is locked,
// the answers (which never leave the server), tries, and rewards. Hints and codes are sold as ordinary Broker offers.
//
//   GET    /locks                         GM: everything. Others: doors, finds under way, what they found, their own pages
//   POST   /locks/things                  { kind: door|mark, label, name?, hint?, pageId?, inside?, puzzle, spots?, opens, reward?, active? } (GM)
//   PATCH  /locks/things/:id              any of those but kind and pageId (GM)
//   DELETE /locks/things/:id              take it away; its page goes back to who could read it before (GM)
//   POST   /locks/things/:id/open         { to: 'party' | account } open it for them without the answer (GM)
//   POST   /locks/things/:id/reset        close it again for everyone (GM)
//   GET    /locks/pages/:pid              is this page locked, and for whom or behind what (GM)
//   PUT    /locks/pages/:pid/owner        { accountId | null, inside? } whose private page this is (GM)
//   GET    /locks/parts                   the pages that hold hidden parts (GM)
//   GET    /locks/parts/:pid              the hidden parts of a page, and who has them (GM)
//   PUT    /locks/parts/:pid              { key, players: [account] } who may read that part (GM)
//   DELETE /locks/parts/given/:id         take one part back from one player (GM)
//   GET    /locks/suggest                 what Minerva suggests to share, as cards (GM; suggest.ts)
//   GET    /locks/suggest/candidates      the same for her chat, and how many are not read yet (GM)
//   PUT    /locks/suggest/names/:aid      { names } what else a player is called in the GM's notes (GM)
//   POST   /locks/suggest/look            Minerva reads some of them, in the background (GM)
//   POST   /locks/suggest/:id/approve     { players } give it to them; /deny: don't suggest it again (GM, in the app)
//   POST   /locks/reveal                  { pageId | partId, on } show it to everyone, or hide it again (its player, or the GM)
//   DELETE /locks/pins/:aid               forget a player's PIN (GM)
//   PUT    /locks/pin, DELETE /locks/pin  the player's own PIN
//   POST   /locks/people/:aid/open        { pin } -> that player's pages, once
//   GET    /locks/here?at=                the marks at one place (page:<id> or app:<page>)
//   POST   /locks/marks/:sid/touch        found one
//   POST   /locks/things/:id/place        { piece, shape } put a piece from the satchel into a dial
//   POST   /locks/things/:id/answer       { answer }
import { type Request, type Response, Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { checkPassword, hashPassword, requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone, gmAnd } from '../../core/events.ts';
import { CALLER_HEADER, CALLER_MODEL, canSeeLevel, isLevel, normLevel } from '../../core/levels.ts';
import { LOCKS_SCHEMA, lockOf, type PageLock } from '../../core/pagelocks.ts';
import { PARTS_SCHEMA, type Part, type PartRow, hiddenParts, partOf, partRows } from '../../core/pageparts.ts';
import { HttpError, id as newId, int, now, oneOf, parseJson, str } from '../../core/util.ts';
import { ctx, isGM, me, memberIds, names, settings } from '../../routes/_shared.ts';
import { readOnOpen } from '../connections/ondemand.ts';
import { answerText, check, cleanPuzzle, lookOf, onPage, publicPuzzle, type Puzzle, type Shape } from './puzzles.ts';
import { SUGGEST_SCHEMA, migrateSuggest, mountSuggest } from './suggest.ts';
import { Tries } from './tries.ts';

const schema = `${LOCKS_SCHEMA}${PARTS_SCHEMA}${SUGGEST_SCHEMA}
CREATE TABLE IF NOT EXISTS locks_things (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '',
  page_id TEXT,
  puzzle TEXT NOT NULL,
  spots TEXT NOT NULL DEFAULT '[]',
  opens TEXT NOT NULL DEFAULT 'party',
  reward TEXT NOT NULL DEFAULT '{}',
  look TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS locks_things_world ON locks_things (world_id);
-- How far someone is with one thing: who is an account, or '*' when the party finds it together.
CREATE TABLE IF NOT EXISTS locks_progress (
  thing_id TEXT NOT NULL REFERENCES locks_things(id) ON DELETE CASCADE,
  who TEXT NOT NULL,
  spots TEXT NOT NULL DEFAULT '[]',
  solved_at TEXT,
  solved_by TEXT,
  -- Under way on the page itself: how often the mouse was caught, which pieces are in the dial.
  state TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (thing_id, who)
);
-- A player's PIN or password for their own pages: only its hash.
CREATE TABLE IF NOT EXISTS locks_pins (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  at TEXT NOT NULL,
  used_by TEXT,
  used_at TEXT,
  PRIMARY KEY (world_id, account_id)
);
`;

/** `top`: on a shelf above the page. Else on the floor at its end. */
interface Spot { id: string; at: string; top?: boolean }
/** `piece`: a piece for the dial `of`. It goes into the finder's satchel, which is worked out from what is solved and what is placed. */
interface Reward { text: string; item: string; qty: number; cp: number; piece?: { of: string; shape: Shape } | null }
interface State { caught?: number; placed?: Shape[] }
interface Thing { id: string; world_id: string; kind: 'door' | 'mark'; name: string; label: string; hint: string; page_id: string | null; puzzle: string; spots: string; opens: 'party' | 'finder'; reward: string; look: string; active: number; created_at: string }

const audit = (db: Deps['db'], worldId: string, accountId: string, action: string, detail = '') => run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());
const MAX_THINGS = 500;
const MAX_INSIDE = 500;
const puzzleOf = (t: Thing) => parseJson<Puzzle>(t.puzzle, { type: 'none' });
const spotsOf = (t: Thing) => parseJson<Spot[]>(t.spots, []);
const rewardOf = (t: Thing) => parseJson<Reward>(t.reward, { text: '', item: '', qty: 1, cp: 0 });

function cleanReward(b: any): Reward {
  return {
    text: str(b?.text, 'reward.text', { max: 4000, optional: true }), item: str(b?.item, 'reward.item', { max: 120, optional: true }).trim(),
    qty: int(b?.qty, 'reward.qty', { min: 1, max: 1000, optional: true }) ?? 1, cp: int(b?.cp, 'reward.cp', { min: 0, max: 100_000_000, optional: true }) ?? 0,
  };
}

/** No assistant types in a PIN or an answer: that is for the people at the table. */
function peopleOnly(req: Request) {
  if (String(req.headers[CALLER_HEADER] ?? '').toLowerCase() === CALLER_MODEL) throw new HttpError(403, 'Codes and PINs are entered by people, in the app');
}

const feature: Feature = {
  id: 'locks',
  schema,
  migrate: (db) => {
    migrateSuggest(db);
    const cols = (t: string) => all<{ name: string }>(db, `PRAGMA table_info(${t})`).map((c) => c.name);
    if (!cols('locks_things').includes('look')) db.exec("ALTER TABLE locks_things ADD COLUMN look TEXT NOT NULL DEFAULT ''");
    if (!cols('locks_progress').includes('state')) db.exec("ALTER TABLE locks_progress ADD COLUMN state TEXT NOT NULL DEFAULT '{}'");
  },
  worldMount: 'locks',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const L = d.library;
    const r = Router();
    // Wrong PINs: 5 tries per person, and 30 from everyone together, in 15 minutes. Wrong answers to a puzzle are part of the game: 10 a minute.
    const pinTries = new Tries(5, 15 * 60_000);
    const pinAll = new Tries(30, 15 * 60_000);
    const codeTries = new Tries(10, 60_000);

    const W = (res: Response): string => ctx(res).world.id;
    const changed = (w: string) => d.hub.emit(w, 'locks', {}, everyone);
    /** Something opened or closed: lists and open pages load again. Ids only. */
    const pagesChanged = (w: string, ids: string[]) => { for (const id of ids.slice(0, 20)) d.hub.emit(w, 'page', { id }, everyone); if (ids.length > 20) d.hub.emit(w, 'page', {}, everyone); };
    const thing = (res: Response, id: unknown): Thing => {
      const t = one<Thing>(db, 'SELECT * FROM locks_things WHERE id = ? AND world_id = ?', String(id), W(res));
      if (!t) throw new HttpError(404, 'There is no such lock or find');
      return t;
    };
    const whoOf = (t: Thing, accountId: string) => (t.opens === 'party' ? '*' : accountId);
    const progress = (t: Thing, who: string) => one<{ spots: string; solved_at: string | null; solved_by: string | null }>(db, 'SELECT spots, solved_at, solved_by FROM locks_progress WHERE thing_id = ? AND who = ?', t.id, who);
    /** Solved for this player: by the party, or by them (the GM may have opened it for either). */
    const solvedFor = (t: Thing, accountId: string) => [progress(t, '*'), progress(t, accountId)].find((p) => p?.solved_at) ?? null;
    const foundSpots = (t: Thing, accountId: string) => parseJson<string[]>(progress(t, whoOf(t, accountId))?.spots, []).filter((s) => spotsOf(t).some((x) => x.id === s));
    const allFound = (t: Thing, accountId: string) => foundSpots(t, accountId).length >= spotsOf(t).length;
    const stateOf = (t: Thing, accountId: string) => parseJson<State>(one<{ state: string }>(db, 'SELECT state FROM locks_progress WHERE thing_id = ? AND who = ?', t.id, whoOf(t, accountId))?.state, {});
    const setProgress = (t: Thing, accountId: string, b: { spot?: string; state?: State }) => {
      const spots = JSON.stringify([...new Set([...foundSpots(t, accountId), ...(b.spot ? [b.spot] : [])])]);
      run(db, 'INSERT INTO locks_progress (thing_id, who, spots, state) VALUES (?, ?, ?, ?) ON CONFLICT (thing_id, who) DO UPDATE SET spots = excluded.spots, state = excluded.state', t.id, whoOf(t, accountId), spots, JSON.stringify(b.state ?? stateOf(t, accountId)));
    };
    /** The pieces in a dial. Opened by the GM, or solved before its pieces changed: all of them. */
    const placedIn = (t: Thing, accountId: string): Shape[] => {
      const p = puzzleOf(t);
      if (p.type !== 'dial') return [];
      const had = stateOf(t, accountId).placed ?? [];
      return solvedFor(t, accountId) ? p.shapes : p.shapes.filter((x) => had.includes(x));
    };
    /** The pieces this player carries: from finds solved for them, for a dial that still waits for that piece. Never where the dial is. */
    const satchel = (w: string, accountId: string): { id: string; shape: Shape; of: string }[] => {
      const things = all<Thing>(db, "SELECT * FROM locks_things WHERE world_id = ? AND kind = 'mark' ORDER BY created_at, id", w);
      const out: { id: string; shape: Shape; of: string }[] = [];
      for (const t of things) {
        const pc = rewardOf(t).piece;
        if (!pc || !solvedFor(t, accountId)) continue;
        const dial = things.find((x) => x.id === pc.of && x.active);
        const p = dial && puzzleOf(dial);
        if (!dial || p?.type !== 'dial' || !p.shapes.includes(pc.shape) || placedIn(dial, accountId).includes(pc.shape) || out.some((x) => x.of === pc.of && x.shape === pc.shape)) continue;
        out.push({ id: t.id, shape: pc.shape, of: pc.of });
      }
      return out;
    };
    const lockedBy = (thingId: string) => all<{ page_id: string }>(db, 'SELECT page_id FROM locks_pages WHERE thing_id = ?', thingId).map((x) => x.page_id);

    // ---- Locking pages ----

    /** The page, and (with `inside`) every page inside it. */
    const withInside = (pg: any, inside: boolean): any[] => {
      const out = [pg];
      if (!inside || !pg.source_id || !pg.external_id) return out;
      const seen = new Set([pg.external_id]);
      for (let i = 0; i < out.length && out.length <= MAX_INSIDE; i++) {
        for (const k of all<any>(db, 'SELECT * FROM pages WHERE world_id = ? AND source_id = ? AND parent_external = ?', pg.world_id, pg.source_id, out[i].external_id)) if (!seen.has(k.external_id)) { seen.add(k.external_id); out.push(k); }
      }
      if (out.length > MAX_INSIDE) throw new HttpError(400, `There are more than ${MAX_INSIDE} pages inside this one. Lock a smaller part.`);
      return out;
    };
    const pageFor = (w: string, ref: unknown) => {
      const pg = one<any>(db, 'SELECT * FROM pages WHERE world_id = ? AND (id = ? OR path = ?)', w, String(ref), String(ref));
      if (!pg) throw new HttpError(404, 'Page not found');
      return pg;
    };
    const refuse = (pg: any) => {
      const lvl = normLevel(pg.visibility);
      if (lvl === 'classified' || lvl === 'broker' || (pg.marker_level != null && pg.marker_level !== 'party')) throw new HttpError(409, `“${pg.title}” is marked broker, classified or GM-only in its own text or tags, so it can't be opened to players. Change that mark first.`);
      if (String(pg.path).startsWith('Minerva/')) throw new HttpError(409, 'Journals and Minerva’s own notes have their own sharing. Lock a library page instead.');
    };
    /** Lock pages for an owner or behind a thing. Pages inside that are already locked, or that can never be opened, keep what they have. */
    async function lockPages(res: Response, main: any, inside: boolean, by: { owner?: string; thing?: string }): Promise<string[]> {
      refuse(main);
      const had = lockOf(db, main.id);
      if (had) throw new HttpError(409, had.owner_id ? 'This page already belongs to a player. Take it back first.' : 'This page is already behind a lock.');
      const pages = withInside(main, inside).filter((p) => { if (p.id === main.id) return true; try { refuse(p); } catch { return false; } return !lockOf(db, p.id); });
      tx(db, () => {
        for (const p of pages) run(db, 'INSERT INTO locks_pages (page_id, world_id, owner_id, thing_id, inside, level, source_id, external_id, by_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          p.id, main.world_id, by.owner ?? null, by.thing ?? null, inside ? 1 : 0, normLevel(p.visibility), p.source_id ?? null, p.external_id ?? null, me(res), now());
      });
      L.relock(main.world_id, pages.map((p) => ({ id: p.id, level: normLevel(p.visibility) })));
      // A page only listed so far is read now, while the GM is here, so it is whole when it opens.
      for (const p of pages.slice(0, 20)) await readOnOpen(d, main.world_id, p.id, { accountId: me(res), role: 'gm' });
      return pages.map((p) => p.id);
    }
    function unlockPages(w: string, rows: PageLock[]) {
      tx(db, () => { for (const x of rows) run(db, 'DELETE FROM locks_pages WHERE page_id = ?', x.page_id); });
      L.relock(w, rows.map((x) => ({ id: x.page_id, level: isLevel(x.level) ? x.level : 'gm' })));
    }
    /** What opened or closed for whom is read again everywhere it is kept (search copies, shares made on it). */
    const reread = (w: string, ids: string[]) => { if (ids.length) { L.touchClassified(); L.changed(w, ids); pagesChanged(w, ids); } };

    // ---- Opening ----

    /** Solved, once: the page opens, the reward is given, everyone it is for hears of it. */
    function solve(res: Response, t: Thing, who: string, by: string) {
      const w = t.world_id;
      const rw = rewardOf(t);
      // The party pouch only when this world has one: else what the party finds goes to who found it.
      const purse = who !== '*' ? who : settings(res).partyPurse || by === '' ? 'party' : by;
      const first = tx(db, () => {
        run(db, 'INSERT OR IGNORE INTO locks_progress (thing_id, who) VALUES (?, ?)', t.id, who);
        if (run(db, 'UPDATE locks_progress SET solved_at = ?, solved_by = ? WHERE thing_id = ? AND who = ? AND solved_at IS NULL', now(), by || null, t.id, who) !== 1) return false;
        run(db, 'INSERT OR IGNORE INTO locks_open (thing_id, world_id, account_id, at) VALUES (?, ?, ?, ?)', t.id, w, who, now());
        if (rw.cp) run(db, `INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'approved')`, newId('led_'), w, purse, rw.cp, `Found: ${t.label}`.slice(0, 200), me(res), now());
        if (rw.item) run(db, `INSERT INTO items (id, world_id, owner, name, qty, weight, note, gm_note, link, image, updated_at, updated_by, status) VALUES (?, ?, ?, ?, ?, NULL, ?, '', NULL, NULL, ?, ?, 'approved')`, newId('itm_'), w, purse, rw.item, rw.qty, `Found: ${t.label}`.slice(0, 300), now(), me(res));
        return true;
      });
      if (!first) return;
      const aud = who === '*' ? everyone : gmAnd(who);
      if (rw.cp) d.hub.emit(w, 'coin', { owner: purse }, purse === 'party' ? everyone : gmAnd(purse));
      if (rw.item) d.hub.emit(w, 'item', { owner: purse }, purse === 'party' ? everyone : gmAnd(purse));
      reread(w, lockedBy(t.id));
      d.hub.emit(w, 'locks-found', { id: t.id, label: t.label, by: by ? names(db, w)[by] ?? 'Someone' : '', byId: by, party: who === '*' }, aud);
      audit(db, w, me(res), 'locks.found', `${t.label} ${who === '*' ? 'party' : who}`);
      changed(w);
    }
    /** What a find gave, for who may see it. */
    const found = (t: Thing, p: { solved_at: string | null; solved_by: string | null }, nm: Record<string, string>) => {
      const rw = rewardOf(t);
      const page = t.page_id ? one<{ id: string; title: string }>(db, 'SELECT id, title FROM pages WHERE id = ?', t.page_id) : null;
      return { id: t.id, label: t.label, at: p.solved_at, by: p.solved_by ? nm[p.solved_by] ?? 'Someone' : '', text: rw.text, item: rw.item ? `${rw.qty > 1 ? `${rw.qty} × ` : ''}${rw.item}` : '', cp: rw.cp, page: page ? { id: page.id, title: page.title } : null, look: t.kind === 'mark' ? lookOf(puzzleOf(t), t.look) : null, piece: rw.piece?.shape ?? null };
    };
    const pub = (t: Thing) => ({ id: t.id, label: t.label, hint: t.hint, opens: t.opens, puzzle: publicPuzzle(puzzleOf(t)) });

    // ---- Hidden parts given to one player (core/pageparts.ts) ----

    const pageRow = (pid: string) => one<any>(db, 'SELECT id, title, visibility, blocks, properties FROM pages WHERE id = ?', pid);
    /** Every part given in this world (to one player), with what it is now; null when it can't be found any more. */
    const givenRows = (w: string, accountId?: string) => {
      const parts = new Map<string, ReturnType<typeof hiddenParts>>();
      return all<PartRow>(db, `SELECT * FROM page_parts WHERE world_id = ? ${accountId ? 'AND account_id = ?' : ''} ORDER BY at, id`, w, ...(accountId ? [accountId] : [])).map((row) => {
        if (!parts.has(row.page_id)) { const pg = pageRow(row.page_id); parts.set(row.page_id, pg ? hiddenParts(pg) : []); }
        return { row, part: partOf(row, parts.get(row.page_id)!) };
      });
    };
    const seesPage = (w: string, pid: string, accountId: string) => { try { L.get(w, pid, { accountId, role: 'player' }); return true; } catch { return false; } };
    const partChanged = (w: string, pid: string) => { L.rebuildPlayerCopies(w, [pid]); L.changed(w, [pid]); pagesChanged(w, [pid]); changed(w); };

    const addPart = (res: Response, pg: any, part: Part, to: Iterable<string>) => {
      for (const a of to) run(db, 'INSERT INTO page_parts (id, world_id, page_id, account_id, block_id, print, heading, label, source_id, external_id, by_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        newId('prt_'), W(res), pg.id, a, part.blockId, part.print, part.heading, part.label, pg.source_id ?? null, pg.external_id ?? null, me(res), now());
    };

    // Minerva's suggestions. Approving one is for the person who is the GM: an assistant can only ask, with the tools below.
    r.post('/suggest/:id/:what', (req, _res, next) => { peopleOnly(req); next(); });
    mountSuggest(r, d, {
      refuse, audit: (w, by, action, detail) => audit(db, w, by, action, detail),
      part: (res, pg, part, to) => { tx(db, () => addPart(res, pg, part, to)); partChanged(W(res), pg.id); },
      page: async (res, pg, to) => { pagesChanged(W(res), await lockPages(res, pg, false, { owner: to })); changed(W(res)); },
    });

    r.get('/parts', requireGM, (_req, res) => {
      const w = W(res);
      const given = givenRows(w);
      res.json(all<any>(db, `SELECT id, title, visibility, blocks, properties FROM pages WHERE world_id = ? AND path NOT LIKE 'Minerva/%' AND (blocks LIKE '%"kind":"secret"%' OR blocks LIKE '%"gm":true%' OR properties LIKE '%"gm":true%') ORDER BY title COLLATE NOCASE`, w)
        .map((p) => ({ id: p.id, title: p.title, parts: hiddenParts(p).length, given: given.filter((g) => g.part && g.row.page_id === p.id).length })).filter((p) => p.parts));
    });
    r.get('/parts/:pid', requireGM, async (req, res) => {
      const w = W(res);
      const pg = pageFor(w, req.params.pid);
      // Read from LegendKeeper before its blocks' ids were kept: read it once more, so what is given here is found again by id.
      if (pg.source_id && hiddenParts(pg).some((p) => !p.blockId) && (JSON.parse(pg.blocks || '[]') as any[]).some((b) => b?.kind === 'secret' && !b.id) && /^legendkeeper/.test(one<{ kind: string }>(db, 'SELECT kind FROM sources WHERE id = ?', pg.source_id)?.kind ?? '')) {
        try { run(db, 'UPDATE pages SET held_updated_at = NULL WHERE id = ?', pg.id); } catch { /* not a source read in tiers */ }
      }
      await readOnOpen(d, w, pg.id, { accountId: me(res), role: 'gm' });
      const now_ = pageRow(pg.id);
      const parts = hiddenParts(now_);
      const rows = partRows(db, pg.id).map((row) => ({ row, part: partOf(row, parts) }));
      const nm = names(db, w);
      res.json({
        page: { id: now_.id, title: now_.title },
        parts: parts.map((p) => ({ key: p.key, label: p.label, text: p.text, players: rows.filter((x) => x.part === p).map((x) => x.row.account_id), revealed: rows.some((x) => x.part === p && x.row.revealed) })),
        closedTo: memberIds(db, w, ['player']).filter((a) => !seesPage(w, pg.id, a)),
        lost: rows.filter((x) => !x.part).map((x) => ({ id: x.row.id, label: x.row.label, name: nm[x.row.account_id] ?? 'Someone who left' })),
      });
    });
    r.put('/parts/:pid', requireGM, (req, res) => {
      const w = W(res);
      const pg = pageFor(w, req.params.pid);
      if (String(pg.path).startsWith('Minerva/')) throw new HttpError(409, 'Journals and Minerva’s own notes have their own sharing');
      const parts = hiddenParts(pg);
      const part = parts.find((p) => p.key === String(req.body?.key ?? ''));
      if (!part) throw new HttpError(404, 'That hidden part is not on the page any more. Open the list again.');
      const players = req.body?.players;
      const members = memberIds(db, w, ['player']);
      if (!Array.isArray(players) || players.some((a) => !members.includes(String(a)))) throw new HttpError(400, 'players must be a list of players in this world');
      const want = new Set(players.map(String));
      tx(db, () => {
        for (const row of partRows(db, pg.id)) if (partOf(row, parts) === part && !want.delete(row.account_id)) run(db, 'DELETE FROM page_parts WHERE id = ?', row.id);
        addPart(res, pg, part, want);
      });
      audit(db, w, me(res), 'locks.part', `${pg.id} to ${players.length}`);
      partChanged(w, pg.id);
      res.json({ ok: true });
    });
    r.delete('/parts/given/:id', requireGM, (req, res) => {
      const row = one<PartRow>(db, 'SELECT * FROM page_parts WHERE id = ? AND world_id = ?', String(req.params.id), W(res));
      if (!row) throw new HttpError(404, 'There is no such part');
      run(db, 'DELETE FROM page_parts WHERE id = ?', row.id);
      partChanged(W(res), row.page_id);
      res.json({ ok: true });
    });

    // A player's own page or part, shown to every player and guest by its player. It stays shown through every sync, until hidden again.
    r.post('/reveal', requirePlayerOrGM, (req, res) => {
      peopleOnly(req);
      const w = W(res);
      const on = req.body?.on === true ? 1 : 0;
      const mine = (owner: string | null) => !!owner && (isGM(res) || (ctx(res).viewer.role === 'player' && owner === me(res)));
      if (req.body?.partId) {
        const row = one<PartRow>(db, 'SELECT * FROM page_parts WHERE id = ? AND world_id = ?', String(req.body.partId), w);
        if (!row || !mine(row.account_id)) throw new HttpError(404, 'That is not yours to show');
        const pg = pageRow(row.page_id);
        if (on && normLevel(pg?.visibility) !== 'party') throw new HttpError(409, 'The page it is on is not open to everyone. Show the page first, or ask your Game Master.');
        if (on && !partOf(row, hiddenParts(pg))) throw new HttpError(409, 'This part changed at its source. Ask your Game Master to give it to you again.');
        run(db, 'UPDATE page_parts SET revealed = ? WHERE id = ?', on, row.id);
        partChanged(w, row.page_id);
      } else {
        const lock = lockOf(db, String(req.body?.pageId ?? ''));
        if (!lock || lock.world_id !== w || !mine(lock.owner_id)) throw new HttpError(404, 'That is not yours to show');
        if (on && lock.level !== 'party' && lock.level !== 'gm') throw new HttpError(409, 'This page is marked broker or classified now, so it can’t be shown. Ask your Game Master.');
        run(db, 'UPDATE locks_pages SET revealed = ? WHERE page_id = ?', on, lock.page_id);
        L.relock(w, [{ id: lock.page_id, level: lock.level as any }]);
        reread(w, [lock.page_id]);
        changed(w);
      }
      audit(db, w, me(res), on ? 'locks.reveal' : 'locks.hide', String(req.body?.partId ?? req.body?.pageId));
      res.json({ ok: true });
    });

    // ---- Lists ----

    r.get('/', (_req, res) => {
      const w = W(res);
      const nm = names(db, w);
      const things = all<Thing>(db, 'SELECT * FROM locks_things WHERE world_id = ? ORDER BY created_at DESC', w);
      const title = (pid: string) => {
        const p = one<any>(db, 'SELECT title, visibility FROM pages WHERE id = ?', pid);
        return !p ? null : ctx(res).viewer.audience === 'ai' && !canSeeLevel(normLevel(p.visibility), 'ai') ? 'A classified page' : p.title as string;
      };
      if (isGM(res)) {
        return void res.json({
          things: things.map((t) => ({
            id: t.id, kind: t.kind, name: t.name, label: t.label, hint: t.hint, opens: t.opens, active: !!t.active, look: lookOf(puzzleOf(t), t.look), puzzle: puzzleOf(t), answer: answerText(puzzleOf(t)), reward: rewardOf(t), createdAt: t.created_at,
            page: t.page_id ? { id: t.page_id, title: title(t.page_id) } : null, pages: lockedBy(t.id).length,
            spots: spotsOf(t).map((s) => {
              const pg = s.at.startsWith('page:') ? one<any>(db, 'SELECT visibility FROM pages WHERE id = ?', s.at.slice(5)) : null;
              return { ...s, title: s.at.startsWith('page:') ? title(s.at.slice(5)) : null, seen: !s.at.startsWith('page:') || (!!pg && normLevel(pg.visibility) === 'party') };
            }),
            progress: all<any>(db, 'SELECT who, spots, solved_at, solved_by FROM locks_progress WHERE thing_id = ?', t.id).map((p) => ({ who: p.who === '*' ? 'party' : p.who, name: p.who === '*' ? 'The party' : nm[p.who] ?? 'Someone', found: parseJson<string[]>(p.spots, []).length, solvedAt: p.solved_at, by: p.solved_by ? nm[p.solved_by] ?? 'Someone' : '' })),
          })),
          owned: all<any>(db, 'SELECT page_id, owner_id, inside, revealed FROM locks_pages WHERE world_id = ? AND owner_id IS NOT NULL ORDER BY owner_id, at', w).map((x) => ({ pageId: x.page_id, title: title(x.page_id), ownerId: x.owner_id, owner: nm[x.owner_id] ?? 'Someone who left', inside: !!x.inside, revealed: !!x.revealed })),
          given: givenRows(w).map((g) => ({ id: g.row.id, pageId: g.row.page_id, title: title(g.row.page_id), accountId: g.row.account_id, name: nm[g.row.account_id] ?? 'Someone who left', label: g.part?.label ?? g.row.label, lost: !g.part, revealed: !!g.row.revealed, open: seesPage(w, g.row.page_id, g.row.account_id) })),
          pins: all<{ account_id: string }>(db, 'SELECT account_id FROM locks_pins WHERE world_id = ?', w).map((x) => x.account_id),
        });
      }
      const mine = me(res);
      const player = ctx(res).viewer.role === 'player';
      const doors = things.filter((t) => t.kind === 'door' && t.active);
      const open = new Map(things.map((t) => [t.id, player ? solvedFor(t, mine) : null]));
      res.json({
        doors: doors.filter((t) => !open.get(t.id)).map(pub),
        // Finds under way: every mark of it is found (or some of them, for one in pieces), and it is not solved yet.
        working: !player ? [] : things.filter((t) => t.kind === 'mark' && t.active && !open.get(t.id) && foundSpots(t, mine).length).map((t) => {
          const whole = allFound(t, mine);
          return { ...pub(t), pieces: foundSpots(t, mine).length, of: spotsOf(t).length, ...(whole ? {} : { puzzle: null }), ...(onPage(puzzleOf(t)) ? { onPage: true, placed: placedIn(t, mine) } : {}) };
        }),
        satchel: !player ? [] : satchel(w, mine).map(({ id, shape }) => ({ id, shape })),
        finds: !player ? [] : things.filter((t) => open.get(t.id)).map((t) => found(t, open.get(t.id)!, nm)).sort((a, b) => String(b.at).localeCompare(String(a.at))),
        // Whose pages can be opened with a PIN: names only, never how many or what.
        people: all<{ owner_id: string }>(db, `SELECT account_id AS owner_id FROM locks_pins WHERE world_id = ? AND (account_id IN (SELECT owner_id FROM locks_pages WHERE world_id = ? AND owner_id IS NOT NULL AND revealed = 0)
          OR account_id IN (SELECT account_id FROM page_parts WHERE world_id = ? AND revealed = 0))`, w, w, w)
          .filter((x) => x.owner_id !== mine && nm[x.owner_id]).map((x) => ({ id: x.owner_id, name: nm[x.owner_id] })),
        mine: !player ? [] : all<{ page_id: string; revealed: number }>(db, 'SELECT page_id, revealed FROM locks_pages WHERE world_id = ? AND owner_id = ? ORDER BY at', w, mine).map((x) => ({ id: x.page_id, title: title(x.page_id), revealed: !!x.revealed })).filter((x) => x.title),
        parts: !player ? [] : givenRows(w, mine).filter((g) => g.part && seesPage(w, g.row.page_id, mine)).map((g) => ({ id: g.row.id, pageId: g.row.page_id, title: title(g.row.page_id), label: g.part!.label, revealed: !!g.row.revealed })),
        pin: !player ? null : (() => { const p = one<any>(db, 'SELECT at, used_by, used_at FROM locks_pins WHERE world_id = ? AND account_id = ?', w, mine); return p ? { at: p.at, usedBy: p.used_by ? nm[p.used_by] ?? 'Someone' : '', usedAt: p.used_at } : null; })(),
      });
    });

    // ---- The GM's side ----

    const spotList = (w: string, raw: unknown, was: Spot[] = []): Spot[] => {
      if (!Array.isArray(raw) || !raw.length || raw.length > 12) throw new HttpError(400, 'A hidden find needs 1 to 12 places');
      const seen = new Set<string>();
      return raw.map((x: any) => {
        let at = String(typeof x === 'string' ? x : x?.at ?? '');
        if (at.startsWith('page:')) at = `page:${pageFor(w, at.slice(5)).id}`;
        else if (!/^app:[a-z0-9-]{1,40}$/.test(at)) throw new HttpError(400, 'A place is page:<page id> or app:<page of the app>, e.g. app:inventory');
        if (seen.has(at)) throw new HttpError(400, 'The same place is listed twice');
        seen.add(at);
        const top = typeof x === 'string' ? was.find((s) => s.at === at)?.top === true : x?.top === true;
        return { id: was.find((s) => s.at === at)?.id ?? newId('lsp_'), at, ...(top ? { top } : {}) };
      });
    };
    const checkMark = (puzzle: Puzzle, spots: Spot[]) => { if (onPage(puzzle) && spots.length !== 1) throw new HttpError(400, 'This one is played on the page itself, so it goes in one place'); };
    /** A piece has to fit a dial of this world. */
    const withPiece = (w: string, reward: Reward, raw: any, self?: string): Reward => {
      if (!raw) return reward;
      const dial = one<Thing>(db, "SELECT * FROM locks_things WHERE id = ? AND world_id = ? AND kind = 'mark'", String(raw.of), w);
      const p = dial && puzzleOf(dial);
      if (!dial || p?.type !== 'dial' || dial.id === self) throw new HttpError(400, 'reward.piece.of must be a find with a dial, in this world');
      if (!p.shapes.includes(raw.shape)) throw new HttpError(400, `That dial takes: ${p.shapes.join(', ')}`);
      return { ...reward, piece: { of: dial.id, shape: raw.shape } };
    };
    const out = (res: Response, id: string) => { const t = thing(res, id); return { id: t.id, kind: t.kind, label: t.label, answer: answerText(puzzleOf(t)), pageId: t.page_id, spots: spotsOf(t) }; };

    r.post('/things', requireGM, async (req, res) => {
      const w = W(res);
      const b = req.body ?? {};
      const kind = oneOf(b.kind, 'kind', ['door', 'mark'] as const);
      const puzzle = cleanPuzzle(b.puzzle);
      if (kind === 'door' && onPage(puzzle)) throw new HttpError(400, 'That one is played on a page, so it is for hidden finds. Lock a page with a word, letters, a cipher or runes.');
      if (kind === 'door' && puzzle.type === 'none') throw new HttpError(400, 'A locked page needs a code word or a puzzle');
      if (kind === 'door' && !b.pageId) throw new HttpError(400, 'pageId is required: the page to lock');
      const pg = b.pageId ? pageFor(w, b.pageId) : null;
      const label = str(b.label, 'label', { max: 120, optional: true }).trim() || (kind === 'door' ? 'A locked page' : 'Something hidden');
      const spots = kind === 'mark' ? spotList(w, b.spots) : [];
      if (kind === 'mark') checkMark(puzzle, spots);
      const reward = withPiece(w, cleanReward(b.reward), kind === 'mark' ? b.reward?.piece : null);
      const vals = [str(b.name, 'name', { max: 120, optional: true }), label, str(b.hint, 'hint', { max: 600, optional: true }), oneOf(b.opens, 'opens', ['party', 'finder'] as const, 'party')];
      if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM locks_things WHERE world_id = ?', w)!.n >= MAX_THINGS) throw new HttpError(409, `A world holds at most ${MAX_THINGS} locks and finds`);
      const tid = newId('lck_');
      // The page first: when it can't be locked, nothing is made.
      const ids = pg ? await lockPages(res, pg, b.inside === true, { thing: tid }) : [];
      run(db, 'INSERT INTO locks_things (id, world_id, kind, name, label, hint, opens, page_id, puzzle, spots, reward, look, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        tid, w, kind, ...vals, pg?.id ?? null, JSON.stringify(puzzle), JSON.stringify(spots), JSON.stringify(reward), kind === 'mark' ? lookOf(puzzle, String(b.look ?? '')) : '', b.active === false ? 0 : 1, now(), now());
      audit(db, w, me(res), 'locks.make', `${kind} ${label}`);
      pagesChanged(w, ids);
      changed(w);
      res.status(201).json(out(res, tid));
    });

    r.patch('/things/:id', requireGM, (req, res) => {
      const t = thing(res, req.params.id);
      const b = req.body ?? {};
      if (b.pageId !== undefined && b.pageId !== t.page_id) throw new HttpError(400, 'To lock another page, take this lock off and make a new one');
      const puzzle = b.puzzle === undefined ? puzzleOf(t) : cleanPuzzle(b.puzzle, puzzleOf(t));
      if (t.kind === 'door' && puzzle.type === 'none') throw new HttpError(400, 'A locked page needs a code word or a puzzle');
      const spots = t.kind === 'mark' && b.spots !== undefined ? spotList(t.world_id, b.spots, spotsOf(t)) : spotsOf(t);
      if (t.kind === 'door' && onPage(puzzle)) throw new HttpError(400, 'That one is played on a page, so it is for hidden finds');
      if (t.kind === 'mark') checkMark(puzzle, spots);
      const reward = b.reward === undefined ? rewardOf(t) : withPiece(t.world_id, cleanReward(b.reward), t.kind === 'mark' ? b.reward?.piece : null, t.id);
      run(db, 'UPDATE locks_things SET name = ?, label = ?, hint = ?, opens = ?, puzzle = ?, spots = ?, reward = ?, look = ?, active = ?, updated_at = ? WHERE id = ?',
        b.name === undefined ? t.name : str(b.name, 'name', { max: 120, optional: true }), b.label === undefined ? t.label : str(b.label, 'label', { max: 120 }), b.hint === undefined ? t.hint : str(b.hint, 'hint', { max: 600, optional: true }),
        oneOf(b.opens, 'opens', ['party', 'finder'] as const, t.opens), JSON.stringify(puzzle), JSON.stringify(spots), JSON.stringify(reward), t.kind === 'mark' ? lookOf(puzzle, String(b.look ?? t.look)) : '', b.active === undefined ? t.active : b.active ? 1 : 0, now(), t.id);
      changed(t.world_id);
      res.json(out(res, t.id));
    });

    r.delete('/things/:id', requireGM, (req, res) => {
      const t = thing(res, req.params.id);
      const rows = all<PageLock>(db, 'SELECT * FROM locks_pages WHERE thing_id = ?', t.id);
      tx(db, () => { run(db, 'DELETE FROM locks_open WHERE thing_id = ?', t.id); run(db, 'DELETE FROM locks_things WHERE id = ?', t.id); });
      unlockPages(t.world_id, rows);
      audit(db, t.world_id, me(res), 'locks.remove', t.label);
      pagesChanged(t.world_id, rows.map((x) => x.page_id));
      changed(t.world_id);
      res.json({ ok: true });
    });

    r.post('/things/:id/open', requireGM, (req, res) => {
      const t = thing(res, req.params.id);
      const to = String(req.body?.to ?? 'party');
      if (to !== 'party' && !memberIds(db, t.world_id, ['player']).includes(to)) throw new HttpError(400, 'to must be "party" or a player in this world');
      solve(res, t, to === 'party' ? '*' : to, '');
      res.json({ ok: true });
    });

    r.post('/things/:id/reset', requireGM, (req, res) => {
      const t = thing(res, req.params.id);
      tx(db, () => { run(db, 'DELETE FROM locks_open WHERE thing_id = ?', t.id); run(db, 'DELETE FROM locks_progress WHERE thing_id = ?', t.id); });
      const ids = lockedBy(t.id);
      // Shares players made while it was open end with it.
      for (const id of ids) try { run(db, 'DELETE FROM sourcekeys_shares WHERE world_id = ? AND page_id = ?', t.world_id, id); } catch { /* sharing not installed */ }
      reread(t.world_id, ids);
      changed(t.world_id);
      res.json({ ok: true });
    });

    r.get('/pages/:pid', requireGM, (req, res) => {
      const w = W(res);
      const had = lockOf(db, pageFor(w, req.params.pid).id);
      const t = had?.thing_id ? one<Thing>(db, 'SELECT * FROM locks_things WHERE id = ?', had.thing_id) : null;
      res.json({ owner: had?.owner_id ? { id: had.owner_id, name: names(db, w)[had.owner_id] ?? 'Someone who left' } : null, revealed: !!had?.revealed, parts: (() => { const pg = pageRow(pageFor(w, req.params.pid).id); return hiddenParts(pg).length; })(), thing: t ? { id: t.id, kind: t.kind, label: t.label, answer: answerText(puzzleOf(t)) } : null });
    });

    r.put('/pages/:pid/owner', requireGM, async (req, res) => {
      const w = W(res);
      const pg = pageFor(w, req.params.pid);
      const to = req.body?.accountId ?? null;
      const had = lockOf(db, pg.id);
      if (had?.thing_id) throw new HttpError(409, 'This page is behind a lock. Take the lock off first.');
      if (to !== null && !memberIds(db, w, ['player']).includes(String(to))) throw new HttpError(400, 'accountId must be a player in this world, or null');
      let ids: string[] = [];
      if (had) {
        // Given to someone else, or taken back: with the pages inside that went along with it.
        const inside = new Set(withInside(pg, one<any>(db, 'SELECT inside FROM locks_pages WHERE page_id = ?', pg.id)?.inside === 1).map((p) => p.id));
        const rows = all<PageLock>(db, 'SELECT * FROM locks_pages WHERE world_id = ? AND owner_id = ?', w, had.owner_id).filter((x) => inside.has(x.page_id));
        ids = rows.map((x) => x.page_id);
        if (to === null) unlockPages(w, rows);
        else {
          tx(db, () => { for (const x of rows) { run(db, 'UPDATE locks_pages SET owner_id = ?, revealed = 0 WHERE page_id = ?', String(to), x.page_id); try { run(db, 'DELETE FROM sourcekeys_shares WHERE world_id = ? AND page_id = ?', w, x.page_id); } catch { /* sharing not installed */ } } });
          L.relock(w, rows.map((x) => ({ id: x.page_id, level: isLevel(x.level) ? x.level : 'gm' })));
          reread(w, ids);
        }
      } else if (to !== null) ids = await lockPages(res, pg, req.body?.inside === true, { owner: String(to) });
      audit(db, w, me(res), 'locks.owner', `${pg.id} ${to ?? 'nobody'}`);
      pagesChanged(w, ids);
      changed(w);
      res.json({ ok: true, pages: ids.length });
    });

    r.delete('/pins/:aid', requireGM, (req, res) => {
      if (!run(db, 'DELETE FROM locks_pins WHERE world_id = ? AND account_id = ?', W(res), String(req.params.aid))) throw new HttpError(404, 'That player has no PIN');
      changed(W(res));
      res.json({ ok: true });
    });

    // ---- PINs ----

    const playersOnly = (res: Response) => { if (ctx(res).viewer.role !== 'player') throw new HttpError(403, 'Players only'); };
    r.put('/pin', requirePlayerOrGM, (req, res) => {
      playersOnly(res);
      peopleOnly(req);
      const pin = str(req.body?.pin, 'pin', { max: 100 });
      if (pin.trim().length < 4) throw new HttpError(400, 'Use at least 4 characters');
      run(db, `INSERT INTO locks_pins (world_id, account_id, hash, at) VALUES (?, ?, ?, ?) ON CONFLICT (world_id, account_id) DO UPDATE SET hash = excluded.hash, at = excluded.at, used_by = NULL, used_at = NULL`, W(res), me(res), hashPassword(pin.trim()), now());
      changed(W(res));
      res.json({ ok: true });
    });
    r.delete('/pin', requirePlayerOrGM, (_req, res) => {
      playersOnly(res);
      run(db, 'DELETE FROM locks_pins WHERE world_id = ? AND account_id = ?', W(res), me(res));
      changed(W(res));
      res.json({ ok: true });
    });

    r.post('/people/:aid/open', async (req, res) => {
      peopleOnly(req);
      const w = W(res);
      const aid = String(req.params.aid);
      const row = one<{ hash: string }>(db, 'SELECT hash FROM locks_pins WHERE world_id = ? AND account_id = ?', w, aid);
      if (!row || !memberIds(db, w, ['player']).includes(aid)) throw new HttpError(404, 'Nothing to open there');
      const pin = str(req.body?.pin, 'pin', { max: 100 });
      const mineKey = `${w}|${aid}|${me(res)}`;
      const allKey = `${w}|${aid}`;
      pinTries.check(mineKey);
      pinAll.check(allKey);
      if (!checkPassword(pin.trim(), row.hash)) { pinTries.fail(mineKey); pinAll.fail(allKey); throw new HttpError(403, 'That is not it'); }
      pinTries.clear(mineKey);
      run(db, 'UPDATE locks_pins SET used_by = ?, used_at = ? WHERE world_id = ? AND account_id = ?', me(res), now(), w, aid);
      const ids = all<{ page_id: string }>(db, 'SELECT page_id FROM locks_pages WHERE world_id = ? AND owner_id = ? ORDER BY at', w, aid).map((x) => x.page_id);
      // Of a page everyone has, only the part that is theirs.
      const parts = (L.getMany(w, [...new Set(givenRows(w, aid).map((g) => g.row.page_id))].filter((x) => !ids.includes(x)), { accountId: aid, role: 'player' }) as any[])
        .filter((p) => p.ownParts).map((p) => ({ id: p.id, title: p.title, links: p.links, linkTitles: p.linkTitles, children: [], properties: [], blocks: p.blocks.slice(0, p.ownParts) }));
      d.hub.emit(w, 'locks', {}, (v) => v.accountId === aid);
      res.setHeader('Cache-Control', 'no-store');
      // Exactly what that player reads when signed in, this once. Nothing is given to the account that asked.
      res.json({ name: names(db, w)[aid] ?? 'Someone', pages: [...L.getMany(w, ids, { accountId: aid, role: 'player' }), ...parts] });
    });

    // ---- Finding and solving ----

    r.get('/here', requirePlayerOrGM, (req, res) => {
      const at = str(req.query.at, 'at', { max: 100 });
      if (ctx(res).viewer.role !== 'player' || !mayStandAt(res, at)) return void res.json([]);
      const mine = me(res);
      // What a player sees there, and no more: never what it gives, what it belongs to or where the rest is.
      res.json(all<Thing>(db, "SELECT * FROM locks_things WHERE world_id = ? AND kind = 'mark' AND active = 1", W(res)).flatMap((t) => {
        const puzzle = puzzleOf(t);
        const look = lookOf(puzzle, t.look);
        const done = !!solvedFor(t, mine);
        const got = foundSpots(t, mine);
        // An object stays where it is; a glint, a caught mouse, and a piece of something hidden in several places go when found.
        const stays = look !== 'glint' && look !== 'mouse' && spotsOf(t).length === 1;
        if (done && !stays) return [];
        return spotsOf(t).filter((s) => s.at === at && (stays || onPage(puzzle) || !got.includes(s.id))).map((s) => ({
          id: s.id, look, ...(s.top ? { top: true } : {}), ...(done ? { done } : {}),
          ...(puzzle.type === 'candles' && !done && puzzle.question ? { note: puzzle.question } : {}),
          ...(puzzle.type === 'candles' ? { thing: t.id } : {}),
          ...(puzzle.type === 'dial' ? { thing: t.id, shapes: puzzle.shapes, placed: placedIn(t, mine), ...(puzzle.question && !done ? { note: puzzle.question } : {}) } : {}),
        }));
      }));
    });
    /** Can this player be at that place: a page they can open, or any page of the app. */
    const mayStandAt = (res: Response, at: string) => {
      if (!at.startsWith('page:')) return true;
      try { L.get(W(res), at.slice(5), ctx(res).viewer); return true; } catch { return false; }
    };
    const result = (res: Response, t: Thing) => {
      const mine = me(res);
      const p = solvedFor(t, mine);
      if (p) return { solved: true, found: found(t, p, names(db, t.world_id)) };
      const whole = allFound(t, mine);
      return { solved: false, thing: { ...pub(t), pieces: foundSpots(t, mine).length, of: spotsOf(t).length, ...(whole ? {} : { puzzle: null }), ...(onPage(puzzleOf(t)) ? { onPage: true, placed: placedIn(t, mine) } : {}) } };
    };

    r.post('/marks/:sid/touch', requirePlayerOrGM, (req, res) => {
      playersOnly(res);
      peopleOnly(req);
      const sid = String(req.params.sid);
      const t = all<Thing>(db, "SELECT * FROM locks_things WHERE world_id = ? AND kind = 'mark' AND active = 1", W(res)).find((x) => spotsOf(x).some((s) => s.id === sid));
      const spot = t && spotsOf(t).find((s) => s.id === sid)!;
      if (!t || !spot || !mayStandAt(res, spot.at)) throw new HttpError(404, 'There is nothing here');
      const mine = me(res);
      if (!solvedFor(t, mine)) {
        const p = puzzleOf(t);
        const caught = p.type === 'chase' ? (stateOf(t, mine).caught ?? 0) + 1 : 0;
        setProgress(t, mine, { spot: sid, ...(caught ? { state: { caught } } : {}) });
        if (allFound(t, mine) && (p.type === 'none' || (p.type === 'chase' && caught >= p.times))) solve(res, t, whoOf(t, mine), mine);
        else changed(t.world_id);
      }
      res.json(result(res, t));
    });

    r.post('/things/:id/answer', async (req, res) => {
      peopleOnly(req);
      const t = thing(res, req.params.id);
      const { role } = ctx(res).viewer;
      const mine = me(res);
      // The candles are played where they stand, so lighting them is finding them.
      if (role === 'player' && t.active && puzzleOf(t).type === 'candles' && !solvedFor(t, mine) && mayStandAt(res, spotsOf(t)[0].at)) setProgress(t, mine, { spot: spotsOf(t)[0].id });
      // Only what this person has in front of them: a door that shows, or a find whose every mark they found.
      if (role === 'gm' || !t.active || (t.kind === 'mark' && (role !== 'player' || !allFound(t, mine)))) throw new HttpError(404, 'There is no such lock or find');
      if (role === 'player' && solvedFor(t, mine)) return void res.json(result(res, t));
      const key = `${t.id}|${mine}`;
      codeTries.check(key);
      if (!check(puzzleOf(t), req.body?.answer)) { codeTries.fail(key); throw new HttpError(403, puzzleOf(t).type === 'candles' ? 'They all go out again. That is not the order.' : 'Nothing happens. That is not it.'); }
      codeTries.clear(key);
      if (role !== 'player') {
        // A guest reads it here and now: nothing opens for the party, and nothing is kept.
        const pages = lockedBy(t.id).flatMap((id) => { try { return [L.get(t.world_id, id, { accountId: mine, role: 'player' }, undefined, { unlocked: true })]; } catch { return []; } });
        res.setHeader('Cache-Control', 'no-store');
        return void res.json({ solved: true, guest: true, pages, found: { id: t.id, label: t.label, at: now(), by: '', text: rewardOf(t).text, item: '', cp: 0, page: null } });
      }
      solve(res, t, whoOf(t, mine), mine);
      res.json(result(res, t));
    });

    r.post('/things/:id/place', requirePlayerOrGM, (req, res) => {
      playersOnly(res);
      peopleOnly(req);
      const t = thing(res, req.params.id);
      const mine = me(res);
      const p = puzzleOf(t);
      if (p.type !== 'dial' || !t.active || !mayStandAt(res, spotsOf(t)[0].at)) throw new HttpError(404, 'There is nothing here');
      if (solvedFor(t, mine)) return void res.json(result(res, t));
      const shape = String(req.body?.shape ?? '');
      const placed = placedIn(t, mine);
      if (placed.includes(shape as Shape)) return void res.json(result(res, t));
      const held = satchel(t.world_id, mine).find((x) => x.id === String(req.body?.piece ?? ''));
      if (!held) throw new HttpError(404, 'That piece is not in your satchel');
      const key = `${t.id}|${mine}`;
      codeTries.check(key);
      if (held.of !== t.id || held.shape !== shape || !p.shapes.includes(held.shape)) { codeTries.fail(key); throw new HttpError(403, 'It does not sit there.'); }
      const now_ = [...placed, held.shape];
      setProgress(t, mine, { spot: spotsOf(t)[0].id, state: { placed: now_ } });
      if (p.shapes.every((x) => now_.includes(x))) solve(res, t, whoOf(t, mine), mine);
      else changed(t.world_id);
      res.json(result(res, t));
    });

    return r;
  },
  mcpTools: [
    { name: 'list_locks_and_finds', gmOnly: true, description: 'The GM\'s locked pages (code word or puzzle, and its answer), hidden finds (where each mark is hidden, its reward, who found it) and which library pages belong to one player.', props: {}, call: () => ({ method: 'GET', path: '/locks' }) },
    {
      name: 'lock_page', write: true, description: 'Lock a library page behind a code word or riddle. Players see that it is there, by `label`, and the right answer opens it.',
      props: {
        pageId: { type: 'string', description: 'The library page id' }, label: { type: 'string', description: 'What players see on the door; give nothing away' }, question: { type: 'string', description: 'The riddle or question players read (optional)' },
        answers: { type: 'array', items: { type: 'string' }, description: 'Code words or answers that open it; capitals, spaces and punctuation do not matter' }, hint: { type: 'string' },
        opens: { type: 'string', enum: ['party', 'finder'], description: 'Who it opens for: the whole party (default) or only who solved it' }, inside: { type: 'boolean', description: 'Also lock the pages inside it' },
      }, required: ['pageId', 'answers'],
      call: (a) => ({ method: 'POST', path: '/locks/things', body: { kind: 'door', pageId: a.pageId, label: a.label, hint: a.hint, opens: a.opens, inside: a.inside === true, puzzle: { type: 'word', question: a.question, answers: a.answers } } }),
    },
    {
      name: 'hide_find', write: true, description: 'Hide something for players to find while they read pages and look around the app. Each place gets a small mark or an object; finding them all (and solving the riddle or puzzle, if there is one) gives the reward. For a puzzle across pages: first make a dial (`dial` with its pieces), then one find per piece with `pieceOf` and `piece`.',
      props: {
        label: { type: 'string', description: 'What it is called once found' }, places: { type: 'array', items: { type: 'string' }, description: 'page:<library page id>, or app:<page>: home, live, library, inventory, people, me, map, messages, calendar, broker, compendium' },
        question: { type: 'string', description: 'A riddle to solve after finding it (optional)' }, answers: { type: 'array', items: { type: 'string' } }, hint: { type: 'string' },
        text: { type: 'string', description: 'What the finder reads' }, item: { type: 'string', description: 'An item they get' }, gold: { type: 'number', description: 'Gold pieces they get' }, opens: { type: 'string', enum: ['party', 'finder'] },
        object: { type: 'string', enum: ['glint', 'owl', 'box'], description: 'What it looks like on the page (default a small glint)' },
        game: { type: 'string', enum: ['candles', 'rings', 'chase'], description: 'A small game on the page instead of a riddle, in one place: light three candles in order, turn the rings of a box, catch a mouse three times' },
        candleOrder: { type: 'array', items: { type: 'integer' }, description: 'For candles: each once, 0 the candle in a jar, 1 the tall blue one, 2 the short red one. Put the clue in `question` or on the page' },
        dial: { type: 'array', items: { type: 'string', enum: ['sun', 'moon', 'flame', 'star', 'leaf'] }, description: 'Makes this a dial with a hollow for each of these 2 to 5 pieces, in one place' },
        pieceOf: { type: 'string', description: 'The id of the dial this find gives a piece of' }, piece: { type: 'string', enum: ['sun', 'moon', 'flame', 'star', 'leaf'] },
        shelf: { type: 'boolean', description: 'On a shelf at the top of the page instead of at its end' },
      }, required: ['label', 'places'],
      call: (a) => ({ method: 'POST', path: '/locks/things', body: { kind: 'mark', label: a.label, hint: a.hint, spots: (a.places ?? []).map((at: string) => ({ at, top: a.shelf === true })), opens: a.opens, look: a.object, puzzle: a.dial?.length ? { type: 'dial', question: a.question, shapes: a.dial } : a.game ? { type: a.game, question: a.question, order: a.candleOrder } : a.answers?.length ? { type: 'word', question: a.question, answers: a.answers } : { type: 'none' }, reward: { text: a.text, item: a.item, cp: Math.max(0, Math.round((Number(a.gold) || 0) * 100)), ...(a.pieceOf ? { piece: { of: a.pieceOf, shape: a.piece } } : {}) } } }),
    },
    {
      name: 'list_hidden_parts', gmOnly: true, description: 'The hidden parts of a library page (secret blocks, such as LegendKeeper secrets, and hidden facts), each with its key and which players may read it. Without pageId: the pages that have any.',
      props: { pageId: { type: 'string' } }, call: (a) => ({ method: 'GET', path: `/locks/parts${a.pageId ? `/${encodeURIComponent(a.pageId)}` : ''}` }),
    },
    {
      name: 'give_hidden_part', write: true, description: 'Let certain players read one hidden part of a page that the others keep not seeing. Get the key with list_hidden_parts. An empty list takes it back.',
      props: { pageId: { type: 'string' }, key: { type: 'string' }, players: { type: 'array', items: { type: 'string' }, description: 'Player account ids' } }, required: ['pageId', 'key', 'players'],
      call: (a) => ({ method: 'PUT', path: `/locks/parts/${encodeURIComponent(a.pageId)}`, body: { key: a.key, players: a.players } }),
    },
    {
      name: 'find_hidden_to_share', gmOnly: true, description: 'Hidden library pages and hidden parts that were read and checked as ready to share with one player, with the text they would read. Suggest only these, only to the players in "for", each with give_page_to_player (no key) or give_hidden_part (with its key), and say why. Never suggest other hidden pages or parts on your own.',
      props: {}, call: () => ({ method: 'GET', path: '/locks/suggest/candidates' }),
    },
    {
      name: 'give_page_to_player', write: true, description: 'Make a library page one player\'s own: only they and the GM can read it. Without accountId the page goes back to who could read it before.',
      props: { pageId: { type: 'string' }, accountId: { type: 'string', description: 'The player\'s account id' }, inside: { type: 'boolean', description: 'Also the pages inside it' } }, required: ['pageId'],
      call: (a) => ({ method: 'PUT', path: `/locks/pages/${encodeURIComponent(a.pageId)}/owner`, body: { accountId: a.accountId || null, inside: a.inside === true } }),
    },
  ],
};

export default feature;
