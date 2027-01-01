// The 5e table layer: what the living world means at a 5e table. Pure functions over the sidecar's numbers
// (server/life_table_view.gd) and two data files: the SRD's numbers (data/srd5e-rules.json) and a name index of the
// SRD 5.1's monsters and priced gear (data/srd51-index.json). Ids are the Compendium's (monster-goblin), so the GM opens
// the full card in Alexandria; no rules text is copied here.
//
// What is the SRD and what is the kit's own guess:
//   SRD   XP by CR, proficiency by CR, the XP budget per character (SRD 5.2.1), travel pace and forced march, lifestyle
//         costs, downtime (crafting 5 gp a day for half the price in materials, research 1 gp a day, training 250 days).
//   kit   how a sim person's power becomes a CR (POWER_CR), which SRD people a role or class stands for (FAMILIES),
//         which of a market's goods an item needs (GOODS), a dungeon rank's CR band (rankBand), and the chance of meeting
//         someone on a road (encounterChance). Each is a default the GM can change per world (settings), and every
//         answer says where its numbers came from.
// Never invented: a sim side or kind that no SRD monster plainly matches gets no stat block until the GM links one.
// The suggestions are only SRD monsters of the right CR, for the GM to pick from.
import { readFileSync } from 'node:fs';

export const RULES = JSON.parse(readFileSync(new URL('./data/srd5e-rules.json', import.meta.url), 'utf8'));
export const INDEX = JSON.parse(readFileSync(new URL('./data/srd51-index.json', import.meta.url), 'utf8'));
export const CREDIT = [...RULES.attribution];

const MONSTERS = new Map(INDEX.monsters.map((m) => [m.id, m]));
export const CRS = Object.keys(RULES.xp_by_cr).filter((k) => !k.startsWith('_')).map(Number).sort((a, b) => a - b);

// ---- the SRD's numbers ---------------------------------------------------------------------------------------------
export const crText = (cr) => (cr === 0.125 ? '1/8' : cr === 0.25 ? '1/4' : cr === 0.5 ? '1/2' : String(cr));
export const xpOf = (cr) => RULES.xp_by_cr[String(snapCr(cr))] ?? 0;
export function proficiencyOf(cr) {
  for (const [top, bonus] of RULES.proficiency_by_cr.steps) if (cr <= top) return bonus;
  return 9;
}
/** The nearest SRD challenge rating at or below cr. */
export function snapCr(cr) {
  let best = 0;
  for (const c of CRS) if (c <= cr + 1e-9) best = c;
  return best;
}
export const monster = (id) => MONSTERS.get(id) ?? null;

const DIFFS = ['low', 'moderate', 'high'];
/** The party's XP budget for a difficulty (SRD 5.2.1): the sum over the characters of their level's budget. */
export function budget(levels, difficulty = 'moderate') {
  const k = DIFFS.indexOf(difficulty);
  if (k < 0) throw new Error('difficulty is low, moderate or high');
  return levels.reduce((s, lv) => s + (RULES.xp_budget_per_character[String(Math.max(1, Math.min(20, Math.round(lv))))]?.[k] ?? 0), 0);
}
/** Where an encounter's XP sits against the party's budgets. */
export function difficultyOf(xp, levels) {
  if (!levels?.length) return 'no party levels set';
  const [lo, mid, hi] = DIFFS.map((d) => budget(levels, d));
  return xp > hi ? 'above high' : xp > mid ? 'high' : xp > lo ? 'moderate' : xp > 0 ? 'low' : 'none';
}

// ---- the kit's defaults (the GM changes each per world) ------------------------------------------------------------
/** A sim person's power to a CR: [power, CR] points, straight lines between. The engine's classes run from about 3
 *  (common folk) to 12 (a knight), and posts and items add to it. */
export const POWER_CR = [[0, 0], [3, 0], [4, 0.125], [5, 0.25], [6, 0.5], [8, 1], [10, 2], [12, 3], [15, 5], [20, 8], [30, 12], [45, 17]];

