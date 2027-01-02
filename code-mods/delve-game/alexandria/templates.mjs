// Dungeons from templates (0.7). The Game Master starts a delve from a template or a premade dungeon instead of a
// blank page: a template is a shape (the five-room dungeon, a tomb, a lair...) with a role for each room; generating
// it with a size, the party's level and size and a seed fills in names, doors, foes sized to the 5e XP budget, traps
// sized to the level, and treasure. A premade dungeon is a finished draft. Either way the result is a draft (the same
// shape "Make a delve from a page" gives, draft.mjs), so the Game Master edits it the same way before saving, and on
// the game map after. A delve the Game Master likes can be kept as one of the world's own templates.
//
// Plain functions, no database (test/templates.test.mjs).

import { DEFAULT_FOES } from './rules.mjs';

/** XP budget per character, by party level: [low, moderate, high] (SRD 5.2.1, "Combat Encounters"). */
export const XP_BUDGET = [
  null, [50, 75, 100], [100, 150, 200], [150, 225, 400], [250, 375, 500], [500, 750, 1100], [600, 1000, 1400],
  [750, 1300, 1700], [1000, 1700, 2100], [1300, 2000, 2600], [1600, 2300, 3100], [1900, 2900, 4100],
  [2200, 3700, 4700], [2600, 4200, 5400], [2900, 4900, 6200], [3300, 5400, 7800], [3800, 6100, 9800],
  [4500, 7200, 11700], [5000, 8700, 14200], [5500, 10700, 17200], [6400, 13200, 22000],
];

/** XP of the default foes (their SRD 5.1 creature: giant rat, swarm of bats, ... ; Dark mage = cult fanatic). */
export const FOE_XP = {
  'd-rat': 25, 'd-swarm': 50, 'd-spider': 200, 'd-ooze': 100, 'd-ghost': 200, 'd-goblin': 50, 'd-orc': 100, 'd-bandit': 25,
  'd-cultist': 25, 'd-wolf': 50, 'd-ogre': 450, 'd-imp': 200, 'd-mimic': 450, 'd-mage': 450, 'd-knight': 700, 'd-crab': 25,
};

/** A foe's XP: its own, a default foe's, or a rough guess from its numbers (the GM's own foes have no CR). */
export function xpOf(f) {
  if (Number.isFinite(Number(f?.xp)) && Number(f.xp) > 0) return Number(f.xp);
  if (FOE_XP[f?.id]) return FOE_XP[f.id];
  const d = DEFAULT_FOES.find((x) => x.name.toLowerCase() === String(f?.name ?? '').toLowerCase());
  if (d) return FOE_XP[d.id];
  // about the CR whose hit points it has (DMG-style guess), rounded to the XP of that CR
  const hp = Number(f?.hp) || 10;
  const steps = [[6, 10], [35, 25], [49, 50], [70, 100], [85, 200], [100, 450], [115, 700], [130, 1100], [145, 1800], [160, 2300], [175, 2900], [190, 3900], [Infinity, 5000]];
  return steps.find(([top]) => hp <= top)[1];
}

/** How hard an encounter worth `xp` is for `party` heroes of `level`: trivial, low, moderate, high or over. */
export function rate(xp, level, party) {
  const b = XP_BUDGET[Math.max(1, Math.min(20, Math.round(level) || 1))].map((v) => v * Math.max(1, party));
  if (xp > b[2]) return 'over';
  if (xp > b[1]) return 'high';
  if (xp > b[0]) return 'moderate';
  if (xp >= b[0] / 2) return 'low';
  return 'trivial';
}

/** The doors a room can have: how the way in from the room it opens off works. */
export const DOORS = ['open', 'door', 'stuck', 'locked', 'secret'];
/** What a room holds. */
export const CONTENTS = ['empty', 'foes', 'boss', 'trap', 'treasure', 'puzzle', 'hazard'];
const SIZES = { small: 0, medium: 2, large: 5 };

// Trap DCs and damage by level (SRD 5.1 "Traps": setback and dangerous).
const trapDC = (level, deadly) => (deadly ? 14 : 11) + (level >= 11 ? 3 : level >= 5 ? 1 : 0);
const trapDamage = (level, deadly) => (deadly ? ['2d10', '4d10', '10d10', '18d10'] : ['1d10', '2d10', '4d10', '10d10'])[level >= 17 ? 3 : level >= 11 ? 2 : level >= 5 ? 1 : 0];
const lockDC = (level) => (level >= 11 ? 20 : level >= 5 ? 15 : 12);

