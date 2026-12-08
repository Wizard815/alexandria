// Your-turn help, part of assistant mode: when the combat tracker reaches a player character, that player's Squire
// offers 2 or 3 short options for the turn, in its name, personality and caveman voice (like the quick brief,
// quick.ts). Only that player gets them, in their Squire panel; nobody else, not the GM.
//
// The options come from the player's own sheet (attacks, spells with mana or slots, items, features, HP and
// conditions) and what is going on as players see it: the combat tracker's player view (no hidden foes, health as
// the GM shows it) and the last lines the whole table heard (never a GM aside). Nothing GM-only is read.
//
// An option may carry a roll (an attack, a check, a save, a potion). The player taps it through the one roll prompt
// every player roll uses (web ui/DiceRoll.tsx); POST /helper/turn/roll rolls it here or takes the faces they rolled
// at the table, and posts it to the table chat when a session is open, like the dice widget.
//
// The small model (the 'helper' job) writes the options only while combat runs in a live session, one call at a
// player's priority, no tools, no thinking. Otherwise, or when it has nothing usable, scripted options from the
// sheet are used: instant and free.
import type { Deps } from '../../app.ts';
import { chat, hasJob, jobConfig, withPriority, wouldBeRefused, ModelUnavailable } from '../../core/ai.ts';
import { all, one } from '../../core/db.ts';
import { combatViewFor } from '../../core/combatView.ts';
import { only } from '../../core/events.ts';
import { featureSetting, type Viewer, type WorldSettings } from '../../core/policy.ts';
import { parseJson } from '../../core/util.ts';
import { worldInSession } from '../bible/when.ts';
import { liveLines } from '../minerva/live.ts';
import { worldModules } from '../modules/store.ts';
import { character, knownRows, spellById } from '../spells/store.ts';
import { currentTurn, settingsOf, type TurnNow } from '../active/turnwatch.ts';
import { characterPart, getSquire, groundAnswer, kitPart, noBriefTalk, quickSystem, stripThinking, voiceLine, briefBudget } from './quick.ts';
import { runScript } from './scripts.ts';

/** A roll an option offers, for the shared roll prompt: `count` dice of `die`, plus `bonus` (unknown: the player types it). */
export interface TurnRoll {
  die: number;
  count: number;
  bonus?: number;
  /** A check the sheet's Skills and bonuses knows ("Athletics", "Wisdom save"): the prompt starts from its number. */
  check?: string;
  label: string;
  kind: 'attack' | 'check' | 'save' | 'damage' | 'heal';
  /** What a hit does, shown with an attack roll ("1d8 + 3 slashing"). */
  damage?: string;
}
export interface TurnOption { text: string; roll?: TurnRoll }
export interface TurnOffer { key: string; round: number; character: string; squire: string; options: TurnOption[]; scripted: boolean; model: string | null; ms: number; at: string }

const flat = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s);
const tableExists = (d: Deps, name: string) => !!one(d.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name);

export const turnHelpOn = (s: WorldSettings) => featureSetting<boolean>(s, 'squireTurnHelp') !== false && featureSetting<boolean>(s, 'quickHelper') !== false;

// ---- what the sheet says they can do ----------------------------------------------------------------------------

interface Kit {
  name: string;
  hp: number | null; maxHp: number | null; conditions: string[]; dying: boolean;
  attacks: { name: string; hit: number | null; damage: string }[];
  spells: { name: string; level: number; attack: '' | 'melee' | 'ranged'; damage: boolean; heals: boolean; bonusAction: boolean }[];
  /** Spell levels they can still cast: mana or slots left (null: the sheet does not say). */
  canCast: boolean | null;
  potion: string | null;
}

