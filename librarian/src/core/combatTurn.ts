// Moving the turn on in a fight, shared by the GM's tracker (routes/live.ts, POST /combat/next)
// and the home-screen turn-order panel (features/glance/panels.ts). Database only: the caller
// pushes the new combat view to the room.
import { all, one, run, type DB } from './db.ts';
import { isDying, tickEffects, type Effect } from './combatRules.ts';
import { now, parseJson } from './util.ts';
import { COMBAT_ORDER } from './combatView.ts';

export interface TurnResult {
  /** Timed conditions that ended, with their creature's name. */
  ended: { name: string; combatant: string; why: string; combatantId: string }[];
  /** A PC who is down and rolls a death save now. */
  deathSaveDue?: string;
}

/** Next creature's turn (a new round after the last). `back` goes one turn back instead, with no condition ticks. */
export function moveTurn(db: DB, worldId: string, by: string, back = false): TurnResult {
  const list = all<any>(db, `SELECT id, name, account_id, is_pc, hp, death_saves, effects FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId);
  const n = list.length || 1;
  const cur = one<any>(db, 'SELECT * FROM combat WHERE world_id = ?', worldId) ?? { active: 0, round: 1, turn: 0 };
  if (back) {
    const turn = (cur.turn - 1 + n) % n;
    const round = cur.turn === 0 ? Math.max(1, cur.round - 1) : cur.round;
    run(db, `INSERT INTO combat (world_id, active, round, turn) VALUES (?, 1, ?, ?) ON CONFLICT (world_id) DO UPDATE SET active = 1, round = excluded.round, turn = excluded.turn`, worldId, round, turn);
    return { ended: [] };
  }
  const turn = (cur.turn + 1) % n;
  const round = turn === 0 ? cur.round + 1 : cur.round;
  run(db, `INSERT INTO combat (world_id, active, round, turn) VALUES (?, 1, ?, ?) ON CONFLICT (world_id) DO UPDATE SET active = 1, round = excluded.round, turn = excluded.turn`, worldId, round, turn);
  // Timed conditions count down on a new round or end on their creature's turn. Nobody's turn ends when combat only just started.
  const ending = cur.active && list.length ? list[cur.turn % n].id : null;
  const { changed, ended } = tickEffects(list.map((x) => ({ id: x.id, effects: parseJson<Effect[]>(x.effects, []) })), { ending, starting: list[turn]?.id ?? null, newRound: turn === 0 });
  for (const ch of changed) run(db, 'UPDATE combatants SET effects = ? WHERE id = ?', JSON.stringify(ch.effects), ch.id);
  const named = ended.map((e: any) => ({ ...e, combatant: list.find((x) => x.id === e.combatantId)?.name ?? '?' }));
  if (named.length) run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, by, 'combat.effects_ended', named.map((e: any) => `${e.name} on ${e.combatant} (${e.why})`).join('; ').slice(0, 500), now());
  // A PC who is down rolls a death save when their turn comes up: say so for the GM (and the agent).
  const up = list[turn];
  const deathSaveDue = up && isDying({ hp: up.hp, isPc: !!up.is_pc, deathSaves: parseJson(up.death_saves, null) }) ? up.name : undefined;
  return { ended: named, ...(deathSaveDue ? { deathSaveDue } : {}) };
}
