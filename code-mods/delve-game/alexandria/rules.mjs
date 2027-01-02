// The numbers a quick fight in Lantern Deep runs on: default foes, the cantrips and healing spells the game knows, the
// weapons a pack can hold, healing potions, and how a hero's fight stats are read from the sheet and inventory.
// Plain functions with no Alexandria imports, so test/rules.test.mjs checks them alone.
//
// Monster and spell numbers follow the 5e System Reference Document 5.1 (CC BY 4.0, Wizards of the Coast); they were
// written from memory, so a Game Master should check the ones they use. Every one can be changed or replaced in the
// game's Foes list.

export const LOOKS = 30; // hero looks in looks.png (10 x 3, 16 px), picked by players; NPCs use them too
export const FOE_LOOKS = 20; // foe looks in foes.png (10 x 2, 16 px)
export const CUSTOM = 100; // looks from 100 up are pictures players gave (delve_game_sprites id + 100), GM-approved

/** A look number: one of the built-in ones, or a custom picture's (100 and up). */
export const lookOf = (v, builtIn, dflt = 0) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) return dflt;
  if (n >= CUSTOM) return Math.min(n, 1_000_000);
  return Math.min(n, builtIn - 1);
};

/** Default foes. `words` are extra words in an encounter's text that mean this foe ("2d4 giant rats"). */
export const DEFAULT_FOES = [
  { id: 'd-rat', name: 'Giant rat', look: 0, hp: 7, ac: 12, hit: 4, damage: '1d4+2', words: 'rat rats vermin' },
  { id: 'd-swarm', name: 'Bat swarm', look: 2, hp: 22, ac: 12, hit: 4, damage: '2d4', words: 'bat bats swarm' },
  { id: 'd-spider', name: 'Giant spider', look: 4, hp: 26, ac: 14, hit: 5, damage: '1d8+3', words: 'spider spiders' },
  { id: 'd-ooze', name: 'Grey ooze', look: 6, hp: 22, ac: 8, hit: 3, damage: '1d6+1', words: 'ooze slime jelly' },
  { id: 'd-ghost', name: 'Specter', look: 8, hp: 22, ac: 12, hit: 4, damage: '3d6', words: 'ghost spirit wraith specter spectre' },
  { id: 'd-goblin', name: 'Goblin', look: 10, hp: 7, ac: 15, hit: 4, damage: '1d6+2', words: 'goblin goblins' },
  { id: 'd-orc', name: 'Orc', look: 11, hp: 15, ac: 13, hit: 5, damage: '1d12+3', words: 'orc orcs' },
  { id: 'd-bandit', name: 'Bandit', look: 12, hp: 11, ac: 12, hit: 3, damage: '1d6+1', words: 'bandit bandits thug patrol' },
  { id: 'd-cultist', name: 'Cultist', look: 13, hp: 9, ac: 12, hit: 3, damage: '1d6+1', words: 'cultist cultists priest acolyte' },
  { id: 'd-wolf', name: 'Wolf', look: 14, hp: 11, ac: 13, hit: 4, damage: '2d4+2', words: 'wolf wolves beast hound hunt', rider: { cond: 'prone', save: 'str', dc: 11 } },
  { id: 'd-ogre', name: 'Ogre', look: 15, hp: 59, ac: 11, hit: 6, damage: '2d8+4', words: 'ogre giant brute cyclops' },
  { id: 'd-imp', name: 'Imp', look: 16, hp: 10, ac: 13, hit: 5, damage: '1d4+3', words: 'imp demon devil fiend' },
  { id: 'd-mimic', name: 'Mimic', look: 17, hp: 58, ac: 12, hit: 5, damage: '1d8+3', words: 'mimic chest' },
  { id: 'd-mage', name: 'Dark mage', look: 18, hp: 22, ac: 12, hit: 5, damage: '2d8', words: 'mage wizard necromancer warlock' },
  { id: 'd-knight', name: 'Black knight', look: 19, hp: 52, ac: 18, hit: 5, damage: '1d10+3', words: 'knight guard soldier skeleton' },
  { id: 'd-crab', name: 'Giant crab', look: 9, hp: 13, ac: 15, hit: 3, damage: '1d6+1', words: 'crab crabs' },
];

/** Damage cantrips of the SRD 5.1 (checked 2026-12-28): dice at level 1 (more dice at 5, 11 and 17; eldritch blast
 * gets more beams, counted here as dice). `save` ones roll against the spell save DC instead. */
