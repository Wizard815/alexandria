// How the NPC gamblers choose. The engine lists the legal moves; a model only
// ever picks one of them by number (it never rolls a die and never sees
// another seat's hidden dice, purse or temperament). In order:
//
// 1. The Arbiter (the rerank job): the query is the NPC's temperament and its
//    view of the table, the documents are its legal moves in words, the
//    top-ranked move wins. One small request per NPC, all at once.
// 2. With no rerank model, the small model (audit, else helper) with chatJson:
//    every NPC that must move now in one request, each with a numbered list.
// 3. A built-in rule: expected value adjusted by temperament. Used when there
//    is no model, a model call fails (ModelUnavailable, a timeout), or its
//    answer is not one of the legal moves (logged for the GM, never applied).
import type { Deps } from '../../app.ts';
import { chatJson, hasJob, rerank } from '../../core/ai.ts';
import {
  TEMPERAMENT_LABEL, bustChance, faceName, handValue, unseenFor, legalMoves, moveDoc, moveLabel, room, sameMove,
  type GameDef, type Move, type Rng, type Seat, type State, type Temperament,
} from './engine.ts';

export type Source = 'arbiter' | 'model' | 'rules';
export interface Decision { seat: string; move: Move; source: Source; note?: string }

const HINT: Record<Temperament, string> = {
  cautious: 'plays it safe, banks early, stakes small, folds weak hands',
  steady: 'plays the odds, neither timid nor greedy',
  reckless: 'pushes their luck, chases big hands, raises often',
  'sore-loser': 'plays steady while ahead but takes wild risks when behind',
  cheat: 'plays steady and confident (and is not above loaded dice)',
};
const RISK: Record<Temperament, number> = { cautious: 0.55, steady: 1, reckless: 1.7, 'sore-loser': 1, cheat: 1 };

const leader = (st: State, s: Seat) => st.seats.filter((x) => x.id !== s.id && x.status !== 'out' && x.status !== 'caught').reduce((m, x) => Math.max(m, x.total), 0);
const riskOf = (st: State, s: Seat) => {
  const t = s.temperament ?? 'steady';
  const base = t === 'sore-loser' && s.total < leader(st, s) ? 1.7 : RISK[t];
  return base * tempoMul(st, s);
};
/** A player's timing, read by the others this round: a fast, sure move makes them careful; a long pause makes them bold. */
export function tempoMul(st: State, s: Seat): number {
  const t = st.tempo;
  if (!t || t.round !== st.round || t.seat === s.id) return 1;
  return t.secs <= 5 ? 0.85 : t.secs >= 25 ? 1.2 : 1;
}
const tempoLine = (st: State, s: Seat) => {
  const t = st.tempo;
  if (!t || t.round !== st.round || t.seat === s.id || (t.secs > 5 && t.secs < 25)) return '';
  return t.secs <= 5 ? ` ${t.name} made their last move fast and sure.` : ` ${t.name} thought a long time (${t.secs} s) over their last move.`;
};

// ---- the rule ---------------------------------------------------------------------------------------------------------

/** The odds of every hand value a fresh roll could make (exact for small dice, else a rough spread). */
function strength(def: GameDef, v: number): number {
  const lo = def.dice.zero ? 0 : 1, hi = def.dice.zero ? def.dice.sides - 1 : def.dice.sides;
  const faces = hi - lo + 1;
  if (faces ** def.dice.count > 50000) return Math.min(1, Math.max(0, (v - def.dice.count * lo) / (def.dice.count * (hi - lo) || 1)));
  let below = 0, total = 0;
  const walk = (k: number, dice: number[]) => {
    if (k === def.dice.count) { total++; if (handValue(def, { dice, unbanked: dice.reduce((a, b) => a + b, 0), bust: false }) < v) below++; return; }
    for (let f = lo; f <= hi; f++) walk(k + 1, [...dice, f]);
  };
  walk(0, []);
  return total ? below / total : 0.5;
}