/** Only this player's own rows: their sheet (never the GM's module on it), items, spells and their tracker line. */
function kitOf(d: Deps, worldId: string, accountId: string, s: WorldSettings): Kit {
  const m = one<any>(d.db, 'SELECT a.display_name AS name, m.character_name AS ch FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.account_id = ?', worldId, accountId);
  const sheet = tableExists(d, 'sheets') ? one<any>(d.db, 'SELECT hp, max_hp, conditions, modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId) : null;
  const fighter = one<any>(d.db, 'SELECT hp, max_hp, effects, death_saves FROM combatants WHERE world_id = ? AND account_id = ? LIMIT 1', worldId, accountId);
  const hp = fighter?.hp ?? sheet?.hp ?? null;
  const maxHp = fighter?.max_hp ?? sheet?.max_hp ?? null;
  const conditions = [...new Set([...parseJson<any[]>(sheet?.conditions, []), ...parseJson<any[]>(fighter?.effects, []).map((e) => (typeof e === 'string' ? e : e?.name))].filter((x) => typeof x === 'string' && x).map(String))];
  const ds = parseJson<any>(fighter?.death_saves, null);
  const mods = (parseJson<any[]>(sheet?.modules, []) ?? []).filter((x) => x && x.type !== 'gm');
  const ch = mods.find((x) => x.type === 'character')?.data;
  const attacks: Kit['attacks'] = (Array.isArray(ch?.attacks) ? ch.attacks : []).slice(0, 6).map((a: any) => ({ name: clip(flat(a.name), 40), hit: Number.isFinite(Number(a.hit)) ? Number(a.hit) : null, damage: clip(flat(a.damage ?? ''), 40) })).filter((a: any) => a.name);
  // Weapons they carry that the rules modules know (a damage line), when the sheet has no attacks of its own.
  if (!attacks.length) {
    let terms: any[] = [];
    try { terms = worldModules(d.db, worldId).terms as any[]; } catch { /* no modules */ }
    const items = all<any>(d.db, "SELECT name FROM items WHERE world_id = ? AND owner = ? AND status = 'approved' LIMIT 40", worldId, accountId);
    for (const it of items) {
      const t = terms.find((x) => x.kind === 'item' && String(x.term).toLowerCase() === String(it.name).toLowerCase() && /\*\*Damage:\*\*/.test(String(x.text ?? '')));
      if (t && attacks.length < 3) attacks.push({ name: String(it.name), hit: null, damage: flat(/\*\*Damage:\*\*\s*([^\n]+)/.exec(String(t.text))?.[1] ?? '').replace(/[*_]/g, '') });
    }
  }
  const spells: Kit['spells'] = [];
  try {
    for (const k of knownRows(d.db, worldId, accountId).slice(0, 30)) {
      const sp = spellById(d.db, worldId, k.spellId);
      if (!sp) continue;
      spells.push({ name: sp.name, level: sp.level, attack: sp.attack, damage: sp.damageTypes.length > 0, heals: /\bregains?\b.*\bhit points\b/i.test(sp.text), bonusAction: /bonus action/i.test(sp.castingTime) });
    }
  } catch { /* no spells feature */ }
  let canCast: boolean | null = null;
  try {
    const c = character(d.db, worldId, accountId);
    if (c.manaMax !== null) canCast = (c.mana ?? 0) > 0;
  } catch { /* no spells feature */ }
  if (canCast === null) {
    const slots = runScript(d, 'slots', worldId, accountId, s, '') ?? '';
    if (/\bL[1-9] [1-9]/.test(slots) || /slots left:\*\*[^.]*\b[1-9]\//i.test(slots)) canCast = true;
    else if (/\bL[1-9] 0\//.test(slots)) canCast = false;
  }
  const potion = all<any>(d.db, "SELECT name FROM items WHERE world_id = ? AND owner = ? AND status = 'approved' AND name LIKE '%potion of%heal%' AND qty > 0 LIMIT 1", worldId, accountId)[0]?.name ?? null;
  return { name: m?.ch || m?.name || 'You', hp, maxHp, conditions, dying: hp !== null && hp <= 0 && !ds?.stable && !ds?.dead, attacks, spells, canCast, potion };
}

/** Foes the player can see, still standing: the tracker's player view. */
function visibleFoes(d: Deps, worldId: string, accountId: string, s: WorldSettings): { name: string; health: string | null }[] {
  let c: any;
  try { c = combatViewFor(d.db, worldId, { accountId, role: 'player' } as Viewer, s); } catch { return []; }
  return (Array.isArray(c?.combatants) ? c.combatants : []).filter((x: any) => !x.is_pc && !x.down).map((x: any) => ({ name: String(x.name), health: x.health ?? null }));
}

const attackRoll = (a: Kit['attacks'][number]): TurnRoll => ({ die: 20, count: 1, ...(a.hit !== null ? { bonus: a.hit } : {}), label: `${a.name} attack`, kind: 'attack', ...(a.damage ? { damage: a.damage } : {}) });
const potionRoll = (name: string): TurnRoll => ({ die: 4, count: 2, bonus: 2, label: name, kind: 'heal' });
const deathSave: TurnRoll = { die: 20, count: 1, bonus: 0, label: 'death save', kind: 'save' };

/** Options with no model: the best few things on their own sheet, in the Squire's short voice. */
export function scriptedOptions(k: Kit, foes: { name: string; health: string | null }[]): TurnOption[] {
  if (k.dying) return [
    { text: 'You are down. Roll a death save: 10 or more is a success, a 20 brings you back.', roll: deathSave },
    { text: 'Nothing else this turn. Hope an ally heals you.' },
  ];
  const out: TurnOption[] = [];
  const cond = k.conditions.map((c) => c.toLowerCase());
  const target = foes[0]?.name;
  const pre = cond.includes('prone') ? 'Stand up first (half your speed). ' : '';
  if (cond.includes('grappled') || cond.includes('restrained')) out.push({ text: `Break free: Athletics or Acrobatics check against the grapple.`, roll: { die: 20, count: 1, check: 'Athletics', label: 'Athletics', kind: 'check' } });
  const hurt = k.hp !== null && k.maxHp ? k.hp / k.maxHp <= 0.5 : false;
  if (hurt && k.potion) out.push({ text: `Low on HP. Drink your ${k.potion}: 2d4 + 2 back.`, roll: potionRoll(k.potion) });
  const heal = hurt && k.canCast !== false ? k.spells.find((sp) => sp.heals) : undefined;
  if (heal && out.length < 2) out.push({ text: `Low on HP. Cast ${heal.name} on yourself${heal.bonusAction ? ' (bonus action)' : ''}.` });
  const a = k.attacks[0];
  if (a) out.push({ text: `${pre}Attack ${target ?? 'the nearest foe'} with your ${a.name}${a.damage ? ` (${a.damage})` : ''}.`, roll: attackRoll(a) });
  const cantrip = k.spells.find((sp) => sp.level === 0 && sp.damage);
  const big = k.canCast ? k.spells.find((sp) => sp.level > 0 && sp.damage) : undefined;
  const sp = big ?? cantrip;
  if (sp && out.length < 3) out.push({ text: `${a ? '' : pre}Cast ${sp.name}${target ? ` at ${target}` : ''}${sp.level ? ` (uses a level ${sp.level} slot or mana)` : ' (cantrip, free)'}.`, ...(sp.attack ? { roll: { die: 20, count: 1, label: `${sp.name} spell attack`, kind: 'attack' as const } } : {}) });
  if (out.length < 2) out.push({ text: `${!a && !sp ? pre : ''}Attack ${target ?? 'the nearest foe'} with what you hold, or Dodge if they gang up on you.` });
  if (out.length < 3) out.push(cond.includes('frightened') ? { text: 'Frightened: move away from what scares you, or Dodge.' } : hurt ? { text: 'Disengage and fall back behind an ally.' } : { text: 'Help an ally: they get advantage on their next attack.' });
  return out.slice(0, 3);
}

/** A roll for an option the model wrote: an attack, spell, potion or check it names from the sheet. */
function rollFor(text: string, k: Kit): TurnRoll | undefined {
  const t = text.toLowerCase();
  if (/death sav/.test(t)) return deathSave;
  const a = k.attacks.find((x) => t.includes(x.name.toLowerCase()));
  if (a) return attackRoll(a);
  const sp = k.spells.find((x) => t.includes(x.name.toLowerCase()));
  if (sp?.attack) return { die: 20, count: 1, label: `${sp.name} spell attack`, kind: 'attack' };
  if (k.potion && t.includes('potion')) return potionRoll(k.potion);
  if (/\bhide\b/.test(t)) return { die: 20, count: 1, check: 'Stealth', label: 'Stealth', kind: 'check' };
  if (/break free|escape|grapple/.test(t)) return { die: 20, count: 1, check: 'Athletics', label: 'Athletics', kind: 'check' };
  return undefined;
}

/** The brief for the small model: their sheet, the fight as they see it, the last lines the table heard. */
function turnBrief(d: Deps, worldId: string, accountId: string, s: WorldSettings, foes: { name: string; health: string | null }[]): string {
  let c: any = null;
  try { c = combatViewFor(d.db, worldId, { accountId, role: 'player' } as Viewer, s); } catch { /* none */ }
  const order = (Array.isArray(c?.combatants) ? c.combatants : []).slice(0, 12).map((x: any) => `${x.name}${x.mine ? ' (this character)' : x.is_pc ? ' (ally)' : ''}${x.health ? `, ${x.health}` : ''}${(x.effects ?? []).length ? `, ${x.effects.map((e: any) => e.name).join('/')}` : ''}${x.down ? `, ${x.down}` : ''}`);
  const live = liveLines(d, worldId, false, 6);
  const parts: [string, string][] = [
    ['Character', characterPart(d, worldId, accountId)],
    ['What they can do', kitPart(d, worldId, accountId)],
    ['Slots and uses left', runScript(d, 'slots', worldId, accountId, s, '') ?? ''],
    ['The fight', `Round ${c?.round ?? '?'}. It is this character's turn.${order.length ? `\nInitiative order: ${order.join('; ')}.` : ''}${foes.length ? '' : '\nNo foe they can see is standing.'}`],
    ['Just said at the table', live.session?.active ? live.lines.map((l) => `${l.speaker}: ${clip(flat(l.text), 160)}`).join('\n') : ''],
  ];
  const budget = briefBudget(d);
  let used = 0;
  const out: string[] = [];
  for (const [label, text] of parts) {
    const t = text.trim();
    if (!t || wouldBeRefused(d, t) || budget - used < 200) continue;
    const x = clip(t, budget - used);
    out.push(`## ${label}\n${x}`);
    used += x.length + label.length + 4;
  }
  return out.join('\n\n');
}

const TASK = 'It is this character\'s turn now. Give exactly 3 options for this turn, one line each, starting with "- ", at most 18 words each. '
  + 'Use only what is under What they can do (name the attack, spell or item exactly as written), the actions anyone has (Attack, Dash, Disengage, Dodge, Help, Hide, Use an Object, moving) and their HP and conditions. '
  + 'Name a target only from the fight. Say when one uses the bonus action, a slot or mana. No intro, no closing line, no pick.';

/** Turn the model's lines into options; null when fewer than 2 are usable. */
export function parseOptions(text: string, known: string, k: Kit): TurnOption[] | null {
  const g = groundAnswer(noBriefTalk(stripThinking(text)), known);
  const lines = g.text.split('\n').map((l) => l.trim()).filter((l) => /^([-*•]|\d+[.)])\s+/.test(l)).map((l) => l.replace(/^([-*•]|\d+[.)])\s+/, '').replace(/\*\*/g, '').trim()).filter((l) => l.length >= 6 && !/HANDOFF/i.test(l));
  if (lines.length < 2) return null;
  return lines.slice(0, 3).map((l) => { const text = clip(l, 160); const roll = rollFor(text, k); return roll ? { text, roll } : { text }; });
}

// One offer per player at a time, held in memory: the latest one for this turn (gone on a restart, made again on ask).
const offers = new WeakMap<Deps, Map<string, TurnOffer>>();
const store = (d: Deps) => { let m = offers.get(d); if (!m) offers.set(d, (m = new Map())); return m; };
const inFlight = new Set<string>();

/** The offer for this player's current turn, or null (not their turn, or none made yet). */
export function offerFor(d: Deps, worldId: string, accountId: string): TurnOffer | null {
  const t = currentTurn(d.db, worldId);
  const o = store(d).get(`${worldId}|${accountId}`);
  return t && t.current.account_id === accountId && o?.key === t.key ? o : null;
}

/** Build the options for this player's turn now (model in a live session, else scripted) and keep them. */
export async function buildOffer(d: Deps, worldId: string, accountId: string, t: TurnNow, o: { useModel?: boolean } = {}): Promise<TurnOffer> {
  const t0 = Date.now();
  const s = settingsOf(d.db, worldId);
  const world = one<any>(d.db, 'SELECT name FROM worlds WHERE id = ?', worldId);
  const squire = getSquire(d.db, worldId, accountId);
  const k = kitOf(d, worldId, accountId, s);
  const foes = visibleFoes(d, worldId, accountId, s);
  let options: TurnOption[] | null = null;
  let model: string | null = null;
  const key = `${worldId}|${accountId}`;
  const useModel = (o.useModel ?? true) && !k.dying && hasJob(d, 'helper') && worldInSession(d.db, worldId) && !inFlight.has(key);
  if (useModel) {
    inFlight.add(key);
    try {
      const brief = turnBrief(d, worldId, accountId, s, foes);
      const r = await withPriority(1, () => chat(d, 'helper', {
        maxTokens: 220, reasoningOff: true, noThink: true,
        messages: [
          { role: 'system', content: quickSystem(world?.name ?? '', squire) },
          { role: 'user', content: `<brief>\n${brief || '(nothing yet)'}\n</brief>\n\nTask: ${TASK}\n${voiceLine(squire)}` },
        ],
      }));
      options = parseOptions(r.content, `${brief}\n${world?.name ?? ''}`, k);
      if (options) model = jobConfig(d, 'helper')?.model ?? null;
    } catch (e) {
      if (!(e instanceof ModelUnavailable)) throw e;
      console.warn(`squire turn help: ${e.message}; scripted options instead`);
    } finally { inFlight.delete(key); }
  }
  const offer: TurnOffer = { key: t.key, round: t.round, character: k.name, squire: squire.name, options: options ?? scriptedOptions(k, foes), scripted: !options, model, ms: Date.now() - t0, at: new Date().toISOString() };
  store(d).set(key, offer);
  return offer;
}

// One turn at a time per world; tests wait on it.
const busy = new WeakMap<Deps, Map<string, Promise<void>>>();
export function squireTurnsIdle(d: Deps, worldId: string): Promise<void> { return busy.get(d)?.get(worldId) ?? Promise.resolve(); }

/** A new turn started: a player character's turn gets its Squire's options, sent to that player only. */
export function onPlayerTurn(d: Deps, worldId: string, t: TurnNow): Promise<void> {
  let m = busy.get(d);
  if (!m) busy.set(d, (m = new Map()));
  const next = (m.get(worldId) ?? Promise.resolve()).then(async () => {
    const aid: string | null = t.current.account_id ?? null;
    if (!aid || !t.current.is_pc) return;
    if (!turnHelpOn(settingsOf(d.db, worldId))) return;
    // Offered by itself only while a session is in play (a fight set up between sessions is prep); the player can still ask (POST /helper/turn).
    if (!worldInSession(d.db, worldId)) return;
    if (currentTurn(d.db, worldId)?.key !== t.key) return;
    const offer = await buildOffer(d, worldId, aid, t);
    if (currentTurn(d.db, worldId)?.key !== t.key) return;
    d.hub.emit(worldId, 'squire-turn', offer, only(aid));
  }).catch((e) => console.error('squire turn help: failed', e?.message ?? e));
  m.set(worldId, next);
  return next;
}
