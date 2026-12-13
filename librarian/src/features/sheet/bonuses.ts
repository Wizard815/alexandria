// Skills and bonuses: every number a player adds to a d20 (ability checks, saving throws, the 18 skills,
// initiative) and the passive scores, each with where it comes from, so the sheet, the roll prompts and the
// assistants all read the same bonus.
//
// A row's total is built like this:
//   base   the ability modifier (the spell sheet's ability scores, else the imported Character's) plus the
//          proficiency bonus times the row's mark (none, half, proficient, expertise). A number the player typed on
//          the Stats module under the same label ("Arcana +7", "Initiative +3", "Passive Perception 15") takes the
//          base's place, so a sheet that only has typed numbers keeps working.
//   parts  bonuses the GM (or Minerva for the GM) puts on the character: from an item (only while they carry it),
//          an effect (a spell, a blessing), a condition (only while they have it), or a plain GM edit. Each adds or
//          takes away, or sets the row outright, and may give advantage or disadvantage.
//   rules  what the 5e conditions do on their own: Poisoned and Frightened give disadvantage on ability checks,
//          Exhaustion takes 2 per level from every d20 test (the 2014 rule is a world setting), Restrained gives
//          disadvantage on Dexterity saves, Paralyzed/Stunned/Unconscious/Petrified fail Strength and Dexterity saves.
//
// Proficiency marks start from the D&D Beyond import (the Character module's skills and saves); the GM can change
// any of them, and so can the player where they keep their own ability scores (spellPlayerStats). Every change is
// written to the sheet log.
import { type DB, all, one, run } from '../../core/db.ts';
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import { character } from '../spells/store.ts';
import { ABILITIES, type Ability } from '../spells/format.ts';
import { proficiency } from '../spells/study.ts';
import { logVitals, vitalsOf } from './vitals.ts';
import { ddbStats } from './ddb.ts';
import { getCalendar, getClock } from '../clock/api.ts';
import { formatDate } from '../clock/calendar.ts';

export const ABILITY_NAME: Record<Ability, string> = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
export const SKILLS: [string, string, Ability][] = [
  ['acrobatics', 'Acrobatics', 'dex'], ['animal-handling', 'Animal Handling', 'wis'], ['arcana', 'Arcana', 'int'], ['athletics', 'Athletics', 'str'],
  ['deception', 'Deception', 'cha'], ['history', 'History', 'int'], ['insight', 'Insight', 'wis'], ['intimidation', 'Intimidation', 'cha'],
  ['investigation', 'Investigation', 'int'], ['medicine', 'Medicine', 'wis'], ['nature', 'Nature', 'int'], ['perception', 'Perception', 'wis'],
  ['performance', 'Performance', 'cha'], ['persuasion', 'Persuasion', 'cha'], ['religion', 'Religion', 'int'], ['sleight-of-hand', 'Sleight of Hand', 'dex'],
  ['stealth', 'Stealth', 'dex'], ['survival', 'Survival', 'wis'],
];
/** The passive scores the sheet shows up front. */
export const MAIN_PASSIVES = ['perception', 'insight', 'investigation'];

export type Group = 'ability' | 'save' | 'skill' | 'initiative';
export type Mark = 'none' | 'half' | 'prof' | 'expert';
export const MARKS: Mark[] = ['none', 'half', 'prof', 'expert'];
const MARK_TIMES: Record<Mark, number> = { none: 0, half: 0.5, prof: 1, expert: 2 };
export type Roll = 'adv' | 'dis' | 'fail' | null;

export interface Row { key: string; label: string; group: Group; ability: Ability }
export const ROWS: Row[] = [
  ...ABILITIES.map((a): Row => ({ key: a, label: `${ABILITY_NAME[a]} check`, group: 'ability', ability: a })),
  ...ABILITIES.map((a): Row => ({ key: `save:${a}`, label: `${ABILITY_NAME[a]} save`, group: 'save', ability: a })),
  ...SKILLS.map(([key, label, ability]): Row => ({ key, label, group: 'skill', ability })),
  { key: 'initiative', label: 'Initiative', group: 'initiative', ability: 'dex' },
];

/** What a bonus can aim at: one row, a passive score, or a group of rows. */
export const GROUP_TARGETS: Record<string, string> = {
  all: 'every d20 test', checks: 'every ability check (skills and initiative too)', saves: 'every saving throw', skills: 'every skill',
  ...Object.fromEntries(ABILITIES.map((a) => [`uses:${a}`, `everything that uses ${ABILITY_NAME[a]}`])),
};
const PASSIVE_TARGETS = SKILLS.map(([k]) => `passive:${k}`);
export const isTarget = (t: string) => ROWS.some((r) => r.key === t) || t in GROUP_TARGETS || PASSIVE_TARGETS.includes(t);
export const targetLabel = (t: string) => ROWS.find((r) => r.key === t)?.label ?? GROUP_TARGETS[t] ?? (t.startsWith('passive:') ? `passive ${SKILLS.find(([k]) => `passive:${k}` === t)?.[1] ?? t.slice(8)}` : t);
/** Does a bonus on `target` reach this row (or, with `passive`, this row's passive score)? */
function reaches(target: string, row: Row, passive = false): boolean {
  if (target === row.key) return true;
  if (passive && target === `passive:${row.key}`) return true;
  if (target === 'all') return true;
  if (target === 'checks') return row.group !== 'save';
  if (target === 'saves') return row.group === 'save';
  if (target === 'skills') return row.group === 'skill';
  if (target === `uses:${row.ability}`) return true;
  return false;
}

