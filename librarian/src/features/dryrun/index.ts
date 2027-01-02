// Encounter dry run (sim.ts): the GM checks a fight before the session. POST /dryrun takes a party and foes, or reads
// them from the combat tracker, and answers with the XP difficulty and the odds from quick simulated fights. Turned
// on per world by the GM-only house rule mods/encounter-dry-run; Minerva gets the encounter_dry_run tool with it.
// The battle simulator (arena.ts, run.ts, roster.ts) plays whole fights on a grid: /dryrun/arena/* and the
// battle_simulator tool. Nothing it makes is saved: the page keeps the setup, and the GM can save it as a file.
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM } from '../../core/auth.ts';
import { all, one, type DB } from '../../core/db.ts';
import { HttpError } from '../../core/util.ts';
import { getMod } from '../mods/store.ts';
import { readBoard } from '../../core/grid.ts';
import { ctx, settings } from '../../routes/_shared.ts';
import { searchTerms } from '../modules/search.ts';
import type { Feature } from '../types.ts';
import { fight, type Battle, type Odds, type Unit } from './arena.ts';
import { creatureFrom, creatureNamed, heroFrom, playersOf, type Made } from './roster.ts';
import { cleanBattle, kindOf, KNOB_LABEL, knobNow, KNOBS, MAX_UNITS, runMany, tactics, tweak, type Knob } from './run.ts';
import { difficulty, dryRunSays, foesFrom, pcFrom, simulate, type FoeIn, type PartyIn } from './sim.ts';

const numOr = (v: unknown, lo: number, hi: number): number | undefined => {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? undefined : Math.max(lo, Math.min(hi, n));
};

/** A character's level, from the spells feature's character table when this server has it. */
function levelOf(db: DB, worldId: string, accountId: string | null): number | undefined {
  if (!accountId) return undefined;
  try { return numOr(one<any>(db, 'SELECT level FROM spells_chars WHERE world_id = ? AND account_id = ?', worldId, accountId)?.level, 1, 20); } catch { return undefined; }
}

/** The party and foes in the combat tracker, and every player when no character is in the fight yet. */
export function fromTracker(db: DB, worldId: string): { party: PartyIn[]; foes: FoeIn[] } {
  let rows: any[] = [];
  try { rows = all<any>(db, 'SELECT * FROM combatants WHERE world_id = ?', worldId); } catch { rows = []; }
  const party: PartyIn[] = rows.filter((r) => r.is_pc).map((r) => ({ name: r.name, level: levelOf(db, worldId, r.account_id), ac: numOr(r.ac, 1, 30), hp: numOr(r.max_hp ?? r.hp, 1, 999) }));
  if (!party.length) {
    for (const m of all<any>(db, "SELECT m.account_id, m.character_name, a.display_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player'", worldId)) {
      party.push({ name: m.character_name || m.display_name, level: levelOf(db, worldId, m.account_id) });
    }
  }
  const foes: FoeIn[] = rows.filter((r) => !r.is_pc).map((r) => ({ name: r.name, ac: numOr(r.ac, 1, 30), hp: numOr(r.max_hp ?? r.hp, 1, 9999) }));
  return { party, foes };
}

const partyIn = (v: unknown): PartyIn[] => (Array.isArray(v) ? v.slice(0, 12).map((p: any) => ({ name: typeof p?.name === 'string' ? p.name.slice(0, 60) : undefined, level: numOr(p?.level, 1, 20), ac: numOr(p?.ac, 1, 30), hp: numOr(p?.hp, 1, 999), atk: numOr(p?.atk, -5, 20), dpr: numOr(p?.dpr, 0, 400) })) : []);
const foesIn = (v: unknown): FoeIn[] => (Array.isArray(v) ? v.slice(0, 20).map((f: any) => ({ name: typeof f?.name === 'string' ? f.name.slice(0, 60) : undefined, cr: numOr(typeof f?.cr === 'string' && /^\d+\/\d+$/.test(f.cr) ? Number(f.cr.split('/')[0]) / Number(f.cr.split('/')[1]) : f?.cr, 0, 30), count: numOr(f?.count, 1, 30), ac: numOr(f?.ac, 1, 30), hp: numOr(f?.hp, 1, 9999), atk: numOr(f?.atk, -5, 25), dpr: numOr(f?.dpr, 0, 600) })) : []);