/** Expected value adjusted by temperament. Always returns one of `legal`. */
export function heuristic(def: GameDef, st: State, seatId: string, legal: Move[], rng: Rng): Move {
  const s = st.seats.find((x) => x.id === seatId)!;
  const mul = riskOf(st, s);
  const find = (t: Move['type']) => legal.find((m) => m.type === t);
  const bank = find('bank') ?? legal[0];
  if (legal.length === 1) return legal[0];
  const h = s.hand!;
  if (st.phase === 'stake') {
    const stakes = legal.filter((m): m is Extract<Move, { type: 'stake' }> => m.type === 'stake');
    if (!stakes.length) return find('sit') ?? legal[0];
    const amounts = [...new Set(stakes.map((m) => m.cp))].sort((a, b) => a - b);
    const minCp = amounts[0];
    if (mul < 1 && s.purseCp < minCp * 3) return find('sit') ?? stakes[0];
    const want = mul >= 1.5 ? amounts[Math.min(amounts.length - 1, 3)] : mul >= 1 && s.purseCp > minCp * 20 ? amounts[Math.min(amounts.length - 1, 1)] : minCp;
    const atAmount = stakes.filter((m) => m.cp === want);
    if (!def.picks) return atAmount[0];
    const bold = atAmount.filter((m) => (def.picks!.find((p) => p.id === m.pick)?.x ?? 2) > 2);
    const safe = atAmount.filter((m) => (def.picks!.find((p) => p.id === m.pick)?.x ?? 2) <= 2);
    // A wild gambler now and then puts the smallest stake on one number.
    if (def.numberX !== undefined && mul >= 1.5 && rng.int(1, 10) <= 2) return { type: 'stake', cp: minCp, pick: `n:${rng.int(def.dice.zero ? 0 : 1, def.dice.zero ? def.dice.sides - 1 : def.dice.sides)}` };
    const pool = mul >= 1.5 && bold.length && rng.int(1, 10) <= 4 ? bold : safe.length ? safe : atAmount;
    return pool[rng.int(0, pool.length - 1)];
  }
  if (st.phase === 'bet') {
    const v = handValue(def, h);
    const sv = strength(def, v);
    const raises = legal.filter((m) => m.type === 'raise');
    const call = find('call')!;
    const toCall = (st.bet?.current ?? 0) - s.roundCp;
    const bluff = mul >= 1.5 && rng.int(1, 100) <= 15;
    if (raises.length && (sv > 1 - 0.2 * mul || bluff)) return raises[Math.min(raises.length - 1, mul >= 1.5 ? 1 : 0)];
    if (toCall <= 0) return call;
    const callBar = mul < 1 ? 0.55 : mul >= 1.5 ? 0.2 : 0.38;
    return sv >= callBar ? call : find('fold') ?? call;
  }
  // act
  if (h.bust) return bank;
  const v = handValue(def, h);
  const dbl = find('double');
  if (dbl && (v === 11 || (v === 10 && mul >= 1) || (v === 9 && mul >= 1.5))) return dbl;
  const push = find('push');
  if (push && def.push) {
    if (def.push.mode === 'add') {
      const target = mul < 1 ? 15 : mul >= 1.5 ? 19 : 17;
      const bar = def.bust?.sumOver ? Math.round((target / 21) * def.bust.sumOver) : target;
      return v < bar ? push : bank;
    }
    const p = bustChance(def, h, def.cards ? unseenFor(st, s.id) : undefined);
    if (p <= 0) return v < 30 * mul ? push : bank;
    // Mean of a roll that does not bust.
    const lo = def.dice.zero ? 0 : 1, hi = def.dice.zero ? def.dice.sides - 1 : def.dice.sides;
    const mean = (def.push.dice * (lo + hi)) / 2;
    // The point where one more roll stops paying on average, times 0.6 (people bank sooner than the maths says), by temperament.
    const stop = 0.6 * ((1 - p) * mean / p) * mul * (0.9 + rng.int(0, 20) / 100);
    // Behind in the last round: keep going until it would matter.
    const last = st.round >= def.rounds;
    const gap = leader(st, s) - s.total;
    if (last && gap > 0 && v <= gap) return push;
    return v < stop ? push : bank;
  }
  const rerolls = legal.filter((m): m is Extract<Move, { type: 'reroll' }> => m.type === 'reroll');
  if (rerolls.length && def.reroll) {
    const dice = h.dice;
    if (def.allSameX && dice.length > 1 && dice.every((x) => x === dice[0])) return bank;
    const counts = new Map<number, number>();
    for (const x of dice) counts.set(x, (counts.get(x) ?? 0) + 1);
    const [mode, n] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    let want: number[] = [];
    if (def.allSameX && mul >= 1.5 && n === dice.length - 1) want = dice.map((x, i) => (x !== mode ? i : -1)).filter((i) => i >= 0);
    else {
      const mid = (def.dice.sides + 1) / 2;
      const thr = mul < 1 ? 1 : mul >= 1.5 ? Math.ceil(mid) : Math.floor(mid);
      want = dice.map((x, i) => (x <= thr ? i : -1)).filter((i) => i >= 0);
      if (mul < 1 && h.rerolls > 0) want = [];
    }
    const hit = want.length ? rerolls.find((m) => m.dice.length === want.length && m.dice.every((x, i) => x === [...want].sort((a, b) => a - b)[i])) : undefined;
    if (hit) return hit;
  }
  return bank;
}

