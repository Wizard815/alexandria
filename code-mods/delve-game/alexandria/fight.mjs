// Turn-based fights on a small board (Lantern Deep 0.4). The mod keeps the fight (delve_game_state.fight) and rolls
// every die here, so the Game Master's game and every player's game show the same thing.
//
// The board is 11 x 7 cells with a few pillars; heroes start on the left, foes on the right. Each round goes in
// initiative order: players rolled theirs once for the dive (the mod keeps it), foes roll when the fight starts. On
// its turn a unit moves up to its speed (6 cells, diagonals count 1) and takes one action: an attack (a weapon or an
// attack cantrip, chosen from the sheet), a healing spell, a healing potion, or Dash (move again). The turn ends after
// the action, or with End turn. A player runs their own hero; the Game Master runs companions and the foes, or lets
// the foes' simple mind run them (close in, hit the weakest in reach, run when nearly dead).
//
// 0.5 adds what 5e does at 0 hit points and the rest of a caster's turn:
//   - death saves: a player's hero at 0 HP is dying, not out. On their turn they roll a death save (10 or more is a
//     success, a 1 counts two failures, a 20 brings them back with 1 HP); three successes and they are stable, three
//     failures and they are dead. A hit on a dying hero is a failure (a crit two), damage of their max HP or more
//     kills outright. A friend next to them can stabilize them (Medicine, DC 10), and any healing brings them back.
//   - conditions (rules.mjs CONDITIONS): advantage and disadvantage on attacks, no moving, lost turns, auto-crits up
//     close; with a number of rounds, or until a save at the end of each of the creature's turns. Heroes start with
//     the ones on their sheet; spells and some foes' hits (a wolf's bite knocks prone) give them; the GM can too.
//   - spells from the sheet (rules.mjs SPELLS): cast with a spell slot (the lowest that fits, or one asked for),
//     attacks, saves, areas on a cell (friends in it too), sleep, buffs and heals; concentration ends when the caster
//     fails a Constitution save after damage, drops, or casts another.
//     In a world that casts with mana (the MANA house rule, 0.6) a spell costs mana from the hero's pool instead.
//
// Players get their own hero's numbers only; foes and other heroes show how they look (healthOf). A health check (an action, Insight against
// INSIGHT_DC) that succeeds shows that foe's hit points to the whole party for the rest of the fight.
//
// Pure functions: the routes in index.mjs load and save the state. `rng` is () => [0, 1).
import { BOARD_ONLY, CONDITIONS, SPELLS, foeSave, parseDice } from './rules.mjs';

export const BOARD_W = 11;
export const BOARD_H = 7;
export const SPEED = 6;
export const INSIGHT_DC = 12;
const RANGED_WEAPON = /\b(bow|longbow|shortbow|crossbow|sling|dart|javelin|blowgun)\b/i;
const RANGED_FOE = /\b(archer|bowman|slinger|spitter|mage|caster|shaman|priest|wisp|cultist|ritualist)\b/i;
const LOG_KEEP = 80;

const d = (rng, sides) => 1 + Math.floor(rng() * sides);

/** What each condition does on the board. */
export const COND = {
  prone: { atkDis: 1, meleeAdv: 1, rangedDis: 1 },
  poisoned: { atkDis: 1 },
  frightened: { atkDis: 1 },
  blinded: { atkDis: 1, vsAdv: 1 },
  restrained: { atkDis: 1, vsAdv: 1, still: 1, dexDis: 1 },
  grappled: { still: 1 },
  paralyzed: { out: 1, vsAdv: 1, meleeCrit: 1, failStrDex: 1, still: 1 },
  stunned: { out: 1, vsAdv: 1, failStrDex: 1, still: 1 },
  unconscious: { out: 1, vsAdv: 1, meleeCrit: 1, failStrDex: 1, still: 1, wake: 1 },
  incapacitated: { out: 1 },
  laughing: { out: 1, meleeAdv: 1, rangedDis: 1, still: 1 },
  invisible: { atkAdv: 1, vsDis: 1 },
  marked: { vsAdv: 1, once: 1 },
  blessed: { bless: 1 },
  shielded: { ac: 2 },
};
const flag = (u, f) => (u.conds ?? []).some((c) => COND[c.name]?.[f]);
const has = (u, name) => (u.conds ?? []).some((c) => c.name === name);
/** A player's hero at 0 HP who is neither stable nor dead: they roll death saves on their turn. */
export const dying = (u) => !!(u && u.kind === 'pc' && u.down && !u.fled && u.ds && !u.ds.stable && !u.ds.dead);
const acOf = (u) => (Number(u.ac) || 10) + (flag(u, 'ac') ? 2 : 0);
const saveOf = (u, ab) => (u.side === 'foe' ? Number(u.save) || 0 : Number(u.saves?.[ab]) || 0);
const err = (msg, status = 400) => Object.assign(new Error(msg), { status });

/** Roll a dice text ("2d6+3"); a crit doubles the dice. */
export function rollDice(text, rng, crit = false) {
  const p = parseDice(text);
  if (!p) return { total: 0, rolls: [] };
  const rolls = [];
  const n = (p.n || 0) * (crit ? 2 : 1);
  for (let i = 0; i < n; i++) rolls.push(d(rng, p.sides));
  return { total: Math.max(0, rolls.reduce((a, b) => a + b, 0) + (p.plus || 0)), rolls };
}

/** How far an attack reaches, in cells: 1 for a melee weapon, 16 for bows and the like, 12 for a cantrip. */
export function reachOf(opt) {
  if (!opt) return 1;
  if (opt.reach) return opt.reach;
  if (opt.from === 'spell') return 12;
  return RANGED_WEAPON.test(String(opt.name ?? '')) ? 16 : 1;
}

