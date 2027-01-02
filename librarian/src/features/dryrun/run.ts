// Battle simulator: checks what came in, runs many fights without holding the server up, and the things built on that:
// one number over a range (sweep), several versions side by side, and the ways a creature could be played (tactics).
import { HttpError } from '../../core/util.ts';
import { averageDice, fight, tallyFights, type Ability, type Battle, type Hurt, type Odds, type Oddity, type Power, type Pulse, type Style, type Unit } from './arena.ts';

const ABILITIES: Ability[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

// ---- what came in ----

const int = (v: unknown, lo: number, hi: number, d: number): number => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? d : clamp(Math.round(n), lo, hi); };
const maybe = (v: unknown, lo: number, hi: number): number | undefined => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? undefined : clamp(Math.round(n), lo, hi); };
const str = (v: unknown, max: number, d = ''): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : d) || d;
const arr = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.slice(0, max).filter((x) => x && typeof x === 'object') : []);
const oneOf = <T extends string>(v: unknown, of: readonly T[], d?: T): T | undefined => (of.includes(v as T) ? (v as T) : d);
const DICE = /^\d{0,3}(?:d\d{1,3})?(?:\s*[+-]\s*\d{1,3}(?:d\d{1,3})?)*$/i;
const dice = (v: unknown, who: string): string => { const s = str(String(v ?? ''), 40); if (!s || !DICE.test(s)) throw new HttpError(400, `${who}: "${s}" is not dice. Write them like 2d6+3`); return s; };
const hurts = (v: unknown, who: string): Hurt[] => arr(v, 6).map((h) => ({ dice: dice(h.dice, who), type: str(h.type, 20, 'slashing').toLowerCase() }));
const words = (v: unknown): string[] | undefined => { const l = (Array.isArray(v) ? v : []).slice(0, 20).map((x) => str(x, 20).toLowerCase()).filter(Boolean); return l.length ? l : undefined; };
/** Leaves out everything that is undefined, so a saved setup stays short. */
const tidy = <T extends object>(o: T): T => { for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k]; return o; };

function cleanPower(p: any, who: string): Power {
  const name = str(p.name, 60, 'Attack'), at = `${who}, ${name}`;
  const kind = oneOf(p.kind, ['attack', 'save', 'heal', 'charge'] as const, 'attack')!;
  return tidy<Power>({
    name, kind, range: int(p.range, 0, 1000, 5), cost: oneOf(p.cost, ['action', 'bonus', 'legendary'] as const), points: maybe(p.points, 1, 5), hits: maybe(p.hits, 1, 10),
    combo: p.combo ? arr(p.combo, 6).map((c) => ({ power: str(c.power, 60), hits: int(c.hits, 1, 10, 1) })) : undefined,
    toHit: kind === 'attack' ? int(p.toHit, -10, 40, 0) : undefined, save: oneOf(p.save, ABILITIES), dc: maybe(p.dc, 1, 40), half: p.half ? true : undefined, area: maybe(p.area, 0, 300),
    dmg: p.dmg === undefined ? undefined : hurts(p.dmg, at), heal: kind === 'heal' ? dice(p.heal ?? '1d8', at) : undefined, spell: maybe(p.spell, 0, 9), mana: maybe(p.mana, 0, 999), uses: maybe(p.uses, 1, 99),
    recharge: maybe(p.recharge, 2, 6), sustain: p.sustain ? true : undefined, condition: oneOf(p.condition, ['stunned', 'restrained'] as const), max: maybe(p.max, 1, 10), ready: maybe(p.ready, 0, 10),
  });
}
const cleanPulse = (p: any, who: string): Pulse => tidy<Pulse>({ name: str(p.name, 60, 'Pulse'), when: oneOf(p.when, ['turn', 'every-other-turn'] as const, 'turn')!, radius: int(p.radius, 0, 300, 10), save: oneOf(p.save, ABILITIES, 'con')!, dc: int(p.dc, 1, 40, 12), dmg: p.dmg === undefined ? undefined : hurts(p.dmg, who), manaLoss: maybe(p.manaLoss, 0, 999), breaksConcentration: p.breaksConcentration ? true : undefined });
const EFFECTS = ['nothing', 'burst-nearest', 'burst-self', 'shove-nearest', 'swap-nearest', 'mana-nearest', 'heal-both', 'weapons-glow', 'silence', 'flicker', 'free-ally'] as const;
const cleanOddity = (o: any, who: string): Oddity => tidy<Oddity>({ name: str(o.name, 60, 'Something odd'), effect: oneOf(o.effect, EFFECTS, 'nothing')!, amount: o.amount === undefined ? undefined : dice(o.amount, who), type: o.type === undefined ? undefined : str(o.type, 20), radius: maybe(o.radius, 0, 300), dc: maybe(o.dc, 1, 40) });
function cleanStyle(s: any): Style {
  const habits: Record<string, number> = Object.create(null);
  if (s?.habits && typeof s.habits === 'object') for (const [k, v] of Object.entries(s.habits).slice(0, 40)) { const n = Number(v); if (Number.isFinite(n)) habits[k.slice(0, 60)] = clamp(n, 0, 10); }
  const share = (v: unknown, hi: number) => { const n = Number(v); return v === undefined || v === null || !Number.isFinite(n) ? undefined : clamp(n, 0, hi); };
  return tidy<Style>({ stand: oneOf(s?.stand, ['melee', 'ranged', 'skirmish'] as const), keep: maybe(s?.keep, 0, 300), target: oneOf(s?.target, ['nearest', 'weakest', 'leader', 'caster', 'any'] as const), habits: Object.keys(habits).length ? { ...habits } : undefined, healAt: share(s?.healAt, 1), whim: share(s?.whim, 1) });
}

