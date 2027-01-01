// Living Factions: the groups that move the world while the party is busy. Each faction has a goal, a progress
// clock (4 to 12 segments), a tier (how strong it is), a home town and the party's standing with it (-3 hostile to
// +3 allied). Two ways to run them, per faction:
//   threat  (light): the GM keeps a threat list and ticks clocks by hand.
//   turns:  each faction turn (every week or every day on the world clock, or by hand) the faction rolls d6 plus half
//           its tier. A low roll is a setback, a middling one moves the clock, a high one moves it and puts a rumour
//           about in its town or a job on that town's board. A full clock means the goal is reached.
// The party only learns of a faction once the GM shows it, and of its goal once the GM reveals it. Another addon
// (the Auto-Life world sim) can decide the moves instead with setFactionDriver.
//
//   GET    /api/worlds/:world/factions                  { cadence, factions } (players: shown factions, no GM notes)
//   POST   /api/worlds/:world/factions/f                { name, goal?, about?, tier?, clockSize?, town?, mode?, visibility?, goalKnown? } (GM)
//   PATCH  /api/worlds/:world/factions/f/:id            any field (GM)
//   DELETE /api/worlds/:world/factions/f/:id            (GM)
//   POST   /api/worlds/:world/factions/f/:id/tick       { by: -3..3, note? } (GM)
//   POST   /api/worlds/:world/factions/f/:id/standing   { by: -3..3, note? } (GM)
//   GET    /api/worlds/:world/factions/f/:id/moves      the faction's last moves (players: the ones the party saw)
//   POST   /api/worlds/:world/factions/turn             run a faction turn now (GM)
//   PUT    /api/worlds/:world/factions/settings         { cadence: off | weekly | daily } (GM)
//   POST   /api/worlds/:world/factions/people/:pid/standing  { by: -3..3, note?, hidden? } (GM): standing with one person;
//                                                      hidden: true keeps it from the players (by 0 only flips it)
// People have a standing too (same scale). A faction's members are the people whose page says
// `member_of: "[[Faction name]]"` (Relations); the GET lists them with each faction.
//
// Live event `factions` on every change.
import { Router } from 'express';
import { randomInt } from 'node:crypto';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone, gmAnd } from '../../core/events.ts';
import { addAlertSource } from '../../core/alerts.ts';
import { HttpError, id as newId, now, str } from '../../core/util.ts';
import type { Viewer } from '../../core/policy.ts';
import { ctx } from '../../routes/_shared.ts';
import { getClock } from '../clock/api.ts';
import { offerStoryLinks, storyLink } from '../../core/storylinks.ts';
import { addMoments } from '../sessionlog/hooks.ts';

const schema = `
CREATE TABLE IF NOT EXISTS factions (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  about TEXT NOT NULL DEFAULT '',
  goal TEXT NOT NULL DEFAULT '',
  goal_known INTEGER NOT NULL DEFAULT 0,
  town TEXT NOT NULL DEFAULT '',
  tier INTEGER NOT NULL DEFAULT 2,
  standing INTEGER NOT NULL DEFAULT 0,
  clock_size INTEGER NOT NULL DEFAULT 6,
  clock INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'threat',
  status TEXT NOT NULL DEFAULT 'active',
  visibility TEXT NOT NULL DEFAULT 'gm',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS factions_name ON factions (world_id, name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS faction_moves (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  faction_id TEXT NOT NULL REFERENCES factions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  roll INTEGER,
  text TEXT NOT NULL,
  party INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS faction_moves_world ON faction_moves (world_id, at);
CREATE TABLE IF NOT EXISTS people_standing (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  standing INTEGER NOT NULL DEFAULT 0,
  last_note TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (world_id, person_id)
);
CREATE TABLE IF NOT EXISTS factions_world (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  cadence TEXT NOT NULL DEFAULT 'off',
  last_day INTEGER
);
`;

export const MODES = ['threat', 'turns'] as const;
export const CADENCES = ['off', 'weekly', 'daily'] as const;
const STANDING = ['Hostile', 'Unfriendly', 'Wary', 'Neutral', 'Friendly', 'Trusted', 'Allied'];
export const standingLabel = (n: number) => STANDING[Math.max(-3, Math.min(3, n)) + 3];
const MAX_FACTIONS = 100;

