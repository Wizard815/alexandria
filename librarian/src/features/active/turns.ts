// Creature turns, part of assistant mode: when the combat tracker reaches a creature the GM runs, Minerva proposes
// what it does (its action, target and movement) on a card with Approve, Reroll and Dismiss, like Active mode's
// cards. The world setting creatureTurns is off, suggest (a card; the default) or auto (applied at once, with an
// undo, and logged).
//
// So creatures feel less predictable, a real dice roll (never the model) picks the creature's temper for this turn:
// aggressive, cautious, cunning or wild, weighted by what its stat block says about it (Pack Tactics leans cunning,
// Rampage aggressive, a beast wild) and how hurt it is. The model only writes the turn within that temper, from the
// stat block, HP and conditions, the other combatants and the last lines at the table: one small call, one round,
// no tools, no thinking, at the GM's priority, and only while combat runs in a live session. The attack and damage
// dice are rolled here too, so a number on a card is never the model's. With no model (or outside a session) the
// pick is made by rules from the stat block's actions.
import { randomInt } from 'node:crypto';
import type { Deps } from '../../app.ts';
import { chat, hasJob, jobConfig, withPriority, wouldBeRefused, GM_PRIORITY, ModelUnavailable } from '../../core/ai.ts';
import { all, one } from '../../core/db.ts';
import { featureSetting } from '../../core/policy.ts';
import { COMBAT_ORDER } from '../../core/combatView.ts';
import { parseJson } from '../../core/util.ts';
import { worldInSession } from '../bible/when.ts';
import { liveLines } from '../minerva/live.ts';
import { findMonster } from '../modules/search.ts';
import { adjacent, boardKey, boardLabel, feetBetween, readBoard, speedOf, stepToward, type Board, type BoardToken, type Measure } from '../../core/grid.ts';
import type { Call } from './intents.ts';
import { execCalls } from './exec.ts';
import { addLog, getLog, getState, listLog, setLog, type LogRow } from './store.ts';
import { think } from './thoughts.ts';
import { currentTurn, settingsOf, type TurnNow } from './turnwatch.ts';

export const TEMPERS = ['aggressive', 'cautious', 'cunning', 'wild'] as const;
export type Temper = (typeof TEMPERS)[number];
export type CreatureTurnsSetting = 'off' | 'suggest' | 'auto';

/** How each temper plays, for the model and the card. */
const TEMPER_TEXT: Record<Temper, string> = {
  aggressive: 'aggressive: goes all in, closes in and hits the hardest it can, finishing off whoever is weakest',
  cautious: 'cautious: keeps its distance, uses cover and ranged attacks, and backs off when hurt',
  cunning: 'cunning: flanks, picks off the caster or the one concentrating, uses tricks and bonus actions',
  wild: 'wild: unpredictable, lashes out at whoever is closest or loudest, takes a risk',
};

/** One action from a stat block, with the numbers the dice need. */
export interface Action {
  name: string;
  text: string;
  kind: 'melee' | 'ranged' | 'save' | 'other';
  toHit: number | null;
  /** Dice and modifier as written, e.g. "1d6 + 2". */
  damage: string | null;
  damageType: string;
  saveDc: number | null;
  saveAbility: string | null;
  condition: string | null;
  /** Melee reach in feet (5 when the stat block does not say). */
  reach?: number | null;
  /** Range in feet: normal and long (long = normal when there is one number). Also a save's "within 30 feet" or "15-foot cone". */
  range?: [number, number] | null;
}

export interface Proposal {
  combatant: { id: string; name: string };
  round: number;
  temper: Temper;
  /** The d100 that picked the temper, and the weights it was rolled against. */
  temperRoll: number;
  weights: Record<Temper, number>;
  action: string;
  target: { id: string; name: string } | null;
  movement: string;
  narration: string;
  /** What the dice did: one line per attack or save. */
  dice: string[];
  damage: number;
  condition: string | null;
  /** The effect waits on the target's save: Approve means it failed. Never applied by itself. */
  needsSave: boolean;
  calls: Call[];
  source: 'model' | 'rules';
  model: string | null;
  statblock: 'page' | 'module' | null;
  /** The model's usage report, where the provider sends one (cost on OpenRouter). */
  usage?: unknown;
  /** From the battle board, when the creature stands on one: how far, how it moves, and why (advantage, long range). */
  board?: BoardPlan | null;
}

/** What the battle board added to a turn. */
export interface BoardPlan {
  key: string;
  name: string;
  source: string;
  feet: number;
  speed: number;
  /** Feet to the target before moving. */
  distance: number | null;
  /** Feet walked, and the square it ends on (token center), when it moves. */
  moved: number;
  to: { x: number; y: number } | null;
  token: string;
  notes: string[];
}

