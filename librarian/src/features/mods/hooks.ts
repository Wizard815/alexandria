// Hooks: the places inside Alexandria where a house rule may step in, as data (never code). A hook says WHEN
// (a roll in chat, damage in the combat tracker, foes falling), IF (a natural 20, a word in the roll's note, damage
// of half the maximum HP or more…) and DO (add a bonus to the roll, change critical damage, post a line, tell the GM,
// tag the creature, change a counter). The menu is fixed and every value is checked, so a rule from a stranger is as
// safe as before: it can only do what is on this list. Pure: no database. See docs/MODS.md "Hooks".

export type HookOn = 'roll' | 'damage' | 'foesHalfDown';
export type RollKind = 'attack' | 'damage' | 'check' | 'save' | 'initiative' | 'death' | 'other';
export type Who = 'pc' | 'monster' | 'any';
export type CritDamage = 'double' | 'maxPlusRoll' | 'max';

export interface HookIf {
  /** roll: what the roll is, from the words after it (`/roll d20+5 attack`). */
  kind?: RollKind[];
  /** roll: the first d20's face. */
  natural?: number[];
  /** roll: the total (after other hooks' bonuses) at least this. */
  totalAtLeast?: number | string;
  /** roll: a word in the roll's note ("flank", "crit"); damage: never. */
  word?: string;
  /** roll: how far the total is from the DC in the roll's words (`/roll d20+5 dc15`): total − DC. Only rolls with a DC match. */
  margin?: { atLeast?: number | string; below?: number | string };
  /** Whose roll or who was hit. */
  who?: Who;
  /** damage: one hit at least this much; "half" means half the creature's maximum HP. */
  amountAtLeast?: number | 'half';
  /** damage: the hit took it to half HP or below from above. */
  crossedHalf?: boolean;
  /** damage: the hit dropped it to 0 HP. */
  dropped?: boolean;
  /** damage: the GM marked the hit a critical. */
  crit?: boolean;
}

export interface HookDo {
  /** roll: add this to the total (a number or "$option"). */
  bonus?: number | string;
  /** roll (damage rolls): how a critical hit's dice count. */
  critDamage?: CritDamage;
  /** A line in the table chat (as the GM). Words in braces are filled in: {name} {total} {natural} {amount} {overflow}. */
  chat?: string;
  /** A note only the GM sees. */
  gmnote?: string;
  /** damage: a tag (condition) on the creature, for some rounds or until removed. */
  tag?: { name: string; rounds?: number };
  /** roll / damage of a player character: change one of this rule's counters. */
  counter?: { resource: string; add: number | string };
}

export interface Hook { id: string; on: HookOn; label: string; if: HookIf; do: HookDo[] }

export const HOOK_ON: Record<HookOn, string> = {
  roll: 'a roll in chat',
  damage: 'damage in the combat tracker',
  foesHalfDown: 'half the foes in a fight are down',
};
export const ROLL_KINDS: RollKind[] = ['attack', 'damage', 'check', 'save', 'initiative', 'death', 'other'];
const CRIT_DAMAGE: CritDamage[] = ['double', 'maxPlusRoll', 'max'];
const MAX_HOOKS = 16;
const MAX_DO = 6;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Check a mod's `hooks` part. `opt(name)` says whether a whole-number option exists; `res(id)` a counter. */
const FILL_VARS = ['name', 'total', 'natural', 'amount', 'overflow', 'dc', 'margin', 'by'];