export const CANTRIPS = {
  'fire bolt': { die: 'd10', n: 1 }, 'eldritch blast': { die: 'd10', n: 1 }, 'ray of frost': { die: 'd8', n: 1 },
  'sacred flame': { die: 'd8', n: 1, save: true }, 'shocking grasp': { die: 'd8', n: 1 }, 'chill touch': { die: 'd8', n: 1 },
  'acid splash': { die: 'd6', n: 1, save: true }, 'poison spray': { die: 'd12', n: 1, save: true }, 'produce flame': { die: 'd8', n: 1 },
  'vicious mockery': { die: 'd4', n: 1, save: true },
};

/** Healing spells a hero casts on a friend who is down to half or less (slots allowing). */
export const HEALS = { 'healing word': 'd4', 'cure wounds': 'd8', 'mass healing word': 'd4', 'prayer of healing': 'd8' };

/**
 * Spells of level 1 and up the board knows (0.5): what each does in a fight. A hero gets the ones on their sheet's
 * Character module and casts them with its spell slots (Counters "Spell slots L1".., else the module's own slots).
 *   kind   attack: a spell attack roll; darts: never miss (magic missile); rays: several attack rolls; save: one
 *          creature saves or takes the condition; area: everyone in `r` cells of a cell saves (friends too);
 *          sleep: hit points from the lowest up fall asleep; buff: friends get a condition; heal: friends get hit points
 *   up     what one slot level above the spell's own adds: more dice, or one more dart/ray/target
 *   cond   the condition it gives, for `rounds` rounds (or until a save at the end of each of the target's turns:
 *          `repeat`); `conc`: the caster concentrates, and losing it ends the conditions
 * Checked against the 5e SRD 5.1 (CC BY 4.0) on 2026-12-28 (dnd5eapi.co's copy): level, range, area, damage and its
 * scaling, save, duration and concentration. A cell is 5 feet. Shapes are squares on the board: a cone or cube next
 * to the caster (burning hands, thunderwave) is a 3 x 3 burst, and the repeat save stands for web's and entangle's
 * Strength check. Hold person and hold monster don't check creature types: the Game Master does.
 */
/** Names on sheets for an SRD spell (D&D Beyond writes the long name). */
export const SPELL_NAMES = { "tasha's hideous laughter": 'hideous laughter' };
export const SPELLS = {
  'magic missile': { level: 1, kind: 'darts', darts: 3, dice: '1d4+1', reach: 24, up: 'dart' },
  'guiding bolt': { level: 1, kind: 'attack', dice: '4d6', reach: 24, up: '1d6', cond: 'marked', rounds: 1 },
  'inflict wounds': { level: 1, kind: 'attack', dice: '3d10', reach: 1, up: '1d10' },
  'burning hands': { level: 1, kind: 'area', save: 'dex', dice: '3d6', half: true, range: 2, r: 1, up: '1d6' },
  'thunderwave': { level: 1, kind: 'area', save: 'con', dice: '2d8', half: true, range: 0, r: 1, up: '1d8', self: true },
  'entangle': { level: 1, kind: 'area', save: 'str', cond: 'restrained', range: 18, r: 2, rounds: 10, repeat: true, conc: true },
  'sleep': { level: 1, kind: 'sleep', dice: '5d8', range: 18, r: 4, up: '2d8', rounds: 10 },
  'hideous laughter': { level: 1, kind: 'save', save: 'wis', cond: 'laughing', reach: 6, rounds: 10, repeat: true, conc: true },
  'bless': { level: 1, kind: 'buff', cond: 'blessed', targets: 3, reach: 6, rounds: 10, conc: true, up: 'target' },
  'shield of faith': { level: 1, kind: 'buff', cond: 'shielded', targets: 1, reach: 12, rounds: 100, conc: true },
  'cure wounds': { level: 1, kind: 'heal', dice: '1d8', reach: 1, up: '1d8', mod: true },
  'healing word': { level: 1, kind: 'heal', dice: '1d4', reach: 12, up: '1d4', mod: true },
  'hold person': { level: 2, kind: 'save', save: 'wis', cond: 'paralyzed', reach: 12, rounds: 10, repeat: true, conc: true },
  'scorching ray': { level: 2, kind: 'rays', rays: 3, dice: '2d6', reach: 24, up: 'ray' },
  'shatter': { level: 2, kind: 'area', save: 'con', dice: '3d8', half: true, range: 12, r: 2, up: '1d8' },
  'web': { level: 2, kind: 'area', save: 'dex', cond: 'restrained', range: 12, r: 2, rounds: 600, repeat: true, conc: true },
  'fireball': { level: 3, kind: 'area', save: 'dex', dice: '8d6', half: true, range: 30, r: 4, up: '1d6' },
  'mass healing word': { level: 3, kind: 'heal', dice: '1d4', reach: 12, up: '1d4', mod: true, targets: 6 },
  'hold monster': { level: 5, kind: 'save', save: 'wis', cond: 'paralyzed', reach: 18, rounds: 10, repeat: true, conc: true },
};