// Room slot: role (shown to the GM), kind (the map mark), content, door, names to pick from.
const S = (role, kind, content, door, names, from = -1) => ({ role, kind, content, door, names, from });

/** The built-in templates. `foes`: the default foes this kind of place is full of; `filler`: rooms a bigger size adds. */
export const TEMPLATES = [
  {
    id: 'five-room', name: 'Five-room dungeon', blurb: 'The classic short delve: a guarded way in, a puzzle, a setback, the big fight and a reward with a twist.',
    foes: ['d-goblin', 'd-wolf', 'd-orc', 'd-ogre', 'd-spider'], boss: ['d-ogre', 'd-orc', 'd-knight'],
    rooms: [
      S('Entrance and guardian', 'hall', 'foes', 'open', ['Guard post', 'Broken gate', 'Watch hall', 'Cave mouth']),
      S('Puzzle or talk', 'shrine', 'puzzle', 'door', ['Riddle hall', 'Old shrine', 'Talking statue', 'Sealed archive'], 0),
      S('Trick or setback', 'room', 'trap', 'stuck', ['Collapsed passage', 'Flooded steps', 'False vault', 'Pit gallery'], 1),
      S('Climax', 'lair', 'boss', 'locked', ['Chieftain\'s hall', 'Great cavern', 'Throne room', 'Den'], 2),
      S('Reward and twist', 'treasure', 'treasure', 'secret', ['Hidden hoard', 'Secret chapel', 'Back vault', 'Map room'], 3),
    ],
    filler: [S('Side room', 'room', 'foes', 'door', ['Barracks', 'Store room', 'Kennels', 'Mess hall']), S('Quiet room', 'room', 'empty', 'open', ['Old cell', 'Empty chamber', 'Rubble room', 'Well room'])],
    signs: ['Fresh tracks in the dust', 'A distant drum', 'The smell of smoke and meat', 'A bone, gnawed clean'],
  },
  {
    id: 'tomb', name: 'Tomb', blurb: 'A sealed resting place: traps for robbers, the restless dead, and a burial hoard behind the last door.',
    foes: ['d-ghost', 'd-ooze', 'd-rat', 'd-swarm', 'd-knight'], boss: ['d-knight', 'd-ghost', 'd-mage'],
    rooms: [
      S('Sealed entry', 'hall', 'trap', 'stuck', ['Sealed door', 'Mourners\' hall', 'Stair of names']),
      S('Antechamber', 'room', 'foes', 'door', ['Antechamber', 'Hall of urns', 'Ossuary'], 0),
      S('False tomb', 'room', 'trap', 'door', ['False tomb', 'Offering room', 'Painted crypt'], 1),
      S('Guardian', 'shrine', 'boss', 'locked', ['Guardian\'s crypt', 'Bone chapel', 'Hall of the watcher'], 1),
      S('Burial chamber', 'treasure', 'treasure', 'secret', ['Burial chamber', 'Hidden sarcophagus', 'Grave hoard'], 3),
    ],
    filler: [S('Crypt', 'room', 'foes', 'door', ['Crypt', 'Niche hall', 'Catacomb']), S('Collapsed crypt', 'room', 'hazard', 'stuck', ['Fallen crypt', 'Sunken niche', 'Dust hall'])],
    signs: ['A cold draught that smells of dust', 'Scratching inside the walls', 'A candle that was not lit before', 'Whispered names'],
  },
  {
    id: 'lair', name: 'Monster lair', blurb: 'One beast\'s home and its hangers-on: tunnels, a feeding ground, and the lair itself.',
    foes: ['d-wolf', 'd-spider', 'd-swarm', 'd-rat', 'd-crab'], boss: ['d-ogre', 'd-mimic', 'd-spider'],
    rooms: [
      S('Cave mouth', 'hall', 'empty', 'open', ['Cave mouth', 'Gully', 'Root tunnel']),
      S('Hunting ground', 'room', 'foes', 'open', ['Bone field', 'Feeding cave', 'Nest'], 0),
      S('Narrow way', 'water', 'hazard', 'open', ['Underground stream', 'Narrow crawl', 'Slick ledge'], 1),
      S('The lair', 'lair', 'boss', 'open', ['The lair', 'Great den', 'Brood cavern'], 2),
      S('Old victims', 'treasure', 'treasure', 'open', ['Victims\' pile', 'Lost camp', 'Glittering pool'], 3),
    ],
    filler: [S('Side tunnel', 'room', 'foes', 'open', ['Side tunnel', 'Burrow', 'Damp cave']), S('Dead end', 'room', 'empty', 'open', ['Dead end', 'Echoing cave', 'Drip cave'])],
    signs: ['Claw marks on the stone', 'A low growl', 'Scattered bones', 'Musk heavy in the air'],
  },
  {
    id: 'hideout', name: 'Bandit hideout', blurb: 'Outlaws in an old cellar or fort: lookouts, a common room, a locked strongroom and a way out the back.',
    foes: ['d-bandit', 'd-wolf', 'd-cultist', 'd-orc'], boss: ['d-knight', 'd-mage', 'd-orc'],
    rooms: [
      S('Lookout', 'hall', 'foes', 'open', ['Lookout', 'Trapdoor', 'Old cellar']),
      S('Common room', 'room', 'foes', 'door', ['Common room', 'Bunk room', 'Card room'], 0),
      S('Strongroom', 'treasure', 'treasure', 'locked', ['Strongroom', 'Loot store', 'Counting room'], 1),
      S('Leader', 'lair', 'boss', 'door', ['Captain\'s room', 'War room', 'Chief\'s quarters'], 1),
      S('Bolt hole', 'exit', 'trap', 'secret', ['Bolt hole', 'Smugglers\' tunnel', 'Back stair'], 3),
    ],
    filler: [S('Store room', 'room', 'empty', 'door', ['Store room', 'Kitchen', 'Stable']), S('Guard room', 'room', 'foes', 'door', ['Guard room', 'Armoury', 'Kennel'])],
    signs: ['Laughter behind a door', 'A dropped playing card', 'Boot prints in mud', 'A whistle, answered'],
  },
  {
    id: 'temple', name: 'Ruined temple', blurb: 'A shrine gone bad: cultists, an altar that should not be touched, and a sealed undercroft.',
    foes: ['d-cultist', 'd-imp', 'd-ghost', 'd-bandit'], boss: ['d-mage', 'd-knight', 'd-imp'],
    rooms: [
      S('Broken steps', 'hall', 'empty', 'open', ['Broken steps', 'Fallen porch', 'Pilgrims\' gate']),
      S('Nave', 'room', 'foes', 'door', ['Nave', 'Prayer hall', 'Choir'], 0),
      S('Altar', 'shrine', 'puzzle', 'open', ['Black altar', 'Defiled shrine', 'Font'], 1),
      S('Undercroft', 'stairs', 'trap', 'secret', ['Undercroft stair', 'Hidden stair', 'Crypt door'], 2),
      S('Sanctum', 'lair', 'boss', 'locked', ['Inner sanctum', 'High priest\'s hall', 'Summoning room'], 3),
      S('Reliquary', 'treasure', 'treasure', 'door', ['Reliquary', 'Vestry', 'Treasury'], 4),
    ],
    filler: [S('Cell', 'room', 'foes', 'door', ['Monk cell', 'Dormitory', 'Scriptorium']), S('Cloister', 'room', 'empty', 'open', ['Cloister', 'Garden', 'Bell tower'])],
    signs: ['Chanting, far off', 'Incense where none should burn', 'Wax drips, still warm', 'A symbol scratched fresh'],
  },
];

