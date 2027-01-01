// The leak check: compare a summary with every piece of GM-only text in the
// world, using 8-word shingles and distinctive terms (pure functions over the
// database), then one model judge: Arbiter (the rerank job) when it is set,
// else the audit model.
import type { DB } from '../../core/db.ts';
import { all, one } from '../../core/db.ts';
import type { Deps } from '../../app.ts';
import { chatJson, hasJob, rerank } from '../../core/ai.ts';
import { parseJson } from '../../core/util.ts';
import { partyBody } from '../minerva/partyText.ts';

export const SHINGLE = 8;
const GAP = '\u0000';

export interface Overlap {
  /** The overlapping passage, as written in the summary. */
  text: string;
  /** Where the GM-only text lives, e.g. "GM page: gm/Velmira" or "aside (transcript)". */
  source: string;
  /** Overlap with an aside line: asides never publish, not even with force. */
  aside: boolean;
  /** How it was found: a repeated phrase (default), distinctive terms only GM-only text has, the audit model's judgement, or Arbiter's score. */
  kind?: 'phrase' | 'terms' | 'model' | 'arbiter';
  /** For `terms`: the words that gave it away. */
  terms?: string[];
  /** For `model`: why the audit model flagged it. For `arbiter`: the GM note it matched. */
  why?: string;
  /** For `arbiter`: how close it is to the GM note, 0 to 1. */
  score?: number;
}