/** The SRD people a sim role or class can be, weakest first. The strongest one whose CR fits is picked. */
export const FAMILIES = {
  'class:peasant': ['monster-commoner'],
  'class:burgher': ['monster-commoner', 'monster-noble'],
  'class:knight': ['monster-guard', 'monster-veteran', 'monster-knight'],
  'class:lance': ['monster-thug', 'monster-veteran', 'monster-gladiator'],
  'class:clergy': ['monster-acolyte', 'monster-priest'],
  'class:hedge_mage': ['monster-cultist', 'monster-mage', 'monster-archmage'],
  'role:lord': ['monster-noble', 'monster-knight'],
  'role:heir': ['monster-noble', 'monster-knight'],
  'role:merchant': ['monster-commoner', 'monster-noble', 'monster-spy'],
  'role:mercenary': ['monster-thug', 'monster-bandit-captain', 'monster-veteran', 'monster-gladiator'],
  'role:adventurer': ['monster-scout', 'monster-veteran', 'monster-knight', 'monster-gladiator'],
  'role:hunter': ['monster-scout'],
  'role:commoner': ['monster-commoner'],
  'job:raid': ['monster-bandit', 'monster-thug', 'monster-bandit-captain'],
  default: ['monster-commoner', 'monster-guard', 'monster-thug', 'monster-veteran', 'monster-knight', 'monster-gladiator'],
};

/** Which of a market's goods an item category is made from (a word in a good's id is enough: "iron_ore" counts as
 *  iron). The goods present set the category's price there (their geometric mean, so one scarce good can't make the
 *  whole category dear). */
export const GOODS = {
  Weapon: ['iron', 'steel', 'weapon', 'blade', 'arms'],
  Armor: ['iron', 'steel', 'leather', 'hide', 'armor', 'armour'],
  'Adventuring Gear': ['cloth', 'rope', 'leather', 'oil', 'wax', 'timber', 'glass', 'paper', 'salt'],
  Tools: ['iron', 'steel', 'timber', 'tools'],
  'Mounts and Vehicles': ['horse', 'mount', 'timber', 'grain'],
};

export const DEFAULTS = Object.freeze({
  party: [], pace: 'normal', miles_per_day: 24, encounter_scale: 1, power_cr: POWER_CR, families: {}, goods: {}, rank_cr: {},
});
export const settingsOf = (s = {}) => ({ ...DEFAULTS, ...s, families: { ...FAMILIES, ...(s.families ?? {}) }, goods: { ...GOODS, ...(s.goods ?? {}) } });

// ---- people: NPC stat blocks ---------------------------------------------------------------------------------------
export function crOfPower(power, curve = POWER_CR) {
  const p = Number(power) || 0;
  if (p <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [p1, c1] = curve[i];
    const [p0, c0] = curve[i - 1];
    if (p <= p1) return snapCr(c0 + ((p - p0) / (p1 - p0)) * (c1 - c0));
  }
  return curve[curve.length - 1][1];
}

/** A named sim person as a 5e stat block: the strongest SRD person of their family whose CR is at or below theirs.
 *  links: the GM's own choice for this person (person:<id>), class or role wins over the family. */
export function npcBlock(person, settings = settingsOf(), links = {}) {
  const cr = crOfPower(person.power, settings.power_cr);
  const own = links[`person:${person.id}`] ?? links[`class:${person.class}`] ?? links[`role:${person.role}`];
  if (own && monster(own)) return block(monster(own), cr, 'linked by the GM', person);
  const fam = settings.families[`class:${person.class}`] ?? settings.families[`role:${person.role}`] ?? settings.families.default;
  const from = settings.families[`class:${person.class}`] ? `class ${person.class}` : settings.families[`role:${person.role}`] ? `role ${person.role}` : 'anyone';
  const cands = fam.map(monster).filter(Boolean);
  if (!cands.length) return null;
  let pick = cands[0];
  for (const m of cands) if (m.cr <= cr) pick = m;
  return block(pick, cr, `power ${person.power} is about CR ${crText(cr)}; the strongest ${from} block at or below it`, person);
}

const block = (m, cr, why, person) => ({
  person: person.id, name: person.name, role: person.role, title: person.title || '', side: person.side_name ?? person.side ?? '',
  stat_block: m.name, compendium: m.id, cr: m.cr, cr_text: crText(m.cr), xp: m.xp, ac: m.ac, hp: m.hp, proficiency: proficiencyOf(m.cr),
  sim_cr: cr, why,
});