function cleanUnit(u: any, i: number, cols: number, rows: number): Unit {
  const name = str(u.name, 60, `Fighter ${i + 1}`);
  const saves: Partial<Record<Ability, number>> = {};
  for (const a of ABILITIES) { const n = maybe(u.saves?.[a], -10, 30); if (n !== undefined) saves[a] = n; }
  const at = Array.isArray(u.at) && u.at.length === 2 ? [int(u.at[0], 0, cols - 1, 0), int(u.at[1], 0, rows - 1, 0)] as [number, number] : undefined;
  return tidy<Unit>({
    id: str(u.id, 40, `u${i + 1}`), name, side: u.side === 'foe' ? 'foe' : 'party', ac: int(u.ac, 1, 40, 12), hp: int(u.hp, 1, 9999, 10), speed: int(u.speed, 0, 300, 30),
    fly: u.fly ? true : undefined, hover: maybe(u.hover, 0, 300), phases: u.phases ? true : undefined, flyby: u.flyby ? true : undefined, size: maybe(u.size, 1, 6), init: maybe(u.init, -10, 30), saves,
    spellMod: maybe(u.spellMod, -5, 20), mana: maybe(u.mana, 0, 9999), powers: arr(u.powers, 40).map((p) => cleanPower(p, name)),
    aura: u.aura ? { within: int(u.aura.within, 0, 300, 10), bonus: int(u.aura.bonus, 0, 20, 0) } : undefined, surges: maybe(u.surges, 0, 5),
    smite: u.smite ? { dice: dice(u.smite.dice, name), type: str(u.smite.type, 20, 'radiant'), mana: int(u.smite.mana, 0, 999, 0) } : undefined,
    immune: words(u.immune), resist: words(u.resist), vulnerable: words(u.vulnerable), magicResistance: u.magicResistance ? true : undefined, packTactics: u.packTactics ? true : undefined,
    resistances: maybe(u.resistances, 0, 20), nudge: u.nudge ? { by: int(u.nudge.by, 0, 20, 0), uses: int(u.nudge.uses, 0, 99, 0) } : undefined, cheatDeath: maybe(u.cheatDeath, 0, 20), regen: maybe(u.regen, 0, 999), regenPerAlly: maybe(u.regenPerAlly, 0, 999),
    style: cleanStyle(u.style), leader: u.leader ? true : undefined, legendary: maybe(u.legendary, 0, 10), pulses: u.pulses ? arr(u.pulses, 6).map((p) => cleanPulse(p, name)) : undefined,
    ward: u.ward ? arr(u.ward, 4).map((w) => tidy({ within: int(w.within, 0, 300, 30), stops: int(w.stops, 0, 9, 1), dc: maybe(w.dc, 1, 40) })) : undefined,
    counterspell: u.counterspell ? { perRound: int(u.counterspell.perRound, 0, 10, 1), range: int(u.counterspell.range, 0, 300, 60), dc: int(u.counterspell.dc, 1, 40, 15) } : undefined,
    blink: maybe(u.blink, 0, 300), puppeteer: u.puppeteer ? { range: int(u.puppeteer.range, 0, 300, 60), save: oneOf(u.puppeteer.save, ABILITIES, 'wis')!, dc: int(u.puppeteer.dc, 1, 40, 15) } : undefined,
    drift: u.drift ? true : undefined, commandAlly: u.commandAlly ? true : undefined, table: u.table ? arr(u.table, 100).map((o) => cleanOddity(o, name)) : undefined, dip: u.dip ? hurts([u.dip], name)[0] : undefined,
    arrives: maybe(u.arrives, 1, 50), joins: maybe(u.joins, 0, 300), drains: maybe(u.drains, 0, 999), at,
  });
}

