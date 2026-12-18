// Tavern Games: the pure game engine. No I/O, no clock, no database: the
// server hands it a game definition, a state and a seeded random number
// source, and it hands back the new state, the coin that moved and the log.
//
// Games are data (GameDef, checked by parseGame). A game is played over
// rounds; in each round every seat that is in gets a hand of dice, then the
// seats act (re-roll some dice for a fee, push their luck, bank or stand,
// raise, call or fold) until every hand is done, the House plays its own hand
// by a fixed rule, and the round is scored. Two kinds of money:
//
// - `pot` games: buy-ins, antes, raises and re-roll fees go into the pot; at
//   the end the best total takes it (side pots when someone could not cover a
//   raise, a rake for the House, a tie rule).
// - `house` games: each seat stakes against the House every round and is paid
//   by the result (beat the House's hand, a pick on the wheel, a pay table).
//
// Every die is rolled here from the rng the caller passes (rng.ts), so a
// fixed seed replays a whole game. Loaded dice are still random: a loaded
// roll is two rolls and the better one, and only the GM's view says so.

export const TEMPERAMENTS = ['cautious', 'steady', 'reckless', 'sore-loser', 'cheat'] as const;
export type Temperament = (typeof TEMPERAMENTS)[number];
export const TEMPERAMENT_LABEL: Record<Temperament, string> = { cautious: 'Cautious', steady: 'Steady', reckless: 'Reckless', 'sore-loser': 'Sore loser', cheat: 'Cheat' };

export interface Rng { int(lo: number, hi: number): number; readonly n: number }

// ---- money ----------------------------------------------------------------------------------------------------------

export const CP = { cp: 1, sp: 10, gp: 100, pp: 1000 } as const;

/** "3 gp 2 sp 5 cp" (platinum shown as gold, the way the table counts). */
export function coinText(cp: number): string {
  if (!cp) return '0 cp';
  const neg = cp < 0;
  const n = Math.abs(Math.round(cp));
  const gp = Math.floor(n / 100), sp = Math.floor((n % 100) / 10), c = n % 10;
  return (neg ? '-' : '') + [gp && `${gp} gp`, sp && `${sp} sp`, c && `${c} cp`].filter(Boolean).join(' ');
}

/** Copper from 1250, "12 gp 5 sp", "1pp 2gp", "3 sp". Null when it is not an amount. */
export function parseCoin(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  let total = 0;
  let any = false;
  const rest = s.replace(/(\d+(?:\.\d+)?)\s*(pp|gp|sp|cp|p|g|s|c)\b/g, (_m, n: string, u: string) => {
    any = true;
    const unit = u.length === 1 ? (`${u}p` as keyof typeof CP) : (u as keyof typeof CP);
    total += Number(n) * CP[unit];
    return '';
  }).replace(/[\s,and]+/g, '');
  return any && !rest ? Math.round(total) : null;
}

// ---- game definitions -----------------------------------------------------------------------------------------------

export interface PickDef { id: string; label: string; faces: number[]; x: number }
/** allSame (every die the same, or every die this face), pair (any two alike), face (this face shows), count (at least n of this face). */
export interface PayDef { when: 'allSame' | 'pair' | 'face' | 'count'; face?: number; n?: number; x: number; label?: string }
export interface GameDef {
  id: string;
  name: string;
  summary: string;
  /** The rules in plain words, shown to everyone. */
  rules: string[];
  /** faces: names for the faces (slots); zero: the faces run 0..sides-1 (a wheel). */
  dice: { count: number; sides: number; faces?: string[]; zero?: boolean };
  rounds: number;
  mode: 'pot' | 'house';
  /** pot games: what each seat pays into the pot at the start, and each round. */
  buyInCp: number;
  anteCp: number;
  /** house games: the smallest and largest stake a round. */
  stake?: { minCp: number; maxCp: number };
  /** The House sits at the table and plays its own hand: hitBelow (push until the hand is worth this), hidden (its first N dice face down until the round ends). */
  house?: { hitBelow?: number; hidden?: number };
  /** Every seat's dice are face down to the others until the round ends. */
  hidden?: boolean;
  reroll?: { costCp: number; maxPerRound: number };
  /** again: roll every die again and add it to what is not banked yet; add: add more dice to the hand. */
  push?: { mode: 'again' | 'add'; dice: number; max: number; label?: string };
  bust?: { sumIs?: number[]; sumOver?: number };
  /** Every die the same multiplies the hand (four of a kind doubles). */
  allSameX?: number;
  betting?: { minRaiseCp: number; maxRaises: number };
  picks?: PickDef[];
  pays?: PayDef[];
  /** highest: best total takes the pot; beatHouse / picks / pays: house games. */
  win: 'highest' | 'beatHouse' | 'picks' | 'pays';
  /** house: a tie at the top goes to the House; split; rolloff (the tied seats roll a d20 until one is higher); push: the stake comes back. */
  tie: 'house' | 'split' | 'rolloff' | 'push';
  bankLabel?: string;
  /**
   * Cards instead of dice: a shoe of this many shuffled 52-card decks, dealt without putting cards back until the shoe
   * runs low. Hands count like twenty-one (aces 1 or 11, faces 10). dice.count is how many cards a hand is dealt.
   */
  cards?: { decks: number; cut?: number };
  /** A wheel: the pockets in their order round the wheel (to draw it). Faces run 0..sides-1 (dice.zero). */
  wheel?: number[];
  /** Uneven faces (slot reels): how many stops each face has on a reel. */
  weights?: number[];
  /** A wheel: a stake on one number (pick "n:17") pays this many times the stake back. */
  numberX?: number;
  /** Double down: on the first two cards, double the stake for exactly one more card. */
  double?: boolean;
  /** Twenty-one on the deal (the first two cards) pays this many times the stake back, unless the House has it too. */
  naturalX?: number;
}

export const LIMITS = { dice: 6, sides: 100, rounds: 10, cp: 1_000_000, rules: 12, ruleText: 300, picks: 16, pays: 8, pushes: 30, rerolls: 10, raises: 6, seats: 16, npcs: 10, log: 400, history: 60 };