interface FRow { id: string; world_id: string; name: string; about: string; goal: string; goal_known: number; town: string; tier: number; standing: number; clock_size: number; clock: number; mode: string; status: string; visibility: string; notes: string; created_at: string; updated_at: string }

/** What a faction does on its turn (our own wording). {name} and {town} are filled in. */
const MOVES = {
  setback: ['{name} lose people in a quarrel over who leads.', 'A plan of {name} falls through: someone talked.', '{name} are pushed back by a rival in {town}.'],
  progress: ['{name} quietly gain a foothold.', '{name} buy, bribe or bully their way one step closer.', 'New faces join {name}.'],
  rumour: ['People in {town} say {name} are up to something.', 'Strangers wearing the colours of {name} have been seen around {town}.', 'Someone in {town} claims {name} paid them well for a small favour.'],
  job: ['{name} need hands for a job in {town}, no questions asked.', 'Someone is paying good coin to get in the way of {name}.'],
};
const pick = (xs: string[]) => xs[randomInt(0, xs.length)];
const fill = (s: string, f: FRow) => s.replaceAll('{name}', f.name).replaceAll('{town}', f.town || 'town');

/** A faction's turn, by the dice: d6 + half its tier. */
export function turnRoll(tier: number, face = randomInt(1, 7)): { roll: number; ticks: number; outcome: 'setback' | 'progress' | 'rumour' | 'job' } {
  const roll = face + Math.floor(tier / 2);
  if (roll <= 2) return { roll, ticks: -1, outcome: 'setback' };
  if (roll <= 4) return { roll, ticks: 1, outcome: 'progress' };
  if (roll === 5) return { roll, ticks: 1, outcome: 'rumour' };
  return { roll, ticks: 2, outcome: 'job' };
}

/** Another addon decides a faction's move: return ticks and a line, or null to leave it to the dice. */
export type FactionDriver = (db: DB, worldId: string, f: { id: string; name: string; goal: string; town: string; tier: number; clock: number; clockSize: number }) => { ticks: number; text: string; rumour?: string } | null;
let driver: FactionDriver | null = null;
export function setFactionDriver(fn: FactionDriver | null) { driver = fn; }

const canSee = (v: Viewer, f: FRow) => v.role === 'gm' || f.visibility === 'party';
function factionOut(f: FRow, v: Viewer) {
  const gm = v.role === 'gm';
  return {
    id: f.id, name: f.name, about: f.about, town: f.town, tier: f.tier, standing: f.standing, standingLabel: standingLabel(f.standing),
    status: f.status, visibility: f.visibility, updatedAt: f.updated_at,
    goal: gm || f.goal_known ? f.goal : '', goalKnown: !!f.goal_known,
    // The party sees how far a known goal has got; an unknown goal keeps its clock hidden too.
    clock: gm || f.goal_known ? f.clock : null, clockSize: gm || f.goal_known ? f.clock_size : null,
    ...(gm ? { mode: f.mode, notes: f.notes } : {}),
  };
}