// ---- monsters: what the sim's sides and kinds are ------------------------------------------------------------------
const norm = (s) => String(s ?? '').toLowerCase().replace(/[_-]+/g, ' ').replace(/[^a-z ]/g, '').trim();
const singular = (w) => (w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.endsWith('ves') ? w.slice(0, -3) + 'f' : w.endsWith('es') && /(s|x|ch|sh)es$/.test(w) ? w.slice(0, -2) : w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const BY_NAME = new Map(INDEX.monsters.map((m) => [norm(m.name), m]));

/** A first guess for a sim side or kind: only an SRD monster whose name plainly is the kind's name ("goblins" is
 *  Goblin, "giant_rats" is Giant Rat). Nothing else is guessed. */
export function guessMonster(id, name = '') {
  for (const raw of [name, id]) {
    const n = norm(raw);
    if (!n) continue;
    const words = n.split(' ');
    const sing = words.map(singular).join(' ');
    for (const k of [n, sing]) if (BY_NAME.has(k)) return BY_NAME.get(k);
  }
  return null;
}

/** The stat block for a sim side or kind: the GM's link, else the plain-name guess, else null (and why). */
export function kindBlock(key, id, name, links = {}, kind = '') {
  const own = links[key];
  if (own && monster(own)) return { ...short(monster(own)), from: 'linked by the GM' };
  const g = guessMonster(id, name);
  if (g) return { ...short(g), from: `the SRD's ${g.name}, by name (the GM can link another)` };
  // The engine's own kinds of side and band, not the world's lore: a bandit side is the SRD bandit, a patrol is guards.
  const k = BY_KIND[kind];
  if (k && monster(k)) return { ...short(monster(k)), from: `the SRD's ${monster(k).name} for a ${kind.replace('band:', '')} (the GM can link another)` };
  return null;
}

/** Stat blocks for the engine's kinds of side ("bandit") and of band on the road ("band:patrol"). Monster sides have
 *  none: what a monster is belongs to the world, so the GM links it (or its name says it plainly). */
/** How a band's job reads in a table row. */
const JOB_WORD = { raid: 'raiding', prowl: 'prowling', roam: 'roaming', attack: 'marching to attack', clear: 'hunting a lair', settle: 'looking for a new home', return: 'going home' };

export const BY_KIND = { bandit: 'monster-bandit', 'band:patrol': 'monster-guard', 'band:caravan': 'monster-guard', 'band:army': 'monster-guard',
  'band:guards': 'monster-guard', 'band:hunters': 'monster-scout', 'band:travellers': 'monster-commoner', 'band:pilgrims': 'monster-commoner' };
const short = (m) => ({ stat_block: m.name, compendium: m.id, cr: m.cr, cr_text: crText(m.cr), xp: m.xp, ac: m.ac, hp: m.hp, size: m.size, type: m.type });

/** SRD monsters in a CR band, for the GM to pick from: never chosen for them. */
export function suggest(lo, hi, { type = '', limit = 8 } = {}) {
  return INDEX.monsters.filter((m) => m.cr >= lo && m.cr <= hi && (!type || m.type === type)).slice(0, limit).map(short);
}

/** A group of `heads` of one stat block against the party: XP, where it sits, and how many would be a fair fight. */
export function encounter(stat, heads, levels) {
  if (!stat) return { heads, xp: null, difficulty: 'no stat block: the GM links one' };
  const xp = stat.xp * heads;
  const out = { heads, each_xp: stat.xp, xp, difficulty: difficultyOf(xp, levels) };
  if (levels?.length) {
    out.fits = Object.fromEntries(DIFFS.map((d) => [d, Math.max(0, Math.floor(budget(levels, d) / Math.max(1, stat.xp)))]));
    if (heads > out.fits.high) out.note = `the sim has ${heads}; ${out.fits.high} of them is already a high fight for this party`;
  }
  return out;
}

// ---- encounter tables by region ------------------------------------------------------------------------------------
/** A region's (or a place's) encounter table from who is really out there. Each lair and band is one row, weighted by
 *  how many there are and whether they are on the move; d100 ranges. Peaceful bands (caravans, travellers) are rows
 *  too: not every meeting is a fight. */
export function regionTable(threats, settings = settingsOf(), links = {}) {
  const rows = [];
  for (const l of threats.lairs ?? []) {
    const stat = kindBlock(`side:${l.side}`, l.side, l.side_name, links, l.kind);
    const out = Math.max(1, Math.round(l.heads * 0.25));
    rows.push({ what: `a band from the ${l.side_name} lair at ${l.place_name}`, side: l.side_name, kind: l.kind, where: l.place_name,
      heads: out, lair_heads: l.heads, rough: !!l.rough, weight: Math.max(1, Math.round(Math.sqrt(l.heads) * (threats.place && !l.in_range ? 0.5 : 1))), hostile: true,
      stat, fight: encounter(stat, out, settings.party), from: 'a lair (a quarter of its heads, the usual raiding share)' });
  }
  const peaceful = new Map();
  for (const b of threats.bands ?? []) {
    const hostile = !!b.hostile_to_travellers;
    if (!hostile) {
      // Patrols, caravans and travellers of one side are one row: meeting one of them, not a fight.
      const k = `${b.side}|${b.kind || b.job}`;
      const row = peaceful.get(k) ?? { what: '', side: b.side_name, kind: b.kind, job: b.job, where: [], heads: 0, bands: 0, weight: 0, hostile: false,
        stat: kindBlock(`band:${b.kind || b.job}`, '', '', links, `band:${b.kind || b.job}`), fight: null, from: 'on the road now' };
      row.bands += 1;
      row.heads = Math.max(row.heads, b.heads);
      if (b.at_name && !row.where.includes(b.at_name)) row.where.push(b.at_name);
      row.weight = Math.min(8, 1 + row.bands);
      row.what = row.bands === 1 ? `${b.side_name} ${b.kind || b.job} on the way to ${b.target_name || b.to || 'somewhere'}` : `${b.side_name} ${b.kind || b.job} (${row.bands} on the roads)`;
      peaceful.set(k, row);
      continue;
    }
    const stat = kindBlock(`side:${b.side}`, b.side, b.side_name, links, b.side_kind);
    const what = norm(b.kind) && norm(b.kind) !== norm(b.side_name) && norm(b.kind) !== norm(b.side) ? `${b.side_name} ${b.kind}` : `a band of ${b.side_name}`;
    rows.push({ what: `${what} (${JOB_WORD[b.job] ?? b.job}) ${whereBand(b)}`, rough: !!b.rough, side: b.side_name, kind: b.kind, job: b.job, where: b.at_name, heads: b.heads, weight: 3, hostile,
      leader: b.leader_name, stat, fight: encounter(stat, b.heads, settings.party), from: 'on the road now' });
  }
  for (const row of peaceful.values()) rows.push({ ...row, where: row.where.slice(0, 6).join(', ') });
  const total = rows.reduce((s, r) => s + r.weight, 0);
  let at = 1;
  for (const r of rows) {
    const span = Math.max(1, Math.round((r.weight / total) * 100));
    r.d100 = [at, Math.min(100, at + span - 1)];
    at += span;
  }
  if (rows.length) rows[rows.length - 1].d100[1] = 100;
  const out = { rows, from: 'the living world on its day ' + threats.day, region: threats.region, place: threats.place };
  if (threats.danger !== undefined && threats.danger >= 0) Object.assign(out, { danger: threats.danger, danger_word: dangerWord(threats.danger) });
  if (threats.rough || rows.some((r) => r.rough)) out.rough_note = ROUGH_NOTE;
  return out;
}

/** Roll a table: d100 from the caller's roll (1-100). */
export const pick = (table, roll) => table.rows.find((r) => roll >= r.d100[0] && roll <= r.d100[1]) ?? null;

/** Where a band is: at a place, or part way along the road to the next one (the engine's group_position). */
export function whereBand(b) {
  if (b.t > 0 && b.to && b.to !== b.at) return `between ${b.at_name} and ${b.to_name || b.to} (${Math.round(b.t * 100)}% of the way)`;
  return `near ${b.at_name}`;
}
const ROUGH_NOTE = 'rough: a far region, which the living world works out only every few days, so these numbers lag';
export const dangerWord = (x) => (x < 0 ? '' : x < 0.15 ? 'quiet' : x < 0.4 ? 'unsettled' : x < 0.7 ? 'dangerous' : 'deadly');

// ---- travel --------------------------------------------------------------------------------------------------------
/** The kit's estimate of the chance a day of meeting someone hostile on a leg: each hostile band on it counts 0.5,
 *  each lair whose range covers it 0.15 for 10 heads, and the engine's danger on the leg (0..1: raids, clashes and
 *  marches of the last week there) 1.5 times; scaled by the world's encounter_scale; at most 0.95. */
export function encounterChance(leg, scale = 1) {
  let x = 1.5 * Math.max(0, Math.min(1, Number(leg.danger) || 0));
  for (const b of leg.bands ?? []) if (b.hostile_to_travellers) x += 0.5;
  for (const l of leg.lairs ?? []) x += 0.15 * Math.min(2, (l.heads || 0) / 10);
  return Math.min(0.95, 1 - Math.exp(-x * scale));
}

/** A trip at a 5e pace (SRD travel pace): the sim's travel days are at a normal pace (miles_per_day each); a fast or
 *  slow pace changes the days. Terrain is in the sim's days already, so it is not halved again. */
export function travel(route, settings = settingsOf(), pace = settings.pace) {
  const p = RULES.travel_pace[pace];
  if (!p) throw new Error('pace is fast, normal or slow');
  const ratio = RULES.travel_pace.normal.miles_per_day / p.miles_per_day;
  const legs = route.legs.map((l) => {
    const miles = Math.round(l.days * settings.miles_per_day * 10) / 10;
    const days = Math.round(l.days * ratio * 100) / 100;
    const chance = encounterChance(l, settings.encounter_scale);
    return { from: l.a_name, to: l.b_name, by: l.by, terrain: l.terrain, closed: l.closed, miles, days, hours: Math.round(days * RULES.travel_pace.hours_per_day * 10) / 10,
      encounter_chance_per_day: Math.round(chance * 100) / 100, danger: l.danger ?? null, danger_word: l.danger === undefined ? '' : dangerWord(l.danger), rough: !!l.rough,
      threats: [...(l.lairs ?? []).map((x) => `${x.side_name} lair at ${x.place_name} (${x.heads})`), ...(l.bands ?? []).filter((b) => b.hostile_to_travellers).map((b) => `${b.side_name} ${b.job} ${whereBand(b)} (${b.heads})`)] };
  });
  const days = legs.reduce((s, l) => s + l.days, 0);
  const meet = 1 - legs.reduce((s, l) => s * Math.pow(1 - l.encounter_chance_per_day, Math.max(1, l.days)), 1);
  return { from: route.from_name, to: route.to_name, pace, pace_effect: p.effect, miles: Math.round(legs.reduce((s, l) => s + l.miles, 0) * 10) / 10,
    days: Math.round(days * 100) / 100, closed: legs.some((l) => l.closed), chance_of_a_hostile_meeting: Math.round(meet * 100) / 100, legs,
    danger: route.danger ?? null, danger_word: route.danger === undefined ? '' : dangerWord(route.danger), ...(route.rough || legs.some((l) => l.rough) ? { rough_note: ROUGH_NOTE } : {}),
    forced_march: `past ${RULES.travel_pace.hours_per_day} hours a day: a Constitution save each hour, DC ${RULES.travel_pace.forced_march_dc.base} + ${RULES.travel_pace.forced_march_dc.per_hour_past_8} for each hour past 8; on a fail, ${RULES.travel_pace.forced_march_dc.on_fail}`,
    from_note: 'pace and forced march: SRD 5.1; the chance of a meeting: the kit\'s estimate from who is on those roads now and the living world\'s danger there' };
}

// ---- shops ---------------------------------------------------------------------------------------------------------
/** The SRD's priced gear at a town's prices: an item costs its SRD price times how dear its category's goods are there
 *  (each against the same good elsewhere in the world, their geometric mean; clamped to 0.5..3). A category whose goods the town has none of falls
 *  back to the town's own level. */
export function shopList(market, settings = settingsOf(), { category = '', limit = 300 } = {}) {
  // Against the same good in the world's other markets when the sidecar says (a sim that runs dear everywhere does not
  // make every shop dear), else against the good's base price.
  const goods = market?.goods_relative ?? market?.goods ?? {};
  const level = Number(market?.relative ?? market?.index ?? 1) || 1;
  const factor = (cat) => {
    const words = settings.goods[cat] ?? [];
    const hit = Object.entries(goods).filter(([g, ratio]) => ratio > 0 && words.some((w) => g.includes(w)));
    if (!hit.length) return { f: level, by: 'the town\'s price level' };
    const f = Math.exp(hit.reduce((s, [, r]) => s + Math.log(r), 0) / hit.length);
    return { f, by: hit.map(([g]) => g).join(', ') };
  };
  const cats = {};
  const items = [];
  for (const it of INDEX.items) {
    if (category && it.category !== category) continue;
    const c = (cats[it.category] ??= factor(it.category));
    const f = Math.max(0.5, Math.min(3, c.f));
    items.push({ name: it.name, compendium: it.id, category: it.category, srd_gp: it.gp, gp: Math.round(it.gp * f * 100) / 100,
      dear: f >= 1.5 ? 'scarce here' : f <= 0.75 ? 'cheap here' : '' });
    if (items.length >= limit) break;
  }
  return { place: market?.place ?? '', level, categories: Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, { factor: Math.round(v.f * 100) / 100, by: v.by }])), items };
}

