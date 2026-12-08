// Tavern Games: dice gambling at the tavern, from Wizard's Casino.py. The GM
// runs the House screen (set up a table, seat players and NPC gamblers, start,
// pause, end, kick or pause a seat, override a result, see every hidden
// detail); players play their own seat from their phone; the table display
// goes on the players' screen. Switched on as the house rule "tavern-games"
// (mods/tavern-games.alxmod.json), which also carries the built-in games as
// data (content.tavernGames). See docs/TAVERN.md.
//
// The rules live in engine.ts (pure). Here: storage, money, the NPCs' turns
// (brains.ts), the timer, views and live events.
//
// What a player gets: the public table (names, blurbs, scores, the pot, what
// each seat put in, visible dice, the public log) plus their own seat's hand
// (their face-down dice too), their own purse and moves, the tells they have
// noticed and their own cheat requests. Never: NPC purses, temperaments, the
// cheat flags and loaded rolls, the House's bias, other seats' face-down dice,
// who runs an NPC, the GM's notes or the seed. Live events carry ids only
// (`tavern` {id} to everyone, `tavern-gm` {id} to the GM); clients refetch.
import { randomBytes } from 'node:crypto';
import { Router, type Response } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { type DB, all, one, run, tx } from '../../core/db.ts';
import { everyone, gmAnd, gmOnly } from '../../core/events.ts';
import { featureSetting, type WorldSettings } from '../../core/policy.ts';
import { balance, spendable } from '../../core/coin.ts';
import { HttpError, id as newId, now, parseJson } from '../../core/util.ts';
import { ctx, isGM, me, memberIds, names, settings } from '../../routes/_shared.ts';
import type { Feature, McpTool } from '../types.ts';
import { enabledMods } from '../mods/store.ts';
import { registerModContent } from '../mods/format.ts';
import { postChat } from '../sessionchat/hooks.ts';
import { addMoments } from '../sessionlog/hooks.ts';
import { addPanelPress, addPanelSource, type Panel } from '../../core/panels.ts';
import { addAlertSource } from '../../core/alerts.ts';
import { later, rollHooks } from '../../core/hooks.ts';
import { stateOf as minervaState } from '../minerva/store.ts';
import { memoryLog } from '../minerva/after.ts';
import {
  LIMITS, TEMPERAMENTS, TEMPERAMENT_LABEL, apply, bustChance, checkGames, coinText, contest, endEarly, faceName, handValue, houseReroll, isLegal, legalMoves, logFor, moveLabel, newSeat,
  newState, odds, override, shoeOf, shuffleShoe, unseenFor, parseCoin, parseGame, pending, pickOf, setSeatStatus, start, sweeten, tableDiceOk, trimLog,
  type Applied, type CoinMove, type GameDef, type Move, type Options, type Seat, type State, type Temperament,
} from './engine.ts';
import { makeRng } from './rng.ts';
import { decide } from './brains.ts';
import { TIERS, TIER_LABEL, genNpc, type Tier } from './npcs.ts';

export { parseGame, coinText } from './engine.ts';

const RULE = 'tavern-games';
const CONTENT_KEY = 'tavernGames';
registerModContent(CONTENT_KEY, checkGames);

const schema = `
CREATE TABLE IF NOT EXISTS tavern_games (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  def TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (world_id, id)
);
CREATE TABLE IF NOT EXISTS tavern_npcs (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  blurb TEXT NOT NULL DEFAULT '',
  portrait TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL DEFAULT 'commoner',
  purse_cp INTEGER NOT NULL DEFAULT 0,
  temperament TEXT NOT NULL DEFAULT 'steady',
  sleight INTEGER NOT NULL DEFAULT 0,
  tell TEXT NOT NULL DEFAULT '',
  person_id TEXT,
  table_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tavern_npcs_world ON tavern_npcs (world_id, name);
CREATE TABLE IF NOT EXISTS tavern_tables (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  game_id TEXT NOT NULL,
  def TEXT NOT NULL,
  state TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'setup' CHECK (status IN ('setup', 'playing', 'paused', 'done')),
  open INTEGER NOT NULL DEFAULT 1,
  on_screen INTEGER NOT NULL DEFAULT 0,
  pace INTEGER NOT NULL DEFAULT 0,
  use_models INTEGER NOT NULL DEFAULT 1,
  seed TEXT NOT NULL,
  rng_n INTEGER NOT NULL DEFAULT 0,
  deadline TEXT,
  deadline_key TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tavern_tables_world ON tavern_tables (world_id, status, updated_at);
-- Every coin that moved at a table, for players (with the ledger row), NPCs and the House.
CREATE TABLE IF NOT EXISTS tavern_coin (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL,
  seat TEXT NOT NULL,
  who TEXT NOT NULL,
  cp INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ledger_id TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tavern_coin_table ON tavern_coin (world_id, table_id, at);
-- Calls of cheating, looks for a tell and players' own cheat requests (one row each, for limits and the GM's view).
CREATE TABLE IF NOT EXISTS tavern_asks (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  seat TEXT NOT NULL,
  target TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('accuse', 'tell', 'cheat')),
  round INTEGER NOT NULL,
  roll INTEGER NOT NULL,
  against INTEGER,
  outcome TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'done',
  noticed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS tavern_asks_table ON tavern_asks (world_id, table_id, created_at);
-- Finished games, for the session log and the history list. summary is player-safe; gm_summary is not.
CREATE TABLE IF NOT EXISTS tavern_results (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  game_name TEXT NOT NULL,
  summary TEXT NOT NULL,
  gm_summary TEXT NOT NULL DEFAULT '',
  moved_cp INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tavern_results_world ON tavern_results (world_id, at);
`;

interface TableRow {
  id: string; world_id: string; name: string; game_id: string; def: string; state: string; status: 'setup' | 'playing' | 'paused' | 'done';
  open: number; on_screen: number; pace: number; use_models: number; seed: string; rng_n: number; deadline: string | null; deadline_key: string | null;
  version: number; created_by: string; created_at: string; updated_at: string;
}
interface NpcRow { id: string; world_id: string; name: string; blurb: string; portrait: string; tier: Tier; purse_cp: number; temperament: Temperament; sleight: number; tell: string; person_id: string | null; table_id: string | null; created_at: string; updated_at: string }

const audit = (db: DB, worldId: string, accountId: string | null, action: string, detail = '') =>
  run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());
const worldSettings = (db: DB, worldId: string): WorldSettings => parseJson(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings, {}) as WorldSettings;
const isOn = (s: WorldSettings) => featureSetting<boolean>(s, 'tavernOn') === true;
const cfg = (s: WorldSettings) => ({
  on: isOn(s),
  playerJoin: featureSetting<boolean>(s, 'tavernPlayerJoin') !== false,
  partyPouch: featureSetting<boolean>(s, 'tavernPartyPouch') === true && !!(s as any).partyPurse,
  cheating: featureSetting<boolean>(s, 'tavernCheating') !== false,
});

// ---- games: the rule file's built-ins, game packs from other mods, the world's own -----------------------------------

export interface GameEntry { def: GameDef; source: 'builtin' | 'pack' | 'world'; pack?: string }
export function gamesFor(db: DB, worldId: string): GameEntry[] {
  const out: GameEntry[] = [];
  const seen = new Set<string>();
  let mods: ReturnType<typeof enabledMods> = [];
  try { mods = enabledMods(db, worldId); } catch { /* no mods table yet */ }
  for (const m of mods) {
    const list = m.mod.content?.[CONTENT_KEY];
    if (!Array.isArray(list)) continue;
    for (const raw of list.slice(0, 24)) {
      try { const def = parseGame(raw); if (seen.has(def.id)) continue; seen.add(def.id); out.push({ def, source: m.mod.id === RULE ? 'builtin' : 'pack', ...(m.mod.id === RULE ? {} : { pack: m.mod.id }) }); } catch { /* a bad entry is skipped */ }
    }
  }
  for (const r of all<any>(db, 'SELECT def FROM tavern_games WHERE world_id = ? ORDER BY created_at', worldId)) {
    try { const def = parseGame(JSON.parse(r.def)); if (seen.has(def.id)) continue; seen.add(def.id); out.push({ def, source: 'world' }); } catch { /* skipped */ }
  }
  return out;
}

/** A game as the screens list it: the definition, where it came from, its kind of dice, the odds and whether real dice fit. */
const gameOut = (def: GameDef, source: string, pack?: string | null) => ({ ...def, dice: { ...def.dice, kind: def.cards ? 'cards' : def.wheel ? 'wheel' : def.weights ? 'reels' : 'dice' }, source, pack: pack ?? null, odds: odds(def), tableDiceOk: tableDiceOk(def) });

// ---- seats and views --------------------------------------------------------------------------------------------------

interface Viewer { gm: boolean; accountId: string | null }
const purseOwner = (s: Seat) => (s.payFrom === 'party' ? 'party' : s.accountId!);

/** Players' purses are their real coin: read them before every move. */
function refreshPurses(db: DB, worldId: string, st: State) {
  for (const s of st.seats) if (s.kind === 'player' && s.accountId) s.purseCp = Math.max(0, spendable(db, worldId, purseOwner(s)));
}

const revealedRec = (st: State, s: Seat, round: number) => round < st.round || st.phase === 'done' || (round === st.round && !!s.hand?.revealed);

function seatView(db: DB, def: GameDef, st: State, s: Seat, v: Viewer, extra: { tells: Set<string>; npcs: Map<string, NpcRow> }) {
  const mine = !!v.accountId && s.accountId === v.accountId && s.kind === 'player';
  const own = v.gm || mine;
  const h = s.hand;
  const masked = new Set(h && !h.revealed && !own ? h.hidden : []);
  const npc = s.npcId ? extra.npcs.get(s.npcId) : undefined;
  return {
    id: s.id, kind: s.kind, name: s.name, blurb: s.blurb, portrait: s.portrait, you: mine,
    total: s.total, status: s.status, folded: s.folded, sitOut: s.sitOut, allIn: s.allIn, inCp: s.betCp + s.feesCp, wonCp: s.wonCp,
    hand: h ? {
      dice: h.dice.map((x, i) => (masked.has(i) ? null : x)),
      /** What each die or card shows, in words ("K♠", "Crown", "17"); null face down. */
      faces: h.dice.map((x, i) => (masked.has(i) ? null : faceName(def, x))),
      value: masked.size ? null : handValue(def, h),
      ...(own && def.push && !h.done && !h.bust ? { bustPct: Math.round(bustChance(def, h, def.cards ? unseenFor(st, s.id) : undefined) * 100) } : {}),
      ...(h.pick ? { pickLabel: pickOf(def, h.pick)?.label ?? h.pick } : {}),
      waiting: !!h.waiting, doubled: !!h.doubled,
      done: h.done, bust: masked.size ? false : h.bust, rerolls: h.rerolls, pushes: h.pushes, stakeCp: h.stakeCp, pick: h.pick, paidCp: h.paidCp, revealed: h.revealed,
    } : null,
    history: s.history.slice(-24).map((r) => {
      const hide = !own && !!r.hidden?.length && !revealedRec(st, s, r.round);
      return { round: r.round, kind: r.kind, dice: r.dice.map((x, i) => (hide && r.hidden!.includes(i) ? null : x)), faces: r.dice.map((x, i) => (hide && r.hidden!.includes(i) ? null : faceName(def, x))), value: hide ? null : r.value, bust: hide ? false : !!r.bust, ...(v.gm && r.loaded ? { loaded: true } : {}) };
    }),
    ...(mine ? { purseCp: s.purseCp, payFrom: s.payFrom } : {}),
    ...(v.gm ? { purseCp: s.kind === 'house' ? null : s.purseCp, payFrom: s.payFrom, accountId: s.accountId, npcId: s.npcId, control: s.control, temperament: s.temperament, sleight: s.sleight, cheats: s.cheats, loadedNext: s.loadedNext, tell: npc?.tell ?? '' } : {}),
    ...(!v.gm && extra.tells.has(s.id) && npc?.tell ? { tell: npc.tell } : {}),
  };
}