const CONDITIONS = ['blinded', 'charmed', 'deafened', 'frightened', 'grappled', 'incapacitated', 'paralyzed', 'petrified', 'poisoned', 'prone', 'restrained', 'stunned', 'unconscious'];
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const flat = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s);
const strip = (s: string) => s.replace(/[*_`]/g, '');

/** Numbers out of one action's text, 2014 ("+4 to hit", "DC 13 Constitution saving throw") or 2024 ("Attack Roll: +4", "Constitution Saving Throw: DC 13"). */
export function parseAction(name: string, raw: string): Action {
  const text = flat(strip(raw));
  const hit = /([+-]\s?\d+)\s+to hit/i.exec(text) ?? /Attack Roll:\s*([+-]\s?\d+)/i.exec(text);
  const dmg = /Hit:\s*\d+\s*\(([^)]+)\)\s*([a-z]+)\s+damage/i.exec(text) ?? /\d+\s*\((\d+d\d+(?:\s*[+-]\s*\d+)?)\)\s*([a-z]+)\s+damage/i.exec(text);
  const save = /DC\s*(\d+)\s+(strength|dexterity|constitution|intelligence|wisdom|charisma)\s+saving throw/i.exec(text) ?? /(strength|dexterity|constitution|intelligence|wisdom|charisma)\s+saving throw:\s*DC\s*(\d+)/i.exec(text);
  const saveDc = save ? Number(/^\d+$/.test(save[1]) ? save[1] : save[2]) : null;
  const saveAbility = save ? (/^\d+$/.test(save[1]) ? save[2] : save[1]).toLowerCase() : null;
  const cond = CONDITIONS.find((c) => new RegExp(`\\b${c}\\b`, 'i').test(text)) ?? null;
  const kind: Action['kind'] = hit ? (/ranged/i.test(text) && !/melee or ranged/i.test(text) ? 'ranged' : 'melee') : saveDc !== null ? 'save' : 'other';
  const reachM = /reach\s*(\d+)\s*(?:ft|feet)/i.exec(text);
  const rangeM = /range\s*(\d+)(?:\s*\/\s*(\d+))?\s*(?:ft|feet)/i.exec(text) ?? /within\s*(\d+)\s*(?:ft|feet)/i.exec(text) ?? /(\d+)-(?:foot|ft\.?)\s*(?:cone|line|radius|cube|sphere|emanation)/i.exec(text);
  const range: [number, number] | null = rangeM ? [Number(rangeM[1]), Number(rangeM[2] ?? rangeM[1])] : null;
  return { name: flat(name).replace(/\.$/, ''), text: clip(text, 400), kind, toHit: hit ? Number(hit[1].replace(/\s/g, '')) : null, damage: dmg ? dmg[1].replace(/\s+/g, ' ') : null, damageType: dmg ? dmg[2].toLowerCase() : '', saveDc, saveAbility, condition: cond, reach: reachM ? Number(reachM[1]) : kind === 'melee' ? 5 : null, range };
}

/** A stat block's actions: its structured list when the module has one, else the "Actions" section of the text. */
export function parseActions(text: string, data?: any): Action[] {
  const list = Array.isArray(data?.actions) ? data.actions.filter((a: any) => a?.name && a?.text) : [];
  if (list.length) return list.slice(0, 12).map((a: any) => parseAction(String(a.name), String(a.text)));
  const sec = /^#{2,4}\s*Actions\s*$([\s\S]*?)(?=^#{2,4}\s|$(?![\s\S]))/im.exec(text)?.[1] ?? text;
  const out: Action[] = [];
  for (const m of sec.matchAll(/^\s*\*{2,3}([^*\n]{2,60}?)\.?\*{2,3}\.?\s*(.+)$/gm)) {
    const a = parseAction(m[1], m[2]);
    if (a.kind !== 'other' || /multiattack/i.test(a.name) || sec !== text) out.push(a);
    if (out.length >= 12) break;
  }
  return out;
}

/** "makes two attacks": how many attacks a Multiattack gives (1 without one). */
export function attacksPerTurn(actions: Action[]): number {
  const m = actions.find((a) => /multiattack/i.test(a.name));
  const n = m && /\b(two|three|four)\b/i.exec(m.text)?.[1]?.toLowerCase();
  return n === 'four' ? 4 : n === 'three' ? 3 : n === 'two' ? 2 : 1;
}

/** Roll dice like "2d6 + 3" (a crit doubles the dice). Real dice, from the server. */
export function rollDice(expr: string, crit = false, rng: (n: number) => number = (n) => randomInt(1, n + 1)): number {
  const m = /^(\d*)d(\d+)\s*(?:([+-])\s*(\d+))?$/i.exec(expr.trim());
  if (!m) return 0;
  const count = (Number(m[1]) || 1) * (crit ? 2 : 1);
  let t = 0;
  for (let i = 0; i < Math.min(count, 40); i++) t += rng(Math.min(Number(m[2]), 100));
  return Math.max(0, t + (m[3] === '-' ? -1 : 1) * Number(m[4] ?? 0));
}
const avgOf = (expr: string | null) => { const m = expr && /^(\d*)d(\d+)\s*(?:([+-])\s*(\d+))?$/i.exec(expr.trim()); return m ? (Number(m[1]) || 1) * (Number(m[2]) + 1) / 2 + (m[3] === '-' ? -1 : 1) * Number(m[4] ?? 0) : 0; };

/**
 * How likely each temper is for this creature now: a base, moved by what its stat block says it does and by its
 * health. Every temper keeps a chance, so even a cautious creature sometimes surprises the table.
 */
export function temperWeights(statblock: string, o: { int?: number | null; type?: string; hpFrac?: number | null } = {}): Record<Temper, number> {
  const t = statblock.toLowerCase();
  const w: Record<Temper, number> = { aggressive: 35, cautious: 20, cunning: 25, wild: 20 };
  if (/pack tactics|nimble escape|cunning action|ambush|surprise attack|sneak attack|false appearance|shapechang|invisib|mimicry|hide as a bonus/.test(t)) w.cunning += 20;
  if (/rampage|reckless|aggressive|frenzy|charge|pounce|relentless|berserk|trampl|brute/.test(t)) w.aggressive += 20;
  if (/flyby|spellcasting|innate spellcasting|ranged weapon attack|longbow|shortbow|crossbow/.test(t)) w.cautious += 10;
  if (typeof o.int === 'number' && o.int <= 3) { w.wild += 15; w.cunning -= 10; }
  if (/undead|construct|ooze/.test(o.type ?? '') && (o.int ?? 10) <= 6) { w.aggressive += 15; w.cautious -= 10; }
  if (typeof o.hpFrac === 'number' && o.hpFrac <= 0.34) w.cautious += 20;
  for (const k of TEMPERS) w[k] = Math.max(5, w[k]);
  return w;
}

/** A real d100 against the weights picks the temper. */
export function rollTemper(w: Record<Temper, number>, rng: (n: number) => number = (n) => randomInt(1, n + 1)): { temper: Temper; roll: number } {
  const roll = rng(100);
  const total = TEMPERS.reduce((s, k) => s + w[k], 0);
  let at = (roll / 100) * total;
  for (const k of TEMPERS) { at -= w[k]; if (at <= 0) return { temper: k, roll }; }
  return { temper: 'wild', roll };
}

interface Fighter { id: string; name: string; account_id?: string | null; statblock_page: string | null; hp: number | null; max_hp: number | null; ac: number | null; is_pc: boolean; hidden: boolean; effects: any[]; concentration: any }
interface Sheet { text: string; data: any; actions: Action[]; source: 'page' | 'module' | null }

/** The creature's stat block: the page saved with it, else the rules modules (the Compendium's monsters). */
function statblockOf(d: Deps, worldId: string, c: any): Sheet {
  if (c.statblock_page) {
    const body = one<any>(d.db, 'SELECT body FROM pages WHERE id = ? AND world_id = ?', c.statblock_page, worldId)?.body;
    if (body && !wouldBeRefused(d, body)) return { text: String(body), data: null, actions: parseActions(String(body)), source: 'page' };
  }
  try {
    const t = findMonster(d.db, worldId, c.name);
    if (t) return { text: t.text, data: t.data, actions: parseActions(t.text, t.data), source: 'module' };
  } catch { /* no modules */ }
  return { text: '', data: null, actions: [], source: null };
}

const fighters = (d: Deps, worldId: string): Fighter[] => all<any>(d.db, `SELECT * FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId)
  .map((x) => ({ id: x.id, name: x.name, account_id: x.account_id ?? null, statblock_page: x.statblock_page ?? null, hp: x.hp, max_hp: x.max_hp, ac: x.ac, is_pc: !!x.is_pc, hidden: !!x.hidden, effects: parseJson<any[]>(x.effects, []), concentration: parseJson(x.concentration, null) }));
const up = (f: Fighter) => f.hp === null || f.hp > 0;
const condNames = (f: Fighter) => f.effects.map((e: any) => (typeof e === 'string' ? e : e?.name)).filter(Boolean) as string[];
const line = (f: Fighter) => `${f.name}${f.is_pc ? ' (player character)' : ''}: HP ${f.hp ?? '?'}${f.max_hp ? `/${f.max_hp}` : ''}, AC ${f.ac ?? '?'}${condNames(f).length ? `, ${condNames(f).join(', ')}` : ''}${f.concentration ? `, concentrating on ${typeof f.concentration === 'string' ? f.concentration : f.concentration.spell}` : ''}`;

/** Who this creature fights: the player characters still standing (a creature run by the GM is against the party). */
const foesOf = (all: Fighter[], self: Fighter) => all.filter((f) => f.id !== self.id && f.is_pc && up(f));

/** The rules' pick, by temper: which action, whom, and how it moves. `rng` is a test hook. */
export function rulesPick(temper: Temper, actions: Action[], foes: Fighter[], self: { hpFrac: number | null; text: string }, rng: (n: number) => number = (n) => randomInt(1, n + 1), field?: Field | null): { action: Action | null; target: Fighter | null; movement: string } {
  const attacks = actions.filter((a) => a.kind !== 'other' && !/multiattack/i.test(a.name));
  if (field) return boardPick(temper, attacks, foes, self, rng, field);
  const pick = <T,>(l: T[]): T | null => (l.length ? l[rng(l.length) - 1] : null);
  const byAvg = [...attacks].sort((a, b) => avgOf(b.damage) - avgOf(a.damage));
  const weakest = [...foes].sort((a, b) => (a.hp ?? 999) - (b.hp ?? 999))[0] ?? null;
  const bonusMove = /nimble escape|cunning action/i.test(self.text) ? ', then Disengages or Hides as a bonus action' : '';
  switch (temper) {
    case 'aggressive': {
      const a = byAvg[0] ?? null;
      return { action: a, target: weakest, movement: a?.kind === 'ranged' ? 'Steps into the open for a clear shot' : 'Closes in and engages' };
    }
    case 'cautious': {
      const a = attacks.find((x) => x.kind === 'ranged') ?? attacks.find((x) => x.kind === 'save') ?? byAvg[0] ?? null;
      const hurt = self.hpFrac !== null && self.hpFrac <= 0.34;
      return { action: a, target: pick(foes), movement: hurt ? 'Falls back toward cover' : a?.kind === 'ranged' ? 'Keeps its distance, behind cover' : 'Holds its ground, careful' };
    }
    case 'cunning': {
      const caster = foes.find((f) => f.concentration) ?? [...foes].sort((a, b) => (a.ac ?? 99) - (b.ac ?? 99))[0] ?? null;
      const a = [...attacks].sort((x, y) => (y.toHit ?? 0) - (x.toHit ?? 0))[0] ?? null;
      return { action: a, target: caster, movement: `Circles around to flank${bonusMove}` };
    }
    default:
      return { action: pick(attacks), target: pick(foes), movement: 'Charges at whoever is closest' };
  }
}


// ---- the battle board: real positions (features/battlemap) ----

/** Where everyone stands, for one creature's turn. */
export interface Field { board: Board; rule: Measure; feet: number; speed: number; self: BoardToken; at: Map<string, BoardToken>; allies: { id: string; name: string }[] }

/** The creature's field, or null when no board has it on (no VTT linked, or its token is not matched). */
export function fieldFor(board: Board | null, rule: Measure, matched: Map<string, BoardToken>, selfId: string, speed: number, allies: { id: string; name: string }[] = []): Field | null {
  const self = board ? matched.get(selfId) : undefined;
  if (!board || !self) return null;
  return { board, rule, feet: board.feet, speed, self, at: matched, allies };
}

export const distOf = (F: Field, f: { id: string }, from: BoardToken = F.self): number | null => { const t = F.at.get(f.id); return t ? feetBetween(from, t, F.feet, F.rule) : null; };

/** Can this action reach that foe: now, after moving its speed, or not this turn. A foe not on the board counts as reachable. */
export function reachOf(a: Action, ft: number | null, speed: number): 'now' | 'move' | 'no' {
  if (ft === null) return 'now';
  if (a.kind === 'melee') { const r = a.reach ?? 5; return ft <= r ? 'now' : ft - speed <= r ? 'move' : 'no'; }
  if (a.range) { const [n, l] = a.range; return ft <= l ? 'now' : ft - speed <= n ? 'move' : 'no'; }
  // A save with no range written (a touch, a gaze): within 5 ft to be safe, unless it is not a melee thing at all.
  if (a.kind === 'save') return 'now';
  return ft <= 5 ? 'now' : ft - speed <= 5 ? 'move' : 'no';
}

/** Allies of the creature standing next to a foe (Pack Tactics, flanking). */
const alliesNext = <T extends { id: string; name: string }>(F: Field, foe: { id: string }, allies: T[] = F.allies as T[]) => { const t = F.at.get(foe.id); return t ? allies.filter((a) => { const u = F.at.get(a.id); return u && adjacent(t, u, F.rule); }) : []; };

function boardPick(temper: Temper, attacks: Action[], foes: Fighter[], self: { hpFrac: number | null; text: string }, rng: (n: number) => number, F: Field): { action: Action | null; target: Fighter | null; movement: string } {
  const d = (f: Fighter) => distOf(F, f) ?? 9999;
  const shuffle = <T,>(l: T[]) => { const a = [...l]; for (let i = a.length - 1; i > 0; i--) { const j = rng(i + 1) - 1; [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const closest = [...foes].sort((a, b) => d(a) - d(b));
  const byAvg = [...attacks].sort((a, b) => avgOf(b.damage) - avgOf(a.damage));
  let acts: Action[], targets: Fighter[];
  switch (temper) {
    case 'aggressive': acts = byAvg; targets = [...foes].sort((a, b) => (a.hp ?? 999) - (b.hp ?? 999) || d(a) - d(b)); break;
    case 'cautious': {
      acts = [...attacks.filter((a) => a.kind === 'ranged'), ...attacks.filter((a) => a.kind === 'save'), ...byAvg.filter((a) => a.kind === 'melee' || a.kind === 'other')];
      // Whoever it can hit from where it stands, farthest first (it keeps its distance).
      const fromHere = (f: Fighter) => Number(acts.some((x) => reachOf(x, distOf(F, f), 0) === 'now'));
      targets = shuffle(foes).sort((a, b) => fromHere(b) - fromHere(a) || d(b) - d(a));
      break;
    }
    case 'cunning': {
      acts = [...attacks].sort((x, y) => (y.toHit ?? 0) - (x.toHit ?? 0));
      const flank = (f: Fighter) => alliesNext(F, f).length;
      targets = [...foes].sort((a, b) => Number(!!b.concentration) - Number(!!a.concentration) || flank(b) - flank(a) || (a.ac ?? 99) - (b.ac ?? 99) || d(a) - d(b));
      break;
    }
    default: acts = shuffle(attacks); targets = closest; break;
  }
  for (const t of targets) for (const a of acts) if (reachOf(a, distOf(F, t), F.speed) !== 'no') return { action: a, target: t, movement: '' };
  // Nobody in reach this turn: it heads for the closest.
  return { action: null, target: closest[0] ?? null, movement: '' };
}

const ft = (n: number) => `${Math.round(n)} ft`;

/**
 * How the creature moves for this action on this target, from real positions: where it ends, what it walked, and what
 * the board changes about the roll (advantage, long range, an opportunity attack). action null: it cannot reach anyone.
 */
export function planMove(F: Field, temper: Temper, action: Action | null, target: Fighter | null, ctx: { hpFrac: number | null; text: string; foes: Fighter[]; allies: Fighter[] }): { action: Action | null; movement: string; walked: number; to: { x: number; y: number } | null; edge: 'adv' | 'dis' | null; notes: string[]; distance: number | null } {
  const notes: string[] = [];
  const tt = target ? F.at.get(target.id) : undefined;
  const distance = target ? distOf(F, target) : null;
  const geo = { feet: F.feet, rule: F.rule, cols: F.board.cols, rows: F.board.rows };
  const escape = /nimble escape|cunning action/i.test(ctx.text);
  const nextToMe = ctx.foes.filter((f) => { const u = F.at.get(f.id); return u && adjacent(F.self, u, F.rule); });
  let to: { x: number; y: number } | null = null, walked = 0, movement = '', act = action;
  const hurt = ctx.hpFrac !== null && ctx.hpFrac <= 0.34;
  const nearest = [...ctx.foes].filter((f) => F.at.has(f.id)).sort((a, b) => (distOf(F, a) ?? 0) - (distOf(F, b) ?? 0))[0];
  if (!tt || distance === null) return { action, movement: '', walked: 0, to: null, edge: null, notes, distance };
  if (!act) {
    const s = stepToward(F.self, tt, { ...geo, budget: F.speed * 2, stopAt: 5 });
    to = s.walked ? { x: s.x, y: s.y } : null; walked = s.walked;
    const left = feetBetween({ ...F.self, x: s.x, y: s.y }, tt, F.feet, F.rule);
    movement = walked ? `Dashes ${ft(walked)} toward ${target!.name} (${left <= 5 ? 'ends next to them' : `still ${ft(left)} away`})` : `Holds its ground; ${target!.name} is ${ft(distance)} away`;
  } else if (temper === 'cautious' && hurt && nearest && act.kind !== 'melee') {
    // Hurt and careful: falls back from the nearest foe, then shoots if it still can.
    const nt = F.at.get(nearest.id)!;
    const s = stepToward(F.self, nt, { ...geo, budget: F.speed, stopAt: 0, away: true });
    to = s.walked ? { x: s.x, y: s.y } : null; walked = s.walked;
    const after = feetBetween({ ...F.self, x: s.x, y: s.y }, tt, F.feet, F.rule);
    movement = walked ? `Falls back ${ft(walked)} from ${nearest.name}` : 'Backs against the wall, nowhere to fall back';
    if (reachOf(act, after, 0) === 'no') { act = null; movement += `; ${target!.name} is out of range now`; }
  } else {
    const reach = act.kind === 'melee' ? act.reach ?? 5 : act.range ? act.range[0] : act.kind === 'save' ? distance : 5;
    if (distance > reach) {
      const s = stepToward(F.self, tt, { ...geo, budget: F.speed, stopAt: reach });
      to = s.walked ? { x: s.x, y: s.y } : null; walked = s.walked;
      const left = feetBetween({ ...F.self, x: s.x, y: s.y }, tt, F.feet, F.rule);
      movement = `Moves ${ft(walked)} toward ${target!.name}${act.kind === 'melee' ? (left <= reach ? ' and attacks' : '') : `, ${ft(left)} away`}`;
    } else movement = act.kind === 'melee' ? `Already next to ${target!.name}, no need to move` : `Stays where it is, ${ft(distance)} from ${target!.name}`;
  }
  // What the board does to the roll.
  const end = to ? { ...F.self, ...to } : F.self;
  let adv = false, dis = false;
  if (act && act.toHit !== null) {
    const far = feetBetween(end, tt, F.feet, F.rule);
    if (act.kind === 'ranged' && act.range && far > act.range[0]) { dis = true; notes.push(`${target!.name} is ${ft(far)} away: long range (disadvantage)`); }
    const enemyNext = ctx.foes.some((f) => { const u = F.at.get(f.id); return u && adjacent(end, u, F.rule); });
    if (act.kind === 'ranged' && enemyNext) { dis = true; notes.push('A foe is next to it: ranged attack at disadvantage'); }
    const pack = /pack tactics/i.test(ctx.text) ? alliesNext(F, target!, ctx.allies) : [];
    if (pack.length) { adv = true; notes.push(`Pack Tactics: ${pack.map((a) => a.name).join(', ')} next to ${target!.name} (advantage)`); }
  }
  // Leaving a foe's reach without Disengage gives that foe an opportunity attack.
  if (to && nextToMe.length) {
    const left = nextToMe.filter((f) => !adjacent(end, F.at.get(f.id)!, F.rule));
    if (left.length) notes.push(escape ? `Disengages as a bonus action first (Nimble Escape), so ${left.map((f) => f.name).join(', ')} gets no opportunity attack` : `Leaves ${left.map((f) => f.name).join(', ')}'s reach: opportunity attack`);
  }
  const edge = adv && !dis ? 'adv' : dis && !adv ? 'dis' : null;
  return { action: act, movement, walked, to, edge, notes, distance };
}

/** The board for the model: distances to each foe, what reaches now or after moving, who stands next to whom. */
function boardText(F: Field, self: Fighter, actions: Action[], foes: Fighter[], allies: Fighter[]): string {
  const attacks = actions.filter((a) => a.kind !== 'other' && !/multiattack/i.test(a.name));
  const lines = [`Battle board (${boardLabel(F.board.source)}, ${F.feet} ft ${F.board.grid?.startsWith('hex') ? 'hexes' : 'squares'}; distances are straight lines, walls are not known). ${self.name} moves ${F.speed} ft.`];
  for (const f of foes) {
    const dd = distOf(F, f);
    if (dd === null) { lines.push(`- ${f.name}: not on the board`); continue; }
    const now = attacks.filter((a) => reachOf(a, dd, F.speed) === 'now').map((a) => a.name);
    const mv = attacks.filter((a) => reachOf(a, dd, F.speed) === 'move').map((a) => a.name);
    const next = alliesNext(F, f, allies).map((a) => a.name);
    lines.push(`- ${f.name}: ${dd} ft away; ${now.length ? `in reach now: ${now.join(', ')}` : 'nothing reaches from here'}${mv.length ? `; after moving: ${mv.join(', ')}` : ''}${!now.length && !mv.length ? '; cannot be reached this turn' : ''}${next.length ? `; next to its allies ${next.join(', ')}` : ''}`);
  }
  const nextMe = foes.filter((f) => { const u = F.at.get(f.id); return u && adjacent(F.self, u, F.rule); });
  if (nextMe.length) lines.push(`Next to it now: ${nextMe.map((f) => f.name).join(', ')} (moving away provokes an opportunity attack).`);
  return lines.join('\n');
}

/** The dice for one action on one target: real rolls, and the tracker calls that would apply the result. */
export function resolve(a: Action | null, target: Fighter | null, attacks: number, rng: (n: number) => number = (n) => randomInt(1, n + 1), edge: 'adv' | 'dis' | null = null): { dice: string[]; damage: number; condition: string | null; needsSave: boolean; calls: Call[] } {
  const dice: string[] = [];
  let damage = 0;
  let hits = 0;
  let crit = false;
  let needsSave = false;
  if (!a || !target) return { dice, damage, condition: null, needsSave, calls: [] };
  if (a.toHit !== null) {
    for (let i = 0; i < attacks; i++) {
      const first = rng(20);
      const second = edge ? rng(20) : first;
      const d20 = edge === 'adv' ? Math.max(first, second) : edge === 'dis' ? Math.min(first, second) : first;
      const total = d20 + a.toHit;
      const hit = d20 === 20 || (d20 !== 1 && (target.ac === null || total >= target.ac));
      const dmg = hit && a.damage ? rollDice(a.damage, d20 === 20, rng) : 0;
      if (hit) { hits++; damage += dmg; crit ||= d20 === 20; }
      dice.push(`${attacks > 1 ? `Attack ${i + 1}: ` : ''}${edge ? `d20 ${first} and ${second} (${edge === 'adv' ? 'advantage' : 'disadvantage'}) → ` : 'd20 '}${d20} ${a.toHit >= 0 ? '+' : '−'} ${Math.abs(a.toHit)} = ${total} vs AC ${target.ac ?? '?'}: ${d20 === 20 ? 'critical hit' : d20 === 1 ? 'miss (natural 1)' : hit ? (target.ac === null ? 'hit if it beats the AC' : 'hit') : 'miss'}${hit && a.damage ? `, ${dmg} ${a.damageType}` : ''}`);
    }
  } else if (a.saveDc !== null) {
    needsSave = true;
    damage = a.damage ? rollDice(a.damage, false, rng) : 0;
    dice.push(`${target.name} makes a DC ${a.saveDc} ${a.saveAbility ? titleCase(a.saveAbility) : ''} save${damage ? `; on a fail: ${damage} ${a.damageType}` : ''}${a.condition ? `${damage ? ' and' : '; on a fail:'} ${titleCase(a.condition)}` : ''}`);
    hits = 1;
  }
  const calls: Call[] = [];
  if (damage > 0) calls.push({ tool: 'damage_combatant', args: { combatant: target.id, amount: damage, ...(crit ? { crit: true } : {}) } });
  const condition = hits && a.condition ? titleCase(a.condition) : null;
  if (condition && !condNames(target).some((n) => n.toLowerCase() === condition.toLowerCase())) calls.push({ tool: 'set_conditions', args: { combatant: target.id, conditions: [...target.effects, condition] } });
  return { dice, damage, condition, needsSave, calls };
}

const matchName = <T extends { name: string }>(list: T[], name: unknown): T | null => {
  const n = flat(name).toLowerCase().replace(/^the\s+/, '');
  if (!n) return null;
  return list.find((x) => x.name.toLowerCase() === n) ?? list.find((x) => x.name.toLowerCase().startsWith(n) || n.startsWith(x.name.toLowerCase())) ?? list.find((x) => x.name.toLowerCase().includes(n)) ?? null;
};

/** What the model writes: which action, whom, how it moves, and a line to read aloud. */
/** How many of the last transcript lines a creature turn reads (world setting creatureTurnLines; 0 reads none). */
export const turnLinesOf = (d: Deps, worldId: string): number => {
  const n = Number(featureSetting<number>(settingsOf(d.db, worldId), 'creatureTurnLines'));
  return Number.isFinite(n) ? Math.min(40, Math.max(0, Math.round(n))) : 8;
};

async function modelPick(d: Deps, worldId: string, self: Fighter, sheet: Sheet, temper: Temper, others: Fighter[], field: Field | null = null, sides?: { foes: Fighter[]; allies: Fighter[] }): Promise<{ action?: string; target?: string; movement?: string; narration?: string; usage?: unknown } | null> {
  const want = turnLinesOf(d, worldId);
  const foeList = sides?.foes ?? foesOf([self, ...others], self);
  const allyList = sides?.allies ?? others.filter((f) => !f.is_pc);
  const lines = want ? liveLines(d, worldId, true, want).lines.map((l) => `${l.speaker}: ${clip(flat(l.text), 160)}`) : [];
  const sys = [
    'You decide one creature\'s turn in a 5e tabletop fight, for the Game Master. Out of character, short.',
    `This turn the creature is ${TEMPER_TEXT[temper]}. Play it that way.`,
    'Use only the actions in its stat block (name one exactly). The target is one of its foes, never an ally. Never write dice or numbers: the dice are rolled for you.',
    ...(field ? ['A battle board says how far each foe is. Pick a target it can reach this turn (in reach now, or after moving), and say how it moves in a few words.'] : []),
    'Reply with one JSON object and nothing else: {"action": "<action name>", "target": "<combatant name, or empty>", "movement": "<a few words>", "narration": "<one sentence the GM can read aloud>"}',
  ].join('\n');
  const user = [
    `Creature: ${line(self)}`,
    sheet.text ? `Stat block:\n${clip(sheet.text, 1800)}` : 'No stat block: pick a plain attack that fits the name.',
    // Foes and allies apart: given one list, a small model sent a goblin after its own wounded friend.
    `Its foes (pick the target from these):\n${foeList.map((f) => `- ${line(f)}`).join('\n') || '- none standing'}`,
    `Its allies (never the target):\n${allyList.filter((f) => !foeList.includes(f)).map((f) => `- ${line(f)}${f.hidden ? ' (hidden from the players)' : ''}`).join('\n') || '- none'}`,
    field ? boardText(field, self, sheet.actions, foeList, allyList.filter((f) => !foeList.includes(f) && up(f))) : '',
    lines.length ? `Last lines at the table:\n${lines.join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  const r = await withPriority(GM_PRIORITY, () => chat(d, 'gm', { messages: [{ role: 'system', content: sys }, { role: 'user', content: user }], json: true, maxTokens: 220, noThink: true, temperature: 0.7 }));
  const t = r.content.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').trim();
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try { return { ...JSON.parse(t.slice(s, e + 1)), usage: r.usage }; } catch { return null; }
}

/**
 * Propose one creature's turn. `useModel` false keeps to the rules (tests, and outside a live session). Throws 404 for
 * an unknown combatant.
 */
export async function proposeTurn(d: Deps, worldId: string, combatantId: string, o: { rng?: (n: number) => number; useModel?: boolean } = {}): Promise<Proposal> {
  const list = fighters(d, worldId);
  const self = list.find((f) => f.id === combatantId);
  if (!self) throw Object.assign(new Error('No such combatant'), { status: 404 });
  const st = one<any>(d.db, 'SELECT active, round FROM combat WHERE world_id = ?', worldId);
  const sheet = statblockOf(d, worldId, self);
  const hpFrac = self.hp !== null && self.max_hp ? self.hp / self.max_hp : null;
  const abil = sheet.data?.abilities;
  const weights = temperWeights(sheet.text, { int: typeof abil?.int === 'number' ? abil.int : null, type: String(sheet.data?.type ?? ''), hpFrac });
  const { temper, roll } = rollTemper(weights, o.rng);
  // The battle board, when the fight is on a map a VTT bridge (or Table Link) keeps: real distances.
  const s = settingsOf(d.db, worldId);
  // Read through core/grid.ts: the battle board is part of the maps addon, which a world may not have.
  const read = readBoard(d, worldId, s, list);
  const board = read?.board ?? null;
  const matched = read?.matched ?? new Map<string, BoardToken>();
  // Its foes: the player characters, and on a board any token the VTT calls friendly to the party (a PC or an ally NPC
  // the GM runs without a player account).
  const friendly = (f: Fighter) => matched.get(f.id)?.side === 'friend';
  const party = (f: Fighter) => f.is_pc || friendly(f);
  // A creature the VTT marks friendly (an ally NPC the GM runs) fights the other side.
  const onParty = friendly(self);
  const foes = list.filter((f) => f.id !== self.id && up(f) && party(f) !== onParty);
  const allies = list.filter((f) => f.id !== self.id && up(f) && party(f) === onParty);
  const field = fieldFor(board, read?.rule ?? 'five', matched, self.id, speedOf(sheet.text, sheet.data), allies);
  const rules = rulesPick(temper, sheet.actions, foes, { hpFrac, text: sheet.text }, o.rng, field);
  let action = rules.action, target = rules.target, movement = rules.movement, narration = '';
  let source: Proposal['source'] = 'rules';
  let usage: unknown;
  // One small model call, only while combat runs in a live session.
  const useModel = (o.useModel ?? true) && !!st?.active && hasJob(d, 'gm') && worldInSession(d.db, worldId);
  if (useModel) {
    try {
      const m = await modelPick(d, worldId, self, sheet, temper, list.filter((f) => f.id !== self.id), field, { foes, allies });
      if (m) {
        const usable = sheet.actions.filter((x) => !/multiattack/i.test(x.name));
        let a = sheet.actions.length ? matchName(usable, m.action) : null;
        // Only a foe: a target the model made up, or one of the creature's own allies, keeps the rules' pick.
        let tg = matchName(foes, m.target);
        // On the board, a pick it cannot reach this turn is not played: another of its attacks that reaches, else the rules' pick.
        if (field && tg) {
          const far = distOf(field, tg);
          if (a && reachOf(a, far, field.speed) === 'no') a = usable.filter((x) => x.kind !== 'other').find((x) => reachOf(x, far, field.speed) !== 'no') ?? null;
          if (!a && !usable.filter((x) => x.kind !== 'other').some((x) => reachOf(x, far, field.speed) !== 'no')) { tg = null; a = null; }
        }
        if (a) action = a;
        if (tg) target = tg;
        if (!sheet.actions.length && m.action) action = { name: clip(flat(m.action), 60), text: '', kind: 'other', toHit: null, damage: null, damageType: '', saveDc: null, saveAbility: null, condition: null };
        if (m.movement) movement = clip(flat(m.movement), 100);
        if (m.narration) narration = clip(flat(m.narration), 220);
        source = 'model';
        usage = m.usage;
      }
    } catch (e) {
      if (!(e instanceof ModelUnavailable)) throw e;
      console.warn(`creature turn: ${e.message}; the rules pick it`);
    }
  }
  // The board decides how it moves and what that does to the roll; without one, the words are the plan.
  let plan: BoardPlan | null = null;
  let edge: 'adv' | 'dis' | null = null;
  let label = '';
  if (field && board) {
    const pm = planMove(field, temper, action, target, { hpFrac, text: sheet.text, foes, allies });
    label = !pm.action ? (action && pm.walked ? 'Fall back' : target ? 'Dash' : 'Hold') : '';
    action = pm.action;
    edge = pm.edge;
    movement = pm.movement || movement;
    plan = { key: boardKey(board), name: board.name, source: board.source, feet: board.feet, speed: field.speed, distance: pm.distance, moved: pm.walked, to: pm.to, token: field.self.id, notes: pm.notes };
  }
  const out = resolve(action, target, action && action.toHit !== null ? attacksPerTurn(sheet.actions) : 1, o.rng, edge);
  // Moving the token too, when the GM wants the card to (boardMoveTokens) and the VTT can take a move.
  const move: Call[] = plan?.to && board?.canMove && featureSetting<boolean>(s, 'boardMoveTokens') === true
    ? [{ tool: 'board_move_token', args: { board: plan.key, token: plan.token, x: plan.to.x, y: plan.to.y } }] : [];
  return {
    combatant: { id: self.id, name: self.name }, round: st?.round ?? 1, temper, temperRoll: roll, weights,
    action: action?.name ?? (label || (foes.length ? 'Attack' : 'Hold')), target: target ? { id: target.id, name: target.name } : null, movement, narration,
    dice: out.dice, damage: out.damage, condition: out.condition, needsSave: out.needsSave, calls: [...move, ...out.calls],
    source, model: source === 'model' ? jobConfig(d, 'gm')?.model ?? null : null, statblock: sheet.source, ...(usage ? { usage } : {}),
    ...(plan ? { board: plan } : {}),
  };
}

/** The card's one line. */
export function summaryOf(p: Proposal): string {
  const what = `${p.action}${p.target ? ` on ${p.target.name}` : ''}`;
  const res = p.needsSave ? 'if the save fails' : p.damage ? `${p.damage} damage${p.condition ? `, ${p.condition}` : ''}` : p.dice.length ? (p.condition ? p.condition : 'misses') : '';
  return `${p.combatant.name} (${p.temper}): ${what}${res ? `, ${res}` : ''}. ${p.movement}.`;
}

export const creatureTurnsSetting = (d: Deps, worldId: string): CreatureTurnsSetting => {
  const v = featureSetting<string>(settingsOf(d.db, worldId), 'creatureTurns');
  return v === 'off' || v === 'auto' ? v : 'suggest';
};

/** Cards for turns that are over go away: a proposal for the goblin's last turn is no use now. */
export function expireTurnCards(d: Deps, worldId: string, keep?: string) {
  for (const r of listLog(d, worldId, { status: 'pending', limit: 100 })) if (r.trigger === 'turn' && r.ruleKey !== keep) setLog(d, worldId, r.id, { status: 'expired', decided: true });
}

/** A card for the GM (or, with auto, the result applied and logged). */
export async function postTurn(d: Deps, worldId: string, p: Proposal, o: { auto?: boolean; key?: string } = {}): Promise<LogRow> {
  const base = { mode: 'assistant' as const, trigger: 'turn', category: 'combat', tool: 'creature_turn', args: p, calls: p.calls, summary: summaryOf(p), cue: p.narration, speaker: p.combatant.name, source: p.source, confidence: 1, visible: 'gm' as const, ruleKey: o.key ?? `turn:${p.combatant.id}:${p.round}` };
  // Auto applies only what the dice settled: an effect that waits on a save stays a card.
  if (o.auto && !p.needsSave) {
    const out = p.calls.length ? await execCalls(d, worldId, p.calls) : { ok: true, results: [], undo: null };
    const row = addLog(d, worldId, { ...base, status: out.ok ? 'done' : 'failed', result: out.ok ? out.results.join(' | ') : (out as any).error ?? '', undo: out.undo ? { calls: out.undo } : undefined });
    think(d, worldId, { source: 'active', kind: out.ok ? 'do' : 'error', logId: row.id, text: `${p.combatant.name}'s turn (${p.temper}, d100 ${p.temperRoll}): ${row.summary}` });
    return row;
  }
  const ttl = getState(d, worldId).askTtlMin;
  const row = addLog(d, worldId, { ...base, status: 'pending', expiresAt: new Date(Date.now() + ttl * 60_000).toISOString() });
  think(d, worldId, { source: 'active', kind: 'ask', logId: row.id, text: `${p.combatant.name}'s turn (${p.temper}, d100 ${p.temperRoll}): ${row.summary}` });
  return row;
}

/** Reroll a turn card: a fresh temper roll and a fresh pick, on a new card. */
export async function rerollCard(d: Deps, worldId: string, logId: string, o: { rng?: (n: number) => number } = {}): Promise<LogRow> {
  const row = getLog(d, worldId, logId);
  if (!row) throw Object.assign(new Error('Not found'), { status: 404 });
  if (row.trigger !== 'turn') throw Object.assign(new Error('Only a creature turn can be rerolled'), { status: 400 });
  if (row.status !== 'pending') throw Object.assign(new Error(`That card is already ${row.status}`), { status: 409 });
  setLog(d, worldId, logId, { status: 'dismissed', decided: true });
  const p = await proposeTurn(d, worldId, (row.args as Proposal).combatant.id, o);
  return postTurn(d, worldId, p, { key: row.ruleKey });
}

// One turn at a time per world; tests wait on it.
const busy = new WeakMap<Deps, Map<string, Promise<void>>>();
export function turnsIdle(d: Deps, worldId: string): Promise<void> { return busy.get(d)?.get(worldId) ?? Promise.resolve(); }

/** A new turn started: a creature's turn gets a proposal, by the world's setting. */
export function onCreatureTurn(d: Deps, worldId: string, t: TurnNow): Promise<void> {
  let m = busy.get(d);
  if (!m) busy.set(d, (m = new Map()));
  const next = (m.get(worldId) ?? Promise.resolve()).then(async () => {
    const key = `turn:${t.current.id}:${t.round}:${t.turn}`;
    expireTurnCards(d, worldId, key);
    if (t.current.is_pc || t.current.account_id) return;
    const mode = creatureTurnsSetting(d, worldId);
    if (mode === 'off') return;
    // Proposed by itself only while a session is in play (a fight set up between sessions is prep, and its cards would sit
    // above the GM's pages); the GM can still ask for one (GET /active/turn, the creature_turn tool).
    if (!worldInSession(d.db, worldId)) return;
    // Still this turn (a quick Next could have moved on), and not proposed already (a restart, a repeat emit).
    if (currentTurn(d.db, worldId)?.key !== t.key) return;
    if (one(d.db, "SELECT 1 FROM active_log WHERE world_id = ? AND trigger = 'turn' AND rule_key = ?", worldId, key)) return;
    const p = await proposeTurn(d, worldId, t.current.id);
    if (currentTurn(d.db, worldId)?.key !== t.key) return;
    await postTurn(d, worldId, p, { auto: mode === 'auto', key });
  }).catch((e) => console.error('creature turn: failed', e?.message ?? e));
  m.set(worldId, next);
  return next;
}
