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

const orderIds = (db: DB, worldId: string) => all<any>(db, `SELECT id FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId).map((x) => x.id as string);

/**
 * Run a change to who is in the fight or in what order (a creature joins, a new initiative or name), and keep the turn
 * on the creature that had it: the tracker counts by place in the order. In round 1, before anyone has finished a turn,
 * the first in the order starts, so rolls still coming in put the right creature first.
 */
export function keepTurn<T>(db: DB, worldId: string, change: () => T): T {
  const st = one<any>(db, 'SELECT active, round, turn FROM combat WHERE world_id = ?', worldId);
  const before = st?.active && !(st.round === 1 && st.turn === 0) ? orderIds(db, worldId) : [];
  const out = change();
  if (before.length) {
    const at = orderIds(db, worldId).indexOf(before[st.turn % before.length]);
    if (at >= 0 && at !== st.turn) run(db, 'UPDATE combat SET turn = ? WHERE world_id = ?', at, worldId);
  }
  return out;
}

/** Take a creature out of the fight. On its own turn, that turn ends first, as with Next: the next creature is up. */
export function removeCombatant(db: DB, worldId: string, combatantId: string, by: string): boolean {
  const st = one<any>(db, 'SELECT active, turn FROM combat WHERE world_id = ?', worldId);
  const ids = orderIds(db, worldId);
  if (!ids.includes(combatantId)) return false;
  if (st?.active && ids.length > 1 && ids[st.turn % ids.length] === combatantId) moveTurn(db, worldId, by);
  keepTurn(db, worldId, () => run(db, 'DELETE FROM combatants WHERE id = ? AND world_id = ?', combatantId, worldId));
  return true;
}