function tableView(db: DB, row: TableRow, v: Viewer) {
  const def: GameDef = JSON.parse(row.def);
  const st: State = JSON.parse(row.state);
  if (v.gm) refreshPurses(db, row.world_id, st);
  else for (const s of st.seats) if (s.kind === 'player' && s.accountId === v.accountId) s.purseCp = Math.max(0, spendable(db, row.world_id, purseOwner(s)));
  const npcs = new Map(all<NpcRow>(db, 'SELECT * FROM tavern_npcs WHERE world_id = ?', row.world_id).map((n) => [n.id, n]));
  const tells = new Set(v.accountId && !v.gm ? all<any>(db, "SELECT target FROM tavern_asks WHERE world_id = ? AND table_id = ? AND account_id = ? AND kind = 'tell' AND outcome = 'noticed'", row.world_id, row.id, v.accountId).map((x) => x.target as string) : []);
  const pend = pending(st);
  const mySeats = st.seats.filter((s) => s.kind === 'player' && s.accountId && s.accountId === v.accountId).map((s) => s.id);
  // Moves: a player's own pending seat; the GM any pending seat (NPCs it runs, or a player playing at the table).
  const movesFor = v.gm ? pend : pend.filter((id) => mySeats.includes(id));
  const moves = row.status === 'playing' ? Object.fromEntries(movesFor.map((id) => [id, legalMoves(def, st, id).map((m) => ({ move: m, label: moveLabel(def, st, id, m) }))])) : {};
  const out: any = {
    id: row.id, name: row.name, status: row.status, open: !!row.open, onScreen: !!row.on_screen,
    game: { id: def.id, name: def.name, summary: def.summary, rules: def.rules, mode: def.mode, rounds: def.rounds, buyInCp: def.buyInCp, anteCp: def.anteCp, stake: def.stake ?? null, dice: { ...def.dice, kind: def.cards ? 'cards' : def.wheel ? 'wheel' : def.weights ? 'reels' : 'dice' }, picks: def.picks ?? null, hidden: !!def.hidden, reroll: def.reroll ?? null, push: def.push ?? null, betting: def.betting ?? null, bankLabel: def.bankLabel ?? null,
      cards: def.cards ?? null, wheel: def.wheel ?? null, weights: def.weights ?? null, numberX: def.numberX ?? null, double: !!def.double, naturalX: def.naturalX ?? null, odds: odds(def), tableDiceOk: tableDiceOk(def) },
    round: st.round, phase: st.phase, potCp: st.potCp, shoe: shoeOf(def, st), bet: st.bet ? { current: st.bet.current, raises: st.bet.raises } : null,
    pending: pend, deadline: row.status === 'playing' ? row.deadline : null, turnSecs: st.opts.turnSecs,
    seats: st.seats.map((s) => seatView(db, def, st, s, v, { tells, npcs })),
    mySeats, moves, result: st.result, log: logFor(st, v.gm, 60),
    options: { rakePct: st.opts.rakePct, tableLimitCp: st.opts.tableLimitCp, maxBetCp: st.opts.maxBetCp, cheating: st.opts.cheating, turnSecs: st.opts.turnSecs, tellDc: st.opts.tellDc, tableDice: st.opts.tableDice && tableDiceOk(def) },
    updatedAt: row.updated_at, version: row.version,
  };
  if (v.gm) {
    out.pace = row.pace; out.useModels = !!row.use_models; out.houseCp = st.houseCp;
    out.options = { ...out.options, cheatChance: st.opts.cheatChance, houseBias: st.opts.houseBias, houseWatch: st.opts.houseWatch };
    out.asks = all<any>(db, 'SELECT * FROM tavern_asks WHERE world_id = ? AND table_id = ? ORDER BY created_at DESC LIMIT 40', row.world_id, row.id).map(askOut);
    out.coin = all<any>(db, 'SELECT seat, who, cp, reason, at FROM tavern_coin WHERE world_id = ? AND table_id = ? ORDER BY at DESC, rowid DESC LIMIT 60', row.world_id, row.id);
  } else if (v.accountId) {
    out.asks = all<any>(db, "SELECT * FROM tavern_asks WHERE world_id = ? AND table_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 20", row.world_id, row.id, v.accountId).map((a) => {
      const x = askOut(a);
      // A player learns what they rolled and the public outcome, never the other side's roll or whether the House noticed.
      return { id: x.id, kind: x.kind, target: x.target, round: x.round, roll: x.roll, note: x.note, outcome: x.kind === 'cheat' ? (x.status === 'pending' ? 'waiting' : x.status) : x.outcome === 'caught' ? 'caught' : x.outcome === 'noticed' ? 'noticed' : 'nothing', status: x.status, at: x.at };
    });
  }
  return out;
}
const askOut = (a: any) => ({ id: a.id, kind: a.kind, accountId: a.account_id, seat: a.seat, target: a.target, round: a.round, roll: a.roll, against: a.against, outcome: a.outcome, note: a.note, status: a.status, noticed: !!a.noticed, at: a.created_at });

/** The table display (the players' screen): built for an anonymous player, whoever asks. */
function screenView(db: DB, row: TableRow) {
  const t = tableView(db, row, { gm: false, accountId: null });
  return { id: t.id, name: t.name, status: t.status, game: { name: t.game.name, summary: t.game.summary, rules: t.game.rules, mode: t.game.mode, rounds: t.game.rounds, dice: t.game.dice, cards: t.game.cards, wheel: t.game.wheel, weights: t.game.weights }, shoe: t.shoe, round: t.round, phase: t.phase, potCp: t.potCp, pending: t.pending, deadline: t.deadline, turnSecs: t.turnSecs, seats: t.seats.map(({ history, ...s }: any) => ({ ...s, last: history[history.length - 1] ?? null })), result: t.result, log: t.log.slice(-8) };
}