export function checkHooks(raw: unknown, opt: (name: string) => boolean, res: (id: string) => boolean, anyOpt: (name: string) => boolean = opt): { hooks: Hook[]; errors: string[] } {
  const errors: string[] = [];
  const hooks: Hook[] = [];
  if (raw === undefined) return { hooks, errors };
  if (!Array.isArray(raw)) return { hooks, errors: ['hooks must be a list of { id, on, if, do }'] };
  if (raw.length > MAX_HOOKS) errors.push(`hooks holds at most ${MAX_HOOKS}`);
  const ids = new Set<string>();
  const num = (v: unknown, at: string, min: number, max: number): number | string | undefined => {
    if (typeof v === 'string' && v.startsWith('$')) { if (!opt(v.slice(1))) errors.push(`${at}: "${v}" is not a whole-number option of this mod`); return v; }
    if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) { errors.push(`${at} must be a whole number from ${min} to ${max}, or "$option"`); return undefined; }
    return v as number;
  };
  const text = (v: unknown, at: string, max: number): string => {
    if (typeof v !== 'string' || !v.trim()) { errors.push(`${at} must be text`); return ''; }
    if (v.length > max) errors.push(`${at} is longer than ${max} characters`);
    return v.trim().slice(0, max);
  };
  raw.slice(0, MAX_HOOKS).forEach((h: any, i: number) => {
    const at = `hooks[${i}]`;
    if (!h || typeof h !== 'object' || Array.isArray(h)) { errors.push(`${at} must be { id, on, if, do }`); return; }
    const id = typeof h.id === 'string' && SLUG.test(h.id) ? h.id : (errors.push(`${at}.id must be a short id like "flank-bonus"`), `hook-${i}`);
    if (ids.has(id)) errors.push(`${at}.id "${id}" is used twice`);
    ids.add(id);
    const on = (Object.keys(HOOK_ON) as HookOn[]).includes(h.on) ? h.on as HookOn : (errors.push(`${at}.on must be ${Object.keys(HOOK_ON).join(', ')}`), 'roll' as HookOn);
    const label = typeof h.label === 'string' ? h.label.trim().slice(0, 80) : '';
    const cond: HookIf = {};
    const c = h.if ?? {};
    if (typeof c !== 'object' || Array.isArray(c)) errors.push(`${at}.if must be an object`);
    else {
      const allowed = on === 'roll' ? ['kind', 'natural', 'totalAtLeast', 'word', 'who', 'margin'] : on === 'damage' ? ['who', 'amountAtLeast', 'crossedHalf', 'dropped', 'crit'] : [];
      for (const k of Object.keys(c)) if (!allowed.includes(k)) errors.push(`${at}.if.${k} does not work with on "${on}"${allowed.length ? ` (use ${allowed.join(', ')})` : ''}`);
      if (c.kind !== undefined) {
        const list = Array.isArray(c.kind) ? c.kind : [c.kind];
        if (!list.length || list.some((k: unknown) => !ROLL_KINDS.includes(k as RollKind))) errors.push(`${at}.if.kind must be one or more of ${ROLL_KINDS.join(', ')}`);
        else cond.kind = list;
      }
      if (c.natural !== undefined) {
        const list = Array.isArray(c.natural) ? c.natural : [c.natural];
        if (!list.length || list.some((n: unknown) => !Number.isInteger(n) || (n as number) < 1 || (n as number) > 20)) errors.push(`${at}.if.natural must be d20 faces from 1 to 20`);
        else cond.natural = list;
      }
      if (c.totalAtLeast !== undefined) { const v = num(c.totalAtLeast, `${at}.if.totalAtLeast`, -50, 200); if (v !== undefined) cond.totalAtLeast = v; }
      if (c.margin !== undefined) {
        if (!c.margin || typeof c.margin !== 'object' || Array.isArray(c.margin)) errors.push(`${at}.if.margin must be { atLeast?, below? }: how far the total is over (or under) the DC`);
        else {
          for (const k of Object.keys(c.margin)) if (k !== 'atLeast' && k !== 'below') errors.push(`${at}.if.margin.${k} is not a part of margin (atLeast, below)`);
          const m: { atLeast?: number | string; below?: number | string } = {};
          if (c.margin.atLeast !== undefined) { const v = num(c.margin.atLeast, `${at}.if.margin.atLeast`, -50, 50); if (v !== undefined) m.atLeast = v; }
          if (c.margin.below !== undefined) { const v = num(c.margin.below, `${at}.if.margin.below`, -50, 50); if (v !== undefined) m.below = v; }
          if (m.atLeast === undefined && m.below === undefined) errors.push(`${at}.if.margin needs atLeast, below or both`);
          else cond.margin = m;
        }
      }
      if (c.word !== undefined) { const w = text(c.word, `${at}.if.word`, 30).toLowerCase(); if (w) cond.word = w; }
      if (c.who !== undefined) { if (['pc', 'monster', 'any'].includes(c.who)) cond.who = c.who; else errors.push(`${at}.if.who must be pc, monster or any`); }
      if (c.amountAtLeast !== undefined) { if (c.amountAtLeast === 'half') cond.amountAtLeast = 'half'; else { const v = num(c.amountAtLeast, `${at}.if.amountAtLeast`, 1, 99999); if (typeof v === 'number') cond.amountAtLeast = v; } }
      for (const k of ['crossedHalf', 'dropped', 'crit'] as const) if (c[k] !== undefined) { if (typeof c[k] === 'boolean') cond[k] = c[k]; else errors.push(`${at}.if.${k} must be true or false`); }
    }
    const doList: HookDo[] = [];
    const ds = Array.isArray(h.do) ? h.do : h.do && typeof h.do === 'object' ? [h.do] : null;
    if (!ds || !ds.length) errors.push(`${at}.do must be one or more of { bonus | critDamage | chat | gmnote | tag | counter }`);
    else {
      if (ds.length > MAX_DO) errors.push(`${at}.do holds at most ${MAX_DO}`);
      ds.slice(0, MAX_DO).forEach((x: any, j: number) => {
        const a = `${at}.do[${j}]`;
        if (!x || typeof x !== 'object' || Array.isArray(x)) { errors.push(`${a} must be an object`); return; }
        const keys = Object.keys(x);
        if (keys.length !== 1) { errors.push(`${a} must do one thing: bonus, critDamage, chat, gmnote, tag or counter`); return; }
        const k = keys[0];
        const v = x[k];
        if (k === 'bonus') { if (on !== 'roll') errors.push(`${a}.bonus only works on a roll`); const n = num(v, `${a}.bonus`, -20, 20); if (n !== undefined) doList.push({ bonus: n }); }
        else if (k === 'critDamage') { if (on !== 'roll') errors.push(`${a}.critDamage only works on a roll`); if (CRIT_DAMAGE.includes(v)) doList.push({ critDamage: v }); else errors.push(`${a}.critDamage must be ${CRIT_DAMAGE.join(', ')}`); }
        else if (k === 'chat' || k === 'gmnote') {
          const t = text(v, `${a}.${k}`, 300);
          for (const m of t.matchAll(/\{([^}]*)\}/g)) if (!FILL_VARS.includes(m[1]) && !anyOpt(m[1])) errors.push(`${a}.${k}: {${m[1]}} is not filled in. Use {${FILL_VARS.join('} {')}} or an option name like {bonus}`);
          if (t) doList.push({ [k]: t });
        }
        else if (k === 'tag') {
          if (on !== 'damage') errors.push(`${a}.tag only works on damage`);
          const name = text(v?.name, `${a}.tag.name`, 40);
          const rounds = v?.rounds === undefined ? undefined : Number.isInteger(v.rounds) && v.rounds >= 1 && v.rounds <= 100 ? v.rounds : (errors.push(`${a}.tag.rounds must be 1 to 100`), undefined);
          if (name) doList.push({ tag: { name, ...(rounds ? { rounds } : {}) } });
        } else if (k === 'counter') {
          if (on === 'foesHalfDown') errors.push(`${a}.counter needs a player: use it on a roll or damage`);
          const r = typeof v?.resource === 'string' ? v.resource : '';
          if (!res(r)) errors.push(`${a}.counter.resource "${r}" is not a counter of this mod`);
          const n = num(v?.add, `${a}.counter.add`, -100, 100);
          if (n !== undefined) doList.push({ counter: { resource: r, add: n } });
        } else errors.push(`${a}: "${k}" is not something a hook can do (bonus, critDamage, chat, gmnote, tag, counter)`);
      });
    }
    if (on === 'roll' && !Object.keys(cond).length && doList.some((d) => d.bonus !== undefined || d.critDamage)) errors.push(`${at}.if is empty, so it changes every roll in chat. Say which rolls: kind, word, natural, totalAtLeast or who`);
    hooks.push({ id, on, label, if: cond, do: doList });
  });
  return { hooks, errors };
}

