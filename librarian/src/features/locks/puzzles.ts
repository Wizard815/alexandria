// The small puzzles on a lock or a hidden find. The answer stays on the server: publicPuzzle() is all a player's browser
// ever gets, and check() decides.
//   word     a code word, a pass phrase or the answer to a riddle (several answers may be right)
//   letters  the letters of a word, shuffled, to put back in order
//   cipher   a message with every letter moved along the alphabet: turn the wheel until it reads right
//   runes    press the runes in the right order
//   none     nothing to solve: finding it is enough (hidden finds only)
import { randomInt } from 'node:crypto';
import { HttpError, str } from '../../core/util.ts';

/** The runes on the plate, in order (web/src/features/locks/puzzles.tsx draws them). A clue can name them. */
export const RUNE_NAMES = ['Fire', 'Water', 'Sun', 'Moon', 'Star', 'Leaf', 'Mountain', 'Key', 'Crown'];
export const RUNES = RUNE_NAMES.length;
export type Puzzle =
  | { type: 'none' }
  | { type: 'word'; question: string; answers: string[] }
  | { type: 'letters'; question: string; word: string; shown: string[] }
  | { type: 'cipher'; question: string; text: string; shift: number }
  | { type: 'runes'; question: string; order: number[] };

/** Answers are compared without capitals, accents, spaces or punctuation: "Old Tom's Lantern" is "old toms lantern". */
export const norm = (s: unknown): string => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export const shiftText = (text: string, by: number): string => text.replace(/[a-z]/gi, (c) => {
  const a = c <= 'Z' ? 65 : 97;
  return String.fromCharCode(((c.charCodeAt(0) - a + by + 260) % 26) + a);
});

function shuffled(word: string): string[] {
  const l = [...word];
  if (new Set(l).size < 2) throw new HttpError(400, 'The word needs at least two different letters to shuffle');
  const out = [...l];
  do { for (let i = out.length - 1; i > 0; i--) { const j = randomInt(0, i + 1); [out[i], out[j]] = [out[j], out[i]]; } } while (out.join('') === l.join(''));
  return out;
}

export function cleanPuzzle(raw: any, was?: Puzzle): Puzzle {
  const type = raw?.type ?? 'none';
  const question = str(raw?.question, 'question', { max: 600, optional: true });
  if (type === 'none') return { type };
  if (type === 'word') {
    const answers = (Array.isArray(raw.answers) ? raw.answers : [raw.answers]).map((a: unknown) => String(a ?? '').trim().slice(0, 120)).filter((a: string) => norm(a)).slice(0, 12);
    if (!answers.length) throw new HttpError(400, 'Give the code word (letters or numbers)');
    return { type, question, answers };
  }
  if (type === 'letters') {
    const word = norm(raw.word);
    if ([...word].length < 3 || [...word].length > 24) throw new HttpError(400, 'The word to shuffle needs 3 to 24 letters');
    return { type, question, word, shown: was?.type === 'letters' && was.word === word ? was.shown : shuffled(word) };
  }
  if (type === 'cipher') {
    const text = str(raw.text, 'text', { max: 300 });
    if ((text.match(/[a-z]/gi) ?? []).length < 4) throw new HttpError(400, 'The secret message needs at least four letters from A to Z');
    const shift = Number.isInteger(raw.shift) && raw.shift >= 1 && raw.shift <= 25 ? raw.shift : was?.type === 'cipher' ? was.shift : randomInt(3, 24);
    return { type, question, text, shift };
  }
  if (type === 'runes') {
    const order = raw.order;
    if (!Array.isArray(order) || order.length < 3 || order.length > 8 || order.some((n: unknown) => !Number.isInteger(n) || (n as number) < 0 || (n as number) >= RUNES)) throw new HttpError(400, `The order needs 3 to 8 runes, each a number from 0 to ${RUNES - 1}`);
    return { type, question, order };
  }
  throw new HttpError(400, 'puzzle.type must be none, word, letters, cipher or runes');
}

/** What a player may see of it. */
export function publicPuzzle(p: Puzzle) {
  switch (p.type) {
    case 'none': return { type: p.type };
    case 'word': return { type: p.type, question: p.question };
    case 'letters': return { type: p.type, question: p.question, letters: p.shown };
    case 'cipher': return { type: p.type, question: p.question, text: shiftText(p.text, p.shift) };
    case 'runes': return { type: p.type, question: p.question, length: p.order.length };
  }
}

export function check(p: Puzzle, answer: unknown): boolean {
  if (p.type === 'none') return true;
  if (p.type === 'runes') return Array.isArray(answer) && answer.length === p.order.length && answer.every((n, i) => n === p.order[i]);
  const a = norm(typeof answer === 'string' ? answer.slice(0, 400) : '');
  if (!a) return false;
  if (p.type === 'word') return p.answers.some((x) => norm(x) === a);
  return a === norm(p.type === 'letters' ? p.word : p.text);
}

/** The answer in words, for the GM (and to sell through the Broker). */
export const answerText = (p: Puzzle): string => (p.type === 'word' ? p.answers[0] : p.type === 'letters' ? p.word : p.type === 'cipher' ? p.text : p.type === 'runes' ? p.order.map((n) => RUNE_NAMES[n]).join(', ') : '');
