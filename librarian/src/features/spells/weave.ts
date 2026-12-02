// The Weaving bench: two known spells laid together may weave the recipe of a
// new one. A recipe comes from the spells' tags, not from a hand-written list:
// one of the two shares the new spell's school, the other its theme (an
// element such as Fire, Healing, or what it does: Movement, Mind...). A spell
// with no theme takes two of its school. The new spell is at most `step`
// levels above the higher of the two and no higher than the caster can cast.
// A pair that found a recipe keeps it; a miss says what is close and may be
// tried again once the caster knows or casts more. Learning the spell is
// still a study (days, gold, final check).
// Pure, no imports beyond bubbles.ts: the Spell Tree app copies this file.
import { themesOf, type BubbleSpell } from './bubbles.ts';

export interface WeaveSpell extends BubbleSpell {}
export interface WeaveRules { on: boolean; perRest: number; step: number; openLevel: number }
export type WeaveOut = { result: WeaveSpell; hint?: undefined } | { result?: undefined; hint: string };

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
export function weave(a: WeaveSpell, b: WeaveSpell, pool: WeaveSpell[], cap: number, r: Pick<WeaveRules, 'step'>): WeaveOut {
  if (a.id === b.id) return { hint: 'A spell cannot be woven with itself.' };
  const top = Math.min(cap, Math.max(a.level, b.level) + Math.max(1, r.step));
  const reach = pool.filter((t) => t.id !== a.id && t.id !== b.id && t.level >= 1 && t.level <= top);
  const ok = reach.filter((t) => weaves(a, b, t));
  if (ok.length) {
    const hi = Math.max(...ok.map((t) => t.level));
    const best = ok.filter((t) => t.level === hi).sort((x, y) => x.name.localeCompare(y.name));
    return { result: best[pairHash(a.id, b.id) % best.length] };
  }
  // A near miss: something shares a tag with one of them; say what the other one would need to be.
  const [ta, tb] = [weaveTags(a), weaveTags(b)];
  const near = reach.map((t) => ({ t, g: weaveTags(t) }))
    .filter(({ g }) => g.school === ta.school || g.school === tb.school || (!!g.theme && (g.theme === ta.theme || g.theme === tb.theme)))
    .sort((x, y) => y.t.level - x.t.level || x.t.name.localeCompare(y.t.name))[0];
  if (!near) return { hint: top < Math.max(a.level, b.level) + 1 ? 'Nothing stirs that you could cast yet.' : 'Nothing stirs: these two share nothing a spell could grow from.' };
  const { g, t } = near;
  if (!g.theme) return { hint: `Close: a level ${t.level} ${g.school} spell stirs, but it wants two ${g.school} spells.` };
  const hasSchool = ta.school === g.school || tb.school === g.school;
  return { hint: hasSchool ? `Close: a level ${t.level} ${g.school} spell stirs, but it wants something ${g.theme} beside it.` : `Close: something ${g.theme} stirs at level ${t.level}, but it wants a ${g.school} spell beside it.` };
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
