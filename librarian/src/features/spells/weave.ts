// The Weaving bench: two known spells laid together may weave the recipe of a
// new one. A recipe comes from the spells' tags, not from a hand-written list:
// one of the two shares the new spell's school, the other its theme (an
// element such as Fire, Healing, or what it does: Movement, Mind...). A spell
// with no theme takes two of its school. The new spell is at most `step`
// levels above the higher of the two and no higher than the caster can cast.
// A pair that found a recipe keeps it; a miss says what is close and may be
// tried again once the caster knows or casts more. Learning the spell is
// still a study (days, gold, final check).
// A spell with a costly component (Revivify's diamond worth 300+ GP) is only
// woven with a matching item laid on the bench as a catalyst; the catalyst is
// kept. Casting such a spell uses the component (see `componentOf`).
// Pure, no imports beyond bubbles.ts: the Spell Tree app copies this file.
import { themesOf, type BubbleSpell } from './bubbles.ts';

export interface WeaveSpell extends BubbleSpell {
  /** The costly component, if the spell has one (`componentOf`). */
  cost?: Component | null;
}
/** A component with a gold cost: what it is (its words), the least it is worth, whether the spell uses it up. */
export interface Component { what: string; words: string[]; gp: number; consumed: boolean }
/** An item laid on the bench or carried: its name (and note), which may say what it is worth ("Diamond (300 gp)"). */
export interface Catalyst { name: string; note?: string }

const SKIP = new Set(['a', 'an', 'the', 'one', 'some', 'pinch', 'flask', 'pair', 'set', 'powder', 'crushed', 'specially', 'marked', 'other', 'such', 'rare', 'each', 'worth', 'which', 'that', 'spell', 'for', 'and', 'with', 'from', 'made', 'constructed', 'materials', 'material', 'tiny', 'dust', 'powdered', 'black', 'miniature', 'encrusted', 'burning', 'metal', 'object', 'image', 'engraved', 'yourself', 'target', 'focus', 'focu', 'either', 'hearing', 'seeing', 'filled', 'water', 'forked', 'attuned', 'plane', 'existence', 'feet', 'large', 'enough', 'contain', 'sealable', 'targets', 'target', 'all', 'consume', 'four', 'two', 'three', 'same', 'materi', 'als', 'least', 'together', 'total', 'value', 'sprinkling', 'sprinkle', 'quantities', 'sufficient', 'small', 'composed', 'containing', 'sacred', 'relic', 'has', 'lid', 'hold', 'medium', 'creature', 'per', 'hit', 'die', 'likeness', 'cubic', 'inch', 'flesh', 'cloned', 'ornately', 'carved', 'must', 'place', 'your', 'head', 'before', 'decorated', 'gems', 'infused', 'precious', 'rare', 'exquisite', 'item', 'you', 'bit', 'similar', 'measure', 'amount', 'holding', 'piece']);
const stem = (w: string) => { const x = w.toLowerCase().replace(/[^a-z]/g, ''); return x.length > 3 && /[^s]s$/.test(x) && !/(us|ss)$/.test(x) ? x.slice(0, -1) : x; };
/**
 * The costly components in a spell's material text: each "X worth N+ GP" (or "one N+ GP X"), most valuable first.
 * Each one's words are the ones an item's name must hold to stand for it ("diamond", "ruby"...); it is consumed when
 * the text after it says the spell consumes it ("all of which the spell consumes" covers every one).
 */