const move = (db: DB, f: FRow, kind: string, text: string, roll: number | null, party: boolean) =>
  run(db, 'INSERT INTO faction_moves (id, world_id, faction_id, kind, roll, text, party, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId('fmv_'), f.world_id, f.id, kind, roll, text.slice(0, 500), party ? 1 : 0, now());

/** Move a clock by n; a full clock reaches the goal. Returns the new row. */
function tick(d: Pick<Deps, 'db' | 'hub'>, f: FRow, n: number, text: string, roll: number | null): FRow {
  const clock = Math.max(0, Math.min(f.clock_size, f.clock + n));
  const done = clock >= f.clock_size && f.status === 'active';
  run(d.db, 'UPDATE factions SET clock = ?, status = ?, updated_at = ? WHERE id = ?', clock, done ? 'done' : f.status, now(), f.id);
  // A move the party can see: the faction is shown, and the goal is known (else the party sees only what reaches them as rumours).
  move(d.db, f, n < 0 ? 'setback' : 'tick', text, roll, f.visibility === 'party' && !!f.goal_known);
  if (done) {
    move(d.db, f, 'done', `${f.name} reached their goal${f.goal ? `: ${f.goal}` : ''}.`, null, f.visibility === 'party' && !!f.goal_known);
    try { storyLink(d, f.world_id, 'addRumour')(d, f.world_id, { text: `Everyone in ${f.town || 'town'} is talking: ${f.name} got what they wanted.`, town: f.town, source: 'the whole town', origin: 'factions' }); } catch { /* no rumours */ }
  }
  return one<FRow>(d.db, 'SELECT * FROM factions WHERE id = ?', f.id)!;
}

/** From another addon (a scene challenge won or lost): move how a faction sees the party by `by` (-3..3). */
export function shiftStanding(d: Pick<Deps, 'db' | 'hub'>, worldId: string, factionId: string, by: number, note: string): boolean {
  const f = one<FRow>(d.db, 'SELECT * FROM factions WHERE id = ? AND world_id = ?', factionId, worldId);
  if (!f) return false;
  const standing = Math.max(-3, Math.min(3, f.standing + Math.round(by)));
  if (standing === f.standing) return true;
  run(d.db, 'UPDATE factions SET standing = ?, updated_at = ? WHERE id = ?', standing, now(), f.id);
  move(d.db, f, 'standing', `${f.name} now see the party as ${standingLabel(standing).toLowerCase()}${note ? `: ${note}` : ''}.`, null, f.visibility === 'party');
  d.hub.emit(worldId, 'factions', {}, everyone);
  return true;
}

/** From another addon (a quest given by someone, a challenge): move how one person sees the party. */
export function shiftPersonStanding(d: Pick<Deps, 'db' | 'hub'>, worldId: string, personId: string, by: number, note: string): boolean {
  if (!one(d.db, 'SELECT 1 FROM people WHERE id = ? AND world_id = ?', personId, worldId)) return false;
  const cur = one<{ standing: number }>(d.db, 'SELECT standing FROM people_standing WHERE world_id = ? AND person_id = ?', worldId, personId)?.standing ?? 0;
  const next = Math.max(-3, Math.min(3, cur + Math.round(by)));
  run(d.db, `INSERT INTO people_standing (world_id, person_id, standing, last_note, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (world_id, person_id) DO UPDATE SET standing = excluded.standing, last_note = excluded.last_note, updated_at = excluded.updated_at`, worldId, personId, next, note.slice(0, 300), now());
  d.hub.emit(worldId, 'factions', {}, everyone);
  return true;
}

/** Hide (or show) how one person feels about the party from the players. The GM always sees it. */
export function setPersonStandingHidden(d: Pick<Deps, 'db' | 'hub'>, worldId: string, personId: string, hidden: boolean): boolean {
  if (!one(d.db, 'SELECT 1 FROM people WHERE id = ? AND world_id = ?', personId, worldId)) return false;
  run(d.db, `INSERT INTO people_standing (world_id, person_id, standing, last_note, hidden, updated_at) VALUES (?, ?, 0, '', ?, ?)
    ON CONFLICT (world_id, person_id) DO UPDATE SET hidden = excluded.hidden, updated_at = excluded.updated_at`, worldId, personId, hidden ? 1 : 0, now());
  d.hub.emit(worldId, 'factions', {}, everyone);
  return true;
}

/** One faction turn for every active faction run by turns. Returns the moves, for the GM. */
export function factionTurn(d: Pick<Deps, 'db' | 'hub'>, worldId: string): { faction: string; roll: number | null; text: string }[] {
  const out: { faction: string; roll: number | null; text: string }[] = [];
  tx(d.db, () => {
    for (const f of all<FRow>(d.db, "SELECT * FROM factions WHERE world_id = ? AND status = 'active' AND mode = 'turns' ORDER BY name", worldId)) {
      const want = driver ? (() => { try { return driver!(d.db, worldId, { id: f.id, name: f.name, goal: f.goal, town: f.town, tier: f.tier, clock: f.clock, clockSize: f.clock_size }); } catch { return null; } })() : null;
      if (want) {
        tick(d, f, Math.max(-3, Math.min(3, Math.round(want.ticks))), want.text, null);
        if (want.rumour) { try { storyLink(d, worldId, 'addRumour')(d, worldId, { text: want.rumour, town: f.town, origin: 'factions' }); } catch { /* no rumours */ } }
        out.push({ faction: f.name, roll: null, text: want.text });
        continue;
      }
      const t = turnRoll(f.tier);
      const text = fill(pick(MOVES[t.outcome === 'setback' ? 'setback' : 'progress']), f);
      tick(d, f, t.ticks, text, t.roll);
      let extra = '';
      if (t.outcome === 'rumour' || t.outcome === 'job') {
        try { storyLink(d, worldId, 'addRumour')(d, worldId, { text: fill(pick(MOVES.rumour), f), town: f.town, source: 'talk in the streets', origin: 'factions' }); extra = ' A rumour goes round.'; } catch { /* no rumours */ }
      }
      if (t.outcome === 'job') {
        try { storyLink(d, worldId, 'createQuest')(d, worldId, { title: fill(pick(MOVES.job), f), placeLabel: f.town, status: 'posted', source: 'factions',
          // A faction the players have not been shown keeps its name off the party's board: the GM shares the job when ready.
          visibility: f.visibility === 'party' ? 'party' : 'gm', gmNotes: `Posted by a move of ${f.name} (goal: ${f.goal || 'not set'}).` }); extra += ' A job goes up on the board.'; } catch { /* no quests */ }
      }
      out.push({ faction: f.name, roll: t.roll, text: text + extra });
    }
  });
  d.hub.emit(worldId, 'factions', {}, everyone);
  return out;
}

/** The world clock: run a turn when a new week (or day) begins. At most four turns catch up at once. */
export function clockTurns(d: Pick<Deps, 'db' | 'hub'>, worldId: string): number {
  const s = one<{ cadence: string; last_day: number | null }>(d.db, 'SELECT cadence, last_day FROM factions_world WHERE world_id = ?', worldId);
  if (!s || s.cadence === 'off') return 0;
  const day = Math.floor(getClock(d.db, worldId).minutes / (24 * 60));
  const every = s.cadence === 'daily' ? 1 : 7;
  if (s.last_day === null) { run(d.db, 'UPDATE factions_world SET last_day = ? WHERE world_id = ?', day, worldId); return 0; }
  const due = Math.min(4, Math.floor((day - s.last_day) / every));
  if (due <= 0) return 0;
  for (let i = 0; i < due; i++) factionTurn(d, worldId);
  run(d.db, 'UPDATE factions_world SET last_day = ? WHERE world_id = ?', s.last_day + due * every, worldId);
  return due;
}

addMoments((db, worldId, from, to) => all<{ text: string }>(db, 'SELECT text FROM faction_moves WHERE world_id = ? AND party = 1 AND at >= ? AND at <= ? ORDER BY at', worldId, from, to).map((x) => x.text));
// The GM's glance: a clock one step from full.
addAlertSource((d, w, slug, _a, isGM) => {
  if (!isGM) return [];
  return all<FRow>(d.db, "SELECT * FROM factions WHERE world_id = ? AND status = 'active' AND clock = clock_size - 1", w)
    .map((f) => ({ id: `faction-near-${f.id}-${f.clock}`, kind: 'request' as const, title: `${f.name} are one step from their goal`, body: f.goal || 'Their clock is nearly full.', path: `/w/${slug}/gm/factions` }));
});

offerStoryLinks('factions', { shiftStanding, shiftPersonStanding });

const feature: Feature = {
  id: 'factions',
  schema,
  migrate(db) {
    const cols = (db.prepare('PRAGMA table_info(people_standing)').all() as { name: string }[]).map((c) => c.name);
    if (cols.length && !cols.includes('hidden')) db.exec('ALTER TABLE people_standing ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
  },
  worldMount: 'factions',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    const W = (res: any) => ctx(res).world.id;
    const V = (res: any) => ctx(res).viewer;
    const changed = (w: string) => d.hub.emit(w, 'factions', {}, everyone);
    const row = (res: any, fid: string) => {
      const f = one<FRow>(db, 'SELECT * FROM factions WHERE id = ? AND world_id = ?', fid, W(res));
      if (!f || !canSee(V(res), f)) throw new HttpError(404, 'No such faction');
      return f;
    };
    const intIn = (v: unknown, f: string, min: number, max: number) => { const n = Math.round(Number(v)); if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${f} must be a whole number from ${min} to ${max}`); return n; };
    const modeOf = (v: unknown) => { const s = String(v); if (!(MODES as readonly string[]).includes(s)) throw new HttpError(400, 'mode must be threat or turns'); return s; };

    r.get('/', requirePlayerOrGM, (_req, res) => {
      const w = W(res);
      const v = V(res);
      if (v.role === 'gm') { try { clockTurns(d, w); } catch { /* no clock */ } }
      const fs = all<FRow>(db, "SELECT * FROM factions WHERE world_id = ? ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, name", w).filter((f) => canSee(v, f));
      // Members from Relations (member_of), only the links this viewer may see.
      let rels: { from_title: string; to_title: string; kind: string }[] = [];
      try { rels = (d.library as any).relations(w, v) ?? []; } catch { /* no library */ }
      const membersOf = (name: string) => [...new Set(rels.filter((x) => x.kind === 'member of' && x.to_title.toLowerCase() === name.toLowerCase()).map((x) => x.from_title))];
      const people = all<{ id: string; name: string; visibility: string; standing: number | null; last_note: string | null; hidden: number | null }>(db,
        `SELECT p.id, p.name, p.visibility, s.standing, s.last_note, s.hidden FROM people p LEFT JOIN people_standing s ON s.world_id = p.world_id AND s.person_id = p.id WHERE p.world_id = ? ORDER BY p.name LIMIT 500`, w)
        .filter((p) => v.role === 'gm' || (p.visibility === 'party' && !p.hidden))
        .map((p) => ({ id: p.id, name: p.name, standing: p.standing ?? 0, standingLabel: standingLabel(p.standing ?? 0), ...(v.role === 'gm' ? { note: p.last_note ?? '', hidden: !!p.hidden } : {}) }));
      res.json({ cadence: one<{ cadence: string }>(db, 'SELECT cadence FROM factions_world WHERE world_id = ?', w)?.cadence ?? 'off', factions: fs.map((f) => ({ ...factionOut(f, v), members: membersOf(f.name) })), people });
    });

    r.post('/f', requireGM, (req, res) => {
      const w = W(res);
      const b = req.body ?? {};
      const name = str(b.name, 'name', { max: 80 }).trim();
      if (!name) throw new HttpError(400, 'name is required');
      if (one(db, 'SELECT 1 FROM factions WHERE world_id = ? AND name = ? COLLATE NOCASE', w, name)) throw new HttpError(409, `There is already a faction called ${name}`);
      if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM factions WHERE world_id = ?', w)!.n >= MAX_FACTIONS) throw new HttpError(409, `A world holds at most ${MAX_FACTIONS} factions`);
      const fid = newId('fac_');
      run(db, 'INSERT INTO factions (id, world_id, name, about, goal, goal_known, town, tier, standing, clock_size, clock, mode, visibility, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)',
        fid, w, name, str(b.about, 'about', { max: 1000, optional: true }), str(b.goal, 'goal', { max: 300, optional: true }), b.goalKnown ? 1 : 0, str(b.town, 'town', { max: 120, optional: true }),
        b.tier === undefined ? 2 : intIn(b.tier, 'tier', 1, 5), b.standing === undefined ? 0 : intIn(b.standing, 'standing', -3, 3), b.clockSize === undefined ? 6 : intIn(b.clockSize, 'clockSize', 2, 12),
        b.mode === undefined ? 'threat' : modeOf(b.mode), b.visibility === 'party' ? 'party' : 'gm', str(b.notes, 'notes', { max: 4000, optional: true }), now(), now());
      changed(w);
      res.status(201).json(factionOut(row(res, fid), V(res)));
    });

    r.patch('/f/:id', requireGM, (req, res) => {
      const w = W(res);
      const f = row(res, String(req.params.id));
      const b = req.body ?? {};
      const name = b.name === undefined ? f.name : str(b.name, 'name', { max: 80 }).trim() || f.name;
      if (one(db, 'SELECT 1 FROM factions WHERE world_id = ? AND name = ? COLLATE NOCASE AND id != ?', w, name, f.id)) throw new HttpError(409, `There is already a faction called ${name}`);
      const size = b.clockSize === undefined ? f.clock_size : intIn(b.clockSize, 'clockSize', 2, 12);
      const status = b.status === undefined ? f.status : ['active', 'done', 'broken'].includes(String(b.status)) ? String(b.status) : (() => { throw new HttpError(400, 'status must be active, done or broken'); })();
      run(db, 'UPDATE factions SET name = ?, about = ?, goal = ?, goal_known = ?, town = ?, tier = ?, clock_size = ?, clock = ?, mode = ?, status = ?, visibility = ?, notes = ?, updated_at = ? WHERE id = ?',
        name, b.about === undefined ? f.about : str(b.about, 'about', { max: 1000, optional: true }), b.goal === undefined ? f.goal : str(b.goal, 'goal', { max: 300, optional: true }),
        b.goalKnown === undefined ? f.goal_known : b.goalKnown ? 1 : 0, b.town === undefined ? f.town : str(b.town, 'town', { max: 120, optional: true }),
        b.tier === undefined ? f.tier : intIn(b.tier, 'tier', 1, 5), size, Math.min(size, f.clock), b.mode === undefined ? f.mode : modeOf(b.mode), status,
        b.visibility === undefined ? f.visibility : b.visibility === 'party' ? 'party' : 'gm', b.notes === undefined ? f.notes : str(b.notes, 'notes', { max: 4000, optional: true }), now(), f.id);
      if (b.goalKnown && !f.goal_known && f.visibility === 'party') move(db, f, 'reveal', `The party learns what ${name} are after: ${b.goal ?? f.goal}`, null, true);
      changed(w);
      res.json(factionOut(row(res, f.id), V(res)));
    });

    r.delete('/f/:id', requireGM, (req, res) => {
      const f = row(res, String(req.params.id));
      run(db, 'DELETE FROM factions WHERE id = ?', f.id);
      changed(W(res));
      res.json({ ok: true });
    });

    r.post('/f/:id/tick', requireGM, (req, res) => {
      const f = row(res, String(req.params.id));
      const by = intIn(req.body?.by ?? 1, 'by', -3, 3);
      if (!by) throw new HttpError(400, 'by cannot be 0');
      const note = str(req.body?.note, 'note', { max: 300, optional: true });
      const next = tick(d, f, by, note || (by > 0 ? `${f.name} move closer to their goal.` : `${f.name} are set back.`), null);
      changed(W(res));
      res.json(factionOut(next, V(res)));
    });

    r.post('/f/:id/standing', requireGM, (req, res) => {
      const f = row(res, String(req.params.id));
      const by = intIn(req.body?.by ?? 1, 'by', -3, 3);
      const standing = Math.max(-3, Math.min(3, f.standing + by));
      run(db, 'UPDATE factions SET standing = ?, updated_at = ? WHERE id = ?', standing, now(), f.id);
      const note = str(req.body?.note, 'note', { max: 300, optional: true });
      if (standing !== f.standing) move(db, f, 'standing', `${f.name} now see the party as ${standingLabel(standing).toLowerCase()}${note ? `: ${note}` : ''}.`, null, f.visibility === 'party');
      changed(W(res));
      res.json(factionOut(row(res, f.id), V(res)));
    });

    r.post('/people/:pid/standing', requireGM, (req, res) => {
      const by = intIn(req.body?.by ?? 1, 'by', -3, 3);
      const note = str(req.body?.note, 'note', { max: 300, optional: true });
      const pid = String(req.params.pid);
      const hidden = req.body?.hidden;
      if (hidden !== undefined && typeof hidden !== 'boolean') throw new HttpError(400, 'hidden must be true or false');
      if (typeof hidden === 'boolean' && !setPersonStandingHidden(d, W(res), pid, hidden)) throw new HttpError(404, 'No such person');
      if (by !== 0 && !shiftPersonStanding(d, W(res), pid, by, note)) throw new HttpError(404, 'No such person');
      if (by === 0 && hidden === undefined && !one(db, 'SELECT 1 FROM people WHERE id = ? AND world_id = ?', pid, W(res))) throw new HttpError(404, 'No such person');
      res.json({ ok: true });
    });

    r.get('/f/:id/moves', requirePlayerOrGM, (req, res) => {
      const f = row(res, String(req.params.id));
      const gm = V(res).role === 'gm';
      res.json(all<any>(db, `SELECT kind, roll, text, party, at FROM faction_moves WHERE faction_id = ? ${gm ? '' : 'AND party = 1'} ORDER BY at DESC, rowid DESC LIMIT 40`, f.id)
        .map((m) => ({ kind: m.kind, text: m.text, at: m.at, ...(gm ? { roll: m.roll, party: !!m.party } : {}) })));
    });

    r.post('/turn', requireGM, (_req, res) => res.json({ moves: factionTurn(d, W(res)) }));

    r.put('/settings', requireGM, (req, res) => {
      const w = W(res);
      const cadence = String(req.body?.cadence ?? '');
      if (!(CADENCES as readonly string[]).includes(cadence)) throw new HttpError(400, 'cadence must be off, weekly or daily');
      let day: number | null = null;
      try { day = Math.floor(getClock(db, w).minutes / (24 * 60)); } catch { /* no clock */ }
      run(db, 'INSERT INTO factions_world (world_id, cadence, last_day) VALUES (?, ?, ?) ON CONFLICT (world_id) DO UPDATE SET cadence = excluded.cadence, last_day = excluded.last_day', w, cadence, day);
      d.hub.emit(w, 'factions', {}, gmAnd());
      res.json({ cadence });
    });

    return r;
  },
  start: (d: Deps) => {
    const off = d.hub.tap((w: string, type: string) => {
      if (type !== 'clock') return;
      queueMicrotask(() => { try { if (clockTurns(d, w)) d.hub.emit(w, 'factions', {}, everyone); } catch (e: any) { console.error('factions: turn failed', e?.message ?? e); } });
    });
    return typeof off === 'function' ? off : () => {};
  },
  mcpTools: [
    { name: 'set_person_standing', write: true, gmOnly: true, description: 'GM: move how one person (an NPC from People, by id) sees the party: by -3 to 3 on the hostile (-3) to allied (+3) scale, with a short note of why. hidden: true keeps this person\'s standing from the players (false shows it again); by 0 only changes hidden.', props: { personId: { type: 'string' }, by: { type: 'integer' }, note: { type: 'string' }, hidden: { type: 'boolean' } }, required: ['personId', 'by'], call: (a) => ({ method: 'POST', path: `/factions/people/${encodeURIComponent(a.personId)}/standing`, body: { by: a.by, note: a.note, ...(typeof a.hidden === 'boolean' ? { hidden: a.hidden } : {}) } }) },
    { name: 'list_factions', description: 'The world\'s factions: who they are, their home town, tier (1 to 5), the party\'s standing with them (-3 hostile to +3 allied) and, for the GM (or a goal the party knows), their goal and progress clock. Players see only factions the GM showed them.', props: {}, call: () => ({ method: 'GET', path: '/factions' }) },
    { name: 'faction_turn', write: true, gmOnly: true, description: 'GM: run a faction turn now: every faction run by turns rolls and moves (setbacks, progress, rumours in its town, jobs on the board).', props: {}, call: () => ({ method: 'POST', path: '/factions/turn' }) },
    { name: 'tick_faction', write: true, gmOnly: true, description: 'GM: move a faction\'s clock by id (by -3 to 3, with a note of what they did). A full clock means they reached their goal.', props: { factionId: { type: 'string' }, by: { type: 'integer' }, note: { type: 'string' } }, required: ['factionId'], call: (a) => ({ method: 'POST', path: `/factions/f/${encodeURIComponent(a.factionId)}/tick`, body: { by: a.by ?? 1, note: a.note } }) },
  ],
};

export default feature;