// ---- running hooks (pure) ----------------------------------------------------------------------------------------

export interface RollFacts { kind: RollKind; natural: number | null; total: number; note: string; who: Who; name: string; dc?: number | null }

/** The DC a roll is made against, from its words: `dc15`, `DC 15`, `vs 15`. */
export function dcOf(note: string): number | null {
  const m = /\b(?:dc|vs\.?)\s*(\d{1,2})\b/i.exec(note);
  return m ? Number(m[1]) : null;
}
export interface DamageFacts { who: Who; name: string; amount: number; maxHp: number | null; hpBefore: number | null; hpAfter: number | null; crit: boolean }

/** What kind of roll this is, from its note's words (and whether it has a d20). */
export function rollKind(note: string, hasD20: boolean): RollKind {
  const t = ` ${note.toLowerCase()} `;
  if (/\b(death ?save|death)\b/.test(t)) return 'death';
  if (/\binit(iative)?\b/.test(t)) return 'initiative';
  if (/\b(damage|dmg)\b/.test(t)) return 'damage';
  if (/\b(save|saving throw|saving)\b/.test(t)) return 'save';
  if (/\b(attack|atk|to hit|hit)\b/.test(t)) return 'attack';
  if (/\b(check|athletics|acrobatics|stealth|perception|insight|investigation|arcana|history|religion|nature|medicine|survival|persuasion|deception|intimidation|performance|sleight|animal|strength|dexterity|constitution|intelligence|wisdom|charisma)\b/.test(t)) return 'check';
  return hasD20 ? 'check' : 'other';
}