const TREASURE = [
  [['a purse of coins', 'a silver ring', 'a potion of healing'], ['a sack of coins', 'a jewelled dagger', 'two potions of healing'], ['a chest of coins', 'a gem-set crown', 'a potion of greater healing'], ['a hoard of coins', 'a rare gem', 'a potion of superior healing']],
];
const tier = (level) => (level >= 17 ? 3 : level >= 11 ? 2 : level >= 5 ? 1 : 0);

/** A small seeded random number source (mulberry32), so a seed always makes the same dungeon. */
export function rng(seed) {
  let a = typeof seed === 'number' ? seed >>> 0 : [...String(seed)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pickOf = (r, list) => list[Math.floor(r() * list.length)];

/**
 * A group of foes worth about `band` (0 low, 1 moderate, 2 high) of the party's budget: the biggest foe from `pool`
 * that fits (a boss leads), then kinds that fill the rest, at most 6 in all (the fight board holds 6).
 */
export function foeGroup(pool, band, level, party, r, boss = []) {
  const budget = XP_BUDGET[level][band] * party;
  const byId = (id) => DEFAULT_FOES.find((f) => f.id === id);
  const out = [];
  let left = budget;
  if (boss.length) {
    const fits = boss.map(byId).filter((f) => f && FOE_XP[f.id] <= budget);
    const lead = fits.sort((a, b) => FOE_XP[b.id] - FOE_XP[a.id])[0] ?? boss.map(byId).filter(Boolean).sort((a, b) => FOE_XP[a.id] - FOE_XP[b.id])[0];
    out.push({ foe: lead, n: 1 });
    left -= FOE_XP[lead.id];
  }
  // then up to two kinds that fill the rest within 6 foes in all (the board holds 6) (a kind too small for that makes way for a bigger one)
  for (let k = 0; k < 2 && left > 0; k++) {
    const count = out.reduce((s, x) => s + x.n, 0);
    if (count >= 6) break;
    const kinds = pool.map(byId).filter((f) => f && FOE_XP[f.id] <= left && !out.some((x) => x.foe.id === f.id));
    if (!kinds.length) break;
    const big = kinds.filter((f) => FOE_XP[f.id] * (6 - count) >= left * 0.75);
    const f = big.length ? pickOf(r, big) : kinds.sort((a, b) => FOE_XP[b.id] - FOE_XP[a.id])[0];
    const n = Math.max(1, Math.min(6 - count, Math.floor(left / FOE_XP[f.id])));
    out.push({ foe: f, n });
    left -= n * FOE_XP[f.id];
    if (left < budget * 0.25) break;
  }
  if (!out.length) out.push({ foe: pool.map(byId).filter(Boolean).sort((a, b) => FOE_XP[a.id] - FOE_XP[b.id])[0], n: 1 });
  return out;
}
/** "wolf" -> "wolves", "rat" -> "rats". */
export const plural = (w) => (/f$/.test(w) ? w.replace(/f$/, 'ves') : /(s|x|ch|sh)$/.test(w) ? `${w}es` : `${w}s`);
const singular = (w) => w.replace(/ves$/, 'f').replace(/(ses|xes|ches|shes)$/, (m) => m.slice(0, -2)).replace(/s$/, '');
const groupText = (g) => g.map((x) => `${x.n} ${x.n > 1 ? plural(x.foe.name.toLowerCase()) : x.foe.name.toLowerCase()}`).join(' and ');
const groupXp = (g) => g.reduce((s, x) => s + x.n * FOE_XP[x.foe.id], 0);

/**
 * Fill a template in: { size: small|medium|large, level 1-20, party 1-8, seed } -> a draft (draft.mjs shape) whose
 * rooms also carry door, links (rooms it also joins, for loops), content, foes (text, for the game) and role.
 */
export function generate(tpl, { size = 'small', level = 1, party = 4, seed = 1 } = {}) {
  const L = Math.max(1, Math.min(20, Math.round(Number(level)) || 1));
  const P = Math.max(1, Math.min(8, Math.round(Number(party)) || 4));
  const r = rng(`${tpl.id}:${seed}`);
  const slots = tpl.rooms.map((s) => ({ ...s }));
  // a bigger size adds filler rooms off the rooms before the climax
  const climax = Math.max(0, slots.findIndex((s) => s.content === 'boss'));
  for (let i = 0; i < (SIZES[size] ?? 0); i++) {
    const f = { ...pickOf(r, tpl.filler) };
    f.from = Math.floor(r() * Math.max(1, climax));
    slots.splice(climax, 0, f);
    for (const s of slots.slice(climax + 1)) if (s.from >= climax) s.from += 1;
  }
  const used = new Set();
  const nameOf = (s) => {
    const free = s.names.filter((n) => !used.has(n));
    let n = free.length ? pickOf(r, free) : `${pickOf(r, s.names)} ${used.size + 1}`;
    used.add(n);
    return n;
  };
  const rooms = slots.map((s) => ({ ...s, name: nameOf(s) }));
  const traps = [];
  const out = rooms.map((s, i) => {
    const from = s.from >= 0 && s.from < i ? rooms[s.from].name : i > 0 ? rooms[i - 1].name : '';
    const door = i === 0 ? 'open' : s.door;
    const room = { name: s.name, notes: `${s.role}.`, from, kind: s.kind, state: 'unexplored', loot: [], lock: 0, door, links: [], content: s.content, foes: '', role: s.role };
    if (door === 'locked' || door === 'stuck' || door === 'secret') room.lock = lockDC(L);
    if (s.content === 'foes' || s.content === 'boss') {
      const g = foeGroup(tpl.foes, s.content === 'boss' ? 2 : r() < 0.5 ? 0 : 1, L, P, r, s.content === 'boss' ? tpl.boss : []);
      room.foes = groupText(g);
      room.notes += ` Foes: ${room.foes} (${groupXp(g)} XP).`;
    }
    if (s.content === 'trap' || s.content === 'hazard') {
      const deadly = s.content === 'trap' && r() < 0.35;
      const kind = s.content === 'hazard' ? pickOf(r, [['Loose rocks', 'DEX', 'bludgeoning'], ['Bad air', 'CON', 'poison'], ['Slick drop', 'DEX', 'bludgeoning']]) : pickOf(r, [['Pit', 'DEX', 'bludgeoning'], ['Dart wall', 'DEX', 'piercing'], ['Poison needle', 'CON', 'poison'], ['Falling block', 'DEX', 'bludgeoning'], ['Fire jet', 'DEX', 'fire']]);
      traps.push({ name: `${kind[0]} (${s.name})`, room: s.name, trigger: s.content === 'hazard' ? 'Crossing the room' : 'A pressure plate or tripwire', check: `${kind[1]} save DC ${trapDC(L, deadly)}`, effect: `${trapDamage(L, deadly)} ${kind[2]}${kind[1] === 'DEX' ? ', half on a save' : ''}` });
      room.notes += ` ${s.content === 'trap' ? 'Trap' : 'Hazard'}: ${kind[0].toLowerCase()}.`;
    }
    if (s.content === 'treasure' || s.content === 'boss') room.loot = [pickOf(r, TREASURE[0][tier(L)])];
    if (s.content === 'treasure') room.loot.push(pickOf(r, TREASURE[0][tier(L)].filter((x) => !room.loot.includes(x))));
    if (s.content === 'puzzle') room.notes += ' A riddle, a mechanism or someone to talk past (no fight unless it goes wrong).';
    return room;
  });
  // one loop on medium and large: a quiet way round from an early room to a room before the climax
  const boss = out.findIndex((x) => x.content === 'boss');
  if (rooms.length >= 6 && boss > 3) {
    const a = 1 + Math.floor(r() * Math.max(1, boss - 3));
    // never past the climax's door: a loop is a second way round, not a way past the big fight
    const b = Math.min(boss - 1, a + 2 + Math.floor(r() * 2));
    // nor round a door that is shut: every room from b back to where the two ways meet must be open
    const up = (i) => { const list = [out[i]]; for (let at = out[i]; at?.from;) { at = out.find((x) => x.name === at.from); if (!at) break; list.push(at); } return list; };
    const common = new Set(up(a));
    const shut = up(b).slice(0, up(b).findIndex((x) => common.has(x))).some((x) => ['secret', 'locked', 'stuck'].includes(x.door));
    if (b > a + 1 && !shut && out[b].from !== out[a].name && out[a].from !== out[b].name) out[a].links.push(out[b].name);
  }
  // the wandering table: the place's own foes in small groups
  const high = XP_BUDGET[L][2] * P;
  const encounters = tpl.foes.filter((id) => (FOE_XP[id] ?? 0) <= high / 2).map((id) => {
    const g = foeGroup([id], 0, L, P, r);
    const n = g[0].n;
    return `${n > 1 ? `1d${n <= 4 ? 4 : n <= 6 ? 6 : 8}` : '1'} ${n > 1 ? plural(g[0].foe.name.toLowerCase()) : g[0].foe.name.toLowerCase()}`;
  });
  return { name: tpl.name, place: '', cleared: false, rooms: out, encounters, signs: [...tpl.signs], traps, foes: [] };
}

/** The XP check of a draft: each room with foes and how hard it is for the party; foes are matched by name. */
export function checkDraft(draft, { level = 1, party = 4, foes = [] } = {}) {
  const known = [...foes, ...DEFAULT_FOES];
  const find = (name) => {
    const low = singular(name.toLowerCase());
    return known.find((f) => f.name.toLowerCase() === low || f.name.toLowerCase() === name.toLowerCase()) ?? known.find((f) => String(f.words ?? '').split(' ').includes(low));
  };
  const rooms = [];
  for (const rm of draft.rooms ?? []) {
    if (!rm.foes) continue;
    let xp = 0;
    const unknown = [];
    for (const part of String(rm.foes).split(/\s+and\s+|,\s*/)) {
      const m = part.trim().match(/^(\d+)\s+(.+)$/);
      const n = m ? Number(m[1]) : 1;
      const f = find((m ? m[2] : part).trim());
      if (f) xp += n * xpOf(f); else unknown.push(part.trim());
    }
    rooms.push({ name: rm.name, xp, rating: rate(xp, level, party), ...(unknown.length ? { unknown } : {}) });
  }
  const budget = XP_BUDGET[Math.max(1, Math.min(20, level))].map((v) => v * party);
  return { level, party, budget: { low: budget[0], moderate: budget[1], high: budget[2] }, rooms, total: rooms.reduce((s, x) => s + x.xp, 0) };
}

/** Premade dungeons: finished drafts to start from (made for this game, not from any book). */
export const PREMADE = [
  {
    id: 'sunken-crypt', name: 'The Sunken Crypt', blurb: 'A flooded crypt under an old chapel: 7 rooms for a level 1 to 3 party.', level: 2,
    draft: {
      name: 'The Sunken Crypt', place: 'Under the chapel on the marsh road', cleared: false,
      rooms: [
        { name: 'Gatehouse', notes: 'Rusted portcullis, half raised. Rats nest in the gate, and a grey ooze waits in the murder hole above.', from: '', kind: 'hall', state: 'unexplored', loot: [], lock: 0, door: 'open', links: [], content: 'foes', foes: '1 grey ooze and 4 giant rats', role: 'Entrance and guardian' },
        { name: 'Flooded well room', notes: 'Knee-deep black water. Something moves under it (giant crabs).', from: 'Gatehouse', kind: 'water', state: 'unexplored', loot: ['a silver ring'], lock: 0, door: 'door', links: [], content: 'foes', foes: '3 giant crabs', role: 'Side room' },
        { name: 'Ossuary', notes: 'Walls of skulls. A pressure plate under the third skull row.', from: 'Gatehouse', kind: 'room', state: 'unexplored', loot: [], lock: 0, door: 'door', links: ['Flooded well room'], content: 'trap', foes: '', role: 'Trick or setback' },
        { name: 'Chapel of the drowned', notes: 'An altar asks a riddle: what drowns but never dies? (the reflection). Answer and the next door opens.', from: 'Ossuary', kind: 'shrine', state: 'unexplored', loot: [], lock: 12, door: 'stuck', links: [], content: 'puzzle', foes: '', role: 'Puzzle or talk' },
        { name: 'Bone chapel', notes: 'The crypt keepers, two specters, and their bats.', from: 'Chapel of the drowned', kind: 'lair', state: 'unexplored', loot: ['a potion of healing'], lock: 12, door: 'locked', links: [], content: 'boss', foes: '2 specters and 2 bat swarms', role: 'Climax' },
        { name: 'Drowned vault', notes: 'Behind a loose panel in the bone chapel: the chapel\'s old offerings.', from: 'Bone chapel', kind: 'treasure', state: 'unexplored', loot: ['a purse of coins', 'a jewelled dagger'], lock: 12, door: 'secret', links: [], content: 'treasure', foes: '', role: 'Reward and twist' },
        { name: 'Marsh stair', notes: 'A way out to the marsh, and back in for whatever lives there.', from: 'Flooded well room', kind: 'exit', state: 'unexplored', loot: [], lock: 0, door: 'open', links: [], content: 'empty', foes: '', role: 'Way out' },
      ],
      encounters: ['1d4 giant rats', '1 bat swarm', '1d4 giant crabs', '1 grey ooze', '1 specter'],
      signs: ['Water drips somewhere ahead', 'A cold that bites the fingers', 'Bones shift in the dark', 'A bell, far under the water'],
      traps: [{ name: 'Skull plate', room: 'Ossuary', trigger: 'Stepping on the third skull row', check: 'DEX save DC 12', effect: '2d10 piercing, half on a save' }],
      foes: [],
    },
  },
  {
    id: 'goblin-warren', name: 'Goblin Warren', blurb: 'A goblin tribe\'s tunnels under a hill, with their wolves and a captured ogre: 8 rooms for a level 3 party.', level: 3,
    draft: {
      name: 'Goblin Warren', place: 'Under the hill past the old mill', cleared: false,
      rooms: [
        { name: 'Hill door', notes: 'A hidden door in the hillside. Goblin lookouts.', from: '', kind: 'hall', state: 'unexplored', loot: [], lock: 0, door: 'open', links: [], content: 'foes', foes: '6 goblins', role: 'Entrance and guardian' },
        { name: 'Kennels', notes: 'Wolves on long chains: loud.', from: 'Hill door', kind: 'room', state: 'unexplored', loot: [], lock: 0, door: 'open', links: [], content: 'foes', foes: '6 wolves', role: 'Side room' },
        { name: 'Mess cave', notes: 'Cooking fires and scraps. Most of the tribe eats here at dusk.', from: 'Hill door', kind: 'room', state: 'unexplored', loot: ['a sack of coins'], lock: 0, door: 'door', links: ['Kennels'], content: 'foes', foes: '3 goblins and 3 orcs', role: 'Side room' },
        { name: 'Pit run', notes: 'A tunnel with a covered pit, the goblins jump it.', from: 'Mess cave', kind: 'room', state: 'unexplored', loot: [], lock: 0, door: 'open', links: [], content: 'trap', foes: '', role: 'Trick or setback' },
        { name: 'Ogre pen', notes: 'A chained ogre the goblins starve. It can be talked to (it hates them).', from: 'Pit run', kind: 'room', state: 'unexplored', loot: [], lock: 15, door: 'locked', links: [], content: 'puzzle', foes: '', role: 'Puzzle or talk' },
        { name: 'Chief\'s hall', notes: 'The goblin boss on a throne of shields, with guards, orc champions and two ogre brutes.', from: 'Pit run', kind: 'lair', state: 'unexplored', loot: ['a jewelled dagger'], lock: 0, door: 'door', links: [], content: 'boss', foes: '2 ogres and 2 orcs and 2 goblins', role: 'Climax' },
        { name: 'Shiny pile', notes: 'Behind the throne: everything the tribe stole.', from: 'Chief\'s hall', kind: 'treasure', state: 'unexplored', loot: ['a sack of coins', 'two potions of healing'], lock: 15, door: 'secret', links: [], content: 'treasure', foes: '', role: 'Reward and twist' },
        { name: 'Back burrow', notes: 'A crawl out to the mill stream.', from: 'Kennels', kind: 'exit', state: 'unexplored', loot: [], lock: 0, door: 'open', links: [], content: 'empty', foes: '', role: 'Way out' },
      ],
      encounters: ['1d4 goblins', '1d4 goblins', '1d4 wolves', '1 orc', '1d4 giant rats'],
      signs: ['Goblin laughter, echoing', 'A wolf howls inside the hill', 'Smoke from a crack in the ground', 'A trail of dropped bones'],
      traps: [{ name: 'Covered pit', room: 'Pit run', trigger: 'Walking down the middle of the tunnel', check: 'DEX save DC 12', effect: '2d10 bludgeoning, half on a save' }],
      foes: [],
    },
  },
];

/** A delve kept as a template: its draft, with the rooms' state reset and the GM's notes kept. */
export function asTemplate(draft) {
  return { ...draft, cleared: false, rooms: (draft.rooms ?? []).map((r) => ({ ...r, state: 'unexplored' })) };
}
