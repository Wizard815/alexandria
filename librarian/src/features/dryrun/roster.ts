// Battle simulator: turns what Alexandria already knows into units for arena.ts. A creature comes from its stat block
// (the Compendium's structured data, or the text of a page); a hero from the player's sheet, known spells and the combat
// tracker. Whatever is missing is filled with a usual number for the level, and every guess is listed in `notes`, so
// the GM sees what to check before trusting the odds.
import { all, type DB, one } from '../../core/db.ts';
import { featureSetting, type WorldSettings } from '../../core/policy.ts';
import { parseActions } from '../active/turns.ts';
import { dexModifier, findMonster } from '../modules/search.ts';
import { bonusSheet } from '../sheet/bonuses.ts';
import { DEFAULT_MODULES } from '../sheet/modules.ts';
import { vitalsOf } from '../sheet/vitals.ts';
import type { Spell } from '../spells/format.ts';
import { DEFAULT_COSTS } from '../spells/mana.ts';
import { character, findSpell, knownRows, spellById } from '../spells/store.ts';
import { parseJson } from '../../core/util.ts';
import { averageDice, type Ability, type Hurt, type Power, type Unit } from './arena.ts';
import { crForHp, pcFrom } from './sim.ts';
import { crRow } from '../generators/cr.ts';

export interface Made { unit: Unit; notes: string[] }

