// Battle simulator: plays a whole fight on a grid, turn by turn, as many times as the GM asks. Pure: no database, no
// model, and the same seed always gives the same fight, so a run picked from the pile can be replayed token by token.
//
// Everyone is described by the same small JSON (Unit): numbers, powers, a few traits, and a style, which says how that
// player or creature tends to play. Each turn a unit weighs what it could do (expected damage, who it can reach, what
// it has learned doesn't work, its habits) and picks among the best with some noise, so no two fights are the same.
// What it does not know is in docs/ENCOUNTER_DRY_RUN.md.

export type Ability = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
export interface Hurt { dice: string; type: string }

/** One thing a unit can do. */
export interface Power {
  name: string;
  kind: 'attack' | 'save' | 'heal' | 'charge';
  /** What it costs to use. */
  cost?: 'action' | 'bonus' | 'legendary';
  /** Legendary points, for cost legendary. */
  points?: number;
  /** Attacks made with one use (Extra Attack, Multiattack). */
  hits?: number;
  /** One action made of different attacks (a bite and two claws): the names of this unit's own powers. */
  combo?: { power: string; hits: number }[];
  toHit?: number;
  /** Feet: how far it reaches or shoots. */
  range: number;
  save?: Ability;
  dc?: number;
  /** Half damage on a made save. */
  half?: boolean;
  /** Radius in feet around the target. */
  area?: number;
  dmg?: Hurt[];
  heal?: string;
  /** Spell level (0 is a cantrip). Left out, it is not a spell and no spell ward stops it. */
  spell?: number;
  mana?: number;
  uses?: number;
  /** Comes back on a d6 of this or more at the start of its turn. */
  recharge?: number;
  /** Once cast, it can be used again each turn for free while concentration holds. */
  sustain?: boolean;
  /** On a failed save or a hit: loses its next turn, or can't move. */
  condition?: 'stunned' | 'restrained';
  /** kind charge: dice stored per use, added to the next hit; `max` at once. */
  max?: number;
  /** kind charge: how many it starts the fight with. */
  ready?: number;
}

/** A burst around a unit that goes off by itself. */
export interface Pulse {
  name: string;
  /** At the start of its turn, or after every second turn of the others. */
  when: 'turn' | 'every-other-turn';
  radius: number;
  save: Ability;
  dc: number;
  dmg?: Hurt[];
  manaLoss?: number;
  breaksConcentration?: boolean;
}

/** One row of a random table a unit rolls on (wild magic and the like). */
export interface Oddity {
  name: string;
  effect: 'nothing' | 'burst-nearest' | 'burst-self' | 'shove-nearest' | 'swap-nearest' | 'mana-nearest' | 'heal-both' | 'weapons-glow' | 'silence' | 'flicker' | 'free-ally';
  amount?: string;
  type?: string;
  radius?: number;
  dc?: number;
}

/** How someone plays. Everything has a default; habits come from what they did at the table. */
export interface Style {
  /** Where it wants to be: next to its target, at range, or in and out again. */
  stand?: 'melee' | 'ranged' | 'skirmish';
  /** Feet it likes to keep from foes (ranged and skirmish). */
  keep?: number;
  target?: 'nearest' | 'weakest' | 'leader' | 'caster' | 'any';
  /** How often each power gets picked compared with the numbers alone (1 = no habit). */
  habits?: Record<string, number>;
  /** Heals an ally at or under this share of their hit points (0 = only when down). */
  healAt?: number;
  /** 0 plays by the numbers; 1 is a coin toss. Default 0.25. */
  whim?: number;
}

export interface Unit {
  id: string;
  name: string;
  side: 'party' | 'foe';
  ac: number;
  hp: number;
  speed: number;
  /** Flies: walls of bodies and pits don't stop it, and it can hover `hover` feet up. */
  fly?: boolean;
  hover?: number;
  /** Moves through walls (never stops inside one). */
  phases?: boolean;
  /** Doesn't draw opportunity attacks. */
  flyby?: boolean;
  /** Squares on a side. */
  size?: number;
  init?: number;
  saves?: Partial<Record<Ability, number>>;
  /** Added to the roll against a spell ward. */
  spellMod?: number;
  mana?: number;
  powers: Power[];
  /** Its friends this near, and itself, add this to saves (Aura of Protection). */
  aura?: { within: number; bonus: number };
  /** Extra actions in the whole fight (Action Surge). */
  surges?: number;
  /** Spends mana and its bonus action on a hit: at most once a turn. */
  smite?: { dice: string; type: string; mana: number };
  immune?: string[];
  resist?: string[];
  vulnerable?: string[];
  /** Advantage on saves against spells. */
  magicResistance?: boolean;
  /** Advantage to hit a foe one of its friends stands next to. */
  packTactics?: boolean;
  /** Failed saves it may turn into successes. */
  resistances?: number;
  /** Adds `by` to its own attack roll when that turns a miss into a hit, `uses` times. */
  nudge?: { by: number; uses: number };
  /** Times it drops to 1 instead of 0. */
  cheatDeath?: number;
  regen?: number;
  /** Extra regen for each ally it leads. */
  regenPerAlly?: number;
  style?: Style;
  // creature traits
  leader?: boolean;
  legendary?: number;
  pulses?: Pulse[];
  /** Spells that touch this range: levels up to `stops` fail; higher ones need d20 + spellMod + level against `dc` (none: they work). */
  ward?: { within: number; stops: number; dc?: number }[];
  counterspell?: { perRound: number; range: number; dc: number };
  /** After a hit, once a round, it teleports this far. */
  blink?: number;
  /** Bonus action: a foe that failed the last pulse makes this save or attacks a friend. */
  puppeteer?: { range: number; save: Ability; dc: number };
  /** Legendary: move without opportunity attacks (1 point); an ally it leads attacks (2); roll on its table (2). */
  drift?: boolean;
  commandAlly?: boolean;
  table?: Oddity[];
  /** Foes whose weapon can't hurt it may spend a bonus action for this on their next hit. */
  dip?: Hurt;
  /** Arrives in this round (default 1). */
  arrives?: number;
  /** Wild until it has spent a round within this many feet of its leader; then it fights for it. */
  joins?: number;
  /** A hit on a caster drains this much mana. */
  drains?: number;
  /** Where it starts, in squares (top left corner). Left out, it gets a spot on its side. */
  at?: [number, number];
}

export interface Field {
  cols: number;
  rows: number;
  /** Squares nothing can stand in, as "x,y". */
  walls?: string[];
}

export interface Battle {
  field: Field;
  units: Unit[];
  /** Ends the fight for the foes: the leader has this many allies from this round on, and leaves with them. */
  leaves?: { allies: number; round: number };
  /** The fight is won when the leader falls, whoever else still stands. */
  endsWithLeader?: boolean;
  maxRounds?: number;
}

export type Outcome = 'party' | 'foes' | 'left' | 'unfinished';
export interface Ev {
  round: number;
  /** Who did it. */
  who: string;
  kind: 'round' | 'move' | 'hit' | 'miss' | 'save' | 'heal' | 'stopped' | 'pulse' | 'odd' | 'down' | 'up' | 'join' | 'info' | 'arrive' | 'end';
  text: string;
  to?: string;
  /** Squares walked, top left corners, for a move. */
  path?: [number, number][];
  amount?: number;
  /** Hit points after it, for everyone it touched. */
  hp?: Record<string, number>;
}