class GameError extends Error { status = 400; }
const bad = (m: string) => new GameError(m);
const whole = (v: unknown, at: string, lo: number, hi: number, def?: number): number => {
  if ((v === undefined || v === null || v === '') && def !== undefined) return def;
  const n = typeof v === 'string' ? parseCoin(v) ?? Number(v) : Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${at} must be a whole number from ${lo} to ${hi}`);
  return n;
};
const text = (v: unknown, at: string, max: number, def?: string): string => {
  if ((v === undefined || v === null) && def !== undefined) return def;
  if (typeof v !== 'string' || !v.trim()) throw bad(`${at} is required`);
  return v.trim().slice(0, max);
};

/** A checked game definition. Throws a message naming the field when something is wrong. */
export function parseGame(raw: unknown): GameDef {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('A game must be an object');
  const o = raw as any;
  const id = text(o.id, 'id', 40);
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) throw bad('id must be lowercase letters, digits and dashes');
  const d = o.dice ?? {};
  const dice = { count: whole(d.count, 'dice.count', 1, LIMITS.dice), sides: o.cards ? 52 : whole(d.sides, 'dice.sides', 2, LIMITS.sides) } as GameDef['dice'];
  if (d.zero) dice.zero = true;
  if (d.faces !== undefined) {
    if (!Array.isArray(d.faces) || d.faces.length !== dice.sides) throw bad('dice.faces must name every face (as many names as sides)');
    dice.faces = d.faces.map((f: unknown, i: number) => text(f, `dice.faces[${i}]`, 20));
  }
  const mode = o.mode === 'house' ? 'house' : o.mode === 'pot' || o.mode === undefined ? 'pot' : (() => { throw bad('mode must be pot or house'); })();
  const g: GameDef = {
    id, name: text(o.name, 'name', 60), summary: text(o.summary, 'summary', 300, ''),
    rules: Array.isArray(o.rules) ? o.rules.slice(0, LIMITS.rules).map((r: unknown, i: number) => text(r, `rules[${i}]`, LIMITS.ruleText)) : [],
    dice, rounds: whole(o.rounds, 'rounds', 1, LIMITS.rounds, 1), mode,
    buyInCp: whole(o.buyInCp, 'buyInCp', 0, LIMITS.cp, 0), anteCp: whole(o.anteCp, 'anteCp', 0, LIMITS.cp, 0),
    win: o.win ?? (mode === 'pot' ? 'highest' : 'beatHouse'), tie: o.tie ?? (mode === 'pot' ? 'split' : 'push'),
  };
  if (!['highest', 'beatHouse', 'picks', 'pays'].includes(g.win)) throw bad('win must be highest, beatHouse, picks or pays');
  if (!['house', 'split', 'rolloff', 'push'].includes(g.tie)) throw bad('tie must be house, split, rolloff or push');
  if (mode === 'pot' && g.win !== 'highest') throw bad('a pot game is won by the highest total (win: highest)');
  if (mode === 'house' && g.win === 'highest') throw bad('a house game is won against the House: win must be beatHouse, picks or pays');
  if (mode === 'pot' && g.tie === 'push') throw bad('push (stake back) is for house games; a pot game ties by house, split or rolloff');
  if (o.stake !== undefined || mode === 'house') {
    const s = o.stake ?? {};
    const minCp = whole(s.minCp, 'stake.minCp', 1, LIMITS.cp, 100);
    g.stake = { minCp, maxCp: whole(s.maxCp, 'stake.maxCp', minCp, LIMITS.cp, minCp * 10) };
  }
  if (o.house !== undefined && o.house !== null && o.house !== false) {
    const h = o.house === true ? {} : o.house;
    g.house = {};
    if (h.hitBelow !== undefined) g.house.hitBelow = whole(h.hitBelow, 'house.hitBelow', 1, 600);
    if (h.hidden !== undefined) g.house.hidden = whole(h.hidden, 'house.hidden', 0, dice.count);
  }
  if (g.win === 'beatHouse' && !g.house) throw bad('beatHouse needs the House at the table (house: {})');
  if (o.hidden) g.hidden = true;
  if (o.reroll) g.reroll = { costCp: whole(o.reroll.costCp, 'reroll.costCp', 0, LIMITS.cp, 0), maxPerRound: whole(o.reroll.maxPerRound, 'reroll.maxPerRound', 1, LIMITS.rerolls, 1) };
  if (o.push) {
    const pm = o.push.mode === 'add' ? 'add' : 'again';
    g.push = { mode: pm, dice: whole(o.push.dice, 'push.dice', 1, LIMITS.dice, pm === 'add' ? 1 : dice.count), max: whole(o.push.max, 'push.max', 1, LIMITS.pushes, 10) };
    if (o.push.label) g.push.label = text(o.push.label, 'push.label', 30);
  }
  if (g.reroll && g.push) throw bad('a game has re-rolls or pushing its luck, not both');
  if (o.bust) {
    g.bust = {};
    if (o.bust.sumIs !== undefined) {
      if (!Array.isArray(o.bust.sumIs) || !o.bust.sumIs.length || o.bust.sumIs.length > 20) throw bad('bust.sumIs must be a list of 1 to 20 totals');
      g.bust.sumIs = o.bust.sumIs.map((x: unknown, i: number) => whole(x, `bust.sumIs[${i}]`, 0, 600));
    }
    if (o.bust.sumOver !== undefined) g.bust.sumOver = whole(o.bust.sumOver, 'bust.sumOver', 1, 600);
  }
  if (o.allSameX !== undefined) g.allSameX = whole(o.allSameX, 'allSameX', 1, 10);
  if (o.betting) {
    if (mode !== 'pot') throw bad('betting (raise, call, fold) is for pot games');
    g.betting = { minRaiseCp: whole(o.betting.minRaiseCp, 'betting.minRaiseCp', 1, LIMITS.cp, 100), maxRaises: whole(o.betting.maxRaises, 'betting.maxRaises', 1, LIMITS.raises, 3) };
  }
  const xOf = (v: unknown, at: string) => { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 1000) throw bad(`${at} must be a number from 0 to 1000`); return Math.round(n * 100) / 100; };
  const lo = dice.zero ? 0 : 1, hi = dice.zero ? dice.sides - 1 : dice.sides;
  if (o.picks !== undefined) {
    if (!Array.isArray(o.picks) || !o.picks.length || o.picks.length > LIMITS.picks) throw bad(`picks must be a list of 1 to ${LIMITS.picks}`);
    const seen = new Set<string>();
    g.picks = o.picks.map((p: any, i: number) => {
      const pid = text(p?.id, `picks[${i}].id`, 30);
      if (seen.has(pid)) throw bad(`picks[${i}].id is used twice`);
      seen.add(pid);
      if (!Array.isArray(p.faces) || !p.faces.length) throw bad(`picks[${i}].faces must list the faces that win`);
      return { id: pid, label: text(p.label, `picks[${i}].label`, 40), faces: p.faces.map((f: unknown, j: number) => whole(f, `picks[${i}].faces[${j}]`, lo, hi)), x: xOf(p.x, `picks[${i}].x`) };
    });
  }
  if (o.pays !== undefined) {
    if (!Array.isArray(o.pays) || !o.pays.length || o.pays.length > LIMITS.pays) throw bad(`pays must be a list of 1 to ${LIMITS.pays}`);
    g.pays = o.pays.map((p: any, i: number) => {
      if (!['allSame', 'pair', 'face', 'count'].includes(p?.when)) throw bad(`pays[${i}].when must be allSame, pair, face or count`);
      const out: PayDef = { when: p.when, x: xOf(p.x, `pays[${i}].x`) };
      if (p.when !== 'pair' && p.face !== undefined) out.face = whole(p.face, `pays[${i}].face`, lo, hi);
      if ((p.when === 'face' || p.when === 'count') && out.face === undefined) throw bad(`pays[${i}] needs a face`);
      if (p.when === 'count') out.n = whole(p.n, `pays[${i}].n`, 1, dice.count, 1);
      if (p.label) out.label = text(p.label, `pays[${i}].label`, 40);
      return out;
    });
  }
  if (g.win === 'picks' && !g.picks) throw bad('win: picks needs a list of picks');
  if (g.win === 'pays' && !g.pays) throw bad('win: pays needs a pay table');
  if (o.bankLabel) g.bankLabel = text(o.bankLabel, 'bankLabel', 20);
  if (o.cards) {
    if (dice.faces || dice.zero) throw bad('a card game has no die faces');
    // cut: how far into the shoe the cut card sits (percent): when it comes out, the dealer shuffles before the next hand.
    g.cards = { decks: whole(o.cards.decks, 'cards.decks', 1, 8, 1), cut: whole(o.cards.cut, 'cards.cut', 40, 95, 75) };
    if (g.reroll) throw bad('a card game draws cards (push: add), it has no re-rolls');
  }
  if (o.wheel !== undefined) {
    if (!dice.zero || dice.count !== 1) throw bad('a wheel is one spin with faces from 0 (dice: { count: 1, zero: true })');
    if (!Array.isArray(o.wheel) || o.wheel.length !== dice.sides) throw bad('wheel must list every pocket once, in order round the wheel');
    const w = o.wheel.map((x: unknown, i: number) => whole(x, `wheel[${i}]`, 0, dice.sides - 1));
    if (new Set(w).size !== w.length) throw bad('wheel lists a pocket twice');
    g.wheel = w;
  }
  if (o.weights !== undefined) {
    if (g.cards) throw bad('a card game has no weights');
    if (!Array.isArray(o.weights) || o.weights.length !== dice.sides) throw bad('weights must give every face a number of stops');
    g.weights = o.weights.map((x: unknown, i: number) => whole(x, `weights[${i}]`, 0, 100));
    if (!g.weights!.some((x) => x > 0)) throw bad('weights need at least one stop');
  }
  if (o.numberX !== undefined) {
    if (g.win !== 'picks') throw bad('numberX (a stake on one number) is for wheel games (win: picks)');
    g.numberX = xOf(o.numberX, 'numberX');
  }
  if (o.double) {
    if (mode !== 'house' || g.push?.mode !== 'add') throw bad('double down is for house games where you take more (push: add)');
    g.double = true;
  }
  if (o.naturalX !== undefined) {
    if (!g.cards || g.win !== 'beatHouse') throw bad('naturalX (twenty-one on the deal) is for card games against the House');
    g.naturalX = xOf(o.naturalX, 'naturalX');
  }
  return g;
}

// ---- cards ----------------------------------------------------------------------------------------------------------

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];
/** A card is a number: rank = n % 13 (0 is the ace), suit = floor(n / 13) % 4. */
export const cardRank = (c: number) => RANKS[((c % 13) + 13) % 13];
export const cardSuit = (c: number) => SUITS[Math.floor(c / 13) % 4];
export const cardName = (c: number) => `${cardRank(c)}${cardSuit(c)}`;
/** Twenty-one count: aces 11 unless that busts the hand, then 1; faces 10. */
export function twentyOne(cards: number[]): number {
  let t = 0, aces = 0;
  for (const c of cards) { const r = ((c % 13) + 13) % 13; if (r === 0) { t += 11; aces++; } else t += Math.min(10, r + 1); }
  while (t > 21 && aces) { t -= 10; aces--; }
  return t;
}
/** A soft hand: an ace still counted as 11. */
export function softHand(cards: number[]): boolean {
  let t = 0, aces = 0;
  for (const c of cards) { const r = ((c % 13) + 13) % 13; if (r === 0) { t += 11; aces++; } else t += Math.min(10, r + 1); }
  while (t > 21 && aces) { t -= 10; aces--; }
  return aces > 0;
}
/** The pick a stake names: one of the game's picks, or "n:17" (a single number on a wheel). */
export function pickOf(def: GameDef, id: string | null | undefined): PickDef | null {
  if (!id) return null;
  const named = def.picks?.find((p) => p.id === id);
  if (named) return named;
  const m = /^n:(\d{1,3})$/.exec(id);
  if (!m || def.numberX === undefined) return null;
  const n = Number(m[1]);
  if (n < (def.dice.zero ? 0 : 1) || n > (def.dice.zero ? def.dice.sides - 1 : def.dice.sides)) return null;
  return { id, label: `${n}${def.wheel ? ` ${pocketColour(n)}` : ''}`, faces: [n], x: def.numberX };
}
const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
/** The colour of a pocket on a 0..36 wheel. */
export const pocketColour = (n: number) => (n === 0 ? 'green' : REDS.has(n) ? 'red' : 'black');
/** The shoe: cards left, its size, where the cut card sits (cards left when it comes out), shuffles so far. */
export function shoeOf(def: GameDef, st: Pick<State, 'shoe' | 'shuffles'>): { left: number; size: number; cutAt: number; shuffles: number } | null {
  if (!def.cards) return null;
  const size = def.cards.decks * 52;
  return { left: st.shoe?.length ?? size, size, cutAt: Math.round(size * (1 - (def.cards.cut ?? 75) / 100)), shuffles: st.shuffles ?? 0 };
}
const cutReached = (def: GameDef, st: State) => !st.shoe || st.shoe.length <= shoeOf(def, st)!.cutAt;

/** The dealer shuffles the whole shoe now (the GM's call, between hands). */
export function shuffleShoe(def: GameDef, st0: State, rng: Rng): Applied {
  if (!def.cards) throw bad('Only a card game has a shoe');
  if (st0.phase === 'act' || st0.phase === 'bet') throw bad('Shuffle between hands');
  const st = clone(st0);
  st.shoe = shuffled(def.cards.decks * 52, rng);
  st.shuffles = (st.shuffles ?? 0) + 1;
  const l: Line = { round: st.round, text: 'The dealer shuffles the shoe.' };
  st.log.push(l);
  return { state: st, coin: [], lines: [l] };
}

/** Cards a seat has not seen: the shoe and every card face down that is not its own. What a card counter could know. */
export function unseenFor(st: State, seatId: string): number[] {
  const out = [...(st.shoe ?? [])];
  for (const s of st.seats) if (s.id !== seatId && s.hand && !s.hand.revealed) for (const i of s.hand.hidden) out.push(s.hand.dice[i]);
  return out;
}

/** Players may roll real dice at the table for this game (plain numbered dice only). */
export const tableDiceOk = (def: GameDef) => !def.cards && !def.wheel && !def.weights && !def.dice.faces;

/** Problems with a list of games, as sentences (empty: good). For a mod's content.tavernGames. */
export function checkGames(v: unknown): string[] {
  if (!Array.isArray(v)) return ['must be a list of games'];
  if (v.length > 24) return ['holds at most 24 games'];
  const out: string[] = [];
  const ids = new Set<string>();
  v.forEach((g, i) => {
    try { const p = parseGame(g); if (ids.has(p.id)) out.push(`game ${i + 1} reuses the id ${p.id}`); ids.add(p.id); } catch (e: any) { out.push(`game ${i + 1}: ${e.message}`); }
  });
  return out;
}

// ---- state ----------------------------------------------------------------------------------------------------------

export type SeatKind = 'player' | 'npc' | 'house';
export type Control = 'player' | 'auto' | 'gm';
export interface RollRec { round: number; kind: 'roll' | 'reroll' | 'push' | 'house'; dice: number[]; value: number; bust?: boolean; loaded?: boolean; hidden?: number[] }
export interface Hand {
  dice: number[];
  /** Indexes of dice face down to everyone but the seat (and the GM) until the round ends. */
  hidden: number[];
  unbanked: number;
  done: boolean;
  bust: boolean;
  rerolls: number;
  pushes: number;
  stakeCp: number;
  pick: string | null;
  /** House games: what came back this round (stake included). */
  paidCp: number;
  revealed: boolean;
  /** Real dice at the table: the player has not rolled this hand yet. */
  waiting?: boolean;
  doubled?: boolean;
}
export interface Seat {
  id: string;
  kind: SeatKind;
  name: string;
  blurb: string;
  portrait: string;
  accountId: string | null;
  npcId: string | null;
  control: Control;
  temperament: Temperament | null;
  /** Sleight of Hand bonus (cheats, and anyone accused). */
  sleight: number;
  payFrom: 'self' | 'party';
  /** What the seat can still spend. Players: refreshed from their purse by the server. The House: unlimited. */
  purseCp: number;
  /** Bets into the pot this game (buy-in, antes, raises): the side pots are cut from these. */
  betCp: number;
  /** Re-roll fees: into the main pot. */
  feesCp: number;
  roundCp: number;
  wonCp: number;
  total: number;
  status: 'in' | 'paused' | 'out' | 'caught';
  folded: boolean;
  sitOut: boolean;
  hand: Hand | null;
  history: RollRec[];
  cheats: number;
  loadedNext: boolean;
  allIn: boolean;
}
export interface Line { round: number; text: string; gm?: boolean; seat?: string }
export interface Options {
  rakePct: number;
  tableLimitCp: number | null;
  maxBetCp: number | null;
  cheating: boolean;
  cheatChance: number;
  houseBias: number;
  turnSecs: number;
  tellDc: number;
  houseWatch: number;
  /** Players roll their own dice at the table and tap the faces (plain numbered dice games only). */
  tableDice: boolean;
}
export const DEFAULT_OPTIONS: Options = { rakePct: 0, tableLimitCp: null, maxBetCp: null, cheating: true, cheatChance: 30, houseBias: 0, turnSecs: 0, tellDc: 13, houseWatch: 3, tableDice: false };
export interface Bet { current: number; toAct: string[]; raises: number }
export interface Pot { cp: number; eligible: string[]; winners: string[]; rakeCp: number }
export interface Result { pots: Pot[]; payouts: Record<string, number>; houseCp: number; text: string }
export interface State {
  v: 1;
  round: number;
  phase: 'setup' | 'stake' | 'roll' | 'bet' | 'act' | 'done';
  seats: Seat[];
  potCp: number;
  bet: Bet | null;
  opts: Options;
  log: Line[];
  result: Result | null;
  /** The House's net this game (what it took less what it paid). */
  houseCp: number;
  moves: number;
  /** Card games: the shoe still to deal, top card last. Never shown to anyone. */
  shoe?: number[];
  /** Coin the House added to the pot (it goes to the main pot). */
  bonusCp?: number;
  /** Card games: how many times the shoe has been shuffled. */
  shuffles?: number;
  /** How long the last player took over a move (seconds): NPCs read a fast, sure move or a long pause. */
  tempo?: { seat: string; name: string; secs: number; round: number };
}
/** faces: real dice rolled at the table (the faces the player tapped), used instead of the server's roll. */
export type Move =
  | { type: 'bank' }
  | { type: 'reroll'; dice: number[]; faces?: number[] }
  | { type: 'push'; faces?: number[] }
  | { type: 'roll'; faces?: number[] }
  | { type: 'double' }
  | { type: 'stake'; cp: number; pick?: string }
  | { type: 'sit' }
  | { type: 'call' }
  | { type: 'raise'; cp: number }
  | { type: 'fold' };
/** Coin that moved: negative is paid in by the seat, positive paid out to it. */
export interface CoinMove { seat: string; cp: number; reason: string }
export interface Applied { state: State; coin: CoinMove[]; lines: Line[] }

export const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const allSame = (xs: number[]) => xs.length > 1 && xs.every((x) => x === xs[0]);

export function newSeat(p: Partial<Seat> & Pick<Seat, 'id' | 'kind' | 'name'>): Seat {
  return {
    blurb: '', portrait: '', accountId: null, npcId: null, control: p.kind === 'player' ? 'player' : 'auto', temperament: null, sleight: 0, payFrom: 'self',
    purseCp: 0, betCp: 0, feesCp: 0, roundCp: 0, wonCp: 0, total: 0, status: 'in', folded: false, sitOut: false, hand: null, history: [], cheats: 0, loadedNext: false, allIn: false,
    ...p,
  };
}

export function newState(def: GameDef, seats: Seat[], opts: Partial<Options> = {}): State {
  const list = [...seats];
  if (def.house && !list.some((s) => s.kind === 'house')) list.push(newSeat({ id: 'house', kind: 'house', name: 'The House', control: 'auto', purseCp: Number.MAX_SAFE_INTEGER }));
  return { v: 1, round: 0, phase: 'setup', seats: list, potCp: 0, bet: null, opts: { ...DEFAULT_OPTIONS, ...opts }, log: [], result: null, houseCp: 0, moves: 0 };
}

// ---- dice -----------------------------------------------------------------------------------------------------------

const lowFace = (def: GameDef) => (def.dice.zero ? 0 : 1);
const highFace = (def: GameDef) => (def.dice.zero ? def.dice.sides - 1 : def.dice.sides);
/** One face from a die (weighted when the game has reels). */
function die(def: GameDef, rng: Rng): number {
  if (!def.weights) return rng.int(lowFace(def), highFace(def));
  const total = sum(def.weights);
  let k = rng.int(1, total);
  for (let i = 0; i < def.weights.length; i++) { k -= def.weights[i]; if (k <= 0) return lowFace(def) + i; }
  return highFace(def);
}
export const faceName = (def: GameDef, v: number) => (def.cards ? cardName(v) : def.dice.faces?.[v - lowFace(def)] ?? String(v));

/** Where the next die or card comes from: faces rolled at the table first, then the shoe (cards) or the rng. */
export type Draw = () => number;
function drawer(def: GameDef, st: State, rng: Rng, faces?: number[]): Draw {
  const given = faces ? [...faces] : [];
  return () => {
    if (given.length) return given.shift()!;
    if (!def.cards) return die(def, rng);
    // The shoe only runs dry mid-hand if someone set the cut card very deep: then shuffle on the spot.
    if (!st.shoe?.length) { st.shoe = shuffled(def.cards.decks * 52, rng); st.shuffles = (st.shuffles ?? 0) + 1; }
    return st.shoe.pop()!;
  };
}
/** 0..n-1 shuffled (Fisher-Yates on the seeded rng). */
function shuffled(n: number, rng: Rng): number[] {
  const a = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = rng.int(0, i); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
/** What the dice or cards add up to (twenty-one count for cards). */
const points = (def: GameDef, dice: number[]) => (def.cards ? twentyOne(dice) : sum(dice));

/** What a hand is worth now (0 when it busted). */
export function handValue(def: GameDef, h: Pick<Hand, 'dice' | 'unbanked' | 'bust'>): number {
  if (h.bust) return 0;
  if (def.push?.mode === 'again') return h.unbanked;
  const v = points(def, h.dice);
  return def.allSameX && allSame(h.dice) ? v * def.allSameX : v;
}
const bustSum = (def: GameDef, s: number) => !!def.bust?.sumIs?.includes(s);
const bustOver = (def: GameDef, s: number) => def.bust?.sumOver !== undefined && s > def.bust.sumOver;

/** Better of two hands for the seat holding them: not bust first, then the higher value. */
const better = (def: GameDef, a: Hand, b: Hand) => (a.bust !== b.bust ? (a.bust ? b : a) : handValue(def, b) > handValue(def, a) ? b : a);

/** Roll for a hand: kind roll (a fresh hand), push or reroll (dice indexes). Loaded: two tries, the better one kept. */
function rollInto(def: GameDef, h: Hand, kind: 'roll' | 'push' | 'reroll', draw: Draw, idx: number[] = [], loaded = false): Hand {
  const once = (): Hand => {
    const n: Hand = { ...h, dice: [...h.dice], hidden: [...h.hidden] };
    if (kind === 'roll') {
      n.dice = Array.from({ length: def.dice.count }, draw);
      n.unbanked = 0; n.bust = false;
      if (def.push?.mode === 'again') { const s = sum(n.dice); if (bustSum(def, s)) n.bust = true; else n.unbanked = s; }
      else if (bustOver(def, points(def, n.dice))) n.bust = true;
    } else if (kind === 'push') {
      if (def.push!.mode === 'again') {
        n.dice = Array.from({ length: def.push!.dice }, draw);
        const s = sum(n.dice);
        if (bustSum(def, s)) { n.bust = true; n.unbanked = 0; } else n.unbanked += s;
      } else {
        for (let i = 0; i < def.push!.dice; i++) n.dice.push(draw());
        if (bustOver(def, points(def, n.dice))) n.bust = true;
      }
      n.pushes++;
    } else {
      for (const i of idx) n.dice[i] = draw();
      if (bustOver(def, points(def, n.dice))) n.bust = true;
      n.rerolls++;
    }
    return n;
  };
  const a = once();
  return loaded ? better(def, a, once()) : a;
}

const emptyHand = (): Hand => ({ dice: [], hidden: [], unbanked: 0, done: false, bust: false, rerolls: 0, pushes: 0, stakeCp: 0, pick: null, paidCp: 0, revealed: false });

// ---- who acts -------------------------------------------------------------------------------------------------------

const playing = (s: Seat) => s.status === 'in' && !s.sitOut && !s.folded;
/** Seats that must move now (the House never: it plays by its rule). */
export function pending(st: State): string[] {
  if (st.phase === 'stake') return st.seats.filter((s) => s.kind !== 'house' && playing(s) && s.hand && !s.hand.stakeCp).map((s) => s.id);
  if (st.phase === 'roll') return st.seats.filter((s) => s.kind !== 'house' && playing(s) && s.hand?.waiting).map((s) => s.id);
  if (st.phase === 'bet') return st.bet?.toAct.length ? [st.bet.toAct[0]] : [];
  if (st.phase === 'act') return st.seats.filter((s) => s.kind !== 'house' && playing(s) && s.hand && !s.hand.done).map((s) => s.id);
  return [];
}
const seatOf = (st: State, id: string) => st.seats.find((s) => s.id === id);

/** What a seat may still put in this round and this game under the table's limits. */
export function room(st: State, s: Seat): number {
  if (s.kind === 'house') return Number.MAX_SAFE_INTEGER;
  let r = s.purseCp;
  if (st.opts.maxBetCp !== null) r = Math.min(r, st.opts.maxBetCp - s.roundCp);
  if (st.opts.tableLimitCp !== null) r = Math.min(r, st.opts.tableLimitCp - s.betCp - s.feesCp);
  return Math.max(0, r);
}

const subsets = (n: number): number[][] => {
  const out: number[][] = [];
  for (let m = 1; m < 1 << n; m++) out.push([...Array(n).keys()].filter((i) => m & (1 << i)));
  return out;
};

/** The moves a seat may make now. Re-rolls: every set of dice up to four dice; with more, the lowest 1..n. */
export function legalMoves(def: GameDef, st: State, seatId: string): Move[] {
  const s = seatOf(st, seatId);
  if (!s || !pending(st).includes(seatId) || !s.hand) return [];
  const out: Move[] = [];
  if (st.phase === 'stake') {
    const st0 = def.stake!;
    const can = room(st, s);
    const amounts = [...new Set([1, 2, 5, 10, 20, 50].map((k) => st0.minCp * k).filter((c) => c <= st0.maxCp && c <= can))];
    for (const cp of amounts) {
      if (def.picks) for (const p of def.picks) out.push({ type: 'stake', cp, pick: p.id });
      else out.push({ type: 'stake', cp });
    }
    out.push({ type: 'sit' });
    return out;
  }
  if (st.phase === 'roll') return [{ type: 'roll' }];
  if (st.phase === 'bet') {
    const b = st.bet!;
    const toCall = b.current - s.roundCp;
    const can = room(st, s);
    if (toCall > 0) out.push({ type: 'fold' });
    out.push({ type: 'call' });
    if (b.raises < def.betting!.maxRaises && can > toCall) {
      for (const k of [1, 2, 4]) { const cp = toCall + def.betting!.minRaiseCp * k; if (cp <= can) out.push({ type: 'raise', cp }); }
    }
    return out;
  }
  // act
  out.push({ type: 'bank' });
  if (s.hand.bust) return out;
  if (def.reroll && s.hand.rerolls < def.reroll.maxPerRound) {
    const n = s.hand.dice.length;
    const sets = n <= 4 ? subsets(n) : [...Array(n).keys()].map((k) => [...s.hand!.dice.keys()].sort((a, b) => s.hand!.dice[a] - s.hand!.dice[b]).slice(0, k + 1).sort((a, b) => a - b));
    for (const set of sets) if (def.reroll.costCp * set.length <= room(st, s)) out.push({ type: 'reroll', dice: set });
  }
  if (def.push && s.hand.pushes < def.push.max) out.push({ type: 'push' });
  if (def.double && s.hand.dice.length === def.dice.count && !s.hand.pushes && s.hand.stakeCp && room(st, s) >= s.hand.stakeCp) out.push({ type: 'double' });
  return out;
}

/** How many dice a move rolls (for faces rolled at the table). */
function rollsFor(def: GameDef, m: Move): number {
  if (m.type === 'roll') return def.dice.count;
  if (m.type === 'push') return def.push?.dice ?? 0;
  if (m.type === 'reroll') return m.dice.length;
  return 0;
}
/** Faces rolled at the table are allowed: real dice on, a player's seat, a plain dice game, the right count, real faces. */
function facesOk(def: GameDef, st: State, s: Seat, m: Move): boolean {
  const faces = (m as any).faces as unknown;
  if (faces === undefined) return true;
  if (!st.opts.tableDice || s.kind !== 'player' || !tableDiceOk(def) || !Array.isArray(faces)) return false;
  return faces.length === rollsFor(def, m) && faces.every((f) => Number.isInteger(f) && f >= lowFace(def) && f <= highFace(def));
}

/** Is this move allowed now? (Any set of dice may be re-rolled, not only the listed ones.) */
export function isLegal(def: GameDef, st: State, seatId: string, m: Move): boolean {
  const legal = legalMoves(def, st, seatId);
  const s0 = seatOf(st, seatId);
  if (!m || !s0 || !facesOk(def, st, s0, m)) return false;
  if (m.type === 'stake') {
    // Any amount inside the limits, on any pick the game has (single numbers too on a wheel).
    if (!legal.some((x) => x.type === 'stake')) return false;
    const lim = def.stake!;
    if (!Number.isInteger(m.cp) || m.cp < lim.minCp || m.cp > lim.maxCp || m.cp > room(st, s0)) return false;
    return def.picks || def.numberX !== undefined ? !!pickOf(def, m.pick) : m.pick === undefined || m.pick === null;
  }
  if (m?.type === 'reroll') {
    const s = seatOf(st, seatId);
    if (!s?.hand || !legal.some((x) => x.type === 'reroll')) return false;
    const set = [...new Set(m.dice)].sort((a, b) => a - b);
    return set.length > 0 && set.length === m.dice.length && set.every((i) => Number.isInteger(i) && i >= 0 && i < s.hand!.dice.length) && def.reroll!.costCp * set.length <= room(st, s);
  }
  return legal.some((x) => sameMove(x, m));
}
export const sameMove = (a: Move, b: Move) => !!a && !!b && a.type === b.type && JSON.stringify(normMove(a)) === JSON.stringify(normMove(b));
const normMove = (m: any) => (m.type === 'reroll' ? { type: 'reroll', dice: [...m.dice].sort((x: number, y: number) => x - y) } : m.type === 'stake' ? { type: 'stake', cp: m.cp, pick: m.pick ?? null } : m.type === 'raise' ? { type: 'raise', cp: m.cp } : { type: m.type });

// ---- describing moves (for buttons, the Arbiter and the small model) -------------------------------------------------

export function moveLabel(def: GameDef, st: State, seatId: string, m: Move): string {
  const s = seatOf(st, seatId);
  const h = s?.hand;
  switch (m.type) {
    case 'bank': return h?.bust ? 'Done' : `${def.bankLabel ?? (def.push?.mode === 'add' ? 'Stand' : 'Bank')} ${h ? handValue(def, h) : 0}`;
    case 'reroll': return `Re-roll ${m.dice.map((i) => faceName(def, h?.dice[i] ?? 0)).join(', ')}${def.reroll?.costCp ? ` (${coinText(def.reroll.costCp * m.dice.length)})` : ''}`;
    case 'push': return def.push?.label ?? (def.push?.mode === 'add' ? 'Hit' : 'Roll again');
    case 'roll': return `Roll ${def.dice.count}d${def.dice.sides}`;
    case 'double': return `Double down (${coinText(h?.stakeCp ?? 0)} more)`;
    case 'stake': return `Stake ${coinText(m.cp)}${m.pick ? ` on ${pickOf(def, m.pick)?.label ?? m.pick}` : ''}`;
    case 'sit': return 'Sit this round out';
    case 'call': { const toCall = (st.bet?.current ?? 0) - (s?.roundCp ?? 0); return toCall <= 0 ? 'Check' : toCall >= (s ? room(st, s) : 0) ? `All in (${coinText(s ? room(st, s) : 0)})` : `Call ${coinText(toCall)}`; }
    case 'raise': return `Raise to ${coinText((s?.roundCp ?? 0) + m.cp)}`;
    case 'fold': return 'Fold';
  }
}

/** The chance a push busts this hand, worked out from the dice (exact for up to 4 dice). */
export function bustChance(def: GameDef, h: Hand, unseen?: number[]): number {
  if (!def.push || h.bust) return 0;
  if (def.cards) {
    // One more card from what this player has not seen (the shoe and face-down cards), else from a full deck.
    if (def.bust?.sumOver === undefined) return 0;
    const pool = unseen?.length ? unseen : [...Array(13).keys()];
    return pool.filter((c) => twentyOne([...h.dice, c]) > def.bust!.sumOver!).length / pool.length;
  }
  const n = def.push.dice;
  const faces = highFace(def) - lowFace(def) + 1;
  if (n > 4 || faces ** n > 20000) return 0;
  let busts = 0, total = 0;
  const walk = (k: number, s: number) => {
    if (k === n) { total++; if (def.push!.mode === 'again' ? bustSum(def, s) : bustOver(def, sum(h.dice) + s)) busts++; return; }
    for (let f = lowFace(def); f <= highFace(def); f++) walk(k + 1, s + f);
  };
  walk(0, 0);
  return total ? busts / total : 0;
}

/** A move in words for a model: what it does and what it risks. */
export function moveDoc(def: GameDef, st: State, seatId: string, m: Move): string {
  const s = seatOf(st, seatId)!;
  const h = s.hand!;
  const v = handValue(def, h);
  switch (m.type) {
    case 'bank': return `Bank now and keep ${v} points this round (safe, ends the turn).`;
    case 'push': { const p = Math.round(bustChance(def, h, def.cards ? unseenFor(st, seatId) : undefined) * 100); return def.push!.mode === 'again' ? `Roll again: add another roll to the ${v} points not banked yet, with a ${p}% chance of losing them all (greedy, risky).` : `Hit: take another ${def.cards ? 'card' : 'die'} on a hand worth ${v}, with a ${p}% chance of going bust (risky).`; }
    case 'reroll': return `Re-roll the dice showing ${m.dice.map((i) => h.dice[i]).join(', ')} for ${coinText((def.reroll?.costCp ?? 0) * m.dice.length)} into the pot, hoping to beat ${v}${def.allSameX ? ` (all dice the same multiplies by ${def.allSameX})` : ''}.`;
    case 'stake': { const p = pickOf(def, m.pick); return `Stake ${coinText(m.cp)}${p ? ` on ${p.label} (pays ${p.x}x the stake back, ${Math.round(pickChance(def, p) * 1000) / 10}% chance)` : ''} this round.`; }
    case 'roll': return 'Roll your dice for this round.';
    case 'double': return `Double the stake on a hand worth ${v} and take exactly one more card (bold; best on 10 or 11).`;
    case 'sit': return 'Sit this round out and keep the coin (cautious).';
    case 'call': return `${moveLabel(def, st, seatId, m)}: stay in the hand worth ${v} without raising.`;
    case 'raise': return `Raise by ${coinText(m.cp)} on a hand worth ${v} (bold; others must match or fold).`;
    case 'fold': return `Fold a hand worth ${v} and lose what is already in the pot (gives up).`;
  }
}

// ---- applying -------------------------------------------------------------------------------------------------------

/** Start the game: everyone buys in (a seat that cannot is left out), then round 1. */
export function start(def: GameDef, st0: State, rng: Rng): Applied {
  if (st0.phase !== 'setup') throw bad('The game has already started');
  const st = clone(st0);
  const coin: CoinMove[] = [];
  const lines: Line[] = [];
  const say = (t: string, gm = false, seat?: string) => { const l: Line = { round: 0, text: t, ...(gm ? { gm: true } : {}), ...(seat ? { seat } : {}) }; lines.push(l); };
  const sitting = st.seats.filter((s) => s.status === 'in');
  if (sitting.filter((s) => s.kind !== 'house').length < 1) throw bad('Nobody is seated');
  if (def.mode === 'pot' && sitting.length < 2) throw bad('A pot game needs at least two seats');
  say(`${def.name} begins: ${sitting.map((s) => s.name).join(', ')}.`);
  if (def.mode === 'pot' && def.buyInCp) {
    for (const s of sitting) {
      if (room(st, s) < def.buyInCp) { s.status = 'out'; say(`${s.name} cannot cover the buy-in of ${coinText(def.buyInCp)} and leaves the table.`, false, s.id); continue; }
      pay(st, s, def.buyInCp, 'bet', coin, `Buy-in at ${def.name}`);
    }
    if (st.seats.filter((s) => s.status === 'in').length < 2) throw bad('Fewer than two seats can cover the buy-in');
    say(`The pot opens at ${coinText(st.potCp)}.`);
  }
  startRound(def, st, rng, coin, lines);
  st.log.push(...lines);
  return { state: settleChecks(def, st, rng, coin, lines), coin, lines };
}

function pay(st: State, s: Seat, cp: number, kind: 'bet' | 'fee', coin: CoinMove[], reason: string) {
  if (cp <= 0) return;
  if (s.kind !== 'house') s.purseCp -= cp;
  if (kind === 'bet') s.betCp += cp; else s.feesCp += cp;
  s.roundCp += cp;
  st.potCp += cp;
  coin.push({ seat: s.id, cp: -cp, reason });
}

function startRound(def: GameDef, st: State, rng: Rng, coin: CoinMove[], lines: Line[]) {
  st.round++;
  const r = st.round;
  const say = (t: string, gm = false, seat?: string) => lines.push({ round: r, text: t, ...(gm ? { gm: true } : {}), ...(seat ? { seat } : {}) });
  say(`Round ${r} of ${def.rounds}.`);
  if (def.cards && cutReached(def, st)) {
    const first = !st.shoe;
    st.shoe = shuffled(def.cards.decks * 52, rng);
    st.shuffles = (st.shuffles ?? 0) + 1;
    say(first ? `The dealer shuffles ${def.cards.decks} ${def.cards.decks === 1 ? 'deck' : 'decks'} into the shoe and places the cut card.` : 'The cut card came out: the dealer shuffles the shoe before this hand.');
  }
  for (const s of st.seats) {
    s.roundCp = 0;
    s.hand = null;
    s.sitOut = s.status !== 'in';
    if (s.status !== 'in' || s.folded) continue;
    if (def.mode === 'pot' && def.anteCp && s.kind !== 'house') {
      const can = room(st, s);
      if (can <= 0) { s.sitOut = true; say(`${s.name} has nothing left for the ante and sits out.`, false, s.id); continue; }
      const cp = Math.min(def.anteCp, can);
      if (cp < def.anteCp) { s.allIn = true; say(`${s.name} is all in on the ante (${coinText(cp)}).`, false, s.id); }
      pay(st, s, cp, 'bet', coin, `Ante at ${def.name}`);
    }
    if (def.mode === 'house' && s.kind !== 'house' && room(st, s) < def.stake!.minCp) { s.sitOut = true; say(`${s.name} cannot cover the smallest stake and sits out.`, false, s.id); continue; }
    s.hand = emptyHand();
  }
  if (def.mode === 'house') { st.phase = 'stake'; return; }
  st.phase = 'act';
  rollAll(def, st, rng, lines);
  if ((st.phase as State['phase']) !== 'roll') openActions(def, st);
}

function loadedFor(st: State, s: Seat, rng: Rng): boolean {
  if (s.kind === 'house') return st.opts.houseBias > 0 && rng.int(1, 100) <= st.opts.houseBias;
  if (s.loadedNext) { s.loadedNext = false; return true; }
  return st.opts.cheating && s.temperament === 'cheat' && s.kind === 'npc' && rng.int(1, 100) <= st.opts.cheatChance;
}

function record(def: GameDef, st: State, s: Seat, kind: RollRec['kind'], loaded: boolean, lines: Line[]) {
  const h = s.hand!;
  const rec: RollRec = { round: st.round, kind, dice: [...h.dice], value: handValue(def, h), ...(h.bust ? { bust: true } : {}), ...(loaded ? { loaded: true } : {}), ...(h.hidden.length ? { hidden: [...h.hidden] } : {}) };
  s.history.push(rec);
  if (s.history.length > LIMITS.history) s.history.splice(0, s.history.length - LIMITS.history);
  if (loaded) { s.cheats++; lines.push({ round: st.round, text: `${s.name} rolled with loaded dice (${rec.dice.join(', ')}).`, gm: true, seat: s.id }); }
}

function rollAll(def: GameDef, st: State, rng: Rng, lines: Line[]) {
  // A wheel spins once for the whole table; reels and dice roll for each seat.
  const spin = def.wheel ? drawer(def, st, rng)() : null;
  for (const s of st.seats) {
    if (!s.hand || !playing(s)) continue;
    if (st.opts.tableDice && s.kind === 'player' && tableDiceOk(def)) { s.hand.waiting = true; continue; }
    rollSeat(def, st, s, spin !== null ? () => spin : drawer(def, st, rng), spin === null && loadedFor(st, s, rng), lines);
  }
  if (spin !== null) lines.push({ round: st.round, text: `The wheel stops on ${spin} ${pocketColour(spin)}.` });
  if (st.seats.some((s) => s.hand?.waiting && playing(s))) st.phase = 'roll';
}

/** Deal or roll a seat's fresh hand. The House hides its last cards or dice (the hole card). */
function rollSeat(def: GameDef, st: State, s: Seat, draw: Draw, loaded: boolean, lines: Line[]) {
  const stake = s.hand!.stakeCp, pick = s.hand!.pick;
  s.hand = { ...rollInto(def, s.hand!, 'roll', draw, [], loaded), stakeCp: stake, pick, waiting: false };
  const n = s.hand.dice.length;
  const hideN = Math.min(n, s.kind === 'house' ? def.house?.hidden ?? 0 : def.hidden ? n : 0);
  s.hand.hidden = s.kind === 'house' ? [...Array(hideN).keys()].map((i) => n - hideN + i) : [...Array(hideN).keys()];
  record(def, st, s, s.kind === 'house' ? 'house' : 'roll', loaded, lines);
  if (s.hand.bust) { s.hand.done = true; lines.push({ round: st.round, text: `${s.name} busts on the first roll.`, seat: s.id }); }
  // Twenty-one on the deal stands by itself: there is nothing better to draw for.
  else if (def.cards && def.bust?.sumOver !== undefined && handValue(def, s.hand) === def.bust.sumOver && s.kind !== 'house') { s.hand.done = true; lines.push({ round: st.round, text: `${s.name} has ${def.bust.sumOver} on the deal.`, seat: s.id }); }
}

function openActions(def: GameDef, st: State) {
  const hasActs = !!(def.reroll || def.push);
  for (const s of st.seats) if (s.hand && !hasActs && s.kind !== 'house') s.hand.done = true;
  if (def.betting) {
    st.phase = 'bet';
    st.bet = { current: 0, toAct: st.seats.filter((s) => playing(s) && s.hand && !s.allIn && s.kind !== 'house').map((s) => s.id), raises: 0 };
    for (const s of st.seats) s.roundCp = 0;
  } else st.phase = 'act';
}

/** Apply one move for a seat. Throws on an illegal move (the caller checks first with isLegal). */
export function apply(def: GameDef, st0: State, seatId: string, m: Move, rng: Rng): Applied {
  if (!isLegal(def, st0, seatId, m)) throw bad('That move is not allowed now');
  const st = clone(st0);
  st.moves++;
  const coin: CoinMove[] = [];
  const lines: Line[] = [];
  const s = seatOf(st, seatId)!;
  const h = s.hand!;
  const say = (t: string, gm = false) => lines.push({ round: st.round, text: t, seat: s.id, ...(gm ? { gm: true } : {}) });
  switch (m.type) {
    case 'bank': h.done = true; say(h.bust ? `${s.name} is out of this round.` : `${s.name} ${def.push?.mode === 'add' ? 'stands on' : 'banks'} ${handValue(def, h)}.`); break;
    case 'roll': {
      // A player's own dice (tapped faces), or the server rolls them when they did not say.
      const loaded = !m.faces && loadedFor(st, s, rng);
      rollSeat(def, st, s, drawer(def, st, rng, m.faces), loaded, lines);
      say(`${s.name} rolls${m.faces ? ' at the table' : ''}${def.hidden ? '' : `: ${s.hand!.dice.map((v) => faceName(def, v)).join(', ')}`}.`);
      break;
    }
    case 'double': {
      pay(st, s, h.stakeCp, 'bet', coin, `Double down at ${def.name}`);
      h.stakeCp *= 2;
      h.doubled = true;
      const loaded = loadedFor(st, s, rng);
      Object.assign(h, rollInto(def, h, 'push', drawer(def, st, rng), [], loaded));
      record(def, st, s, 'push', loaded, lines);
      h.done = true;
      say(`${s.name} doubles down to ${coinText(h.stakeCp)} and draws ${faceName(def, h.dice[h.dice.length - 1])}${h.bust ? ': bust' : `: ${handValue(def, h)}`}.`);
      break;
    }
    case 'reroll': {
      const set = [...new Set(m.dice)].sort((a, b) => a - b);
      pay(st, s, (def.reroll?.costCp ?? 0) * set.length, 'fee', coin, `Re-roll at ${def.name}`);
      const loaded = !m.faces && loadedFor(st, s, rng);
      Object.assign(h, rollInto(def, h, 'reroll', drawer(def, st, rng, m.faces), set, loaded));
      record(def, st, s, 'reroll', loaded, lines);
      say(`${s.name} re-rolls ${set.length} ${set.length === 1 ? 'die' : 'dice'}${def.reroll?.costCp ? ` for ${coinText(def.reroll.costCp * set.length)}` : ''}${def.hidden ? '' : `: ${h.dice.map((v) => faceName(def, v)).join(', ')}`}.`);
      if (h.bust) { h.done = true; say(`${s.name} busts.`); } else if (h.rerolls >= def.reroll!.maxPerRound) { h.done = true; say(`${s.name} banks ${handValue(def, h)}.`); }
      break;
    }
    case 'push': {
      const loaded = !m.faces && loadedFor(st, s, rng);
      Object.assign(h, rollInto(def, h, 'push', drawer(def, st, rng, m.faces), [], loaded));
      record(def, st, s, 'push', loaded, lines);
      const shown = def.hidden ? '' : ` ${h.dice.map((v) => faceName(def, v)).join(', ')}`;
      if (h.bust) { h.done = true; say(`${s.name} rolls${shown} and busts${def.push!.mode === 'again' ? ', losing what was not banked' : ''}.`); }
      else { say(`${s.name} rolls${shown}: ${handValue(def, h)}${def.push!.mode === 'again' ? ' not banked yet' : ''}.`); if (h.pushes >= def.push!.max || (def.cards && handValue(def, h) === def.bust?.sumOver)) { h.done = true; say(`${s.name} banks ${handValue(def, h)}.`); } }
      break;
    }
    case 'stake': {
      pay(st, s, m.cp, 'bet', coin, `Stake at ${def.name}`);
      h.stakeCp = m.cp; h.pick = m.pick ?? null;
      say(`${s.name} stakes ${coinText(m.cp)}${m.pick ? ` on ${pickOf(def, m.pick)?.label}` : ''}.`);
      break;
    }
    case 'sit': s.sitOut = true; s.hand = null; say(`${s.name} sits this round out.`); break;
    case 'call': case 'raise': case 'fold': {
      const b = st.bet!;
      b.toAct = b.toAct.filter((x) => x !== s.id);
      if (m.type === 'fold') { s.folded = true; h.done = true; say(`${s.name} folds.`); break; }
      const toCall = b.current - s.roundCp;
      if (m.type === 'call') {
        const cp = Math.min(Math.max(0, toCall), room(st, s));
        pay(st, s, cp, 'bet', coin, `Call at ${def.name}`);
        if (toCall > 0 && cp < toCall) { s.allIn = true; say(`${s.name} is all in with ${coinText(cp)}.`); } else say(toCall > 0 ? `${s.name} calls ${coinText(cp)}.` : `${s.name} checks.`);
        if (room(st, s) <= 0 && def.mode === 'pot') s.allIn = true;
        break;
      }
      pay(st, s, m.cp, 'bet', coin, `Raise at ${def.name}`);
      b.current = s.roundCp;
      b.raises++;
      say(`${s.name} raises to ${coinText(b.current)}.`);
      if (room(st, s) <= 0) s.allIn = true;
      // Everyone still in the hand who has not matched it acts again, in seat order after the raiser.
      const order = st.seats.filter((x) => playing(x) && x.hand && !x.allIn && x.kind !== 'house' && x.id !== s.id);
      const at = st.seats.findIndex((x) => x.id === s.id);
      order.sort((a, c) => ((st.seats.indexOf(a) - at + st.seats.length) % st.seats.length) - ((st.seats.indexOf(c) - at + st.seats.length) % st.seats.length));
      b.toAct = order.map((x) => x.id);
      break;
    }
  }
  st.log.push(...lines);
  return { state: settleChecks(def, st, rng, coin, lines), coin, lines };
}

/** Move the game on after a move: roll when stakes are in, end betting, let the House play, score, next round, settle. */
function settleChecks(def: GameDef, st: State, rng: Rng, coin: CoinMove[], lines: Line[]): State {
  for (let guard = 0; guard < 40; guard++) {
    if (st.phase === 'done' || st.phase === 'setup') return st;
    const log0 = lines.length;
    if (st.phase === 'stake' && !pending(st).length) {
      rollAll(def, st, rng, lines);
      if ((st.phase as State['phase']) !== 'roll') openActions(def, st);
    } else if (st.phase === 'roll' && !pending(st).length) {
      openActions(def, st);
    } else if (st.phase === 'bet') {
      const alive = st.seats.filter((s) => playing(s) && s.hand && s.kind !== 'house');
      if (def.mode === 'pot' && alive.length <= 1) { endRound(def, st, rng, coin, lines, true); }
      else if (!st.bet!.toAct.length) { st.bet = null; st.phase = 'act'; if (!(def.reroll || def.push)) for (const s of st.seats) if (s.hand) s.hand.done = true; }
      else { st.log.push(...lines.slice(log0)); return st; }
    } else if (st.phase === 'act' && !pending(st).length) {
      housePlays(def, st, rng, lines);
      endRound(def, st, rng, coin, lines, false);
    } else { st.log.push(...lines.slice(log0)); return st; }
    st.log.push(...lines.slice(log0));
  }
  return st;
}

function housePlays(def: GameDef, st: State, rng: Rng, lines: Line[]) {
  const h = st.seats.find((s) => s.kind === 'house' && s.hand && s.status === 'in');
  if (!h?.hand) return;
  if (def.push && def.house?.hitBelow !== undefined) {
    while (!h.hand.bust && handValue(def, h.hand) < def.house.hitBelow && h.hand.pushes < def.push.max) {
      const loaded = loadedFor(st, h, rng);
      Object.assign(h.hand, rollInto(def, h.hand, 'push', drawer(def, st, rng), [], loaded));
      record(def, st, h, 'house', loaded, lines);
    }
  }
  h.hand.done = true;
}

function endRound(def: GameDef, st: State, rng: Rng, coin: CoinMove[], lines: Line[], early: boolean) {
  const r = st.round;
  const say = (t: string, seat?: string) => lines.push({ round: r, text: t, ...(seat ? { seat } : {}) });
  for (const s of st.seats) if (s.hand) { s.hand.revealed = true; s.hand.done = true; }
  const shown = (s: Seat) => s.hand ? `${s.hand.dice.map((v) => faceName(def, v)).join(', ')}${s.hand.bust ? ' (bust)' : ` = ${handValue(def, s.hand)}`}` : '';
  if (def.mode === 'pot') {
    for (const s of st.seats) if (s.hand && playing(s)) s.total += handValue(def, s.hand);
    const hs = st.seats.filter((s) => s.hand && playing(s));
    if (hs.length) say(`Round ${r}: ${hs.map((s) => `${s.name} ${shown(s)}`).join('; ')}.`);
    const contenders = st.seats.filter((s) => (s.status === 'in' || s.status === 'paused') && !s.folded);
    if (r >= def.rounds || early || contenders.length <= 1) { settlePot(def, st, rng, coin, lines); return; }
  } else {
    const house = st.seats.find((s) => s.kind === 'house');
    const hv = house?.hand ? handValue(def, house.hand) : 0;
    if (house?.hand) say(`The House shows ${shown(house)}.`);
    for (const s of st.seats) {
      if (!s.hand || s.kind === 'house' || !playing(s) || !s.hand.stakeCp) continue;
      const stake = s.hand.stakeCp;
      let back = 0;
      let how = '';
      if (def.win === 'beatHouse') {
        const v = handValue(def, s.hand);
        const natural = (x: Hand | null | undefined) => !!def.naturalX && !!x && !x.bust && !x.doubled && x.dice.length === def.dice.count && handValue(def, x) === 21;
        if (natural(s.hand) && !natural(house?.hand)) { back = Math.floor(stake * def.naturalX!); how = 'twenty-one on the deal'; }
        else if (natural(house?.hand) && !natural(s.hand)) how = 'loses to the House\'s twenty-one';
        else if (s.hand.bust) how = 'busts';
        else if (house?.hand?.bust || v > hv) { back = stake * 2; how = 'beats the House'; }
        else if (v === hv) { if (def.tie === 'push') { back = stake; how = 'ties: stake back'; } else how = 'ties: the House takes it'; }
        else how = 'loses to the House';
      } else if (def.win === 'picks') {
        const p = pickOf(def, s.hand!.pick);
        const face = s.hand.dice[0];
        if (p && p.faces.includes(face)) { back = Math.floor(stake * p.x); how = `wins on ${p.label}`; } else how = `loses on ${p?.label ?? 'a pick'}`;
      } else {
        const x = payFor(def, s.hand.dice);
        back = Math.floor(stake * x.x);
        how = x.label;
      }
      s.hand.paidCp = back;
      st.potCp -= stake;
      st.houseCp += stake - back;
      if (back) { s.purseCp += back; s.wonCp += back; coin.push({ seat: s.id, cp: back, reason: `${def.name}: ${how}` }); }
      say(`${s.name} ${shown(s)}: ${how}${back ? `, ${coinText(back)} back` : ''}.`, s.id);
    }
    if (r >= def.rounds) { st.phase = 'done'; st.result = { pots: [], payouts: Object.fromEntries(st.seats.filter((s) => s.wonCp).map((s) => [s.id, s.wonCp])), houseCp: st.houseCp, text: `${def.name} is over. ${houseLine(st)}` }; say(st.result.text); return; }
  }
  startRound(def, st, rng, coin, lines);
}

const houseLine = (st: State) => (st.houseCp > 0 ? `The House is up ${coinText(st.houseCp)}.` : st.houseCp < 0 ? `The House paid out ${coinText(-st.houseCp)} more than it took.` : 'The House broke even.');

/** The best line of a pay table these dice match ({ x: 0 } when none). */
export function payFor(def: GameDef, dice: number[]): { x: number; label: string } {
  let best = { x: 0, label: 'no match' };
  const count = (v: number) => dice.filter((d) => d === v).length;
  for (const p of def.pays ?? []) {
    let hit = false;
    if (p.when === 'allSame') hit = allSame(dice) && (p.face === undefined || dice[0] === p.face);
    else if (p.when === 'pair') hit = dice.some((v) => count(v) >= 2);
    else if (p.when === 'count') hit = count(p.face!) >= (p.n ?? 1);
    else hit = dice.includes(p.face!);
    if (hit && p.x > best.x) best = { x: p.x, label: p.label ?? (p.when === 'allSame' ? 'all the same' : p.when === 'pair' ? 'a pair' : p.when === 'count' ? `${p.n ?? 1} ${faceName(def, p.face!)}` : `a ${faceName(def, p.face!)}`) };
  }
  return best;
}

/**
 * Cut the pot into a main pot and side pots by what each seat bet (fees go to the main pot). A seat that folded,
 * left or was caught cheating paid in but cannot win. Pure, so the coin maths can be tested on its own.
 */
export function sidePots(seats: Pick<Seat, 'id' | 'betCp' | 'feesCp' | 'folded' | 'status'>[]): { cp: number; eligible: string[] }[] {
  const live = (s: (typeof seats)[number]) => !s.folded && (s.status === 'in' || s.status === 'paused');
  const levels = [...new Set(seats.filter((s) => s.betCp > 0).map((s) => s.betCp))].sort((a, b) => a - b);
  const pots: { cp: number; eligible: string[] }[] = [];
  let prev = 0;
  for (const lv of levels) {
    const cp = seats.reduce((a, s) => a + Math.max(0, Math.min(s.betCp, lv) - Math.min(s.betCp, prev)), 0);
    const eligible = seats.filter((s) => live(s) && s.betCp >= lv).map((s) => s.id);
    const last = pots[pots.length - 1];
    if (last && (last.eligible.join() === eligible.join() || !eligible.length)) last.cp += cp;
    else pots.push({ cp, eligible });
    prev = lv;
  }
  const fees = seats.reduce((a, s) => a + s.feesCp, 0);
  if (fees) { if (pots.length) pots[0].cp += fees; else pots.push({ cp: fees, eligible: seats.filter(live).map((s) => s.id) }); }
  // A pot nobody left can win (all its contributors folded) goes to the one before it.
  for (let i = pots.length - 1; i > 0; i--) if (!pots[i].eligible.length) { pots[i - 1].cp += pots[i].cp; pots.splice(i, 1); }
  return pots;
}

function settlePot(def: GameDef, st: State, rng: Rng, coin: CoinMove[], lines: Line[]) {
  const r = st.round;
  const say = (t: string) => lines.push({ round: r, text: t });
  const pots = sidePots(st.seats);
  if (st.bonusCp && pots.length) pots[0].cp += st.bonusCp;
  const payouts: Record<string, number> = {};
  const outPots: Pot[] = [];
  const house = st.seats.find((s) => s.kind === 'house');
  const give = (id: string, cp: number) => { payouts[id] = (payouts[id] ?? 0) + cp; };
  pots.forEach((p, i) => {
    const rake = st.opts.rakePct ? Math.floor((p.cp * st.opts.rakePct) / 100) : 0;
    let left = p.cp - rake;
    if (rake) st.houseCp += rake;
    const elig = p.eligible.map((id) => seatOf(st, id)!).filter(Boolean);
    let winners: Seat[] = [];
    if (elig.length) {
      const top = Math.max(...elig.map((s) => s.total));
      winners = elig.filter((s) => s.total === top);
    }
    if (winners.length > 1) {
      if (def.tie === 'house') {
        if (house && winners.includes(house)) winners = [house];
        else { say(`${winners.map((w) => w.name).join(' and ')} tie on ${winners[0].total}: the tie goes to the House.`); st.houseCp += left; outPots.push({ cp: p.cp, eligible: p.eligible, winners: ['house'], rakeCp: rake }); left = 0; winners = []; }
      } else if (def.tie === 'rolloff') {
        let tied = winners;
        for (let g = 0; g < 20 && tied.length > 1; g++) {
          const rolls = tied.map((s) => ({ s, v: rng.int(1, 20) }));
          say(`Roll-off: ${rolls.map((x) => `${x.s.name} ${x.v}`).join(', ')}.`);
          const best = Math.max(...rolls.map((x) => x.v));
          tied = rolls.filter((x) => x.v === best).map((x) => x.s);
        }
        winners = [tied[0]];
      }
    }
    if (winners.length) {
      const each = Math.floor(left / winners.length);
      let extra = left - each * winners.length;
      for (const w of winners) { const cp = each + (extra > 0 ? 1 : 0); if (extra > 0) extra--; if (w.kind === 'house') st.houseCp += cp; else give(w.id, cp); }
      outPots.push({ cp: p.cp, eligible: p.eligible, winners: winners.map((w) => w.id), rakeCp: rake });
      say(`${pots.length > 1 ? (i === 0 ? 'The main pot' : `Side pot ${i}`) : 'The pot'} of ${coinText(p.cp)}${rake ? ` (less ${coinText(rake)} to the House)` : ''} goes to ${winners.map((w) => w.name).join(' and ')} with ${winners[0].total}.`);
    }
  });
  // The House's own buy-in was its own coin: count only what it won from the others.
  if (house) st.houseCp -= house.betCp + house.feesCp;
  for (const [id, cp] of Object.entries(payouts)) {
    const s = seatOf(st, id)!;
    s.purseCp += cp; s.wonCp += cp;
    coin.push({ seat: id, cp, reason: `Won at ${def.name}` });
  }
  st.potCp = 0;
  st.phase = 'done';
  const names = Object.keys(payouts).map((id) => seatOf(st, id)!.name);
  const houseWon = outPots.some((p) => p.winners.includes('house'));
  st.result = { pots: outPots, payouts, houseCp: st.houseCp, text: `${def.name} is over. ${names.length ? `${names.join(' and ')} ${names.length > 1 ? 'share' : 'takes'} ${coinText(Object.values(payouts).reduce((a, b) => a + b, 0))}.` : ''}${houseWon ? ' The House takes its share.' : ''}`.trim() };
  say(st.result.text);
}

// ---- table controls (the GM) -----------------------------------------------------------------------------------------

/** Pause, sit back in, or put a seat out of the game. A hand in play is banked as it stands. */
export function setSeatStatus(def: GameDef, st0: State, seatId: string, status: 'in' | 'paused' | 'out', rng: Rng): Applied {
  const st = clone(st0);
  const s = seatOf(st, seatId);
  if (!s) throw bad('No such seat');
  if (s.kind === 'house' && status !== 'in') throw bad('The House stays at its table');
  const lines: Line[] = [];
  const coin: CoinMove[] = [];
  s.status = status;
  if (status !== 'in' && s.hand && !s.hand.done) s.hand.done = true;
  if (status !== 'in' && st.bet) st.bet.toAct = st.bet.toAct.filter((x) => x !== s.id);
  if (status !== 'in' && st.phase === 'stake' && s.hand && !s.hand.stakeCp) { s.hand = null; s.sitOut = true; }
  lines.push({ round: st.round, seat: s.id, text: status === 'paused' ? `${s.name} steps away from the table.` : status === 'out' ? `${s.name} is out of the game.` : `${s.name} is back at the table.` });
  st.log.push(...lines);
  return { state: st.phase === 'setup' ? st : settleChecks(def, st, rng, coin, lines), coin, lines };
}

/** The GM sets a seat's score (this round's hand, or the game total). */
export function override(st0: State, seatId: string, o: { total?: number; hand?: number }, gmNote: string): Applied {
  const st = clone(st0);
  const s = seatOf(st, seatId);
  if (!s) throw bad('No such seat');
  const lines: Line[] = [];
  if (o.total !== undefined) { s.total = Math.round(o.total); lines.push({ round: st.round, seat: s.id, text: `The House sets ${s.name}'s score to ${s.total}.` }); }
  if (o.hand !== undefined && s.hand) { s.hand.unbanked = Math.round(o.hand); s.hand.bust = false; s.hand.dice = s.hand.dice.length ? s.hand.dice : [Math.round(o.hand)]; lines.push({ round: st.round, seat: s.id, text: `The House rules ${s.name}'s hand is worth ${Math.round(o.hand)}.` }); }
  if (gmNote) lines.push({ round: st.round, seat: s.id, text: gmNote.slice(0, 200), gm: true });
  st.log.push(...lines);
  return { state: st, coin: [], lines };
}

