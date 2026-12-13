// Copied from Wizard815/DND-Spell-Tree src/tree/types.ts by scripts/sync-alexandria.sh: change it there.
// The shapes the spell tree view works with. They match Alexandria's
// `/spells/tree` and `/spells/study` routes, so the same view runs on the
// app's own data (src/local) or on an Alexandria world (src/alexandria).
// This folder is copied into Alexandria's web app as is: keep it free of
// imports from the rest of this app.

export type StudySource = 'alone' | 'text' | 'mentor';
export const SOURCES: StudySource[] = ['alone', 'text', 'mentor'];
export const SOURCE_LABEL: Record<StudySource, string> = { alone: 'Alone', text: 'With a text', mentor: 'With a mentor' };

export type TreeStatus = 'known' | 'gift' | 'studying' | 'stopped' | 'learn' | 'locked' | 'hidden' | 'dark';

export interface TreeSpell {
  id: string;
  name: string;
  level: number;
  school: string;
  /** Spell lines (elements) the spell belongs to; two or more makes it a hybrid. */
  lines: string[];
  hybrid: boolean;
  status: TreeStatus;
  /** What is still missing before studying can start. */
  missing: string[];
  /** The spells that teach it (its recipe). */
  from: string[];
  study?: { id: string; banked: number; needed: number };
  /** The school bubble it sits in (see TreeData.bubbles). */
  bubble?: string;
}

/** A bubble of about four spells of one school and level; it opens once a spell in its parent bubble is known. */
export interface TreeBubble { id: string; school: string; level: number; name: string; theme?: string | null; parent: string | null; links?: string[]; spells: string[] }

export interface TreeData {
  engine: boolean;
  schools: { name: string; spells: TreeSpell[] }[];
  /** Present when the tree is grouped in bubbles. */
  bubbles?: TreeBubble[];
  hybrids: TreeSpell[];
  counts: Record<string, number>;
  /** Downtime days this character has spent studying spells, all studies together (travel days never count). */
  studyDays?: number;
  /** The Weaving bench is on: the tree is this character's own map (known, studying and found spells). */
  weave?: boolean;
}

/** Which way a weave grows the tree: 'up' reaches a level higher, 'side' stays at the level of the higher of the two. */
export type WeaveWay = 'up' | 'side';

/** The Weaving bench for one character: weaves left until a long rest, recipes found and pairs tried. */
export interface BenchState {
  on: boolean;
  /** The bench offers Branch sideways (a spell at the level of the higher of the two) as well as Reach higher. */
  sideways?: boolean;
  /** Weaves a day (back on a long rest): the Intelligence modifier + 1, or the world's fixed number. */
  perRest: number;
  /** 'int': Intelligence modifier + 1 (at least 1); 'fixed': the same number for everyone. */
  limit?: 'int' | 'fixed';
  used: number;
  /** null: no limit. */
  left: number | null;
  step: number;
  openLevel: number;
  /** The highest level the character can cast: nothing woven goes above it. */
  cap: number;
  found: { id: string; a: string; b: string; aId?: string; bId?: string; c?: string; cId?: string; /** A level-up recipe (a is how it was taken). */ pick?: boolean; catalyst?: string | null; at?: string; spellId: string; name: string; level: number; learned: boolean; way?: WeaveWay }[];
  tried: { id: string; a: string; b: string; c?: string; hint: string; way?: WeaveWay; catalyst?: string | null; arcana?: number | null; at?: string }[];
  /** A weave costs the mana of casting a spell of the level it reaches (`costs` by level), paid from `manaNow`. */
  mana?: boolean;
  manaNow?: number | null;
  costs?: number[];
  /** Whether a spell with a gold-cost component takes a catalyst, and the items the character may lay on the bench. */
  catalyst?: boolean;
  items?: { id: string; name: string; qty: number; note?: string }[];
  /** Mighty spells (level `from` and up, Power Words, Mass spells, Wish...) need a third spell on the bench. */
  mighty?: { from: number; names: boolean } | null;
  /** A try toward `twoFrom`+ uses 2 weaves; toward `oncePerDayFrom`+ one try a day (`highUsed` today). */
  cost?: { twoFrom: number; oncePerDayFrom: number } | null;
  highUsed?: number;
  /** Level-up recipes: earned (one per level gained), taken, left; the GM's mode: pick a spell, a school or theme, or random. */
  picks?: {
    mode: 'pick' | 'theme' | 'random'; earned: number; used: number; left: number; level: number;
    /** 'near': only spells sharing a school or theme with one they know; `cap` the highest level a pick may give. */
    from?: 'near' | 'any'; cap?: number;
    /** The spell ids this pick may give now (after the roll, when there is one). */
    options?: string[];
    /** A roll first (Arcana, or an INT / WIS check): counts[tier] spells come to mind, by the lore DCs. */
    check?: { ability?: string; bonus: number; counts: number[]; dcs: number[]; pool: number; offer: { d20: number | null; bonus: number; total: number; shown: number; taken?: number } | null };
  } | null;
  /** A miss is read with an Arcana check: the character's bonus and the totals to glimpse, read and know it. */
  /** `today`: the day's Arcana roll (one a day for the whole bench: weaves and the level-up list), until a long rest. */
  lore?: { bonus: number; proficient: boolean; from: 'sheet' | 'int'; roll?: 'adv' | 'dis' | 'fail' | null; dcs: number[]; today?: { d20: number | null; bonus: number; total: number } | null } | null;
}