export interface UnitTally { dealt: number; taken: number; healed: number; down: boolean; dead: boolean; hpLeft: number; manaLeft: number; stopped: number; cast: number; moved: number; by: Record<string, number>; used: Record<string, number> }
export interface FightResult { outcome: Outcome; rounds: number; tally: Record<string, UnitTally>; leaderHp: number[]; log: Ev[] }

// ---- dice ----

/** A small seeded generator (mulberry32). */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const DICE = new Map<string, { d: [number, number][]; flat: number }>();
/** "2d10 + 5", "1d12+2d6+3", "7". */
export function parseDice(expr: string): { d: [number, number][]; flat: number } {
  const had = DICE.get(expr);
  if (had) return had;
  const out = { d: [] as [number, number][], flat: 0 };
  for (const m of expr.replace(/\s+/g, '').replace(/−/g, '-').matchAll(/([+-]?)(?:(\d*)d(\d+)|(\d+))/gi)) {
    const sign = m[1] === '-' ? -1 : 1;
    if (m[3]) out.d.push([sign * Math.min(100, Number(m[2] || 1)), Math.min(1000, Number(m[3]))]);
    else out.flat += sign * Number(m[4]);
  }
  if (DICE.size > 5000) DICE.clear();
  DICE.set(expr, out);
  return out;
}
export const averageDice = (expr: string) => { const p = parseDice(expr); return Math.max(0, p.flat + p.d.reduce((a, [n, s]) => a + (n * (s + 1)) / 2, 0)); };

// ---- one fight ----

interface Live {
  u: Unit; i: number; x: number; y: number; alt: number; size: number;
  hp: number; mana: number; reaction: boolean; counters: number; legendary: number; surges: number; resist: number; cheat: number; nudges: number;
  uses: Map<string, number>; spent: Set<string>; conc: string | null; stored: number; dipped: boolean;
  skip: boolean; stuck: boolean; off: boolean; here: boolean; joined: boolean; nearLeader: number;
  saves: [number, number]; stable: boolean; dead: boolean; failedPulse: boolean; castThisTurn: boolean; smote: boolean; blinked: boolean; silenced: boolean;
  /** Damage types this unit's side has seen do nothing to it. */
  known: Set<string>;
  tally: UnitTally;
}