const whoFits = (want: Who | undefined, who: Who) => !want || want === 'any' || want === who;
const optNum = (v: number | string | undefined, opts: Record<string, unknown>): number | undefined => (v === undefined ? undefined : typeof v === 'string' ? Number(opts[v.slice(1)]) : v);

export function rollMatches(h: Hook, f: RollFacts, opts: Record<string, unknown>): boolean {
  const c = h.if;
  if (c.kind && !c.kind.includes(f.kind)) return false;
  if (c.natural && (f.natural === null || !c.natural.includes(f.natural))) return false;
  const at = optNum(c.totalAtLeast, opts);
  if (at !== undefined && f.total < at) return false;
  if (c.margin) {
    const dc = f.dc ?? dcOf(f.note);
    if (dc === null) return false;
    const margin = f.total - dc;
    const lo = optNum(c.margin.atLeast, opts);
    const hi = optNum(c.margin.below, opts);
    if (lo !== undefined && margin < lo) return false;
    if (hi !== undefined && margin >= hi) return false;
  }
  if (c.word && !new RegExp(`\\b${c.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(f.note)) return false;
  return whoFits(c.who, f.who);
}

export function damageMatches(h: Hook, f: DamageFacts): boolean {
  const c = h.if;
  if (!whoFits(c.who, f.who)) return false;
  if (c.crit !== undefined && c.crit !== f.crit) return false;
  if (c.amountAtLeast !== undefined) {
    const need = c.amountAtLeast === 'half' ? (f.maxHp && f.maxHp > 0 ? Math.ceil(f.maxHp / 2) : null) : c.amountAtLeast;
    if (need === null || f.amount < need) return false;
  }
  const half = f.maxHp && f.maxHp > 0 ? f.maxHp / 2 : null;
  const crossed = half !== null && f.hpBefore !== null && f.hpAfter !== null && f.hpBefore > half && f.hpAfter <= half && f.hpAfter > 0;
  if (c.crossedHalf !== undefined && c.crossedHalf !== crossed) return false;
  const dropped = f.hpBefore !== null && f.hpAfter !== null && f.hpBefore > 0 && f.hpAfter <= 0;
  if (c.dropped !== undefined && c.dropped !== dropped) return false;
  return true;
}

/** Change a roll's dice for a critical hit: every die again (double), max of every die added (maxPlusRoll), or every die at its max (max). */
export function critRoll<R extends { terms: { term: string; dice: number[]; kept?: number[]; sum: number }[]; total: number }>(roll: R, mode: CritDamage, rng: (sides: number) => number): { roll: R; extra: number } {
  let extra = 0;
  const terms = roll.terms.map((t) => {
    const m = /^([+-])(\d+)d(\d+)$/.exec(t.term);
    if (!m) return t;
    const sign = m[1] === '-' ? -1 : 1;
    const sides = Number(m[3]);
    let add = 0;
    let dice = t.dice;
    if (mode === 'double') { const more = t.dice.map(() => rng(sides)); dice = [...t.dice, ...more]; add = more.reduce((a, b) => a + b, 0); }
    else if (mode === 'maxPlusRoll') add = t.dice.length * sides;
    else { add = t.dice.length * sides - Math.abs(t.sum); dice = t.dice.map(() => sides); }
    extra += sign * add;
    return { ...t, dice, sum: t.sum + sign * add };
  });
  return { roll: { ...roll, terms, total: roll.total + extra }, extra };
}

/** Fill {name} {total} {natural} {amount} {overflow} {dc} {margin} {by} and {option} words in a hook's line. */
export function fill(line: string, vars: Record<string, string | number | null | undefined>, opts: Record<string, unknown>): string {
  return line.replace(/\{([a-zA-Z]+)\}/g, (all, k) => {
    if (vars[k] !== undefined && vars[k] !== null) return String(vars[k]);
    if (opts[k] !== undefined) return String(opts[k]);
    return all;
  }).slice(0, 400);
}

/** A hook in a GM's words, for the rule's details and the Mod studio preview. */
export function hookSays(h: Hook, opts: Record<string, unknown> = {}): string {
  const c = h.if;
  const when: string[] = [];
  if (c.who && c.who !== 'any') when.push(c.who === 'pc' ? 'a player character' : 'a monster or NPC');
  if (c.kind) when.push(`${c.kind.join(' or ')} roll`);
  if (c.natural) when.push(`natural ${c.natural.join(' or ')}`);
  if (c.totalAtLeast !== undefined) when.push(`total ${optNum(c.totalAtLeast, opts) ?? c.totalAtLeast} or more`);
  if (c.word) when.push(`"${c.word}" in the roll's words`);
  if (c.margin) {
    const lo = optNum(c.margin.atLeast, opts) ?? c.margin.atLeast;
    const hi = optNum(c.margin.below, opts) ?? c.margin.below;
    const side = (n: unknown) => (typeof n === 'number' ? (n >= 0 ? `${n} over` : `${-n} under`) : String(n));
    when.push(lo !== undefined && hi !== undefined ? `from ${side(lo)} the DC to under ${side(hi)} it` : lo !== undefined ? `${side(lo)} the DC or better` : `less than ${side(hi)} the DC`);
  }
  if (c.amountAtLeast !== undefined) when.push(c.amountAtLeast === 'half' ? 'one hit of half its max HP or more' : `one hit of ${c.amountAtLeast} or more`);
  if (c.crossedHalf) when.push('drops to half HP or below');
  if (c.dropped) when.push('drops to 0 HP');
  if (c.crit) when.push('a critical hit');
  const does = h.do.map((d) => d.bonus !== undefined ? `add ${optNum(d.bonus, opts) ?? d.bonus} to the total`
    : d.critDamage ? ({ double: 'roll the damage dice twice', maxPlusRoll: 'add the dice\'s maximum', max: 'every damage die at its maximum' } as const)[d.critDamage]
    : d.chat ? `say "${d.chat}"` : d.gmnote ? `tell the GM "${d.gmnote}"` : d.tag ? `tag it ${d.tag.name}${d.tag.rounds ? ` for ${d.tag.rounds} rounds` : ''}`
    : d.counter ? `${optNum(d.counter.add, opts) ?? d.counter.add} ${d.counter.resource}` : '');
  return `${h.label ? `${h.label}: ` : ''}on ${HOOK_ON[h.on]}${when.length ? ` (${when.join(', ')})` : ''}, ${does.join(', then ')}`;
}