const dist = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const alive = (u) => !u.down && !u.fled;
const key = (x, y) => `${x},${y}`;

/** A few pillars, the same for the same room. */
function pillars(seedText) {
  let h = 2166136261;
  for (const c of String(seedText)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const next = () => { h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; return h / 4294967296; };
  const out = [];
  const n = 3 + Math.floor(next() * 3);
  for (let i = 0; i < n * 4 && out.length < n; i++) {
    const x = 3 + Math.floor(next() * (BOARD_W - 6)), y = Math.floor(next() * BOARD_H);
    if (!out.some(([a, b]) => Math.abs(a - x) <= 1 && Math.abs(b - y) <= 1)) out.push([x, y]);
  }
  return out;
}

/** The rows to stand units in down a column, middle first. */
function rows(n) {
  const mid = Math.floor(BOARD_H / 2), out = [];
  for (let i = 0; out.length < BOARD_H; i++) { out.push(mid + (i % 2 ? -1 : 1) * Math.ceil(i / 2)); }
  return out.filter((y) => y >= 0 && y < BOARD_H).slice(0, n);
}

/**
 * A new fight. heroes: the party as the mod gives the GM ({ id, kind, name, look, hp, maxHp, ac, attack, options?, heal,
 * potions }); foes: [{ name, look, hp, ac, hit, damage }]; init: { heroId: initiative } from the dive; stash: the party's
 * healing potions [{ itemId, qty, dice }].
 */
export function newFight({ heroes = [], foes = [], init = {}, stash = [], room = '', ai = true, rng = Math.random }) {
  const walls = pillars(room || 'room');
  const units = [];
  const heroRows = rows(Math.min(heroes.length, BOARD_H * 2));
  heroes.slice(0, BOARD_H * 2).forEach((h, i) => {
    const opts = (Array.isArray(h.options) && h.options.length ? h.options : [h.attack]).filter(Boolean).slice(0, 4)
      .map((o) => ({ name: String(o.name ?? 'Attack').slice(0, 40), hit: Number(o.hit) || 0, damage: String(o.damage ?? '1d4'), from: o.from ?? 'sheet', reach: reachOf(o) }));
    const rolled = Number.isFinite(Number(init[h.id]));
    units.push({
      id: `h-${h.id}`, side: 'hero', ref: h.id, kind: h.kind === 'npc' ? 'npc' : 'pc', name: String(h.name ?? 'Hero').slice(0, 40), look: Number(h.look) || 0,
      x: i < BOARD_H ? 0 : 1, y: heroRows[i % BOARD_H] ?? 0, hp: Math.max(0, Number(h.hp) || 0), max: Math.max(1, Number(h.maxHp) || 1), ac: Number(h.ac) || 10,
      opts: opts.length ? opts : [{ name: 'Fists', hit: 2, damage: '1d4', from: 'none', reach: 1 }],
      potions: (h.potions ?? []).map((p) => ({ itemId: p.itemId, qty: Number(p.qty) || 0, dice: p.dice })).filter((p) => p.qty > 0),
      init: rolled ? Number(init[h.id]) : d(rng, 20), initBy: rolled ? 'player' : 'computer', down: (Number(h.hp) || 0) <= 0,
      ...casterOf(h),
    });
    const u = units[units.length - 1];
    // the old one healing spell, for a hero whose spells the board doesn't know by slots (0.4)
    u.heal = !u.spells.length && h.heal ? { name: h.heal.name, dice: h.heal.dice, uses: Number(h.heal.uses) || 1, reach: /word/i.test(h.heal.name) ? 12 : 1 } : null;
    // a player's hero who comes in at 0 HP is dying (their sheet would say if they were stable)
    if (u.down && u.kind === 'pc') u.ds = { s: 0, f: 0 };
  });
  const foeRows = rows(Math.min(foes.length, BOARD_H * 2));
  foes.slice(0, BOARD_H * 2).forEach((f, i) => {
    const hp = Math.max(1, Number(f.hp) || 1);
    units.push({
      id: `f-${i}`, side: 'foe', ref: String(i), kind: 'foe', name: String(f.name ?? 'Foe').slice(0, 40), look: Number(f.look) || 0,
      x: i < BOARD_H ? BOARD_W - 1 : BOARD_W - 2, y: foeRows[i % BOARD_H] ?? 0, hp, max: hp, ac: Number(f.ac) || 10,
      opts: [{ name: 'Attack', hit: Number(f.hit) || 0, damage: String(f.damage ?? '1d6'), from: 'foe', reach: RANGED_FOE.test(String(f.name ?? '')) ? 12 : 1, ...(f.rider ? { rider: { ...f.rider } } : {}) }],
      heal: null, potions: [], init: d(rng, 20) + 1, initBy: 'computer', down: false, conds: [], save: foeSave(f),
    });
  });
  // initiative: highest first; on a tie heroes go first
  const order = [...units].sort((a, b) => b.init - a.init || (a.side === 'hero' ? -1 : 1) + (b.side === 'hero' ? 1 : -1)).map((u) => u.id);
  const st = {
    v: 1, room, ai: !!ai, w: BOARD_W, h: BOARD_H, walls, units, order, turn: 0, round: 1, moved: 0, acted: false, status: 'on', n: 0, log: [],
    stash: stash.map((p) => ({ itemId: p.itemId, qty: Number(p.qty) || 0, dice: p.dice })).filter((p) => p.qty > 0), used: [],
    start: Object.fromEntries(units.filter((u) => u.side === 'hero').map((u) => [u.ref, u.hp])),
  };
  log(st, { kind: 'start', text: `Initiative: ${order.map((id) => { const u = unit(st, id); return `${u.name} ${u.init}`; }).join(', ')}` });
  // the first unit may be down already, held by a condition, or a foe the foes' mind runs
  st.turn = st.order.length - 1;
  st.round = 0;
  nextTurn(st, rng);
  return st;
}

/** A hero's spells, slots, saves and sheet conditions as the board keeps them. */
function casterOf(h) {
  const spells = (Array.isArray(h.spells) ? h.spells : []).map((x) => String(x?.key ?? x?.name ?? x).toLowerCase()).filter((k) => SPELLS[k])
    .slice(0, 12).map((k) => {
      const x = SPELLS[k];
      // what the board needs to aim it: a foe, friends, or a cell, and how far
      const own = (Array.isArray(h.spells) ? h.spells : []).find((y) => String(y?.key ?? '').toLowerCase() === k)?.mana;
      return { key: k, name: k.replace(/(^|\s)\w/g, (c) => c.toUpperCase()), level: x.level, kind: x.kind, reach: x.reach ?? x.range ?? 1, range: x.range ?? x.reach ?? 1, r: x.r ?? 0, targets: x.targets ?? 1,
        ...(h.mana ? { mana: Math.max(0, Number(own ?? h.mana.costs?.[x.level]) || 0) } : {}) };
    });
  // a world that casts with mana (0.6): the pool instead of slots
  const mana = h.mana && Number.isFinite(Number(h.mana.max)) ? {
    now: Number(h.mana.now ?? h.mana.max) || 0, max: Number(h.mana.max) || 0, top: h.mana.top == null ? null : Number(h.mana.top),
    costs: Array.from({ length: 10 }, (_, i) => Math.max(0, Number(h.mana.costs?.[i]) || 0)), over: h.mana.over === true,
  } : null;
  const slots = {};
  for (const [lv, n] of Object.entries(h.slots ?? {})) if (Number(lv) >= 1 && Number(lv) <= 9) slots[Number(lv)] = Math.max(0, Math.min(99, Number(n) || 0));
  return {
    conds: [...new Set((h.conditions ?? []).map(String))].filter((c) => CONDITIONS.includes(c) && !BOARD_ONLY.includes(c)).map((name) => ({ name, sheet: true })),
    saves: h.saves ?? {}, medicine: Number(h.medicine) || 0, insight: Number(h.insight) || 0,
    spells, ...(mana ? { mana } : {}), slots: mana ? {} : slots, pact: !mana && h.pact ? { level: Number(h.pact.level) || 1, left: Math.max(0, Number(h.pact.left) || 0) } : null,
    dc: Number(h.spellDc) || 10, shit: Number(h.spellHit) || 0, cmod: Number(h.castMod) || 0, spent: {}, conc: null, ds: null,
  };
}

export const unit = (st, id) => st.units.find((u) => u.id === id);
export const current = (st) => unit(st, st.order[st.turn]);

function log(st, e) {
  st.n += 1;
  st.log.push({ n: st.n, round: st.round, ...e });
  if (st.log.length > LOG_KEEP) st.log.splice(0, st.log.length - LOG_KEEP);
}

const blocked = (st, x, y, self) => x < 0 || y < 0 || x >= st.w || y >= st.h || st.walls.some(([a, b]) => a === x && b === y)
  || st.units.some((u) => u !== self && alive(u) && u.x === x && u.y === y);

/** Every cell the unit can reach with `steps` moves, with the path to it. */
export function reachable(st, u, steps) {
  const seen = new Map([[key(u.x, u.y), [[u.x, u.y]]]]);
  let edge = [[u.x, u.y]];
  for (let s = 0; s < steps && edge.length; s++) {
    const next = [];
    for (const [x, y] of edge) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const nx = x + dx, ny = y + dy;
        if ((!dx && !dy) || seen.has(key(nx, ny)) || blocked(st, nx, ny, u)) continue;
        seen.set(key(nx, ny), [...seen.get(key(x, y)), [nx, ny]]);
        next.push([nx, ny]);
      }
    }
    edge = next;
  }
  return seen;
}