/** Conditions the board plays (0.5). The names match the 5e ones a sheet keeps, plus a few spell marks. */
export const CONDITIONS = ['prone', 'poisoned', 'frightened', 'blinded', 'restrained', 'grappled', 'paralyzed', 'stunned', 'unconscious', 'incapacitated', 'invisible', 'laughing', 'marked', 'blessed', 'shielded'];
/** Conditions that come from a spell on the board only, and never go to a sheet. */
export const BOARD_ONLY = ['laughing', 'marked', 'blessed', 'shielded'];
const ABS = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const ABS_LONG = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
const abKey = (k) => { const s = String(k ?? '').toLowerCase().trim(); return ABS.includes(s) ? s : ABS_LONG[s] ?? ABS.find((a) => s.startsWith(a)) ?? null; };
const modOf = (score) => (Number.isFinite(Number(score)) ? Math.floor((Number(score) - 10) / 2) : 0);

/** A sheet's condition name as the board's, or null when the board doesn't play it (exhaustion, charmed, deafened...). */
export function boardCondition(name) {
  const n = String(name ?? '').toLowerCase().replace(/[^a-z ]/g, ' ').trim().split(/\s+/)[0] ?? '';
  return CONDITIONS.includes(n) && !BOARD_ONLY.includes(n) ? n : null;
}

/** Saving throw bonuses from the Character module: ability modifier, plus proficiency where the sheet says so. */
export function savesOf(ch, prof) {
  const ab = ch?.abilities && typeof ch.abilities === 'object' ? ch.abilities : {};
  const scores = {};
  for (const [k, v] of Object.entries(ab)) { const a = abKey(k); if (a) scores[a] = Number(v); }
  const profSaves = new Set((Array.isArray(ch?.saves) ? ch.saves : []).map(abKey).filter(Boolean));
  return Object.fromEntries(ABS.map((a) => [a, modOf(scores[a]) + (profSaves.has(a) ? prof : 0)]));
}

/**
 * Spell slots left, by level, and pact slots: from the sheet's Counters ("Spell slots L1", "Pact slots (L2)": what the
 * player ticks in play) when there are any, else from the Character module's own slots (a D&D Beyond import).
 */
export function slotsOf(ch, counters = []) {
  const slots = {};
  let pact = null;
  const rows = Array.isArray(counters) ? counters : [];
  const fromCounters = rows.filter((e) => /^(spell slots l\d|pact slots)/i.test(String(e?.label ?? '')));
  if (fromCounters.length) {
    for (const e of fromCounters) {
      const label = String(e.label);
      const m = /l(\d)/i.exec(label);
      if (!m) continue;
      const left = int(e.value, 0, 99, 0);
      if (/^pact/i.test(label)) pact = { level: int(m[1], 1, 9, 1), left };
      else slots[int(m[1], 1, 9, 1)] = left;
    }
    return { slots, pact, from: 'counters' };
  }
  for (const s of Array.isArray(ch?.slots) ? ch.slots : []) {
    const lv = int(s?.level, 1, 9, 1), left = Math.max(0, int(s?.max, 0, 99, 0) - int(s?.used, 0, 99, 0));
    if (int(s?.max, 0, 99, 0) > 0) slots[lv] = left;
  }
  if (ch?.pact && int(ch.pact.max, 0, 99, 0) > 0) pact = { level: int(ch.pact.level, 1, 9, 1), left: Math.max(0, int(ch.pact.max, 0, 99, 0) - int(ch.pact.used, 0, 99, 0)) };
  return { slots, pact, from: 'character' };
}

