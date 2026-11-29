// Sound-alike name repair: a name the speech model heard but spelled wrong ("Ancelm", "Ann Selm", "salt marsh")
// is put back as the name the table uses ("Anselm", "Saltmarsh"). The speech prompt only fits a handful of names;
// this checks every name the players may already read, after the words come back, from the server's model and
// from a device's model alike (a device's model gets no prompt at all).
//
// How: each word gets a sound key (a small Metaphone-style code written for this file), and a run of one to four
// words is compared with each name by its sound key and by its spelling. Precision comes first, because a wrong
// fix is worse than a misspelling:
//   - only names of 4 letters or more, and the shorter the name the closer the match must be
//   - a run of everyday words ("and some", "rows") is never changed
//   - the first sound must agree, the length must be close, and a word the model was sure of needs a perfect sound match
//   - numbers and dice are left alone
// Only names players may read go in (see hint.ts visibleNames), so a fix can never write a GM-only name into a line.
// Pure functions: no database, no clock.
import type { Pw } from './clean.ts';
import { token } from './merge.ts';

/** Everyday words (and table words) that are never rewritten into a name. */
const COMMON = new Set(`a about above after again against all almost also am an and any are around as ask at away back bad be
because been before behind being below best better between big both but by call came can cannot come could day did do does
done dont down each even ever every eye eyes face far feel few find fine first for found from front gave get give go goes going
gone good got great had half hand hands has have he head hear heard help her here hey him his hit hold home how i if im in into
is it its just keep kind know last left let life like line little long look looks lot made make man many may me mean men might
mind more most move much must my name need never new next nice night no none nor not nothing now of off oh ok okay old on once
one only open or other our out over own part people place play put quite rather real really right room round run said same saw
say see seem seen set she should show side since so some something soon sorry still stop such sure take talk tell than thank
that the their them then there these they thing things think this those though thought three through time to told too took top
try turn two under up upon us use very wait walk want was watch water way we well went were what when where which while who
why will with without word words work world would yeah yes yet you your
roll rolls rolled dice die attack attacks damage hit hits miss spell spells cast save saves check turn turns round rounds action
bonus move gold silver copper sword shield bow arrow door wall floor town city road river forest cave king queen lord lady guard
guards goblin goblins orc orcs dragon wizard fighter rogue cleric ranger bard paladin monk druid warlock sorcerer barbarian
level levels point points plus minus initiative advantage disadvantage perception stealth strength dexterity constitution
intelligence wisdom charisma`.split(/\s+/).filter(Boolean));

/** A word's sound key: consonant sounds in order, the first sound kept even when it is a vowel. '' for no letters. */
export function soundKey(word: string): string {
  let s = word.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
  if (!s) return '';
  s = s.replace(/^(kn|gn|pn|wr|ps)/, (m) => m[1]).replace(/^x/, 's').replace(/^wh/, 'w').replace(/mb$/, 'm');
  s = s.replace(/x/g, 'ks').replace(/tch/g, 'X').replace(/sch/g, 'sk').replace(/sh|ch|ti(?=[ao])|ci(?=[ao])/g, 'X')
    .replace(/th/g, '0').replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/qu?/g, 'k').replace(/dg(?=[eiy])/g, 'j')
    .replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/g(?=[eiy])/g, 'j').replace(/gh(?![aeiou])/g, '').replace(/z/g, 's')
    .replace(/v/g, 'f').replace(/d/g, 't').replace(/([^aeiou])h/g, '$1').replace(/h(?![aeiou])/g, '').replace(/[wy](?![aeiou])/g, '');
  const first = /[aeiouy]/.test(s[0]) ? 'A' : s[0].toUpperCase();
  const rest = s.slice(1).replace(/[aeiouy]/g, '').toUpperCase();
  return (first + rest).replace(/(.)\1+/g, '$1');
}

/** The sound key of a phrase: its words' keys run together (so "Ann Selm" and "Anselm" agree). */
export const phraseKey = (phrase: string) => phrase.split(/[\s-]+/).map(soundKey).filter(Boolean)
  // Only the phrase's first vowel sound counts: "Mort a Kai" is MRTK, like "Mordecai".
  .map((k, i) => (i > 0 && k[0] === 'A' ? k.slice(1) : k)).join('').replace(/(.)\1+/g, '$1');

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const likeness = (a: string, b: string) => { const n = Math.max(a.length, b.length); return n ? 1 - editDistance(a, b) / n : 1; };

export interface SoundName { name: string; words: string[]; letters: string; key: string }
export type SoundIndex = SoundName[];