/**
 * The GM fixes a hand: the dice or cards it shows now (a glitch, a misread table die). Cards come out of the shoe and
 * the old ones go back under it. Bust and the unbanked count follow the new faces; the last roll record matches them.
 */
export function editHand(def: GameDef, st0: State, seatId: string, faces: number[], gmNote = ''): Applied {
  const st = clone(st0);
  const s = seatOf(st, seatId);
  if (!s?.hand) throw bad('That seat has no hand this round');
  const h = s.hand;
  if (!Array.isArray(faces) || faces.length !== h.dice.length || !faces.length) throw bad(`Give ${h.dice.length} ${def.cards ? 'cards' : 'faces'}, one for each`);
  const hi = def.cards ? def.cards.decks * 52 - 1 : highFace(def), lo = def.cards ? 0 : lowFace(def);
  if (faces.some((x) => !Number.isInteger(x) || x < lo || x > hi)) throw bad(def.cards ? 'Not a card of this shoe' : `Faces run from ${lo} to ${hi}`);
  if (def.cards) {
    st.shoe = st.shoe ?? [];
    for (const c of faces) { const i = st.shoe.indexOf(c); if (i >= 0) st.shoe.splice(i, 1); }
    for (const c of h.dice) if (!faces.includes(c)) st.shoe.unshift(c);
  }
  const old = h.dice;
  h.dice = [...faces];
  if (def.push?.mode === 'again') {
    const was = sum(old), now = sum(faces);
    if (bustSum(def, now)) { h.bust = true; h.unbanked = 0; } else { h.unbanked = Math.max(0, (h.bust ? 0 : h.unbanked) + (h.bust ? now : now - was)); h.bust = false; }
  } else h.bust = bustOver(def, points(def, h.dice));
  const rec = [...s.history].reverse().find((r) => r.round === st.round && r.kind !== 'house');
  if (rec) { rec.dice = [...faces]; rec.value = handValue(def, h); rec.bust = h.bust; }
  const lines: Line[] = [{ round: st.round, seat: s.id, text: `The House corrects ${s.name}'s ${def.cards ? 'cards' : 'dice'} to ${faces.map((v) => faceName(def, v)).join(', ')}.` }];
  if (gmNote) lines.push({ round: st.round, seat: s.id, text: gmNote.slice(0, 200), gm: true });
  st.log.push(...lines);
  return { state: st, coin: [], lines };
}