const left = (st, u) => Math.max(0, SPEED - st.moved);

function moveTo(st, u, x, y) {
  const paths = reachable(st, u, left(st, u));
  const path = paths.get(key(x, y));
  if (!path) throw Object.assign(new Error('Too far, or something is in the way'), { status: 400 });
  if (path.length < 2) return;
  u.x = x; u.y = y;
  st.moved += path.length - 1;
  log(st, { kind: 'move', unit: u.id, path });
}

/** Move (if need be) to a cell within `reach` of the target, the shortest way. False when it can't this turn. */
function closeIn(st, u, target, reach) {
  if (dist(u, target) <= reach) return true;
  const paths = reachable(st, u, left(st, u));
  let best = null;
  for (const p of paths.values()) {
    const [x, y] = p[p.length - 1];
    if (Math.max(Math.abs(x - target.x), Math.abs(y - target.y)) <= reach && (!best || p.length < best.length)) best = p;
  }
  if (!best) return false;
  const [x, y] = best[best.length - 1];
  moveTo(st, u, x, y);
  return true;
}

/** Advantage, disadvantage or neither for u attacking t with a reach. */
function attackMode(u, t, near) {
  let adv = flag(u, 'atkAdv') || flag(t, 'vsAdv') || dying(t) || (near && flag(t, 'meleeAdv'));
  let dis = flag(u, 'atkDis') || flag(t, 'vsDis') || (!near && flag(t, 'rangedDis'));
  return adv && !dis ? 'adv' : dis && !adv ? 'dis' : '';
}

function d20(rng, mode) {
  const a = d(rng, 20);
  if (!mode) return { face: a, faces: [a] };
  const b = d(rng, 20);
  return { face: mode === 'adv' ? Math.max(a, b) : Math.min(a, b), faces: [a, b] };
}

