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
  return { name: flat(name).replace(/\.$/, ''), text: clip(text, 400), kind, toHit: hit ? Number(hit[1].replace(/\s/g, '')) : null, damage: dmg ? dmg[1].replace(/\s+/g, ' ') : null, damageType: dmg ? dmg[2].toLowerCase() : '', saveDc, saveAbility, condition: cond };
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

interface Fighter { id: string; name: string; statblock_page: string | null; hp: number | null; max_hp: number | null; ac: number | null; is_pc: boolean; hidden: boolean; effects: any[]; concentration: any }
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
  .map((x) => ({ id: x.id, name: x.name, statblock_page: x.statblock_page ?? null, hp: x.hp, max_hp: x.max_hp, ac: x.ac, is_pc: !!x.is_pc, hidden: !!x.hidden, effects: parseJson<any[]>(x.effects, []), concentration: parseJson(x.concentration, null) }));
const up = (f: Fighter) => f.hp === null || f.hp > 0;
const condNames = (f: Fighter) => f.effects.map((e: any) => (typeof e === 'string' ? e : e?.name)).filter(Boolean) as string[];
const line = (f: Fighter) => `${f.name}${f.is_pc ? ' (player character)' : ''}: HP ${f.hp ?? '?'}${f.max_hp ? `/${f.max_hp}` : ''}, AC ${f.ac ?? '?'}${condNames(f).length ? `, ${condNames(f).join(', ')}` : ''}${f.concentration ? `, concentrating on ${typeof f.concentration === 'string' ? f.concentration : f.concentration.spell}` : ''}`;

/** Who this creature fights: the player characters still standing (a creature run by the GM is against the party). */
const foesOf = (all: Fighter[], self: Fighter) => all.filter((f) => f.id !== self.id && f.is_pc && up(f));

/** The rules' pick, by temper: which action, whom, and how it moves. `rng` is a test hook. */
export function rulesPick(temper: Temper, actions: Action[], foes: Fighter[], self: { hpFrac: number | null; text: string }, rng: (n: number) => number = (n) => randomInt(1, n + 1)): { action: Action | null; target: Fighter | null; movement: string } {
  const attacks = actions.filter((a) => a.kind !== 'other' && !/multiattack/i.test(a.name));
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

/** The dice for one action on one target: real rolls, and the tracker calls that would apply the result. */
export function resolve(a: Action | null, target: Fighter | null, attacks: number, rng: (n: number) => number = (n) => randomInt(1, n + 1)): { dice: string[]; damage: number; condition: string | null; needsSave: boolean; calls: Call[] } {
  const dice: string[] = [];
  let damage = 0;
  let hits = 0;
  let crit = false;
  let needsSave = false;
  if (!a || !target) return { dice, damage, condition: null, needsSave, calls: [] };
  if (a.toHit !== null) {
    for (let i = 0; i < attacks; i++) {
      const d20 = rng(20);
      const total = d20 + a.toHit;
      const hit = d20 === 20 || (d20 !== 1 && (target.ac === null || total >= target.ac));
      const dmg = hit && a.damage ? rollDice(a.damage, d20 === 20, rng) : 0;
      if (hit) { hits++; damage += dmg; crit ||= d20 === 20; }
      dice.push(`${attacks > 1 ? `Attack ${i + 1}: ` : ''}d20 ${d20} ${a.toHit >= 0 ? '+' : '−'} ${Math.abs(a.toHit)} = ${total} vs AC ${target.ac ?? '?'}: ${d20 === 20 ? 'critical hit' : d20 === 1 ? 'miss (natural 1)' : hit ? (target.ac === null ? 'hit if it beats the AC' : 'hit') : 'miss'}${hit && a.damage ? `, ${dmg} ${a.damageType}` : ''}`);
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
async function modelPick(d: Deps, worldId: string, self: Fighter, sheet: Sheet, temper: Temper, others: Fighter[]): Promise<{ action?: string; target?: string; movement?: string; narration?: string; usage?: unknown } | null> {
  const lines = liveLines(d, worldId, true, 8).lines.map((l) => `${l.speaker}: ${clip(flat(l.text), 160)}`);
  const sys = [
    'You decide one creature\'s turn in a 5e tabletop fight, for the Game Master. Out of character, short.',
    `This turn the creature is ${TEMPER_TEXT[temper]}. Play it that way.`,
    'Use only the actions in its stat block (name one exactly). The target is one of its foes, never an ally. Never write dice or numbers: the dice are rolled for you.',
    'Reply with one JSON object and nothing else: {"action": "<action name>", "target": "<combatant name, or empty>", "movement": "<a few words>", "narration": "<one sentence the GM can read aloud>"}',
  ].join('\n');
  const user = [
    `Creature: ${line(self)}`,
    sheet.text ? `Stat block:\n${clip(sheet.text, 1800)}` : 'No stat block: pick a plain attack that fits the name.',
    // Foes and allies apart: given one list, a small model sent a goblin after its own wounded friend.
    `Its foes (pick the target from these):\n${foesOf([self, ...others], self).map((f) => `- ${line(f)}`).join('\n') || '- none standing'}`,
    `Its allies (never the target):\n${others.filter((f) => !f.is_pc).map((f) => `- ${line(f)}${f.hidden ? ' (hidden from the players)' : ''}`).join('\n') || '- none'}`,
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
  const foes = foesOf(list, self);
  const rules = rulesPick(temper, sheet.actions, foes, { hpFrac, text: sheet.text }, o.rng);
  let action = rules.action, target = rules.target, movement = rules.movement, narration = '';
  let source: Proposal['source'] = 'rules';
  let usage: unknown;
  // One small model call, only while combat runs in a live session.
  const useModel = (o.useModel ?? true) && !!st?.active && hasJob(d, 'gm') && worldInSession(d.db, worldId);
  if (useModel) {
    try {
      const m = await modelPick(d, worldId, self, sheet, temper, list.filter((f) => f.id !== self.id));
      if (m) {
        const a = sheet.actions.length ? matchName(sheet.actions.filter((x) => !/multiattack/i.test(x.name)), m.action) : null;
        // Only a foe: a target the model made up, or one of the creature's own allies, keeps the rules' pick.
        const tg = matchName(foes, m.target);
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
  const out = resolve(action, target, action && action.toHit !== null ? attacksPerTurn(sheet.actions) : 1, o.rng);
  return {
    combatant: { id: self.id, name: self.name }, round: st?.round ?? 1, temper, temperRoll: roll, weights,
    action: action?.name ?? (foes.length ? 'Attack' : 'Hold'), target: target ? { id: target.id, name: target.name } : null, movement, narration,
    dice: out.dice, damage: out.damage, condition: out.condition, needsSave: out.needsSave, calls: out.calls,
    source, model: source === 'model' ? jobConfig(d, 'gm')?.model ?? null : null, statblock: sheet.source, ...(usage ? { usage } : {}),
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
