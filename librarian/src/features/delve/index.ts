// Delve: the dungeon-crawl procedure. Time goes in turns of 10 minutes on the world clock; every few turns the GM's
// encounter die is rolled (1: something comes, rolled on the run's encounter table; 2: a sign of what lives here,
// rolled on its sign table). Torches and lanterns burn down by the turn and go out (the lights can follow). Rooms are
// unexplored, explored or cleared, and a cleared room may be restocked when the party comes back days later. Traps
// are written once and sprung from the run (and can join initiative). The weather outside is noted at the entrance.
//
//   GET    /api/worlds/:world/delve                         runs (players: running ones, party lines only)
//   POST   /api/worlds/:world/delve/d                       { name, place?, checkEvery?, turnMinutes?, encounterTable?, signTable?, restockDays? } (GM)
//   GET    /api/worlds/:world/delve/d/:id                   one run with rooms, traps, lights and log
//   PATCH  /api/worlds/:world/delve/d/:id                   settings, depth (GM)
//   POST   /api/worlds/:world/delve/d/:id/turn              { action?: explore|search|rest|other, note? } (GM)
//   POST   /api/worlds/:world/delve/d/:id/end               (GM)
//   POST   /api/worlds/:world/delve/d/:id/lights            { label, kind: torch|lantern|candle|spell|everburning } (GM or player)
//   PATCH  /api/worlds/:world/delve/d/:id/lights/:lid       { lit?, turnsLeft? } (GM or the light's owner)
//   POST   /api/worlds/:world/delve/d/:id/rooms             { name, notes? } (GM)
//   PATCH  /api/worlds/:world/delve/d/:id/rooms/:rid        { state?, name?, notes? } (GM)
//   POST   /api/worlds/:world/delve/d/:id/rooms/:rid/enter  the party goes in: a cleared room may be restocked (GM)
//   POST   /api/worlds/:world/delve/d/:id/traps             { name, trigger?, check?, effect?, initiative?, roomId? } (GM)
//   PATCH  /api/worlds/:world/delve/d/:id/traps/:tid        { found?, ... } (GM)
//   POST   /api/worlds/:world/delve/d/:id/traps/:tid/spring (GM)
//
// Live event `delve` on every change.
import { Router } from 'express';
import { randomInt } from 'node:crypto';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone } from '../../core/events.ts';
import { HttpError, id as newId, now, parseJson, str } from '../../core/util.ts';
import type { Viewer } from '../../core/policy.ts';
import { ctx } from '../../routes/_shared.ts';
import { advance, getClock } from '../clock/api.ts';
import { ensureTable, rollTableByName } from '../tables/index.ts';
import { addLightHook, lightCue } from '../lights/hooks.ts';
import { weatherNow } from '../weather/index.ts';

const schema = `
CREATE TABLE IF NOT EXISTS delve_runs (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  place TEXT NOT NULL DEFAULT '',
  depth INTEGER NOT NULL DEFAULT 1,
  turns INTEGER NOT NULL DEFAULT 0,
  turn_minutes INTEGER NOT NULL DEFAULT 10,
  check_every INTEGER NOT NULL DEFAULT 2,
  encounter_table TEXT NOT NULL DEFAULT 'Delve encounters',
  sign_table TEXT NOT NULL DEFAULT 'Dungeon dressing',
  restock_days INTEGER NOT NULL DEFAULT 7,
  status TEXT NOT NULL DEFAULT 'running',
  lights TEXT NOT NULL DEFAULT '[]',
  log TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE TABLE IF NOT EXISTS delve_rooms (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES delve_runs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'unexplored',
  cleared_min INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  ord INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS delve_traps (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES delve_runs(id) ON DELETE CASCADE,
  room_id TEXT,
  name TEXT NOT NULL,
  trigger_text TEXT NOT NULL DEFAULT '',
  check_text TEXT NOT NULL DEFAULT '',
  effect TEXT NOT NULL DEFAULT '',
  initiative INTEGER,
  found INTEGER NOT NULL DEFAULT 0,
  sprung INTEGER NOT NULL DEFAULT 0
);
`;

