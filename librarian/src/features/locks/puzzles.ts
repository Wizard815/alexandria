// The small puzzles on a lock or a hidden find. The answer stays on the server: publicPuzzle() is all a player's browser
// ever gets, and check() decides.
//   word     a code word, a pass phrase or the answer to a riddle (several answers may be right)
//   letters  the letters of a word, shuffled, to put back in order
//   cipher   a message with every letter moved along the alphabet: turn the wheel until it reads right
//   runes    press the runes in the right order
//   none     nothing to solve: finding it is enough (hidden finds only)
// Played on the page itself, each with its own object there (hidden finds only, in one place):
//   candles  light three candles in the right order
//   rings    turn the three rings of a box until the line on them runs straight
//   chase    catch a mouse a few times
//   dial     a dial with empty hollows: players put pieces in it that they found elsewhere
import { randomInt } from 'node:crypto';
import { HttpError, int, str } from '../../core/util.ts';

/** The runes on the plate, in order (web/src/features/locks/puzzles.tsx draws them). A clue can name them. */
export const RUNE_NAMES = ['Fire', 'Water', 'Sun', 'Moon', 'Star', 'Leaf', 'Mountain', 'Key', 'Crown'];
export const RUNES = RUNE_NAMES.length;
export type Puzzle =
  | { type: 'none' }
  | { type: 'word'; question: string; answers: string[] }
  | { type: 'letters'; question: string; word: string; shown: string[] }
  | { type: 'cipher'; question: string; text: string; shift: number }
  | { type: 'runes'; question: string; order: number[] }
  | { type: 'candles'; question: string; order: number[] }
  | { type: 'rings'; question: string; turned: number[] }
  | { type: 'chase'; times: number }
  | { type: 'dial'; question: string; shapes: Shape[] };

/** The candles on the page, in the order a clue can name them (web/src/features/locks/art.tsx draws them). */
export const CANDLES = ['the candle in a jar', 'the tall blue candle', 'the short red candle'];
/** The pieces a dial can take. */
export const SHAPES = ['sun', 'moon', 'flame', 'star', 'leaf'] as const;
export type Shape = (typeof SHAPES)[number];
/** What a find looks like on its page. A puzzle played on the page brings its own object; any other find is a glint, an owl or a box. */
export const LOOKS = ['glint', 'owl', 'mouse', 'box', 'candles', 'dial'] as const;
export type Look = (typeof LOOKS)[number];
const OWN_LOOK: Partial<Record<Puzzle['type'], Look>> = { candles: 'candles', rings: 'box', chase: 'mouse', dial: 'dial' };
export const onPage = (p: Puzzle): boolean => !!OWN_LOOK[p.type];
export const lookOf = (p: Puzzle, chosen: string): Look => OWN_LOOK[p.type] ?? (chosen === 'owl' || chosen === 'box' ? chosen : 'glint');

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
  if (type === 'candles') {
    const order = raw.order;
    if (!Array.isArray(order) || order.length !== CANDLES.length || CANDLES.some((_c, i) => !order.includes(i))) throw new HttpError(400, `The order needs each candle once: ${CANDLES.map((c, i) => `${i} ${c}`).join(', ')}`);
    return { type, question, order };
  }
  if (type === 'rings') {
    if (was?.type === 'rings') return { type, question, turned: was.turned };
    return { type, question, turned: [randomInt(1, 4), randomInt(1, 4), randomInt(1, 4)] };
  }
  if (type === 'chase') return { type, times: int(raw.times, 'puzzle.times', { min: 1, max: 6, optional: true }) ?? 3 };
  if (type === 'dial') {
    const shapes = raw.shapes;
    if (!Array.isArray(shapes) || shapes.length < 2 || new Set(shapes).size !== shapes.length || shapes.some((x: unknown) => !SHAPES.includes(x as Shape))) throw new HttpError(400, `A dial needs 2 to ${SHAPES.length} different pieces out of ${SHAPES.join(', ')}`);
    return { type, question, shapes: shapes as Shape[] };
  }
  throw new HttpError(400, 'puzzle.type must be none, word, letters, cipher, runes, candles, rings, chase or dial');
}

/** What a player may see of it. */
export function publicPuzzle(p: Puzzle) {
  switch (p.type) {
    case 'none': return { type: p.type };
    case 'word': return { type: p.type, question: p.question };
    case 'letters': return { type: p.type, question: p.question, letters: p.shown };
    case 'cipher': return { type: p.type, question: p.question, text: shiftText(p.text, p.shift) };
    case 'runes': return { type: p.type, question: p.question, length: p.order.length };
    case 'candles': return { type: p.type, question: p.question };
    // How far each ring is turned: what the picture shows. The line on it is the puzzle.
    case 'rings': return { type: p.type, question: p.question, turned: p.turned };
    case 'chase': return { type: p.type };
    case 'dial': return { type: p.type, question: p.question, shapes: p.shapes };
  }
}

export function check(p: Puzzle, answer: unknown): boolean {
  if (p.type === 'none') return true;
  // Only by catching it, and by putting the pieces in: see /touch and /place.
  if (p.type === 'chase' || p.type === 'dial') return false;
  if (p.type === 'rings') return Array.isArray(answer) && answer.length === p.turned.length && answer.every((n, i) => Number.isInteger(n) && n >= 0 && (n + p.turned[i]) % 4 === 0);
  if (p.type === 'runes' || p.type === 'candles') return Array.isArray(answer) && answer.length === p.order.length && answer.every((n, i) => n === p.order[i]);
  const a = norm(typeof answer === 'string' ? answer.slice(0, 400) : '');
  if (!a) return false;
  if (p.type === 'word') return p.answers.some((x) => norm(x) === a);
  return a === norm(p.type === 'letters' ? p.word : p.text);
}

/** The answer in words, for the GM (and to sell through the Broker). */
export const answerText = (p: Puzzle): string => (p.type === 'word' ? p.answers[0] : p.type === 'letters' ? p.word : p.type === 'cipher' ? p.text : p.type === 'runes' ? p.order.map((n) => RUNE_NAMES[n]).join(', ') : p.type === 'candles' ? p.order.map((n) => CANDLES[n]).join(', then ') : '');