const FEET = 5;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export function fight(b: Battle, seed: number, record = false): FightResult {
  const rng = seededRng(seed);
  const d = (n: number) => 1 + Math.floor(rng() * n);
  const roll = (expr: string, crit = false) => { const p = parseDice(expr); let t = p.flat; for (const [n, s] of p.d) for (let k = 0; k < Math.abs(n) * (crit ? 2 : 1); k++) t += Math.sign(n) * d(s); return Math.max(0, t); };
  const { cols, rows } = b.field;
  const wall = new Uint8Array(cols * rows);
  for (const w of b.field.walls ?? []) { const [x, y] = w.split(',').map(Number); if (x >= 0 && y >= 0 && x < cols && y < rows) wall[y * cols + x] = 1; }
  const log: Ev[] = [];
  const maxRounds = clamp(b.maxRounds ?? 15, 1, 50);
  let round = 1;
  const say = (e: Omit<Ev, 'round'>) => { if (record) log.push({ round, ...e }); };

  const all: Live[] = b.units.map((u, i) => ({
    u, i, x: 0, y: 0, alt: u.fly ? u.hover ?? 0 : 0, size: clamp(u.size ?? 1, 1, 6), hp: u.hp, mana: u.mana ?? 0, reaction: true, counters: u.counterspell?.perRound ?? 0, legendary: 0,
    surges: u.surges ?? 0, resist: u.resistances ?? 0, cheat: u.cheatDeath ?? 0, nudges: u.nudge?.uses ?? 0, uses: new Map(u.powers.filter((p) => p.uses).map((p) => [p.name, p.uses!])), spent: new Set<string>(), conc: null, stored: u.powers.find((p) => p.kind === 'charge')?.ready ?? 0, dipped: false,
    skip: false, stuck: false, off: false, here: false, joined: !u.joins, nearLeader: 0, saves: [0, 0], stable: false, dead: false, failedPulse: false, castThisTurn: false, smote: false, blinked: false, silenced: false, known: new Set<string>(),
    tally: { dealt: 0, taken: 0, healed: 0, down: false, dead: false, hpLeft: u.hp, manaLeft: u.mana ?? 0, stopped: 0, cast: 0, moved: 0, by: {}, used: {} },
  }));
  const leader = all.find((l) => l.u.leader) ?? null;
  const party = all.filter((l) => l.u.side === 'party');
  const foes = all.filter((l) => l.u.side === 'foe');
  /** What the party has seen: spells failing near a ward. */
  let wardKnown = false;
  let glow: { until: Live; dice: string; type: string } | null = null;

  const up = (l: Live) => l.here && l.hp > 0;
  const enemies = (a: Live) => (a.u.side === 'party' ? foes : party).filter(up);
  const friends = (a: Live) => (a.u.side === 'party' ? party : foes).filter((l) => l !== a && up(l));
  const gap = (ax: number, as: number, bx: number, bs: number) => Math.max(0, bx - (ax + as - 1), ax - (bx + bs - 1));
  const distAt = (a: Live, x: number, y: number, alt: number, t: Live) => Math.max(gap(x, a.size, t.x, t.size), gap(y, a.size, t.y, t.size), Math.ceil(Math.abs(alt - t.alt) / FEET)) * FEET;
  const dist = (a: Live, t: Live) => distAt(a, a.x, a.y, a.alt, t);

  // ---- the ground ----
  const occ = new Int16Array(cols * rows);
  const stamp = (l: Live, v: number) => { for (let j = 0; j < l.size; j++) for (let i = 0; i < l.size; i++) { const k = (l.y + j) * cols + l.x + i; if (v >= 0 || occ[k] === l.i + 1) occ[k] = v >= 0 ? v : 0; } };
  const fits = (l: Live, x: number, y: number) => {
    if (x < 0 || y < 0 || x + l.size > cols || y + l.size > rows) return false;
    for (let j = 0; j < l.size; j++) for (let i = 0; i < l.size; i++) { const k = (y + j) * cols + x + i; if (wall[k] || (occ[k] && occ[k] !== l.i + 1)) return false; }
    return true;
  };
  const passes = (l: Live, x: number, y: number) => {
    if (x < 0 || y < 0 || x + l.size > cols || y + l.size > rows) return false;
    for (let j = 0; j < l.size; j++) for (let i = 0; i < l.size; i++) {
      const k = (y + j) * cols + x + i;
      if (wall[k] && !l.u.phases) return false;
      const o = occ[k];
      if (o && o !== l.i + 1 && !l.u.phases && !l.u.fly && all[o - 1].u.side !== l.u.side) return false;
    }
    return true;
  };
  const seen = new Int32Array(cols * rows), from = new Int32Array(cols * rows), queue = new Int32Array(cols * rows);
  let stampNo = 0;
  const stepOf = new Int16Array(cols * rows);
  /** Every square it can walk to with this many feet; returns the cells in walking order. */
  const reach = (l: Live, feet: number): number => {
    stampNo++;
    const start = l.y * cols + l.x, max = Math.floor(feet / FEET);
    let head = 0, tail = 0;
    queue[tail++] = start; seen[start] = stampNo; stepOf[start] = 0; from[start] = -1;
    while (head < tail) {
      const c = queue[head++], s = stepOf[c];
      if (s >= max) continue;
      const cx = c % cols, cy = (c - cx) / cols;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
        const k = y * cols + x;
        if (seen[k] === stampNo || !passes(l, x, y)) continue;
        seen[k] = stampNo; stepOf[k] = s + 1; from[k] = c; queue[tail++] = k;
      }
    }
    return tail;
  };
  const pathTo = (k: number): [number, number][] => { const p: [number, number][] = []; for (let c = k; c >= 0; c = from[c]) p.push([c % cols, Math.floor(c / cols)]); return p.reverse(); };
  const clear = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let i = 1; i < n; i++) if (wall[Math.round(y0 + ((y1 - y0) * i) / n) * cols + Math.round(x0 + ((x1 - x0) * i) / n)]) return false;
    return true;
  };
  const sees = (l: Live, x: number, y: number, t: Live) => !b.field.walls?.length || clear(x + (l.size >> 1), y + (l.size >> 1), t.x + (t.size >> 1), t.y + (t.size >> 1));

  const put = (l: Live, x: number, y: number): boolean => {
    for (let r = 0; r < Math.max(cols, rows); r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if (fits(l, x + dx, y + dy)) { l.x = x + dx; l.y = y + dy; stamp(l, l.i + 1); return true; }
    }
    return false;
  };
  const arrive = (l: Live) => {
    const same = all.filter((o) => o.u.side === l.u.side && (o.u.arrives ?? 1) === (l.u.arrives ?? 1));
    const k = same.indexOf(l), n = same.length;
    const edge = l.u.side === 'party' ? Math.floor(cols * 0.15) : Math.floor(cols * ((l.u.arrives ?? 1) > 1 ? 0.95 : 0.7));
    const at = l.u.at ?? [edge, Math.floor(((k + 1) * rows) / (n + 1))];
    l.here = put(l, clamp(Math.round(at[0]), 0, cols - l.size), clamp(Math.round(at[1]), 0, rows - l.size));
    if (l.here) say({ who: l.u.id, kind: 'arrive', text: `${l.u.name} ${(l.u.arrives ?? 1) > 1 ? 'arrives' : 'is ready'}`, path: [[l.x, l.y]], hp: { [l.u.id]: l.hp } });
  };

  // ---- harm and healing ----
  const mult = (t: Live, type: string) => (t.u.immune?.includes(type) ? 0 : (t.u.resist?.includes(type) ? 0.5 : 1) * (t.u.vulnerable?.includes(type) ? 2 : 1));
  const saveBonus = (t: Live, a: Ability) => { let plus = 0; for (const f of t.u.side === 'party' ? party : foes) if (f.u.aura && up(f) && f.u.aura.bonus > plus && (f === t || dist(f, t) <= f.u.aura.within)) plus = f.u.aura.bonus; return (t.u.saves?.[a] ?? 0) + plus; };
  const saved = (t: Live, a: Ability, dc: number, big = true, magic = false) => {
    const n = d(20);
    if ((magic && t.u.magicResistance ? Math.max(n, d(20)) : n) + saveBonus(t, a) >= dc) return true;
    if (big && t.resist > 0) { t.resist--; say({ who: t.u.id, kind: 'info', text: `${t.u.name} shrugs it off (${t.resist} left)` }); return true; }
    return false;
  };
  const drop = (t: Live) => {
    if (t.cheat > 0) { t.cheat--; t.hp = 1; say({ who: t.u.id, kind: 'info', text: `${t.u.name} holds on at 1 HP`, hp: { [t.u.id]: 1 } }); return; }
    t.hp = 0; t.conc = null; t.saves = [0, 0]; t.stable = false;
    if (t.u.side === 'party') t.tally.down = true; else { t.dead = true; stamp(t, -1); }
    say({ who: t.u.id, kind: 'down', text: t.u.side === 'party' ? `${t.u.name} goes down` : `${t.u.name} is finished`, hp: { [t.u.id]: 0 } });
  };
  const hurt = (src: Live | null, t: Live, parts: Hurt[], o: { crit?: boolean; half?: boolean; name: string }): number => {
    let total = 0;
    for (const p of parts) {
      const m = mult(t, p.type);
      if (!m) { t.known.add(p.type); continue; }
      total += Math.floor(roll(p.dice, o.crit) * m * (o.half ? 0.5 : 1));
    }
    const real = Math.min(total, t.hp);
    t.hp -= total; t.tally.taken += real;
    if (src) { src.tally.dealt += real; src.tally.by[o.name] = (src.tally.by[o.name] ?? 0) + real; }
    if (total > 0 && t.hp > 0 && t.conc && d(20) + saveBonus(t, 'con') < Math.max(10, Math.floor(total / 2))) { say({ who: t.u.id, kind: 'info', text: `${t.u.name} loses ${t.conc}` }); t.conc = null; }
    return total;
  };
  const settle = (t: Live) => { if (t.hp <= 0 && !t.dead && t.here && !(t.u.side === 'party' && t.stable)) drop(t); };
  const mend = (src: Live, t: Live, n: number, name: string) => {
    const was = t.hp;
    t.hp = Math.min(t.u.hp, t.hp + n); t.saves = [0, 0]; t.stable = false;
    src.tally.healed += t.hp - was;
    say({ who: src.u.id, to: t.u.id, kind: was <= 0 ? 'up' : 'heal', text: `${src.u.name}: ${name} on ${t.u.name}, ${t.hp - was} HP back`, amount: t.hp - was, hp: { [t.u.id]: t.hp } });
  };

  // ---- moving ----
  const moveAlong = (l: Live, k: number, free = false) => {
    const path = pathTo(k);
    if (path.length < 2) return;
    const near = free || l.u.flyby ? [] : enemies(l).filter((e) => e.reaction && !e.skip && !e.off && e.joined && dist(e, l) <= FEET);
    stamp(l, -1);
    [l.x, l.y] = path[path.length - 1];
    stamp(l, l.i + 1);
    l.tally.moved += (path.length - 1) * FEET;
    say({ who: l.u.id, kind: 'move', text: `${l.u.name} moves ${(path.length - 1) * FEET} ft`, path });
    for (const e of near) {
      if (!up(l) || dist(e, l) <= FEET) continue;
      const p = e.u.powers.find((q) => q.kind === 'attack' && q.spell === undefined && q.range <= 15 && q.toHit !== undefined);
      if (p) { e.reaction = false; say({ who: e.u.id, to: l.u.id, kind: 'info', text: `${e.u.name} gets an opportunity attack` }); strike(e, l, p); }
    }
  };
  const jump = (l: Live, x: number, y: number) => { stamp(l, -1); const was: [number, number] = [l.x, l.y]; put(l, clamp(x, 0, cols - l.size), clamp(y, 0, rows - l.size)); say({ who: l.u.id, kind: 'move', text: `${l.u.name} teleports`, path: [was, [l.x, l.y]] }); };
  /** The open spot within reach of a teleport that is farthest from the foes. */
  const blinkAway = (l: Live, feet: number) => {
    let best: [number, number] | null = null, score = -1;
    const r = Math.floor(feet / FEET), es = enemies(l);
    for (let k = 0; k < 14; k++) {
      const x = l.x + Math.round((rng() * 2 - 1) * r), y = l.y + Math.round((rng() * 2 - 1) * r);
      if (!fits(l, x, y)) continue;
      const s = Math.min(60, ...es.map((e) => distAt(l, x, y, l.alt, e)));
      if (s > score) { score = s; best = [x, y]; }
    }
    if (best) jump(l, best[0], best[1]);
  };
  /** How boxed in a square is: the share of the eight ways out that are shut. */
  const boxed = (l: Live, x: number, y: number) => { let shut = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && !passes(l, x + dx * l.size, y + dy * l.size)) shut++; return shut / 8; };

  // ---- spells against wards ----
  const wardOf = (caster: Live, level: number, at: Live): { stop: boolean; dc: number | null } => {
    for (const w of caster.u.side === 'party' ? foes : party) {
      if (!up(w) || w.off || !w.u.ward) continue;
      const near = Math.min(dist(caster, w), at === w ? 0 : dist(at, w));
      const z = [...w.u.ward].sort((a, b2) => a.within - b2.within).find((q) => near <= q.within);
      if (!z) continue;
      if (level <= z.stops) return { stop: true, dc: null };
      if (z.dc !== undefined) return { stop: false, dc: z.dc };
    }
    return { stop: false, dc: null };
  };
  const wardOdds = (caster: Live, p: Power, at: Live): number => {
    if (p.spell === undefined || !wardKnown) return 1;
    const w = wardOf(caster, p.spell, at);
    return w.stop ? 0 : w.dc === null ? 1 : clamp((21 - (w.dc - (caster.u.spellMod ?? 0) - p.spell)) / 20, 0, 1);
  };
  /** Pays for a power; false when it was a spell and something stopped it. */
  const pay = (l: Live, p: Power, at: Live): boolean => {
    const again = p.sustain && l.conc === p.name;
    l.tally.used[p.name] = (l.tally.used[p.name] ?? 0) + 1;
    if (l.uses.has(p.name) && !again) l.uses.set(p.name, l.uses.get(p.name)! - 1);
    if (p.recharge) l.spent.add(p.name);
    if (p.spell === undefined || again) return true;
    l.mana -= p.mana ?? 0;
    if (p.spell > 0) { l.castThisTurn = true; l.tally.cast++; }
    const w = wardOf(l, p.spell, at);
    const stop = (why: string) => { l.tally.stopped++; if (l.u.side === 'party') wardKnown = true; say({ who: l.u.id, to: at.u.id, kind: 'stopped', text: `${l.u.name}'s ${p.name} is stopped (${why})` }); return false; };
    if (w.stop) return stop('too weak near the ward');
    if (w.dc !== null) { const r = d(20) + (l.u.spellMod ?? 0) + p.spell; if (r < w.dc) return stop(`rolled ${r}, needed ${w.dc}`); say({ who: l.u.id, kind: 'info', text: `${p.name} breaks through the ward (${r})` }); }
    else {
      const c = enemies(l).find((e) => e.counters > 0 && !e.off && e.u.counterspell && dist(e, l) <= e.u.counterspell.range);
      if (c && p.spell > 0) { c.counters--; if (!saved(l, 'con', c.u.counterspell!.dc)) return stop(`countered by ${c.u.name}`); }
    }
    if (p.sustain) l.conc = p.name;
    if (p.spell >= 4) for (const e of enemies(l)) if (e.u.table && !e.off && dist(e, l) <= 60) { oddity(e); break; }
    return true;
  };

  // ---- acting ----
  function strike(l: Live, t: Live, p: Power) {
    if (!up(t)) return;
    const n = d(20), adv = t.stuck || t.skip || (!!l.u.packTactics && friends(l).some((f) => dist(f, t) <= FEET)), r = adv ? Math.max(n, d(20)) : n;
    const crit = r === 20;
    let total = r + (p.toHit ?? 0);
    if (r !== 1 && !crit && total < t.u.ac && l.nudges > 0 && total + l.u.nudge!.by >= t.u.ac) { l.nudges--; total += l.u.nudge!.by; }
    if (r === 1 || (!crit && total < t.u.ac)) { say({ who: l.u.id, to: t.u.id, kind: 'miss', text: `${l.u.name}: ${p.name} misses ${t.u.name} (${total})` }); return; }
    const parts = [...(p.dmg ?? [])];
    let extra = '';
    const weapon = p.spell === undefined;
    if (weapon && l.stored) { const c = l.u.powers.find((q) => q.kind === 'charge'); if (c?.dmg) for (let k = 0; k < l.stored; k++) parts.push(...c.dmg); extra += `, ${l.stored} charge${l.stored > 1 ? 's' : ''}`; l.stored = 0; }
    if (weapon && l.dipped && t.u.dip) { parts.push(t.u.dip); l.dipped = false; extra += ', dipped'; }
    if (weapon && glow) parts.push({ dice: glow.dice, type: glow.type });
    if (weapon && l.u.smite && !l.smote && !l.castThisTurn && l.mana >= l.u.smite.mana && !(t.known.has(l.u.smite.type)) && (crit || t.hp > 15)) { l.smote = true; l.castThisTurn = true; l.mana -= l.u.smite.mana; parts.push({ dice: l.u.smite.dice, type: l.u.smite.type }); extra += ', smite'; }
    const dmg = hurt(l, t, parts, { crit, name: p.name });
    if (l.u.drains && t.u.mana && l.joined) t.mana = Math.max(0, t.mana - l.u.drains);
    say({ who: l.u.id, to: t.u.id, kind: 'hit', text: `${l.u.name}: ${p.name} ${crit ? 'CRITS' : 'hits'} ${t.u.name} for ${dmg}${extra}${dmg === 0 ? ' (it does nothing)' : ''}`, amount: dmg, hp: { [t.u.id]: Math.max(0, t.hp) } });
    if (p.condition && up(t) && p.dc && p.save && !saved(t, p.save, p.dc)) { if (p.condition === 'stunned') t.skip = true; else t.stuck = true; say({ who: t.u.id, kind: 'info', text: `${t.u.name} is ${p.condition}` }); }
    if (l.u.drains && l.u.joins && !l.joined && t.u.mana) join(l);
    settle(t);
    if (up(t) && t.u.blink && t.reaction && !t.blinked && !t.off && l.u.side !== t.u.side) { t.reaction = false; t.blinked = true; blinkAway(t, t.u.blink); }
  }
  const inArea = (p: Power, t: Live) => all.filter((o) => up(o) && (o === t || dist(t, o) < (p.area ?? 0)));
  function use(l: Live, p: Power, t: Live) {
    if (p.kind === 'heal') { if (pay(l, p, t)) mend(l, t, roll(p.heal ?? '0'), p.name); return; }
    if (!pay(l, p, t)) return;
    if (p.combo) {
      for (const c of p.combo) {
        const q = l.u.powers.find((x) => x.name === c.power && x.kind === 'attack');
        for (let k = 0; q && k < c.hits && up(l); k++) { const o = up(t) && dist(l, t) <= q.range ? t : enemies(l).find((e) => dist(l, e) <= q.range); if (!o) break; strike(l, o, q); }
      }
      return;
    }
    if (p.kind === 'attack') { for (let k = 0; k < (p.hits ?? 1); k++) { if (!up(t) || !up(l)) break; if (dist(l, t) > p.range) { const o = enemies(l).filter((e) => dist(l, e) <= p.range)[0]; if (!o) break; strike(l, o, p); } else strike(l, t, p); } return; }
    const hit = p.area ? inArea(p, t).filter((o) => o.u.side !== l.u.side) : [t];
    const hp: Record<string, number> = {}; const said: string[] = [];
    for (const o of hit) {
      const made = saved(o, p.save ?? 'dex', p.dc ?? 10, true, p.spell !== undefined);
      const n = made && !p.half ? 0 : hurt(l, o, p.dmg ?? [], { half: made, name: p.name });
      if (!made && p.condition && up(o)) { if (p.condition === 'stunned') o.skip = true; else o.stuck = true; }
      hp[o.u.id] = Math.max(0, o.hp); said.push(`${o.u.name} ${made ? 'saves' : 'fails'}, ${n}`);
    }
    say({ who: l.u.id, to: t.u.id, kind: 'save', text: `${l.u.name}: ${p.name}. ${said.join('; ')}`, hp });
    for (const o of hit) settle(o);
  }
  function join(l: Live) { l.joined = true; say({ who: l.u.id, kind: 'join', text: `${l.u.name} now belongs to ${leader?.u.name ?? 'the other side'}` }); }
  function pulse(l: Live, p: Pulse) {
    if (!up(l) || l.off) return;
    const hit = enemies(l).filter((e) => dist(l, e) <= p.radius);
    const hp: Record<string, number> = {}; const bad: string[] = [];
    for (const e of hit) {
      const made = saved(e, p.save, p.dc, !!p.breaksConcentration === false);
      e.failedPulse = !made && p.when === 'turn' ? true : p.when === 'turn' ? false : e.failedPulse;
      if (made) continue;
      bad.push(e.u.name);
      if (p.breaksConcentration) e.conc = null;
      if (p.manaLoss) e.mana = Math.max(0, e.mana - p.manaLoss);
      if (p.dmg) { hurt(l, e, p.dmg, { name: p.name }); hp[e.u.id] = Math.max(0, e.hp); }
    }
    if (hit.length) say({ who: l.u.id, kind: 'pulse', text: `${p.name}: ${bad.length ? `${bad.join(', ')} fail` : 'everyone saves'}`, amount: p.radius, hp });
    for (const e of hit) settle(e);
  }
  function oddity(l: Live) {
    const t = l.u.table;
    if (!t?.length || !up(l)) return;
    const o = t[Math.floor(rng() * t.length)];
    const near = enemies(l).sort((a, c) => dist(l, a) - dist(l, c))[0];
    say({ who: l.u.id, kind: 'odd', text: `${l.u.name}'s table: ${o.name}` });
    const burst = (at: Live, radius: number, self: boolean) => {
      for (const e of all.filter((x) => up(x) && (x === at || dist(at, x) <= radius))) {
        if (e === l && !self) continue;
        const made = o.dc ? saved(e, 'dex', o.dc) : false;
        hurt(e.u.side === l.u.side ? null : l, e, [{ dice: o.amount ?? '0', type: o.type ?? 'force' }], { half: made, name: o.name });
        say({ who: e.u.id, kind: 'save', text: `${e.u.name} is caught in it`, hp: { [e.u.id]: Math.max(0, e.hp) } });
        settle(e);
      }
    };
    if (o.effect === 'burst-nearest' && near) burst(near, o.radius ?? 10, false);
    else if (o.effect === 'burst-self') burst(l, o.radius ?? 20, true);
    else if (o.effect === 'shove-nearest' && near) jump(near, near.x + d(13) - 7, near.y + d(13) - 7);
    else if (o.effect === 'swap-nearest' && near) { const a = [l.x, l.y], c = [near.x, near.y]; stamp(l, -1); stamp(near, -1); put(l, c[0], c[1]); put(near, a[0], a[1]); say({ who: near.u.id, kind: 'move', text: `${near.u.name} swaps places`, path: [[c[0], c[1]], [near.x, near.y]] }); say({ who: l.u.id, kind: 'move', text: `${l.u.name} swaps places`, path: [[a[0], a[1]], [l.x, l.y]] }); }
    else if (o.effect === 'mana-nearest') { const c = enemies(l).filter((e) => e.u.mana).sort((a, e) => dist(l, a) - dist(l, e))[0]; if (c) c.mana = Math.min(c.u.mana!, c.mana + roll(o.amount ?? '10')); }
    else if (o.effect === 'heal-both') { const n = roll(o.amount ?? '10'); for (const e of [l, near]) if (e) { e.hp = Math.min(e.u.hp, e.hp + n); say({ who: e.u.id, kind: 'heal', text: `${e.u.name} regains ${n}`, hp: { [e.u.id]: e.hp } }); } }
    else if (o.effect === 'weapons-glow') glow = { until: l, dice: o.amount ?? '1d6', type: o.type ?? 'fire' };
    else if (o.effect === 'silence') for (const e of all) e.silenced = up(e) && dist(l, e) <= 60;
    else if (o.effect === 'flicker') l.off = true;
    else if (o.effect === 'free-ally') { const a = foes.find((f) => up(f) && f.u.joins && f.joined); if (a) { a.joined = false; a.nearLeader = -1; say({ who: a.u.id, kind: 'info', text: `${a.u.name} breaks free` }); } }
  }

  // ---- deciding ----
  const ready = (l: Live, p: Power, cost: string) => (p.cost ?? 'action') === cost && !l.spent.has(p.name) && (l.uses.get(p.name) ?? 1) > 0
    && (p.spell === undefined || (!l.silenced && ((p.sustain && l.conc === p.name) || ((p.mana ?? 0) <= l.mana && !(p.spell > 0 && l.castThisTurn && (p.mana ?? 0) > 0)))));
  /** What using this on that target is worth, in hit points. */
  const worth = (l: Live, p: Power, t: Live): number => {
    if (p.combo) return Math.min(t.hp + 8, p.combo.reduce((a, c) => { const q = l.u.powers.find((x) => x.name === c.power && x.kind === 'attack'); return a + (q ? worth(l, { ...q, hits: c.hits }, t) : 0); }, 0));
    const known = (h: Hurt) => (t.known.has(h.type) ? 0 : t.u.resist?.includes(h.type) ? 0.5 : 1);
    const per = (p.dmg ?? []).reduce((a, h) => a + averageDice(h.dice) * known(h), 0);
    let v: number;
    if (p.kind === 'attack') {
      const ph = clamp((21 - (t.u.ac - (p.toHit ?? 0))) / 20, 0.05, 0.95);
      let once = 0;
      if (p.spell === undefined) {
        if (l.stored) { const c = l.u.powers.find((q) => q.kind === 'charge'); once += l.stored * (c?.dmg ?? []).reduce((a, h) => a + averageDice(h.dice) * known(h), 0); }
        if (l.dipped && t.u.dip) once += averageDice(t.u.dip.dice);
      }
      v = ph * per * (p.hits ?? 1) + once * (1 - (1 - ph) ** (p.hits ?? 1));
    } else {
      const fail = clamp(((p.dc ?? 10) - 1 - saveBonus(t, p.save ?? 'dex')) / 20, 0.05, 0.95);
      v = per * (fail + (p.half ? (1 - fail) / 2 : 0));
      if (p.area) v += enemies(l).filter((o) => o !== t && dist(t, o) < p.area!).length * v * 0.8;
      if (p.condition) v += fail * 12;
    }
    v *= wardOdds(l, p, t);
    // Spending a big slot on scraps is a waste; finishing someone is worth extra.
    if (v >= t.hp) v = t.hp + 8;
    v -= (p.sustain && l.conc === p.name ? 0 : p.mana ?? 0) * 0.5;
    return v;
  };
  const taste = (l: Live, t: Live): number => {
    switch (l.u.style?.target) {
      case 'leader': return t.u.leader ? 1.5 : 1;
      case 'weakest': return 1 + 0.6 * (1 - t.hp / t.u.hp);
      case 'caster': return t.u.mana && t.u.style?.stand === 'ranged' ? 1.6 : 1;
      case 'nearest': return 1 + 0.5 / (1 + dist(l, t) / 15);
      default: return 1;
    }
  };
  /** The best square to use this from, among the cells just walked; -1 when none. */
  const spotFor = (l: Live, p: Power, t: Live, cells: number): number => {
    const stand = l.u.style?.stand ?? (p.range <= 15 ? 'melee' : 'ranged');
    const es = enemies(l);
    let best = -1, score = -1e9;
    for (let q = 0; q < cells; q++) {
      const k = queue[q], x = k % cols, y = (k - x) / cols;
      if (!fits(l, x, y)) continue;
      const dd = distAt(l, x, y, l.alt, t);
      if (dd > p.range || (p.range > 15 && !sees(l, x, y, t))) continue;
      let s = -stepOf[k] * 0.15;
      if (stand !== 'melee') { const near = es.reduce((a, e) => Math.min(a, distAt(l, x, y, l.alt, e)), 999); s += Math.min(near, l.u.style?.keep ?? 30) * 0.2; }
      else s -= dd * 0.02;
      if (l.u.side === 'foe') s -= boxed(l, x, y) * 2;
      if (s > score) { score = s; best = k; }
    }
    return best;
  };
  const noise = (l: Live) => Math.exp((rng() + rng() + rng() - 1.5) * 1.6 * (l.u.style?.whim ?? 0.25));
  const choose = (l: Live, cost: string, feet: number): { p: Power; t: Live; at: number } | null => {
    const powers = l.u.powers.filter((p) => p.kind !== 'charge' && ready(l, p, cost));
    // Someone needs help first.
    const heals = powers.filter((p) => p.kind === 'heal');
    if (heals.length) {
      const bar = l.u.style?.healAt ?? 0.25;
      const hurtOnes = all.filter((o) => o.here && o.u.side === l.u.side && !o.dead && o.hp / o.u.hp <= bar && !(o === l && o.hp <= 0)).sort((a, c) => a.hp - c.hp);
      for (const o of hurtOnes) for (const p of heals) {
        if (wardOdds(l, p, o) < 0.3 || (o.hp > 0 && rng() < 0.35)) continue;
        if (dist(l, o) <= p.range) return { p, t: o, at: -1 };
        const n = reach(l, feet);
        for (let q = 0; q < n; q++) { const k = queue[q], x = k % cols, y = (k - x) / cols; if (fits(l, x, y) && distAt(l, x, y, l.alt, o) <= p.range) return { p, t: o, at: k }; }
      }
    }
    const list: { p: Power; t: Live; v: number }[] = [];
    for (const p of powers) if (p.kind !== 'heal') for (const t of enemies(l)) {
      const v = worth(l, p, t) * taste(l, t) * (l.u.style?.habits?.[p.name] ?? 1) * noise(l);
      if (v > 0.4) list.push({ p, t, v });
    }
    list.sort((a, c) => c.v - a.v);
    if (!list.length) return null;
    let cells = -1;
    for (const o of list.slice(0, 24)) {
      if (cells < 0) cells = reach(l, feet);
      const at = spotFor(l, o.p, o.t, cells);
      if (at >= 0) return { ...o, at };
    }
    return null;
  };
  const closeIn = (l: Live, t: Live, feet: number, to = FEET) => {
    const n = reach(l, feet);
    let best = -1, s = dist(l, t) * 100;
    for (let q = 0; q < n; q++) { const k = queue[q], x = k % cols, y = (k - x) / cols; if (!fits(l, x, y)) continue; const v = Math.max(to, distAt(l, x, y, l.alt, t)) * 100 + stepOf[k]; if (v < s) { s = v; best = k; } }
    if (best >= 0) moveAlong(l, best);
  };
  const backOff = (l: Live, feet: number) => {
    const keep = l.u.style?.keep ?? 30, es = enemies(l);
    if (!es.length || feet < FEET || Math.min(...es.map((e) => dist(l, e))) >= keep) return;
    if (!l.u.flyby && es.some((e) => dist(l, e) <= FEET && e.reaction)) return;
    const n = reach(l, feet);
    let best = -1, s = -1e9;
    for (let q = 0; q < n; q++) { const k = queue[q], x = k % cols, y = (k - x) / cols; if (!fits(l, x, y)) continue; const near = Math.min(...es.map((e) => distAt(l, x, y, l.alt, e))); const v = Math.min(near, keep) - boxed(l, x, y) * 15 - stepOf[k] * 0.1; if (v > s) { s = v; best = k; } }
    if (best >= 0) moveAlong(l, best);
  };
  const canHurt = (l: Live, t: Live) => l.u.powers.some((p) => p.kind === 'attack' && p.spell === undefined && (p.dmg ?? []).some((h) => mult(t, h.type) > 0));

  /** A wild joiner heads for the strongest magic: a fresh casting of 3rd level or more, else its leader. */
  const wildTurn = (l: Live) => {
    const pull = bait && up(bait) && leader && dist(bait, leader) > 60 && dist(bait, l) <= 120 ? bait : leader;
    if (!pull || !up(pull)) return;
    closeIn(l, pull, l.u.speed);
    if (pull !== leader && dist(l, pull) <= FEET) { const p = l.u.powers.find((q) => q.kind === 'attack'); if (p) use(l, p, pull); }
  };
  let bait: Live | null = null;

  const turn = (l: Live) => {
    l.reaction = true; l.castThisTurn = false; l.smote = false; l.blinked = false; l.off = false;
    l.counters = l.u.counterspell?.perRound ?? 0; l.legendary = l.u.legendary ?? 0;
    if (glow?.until === l) glow = null;
    if (l.u.table) for (const e of all) e.silenced = false;
    if (l.hp <= 0) {
      if (l.u.side === 'party' && !l.dead && !l.stable) {
        const r = d(20);
        if (r === 20) { l.hp = 1; l.saves = [0, 0]; say({ who: l.u.id, kind: 'up', text: `${l.u.name} gets back up with 1 HP`, hp: { [l.u.id]: 1 } }); }
        else { if (r >= 10) l.saves[0]++; else l.saves[1] += r === 1 ? 2 : 1; if (l.saves[0] >= 3) l.stable = true; if (l.saves[1] >= 3) { l.dead = true; l.tally.dead = true; say({ who: l.u.id, kind: 'down', text: `${l.u.name} dies` }); } }
      }
      return;
    }
    const led = l === leader ? foes.filter((f) => up(f) && f.u.joins && f.joined).length : 0;
    const re = (l.u.regen ?? 0) + led * (l.u.regenPerAlly ?? 0);
    if (re && l.hp < l.u.hp) { const n = Math.min(re, l.u.hp - l.hp); l.hp += n; say({ who: l.u.id, kind: 'heal', text: `${l.u.name} regains ${n}`, hp: { [l.u.id]: l.hp } }); }
    for (const p of l.u.powers) if (p.recharge && l.spent.has(p.name) && d(6) >= p.recharge) l.spent.delete(p.name);
    for (const p of l.u.pulses ?? []) if (p.when === 'turn') { pulse(l, p); }
    if (l.u.table) oddity(l);
    if (!up(l)) return;
    if (l.skip) { l.skip = false; say({ who: l.u.id, kind: 'info', text: `${l.u.name} loses the turn` }); return; }
    if (!l.joined) { wildTurn(l); return; }
    let feet = l.stuck ? 0 : l.u.speed;
    l.stuck = false;
    const fights = () => enemies(l);
    // Bonus actions that set up the attack.
    let bonus = true;
    l.smote = false;
    const charge = l.u.powers.find((p) => p.kind === 'charge');
    const foeNow = fights().sort((a, c) => dist(l, a) - dist(l, c))[0];
    if (charge && l.stored < (charge.max ?? 1) && !(l.u.smite && l.mana >= l.u.smite.mana && foeNow && dist(l, foeNow) <= feet + 10)) { l.stored++; bonus = false; l.smote = true; say({ who: l.u.id, kind: 'info', text: `${l.u.name} stores a charge (${l.stored})` }); }
    else if (leader && l.u.side === 'party' && up(leader) && leader.u.dip && !l.dipped && !canHurt(l, leader) && leader.known.size && dist(l, leader) <= 60 && !(l.u.style?.stand === 'ranged')) { l.dipped = true; bonus = false; l.smote = true; say({ who: l.u.id, kind: 'info', text: `${l.u.name} drags the weapon through the raw magic` }); if (leader.u.table) oddity(leader); }
    if (!up(l)) return;
    let actions = 1;
    while (actions > 0 && up(l) && fights().length) {
      actions--;
      const was = l.tally.moved;
      const o = choose(l, 'action', feet);
      if (!o) {
        const t = (l.u.style?.target === 'leader' && l.u.side === 'party' && leader && up(leader) ? leader : null) ?? fights().sort((a, c) => dist(l, a) - dist(l, c))[0];
        if (t && feet) closeIn(l, t, feet * 2, l.u.style?.stand === 'ranged' ? l.u.style.keep ?? 30 : FEET);
        feet = 0;
      } else {
        if (o.at >= 0) moveAlong(l, o.at);
        feet = Math.max(0, feet - (l.tally.moved - was));
        if (up(l)) { if (o.p.spell !== undefined && o.p.spell >= 3) bait = l; use(l, o.p, o.t); }
      }
      if (!actions && l.surges > 0 && up(l) && o && (o.t.u.leader || round > 1)) { l.surges--; actions++; say({ who: l.u.id, kind: 'info', text: `${l.u.name} surges: another action` }); }
    }
    if (l.smote) bonus = false;
    if (bonus && up(l) && fights().length) {
      const o = choose(l, 'bonus', feet);
      if (o) { if (o.at >= 0) { const was = l.tally.moved; moveAlong(l, o.at); feet -= l.tally.moved - was; } if (up(l)) use(l, o.p, o.t); }
      else if (l.u.puppeteer && !l.off) {
        const q = l.u.puppeteer;
        const t = enemies(l).filter((e) => e.failedPulse && dist(l, e) <= q.range).sort((a, c) => c.u.ac - a.u.ac)[0];
        if (t) {
          if (saved(t, q.save, q.dc)) say({ who: l.u.id, to: t.u.id, kind: 'info', text: `${t.u.name} keeps ${l.u.name} out of their mind` });
          else {
            const p = t.u.powers.find((x) => x.kind === 'attack' && x.spell === undefined);
            const mark = p && friends(t).filter((f) => dist(t, f) <= p.range + t.u.speed / 2).sort((a, c) => dist(t, a) - dist(t, c))[0];
            say({ who: l.u.id, to: t.u.id, kind: 'info', text: `${l.u.name} moves ${t.u.name} like a puppet${mark ? '' : ', but nobody is close'}` });
            if (p && mark && t.reaction) { t.reaction = false; if (dist(t, mark) > p.range) closeIn(t, mark, t.u.speed / 2); if (dist(t, mark) <= p.range) { const keep = t.stored; t.stored = 0; const sm = t.smote; t.smote = true; strike(t, mark, p); t.smote = sm; t.stored = keep; } }
          }
        }
      }
    }
    if (up(l) && feet >= FEET && (l.u.style?.stand === 'skirmish' || l.u.style?.stand === 'ranged')) backOff(l, feet);
  };
  const legend = (l: Live) => {
    if (!up(l) || l.off || l.skip || l.legendary <= 0 || !enemies(l).length) return;
    const ps = l.u.powers.filter((p) => p.cost === 'legendary' && (p.points ?? 1) <= l.legendary);
    const near = ps.flatMap((p) => enemies(l).filter((t) => dist(l, t) <= p.range).map((t) => ({ p, t, v: worth(l, p, t) * taste(l, t) * noise(l) }))).sort((a, c) => c.v - a.v)[0];
    const ally = l.u.commandAlly && l.legendary >= 2 ? foes.filter((f) => f !== l && up(f) && f.joined && f.u.joins) : [];
    if (near && !(ally.length && rng() < 0.3)) { l.legendary -= near.p.points ?? 1; use(l, near.p, near.t); return; }
    if (ally.length) {
      const a = ally[Math.floor(rng() * ally.length)], p = a.u.powers.find((q) => q.kind === 'attack')!;
      const t = enemies(a).sort((x, y) => dist(a, x) - dist(a, y))[0];
      if (t && p && dist(a, t) <= a.u.speed + p.range) { l.legendary -= 2; say({ who: l.u.id, kind: 'info', text: `${l.u.name} sends ${a.u.name}` }); if (dist(a, t) > p.range) closeIn(a, t, a.u.speed); if (up(a) && dist(a, t) <= p.range) strike(a, t, p); return; }
    }
    if (l.u.drift && ps.length && l.legendary >= 2) { const t = enemies(l).sort((x, y) => dist(l, x) - dist(l, y))[0]; if (t) { l.legendary--; const n = reach(l, l.u.speed); const k = spotFor(l, ps[0], t, n); if (k >= 0) moveAlong(l, k, true); } }
  };

  // ---- the fight ----
  for (const l of all) if ((l.u.arrives ?? 1) <= 1) arrive(l);
  const order = all.map((l) => ({ l, n: d(20) + (l.u.init ?? 0) + rng() })).sort((a, c) => c.n - a.n).map((o) => o.l);
  const leaderHp: number[] = [];
  let outcome: Outcome = 'unfinished';
  const over = (): boolean => {
    if (leader && b.endsWithLeader ? leader.dead : !foes.some((f) => !f.dead)) { outcome = 'party'; return true; }
    if (!party.some(up)) { outcome = 'foes'; return true; }
    return false;
  };
  let others = 0;
  const legends = all.filter((l) => l.u.legendary);
  main: for (; round <= maxRounds; round++) {
    say({ who: '', kind: 'round', text: `Round ${round}` });
    for (const l of all) if ((l.u.arrives ?? 1) === round && round > 1) arrive(l);
    bait = null;
    for (const l of order) {
      if (!l.here || (l.dead && l.hp <= 0)) continue;
      turn(l);
      if (over()) break main;
      for (const q of legends) if (q !== leader && q.u.side !== l.u.side) { legend(q); if (over()) break main; }
      if (l !== leader && leader) {
        if (!l.u.joins || l === order.filter((o) => o.u.joins && up(o)).at(-1)) others++;
        else continue;
        if (others % 2 === 0) for (const p of leader.u.pulses ?? []) if (p.when === 'every-other-turn') pulse(leader, p);
        if (over()) break main;
        if (l.u.side !== leader.u.side || l.u.joins) legend(leader);
        if (over()) break main;
      } else if (l === leader) others = 0;
    }
    if (leader && up(leader)) {
      for (const f of foes) if (up(f) && f.u.joins && !f.joined) { if (dist(f, leader) <= f.u.joins) { if (++f.nearLeader >= 1) join(f); } else f.nearLeader = 0; }
      leaderHp.push(leader.hp);
      if (b.leaves && round >= b.leaves.round && foes.filter((f) => up(f) && f.u.joins && f.joined).length >= b.leaves.allies) { outcome = 'left'; say({ who: leader.u.id, kind: 'end', text: `${leader.u.name} leaves with the swarm` }); break; }
    }
  }
  const tally: Record<string, UnitTally> = {};
  for (const l of all) { l.tally.hpLeft = Math.max(0, l.hp); l.tally.manaLeft = l.mana; tally[l.u.id] = l.tally; }
  const endRound = Math.min(round, maxRounds);
  say({ who: '', kind: 'end', text: { party: 'The party wins', foes: 'The party is down', left: 'The leader gets away', unfinished: 'Still going when time ran out' }[outcome] });
  return { outcome, rounds: endRound, tally, leaderHp, log };
}