// ---- what a model is told ---------------------------------------------------------------------------------------------

/** One NPC's view of the table, in words: its own hand, everyone's public totals, nothing hidden of others. */
export function situation(def: GameDef, st: State, s: Seat): string {
  const h = s.hand;
  const others = st.seats.filter((x) => x.id !== s.id && x.status !== 'out').map((x) => `${x.name} ${x.total}${x.hand?.done ? ' (done this round)' : ''}`).join(', ');
  const house = def.mode === 'house' ? st.seats.find((x) => x.kind === 'house' && x.hand) : undefined;
  const shows = house?.hand ? ` The House shows ${house.hand.dice.filter((_, i) => !house.hand!.hidden.includes(i)).map((v) => faceName(def, v)).join(' and ')}.` : '';
  const hand = h ? `${h.dice.map((v) => faceName(def, v)).join(' and ')}${def.push?.mode === 'again' ? ` (${h.unbanked} not banked yet)` : ` (worth ${handValue(def, h)})`}${h.bust ? ', bust' : ''}` : 'no hand';
  return `${def.name}, round ${st.round} of ${def.rounds}. ${s.name}'s total ${s.total}, purse ${Math.floor(room(st, s) / 100)} gp. Hand: ${hand}. Others: ${others || 'none'}. Pot ${Math.floor(st.potCp / 100)} gp.${shows}${tempoLine(st, s)}`;
}

const temperamentOf = (s: Seat): Temperament => s.temperament ?? 'steady';