export const MAX_UNITS = 40;
/** A battle as sent by the page or a saved file, with every number inside its limits. Throws a 400 that says what is wrong. */
export function cleanBattle(v: any): Battle {
  if (!v || typeof v !== 'object' || !Array.isArray(v.units)) throw new HttpError(400, 'Send battle: { field, units }');
  if (v.units.length > MAX_UNITS) throw new HttpError(400, `Up to ${MAX_UNITS} fighters in one battle`);
  const cols = int(v.field?.cols, 6, 60, 30), rows = int(v.field?.rows, 6, 60, 20);
  const units = arr(v.units, MAX_UNITS).map((u, i) => cleanUnit(u, i, cols, rows));
  if (!units.some((u) => u.side === 'party')) throw new HttpError(400, 'Nobody is in the party yet');
  if (!units.some((u) => u.side === 'foe')) throw new HttpError(400, 'There is no creature to fight yet');
  const ids = new Set<string>();
  for (const u of units) { if (ids.has(u.id)) throw new HttpError(400, `Two fighters share the id ${u.id}`); ids.add(u.id); if (!u.powers.some((p) => p.kind === 'attack' || p.kind === 'save')) throw new HttpError(400, `${u.name} has no attack`); }
  const walls = (Array.isArray(v.field?.walls) ? v.field.walls : []).slice(0, cols * rows).filter((w: unknown): w is string => typeof w === 'string' && /^\d{1,2},\d{1,2}$/.test(w));
  return tidy<Battle>({
    field: walls.length ? { cols, rows, walls } : { cols, rows }, units, maxRounds: int(v.maxRounds, 1, 30, 15), endsWithLeader: v.endsWithLeader ? true : undefined,
    leaves: v.leaves ? { allies: int(v.leaves.allies, 1, 40, 1), round: int(v.leaves.round, 1, 30, 5) } : undefined,
  });
}

// ---- many fights ----

const breathe = () => new Promise<void>((r) => setImmediate(r));
/** Many fights in short bursts, so other requests are answered in between. Past the deadline it answers with the fights it got through. */
export async function runMany(b: Battle, runs: number, seed = 1, deadline = Date.now() + 20_000): Promise<Odds> {
  const t = tallyFights(b);
  const n = clamp(Math.round(runs), 1, 2000);
  let burst = Date.now();
  for (let r = 0; r < n; r++) {
    t.add(fight(b, seed + r), seed + r);
    const now = Date.now();
    if (now > deadline) break;
    if (now - burst > 12) { await breathe(); burst = Date.now(); }
  }
  return t.odds();
}

