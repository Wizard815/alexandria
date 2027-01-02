// What the battle simulator sends and takes (server: librarian/src/features/dryrun/arena.ts and run.ts).
export type Ability = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
export interface Hurt { dice: string; type: string }
export interface Power {
  name: string; kind: 'attack' | 'save' | 'heal' | 'charge'; range: number; cost?: 'action' | 'bonus' | 'legendary'; points?: number; hits?: number; combo?: { power: string; hits: number }[]; toHit?: number;
  save?: Ability; dc?: number; half?: boolean; area?: number; dmg?: Hurt[]; heal?: string; spell?: number; mana?: number; uses?: number; recharge?: number; sustain?: boolean; condition?: 'stunned' | 'restrained';
}
export interface Style { stand?: 'melee' | 'ranged' | 'skirmish'; keep?: number; target?: 'nearest' | 'weakest' | 'leader' | 'caster' | 'any'; healAt?: number; whim?: number; habits?: Record<string, number> }
/** Only the parts the form shows; anything else a saved setup holds goes along untouched. */
export interface Unit {
  id: string; name: string; side: 'party' | 'foe'; ac: number; hp: number; speed: number; size?: number; fly?: boolean; hover?: number; phases?: boolean; init?: number; saves?: Partial<Record<Ability, number>>; mana?: number;
  powers: Power[]; style?: Style; immune?: string[]; resist?: string[]; resistances?: number; legendary?: number; regen?: number; packTactics?: boolean; magicResistance?: boolean; leader?: boolean; arrives?: number; at?: [number, number];
}
export interface Battle { field: { cols: number; rows: number; walls?: string[] }; units: Unit[]; maxRounds?: number }
export interface UnitOdds { id: string; name: string; side: 'party' | 'foe'; down: number; dead: number; dealt: number; taken: number; healed: number; hpLeft: number; by: { name: string; damage: number; uses: number }[] }
export interface Odds { runs: number; win: number; lose: number; left: number; unfinished: number; anyDown: number; anyDead: number; avgDown: number; rounds: number; units: UnitOdds[]; watch: { typical: number; best: number; worst: number } }
export interface Ev { round: number; who: string; kind: string; text: string; to?: string; path?: [number, number][]; amount?: number; hp?: Record<string, number> }
export interface Film { outcome: string; rounds: number; log: Ev[] }
export interface Point { value: number; runs: number; win: number; lose: number; left: number; unfinished: number; avgDown: number; rounds: number }
export interface Sweep { knob: string; label: string; now: number; points: Point[] }
export interface Way { label: string; tip: string; style: Style; hover?: number; win: number; avgDown: number; rounds: number; now: boolean }
export interface Made { unit: Unit; notes: string[] }

/** Copies of one creature share their id up to the "~". */
export const kindOf = (id: string) => id.split('~')[0];
export const plainName = (n: string) => n.replace(/ \d+$/, '');
