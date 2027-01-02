// What /locks answers (librarian/src/features/locks).
export type Shape = 'sun' | 'moon' | 'flame' | 'star' | 'leaf';
export type Look = 'glint' | 'owl' | 'mouse' | 'box' | 'candles' | 'dial';
/** The last four are played on the page itself, each with its own object there. */
export type PuzzleType = 'none' | 'word' | 'letters' | 'cipher' | 'runes' | 'candles' | 'rings' | 'chase' | 'dial';
/** Something at the place a player is: what it looks like, and only what is needed to play with it. */
export interface HereThing { id: string; look: Look; top?: boolean; done?: boolean; note?: string; thing?: string; shapes?: Shape[]; placed?: Shape[] }
/** A puzzle as a player gets it: never the answer. */
export interface PublicPuzzle { type: PuzzleType; question?: string; letters?: string[]; text?: string; length?: number; turned?: number[]; shapes?: Shape[] }
export interface Door { id: string; label: string; hint: string; opens: 'party' | 'finder'; puzzle: PublicPuzzle | null; pieces?: number; of?: number; onPage?: boolean; placed?: Shape[] }
export interface Found { id: string; label: string; at: string; by: string; text: string; item: string; cp: number; page: { id: string; title: string } | null; look?: Look | null; piece?: Shape | null }
export interface PlayerView {
  doors: Door[]; working: Door[]; finds: Found[]; satchel: { id: string; shape: Shape }[]; people: { id: string; name: string }[]; mine: { id: string; title: string; revealed: boolean }[];
  /** Hidden parts of pages everyone has, that only this player reads. */
  parts: { id: string; pageId: string; title: string; label: string; revealed: boolean }[];
  pin: { at: string; usedBy: string; usedAt: string | null } | null;
}
export type Answer = { solved: true; found: Found; guest?: boolean; pages?: any[] } | { solved: false; thing: Door };

export interface FullPuzzle { type: PuzzleType; question?: string; answers?: string[]; word?: string; text?: string; shift?: number; order?: number[]; turned?: number[]; times?: number; shapes?: Shape[] }
export interface Reward { text: string; item: string; qty: number; cp: number; piece?: { of: string; shape: Shape } | null }
export interface Thing {
  id: string; kind: 'door' | 'mark'; name: string; label: string; hint: string; opens: 'party' | 'finder'; active: boolean; look: Look; puzzle: FullPuzzle; answer: string; reward: Reward;
  page: { id: string; title: string | null } | null; pages: number; spots: { id: string; at: string; title: string | null; seen: boolean; top?: boolean }[];
  progress: { who: string; name: string; found: number; solvedAt: string | null; by: string }[];
}
export interface GmView { things: Thing[]; owned: { pageId: string; title: string | null; ownerId: string; owner: string; inside: boolean; revealed: boolean }[]; given: Given[]; pins: string[] }
/** One hidden part of a page, given to one player. `lost`: it changed so much at its source that it can't be told which it is. */
export interface Given { id: string; pageId: string; title: string | null; accountId: string; name: string; label: string; lost: boolean; revealed: boolean; open: boolean }
/** What Minerva suggests to share: each card is approved or denied by the GM. `may`: who can read it at all. */
export interface Suggestion { id: string; pageId: string; title: string; part: boolean; text: string; why: string; players: string[]; may: string[] }
export interface Suggestions { busy: boolean; problem: string; ready: boolean; cards: Suggestion[]; people: NotesName[] }
/** What a player is called in the GM's notes. `page`: a library page has one of their names as its title. */
export interface NotesName { id: string; name: string; also: string[]; page: boolean }
export interface PageParts { page: { id: string; title: string }; parts: { key: string; label: string; text: string; players: string[]; revealed: boolean }[]; closedTo: string[]; lost: { id: string; label: string; name: string }[] }
