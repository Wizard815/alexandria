// The roll engine for random tables: dice for a table's die, the row a number lands on, rows that call other tables
// ([[Name]] or 2x [[Name]]) and dice inside a row's text (`1d6+1`), plus the paste importer. No database here: callers
// pass a lookup for other tables, so other features (and tests) can roll without a world.
import { randomInt } from 'node:crypto';

export const DICE = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100', 'd66', '2d6', '3d6', 'weights'] as const;
export type Die = (typeof DICE)[number];

export interface Row { min: number; max: number; text: string; weight: number }
export interface TableData { name: string; die: Die; rows: Row[] }
export type Rng = (sides: number) => number;
export const defaultRng: Rng = (n) => randomInt(1, n + 1);

/** Lowest and highest number the die can show (weights: 1..sum of weights). */
export function range(die: Die, rows: Row[] = []): [number, number] {
  switch (die) {
    case 'd66': return [11, 66];
    case '2d6': return [2, 12];
    case '3d6': return [3, 18];
    case 'weights': return [1, Math.max(1, rows.reduce((s, r) => s + Math.max(0, r.weight), 0))];
    default: return [1, Number(die.slice(1))];
  }
}

/** Roll the table's die. Weights tables roll 1..total weight. */
export function rollDie(die: Die, rows: Row[], rng: Rng = defaultRng): number {
  if (die === 'd66') return rng(6) * 10 + rng(6);
  if (die === '2d6') return rng(6) + rng(6);
  if (die === '3d6') return rng(6) + rng(6) + rng(6);
  if (die === 'weights') return rng(range(die, rows)[1]);
  return rng(Number(die.slice(1)));
}

/** The row a number lands on. Weights tables walk the weights; die tables use min..max. */
export function rowFor(t: TableData, n: number): Row | null {
  if (t.die === 'weights') {
    let at = 0;
    for (const r of t.rows) { at += Math.max(0, r.weight); if (n <= at && r.weight > 0) return r; }
    return null;
  }
  return t.rows.find((r) => n >= r.min && n <= r.max) ?? null;
}

/** Rows that leave numbers out or overlap; empty when the table covers its die exactly once. */
export function gaps(t: TableData): string[] {
  if (t.die === 'weights') return t.rows.some((r) => r.weight > 0) ? [] : ['Every row has weight 0'];
  const [lo, hi] = range(t.die);
  const out: string[] = [];
  const count = (n: number) => t.rows.filter((r) => n >= r.min && n <= r.max).length;
  const missing: number[] = [];
  for (let n = lo; n <= hi; n++) {
    if (t.die === 'd66' && (n % 10 === 0 || n % 10 > 6)) continue;
    const c = count(n);
    if (c === 0) missing.push(n);
    else if (c > 1) out.push(`${n} is on ${c} rows`);
  }
  if (missing.length) out.unshift(`No row for ${missing.length > 6 ? `${missing.slice(0, 6).join(', ')} and ${missing.length - 6} more` : missing.join(', ')}`);
  return out;
}

const INLINE_DICE = /`(\d{0,2})d(\d{1,3})([+-]\d{1,3})?`/g;
const CALL = /(?:(\d{1,2})\s*x\s*)?\[\[([^\]\n]{1,80})\]\]/gi;

export interface Step { table: string; roll: number; text: string }
export interface Result { table: string; roll: number; text: string; steps: Step[] }

/**
 * Roll a table and fill in its row: inline dice become numbers, [[Other]] rolls that table (2x [[Other]] twice).
 * `lookup` finds another table by name (case-insensitive); a missing one is left as "[[Name?]]". Stops at depth 10
 * and 60 rolls in all, so a table that calls itself cannot loop.
 */
export function roll(t: TableData, lookup: (name: string) => TableData | null, opts: { rng?: Rng; value?: number } = {}): Result {
  const rng = opts.rng ?? defaultRng;
  const steps: Step[] = [];
  let budget = 60;
  const one = (tab: TableData, depth: number, fixed?: number): { roll: number; text: string } => {
    budget--;
    const n = fixed ?? rollDie(tab.die, tab.rows, rng);
    const row = rowFor(tab, n);
    let text = row ? row.text : `(no row for ${n})`;
    text = fill(text, depth);
    steps.push({ table: tab.name, roll: n, text });
    return { roll: n, text };
  };
  const fill = (text: string, depth: number): string => {
    text = text.replace(INLINE_DICE, (_m, c, s, mod) => {
      const count = Math.min(20, Math.max(1, Number(c || 1)));
      let sum = 0;
      for (let i = 0; i < count; i++) sum += rng(Math.max(2, Number(s)));
      return String(sum + Number(mod || 0));
    });
    return text.replace(CALL, (m, times, name) => {
      const other = depth < 10 ? lookup(String(name).trim()) : null;
      if (!other) return depth < 10 ? `[[${String(name).trim()}?]]` : m;
      const k = Math.min(10, Math.max(1, Number(times || 1)));
      const parts: string[] = [];
      for (let i = 0; i < k && budget > 0; i++) parts.push(one(other, depth + 1).text);
      return parts.join(', ');
    });
  };
  const top = one(t, 0, opts.value);
  return { table: t.name, roll: top.roll, text: top.text, steps: steps.reverse() };
}

// ---- import ----

