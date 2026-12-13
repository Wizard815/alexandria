// Polyglot: a chat message that starts with "[Elvish] …" reads as garbled words to players who do not speak Elvish.
// The stored message never changes: each reader gets their own view (sessionchat/views.ts). Who speaks what lives in
// the polyglot house rule's own records (mods/polyglot.alxmod.json), so the GM turns it on per world under Mods and
// players list their languages on their sheet. The GM and the author always read the real words.
import { createHash } from 'node:crypto';
import type { DB } from '../../core/db.ts';
import type { Viewer } from '../../core/policy.ts';
import { addBodyView } from '../sessionchat/views.ts';
import { getMod } from '../mods/store.ts';
import { listRecords } from '../mods/recstore.ts';
import type { Feature } from '../types.ts';

const TAG = /^\[([\p{L}][\p{L}' -]{0,30})\]\s*/u;

/** The language a message is marked with, and the words after the mark. */
export function languageOf(body: string): { language: string; rest: string; mark: string } | null {
  const m = TAG.exec(body);
  return m ? { language: m[1].trim(), rest: body.slice(m[0].length), mark: m[0] } : null;
}

const hash = (s: string) => createHash('sha256').update(s).digest();
const VOWELS = 'aeiou';
const CONSONANTS = 'bcdfghjklmnprstvwz';

/** One word in a language the reader does not know: the same word always garbles the same way, length and case kept. */
export function garbleWord(word: string, language: string): string {
  const h = hash(`${language.toLowerCase()}:${word.toLowerCase()}`);
  let i = 0;
  return [...word].map((ch) => {
    const low = ch.toLowerCase();
    if (!/\p{L}/u.test(ch)) return ch;
    const set = VOWELS.includes(low) ? VOWELS : CONSONANTS;
    const out = set[h[i++ % h.length] % set.length];
    return ch === low ? out : out.toUpperCase();
  }).join('');
}

/** Is this word one a reader who speaks the language "a little" catches? Fixed per word, about `percent` of words. */
export const caught = (word: string, language: string, percent: number) => hash(`gist:${language.toLowerCase()}:${word.toLowerCase()}`)[0] % 100 < percent;

/** The text as a reader with this level of the language sees it. Links and @names stay readable. */
export function garble(text: string, language: string, level: 'none' | 'a little', percent = 40): string {
  return text.split(/(\[\[page:[^\]]*\]\]|@\S+|\s+)/u).map((part) => {
    if (!part || /^\s+$/.test(part) || part.startsWith('[[page:') || part.startsWith('@')) return part;
    return part.replace(/\p{L}+/gu, (w) => (level === 'a little' && caught(w, language, percent) ? w : garbleWord(w, language)));
  }).join('');
}

/** What a reader knows of a language: fluent, a little or nothing. Language names match without case. */
export function levelFor(db: DB, worldId: string, accountId: string, language: string): 'fluent' | 'a little' | 'none' {
  const m = getMod(db, worldId, 'polyglot');
  if (String(m.options.common ?? 'Common').trim().toLowerCase() === language.toLowerCase()) return 'fluent';
  let best: 'fluent' | 'a little' | 'none' = 'none';
  for (const r of listRecords(db, worldId, m, 'language', { player: accountId })) {
    if (String(r.name ?? '').trim().toLowerCase() !== language.toLowerCase()) continue;
    if (r.level === 'a little') best = best === 'fluent' ? best : 'a little';
    else best = 'fluent';
  }
  return best;
}

addBodyView((db, worldId, m, v: Viewer) => {
  if (m.kind === 'roll' || v.role === 'gm' || v.accountId === m.authorId) return null;
  const tag = languageOf(m.body);
  if (!tag) return null;
  let mod;
  try { mod = getMod(db, worldId, 'polyglot'); } catch { return null; }
  if (!mod.enabled) return null;
  const level = levelFor(db, worldId, v.accountId, tag.language);
  if (level === 'fluent') return null;
  return tag.mark + garble(tag.rest, tag.language, level, Number(mod.options.partialWords) || 40);
});

const feature: Feature = {
  id: 'polyglot',
  houseRules: ['polyglot'],
};
export default feature;