/** Weapons found in a pack when the sheet lists no attacks: their damage die. */
export const WEAPONS = [
  ['greatsword', '2d6'], ['maul', '2d6'], ['greataxe', '1d12'], ['lance', '1d12'], ['halberd', '1d10'], ['glaive', '1d10'], ['pike', '1d10'],
  ['heavy crossbow', '1d10'], ['longsword', '1d8'], ['rapier', '1d8'], ['battleaxe', '1d8'], ['warhammer', '1d8'], ['morningstar', '1d8'],
  ['flail', '1d8'], ['war pick', '1d8'], ['trident', '1d6'], ['longbow', '1d8'], ['light crossbow', '1d8'], ['shortsword', '1d6'],
  ['scimitar', '1d6'], ['mace', '1d6'], ['handaxe', '1d6'], ['spear', '1d6'], ['quarterstaff', '1d6'], ['shortbow', '1d6'],
  ['javelin', '1d6'], ['sickle', '1d4'], ['dagger', '1d4'], ['club', '1d4'], ['whip', '1d4'], ['sling', '1d4'],
];

/** Healing potions by strength (5e: 2d4+2, greater 4d4+4, superior 8d4+8, supreme 10d4+20). */
export function potionDice(name) {
  const n = String(name ?? '').toLowerCase();
  if (!/potion/.test(n) || !/heal/.test(n)) return null;
  if (/supreme/.test(n)) return '10d4+20';
  if (/superior/.test(n)) return '8d4+8';
  if (/greater/.test(n)) return '4d4+4';
  return '2d4+2';
}

/** The first "NdM+K" in a text as { n, sides, plus }, or a flat number as { n: 0, sides: 0, plus }; null if none. */
export function parseDice(text) {
  const t = String(text ?? '');
  const m = /(\d*)\s*d\s*(\d+)\s*(?:([+-])\s*(\d+))?/i.exec(t);
  if (m) return { n: Math.min(Number(m[1] || 1), 40), sides: Math.min(Number(m[2]), 100), plus: m[3] ? (m[3] === '-' ? -1 : 1) * Number(m[4]) : 0 };
  const f = /-?\d+/.exec(t);
  return f ? { n: 0, sides: 0, plus: Number(f[0]) } : null;
}

export const average = (text) => {
  const d = parseDice(text);
  return d ? (d.n * (d.sides + 1)) / 2 + d.plus : 0;
};

export const diceText = (d) => (d.n ? `${d.n}d${d.sides}` : '') + (d.plus ? `${d.plus > 0 && d.n ? '+' : ''}${d.plus}` : d.n ? '' : '0');

const int = (v, lo, hi, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : dflt;
};