/** How many turns (10 minutes each) a light lasts; 0 never burns out. */
export const LIGHTS: Record<string, { label: string; turns: number }> = {
  torch: { label: 'Torch', turns: 6 }, lantern: { label: 'Lantern (a flask of oil)', turns: 36 }, candle: { label: 'Candle', turns: 6 },
  spell: { label: 'Light spell', turns: 6 }, everburning: { label: 'Everburning light', turns: 0 },
};
export const ACTIONS = ['explore', 'search', 'rest', 'other'] as const;
const ACTION_TURNS: Record<(typeof ACTIONS)[number], number> = { explore: 1, search: 1, rest: 6, other: 1 };
const ACTION_WORD: Record<(typeof ACTIONS)[number], string> = { explore: 'The party moves on', search: 'The party searches', rest: 'The party rests (an hour)', other: 'Time passes' };
const ROOM_STATES = ['unexplored', 'explored', 'cleared', 'restocked'] as const;
const MAX_LOG = 300;

/** Our own starting encounter table; the GM swaps it for one that fits the place (or points the run at another). */
const STARTER_ENCOUNTERS = [
  [1, 1, 'A wandering patrol of `1d4+1` of whatever rules this level'], [2, 2, 'Scavengers drawn by noise: `2d4` giant rats'],
  [3, 3, 'Something hunting alone, and it is hungry'], [4, 4, 'Another delving party, wary and well armed'],
  [5, 5, 'A lost, frightened creature that knows a way out'], [6, 6, 'The thing the place is famous for, passing by'],
] as const;

interface DRow { id: string; world_id: string; name: string; place: string; depth: number; turns: number; turn_minutes: number; check_every: number; encounter_table: string; sign_table: string; restock_days: number; status: string; lights: string; log: string; created_at: string; ended_at: string | null }
interface Light { id: string; label: string; kind: string; owner: string | null; turnsLeft: number; lit: boolean }
interface Line { turn: number; kind: string; text: string; party: boolean; at: string }

addLightHook({ key: 'delve-encounter', label: 'Something comes (an encounter in a delve)', from: 'Delve', color: '#ff2200' });
addLightHook({ key: 'delve-light-low', label: 'A torch or lantern is about to go out', from: 'Delve', color: '#aa5500' });
addLightHook({ key: 'delve-light-out', label: 'A torch or lantern goes out', from: 'Delve', color: '#110800' });

/** The encounter die each check: 1 an encounter, 2 a sign, else nothing. */
export const checkFace = (face: number): 'encounter' | 'sign' | null => (face === 1 ? 'encounter' : face === 2 ? 'sign' : null);

/** Burn lit lights by n turns; returns the lights that went low (one turn left) or out. */
export function burn(lights: Light[], n: number): { low: Light[]; out: Light[] } {
  const low: Light[] = [], out: Light[] = [];
  for (const l of lights) {
    if (!l.lit || LIGHTS[l.kind]?.turns === 0) continue;
    const was = l.turnsLeft;
    l.turnsLeft = Math.max(0, l.turnsLeft - n);
    if (l.turnsLeft === 0) { l.lit = false; out.push(l); }
    else if (l.turnsLeft === 1 && was > 1) low.push(l);
  }
  return { low, out };
}

const canSee = (v: Viewer, r: DRow) => v.role === 'gm' || r.status === 'running';