// ---- downtime ------------------------------------------------------------------------------------------------------
/** What a downtime activity costs here (SRD 5.1 downtime and lifestyle), at the town's prices. */
export function downtimeQuote(activity, { days = 1, item = null, market = null, lifestyle = 'modest', helpers = 1, settings = settingsOf() } = {}) {
  const dt = RULES.downtime;
  const level = Number(market?.relative ?? market?.index ?? 1) || 1;
  const life = RULES.lifestyle_gp_per_day[lifestyle];
  if (life === undefined) throw new Error('lifestyle is ' + Object.keys(RULES.lifestyle_gp_per_day).filter((k) => !k.startsWith('_')).join(', '));
  const living = Math.round(life * level * days * 100) / 100;
  switch (activity) {
    case 'crafting': {
      const it = item ? INDEX.items.find((x) => x.id === item || x.name.toLowerCase() === String(item).toLowerCase()) : null;
      if (!it) return { error: 'crafting needs an item from the SRD gear (name or compendium id)' };
      const priced = shopList(market, settings, { category: it.category }).items.find((x) => x.compendium === it.id);
      const value = priced?.gp ?? it.gp;
      const need = Math.ceil(value / (dt.crafting.gp_per_day * Math.max(1, helpers)));
      return { activity, item: it.name, value_here: value, days: need, materials_gp: Math.round(value * dt.crafting.materials_share * 100) / 100,
        materials_good: priced ? shopList(market, settings, { category: it.category }).categories[it.category]?.by : '',
        living: `a ${dt.crafting.lifestyle_free} lifestyle is free while crafting`, from: 'SRD 5.1 crafting (5 gp of work a day each, materials half the value), at this town\'s prices' };
    }
    case 'profession':
      return { activity, days, covers: dt.profession, from: 'SRD 5.1 practicing a profession', living_saved: Math.round(RULES.lifestyle_gp_per_day[dt.profession.lifestyle] * level * days * 100) / 100 };
    case 'recuperating':
      return { activity, days: Math.max(days, dt.recuperating.days), save: `${dt.recuperating.save} DC ${dt.recuperating.dc} after ${dt.recuperating.days} days`, living, from: 'SRD 5.1 recuperating' };
    case 'researching':
      return { activity, days, cost_gp: Math.round(dt.researching.gp_per_day * level * days * 100) / 100, living, learns: 'what the living world says there (news that reached the town, leads of plots, people\'s minds): the GM picks',
        from: 'SRD 5.1 researching (1 gp a day), at this town\'s prices' };
    case 'training':
      return { activity, days: dt.training.days, cost_gp: Math.round(dt.training.gp_per_day * level * dt.training.days * 100) / 100, living: Math.round(life * level * dt.training.days * 100) / 100, from: 'SRD 5.1 training (250 days, 1 gp a day)' };
    default:
      return { error: 'activity is crafting, profession, recuperating, researching or training' };
  }
}