export function componentsOf(material: string | null | undefined, consumed = false): Component[] {
  const m = String(material ?? '');
  const hits: { at: number; end: number; what: string; gp: number }[] = [];
  // "worth 300+ GP" (2024), "worth at least 300 gp" / "worth 300gp" (2014, Open5e), "a total value of at least", "that costs 25gp".
  for (const x of m.matchAll(/([^,;:]*?)\s*\b(?:worth|value\s+of|costs?|costing)\s+(?:at\s+least\s+)?([\d,]+)\s*\+?\s*gp\b/gi)) {
    let what = x[1];
    // "a gem, crystal, or reliquary worth 500+ GP": the whole list is the component.
    if (!hits.length && /^\s*(or|and)\b/i.test(what)) { const head = m.slice(0, x.index).split(/[;:]|\bwhich\b/i).pop() ?? ''; what = `${head} ${what}`; }
    hits.push({ at: x.index!, end: x.index! + x[0].length, what, gp: Number(x[2].replace(/,/g, '')) });
  }
  // "10 gp worth of charcoal, incense, and herbs": the thing after "worth of".
  for (const x of m.matchAll(/\b([\d,]+)\s*\+?\s*gp\s+worth\s+of\s+([^,;.]+)/gi)) hits.push({ at: x.index!, end: x.index! + x[0].length, what: x[2], gp: Number(x[1].replace(/,/g, '')) });
  hits.sort((a, b) => a.at - b.at);
  if (!hits.length) for (const x of m.matchAll(/\b([\d,]+)\+?\s*gp\s+([^,;.]+?)(?=\s+for\b|[,;.]|$)/gi)) hits.push({ at: x.index!, end: x.index! + x[0].length, what: x[2], gp: Number(x[1].replace(/,/g, '')) });
  if (!hits.length) for (const x of m.matchAll(/\b([\d,]+)\s*\+?\s*gp\b/gi)) hits.push({ at: x.index!, end: x.index! + x[0].length, what: '', gp: Number(x[1].replace(/,/g, '')) });
  const all = /\ball of which\b[^.]*consume/i.test(m);
  const out: Component[] = [];
  hits.forEach((h, i) => {
    let what = h.what.replace(/^.*?\bone\s+/i, '').replace(/^\s*(and|or)\s+/i, '').replace(/^(a|an|the)\s+/i, '').replace(/[—–-]+$/, '').trim();
    // A focus may be one of several things, named after it ("a focus worth 1,000+ GP, such as a crystal ball, mirror...").
    const named = /^focus\b/i.test(what) ? m.slice(h.end, hits[i + 1]?.at ?? m.length) : '';
    let words = [...new Set(`${what} ${named}`.split(/[^A-Za-z]+/).map(stem).filter((w) => w.length >= 3 && !SKIP.has(w)))];
    // Nothing nameable next to the price ("rare materials worth 5,000+ GP"): the thing named at the start of the text.
    if (!words.length) { const lead = m.slice(0, h.at).split(/[^A-Za-z]+/).map(stem).filter((w) => w.length >= 3 && !SKIP.has(w)); words = lead.slice(0, 1); what = lead[0] ?? what; }
    const after = m.slice(h.end, hits[i + 1]?.at ?? m.length);
    if (h.gp > 0 && words.length) out.push({ what, words, gp: h.gp, consumed: all || /consume/i.test(after) || (!!consumed && hits.length === 1) });
  });
  return out.sort((a, b) => b.gp - a.gp);
}
/** The components a table counts as costly: worth at least `minGp` (1: any stated worth; a focus covers the rest). */
export const costlyOf = (material: string | null | undefined, consumed = false, minGp = 1): Component[] => componentsOf(material, consumed).filter((c) => c.gp >= Math.max(1, minGp));
/**
 * Weaves a day (back on a long rest): the Intelligence modifier + 1, at least 1 (`limit` 'int'), or `perRest` ('fixed',
 * and when no Intelligence score is known). null: no limit.
 */
export function weavesPerDay(r: Pick<WeaveRules, 'limit' | 'perRest'>, int: number | null | undefined): number | null {
  if ((r.limit ?? 'int') === 'int' && typeof int === 'number' && Number.isFinite(int)) return Math.max(1, Math.floor((int - 10) / 2) + 1);
  return r.perRest > 0 ? r.perRest : null;
}
/**
 * Match every costly component to a carried item (each item counted once per unit). Returns the item picked for each,
 * or the first component nothing carried stands for.
 */
export function matchComponents<T extends Catalyst & { qty: number }>(cs: Component[], items: T[]): { ok: true; picks: { c: Component; item: T }[] } | { ok: false; missing: Component } {
  const left = new Map(items.map((it) => [it, Math.max(0, Number(it.qty) || 0)]));
  const picks: { c: Component; item: T }[] = [];
  for (const c of cs) {
    const item = items.find((it) => (left.get(it) ?? 0) > 0 && fitsComponent(c, it));
    if (!item) return { ok: false, missing: c };
    left.set(item, left.get(item)! - 1);
    picks.push({ c, item });
  }
  return { ok: true, picks };
}
/** The most valuable costly component (the one a catalyst on the bench must match), or null. */
export const componentOf = (material: string | null | undefined, consumed = false): Component | null => componentsOf(material, consumed)[0] ?? null;
/** What an item says it is worth, in gold ("Diamond (300 gp)", "worth 1,000 GP"); null when it does not say. */
export const worthOf = (it: Catalyst): number | null => { const x = /([\d,]+)\s*gp\b/i.exec(`${it.name} ${it.note ?? ''}`); return x ? Number(x[1].replace(/,/g, '')) : null; };
/** Whether an item stands for a component: its name holds one of the component's words, and it is worth enough when it says. */
export function fitsComponent(c: Component, it: Catalyst | null | undefined): boolean {
  if (!it) return false;
  const have = new Set(String(it.name).split(/[^A-Za-z]+/).map(stem).filter(Boolean));
  if (!c.words.some((w) => have.has(w))) return false;
  const v = worthOf(it);
  return v === null || v >= c.gp;
}
const gpText = (c: Component) => `${c.what} worth ${c.gp.toLocaleString('en-US')}+ GP`;
/**
 * Mighty spells need a third spell on the bench: every spell of `from` level and up (9), and with `names` the ones
 * whose names say they are bigger than their level (Power Word..., Mass..., Wish, Time Stop, True Resurrection...).
 */
