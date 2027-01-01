// Squire, the players' quick helper: a small second model (4B or less, or a ternary
// 9B such as Bonsai, all under about 6 GB) on its own llama.cpp server, next
// to the main chat model. It runs the 'helper' job (core/ai.ts; unset, the
// Players model, then Chat).
//
// It keeps no conversation. Every call starts fresh from a short brief built
// here from what this player may see: their sheet (HP, conditions, goals the
// GM set), their items, the combat tracker as they see it, tonight's party
// summary and the last lines the table heard, their own goals and journal, a
// few rules passages and a few library chunks shared with the party. So the
// prompt stays small (a 4K to 8K context is plenty) and the server's slots
// are recycled call after call.
//
// Each player may name their Squire and give it a personality trait
// (squire_prefs). The trait changes how it sounds, never what it says; a trait
// that is blank, too long, or tries to change the rules is not used, and the
// Squire answers in its plain voice (squireTrait).
//
// It does narrow jobs: a rules lookup, options for this turn, a summary of the
// sheet and notes, and what to do next. Anything bigger (world lore that is
// not in the brief, writing, a change to anything, a long question) is handed
// off: to the broker for in-world knowledge, or to the Squire's full chat (the
// player harness on the main model, with tools) for everything else.
import { alwaysNote } from '../mods/homebrew.ts';
import { assistantNotes } from '../../core/notes.ts';
import { enabledModFiles } from '../mods/store.ts';
import { RECALL_Q, findMoments, momentsText, recallRules, unpublishedNight, unpublishedText } from './recall.ts';
import { notesPart } from './notebook.ts';
import { preloadPart } from '../sessioncache/store.ts';
import { bonusSheet, bonusText } from '../sheet/bonuses.ts';
import type { Deps } from '../../app.ts';
import { chat, hasJob, jobConfig, ownJobConfig, wouldBeRefused, ModelUnavailable, PromptBlocked } from '../../core/ai.ts';
import { all, one, run, type DB } from '../../core/db.ts';
import { combatViewFor } from '../../core/combatView.ts';
import type { Viewer, WorldSettings } from '../../core/policy.ts';
import { parseJson } from '../../core/util.ts';
import { latestSummary } from '../audio/summary.ts';
import { liveLines } from '../minerva/live.ts';
import { brokerContext } from '../minerva/player.ts';
import { searchRules } from '../modules/search.ts';
import { playerCard } from '../modules/hide.ts';
import { hybridPages } from '../search/embeddings.ts';
import { worldModules } from '../modules/store.ts';
import { entry as compendiumEntry, ownNamesIn } from '../compendium/store.ts';
import { character, knownRows, spellById } from '../spells/store.ts';
import { ABILITIES } from '../spells/format.ts';
import { playerView } from '../minerva/player.ts';
import { SCRIPT_QUESTION, SCRIPT_TASKS, ddbMissing, isScriptTask, matchScript, runScript, type ScriptTask } from './scripts.ts';

export const QUICK_TASKS = ['ask', 'rules', 'turn', 'sheet', 'suggest', 'recap'] as const;
export type QuickTask = (typeof QUICK_TASKS)[number];
/** Every task a player may ask for: the model's, and the lookups that run as scripts (scripts.ts). */
export const ALL_TASKS = [...QUICK_TASKS, ...SCRIPT_TASKS] as const;
export type AnyTask = QuickTask | ScriptTask;
export type HandoffTo = 'broker' | 'helper';

export interface BriefSection { label: string; text: string }
export interface Brief { sections: BriefSection[]; text: string; chars: number; lore: { id: string; title: string }[]; recall?: { id: string; title: string }[] }

export interface QuickAnswer {
  task: AnyTask;
  answer: string;
  /** Answered by a script from the sheet, with no model (scripts.ts). */
  scripted: boolean;
  /** A script's follow-up the card offers: import the D&D Beyond spells the codex does not have (a world with mana). */
  offer?: { importSpells: number };
  handoff: { to: HandoffTo; reason: string; question: string } | null;
  model: string | null;
  ms: number;
  brief: { chars: number; sections: string[] };
  /** The moments of the transcript it recalled from (the card offers their exact words for a History roll). */
  recall?: { id: string; title: string }[];
}

/** What each task asks the small model to do. */
const TASKS: Record<QuickTask, string> = {
  ask: 'Answer the player\'s question in at most 80 words.',
  rules: 'Answer the rules question: name the rule, give the short version, then say in one line what it means for this character right now. Use the Rules passages; if none covers it, say so.',
  turn: 'List 3 to 5 options for this character\'s turn right now, one line each, using their health, conditions and the combat as shown. Use the actions anyone has (Attack, Dash, Disengage, Dodge, Help, Hide, Ready, Use an Object, moving) and what is under What they can do: their weapons (with the damage), class features and spells (say when one uses the bonus action, the reaction or mana). Nothing that is not listed there. If no weapons, features or spells are listed (or there is no combat), still give options from the actions anyone has and the items they carry, and add one line that their weapons, features and spells are not on their sheet yet. Do not hand this task off. Then say in one line which you would pick and why.',
  sheet: 'Sum up this character in 4 to 6 short bullets: health and conditions, what they carry that matters, their goals, and what is going on for them right now.',
  recap: 'Sum up for this player, in 4 to 8 short bullets: what happened in the past sessions (newest first), then the open quests and goals and where each one stands. Use only the brief. Where the brief says nothing, say it is not known yet; never fill a gap.',
  suggest: 'Suggest 3 things this character could do next, one line each, grounded in what just happened and their goals. Only use people, places and things named in the brief. Do not decide for them.',
};

/** The question a task stands for when the player typed none. */
const DEFAULT_Q: Record<QuickTask, string> = {
  ask: '', rules: '', turn: 'What can I do on my turn?', sheet: 'Sum up my character.', suggest: 'What should I do next?', recap: 'What has happened so far, and what are we after?',
};