// ---- sides: standing and renown ------------------------------------------------------------------------------------
/** A side's feeling about the party (-100..100, the sim's opinions) on Alexandria's faction standing scale (-3..+3). */
export const standingOf = (feeling) => Math.max(-3, Math.min(3, Math.round(Number(feeling || 0) / 25)));
const STANDING_WORD = { '-3': 'hostile', '-2': 'unfriendly', '-1': 'wary', 0: 'neutral', 1: 'friendly', 2: 'trusted', 3: 'allied' };
export function standings(sides) {
  return sides.map((s) => {
    const v = standingOf(s.know_party ? s.feeling * (s.people / Math.max(1, s.know_party)) : 0);
    const lord = standingOf(s.lord_feeling);
    return { side: s.side_name, standing: v, word: STANDING_WORD[v], lord: s.lord_name, lord_standing: lord, lord_word: STANDING_WORD[lord],
      people_who_know_the_party: s.know_party, people: s.people };
  });
}

// ---- dungeons and lairs: stocking by CR ----------------------------------------------------------------------------
/** A dungeon rank's CR band: the GM's (rank_cr { rank: [lo, hi] }), else spread over the world's ranks from CR 1/4
 *  (the lowest rank) to CR 20 (the highest). */
const BAND = [0.25, 1, 2, 3, 5, 7, 9, 11, 13, 15, 17, 20];
export function rankBand(d, settings = settingsOf()) {
  if (settings.rank_cr?.[d.rank]) return { lo: settings.rank_cr[d.rank][0], hi: settings.rank_cr[d.rank][1], from: 'set by the GM' };
  if (d.rank_index < 0 || d.ranks < 1) return { lo: 0.25, hi: 2, from: 'no rank: the lowest band' };
  const f = d.ranks > 1 ? d.rank_index / (d.ranks - 1) : 0;
  const i = Math.round(f * (BAND.length - 2));
  return { lo: BAND[i], hi: BAND[i + 1], from: `rank ${d.rank} is ${d.rank_index + 1} of ${d.ranks}: the kit spreads ranks from CR 1/4 to 20` };
}