/** A foe as the GM writes it: checked and trimmed. Throws a message for a bad field. */
export function cleanFoe(b) {
  const name = String(b?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw new Error('name is required');
  const damage = String(b?.damage ?? '1d6').trim().slice(0, 30);
  if (!parseDice(damage)) throw new Error('damage must be dice like 1d8+2');
  const out = {
    name, look: lookOf(b?.look, FOE_LOOKS), hp: int(b?.hp, 1, 999, 10), ac: int(b?.ac, 1, 40, 12), hit: int(b?.hit, -5, 30, 3), damage,
    words: String(b?.words ?? '').toLowerCase().replace(/[^a-z0-9' -]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200),
  };
  // 0.5: a saving throw bonus (else one from its bonus to hit), and a condition its hit gives on a failed save
  if (b?.save !== undefined && b?.save !== null && b?.save !== '') out.save = int(b.save, -5, 20, 0);
  const rd = b?.rider;
  if (rd && typeof rd === 'object' && rd.cond) {
    const cond = String(rd.cond).toLowerCase().trim();
    if (!CONDITIONS.includes(cond) || BOARD_ONLY.includes(cond)) throw new Error(`rider.cond must be one of ${CONDITIONS.filter((c) => !BOARD_ONLY.includes(c)).join(', ')}`);
    out.rider = { cond, save: abKey(rd.save) ?? 'con', dc: int(rd.dc, 5, 30, 12), ...(rd.rounds ? { rounds: int(rd.rounds, 1, 10, 1) } : {}) };
  }
  return out;
}

/** A foe's saving throw bonus: the GM's, or a rough one from its bonus to hit. */
export const foeSave = (f) => (Number.isFinite(Number(f?.save)) ? Number(f.save) : Math.max(0, (Number(f?.hit) || 0) - 3));

/** The foe an encounter's text names: the GM's own foes first, then the defaults; null when nothing matches. */
export function matchFoe(text, foes) {
  const low = ` ${String(text ?? '').toLowerCase().replace(/[^a-z0-9' ]/g, ' ')} `;
  let best = null;
  for (const f of foes) {
    for (const w of [f.name.toLowerCase(), ...String(f.words ?? '').split(' ')].filter(Boolean)) {
      if (low.includes(` ${w} `) || low.includes(` ${w}s `)) {
        // the longest matching word wins ("giant spider" over "giant"); a tie goes to the earlier foe (the GM's own)
        const len = w.replace(/s$/, '').length;
        if (!best || len > best.len) best = { foe: f, len };
      }
    }
  }
  return best?.foe ?? null;
}

const scaled = (c, level) => ({ ...c, n: c.n * (level >= 17 ? 4 : level >= 11 ? 3 : level >= 5 ? 2 : 1) });

/**
 * A hero's fight stats from what Alexandria knows: sheet vitals (hp, maxHp), the Character module (a D&D Beyond
 * import or typed by hand: ac, level, prof, attacks, spells, spellAttack, spellDc, slots, pact, abilities) and the
 * hero's own inventory (items not on the sheet: weapons, healing potions).
 */
/**
 * A hero's fight numbers from their sheet. `book` is their page in Alexandria's spell book (0.6), when the world has
 * one: { names: [{ name, cost }] known spells and their mana cost, level, castMod, mana: { now, max, top, costs, over } }
 * where mana is set only in a world that casts with mana (the MANA house rule) instead of spell slots.
 */
export function heroStats({ vitals = {}, character = null, items = [], counters = [], book: spellBook = null } = {}) {
  const ch = character && typeof character === 'object' ? character : {};
  const bk = spellBook && typeof spellBook === 'object' ? spellBook : {};
  const level = int(ch.level ?? bk.level, 1, 20, 1);
  const prof = int(ch.prof, 2, 6, 2 + Math.floor((level - 1) / 4));
  const maxHp = int(vitals.maxHp ?? ch.hp?.max, 1, 9999, 8 + 6 * (level - 1));
  const hp = int(vitals.hp ?? ch.hp?.now, -999, 9999, maxHp);
  const ac = int(ch.ac, 1, 40, 12);
  const options = [];
  for (const a of Array.isArray(ch.attacks) ? ch.attacks : []) {
    if (a?.name && parseDice(a.damage)?.sides) options.push({ name: String(a.name).slice(0, 40), hit: int(a.hit, -5, 30, prof + 2), damage: diceText(parseDice(a.damage)), from: 'sheet' });
  }
  const spellKey = (s) => { const k = String(s?.name ?? s ?? '').toLowerCase().trim(); return SPELL_NAMES[k] ?? k; };
  const bookNames = Array.isArray(bk.names) ? bk.names : [];
  const spells = [...(Array.isArray(ch.spells) ? ch.spells : []), ...bookNames].map(spellKey);
  const bookMod = bk.castMod != null ? int(bk.castMod, -5, 10, 0) : null;
  const spellHit = ch.spellAttack != null ? int(ch.spellAttack, -5, 30, prof + 3) : ch.spellDc != null ? int(ch.spellDc, 1, 40, 13) - 8
    : bookMod !== null && bookNames.length ? prof + bookMod : null;
  const mana = manaOf(bk.mana);
  if (spellHit !== null) {
    for (const s of spells) {
      const c = CANTRIPS[s];
      if (c) { const d = scaled(c, level); options.push({ name: titleCase(s), hit: spellHit, damage: `${d.n}${c.die}`, from: 'spell' }); }
    }
  }
  if (!options.length) {
    for (const it of items) {
      const low = String(it?.name ?? '').toLowerCase();
      const w = WEAPONS.find(([k]) => low.includes(k));
      if (w) {
        const magic = int((/\+(\d)/.exec(low) ?? [])[1], 0, 3, 0);
        options.push({ name: String(it.name).slice(0, 40), hit: prof + 3 + magic, damage: magic ? `${w[1]}+${3 + magic}` : `${w[1]}+3`, from: 'pack', itemId: it.id });
      }
    }
  }
  if (!options.length) options.push({ name: 'Fists', hit: prof + 1, damage: '1d4+1', from: 'none' });
  options.sort((a, b) => average(b.damage) + b.hit * 0.5 - (average(a.damage) + a.hit * 0.5));
  const attack = options[0];

  let heal = null;
  const slots = (Array.isArray(ch.slots) ? ch.slots : []).reduce((n, s) => n + Math.max(0, int(s?.max, 0, 9, 0) - int(s?.used, 0, 9, 0)), 0)
    + Math.max(0, int(ch.pact?.max, 0, 9, 0) - int(ch.pact?.used, 0, 9, 0));
  const healName = spells.find((s) => HEALS[s]);
  if (healName && (slots > 0 || ch.mana || mana)) {
    const castMod = spellHit !== null ? Math.max(0, spellHit - prof) : 2;
    heal = { name: titleCase(healName), dice: `1${HEALS[healName]}+${castMod}`, uses: Math.min(2, Math.max(1, slots)) };
  }
  const potions = items.map((it) => ({ itemId: it.id, name: String(it.name).slice(0, 40), qty: int(it.qty, 0, 99, 1), dice: potionDice(it.name) }))
    .filter((p) => p.dice && p.qty > 0);
  // 0.5: the sheet's own spells, slots, saves and conditions for the board
  const saves = savesOf(ch, prof);
  const castMod = spellHit !== null ? Math.max(0, spellHit - prof) : 0;
  const spellDc = ch.spellDc != null ? int(ch.spellDc, 1, 40, 13) : spellHit !== null ? spellHit + 8 : null;
  // a spell's own mana cost (the Game Master's, from the spell book), else the world's cost table
  const own = Object.fromEntries(bookNames.filter((x) => x?.cost != null).map((x) => [spellKey(x), int(x.cost, 0, 999, 0)]));
  const book = [...new Set(spells)].filter((s) => SPELLS[s]).slice(0, 12)
    .map((s) => ({ key: s, name: titleCase(s), level: SPELLS[s].level, kind: SPELLS[s].kind, ...(mana ? { mana: own[s] ?? mana.costs[SPELLS[s].level] ?? 0 } : {}) }));
  // a mana world casts with mana only: the sheet's slots don't count there
  const { slots: slotLeft, pact } = mana ? { slots: {}, pact: null } : slotsOf(ch, counters);
  const wis = modOf(Object.entries(ch.abilities ?? {}).find(([k]) => abKey(k) === 'wis')?.[1]);
  const medProf = (Array.isArray(ch.skills) ? ch.skills : []).find((x) => /medicine/i.test(String(x?.name ?? x)));
  const medicine = wis + (medProf ? prof * (medProf.expertise ? 2 : 1) : 0);
  const insProf = (Array.isArray(ch.skills) ? ch.skills : []).find((x) => /insight/i.test(String(x?.name ?? x)));
  const insight = wis + (insProf ? prof * (insProf.expertise ? 2 : 1) : 0);
  const conditions = [...new Set((Array.isArray(vitals.conditions) ? vitals.conditions : []).map(boardCondition).filter(Boolean))];
  // sheet: false when there is no Character module (a D&D Beyond import or typed in): the numbers are a guess
  return {
    level, hp, maxHp, ac, attack, options: options.slice(0, 4), heal, potions, sheet: !!character,
    spells: book, slots: slotLeft, pact, ...(mana ? { mana } : {}), spellDc: book.length ? spellDc ?? 8 + prof + castMod : null, spellHit: book.length ? spellHit ?? prof + castMod : null, castMod,
    saves, medicine, insight, conditions,
  };
}

/** The mana a hero casts with, or null in a world with spell slots: { now, max, top (highest level, null: any), costs, over }. */
export function manaOf(m) {
  if (!m || typeof m !== 'object' || m.max == null) return null;
  const max = int(m.max, 0, 99999, 0);
  const costs = Array.from({ length: 10 }, (_, i) => int(Array.isArray(m.costs) ? m.costs[i] : undefined, 0, 999, [0, 2, 3, 5, 6, 7, 9, 11, 13, 15][i]));
  return { now: int(m.now ?? max, -9999, 99999, max), max, top: m.top == null ? null : int(m.top, 0, 9, 9), costs, over: m.over === true };
}

const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/** A companion NPC as the GM sets it up. */
export function cleanNpc(b, i = 0) {
  const name = String(b?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw new Error('A companion needs a name');
  const damage = parseDice(b?.damage) ? String(b.damage).trim().slice(0, 30) : '1d6+1';
  const maxHp = int(b?.maxHp, 1, 999, 11);
  return {
    id: /^npc-[a-z0-9]{1,16}$/.test(String(b?.id ?? '')) ? String(b.id) : `npc-${Date.now().toString(36)}${i}`,
    name, look: lookOf(b?.look, LOOKS), maxHp, hp: int(b?.hp, 0, maxHp, maxHp), ac: int(b?.ac, 1, 40, 12), hit: int(b?.hit, -5, 30, 3), damage,
    personId: b?.personId ? String(b.personId).slice(0, 60) : null,
  };
}

export const ROOM_KINDS = ['room', 'hall', 'stairs', 'shrine', 'treasure', 'lair', 'exit', 'water', 'secret'];
