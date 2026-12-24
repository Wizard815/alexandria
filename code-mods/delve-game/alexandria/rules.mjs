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
  { id: 'd-wolf', name: 'Wolf', look: 14, hp: 11, ac: 13, hit: 4, damage: '2d4+2', words: 'wolf wolves beast hound hunt' },
  { id: 'd-ogre', name: 'Ogre', look: 15, hp: 59, ac: 11, hit: 6, damage: '2d8+4', words: 'ogre giant brute cyclops' },
  { id: 'd-imp', name: 'Imp', look: 16, hp: 10, ac: 13, hit: 5, damage: '1d4+3', words: 'imp demon devil fiend' },
  { id: 'd-mimic', name: 'Mimic', look: 17, hp: 58, ac: 12, hit: 5, damage: '1d8+3', words: 'mimic chest' },
  { id: 'd-mage', name: 'Dark mage', look: 18, hp: 22, ac: 12, hit: 5, damage: '2d8', words: 'mage wizard necromancer warlock' },
  { id: 'd-knight', name: 'Black knight', look: 19, hp: 52, ac: 18, hit: 5, damage: '1d10+3', words: 'knight guard soldier skeleton' },
  { id: 'd-crab', name: 'Giant crab', look: 9, hp: 13, ac: 15, hit: 3, damage: '1d6+1', words: 'crab crabs' },
];

/** Damage cantrips: dice at level 1 (more dice at 5, 11 and 17). `save` ones roll against the spell save DC instead. */
export const CANTRIPS = {
  'fire bolt': { die: 'd10', n: 1 }, 'eldritch blast': { die: 'd10', n: 1 }, 'ray of frost': { die: 'd8', n: 1 },
  'sacred flame': { die: 'd8', n: 1, save: true }, 'shocking grasp': { die: 'd8', n: 1 }, 'chill touch': { die: 'd8', n: 1 },
  'acid splash': { die: 'd6', n: 1, save: true }, 'poison spray': { die: 'd12', n: 1, save: true }, 'produce flame': { die: 'd8', n: 1 },
  'vicious mockery': { die: 'd4', n: 1, save: true }, 'thorn whip': { die: 'd6', n: 1 }, 'toll the dead': { die: 'd8', n: 1, save: true },
  'word of radiance': { die: 'd6', n: 1, save: true }, 'mind sliver': { die: 'd6', n: 1, save: true }, 'frostbite': { die: 'd6', n: 1, save: true },
};

/** Healing spells a hero casts on a friend who is down to half or less (slots allowing). */
export const HEALS = { 'healing word': 'd4', 'cure wounds': 'd8', 'mass healing word': 'd4', 'prayer of healing': 'd8' };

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
  return {
    name, look: lookOf(b?.look, FOE_LOOKS), hp: int(b?.hp, 1, 999, 10), ac: int(b?.ac, 1, 40, 12), hit: int(b?.hit, -5, 30, 3), damage,
    words: String(b?.words ?? '').toLowerCase().replace(/[^a-z0-9' -]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200),
  };
}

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
export function heroStats({ vitals = {}, character = null, items = [] } = {}) {
  const ch = character && typeof character === 'object' ? character : {};
  const level = int(ch.level, 1, 20, 1);
  const prof = int(ch.prof, 2, 6, 2);
  const maxHp = int(vitals.maxHp ?? ch.hp?.max, 1, 9999, 8 + 6 * (level - 1));
  const hp = int(vitals.hp ?? ch.hp?.now, -999, 9999, maxHp);
  const ac = int(ch.ac, 1, 40, 12);
  const options = [];
  for (const a of Array.isArray(ch.attacks) ? ch.attacks : []) {
    if (a?.name && parseDice(a.damage)?.sides) options.push({ name: String(a.name).slice(0, 40), hit: int(a.hit, -5, 30, prof + 2), damage: diceText(parseDice(a.damage)), from: 'sheet' });
  }
  const spells = (Array.isArray(ch.spells) ? ch.spells : []).map((s) => String(s?.name ?? s ?? '').toLowerCase().trim());
  const spellHit = ch.spellAttack != null ? int(ch.spellAttack, -5, 30, prof + 3) : ch.spellDc != null ? int(ch.spellDc, 1, 40, 13) - 8 : null;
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
  if (healName && (slots > 0 || ch.mana)) {
    const castMod = spellHit !== null ? Math.max(0, spellHit - prof) : 2;
    heal = { name: titleCase(healName), dice: `1${HEALS[healName]}+${castMod}`, uses: Math.min(2, Math.max(1, slots)) };
  }
  const potions = items.map((it) => ({ itemId: it.id, name: String(it.name).slice(0, 40), qty: int(it.qty, 0, 99, 1), dice: potionDice(it.name) }))
    .filter((p) => p.dice && p.qty > 0);
  // sheet: false when there is no Character module (a D&D Beyond import or typed in): the numbers are a guess
  return { level, hp, maxHp, ac, attack, options: options.slice(0, 4), heal, potions, sheet: !!character };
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