// ---- changing one thing ----

export const KNOBS = ['hp', 'ac', 'toHit', 'damage', 'dc', 'hits', 'speed', 'hover', 'regen', 'resistances', 'legendary', 'count'] as const;
export type Knob = (typeof KNOBS)[number];
export const KNOB_LABEL: Record<Knob, string> = { hp: 'Hit points', ac: 'AC', toHit: 'Attack bonus', damage: 'Damage, percent', dc: 'Save DC', hits: 'Attacks per turn', speed: 'Speed', hover: 'Height it hovers at', regen: 'Healing each turn', resistances: 'Legendary resistances', legendary: 'Legendary actions', count: 'How many' };
const LIMIT: Record<Knob, [number, number]> = { hp: [1, 9999], ac: [1, 40], toHit: [-10, 40], damage: [10, 500], dc: [1, 40], hits: [1, 10], speed: [0, 300], hover: [0, 300], regen: [0, 999], resistances: [0, 20], legendary: [0, 10], count: [0, 20] };

/** Copies share an id up to the "~": "ogre", "ogre~2". */
export const kindOf = (id: string) => id.split('~')[0];
/** "2d6+3" at 150 percent: the dice as they are and the difference as a flat amount, so the average is right. */
function scaled(expr: string, pct: number): string { const add = Math.round((averageDice(expr) * (pct - 100)) / 100); return add ? `${expr}${add > 0 ? '+' : '-'}${Math.abs(add)}` : expr; }

/** The battle with one number of one fighter (and all its copies) changed. */
export function tweak(b: Battle, unit: string, knob: Knob, value: number): Battle {
  const kind = kindOf(unit), [lo, hi] = LIMIT[knob], v = clamp(Math.round(value), lo, hi);
  const first = b.units.find((u) => kindOf(u.id) === kind);
  if (!first) throw new HttpError(404, 'That fighter is not in the battle');
  if (knob === 'count') {
    const same = b.units.filter((u) => kindOf(u.id) === kind), others = b.units.filter((u) => kindOf(u.id) !== kind);
    const plain = first.name.replace(/ \d+$/, '');
    const copies = Array.from({ length: v }, (_, i): Unit => same[i] ?? { ...first, id: `${kind}~${i + 1}x`, name: `${plain} ${i + 1}`, leader: undefined, at: undefined });
    if (others.length + copies.length > MAX_UNITS) throw new HttpError(400, `Up to ${MAX_UNITS} fighters in one battle`);
    return { ...b, units: [...others, ...copies] };
  }
  const change = (u: Unit): Unit => {
    switch (knob) {
      case 'toHit': return { ...u, powers: u.powers.map((p) => (p.kind === 'attack' ? { ...p, toHit: v } : p)) };
      case 'dc': return { ...u, powers: u.powers.map((p) => (p.dc !== undefined ? { ...p, dc: v } : p)), pulses: u.pulses?.map((p) => ({ ...p, dc: v })) };
      // A fixed mix of attacks gives way to the same number of each.
      case 'hits': return { ...u, powers: u.powers.filter((p) => !p.combo).map((p) => (p.kind === 'attack' && !p.cost && p.spell === undefined && !p.combo ? { ...p, hits: v } : p)) };
      case 'damage': return { ...u, powers: u.powers.map((p) => (p.dmg?.length ? { ...p, dmg: p.dmg.map((h) => ({ ...h, dice: scaled(h.dice, v) })) } : p)) };
      case 'hover': return { ...u, hover: v, fly: v > 0 ? true : u.fly };
      default: return { ...u, [knob]: v };
    }
  };
  return { ...b, units: b.units.map((u) => (kindOf(u.id) === kind ? change(u) : u)) };
}