/** End early: refund every bet (nobody wins), or score what has been played. */
export function endEarly(def: GameDef, st0: State, refund: boolean, rng: Rng): Applied {
  const st = clone(st0);
  const coin: CoinMove[] = [];
  const lines: Line[] = [];
  if (st.phase === 'done') return { state: st, coin, lines };
  if (st.phase === 'setup') { st.phase = 'done'; st.result = { pots: [], payouts: {}, houseCp: 0, text: 'The game was called off before it began.' }; return { state: st, coin, lines }; }
  if (refund || def.mode === 'house') {
    for (const s of st.seats) {
      const back = def.mode === 'pot' ? s.betCp + s.feesCp : s.hand && !s.hand.revealed ? s.hand.stakeCp : 0;
      if (back && s.kind !== 'house') { s.purseCp += back; coin.push({ seat: s.id, cp: back, reason: `${def.name} called off: money back` }); }
    }
    st.potCp = 0;
    st.phase = 'done';
    st.result = { pots: [], payouts: {}, houseCp: def.mode === 'house' ? st.houseCp : 0, text: `The House calls ${def.name} off${def.mode === 'pot' ? ' and hands every bet back' : ''}.` };
    lines.push({ round: st.round, text: st.result.text });
  } else {
    lines.push({ round: st.round, text: `The House ends ${def.name} after round ${st.round}.` });
    settlePot(def, st, rng, coin, lines);
  }
  st.log.push(...lines);
  return { state: st, coin, lines };
}