export interface MightyRules { on: boolean; from: number; names: boolean }
const MIGHTY_NAMES = /^(power word|mass |true |time stop|wish$|gate$|foresight$|shapechange$|meteor swarm$|storm of vengeance$|imprisonment$|astral projection$|weird$|prismatic wall$|clone$|simulacrum$|demiplane$|antimagic field$|earthquake$|feeblemind$|befuddlement$)/i;
export const isMighty = (t: { level: number; name: string }, m?: MightyRules | null) => !!m?.on && t.level >= 1 && (t.level >= m.from || (m.names && MIGHTY_NAMES.test(t.name.trim())));
/** A third spell fits a mighty spell when it shares its school or its theme. */
export const thirdFits = (c: WeaveSpell, t: WeaveSpell) => { const [g, h] = [weaveTags(c), weaveTags(t)]; return g.school === h.school || (!!h.theme && g.theme === h.theme); };
/**
 * Weaves a try uses: `two` (2) from `twoFrom` (6) up, and from `oncePerDayFrom` (8) up only one such try a day. A
 * character with fewer weaves a day than that spends all of them.
 */
export interface WeaveCostRules { twoFrom: number; oncePerDayFrom: number }
export const weavesFor = (level: number, c?: WeaveCostRules | null) => (c && level >= c.twoFrom ? 2 : 1);

export interface WeaveRules { on: boolean; limit?: 'int' | 'fixed'; perRest: number; step: number; openLevel: number; mana?: boolean; catalyst?: boolean; sideways?: boolean; mighty?: MightyRules; cost?: WeaveCostRules }
/**
 * Which way a weave grows the character's tree: 'up' (Reach higher) makes a spell up to `step` levels above the higher
 * of the two; 'side' (Branch sideways) stays at the level of the higher one, for a wider tree instead of a taller one.
 * A pair may be woven once each way.
 */
export type WeaveWay = 'up' | 'side';
export const weaveWay = (v: unknown): WeaveWay => (v === 'side' ? 'side' : 'up');

/** The highest level a pair can weave toward: `step` above the higher of the two (sideways: the higher one's level), no higher than the caster casts. */
export const weaveReach = (a: { level: number }, b: { level: number }, cap: number, r: Pick<WeaveRules, 'step'>, way: WeaveWay = 'up') => Math.min(cap, Math.max(a.level, b.level) + (way === 'side' ? 0 : Math.max(1, r.step)));
/** What a miss was close to: the level that stirred and what was wrong ('catalyst', a missing 'theme' or 'school', 'two' of a school), or 'none'. */
export interface WeaveNear { level: number | null; kind: 'catalyst' | 'theme' | 'school' | 'two' | 'third' | 'none' | 'plain'; cost?: Component }
export type WeaveOut = { result: WeaveSpell; hint?: undefined; near?: undefined } | { result?: undefined; hint: string; near: WeaveNear };

/** The tags a weave reads: the spell's school, and its first theme (or none). */
export const weaveTags = (s: WeaveSpell) => ({ school: s.school || 'Others', theme: themesOf(s)[0] ?? null });

/** Whether `a` and `b` weave `t`: one shares its school, the other its theme; a spell with no theme takes two of its school. */
export function weaves(a: WeaveSpell, b: WeaveSpell, t: WeaveSpell): boolean {
  const [ta, tb, tt] = [weaveTags(a), weaveTags(b), weaveTags(t)];
  if (!tt.theme) return ta.school === tt.school && tb.school === tt.school;
  return (ta.school === tt.school && tb.theme === tt.theme) || (tb.school === tt.school && ta.theme === tt.theme);
}