const feature: Feature = {
  id: 'delve',
  schema,
  worldMount: 'delve',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    const W = (res: any) => ctx(res).world.id;
    const V = (res: any) => ctx(res).viewer;
    const changed = (w: string) => d.hub.emit(w, 'delve', {}, everyone);
    const row = (res: any, did: string) => {
      const x = one<DRow>(db, 'SELECT * FROM delve_runs WHERE id = ? AND world_id = ?', did, W(res));
      if (!x || !canSee(V(res), x)) throw new HttpError(404, 'No such delve');
      return x;
    };
    const lightsOf = (x: DRow) => parseJson<Light[]>(x.lights, []);
    const logOf = (x: DRow) => parseJson<Line[]>(x.log, []);
    const save = (x: DRow, p: { lights?: Light[]; log?: Line[]; turns?: number }) =>
      run(db, 'UPDATE delve_runs SET lights = ?, log = ?, turns = ? WHERE id = ?', JSON.stringify(p.lights ?? lightsOf(x)), JSON.stringify((p.log ?? logOf(x)).slice(-MAX_LOG)), p.turns ?? x.turns, x.id);
    const line = (turn: number, kind: string, text: string, party: boolean): Line => ({ turn, kind, text: text.slice(0, 400), party, at: now() });
    const intIn = (v: unknown, f: string, min: number, max: number, dflt: number) => { if (v === undefined) return dflt; const n = Math.round(Number(v)); if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${f} must be a whole number from ${min} to ${max}`); return n; };
    const clockMin = (w: string) => { try { return getClock(db, w).minutes; } catch { return 0; } };

    function out(x: DRow, v: Viewer) {
      const gm = v.role === 'gm';
      const rooms = all<any>(db, 'SELECT * FROM delve_rooms WHERE run_id = ? ORDER BY ord, name', x.id).filter((rm) => gm || rm.state !== 'unexplored');
      const traps = all<any>(db, 'SELECT * FROM delve_traps WHERE run_id = ? ORDER BY name', x.id).filter((t) => gm || t.found || t.sprung);
      return {
        id: x.id, name: x.name, place: x.place, depth: x.depth, turns: x.turns, minutes: x.turns * x.turn_minutes, status: x.status,
        nextCheckIn: x.check_every > 0 ? x.check_every - (x.turns % x.check_every) : null,
        lights: lightsOf(x),
        rooms: rooms.map((rm) => ({ id: rm.id, name: rm.name, state: gm ? rm.state : rm.state === 'restocked' ? 'cleared' : rm.state, ...(gm ? { notes: rm.notes } : {}) })),
        traps: traps.map((t) => ({ id: t.id, name: t.name, roomId: t.room_id, found: !!t.found, sprung: !!t.sprung, ...(gm ? { trigger: t.trigger_text, check: t.check_text, effect: t.effect, initiative: t.initiative } : { effect: t.sprung ? t.effect : '' }) })),
        log: logOf(x).filter((l) => gm || l.party).slice(-60),
        ...(gm ? { turnMinutes: x.turn_minutes, checkEvery: x.check_every, encounterTable: x.encounter_table, signTable: x.sign_table, restockDays: x.restock_days } : {}),
      };
    }

    r.get('/', requirePlayerOrGM, (_req, res) => {
      const v = V(res);
      const runs = all<DRow>(db, "SELECT * FROM delve_runs WHERE world_id = ? ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, created_at DESC LIMIT 50", W(res)).filter((x) => canSee(v, x));
      res.json({ lightKinds: LIGHTS, runs: runs.map((x) => out(x, v)) });
    });

    r.post('/d', requireGM, (req, res) => {
      const w = W(res);
      const b = req.body ?? {};
      const name = str(b.name, 'name', { max: 80 }).trim();
      if (!name) throw new HttpError(400, 'name is required');
      ensureTable(db, w, { name: 'Delve encounters', die: 'd6', rows: STARTER_ENCOUNTERS.map(([min, max, text]) => ({ min, max, text, weight: 1 })), tags: ['delve'], source: 'Delve starter' });
      const did = newId('dlv_');
      let outside = '';
      try { const s = weatherNow(db, w); if (s) outside = `Outside: ${s.label.toLowerCase()}.`; } catch { /* no weather */ }
      const first = line(0, 'start', `The party enters ${name}${b.place ? ` (${String(b.place).slice(0, 120)})` : ''}. ${outside}`.trim(), true);
      run(db, 'INSERT INTO delve_runs (id, world_id, name, place, turn_minutes, check_every, encounter_table, sign_table, restock_days, log, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        did, w, name, str(b.place, 'place', { max: 120, optional: true }), intIn(b.turnMinutes, 'turnMinutes', 1, 60, 10), intIn(b.checkEvery, 'checkEvery', 0, 12, 2),
        str(b.encounterTable, 'encounterTable', { max: 80, optional: true }) || 'Delve encounters', str(b.signTable, 'signTable', { max: 80, optional: true }) || 'Dungeon dressing',
        intIn(b.restockDays, 'restockDays', 0, 365, 7), JSON.stringify([first]), now());
      changed(w);
      res.status(201).json(out(row(res, did), V(res)));
    });

    r.get('/d/:id', requirePlayerOrGM, (req, res) => res.json(out(row(res, String(req.params.id)), V(res))));

    r.patch('/d/:id', requireGM, (req, res) => {
      const x = row(res, String(req.params.id));
      const b = req.body ?? {};
      run(db, 'UPDATE delve_runs SET name = ?, place = ?, depth = ?, turn_minutes = ?, check_every = ?, encounter_table = ?, sign_table = ?, restock_days = ? WHERE id = ?',
        b.name === undefined ? x.name : str(b.name, 'name', { max: 80 }).trim() || x.name, b.place === undefined ? x.place : str(b.place, 'place', { max: 120, optional: true }),
        intIn(b.depth, 'depth', 1, 99, x.depth), intIn(b.turnMinutes, 'turnMinutes', 1, 60, x.turn_minutes), intIn(b.checkEvery, 'checkEvery', 0, 12, x.check_every),
        b.encounterTable === undefined ? x.encounter_table : str(b.encounterTable, 'encounterTable', { max: 80 }), b.signTable === undefined ? x.sign_table : str(b.signTable, 'signTable', { max: 80 }),
        intIn(b.restockDays, 'restockDays', 0, 365, x.restock_days), x.id);
      if (b.depth !== undefined && Number(b.depth) !== x.depth) save(row(res, x.id), { log: [...logOf(x), line(x.turns, 'depth', `Down to level ${b.depth}.`, true)] });
      changed(W(res));
      res.json(out(row(res, x.id), V(res)));
    });

    r.post('/d/:id/turn', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      if (x.status !== 'running') throw new HttpError(409, 'This delve is over');
      const action = (ACTIONS as readonly string[]).includes(String(req.body?.action)) ? (req.body.action as (typeof ACTIONS)[number]) : 'explore';
      const n = ACTION_TURNS[action];
      const note = str(req.body?.note, 'note', { max: 300, optional: true });
      const lights = lightsOf(x);
      const log = logOf(x);
      const rolls: { turn: number; face: number; result: string; text: string }[] = [];
      let cue: 'delve-encounter' | 'delve-light-out' | 'delve-light-low' | null = null;
      try { advance(db, d.hub, w, n * x.turn_minutes, `Delve: ${x.name}`, V(res).accountId); } catch (e: any) { console.error('delve: the clock did not move', e?.message ?? e); }
      tx(db, () => {
        log.push(line(x.turns + n, 'turn', `${ACTION_WORD[action]}${note ? `: ${note}` : ''}.`, true));
        for (let t = x.turns + 1; t <= x.turns + n; t++) {
          if (x.check_every <= 0 || t % x.check_every !== 0) continue;
          const face = randomInt(1, 7);
          const kind = checkFace(face);
          if (!kind) { rolls.push({ turn: t, face, result: 'nothing', text: '' }); continue; }
          let text = '';
          try { text = rollTableByName(db, w, kind === 'encounter' ? x.encounter_table : x.sign_table)?.text ?? ''; } catch { /* no table */ }
          if (!text) text = kind === 'encounter' ? 'Something comes (no encounter table found)' : 'A sign of what lives here';
          rolls.push({ turn: t, face, result: kind, text });
          log.push(line(t, kind, `${kind === 'encounter' ? 'Encounter' : 'Sign'} (rolled ${face}): ${text}`, false));
          if (kind === 'encounter') { log.push(line(t, 'party', 'You hear something coming.', true)); cue = 'delve-encounter'; }
        }
        const burnt = burn(lights, n);
        for (const l of burnt.out) { log.push(line(x.turns + n, 'light', `${l.label} goes out.`, true)); cue ??= 'delve-light-out'; }
        for (const l of burnt.low) { log.push(line(x.turns + n, 'light', `${l.label} is guttering: one turn left.`, true)); cue ??= 'delve-light-low'; }
        save(x, { lights, log, turns: x.turns + n });
      });
      if (cue) lightCue(d, w, cue);
      changed(w);
      res.json({ rolls, run: out(row(res, x.id), V(res)) });
    });

    r.post('/d/:id/end', requireGM, (req, res) => {
      const x = row(res, String(req.params.id));
      run(db, "UPDATE delve_runs SET status = 'ended', ended_at = ? WHERE id = ?", now(), x.id);
      save(row(res, x.id), { log: [...logOf(x), line(x.turns, 'end', `The party leaves ${x.name} after ${x.turns} turns.`, true)] });
      changed(W(res));
      res.json(out(row(res, x.id), V(res)));
    });

    r.post('/d/:id/lights', requirePlayerOrGM, (req, res) => {
      const v = V(res);
      const x = row(res, String(req.params.id));
      const kind = String(req.body?.kind ?? 'torch');
      if (!LIGHTS[kind]) throw new HttpError(400, `kind must be one of ${Object.keys(LIGHTS).join(', ')}`);
      const lights = lightsOf(x);
      if (lights.length >= 30) throw new HttpError(409, 'At most 30 lights');
      const label = str(req.body?.label, 'label', { max: 60, optional: true }) || LIGHTS[kind].label;
      lights.push({ id: newId('dlt_'), label, kind, owner: v.role === 'gm' ? null : v.accountId, turnsLeft: LIGHTS[kind].turns, lit: true });
      save(x, { lights, log: [...logOf(x), line(x.turns, 'light', `${label} is lit.`, true)] });
      changed(W(res));
      res.json(out(row(res, x.id), v));
    });

    r.patch('/d/:id/lights/:lid', requirePlayerOrGM, (req, res) => {
      const v = V(res);
      const x = row(res, String(req.params.id));
      const lights = lightsOf(x);
      const l = lights.find((y) => y.id === String(req.params.lid));
      if (!l) throw new HttpError(404, 'No such light');
      if (v.role !== 'gm' && l.owner !== v.accountId) throw new HttpError(403, 'Only the GM or its owner changes this light');
      if (req.body?.turnsLeft !== undefined) { if (v.role !== 'gm') throw new HttpError(403, 'Only the GM sets how long a light lasts'); l.turnsLeft = intIn(req.body.turnsLeft, 'turnsLeft', 0, 999, l.turnsLeft); }
      if (req.body?.lit !== undefined) { if (req.body.lit && l.turnsLeft <= 0 && LIGHTS[l.kind]?.turns !== 0) throw new HttpError(409, 'It has burnt out'); l.lit = !!req.body.lit; }
      save(x, { lights });
      changed(W(res));
      res.json(out(row(res, x.id), v));
    });

    r.post('/d/:id/rooms', requireGM, (req, res) => {
      const x = row(res, String(req.params.id));
      const name = str(req.body?.name, 'name', { max: 80 }).trim();
      if (!name) throw new HttpError(400, 'name is required');
      const ord = one<{ n: number }>(db, 'SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM delve_rooms WHERE run_id = ?', x.id)!.n;
      run(db, 'INSERT INTO delve_rooms (id, world_id, run_id, name, notes, ord) VALUES (?, ?, ?, ?, ?, ?)', newId('drm_'), W(res), x.id, name, str(req.body?.notes, 'notes', { max: 1000, optional: true }), ord);
      changed(W(res));
      res.status(201).json(out(row(res, x.id), V(res)));
    });

    r.patch('/d/:id/rooms/:rid', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      const rm = one<any>(db, 'SELECT * FROM delve_rooms WHERE id = ? AND run_id = ?', String(req.params.rid), x.id);
      if (!rm) throw new HttpError(404, 'No such room');
      const state = req.body?.state === undefined ? rm.state : String(req.body.state);
      if (!(ROOM_STATES as readonly string[]).includes(state)) throw new HttpError(400, `state must be one of ${ROOM_STATES.join(', ')}`);
      run(db, 'UPDATE delve_rooms SET name = ?, notes = ?, state = ?, cleared_min = ? WHERE id = ?',
        req.body?.name === undefined ? rm.name : str(req.body.name, 'name', { max: 80 }).trim() || rm.name, req.body?.notes === undefined ? rm.notes : str(req.body.notes, 'notes', { max: 1000, optional: true }),
        state, state === 'cleared' && rm.state !== 'cleared' ? clockMin(w) : rm.cleared_min, rm.id);
      if (state !== rm.state && state !== 'unexplored') save(x, { log: [...logOf(x), line(x.turns, 'room', `${rm.name}: ${state}.`, state !== 'restocked')] });
      changed(w);
      res.json(out(row(res, x.id), V(res)));
    });

    r.post('/d/:id/rooms/:rid/enter', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      const rm = one<any>(db, 'SELECT * FROM delve_rooms WHERE id = ? AND run_id = ?', String(req.params.rid), x.id);
      if (!rm) throw new HttpError(404, 'No such room');
      const log = logOf(x);
      let restocked: string | null = null;
      if (rm.state === 'unexplored') run(db, "UPDATE delve_rooms SET state = 'explored' WHERE id = ?", rm.id);
      // A room cleared long enough ago may have new tenants: 1 or 2 on a d6.
      if (rm.state === 'cleared' && rm.cleared_min !== null && x.restock_days > 0 && clockMin(w) - rm.cleared_min >= x.restock_days * 24 * 60) {
        const face = randomInt(1, 7);
        if (face <= 2) {
          try { restocked = rollTableByName(db, w, x.encounter_table)?.text ?? 'Something has moved in'; } catch { restocked = 'Something has moved in'; }
          run(db, "UPDATE delve_rooms SET state = 'restocked' WHERE id = ?", rm.id);
          log.push(line(x.turns, 'restock', `${rm.name} was restocked (rolled ${face}): ${restocked}`, false));
        } else {
          run(db, 'UPDATE delve_rooms SET cleared_min = ? WHERE id = ?', clockMin(w), rm.id);
          log.push(line(x.turns, 'restock', `${rm.name} is still empty (rolled ${face}).`, false));
        }
      }
      log.push(line(x.turns, 'room', `The party enters ${rm.name}.`, true));
      save(x, { log });
      changed(w);
      res.json({ restocked, run: out(row(res, x.id), V(res)) });
    });

    r.post('/d/:id/traps', requireGM, (req, res) => {
      const x = row(res, String(req.params.id));
      const b = req.body ?? {};
      const name = str(b.name, 'name', { max: 80 }).trim();
      if (!name) throw new HttpError(400, 'name is required');
      if (b.roomId && !one(db, 'SELECT 1 FROM delve_rooms WHERE id = ? AND run_id = ?', String(b.roomId), x.id)) throw new HttpError(400, 'roomId must be one of this delve\'s rooms');
      run(db, 'INSERT INTO delve_traps (id, world_id, run_id, room_id, name, trigger_text, check_text, effect, initiative) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        newId('dtp_'), W(res), x.id, b.roomId || null, name, str(b.trigger, 'trigger', { max: 300, optional: true }), str(b.check, 'check', { max: 120, optional: true }), str(b.effect, 'effect', { max: 500, optional: true }),
        b.initiative === undefined || b.initiative === null || b.initiative === '' ? null : intIn(b.initiative, 'initiative', -10, 40, 10));
      changed(W(res));
      res.status(201).json(out(row(res, x.id), V(res)));
    });

    r.patch('/d/:id/traps/:tid', requireGM, (req, res) => {
      const x = row(res, String(req.params.id));
      const t = one<any>(db, 'SELECT * FROM delve_traps WHERE id = ? AND run_id = ?', String(req.params.tid), x.id);
      if (!t) throw new HttpError(404, 'No such trap');
      const b = req.body ?? {};
      run(db, 'UPDATE delve_traps SET name = ?, trigger_text = ?, check_text = ?, effect = ?, found = ? WHERE id = ?',
        b.name === undefined ? t.name : str(b.name, 'name', { max: 80 }), b.trigger === undefined ? t.trigger_text : str(b.trigger, 'trigger', { max: 300, optional: true }),
        b.check === undefined ? t.check_text : str(b.check, 'check', { max: 120, optional: true }), b.effect === undefined ? t.effect : str(b.effect, 'effect', { max: 500, optional: true }),
        b.found === undefined ? t.found : b.found ? 1 : 0, t.id);
      if (b.found && !t.found) save(x, { log: [...logOf(x), line(x.turns, 'trap', `Found: ${t.name}.`, true)] });
      changed(W(res));
      res.json(out(row(res, x.id), V(res)));
    });

    r.post('/d/:id/traps/:tid/spring', requireGM, (req, res) => {
      const x = row(res, String(req.params.id));
      const t = one<any>(db, 'SELECT * FROM delve_traps WHERE id = ? AND run_id = ?', String(req.params.tid), x.id);
      if (!t) throw new HttpError(404, 'No such trap');
      run(db, 'UPDATE delve_traps SET sprung = 1 WHERE id = ?', t.id);
      save(x, { log: [...logOf(x), line(x.turns, 'trap', `${t.name} springs!${t.check_text ? ` ${t.check_text}.` : ''}${t.effect ? ` ${t.effect}` : ''}`, true)] });
      lightCue(d, W(res), 'delve-encounter');
      changed(W(res));
      res.json({ initiative: t.initiative, run: out(row(res, x.id), V(res)) });
    });

    return r;
  },
  mcpTools: [
    { name: 'delve_status', description: 'Dungeon delves: turns taken, when the next encounter check is, lights and how many turns they have left, rooms (explored, cleared), found traps and the recent log. The GM also sees encounter rolls and unexplored rooms.', props: {}, call: () => ({ method: 'GET', path: '/delve' }) },
    { name: 'delve_turn', write: true, gmOnly: true, description: 'GM: take a delve turn (by delve id): explore, search or other is one 10-minute turn, rest is six. Moves the world clock, burns lights and rolls the encounter die when a check is due.', props: { delveId: { type: 'string' }, action: { type: 'string', enum: [...ACTIONS] }, note: { type: 'string' } }, required: ['delveId'], call: (a) => ({ method: 'POST', path: `/delve/d/${encodeURIComponent(a.delveId)}/turn`, body: { action: a.action, note: a.note } }) },
  ],
};

export default feature;