export type Until = null | 'short' | 'long' | 'time';
export type Source = 'item' | 'effect' | 'condition' | 'gm' | 'feat' | 'background' | 'species' | 'class' | 'other';
export const SOURCES: Source[] = ['item', 'effect', 'condition', 'gm', 'feat', 'background', 'species', 'class', 'other'];
/** Part of how the character is built (a feat, their background, species or class, a third-party or homebrew option):
 *  the player may add these themselves where they keep their own scores. Items, effects, conditions and edits are the GM's. */
export const BUILD: Source[] = ['feat', 'background', 'species', 'class', 'other'];
const FROM_SOURCE: Record<string, Source> = { Species: 'species', Class: 'class', Background: 'background', Feat: 'feat', Item: 'item', Condition: 'condition' };
export interface Bonus {
  id: string; target: string; amount: number; mode: 'add' | 'set'; roll: Roll; source: Source; label: string;
  itemId: string | null; condition: string | null; note: string; by: string | null; at: string;
  /** How long it lasts: until removed (null), until the next short or long rest, until the next long rest, or until a
   *  time on the world clock (endsAt, in clock minutes; endsLabel is that date as the calendar writes it). */
  until: Until; endsAt: number | null; endsLabel?: string;
  /** The Compendium entry it comes from (a feat, a spell, a condition…), for its card on the sheet. */
  ref: string | null;
  /** Counts right now: an item's bonus only while they carry the item, a condition's only while they have it. */
  active: boolean; why?: string;
}
export interface Part { label: string; amount: number; roll: Roll; source: Source | 'rule' | 'stats' | 'ability' | 'proficiency'; set?: boolean; note?: string; bonusId?: string; target?: string }
export interface Line {
  key: string; label: string; group: Group; ability: Ability; mark: Mark; markFrom: 'gm' | 'import' | 'none';
  /** Where the proficiency comes from, when known: "Class", "Background: Sage", "Feat: Skilled"… */
  markWhy?: string;
  total: number | null; parts: Part[]; roll: Roll; notes: string[];
  /** 10 + the total (+5 advantage, -5 disadvantage), for skills. */
  passive?: number | null; passiveParts?: Part[];
}

