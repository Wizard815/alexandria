// Turn help, part of assistant mode: whose turn it is now, and a listener for the moment it changes. Both assistants
// use it: Minerva proposes what a creature does (turns.ts), each player's Squire offers options for their own turn
// (features/playerhelp/turn.ts). It reads the combat tracker the way every other part does (COMBAT_ORDER), so they
// all agree on whose turn it is.
import type { Deps } from '../../app.ts';
import { all, one, type DB } from '../../core/db.ts';
import { COMBAT_ORDER } from '../../core/combatView.ts';
import { DEFAULT_SETTINGS, type WorldSettings } from '../../core/policy.ts';
import { parseJson } from '../../core/util.ts';

export interface TurnNow {
  round: number;
  turn: number;
  /** The combatant row (GM view: hidden ones too), effects parsed. */
  current: any;
  /** Round, turn and combatant together: one value per turn, so a repeat emit of the same turn is not a new turn. */
  key: string;
}

export const settingsOf = (db: DB, worldId: string): WorldSettings => ({ ...DEFAULT_SETTINGS, ...parseJson(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings ?? '{}', {}) });

/** Whose turn it is in a running fight, or null when combat is off or empty. */
export function currentTurn(db: DB, worldId: string): TurnNow | null {
  const st = one<any>(db, 'SELECT active, round, turn FROM combat WHERE world_id = ?', worldId);
  if (!st?.active) return null;
  const list = all<any>(db, `SELECT * FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId);
  if (!list.length) return null;
  const cur = list[st.turn % list.length];
  return { round: st.round, turn: st.turn, current: { ...cur, effects: parseJson(cur.effects, []), is_pc: !!cur.is_pc, hidden: !!cur.hidden }, key: `${st.round}:${st.turn}:${cur.id}` };
}

/**
 * Call `fn` once each time a new turn starts in a world. The tracker pushes its view on every change (damage, a
 * condition, a new turn); only a change of round, turn or the creature in that slot counts. The work runs after the
 * emit, never inside it, and an error in it never reaches the tracker.
 */
export function watchTurns(d: Deps, fn: (worldId: string, t: TurnNow) => Promise<void> | void): () => void {
  const seen = new Map<string, string>();
  return d.hub.tap((worldId, type) => {
    if (type !== 'combat') return;
    const t = currentTurn(d.db, worldId);
    const key = t?.key ?? '';
    if (seen.get(worldId) === key) return;
    seen.set(worldId, key);
    if (!t) return;
    setImmediate(() => { Promise.resolve().then(() => fn(worldId, t)).catch((e) => console.error('turn help: failed', e?.message ?? e)); });
  });
}