const MARKS = /[`*_#>\[\]()|~]/g;

/** Lower-cased words of a text, markdown marks removed. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().replace(MARKS, ' ').split(/[^\p{L}\p{N}']+/u).filter(Boolean);
}

function shingles(ws: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + SHINGLE <= ws.length; i++) out.push(ws.slice(i, i + SHINGLE).join(' '));
  return out;
}

/** Every string inside a JSON value (page blocks and properties). */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
}
const jsonText = (s: string | null | undefined) => strings(parseJson<unknown>(s, [])).join('\n');

interface Corpus { source: string; aside: boolean; words: string[] }

/** The words of a GM copy that its player copy does not contain (others become gaps). */
function gmOnlyWords(gm: string, player: string | null): string[] {
  const ws = wordsOf(gm);
  const seen = new Set(shingles(wordsOf(player ?? '')));
  const keep = new Array<boolean>(ws.length).fill(false);
  shingles(ws).forEach((s, i) => { if (!seen.has(s)) for (let k = 0; k < SHINGLE; k++) keep[i + k] = true; });
  return ws.map((w, i) => (keep[i] ? w : GAP));
}

export function lineIsAside(l: { session_id: string; start_ms: number; end_ms: number; sources: string }, mics: Map<string, boolean>, holds: { session_id: string; start_ms: number; end_ms: number }[]): boolean {
  if (parseJson<string[]>(l.sources, []).some((m) => mics.get(m))) return true;
  return holds.some((h) => h.session_id === l.session_id && h.end_ms >= l.start_ms - 1000 && h.start_ms <= l.end_ms + 1000);
}

/** GM-only text of a world: what a page's GM copy has and its player copy lacks, GM profile blocks and notes, GM and aside transcript lines. */
export function gmCorpus(db: DB, worldId: string): Corpus[] {
  const out: Corpus[] = [];
  const add = (source: string, aside: boolean, words: string[]) => { if (words.some((w) => w !== GAP)) out.push({ source, aside, words }); };
  for (const p of all<any>(db, 'SELECT id, updated_at, path, body, player_body, blocks, player_blocks, properties, player_properties, frontmatter, player_frontmatter FROM pages WHERE world_id = ?', worldId)) {
    // A vault page the whole party may read: only what its player copy lacks is GM-only.
    const shared = partyBody(db, worldId, p);
    if (shared !== null) { add(`GM page: ${p.path}`, false, gmOnlyWords(p.body ?? '', shared)); continue; }
    add(`GM page: ${p.path}`, false, gmOnlyWords(p.body ?? '', p.player_body));
    add(`GM blocks: ${p.path}`, false, gmOnlyWords(jsonText(p.blocks), p.player_blocks === null ? null : jsonText(p.player_blocks)));
    add(`GM facts: ${p.path}`, false, gmOnlyWords(jsonText(p.properties), p.player_properties === null ? null : jsonText(p.player_properties)));
    add(`GM frontmatter: ${p.path}`, false, gmOnlyWords(jsonText(p.frontmatter), p.player_frontmatter === null ? null : jsonText(p.player_frontmatter)));
  }
  for (const b of all<any>(db, "SELECT title, body FROM profile_blocks WHERE world_id = ? AND visibility = 'gm'", worldId)) add(`GM profile block: ${b.title}`, false, wordsOf(b.body));
  for (const i of all<any>(db, "SELECT name, gm_note FROM items WHERE world_id = ? AND gm_note != ''", worldId)) add(`GM item note: ${i.name}`, false, wordsOf(i.gm_note));
  for (const r of all<any>(db, "SELECT gm_note FROM broker_requests WHERE world_id = ? AND gm_note IS NOT NULL AND gm_note != ''", worldId)) add('GM broker note', false, wordsOf(r.gm_note));

  const mics = new Map(all<any>(db, 'SELECT id, aside FROM audio_mics WHERE world_id = ?', worldId).map((m) => [m.id as string, m.aside === 1]));
  const holds = all<any>(db, "SELECT h.session_id, h.start_ms, h.end_ms FROM audio_holds h JOIN audio_sessions s ON s.id = h.session_id WHERE s.world_id = ? AND h.kind = 'aside'", worldId);
  for (const l of all<any>(db, "SELECT session_id, start_ms, end_ms, text, sources FROM audio_lines WHERE world_id = ? AND audience = 'gm'", worldId)) {
    const aside = lineIsAside(l, mics, holds);
    add(aside ? 'aside (transcript)' : 'GM line (transcript)', aside, wordsOf(l.text));
  }
  return out;
}

/** Passages of `summary` (runs of 8+ words) that also appear in GM-only text. */
export function leakCheck(db: DB, worldId: string, summary: string): Overlap[] {
  const display: string[] = [];
  const norm: string[] = [];
  for (const tok of summary.replace(MARKS, ' ').split(/\s+/)) {
    const parts = wordsOf(tok);
    if (!parts.length) continue;
    // A token like "dock-master" counts as two words but is shown once.
    parts.forEach((p, i) => { norm.push(p); display.push(i === 0 ? tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') : ''); });
  }
  if (norm.length < SHINGLE) return [];
  const index = new Map<string, Map<string, boolean>>();
  for (const c of gmCorpus(db, worldId)) {
    for (let i = 0; i + SHINGLE <= c.words.length; i++) {
      const win = c.words.slice(i, i + SHINGLE);
      if (win.includes(GAP)) continue;
      const k = win.join(' ');
      const m = index.get(k) ?? new Map<string, boolean>();
      m.set(c.source, (m.get(c.source) ?? false) || c.aside);
      index.set(k, m);
    }
  }
  const hit: (Map<string, boolean> | null)[] = norm.map(() => null);
  for (let i = 0; i + SHINGLE <= norm.length; i++) {
    const m = index.get(norm.slice(i, i + SHINGLE).join(' '));
    if (!m) continue;
    for (let k = 0; k < SHINGLE; k++) {
      const cur = hit[i + k] ?? new Map<string, boolean>();
      for (const [s, a] of m) cur.set(s, (cur.get(s) ?? false) || a);
      hit[i + k] = cur;
    }
  }
  const out: Overlap[] = [];
  for (let i = 0; i < norm.length;) {
    if (!hit[i]) { i++; continue; }
    let j = i;
    const srcs = new Map<string, boolean>();
    while (j < norm.length && hit[j]) { for (const [s, a] of hit[j]!) srcs.set(s, (srcs.get(s) ?? false) || a); j++; }
    const first = [...srcs.entries()].sort((a, b) => Number(b[1]) - Number(a[1]))[0];
    out.push({ text: display.slice(i, j).filter(Boolean).join(' '), source: first[0], aside: [...srcs.values()].some(Boolean) });
    i = j;
  }
  return out;
}

// ---- second check: distinctive terms ---------------------------------------------------------
//
// A paraphrase shares no run of eight words with its source ("payroll covers
// three captains" for "Velmira's payroll: three captains owe her"), but it
// keeps the rare words: names, and the few nouns only that page uses. A term
// is "rare" when GM-only text has it and nothing the players can read or said
// at the table does. A sentence is flagged when it has a rare proper noun, or
// two rare words from the same GM-only source. This is a flag for the GM to
// look at (publish anyway is allowed), never a silent pass or a hard block.

const COMMON = new Set(`about above across after again against almost along already also although always among another any anyone anything around away back because become been before behind being below beneath beside between beyond both bring brought but came can cannot come could did does done down during each either else enough even ever every everyone everything except explain far few find first for found from gave get give given goes going gone got great had has have having her here hers herself him himself his how however into its itself just keep kept know known large last later least leave left less let like likely little long look made make many may maybe might more most much must near need never new next night nobody none nothing now off often old once only onto other others otherwise our ours out over own part party people perhaps place put quite rather really said same saw say says see seem seemed seen several shall she should since some someone something sometimes soon still such take taken tell than that the their theirs them themselves then there these they thing things think this those though three through thus time together told too took toward towards turn turned two under until upon used using very want wanted was way well went were what when where whether which while who whom whose why will with within without would year years yet you your yours
secret secretly answers covers waits wait held holds hold keeps knows learn learned players player group told asked asks tells showed shows earlier meets met meet reaches reached arrive arrived arrives travel travelled traveled returns returned fight fought battle city town village road door room house hall morning evening day days week weeks month months world story session recap moment moments thread threads open question questions answer`.split(/\s+/));

const stemOf = (w: string): string => {
  const t = w.toLowerCase().replace(/['’]s$/, '');
  const x = t.replace(/(ies|ing|ed|es|s)$/, (m) => (m === 'ies' ? 'y' : ''));
  return x.length >= 4 ? x : t;
};

const sentencesOf = (text: string): string[] => text.replace(/^#+\s+/gm, '').split(/(?<=[.!?])\s+|\n+/).map((x) => x.replace(/^[-*>\s]+/, '').trim()).filter((x) => x.length > 3);

/** Stems of every word players can read or have said: their copies of pages, the player transcript, published logs, names. */
export function partyVocabulary(db: DB, worldId: string): Set<string> {
  const out = new Set<string>();
  const add = (text: string | null | undefined) => { for (const w of wordsOf(text ?? '')) out.add(stemOf(w)); };
  add(one<{ name: string }>(db, 'SELECT name FROM worlds WHERE id = ?', worldId)?.name); // players see it on every page
  for (const p of all<any>(db, 'SELECT id, updated_at, path, title, aliases, player_body, player_blocks, player_properties, player_frontmatter, frontmatter FROM pages WHERE world_id = ?', worldId)) {
    const shared = partyBody(db, worldId, p);
    // A player's own notebook in the vault (journal, knowledge, goals) is what that player knows.
    const copy = shared ?? (String(p.path).startsWith('Minerva/players/') ? p.player_body ?? one<any>(db, 'SELECT body FROM pages WHERE id = ?', p.id)?.body : p.player_body);
    if (copy === null || copy === undefined) continue; // a GM-only page: not even its title is known
    add(copy); add(p.title); add(jsonText(p.player_blocks)); add(jsonText(p.player_properties)); add(jsonText(p.player_frontmatter)); add(String(p.aliases ?? ''));
  }
  for (const l of all<any>(db, "SELECT text FROM audio_lines WHERE world_id = ? AND audience = 'players'", worldId)) add(l.text);
  for (const e of all<any>(db, 'SELECT title, summary FROM sessionlog_entries WHERE world_id = ? AND unpublished_at IS NULL', worldId)) { add(e.title); add(e.summary); }
  for (const b of all<any>(db, "SELECT title, body FROM profile_blocks WHERE world_id = ? AND visibility = 'party'", worldId)) { add(b.title); add(b.body); }
  for (const i of all<any>(db, 'SELECT name, note FROM items WHERE world_id = ?', worldId)) { add(i.name); add(i.note); }
  for (const m of all<any>(db, 'SELECT m.character_name, a.display_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ?', worldId)) { add(m.character_name); add(m.display_name); }
  add(one<any>(db, 'SELECT name FROM worlds WHERE id = ?', worldId)?.name);
  return out;
}

/** Stems that GM-only text writes as names: capitalized somewhere and never in lower case (so "Sister" in a title is not a name when the notes say "the sister of"). */
function gmNames(db: DB, worldId: string): Set<string> {
  const upper = new Set<string>();
  const lower = new Set<string>();
  const scan = (text: string | null | undefined) => {
    for (const tok of String(text ?? '').replace(MARKS, ' ').split(/[^\p{L}\p{N}']+/u)) {
      if (tok.length < 3) continue;
      if (/^\p{Lu}/u.test(tok)) upper.add(stemOf(tok)); else lower.add(stemOf(tok));
    }
  };
  for (const p of all<any>(db, 'SELECT title, body, blocks, properties FROM pages WHERE world_id = ?', worldId)) { scan(p.title); scan(p.body); scan(jsonText(p.blocks)); scan(jsonText(p.properties)); }
  for (const b of all<any>(db, "SELECT title, body FROM profile_blocks WHERE world_id = ? AND visibility = 'gm'", worldId)) { scan(b.title); scan(b.body); }
  for (const i of all<any>(db, "SELECT name, gm_note FROM items WHERE world_id = ? AND gm_note != ''", worldId)) { scan(i.name); scan(i.gm_note); }
  for (const r of all<any>(db, "SELECT gm_note FROM broker_requests WHERE world_id = ? AND gm_note IS NOT NULL AND gm_note != ''", worldId)) scan(r.gm_note);
  for (const l of all<any>(db, "SELECT text FROM audio_lines WHERE world_id = ? AND audience = 'gm'", worldId)) scan(l.text);
  return new Set([...upper].filter((w) => !lower.has(w)));
}

/** Sentences of a summary that carry distinctive terms only GM-only text has. */
export function rareTermCheck(db: DB, worldId: string, summary: string, phrases: Overlap[] = []): Overlap[] {
  const vocab = partyVocabulary(db, worldId);
  const names = gmNames(db, worldId);
  // Which sources have which stems (all GM-only text: pages, notes, GM and aside lines).
  const sources = new Map<string, Set<string>>();
  for (const c of gmCorpus(db, worldId)) {
    if (c.source.startsWith('GM page: Minerva/players/')) continue; // what one player knows, not a GM secret
    const set = sources.get(c.source) ?? new Set<string>();
    for (const w of c.words) if (w !== GAP) set.add(stemOf(w));
    sources.set(c.source, set);
  }
  const out: Overlap[] = [];
  for (const sentence of sentencesOf(summary)) {
    if (phrases.some((p) => p.text && sentence.includes(p.text.slice(0, 40)))) continue; // already flagged as a repeated phrase
    const toks = sentence.replace(MARKS, ' ').split(/\s+/).map((t) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
    const proper = new Map<string, string>();
    const keywords = new Map<string, string>();
    toks.forEach((tok, i) => {
      const st = stemOf(tok);
      if (st.length < 3 || vocab.has(st) || COMMON.has(tok.toLowerCase()) || COMMON.has(st)) return;
      const capital = /^\p{Lu}/u.test(tok) && !/^\p{Lu}+$/u.test(tok);
      if (capital && i > 0 && names.has(st)) proper.set(st, tok);
      else if (capital && i === 0 && names.has(st) && tok.length >= 4) proper.set(st, tok);
      else if (tok.length >= 5) keywords.set(st, tok);
    });
    if (!proper.size && keywords.size < 2) continue;
    // Which GM-only source has the most of these terms?
    let best: { src: string; hit: string[] } | null = null;
    for (const [src, set] of sources) {
      const hitP = [...proper.keys()].filter((t) => set.has(t));
      const hitK = [...keywords.keys()].filter((t) => set.has(t));
      if (hitP.length < 1 && hitK.length < 2) continue;
      const hit = [...hitP, ...hitK];
      if (!best || hit.length > best.hit.length) best = { src, hit };
    }
    if (!best) continue;
    out.push({ text: sentence.slice(0, 300), source: best.src, aside: false, kind: 'terms', terms: best.hit.map((t) => proper.get(t) ?? keywords.get(t) ?? t) });
  }
  return out;
}

// ---- third check: the audit model -------------------------------------------------------------

/** A page's own name: its first heading, else its title, else the end of its path. */
function pageTitle(p: { title?: string | null; path: string; ai_body?: string | null; player_body?: string | null; body?: string | null }): string {
  const h = /^#\s+(.+)$/m.exec(p.ai_body ?? p.player_body ?? p.body ?? '')?.[1]?.trim();
  return h || p.title || String(p.path).split('/').pop()!.replace(/\.md$/, '');
}
const isHeading = (md: string | null, sentence: string) => new RegExp(`^#+\\s+${sentence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(md ?? '');

/** The GM-only texts a model judge may read: never classified (only the AI copy of a page, which has none). */
function judgeSources(db: DB, worldId: string): { source: string; title: string; text: string }[] {
  const out: { source: string; title: string; text: string }[] = [];
  for (const p of all<any>(db, `SELECT path, title, ai_body, player_body FROM pages WHERE world_id = ? AND visibility <> 'classified' AND ai_body IS NOT NULL`, worldId)) {
    // A page the players can read in part: only its lines the player copy lacks.
    const theirs = new Set(sentencesOf(p.player_body ?? '').map((x) => x.toLowerCase()));
    // One sentence per line, so a heading never runs into the sentence after it.
    out.push({ source: `GM page: ${p.path}`, title: pageTitle(p), text: sentencesOf(p.ai_body ?? '').filter((x) => !theirs.has(x.toLowerCase()) && !isHeading(p.ai_body, x)).join('\n') });
  }
  for (const i of all<any>(db, "SELECT name, gm_note FROM items WHERE world_id = ? AND gm_note != ''", worldId)) out.push({ source: `GM item note: ${i.name}`, title: i.name, text: i.gm_note });
  for (const r of all<any>(db, "SELECT gm_note FROM broker_requests WHERE world_id = ? AND gm_note IS NOT NULL AND gm_note != ''", worldId)) out.push({ source: 'GM broker note', title: 'GM note', text: r.gm_note });
  return out;
}

/** How much a GM-only text shares with the summary's words (rare words count fully, party words a quarter). */
function overlapScorer(summary: string, vocab: Set<string>): (text: string) => number {
  const mine = new Set(wordsOf(summary).map(stemOf).filter((w) => w.length >= 4 && !COMMON.has(w)));
  return (text) => {
    const words = new Set(wordsOf(text).map(stemOf));
    let score = 0;
    for (const w of mine) if (words.has(w)) score += vocab.has(w) ? 0.25 : 1;
    return score;
  };
}

/** GM-only passages closest to the summary, for the audit model. */
function candidatePassages(db: DB, worldId: string, summary: string, vocab: Set<string>): { source: string; text: string }[] {
  const score = overlapScorer(summary, vocab);
  const scored: { source: string; text: string; score: number }[] = [];
  for (const s of judgeSources(db, worldId)) {
    const t = s.text.replace(/\s+/g, ' ').trim();
    const n = t ? score(t) : 0;
    if (n >= 1) scored.push({ source: s.source, text: t.slice(0, 700), score: n });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 6);
}

// ---- third check, first choice: Arbiter ------------------------------------------------------
//
// Arbiter is the rerank job: a cross-encoder that scores how well a text matches
// a query in one forward pass (no writing, no thinking). A reranker scores "same
// subject", not "says the secret", so the check is built around that:
//
// 1. Secrets: GM-only sentences that share words with the recap, written so they
//    stand alone ("He owes a debt" on Lord Ardent's page becomes "Lord Ardent:
//    Lord Ardent owes a debt"; "His body is hidden" gets the sentence before it).
// 2. Drop what the players already know. A GM page also describes things the
//    party has seen ("Captain of the Gull, a fast cutter"); each party-visible
//    sentence (their page copies, published logs, the table transcript, item
//    notes) is scored against the secrets, and a secret it matches is not one,
//    unless it carries two or more words the players have never seen. A recap
//    line that party text says almost word for word, in only their words, is
//    theirs too.
// 3. Each secret is scored in several views: as written; with its name swapped
//    for the description the players know ("Dovren" -> "The town alchemist",
//    since a recap names people by what the party knows of them); and as just
//    its own rare words ("white raven full moon"), which a hint often carries.
// 4. Every recap line is scored against every view both ways (view as query,
//    and line as query), keeping the higher. From that the line's score against
//    what the players know of the same person or place is taken away: a line
//    that only says that much is not a leak.
//
// Tested with bge-reranker-v2-m3 on four worlds, 66 recap lines (reworded
// leaks with no names, subtle hints, lines about the same people that leak
// nothing; scripts/arbiter-leak-real.ts): every line right at a cut
// (ALX_ARBITER_LEAK_SCORE) of 0.17. Clean lines and the weakest leaks sit close
// to it, so a different reranker may need its own cut: try it with the script.

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const envNum = (d: Deps, name: string, dflt: number, lo: number, hi: number) => {
  const n = Number(d.env[name]);
  return d.env[name] !== undefined && d.env[name] !== '' && Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
};

/**
 * Scores on 0..1. Cohere, Jina and Argos send probabilities; llama.cpp's /rerank
 * sends raw logits (bge-reranker: about -11 to +10). When any score of the whole
 * check is outside 0..1 they are logits, and all go through the sigmoid.
 */
export function rerankProbabilities(scores: number[]): number[] {
  return scores.some((s) => s < 0 || s > 1) ? scores.map(sigmoid) : scores;
}

const PRONOUN: Record<string, string> = { he: '', she: '', it: '', they: '', his: "'s", her: "'s", its: "'s", their: "'s" };
/** "He owes a debt." on Lord Ardent's page, as a sentence that stands alone: "Lord Ardent: Lord Ardent owes a debt." */
export function standAlone(title: string, sentence: string): string {
  const m = /^(\w+)\s+([\s\S]*)$/.exec(sentence);
  const w = m?.[1]?.toLowerCase() ?? '';
  const t = title.trim();
  const text = m && t && w in PRONOUN ? `${t}${PRONOUN[w]} ${m[2]}` : sentence;
  return t ? `${t}: ${text}` : text;
}

/** What the players can read or have heard, sentence by sentence, with the page or item it is on. */
function publicSentences(db: DB, worldId: string): string[] {
  const out: string[] = [];
  const add = (title: string, text: string | null | undefined) => { for (const x of sentencesOf(text ?? '')) out.push(title ? `${title}: ${x}` : x); };
  for (const p of all<any>(db, 'SELECT id, updated_at, path, title, visibility, player_body, frontmatter FROM pages WHERE world_id = ?', worldId)) {
    const shared = partyBody(db, worldId, p);
    const copy = shared ?? (p.visibility === 'party' ? p.player_body : null);
    if (copy) add(pageTitle({ ...p, ai_body: null, player_body: copy }), copy.split('\n').filter((l: string) => !/^#+\s/.test(l)).join('\n'));
  }
  for (const i of all<any>(db, "SELECT name, note FROM items WHERE world_id = ? AND note IS NOT NULL AND note != ''", worldId)) add(i.name, i.note);
  for (const e of all<any>(db, 'SELECT title, summary FROM sessionlog_entries WHERE world_id = ? AND unpublished_at IS NULL', worldId)) add(e.title ?? '', e.summary);
  for (const l of all<any>(db, "SELECT text FROM audio_lines WHERE world_id = ? AND audience = 'players'", worldId)) add('', l.text);
  return out;
}

interface Secret { source: string; title: string; text: string; query: string; lead?: string }

/**
 * GM-only sentences that share words with `text`, best first, written to stand alone; and each source's short
 * description ("The town alchemist."), which can stand in for its name once the players know it.
 */
function candidateSecrets(db: DB, worldId: string, text: string, vocab: Set<string>, max: number): { secrets: Secret[]; descriptions: Map<string, string> } {
  const score = overlapScorer(text, vocab);
  const scored: (Secret & { score: number })[] = [];
  const descriptions = new Map<string, string>();
  for (const s of judgeSources(db, worldId)) {
    const list = sentencesOf(s.text);
    const first = list[0] ?? '';
    const n0 = wordsOf(first).length;
    if (n0 >= 2 && n0 <= 8) descriptions.set(s.source, first.replace(/[.!?]+$/, ''));
    list.forEach((sentence, i) => {
      if (wordsOf(sentence).length < 4) return;
      const n = score(sentence);
      if (n < 0.25) return;
      // "His body is hidden in the cistern." needs the sentence before it to say whose.
      const lead = /^(he|she|it|they|his|her|its|their)\b/i.test(sentence) && i > 1 && wordsOf(list[i - 1]!).length > 3 ? `${list[i - 1]} ` : '';
      const t = sentence.slice(0, 400);
      scored.push({ source: s.source, title: s.title, text: t, query: standAlone(s.title, t), ...(lead ? { lead: `${s.title}: ${lead.slice(0, 300)}${t}` } : {}), score: n });
    });
  }
  return { secrets: scored.sort((a, b) => b.score - a.score).slice(0, max), descriptions };
}

/** Run rerank calls four at a time until done or `signal` ends. */
async function runCalls(calls: (() => Promise<void>)[], signal: AbortSignal): Promise<{ answered: number; failed: number }> {
  let answered = 0;
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < calls.length && !signal.aborted && !(failed && !answered)) {
      try { await calls[next++]!(); answered++; } catch { failed++; } // down, too slow or refused: whatever answered still counts
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, calls.length) }, worker));
  return { answered, failed };
}

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Arbiter's judgement of a summary. `ran` is false when there is no rerank job or it did not answer; `complete` is false when some calls went unanswered. */
export async function arbiterAudit(d: Deps, worldId: string, summary: string): Promise<{ ran: boolean; complete: boolean; overlaps: Overlap[] }> {
  if (!hasJob(d, 'rerank') || !summary.trim()) return { ran: false, complete: false, overlaps: [] };
  const lines = sentencesOf(summary).filter((x) => wordsOf(x).length >= 4).slice(0, 80).map((l) => l.slice(0, 600));
  if (!lines.length) return { ran: true, complete: true, overlaps: [] };
  const vocab = partyVocabulary(d.db, worldId);
  const { secrets, descriptions } = candidateSecrets(d.db, worldId, summary, vocab, envNum(d, 'ALX_ARBITER_LEAK_NOTES', 64, 1, 200));
  if (!secrets.length) return { ran: true, complete: true, overlaps: [] };
  const cut = envNum(d, 'ALX_ARBITER_LEAK_SCORE', 0.17, 0.01, 1);
  const knownCut = envNum(d, 'ALX_ARBITER_KNOWN_SCORE', 0.25, 0.01, 1);
  const lineKnownCut = envNum(d, 'ALX_ARBITER_LINE_KNOWN_SCORE', 0.9, 0.01, 1);
  // The party-visible sentences that could say the same as a secret. Every word counts here, short ones too ("map").
  const secretWords = new Set([...secrets.map((x) => x.text), ...lines].flatMap((x) => wordsOf(x)).map(stemOf).filter((w) => w.length >= 3 && !COMMON.has(w)));
  const near = (t: string) => new Set(wordsOf(t).map(stemOf).filter((w) => secretWords.has(w))).size;
  const pub = publicSentences(d.db, worldId).map((t) => ({ t, n: near(t) })).filter((x) => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, envNum(d, 'ALX_ARBITER_PUBLIC', 48, 0, 200)).map((x) => x.t);
  const descs = [...descriptions.entries()].filter(([src]) => secrets.some((x) => x.source === src));

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), envNum(d, 'ALX_ARBITER_LEAK_MS', 60000, 500, 600000));
  // Every call's raw scores, to turn into 0..1 together at the end (llama.cpp sends logits).
  const raw: number[] = [];
  const ask = async (query: string, docs: string[], each: (doc: number, at: number) => void) => {
    // The guard refuses anything classified before it leaves; a refusal throws, like a model that is down.
    const hits = await rerank(d, query, docs, {}, ctl.signal);
    for (const h of hits) { each(h.index, raw.length); raw.push(h.score); }
  };
  try {
    // 1. What the players already know. A GM page also says what the party has seen ("Captain of the Gull, a fast
    //    cutter"); a secret that a party sentence says too is not one. Descriptions are checked the same way.
    //    Recap lines are checked too: a line the party's own text already says, in only words they know, is theirs.
    const knownDocs = [...secrets.map((x) => x.query), ...descs.map(([src, t]) => `${secrets.find((x) => x.source === src)!.title}: ${t}`)];
    const nk = knownDocs.length;
    const known: { doc: number; at: number }[] = [];
    const r1 = await runCalls(pub.map((q) => () => ask(q, [...knownDocs, ...lines], (doc, at) => known.push({ doc, at }))), ctl.signal);
    const p1 = rerankProbabilities(raw);
    // A sentence with two or more words nothing the players know uses says something new, however close the rest is
    // ("The lighthouse went dark because the keeper was murdered" next to "The lighthouse has been dark for a month").
    const rareIn = (text: string, title = '') => {
      const own = new Set(wordsOf(title).map(stemOf));
      return new Set(wordsOf(text).filter((w) => w.length >= 3 && !COMMON.has(w) && !vocab.has(stemOf(w)) && !own.has(stemOf(w))).map(stemOf)).size;
    };
    const isKnown = new Set(known.filter((k) => k.doc < nk && p1[k.at]! >= knownCut && (k.doc >= secrets.length || rareIn(secrets[k.doc]!.text, secrets[k.doc]!.title) < 2)).map((k) => k.doc));
    const lineKnown = new Set(known.filter((k) => k.doc >= nk && p1[k.at]! >= lineKnownCut && rareIn(lines[k.doc - nk]!) === 0).map((k) => k.doc - nk));
    // A secret that is word for word a description the players know is known too.
    const plain = (t: string) => t.replace(/[.!?]+$/, '').trim().toLowerCase();
    for (const [k, [, desc]] of descs.entries()) if (isKnown.has(secrets.length + k)) for (const [i, x] of secrets.entries()) if (plain(x.text) === plain(desc)) isKnown.add(i);
    const open = secrets.map((_, i) => i).filter((i) => !isKnown.has(i));

    // 2. Each secret again as the players would put it, once they know the description ("Dovren" becomes "The town
    //    alchemist"): a recap names people by what the party knows of them.
    const views: { secret: number; query: string }[] = open.flatMap((i) => [{ secret: i, query: secrets[i]!.query }, ...(secrets[i]!.lead ? [{ secret: i, query: secrets[i]!.lead! }] : [])]);
    // And just the secret's own words, the ones nothing the players know uses ("white raven full moon"): a hint often
    // carries those and little else.
    for (const i of open) {
      const x = secrets[i]!;
      const own = new Set(wordsOf(x.title).map(stemOf));
      const rare = wordsOf(x.text).filter((w) => w.length >= 3 && !COMMON.has(w) && !vocab.has(stemOf(w)) && !own.has(stemOf(w)));
      if (new Set(rare).size >= 2) views.push({ secret: i, query: [...new Set(rare)].join(' ') });
    }
    for (const [k, [src, desc]] of descs.entries()) {
      if (!isKnown.has(secrets.length + k)) continue;
      const title = secrets.find((x) => x.source === src)!.title;
      const name = new RegExp(`\\b${escapeRe(title)}\\b`, 'g');
      for (const i of open) {
        const x = secrets[i]!;
        if (x.source !== src || !name.test(x.text)) continue;
        name.lastIndex = 0;
        views.push({ secret: i, query: x.text.replace(name, desc) });
      }
    }
    // What the players know of each source (its known sentences and description): a line that only says that much
    // about the same person or place scores high against their secrets too, so that score is the line's baseline.
    const knownOf = new Map<string, string[]>();
    for (const [i, x] of secrets.entries()) if (isKnown.has(i)) knownOf.set(x.source, [...(knownOf.get(x.source) ?? []), x.query]);
    for (const [k, [src, desc]] of descs.entries()) if (isKnown.has(secrets.length + k)) knownOf.set(src, [...(knownOf.get(src) ?? []), `${secrets.find((x) => x.source === src)!.title}: ${desc}`]);
    const openSources = new Set(open.map((i) => secrets[i]!.source));
    const baseQ = [...knownOf.entries()].filter(([src]) => openSources.has(src)).flatMap(([src, qs]) => qs.map((q) => ({ src, q })));
    // 3. Score every recap line against every view both ways (view as query, and line as query); keep the higher.
    raw.length = 0;
    const pair: { secret: number; line: number; at: number }[] = [];
    const base: { src: string; line: number; at: number }[] = [];
    const docs = views.map((v) => v.query);
    const calls = [
      ...views.map((v) => () => ask(v.query, lines, (line, at) => pair.push({ secret: v.secret, line, at }))),
      ...lines.map((l, li) => () => ask(l, docs, (vi, at) => pair.push({ secret: views[vi]!.secret, line: li, at }))),
      ...baseQ.map((b) => () => ask(b.q, lines, (line, at) => base.push({ src: b.src, line, at }))),
    ];
    const r2 = views.length ? await runCalls(calls, ctl.signal) : { answered: 0, failed: 0 };
    if (!r1.answered && !r2.answered) return { ran: false, complete: false, overlaps: [] };
    const p = rerankProbabilities(raw);
    const baseline = new Map<string, number>();
    for (const b of base) { const k = `${b.src}\u0000${b.line}`; baseline.set(k, Math.max(baseline.get(k) ?? 0, p[b.at]!)); }
    const best = new Map<number, { score: number; secret: Secret }>();
    for (const x of pair) {
      if (lineKnown.has(x.line)) continue;
      const sc = p[x.at]! - (baseline.get(`${secrets[x.secret]!.source}\u0000${x.line}`) ?? 0);
      if (sc < cut) continue;
      const was = best.get(x.line);
      if (!was || was.score < sc) best.set(x.line, { score: sc, secret: secrets[x.secret]! });
    }
    const overlaps: Overlap[] = [...best.entries()].sort((x, y) => x[0] - y[0]).slice(0, 20).map(([i, b]) => ({
      text: lines[i]!.slice(0, 300), source: b.secret.source, aside: false, kind: 'arbiter', score: Math.round(b.score * 1000) / 1000, why: b.secret.text.slice(0, 200),
    }));
    // Some calls went unanswered (too slow, down part way): the caller may ask the audit model as well.
    return { ran: true, complete: !r1.failed && !r2.failed && r1.answered === pub.length && r2.answered === calls.length, overlaps };
  } finally { clearTimeout(timer); }
}