/** The House adds coin to the pot (a pot game in play): it goes to the main pot and counts against the House. */
export function sweeten(def: GameDef, st0: State, cp: number): Applied {
  if (def.mode !== 'pot') throw bad('Only a pot game has a pot to add to');
  if (st0.phase === 'setup' || st0.phase === 'done') throw bad('Add to the pot while the game is on');
  if (!Number.isInteger(cp) || cp < 1 || cp > LIMITS.cp) throw bad('Add a whole amount of coin');
  const st = clone(st0);
  st.potCp += cp;
  st.bonusCp = (st.bonusCp ?? 0) + cp;
  st.houseCp -= cp;
  const l: Line = { round: st.round, text: `The House adds ${coinText(cp)} to the pot. It stands at ${coinText(st.potCp)}.` };
  st.log.push(l);
  return { state: st, coin: [], lines: [l] };
}

/** The House calls a cocked die: the seat's dice this round are rolled again, free (dice games, before the reveal). */
export function houseReroll(def: GameDef, st0: State, seatId: string, rng: Rng): Applied {
  if (def.cards || def.wheel) throw bad('Only dice can be rolled again');
  const st = clone(st0);
  const s = seatOf(st, seatId);
  if (!s?.hand || s.hand.waiting || s.hand.revealed || !s.hand.dice.length) throw bad('That seat has no dice on the table this round');
  if (!['roll', 'bet', 'act'].includes(st.phase)) throw bad('Nothing to roll again now');
  const lines: Line[] = [{ round: st.round, seat: s.id, text: `The House calls a cocked die: ${s.name} rolls again.` }];
  const keep = { rerolls: s.hand.rerolls, pushes: s.hand.pushes, done: s.hand.done };
  rollSeat(def, st, s, drawer(def, st, rng), false, lines);
  Object.assign(s.hand!, keep, { done: keep.done || s.hand!.bust });
  if (!def.hidden && s.kind !== 'house') lines.push({ round: st.round, seat: s.id, text: `${s.name} now shows ${s.hand!.dice.map((v) => faceName(def, v)).join(', ')}.` });
  st.log.push(...lines);
  return { state: settleChecks(def, st, rng, [], lines), coin: [], lines };
}

