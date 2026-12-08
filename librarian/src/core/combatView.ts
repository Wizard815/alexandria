// The combat tracker as one viewer may see it. Lives in core so the live
// routes and the stage's combat card share one visibility rule (no runtime
// import of app.ts, which features must not do).
import { type DB, one, all } from './db.ts';
import { healthForPlayers, type Viewer, type WorldSettings } from './policy.ts';
import { parseJson } from './util.ts';

/** The world's "players go first" choice (features/initiative setting initPlayersFirst: off, ties or always), read in SQL. */
const PLAYERS_FIRST = "(SELECT json_extract(w.settings, '$.initPlayersFirst') FROM worlds w WHERE w.id = combatants.world_id)";
/**
 * The turn order: with players always first, every player character before the rest; then a crit's rank
 * (features/initiative: a natural 20 can go first and a natural 1 last), then the initiative total, then on a tie a
 * player character first when the world says so, then the name. Every query that walks the turn order uses it, so they
 * all agree on whose turn it is.
 */
export const COMBAT_ORDER = `CASE WHEN is_pc = 1 AND ${PLAYERS_FIRST} = 'always' THEN 1 ELSE 0 END DESC, init_rank DESC, initiative DESC, CASE WHEN is_pc = 1 AND ${PLAYERS_FIRST} IN ('ties', 'always') THEN 1 ELSE 0 END DESC, name`;

/**
 * More about a player character that its allies see, from a feature (features/combatreveal adds mana when the GM
 * shows it). Registered at load so core never imports a feature.
 */
let allyExtra: ((db: DB, worldId: string, accountId: string, s: WorldSettings) => Record<string, unknown>) | null = null;
export function setAllyExtra(fn: typeof allyExtra) { allyExtra = fn; }

/** What a viewer may see of the combat tracker (the GM everything; players no hidden foes, monster health as the setting allows). Also used by the stage's combat card. */
export function combatViewFor(db: DB, worldId: string, v: Viewer, s: WorldSettings) {
  const state = one<any>(db, 'SELECT * FROM combat WHERE world_id = ?', worldId) ?? { active: 0, round: 1, turn: 0 };
  const list = all<any>(db, `SELECT * FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId);
  if (v.role === 'gm') return { active: !!state.active, round: state.round, turn: state.turn, combatants: list.map((x) => ({ ...x, effects: parseJson(x.effects, []), hidden: !!x.hidden, is_pc: !!x.is_pc, temp_hp: x.temp_hp ?? 0, concentration: parseJson(x.concentration, null), death_saves: parseJson(x.death_saves, null) })) };
  const shown = list.filter((x) => !x.hidden);
  const current = list[state.turn % Math.max(list.length, 1)];
  const myTurn = !!state.active && current?.account_id === v.accountId;
  if (!s.initiativeVisible) return { active: !!state.active, round: state.round, myTurn };
  // House rule hidden-death-saves (setting deathSavesHidden): the GM rolls them in secret, so players see a character
  // as down (never stable or dying) and no Stable tag, until it is dead.
  const secretSaves = (s as any).deathSavesHidden === true;
  return {
    active: !!state.active, round: state.round, myTurn,
    currentId: current && !current.hidden ? current.id : null,
    combatants: shown.map((x) => ({
      id: x.id, name: x.name, is_pc: !!x.is_pc, mine: x.account_id === v.accountId,
      // Name and rounds only: a timer's source is a combatant id, which may be a hidden foe.
      effects: parseJson<any[]>(x.effects, []).filter((e) => !(secretSaves && x.is_pc && String(e?.name ?? '').toLowerCase() === 'stable')).map((e) => ({ name: e.name, ...(typeof e.rounds === 'number' ? { rounds: e.rounds } : {}) })),
      health: x.is_pc ? allyHealth(x, s) : creatureHealth(x, s.monsterHealth),
      // Down, dying, stable or dead: what anyone at the table can see. Keys only when there is something to show.
      ...(downState(x, secretSaves) ? { down: downState(x, secretSaves) } : {}),
      ...(x.is_pc && x.account_id && allyExtra ? allyExtra(db, worldId, x.account_id, s) : {}),
      // Armour class only when the GM reveals it for this creature (features/combatreveal): exact, or a range that holds it.
      ...(!x.is_pc && creatureAc(x) ? { revealedAc: creatureAc(x) } : {}),
      // A confirmed initiative crit (features/initiative): a mark everyone at the table sees.
      ...(x.init_crit === 'high' || x.init_crit === 'low' ? { crit: x.init_crit } : {}),
    })),
  };
}

/** A creature's health for players: the GM's choice for this creature, else the world's setting. */
function creatureHealth(x: any, worldMode: WorldSettings['monsterHealth']): string | null {
  const show = x.show_hp ?? 'default';
  if (show === 'max') return x.max_hp !== null && x.max_hp > 0 ? `Max ${x.max_hp} HP` : null;
  return healthForPlayers(x.hp, x.max_hp, show === 'default' ? worldMode : show);
}

/** A creature's armour class for players: nothing unless the GM revealed it; a range keeps its low end so it does not jump. */
function creatureAc(x: any): string | null {
  if (x.ac === null || x.ac === undefined) return null;
  if (x.show_ac === 'exact') return String(x.ac);
  if (x.show_ac !== 'range') return null;
  // The GM changed the AC since: a range that still holds it.
  const lo = Number.isInteger(x.ac_lo) && x.ac >= x.ac_lo && x.ac <= x.ac_lo + 4 ? x.ac_lo : x.ac - 2;
  return `${lo}–${lo + 4}`;
}

/** An ally's health for the other players: nothing, a bar, or the numbers, as the GM sets combatAllyHealth. */
function allyHealth(x: any, s: WorldSettings): string | null {
  const mode = (s as any).combatAllyHealth ?? 'none';
  if (mode === 'none' || x.hp === null || x.max_hp === null || x.max_hp <= 0) return null;
  return healthForPlayers(x.hp, x.max_hp, mode === 'exact' ? 'exact' : 'bar');
}

/** "down" at 0 HP, or what the death saves say for a player character. */
function downState(x: any, secret = false): 'down' | 'dying' | 'stable' | 'dead' | null {
  if (x.hp === null || x.hp === undefined || x.hp > 0) return null;
  if (!x.is_pc) return 'down';
  const ds = parseJson<any>(x.death_saves, null);
  if (secret) return ds?.dead ? 'dead' : 'down';
  return ds?.dead ? 'dead' : ds?.stable ? 'stable' : 'dying';
}