/** A stable number for a pair, the same whichever way round they are laid. */
const pairHash = (a: string, b: string) => { let h = 7; for (const c of [a, b].sort().join('+')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

/**
 * Weave two spells. `pool` is every spell that could come out (the caller leaves out ones known or found
 * already, and ones the viewer may not see); `cap` is the highest level the caster can cast. The result is the
 * highest-level spell the pair weaves; among several of that level the pair always picks the same one.
 */
export function weave(a: WeaveSpell, b: WeaveSpell, pool: WeaveSpell[], cap: number, r: Pick<WeaveRules, 'step'>, catalyst: Catalyst | null = null, way: WeaveWay = 'up', third: WeaveSpell | null = null, mighty: MightyRules | null = null): WeaveOut {
  if (a.id === b.id || (third && (third.id === a.id || third.id === b.id))) return { hint: 'A spell cannot be woven with itself.', near: { level: null, kind: 'plain' } };
  const hi = Math.max(a.level, b.level);
  const top = weaveReach(a, b, cap, r, way);
  // Sideways stays at the higher one's level: nothing below it.
  const low = way === 'side' ? Math.max(1, hi) : 1;
  const reach = pool.filter((t) => t.id !== a.id && t.id !== b.id && t.level >= low && t.level <= top);
  // A mighty spell comes out only with a fitting third spell on the bench.
  const fits = reach.filter((t) => weaves(a, b, t));
  const ok = fits.filter((t) => !isMighty(t, mighty) || (!!third && thirdFits(third, t)));
  if (!ok.length && fits.length) {
    const t = fits.sort((x, y) => y.level - x.level || x.name.localeCompare(y.name))[0];
    const g = weaveTags(t);
    return { hint: third ? `Close: something mighty stirs at level ${t.level}, but ${third.name} will not hold it. It wants a third spell of ${g.school}${g.theme ? ` or something ${g.theme}` : ''}.` : `Close: something mighty stirs at level ${t.level}. It wants a third spell on the bench: ${g.school}${g.theme ? ` or something ${g.theme}` : ''}.`, near: { level: t.level, kind: 'third' } };
  }
  if (ok.length) {
    const hi = Math.max(...ok.map((t) => t.level));
    const all = ok.filter((t) => t.level === hi).sort((x, y) => x.name.localeCompare(y.name));
    // A spell with a costly component takes a matching catalyst; without one, a spell of the same level that needs none.
    const best = all.filter((t) => !t.cost || fitsComponent(t.cost, catalyst));
    if (best.length) return { result: best[pairHash(a.id, b.id) % best.length] };
    const want = all[pairHash(a.id, b.id) % all.length].cost!;
    return { hint: catalyst ? `Close: a level ${hi} spell stirs, but ${catalyst.name} will not hold it. It wants ${gpText(want)} on the bench.` : `Close: a level ${hi} spell stirs, but it wants a catalyst: ${gpText(want)} on the bench.`, near: { level: hi, kind: 'catalyst', cost: want } };
  }
  // A near miss: something shares a tag with one of them; say what the other one would need to be.
  const [ta, tb] = [weaveTags(a), weaveTags(b)];
  const near = reach.map((t) => ({ t, g: weaveTags(t) }))
    .filter(({ g }) => g.school === ta.school || g.school === tb.school || (!!g.theme && (g.theme === ta.theme || g.theme === tb.theme)))
    .sort((x, y) => y.t.level - x.t.level || x.t.name.localeCompare(y.t.name))[0];
  if (!near) {
    const cap_ = way === 'side' ? top < hi : top < hi + 1;
    return { hint: cap_ ? 'Nothing stirs that you could cast yet.' : way === 'side' ? 'Nothing stirs at this level. Try reaching higher.' : 'Nothing stirs: these two share nothing a spell could grow from.', near: { level: null, kind: cap_ ? 'plain' : 'none' } };
  }
  const { g, t } = near;
  if (!g.theme) return { hint: `Close: a level ${t.level} ${g.school} spell stirs, but it wants two ${g.school} spells.`, near: { level: t.level, kind: 'two' } };
  const hasSchool = ta.school === g.school || tb.school === g.school;
  return { hint: hasSchool ? `Close: a level ${t.level} ${g.school} spell stirs, but it wants something ${g.theme} beside it.` : `Close: something ${g.theme} stirs at level ${t.level}, but it wants a ${g.school} spell beside it.`, near: { level: t.level, kind: hasSchool ? 'theme' : 'school' } };
}

/**
 * How much of a miss the weaver understands: an Arcana check against `dcs` [glimpse, read, know]. Below the first, only
 * that the threads slipped; a glimpse gives the level that stirred; a read gives what kind of thing is missing (but not
 * the catalyst's worth); knowing gives the whole hint. A miss anyone could see (a spell with itself, nothing castable)
 * is always told plainly.
 */
export function loreHint(full: string, near: WeaveNear, total: number, dcs: number[]): { hint: string; tier: 0 | 1 | 2 | 3 | 4 } {
  if (near.kind === 'plain') return { hint: full, tier: 4 };
  const d = [dcs[0] ?? 10, dcs[1] ?? 15, dcs[2] ?? 20, dcs[3] ?? (dcs[2] ?? 20) + 5];
  const tier = (total >= d[3] ? 4 : total >= d[2] ? 3 : total >= d[1] ? 2 : total >= d[0] ? 1 : 0) as 0 | 1 | 2 | 3 | 4;
  if (tier === 0) return { hint: near.kind === 'none' ? 'The threads slip apart. You cannot tell if anything was there.' : 'The threads slip apart. Something was there, but you cannot make out what it wanted.', tier };
  // A catalyst is read a step at a time: something, a kind of thing (a gem), the thing (a diamond), then its worth.
  if (near.kind === 'catalyst' && near.cost) {
    if (tier === 4) return { hint: full, tier };
    const w = tier === 3 ? `${/^[aeiou]/i.test(near.cost.what) ? 'an' : 'a'} ${near.cost.what}` : tier === 2 ? componentKind(near.cost) : 'something laid on the bench';
    return { hint: `Close: a level ${near.level} spell stirs. It wants ${w}${tier >= 2 ? ' on the bench' : ''}.`, tier };
  }
  if (tier >= 3) return { hint: full, tier };
  if (near.kind === 'none') return { hint: 'Nothing stirs between these two.', tier };
  if (tier === 1) return { hint: `Something stirs near level ${near.level}, but you cannot tell what it wants.`, tier };
  const what = { third: 'a third spell on the bench', catalyst: 'a costly material laid on the bench as a catalyst', theme: 'a spell of another kind beside it (an element or what it does)', school: 'a spell of another school beside it', two: 'two spells of the same school' }[near.kind];
  return { hint: `Close: a level ${near.level} spell stirs. It wants ${what}.`, tier };
}

/** The kind of thing a component is, for a half-read hint: a gem, a precious metal, an incense or oil... */
export function componentKind(c: Component): string {
  const w = new Set(c.words);
  const has = (...xs: string[]) => xs.some((x) => w.has(x));
  if (has('diamond', 'ruby', 'pearl', 'jade', 'opal', 'sapphire', 'emerald', 'jacinth', 'agate', 'gem', 'gemstone', 'crystal', 'amber', 'onyx', 'topaz', 'garnet', 'jewel', 'quartz', 'tourmaline', 'chrysolite')) return 'a gem';
  if (has('gold', 'silver', 'platinum', 'copper', 'electrum', 'bar', 'ingot', 'coin', 'adamantine', 'mithral', 'iron')) return 'a precious metal';
  if (has('incense', 'oil', 'ointment', 'unguent', 'perfume', 'herb', 'salve', 'wine', 'mead', 'holy', 'water', 'blood')) return 'an incense, oil or rare liquid';
  if (has('ivory', 'bone', 'horn', 'feather', 'scale', 'tooth', 'heart', 'eye', 'hair', 'skin')) return 'a rare part of a creature';
  if (has('statuette', 'figurine', 'idol', 'mirror', 'ball', 'vessel', 'chest', 'box', 'tablet', 'bell', 'rod', 'lens', 'font', 'reliquary', 'symbol', 'book', 'scroll')) return 'a crafted object';
  return 'a costly material';
}

/** Every pair among the known spells that would weave `t`: the ways in, for the GM and for tests. */
export function waysIn(t: WeaveSpell, known: WeaveSpell[], r: Pick<WeaveRules, 'step'>): [WeaveSpell, WeaveSpell][] {
  const out: [WeaveSpell, WeaveSpell][] = [];
  for (let i = 0; i < known.length; i++) for (let j = i + 1; j < known.length; j++) {
    const [a, b] = [known[i], known[j]];
    if (t.level <= Math.max(a.level, b.level) + Math.max(1, r.step) && weaves(a, b, t)) out.push([a, b]);
  }
  return out;
}