export const BONUS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS sheet_bonuses (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    target TEXT NOT NULL,
    amount INTEGER NOT NULL DEFAULT 0,
    mode TEXT NOT NULL DEFAULT 'add' CHECK (mode IN ('add', 'set')),
    roll TEXT,
    source TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    item_id TEXT,
    condition TEXT,
    note TEXT NOT NULL DEFAULT '',
    until TEXT,
    ends_at INTEGER,
    ref TEXT,
    by_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sheet_bonuses_player ON sheet_bonuses (world_id, account_id);
  CREATE TABLE IF NOT EXISTS sheet_marks (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    key TEXT NOT NULL,
    mark TEXT NOT NULL,
    source TEXT,
    by_id TEXT,
    at TEXT NOT NULL,
    PRIMARY KEY (world_id, account_id, key)
  );
`;

const modOf = (score: number) => Math.floor((score - 10) / 2);
const signed = (n: number) => (n >= 0 ? `+${n}` : String(n));
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const parseNum = (v: unknown): number | null => { const m = /^\s*([-+]?)\s*(\d{1,3})\b/.exec(String(v ?? '').replace(/[−–]/g, '-')); return m ? Number(`${m[1] === '-' ? '-' : ''}${m[2]}`) : null; };

/** The 5e conditions' own effects on d20 tests. `exhaustion` is the world's rule year. */
export function conditionRules(conditions: string[], exhaustion: '2024' | '2014'): { target: string; amount: number; roll: Roll; label: string; note?: string }[] {
  const out: { target: string; amount: number; roll: Roll; label: string; note?: string }[] = [];
  for (const raw of conditions) {
    const c = norm(raw);
    const ex = /^exhaustion(?: level)? ?(\d)?$/.exec(c);
    if (ex) {
      const lv = Math.max(1, Math.min(6, Number(ex[1] ?? 1)));
      if (exhaustion === '2024') out.push({ target: 'all', amount: -2 * lv, roll: null, label: `Exhaustion ${lv}` });
      else {
        out.push({ target: 'checks', amount: 0, roll: 'dis', label: `Exhaustion ${lv}` });
        if (lv >= 3) out.push({ target: 'saves', amount: 0, roll: 'dis', label: `Exhaustion ${lv}` });
      }
      continue;
    }
    if (c === 'poisoned') out.push({ target: 'checks', amount: 0, roll: 'dis', label: 'Poisoned' });
    else if (c === 'frightened') out.push({ target: 'checks', amount: 0, roll: 'dis', label: 'Frightened', note: 'while the source of fear is in sight' });
    else if (c === 'restrained') out.push({ target: 'save:dex', amount: 0, roll: 'dis', label: 'Restrained' });
    else if (c === 'blinded') out.push({ target: 'perception', amount: 0, roll: null, label: 'Blinded', note: 'fails any check that needs sight' });
    else if (c === 'deafened') out.push({ target: 'perception', amount: 0, roll: null, label: 'Deafened', note: 'fails any check that needs hearing' });
    else if (['paralyzed', 'stunned', 'unconscious', 'petrified'].includes(c)) {
      const label = raw.trim().replace(/^./, (x) => x.toUpperCase());
      out.push({ target: 'save:str', amount: 0, roll: 'fail', label }, { target: 'save:dex', amount: 0, roll: 'fail', label });
    }
  }
  return out;
}

const sheetModules = (db: DB, w: string, a: string): any[] => {
  const m = parseJson<any[]>(one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', w, a)?.modules, []);
  return Array.isArray(m) ? m : [];
};

/** The bonuses the GM put on this character, each saying whether it counts right now. */
export function bonusRows(db: DB, w: string, a: string, conditions?: string[]): Bonus[] {
  const conds = new Set((conditions ?? vitalsOf(db, w, a).conditions).map(norm));
  let clock: number | null = null, def: any = null;
  const timed = () => { if (clock === null) { try { clock = getClock(db, w).minutes; def = getCalendar(db, w).definition; } catch { clock = Number.MAX_SAFE_INTEGER; } } };
  return all<any>(db, 'SELECT * FROM sheet_bonuses WHERE world_id = ? AND account_id = ? ORDER BY created_at, rowid', w, a).map((x): Bonus => {
    let active = true, why: string | undefined;
    if (x.source === 'item' && x.item_id) {
      const it = one<any>(db, "SELECT qty, owner, status FROM items WHERE id = ? AND world_id = ?", x.item_id, w);
      if (!it || it.owner !== a || Number(it.qty) <= 0 || (it.status && it.status !== 'approved')) { active = false; why = 'not carrying it'; }
    }
    if (x.source === 'condition' && x.condition && !conds.has(norm(x.condition)) && !(norm(x.condition) === 'exhaustion' && [...conds].some((c) => c.startsWith('exhaustion')))) { active = false; why = `not ${x.condition} now`; }
    let endsLabel: string | undefined;
    if (x.until === 'time' && x.ends_at !== null) {
      timed();
      try { endsLabel = def ? formatDate(def, x.ends_at) : undefined; } catch { endsLabel = undefined; }
      if (clock! >= x.ends_at) { active = false; why = 'its time ran out'; }
    }
    return { ref: x.ref ?? null, until: ['short', 'long', 'time'].includes(x.until) ? x.until : null, endsAt: x.ends_at ?? null, ...(endsLabel ? { endsLabel } : {}), id: x.id, target: x.target, amount: x.amount, mode: x.mode === 'set' ? 'set' : 'add', roll: ['adv', 'dis', 'fail'].includes(x.roll) ? x.roll : null, source: x.source, label: x.label, itemId: x.item_id, condition: x.condition, note: x.note, by: x.by_id, at: x.created_at, active, ...(why ? { why } : {}) };
  });
}

/** Combine advantage and disadvantage the 5e way: one of each cancels; a fail wins over both. */
const rollOf = (parts: Part[]): Roll => {
  if (parts.some((p) => p.roll === 'fail')) return 'fail';
  const adv = parts.some((p) => p.roll === 'adv'), dis = parts.some((p) => p.roll === 'dis');
  return adv && !dis ? 'adv' : dis && !adv ? 'dis' : null;
};

export interface Sheet {
  level: number | null; proficiency: number;
  abilities: Record<Ability, { score: number | null; mod: number | null }>;
  lines: Line[]; bonuses: Bonus[]; conditions: string[]; exhaustionRule: '2024' | '2014';
}

/** Every row's total with its parts. `settings` gives the exhaustion rule (sheetExhaustion). */
export function bonusSheet(db: DB, w: string, a: string, settings?: any): Sheet {
  settings ??= parseJson<any>(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', w)?.settings, {});
  const mods = sheetModules(db, w, a);
  const ch = mods.find((m) => m?.type === 'character')?.data ?? null;
  const stats: { label: string; value: string }[] = (mods.find((m) => m?.type === 'stats')?.data?.entries ?? []).filter((e: any) => e && String(e.value ?? '').trim());
  let c: ReturnType<typeof character> | null = null;
  try { c = character(db, w, a); } catch { c = null; }
  const level = c?.level ?? (Number.isInteger(ch?.level) ? ch.level : null);
  const typedProf = parseNum(stats.find((e) => norm(e.label) === 'proficiency' || norm(e.label) === 'proficiency bonus')?.value);
  const prof = typedProf ?? (Number.isInteger(ch?.prof) && ch.prof > 0 ? ch.prof : proficiency(level));
  const abilities = {} as Sheet['abilities'];
  for (const k of ABILITIES) {
    const score = typeof c?.abilities?.[k] === 'number' ? c!.abilities[k]! : Number.isInteger(ch?.abilities?.[k]) ? ch.abilities[k] : null;
    abilities[k] = { score, mod: score === null ? null : modOf(score) };
  }
  // Proficiency marks: the GM's (or the player's) own, else what the import says.
  const ownRows = all<any>(db, 'SELECT key, mark, source FROM sheet_marks WHERE world_id = ? AND account_id = ?', w, a);
  const own = new Map(ownRows.map((x) => [x.key, x.mark as Mark]));
  const ownWhy = new Map(ownRows.filter((x) => x.source).map((x) => [x.key, String(x.source)]));
  // A newer import knows where each bonus comes from (rollBonuses); then the numbers it copied onto the Stats module
  // are its own totals, not something the player typed, and the rows are built from the parts instead.
  const detailed = Array.isArray(ch?.rollBonuses);
  const copied = detailed ? (() => { try { return ddbStats(ch); } catch { return {} as Record<string, string>; } })() : {};
  const halfRows: string[] = detailed && Array.isArray(ch.halfProf) ? ch.halfProf : [];
  const imported = (r: Row): Mark => {
    if (!ch) return 'none';
    if (r.group !== 'save' && halfRows.some((t) => reaches(t, r))) { const full = r.group === 'skill' && (Array.isArray(ch.skills) ? ch.skills : []).some((x: any) => norm(x?.name) === norm(r.label)); if (!full) return 'half'; }
    if (r.group === 'save') return (Array.isArray(ch.saves) && ch.saves.includes(r.ability)) ? 'prof' : 'none';
    if (r.group === 'skill') { const s = (Array.isArray(ch.skills) ? ch.skills : []).find((x: any) => norm(x?.name) === norm(r.label) || norm(x?.name) === r.key.replace(/-/g, ' ')); return s ? (s.expertise ? 'expert' : 'prof') : 'none'; }
    return 'none';
  };
  const v = vitalsOf(db, w, a);
  const exhaustionRule: '2024' | '2014' = settings?.sheetExhaustion === '2014' ? '2014' : '2024';
  const rules = conditionRules(v.conditions, exhaustionRule);
  const bonuses = bonusRows(db, w, a, v.conditions);
  const typed = (labels: string[]) => {
    const want = labels.map(norm);
    const e = stats.find((x) => want.includes(norm(x.label)));
    if (!e) return null;
    if (detailed && Object.entries(copied).some(([k, val]) => norm(k) === norm(e.label) && String(val).trim() === String(e.value).trim())) return null;
    return parseNum(e.value);
  };
  const fromImport = (detailed ? ch.rollBonuses : []) as { target: string; amount: number; roll: Roll; from: string; label: string }[];

  const lines = ROWS.map((r): Line => {
    const mark: Mark = own.get(r.key) ?? imported(r);
    const markFrom = own.has(r.key) ? 'gm' : mark !== 'none' ? 'import' : 'none';
    const markWhy = own.has(r.key) ? ownWhy.get(r.key) : mark !== 'none' ? (ch?.profFrom?.[r.key] ?? (mark === 'half' ? 'Half proficiency on checks' : undefined)) : undefined;
    const parts: Part[] = [];
    const notes: string[] = [];
    const am = abilities[r.ability].mod;
    const ab3 = r.ability.toUpperCase();
    const typedLabels = r.group === 'skill' ? [r.label] : r.group === 'save' ? [`${ABILITY_NAME[r.ability]} save`, `${ab3} save`, `${ABILITY_NAME[r.ability]} saving throw`]
      : r.group === 'initiative' ? ['Initiative', 'Init'] : [`${ABILITY_NAME[r.ability]} check`, `${ab3} check`];
    let fromStats = typed(typedLabels);
    // The import's initiative counts like a typed one (D&D Beyond adds Alert, Jack of All Trades…).
    if (fromStats === null && !detailed && r.group === 'initiative' && Number.isInteger(ch?.initiative) && !(am !== null && ch.initiative === am)) fromStats = ch.initiative;
    let known = true;
    if (fromStats !== null) parts.push({ label: 'From your Stats', amount: fromStats, roll: null, source: 'stats' });
    else {
      if (am !== null) parts.push({ label: `${ABILITY_NAME[r.ability]} ${abilities[r.ability].score}`, amount: am, roll: null, source: 'ability' });
      else known = false;
      const times = MARK_TIMES[mark];
      if (times) parts.push({ label: `${mark === 'expert' ? 'Expertise' : mark === 'half' ? 'Half proficiency' : 'Proficient'}${markWhy ? ` (${markWhy})` : ''}`, amount: Math.floor(prof * times), roll: null, source: 'proficiency' });
    }
    // What the imported character's feats, background, species, class and items add (D&D Beyond's own modifiers).
    // A typed Stats number already holds them, so they only count on a row built from its parts.
    if (fromStats === null) for (const x of fromImport) if (reaches(x.target, r)) parts.push({ label: x.label || x.from, amount: x.amount, roll: x.roll, source: FROM_SOURCE[x.from] ?? 'other', target: x.target, note: `${x.from}, from the import` });
    for (const x of rules) if (reaches(x.target, r)) { parts.push({ label: x.label, amount: x.amount, roll: x.roll, source: 'rule', target: x.target, ...(x.note ? { note: x.note } : {}) }); if (x.note) notes.push(`${x.label}: ${x.note}`); }
    let set: number | null = null;
    for (const b of bonuses) {
      if (!b.active || !reaches(b.target, r)) continue;
      if (b.mode === 'set') { set = b.amount; parts.push({ label: b.label || 'Set by the GM', amount: b.amount, roll: b.roll, source: b.source, set: true, bonusId: b.id, target: b.target, ...(b.note ? { note: b.note } : {}) }); continue; }
      parts.push({ label: b.label || 'GM bonus', amount: b.amount, roll: b.roll, source: b.source, bonusId: b.id, target: b.target, ...(b.note ? { note: b.note } : {}) });
      if (b.note) notes.push(`${b.label || 'GM bonus'}: ${b.note}`);
    }
    const roll = rollOf(parts);
    const sum = parts.filter((p) => !p.set).reduce((s, p) => s + p.amount, 0);
    // "Set" is the GM's final word on the base; the rest (conditions, effects) still apply on top of it.
    const total = set !== null ? set + parts.filter((p) => !p.set && !['stats', 'ability', 'proficiency'].includes(p.source)).reduce((s, p) => s + p.amount, 0)
      : known || parts.length > 0 ? sum : null;
    const line: Line = { key: r.key, label: r.label, group: r.group, ability: r.ability, mark, markFrom, ...(markWhy ? { markWhy } : {}), total: known || set !== null || fromStats !== null ? total : null, parts, roll, notes };
    if (r.group === 'skill') {
      const typedPassive = typed([`Passive ${r.label}`]) ?? (!detailed && MAIN_PASSIVES.includes(r.key) && Number.isInteger(ch?.[`passive${r.label}`]) ? ch[`passive${r.label}`] : null);
      const pp: Part[] = [];
      for (const x of fromImport) if (x.target === `passive:${r.key}`) pp.push({ label: x.label || x.from, amount: x.amount, roll: null, source: FROM_SOURCE[x.from] ?? 'other' });
      for (const b of bonuses) if (b.active && b.target === `passive:${r.key}`) pp.push({ label: b.label || 'GM bonus', amount: b.amount, roll: null, source: b.source, bonusId: b.id, ...(b.mode === 'set' ? { set: true } : {}) });
      const setP = pp.find((p) => p.set);
      const extra = pp.filter((p) => !p.set).reduce((s, p) => s + p.amount, 0);
      const advDis = roll === 'adv' ? 5 : roll === 'dis' ? -5 : 0;
      // A typed passive already counts the character's own numbers; this world's bonuses (items, effects, conditions) still add.
      const world = parts.filter((p) => !['stats', 'ability', 'proficiency'].includes(p.source) && !p.set).reduce((s, p) => s + p.amount, 0);
      line.passive = setP ? setP.amount + extra : typedPassive !== null ? typedPassive + world + extra + advDis : line.total === null ? null : 10 + line.total + extra + advDis;
      line.passiveParts = [...(typedPassive !== null && !setP ? [{ label: `Passive ${r.label} from your Stats`, amount: typedPassive, roll: null, source: 'stats' as const }] : []), ...pp,
        ...(advDis ? [{ label: roll === 'adv' ? 'Advantage' : 'Disadvantage', amount: advDis, roll: null, source: 'rule' as const }] : [])];
    }
    return line;
  });
  return { level, proficiency: prof, abilities, lines, bonuses, conditions: v.conditions, exhaustionRule };
}

/** Finds the row a name means: "Arcana", "Dexterity", "DEX save", "Strength (Athletics)", "initiative", "wis saving throw". */
export function rowFor(name: string): Row | null {
  let q = norm(name).replace(/\bsaving throw\b/, 'save').replace(/\bcheck\b/, '').trim();
  const paren = /\(([^)]+)\)/.exec(name);
  if (paren) { const inner = rowFor(paren[1]); if (inner) return inner; }
  if (/^init(iative)?$/.test(q)) return ROWS.find((r) => r.key === 'initiative')!;
  const save = /\bsave\b/.test(q);
  q = q.replace(/\bsave\b/, '').trim();
  const ab = ABILITIES.find((k) => q === k || q === norm(ABILITY_NAME[k]));
  if (ab) return ROWS.find((r) => r.key === (save ? `save:${ab}` : ab))!;
  const sk = SKILLS.find(([k, label]) => q === norm(label) || q === k.replace(/-/g, ' '));
  if (sk) return ROWS.find((r) => r.key === sk[0])!;
  return null;
}

/** One row's total for a roll prompt or a check, or null when the sheet does not know it. */
export function bonusOf(db: DB, w: string, a: string, name: string, settings?: any): { total: number | null; roll: Roll; line: Line } | null {
  const r = rowFor(name);
  if (!r) return null;
  const line = bonusSheet(db, w, a, settings).lines.find((l) => l.key === r.key)!;
  return { total: line.total, roll: line.roll, line };
}
/** A passive score (Perception, Insight…), or null when unknown. */
export function passiveScore(db: DB, w: string, a: string, skill: string, settings?: any): number | null {
  const r = rowFor(skill);
  if (!r || r.group !== 'skill') return null;
  return bonusSheet(db, w, a, settings).lines.find((l) => l.key === r.key)?.passive ?? null;
}

/** One line a person reads: "Stealth +7 (DEX +3, proficient +2, Cloak of Elvenkind +2), advantage". */
export function explain(l: Line, passive = false): string {
  const ps = passive ? (l.passiveParts ?? []) : l.parts;
  const bits = ps.map((p) => `${p.label}${p.amount || (!p.roll && !p.note) || ['ability', 'proficiency', 'stats'].includes(p.source) ? ` ${p.set ? '= ' : ''}${signed(p.amount)}` : ''}${p.roll === 'adv' ? ' (advantage)' : p.roll === 'dis' ? ' (disadvantage)' : p.roll === 'fail' ? ' (fails)' : ''}${p.note ? ` (${p.note})` : ''}`);
  const total = passive ? (l.passive === null || l.passive === undefined ? '?' : String(l.passive)) : l.total === null ? '?' : signed(l.total);
  const roll = !passive && l.roll ? (l.roll === 'adv' ? ', advantage' : l.roll === 'dis' ? ', disadvantage' : ', automatic fail') : '';
  return `${passive ? `Passive ${l.label}` : l.label} ${total}${bits.length ? ` (${bits.join(', ')})` : ''}${roll}`;
}

/** The text an assistant reads: every row in short, with the parts of any that are more than ability + proficiency. */
export function bonusText(s: Sheet, maxRows = 24): string {
  const short = (l: Line) => `${l.label.replace(/ check$/, '')} ${l.total === null ? '?' : signed(l.total)}${l.mark === 'expert' ? '**' : l.mark === 'prof' ? '*' : ''}${l.roll === 'adv' ? ' (adv)' : l.roll === 'dis' ? ' (dis)' : l.roll === 'fail' ? ' (fails)' : ''}`;
  const by = (g: Group) => s.lines.filter((l) => l.group === g).map(short).join(', ');
  const passives = s.lines.filter((l) => MAIN_PASSIVES.includes(l.key)).map((l) => `${l.label} ${l.passive ?? '?'}`).join(', ');
  // Effects on a group of rows (every d20 test, all saves…) are said once; rows with their own parts get a line each.
  const groups = new Map<string, string>();
  for (const l of s.lines) for (const p of l.parts) if (p.target && !ROWS.some((r) => r.key === p.target)) groups.set(`${p.label}|${p.target}`, `${p.label}: ${p.set ? 'set to ' : ''}${p.amount ? signed(p.amount) : ''}${p.roll ? ` ${p.roll === 'adv' ? 'advantage' : p.roll === 'dis' ? 'disadvantage' : 'fails'}` : ''} on ${targetLabel(p.target)}${p.note ? ` (${p.note})` : ''}`.replace(/: +/, ': '));
  const odd = s.lines.filter((l) => l.parts.some((p) => p.target && ROWS.some((r) => r.key === p.target)) || l.parts.some((p) => p.source === 'stats'));
  return [
    `Proficiency +${s.proficiency}${s.level ? ` (level ${s.level})` : ''}. * proficient, ** expertise.`,
    `Checks: ${by('ability')}. Initiative ${s.lines.find((l) => l.key === 'initiative')?.total ?? '?'}.`,
    `Saves: ${by('save')}.`, `Skills: ${by('skill')}.`, `Passive: ${passives}.`,
    ...(groups.size ? [`In play on many rolls: ${[...groups.values()].join('; ')}.`] : []),
    ...(odd.length ? ['Rows with their own bonuses:', ...odd.slice(0, maxRows).map((l) => `- ${explain(l)}`)] : []),
    ...(s.bonuses.some((b) => !b.active) ? [`Not counting now: ${s.bonuses.filter((b) => !b.active).map((b) => `${b.label || targetLabel(b.target)} (${b.why})`).join('; ')}.`] : []),
  ].join('\n');
}

// ---- changes (the routes check who may make them) ----

const txt = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export interface BonusInput { ref?: unknown; until?: unknown; minutes?: unknown; target?: unknown; amount?: unknown; mode?: unknown; roll?: unknown; source?: unknown; label?: unknown; itemId?: unknown; item?: unknown; condition?: unknown; note?: unknown }

/** Reads a bonus from a request (or a tool call). `item` may name one of their items instead of its id. */
export function cleanBonus(db: DB, w: string, a: string, b: BonusInput, prev?: Bonus): Omit<Bonus, 'id' | 'by' | 'at' | 'active' | 'why' | 'endsLabel'> {
  let target = b.target === undefined ? prev?.target ?? '' : String(b.target).trim();
  if (target && !isTarget(target)) { const r = rowFor(target); if (r) target = r.key; else if (/^passive /i.test(target) && rowFor(target.slice(8))) target = `passive:${rowFor(target.slice(8))!.key}`; }
  if (!isTarget(target)) throw new HttpError(400, `target must be a skill, ability, save, initiative, passive:<skill> or one of ${Object.keys(GROUP_TARGETS).join(', ')}`);
  const amount = b.amount === undefined ? prev?.amount ?? 0 : Number(b.amount);
  if (!Number.isInteger(amount) || amount < -30 || amount > 30) throw new HttpError(400, 'amount must be a whole number from -30 to 30');
  const mode = b.mode === undefined ? prev?.mode ?? 'add' : b.mode;
  if (mode !== 'add' && mode !== 'set') throw new HttpError(400, 'mode must be add or set');
  const roll = b.roll === undefined ? prev?.roll ?? null : b.roll === '' || b.roll === null || b.roll === 'none' ? null : b.roll;
  if (roll !== null && !['adv', 'dis', 'fail'].includes(roll as string)) throw new HttpError(400, 'roll must be adv, dis, fail or none');
  const source = (b.source === undefined ? prev?.source ?? 'gm' : b.source) as Source;
  if (!SOURCES.includes(source)) throw new HttpError(400, `source must be one of ${SOURCES.join(', ')}`);
  let itemId: string | null = source !== 'item' ? null : b.itemId !== undefined ? txt(b.itemId, 60) || null : prev?.itemId ?? null;
  let label = b.label === undefined ? prev?.label ?? '' : txt(b.label, 60);
  if (source === 'item' && !itemId && b.item !== undefined) {
    const hits = all<any>(db, "SELECT id, name FROM items WHERE world_id = ? AND owner = ? AND lower(name) LIKE ?", w, a, `%${txt(b.item, 80).toLowerCase()}%`);
    if (hits.length !== 1) throw new HttpError(400, hits.length ? `More than one item matches: ${hits.slice(0, 5).map((h) => h.name).join(', ')}` : 'They carry no item by that name');
    itemId = hits[0].id;
  }
  if (source === 'item') {
    const it = itemId ? one<any>(db, 'SELECT name, owner FROM items WHERE id = ? AND world_id = ?', itemId, w) : null;
    if (!it || it.owner !== a) throw new HttpError(400, 'Pick one of their own items');
    if (!label) label = it.name;
  }
  const condition = source !== 'condition' ? null : b.condition !== undefined ? txt(b.condition, 40) || null : prev?.condition ?? null;
  if (source === 'condition' && !condition) throw new HttpError(400, 'Name the condition it comes with');
  if (source === 'condition' && !label) label = condition!;
  if (!amount && !roll && mode === 'add') throw new HttpError(400, 'Give an amount, or advantage or disadvantage');
  // How long: until removed, the next rest, or a while on the world clock (minutes from now).
  const until = (b.until === undefined ? prev?.until ?? null : b.until === '' || b.until === 'none' || b.until === null ? null : b.until) as Until;
  if (until !== null && !['short', 'long', 'time'].includes(until)) throw new HttpError(400, 'until must be none, short, long or time');
  let endsAt: number | null = until === 'time' ? prev?.until === 'time' ? prev.endsAt : null : null;
  if (until === 'time' && b.minutes !== undefined) {
    const m = Number(b.minutes);
    if (!Number.isInteger(m) || m < 1 || m > 525_600 * 10) throw new HttpError(400, 'minutes must be a whole number of minutes (1 or more)');
    endsAt = getClock(db, w).minutes + m;
  }
  if (until === 'time' && endsAt === null) throw new HttpError(400, 'Say how long it lasts (minutes)');
  const ref = b.ref === undefined ? prev?.ref ?? null : typeof b.ref === 'string' && /^[\w:.\-/]{1,160}$/.test(b.ref) ? b.ref : null;
  return { ref, until, endsAt, target, amount, mode, roll: roll as Roll, source, label, itemId, condition, note: b.note === undefined ? prev?.note ?? '' : txt(b.note, 200) };
}

const describe = (x: { target: string; amount: number; mode: string; roll: Roll; label: string; until?: Until }) =>
  `${x.label ? `${x.label}: ` : ''}${targetLabel(x.target)} ${x.mode === 'set' ? `set to ${signed(x.amount)}` : x.amount ? signed(x.amount) : ''}${x.roll ? ` ${x.roll === 'adv' ? 'advantage' : x.roll === 'dis' ? 'disadvantage' : 'fails'}` : ''}${x.until === 'short' ? ' until a rest' : x.until === 'long' ? ' until a long rest' : x.until === 'time' ? ' for a while' : ''}`.replace(/\s+/g, ' ').trim();

export function addBonus(db: DB, w: string, a: string, b: BonusInput, by: string, source: 'gm' | 'sheet'): string {
  if ((one<any>(db, 'SELECT COUNT(*) n FROM sheet_bonuses WHERE world_id = ? AND account_id = ?', w, a)?.n ?? 0) >= 60) throw new HttpError(400, 'A character holds at most 60 bonuses; remove some first');
  const x = cleanBonus(db, w, a, b);
  const bid = id('sbn_');
  run(db, 'INSERT INTO sheet_bonuses (id, world_id, account_id, target, amount, mode, roll, source, label, item_id, condition, note, until, ends_at, ref, by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    bid, w, a, x.target, x.amount, x.mode, x.roll, x.source, x.label, x.itemId, x.condition, x.note, x.until, x.endsAt, x.ref, by, now());
  logVitals(db, w, a, 'bonus', null, x.amount, `Added ${describe(x)}${x.note ? ` (${x.note})` : ''}`, source, by);
  return bid;
}
export function changeBonus(db: DB, w: string, a: string, bid: string, b: BonusInput, by: string, source: 'gm' | 'sheet') {
  const prev = bonusRows(db, w, a).find((x) => x.id === bid);
  if (!prev) throw new HttpError(404, 'Bonus not found');
  const x = cleanBonus(db, w, a, b, prev);
  run(db, 'UPDATE sheet_bonuses SET target = ?, amount = ?, mode = ?, roll = ?, source = ?, label = ?, item_id = ?, condition = ?, note = ?, until = ?, ends_at = ?, ref = ? WHERE id = ?',
    x.target, x.amount, x.mode, x.roll, x.source, x.label, x.itemId, x.condition, x.note, x.until, x.endsAt, x.ref, bid);
  logVitals(db, w, a, 'bonus', prev.amount, x.amount, `Changed ${describe(prev)} → ${describe(x)}`, source, by);
}
export function removeBonus(db: DB, w: string, a: string, bid: string, by: string, source: 'gm' | 'sheet') {
  const prev = bonusRows(db, w, a).find((x) => x.id === bid);
  if (!prev) throw new HttpError(404, 'Bonus not found');
  run(db, 'DELETE FROM sheet_bonuses WHERE id = ?', bid);
  logVitals(db, w, a, 'bonus', prev.amount, null, `Removed ${describe(prev)}`, source, by);
}
/** Set (or with null, clear back to the import's) the proficiency mark of one row. */
export function setMark(db: DB, w: string, a: string, key: string, mark: unknown, by: string, source: 'gm' | 'sheet', why?: unknown) {
  const r = ROWS.find((x) => x.key === key) ?? rowFor(key);
  if (!r || r.group === 'ability') throw new HttpError(400, 'Proficiency goes on a skill, a save or initiative');
  if (mark !== null && !MARKS.includes(mark as Mark)) throw new HttpError(400, 'mark must be none, half, prof, expert, or null to go back to the import');
  const before = one<any>(db, 'SELECT mark FROM sheet_marks WHERE world_id = ? AND account_id = ? AND key = ?', w, a, r.key)?.mark ?? null;
  if (mark === null) run(db, 'DELETE FROM sheet_marks WHERE world_id = ? AND account_id = ? AND key = ?', w, a, r.key);
  else run(db, `INSERT INTO sheet_marks (world_id, account_id, key, mark, source, by_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (world_id, account_id, key) DO UPDATE SET mark = excluded.mark, source = excluded.source, by_id = excluded.by_id, at = excluded.at`, w, a, r.key, mark, txt(why, 60) || null, by, now());
  const word = (m: string | null) => (m === null ? 'from the import' : m === 'prof' ? 'proficient' : m === 'expert' ? 'expertise' : m === 'half' ? 'half proficiency' : 'not proficient');
  if (before !== mark || why) logVitals(db, w, a, 'bonus', null, null, `${r.label}: ${word(before)} → ${word(mark as string | null)}${txt(why, 60) ? ` (${txt(why, 60)})` : ''}`, source, by);
  return r.key;
}

/**
 * Bonuses that run out: a rest ends the ones that last "until a rest" (any rest) or "until a long rest" (a long one),
 * and the world clock passing a bonus's end time ends that one. Each is removed and logged. Returns the players changed.
 */
export function expireBonuses(db: DB, w: string, event: { rest?: 'short' | 'long'; clock?: number }): string[] {
  let rows: any[] = [];
  try {
    if (event.rest) rows = all<any>(db, `SELECT * FROM sheet_bonuses WHERE world_id = ? AND (until = 'short'${event.rest === 'long' ? " OR until = 'long'" : ''})`, w);
    else if (event.clock !== undefined) rows = all<any>(db, "SELECT * FROM sheet_bonuses WHERE world_id = ? AND until = 'time' AND ends_at IS NOT NULL AND ends_at <= ?", w, event.clock);
  } catch { return []; }
  for (const x of rows) {
    run(db, 'DELETE FROM sheet_bonuses WHERE id = ?', x.id);
    const why = event.rest ? (event.rest === 'long' ? 'the long rest' : 'the short rest') : 'its time ran out on the clock';
    logVitals(db, w, x.account_id, 'bonus', x.amount, null, `Ended (${why}): ${describe({ ...x, roll: x.roll ?? null, until: null })}`, 'gm', null);
  }
  return [...new Set(rows.map((x) => x.account_id as string))];
}
