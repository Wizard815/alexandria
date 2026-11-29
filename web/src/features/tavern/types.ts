// What the tavern routes send (librarian/src/features/tavern/index.ts). Fields marked GM only come on the GM's view.
export type Move =
  | { type: 'bank' | 'push' | 'sit' | 'call' | 'fold' }
  | { type: 'reroll'; dice: number[] }
  | { type: 'stake'; cp: number; pick?: string }
  | { type: 'raise'; cp: number };

export interface GameDice { count: number; sides: number; faces?: string[]; zero?: boolean }
export interface Game {
  id: string; name: string; summary: string; rules: string[]; mode: 'pot' | 'house'; rounds: number;
  buyInCp: number; anteCp: number; stake: { minCp: number; maxCp: number } | null; dice: GameDice;
  picks: { id: string; label: string; faces: number[]; x: number }[] | null; hidden: boolean;
  reroll: { costCp: number; maxPerRound: number } | null; push: { mode: string; dice: number; max: number; label?: string } | null;
  betting: { minRaiseCp: number; maxRaises: number } | null; bankLabel: string | null;
}
export interface GameEntry extends Game { source: 'builtin' | 'pack' | 'world'; pack: string | null; win?: string; tie?: string }

export interface RollRec { round: number; kind: 'roll' | 'reroll' | 'push' | 'house'; dice: (number | null)[]; value: number | null; bust: boolean; loaded?: boolean }
export interface SeatHand { dice: (number | null)[]; value: number | null; done: boolean; bust: boolean; rerolls: number; pushes: number; stakeCp: number; pick: string | null; paidCp: number; revealed: boolean }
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
export interface Options { rakePct: number; tableLimitCp: number | null; maxBetCp: number | null; cheating: boolean; turnSecs: number; tellDc: number; cheatChance?: number; houseBias?: number; houseWatch?: number }

export interface Table {
  id: string; name: string; status: 'setup' | 'playing' | 'paused' | 'done'; open: boolean; onScreen: boolean;
  game: Game; round: number; phase: 'setup' | 'stake' | 'bet' | 'act' | 'done'; potCp: number; bet: { current: number; raises: number } | null;
  pending: string[]; deadline: string | null; turnSecs: number; seats: Seat[]; mySeats: string[];
  moves: Record<string, { move: Move; label: string }[]>; result: Result | null; log: Line[]; options: Options;
  updatedAt: string; version: number;
  asks?: Ask[];
  // GM only
  pace?: number; useModels?: boolean; houseCp?: number; coin?: Coin[];
}
export interface Config { on: boolean; playerJoin: boolean; partyPouch: boolean; cheating: boolean; games: GameEntry[]; temperaments: { id: string; label: string }[]; tiers: { id: string; label: string }[]; limits?: { npcs: number; seats: number } }
export interface Npc { id: string; name: string; blurb: string; portrait: string; tier: string; purseCp: number; temperament: string; sleight: number; tell: string; personId: string | null; tableId: string | null }
export interface ScreenTable { id: string; name: string; status: Table['status']; game: Pick<Game, 'name' | 'summary' | 'rules' | 'mode' | 'rounds' | 'dice'>; round: number; phase: Table['phase']; potCp: number; pending: string[]; deadline: string | null; turnSecs: number; seats: (Omit<Seat, 'history'> & { last: RollRec | null })[]; result: Result | null; log: Line[] }