const STANDARD: Die[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'];
const toNum = (s: string, die100: boolean) => { const n = Number(s); return die100 && (s === '00' || s === '000') ? 100 : n; };

/** The die that fits rows numbered up to `hi` (d66 when every number is two digits of 1-6). */
export function dieFor(rows: Row[]): Die {
  if (!rows.length) return 'd6';
  const hi = Math.max(...rows.map((r) => r.max));
  const lo = Math.min(...rows.map((r) => r.min));
  const d66 = rows.every((r) => [r.min, r.max].every((n) => n >= 11 && n <= 66 && n % 10 >= 1 && n % 10 <= 6));
  if (d66 && hi > 20) return 'd66';
  if (lo === 2 && hi === 12) return '2d6';
  if (lo === 3 && hi === 18) return '3d6';
  return STANDARD.find((d) => Number(d.slice(1)) >= hi) ?? 'd100';
}

/**
 * Turn pasted text into a table. Understands "1-3 Goblins", "01–05. Wolves", "6: Bats", "00 Dragon" (d100),
 * a CSV "min,max,text" or "range,text", a Foundry roll table export (JSON), and plain lines with no numbers
 * (one row each: a standard die when the count fits one, otherwise weights).
 */
export function importText(text: string, name = 'Imported table'): { table: TableData; notes: string[] } {
  const raw = String(text ?? '').trim();
  const notes: string[] = [];
  if (raw.startsWith('{')) {
    try {
      const j = JSON.parse(raw);
      const results = Array.isArray(j.results) ? j.results : [];
      const rows: Row[] = results.map((r: any) => ({
        min: Number(r.range?.[0] ?? 1), max: Number(r.range?.[1] ?? r.range?.[0] ?? 1),
        text: String(r.text ?? r.description ?? r.name ?? '').replace(/<[^>]+>/g, '').trim(), weight: Number(r.weight ?? 1) || 1,
      })).filter((r: Row) => r.text);
      notes.push(`Read ${rows.length} rows from a roll table export`);
      return { table: { name: String(j.name || name).slice(0, 80), die: dieFor(rows), rows }, notes };
    } catch { notes.push('That looked like JSON but did not read; reading it as lines instead'); }
  }
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const rows: Row[] = [];
  const plain: string[] = [];
  let title = name;
  const die100 = /\b00\b/.test(raw) || /\bd100\b/i.test(raw);
  for (const l of lines) {
    const csv = /^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(.+)$/.exec(l) ?? /^(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*,\s*(.+)$/.exec(l);
    const m = csv ?? /^(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?\s*[.):|\t]?\s+(.+)$/.exec(l);
    if (m) {
      const a = toNum(m[1], die100);
      const b = m[2] ? toNum(m[2], die100) : a;
      rows.push({ min: Math.min(a, b), max: Math.max(a, b), text: m[3].trim().replace(/^"|"$/g, ''), weight: 1 });
    } else if (!rows.length && !plain.length && /^(d\d+|d66|\d?d\d+)\b|:$/i.test(l)) {
      title = l.replace(/:$/, '').replace(/^(d\d+|d66)\s*[-–:]?\s*/i, '').trim() || name;
    } else {
      plain.push(l.replace(/^[-*•]\s*/, ''));
    }
  }
  if (rows.length) {
    if (plain.length) notes.push(`${plain.length} line${plain.length === 1 ? '' : 's'} without a number ${plain.length === 1 ? 'was' : 'were'} left out`);
    const t: TableData = { name: title.slice(0, 80), die: dieFor(rows), rows };
    const g = gaps(t);
    if (g.length) notes.push(...g);
    return { table: t, notes };
  }
  const items = plain.slice(0, 500);
  const fit = STANDARD.find((d) => Number(d.slice(1)) === items.length);
  if (fit) return { table: { name: title.slice(0, 80), die: fit, rows: items.map((t, i) => ({ min: i + 1, max: i + 1, text: t, weight: 1 })) }, notes };
  if (items.length) notes.push(`${items.length} lines do not match a standard die, so each line has the same chance`);
  return { table: { name: title.slice(0, 80), die: 'weights', rows: items.map((t) => ({ min: 1, max: 1, text: t, weight: 1 })) }, notes };
}

/** Check and tidy rows from a request. Throws a message on bad input. */
export function cleanRows(v: unknown, die: Die): Row[] {
  if (!Array.isArray(v)) throw new Error('rows must be a list');
  if (v.length > 500) throw new Error('A table holds at most 500 rows');
  const [lo, hi] = range(die);
  return v.map((r: any, i: number) => {
    const text = String(r?.text ?? '').trim().slice(0, 1000);
    if (!text) throw new Error(`Row ${i + 1} has no text`);
    const weight = Math.max(0, Math.min(1000, Math.round(Number(r?.weight ?? 1)) || 0));
    if (die === 'weights') return { min: 1, max: 1, text, weight: r?.weight === undefined ? 1 : weight };
    const min = Math.round(Number(r?.min));
    const max = Math.round(Number(r?.max ?? r?.min));
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max || min < lo || max > hi) throw new Error(`Row ${i + 1} needs numbers from ${lo} to ${hi}`);
    return { min, max, text, weight: 1 };
  });
}

/** Names of the tables a table calls, for the Tree view and for loops. */
export function calls(rows: Row[]): string[] {
  const out = new Set<string>();
  for (const r of rows) for (const m of r.text.matchAll(CALL)) out.add(m[2].trim());
  return [...out];
}