// ---- the feature ------------------------------------------------------------------------------------------------------

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  const { db, hub } = d;
  const W = (res: Response) => ctx(res).world.id as string;
  const S = (res: Response) => settings(res);
  const viewerOf = (res: Response): Viewer => ({ gm: isGM(res), accountId: me(res) });
  const need = (res: Response) => { if (!isOn(S(res))) throw new HttpError(403, 'Tavern Games is off in this world: the GM turns it on under House rules'); };
  const guestNo = (res: Response) => { if (ctx(res).viewer.role === 'guest') throw new HttpError(403, 'Guests only watch'); };
  r.use((_req, res, next) => { guestNo(res); next(); });

  const changed = (row: Pick<TableRow, 'id' | 'world_id'>) => hub.emit(row.world_id, 'tavern', { id: row.id }, everyone);
  const gmChanged = (w: string, id: string) => hub.emit(w, 'tavern-gm', { id }, gmOnly);
  const coinChanged = (w: string, owner: string) => hub.emit(w, 'coin', { owner, balance: balance(db, w, owner) }, owner === 'party' ? (v) => v.role === 'gm' || v.role === 'player' : gmAnd(owner));

  const rowOf = (w: string, tid: string): TableRow => {
    const t = one<TableRow>(db, 'SELECT * FROM tavern_tables WHERE id = ? AND world_id = ?', tid, w);
    if (!t) throw new HttpError(404, 'No such table');
    return t;
  };

  /** Money for the coin that moved: ledger rows for players (or the party pouch), purses for NPCs, the House's book. */
  function persistCoin(w: string, row: TableRow, st: State, coin: CoinMove[]): Set<string> {
    const owners = new Set<string>();
    for (const c of coin) {
      if (!c.cp) continue;
      const s = st.seats.find((x) => x.id === c.seat);
      if (!s) continue;
      let ledgerId: string | null = null;
      let who = 'house';
      if (s.kind === 'player' && s.accountId) {
        const owner = purseOwner(s);
        ledgerId = newId('led_');
        const note = `${c.reason}${owner === 'party' ? ` (${s.name}, from the party pouch)` : ''} at ${row.name}`.slice(0, 200);
        run(db, `INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'approved')`, ledgerId, w, owner, c.cp, note, s.accountId, now());
        owners.add(owner);
        who = owner;
      } else if (s.kind === 'npc' && s.npcId) {
        run(db, 'UPDATE tavern_npcs SET purse_cp = MAX(0, purse_cp + ?), updated_at = ? WHERE id = ? AND world_id = ?', c.cp, now(), s.npcId, w);
        who = s.npcId;
      }
      run(db, 'INSERT INTO tavern_coin (id, world_id, table_id, seat, who, cp, reason, ledger_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', newId('tvc_'), w, row.id, s.id, who, c.cp, c.reason.slice(0, 200), ledgerId, now());
    }
    return owners;
  }

  const deadlineKey = (st: State) => (st.phase === 'bet' ? `${st.round}:bet:${st.bet?.toAct[0] ?? ''}:${st.bet?.raises ?? 0}` : `${st.round}:${st.phase}`);

  /**
   * One change to a table, in a transaction: read it fresh (purses too), let `fn` make the move with the table's rng,
   * write the state, the coin and the timer. Events and the wrap-up go out after.
   */
  function commit(w: string, tid: string, fn: (row: TableRow, def: GameDef, st: State, rng: ReturnType<typeof makeRng>) => Applied | null, by: string | null, status?: TableRow['status']) {
    const out = tx(db, () => {
      const row = rowOf(w, tid);
      const def: GameDef = JSON.parse(row.def);
      const st: State = JSON.parse(row.state);
      refreshPurses(db, w, st);
      const rng = makeRng(row.seed, row.rng_n);
      const a = fn(row, def, st, rng);
      if (!a) return null;
      trimLog(a.state);
      const owners = persistCoin(w, row, a.state, a.coin);
      const next: TableRow['status'] = a.state.phase === 'done' ? 'done' : status ?? row.status;
      // The turn timer: a fresh one when the step changes and a player must act.
      let deadline = row.deadline, key = row.deadline_key;
      const waitsOnPlayer = pending(a.state).some((id) => a.state.seats.find((s) => s.id === id)?.control === 'player');
      if (next !== 'playing' || !a.state.opts.turnSecs || !waitsOnPlayer) { deadline = null; key = null; }
      else if (deadlineKey(a.state) !== key) { key = deadlineKey(a.state); deadline = new Date(Date.now() + a.state.opts.turnSecs * 1000).toISOString(); }
      run(db, 'UPDATE tavern_tables SET state = ?, rng_n = ?, status = ?, deadline = ?, deadline_key = ?, version = version + 1, updated_at = ? WHERE id = ?', JSON.stringify(a.state), rng.n, next, deadline, key, now(), row.id);
      // A finished game lets its gamblers go (Play again seats them again).
      if (next === 'done') run(db, 'UPDATE tavern_npcs SET table_id = NULL WHERE world_id = ? AND table_id = ?', w, row.id);
      return { row: { ...row, status: next }, def, st: a.state, a, owners, wasDone: row.status === 'done' };
    });
    if (!out) return null;
    for (const o of out.owners) coinChanged(w, o);
    changed(out.row);
    if (out.a.lines.some((l) => l.gm) || out.a.coin.length) gmChanged(w, tid);
    if (out.st.phase === 'done' && !out.wasDone) wrapUp(w, out.row, out.def, out.st, by);
    return out;
  }

  /** A finished game: a result row (the session log reads it), a line in table chat, and Minerva's notes. Never breaks the game. */
  function wrapUp(w: string, row: TableRow, def: GameDef, st: State, by: string | null) {
    try {
      // Coin that changed hands: everything paid in (pot games), or everything staked and won back (house games).
      const moved = def.mode === 'pot' ? st.seats.reduce((a, s) => a + s.betCp + s.feesCp, 0) : st.seats.reduce((a, s) => a + s.betCp, 0);
      const winners = Object.entries(st.result?.payouts ?? {}).map(([id, cp]) => `${st.seats.find((s) => s.id === id)?.name ?? 'someone'} (${coinText(cp)})`);
      const summary = `At ${row.name}: ${def.name}${winners.length ? `, won by ${winners.join(' and ')}` : ''}.${st.houseCp > 0 && def.mode === 'house' ? ` The House came out ${coinText(st.houseCp)} ahead.` : ''}`.slice(0, 400);
      const caught = st.seats.filter((s) => s.status === 'caught').map((s) => s.name);
      const cheats = st.seats.filter((s) => s.cheats > 0 && s.status !== 'caught').map((s) => `${s.name} (${s.cheats} loaded ${s.cheats === 1 ? 'roll' : 'rolls'})`);
      const pub = `${summary}${caught.length ? ` ${caught.join(' and ')} ${caught.length > 1 ? 'were' : 'was'} caught cheating.` : ''}`;
      const gmSum = `${pub}${cheats.length ? ` Cheated unseen: ${cheats.join(', ')}.` : ''} The House net: ${coinText(st.houseCp)}.`;
      run(db, 'INSERT INTO tavern_results (id, world_id, table_id, table_name, game_name, summary, gm_summary, moved_cp, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', newId('tvr_'), w, row.id, row.name, def.name, pub, gmSum, Number(moved) || 0, now());
      audit(db, w, by, 'tavern.game_over', gmSum);
      try { postChat(d, w, 'table', row.created_by, 'gm', `🎲 ${pub}`); } catch { /* no session running */ }
      try { if (minervaState(db, w).enabled) memoryLog(d, w, { text: `Tavern game: ${gmSum}`.slice(0, 1900), about: row.name }, null); } catch { /* Minerva off */ }
    } catch (err) { console.error('tavern: wrap-up failed', err); }
  }

  // ---- the NPCs' turns and the timer --------------------------------------------------------------------------------

  const driving = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

  /** Play every automated NPC whose move it is (and timed-out players), until the table waits on a person. */
  function drive(w: string, tid: string): Promise<void> {
    const cur = driving.get(tid);
    if (cur) { again.add(tid); return cur; }
    const p = (async () => {
      try {
        for (let guard = 0; guard < 2000; guard++) {
          again.delete(tid);
          const row = one<TableRow>(db, 'SELECT * FROM tavern_tables WHERE id = ? AND world_id = ?', tid, w);
          if (!row || row.status !== 'playing') return;
          const def: GameDef = JSON.parse(row.def);
          const st: State = JSON.parse(row.state);
          refreshPurses(db, w, st);
          const pend = pending(st);
          // A player who ran out of time: the safe move (bank, stand, check or fold, sit out).
          if (row.deadline && Date.parse(row.deadline) <= Date.now()) {
            const late = pend.filter((id) => st.seats.find((s) => s.id === id)?.control === 'player');
            if (late.length) {
              const done = commit(w, tid, (_r, df, s0, rng) => {
                let s = s0; const coin: CoinMove[] = []; const lines: Applied['lines'] = [];
                for (const id of late) {
                  const legal = legalMoves(df, s, id);
                  const m = legal.find((x) => x.type === 'bank') ?? legal.find((x) => x.type === 'call' && (s.bet?.current ?? 0) <= (s.seats.find((y) => y.id === id)?.roundCp ?? 0)) ?? legal.find((x) => x.type === 'fold') ?? legal.find((x) => x.type === 'sit') ?? legal.find((x) => x.type === 'roll');
                  if (!m) continue;
                  const a = apply(df, s, id, m, rng);
                  s = a.state; coin.push(...a.coin); lines.push(...a.lines);
                  s.log.push({ round: s.round, seat: id, text: `${s.seats.find((y) => y.id === id)?.name} ran out of time.` });
                }
                return lines.length ? { state: s, coin, lines } : null;
              }, null);
              if (done) continue;
              run(db, 'UPDATE tavern_tables SET deadline = NULL, deadline_key = NULL WHERE id = ?', tid);
            }
          }
          const auto = pend.filter((id) => st.seats.find((s) => s.id === id)?.control === 'auto');
          if (!auto.length) { if (!again.has(tid)) return; continue; }
          const rng = makeRng(`${row.seed}:brains`, row.rng_n);
          const { decisions, rejected } = await decide(d, def, st, auto, rng, !!row.use_models);
          if (rejected.length) commit(w, tid, (_r, _df, s0) => { const s = s0; s.log.push({ round: s.round, gm: true, text: `A model answer was not a legal move and was ignored: ${rejected.join('; ')}`.slice(0, 300) }); return { state: s, coin: [], lines: [] }; }, null);
          let applied = 0;
          for (const dcs of decisions) {
            const fresh = one<TableRow>(db, 'SELECT status, version FROM tavern_tables WHERE id = ?', tid);
            if (!fresh || fresh.status !== 'playing') return;
            const ok = commit(w, tid, (_r, df, s0, r2) => {
              if (!isLegal(df, s0, dcs.seat, dcs.move)) return null;
              const a = apply(df, s0, dcs.seat, dcs.move, r2);
              const s = a.state;
              const seat = s.seats.find((x) => x.id === dcs.seat)!;
              s.log.push({ round: s.round, seat: dcs.seat, gm: true, text: `${seat.name} (${TEMPERAMENT_LABEL[seat.temperament ?? 'steady'].toLowerCase()}) chose "${dcs.note}" (${dcs.source === 'arbiter' ? 'the Arbiter' : dcs.source === 'model' ? 'the small model' : 'the rule'}).` });
              return a;
            }, null);
            if (ok) applied++;
            if (ok && row.pace > 0) await sleep(row.pace * 1000);
          }
          if (!applied) return;
        }
      } catch (err) { console.error('tavern: an NPC turn failed', err); } finally { driving.delete(tid); }
    })();
    driving.set(tid, p);
    return p;
  }
  const kick = async (w: string, tid: string, wait: boolean) => { const p = drive(w, tid); if (wait) await p; };
  const waitQ = (req: any) => req.query?.wait === '1' || req.query?.wait === 'true';

  // ---- reads ----------------------------------------------------------------------------------------------------------

  r.get('/config', (_req, res) => {
    const s = S(res);
    const c = cfg(s);
    const games = c.on ? gamesFor(db, W(res)).map((g) => gameOut(g.def, g.source, g.pack)) : [];
    res.json({ ...c, games, temperaments: TEMPERAMENTS.map((t) => ({ id: t, label: TEMPERAMENT_LABEL[t] })), tiers: TIERS.map((t) => ({ id: t, label: TIER_LABEL[t] })), ...(isGM(res) ? { limits: { npcs: LIMITS.npcs, seats: LIMITS.seats } } : {}) });
  });

  r.get('/tables', (req, res) => {
    need(res);
    const w = W(res);
    const v = viewerOf(res);
    const rows = all<TableRow>(db, `SELECT * FROM tavern_tables WHERE world_id = ? ${req.query.all ? '' : "AND (status != 'done' OR updated_at > ?)"} ORDER BY created_at DESC LIMIT 40`, w, ...(req.query.all ? [] : [new Date(Date.now() - 6 * 3600_000).toISOString()]));
    const list = rows.map((row) => tableView(db, row, v)).filter((t) => v.gm || t.mySeats.length || (t.open && t.status === 'setup'));
    res.json({ tables: list, config: cfg(S(res)) });
  });

  r.get('/tables/:tid', async (req, res) => {
    need(res);
    const row = rowOf(W(res), String(req.params.tid));
    const v = viewerOf(res);
    if (row.status === 'playing' && row.deadline && Date.parse(row.deadline) <= Date.now()) {
      // A turn ran out with nobody calling: move on now (the timer loop does the same every few seconds).
      const p = drive(row.world_id, row.id);
      if (waitQ(req)) await p;
    }
    const t = tableView(db, rowOf(row.world_id, row.id), v);
    if (!v.gm && !t.mySeats.length && !(t.open && t.status === 'setup') && !t.onScreen) throw new HttpError(404, 'No such table');
    res.json(t);
  });

  /** What Minerva and the player helper read: every table in a few lines (each viewer's own view). */
  r.get('/status', (_req, res) => {
    need(res);
    const w = W(res);
    const v = viewerOf(res);
    const rows = all<TableRow>(db, "SELECT * FROM tavern_tables WHERE world_id = ? AND status != 'done' ORDER BY created_at DESC LIMIT 10", w);
    const tables = rows.map((row) => tableView(db, row, v)).filter((t) => v.gm || t.mySeats.length || (t.open && t.status === 'setup'));
    const lines = tables.map((t) => {
      const turn = t.pending.map((id: string) => t.seats.find((s: any) => s.id === id)?.name).filter(Boolean);
      const board = t.seats.filter((s: any) => s.kind !== 'house' || t.game.mode === 'pot').map((s: any) => `${s.name}${s.you ? ' (you)' : ''} ${s.total}${s.hand && s.hand.value !== null ? ` [hand ${s.hand.faces.join(',')} = ${s.hand.value}${s.hand.done ? ', done' : ''}${s.hand.bustPct !== undefined ? `, ${s.hand.bustPct}% chance to bust on the next ${t.game.cards ? 'card' : 'roll'}` : ''}${s.hand.pickLabel ? `, on ${s.hand.pickLabel}` : ''}]` : s.hand?.faces?.some((f: unknown) => f !== null) ? ` [shows ${s.hand.faces.filter((f: unknown) => f !== null).join(',')}]` : ''}${s.status !== 'in' ? ` (${s.status})` : ''}${v.gm && s.temperament ? ` {${s.temperament}, purse ${coinText(s.purseCp ?? 0)}}` : ''}`).join('; ');
      const mine = t.mySeats.flatMap((id: string) => (t.moves[id] ?? []).map((m: any) => m.label));
      return `${t.name} (${t.id}): ${t.game.name}, ${t.status}${t.status === 'playing' ? `, round ${t.round} of ${t.game.rounds}` : ''}. Pot ${coinText(t.potCp)}. ${board}.${turn.length ? ` Waiting on: ${turn.join(', ')}.` : ''}${mine.length ? ` Your moves: ${mine.join(' | ')}.` : ''}${t.game.odds ? ` Odds: ${t.game.odds.note} ${t.game.odds.lines.map((l: any) => `${l.label} pays ${l.x}x, ${l.chancePct}%`).join('; ')}.` : ''}${t.result ? ` ${t.result.text}` : ''}`;
    });
    const recent = all<any>(db, 'SELECT table_name, summary, gm_summary, at FROM tavern_results WHERE world_id = ? ORDER BY at DESC LIMIT 5', w).map((x) => `${x.at.slice(0, 16)} ${v.gm ? x.gm_summary : x.summary}`);
    res.json({ text: [lines.length ? lines.join('\n') : 'No tavern game is running.', recent.length ? `Recent games:\n${recent.join('\n')}` : ''].filter(Boolean).join('\n\n'), tables: tables.map((t) => ({ id: t.id, name: t.name, game: t.game.name, status: t.status, round: t.round, potCp: t.potCp })), games: gamesFor(db, w).map((g) => ({ id: g.def.id, name: g.def.name, summary: g.def.summary })) });
  });

  /** The players' screen: tables the GM put on it, public view only. */
  r.get('/screen', (_req, res) => {
    if (!isOn(S(res))) { res.json({ tables: [] }); return; }
    const rows = all<TableRow>(db, "SELECT * FROM tavern_tables WHERE world_id = ? AND on_screen = 1 AND (status != 'done' OR updated_at > ?) ORDER BY updated_at DESC LIMIT 2", W(res), new Date(Date.now() - 30 * 60_000).toISOString());
    res.json({ tables: rows.map((row) => screenView(db, row)) });
  });

  r.get('/results', (_req, res) => {
    need(res);
    const gm = isGM(res);
    res.json(all<any>(db, 'SELECT id, table_id, table_name, game_name, summary, gm_summary, moved_cp, at FROM tavern_results WHERE world_id = ? ORDER BY at DESC LIMIT 50', W(res)).map((x) => ({ id: x.id, tableId: x.table_id, table: x.table_name, game: x.game_name, summary: gm ? x.gm_summary : x.summary, movedCp: x.moved_cp, at: x.at })));
  });

  // ---- the world's own games (GM) ---------------------------------------------------------------------------------------

  r.get('/games', requireGM, (_req, res) => { need(res); res.json(gamesFor(db, W(res)).map((g) => gameOut(g.def, g.source, g.pack))); });
  r.post('/games', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const b = req.body ?? {};
    let raw: any = b.def ?? b;
    if (b.copy) {
      const src = gamesFor(db, w).find((g) => g.def.id === b.copy);
      if (!src) throw new HttpError(404, 'No such game to copy');
      raw = { ...src.def, ...(b.changes ?? {}), id: b.id ?? `${src.def.id}-copy`.slice(0, 40), name: b.name ?? `${src.def.name} (copy)` };
    }
    let def: GameDef;
    try { def = parseGame(raw); } catch (e: any) { throw new HttpError(400, e.message); }
    const taken = gamesFor(db, w).find((g) => g.def.id === def.id);
    if (taken) throw new HttpError(409, taken.source === 'world' ? `You already have a game called ${def.id}: change it with PUT` : `${def.id} is a built-in game's id: pick another`);
    if (all<any>(db, 'SELECT 1 FROM tavern_games WHERE world_id = ?', w).length >= 40) throw new HttpError(400, 'A world holds up to 40 games of its own');
    run(db, 'INSERT INTO tavern_games (world_id, id, def, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', w, def.id, JSON.stringify(def), now(), now());
    audit(db, w, me(res), 'tavern.game_add', def.name);
    res.status(201).json(def);
  });
  r.put('/games/:gid', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    if (!one(db, 'SELECT 1 FROM tavern_games WHERE world_id = ? AND id = ?', w, String(req.params.gid))) throw new HttpError(404, 'Only your own games can be changed: copy a built-in one first');
    let def: GameDef;
    try { def = parseGame({ ...(req.body?.def ?? req.body ?? {}), id: String(req.params.gid) }); } catch (e: any) { throw new HttpError(400, e.message); }
    run(db, 'UPDATE tavern_games SET def = ?, updated_at = ? WHERE world_id = ? AND id = ?', JSON.stringify(def), now(), w, def.id);
    res.json(def);
  });
  r.delete('/games/:gid', requireGM, (req, res) => {
    need(res);
    if (!run(db, 'DELETE FROM tavern_games WHERE world_id = ? AND id = ?', W(res), String(req.params.gid))) throw new HttpError(404, 'No such game of your own');
    res.json({ ok: true });
  });

  // ---- the regulars: NPC gamblers (GM) ----------------------------------------------------------------------------------

  const npcOut = (n: NpcRow) => ({ id: n.id, name: n.name, blurb: n.blurb, portrait: n.portrait, tier: n.tier, purseCp: n.purse_cp, temperament: n.temperament, sleight: n.sleight, tell: n.tell, personId: n.person_id, tableId: n.table_id, updatedAt: n.updated_at });
  const cleanNpc = (b: any, base?: NpcRow) => {
    const name = typeof b.name === 'string' ? b.name.trim().slice(0, 60) : base?.name ?? '';
    if (!name) throw new HttpError(400, 'A gambler needs a name');
    const temperament = b.temperament === undefined ? base?.temperament ?? 'steady' : (TEMPERAMENTS as readonly string[]).includes(b.temperament) ? b.temperament : (() => { throw new HttpError(400, `temperament must be one of ${TEMPERAMENTS.join(', ')}`); })();
    const tier = b.tier === undefined ? base?.tier ?? 'commoner' : (TIERS as readonly string[]).includes(b.tier) ? b.tier : (() => { throw new HttpError(400, `tier must be one of ${TIERS.join(', ')}`); })();
    const purse = b.purseCp === undefined && b.purse === undefined ? base?.purse_cp ?? 2000 : parseCoin(b.purseCp ?? b.purse);
    if (purse === null || purse > LIMITS.cp * 10) throw new HttpError(400, 'purse must be an amount like 25 gp or 2500 (copper)');
    const sleight = b.sleight === undefined ? base?.sleight ?? 0 : Math.round(Number(b.sleight));
    if (!Number.isFinite(sleight) || sleight < -5 || sleight > 15) throw new HttpError(400, 'sleight must be a bonus from -5 to 15');
    const portrait = typeof b.portrait === 'string' ? (/^https?:\/\/\S+$/.test(b.portrait.trim()) || !b.portrait.trim() ? b.portrait.trim().slice(0, 500) : (() => { throw new HttpError(400, 'portrait must be an http(s) picture link'); })()) : base?.portrait ?? '';
    return { name, blurb: typeof b.blurb === 'string' ? b.blurb.trim().slice(0, 300) : base?.blurb ?? '', portrait, tier: tier as Tier, purse_cp: purse, temperament: temperament as Temperament, sleight, tell: typeof b.tell === 'string' ? b.tell.trim().slice(0, 200) : base?.tell ?? '', person_id: typeof b.personId === 'string' ? b.personId : base?.person_id ?? null };
  };
  const insertNpc = (w: string, n: ReturnType<typeof cleanNpc>): NpcRow => {
    const row: NpcRow = { id: newId('tvn_'), world_id: w, ...n, table_id: null, created_at: now(), updated_at: now() };
    run(db, 'INSERT INTO tavern_npcs (id, world_id, name, blurb, portrait, tier, purse_cp, temperament, sleight, tell, person_id, table_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, w, row.name, row.blurb, row.portrait, row.tier, row.purse_cp, row.temperament, row.sleight, row.tell, row.person_id, null, row.created_at, row.updated_at);
    return row;
  };
  const fromDraft = (g: ReturnType<typeof genNpc>) => ({ name: g.name, blurb: g.blurb, portrait: '', tier: g.tier, purse_cp: g.purseCp, temperament: g.temperament, sleight: g.sleight, tell: g.tell, person_id: null });
  const npcRow = (w: string, nid: string) => { const n = one<NpcRow>(db, 'SELECT * FROM tavern_npcs WHERE id = ? AND world_id = ?', nid, w); if (!n) throw new HttpError(404, 'No such gambler'); return n; };

  r.get('/npcs', requireGM, (_req, res) => { need(res); res.json(all<NpcRow>(db, 'SELECT * FROM tavern_npcs WHERE world_id = ? ORDER BY name', W(res)).map(npcOut)); });
  r.post('/npcs', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const b = req.body ?? {};
    if (all<any>(db, 'SELECT 1 FROM tavern_npcs WHERE world_id = ?', w).length >= 200) throw new HttpError(400, 'A world keeps up to 200 gamblers');
    // From a person in the library: their name and role.
    if (typeof b.personId === 'string' && !b.name) {
      const p = one<any>(db, 'SELECT name, role FROM people WHERE id = ? AND world_id = ?', b.personId, w);
      if (!p) throw new HttpError(404, 'No such person');
      b.name = p.name; b.blurb = b.blurb ?? p.role;
    }
    res.status(201).json(npcOut(insertNpc(w, cleanNpc(b))));
  });
  r.post('/npcs/generate', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const b = req.body ?? {};
    const n = Math.max(1, Math.min(10, Math.round(Number(b.count ?? 4)) || 4));
    const tier = b.tier && (TIERS as readonly string[]).includes(b.tier) ? (b.tier as Tier) : undefined;
    const rng = makeRng(randomBytes(8).toString('hex'));
    const made = Array.from({ length: n }, () => insertNpc(w, fromDraft(genNpc(rng, tier))));
    res.status(201).json(made.map(npcOut));
  });
  r.put('/npcs/:nid', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const base = npcRow(w, String(req.params.nid));
    const n = cleanNpc(req.body ?? {}, base);
    run(db, 'UPDATE tavern_npcs SET name = ?, blurb = ?, portrait = ?, tier = ?, purse_cp = ?, temperament = ?, sleight = ?, tell = ?, person_id = ?, updated_at = ? WHERE id = ?', n.name, n.blurb, n.portrait, n.tier, n.purse_cp, n.temperament, n.sleight, n.tell, n.person_id, now(), base.id);
    if (n.purse_cp !== base.purse_cp) run(db, 'INSERT INTO tavern_coin (id, world_id, table_id, seat, who, cp, reason, ledger_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)', newId('tvc_'), w, '', '', base.id, n.purse_cp - base.purse_cp, `The GM set ${n.name}'s purse to ${coinText(n.purse_cp)}`, now());
    res.json(npcOut(npcRow(w, base.id)));
  });
  r.delete('/npcs/:nid', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const n = npcRow(w, String(req.params.nid));
    if (n.table_id && one(db, "SELECT 1 FROM tavern_tables WHERE id = ? AND status IN ('playing', 'paused')", n.table_id)) throw new HttpError(409, `${n.name} is at a table that is playing: take them off it first`);
    run(db, 'DELETE FROM tavern_npcs WHERE id = ?', n.id);
    res.json({ ok: true });
  });

  // ---- setting up a table (GM) ------------------------------------------------------------------------------------------

  const cleanOpts = (b: any, base: Options): Options => {
    const o = { ...base };
    const n = (v: unknown, lo: number, hi: number, at: string) => { const x = Math.round(Number(v)); if (!Number.isFinite(x) || x < lo || x > hi) throw new HttpError(400, `${at} must be from ${lo} to ${hi}`); return x; };
    const cp = (v: unknown, at: string) => (v === null || v === '' ? null : (() => { const x = parseCoin(v); if (x === null || x < 1) throw new HttpError(400, `${at} must be an amount like 50 gp, or empty for none`); return x; })());
    if (b.rakePct !== undefined) o.rakePct = n(b.rakePct, 0, 50, 'rakePct');
    if (b.tableLimitCp !== undefined || b.tableLimit !== undefined) o.tableLimitCp = cp(b.tableLimitCp ?? b.tableLimit, 'tableLimit');
    if (b.maxBetCp !== undefined || b.maxBet !== undefined) o.maxBetCp = cp(b.maxBetCp ?? b.maxBet, 'maxBet');
    if (b.cheating !== undefined) o.cheating = !!b.cheating;
    if (b.cheatChance !== undefined) o.cheatChance = n(b.cheatChance, 0, 100, 'cheatChance');
    if (b.houseBias !== undefined) o.houseBias = n(b.houseBias, 0, 50, 'houseBias');
    if (b.turnSecs !== undefined) o.turnSecs = b.turnSecs ? n(b.turnSecs, 10, 600, 'turnSecs') : 0;
    if (b.tellDc !== undefined) o.tellDc = n(b.tellDc, 5, 30, 'tellDc');
    if (b.houseWatch !== undefined) o.houseWatch = n(b.houseWatch, -5, 15, 'houseWatch');
    if (b.tableDice !== undefined) o.tableDice = !!b.tableDice;
    return o;
  };
  /** A game by id, with the table's own numbers on top (buy-in, rounds, stakes...). */
  const gameWith = (w: string, gid: unknown, changes: any): GameDef => {
    const g = gamesFor(db, w).find((x) => x.def.id === gid);
    if (!g) throw new HttpError(400, `No game called ${String(gid).slice(0, 40)}: pick one from the list`);
    if (!changes || typeof changes !== 'object') return g.def;
    const merged: any = { ...g.def };
    for (const k of ['buyInCp', 'anteCp', 'rounds', 'tie', 'allSameX'] as const) if (changes[k] !== undefined) merged[k] = changes[k];
    if (changes.buyIn !== undefined) merged.buyInCp = parseCoin(changes.buyIn) ?? changes.buyIn;
    if (changes.stake && merged.stake) merged.stake = { ...merged.stake, ...changes.stake };
    if (changes.reroll && merged.reroll) merged.reroll = { ...merged.reroll, ...changes.reroll };
    if (changes.push && merged.push) merged.push = { ...merged.push, ...changes.push };
    if (changes.cards && merged.cards) merged.cards = { ...merged.cards, ...changes.cards };
    try { return parseGame(merged); } catch (e: any) { throw new HttpError(400, e.message); }
  };

  const playerName = (w: string, aid: string) => names(db, w)[aid] ?? 'A player';
  const nextSeatId = (st: State) => `s${st.seats.reduce((m, s) => Math.max(m, Number(s.id.slice(1)) || 0), 0) + 1}`;

  function seatFor(w: string, st: State, b: any, gm: boolean, caller: string, s0: WorldSettings): Seat {
    if (st.seats.filter((s) => s.kind !== 'house').length >= LIMITS.seats) throw new HttpError(400, `A table seats up to ${LIMITS.seats}`);
    const kind = b.kind === 'npc' || b.npcId || b.npc ? 'npc' : 'player';
    if (kind === 'player') {
      const aid = gm ? (typeof b.accountId === 'string' ? b.accountId : null) : caller;
      if (!aid || !memberIds(db, w, ['player']).includes(aid)) throw new HttpError(400, 'Pick a player of this world');
      if (st.seats.some((s) => s.accountId === aid)) throw new HttpError(409, `${playerName(w, aid)} already has a seat here`);
      const payFrom = b.payFrom === 'party' ? 'party' : 'self';
      if (payFrom === 'party' && !cfg(s0).partyPouch) throw new HttpError(403, 'Playing from the party pouch is off in this world');
      return newSeat({ id: nextSeatId(st), kind: 'player', name: playerName(w, aid), accountId: aid, control: 'player', payFrom, sleight: 0 });
    }
    if (!gm) throw new HttpError(403, 'Only the GM seats gamblers');
    if (st.seats.filter((s) => s.kind === 'npc').length >= LIMITS.npcs) throw new HttpError(400, `A table has up to ${LIMITS.npcs} NPC gamblers`);
    let n: NpcRow;
    if (typeof b.npcId === 'string') {
      n = npcRow(w, b.npcId);
      if (st.seats.some((s) => s.npcId === n.id)) throw new HttpError(409, `${n.name} is already at this table`);
      if (n.table_id && n.table_id !== b.tableId && one(db, "SELECT 1 FROM tavern_tables WHERE id = ? AND status IN ('setup', 'playing', 'paused')", n.table_id)) throw new HttpError(409, `${n.name} is at another table: move them with Swap`);
    } else n = insertNpc(w, cleanNpc(b.npc ?? b));
    return newSeat({ id: nextSeatId(st), kind: 'npc', name: n.name, blurb: n.blurb, portrait: n.portrait, npcId: n.id, control: b.control === 'gm' ? 'gm' : 'auto', temperament: n.temperament, sleight: n.sleight, purseCp: n.purse_cp });
  }

  /** Set up a table (and start it when asked). Returns its id. */
  async function createTable(res: Response, b: any, wait: boolean): Promise<string> {
    const w = W(res);
    const def = gameWith(w, b.game, b.changes);
    const opts = cleanOpts(b.options ?? {}, { ...newState(def, []).opts, cheating: cfg(S(res)).cheating });
    const st = newState(def, [], opts);
    const seed = typeof b.seed === 'string' && b.seed.trim() ? b.seed.trim().slice(0, 80) : randomBytes(12).toString('hex');
    const tid = newId('tvt_');
    const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 60) : `${def.name} table`;
    const pace = Math.max(0, Math.min(3, Math.round(Number(b.pace ?? 0)) || 0));
    // Seats given at once: players by account id (or 'all'), gamblers by roster id, or a number of new ones.
    const pids: string[] = b.players === 'all' ? memberIds(db, w, ['player']) : Array.isArray(b.players) ? b.players.filter((x: unknown) => typeof x === 'string') : [];
    for (const aid of pids) st.seats.splice(st.seats.length - (st.seats.at(-1)?.kind === 'house' ? 1 : 0), 0, seatFor(w, st, { accountId: aid, payFrom: b.payFrom }, true, me(res), S(res)));
    const npcIds: string[] = Array.isArray(b.npcs) ? b.npcs.filter((x: unknown) => typeof x === 'string') : [];
    const fill = Math.max(0, Math.min(LIMITS.npcs - npcIds.length, Math.round(Number(b.fill ?? 0)) || 0));
    if (fill) {
      const rng = makeRng(`${seed}:npcs`);
      // Regulars who are free and can cover the game's first coin, the longest idle first.
      const need0 = Math.max(1, def.buyInCp + def.anteCp, def.stake?.minCp ?? 0);
      const free = all<NpcRow>(db, "SELECT * FROM tavern_npcs WHERE world_id = ? AND purse_cp >= ? AND (table_id IS NULL OR table_id NOT IN (SELECT id FROM tavern_tables WHERE status IN ('setup', 'playing', 'paused'))) ORDER BY updated_at", w, need0).filter((n) => !npcIds.includes(n.id));
      for (let i = 0; i < fill; i++) {
        if (free[i]) npcIds.push(free[i].id);
        else npcIds.push(insertNpc(w, fromDraft(genNpc(rng, b.tier && (TIERS as readonly string[]).includes(b.tier) ? b.tier : undefined))).id);
      }
    }
    const control = b.mode === 'gm' ? 'gm' : 'auto';
    for (const nid of npcIds) st.seats.splice(st.seats.length - (st.seats.at(-1)?.kind === 'house' ? 1 : 0), 0, seatFor(w, st, { npcId: nid, control }, true, me(res), S(res)));
    tx(db, () => {
      run(db, 'INSERT INTO tavern_tables (id, world_id, name, game_id, def, state, status, open, on_screen, pace, use_models, seed, rng_n, version, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)',
        tid, w, name, def.id, JSON.stringify(def), JSON.stringify(st), 'setup', b.open === false ? 0 : 1, b.onScreen ? 1 : 0, pace, b.useModels === false ? 0 : 1, seed, me(res), now(), now());
      for (const s of st.seats) if (s.npcId) run(db, 'UPDATE tavern_npcs SET table_id = ? WHERE id = ?', tid, s.npcId);
    });
    audit(db, w, me(res), 'tavern.table', `${name}: ${def.name}, ${st.seats.length} seats`);
    changed({ id: tid, world_id: w });
    if (b.start) {
      commit(w, tid, (_r, df, s0, rng) => { try { return start(df, s0, rng); } catch (e: any) { throw new HttpError(400, e.message); } }, me(res), 'playing');
      await kick(w, tid, wait);
    }
    return tid;
  }
  r.post('/tables', requireGM, async (req, res) => {
    need(res);
    const tid = await createTable(res, req.body ?? {}, waitQ(req));
    res.status(201).json(tableView(db, rowOf(W(res), tid), viewerOf(res)));
  });

  r.patch('/tables/:tid', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const row = rowOf(W(res), String(req.params.tid));
    const b = req.body ?? {};
    const sets: string[] = [], vals: unknown[] = [];
    if (typeof b.name === 'string' && b.name.trim()) { sets.push('name = ?'); vals.push(b.name.trim().slice(0, 60)); }
    if (b.open !== undefined) { sets.push('open = ?'); vals.push(b.open ? 1 : 0); }
    if (b.onScreen !== undefined) { sets.push('on_screen = ?'); vals.push(b.onScreen ? 1 : 0); }
    if (b.pace !== undefined) { sets.push('pace = ?'); vals.push(Math.max(0, Math.min(3, Math.round(Number(b.pace)) || 0))); }
    if (b.useModels !== undefined) { sets.push('use_models = ?'); vals.push(b.useModels ? 1 : 0); }
    if (sets.length) run(db, `UPDATE tavern_tables SET ${sets.join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`, ...vals, now(), row.id);
    if (b.options || (b.game && row.status === 'setup')) {
      commit(w, row.id, (_r, _df, st) => {
        if (b.options) st.opts = cleanOpts(b.options, st.opts);
        return { state: st, coin: [], lines: [] };
      }, me(res));
      if (b.game && row.status === 'setup') {
        const def = gameWith(w, b.game, b.changes);
        const st: State = JSON.parse(rowOf(w, row.id).state);
        const seats = st.seats.filter((s) => s.kind !== 'house');
        const fresh = newState(def, seats, st.opts);
        run(db, 'UPDATE tavern_tables SET def = ?, game_id = ?, state = ?, version = version + 1, updated_at = ? WHERE id = ?', JSON.stringify(def), def.id, JSON.stringify(fresh), now(), row.id);
      }
    }
    changed(row);
    res.json(tableView(db, rowOf(w, row.id), viewerOf(res)));
  });

  r.delete('/tables/:tid', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const row = rowOf(w, String(req.params.tid));
    if (row.status === 'playing' || row.status === 'paused') throw new HttpError(409, 'End the game first (End: score it or hand the money back)');
    run(db, 'UPDATE tavern_npcs SET table_id = NULL WHERE world_id = ? AND table_id = ?', w, row.id);
    run(db, 'DELETE FROM tavern_tables WHERE id = ?', row.id);
    changed(row);
    res.json({ ok: true });
  });

  // Seats: add one (GM; or a player sits down at an open table).
  r.post('/tables/:tid/seats', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const out = commit(w, String(req.params.tid), (row, _df, st) => {
      if (row.status !== 'setup') throw new HttpError(409, 'Seats are taken before the game starts (or after it ends, with Play again)');
      const s = seatFor(w, st, { ...req.body, tableId: row.id }, true, me(res), S(res));
      st.seats.splice(st.seats.length - (st.seats.at(-1)?.kind === 'house' ? 1 : 0), 0, s);
      if (s.npcId) run(db, 'UPDATE tavern_npcs SET table_id = ? WHERE id = ?', row.id, s.npcId);
      return { state: st, coin: [], lines: [] };
    }, me(res));
    res.status(201).json(tableView(db, out!.row, viewerOf(res)));
  });

  r.patch('/tables/:tid/seats/:sid', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const b = req.body ?? {};
    const sid = String(req.params.sid);
    const out = commit(w, String(req.params.tid), (row, df, st, rng) => {
      const s = st.seats.find((x) => x.id === sid);
      if (!s) throw new HttpError(404, 'No such seat');
      let a: Applied = { state: st, coin: [], lines: [] };
      if (b.control !== undefined) {
        if (s.kind !== 'npc') throw new HttpError(400, 'Only an NPC seat can be automated or run by the GM');
        s.control = b.control === 'gm' ? 'gm' : 'auto';
      }
      if (b.payFrom !== undefined && s.kind === 'player' && row.status === 'setup') s.payFrom = b.payFrom === 'party' && cfg(S(res)).partyPouch ? 'party' : 'self';
      // Swap: put another gambler from the roster in this seat (before the game, or between games).
      if (typeof b.npcId === 'string' && s.kind === 'npc') {
        if (row.status !== 'setup') throw new HttpError(409, 'Swap gamblers before the game starts');
        const n = npcRow(w, b.npcId);
        const other = n.table_id && n.table_id !== row.id ? one<TableRow>(db, "SELECT * FROM tavern_tables WHERE id = ? AND status = 'setup'", n.table_id) : null;
        if (n.table_id && n.table_id !== row.id && !other && one(db, "SELECT 1 FROM tavern_tables WHERE id = ? AND status IN ('playing', 'paused')", n.table_id)) throw new HttpError(409, `${n.name} is playing at another table`);
        // A gambler waiting at another table changes places with the one here.
        if (other) {
          const ost: State = JSON.parse(other.state);
          const os = ost.seats.find((x) => x.npcId === n.id);
          if (os && s.npcId) {
            const mine = npcRow(w, s.npcId);
            Object.assign(os, { name: mine.name, blurb: mine.blurb, portrait: mine.portrait, npcId: mine.id, temperament: mine.temperament, sleight: mine.sleight, purseCp: mine.purse_cp });
            run(db, 'UPDATE tavern_tables SET state = ?, version = version + 1, updated_at = ? WHERE id = ?', JSON.stringify(ost), now(), other.id);
            run(db, 'UPDATE tavern_npcs SET table_id = ? WHERE id = ?', other.id, mine.id);
            changed(other);
          }
        } else if (s.npcId) run(db, 'UPDATE tavern_npcs SET table_id = NULL WHERE id = ?', s.npcId);
        Object.assign(s, { name: n.name, blurb: n.blurb, portrait: n.portrait, npcId: n.id, temperament: n.temperament, sleight: n.sleight, purseCp: n.purse_cp });
        run(db, 'UPDATE tavern_npcs SET table_id = ? WHERE id = ?', row.id, n.id);
      }
      if (b.status === 'remove') {
        if (row.status !== 'setup') throw new HttpError(409, 'Once the game is on, put a seat out instead (status: out)');
        if (s.kind === 'house') throw new HttpError(400, 'The House stays');
        if (s.npcId) run(db, 'UPDATE tavern_npcs SET table_id = NULL WHERE id = ?', s.npcId);
        st.seats = st.seats.filter((x) => x.id !== sid);
      } else if (b.status === 'in' || b.status === 'paused' || b.status === 'out') {
        a = setSeatStatus(df, st, sid, b.status, rng);
      }
      return a;
    }, me(res));
    await kick(w, String(req.params.tid), waitQ(req));
    res.json(tableView(db, rowOf(w, out!.row.id), viewerOf(res)));
  });

  // Start, pause, resume, end, play again.
  r.post('/tables/:tid/start', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const out = commit(w, String(req.params.tid), (row, df, st, rng) => {
      if (row.status !== 'setup') throw new HttpError(409, 'This game has already started');
      try { return start(df, st, rng); } catch (e: any) { throw new HttpError(400, e.message); }
    }, me(res), 'playing');
    audit(db, w, me(res), 'tavern.start', out!.row.name);
    await kick(w, String(req.params.tid), waitQ(req));
    res.json(tableView(db, rowOf(w, String(req.params.tid)), viewerOf(res)));
  });
  r.post('/tables/:tid/pause', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const row = rowOf(w, String(req.params.tid));
    if (row.status !== 'playing') throw new HttpError(409, 'Only a game that is playing can be paused');
    run(db, "UPDATE tavern_tables SET status = 'paused', deadline = NULL, deadline_key = NULL, version = version + 1, updated_at = ? WHERE id = ?", now(), row.id);
    changed(row);
    res.json(tableView(db, rowOf(w, row.id), viewerOf(res)));
  });
  r.post('/tables/:tid/resume', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const row = rowOf(w, String(req.params.tid));
    if (row.status !== 'paused') throw new HttpError(409, 'This game is not paused');
    commit(w, row.id, (_r, _df, st) => ({ state: st, coin: [], lines: [] }), me(res), 'playing');
    await kick(w, row.id, waitQ(req));
    res.json(tableView(db, rowOf(w, row.id), viewerOf(res)));
  });
  r.post('/tables/:tid/end', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const refund = req.body?.refund === true;
    const out = commit(w, String(req.params.tid), (row, df, st, rng) => {
      if (row.status === 'done') throw new HttpError(409, 'This game is over');
      return endEarly(df, st, refund, rng);
    }, me(res), 'done');
    run(db, "UPDATE tavern_tables SET status = 'done', deadline = NULL WHERE id = ?", out!.row.id);
    run(db, 'UPDATE tavern_npcs SET table_id = NULL WHERE world_id = ? AND table_id = ?', w, out!.row.id);
    audit(db, w, me(res), 'tavern.end', `${out!.row.name}${refund ? ' (money back)' : ''}`);
    changed(out!.row);
    res.json(tableView(db, rowOf(w, out!.row.id), viewerOf(res)));
  });
  r.post('/tables/:tid/again', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const row = rowOf(w, String(req.params.tid));
    if (row.status !== 'done') throw new HttpError(409, 'Play again once this game is over');
    const def: GameDef = row.def ? JSON.parse(row.def) : null;
    const st: State = JSON.parse(row.state);
    const npcs = new Map(all<NpcRow>(db, 'SELECT * FROM tavern_npcs WHERE world_id = ?', w).map((n) => [n.id, n]));
    // The same people sit down again (NPCs with what is left in their purses; anyone out of coin stands up).
    const seats = st.seats.filter((s) => s.kind !== 'house' && s.status !== 'caught').map((s) => newSeat({ ...s, purseCp: s.npcId ? npcs.get(s.npcId)?.purse_cp ?? 0 : 0, status: 'in', total: 0, betCp: 0, feesCp: 0, roundCp: 0, wonCp: 0, folded: false, sitOut: false, hand: null, history: [], cheats: 0, loadedNext: false, allIn: false }))
      .filter((s) => s.kind !== 'npc' || s.purseCp > 0);
    const fresh = newState(def, seats, st.opts);
    // A card table keeps its shoe between games, like a casino: it is shuffled when the cut card comes out.
    if (def.cards && st.shoe) { fresh.shoe = st.shoe; fresh.shuffles = st.shuffles; }
    run(db, "UPDATE tavern_tables SET state = ?, status = 'setup', deadline = NULL, deadline_key = NULL, version = version + 1, updated_at = ? WHERE id = ?", JSON.stringify(fresh), now(), row.id);
    for (const s of seats) if (s.npcId) run(db, 'UPDATE tavern_npcs SET table_id = ? WHERE id = ?', row.id, s.npcId);
    changed(row);
    if (req.body?.start) {
      commit(w, row.id, (_r, df, s0, rng) => { try { return start(df, s0, rng); } catch (e: any) { throw new HttpError(400, e.message); } }, me(res), 'playing');
      await kick(w, row.id, waitQ(req));
    }
    res.json(tableView(db, rowOf(w, row.id), viewerOf(res)));
  });

  /** The GM sets a score: a seat's total, or this round's hand. */
  r.post('/tables/:tid/override', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const b = req.body ?? {};
    const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 100000 ? Number(v) : (() => { throw new HttpError(400, 'A score must be a number'); })());
    const out = commit(w, String(req.params.tid), (row, _df, st) => {
      if (row.status === 'setup') throw new HttpError(409, 'Nothing to override before the game starts');
      return override(st, String(b.seat ?? ''), { total: num(b.total), hand: num(b.hand) }, typeof b.note === 'string' ? b.note : '');
    }, me(res));
    audit(db, w, me(res), 'tavern.override', `${out!.row.name}: seat ${b.seat}`);
    res.json(tableView(db, rowOf(w, out!.row.id), viewerOf(res)));
  });

  /** The House adds coin to the pot (a sweetener for a pot game in play). */
  r.post('/tables/:tid/pot', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const cp = parseCoin(req.body?.cp ?? req.body?.amount);
    if (cp === null || cp < 1) throw new HttpError(400, 'Say how much, like 5 gp');
    const out = commit(w, String(req.params.tid), (row, df, st) => {
      if (row.status !== 'playing' && row.status !== 'paused') throw new HttpError(409, 'The game is not on');
      try { return sweeten(df, st, cp); } catch (e: any) { throw new HttpError(400, e.message); }
    }, me(res));
    audit(db, w, me(res), 'tavern.pot', `${out!.row.name}: +${coinText(cp)}`);
    res.json(tableView(db, rowOf(w, out!.row.id), viewerOf(res)));
  });

  /** The dealer shuffles the shoe now (card games, between hands). */
  r.post('/tables/:tid/shuffle', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const out = commit(w, String(req.params.tid), (_row, df, st, rng) => {
      try { return shuffleShoe(df, st, rng); } catch (e: any) { throw new HttpError(400, e.message); }
    }, me(res));
    res.json(tableView(db, rowOf(w, out!.row.id), viewerOf(res)));
  });

  /** The House calls a cocked die: a seat's dice this round are rolled again, free. */
  r.post('/tables/:tid/reroll', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const out = commit(w, String(req.params.tid), (row, df, st, rng) => {
      if (row.status !== 'playing') throw new HttpError(409, 'The game is not playing');
      try { return houseReroll(df, st, String(req.body?.seat ?? ''), rng); } catch (e: any) { throw new HttpError(400, e.message); }
    }, me(res));
    audit(db, w, me(res), 'tavern.reroll', `${out!.row.name}: seat ${req.body?.seat}`);
    await kick(w, out!.row.id, waitQ(req));
    res.json(tableView(db, rowOf(w, out!.row.id), viewerOf(res)));
  });

  // ---- playing ----------------------------------------------------------------------------------------------------------

  // A player takes a seat at an open table (or gets up again before it starts).
  r.post('/tables/:tid/join', requirePlayerOrGM, (req, res) => {
    need(res);
    const w = W(res);
    if (isGM(res)) throw new HttpError(400, 'The GM seats people from the House screen');
    if (!cfg(S(res)).playerJoin) throw new HttpError(403, 'Your GM seats people at the tables');
    const out = commit(w, String(req.params.tid), (row, _df, st) => {
      if (!row.open || row.status !== 'setup') throw new HttpError(409, 'This table is not taking seats');
      st.seats.splice(st.seats.length - (st.seats.at(-1)?.kind === 'house' ? 1 : 0), 0, seatFor(w, st, { payFrom: req.body?.payFrom }, false, me(res), S(res)));
      return { state: st, coin: [], lines: [{ round: 0, text: `${playerName(w, me(res))} takes a seat.` }] };
    }, me(res));
    res.json(tableView(db, out!.row, viewerOf(res)));
  });
  r.post('/tables/:tid/leave', requirePlayerOrGM, (req, res) => {
    need(res);
    const w = W(res);
    if (isGM(res)) throw new HttpError(400, 'The GM removes seats from the House screen');
    const out = commit(w, String(req.params.tid), (row, df, st, rng) => {
      const s = st.seats.find((x) => x.kind === 'player' && x.accountId === me(res));
      if (!s) throw new HttpError(404, 'You have no seat here');
      if (row.status === 'setup') { st.seats = st.seats.filter((x) => x.id !== s.id); return { state: st, coin: [], lines: [{ round: 0, text: `${s.name} gets up.` }] }; }
      if (row.status === 'done') throw new HttpError(409, 'This game is over');
      // Leaving a game in play forfeits what is in the pot.
      return setSeatStatus(df, st, s.id, 'out', rng);
    }, me(res));
    void kick(w, String(req.params.tid), false);
    res.json(tableView(db, out!.row, viewerOf(res)));
  });

  const parseMove = (v: any): Move => {
    if (!v || typeof v !== 'object') throw new HttpError(400, 'move is required, like { "type": "bank" }');
    switch (v.type) {
      case 'bank': case 'sit': case 'call': case 'fold': case 'double': return { type: v.type };
      case 'push': case 'roll': return { type: v.type, ...facesOf(v.faces) };
      case 'reroll': if (!Array.isArray(v.dice)) throw new HttpError(400, 'reroll needs dice: the positions of the dice to roll again, from 0'); return { type: 'reroll', dice: v.dice.map(Number), ...facesOf(v.faces) };
      case 'stake': { const cp = parseCoin(v.cp ?? v.amount); if (cp === null) throw new HttpError(400, 'stake needs an amount'); return { type: 'stake', cp, ...(typeof v.pick === 'string' ? { pick: v.pick } : {}) }; }
      case 'raise': { const cp = parseCoin(v.cp ?? v.amount); if (cp === null) throw new HttpError(400, 'raise needs an amount'); return { type: 'raise', cp }; }
      default: throw new HttpError(400, 'move.type must be bank, roll, reroll, push, double, stake, sit, call, raise or fold');
    }
  };
  /** Faces a player rolled with real dice at the table (only when the GM turned table dice on; the engine checks them). */
  const facesOf = (v: unknown): { faces?: number[] } => {
    if (v === undefined || v === null) return {};
    if (!Array.isArray(v) || v.length > 6) throw new HttpError(400, 'faces must list the faces you rolled');
    return { faces: v.map((x) => Math.round(Number(x))) };
  };

  /** A move: a player for their own seat when it is their turn; the GM for any seat (NPCs it runs, a player at the table). */
  r.post('/tables/:tid/move', requirePlayerOrGM, async (req, res) => {
    need(res);
    const w = W(res);
    const gm = isGM(res);
    const b = req.body ?? {};
    const m = parseMove(b.move);
    const out = commit(w, String(req.params.tid), (row, df, st, rng) => {
      if (row.status === 'paused') throw new HttpError(409, 'The game is paused');
      if (row.status !== 'playing') throw new HttpError(409, 'The game is not playing');
      const seat = gm ? st.seats.find((s) => s.id === b.seat) : st.seats.find((s) => s.kind === 'player' && s.accountId === me(res) && (!b.seat || s.id === b.seat));
      if (!seat) throw new HttpError(gm ? 404 : 403, gm ? 'No such seat' : 'You have no seat at this table');
      if (!gm && seat.control !== 'player') throw new HttpError(403, 'That is not your seat');
      if (!pending(st).includes(seat.id)) throw new HttpError(409, 'It is not your turn');
      if ((m as any).faces && !st.opts.tableDice) throw new HttpError(400, 'The server rolls at this table: the GM has not turned on real dice');
      if (!isLegal(df, st, seat.id, m)) throw new HttpError(400, (m as any).faces ? 'Those faces do not fit these dice' : 'That move is not allowed now');
      const a = apply(df, st, seat.id, m, rng);
      if (gm && seat.kind === 'npc') a.state.log.push({ round: a.state.round, seat: seat.id, gm: true, text: `The GM played ${seat.name}'s move.` });
      return a;
    }, me(res));
    await kick(w, String(req.params.tid), waitQ(req));
    res.json(tableView(db, rowOf(w, out!.row.id), viewerOf(res)));
  });

  /** A GM-only line in the table's log, as the change to commit. */
  const note = (st: State, text: string, seat?: string): Applied => { const l = { round: st.round, text, gm: true, ...(seat ? { seat } : {}) }; st.log.push(l); return { state: st, coin: [], lines: [l] }; };
  const mySeat = (st: State, aid: string) => st.seats.find((s) => s.kind === 'player' && s.accountId === aid && s.status === 'in');
  const bonusOf = (v: unknown) => { const n = Math.round(Number(v ?? 0)); if (!Number.isFinite(n) || n < -5 || n > 15) throw new HttpError(400, 'bonus must be your skill bonus, from -5 to 15'); return n; };
  const skillOf = (v: unknown) => (v === 'perception' ? 'Perception' : 'Insight');
  /** The d20 a player rolled at the table (the shared roll prompt's tapped face), or null to roll it here. */
  const faceOf = (v: unknown) => { if (v === undefined || v === null || v === '') return null; const n = Math.round(Number(v)); if (!Number.isInteger(n) || n < 1 || n > 20) throw new HttpError(400, 'd20 must be the face you rolled, from 1 to 20'); return n; };

  /**
   * A player's check at the table (d20 + bonus): the face they rolled at the table or one rolled here, then the
   * world's house-rule roll hooks (a mod may change it, like any roll in the chat). Returns the total.
   */
  const check = (w: string, aid: string, skill: string, face: number | null, bonus: number, rng: { int(lo: number, hi: number): number }): number => {
    const d20 = face ?? rng.int(1, 20);
    const h = rollHooks(db, w, { expr: `1d20${bonus >= 0 ? '+' : ''}${bonus}`, terms: [{ term: '1d20', dice: [d20], sum: d20 }], total: d20 + bonus, note: `${skill} at the tavern` }, { accountId: aid, role: 'player' });
    later(h.after);
    return Number.isFinite(h.roll.total) ? h.roll.total : d20 + bonus;
  };

  /** Call a cheat: Insight or Perception against their Sleight of Hand. Caught: out of the game, their stake stays in the pot. */
  r.post('/tables/:tid/accuse', requirePlayerOrGM, (req, res) => {
    need(res);
    const w = W(res);
    if (isGM(res)) throw new HttpError(400, 'The GM puts a seat out from the House screen');
    const b = req.body ?? {};
    const bonus = bonusOf(b.bonus);
    let result: any = null;
    commit(w, String(req.params.tid), (row, df, st, rng) => {
      if (row.status !== 'playing') throw new HttpError(409, 'The game is not playing');
      const s = mySeat(st, me(res));
      if (!s) throw new HttpError(403, 'Take a seat to call a cheat');
      const t = st.seats.find((x) => x.id === b.seat);
      if (!t || t.id === s.id || t.status !== 'in' || t.kind === 'house') throw new HttpError(400, 'Pick another gambler at the table');
      if (one(db, "SELECT 1 FROM tavern_asks WHERE world_id = ? AND table_id = ? AND account_id = ? AND kind = 'accuse' AND target = ? AND round = ?", w, row.id, me(res), t.id, st.round)) throw new HttpError(409, `You already called ${t.name} out this round`);
      // The player's total is already rolled (and passed the roll hooks): contest adds it to a face of 0.
      const c = contest(rng, check(w, me(res), skillOf(b.skill), faceOf(b.d20), bonus, rng), t.sleight, 0);
      const caught = c.won && t.cheats > 0;
      const skill = skillOf(b.skill);
      run(db, "INSERT INTO tavern_asks (id, world_id, table_id, account_id, seat, target, kind, round, roll, against, outcome, note, created_at) VALUES (?, ?, ?, ?, ?, ?, 'accuse', ?, ?, ?, ?, ?, ?)",
        newId('tva_'), w, row.id, me(res), s.id, t.id, st.round, c.a, c.b, caught ? 'caught' : c.won ? 'clean' : 'missed', skill, now());
      result = { roll: c.a, skill, caught, text: caught ? `You catch ${t.name} with loaded dice!` : `You watch ${t.name} closely and find nothing wrong.` };
      let a: Applied = { state: st, coin: [], lines: [] };
      if (caught) {
        a = setSeatStatus(df, st, t.id, 'out', rng);
        a.state.seats.find((x) => x.id === t.id)!.status = 'caught';
        a.state.log.push({ round: a.state.round, seat: t.id, text: `${s.name} catches ${t.name} cheating! ${t.name} is thrown out and loses what they put in.` });
      } else a.state.log.push({ round: st.round, seat: t.id, text: `${s.name} eyes ${t.name}'s dice, but finds nothing.` });
      a.state.log.push({ round: st.round, seat: t.id, gm: true, text: `${s.name} called ${t.name} out: ${skill} ${c.a} against Sleight of Hand ${c.b}; ${t.name} has ${t.cheats} loaded ${t.cheats === 1 ? 'roll' : 'rolls'}.` });
      return a;
    }, me(res));
    void kick(w, String(req.params.tid), false);
    res.json(result);
  });

  /** Look for a gambler's tell: Perception or Insight against the table's DC. Seen: that player (only) knows it. */
  r.post('/tables/:tid/tell', requirePlayerOrGM, (req, res) => {
    need(res);
    const w = W(res);
    if (isGM(res)) throw new HttpError(400, 'The GM sees every tell already');
    const b = req.body ?? {};
    const bonus = bonusOf(b.bonus);
    let result: any = null;
    commit(w, String(req.params.tid), (row, _df, st, rng) => {
      if (row.status === 'done') throw new HttpError(409, 'This game is over');
      const s = st.seats.find((x) => x.kind === 'player' && x.accountId === me(res));
      if (!s) throw new HttpError(403, 'Take a seat to watch the others');
      const t = st.seats.find((x) => x.id === b.seat && x.kind === 'npc');
      if (!t) throw new HttpError(400, 'Pick a gambler at the table');
      if (one(db, "SELECT 1 FROM tavern_asks WHERE world_id = ? AND table_id = ? AND account_id = ? AND kind = 'tell' AND target = ?", w, row.id, me(res), t.id)) throw new HttpError(409, `You have already studied ${t.name} this game`);
      const tell = t.npcId ? one<any>(db, 'SELECT tell FROM tavern_npcs WHERE id = ?', t.npcId)?.tell ?? '' : '';
      const roll = check(w, me(res), skillOf(b.skill), faceOf(b.d20), bonus, rng);
      const seen = !!tell && roll >= st.opts.tellDc;
      run(db, "INSERT INTO tavern_asks (id, world_id, table_id, account_id, seat, target, kind, round, roll, against, outcome, note, created_at) VALUES (?, ?, ?, ?, ?, ?, 'tell', ?, ?, ?, ?, ?, ?)",
        newId('tva_'), w, row.id, me(res), s.id, t.id, st.round, roll, st.opts.tellDc, seen ? 'noticed' : 'nothing', skillOf(b.skill), now());
      result = { roll, skill: skillOf(b.skill), noticed: seen, tell: seen ? tell : null, text: seen ? `You notice that ${t.name} ${tell}.` : `You notice nothing unusual about ${t.name}.` };
      return note(st, `${s.name} studied ${t.name} (${skillOf(b.skill)} ${roll} against DC ${st.opts.tellDc}): ${seen ? 'noticed the tell' : 'nothing'}.`, t.id);
    }, me(res));
    res.json(result);
  });

  /** A player asks to cheat: Sleight of Hand is rolled now; the GM approves, and the House may notice. */
  r.post('/tables/:tid/cheat', requirePlayerOrGM, (req, res) => {
    need(res);
    const w = W(res);
    if (isGM(res)) throw new HttpError(400, 'The House does not cheat itself (see House bias)');
    const b = req.body ?? {};
    const bonus = bonusOf(b.bonus);
    let out: any = null;
    commit(w, String(req.params.tid), (row, _df, st, rng) => {
      if (row.status !== 'playing') throw new HttpError(409, 'The game is not playing');
      if (!st.opts.cheating) throw new HttpError(403, 'No cheating at this table');
      const s = mySeat(st, me(res));
      if (!s) throw new HttpError(403, 'Take a seat first');
      if (one(db, "SELECT 1 FROM tavern_asks WHERE world_id = ? AND table_id = ? AND account_id = ? AND kind = 'cheat' AND status = 'pending'", w, row.id, me(res))) throw new HttpError(409, 'Your last trick is still waiting on the GM');
      const roll = check(w, me(res), 'Sleight of Hand', faceOf(b.d20), bonus, rng);
      const aid = newId('tva_');
      const said = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : '';
      run(db, "INSERT INTO tavern_asks (id, world_id, table_id, account_id, seat, target, kind, round, roll, against, outcome, note, status, created_at) VALUES (?, ?, ?, ?, ?, NULL, 'cheat', ?, ?, NULL, '', ?, 'pending', ?)", aid, w, row.id, me(res), s.id, st.round, roll, said, now());
      s.sleight = bonus;
      out = { id: aid, roll, status: 'waiting', text: `You rolled ${roll} for Sleight of Hand. The GM decides.` };
      return note(st, `${s.name} wants to cheat (Sleight of Hand ${roll})${said ? `: "${said}"` : ''}. Approve or refuse it.`, s.id);
    }, me(res));
    res.json(out);
  });

  r.post('/tables/:tid/cheats/:askId', requireGM, (req, res) => {
    need(res);
    const w = W(res);
    const approve = req.body?.approve === true;
    const a = one<any>(db, "SELECT * FROM tavern_asks WHERE id = ? AND world_id = ? AND table_id = ? AND kind = 'cheat'", String(req.params.askId), w, String(req.params.tid));
    if (!a) throw new HttpError(404, 'No such request');
    if (a.status !== 'pending') throw new HttpError(409, 'Already decided');
    let noticed = false;
    commit(w, String(req.params.tid), (_row, _df, st, rng) => {
      const s = st.seats.find((x) => x.id === a.seat);
      let watch: number | null = null;
      if (approve && s) {
        // The House watches: its Perception against the player's Sleight of Hand.
        watch = rng.int(1, 20) + st.opts.houseWatch;
        noticed = watch >= a.roll;
        s.loadedNext = true;
      }
      run(db, 'UPDATE tavern_asks SET status = ?, noticed = ?, against = ?, decided_at = ? WHERE id = ?', approve ? 'approved' : 'refused', noticed ? 1 : 0, watch, now(), a.id);
      return note(st, approve && s ? `You let ${s.name} cheat: their next roll is loaded. ${noticed ? `The House noticed (Perception ${watch} against ${a.roll}).` : `The House did not notice (${watch} against ${a.roll}).`}` : 'You refused a cheat.', a.seat);
    }, me(res));
    hub.emit(w, 'tavern', { id: String(req.params.tid) }, gmAnd(a.account_id));
    res.json({ ok: true, approved: approve, noticed });
  });

  /** One call for the assistant (and quick setups): a table with the players and some gamblers, started. */
  r.post('/quick', requireGM, async (req, res) => {
    need(res);
    const w = W(res);
    const b = req.body ?? {};
    const games = gamesFor(db, w);
    const want = String(b.game ?? 'kings-gambit').toLowerCase();
    const g = games.find((x) => x.def.id === want) ?? games.find((x) => x.def.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').includes(want.replace(/[^a-z0-9]+/g, ' ').trim()));
    if (!g) throw new HttpError(400, `No game like "${want.slice(0, 40)}". Games: ${games.map((x) => x.def.name).join(', ')}`);
    const nm = names(db, w);
    const players = memberIds(db, w, ['player']);
    const pick = Array.isArray(b.players) && b.players.length ? players.filter((p) => b.players.some((x: unknown) => typeof x === 'string' && (x === p || (nm[p] ?? '').toLowerCase().startsWith(x.toLowerCase())))) : b.players === 'none' ? [] : players;
    const buyIn = b.buyIn !== undefined ? parseCoin(b.buyIn) : null;
    const tid = await createTable(res, {
      game: g.def.id, name: b.name, players: pick, fill: b.npcs ?? b.fill ?? 3, mode: b.mode, onScreen: b.onScreen !== false, start: b.start !== false, pace: b.pace ?? 1,
      changes: { ...(buyIn !== null ? { buyInCp: buyIn } : {}), ...(b.rounds ? { rounds: b.rounds } : {}) }, options: b.options ?? {},
    }, waitQ(req));
    const t = tableView(db, rowOf(w, tid), viewerOf(res));
    res.status(201).json({ id: t.id, name: t.name, game: t.game.name, status: t.status, seats: t.seats.map((s: any) => s.name), potCp: t.potCp, text: `${t.name}: ${t.game.name} with ${t.seats.map((s: any) => s.name).join(', ')}${t.status === 'playing' ? ', started' : ''}. Pot ${coinText(t.potCp)}.` });
  });
  /** A home-screen panel's button: the player's own simple move (bank, roll again, call, fold, sit out) on their turn. */
  function panelMove(w: string, tid: string, aid: string, type: string): { ok: boolean; text: string } {
    const row = one<TableRow>(db, 'SELECT * FROM tavern_tables WHERE id = ? AND world_id = ?', tid, w);
    if (!row || row.status !== 'playing' || !isOn(worldSettings(db, w))) return { ok: false, text: 'That game is not playing' };
    let said = '';
    try {
      commit(w, tid, (_r, df, st, rng) => {
        const seat = st.seats.find((s) => s.kind === 'player' && s.accountId === aid && s.control === 'player');
        if (!seat || !pending(st).includes(seat.id)) throw new HttpError(409, 'It is not your turn');
        const m = legalMoves(df, st, seat.id).find((x) => x.type === type);
        if (!m) throw new HttpError(400, 'That move is not allowed now');
        said = moveLabel(df, st, seat.id, m);
        return apply(df, st, seat.id, m, rng);
      }, aid);
    } catch (e: any) { return { ok: false, text: e?.message ?? 'That did not work' }; }
    void kick(w, tid, false);
    return { ok: true, text: said };
  }
  return { router: r, drive, panelMove };
}

