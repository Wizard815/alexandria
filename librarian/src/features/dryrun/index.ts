// Encounter dry run (sim.ts): the GM checks a fight before the session. POST /dryrun takes a party and foes, or reads
// them from the combat tracker, and answers with the XP difficulty and the odds from quick simulated fights. Turned
// on per world by the GM-only house rule mods/encounter-dry-run; Minerva gets the encounter_dry_run tool with it.
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM } from '../../core/auth.ts';
import { all, one, type DB } from '../../core/db.ts';
import { HttpError } from '../../core/util.ts';
import { ctx } from '../../routes/_shared.ts';
import { getMod } from '../mods/store.ts';
import type { Feature } from '../types.ts';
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

const feature: Feature = {
  id: 'dryrun',
  houseRules: ['encounter-dry-run'],
  worldMount: 'dryrun',
  worldRoutes: (d: Deps) => {
    const r = Router();
    r.post('/', requireGM, (req, res) => {
      const w = ctx(res).world.id;
      let on = false;
      try { on = getMod(d.db, w, 'encounter-dry-run').enabled; } catch { on = false; }
      if (!on) throw new HttpError(409, 'Turn on Encounter dry run under Mods first');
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
    return r;
  },
  mcpTools: [
    {
      name: 'encounter_dry_run', gmOnly: true,
      description: 'Check how hard a fight is before running it (Encounter dry run house rule). With no arguments it reads the combat tracker (characters and monsters in the fight). Or give party: [{ name?, level, ac?, hp? }] and foes: [{ name?, cr, count? } or { name, ac, hp, atk?, dpr? }]. Answers the XP difficulty (low, moderate, high budget per character) and the odds from 500 quick simulated fights: win %, someone down %, wipe %, rounds. The model has no spells, healing or tactics, so say it is a rough guide.',
      props: { party: { type: 'array', items: { type: 'object' } }, foes: { type: 'array', items: { type: 'object' } } },
      call: (a) => ({ method: 'POST', path: '/dryrun', body: { party: a.party, foes: a.foes } }),
    },
  ],
};
export default feature;