/** An attack roll; true on a hit. opt: { name, hit, damage, rider?, mark? }. */
function strike(st, u, target, opt, rng) {
  const near = dist(u, target) <= 1;
  const mode = attackMode(u, target, near);
  const { face, faces } = d20(rng, mode);
  const bless = flag(u, 'bless') ? d(rng, 4) : 0;
  const total = face + opt.hit + bless;
  // a marked target's advantage is used up by the next attack
  if (has(target, 'marked')) target.conds = target.conds.filter((c) => c.name !== 'marked');
  const extra = { face, total, with: opt.name, ...(mode ? { mode, faces } : {}), ...(bless ? { bless } : {}) };
  if (face === 1 || (face !== 20 && total < acOf(target))) {
    log(st, { kind: 'miss', unit: u.id, target: target.id, ...extra });
    return false;
  }
  // a hit from next to a creature that is paralyzed, asleep or dying is a critical hit
  const crit = face === 20 || (near && (flag(target, 'meleeCrit') || dying(target)));
  const dmg = rollDice(opt.damage, rng, crit).total || 1;
  log(st, { kind: crit ? 'crit' : 'hit', unit: u.id, target: target.id, amount: dmg, ...extra });
  hurt(st, target, dmg, crit, rng);
  if (opt.mark && alive(target)) addCond(st, target, { name: opt.mark, rounds: 1, by: u.id });
  if (opt.rider && alive(target)) {
    const ok = saveRoll(st, target, opt.rider.save, opt.rider.dc, rng, opt.rider.cond);
    if (!ok) addCond(st, target, { name: opt.rider.cond, ...(opt.rider.rounds ? { rounds: opt.rider.rounds } : {}), by: u.id });
  }
  return true;
}

/** A saving throw against a DC, logged; true on a success. */
function saveRoll(st, u, ab, dc, rng, why = '') {
  if (flag(u, 'failStrDex') && (ab === 'str' || ab === 'dex')) {
    log(st, { kind: 'save', unit: u.id, ab, dc, ok: false, auto: true, why });
    return false;
  }
  const { face, faces } = d20(rng, ab === 'dex' && flag(u, 'dexDis') ? 'dis' : '');
  const bless = flag(u, 'bless') ? d(rng, 4) : 0;
  const total = face + saveOf(u, ab) + bless;
  const ok = total >= dc;
  log(st, { kind: 'save', unit: u.id, ab, dc, face, total, ok, why, ...(faces.length > 1 ? { faces } : {}) });
  return ok;
}

/** Damage to a unit: a dying hero gets death save failures; the rest lose hit points (and may lose concentration). */
function hurt(st, t, dmg, crit, rng) {
  if (t.down) {
    if (t.kind !== 'pc' || !t.ds || t.ds.dead) return;
    // a stable hero who is hurt is dying again
    if (t.ds.stable) t.ds = { s: 0, f: 0 };
    if (dmg >= t.max) t.ds.dead = true;
    else t.ds.f = Math.min(3, t.ds.f + (crit ? 2 : 1));
    if (t.ds.f >= 3) t.ds.dead = true;
    log(st, { kind: t.ds.dead ? 'dead' : 'deathfail', unit: t.id, ds: { ...t.ds }, text: t.ds.dead ? `${t.name} dies.` : '' });
    return;
  }
  const before = t.hp;
  t.hp = Math.max(0, t.hp - dmg);
  // asleep from a spell: damage wakes them
  if (t.conds?.some((c) => COND[c.name]?.wake)) {
    t.conds = t.conds.filter((c) => !COND[c.name]?.wake);
    log(st, { kind: 'wake', unit: t.id });
  }
  if (t.hp <= 0) {
    t.down = true;
    endConc(st, t, 'down');
    if (t.kind === 'pc') {
      // damage left over after 0 that is at least their max HP kills outright
      const dead = dmg - before >= t.max;
      t.ds = { s: 0, f: 0, ...(dead ? { dead: true } : {}) };
      log(st, { kind: dead ? 'dead' : 'down', unit: t.id, text: dead ? `${t.name} dies.` : `${t.name} drops, dying.` });
    } else log(st, { kind: 'down', unit: t.id, text: t.side === 'foe' ? `${t.name} falls.` : `${t.name} drops.` });
  } else if (t.conc) {
    const dc = Math.max(10, Math.floor(dmg / 2));
    if (!saveRoll(st, t, 'con', dc, rng, 'concentration')) endConc(st, t, 'save');
  }
}

/** Give a condition (a fresh one replaces the same one). c: { name, rounds?, repeat?: { save, dc }, by?, conc? } */
function addCond(st, u, c) {
  u.conds = (u.conds ?? []).filter((x) => x.name !== c.name);
  u.conds.push(c);
  // incapacitated in any way: concentration is gone
  if (COND[c.name]?.out) endConc(st, u, 'out');
  log(st, { kind: 'cond', unit: u.id, cond: c.name, ...(c.rounds ? { rounds: c.rounds } : {}) });
}

function endConc(st, u, why) {
  if (!u.conc) return;
  const spell = u.conc.spell;
  u.conc = null;
  for (const o of st.units) if (o.conds?.some((c) => c.by === u.id && c.conc)) o.conds = o.conds.filter((c) => !(c.by === u.id && c.conc));
  log(st, { kind: 'conc', unit: u.id, with: spell, why });
}

/** The end of a unit's turn: conditions with rounds count down, and repeat saves are rolled. */
function endOfTurn(st, u, rng) {
  if (!u || !u.conds?.length) return;
  for (const c of [...u.conds]) {
    if (c.repeat) {
      if (saveRoll(st, u, c.repeat.save, c.repeat.dc, rng, c.name)) { u.conds = u.conds.filter((x) => x !== c); log(st, { kind: 'uncond', unit: u.id, cond: c.name }); continue; }
    }
    if (c.rounds) {
      c.rounds -= 1;
      if (c.rounds <= 0) { u.conds = u.conds.filter((x) => x !== c); log(st, { kind: 'uncond', unit: u.id, cond: c.name }); }
    }
  }
}

