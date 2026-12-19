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
// Pure functions: the routes in index.mjs load and save the state. `rng` is () => [0, 1).
import { parseDice } from './rules.mjs';

export const BOARD_W = 11;
export const BOARD_H = 7;
export const SPEED = 6;
const RANGED_WEAPON = /\b(bow|longbow|shortbow|crossbow|sling|dart|javelin|blowgun)\b/i;
const RANGED_FOE = /\b(archer|bowman|slinger|spitter|mage|caster|shaman|priest|wisp|cultist|ritualist)\b/i;
const LOG_KEEP = 80;

const d = (rng, sides) => 1 + Math.floor(rng() * sides);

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
      heal: h.heal ? { name: h.heal.name, dice: h.heal.dice, uses: Number(h.heal.uses) || 1, reach: /word/i.test(h.heal.name) ? 12 : 1 } : null,
      potions: (h.potions ?? []).map((p) => ({ itemId: p.itemId, qty: Number(p.qty) || 0, dice: p.dice })).filter((p) => p.qty > 0),
      init: rolled ? Number(init[h.id]) : d(rng, 20), initBy: rolled ? 'player' : 'computer', down: (Number(h.hp) || 0) <= 0,
    });
  });
  const foeRows = rows(Math.min(foes.length, BOARD_H * 2));
  foes.slice(0, BOARD_H * 2).forEach((f, i) => {
    const hp = Math.max(1, Number(f.hp) || 1);
    units.push({
      id: `f-${i}`, side: 'foe', ref: String(i), kind: 'foe', name: String(f.name ?? 'Foe').slice(0, 40), look: Number(f.look) || 0,
      x: i < BOARD_H ? BOARD_W - 1 : BOARD_W - 2, y: foeRows[i % BOARD_H] ?? 0, hp, max: hp, ac: Number(f.ac) || 10,
      opts: [{ name: 'Attack', hit: Number(f.hit) || 0, damage: String(f.damage ?? '1d6'), from: 'foe', reach: RANGED_FOE.test(String(f.name ?? '')) ? 12 : 1 }],
      heal: null, potions: [], init: d(rng, 20) + 1, initBy: 'computer', down: false,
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
  // the first unit may be down already, or a foe the foes' mind runs
  if (!alive(current(st))) nextTurn(st, rng); else runFoes(st, rng);
  return st;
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

function strike(st, u, target, opt, rng) {
  const face = d(rng, 20);
  const total = face + opt.hit;
  const crit = face === 20;
  if (face === 1 || (!crit && total < target.ac)) {
    log(st, { kind: 'miss', unit: u.id, target: target.id, face, total, with: opt.name });
    return;
  }
  const dmg = rollDice(opt.damage, rng, crit).total || 1;
  target.hp = Math.max(0, target.hp - dmg);
  log(st, { kind: crit ? 'crit' : 'hit', unit: u.id, target: target.id, face, total, amount: dmg, with: opt.name });
  if (target.hp <= 0) {
    target.down = true;
    log(st, { kind: 'down', unit: target.id, text: target.side === 'foe' ? `${target.name} falls.` : `${target.name} drops.` });
  }
}

function mend(st, u, target, amount, kind, extra = {}) {
  target.hp = Math.min(target.max, target.hp + amount);
  if (target.hp > 0) target.down = false;
  log(st, { kind, unit: u.id, target: target.id, amount, ...extra });
}

/**
 * One thing a unit does on its turn: { move: [x, y] }, { attack: { target, option } } (moves in range first when it
 * can), { heal: { target } }, { potion: { target? } }, { dash: true } or { end: true }. Throws (status 400/409) when it
 * isn't allowed. The caller checks who may run the unit.
 */
export function act(st, unitId, a, rng = Math.random) {
  if (st.status !== 'on') throw Object.assign(new Error('The fight is over'), { status: 409 });
  const u = current(st);
  if (!u || u.id !== unitId) throw Object.assign(new Error("It is not that one's turn"), { status: 409 });
  const foeOf = (id) => { const t = unit(st, String(id ?? '')); if (!t || !alive(t)) throw Object.assign(new Error('No such target standing'), { status: 400 }); return t; };
  if (a?.move) {
    const [x, y] = a.move.map(Number);
    moveTo(st, u, x, y);
    return st;
  }
  if (a?.end) return nextTurn(st, rng);
  if (st.acted) throw Object.assign(new Error('Already acted this turn: move or end the turn'), { status: 409 });
  if (a?.attack) {
    const t = foeOf(a.attack.target);
    if (t.side === u.side) throw Object.assign(new Error('That is a friend'), { status: 400 });
    const opt = u.opts[Number(a.attack.option) || 0] ?? u.opts[0];
    if (!closeIn(st, u, t, opt.reach)) throw Object.assign(new Error('Out of reach this turn'), { status: 400 });
    strike(st, u, t, opt, rng);
  } else if (a?.heal) {
    if (!u.heal || u.heal.uses <= 0) throw Object.assign(new Error('No healing spell left'), { status: 400 });
    const t = foeOf(a.heal.target);
    if (t.side !== u.side) throw Object.assign(new Error('Heal a friend'), { status: 400 });
    if (!closeIn(st, u, t, u.heal.reach)) throw Object.assign(new Error('Out of reach this turn'), { status: 400 });
    u.heal.uses -= 1;
    mend(st, u, t, rollDice(u.heal.dice, rng).total, 'heal', { with: u.heal.name });
  } else if (a?.potion) {
    const t = a.potion.target ? foeOf(a.potion.target) : u;
    if (t.side !== u.side || dist(u, t) > 1) throw Object.assign(new Error('Drink it or hand it to a friend next to you'), { status: 400 });
    const own = u.potions.find((p) => p.qty > 0);
    const src = own ?? st.stash.find((p) => p.qty > 0);
    if (!src) throw Object.assign(new Error('No healing potion left'), { status: 400 });
    src.qty -= 1;
    st.used.push({ itemId: src.itemId, hero: u.ref });
    mend(st, u, t, rollDice(src.dice, rng).total, 'potion');
  } else if (a?.dash) {
    st.moved -= SPEED;
    log(st, { kind: 'dash', unit: u.id });
  } else throw Object.assign(new Error('move, attack, heal, potion, dash or end'), { status: 400 });
  st.acted = true;
  if (checkEnd(st)) return st;
  if (!a?.dash) return nextTurn(st, rng);
  return st;
}

function checkEnd(st) {
  if (st.status !== 'on') return true;
  if (!st.units.some((u) => u.side === 'foe' && alive(u))) st.status = 'won';
  else if (!st.units.some((u) => u.side === 'hero' && alive(u))) st.status = 'lost';
  if (st.status !== 'on') log(st, { kind: 'end', text: st.status === 'won' ? 'The party wins.' : 'The party falls.' });
  return st.status !== 'on';
}

/** The next unit standing; foes run themselves when their mind is on. */
export function nextTurn(st, rng = Math.random) {
  if (st.status !== 'on' || checkEnd(st)) return st;
  for (let i = 0; i < st.order.length; i++) {
    st.turn += 1;
    if (st.turn >= st.order.length) { st.turn = 0; st.round += 1; }
    if (alive(current(st))) break;
  }
  st.moved = 0;
  st.acted = false;
  log(st, { kind: 'turn', unit: current(st).id });
  runFoes(st, rng);
  return st;
}

function runFoes(st, rng) {
  for (let guard = 0; guard < 40 && st.status === 'on' && st.ai && current(st)?.side === 'foe'; guard++) {
    foeMind(st, current(st), rng);
    if (st.status !== 'on') break;
    nextTurn(st, rng);
    return;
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

/** What players see: everything but the foes' numbers to hit and their damage. */
export function fightView(st, gm) {
  if (!st) return null;
  const units = st.units.map((u) => (gm || u.side === 'hero' ? u : { ...u, ac: undefined, opts: undefined }));
  return { ...st, units, current: st.order[st.turn], left: Math.max(0, SPEED - st.moved), stash: gm ? st.stash : undefined };
}

/** For the Game Master's Apply card: each hero's hit points before and after, and the potions drunk. */
export function fightResult(st) {
  return {
    status: st.status,
    heroes: st.units.filter((u) => u.side === 'hero').map((u) => ({ id: u.ref, kind: u.kind, name: u.name, start: st.start[u.ref] ?? u.hp, end: u.hp })),
    foes: st.units.filter((u) => u.side === 'foe').map((u) => ({ name: u.name, down: !!u.down, fled: !!u.fled })),
    used: st.used,
    rounds: st.round,
  };
}