// ---- home-screen panels: one per table the viewer plays at (the GM: every live table) ------------------------------------
addPanelSource((d: Deps, w: string, aid: string, gm: boolean): Panel[] => {
  if (!isOn(worldSettings(d.db, w))) return [];
  const rows = all<TableRow>(d.db, "SELECT * FROM tavern_tables WHERE world_id = ? AND status IN ('setup', 'playing', 'paused') ORDER BY updated_at DESC LIMIT 6", w);
  const out: Panel[] = [];
  for (const row of rows) {
    const t = tableView(d.db, row, { gm, accountId: gm ? null : aid });
    const mine = t.seats.find((s: any) => s.you);
    if (!gm && !mine) continue;
    const turn = t.pending.map((id: string) => t.seats.find((s: any) => s.id === id)?.name).filter(Boolean);
    const lines = [
      { label: t.game.name, value: t.status === 'playing' ? `Round ${t.round} of ${t.game.rounds}` : t.status === 'paused' ? 'Paused' : 'Seating' },
      { label: 'Pot', value: coinText(t.potCp) },
      ...(mine ? [{ label: 'You', value: `${mine.hand?.dice?.length ? `${mine.hand.faces.join(' ')} = ${mine.hand.value ?? '?'}${mine.hand.bust ? ' bust' : ''} · ` : ''}score ${mine.total}` }] : []),
      { label: 'Turn', value: mine && t.moves[mine.id]?.length ? 'Yours' : turn.join(', ') || '-' },
    ];
    const moves: any[] = mine ? t.moves[mine.id] ?? [] : [];
    const simple = moves.filter((m) => ['roll', 'bank', 'push', 'call', 'fold', 'sit'].includes(m.move.type)).slice(0, 2);
    out.push({ id: `tavern:${row.id}`, title: t.name, place: 'own', lines, buttons: simple.length ? simple.map((m) => ({ id: m.move.type, label: m.label.slice(0, 24) })) : [{ id: 'open:tavern', label: 'Open' }] });
  }
  return out;
});
// "Your turn" at a tavern table, as a notification (the glance alerts): once per turn, for the player whose move it is.
addAlertSource((d: Deps, w: string, slug: string, aid: string, gm: boolean) => {
  if (gm || !isOn(worldSettings(d.db, w))) return [];
  const rows = all<TableRow>(d.db, "SELECT * FROM tavern_tables WHERE world_id = ? AND status = 'playing' ORDER BY updated_at DESC LIMIT 6", w);
  return rows.flatMap((row) => {
    const st: State = JSON.parse(row.state);
    const seat = st.seats.find((s) => s.kind === 'player' && s.accountId === aid && s.control === 'player');
    if (!seat || !pending(st).includes(seat.id)) return [];
    const def: GameDef = JSON.parse(row.def);
    return [{ id: `tavern:${row.id}:${st.round}:${st.moves}`, kind: 'turn' as const, title: 'Your turn at the tavern', body: `${row.name}: ${def.name}, round ${st.round} of ${def.rounds}. Pot ${coinText(st.potCp)}.`, path: `/w/${slug}/tavern` }];
  });
});
addPanelPress('tavern', (d, w, aid, panelId, button, gm) => {
  if (gm) return { ok: false, text: 'The GM plays from the House screen' };
  const built = builtFor.get(d.db);
  if (!built) return { ok: false, text: 'Not ready yet' };
  return built.panelMove(w, panelId.split(':')[1] ?? '', aid, button);
});