/** The names to repair toward, keyed once (a world's index is cached by the engine). */
export function soundIndex(names: string[]): SoundIndex {
  const out: SoundIndex = [];
  const seen = new Set<string>();
  for (const name of names) {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const letters = words.map(token).join('');
    if (words.length > 4 || letters.length < 4 || !/^\p{L}+$/u.test(letters) || seen.has(letters)) continue;
    seen.add(letters);
    const key = phraseKey(words.join(' '));
    if (key.length >= 2) out.push({ name, words, letters, key });
  }
  return out;
}

/** How close a run of words must sound to a name of this many letters. */
const needed = (letters: number) => letters <= 5 ? 0.92 : letters <= 7 ? 0.82 : 0.74;

export interface Fix { from: string; to: string }

/** The best name a run of spoken words stands for, or null. `conf` is the model's confidence in those words. */
export function matchName(spoken: string[], conf: number, index: SoundIndex): { name: SoundName; score: number } | null {
  const toks = spoken.map(token);
  if (!toks.length || toks.some((t) => !t || /\d/.test(t))) return null;
  if (toks.every((t) => COMMON.has(t))) return null;
  const letters = toks.join('');
  if (letters.length < 4) return null;
  const key = phraseKey(toks.join(' '));
  let best: { name: SoundName; score: number } | null = null;
  for (const n of index) {
    if (n.key[0] !== key[0]) continue;
    if (Math.abs(n.letters.length - letters.length) > Math.max(2, n.letters.length * 0.4)) continue;
    // A spoken word that is itself one of the names stays itself.
    if (toks.length > 1 && toks.some((t) => index.some((m) => m.letters === t && m !== n))) continue;
    const sound = likeness(key, n.key);
    const spelt = likeness(letters, n.letters);
    // The model was sure of these words: only a near-identical spelling of the same sounds is a slip.
    if (conf >= 0.9 && (sound < 1 || spelt < 0.9)) continue;
    const score = sound * 0.65 + spelt * 0.35;
    if (score < needed(n.letters.length)) continue;
    if (!best || score > best.score) best = { name: n, score };
  }
  return best;
}

/**
 * Put misheard names back. Runs of up to four words are tried at each position, the best scoring kept (a longer run
 * wins a tie). A word already spelled as a name is left alone. Times and confidence carry over.
 */
export function repairNames(words: Pw[], index: SoundIndex): { words: Pw[]; fixes: Fix[] } {
  if (!index.length || !words.length) return { words, fixes: [] };
  const exact = new Set(index.filter((n) => n.words.length === 1).map((n) => n.letters));
  const out: Pw[] = [];
  const fixes: Fix[] = [];
  const bestAt = (i: number) => {
    let best: { n: number; name: SoundName; score: number } | null = null;
    if (i >= words.length || exact.has(token(words[i][0]))) return best;
    for (let n = 1; n <= 4 && i + n <= words.length; n++) {
      const span = words.slice(i, i + n);
      // A run never crosses a sentence end.
      if (span.slice(0, -1).some((w) => /[.!?]$/.test(w[0]))) break;
      if (n > 1 && exact.has(token(span[n - 1][0]))) break;
      const conf = span.reduce((a, w) => a + w[3], 0) / n;
      const m = matchName(span.map((w) => w[0]), conf, index);
      if (m && (!best || m.score > best.score + 1e-9 || (Math.abs(m.score - best.score) < 1e-9 && n > best.n))) best = { n, ...m };
    }
    return best;
  };
  for (let i = 0; i < words.length;) {
    // Already one of the names (in any case): left as it is.
    if (exact.has(token(words[i][0]))) { out.push(words[i]); i++; continue; }
    const best = bestAt(i);
    // The run starting one word later fits as well or better: this word ("ask" in "ask Ota Bright water") is not part of the name.
    const next = best ? bestAt(i + 1) : null;
    if (!best || (next && next.score >= best.score - 1e-9)) { out.push(words[i]); i++; continue; }
    const span = words.slice(i, i + best.n);
    const said = span.map((w) => w[0]).join(' ');
    const nw = best.name.words;
    const s0 = span[0][1];
    const e1 = span[span.length - 1][2];
    const conf = Math.round((span.reduce((a, w) => a + w[3], 0) / span.length) * 1000) / 1000;
    const lead = /^[^\p{L}\p{N}]*/u.exec(span[0][0])?.[0] ?? '';
    const trail = /[^\p{L}\p{N}]*$/u.exec(span[span.length - 1][0])?.[0] ?? '';
    nw.forEach((w, k) => {
      const at = nw.length === span.length ? span[k] : null;
      const s = at ? at[1] : Math.round(s0 + ((e1 - s0) * k) / nw.length);
      const e = at ? at[2] : Math.round(s0 + ((e1 - s0) * (k + 1)) / nw.length);
      out.push([`${k === 0 ? lead : ''}${w}${k === nw.length - 1 ? trail : ''}`, s, e, conf]);
    });
    fixes.push({ from: said, to: best.name.name });
    i += best.n;
  }
  return { words: out, fixes };
}