function mend(st, u, target, amount, kind, extra = {}) {
  if (target.ds?.dead) throw err('Too late for that');
  target.hp = Math.min(target.max, target.hp + amount);
  if (target.hp > 0 && target.down) { target.down = false; target.ds = null; }
  log(st, { kind, unit: u.id, target: target.id, amount, ...extra });
}

/**
 * One thing a unit does on its turn: { move: [x, y] }, { attack: { target, option } } (moves in range first when it
 * can), { cast: { spell, level?, target?, targets?, cell? } }, { heal: { target } }, { potion: { target? } },
 * { stabilize: { target } }, { insight: { target } } (a health check on a foe), { deathSave: true } (a dying hero), { dash: true } or { end: true }. Throws (status
 * 400/409) when it isn't allowed. The caller checks who may run the unit.
 */
export function act(st, unitId, a, rng = Math.random) {
  if (st.status !== 'on') throw err('The fight is over', 409);
  const u = current(st);
  if (!u || u.id !== unitId) throw err("It is not that one's turn", 409);
  const standing = (id) => { const t = unit(st, String(id ?? '')); if (!t || !alive(t)) throw err('No such target standing'); return t; };
  // a target that may be down: a dying hero can still be hit, healed or stabilized
  const anyone = (id) => { const t = unit(st, String(id ?? '')); if (!t || t.fled || (t.down && !dying(t) && !(t.side === 'hero' && !t.ds?.dead))) throw err('No such target'); return t; };
  if (dying(u)) {
    if (!a?.deathSave) throw err('Dying: roll the death save');
    deathSave(st, u, rng);
    return finishTurn(st, rng);
  }
  if (a?.deathSave) throw err('Only a dying hero rolls death saves');
  if (a?.move) {
    const [x, y] = a.move.map(Number);
    moveTo(st, u, x, y);
    return st;
  }
  if (a?.end) return finishTurn(st, rng);
  if (st.acted) throw err('Already acted this turn: move or end the turn', 409);
  if (a?.attack) {
    const t = anyone(a.attack.target);
    if (t.side === u.side) throw err('That is a friend');
    const opt = u.opts[Number(a.attack.option) || 0] ?? u.opts[0];
    if (!closeIn(st, u, t, opt.reach)) throw err('Out of reach this turn');
    strike(st, u, t, opt, rng);
  } else if (a?.cast) {
    cast(st, u, a.cast, rng, anyone);
  } else if (a?.heal) {
    if (!u.heal || u.heal.uses <= 0) throw err('No healing spell left');
    const t = anyone(a.heal.target);
    if (t.side !== u.side) throw err('Heal a friend');
    if (!closeIn(st, u, t, u.heal.reach)) throw err('Out of reach this turn');
    u.heal.uses -= 1;
    mend(st, u, t, rollDice(u.heal.dice, rng).total, 'heal', { with: u.heal.name });
  } else if (a?.potion) {
    const t = a.potion.target ? anyone(a.potion.target) : u;
    if (t.side !== u.side || dist(u, t) > 1) throw err('Drink it or hand it to a friend next to you');
    const own = u.potions.find((p) => p.qty > 0);
    const src = own ?? st.stash.find((p) => p.qty > 0);
    if (!src) throw err('No healing potion left');
    if (t.ds?.dead) throw err('Too late for that');
    src.qty -= 1;
    st.used.push({ itemId: src.itemId, hero: u.ref });
    mend(st, u, t, rollDice(src.dice, rng).total, 'potion');
  } else if (a?.stabilize) {
    const t = anyone(a.stabilize.target);
    if (!dying(t)) throw err('Only a dying friend needs that');
    if (!closeIn(st, u, t, 1)) throw err('Get next to them first');
    const face = d(rng, 20), total = face + (Number(u.medicine) || 0);
    const ok = total >= 10;
    if (ok) t.ds.stable = true;
    log(st, { kind: 'stabilize', unit: u.id, target: t.id, face, total, ok, ds: { ...t.ds } });
  } else if (a?.insight) {
    const t = standing(a.insight.target);
    if (u.side !== 'hero' || t.side !== 'foe') throw err('Check a foe');
    if (t.known) throw err("The party already knows that one's hit points");
    const face = d(rng, 20), total = face + (Number(u.insight) || 0);
    const ok = total >= INSIGHT_DC;
    if (ok) t.known = true;
    log(st, { kind: 'insight', unit: u.id, target: t.id, face, total, ok });
  } else if (a?.dash) {
    if (!flag(u, 'still')) st.moved -= SPEED;
    log(st, { kind: 'dash', unit: u.id });
  } else throw err('move, attack, cast, heal, potion, stabilize, insight, dash or end');
  st.acted = true;
  if (checkEnd(st)) return st;
  if (!a?.dash) return finishTurn(st, rng);
  return st;
}

/** A dying hero's death save: 10+ a success, 1 two failures, 20 back up with 1 HP. */
function deathSave(st, u, rng) {
  const face = d(rng, 20);
  if (face === 20) {
    u.hp = 1; u.down = false; u.ds = null;
    log(st, { kind: 'rise', unit: u.id, face, text: `${u.name} gets back up!` });
    return;
  }
  if (face >= 10) u.ds.s += 1; else u.ds.f += face === 1 ? 2 : 1;
  if (u.ds.f >= 3) { u.ds.f = 3; u.ds.dead = true; } else if (u.ds.s >= 3) { u.ds.s = 3; u.ds.stable = true; }
  log(st, { kind: 'deathsave', unit: u.id, face, ds: { ...u.ds }, text: u.ds.dead ? `${u.name} dies.` : u.ds.stable ? `${u.name} is stable.` : '' });
}