// ---- many fights ----

export interface UnitOdds { id: string; name: string; side: Unit['side']; down: number; dead: number; dealt: number; taken: number; healed: number; hpLeft: number; manaLeft: number; cast: number; stopped: number; moved: number; by: { name: string; damage: number; uses: number }[] }
export interface Odds {
  runs: number; win: number; lose: number; left: number; unfinished: number;
  anyDown: number; anyDead: number; avgDown: number; rounds: number; roundSpread: number[];
  /** The leader's average hit points at the end of each round, over fights still going. */
  leaderHp: number[];
  units: UnitOdds[];
  /** Seeds worth watching. */
  watch: { typical: number; best: number; worst: number };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Adds fights up one at a time, so a long batch can stop for breath between them (run.ts). */
export function tallyFights(b: Battle): { add(f: FightResult, seed: number): void; odds(): Odds } {
  let n = 0;
  const out = { party: 0, foes: 0, left: 0, unfinished: 0 };
  let anyDown = 0, anyDead = 0, downs = 0, rounds = 0;
  const spread: number[] = [], hpSum: number[] = [], hpN: number[] = [];
  const sum = b.units.map(() => ({ down: 0, dead: 0, dealt: 0, taken: 0, healed: 0, hpLeft: 0, manaLeft: 0, cast: 0, stopped: 0, moved: 0, by: {} as Record<string, number>, used: {} as Record<string, number> }));
  const marks: { seed: number; outcome: Outcome; rounds: number; down: number; hp: number }[] = [];
  const pcs = b.units.filter((u) => u.side === 'party');
  const add = (f: FightResult, seed: number) => {
    n++;
    out[f.outcome]++;
    rounds += f.rounds; spread[f.rounds] = (spread[f.rounds] ?? 0) + 1;
    f.leaderHp.forEach((h, i) => { hpSum[i] = (hpSum[i] ?? 0) + h; hpN[i] = (hpN[i] ?? 0) + 1; });
    const down = pcs.filter((u) => f.tally[u.id].down).length;
    downs += down; if (down) anyDown++; if (pcs.some((u) => f.tally[u.id].dead)) anyDead++;
    marks.push({ seed, outcome: f.outcome, rounds: f.rounds, down, hp: pcs.reduce((a, u) => a + f.tally[u.id].hpLeft, 0) });
    b.units.forEach((u, i) => {
      const t = f.tally[u.id], s = sum[i];
      s.down += t.down ? 1 : 0; s.dead += t.dead ? 1 : 0; s.dealt += t.dealt; s.taken += t.taken; s.healed += t.healed; s.hpLeft += t.hpLeft; s.manaLeft += t.manaLeft; s.cast += t.cast; s.stopped += t.stopped; s.moved += t.moved;
      for (const k in t.by) s.by[k] = (s.by[k] ?? 0) + t.by[k];
      for (const k in t.used) s.used[k] = (s.used[k] ?? 0) + t.used[k];
    });
  };
  const odds = (): Odds => {
    const pct = (k: number) => round1((k / n) * 100);
    const common = (Object.keys(out) as Outcome[]).sort((a, c) => out[c] - out[a])[0];
    const avgR = rounds / n, avgD = downs / n;
    const typical = marks.filter((m) => m.outcome === common).sort((a, c) => Math.abs(a.rounds - avgR) + Math.abs(a.down - avgD) * 2 - Math.abs(c.rounds - avgR) - Math.abs(c.down - avgD) * 2)[0];
    const rank = { party: 1000, left: 0, unfinished: 0, foes: -1000 };
    const byHp = [...marks].sort((a, c) => rank[c.outcome] + c.hp - rank[a.outcome] - a.hp);
    return {
      runs: n, win: pct(out.party), lose: pct(out.foes), left: pct(out.left), unfinished: pct(out.unfinished),
      anyDown: pct(anyDown), anyDead: pct(anyDead), avgDown: round1(avgD), rounds: round1(avgR),
      roundSpread: Array.from({ length: spread.length }, (_, i) => pct(spread[i] ?? 0)).slice(1),
      leaderHp: hpSum.map((h, i) => Math.round(h / hpN[i])),
      units: b.units.map((u, i) => { const s = sum[i]; return { id: u.id, name: u.name, side: u.side, down: pct(s.down), dead: pct(s.dead), dealt: round1(s.dealt / n), taken: round1(s.taken / n), healed: round1(s.healed / n), hpLeft: round1(s.hpLeft / n), manaLeft: round1(s.manaLeft / n), cast: round1(s.cast / n), stopped: round1(s.stopped / n), moved: Math.round(s.moved / n), by: Object.keys(s.used).map((k) => ({ name: k, damage: round1((s.by[k] ?? 0) / n), uses: round1(s.used[k] / n) })).sort((a, c) => c.damage - a.damage) }; }),
      watch: { typical: typical.seed, best: byHp[0].seed, worst: byHp[byHp.length - 1].seed },
    };
  };
  return { add, odds };
}

export function simulateArena(b: Battle, runs = 500, seed = 1): Odds {
  const t = tallyFights(b);
  for (let r = 0; r < clamp(Math.round(runs), 1, 5000); r++) t.add(fight(b, seed + r), seed + r);
  return t.odds();
}