// ---- session log lines (player-safe) ------------------------------------------------------------------------------------
addMoments((db, worldId, from, to) => all<any>(db, 'SELECT summary FROM tavern_results WHERE world_id = ? AND at >= ? AND at <= ? ORDER BY at', worldId, from, to).map((x) => x.summary as string));

const tools: McpTool[] = [
  {
    name: 'start_tavern_game', gmOnly: true, write: true,
    description: 'Start a dice game at the tavern (Tavern Games house rule): game is an id or name (trolls-dice, kings-gambit, dragons-hoard, bones-and-bluff, giants-twenty-one, wyrms-wheel, gnome-reels, or one of the GM\'s own); players: names or account ids (default every player); npcs: how many NPC gamblers to seat (0-10, from the roster or made up); buyIn like "10 gp"; mode auto (NPCs play themselves) or gm (the GM clicks for them). It goes on the players\' screen and starts at once; the server rolls every die.',
    props: { game: { type: 'string' }, name: { type: 'string', description: 'The table, e.g. "The Rusty Tankard"' }, players: { type: 'array', items: { type: 'string' } }, npcs: { type: 'integer' }, buyIn: { type: 'string' }, rounds: { type: 'integer' }, mode: { type: 'string', enum: ['auto', 'gm'] } },
    required: ['game'],
    call: (a) => ({ method: 'POST', path: '/tavern/quick', body: a }),
  },
  {
    name: 'tavern_status',
    description: 'The tavern games now: each table, its game, the round, the pot, the scores, whose turn it is (and, for a player, their own dice and legal moves), plus the last games played. Read it before saying anything about a game: never make up a roll.',
    props: {},
    call: () => ({ method: 'GET', path: '/tavern/status' }),
  },
];

// Each app (a test may start more than one) keeps its own routes, found by its database.
const builtFor = new WeakMap<object, ReturnType<typeof routes>>();
const feature: Feature = {
  id: 'tavern',
  schema,
  settings: {
    tavernOn: { type: 'boolean', default: false },
    tavernPlayerJoin: { type: 'boolean', default: true },
    tavernPartyPouch: { type: 'boolean', default: false },
    tavernCheating: { type: 'boolean', default: true },
  },
  worldMount: 'tavern',
  worldRoutes: (d) => { const b = routes(d); builtFor.set(d.db, b); return b.router; },
  mcpTools: tools,
  houseRules: [RULE],
  // Turn timers run out even when nobody calls: every few seconds, tables past their deadline move on.
  start: (d) => {
    const t = setInterval(() => {
      const built = builtFor.get(d.db);
      if (!built) return;
      for (const row of all<any>(d.db, "SELECT id, world_id FROM tavern_tables WHERE status = 'playing' AND deadline IS NOT NULL AND deadline <= ?", now())) void built.drive(row.world_id, row.id);
    }, 3000);
    return () => clearInterval(t);
  },
};
export default feature;