/** The lowest slot that fits (a pact slot when it is no higher), or the asked-for level. With mana: the spell's cost
 *  (its own, plus the table's step for each level higher), within the pool and the highest level it may cast. */
function pickSlot(u, spellLevel, want, sp) {
  if (u.mana) {
    const at = want != null ? Number(want) : spellLevel;
    if (!Number.isInteger(at) || at < spellLevel || at > 9) return null;
    if (u.mana.top !== null && at > u.mana.top) return null;
    const c = u.mana.costs;
    const cost = (sp?.mana ?? c[spellLevel] ?? 0) + Math.max(0, (c[at] ?? 0) - (c[spellLevel] ?? 0));
    if (cost > u.mana.now && !u.mana.over) return null;
    return { level: at, mana: cost };
  }
  const opts = [];
  for (const [lv, n] of Object.entries(u.slots ?? {})) if (n > 0 && Number(lv) >= spellLevel) opts.push({ level: Number(lv), pact: false });
  if (u.pact && u.pact.left > 0 && u.pact.level >= spellLevel) opts.push({ level: u.pact.level, pact: true });
  opts.sort((a, b) => a.level - b.level || (a.pact ? -1 : 1));
  if (want != null) return opts.find((o) => o.level === Number(want)) ?? null;
  return opts[0] ?? null;
}

/** Dice text with `extra` more of the spell's `up` dice ("3d6" + 2 x "1d6" -> "5d6"). */
function upcast(dice, up, extra) {
  const b = parseDice(dice);
  const m = /^(\d*)d(\d+)$/.exec(String(up ?? ''));
  if (!b || !m || extra <= 0 || Number(m[2]) !== b.sides) return dice;
  const n = b.n + Number(m[1] || 1) * extra;
  return `${n}d${b.sides}${b.plus ? (b.plus > 0 ? '+' : '') + b.plus : ''}`;
}

/** Cast one of the unit's spells. */
function cast(st, u, c, rng, anyone) {
  const sp = (u.spells ?? []).find((x) => x.key === String(c?.spell ?? '').toLowerCase());
  if (!sp) throw err('That spell is not on their sheet');
  const def = SPELLS[sp.key];
  const slot = pickSlot(u, def.level, c.level, sp);
  if (!slot) throw err(u.mana ? `Not enough mana for ${sp.name}` : `No spell slot left for ${sp.name}`);
  const extra = slot.level - def.level;
  const dice = def.dice ? upcast(def.dice, def.up, extra) : null;
  const ids = (Array.isArray(c.targets) ? c.targets : c.target ? [c.target] : []).map(String);
  const max = (def.targets ?? 1) + (def.up === 'target' ? extra : 0);
  let hits = [];
  let center = null;
  // where it goes: checked before the slot is spent
  if (['attack', 'darts', 'rays', 'save'].includes(def.kind)) {
    if (!ids.length) throw err('Pick a target');
    const t = anyone(ids[0]);
    if (t.side === u.side) throw err('That is a friend');
    if (!closeIn(st, u, t, def.reach)) throw err('Out of reach this turn');
    hits = [t];
  } else if (def.kind === 'buff' || def.kind === 'heal') {
    if (!ids.length) throw err('Pick a friend');
    hits = [...new Set(ids)].slice(0, max).map(anyone);
    if (hits.some((t) => t.side !== u.side)) throw err('Only friends');
    if (hits.length === 1 && !closeIn(st, u, hits[0], def.reach)) throw err('Out of reach this turn');
    if (hits.some((t) => dist(u, t) > def.reach)) throw err('Someone is out of reach');
    if (def.kind === 'buff' && hits.some((t) => !alive(t))) throw err('They are down');
  } else {
    center = def.self ? { x: u.x, y: u.y } : Array.isArray(c.cell) ? { x: Number(c.cell[0]), y: Number(c.cell[1]) } : null;
    if (!center || center.x < 0 || center.y < 0 || center.x >= st.w || center.y >= st.h) throw err('Pick a cell');
    if (dist(u, center) > def.range) throw err('Too far for that spell');
    // a hero who is down (dying or stable) is hurt by a blast too
    hits = st.units.filter((o) => o !== u && !o.fled && (!o.down || (def.kind === 'area' && o.kind === 'pc' && o.ds && !o.ds.dead)) && dist(o, center) <= def.r);
  }
  if (slot.mana !== undefined) {
    u.mana.now -= slot.mana;
    u.spent.mana = (u.spent.mana ?? 0) + slot.mana;
  } else {
    if (slot.pact) u.pact.left -= 1; else u.slots[slot.level] -= 1;
    const k = slot.pact ? 'pact' : String(slot.level);
    u.spent[k] = (u.spent[k] ?? 0) + 1;
  }
  log(st, { kind: 'cast', unit: u.id, with: sp.name, level: slot.level, ...(slot.mana !== undefined ? { mana: slot.mana } : {}), ...(center ? { cell: [center.x, center.y], r: def.r } : {}) });
  if (def.conc) endConc(st, u, 'new');
  const give = (t) => addCond(st, t, {
    name: def.cond, by: u.id, ...(def.rounds ? { rounds: def.rounds } : {}), ...(def.conc ? { conc: true } : {}),
    ...(def.repeat && def.save ? { repeat: { save: def.save, dc: u.dc } } : {}),
  });
  let held = false;
  if (def.kind === 'attack') {
    strike(st, u, hits[0], { name: sp.name, hit: u.shit, damage: dice, ...(def.cond === 'marked' ? { mark: 'marked' } : def.cond ? { rider: { cond: def.cond, save: def.save, dc: u.dc, rounds: def.rounds } } : {}) }, rng);
  } else if (def.kind === 'darts') {
    // darts never miss; all at the one target
    const n = def.darts + (def.up === 'dart' ? extra : 0);
    for (let i = 0; i < n && !hits[0].ds?.dead && (alive(hits[0]) || dying(hits[0])); i++) {
      const dmg = rollDice(def.dice, rng).total;
      log(st, { kind: 'hit', unit: u.id, target: hits[0].id, amount: dmg, with: sp.name, auto: true });
      hurt(st, hits[0], dmg, false, rng);
    }
  } else if (def.kind === 'rays') {
    const n = def.rays + (def.up === 'ray' ? extra : 0);
    for (let i = 0; i < n && (alive(hits[0]) || dying(hits[0])) && !hits[0].ds?.dead; i++) strike(st, u, hits[0], { name: sp.name, hit: u.shit, damage: dice }, rng);
  } else if (def.kind === 'save') {
    const t = hits[0];
    if (!saveRoll(st, t, def.save, u.dc, rng, sp.name)) { give(t); held = true; }
  } else if (def.kind === 'area') {
    const dmg = dice ? rollDice(dice, rng).total : 0;
    for (const t of hits) {
      const ok = saveRoll(st, t, def.save, u.dc, rng, sp.name);
      const took = dice ? (ok ? (def.half ? Math.floor(dmg / 2) : 0) : dmg) : 0;
      if (took > 0) { log(st, { kind: 'hit', unit: u.id, target: t.id, amount: took, with: sp.name, auto: true }); hurt(st, t, took, false, rng); }
      if (!ok && def.cond && alive(t)) { give(t); held = true; }
    }
  } else if (def.kind === 'sleep') {
    let pool = rollDice(dice, rng).total;
    log(st, { kind: 'pool', unit: u.id, amount: pool, with: sp.name });
    for (const t of [...hits].filter((o) => !has(o, 'unconscious')).sort((a, b) => a.hp - b.hp)) {
      if (t.hp > pool) break;
      pool -= t.hp;
      addCond(st, t, { name: 'unconscious', rounds: def.rounds, by: u.id });
    }
  } else if (def.kind === 'buff') {
    for (const t of hits) { give(t); held = true; }
  } else if (def.kind === 'heal') {
    for (const t of hits) mend(st, u, t, rollDice(dice, rng).total + (def.mod ? u.cmod : 0), 'heal', { with: sp.name });
  }
  if (def.conc && held) u.conc = { spell: sp.name };
}