// ---- odds (for the GM, the Squire and the rules card) ---------------------------------------------------------------------

/** The chance one spin or roll lands on a pick. */
export function pickChance(def: GameDef, p: PickDef): number {
  const w = def.weights;
  const lo = lowFace(def);
  const total = w ? sum(w) : highFace(def) - lo + 1;
  return p.faces.reduce((a, f) => a + (w ? w[f - lo] ?? 0 : 1), 0) / total;
}

export interface Odds { returnPct: number; edgePct: number; lines: { label: string; chancePct: number; x: number }[]; note: string }

/**
 * What a house game pays back on average for every coin staked (exact for wheels and reels). Null for pot games
 * (the players win each other's coin) and for twenty-one, where it turns on how you play.
 */
export function odds(def: GameDef): Odds | null {
  const pct = (x: number) => Math.round(x * 1000) / 10;
  if (def.win === 'picks' && def.picks) {
    const lines = def.picks.map((p) => ({ label: p.label, chancePct: pct(pickChance(def, p)), x: p.x }));
    if (def.numberX !== undefined) lines.push({ label: 'One number', chancePct: pct(1 / def.dice.sides), x: def.numberX });
    const ret = Math.max(...def.picks.map((p) => pickChance(def, p) * p.x), def.numberX !== undefined ? def.numberX / def.dice.sides : 0);
    return { returnPct: pct(ret), edgePct: pct(1 - ret), lines, note: `Every pick pays back about ${pct(ret)}% of what is staked over time: the House keeps ${pct(1 - ret)}%.` };
  }
  if (def.win === 'pays' && def.pays) {
    const lo = lowFace(def), n = highFace(def) - lo + 1;
    if (n ** def.dice.count > 200000) return null;
    const w = def.weights ?? Array(n).fill(1);
    const total = sum(w) ** def.dice.count;
    let ret = 0;
    const hits = new Map<string, { chance: number; x: number }>();
    const walk = (k: number, dice: number[], weight: number) => {
      if (!weight) return;
      if (k === def.dice.count) {
        const x = payFor(def, dice);
        ret += (weight / total) * x.x;
        if (x.x) { const e = hits.get(x.label) ?? { chance: 0, x: x.x }; e.chance += weight / total; hits.set(x.label, e); }
        return;
      }
      for (let f = 0; f < n; f++) walk(k + 1, [...dice, lo + f], weight * w[f]);
    };
    walk(0, [], 1);
    const lines = [...hits.entries()].map(([label, e]) => ({ label, chancePct: pct(e.chance), x: e.x })).sort((a, b) => b.x - a.x);
    return { returnPct: pct(ret), edgePct: pct(1 - ret), lines, note: `Pulls pay back about ${pct(ret)}% of what is staked over time: the House keeps ${pct(1 - ret)}%.` };
  }
  return null;
}

/** Contested roll: d20 + a against d20 + b; the first wins only when higher. */
/** a's d20 + bonus against b's. `face`: a's d20 was rolled at the table (1 to 20), so only b's is rolled here. */
export function contest(rng: Rng, a: number, b: number, face?: number | null): { a: number; b: number; won: boolean } {
  const x = (face ?? rng.int(1, 20)) + a, y = rng.int(1, 20) + b;
  return { a: x, b: y, won: x > y };
}

/** The log a viewer may read: GM lines only for the GM. */
export const logFor = (st: State, gm: boolean, max = 80) => st.log.filter((l) => gm || !l.gm).slice(-max);

/** Keep the log from growing without end. */
export function trimLog(st: State) { if (st.log.length > LIMITS.log) st.log.splice(0, st.log.length - LIMITS.log); }