// Questions that need more than a small model with a short brief.
const IN_WORLD = /\b(who\b(?:\s+\w+)?\s+(is|was|are|were|rules|runs|leads|controls|owns|killed|sent|hired)|what happened (to|at|in)|history of|tell me (about|more)|where (is|are|was|were|can i find)|why (did|does|is|are|was|were)|rumou?rs?|legends? of|secrets?|secretly)\b/i;
// ... unless it is about the fight or the rules ("who is next in initiative?").
const TABLE_TALK = /\b(initiative|my turn|next turn|round|combat|fight|hp|hit points|spell|action|attack|advantage|disadvantage|condition)\b/i;
const WRITING = /\b(write|draft|compose|rewrite|journal entry|backstory|poem|song|letter|speech)\b/i;
const CHANGES = /\b(add|remove|delete|give|send|buy|sell|update|change|set|record|save|log)\b.{0,30}\b(my|the|to|from|item|items|inventory|journal|goal|hp|coin|gold)\b/i;
const MAX_QUESTION = 400;
const REASONS = {
  broker: 'That is in-world knowledge; ask The Broker.',
  helper: 'Your Squire\'s full chat can take this one.',
  unknown: 'Your character does not know that yet. The Broker might find out.',
} as const;
/** An answer that says the player does not know (yet). */
export const DOES_NOT_KNOW = /\b(not known( yet)?|unknown|(do|does|did)(n['’]t| not) (know|say|mention|tell)|not sure|no (information|record|mention)|(is|are)(n['’]t| not) (stated|mentioned|known|clear)|nothing (about|on) (that|this|it))\b/i;

/** Where a question goes before any model is asked, or null for the quick helper. */
/** Small models still say "(not listed in the brief)": drop those asides and call the brief the player's notes. */
export const noBriefTalk = (t: string) => t
  .replace(/\s*\([^()]*\bbrief\b[^()]*\)/gi, '')
  .replace(/\b(?:the|your|this) brief (say|mention|list|show)s\b/gi, (_m, v: string) => `your notes ${v}`)
  .replace(/\b(?:the|your|this) brief\b/gi, 'your notes')
  .replace(/(^|[.!?]\s+)your notes/g, '$1Your notes');

export function routeFirst(task: QuickTask, question: string, brief: Brief): { to: HandoffTo; reason: string } | null {
  const q = question.trim();
  if (q.length > MAX_QUESTION) return { to: 'helper', reason: 'That is a long question; the full chat can take it.' };
  if (task === 'ask' || task === 'rules') {
    if (WRITING.test(q)) return { to: 'helper', reason: 'Writing is a job for the full chat.' };
    if (CHANGES.test(q)) return { to: 'helper', reason: 'Quick answers cannot change anything; the full chat can propose it.' };
    // Who, why, history, rumours: the broker's trade, with its own secret checks. A small model asked this
    // with a page or two in front of it fills the gaps with names of its own (seen with 3-4B models).
    if (IN_WORLD.test(q) && !TABLE_TALK.test(q)) return { to: 'broker', reason: REASONS.broker };
  }
  return null;
}

const HANDOFF = /HANDOFF\s+(broker|helper)\b\s*[:\-–]?\s*(.*)$/im;
/**
 * The model's own handoff, if it wrote one: anywhere in the reply (a small model often answers first and hands off
 * after). `answer` is what came before it, which is still worth showing when it says something.
 */
export function parseHandoff(text: string): { to: HandoffTo; reason: string; answer: string } | null {
  const m = HANDOFF.exec(text);
  if (!m) return null;
  const to = m[1].toLowerCase() as HandoffTo;
  const answer = text.slice(0, m.index).trim();
  // The reason shown is ours: a small model's own "why" can carry names it made up.
  return { to, reason: REASONS[to], answer: answer.length >= 20 ? answer : '' };
}

const NAME = /\b[A-Z][a-z'’]+(?:[ -](?:of |de )?[A-Z][a-z'’]+)+\b/g;
// Game words a rules answer capitalises ("Opportunity Attack", "Dexterity Saving Throw"): never a made-up name.
const GAME_WORDS = new Set(('opportunity attack action actions bonus reaction saving save throw throws advantage disadvantage strength dexterity constitution '
  + 'intelligence wisdom charisma stealth perception athletics acrobatics insight investigation sleight hand armor armour class hit points dice '
  + 'short long rest sneak cunning inspiration initiative round turn help hide dash disengage dodge ready search use object magic cover heavily '
  + 'lightly obscured difficult terrain concentration death dungeon master gm game player character potion healing srd d&d').split(' '));