/** The GM puts a condition on a unit, or takes it off: { name, rounds?, off? }. Any time, not only on a turn. */
export function setCond(st, unitId, c) {
  const u = unit(st, String(unitId ?? ''));
  if (!u) throw err('No such fighter', 404);
  const name = String(c?.name ?? '').toLowerCase().trim();
  if (!CONDITIONS.includes(name)) throw err(`A condition is one of ${CONDITIONS.join(', ')}`);
  if (c.off) {
    u.conds = (u.conds ?? []).filter((x) => x.name !== name);
    log(st, { kind: 'uncond', unit: u.id, cond: name, by: 'gm' });
  } else {
    const rounds = Number(c.rounds);
    addCond(st, u, { name, by: 'gm', ...(Number.isFinite(rounds) && rounds > 0 ? { rounds: Math.min(100, Math.round(rounds)) } : {}) });
  }
  return st;
}

function checkEnd(st) {
  if (st.status !== 'on') return true;
  if (!st.units.some((u) => u.side === 'foe' && alive(u))) st.status = 'won';
  else if (!st.units.some((u) => u.side === 'hero' && alive(u))) st.status = 'lost';
  if (st.status !== 'on') log(st, { kind: 'end', text: st.status === 'won' ? 'The party wins.' : 'The party falls.' });
  return st.status !== 'on';
}

/** The end of the current unit's turn, then the next. */
function finishTurn(st, rng, depth = 0) {
  endOfTurn(st, current(st), rng);
  return nextTurn(st, rng, depth);
}

/** The next unit who takes a turn (standing, or a dying hero for their death save); a unit held by a condition loses
 *  its turn; a prone one stands up with half its move; foes run themselves when their mind is on. */
export function nextTurn(st, rng = Math.random, depth = 0) {
  if (st.status !== 'on' || checkEnd(st)) return st;
  for (let guard = 0; guard < st.order.length * 4; guard++) {
    let found = false;
    for (let i = 0; i < st.order.length; i++) {
      st.turn += 1;
      if (st.turn >= st.order.length) { st.turn = 0; st.round += 1; }
      const c = current(st);
      if (alive(c) || dying(c)) { found = true; break; }
    }
    if (!found || checkEnd(st)) return st;
    st.moved = 0;
    st.acted = false;
    const u = current(st);
    log(st, { kind: 'turn', unit: u.id });
    if (dying(u)) break;
    if (flag(u, 'out')) {
      log(st, { kind: 'skip', unit: u.id, cond: u.conds.find((c) => COND[c.name]?.out)?.name });
      endOfTurn(st, u, rng);
      continue;
    }
    if (flag(u, 'still')) st.moved = SPEED;
    else if (has(u, 'prone')) {
      u.conds = u.conds.filter((c) => c.name !== 'prone');
      st.moved = Math.floor(SPEED / 2);
      log(st, { kind: 'stand', unit: u.id });
    }
    break;
  }
  // foes who can do nothing to heroes who can do nothing: after a while it waits for the GM
  if (depth < 200) runFoes(st, rng, depth + 1);
  return st;
}