// ---- the battle simulator ----

interface Setup { battle: Battle; notes: Record<string, string[]>; board: string | null }

/** Copies of one creature: "Wolf 1", "Wolf 2", sharing their id up to the "~". */
const copies = (m: Made, n: number): Unit[] => Array.from({ length: n }, (_, i) => (n === 1 ? m.unit : { ...m.unit, id: i ? `${m.unit.id}~${i + 1}` : m.unit.id, name: `${m.unit.name} ${i + 1}` }));

/** The party from the players' sheets and the foes from the fight, standing where the battle board has them. */
function setupFrom(d: Deps, worldId: string, s: ReturnType<typeof settings>, withFoes = true): Setup {
  const notes: Record<string, string[]> = {};
  const units: Unit[] = [];
  let rows: any[] = [];
  try { rows = all<any>(d.db, 'SELECT * FROM combatants WHERE world_id = ?', worldId); } catch { rows = []; }
  const unitOfRow = new Map<string, Unit>();
  const add = (m: Made, row?: any) => { if (units.length >= MAX_UNITS) return; units.push(m.unit); if (m.notes.length) notes[m.unit.id] = m.notes; if (row) unitOfRow.set(row.id, m.unit); };
  // Everyone in the fight, else every player in the world.
  const inFight = rows.filter((r) => r.is_pc);
  if (inFight.length) inFight.slice(0, 12).forEach((r, i) => {
    if (r.account_id) return add(heroFrom(d.db, worldId, r.account_id, s, r, i), r);
    const u = pcFrom({ name: r.name, ac: numOr(r.ac, 1, 30), hp: numOr(r.max_hp ?? r.hp, 1, 999) }, i);
    add({ unit: { id: `pc${i + 1}`, name: r.name, side: 'party', ac: u.ac, hp: u.hp, speed: 30, saves: {}, powers: [{ name: 'Weapon', kind: 'attack', toHit: u.atk, range: 5, dmg: [{ dice: '2d6', type: 'slashing' }] }], style: { stand: 'melee', target: 'nearest' } }, notes: ['No player sheet: a usual level 1 fighter'] }, r);
  });
  else playersOf(d.db, worldId).slice(0, 12).forEach((p, i) => add(heroFrom(d.db, worldId, p.account_id, s, null, i)));
  const kinds = new Map<string, number>();
  if (withFoes) rows.filter((r) => !r.is_pc).slice(0, 25).forEach((r) => {
    // "Wolf 1" and "Wolf 2" are one kind, so a change reaches both.
    const kind = String(r.name).toLowerCase().replace(/\s+\d+$/, '').replace(/[^a-z0-9]+/g, '-').slice(0, 30) || 'foe', n = (kinds.get(kind) ?? 0) + 1;
    kinds.set(kind, n);
    const over = { id: `foe-${kind}${n > 1 ? `~${n}` : ''}`, hp: numOr(r.max_hp ?? r.hp, 1, 9999), ac: numOr(r.ac, 1, 40) };
    const page = r.statblock_page ? one<any>(d.db, 'SELECT body FROM pages WHERE id = ? AND world_id = ?', r.statblock_page, worldId)?.body : null;
    const m = page ? creatureFrom(r.name, String(page), null, over) : creatureNamed(d.db, worldId, r.name, over) ?? creatureFrom(r.name, '', null, over);
    m.unit.name = r.name;
    add(m, r);
  });
  const field: Battle['field'] = { cols: 30, rows: 20 };
  let board: string | null = null;
  const read = rows.length ? readBoard(d, worldId, s, rows.map((r) => ({ id: r.id, name: r.name, account_id: r.account_id, is_pc: !!r.is_pc }))) : null;
  const stood = read ? [...unitOfRow].filter(([id]) => read.matched.has(id)) : [];
  if (read && stood.length && read.board.feet === 5 && (read.board.grid ?? 'square') === 'square') {
    // A big map is cut down to the part the fight is on.
    const at = stood.map(([id, u]) => { const t = read.matched.get(id)!; return { u, x: Math.round(t.x - t.w / 2), y: Math.round(t.y - t.h / 2) }; });
    const cut = (v: number[], size: number | null) => { const lo = Math.min(...v), hi = Math.max(...v); const from = Math.max(0, lo - 10); return { from, n: Math.max(6, Math.min(60, Math.min(size ?? 1e9, hi + 14) - from)) }; };
    const cx = cut(at.map((a) => a.x), read.board.cols), cy = cut(at.map((a) => a.y), read.board.rows);
    field.cols = cx.n; field.rows = cy.n;
    for (const a of at) a.u.at = [Math.max(0, Math.min(cx.n - 1, a.x - cx.from)), Math.max(0, Math.min(cy.n - 1, a.y - cy.from))];
    board = read.board.name;
  }
  return { battle: { field, units }, notes, board };
}

