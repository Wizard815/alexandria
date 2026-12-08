// Squire's quick scripts: answers to the constant, simple asks ("what's in my pack?", "how much HP?", "spell slots
// left?") read straight from the player's own sheet, items and coin, with no model at all. They are instant, free and
// never wrong about a number. Anything a script cannot answer (nothing on the sheet for it, or a question that is
// more than a lookup) goes to the small model as before.
//
// What a script reads is the same as the brief: only this player's own rows. Never another player's sheet, never an
// item's GM note, never the "From the GM" module.
import type { Deps } from '../../app.ts';
import { all, one } from '../../core/db.ts';
import { balance, money } from '../../core/coin.ts';
import { parseJson } from '../../core/util.ts';
import { character, knownRows, spellById } from '../spells/store.ts';
import { ABILITIES, nameKey } from '../spells/format.ts';
import { entries as compendiumEntries } from '../compendium/store.ts';
import { manaRules } from '../spells/index.ts';
import { poolMax, poolNow } from '../spells/mana.ts';
import { bonusSheet, bonusText, explain, rowFor } from '../sheet/bonuses.ts';
import { weavesPerDay } from '../spells/weave.ts';
import { weaves, weavesUsed } from '../spells/weaveStore.ts';

/** The lookups a button (or a matching question) runs without a model. */
export const SCRIPT_TASKS = ['hp', 'items', 'coin', 'slots', 'spells', 'stats', 'weave'] as const;
export type ScriptTask = (typeof SCRIPT_TASKS)[number];
export const isScriptTask = (t: string): t is ScriptTask => (SCRIPT_TASKS as readonly string[]).includes(t);

// Words that carry no meaning in a lookup question ("what do I have in my pack right now?").
const FILLER = new Set(('a an the my me i i\'m im am is are was do does did have has got get what whats what\'s how much many left '
  + 'remaining current currently now right still show list tell give see check please pls whats in on of for with of at to all '
  + 'squire can you could would will about our we us your there any some more again quick quickly total know knows').split(' '));

/** Keywords per script; a question whose every meaningful word is one of these runs that script. */
const KEYWORDS: Record<ScriptTask, string[]> = {
  hp: ['hp', 'hit', 'points', 'point', 'health', 'healthy', 'hurt', 'wounds', 'wounded', 'conditions', 'condition', 'temp', 'temporary', 'dying', 'hitpoints', 'alive', 'status', 'hit dice', 'dice', 'hd'],
  items: ['inventory', 'items', 'item', 'pack', 'bag', 'backpack', 'gear', 'stuff', 'things', 'carrying', 'carry', 'equipment', 'equipped', 'loot', 'belongings', 'possessions', 'potions', 'pouch'],
  coin: ['gold', 'coin', 'coins', 'money', 'gp', 'sp', 'cp', 'pp', 'cash', 'funds', 'wealth', 'purse', 'afford', 'rich', 'silver', 'copper', 'platinum'],
  slots: ['slots', 'slot', 'spell slots', 'spellslots', 'mana', 'mp', 'ki', 'rage', 'rages', 'uses', 'charges', 'sorcery', 'resources', 'pact', 'channel', 'divinity', 'superiority'],
  spells: ['spells', 'spell', 'cantrips', 'cantrip', 'spellbook', 'known', 'prepared', 'magic', 'cast', 'casts'],
  weave: ['weave', 'weaves', 'weaving', 'woven', 'wove', 'bench', 'today', 'recipes', 'recipe', 'find', 'found', 'tried', 'tries'],
  stats: ['stats', 'stat', 'ac', 'armor', 'armour', 'class', 'speed', 'initiative', 'init', 'passive', 'perception', 'abilities', 'ability', 'scores', 'score', 'modifiers', 'mods', 'str', 'dex', 'con', 'int', 'wis', 'cha', 'dc', 'save', 'saves', 'proficiency', 'prof', 'bonus', 'bonuses', 'numbers', 'attack',
    // Skills and bonuses: "what's my Stealth?", "wisdom save bonus".
    'skill', 'skills', 'check', 'checks', 'throw', 'throws', 'saving', 'strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma',
    'acrobatics', 'animal', 'handling', 'arcana', 'athletics', 'deception', 'history', 'insight', 'intimidation', 'investigation', 'medicine', 'nature',
    'performance', 'persuasion', 'religion', 'sleight', 'hand', 'stealth', 'survival', 'roll', 'add'],
};