function runFoes(st, rng, depth = 0) {
  if (st.status === 'on' && st.ai && current(st)?.side === 'foe') {
    foeMind(st, current(st), rng);
    if (st.status !== 'on') return;
    finishTurn(st, rng, depth);
  }
}

/** The foes' simple mind: nearly dead -> run for the far wall (and get away from it); else hit the weakest hero it can
 *  reach this turn, or walk at the nearest. */
export function foeMind(st, u, rng = Math.random) {
  const heroes = st.units.filter((x) => x.side === 'hero' && alive(x));
  if (!heroes.length) return;
  const opt = u.opts[0];
  if (u.hp <= u.max / 4 && rng() < 0.6) {
    const paths = reachable(st, u, left(st, u));
    let best = null, far = -1;
    for (const p of paths.values()) {
      const [x, y] = p[p.length - 1];
      const near = Math.min(...heroes.map((h) => Math.max(Math.abs(h.x - x), Math.abs(h.y - y)))) + x * 0.1;
      if (near > far) { far = near; best = [x, y]; }
    }
    if (best) moveTo(st, u, best[0], best[1]);
    if (u.x >= st.w - 1) { u.fled = true; log(st, { kind: 'flee', unit: u.id, text: `${u.name} gets away.` }); checkEnd(st); }
    else log(st, { kind: 'cower', unit: u.id });
    return;
  }
  const byWeak = [...heroes].sort((a, b) => a.hp - b.hp || dist(u, a) - dist(u, b));
  for (const h of byWeak) {
    if (closeIn(st, u, h, opt.reach)) { strike(st, u, h, opt, rng); checkEnd(st); return; }
  }
  const near = [...heroes].sort((a, b) => dist(u, a) - dist(u, b))[0];
  const paths = reachable(st, u, left(st, u));
  let best = null;
  for (const p of paths.values()) {
    const [x, y] = p[p.length - 1];
    const dd = Math.max(Math.abs(near.x - x), Math.abs(near.y - y));
    if (!best || dd < best.d) best = { d: dd, x, y };
  }
  if (best) moveTo(st, u, best.x, best.y);
}

/** How hurt something looks, in the steps Alexandria's Combat page uses for players: 4 unhurt, 3 hurt, 2 bloodied (half
 *  or less), 1 near death (a quarter or less), 0 down. */
export function healthOf(hp, max) {
  const share = hp / Math.max(1, max);
  return hp <= 0 ? 0 : share <= 0.25 ? 1 : share <= 0.5 ? 2 : share < 1 ? 3 : 4;
}

/**
 * The fight as one viewer gets it. The Game Master gets all of it. A player (who: their account id) gets their own hero
 * whole and everyone else as they look from across the table: no hit points, AC, attacks, spells or roll totals, for
 * foes and for the other heroes. Only the fields named here are sent, so a new number is never sent by accident.
 */
export function fightView(st, gm, who = '') {
  if (!st) return null;
  const now = { current: st.order[st.turn], left: Math.max(0, SPEED - st.moved) };
  if (gm) return { ...st, ...now };
  const own = (u) => u?.kind === 'pc' && !!who && u.ref === who;
  // a condition without the DC that ends it
  const conds = (u) => (u.conds ?? []).map(({ name, rounds, sheet }) => ({ name, ...(rounds ? { rounds } : {}), ...(sheet ? { sheet } : {}) }));
  const look = ({ id, side, ref, kind, name, look: pic, x, y, init, down, fled, known, ds, hp, max }) => ({
    id, side, ref, kind, name, look: pic, x, y, init, down, fled, health: healthOf(hp, max), ...(ds ? { ds } : {}), ...(known ? { known, hp, max } : {}),
  });
  const units = st.units.map((u) => ({ ...(own(u) ? u : look(u)), conds: conds(u) }));
  // what happened is for everyone; the die and its total only for who rolled it (a death save is a plain d20, no bonus)
  const mine = new Set(st.units.filter(own).map((u) => u.id));
  const ALL = ['n', 'round', 'kind', 'unit', 'target', 'amount', 'with', 'auto', 'ok', 'why', 'ab', 'cond', 'rounds', 'by', 'text', 'path', 'level', 'cell', 'r', 'ds'];
  const ROLLER = ['face', 'faces', 'total', 'mode', 'bless', 'mana'];
  const log = st.log.map((e) => {
    const keys = mine.has(e.unit) ? [...ALL, ...ROLLER] : e.kind === 'deathsave' || e.kind === 'rise' ? [...ALL, 'face'] : ALL;
    return Object.fromEntries(keys.filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
  });
  const { v, id, room, ai, w, h, walls, order, turn, round, moved, acted, status, n } = st;
  return { v, id, room, ai, w, h, walls, order, turn, round, moved, acted, status, n, log, units, ...now };
}

/** For the Game Master's Apply card: each hero's hit points before and after, death saves, conditions that stay
 *  (the sheet kind), spell slots spent, and the potions drunk. */
export function fightResult(st) {
  return {
    status: st.status,
    heroes: st.units.filter((u) => u.side === 'hero').map((u) => ({
      id: u.ref, kind: u.kind, name: u.name, start: st.start[u.ref] ?? u.hp, end: u.hp,
      ...(u.ds ? { ds: { ...u.ds } } : {}),
      conds: (u.conds ?? []).filter((c) => !BOARD_ONLY.includes(c.name) && c.name !== 'unconscious').map((c) => c.name),
      sheetConds: (u.conds ?? []).filter((c) => c.sheet).map((c) => c.name),
      ...(Object.keys(u.spent ?? {}).length ? { spent: { ...u.spent } } : {}),
    })),
    foes: st.units.filter((u) => u.side === 'foe').map((u) => ({ name: u.name, down: !!u.down, fled: !!u.fled })),
    used: st.used,
    rounds: st.round,
  };
}