async function viaArbiter(d: Deps, def: GameDef, st: State, s: Seat, legal: Move[]): Promise<Move | null> {
  const t = temperamentOf(s);
  const query = `${s.name} is a ${TEMPERAMENT_LABEL[t].toLowerCase()} gambler who ${HINT[t]}. ${situation(def, st, s)} What would ${s.name} do?`;
  const docs = legal.map((m) => moveDoc(def, st, s.id, m));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const hits = await rerank(d, query, docs, { topN: 1 }, ctl.signal);
    const i = hits[0]?.index;
    return Number.isInteger(i) && i >= 0 && i < legal.length ? legal[i] : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

const SYSTEM = 'You choose moves for NPC gamblers at a game of dice, cards or the wheel in a tavern, in a tabletop role-playing game. Each gambler acts in character for their temperament. Pick only from each gambler\'s numbered options. Answer with JSON only: {"moves": {"<seat id>": <option number>}}.';

/** The small model, every NPC in one request. Returns the moves it chose and the answers it gave that were not allowed. */
async function viaModel(d: Deps, def: GameDef, st: State, seats: Seat[], legal: Map<string, Move[]>): Promise<{ picked: Map<string, Move>; rejected: string[] }> {
  const job = hasJob(d, 'audit') ? 'audit' : 'helper';
  const parts = seats.map((s) => {
    const t = temperamentOf(s);
    const opts = legal.get(s.id)!.map((m, i) => `${i + 1}. ${moveDoc(def, st, s.id, m)}`).join('\n');
    return `Seat ${s.id}: ${s.name}, ${TEMPERAMENT_LABEL[t].toLowerCase()} (${HINT[t]}).\n${situation(def, st, s)}\nOptions:\n${opts}`;
  });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  const picked = new Map<string, Move>();
  const rejected: string[] = [];
  try {
    const out = await chatJson<{ moves?: Record<string, unknown> }>(d, job, [{ role: 'system', content: SYSTEM }, { role: 'user', content: parts.join('\n\n') }], ctl.signal, { maxTokens: 40 + 20 * seats.length });
    const moves = out && typeof out.moves === 'object' && out.moves ? out.moves : {};
    for (const s of seats) {
      if (!(s.id in moves)) continue;
      const raw = moves[s.id];
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
      const list = legal.get(s.id)!;
      if (Number.isInteger(n) && n >= 1 && n <= list.length) picked.set(s.id, list[n - 1]);
      else rejected.push(`${s.name}: ${JSON.stringify(raw).slice(0, 40)}`);
    }
  } catch { /* a refused or failed call: the rule decides */ } finally { clearTimeout(timer); }
  return { picked, rejected };
}

/**
 * Moves for every automated NPC that must act now. `useModels` false (the table's choice) or no model at all: the
 * rule. A model answer that is not a legal move is never applied.
 */
export async function decide(d: Deps, def: GameDef, st: State, seatIds: string[], rng: Rng, useModels: boolean): Promise<{ decisions: Decision[]; rejected: string[] }> {
  const seats = seatIds.map((id) => st.seats.find((s) => s.id === id)!).filter(Boolean);
  const legal = new Map(seats.map((s) => [s.id, legalMoves(def, st, s.id)]));
  const out = new Map<string, Decision>();
  const ask: Seat[] = [];
  for (const s of seats) {
    const l = legal.get(s.id)!;
    if (!l.length) continue;
    if (l.length === 1) out.set(s.id, { seat: s.id, move: l[0], source: 'rules' });
    else ask.push(s);
  }
  const rejected: string[] = [];
  if (useModels && ask.length) {
    if (hasJob(d, 'rerank')) {
      const got = await Promise.all(ask.map((s) => viaArbiter(d, def, st, s, legal.get(s.id)!)));
      ask.forEach((s, i) => { const m = got[i]; if (m && legal.get(s.id)!.some((x) => sameMove(x, m))) out.set(s.id, { seat: s.id, move: m, source: 'arbiter' }); });
    }
    const left = ask.filter((s) => !out.has(s.id));
    if (left.length && (hasJob(d, 'audit') || hasJob(d, 'helper'))) {
      const r = await viaModel(d, def, st, left, legal);
      rejected.push(...r.rejected);
      for (const [id, m] of r.picked) out.set(id, { seat: id, move: m, source: 'model' });
    }
  }
  for (const s of ask) if (!out.has(s.id)) out.set(s.id, { seat: s.id, move: heuristic(def, st, s.id, legal.get(s.id)!, rng), source: 'rules' });
  return { decisions: seats.filter((s) => out.has(s.id)).map((s) => ({ ...out.get(s.id)!, note: moveLabel(def, st, s.id, out.get(s.id)!.move) })), rejected };
}