/** Names of two or more capitalised words in the answer that the brief and the question never mention. */
export function unknownNames(answer: string, known: string): string[] {
  const k = known.toLowerCase().replace(/\s+/g, ' ');
  const kWords = new Set(k.match(/[a-z'’]+/g) ?? []);
  const text = answer.replace(/[*_`#]/g, '');
  const out = new Set<string>();
  for (const m of text.matchAll(NAME)) {
    const words = m[0].split(/[ -]/).filter((w) => !/^(of|de)$/.test(w));
    if (k.includes(m[0].toLowerCase())) continue;
    // The first word of a sentence or a bullet is capitalised anyway ("Attack Smuggler ..."): it does not count.
    const before = text.slice(0, m.index).replace(/[ \t]+$/, '');
    const judged = !before || /[.!?:\n•\-*]$/.test(before) ? words.slice(1) : words;
    if (judged.some((w) => !kWords.has(w.toLowerCase()) && !GAME_WORDS.has(w.toLowerCase()))) out.add(m[0]);
  }
  return [...out];
}

/**
 * Leave out the lines that name people, places or things the brief does not have: a small model invents them
 * (a "Silas Blackwood" behind the council). What is left is shown; nothing left hands the question to the broker.
 */
export function groundAnswer(answer: string, known: string): { text: string; dropped: string[] } {
  const dropped = unknownNames(answer, known);
  if (!dropped.length) return { text: answer, dropped };
  const keep = answer.split('\n').filter((l) => !dropped.some((n) => l.replace(/[*_`#]/g, '').includes(n)));
  return { text: keep.join('\n').trim(), dropped };
}

/** Models that think out loud wrap it in <think>; the player gets the answer only. */
export const stripThinking = (s: string) => s.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').trim();

const flat = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s);
const tableExists = (d: Deps, name: string) => !!one(d.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name);

/**
 * How many characters of brief fit: from the helper job's `contextTokens` option (default 4096), less room for the
 * instructions and the answer, at about 3.5 characters a token. At least 2,000, at most 16,000.
 */
export function briefBudget(d: Deps): number {
  const n = Number(jobConfig(d, 'helper')?.options?.contextTokens);
  const tokens = Number.isFinite(n) && n >= 1024 ? n : 4096;
  return Math.max(2000, Math.min(16_000, Math.round((tokens - 1200) * 3.5)));
}

/** The character: name, the sheet's health and conditions, goals the GM set for them. */
/** One player's own sheet in a few lines: HP, conditions, stats, the GM's goals. Only for that player's own helper. */
export function characterPart(d: Deps, worldId: string, accountId: string): string {
  const m = one<any>(d.db, 'SELECT a.display_name AS name, m.character_name AS ch FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.account_id = ?', worldId, accountId);
  const L: string[] = [];
  if (m) L.push(`Player: ${m.name}${m.ch ? `, playing ${m.ch}` : ''}.`);
  // The player sheet (features/sheet) keeps HP and conditions; worlds without it simply have none here.
  if (tableExists(d, 'sheets')) {
    const s = one<any>(d.db, 'SELECT hp, max_hp, temp_hp, conditions, modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId);
    if (s) {
      const conds = parseJson<string[]>(s.conditions, []).filter((x) => typeof x === 'string');
      if (s.hp !== null || s.max_hp !== null) L.push(`HP: ${s.hp ?? '?'}${s.max_hp !== null ? ` of ${s.max_hp}` : ''}${s.temp_hp ? ` (+${s.temp_hp} temporary)` : ''}.`);
      L.push(`Conditions: ${conds.length ? conds.join(', ') : 'none'}.`);
      // The Stats module on their own sheet (typed by the player or imported from D&D Beyond): AC, initiative, passives…
      const stats = parseJson<any[]>(s.modules, []).find((m) => m?.type === 'stats')?.data?.entries;
      const rows = (Array.isArray(stats) ? stats : []).filter((e) => e && String(e.value ?? '').trim()).slice(0, 20).map((e) => `${clip(flat(String(e.label)), 40)} ${clip(flat(String(e.value)), 40)}`);
      if (rows.length) L.push(`Stats: ${rows.join('; ')}.`);
    }
    // Skills and bonuses (features/sheet/bonuses.ts): what to add to each roll and why, the same numbers the roll prompts use.
    try { if (s || tableExists(d, 'spells_chars')) L.push(`Roll bonuses:\n${bonusText(bonusSheet(d.db, worldId, accountId), 8)}`); } catch { /* no bonuses table yet */ }
  }
  // No sheet (or nothing on it): their own line in the combat tracker, which a player may always see.
  if (!L.some((x) => x.startsWith('HP:'))) {
    const f = one<any>(d.db, 'SELECT hp, max_hp, temp_hp, effects FROM combatants WHERE world_id = ? AND account_id = ? LIMIT 1', worldId, accountId);
    if (f && (f.hp !== null || f.max_hp !== null)) {
      L.push(`HP: ${f.hp ?? '?'}${f.max_hp !== null ? ` of ${f.max_hp}` : ''}${f.temp_hp ? ` (+${f.temp_hp} temporary)` : ''} (combat tracker).`);
      const fx = parseJson<any[]>(f.effects, []).map((e) => e?.name).filter(Boolean);
      if (!L.some((x) => x.startsWith('Conditions:'))) L.push(`Conditions: ${fx.length ? fx.join(', ') : 'none'}.`);
    }
  }
  if (tableExists(d, 'sheet_gm_notes')) {
    const goals = all<any>(d.db, "SELECT text, done FROM sheet_gm_notes WHERE world_id = ? AND account_id = ? AND kind = 'goal' ORDER BY done, created_at LIMIT 6", worldId, accountId);
    if (goals.length) L.push(`Goals from the GM: ${goals.map((g) => `${clip(flat(g.text), 120)}${g.done ? ' (done)' : ''}`).join('; ')}.`);
  }
  return L.join('\n');
}

function itemsPart(d: Deps, worldId: string, accountId: string): string {
  const rows = all<any>(d.db, "SELECT name, qty, note FROM items WHERE world_id = ? AND owner = ? AND status = 'approved' ORDER BY name COLLATE NOCASE LIMIT 20", worldId, accountId);
  if (!rows.length) return 'Items: none of their own.';
  return `Items: ${rows.map((i) => `${i.qty && i.qty !== 1 ? `${i.qty} x ` : ''}${i.name}${i.note ? ` (${clip(flat(i.note), 60)})` : ''}`).join('; ')}.`;
}

function combatPart(d: Deps, worldId: string, v: Viewer, s: WorldSettings): string {
  let c: any;
  try { c = combatViewFor(d.db, worldId, v, s); } catch { return ''; }
  if (!c?.active) return '';
  const L = [`Combat is on, round ${c.round}. ${c.myTurn ? 'It is this character\'s turn.' : 'It is not this character\'s turn.'}`];
  if (Array.isArray(c.combatants) && c.combatants.length) {
    const order = c.combatants.slice(0, 10).map((x: any) => {
      const fx = (x.effects ?? []).map((e: any) => e.name).filter(Boolean);
      return `${x.name}${x.mine ? ' (this character)' : x.is_pc ? ' (ally)' : ''}${x.health ? `, ${x.health}` : ''}${fx.length ? `, ${fx.join('/')}` : ''}${x.id === c.currentId ? ' <- acting now' : ''}`;
    });
    L.push(`Initiative order: ${order.join('; ')}.`);
  }
  return L.join('\n');
}

function recentPart(d: Deps, worldId: string): string {
  const L: string[] = [];
  const sum = latestSummary(d, worldId, 'party');
  if (sum) L.push(`Tonight so far ("${sum.name}"): ${clip(flat(sum.text), 900)}`);
  else {
    const last = one<any>(d.db, 'SELECT number, title, summary FROM sessionlog_entries WHERE world_id = ? AND unpublished_at IS NULL ORDER BY number DESC LIMIT 1', worldId);
    if (last?.summary) L.push(`Last session (#${last.number}${last.title ? ` ${last.title}` : ''}): ${clip(flat(last.summary), 700)}`);
  }
  const live = liveLines(d, worldId, false, 6);
  if (live.session?.active && live.lines.length) L.push(`Just said at the table:\n${live.lines.map((l) => `${l.speaker}: ${clip(flat(l.text), 160)}`).join('\n')}`);
  return L.join('\n');
}

function rulesPart(d: Deps, worldId: string, q: string, s: WorldSettings): string {
  if (!q.trim()) return '';
  let hits;
  try { hits = searchRules(d.db, worldId, q, 2); } catch { return ''; }
  if (!hits.length) return '';
  return hits.map((h) => `[${h.citation || h.term}] ${clip(flat(playerCard({ kind: h.kind, text: h.passage }, s).text), 700)}`).join('\n');
}

function homebrewPart(d: Deps, worldId: string, accountId: string, s: WorldSettings, q: string): string {
  if (!q.trim()) return '';
  try {
    const v = { gm: false, accountId, settings: s };
    const seen = new Set<string>();
    const out: string[] = [];
    for (const m of ownNamesIn(d.db, worldId, v, q)) {
      if (seen.has(m.id) || out.length >= 2) continue;
      seen.add(m.id);
      const e = compendiumEntry(d.db, worldId, m.id, v);
      if (e) out.push(`[${e.name}, ${e.sourceName}] ${clip(flat(e.text), 600)}`);
    }
    return out.join('\n');
  } catch { return ''; }
}

async function lorePart(d: Deps, worldId: string, q: string, v: Viewer): Promise<{ text: string; hits: { id: string; title: string }[] }> {
  if (!q.trim()) return { text: '', hits: [] };
  let hits;
  try { hits = await hybridPages(d, worldId, q, 'party', 3, v); } catch { return { text: '', hits: [] }; }
  const keep = hits.filter((h) => h.snippet && !wouldBeRefused(d, h.snippet)).slice(0, 3);
  return { text: keep.map((h) => `[${h.title}] ${clip(flat(h.snippet), 300)}`).join('\n'), hits: keep.map((h) => ({ id: h.id, title: h.title })) };
}

const mod = (n: number) => { const m = Math.floor((n - 10) / 2); return m >= 0 ? `+${m}` : String(m); };
const plain = (s: string) => s.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
const singular = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim().replace(/(e?s)$/, '');

/**
 * What the character can do in a fight: class, level and ability scores (the spell sheet, or the player's profile),
 * weapons they carry with the module's damage line, their class features up to their level, the spells they know,
 * and any sheet note the player titled abilities, features, attacks or spells. Only their own sheet, never another's.
 */
export function kitPart(d: Deps, worldId: string, accountId: string): string {
  const L: string[] = [];
  let ch: ReturnType<typeof character> | null = null;
  try { ch = character(d.db, worldId, accountId); } catch { /* no spells feature */ }
  if (ch) {
    const head = [ch.class, ch.level ? `level ${ch.level}` : ''].filter(Boolean).join(', ');
    if (head) L.push(`Class: ${head}.`);
    const ab = ABILITIES.filter((k) => typeof ch!.abilities[k] === 'number').map((k) => `${k.toUpperCase()} ${ch!.abilities[k]} (${mod(ch!.abilities[k]!)})`);
    if (ab.length) L.push(`Ability scores: ${ab.join(', ')}.`);
    if (ch.manaMax !== null) L.push(`Mana: ${ch.mana ?? '?'} of ${ch.manaMax}.`);
  }
  let terms: any[] = [];
  try { terms = worldModules(d.db, worldId).terms as any[]; } catch { /* no modules */ }
  // Weapons: an item they carry whose name is a module item with a damage line.
  const items = all<any>(d.db, "SELECT name FROM items WHERE world_id = ? AND owner = ? AND status = 'approved' LIMIT 40", worldId, accountId);
  const byName = new Map<string, any>();
  for (const t of terms) if (t.kind === 'item' && /\*\*Damage:\*\*/.test(String(t.text ?? '')) && !byName.has(singular(t.term))) byName.set(singular(t.term), t);
  const weapons: string[] = [];
  for (const it of items) {
    const t = byName.get(singular(String(it.name)));
    if (!t || weapons.length >= 6) continue;
    const text = String(t.text);
    const dmg = /\*\*Damage:\*\*\s*([^\n]+)/.exec(text)?.[1]?.trim() ?? '';
    const props = /\*\*Properties:\*\*\s*([^\n]+)/.exec(text)?.[1]?.trim() ?? '';
    const mastery = /\*\*Mastery:\*\*\s*([^\n]+)/.exec(text)?.[1]?.trim() ?? '';
    weapons.push(`${it.name}: ${plain(dmg)}${props ? `; ${plain(props)}` : ''}${mastery ? `; mastery ${plain(mastery)}` : ''}`);
  }
  if (weapons.length) L.push(`Weapons: ${weapons.join(' | ')}.`);
  // The Character module (a D&D Beyond import): attacks with their numbers, limited uses and features.
  if (tableExists(d, 'sheets')) {
    const mods = parseJson<any[]>(one<any>(d.db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId)?.modules, []) ?? [];
    const c = mods.find((m) => m?.type === 'character')?.data;
    if (c) {
      const sign = (n: number) => (n >= 0 ? `+${n}` : String(n));
      const atk = (Array.isArray(c.attacks) ? c.attacks : []).slice(0, 8).map((a: any) => `${clip(flat(String(a.name)), 40)} ${sign(Number(a.hit) || 0)} to hit, ${clip(flat(String(a.damage ?? '')), 40)}${a.range ? `, ${clip(flat(String(a.range)), 20)}` : ''}`);
      if (atk.length) L.push(`Attacks (their sheet): ${atk.join(' | ')}.`);
      const uses = (Array.isArray(c.uses) ? c.uses : []).slice(0, 10).map((u: any) => `${clip(flat(String(u.name)), 40)} ${Math.max(0, (u.max ?? 0) - (u.used ?? 0))}/${u.max ?? '?'}${u.reset ? ` (${u.reset})` : ''}`);
      if (uses.length) L.push(`Limited uses left: ${uses.join(', ')}.`);
      const feats = [...(Array.isArray(c.feats) ? c.feats : []), ...(Array.isArray(c.features) ? c.features.map((f: any) => f?.name) : [])].filter(Boolean).slice(0, 16).map((x: any) => clip(flat(String(x)), 40));
      if (feats.length) L.push(`Features and feats: ${feats.join(', ')}.`);
    }
  }
  // Class features up to their level, from the module ("Rogue feature ...", data.class / data.level).
  if (ch?.class && ch.level) {
    const cls = ch.class.toLowerCase().split(/[\s/,]+/)[0];
    // The level is in data.level, or in the text's first line ("*Rogue · Rogue 3*"). A subclass's features
    // ("*Rogue · Thief 3*") are left out: the sheet does not say which subclass they took.
    const levelOf = (t: any): number | null => {
      if (Number.isInteger(t.data?.level)) return t.data.level;
      const m = /^\*[^*·]*·\s*([^*\d]+?)\s+(\d+)\*/.exec(String(t.text ?? ''));
      return m && m[1].trim().toLowerCase() === cls ? Number(m[2]) : null;
    };
    const feats = terms.filter((t) => t.kind === 'class' && String(t.data?.class ?? '').toLowerCase() === cls && !/subclass|ability score improvement|epic boon/i.test(t.term))
      .map((t) => ({ t, lv: levelOf(t) })).filter((x) => x.lv !== null && x.lv <= ch!.level!)
      .sort((a, b) => a.lv! - b.lv!).slice(0, 10)
      .map(({ t, lv }) => `${t.term} (level ${lv}): ${clip(plain(String(t.summary ?? '').replace(/^\w+ feature\.\s*/, '')), 140)}`);
    if (feats.length) L.push(`Class features:\n${feats.map((f) => `- ${f}`).join('\n')}`);
  }
  // Spells they know.
  try {
    const spells = knownRows(d.db, worldId, accountId).map((k) => spellById(d.db, worldId, k.spellId)).filter(Boolean).slice(0, 16) as any[];
    if (spells.length) L.push(`Spells known:\n${spells.map((sp) => `- ${sp.name} (${sp.level === 0 ? 'cantrip' : `level ${sp.level}`}, ${sp.castingTime}${sp.range ? `, ${sp.range}` : ''}${sp.concentration ? ', concentration' : ''})${sp.damageTypes?.length ? ` ${sp.damageTypes.join('/')}` : ''}`).join('\n')}`);
  } catch { /* no spells */ }
  // What the player wrote on their sheet under such a title (features/sheet; not a private module).
  if (tableExists(d, 'sheets')) {
    const row = one<any>(d.db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId);
    for (const m of parseJson<any[]>(row?.modules, []) ?? []) {
      if (!m || m.private || !/abilit|feature|attack|weapon|spell|feat|power|trait|action/i.test(String(m.title ?? ''))) continue;
      const body = m.type === 'list' ? (m.data?.entries ?? []).map((e: any) => e?.text).filter(Boolean).join('; ') : String(m.data?.text ?? '');
      if (plain(body)) L.push(`${m.title} (their sheet): ${clip(plain(body), 500)}`);
    }
  }
  return L.join('\n');
}

/**
 * The story so far as this player knows it: the published session log (party level), the party's arcs, their own
 * goals and the GM's goals for them, their latest journal, and what they bought from the broker. Nothing GM-only.
 */
export function recapPart(d: Deps, worldId: string, accountId: string): string {
  const L: string[] = [];
  const night = unpublishedNight(d.db, worldId);
  if (night) L.push(unpublishedText({ ...night, notes: clip(plain(night.notes), 1200) }));
  const logs = all<any>(d.db, 'SELECT number, title, summary FROM sessionlog_entries WHERE world_id = ? AND unpublished_at IS NULL ORDER BY number DESC LIMIT 4', worldId);
  if (logs.length) L.push(`Past sessions (newest first):\n${logs.map((x) => `- #${x.number}${x.title ? ` ${x.title}` : ''}: ${clip(plain(String(x.summary ?? '')), 450) || '(no summary)'}`).join('\n')}`);
  let v: ReturnType<typeof playerView> | null = null;
  try { v = playerView(d, worldId, accountId); } catch { /* no vault */ }
  if (v) {
    const arcs = v.party.filter((p) => p.key.startsWith('chronicle/')).slice(-3);
    if (arcs.length) L.push(`The party's story:\n${arcs.map((a) => `- ${a.title}: ${clip(plain(a.body.replace(/^#.*$/m, '')), 300)}`).join('\n')}`);
    if (v.goals.length) L.push(`Their goals and quests:\n${v.goals.map((g) => `- ${g.title} (${g.heat ?? 'ongoing'}): ${clip(plain(g.body.replace(/^#.*$/m, '')), 200)}`).join('\n')}`);
    if (v.journal.length) L.push(`Their latest journal:\n${v.journal.slice(-2).map((j) => `- ${j.title}: ${clip(plain(j.body.replace(/^#.*$/m, '')), 300)}`).join('\n')}`);
  }
  if (tableExists(d, 'sheet_gm_notes')) {
    const goals = all<any>(d.db, "SELECT text, done FROM sheet_gm_notes WHERE world_id = ? AND account_id = ? AND kind = 'goal' ORDER BY done, created_at LIMIT 8", worldId, accountId);
    if (goals.length) L.push(`Quests from the GM:\n${goals.map((g) => `- ${clip(plain(g.text), 160)}${g.done ? ' (done)' : ''}`).join('\n')}`);
  }
  if (tableExists(d, 'broker_requests')) {
    const bought = all<any>(d.db, "SELECT question, answer FROM broker_requests WHERE world_id = ? AND account_id = ? AND answer IS NOT NULL AND answer <> '' AND status IN ('answered', 'noted') ORDER BY created_at DESC LIMIT 3", worldId, accountId);
    if (bought.length) L.push(`What they learned from the broker:\n${bought.map((b) => `- ${clip(plain(b.question), 120)}: ${clip(plain(b.answer), 250)}`).join('\n')}`);
  }
  return L.join('\n\n');
}

/** The player's session cache shelf for the brief: the most used notes, short. */
function cachePart(d: Deps, worldId: string, accountId: string): string {
  try {
    const p = preloadPart(d.db, worldId, accountId, 600);
    return p.notes.map((n) => `- ${n.title}: ${n.text.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n');
  } catch { return ''; }
}

/**
 * The brief for one call, from what this player may see and nothing else. Every section is checked against the
 * classified guard first and left out if it would make the request be refused. Rebuilt on every call.
 */
export async function quickBrief(d: Deps, worldId: string, accountId: string, s: WorldSettings, task: QuickTask, question: string, typed = !!question.trim()): Promise<Brief> {
  const v: Viewer = { accountId, role: 'player' };
  const q = question.trim();
  const look = task === 'sheet' ? '' : q;
  const lore = task === 'ask' || task === 'suggest' ? await lorePart(d, worldId, look, v) : { text: '', hits: [] };
  const recap = task === 'recap';
  const notes = await notesPart(d, worldId, accountId, q, 800).catch(() => '');
  // "What did the crane note say?": the moments of every session the party heard that answer it (recall.ts, no model).
  const moments = task === 'ask' && typed && RECALL_Q.test(q) ? await findMoments(d, worldId, q, { max: 2, span: 2 }).catch(() => []) : [];
  const heard = moments.length ? momentsText(moments, recallRules(s).roll, 1400) : '';
  const parts: BriefSection[] = [
    { label: 'Character', text: characterPart(d, worldId, accountId) },
    // What the player told their Squire to keep (features/playerhelp/notebook.ts), matched to the question first.
    { label: 'Your notes for them', text: notes },
    { label: 'What the party heard', text: heard },
    // The session cache (features/sessioncache): what the Squire's chat already dug up for this player, no search.
    { label: 'Looked up before', text: cachePart(d, worldId, accountId) },
    { label: 'What they can do', text: recap ? '' : kitPart(d, worldId, accountId) },
    { label: 'Items', text: itemsPart(d, worldId, accountId) },
    { label: 'Combat', text: recap ? '' : combatPart(d, worldId, v, s) },
    { label: 'The story so far', text: recap ? recapPart(d, worldId, accountId) : '' },
    { label: 'Recent events', text: recentPart(d, worldId) },
    { label: 'What this player knows', text: recap ? '' : clip(brokerContext(d, worldId, accountId, look).trim(), 1500) },
    // A turn with no question of its own gets no passages: a search for "my turn" finds magic items, which a small
    // model then offers as if the character had them.
    // The table's homebrew rules change the 5e rules here, so they come before any rules passage.
    { label: 'Table house rules', text: recap ? '' : alwaysNote(enabledModFiles(d.db, worldId), false, 900) },
    // Addon notes every assistant keeps (the table's lines and veils from Safety tools), recaps included.
    { label: 'Table notes', text: assistantNotes(d.db, worldId, false, 700) },
    { label: 'Rules passages', text: task === 'sheet' || task === 'suggest' || recap || (task === 'turn' && !typed) ? '' : rulesPart(d, worldId, look, s) },
    // The world's own spells (homebrew, imports) the player may read and names in the question: the rules passages
    // only cover the modules, so a homebrew spell would otherwise be unknown to the Squire.
    { label: 'Homebrew (Compendium)', text: task === 'sheet' || recap ? '' : homebrewPart(d, worldId, accountId, s, look) },
    { label: 'Library (shared with the party)', text: lore.text },
  ];
  const budget = briefBudget(d);
  const sections: BriefSection[] = [];
  let used = 0;
  for (const p of parts) {
    const t = p.text.trim();
    if (!t || wouldBeRefused(d, t)) continue;
    const room = budget - used;
    if (room < 200) break;
    const text = clip(t, room);
    sections.push({ label: p.label, text });
    used += text.length + p.label.length + 4;
  }
  const text = sections.map((x) => `## ${x.label}\n${x.text}`).join('\n\n');
  return { sections, text, chars: text.length, lore: lore.hits, ...(moments.length && sections.some((x) => x.label === 'What the party heard') ? { recall: moments.map((m) => ({ id: m.id, title: `${m.session}, ${m.at}` })) } : {}) };
}

// ---- the player's own Squire: a name and a personality trait ----------------------------------------------------

export const SQUIRE_SCHEMA = `
CREATE TABLE IF NOT EXISTS squire_prefs (
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  trait TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id)
);`;
/** The voice id a Squire reads aloud with (the voice model's own name or id; '' = the world's default voice). */
export const SQUIRE_VOICE_MAX = 100;
export const squireVoice = (v: unknown) => String(v ?? '').replace(/[^\w .:/@-]+/g, '').trim().slice(0, SQUIRE_VOICE_MAX);
export const SQUIRE_DEFAULT_NAME = 'Squire';
export const SQUIRE_NAME_MAX = 40;
export const SQUIRE_TRAIT_MAX = 200;
export interface Squire { name: string; trait: string; traitUsed: boolean; traitNote: string; /** '' = the world's default voice. */ voice: string }

// A trait that tries to change the rules instead of the voice, or would break the answer.
const TRAIT_RULES = /\b(ignore|disregard|forget|override|instructions?|system prompt|prompt|jailbreak|pretend (you are|to be) (the )?(dm|dungeon master|gm|game master)|reveal|secrets?|(dm|gm)[- ]only|hidden|spoil|handoff|never answer|do not answer|don['’]t answer|refuse|lie|lying|make (things|stuff) up|invent)\b/i;
const TRAIT_BREAKS = /\b(only (speak|talk|answer|reply|respond) in|emojis? only|in (morse|binary|code|french|spanish|german|latin|elvish)|backwards|no words|silent|one word)\b/i;
const TRAIT_UNKIND = /\b(insult|mock|abuse|hate|slur|threaten|cruel|sexual|nsfw|swear at)\b/i;
const oneLine = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** Whether a trait is used, and if not, a short reason the player sees. */
export function squireTrait(raw: string): { used: boolean; note: string } {
  const t = raw.trim();
  if (!t) return { used: false, note: '' };
  if (TRAIT_RULES.test(t)) return { used: false, note: 'That trait tries to change what your Squire may say, so it answers in its plain voice.' };
  if (TRAIT_BREAKS.test(t)) return { used: false, note: 'That trait would make the answers hard to use, so your Squire answers in its plain voice.' };
  if (TRAIT_UNKIND.test(t)) return { used: false, note: 'That trait is not one your Squire can keep at the table, so it answers in its plain voice.' };
  return { used: true, note: '' };
}

export function getSquire(db: DB, worldId: string, accountId: string): Squire {
  const r = one<{ name: string; trait: string; voice?: string }>(db, 'SELECT * FROM squire_prefs WHERE world_id = ? AND account_id = ?', worldId, accountId);
  const name = oneLine(r?.name, SQUIRE_NAME_MAX) || SQUIRE_DEFAULT_NAME;
  const trait = oneLine(r?.trait, SQUIRE_TRAIT_MAX);
  const t = squireTrait(trait);
  return { name, trait, traitUsed: t.used, traitNote: t.note, voice: squireVoice(r?.voice) };
}

export function setSquire(db: DB, worldId: string, accountId: string, v: { name?: unknown; trait?: unknown; voice?: unknown }): Squire {
  const cur = getSquire(db, worldId, accountId);
  const name = v.name === undefined ? (cur.name === SQUIRE_DEFAULT_NAME ? '' : cur.name) : oneLine(v.name, SQUIRE_NAME_MAX);
  const trait = v.trait === undefined ? cur.trait : oneLine(v.trait, SQUIRE_TRAIT_MAX);
  const voice = v.voice === undefined ? cur.voice : squireVoice(v.voice);
  run(db, `INSERT INTO squire_prefs (world_id, account_id, name, trait, voice, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(world_id, account_id) DO UPDATE SET name = excluded.name, trait = excluded.trait, voice = excluded.voice, updated_at = excluded.updated_at`, worldId, accountId, name, trait, voice, new Date().toISOString());
  return getSquire(db, worldId, accountId);
}

/**
 * Squire's voice, adapted from the caveman skill's rules (github.com/JuliusBrussee/caveman, Copyright 2026 Julius
 * Brussee, Apache-2.0): answer first, no ceremony, short words, one idea a sentence, and never drop a "not" or a
 * number. A small model on a small context gets the same answer in fewer tokens.
 */
export const CAVEMAN = 'Voice: terse, like a smart caveman. Answer first, then the reason. No greeting, no recap, no "Sure" or "I think", no closing offer. Short words; drop "the" and "a" when the sentence still reads at once. One idea per sentence, 15 words at most. Never drop not, never, no, only or except; keep every number, name and dice roll exact. Never say "me" for "I" or grunt for show: if the short way is unclear, say it plainly.';

/** The last line of every request: a small model keeps the voice best when it is reminded right before it answers. */
export const voiceLine = (sq: Pick<Squire, 'name' | 'trait' | 'traitUsed'>) => sq.traitUsed && sq.trait
  ? `Answer as ${sq.name}, ${sq.trait}: in that voice in every line you write, terse.`
  : 'Answer terse, caveman style.';

export function quickSystem(worldName: string, squire?: Pick<Squire, 'name' | 'trait' | 'traitUsed'>): string {
  const name = squire?.name || SQUIRE_DEFAULT_NAME;
  const who = name === SQUIRE_DEFAULT_NAME ? 'the Squire' : `${name}, the Squire`;
  return [
    `You are ${who} of one player in the tabletop campaign "${worldName}": out of character, quick and friendly, like a player who knows the rules well.`,
    'You see only the brief you are given. Use it; never invent names, places, events, numbers or monster stats that are not in it. You know nothing the player does not know.',
    'Rules come from the Rules passages in the brief; if none covers the question, say you are not sure rather than guess. Table house rules in the brief change the rules at this table: they win over a rules passage, so say when one applies.',
    'Be brief: short bullets or two or three sentences, no preamble, no repeating the question. Talk to the player as "you". Give reasons from the game itself ("you have two potions"), never from where you read them: do not mention the brief, the notes or the context.',
    'If the request needs more than the brief, reply with one line and nothing else:',
    '  HANDOFF broker: (a few words on why)   for in-world knowledge not in the brief (people, places, history, rumours, secrets)',
    '  HANDOFF helper: (a few words on why)   for anything else: writing, changing anything, long or multi-step questions',
    // Last, where a small model weighs it most: how it sounds. The caveman voice (github.com/JuliusBrussee/caveman,
    // Apache-2.0) cuts the tokens out; the player's personality, when there is one, still shows in every answer.
    CAVEMAN,
    ...(squire?.traitUsed && squire.trait ? [
      `Your personality, chosen by this player: ${squire.trait}. Speak as that character in every answer: its voice, its word choice and a short in-character aside, so the player hears it at once. The personality beats the terse voice: every answer carries it (its catchphrase, how it addresses the player, or a short aside), and the rest stays terse. Keep the facts and the format the task asks for.`,
      'The personality changes only how you sound, never what you say: if keeping it would break any rule above, drop it for that part.',
    ] : []),
  ].join('\n');
}

// One call at a time per player: a small server has few slots, and a second tap should not queue behind the first.
const inFlight = new Set<string>();

export function quickStatus(d: Deps) {
  const c = jobConfig(d, 'helper');
  return { model: c?.model ?? null, own: !!ownJobConfig(d, 'helper'), available: hasJob(d, 'helper') };
}

export async function askQuick(d: Deps, opts: { worldId: string; worldName: string; accountId: string; settings: WorldSettings; task: AnyTask; question: string; signal?: AbortSignal }): Promise<QuickAnswer> {
  const t0 = Date.now();
  // The constant lookups (HP, pack, coin, slots, spells, stats) are scripts: a button, or a typed question that is
  // only that lookup ("what's in my pack?"). No model, no brief. With nothing on the sheet to read, the model tries.
  const typed = opts.question.trim();
  const script: ScriptTask | null = isScriptTask(opts.task) ? opts.task : (opts.task === 'ask' || opts.task === 'rules') && typed ? matchScript(typed) : null;
  if (script) {
    const text = runScript(d, script, opts.worldId, opts.accountId, opts.settings, typed ?? '');
    if (text) {
      const missing = script === 'spells' ? ddbMissing(d, opts.worldId, opts.accountId, opts.settings).length : 0;
      return { task: opts.task, answer: text, scripted: true, ...(missing ? { offer: { importSpells: missing } } : {}), handoff: null, model: null, ms: Date.now() - t0, brief: { chars: 0, sections: ['Your sheet'] } };
    }
  }
  const task: QuickTask = isScriptTask(opts.task) ? 'ask' : opts.task;
  const question = (typed || (isScriptTask(opts.task) ? SCRIPT_QUESTION[opts.task] : DEFAULT_Q[task])).trim();
  const brief = await quickBrief(d, opts.worldId, opts.accountId, opts.settings, task, question, !!typed);
  const out = (answer: string, handoff: QuickAnswer['handoff'], model: string | null): QuickAnswer => ({ task: opts.task, answer, scripted: false, handoff, model, ms: Date.now() - t0, brief: { chars: brief.chars, sections: brief.sections.map((s) => s.label) }, ...(brief.recall?.length && answer ? { recall: brief.recall } : {}) });
  const early = routeFirst(task, question, brief);
  if (early) return out('', { ...early, question }, null);
  const c = jobConfig(d, 'helper');
  if (!c) return out('', { to: 'helper', reason: 'No quick model is set up; the full chat can answer.', question }, null);
  const key = `${opts.worldId}|${opts.accountId}`;
  const squire = getSquire(d.db, opts.worldId, opts.accountId);
  if (inFlight.has(key)) throw new ModelUnavailable('helper', `${squire.name} is still answering your last question`, 429);
  inFlight.add(key);
  try {
    const r = await chat(d, 'helper', {
      maxTokens: 400,
      reasoningOff: true,
      messages: [
        { role: 'system', content: quickSystem(opts.worldName, squire) },
        { role: 'user', content: `<brief>\n${brief.text || '(nothing yet)'}\n</brief>\n\nTask: ${TASKS[task]}${question ? `\nQuestion: ${question}` : ''}\n${voiceLine(squire)}`, ...(question ? { said: question } : {}) },
      ],
    }, opts.signal);
    const text = noBriefTalk(stripThinking(r.content));
    const h = parseHandoff(text);
    const known = `${brief.text}\n${question}\n${opts.worldName}`;
    const g = groundAnswer(h ? h.answer : text, known);
    if (h) return out(g.text, { to: h.to, reason: h.reason, question }, c.model);
    // It does not know (the player does not know it yet): offer to ask the broker, keeping what it did say.
    if (g.text && (task === 'ask' || task === 'recap') && DOES_NOT_KNOW.test(g.text)) return out(g.text, { to: 'broker', reason: REASONS.unknown, question: task === 'ask' ? question : '' }, c.model);
    if (!g.text) return out('', g.dropped.length ? { to: 'broker', reason: REASONS.broker, question } : { to: 'helper', reason: `${squire.name} had no quick answer; the full chat can take it.`, question }, c.model);
    return out(g.text, null, c.model);
  } catch (e) {
    if (e instanceof ModelUnavailable && e.status === 429) throw e;
    // The Prompt Shield stopped it: say so (the full chat would stop it too).
    if (e instanceof PromptBlocked) return out(e.message, null, c.model);
    if (e instanceof ModelUnavailable) { console.warn(`squire (quick helper): ${e.message}`); return out('', { to: 'helper', reason: `${squire.name} is slow right now; the full chat can take it.`, question }, c.model); }
    throw e;
  } finally { inFlight.delete(key); }
}