/** What a knob stands at now, for the page and for "was 40". */
export function knobNow(b: Battle, unit: string, knob: Knob): number {
  const same = b.units.filter((u) => kindOf(u.id) === kindOf(unit)), u = same[0];
  if (!u) return 0;
  const hit = u.powers.find((p) => p.kind === 'attack');
  switch (knob) {
    case 'count': return same.length;
    case 'damage': return 100;
    case 'toHit': return hit?.toHit ?? 0;
    case 'dc': return u.powers.find((p) => p.dc !== undefined)?.dc ?? 0;
    case 'hits': return hit?.combo?.reduce((a, c) => a + c.hits, 0) ?? hit?.hits ?? 1;
    default: return (u[knob] as number | undefined) ?? 0;
  }
}

// ---- how to play it ----

export interface Way { label: string; tip: string; style: Style; hover?: number; win: number; avgDown: number; rounds: number; now: boolean }
/** Plays the creature a few different ways against the same party: what hurts the party most is how to run it. */
export function waysToPlay(u: Unit): { label: string; tip: string; style: Style; hover?: number }[] {
  const reach = Math.max(5, ...u.powers.filter((p) => !p.cost && p.kind !== 'heal').map((p) => p.range));
  const out: { label: string; tip: string; style: Style; hover?: number }[] = [
    { label: 'Go for whoever is closest', tip: 'Fight whoever is closest.', style: { stand: 'melee', target: 'nearest' } },
    { label: 'Finish the weakest', tip: 'Keep hitting whoever is already hurt.', style: { stand: 'melee', target: 'weakest' } },
    { label: 'Go for the casters', tip: 'Push past the front line to the casters.', style: { stand: 'melee', target: 'caster' } },
    { label: 'Hit and back off', tip: 'Strike, then use the rest of its movement to get clear.', style: { stand: 'skirmish', keep: Math.max(15, Math.min(u.speed, 40)), target: 'weakest' } },
  ];
  if (reach > 15) out.push({ label: 'Keep its distance', tip: `Stay about ${Math.min(reach, 60)} feet away and use its ranged attacks.`, style: { stand: 'ranged', keep: Math.min(reach, 60), target: 'weakest' } });
  if (u.fly && !u.hover && reach >= 15) { const h = Math.min(reach, 30); out.push({ label: `Stay ${h} feet up`, tip: `Hover ${h} feet up, where melee can't reach. Check that the party has an answer to that first.`, style: { stand: 'melee', target: 'nearest' }, hover: h }); }
  return out;
}
export async function tactics(b: Battle, unit: string, runs: number): Promise<Way[]> {
  const u = b.units.find((x) => x.id === unit) ?? b.units.find((x) => kindOf(x.id) === kindOf(unit));
  if (!u) throw new HttpError(404, 'That fighter is not in the battle');
  const asIs = { label: 'As it plays now', tip: 'Play it as it is set up now.', style: u.style ?? {}, hover: u.hover };
  const same = (w: { style: Style; hover?: number }) => u.style?.stand === w.style.stand && u.style?.target === w.style.target && (w.hover ?? u.hover ?? 0) === (u.hover ?? 0);
  const ways = [asIs, ...waysToPlay(u).filter((w) => !same(w))], deadline = Date.now() + 25_000, out: Way[] = [];
  for (const w of ways) {
    const v: Battle = { ...b, units: b.units.map((x) => (kindOf(x.id) === kindOf(u.id) ? { ...x, style: { ...x.style, ...w.style }, hover: w.hover ?? x.hover } : x)) };
    const o = await runMany(v, runs, 1, Math.min(deadline, Date.now() + 25_000 / ways.length));
    out.push({ ...w, win: o.win, avgDown: o.avgDown, rounds: o.rounds, now: w === asIs });
  }
  return out.sort((a, c) => a.win - c.win || c.avgDown - a.avgDown);
}