/**
 * The script a typed question stands for, or null when it is more than a lookup. Every word that is not filler must
 * belong to one script ("can I climb with my rope?" is a question for the model, "what's in my pack?" is not).
 */
export function matchScript(question: string): ScriptTask | null {
  const q = question.toLowerCase().replace(/[’']/g, "'").replace(/spell slots?/g, 'slots').replace(/hit points?/g, 'hp').replace(/hit dice/g, 'hd').replace(/armou?r class/g, 'ac');
  if (q.length > 80) return null;
  const words = (q.match(/[a-z0-9']+/g) ?? []).filter((w) => !FILLER.has(w));
  if (!words.length || words.length > 4) return null;
  const hits = SCRIPT_TASKS.filter((t) => words.every((w) => KEYWORDS[t].includes(w)));
  return hits.length === 1 ? hits[0] : null;
}

const tableExists = (d: Deps, name: string) => !!one(d.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name);
const flat = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s);
const mod = (n: number) => { const m = Math.floor((n - 10) / 2); return m >= 0 ? `+${m}` : String(m); };
const signed = (n: number) => (n >= 0 ? `+${n}` : String(n));

interface Sheet { hp: number | null; max_hp: number | null; temp_hp: number; conditions: string[]; modules: any[] }
function sheetOf(d: Deps, worldId: string, accountId: string): Sheet | null {
  if (!tableExists(d, 'sheets')) return null;
  const s = one<any>(d.db, 'SELECT hp, max_hp, temp_hp, conditions, modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId);
  if (!s) return null;
  // "From the GM" holds the GM's secret notes for this player: a script never reads it.
  const modules = (parseJson<any[]>(s.modules, []) ?? []).filter((m) => m && m.type !== 'gm');
  return { hp: s.hp, max_hp: s.max_hp, temp_hp: s.temp_hp ?? 0, conditions: parseJson<string[]>(s.conditions, []).filter((x) => typeof x === 'string'), modules };
}
const moduleOf = (s: Sheet | null, type: string) => s?.modules.find((m) => m.type === type) ?? null;

function hpScript(d: Deps, w: string, a: string): string | null {
  const s = sheetOf(d, w, a);
  const L: string[] = [];
  let hp: number | null = s?.hp ?? null, max: number | null = s?.max_hp ?? null, temp = s?.temp_hp ?? 0;
  let conds = s?.conditions ?? [];
  let from = '';
  if (hp === null && max === null) {
    const f = one<any>(d.db, 'SELECT hp, max_hp, temp_hp, effects FROM combatants WHERE world_id = ? AND account_id = ? LIMIT 1', w, a);
    if (f && (f.hp !== null || f.max_hp !== null)) {
      hp = f.hp; max = f.max_hp; temp = f.temp_hp ?? 0; from = ' (combat tracker)';
      conds = parseJson<any[]>(f.effects, []).map((e) => e?.name).filter(Boolean);
    }
  }
  if (hp === null && max === null) return null;
  const pct = hp !== null && max ? Math.round((hp / max) * 100) : null;
  L.push(`**HP ${hp ?? '?'}${max !== null ? ` / ${max}` : ''}**${temp ? ` +${temp} temp` : ''}${pct !== null ? ` (${pct}%)` : ''}${from}.`);
  if (hp === 0) L.push('Down. Death saves now.');
  else if (pct !== null && pct <= 25) L.push('Low. Heal or play safe.');
  L.push(`Conditions: ${conds.length ? conds.join(', ') : 'none'}.`);
  const hd = moduleOf(s, 'character')?.data?.hitDice;
  if (Array.isArray(hd) && hd.length) L.push(`Hit dice: ${hd.map((h: any) => `${Math.max(0, h.total - h.used)} of ${h.total} d${h.die}`).join(', ')} left.`);
  return L.join('\n');
}

function itemsScript(d: Deps, w: string, a: string): string {
  const rows = all<any>(d.db, "SELECT name, qty, note, status FROM items WHERE world_id = ? AND owner = ? AND status IN ('approved', 'pending') ORDER BY name COLLATE NOCASE LIMIT 61", w, a);
  const have = rows.filter((r) => r.status === 'approved');
  const waiting = rows.filter((r) => r.status === 'pending');
  const L: string[] = [];
  if (have.length) {
    L.push(`**Pack (${have.length}${have.length > 60 ? '+' : ''}):**`);
    for (const i of have.slice(0, 40)) L.push(`- ${i.qty && i.qty !== 1 ? `${i.qty} × ` : ''}${i.name}${i.note ? ` (${clip(flat(i.note), 60)})` : ''}`);
    if (have.length > 40) L.push(`- …and ${have.length - 40} more on the Inventory page.`);
  } else {
    // A D&D Beyond import keeps its own item list on the Character module.
    const ch = (moduleOf(sheetOf(d, w, a), 'character')?.data?.items ?? []) as { name: string; qty: number; equipped: boolean }[];
    if (ch.length) {
      L.push(`**Pack (from your character sheet, ${ch.length}):**`);
      for (const i of ch.slice(0, 40)) L.push(`- ${i.qty && i.qty !== 1 ? `${i.qty} × ` : ''}${i.name}${i.equipped ? ' (equipped)' : ''}`);
    } else L.push('Pack empty.');
  }
  if (waiting.length) L.push('', `Waiting for the GM: ${waiting.slice(0, 10).map((i) => i.name).join(', ')}.`);
  L.push('', `Coin: ${money(balance(d.db, w, a))}.`);
  return L.join('\n');
}

function coinScript(d: Deps, w: string, a: string, s: any): string {
  const L = [`**Coin: ${money(balance(d.db, w, a))}.**`];
  const pending = one<{ cp: number }>(d.db, "SELECT COALESCE(SUM(amount_cp), 0) AS cp FROM ledger WHERE world_id = ? AND owner = ? AND status = 'pending'", w, a)?.cp ?? 0;
  if (pending) L.push(`${pending > 0 ? '+' : ''}${money(pending)} waiting for the GM.`);
  if (s?.partyPurse !== false) L.push(`Party pouch: ${money(balance(d.db, w, 'party'))}.`);
  return L.join('\n');
}

/** "Spell slots L1" / "Pact slots (L3)": the counters an import makes for slots, which the player ticks in play. */
export const SLOT_COUNTER = /^(spell slots L\d|pact slots)/i;

function slotsScript(d: Deps, w: string, a: string, settings: any): string | null {
  const s = sheetOf(d, w, a);
  const ch = moduleOf(s, 'character')?.data;
  const L: string[] = [];
  const counters = (moduleOf(s, 'counters')?.data?.entries ?? []) as { label: string; value: number; max?: number | null }[];
  const show = (c: { label: string; value: number; max?: number | null }) => `${c.label} ${c.value}${c.max ? `/${c.max}` : ''}`;
  const imported = (Array.isArray(ch?.slots) ? ch.slots : []).filter((x: any) => x.max > 0);
  const rules = (() => { try { return manaRules(settings); } catch { return null; } })();
  if (rules?.on) {
    // A MANA world: mana replaces spell slots. The pool comes from the level (or the GM's own maximum).
    try {
      const c = character(d.db, w, a);
      const max = poolMax(c, rules);
      L.push(max === null ? 'Mana: no pool yet. Set your class and level first.' : `**Mana: ${poolNow(c, max)} / ${max}.**`);
    } catch { /* no spells feature */ }
  } else {
    // Slots the player ticks on the sheet (made by the import) are live; the Character module's are as imported.
    const live = counters.filter((c) => SLOT_COUNTER.test(c.label));
    if (live.length) L.push(`**Spell slots left:** ${live.map((c) => show({ ...c, label: c.label.replace(/^spell slots /i, '') })).join(' · ')}.`);
    else {
      if (imported.length) L.push(`**Spell slots left** (as imported): ${imported.map((x: any) => `L${x.level} ${Math.max(0, x.max - x.used)}/${x.max}`).join(' · ')}.`);
      if (ch?.pact?.max) L.push(`Pact slots (level ${ch.pact.level}): ${Math.max(0, ch.pact.max - ch.pact.used)}/${ch.pact.max}.`);
    }
  }
  // Limited uses and the player's own counters (Ki, Rage, Luck...): the counters are live, so they win over the
  // Character module's copy of the same use. Hit dice are shown with HP.
  const others = counters.filter((c) => !SLOT_COUNTER.test(c.label) && !/^hit dice/i.test(String(c.label)));
  const have = new Set(others.map((c) => String(c.label).toLowerCase()));
  const uses = (Array.isArray(ch?.uses) ? ch.uses : []).filter((u: any) => !have.has(String(u.name).toLowerCase()));
  if (uses.length) L.push(`Uses: ${uses.slice(0, 10).map((u: any) => `${u.name} ${Math.max(0, u.max - u.used)}/${u.max}${u.reset ? ` (${u.reset})` : ''}`).join(' · ')}.`);
  if (others.length) L.push(`Counters: ${others.slice(0, 12).map(show).join(' · ')}.`);
  return L.length ? L.join('\n') : null;
}

/** The Weaving bench: weaves left today and the recipes found, read the way the bench page counts them. */
function weaveScript(d: Deps, w: string, a: string, settings: any): string | null {
  const rules = (() => { try { return manaRules(settings).engine?.learning.weave ?? null; } catch { return null; } })();
  if (!rules?.on) return null;
  try {
    const perDay = weavesPerDay(rules, character(d.db, w, a)?.abilities?.int);
    const used = weavesUsed(d.db, w, a);
    const L: string[] = [perDay
      ? `**Weaves left today: ${Math.max(0, perDay - used)} of ${perDay}**${(rules.limit ?? 'int') === 'int' ? ' (Intelligence modifier + 1)' : ''}, all back on a long rest.`
      : '**Weaves today: no limit.**'];
    const nm = (id: string) => spellById(d.db, w, id)?.name ?? id;
    const rows = weaves(d.db, w, a).filter((x) => x.a !== 'pick');
    const found = rows.filter((x) => x.resultId).map((x) => `${nm(x.resultId!)} (${nm(x.a)} + ${nm(x.b)})`);
    const tried = rows.filter((x) => !x.resultId).length;
    L.push(found.length ? `Found: ${found.slice(0, 12).join(', ')}.` : 'No recipes found on your bench yet.');
    if (tried) L.push(`${tried} ${tried === 1 ? 'pair' : 'pairs'} tried without a recipe.`);
    L.push('Weave on the Weaving bench in your [[codex|codex]] (your own Arcana roll first).');
    return L.join('\n');
  } catch { return null; }
}

function spellsScript(d: Deps, w: string, a: string, settings: any): string | null {
  const rules = (() => { try { return manaRules(settings); } catch { return null; } })();
  const mana = !!rules?.on;
  const byLevel = new Map<number, string[]>();
  const add = (map: Map<number, string[]>, lv: number, name: string) => { const l = map.get(lv) ?? []; if (!l.includes(name)) l.push(name); map.set(lv, l); };
  const known = new Set<string>();
  // Each spell name links to its Compendium entry ([[id|Name]], the Markdown wiki link), when this player may read
  // one there: the same entries the Compendium page lists for them.
  const entryOf = new Map<string, string>();
  try {
    for (const e of compendiumEntries(d.db, w, { gm: false, accountId: a, settings })) if (e.kind === 'spell' && !entryOf.has(nameKey(e.name))) entryOf.set(nameKey(e.name), e.id);
  } catch { /* no Compendium */ }
  const linked = (name: string) => { const id = entryOf.get(nameKey(name)); return id && !/[\]|]/.test(name) ? `[[${id}|${name}]]` : name; };
  try {
    for (const k of knownRows(d.db, w, a)) {
      const sp = spellById(d.db, w, k.spellId);
      if (!sp) continue;
      known.add(sp.name.toLowerCase());
      // In a MANA world each spell shows what it costs (the GM's own cost, the spell's, or the level's).
      const cost = mana && sp.level > 0 ? (sp.manaOverride ?? sp.manaCost ?? rules!.costs[sp.level] ?? null) : null;
      add(byLevel, sp.level, `${linked(sp.name)}${sp.concentration ? ' (C)' : ''}${cost !== null ? ` ${cost} mana` : ''}`);
    }
  } catch { /* no spells feature */ }
  // A D&D Beyond import lists the character's spells. With mana on, spells are learned here (the codex), so the
  // imported ones the codex does not have are not theirs: only a count, and the card offers to import them.
  const ch = moduleOf(sheetOf(d, w, a), 'character')?.data;
  const missing = mana ? ddbMissing(d, w, a, settings).length : 0;
  if (!mana) for (const sp of (Array.isArray(ch?.spells) ? ch.spells : []) as { name: string; level: number }[]) {
    if (!known.has(sp.name.toLowerCase())) add(byLevel, sp.level, linked(sp.name));
  }
  if (!byLevel.size && !missing) return null;
  const list = (m: Map<number, string[]>) => [...m.keys()].sort((x, y) => x - y).map((lv) => {
    const names = m.get(lv)!;
    return `- ${lv === 0 ? 'Cantrips' : `Level ${lv}`}: ${names.slice(0, 20).join(', ')}${names.length > 20 ? ` +${names.length - 20} more` : ''}`;
  });
  const L = byLevel.size ? ['**Spells:**', ...list(byLevel)] : ['No spells in your codex yet.'];
  if (missing) L.push('', `${missing} ${missing === 1 ? 'spell' : 'spells'} from your D&D Beyond import ${missing === 1 ? 'is' : 'are'} not in your codex.`);
  if (known.size) L.push('', `Open your [[codex|codex]] to cast or study spells${mana ? ' and check mana' : ''}.`);
  if (ch?.spellDc || ch?.spellAttack !== null && ch?.spellAttack !== undefined) L.push('', `Spell DC ${ch.spellDc ?? '?'}, attack ${ch.spellAttack !== null && ch.spellAttack !== undefined ? signed(ch.spellAttack) : '?'}.`);
  return L.join('\n');
}

/** In a world with mana: the D&D Beyond spells on the Character module that the codex does not have (the card offers to import them). */
export function ddbMissing(d: Deps, w: string, a: string, settings: any): string[] {
  const on = (() => { try { return manaRules(settings).on; } catch { return false; } })();
  if (!on) return [];
  const known = new Set<string>();
  try { for (const k of knownRows(d.db, w, a)) { const sp = spellById(d.db, w, k.spellId); if (sp) known.add(nameKey(sp.name)); } } catch { /* no spells feature */ }
  const ch = moduleOf(sheetOf(d, w, a), 'character')?.data;
  const names = ((Array.isArray(ch?.spells) ? ch.spells : []) as { name: string }[]).map((s) => String(s?.name ?? '')).filter((n) => n && !known.has(nameKey(n)));
  return [...new Set(names)];
}

function statsScript(d: Deps, w: string, a: string, question = ''): string | null {
  // A question about one roll ("my Stealth?", "wisdom save"): that row and where its number comes from.
  let b: ReturnType<typeof bonusSheet> | null = null;
  try { b = bonusSheet(d.db, w, a); } catch { b = null; }
  const q = question.toLowerCase().replace(/[’']/g, '').replace(/\b(whats|what|is|my|bonus|bonuses|roll|add|do|i|to|for|the|a|squire|check|please|modifier|mod)\b/g, ' ').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const row = q ? rowFor(q.replace(/\bpassive\b/, '').trim()) : null;
  if (b && row) {
    const l = b.lines.find((x) => x.key === row.key)!;
    if (l.total !== null || l.passive !== null && l.passive !== undefined) {
      const L = [`**${explain(l)}.**`];
      if (l.passive !== undefined && l.passive !== null) L.push(`${explain(l, true)}.`);
      return L.join('\n');
    }
  }
  const s = sheetOf(d, w, a);
  const ch = moduleOf(s, 'character')?.data;
  const L: string[] = [];
  const head: string[] = [];
  if (ch?.ac) head.push(`AC ${ch.ac}`);
  if (ch?.speed) head.push(`speed ${ch.speed} ft`);
  if (typeof ch?.initiative === 'number') head.push(`initiative ${signed(ch.initiative)}`);
  if (ch?.prof) head.push(`proficiency +${ch.prof}`);
  if (typeof ch?.passivePerception === 'number') head.push(`passive Perception ${ch.passivePerception}`);
  if (head.length) L.push(`**${head.join(', ')}.**`);
  // The Stats module the player typed (or the import filled): their own numbers, shown as they wrote them.
  const stats = ((moduleOf(s, 'stats')?.data?.entries ?? []) as { label: string; value: string }[]).filter((e) => flat(e.value));
  const shown = new Set(head.map((h) => h.split(' ')[0].toLowerCase()));
  const extra = stats.filter((e) => !shown.has(flat(e.label).split(' ')[0].toLowerCase())).slice(0, 16);
  if (extra.length) L.push(extra.map((e) => `${clip(flat(e.label), 30)} ${clip(flat(e.value), 24)}`).join(' · '));
  let ab: Partial<Record<string, number>> = ch?.abilities ?? {};
  try { const c = character(d.db, w, a); if (Object.keys(c.abilities).length) ab = c.abilities; if (!L.length && c.class) L.push(`${c.class}${c.level ? ` ${c.level}` : ''}.`); } catch { /* no spells feature */ }
  const scores = ABILITIES.filter((k) => typeof ab[k] === 'number').map((k) => `${k.toUpperCase()} ${ab[k]} (${mod(ab[k]!)})`);
  if (scores.length) L.push(scores.join(' · '));
  // The skills with a known number, proficient ones marked, and anything in play on many rolls (Bless, Exhaustion…).
  if (b && b.lines.some((l) => l.group === 'skill' && l.total !== null)) {
    const sk = b.lines.filter((l) => l.group === 'skill' && l.total !== null).map((l) => `${l.label} ${signed(l.total!)}${l.mark === 'expert' ? '★★' : l.mark === 'prof' ? '★' : ''}${l.roll === 'adv' ? ' adv' : l.roll === 'dis' ? ' dis' : ''}`);
    L.push(`Skills: ${sk.join(' · ')}`);
    const play = bonusText(b, 0).split('\n').find((x) => x.startsWith('In play'));
    if (play) L.push(play);
  }
  return L.length ? L.join('\n') : null;
}

// Notes the player wrote by hand on their sheet (a text or checklist module) under a title on the topic: only the
// model can read those, so with nothing else to show, the question goes to it.
const NOTES_ABOUT: Record<ScriptTask, RegExp> = {
  hp: /\b(hp|health|hit|wounds?|conditions?)\b/i,
  items: /\b(items?|inventory|pack|gear|equipment|loot)\b/i,
  coin: /\b(coins?|gold|money|purse)\b/i,
  slots: /\b(slots?|mana|ki|rage|uses|charges|resources?)\b/i,
  spells: /\b(spells?|cantrips?|magic|spellbook)\b/i,
  stats: /\b(stats?|abilit(y|ies)|scores?|ac|armou?r)\b/i,
  weave: /\b(weav\w*|bench)\b/i,
};
// With no notes either: say plainly the sheet has nothing for it, instead of asking a model that would only guess.
const NOTHING: Record<ScriptTask, string> = {
  hp: 'No HP on your sheet yet. Add it on your Sheet (Health).',
  items: 'Pack empty.',
  coin: 'No coin.',
  slots: 'No spell slots, mana or counters on your sheet yet. Add a Counters module on your Sheet to track them.',
  spells: 'No spells on your sheet yet.',
  stats: 'No stats on your sheet yet. Add them on your Sheet (Stats), or import your character.',
  weave: 'No Weaving bench in this world.',
};

/** Each line its own paragraph (Markdown joins single lines), bullets kept together as one list. */
const paragraphs = (t: string) => t.split('\n').filter((l) => l.trim()).reduce((acc, l, i, all) => acc + (i === 0 ? '' : l.startsWith('- ') && all[i - 1].startsWith('- ') ? '\n' : '\n\n') + l, '');

/**
 * The answer for a lookup. Null only when the sheet has nothing for it but the player's own notes on the topic: then
 * the model reads those notes.
 */
export function runScript(d: Deps, task: ScriptTask, worldId: string, accountId: string, settings: any, question = ''): string | null {
  const text = (() => {
    switch (task) {
      case 'hp': return hpScript(d, worldId, accountId);
      case 'items': return itemsScript(d, worldId, accountId);
      case 'coin': return coinScript(d, worldId, accountId, settings);
      case 'slots': return slotsScript(d, worldId, accountId, settings);
      case 'spells': return spellsScript(d, worldId, accountId, settings);
      case 'stats': return statsScript(d, worldId, accountId, question);
      case 'weave': return weaveScript(d, worldId, accountId, settings);
    }
  })();
  if (text) return paragraphs(text);
  const notes = (sheetOf(d, worldId, accountId)?.modules ?? []).some((m) => (m.type === 'text' || m.type === 'notes' || m.type === 'list') && NOTES_ABOUT[task].test(String(m.title ?? '')));
  return notes ? null : NOTHING[task];
}

/** What the model is asked when a script had nothing to read. */
export const SCRIPT_QUESTION: Record<ScriptTask, string> = {
  hp: 'How many hit points do I have, and any conditions?',
  items: 'What is in my pack?',
  coin: 'How much coin do I have?',
  slots: 'What spell slots, mana or limited uses do I have left?',
  spells: 'What spells do I know?',
  stats: 'What are my AC, speed, initiative and ability scores?',
  weave: 'How many weaves do I have left today, and what did I find on my Weaving bench?',
};

/** Script answers link names as [[id|Name]]; where links cannot be followed (Discord), the name alone. */
export const plainLinks = (text: string) => text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]|]+)\]\]/g, '$1');
