// The banned list: words and phrases the players' transcript never shows. A line that contains one (as a run of words,
// or a run that sounds the same: speech models misspell names) is GM-only, whichever mic heard it. Meant for the
// slip a player's mic picks up from across the table ("the duke is the vampire"), and for the GM's own secrets.
//
// Entries are 'on' (in force) or 'suggested' (waiting for the GM). When the GM revokes a line and asks to ban from it,
// the chat model (Minerva) is asked which words in that line are the secret; its answer, cut to words that really are
// in the line, comes back as suggestions. Without a model, the GM-only names in the line are suggested, else the line.
import type { Deps } from '../../app.ts';
import { chat, hasJob, withPriority } from '../../core/ai.ts';
import { all, one, run } from '../../core/db.ts';
import { HttpError, id as newId, now } from '../../core/util.ts';
import { containsTerm, gmOnlyTerms } from './hint.ts';
import { token } from './merge.ts';
import { phraseKey } from './soundalike.ts';

export const BANNED_SCHEMA = `
CREATE TABLE IF NOT EXISTS audio_banned (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'on',
  source_line TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audio_banned_world ON audio_banned (world_id, status);
`;

export interface BannedRow { id: string; world_id: string; text: string; status: 'on' | 'suggested'; source_line: string | null; note: string; created_by: string | null; created_at: string }
export const MAX_BANNED = 500;
export const MAX_BANNED_LEN = 200;

export const bannedView = (r: BannedRow) => ({ id: r.id, text: r.text, status: r.status, sourceLine: r.source_line, note: r.note, createdAt: r.created_at });

/** The words of an entry as tokens (what a line is checked against). */
export const termOf = (text: string) => text.split(/\s+/).map(token).filter(Boolean);

/** Banned entries in force, as token lists. */
export function bannedTerms(db: Deps['db'], worldId: string): string[][] {
  return all<BannedRow>(db, "SELECT text FROM audio_banned WHERE world_id = ? AND status = 'on'", worldId).map((r) => termOf(r.text)).filter((t) => t.length);
}

/**
 * Does the line say a banned entry? Word for word, or (for entries of six letters or more) a run of words that sounds
 * the same: "Vala Kar" for "Valakar". Fails closed: a near miss hides a line rather than shows a secret.
 */
export function saysBanned(text: string, terms: string[][]): boolean {
  if (!terms.length) return false;
  if (containsTerm(text, terms)) return true;
  const words = termOf(text);
  if (!words.length) return false;
  for (const term of terms) {
    if (term.join('').length < 6) continue;
    const want = phraseKey(term.join(' '));
    if (want.length < 3) continue;
    // Runs of one to (term length + 1) spoken words that sound like the entry.
    for (let i = 0; i < words.length; i++) {
      for (let j = i; j < Math.min(words.length, i + term.length + 1); j++) {
        const k = phraseKey(words.slice(i, j + 1).join(' '));
        if (k === want) return true;
        if (k.length > want.length + 1) break;
      }
    }
  }
  return false;
}

/** Add an entry (or turn a suggestion on). Returns the row; an entry already on the list is returned as it is. */
export function addBanned(db: Deps['db'], worldId: string, text: string, opts: { status?: 'on' | 'suggested'; sourceLine?: string | null; note?: string; by?: string | null } = {}): BannedRow {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, MAX_BANNED_LEN);
  const key = termOf(clean).join(' ');
  if (!key) throw new HttpError(400, 'Nothing to ban: give a word or phrase');
  const same = all<BannedRow>(db, 'SELECT * FROM audio_banned WHERE world_id = ?', worldId).find((r) => termOf(r.text).join(' ') === key);
  if (same) {
    if (same.status === 'suggested' && opts.status === 'on') { run(db, "UPDATE audio_banned SET status = 'on' WHERE id = ?", same.id); return { ...same, status: 'on' }; }
    return same;
  }
  const n = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM audio_banned WHERE world_id = ?', worldId)?.n ?? 0;
  if (n >= MAX_BANNED) throw new HttpError(409, `The banned list is full (${MAX_BANNED})`);
  const row: BannedRow = { id: newId('aban_'), world_id: worldId, text: clean, status: opts.status ?? 'on', source_line: opts.sourceLine ?? null, note: (opts.note ?? '').slice(0, 300), created_by: opts.by ?? null, created_at: now() };
  run(db, 'INSERT INTO audio_banned (id, world_id, text, status, source_line, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', row.id, row.world_id, row.text, row.status, row.source_line, row.note, row.created_by, row.created_at);
  return row;
}

/** Words of `phrase` that really are a run of words in `line` (so a model cannot ban what was never said). */
export function inLine(phrase: string, line: string): string | null {
  const t = termOf(phrase);
  if (!t.length) return null;
  const words = line.split(/\s+/).filter(Boolean);
  const toks = words.map(token);
  for (let i = 0; i + t.length <= toks.length; i++) {
    let k = 0;
    while (k < t.length && toks[i + k] === t[k]) k++;
    if (k === t.length) return words.slice(i, i + t.length).join(' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  }
  return null;
}

/** Without a model: the GM-only names the line says, else the whole line. */
export function fallbackSuggestions(db: Deps['db'], worldId: string, line: string): string[] {
  const out: string[] = [];
  for (const term of gmOnlyTerms(db, worldId)) {
    if (!containsTerm(line, [term])) continue;
    const hit = inLine(term.join(' '), line);
    if (hit) out.push(hit);
  }
  return out.length ? out : [line.trim().slice(0, MAX_BANNED_LEN)];
}

const SYSTEM = `You help a Game Master keep secrets out of the players' live transcript of a tabletop role-playing game.
The GM revoked a transcript line because it gave something away. Pick the shortest word or words in the line that are the secret itself: a hidden name, place, item, twist or plan. Leave out everyday words and the names of the player characters.
Answer only with JSON: {"phrases": ["..."], "why": "one short sentence"}. Each phrase must be copied exactly from the line. At most 3 phrases. If the whole line is the secret and no shorter part is, give the whole line.`;

/**
 * Minerva's suggestions for a revoked line, saved as 'suggested' entries for the GM to approve. Never throws: a model
 * that is missing, slow or wrong falls back to fallbackSuggestions.
 */
export async function suggestFromLine(d: Deps, worldId: string, lineId: string, text: string, by: string | null): Promise<BannedRow[]> {
  let phrases: string[] = [];
  let why = '';
  let from = 'Minerva';
  if (hasJob(d, 'chat')) {
    try {
      const r = await withPriority(0, () => chat(d, 'chat', { messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Line: ${text}` }], maxTokens: 200, temperature: 0, noThink: true }));
      const m = /\{[\s\S]*\}/.exec(r.content ?? '');
      const j = m ? JSON.parse(m[0]) : null;
      if (j && Array.isArray(j.phrases)) {
        phrases = j.phrases.filter((p: unknown) => typeof p === 'string').map((p: string) => inLine(p, text)).filter((p: string | null): p is string => !!p).slice(0, 3);
        why = typeof j.why === 'string' ? j.why.slice(0, 200) : '';
      }
    } catch { /* fall back */ }
  }
  if (!phrases.length) { phrases = fallbackSuggestions(d.db, worldId, text); from = 'Found in the line'; why = ''; }
  const out: BannedRow[] = [];
  for (const p of [...new Set(phrases)]) {
    try { out.push(addBanned(d.db, worldId, p, { status: 'suggested', sourceLine: lineId, note: why ? `${from}: ${why}` : from, by })); } catch { /* full or empty */ }
  }
  return out;
}