/** The few numbers Minerva needs from a run. */
const short = (o: Odds) => ({ fights: o.runs, partyWins: o.win, partyWiped: o.lose, unfinished: o.unfinished, someoneDown: o.anyDown, averageDown: o.avgDown, rounds: o.rounds, downedPercent: Object.fromEntries(o.units.filter((u) => u.side === 'party').map((u) => [u.name, u.down])) });
const knobOf = (v: unknown): Knob => { if (!(KNOBS as readonly unknown[]).includes(v)) throw new HttpError(400, `Pick one of: ${KNOBS.join(', ')}`); return v as Knob; };

/** One long run at a time for each world: a second press waits its turn instead of slowing the table down. */
const running = new Map<string, Promise<unknown>>();
async function inTurn<T>(worldId: string, job: () => Promise<T>): Promise<T> {
  const before = running.get(worldId);
  const mine = (async () => { try { await before; } catch { /* that one's problem */ } return job(); })();
  running.set(worldId, mine);
  try { return await mine; } finally { if (running.get(worldId) === mine) running.delete(worldId); }
}

const feature: Feature = {
  id: 'dryrun',
  houseRules: ['encounter-dry-run'],
  worldMount: 'dryrun',
  worldRoutes: (d: Deps) => {
    const r = Router();
    r.use(requireGM, (_req, res, next) => {
      let on = false;
      try { on = getMod(d.db, ctx(res).world.id, 'encounter-dry-run').enabled; } catch { on = false; }
      if (!on) throw new HttpError(409, 'Turn on Encounter dry run under Mods first');
      next();
    });
    r.post('/', (req, res) => {
      const w = ctx(res).world.id;
      const b = req.body ?? {};
      const tracked = b.fromCombat || !Array.isArray(b.foes) || !b.foes.length || !Array.isArray(b.party) || !b.party.length ? fromTracker(d.db, w) : { party: [], foes: [] };
      const pIn = Array.isArray(b.party) && b.party.length ? partyIn(b.party) : tracked.party;
      const fIn = Array.isArray(b.foes) && b.foes.length ? foesIn(b.foes) : tracked.foes;
      if (!pIn.length) throw new HttpError(400, 'Who is in the party? Add characters to the fight, invite players or send party: [{ level }]');
      if (!fIn.length) throw new HttpError(400, 'Which foes? Add monsters to the fight or send foes: [{ name, cr, count }]');
      const party = pIn.map(pcFrom);
      const foes = foesFrom(fIn);
      const diff = difficulty(party, foes);
      const sim = simulate(party, foes, numOr(b.runs, 1, 2000) ?? 500);
      res.json({ party, foes, difficulty: diff, sim, says: dryRunSays(diff, sim) });
    });

    // The battle simulator.
    r.get('/arena/setup', (_req, res) => { res.json(setupFrom(d, ctx(res).world.id, settings(res))); });
    r.get('/arena/creatures', (req, res) => { res.json({ creatures: searchTerms(d.db, ctx(res).world.id, String(req.query.q ?? '').slice(0, 80), { kind: 'monster', limit: 12 }).terms.map((t) => ({ name: t.term, summary: t.summary, from: t.module })) }); });
    r.get('/arena/creature', (req, res) => {
      const name = String(req.query.name ?? '').slice(0, 120);
      const m = creatureNamed(d.db, ctx(res).world.id, name);
      if (!m) throw new HttpError(404, `No creature called ${name || 'that'} in this world's Compendium`);
      res.json(m);
    });
    r.post('/arena/read', (req, res) => {
      const text = String(req.body?.text ?? '').slice(0, 30_000);
      if (!text.trim()) throw new HttpError(400, 'Paste a stat block first');
      res.json(creatureFrom(String(req.body?.name ?? '').trim().slice(0, 60) || 'Creature', text, null));
    });
    r.post('/arena/run', async (req, res) => {
      const b = cleanBattle(req.body?.battle);
      res.json(await inTurn(ctx(res).world.id, () => runMany(b, numOr(req.body?.runs, 1, 2000) ?? 400)));
    });
    r.post('/arena/replay', (req, res) => { res.json(fight(cleanBattle(req.body?.battle), numOr(req.body?.seed, 0, 1e9) ?? 1, true)); });
    r.post('/arena/sweep', async (req, res) => {
      const b = cleanBattle(req.body?.battle), knob = knobOf(req.body?.knob), unit = String(req.body?.unit ?? '');
      const values = [...new Set((Array.isArray(req.body?.values) ? req.body.values : []).map(Number).filter(Number.isFinite).map(Math.round))].slice(0, 15) as number[];
      if (values.length < 2) throw new HttpError(400, 'A range needs at least two values');
      const runs = numOr(req.body?.runs, 1, 1000) ?? 200, now = knobNow(b, unit, knob);
      const points = await inTurn(ctx(res).world.id, async () => {
        const end = Date.now() + 40_000, out = [];
        for (const v of values) {
          const t = tweak(b, unit, knob, v);
          // No copies of the only creature: nothing to fight.
          if (!t.units.some((u) => u.side === 'foe') || !t.units.some((u) => u.side === 'party')) { out.push({ value: v, runs: 0, win: t.units.some((u) => u.side === 'party') ? 100 : 0, lose: 0, left: 0, unfinished: 0, avgDown: 0, rounds: 0 }); continue; }
          const o = await runMany(t, runs, 1, Math.min(end, Date.now() + 40_000 / values.length));
          out.push({ value: v, runs: o.runs, win: o.win, lose: o.lose, left: o.left, unfinished: o.unfinished, avgDown: o.avgDown, rounds: o.rounds });
        }
        return out;
      });
      res.json({ knob, label: KNOB_LABEL[knob], now, points });
    });
    r.post('/arena/tactics', async (req, res) => {
      const b = cleanBattle(req.body?.battle);
      res.json({ ways: await inTurn(ctx(res).world.id, () => tactics(b, String(req.body?.unit ?? ''), numOr(req.body?.runs, 1, 1000) ?? 200)) });
    });
    // Minerva's way in: a creature by name (or the fight in the tracker) against the party, and up to six changed versions of it.
    r.post('/arena/ask', async (req, res) => {
      const w = ctx(res).world.id, body = req.body ?? {};
      const name = String(body.creature ?? '').trim().slice(0, 120);
      const s = setupFrom(d, w, settings(res), !name);
      if (name) {
        const m = creatureNamed(d.db, w, name);
        if (!m) throw new HttpError(404, `No creature called ${name} in this world's Compendium. Use compendium_search to find its name`);
        s.battle.units = [...s.battle.units, ...copies(m, numOr(body.count, 1, 20) ?? 1)];
        if (m.notes.length) s.notes[m.unit.id] = m.notes;
      }
      const b = cleanBattle(s.battle), foe = b.units.find((u) => u.side === 'foe')!;
      const versions = (Array.isArray(body.versions) ? body.versions : []).slice(0, 6).map((v: any, i: number) => {
        let t = b; const changed: string[] = [];
        for (const [k, n] of Object.entries(v?.changes ?? {})) { const knob = knobOf(k), was = knobNow(t, foe.id, knob); if (!Number.isFinite(Number(n))) throw new HttpError(400, `${k} needs a number`); t = tweak(t, foe.id, knob, Number(n)); changed.push(`${KNOB_LABEL[knob]} ${was} to ${knobNow(t, foe.id, knob) === was && knob === 'damage' ? Number(n) : knobNow(t, foe.id, knob)}`); }
        if (!changed.length) throw new HttpError(400, 'Each version needs changes, for example { "hp": 120, "ac": 16 }');
        return { label: String(v?.label ?? `Version ${i + 1}`).slice(0, 60), changed, battle: cleanBattle(t) };
      });
      const runs = numOr(body.runs, 1, 600) ?? 300;
      const out = await inTurn(w, async () => {
        const first = { label: 'As it is', ...short(await runMany(b, runs, 1, Date.now() + 8000)) };
        const rest = [];
        for (const v of versions) rest.push({ label: v.label, changed: v.changed, ...short(await runMany(v.battle, runs, 1, Date.now() + 8000)) });
        return [first, ...rest];
      });
      const named = Object.fromEntries(Object.entries(s.notes).map(([id, n]) => [b.units.find((u) => u.id === id)?.name ?? id, n]));
      res.json({ creature: foe.name.replace(/ \d+$/, ''), howMany: b.units.filter((u) => kindOf(u.id) === kindOf(foe.id)).length, versions: out, guesses: named, note: 'Percentages are of simulated fights, good for comparing versions, not a promise. Nothing was saved.' });
    });
    return r;
  },
  mcpTools: [
    {
      name: 'encounter_dry_run', gmOnly: true,
      description: 'Check how hard a fight is before running it (Encounter dry run house rule). With no arguments it reads the combat tracker (characters and monsters in the fight). Or give party: [{ name?, level, ac?, hp? }] and foes: [{ name?, cr, count? } or { name, ac, hp, atk?, dpr? }]. Answers the XP difficulty (low, moderate, high budget per character) and the odds from 500 quick simulated fights: win %, someone down %, wipe %, rounds. The model has no spells, healing or tactics, so say it is a rough guide.',
      props: { party: { type: 'array', items: { type: 'object' } }, foes: { type: 'array', items: { type: 'object' } } },
      call: (a) => ({ method: 'POST', path: '/dryrun', body: { party: a.party, foes: a.foes } }),
    },
    {
      name: 'battle_simulator', gmOnly: true,
      description: 'Fight the party against a creature hundreds of times on a grid (movement, spells, healing, legendary actions) and compare changed versions of it (Encounter dry run house rule). Heroes come from the players\' sheets. Give creature (a Compendium name) and count, or leave creature out to use the foes in the combat tracker. versions: up to 6 of { label, changes } to test against the original, where changes sets numbers: hp, ac, toHit, damage (percent, 100 = as written), dc, hits (attacks per turn), speed, hover, regen, resistances, legendary, count. Answers the party\'s win, wipe and downed percentages for each version and what was guessed. It changes nothing in the world.',
      props: { creature: { type: 'string' }, count: { type: 'integer' }, versions: { type: 'array', items: { type: 'object' } }, runs: { type: 'integer' } },
      call: (a) => ({ method: 'POST', path: '/dryrun/arena/ask', body: { creature: a.creature, count: a.count, versions: a.versions, runs: a.runs } }),
    },
  ],
};
export default feature;