const ABILITIES: Ability[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const DAMAGE = ['acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic', 'piercing', 'poison', 'psychic', 'radiant', 'slashing', 'thunder'];
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const modOf = (score: number) => Math.floor((score - 10) / 2);
const abilityOf = (s: string | null | undefined): Ability | undefined => ABILITIES.find((a) => String(s ?? '').toLowerCase().startsWith(a));
const minus = (s: string) => s.replace(/[−–]/g, '-');

/** Every "13 (1d10 + 8) Slashing damage" in a text, and plain "5d6 fire damage" when there is none. */
export function damageIn(text: string): Hurt[] {
  const t = minus(text.replace(/[*_`]/g, ''));
  const out: Hurt[] = [];
  const add = (dice: string, type: string) => { if (DAMAGE.includes(type.toLowerCase()) && out.length < 4) out.push({ dice: dice.replace(/\s+/g, ''), type: type.toLowerCase() }); };
  for (const m of t.matchAll(/\d+\s*\((\d+d\d+(?:\s*[+-]\s*\d+)?)\)\s*([a-z]+)\s+damage(\s+if\b)?/gi)) if (!m[3]) add(m[1], m[2]);
  if (!out.length) { const m = /(\d+d\d+(?:\s*[+-]\s*\d+)?)\s+([a-z]+)\s+damage/i.exec(t) ?? /\bHit:\s*(\d+)\s+([a-z]+)\s+damage/i.exec(t); if (m) add(m[1], m[2]); }
  return out;
}

const AREA = /(\d+)[- ](?:foot|feet|ft\.?)[- ]?(?:long |radius |wide )?(radius|cone|line|cube|sphere|emanation)/i;
/** The radius that stands in for an area: a cone or a cube reaches half its length around its middle. */
function areaOf(text: string): { radius: number; reach: number } | null {
  const m = AREA.exec(text.replace(/-radius/i, ' radius'));
  if (!m) return null;
  const n = Number(m[1]), kind = m[2].toLowerCase();
  if (kind === 'line') return { radius: 10, reach: n };
  if (kind === 'cone' || kind === 'cube') return { radius: Math.max(5, Math.round(n / 2)), reach: n };
  return { radius: n, reach: 0 };
}

/** What a failed save or a hit does to a turn, for the few conditions the simulator plays. */
function conditionIn(text: string): Power['condition'] | undefined {
  if (/\b(paralyzed|stunned|incapacitated|petrified)\b/i.test(text)) return 'stunned';
  if (/\b(restrained|grappled)\b/i.test(text)) return 'restrained';
  return undefined;
}

// ---- creatures ----

const SIZE: Record<string, number> = { tiny: 1, small: 1, medium: 1, large: 2, huge: 3, gargantuan: 4 };
const num = (v: unknown): number | undefined => { const n = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10); return Number.isFinite(n) ? n : undefined; };
const entries = (v: unknown): { name: string; text: string }[] => (Array.isArray(v) ? v.filter((x) => x?.name).map((x) => ({ name: String(x.name), text: String(x.text ?? '') })) : []);
/** A "### Legendary Actions" section of a stat block page. */
function sectionOf(text: string, title: string): { name: string; text: string }[] {
  const sec = new RegExp(`^#{2,4}\\s*${title}\\s*$([\\s\\S]*?)(?=^#{2,4}\\s|$(?![\\s\\S]))`, 'im').exec(text)?.[1] ?? '';
  return [...sec.matchAll(/^\s*\*{2,3}([^*\n]{2,60}?)\.?\*{2,3}\.?\s*(.+)$/gm)].map((m) => ({ name: m[1], text: m[2] }));
}
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(',') : []).flatMap((s) => (/nonmagical|aren't|not magical/i.test(s) ? [] : s.toLowerCase().match(/[a-z]+/g) ?? [])).filter((s) => DAMAGE.includes(s));
const lineOf = (text: string, label: string) => new RegExp(`\\*{0,2}${label}\\*{0,2}[:\\s]+([^\\n]+)`, 'i').exec(text)?.[1] ?? '';

const crIn = (md: string): number | null => { const m = /\*{0,2}(?:CR|Challenge(?: Rating)?)\*{0,2}[:\s]+(\d+)(?:\/(\d+))?/i.exec(md); return m ? Number(m[1]) / Number(m[2] ?? 1) : null; };

/** A unit from a stat block: `data` is the Compendium's structured form when there is one. */
export function creatureFrom(name: string, text: string, data: any, o: { id?: string; hp?: number; ac?: number; dex?: number | null; spells?: (name: string) => Spell | null } = {}): Made {
  const notes: string[] = [];
  const md = minus(text);
  const hp = o.hp ?? num(data?.hp) ?? num(/\*{0,2}(?:HP|Hit Points)\*{0,2}[:\s]+(\d+)/i.exec(md)?.[1]);
  const row = crRow(typeof data?.cr === 'number' ? data.cr : crIn(md) ?? crForHp(hp ?? 30));
  const ac = o.ac ?? num(data?.ac) ?? num(/\*{0,2}(?:AC|Armor Class)\*{0,2}[:\s]+(\d+)/i.exec(md)?.[1]);
  if (hp === undefined) notes.push(`No hit points in the stat block: ${row.hp} from its challenge rating`);
  if (ac === undefined) notes.push(`No AC in the stat block: ${row.ac} from its challenge rating`);

  const scores: Partial<Record<Ability, number>> = {};
  const cells = /^\|\s*(\d+[^|]*\|[^\n]*)$/m.exec(md)?.[1].split('|').map((c) => num(c)) ?? [];
  ABILITIES.forEach((a, i) => { const s = num(data?.abilities?.[a]) ?? cells[i]; if (s !== undefined) scores[a] = s; });
  const saves: Partial<Record<Ability, number>> = {};
  for (const a of ABILITIES) if (scores[a] !== undefined) saves[a] = modOf(scores[a]!);
  const typed = data?.savingThrows && typeof data.savingThrows === 'object' ? Object.entries(data.savingThrows) : [...lineOf(md, 'Saving Throws').matchAll(/\b([a-z]{3})[a-z]*\s*([+-]\d+)/gi)].map((m) => [m[1], m[2]]);
  for (const [k, v] of typed as [string, unknown][]) { const a = abilityOf(k), n = num(v); if (a && n !== undefined) saves[a] = n; }

  const speedText = typeof data?.speed === 'object' && data.speed ? Object.entries(data.speed).map(([k, v]) => `${k} ${v}`).join(', ') : lineOf(md, 'Speed');
  const flies = /\bfly\s*(\d+)/i.exec(speedText);
  const walks = num(/(?:walk\s*)?(\d+)/i.exec(speedText)?.[1]);
  const traits = [...entries(data?.traits), ...(data ? [] : sectionOf(md, 'Traits'))];
  const trait = (re: RegExp) => traits.find((t) => re.test(t.name)) ?? (data ? undefined : re.exec(md) ? { name: re.source, text: md } : undefined);

  const sized = /\b(tiny|small|medium|large|huge|gargantuan)\b/i.exec(String(data?.size ?? md.slice(0, 200)))?.[1]?.toLowerCase() ?? 'medium';
  const unit: Unit = {
    id: o.id ?? 'foe', name, side: 'foe', ac: ac ?? row.ac, hp: hp ?? row.hp, speed: Math.max(walks ?? 30, Number(flies?.[1] ?? 0)), size: SIZE[sized] ?? 1,
    init: o.dex ?? (scores.dex !== undefined ? modOf(scores.dex) : 0), saves, powers: [], style: { target: 'nearest' },
  };
  if (flies) unit.fly = true;
  const imm = data ? list(data.immunities) : list(lineOf(md, 'Damage Immunities') || lineOf(md, 'Immunities'));
  const res = data ? list(data.resistances) : list(lineOf(md, '(?:Damage )?Resistances'));
  const vul = data ? list(data.vulnerabilities) : list(lineOf(md, '(?:Damage )?Vulnerabilities'));
  if (imm.length) unit.immune = imm;
  if (res.length) unit.resist = res;
  if (vul.length) unit.vulnerable = vul;
  if (trait(/incorporeal movement|ethereal stride|earth glide/i)) unit.phases = true;
  if (trait(/^flyby/i)) unit.flyby = true;
  if (trait(/^magic resistance/i)) unit.magicResistance = true;
  if (trait(/^pack tactics/i)) unit.packTactics = true;
  const regen = trait(/^regeneration/i);
  if (regen) { unit.regen = num(/regains?\s+(\d+)/i.exec(regen.text)?.[1]) ?? 10; notes.push('Regeneration always works here; the damage that stops it is not played'); }
  const resist = trait(/legendary resistance/i);
  if (resist) { const m = /\((\d+)\s*\/\s*day/i.exec(`${resist.name} ${resist.text.slice(0, 200)}`); unit.resistances = m ? Number(m[1]) : 3; if (!m) notes.push('Legendary Resistance: 3 a day, a guess'); }

  // Actions.
  const acts = parseActions(md, data);
  const full = new Map(entries(data?.actions).map((a) => [a.name, a.text]));
  const powerOf = (name2: string, body: string, cost: Power['cost']): Power | null => {
    const a = parseActions('', { actions: [{ name: name2, text: body }] })[0];
    if (!a || a.kind === 'other') return null;
    const label = a.name.replace(/\s*\((?:recharge|\d+\/day|costs)[^)]*\)/i, '').trim() || a.name;
    const dmg = damageIn(body);
    const condition = conditionIn(body);
    if (!dmg.length && !condition) return null;
    const p: Power = { name: label, kind: a.kind === 'save' ? 'save' : 'attack', range: a.kind === 'melee' ? a.reach ?? 5 : a.range?.[0] ?? a.reach ?? 30, dmg };
    if (cost !== 'action') p.cost = cost;
    if (a.kind === 'save') {
      p.save = abilityOf(a.saveAbility) ?? 'dex'; p.dc = a.saveDc ?? row.dc;
      if (/half (as much )?damage|half as much/i.test(body)) p.half = true;
      const area = areaOf(body);
      if (area) { p.area = area.radius; p.range = area.reach || (/within\s+\d+/i.test(body) ? p.range : area.radius); }
    } else {
      p.toHit = a.toHit ?? row.atk;
      if (condition && a.saveDc) { p.save = abilityOf(a.saveAbility) ?? 'con'; p.dc = a.saveDc; }
    }
    if (condition && (a.kind === 'save' || p.dc)) p.condition = condition;
    const re = /recharge\s*(\d)/i.exec(`${name2} ${body}`), day = /\((\d+)\s*\/\s*day/i.exec(name2);
    if (re) p.recharge = Number(re[1]);
    else if (day) p.uses = Number(day[1]);
    else if (a.kind === 'save' && p.area && /breath/i.test(name2)) { p.recharge = 5; notes.push(`${label}: recharges on 5 or 6, a guess`); }
    return p;
  };
  for (const a of acts) if (!/multiattack/i.test(a.name)) { const p = powerOf(a.name, full.get(a.name) ?? a.text, 'action'); if (p) unit.powers.push(p); }
  const multi = acts.find((a) => /multiattack/i.test(a.name));
  if (multi) {
    const text2 = full.get(multi.name) ?? multi.text, swings = swingsIn(text2), strikes = unit.powers.filter((p) => p.kind === 'attack');
    const combo = comboIn(text2, strikes.map((p) => p.name));
    if (combo.length > 1) unit.powers.unshift({ name: 'Multiattack', kind: 'attack', combo, range: Math.min(...combo.map((c) => strikes.find((p) => p.name === c.power)!.range)), toHit: strikes[0].toHit, dmg: [] });
    else if (combo.length === 1 && combo[0].hits > 1) strikes.find((p) => p.name === combo[0].power)!.hits = combo[0].hits;
    else if (swings > 1) for (const p of strikes) p.hits = swings;
  }
  for (const b of data ? entries(data.bonusActions) : sectionOf(md, 'Bonus Actions')) { const p = powerOf(b.name, b.text, 'bonus'); if (p) unit.powers.push(p); else if (/teleport|misty step/i.test(b.text)) unit.style = { ...unit.style, stand: 'skirmish' }; }

  const legend = data ? entries(data.legendaryActions) : sectionOf(md, 'Legendary Actions');
  if (legend.length) {
    unit.legendary = 3;
    for (const l of legend) {
      const points = num(/costs?\s+(\d)/i.exec(l.name)?.[1]) ?? 1;
      const own = powerOf(l.name, l.text, 'legendary');
      const same = unit.powers.find((p) => p.kind === 'attack' && !p.cost && new RegExp(`\\b${p.name.split(' ')[0].replace(/[^\w]/g, '')}\\b`, 'i').test(l.text));
      if (own) unit.powers.push({ ...own, name: `${own.name} (legendary)`, points });
      else if (same && /\battack\b/i.test(l.text)) unit.powers.push({ ...same, name: `${l.name.replace(/\s*\(.*\)/, '')} (legendary)`, hits: 1, cost: 'legendary', points });
    }
    if (!unit.powers.some((p) => p.cost === 'legendary')) { unit.legendary = undefined; notes.push('Its legendary actions are not attacks or saves, so they are left out'); }
  }

  // A caster's list: slots become a pool of points, and the spells the simulator can play become powers.
  const casting = [...entries(data?.traits), ...entries(data?.actions), ...(data ? [] : [{ name: 'page', text: md }])].find((t) => /spell save DC/i.test(t.text))?.text ?? '';
  if (casting && o.spells) {
    const dc = num(/spell save DC\s*(\d+)/i.exec(casting)?.[1]) ?? row.dc, hit = num(/([+-]\d+)\s+to hit with spell/i.exec(casting)?.[1]) ?? dc - 8;
    let pool = 0;
    for (const line of casting.split('\n')) {
      const m = /(cantrips?|(\d)(?:st|nd|rd|th)[- ]level|(\d+)\/day)[^:]*:\s*(.+)$/i.exec(line);
      if (!m) continue;
      const slots = num(/\((\d+) slots?\)/i.exec(line)?.[1]), level = m[2] ? Number(m[2]) : 0;
      if (slots) pool += slots * DEFAULT_COSTS[level];
      for (const s of m[4].replace(/[*_]/g, '').split(/,\s*/)) {
        const found = o.spells(s.replace(/\(.*\)/, '').trim());
        const p = found && spellPower(found, { dc, hit, mod: dc - 8 - row.prof, level: 17, costs: DEFAULT_COSTS });
        if (p) unit.powers.push(m[3] ? { ...p, uses: Number(m[3]), mana: 0 } : p);
      }
    }
    if (pool) { unit.mana = pool; notes.push(`Its spell slots count as one pool of ${pool} points`); }
    if (!unit.powers.some((p) => p.spell !== undefined)) notes.push('Its spell list is not in the stat block here, so it casts nothing. Add its spells by hand');
    unit.spellMod = dc - 8 - row.prof;
  }
  const best = (k: 'melee' | 'far') => Math.max(0, ...unit.powers.filter((p) => !p.cost && (k === 'far' ? p.range > 15 : p.range <= 15)).map((p) => (p.combo ? p.combo.reduce((a, c) => a + powerWeight({ ...unit.powers.find((q) => q.name === c.power)!, hits: c.hits }), 0) : powerWeight(p))));
  if (!unit.powers.some((p) => !p.cost)) {
    unit.powers.push({ name: 'Attack', kind: 'attack', toHit: row.atk, range: 5, dmg: [{ dice: aroundDice(row.dmg), type: 'slashing' }] });
    notes.push(`No attack could be read: one attack with +${row.atk} for about ${row.dmg}, from its challenge rating`);
  } else if (best('far') > best('melee') * 1.2 && !unit.style?.stand) unit.style = { ...unit.style, stand: 'ranged', keep: 30 };
  unit.powers = uniqueNames(unit.powers).slice(0, 24);
  return { unit, notes };
}

const COUNT: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const COUNTS = /\b(one|two|three|four|five|six|seven|eight)\b/i;
/** How many attacks a Multiattack makes in all. A hydra's "as many as it has heads" is five. */
const swingsIn = (text: string): number => (/as many|for each of its heads|equal to the number of/i.test(text) ? 5 : COUNT[COUNTS.exec(text)?.[1]?.toLowerCase() ?? 'one']);
/** "one with its bite and two with its claws": which attack is made how often. Empty when the text doesn't split them. */
function comboIn(text: string, names: string[]): { power: string; hits: number }[] {
  const out: { power: string; hits: number }[] = [];
  const main = text.replace(/^[^:]*:\s*/, (m) => (/with/i.test(m) ? m : '')).split(/\.\s|\bor\b|alternatively|can replace/i)[0];
  for (const part of main.split(/,|\band\b/i)) {
    const n = COUNTS.exec(part)?.[1]?.toLowerCase();
    if (!n) continue;
    const name = names.find((x) => { const word = x.toLowerCase().replace(/s$/, ''); return !out.some((o) => o.power === x) && part.toLowerCase().includes(word); });
    const other = name ?? (/\bother\b/i.test(part) ? names.find((x) => !out.some((o) => o.power === x)) : undefined);
    if (other) out.push({ power: other, hits: COUNT[n] });
  }
  return out;
}

const powerWeight = (p: Power) => (p.dmg ?? []).reduce((a, h) => a + averageDice(h.dice), 0) * (p.hits ?? 1);
/** Dice with about this average. */
export const aroundDice = (avg: number): string => { const n = Math.max(1, Math.round(avg / 7)); const flat = Math.round(avg - n * 3.5); return `${n}d6${flat > 0 ? `+${flat}` : flat < 0 ? flat : ''}`; };
function uniqueNames(ps: Power[]): Power[] { const seen = new Map<string, number>(); return ps.map((p) => { const n = (seen.get(p.name) ?? 0) + 1; seen.set(p.name, n); return n > 1 ? { ...p, name: `${p.name} ${n}` } : p; }); }

// ---- spells ----

/** A spell the simulator can play (damage, healing, or taking someone's turn), or null. */
export function spellPower(s: Spell, c: { dc: number; hit: number; mod: number; level: number; costs: number[] }): Power | null {
  const body = s.text.split(/\*\*(?:Using a Higher|At Higher|Cantrip Upgrade)/i)[0];
  const cost: Power['cost'] = /^bonus/i.test(s.castingTime) ? 'bonus' : /^(1 )?action/i.test(s.castingTime) ? 'action' : undefined;
  if (!cost) return null;
  const touch = /touch/i.test(s.range), self = /self/i.test(s.range);
  const range = touch ? 5 : num(/(\d+)\s*(?:feet|ft)/i.exec(s.range)?.[1]) ?? 5;
  const base = { name: s.name, spell: s.level, mana: s.level ? s.manaCost ?? c.costs[s.level] ?? 0 : 0, ...(cost === 'bonus' ? { cost } : {}) };
  const heal = /regains?[^.]*?(\d+d\d+|\b\d{2,}\b)(\s*(?:plus|\+)\s*your spellcasting)?/i.exec(body);
  if (heal && /hit points/i.test(body)) return { ...base, kind: 'heal', range, heal: `${heal[1]}${heal[2] ? `+${Math.max(0, c.mod)}` : ''}` };
  let dmg = damageOfSpell(body, s.damageTypes, c.mod);
  if (!s.level && dmg.length) { const up = [...s.text.matchAll(/(\d+)(?:st|nd|rd|th)?(?:\s*level)?\s*\((\d+d\d+)\)/g)].filter((m) => Number(m[1]) <= c.level).at(-1); if (up) dmg = [{ ...dmg[0], dice: up[2] }]; }
  const rays = { two: 2, three: 3, four: 4 }[/\b(two|three|four)\b[^.]*\b(rays|beams|attacks)\b/i.exec(body)?.[1]?.toLowerCase() ?? ''] ?? 1;
  if (s.attack && dmg.length) return { ...base, kind: 'attack', range: s.attack === 'melee' ? Math.max(5, touch || self ? 5 : range) : range, toHit: c.hit, dmg, ...(rays > 1 ? { hits: rays } : {}), ...(s.concentration && /each of your turns|until the spell ends|for the duration/i.test(body) && s.level ? { sustain: true } : {}) };
  const save = abilityOf(s.saves[0]);
  const condition = conditionIn(body);
  if (!save || (!dmg.length && !condition)) return null;
  const area = areaOf(body);
  return {
    ...base, kind: 'save', save, dc: c.dc, dmg, range: self && area ? area.reach || area.radius : range,
    ...(/half as much|half damage/i.test(body) ? { half: true } : {}), ...(area ? { area: area.radius } : {}), ...(condition ? { condition } : {}),
    // Damage that keeps going while concentration holds.
    ...(s.concentration && dmg.length && s.level ? { sustain: true } : {}),
  };
}
function damageOfSpell(body: string, types: string[], mod: number): Hurt[] {
  const out: Hurt[] = [];
  for (const m of body.matchAll(/(\d+d\d+(?:\s*\+\s*\d+)?)(\s*(?:plus|\+)\s*your spellcasting ability modifier)?\s+([a-z]+)(?:\s+damage|\s+or\b|,)/gi)) {
    const type = DAMAGE.includes(m[3].toLowerCase()) ? m[3].toLowerCase() : null;
    if (type && out.length < 3) out.push({ dice: m[1].replace(/\s+/g, '') + (m[2] ? `+${Math.max(0, mod)}` : ''), type });
  }
  if (!out.length && types[0]) { const d = /(\d+d\d+)/.exec(body)?.[1]; if (d) out.push({ dice: d, type: types[0].toLowerCase() }); }
  return out;
}

// ---- heroes ----

const MARTIAL = /barbarian|fighter|monk|paladin|ranger/i;
/** Slots of a full caster as points, by level, with the usual costs; half casters count at half level. */
const FULL = [4, 6, 14, 17, 27, 32, 38, 44, 57, 64, 73, 73, 83, 83, 94, 94, 107, 114, 123, 133];

/** A hero from the sheet. `row` is their line in the combat tracker, when they are in the fight. */
export function heroFrom(db: DB, worldId: string, accountId: string, s: WorldSettings, row: { ac?: number | null; hp?: number | null; max_hp?: number | null } | null, i: number): Made {
  const notes: string[] = [];
  const c = character(db, worldId, accountId);
  const sheet = bonusSheet(db, worldId, accountId, s);
  const mods = parseJson<any[]>(one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId)?.modules, DEFAULT_MODULES as any[]);
  const ch = mods.find((m) => m?.type === 'character')?.data ?? {};
  const typed: { label: string; value: string }[] = mods.find((m) => m?.type === 'stats')?.data?.entries ?? [];
  const stat = (re: RegExp) => num(minus(String(typed.find((e) => re.test(String(e?.label ?? '').trim()))?.value ?? '')));
  const level = clamp(c.level ?? num(ch.level) ?? 0, 0, 20) || null;
  if (!level) notes.push('No level on the sheet: played as level 1');
  const usual = pcFrom({ level: level ?? 1 }, i);
  const kind = c.class || (Array.isArray(ch.classes) ? ch.classes.map((k: any) => k?.name).join(' ') : '');
  const pool = vitalsOf(db, worldId, accountId).maxHp ?? num(ch.hp?.max) ?? row?.max_hp ?? undefined;
  const ac = row?.ac ?? stat(/^(ac|armou?r class)$/i) ?? num(ch.ac) ?? undefined;
  if (!pool) notes.push(`No hit points on the sheet: ${usual.hp}, usual for the level`);
  if (!ac) notes.push(`No AC on the sheet: ${usual.ac}, usual for the level`);
  const line = (key: string) => sheet.lines.find((l) => l.key === key)?.total ?? undefined;
  const saves: Partial<Record<Ability, number>> = {};
  for (const a of ABILITIES) { const n = line(`save:${a}`); if (n !== undefined) saves[a] = n; }
  if (Object.keys(saves).length < 6) notes.push('Some saves are not on the sheet and count as +0');

  const prof = sheet.proficiency;
  const abil = (a: Ability) => sheet.abilities[a]?.mod ?? 0;
  const unit: Unit = { id: `pc${i + 1}`, name: c.name || usual.name, side: 'party', ac: ac ?? usual.ac, hp: pool ?? usual.hp, speed: stat(/^speed$/i) ?? num(ch.speed) ?? 30, init: line('initiative') ?? abil('dex'), saves, powers: [], style: { target: 'nearest', healAt: 0.25 } };

  // Weapons: the import lists them; typed sheets don't, so a usual one stands in.
  const swings = MARTIAL.test(kind) && (level ?? 1) >= 5 ? (/fighter/i.test(kind) ? ((level ?? 1) >= 20 ? 4 : (level ?? 1) >= 11 ? 3 : 2) : 2) : 1;
  for (const a of Array.isArray(ch.attacks) ? ch.attacks.slice(0, 6) : []) {
    const dice = minus(String(a?.damage ?? '')), type = DAMAGE.find((t) => dice.toLowerCase().includes(t)) ?? 'slashing', expr = /\d+(?:d\d+)?(?:\s*[+-]\s*\d+)?/i.exec(dice)?.[0];
    if (!a?.name || !expr) continue;
    const range = num(/(\d+)/.exec(String(a.range ?? ''))?.[1]) ?? 5;
    unit.powers.push({ name: String(a.name).slice(0, 60), kind: 'attack', hits: swings, toHit: num(a.hit) ?? usual.atk, range, dmg: [{ dice: expr.replace(/\s+/g, ''), type }] });
  }

  // Spells: what they know, with points for slots when the world has no mana rule.
  const ability: Ability = (c.castingAbility || ch.castingAbility || (/wizard|artificer/i.test(kind) ? 'int' : /cleric|druid|ranger|monk/i.test(kind) ? 'wis' : 'cha')) as Ability;
  const dc = stat(/^spell save dc$/i) ?? num(ch.spellDc) ?? 8 + prof + abil(ability), hit = stat(/^spell attack/i) ?? num(ch.spellAttack) ?? prof + abil(ability);
  const manaOn = featureSetting<boolean>(s, 'spellMana') === true;
  const costs = (manaOn && featureSetting<number[]>(s, 'spellManaCosts')) || DEFAULT_COSTS;
  const known = new Map<string, Spell>();
  try { for (const k of knownRows(db, worldId, accountId)) { const sp = spellById(db, worldId, k.spellId); if (sp) known.set(sp.name.toLowerCase(), sp); } } catch { /* no spells */ }
  for (const k of Array.isArray(ch.spells) ? ch.spells.slice(0, 80) : []) { const key = String(k?.name ?? '').toLowerCase(); if (key && !known.has(key)) { const sp = findSpell(db, worldId, key); if (sp) known.set(key, sp); } }
  const left: string[] = [];
  const cast: Power[] = [];
  for (const sp of known.values()) { const p = spellPower(sp, { dc, hit, mod: abil(ability), level: level ?? 1, costs }); if (p) cast.push(p); else left.push(sp.name); }
  if (cast.length) {
    unit.spellMod = abil(ability);
    const slots = Array.isArray(ch.slots) ? ch.slots.reduce((n: number, x: any) => n + (num(x?.max) ?? 0) * (DEFAULT_COSTS[num(x?.level) ?? 0] ?? 0), 0) : 0;
    const third = /paladin|ranger|artificer/i.test(kind) ? Math.ceil((level ?? 1) / 2) : level ?? 1;
    unit.mana = manaOn && c.manaMax ? c.manaMax : slots || FULL[clamp(third, 1, 20) - 1];
    if (!(manaOn && c.manaMax)) notes.push(`Spell slots count as one pool of ${unit.mana} points`);
    // The strongest of each level are the ones that matter; a long list only slows every fight down.
    cast.sort((a, b) => (b.kind === 'heal' ? 1 : 0) - (a.kind === 'heal' ? 1 : 0) || powerWeight(b) * (b.area ? 2 : 1) - powerWeight(a) * (a.area ? 2 : 1));
    unit.powers.push(...cast.slice(0, 14));
  }
  if (left.length) notes.push(`Not played (no damage, healing or lost turn): ${left.slice(0, 8).join(', ')}${left.length > 8 ? ` and ${left.length - 8} more` : ''}`);
  const weapon = unit.powers.find((p) => p.spell === undefined);
  if (!weapon) {
    const caster = cast.some((p) => p.kind !== 'heal');
    unit.powers.unshift({ name: 'Weapon', kind: 'attack', hits: swings, toHit: usual.atk, range: 5, dmg: [{ dice: aroundDice(caster ? 6 : usual.dpr / swings), type: 'slashing' }] });
    notes.push(`No weapon on the sheet: +${usual.atk} to hit, about ${Math.round(caster ? 6 : usual.dpr)} damage a turn`);
  }
  const top = (far: boolean) => Math.max(0, ...unit.powers.filter((p) => p.kind !== 'heal' && p.range > 15 === far).map(powerWeight));
  unit.style = { ...unit.style, ...(top(true) > top(false) * 1.1 ? { stand: 'ranged' as const, keep: 30 } : { stand: 'melee' as const }) };
  unit.powers = uniqueNames(unit.powers);
  return { unit, notes };
}

/** The Compendium's creature by name, or null. */
export function creatureNamed(db: DB, worldId: string, name: string, o: { id?: string; hp?: number; ac?: number } = {}): Made | null {
  let t: ReturnType<typeof findMonster> = null;
  try { t = findMonster(db, worldId, name); } catch { return null; }
  if (!t) return null;
  return creatureFrom(t.term, t.text, t.data, { ...o, dex: dexModifier(t), spells: (n) => findSpell(db, worldId, n) });
}

/** Players in the world, in the order they joined. */
export const playersOf = (db: DB, worldId: string): { account_id: string }[] => all<any>(db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'", worldId);