/** Stock a dungeon from the sim: each floor's kinds and heads become stat blocks (the GM's links or plain-name
 *  guesses), the XP of the whole floor against the party, and SRD suggestions in the rank's band for any kind the GM
 *  has not linked yet. */
export function stockDungeon(d, settings = settingsOf(), links = {}) {
  const band = rankBand(d, settings);
  const floors = [];
  const unlinked = new Set();
  for (const f of d.floor_list ?? []) {
    const rows = Object.entries(f.heads ?? {}).map(([kind, heads]) => {
      const boss = kind === d.top && f.floor === d.floors && d.boss_alive;
      const stat = kindBlock(`species:${kind}`, kind, '', links);
      if (!stat) unlinked.add(kind);
      return { kind, heads, boss, stat, fight: encounter(stat, heads, settings.party) };
    });
    const xp = rows.reduce((s, r) => s + (r.fight.xp ?? 0), 0);
    floors.push({ floor: f.floor, terrain: f.terrain, cleared: f.floor <= d.floors_cleared, rows, xp, difficulty: difficultyOf(xp, settings.party) });
  }
  const out = { id: d.id, place: d.place_name, rank: d.rank, band: { ...band, lo_text: crText(band.lo), hi_text: crText(band.hi) }, floors };
  if (!floors.length) {
    // No ecology: the dungeon has a boss and its monster side only.
    const side = d.monsters?.faction;
    out.boss = d.boss_alive ? { name: d.boss_name || 'the boss', stat: null, suggest: suggest(band.hi * 0.75, band.hi) } : null;
    if (side) out.monsters = { side, stat: kindBlock(`side:${side}`, side, '', links) };
  }
  if (unlinked.size) out.to_link = [...unlinked].map((k) => ({ kind: k, key: `species:${k}`, suggest: suggest(band.lo, band.hi) }));
  return out;
}

// ---- the session recap ---------------------------------------------------------------------------------------------
/** What changed in the living world since the last session, for the GM: the big news, what the party did there (the
 *  GM's records), and XP from fights the GM marked won. Facts only: a model may tell it, never add to it. */
export function recap({ since, today, news = [], log = [], fights = [], levels = [] }) {
  const xp = fights.reduce((s, f) => s + (Number(f.xp) || 0), 0);
  return {
    since_day: since, day: today, days: Math.max(0, today - since),
    headlines: news.slice(0, 12).map((e) => ({ day: e.day, text: e.text, place: e.place_name ?? e.place ?? '', why: e.because ?? '' })),
    party: log.slice(-20),
    fights, xp_total: xp, xp_each: levels.length ? Math.floor(xp / levels.length) : null,
  };
}