export interface WeaveOutcome {
  /** The mana the weave cost. */
  mana?: number;
  /** The miss wanted a third spell on the bench (and the weaver could tell). */
  wantsThird?: boolean;
  /** Weaves the try used. */
  spent?: number;
  /** The Arcana check that read a miss (d20 null: the total was sent). */
  lore?: { d20: number | null; bonus: number; total: number; tier: number; /** The player set the bonus for this roll. */ own?: boolean } | null;
  /** This pair was woven before (this way): the same result, and no weave used. */
  again: boolean;
  way?: WeaveWay;
  result: { spellId: string; name: string; level?: number } | null;
  hint: string;
  bench: BenchState;
}

export interface StudyPlan {
  spellId: string;
  name: string;
  level: number;
  recipe: { id: string; prereqs: string[] } | null;
  source: StudySource;
  lab: boolean;
  hybrid: boolean;
  missing: string[];
  canStart: boolean;
  /** Starting needs an Arcana check against this DC (null: no check). */
  arcanaDC: number | null;
  /** The sheet's Arcana bonus for that check (the player may change it for one roll). */
  arcanaBonus?: number | null;
  /** The sheet gives that check advantage or disadvantage (a condition, an item). */
  arcanaRoll?: 'adv' | 'dis' | 'fail' | null;
  needed: number;
  perDay: number;
  days: Record<StudySource, number | null>;
  materials: number;
  mentorFee: number;
  /** Gold in all for each way to study (materials, plus the mentor's fee). */
  gold?: Record<StudySource, number>;
  finalDC: number;
  checkBonus: number;
  scrollPoints: number;
  /** Its school bubble, when bubbles teach it. */
  bubble?: { id: string; name: string; open: boolean; parent: string | null } | null;
  /** With the Weaving bench: whether its recipe is found (and from which two), or it is open at its level. */
  weave?: { found: boolean; from: string[]; open: boolean; /** A scroll of it they carry opens it, connected to nothing (its item name). */ scroll?: string | null };
}

export type StudyStatus = 'studying' | 'ready' | 'learned' | 'stopped';

export interface Study {
  id: string;
  spellId: string;
  name: string;
  source: StudySource;
  lab: boolean;
  needed: number;
  banked: number;
  pendingDays: number;
  days: number;
  materials: number;
  mentorFee: number;
  scrollHelp: boolean;
  status: StudyStatus;
  waitLongRest: boolean;
  attempts: number;
  lastCheck: string;
  perDay: number;
  daysLeft: number;
}

export interface CheckOut {
  outcome: 'great' | 'success' | 'fail' | 'setback';
  learned: boolean;
  total: number;
  dc: number;
  d20: number;
  bonus: number;
  refund: number;
  coinLost: number;
  fatigue: number;
  study: Study;
}

export interface SpellDetail {
  id: string;
  name: string;
  level: number;
  school: string;
  castingTime?: string;
  range?: string;
  componentsText?: string;
  duration?: string;
  concentration?: boolean;
  ritual?: boolean;
  classes?: string[];
  damageTypes?: string[];
  text?: string;
  source?: string;
  /** The book it is from, when the app has no text for it. */
  book?: string;
}

export interface StartOptions { source: StudySource; lab: boolean; scroll: boolean; arcana?: number; /** The Arcana check: the face their d20 showed at the table (their bonus is added), or roll it in the app. */ d20?: number; roll?: boolean; /** The Arcana bonus the player set for this roll (an item, Guidance); the sheet's when left out. */ bonus?: number; /** GM: start even though requirements are missing. */ anyway?: boolean }

/** Where the tree's data comes from. Every call may throw an Error with a message to show. */
export interface TreeBackend {
  tree(): Promise<TreeData>;
  spell(id: string): Promise<SpellDetail | null>;
  plan(spellId: string, source: StudySource, lab: boolean): Promise<StudyPlan>;
  studies(): Promise<Study[]>;
  start(spellId: string, o: StartOptions): Promise<Study>;
  days(sid: string, n: number): Promise<Study>;
  check(sid: string, d20?: number): Promise<CheckOut>;
  scrollCast(sid: string): Promise<Study>;
  stop(sid: string): Promise<Study>;
  /** The Weaving bench, when the rules have it. */
  bench?(): Promise<BenchState>;
  /** d20: the face the player's die showed at the table (the server adds their Arcana bonus); null rolls it in the app. */
  weave?(a: string, b: string, catalyst?: string | null, way?: WeaveWay, c?: string | null, d20?: number | null, bonus?: number | null): Promise<WeaveOutcome>;
  /** Roll for a level-up pick: d20 the face rolled at the table (null: rolled here), bonus the player's own. */
  pickRoll?(o: { d20?: number | null; bonus?: number | null }): Promise<{ bench: BenchState }>;
  /** The day's Arcana roll, taken when they first open the bench that day: d20 the face rolled at the table (null: rolled here). */
  dayArcana?(o: { d20?: number | null; bonus?: number | null }): Promise<{ bench: BenchState }>;
  /** Take a level-up recipe (the Weaving bench's picks). */
  pick?(o: { spellId?: string; tag?: string; catalyst?: string | null }): Promise<{ result: { spellId: string; name: string; level: number }; bench: BenchState }>;
  /** GM tools: give the spell now (it shows as a gift). Left out when the viewer is not the GM. */
  give?(spellId: string): Promise<unknown>;
  /** GM tools: whether `start` takes `anyway` to skip missing requirements. */
  canOverride?: boolean;
}
