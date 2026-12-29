// What the tavern routes send (librarian/src/features/tavern/index.ts). Fields marked GM only come on the GM's view.
export type Move =
  | { type: 'bank' | 'sit' | 'call' | 'fold' | 'double' }
  | { type: 'push' | 'roll'; faces?: number[] }
  | { type: 'reroll'; dice: number[]; faces?: number[] }
  | { type: 'stake'; cp: number; pick?: string }
  | { type: 'raise'; cp: number };

/** kind: dice, cards (a card is a number: rank n % 13, ace 0; suit floor(n / 13) % 4), a wheel (0..36) or slot reels. */
export interface GameDice { count: number; sides: number; faces?: string[]; zero?: boolean; kind?: 'dice' | 'cards' | 'wheel' | 'reels' }
export interface Odds { returnPct: number; edgePct: number; lines: { label: string; chancePct: number; x: number }[]; note: string }
export interface Game {
  id: string; name: string; summary: string; rules: string[]; mode: 'pot' | 'house'; rounds: number;
  buyInCp: number; anteCp: number; stake: { minCp: number; maxCp: number } | null; dice: GameDice;
  picks: { id: string; label: string; faces: number[]; x: number }[] | null; hidden: boolean;
  reroll: { costCp: number; maxPerRound: number } | null; push: { mode: string; dice: number; max: number; label?: string } | null;
  betting: { minRaiseCp: number; maxRaises: number } | null; bankLabel: string | null;
  cards?: { decks: number; cut?: number } | null; wheel?: number[] | null; weights?: number[] | null; numberX?: number | null; double?: boolean; naturalX?: number | null;
  odds?: Odds | null; tableDiceOk?: boolean;
}
export interface GameEntry extends Game { source: 'builtin' | 'pack' | 'world'; pack: string | null; win?: string; tie?: string }

export interface RollRec { round: number; kind: 'roll' | 'reroll' | 'push' | 'house'; dice: (number | null)[]; faces?: (string | null)[]; value: number | null; bust: boolean; loaded?: boolean }
export interface SeatHand {
  dice: (number | null)[]; faces?: (string | null)[]; value: number | null; done: boolean; bust: boolean; rerolls: number; pushes: number; stakeCp: number; pick: string | null; paidCp: number; revealed: boolean;
  /** Your own hand: the chance the next roll or card busts it. */
  bustPct?: number; pickLabel?: string; waiting?: boolean; doubled?: boolean;
}
export interface Seat {
  id: string; kind: 'player' | 'npc' | 'house'; name: string; blurb: string; portrait: string; you: boolean;
  total: number; status: 'in' | 'paused' | 'out' | 'caught'; folded: boolean; sitOut: boolean; allIn: boolean; inCp: number; wonCp: number;
  hand: SeatHand | null; history: RollRec[];
  purseCp?: number | null; payFrom?: 'self' | 'party'; tell?: string;
  // GM only
  accountId?: string | null; npcId?: string | null; control?: 'player' | 'auto' | 'gm'; temperament?: string | null; sleight?: number; cheats?: number; loadedNext?: boolean;
}
export interface Line { round: number; text: string; gm?: boolean; seat?: string }
export interface Ask { id: string; kind: 'accuse' | 'tell' | 'cheat'; accountId?: string; seat: string; target: string | null; round: number; roll: number; against?: number | null; outcome: string; note: string; status: string; noticed?: boolean; at: string }
export interface Coin { seat: string; who: string; cp: number; reason: string; at: string }
export interface Result { pots: { cp: number; eligible: string[]; winners: string[]; rakeCp: number }[]; payouts: Record<string, number>; houseCp: number; text: string }
export interface Options { rakePct: number; tableLimitCp: number | null; maxBetCp: number | null; cheating: boolean; turnSecs: number; tellDc: number; tableDice?: boolean; cheatChance?: number; houseBias?: number; houseWatch?: number }

export interface Table {
  id: string; name: string; status: 'setup' | 'playing' | 'paused' | 'done'; open: boolean; onScreen: boolean;
  game: Game; round: number; phase: 'setup' | 'stake' | 'roll' | 'bet' | 'act' | 'done'; potCp: number; bet: { current: number; raises: number } | null;
  pending: string[]; deadline: string | null; turnSecs: number; seats: Seat[]; mySeats: string[];
  moves: Record<string, { move: Move; label: string }[]>; result: Result | null; log: Line[]; options: Options;
  /** Card games: the shoe (cards left, its size, the cut card, shuffles so far). */
  shoe?: { left: number; size: number; cutAt: number; shuffles: number } | null;
  updatedAt: string; version: number;
  asks?: Ask[];
  /** A casino's table: its name, whether it is simulating; players waiting for the next game. */
  casino?: { id: string; name: string; place: string; sim: boolean; open: boolean; sign?: string | null; hours?: string; legal: boolean; highLimit: boolean } | null;
  waiting?: { name: string; you: boolean }[];
  // GM only
  pace?: number; useModels?: boolean; keepSimple?: boolean; npcSeats?: number | null; houseCp?: number; coin?: Coin[];
}
export interface Config { on: boolean; playerJoin: boolean; partyPouch: boolean; cheating: boolean; games: GameEntry[]; temperaments: { id: string; label: string }[]; tiers: { id: string; label: string }[]; limits?: { npcs: number; seats: number } }
export interface Npc { id: string; name: string; blurb: string; portrait: string; tier: string; purseCp: number; temperament: string; sleight: number; tell: string; personId: string | null; tableId: string | null }
export interface ScreenTable { id: string; name: string; status: Table['status']; game: Pick<Game, 'name' | 'summary' | 'rules' | 'mode' | 'rounds' | 'dice' | 'cards' | 'wheel' | 'weights'>; round: number; phase: Table['phase']; potCp: number; shoe?: Table['shoe']; pending: string[]; deadline: string | null; turnSecs: number; seats: (Omit<Seat, 'history'> & { last: RollRec | null })[]; result: Result | null; log: Line[]; casino?: { name: string; place: string; sim: boolean } | null }

export interface LayoutTable { game: string; name?: string; highLimit?: boolean; npcs?: number | null }
export interface Building { id: string; name: string; summary?: string; kind: string; people?: number; size?: string; legal?: boolean; townGp?: number; highPct?: number; hours?: unknown; tables: LayoutTable[]; source: 'builtin' | 'pack' | 'world'; pack?: string }
export interface Casino {
  id: string; name: string; kind: string; kindLabel: string; place: string; people: number; highPct: number; townGp: number; size: 'den' | 'hall' | 'grand'; sizeLabel: string; legal: boolean; taxPct: number; raidPct: number;
  townId: string | null; town: string | null; hours: { always: boolean; from: number; to: number }; hoursLabel: string; inHours: boolean; partyHere: boolean; playersCanJoin: boolean; sign: string | null;
  sim: boolean; open: boolean; simple: boolean; busy: boolean; startCp: number; bankCp: number;
  tables: { id: string; name: string; game: string; gameId: string; npcSeats: number | null; status: Table['status']; highLimit: boolean; round: number; rounds: number; seated: number; players: string[]; waiting: number; onScreen: boolean }[];
  crowd: { total: number; seated: number; broke: number; high: number; purseCp: number };
  richest: { id: string; name: string; purseCp: number; high: boolean }[];
}