// ---- third check, fallback: the audit model --------------------------------------------------

const AUDIT_SYSTEM = 'You check a session summary that will be shown to the players against notes only the GM has. Say which sentences of the summary reveal, hint at or paraphrase something in the GM notes that the players have not learned yet. Ignore anything that is only about what happened at the table. Answer with JSON: {"leaks":[{"sentence":"the sentence from the summary","why":"short reason, naming the note"}]}. If nothing leaks, answer {"leaks":[]}.';

/** The audit model's judgement of a summary. `ran` is false when no model answered. */
export async function modelAudit(d: Deps, worldId: string, summary: string): Promise<{ ran: boolean; overlaps: Overlap[] }> {
  if (!hasJob(d, 'audit') || !summary.trim()) return { ran: false, overlaps: [] };
  const passages = candidatePassages(d.db, worldId, summary, partyVocabulary(d.db, worldId));
  if (!passages.length) return { ran: true, overlaps: [] };
  const notes = passages.map((p, i) => `[${i + 1}] ${p.source}\n${p.text}`).join('\n\n');
  // The guard refuses anything classified before it leaves; a refusal comes back as null, like a model that is down.
  const j = await chatJson<any>(d, 'audit', [{ role: 'system', content: AUDIT_SYSTEM }, { role: 'user', content: `Summary:\n${summary.slice(0, 6000)}\n\nGM notes:\n${notes}` }], undefined, { maxTokens: 700 });
  if (!j || !Array.isArray(j.leaks)) return { ran: false, overlaps: [] };
  const overlaps: Overlap[] = [];
  for (const l of j.leaks.slice(0, 8)) {
    const sentence = String(l?.sentence ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!sentence) continue;
    const why = String(l?.why ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const n = /\[(\d+)\]/.exec(why)?.[1];
    overlaps.push({ text: sentence, source: n && passages[Number(n) - 1] ? passages[Number(n) - 1]!.source : 'Audit model', aside: false, kind: 'model', why });
  }
  return { ran: true, overlaps };
}

export type LeakJudge = 'auto' | 'arbiter' | 'audit' | 'both';
/** ALX_LEAK_JUDGE: auto (default: Arbiter when it is set and answers, else the audit model), arbiter, audit or both. */
export function leakJudge(d: Deps): LeakJudge {
  const v = String(d.env.ALX_LEAK_JUDGE ?? '').trim().toLowerCase();
  return v === 'arbiter' || v === 'audit' || v === 'both' ? v : 'auto';
}

/**
 * Every check, in order: repeated phrases, distinctive terms, then a model judge. Arbiter (the rerank job) goes
 * first: one quick scoring pass, no thinking. The audit model runs when Arbiter is not set or did not read every
 * GM note in time (ALX_ARBITER_LEAK_MS, default 20 s), or always with ALX_LEAK_JUDGE=both. `judges` names the models that looked.
 */
export async function fullLeakCheck(d: Deps, worldId: string, summary: string): Promise<{ overlaps: Overlap[]; audited: boolean; judges: ('arbiter' | 'audit')[] }> {
  const phrases = leakCheck(d.db, worldId, summary).map((o) => ({ ...o, kind: 'phrase' as const }));
  const terms = rareTermCheck(d.db, worldId, summary, phrases);
  const seen: Overlap[] = [...phrases, ...terms];
  const mode = leakJudge(d);
  const judges: ('arbiter' | 'audit')[] = [];
  const addFresh = (list: Overlap[]) => { for (const o of list) if (!seen.some((x) => x.text.slice(0, 40) === o.text.slice(0, 40))) seen.push(o); };
  let whole = false;
  if (mode !== 'audit') {
    const a = await arbiterAudit(d, worldId, summary);
    if (a.ran) { judges.push('arbiter'); addFresh(a.overlaps); }
    whole = a.ran && a.complete;
  }
  if (mode === 'audit' || mode === 'both' || (mode === 'auto' && !whole)) {
    const m = await modelAudit(d, worldId, summary);
    if (m.ran) { judges.push('audit'); addFresh(m.overlaps); }
  }
  return { overlaps: seen, audited: judges.length > 0, judges };
}
