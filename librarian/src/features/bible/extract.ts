// Story bible extraction: facts (subject, kind, one sentence) read out of each
// page copy by the chat model, stored per page per scope in bible_facts.
//
// Each scope is extracted from the same copy text the semantic index uses
// (search/copies.ts): 'gm' from the AI copy (never classified), 'broker',
// 'party' and 'lifted' from the player-side copies, so a fact never holds text
// its scope's readers may not have. Incremental: a page is read again only
// when its copy changed (state row per page and scope). Without a chat model,
// or when it fails, nothing happens and the job tries again later.
import type { Deps } from '../../app.ts';
import { chatJson, embed, hasJob, jobBudget, jobConfig } from '../../core/ai.ts';
import { one, run, tx } from '../../core/db.ts';
import { type Pending, isCurrent, pendingCopies } from '../search/copies.ts';
import { noteDone } from '../search/pace.ts';
import type { VecScope } from '../search/scopes.ts';
import { normalize, toBlob } from '../search/vectorstore.ts';
import { embedBatch, parallelFor, pool } from '../search/batching.ts';

export const KINDS = ['person', 'place', 'faction', 'item', 'event', 'lore'] as const;
export type FactKind = (typeof KINDS)[number];

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS bible_facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('gm', 'party', 'broker', 'lifted')),
  subject TEXT NOT NULL,
  subject_norm TEXT NOT NULL,
  kind TEXT NOT NULL,
  fact TEXT NOT NULL,
  idx INTEGER NOT NULL,
  vec BLOB
);
CREATE INDEX IF NOT EXISTS bible_facts_world ON bible_facts (world_id, scope);
CREATE INDEX IF NOT EXISTS bible_facts_page ON bible_facts (page_id, scope);
CREATE INDEX IF NOT EXISTS bible_facts_wsp ON bible_facts (world_id, scope, page_id);
CREATE TABLE IF NOT EXISTS bible_state (
  page_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('gm', 'party', 'broker', 'lifted')),
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  sig INTEGER NOT NULL,
  model TEXT NOT NULL,
  hash TEXT,
  facts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, scope)
);
`;

// bible2: facts in the caveman voice (github.com/JuliusBrussee/caveman: few words, meaning kept), a JSON schema, and
// small pieces for a small model. A new version reads every page again, in the background.
export const PROMPT_VERSION = 'bible2';
const MAX_TEXT = 6000;
const MAX_FACTS = 30;
/** A small model (0.5 to 2B) reads a page in pieces this long, and gives at most this many facts a piece. */
const SMALL_PIECE = 1800;
const SMALL_FACTS = 10;
/** Scopes are taken in turn, a few pages each (the party's copy, then the GM's, in each turn), so none waits for the others to finish. */
const ORDER: VecScope[] = ['party', 'gm', 'lifted', 'broker'];
const PER_TURN = 3;
/**
 * Short pages are read several to a call (most of a world is short: half of BloodEarth's 875 pages are under 640
 * characters, and each call costs the same instructions and the same wait whatever the page). A pack holds pages of
 * ONE scope only, so a fact the model files under the wrong page is still text that scope's readers have. Lifted
 * pages (each opened by some players only) are never packed. ALX_BIBLE_PACK sets the most pages a call (1 = off).
 */
const PACK_CHARS = 6000;
const PACK_SCOPES: VecScope[] = ['party', 'gm', 'broker'];
export const packMax = (d: Deps): number => { const n = Math.floor(Number(d.env.ALX_BIBLE_PACK ?? 8)); return Number.isFinite(n) ? Math.max(1, Math.min(16, n)) : 8; };
/** A page of at least this many characters that got no fact in a pack is read again on its own. */
const PACK_RECHECK = 400;

// The instructions stay in plain English (making the prompt itself terse makes answers worse); only the facts it writes
// are short. Short facts are fewer tokens for a small model to write, and fewer for Minerva to read later.
const systemFor = (max: number) => `You build the "story bible" of a tabletop role-playing campaign. Read the page and list the lasting facts it states about people, places, factions, items, events and lore.
Answer with JSON only: {"facts":[{"subject":"name","kind":"person|place|faction|item|event|lore","fact":"short fact"}]}
Rules:
- Use only what the page says. Never guess.
- subject: a name from the page, exactly as written.
- fact: caveman style. Few words, no "the" or "a", present tense, under 15 words. Keep names, numbers and every "not", "never", "no" and "only".
- One idea per fact. At most ${max} facts.
Example: {"facts":[{"subject":"Old Brannoc","kind":"person","fact":"Blacksmith. Lost left hand to troll."},{"subject":"Iron Vale","kind":"place","fact":"Mining valley. Not safe after dark."}]}
No facts on the page: {"facts":[]}.`;
const systemForPack = (n: number) => `You build the "story bible" of a tabletop role-playing campaign. You get ${n} pages, each headed "### Page <number>: <title>". For each page, list the lasting facts it states about people, places, factions, items, events and lore.
Answer with JSON only: {"facts":[{"page":1,"subject":"name","kind":"person|place|faction|item|event|lore","fact":"short fact"}]}
Rules:
- page: the number of the page the fact comes from. Never mix pages.
- Use only what that page says. Never guess.
- subject: a name from the page, exactly as written.
- fact: caveman style. Few words, no "the" or "a", present tense, under 15 words. Keep names, numbers and every "not", "never", "no" and "only".
- One idea per fact. At most ${MAX_FACTS} facts a page.
Example: {"facts":[{"page":1,"subject":"Old Brannoc","kind":"person","fact":"Blacksmith. Lost left hand to troll."},{"page":2,"subject":"Iron Vale","kind":"place","fact":"Mining valley. Not safe after dark."}]}
A page with no facts gets none.`;
const PACK_SCHEMA = {
  name: 'story_bible_pack',
  schema: {
    type: 'object', additionalProperties: false, required: ['facts'],
    properties: {
      facts: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['page', 'subject', 'kind', 'fact'],
          properties: { page: { type: 'integer' }, subject: { type: 'string' }, kind: { type: 'string', enum: [...KINDS] }, fact: { type: 'string' } },
        },
      },
    },
  },
};
const FACTS_SCHEMA = {
  name: 'story_bible_facts',
  schema: {
    type: 'object', additionalProperties: false, required: ['facts'],
    properties: {
      facts: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['subject', 'kind', 'fact'],
          properties: { subject: { type: 'string' }, kind: { type: 'string', enum: [...KINDS] }, fact: { type: 'string' } },
        },
      },
    },
  },
};

/** Is the story bible's model a small one (0.5 to 2B)? The job option `smallModel` says so, else the name does ("qwen3-0.6b", "lfm-3-1.7b"). */
export function isSmallModel(model: string, options?: Record<string, unknown>): boolean {
  if (options?.smallModel === true) return true;
  if (options?.smallModel === false) return false;
  const m = /(?:^|[^\d.])(\d+(?:\.\d+)?)\s*b(?:\b|[-_:])/i.exec(model.replace(/a\d+(?:\.\d+)?b/gi, ''));
  return !!m && Number(m[1]) > 0 && Number(m[1]) <= 2;
}

/** A page cut into pieces at paragraph (else sentence) ends, each at most `size` characters. */
export function piecesOf(text: string, size: number): string[] {
  const out: string[] = [];
  let cur = '';
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (const para of text.split(/\n\s*\n/)) {
    const parts = para.length > size ? para.split(/(?<=[.!?])\s+/) : [para];
    for (const part of parts) {
      if (cur && cur.length + part.length + 2 > size) push();
      cur = cur ? `${cur}\n\n${part}` : part;
      while (cur.length > size) { out.push(cur.slice(0, size)); cur = cur.slice(size); }
    }
  }
  push();
  return out;
}

/** A subject name made comparable: no case, accents, punctuation or leading article. */
export function normSubject(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/^(the|a|an)\s+/, '').replace(/\s+/g, ' ').trim();
}

export interface Fact { subject: string; kind: FactKind; fact: string }

/** The facts out of the model's answer, cleaned. Anything malformed is dropped. */
export function cleanFacts(j: any): Fact[] {
  const out: Fact[] = [];
  const seen = new Set<string>();
  for (const f of Array.isArray(j?.facts) ? j.facts : []) {
    const subject = String(f?.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const fact = String(f?.fact ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const kind = (KINDS as readonly string[]).includes(String(f?.kind)) ? (f.kind as FactKind) : 'lore';
    if (!subject || fact.length < 3 || !normSubject(subject)) continue;
    const key = `${normSubject(subject)}|${fact.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ subject, kind, fact });
    if (out.length >= MAX_FACTS) break;
  }
  return out;
}

export interface BibleSync { pages: number; facts: number; remaining: boolean; skipped?: string; /** Copies whose text another scope of the same page already had: its facts were reused, no model call. */ reused?: number }

const failures = new Map<string, number>();

// ---- what it is doing, for the bible page (this process only) ----
export interface BibleLogRow { at: string; worldId: string; pageId: string; title: string; scope: VecScope; ok: boolean; facts: number; ms: number }
const log: BibleLogRow[] = [];
// The pages being read right now, per world (several at once in a bulk read).
const now = new Map<string, Map<string, { pageId: string; title: string; scope: VecScope; since: string }>>();
export const bibleLog = (worldId: string, n = 40) => log.filter((r) => r.worldId === worldId).slice(-n).reverse();
/** The page read longest right now, and how many are being read at once; null when none. */
export const bibleNow = (worldId: string) => {
  const m = now.get(worldId);
  const first = m?.values().next().value;
  return first ? { ...first, reading: m!.size } : null;
};
export const bibleFailed = (): { pageId: string; scope: string; tries: number }[] => [...failures].map(([k, tries]) => { const [pageId, scope] = k.split('|'); return { pageId, scope, tries }; });
export const forgetFailures = (pageIds?: string[]) => { for (const k of failures.keys()) if (!pageIds || pageIds.includes(k.split('|')[0])) failures.delete(k); };
function noteLog(r: BibleLogRow) { log.push(r); if (log.length > 400) log.splice(0, 100); }


/** The model job that reads: the story bible's own, or the small one of a quiet night (search/schedule.ts). */
export type BibleJob = 'bible' | 'night';

/** Extract facts for pages whose copy changed. Budgeted; quietly stops when the chat model is missing or fails. */
const runningBy = new WeakMap<object, Set<string>>();
export async function syncBible(d: Deps, opts: { maxPages?: number; worldId?: string; signal?: AbortSignal; job?: BibleJob; onPage?: (done: { pages: number; facts: number }) => void } = {}): Promise<BibleSync> {
  let running = runningBy.get(d.db);
  if (!running) { running = new Set(); runningBy.set(d.db, running); }
  const key = opts.worldId ?? '*';
  const res: BibleSync = { pages: 0, facts: 0, remaining: false };
  if (running.has(key)) { res.skipped = 'already running'; res.remaining = true; return res; }
  running.add(key);
  try { return await syncBibleOnce(d, opts, res); } finally { running!.delete(key); }
}

/** Is a story bible pass running for this world (or for every world) now? */
export const bibleRunning = (d: Deps, worldId: string) => { const r = runningBy.get(d.db); return !!r && (r.has(worldId) || r.has('*')); };

/** `twins`: other scopes' copies of the same page with the very same text, given the same facts. */
interface Read { r: Pending; facts: Fact[]; twins: Pending[] }

/**
 * Bulk: several pages are read at once (the model's maxConcurrent, or
 * ALX_BIBLE_PARALLEL), and the facts of the pages read are embedded together,
 * up to ALX_EMBED_BATCH facts a request, and written in one transaction. A
 * single changed page is one chat call and one small write, as before.
 */
async function syncBibleOnce(d: Deps, opts: { maxPages?: number; worldId?: string; signal?: AbortSignal; job?: BibleJob; onPage?: (done: { pages: number; facts: number }) => void }, res: BibleSync): Promise<BibleSync> {
  const job = opts.job ?? 'bible';
  const cfg = jobConfig(d, job);
  if (!cfg) { res.skipped = 'no chat model'; return res; }
  const model = `${cfg.model}|${PROMPT_VERSION}`;
  const parallel = parallelFor(d, job, 'ALX_BIBLE_PARALLEL');
  const batch = embedBatch(d);
  let budget = opts.maxPages ?? 10;
  // Failures in a row: two and the pass ends (the model is down or answers nonsense); a good page resets it.
  let bad = 0;
  let failed = 0;
  let read = 0;
  const stopped = () => !!opts.signal?.aborted || bad >= 2;

  // Pages in scope turns (a few of the party's copy, then the GM's, ...), each page taken once per pass.
  const taken = new Set<string>();
  let settled = 0;
  const buf: Pending[] = [];
  const twinsOf = new Map<string, Pending[]>();
  const version = model.slice(model.indexOf('|') + 1);
  const writeState = (r: Pending, n: number) => run(d.db, `INSERT INTO bible_state (page_id, scope, world_id, updated_at, sig, model, hash, facts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (page_id, scope) DO UPDATE SET updated_at = excluded.updated_at, sig = excluded.sig, model = excluded.model, world_id = excluded.world_id, hash = excluded.hash, facts = excluded.facts`, r.id, r.scope, r.world_id, r.updated_at, r.sig, model, r.hash, n);
  const counted = (r: Pending, n: number, reused: boolean) => {
    settled++;
    res.pages++;
    res.facts += n;
    if (reused) res.reused = (res.reused ?? 0) + 1;
    noteDone('bible', r.world_id);
  };
  // Another scope of this page already holds facts read from exactly this text (same hash, same prompt version): copy them.
  const copyStored = (r: Pending): boolean => {
    if (!r.hash) return false;
    const src = one<any>(d.db, "SELECT scope, facts FROM bible_state WHERE page_id = ? AND scope <> ? AND hash = ? AND substr(model, instr(model, '|') + 1) = ? LIMIT 1", r.id, r.scope, r.hash, version);
    if (!src) return false;
    return tx(d.db, () => {
      if (!isCurrent(d, r)) return false;
      run(d.db, 'DELETE FROM bible_facts WHERE page_id = ? AND scope = ?', r.id, r.scope);
      run(d.db, `INSERT INTO bible_facts (world_id, page_id, scope, subject, subject_norm, kind, fact, idx, vec)
        SELECT ?, page_id, ?, subject, subject_norm, kind, fact, idx, vec FROM bible_facts WHERE page_id = ? AND scope = ? ORDER BY idx`, r.world_id, r.scope, r.id, src.scope);
      writeState(r, Number(src.facts));
      counted(r, Number(src.facts), true);
      return true;
    });
  };
  let turn = 0;
  let dry = 0;
  const nextPage = (): Pending | null => {
    while (!buf.length && budget > 0 && dry < ORDER.length) {
      const scope = ORDER[turn++ % ORDER.length];
      const rows = pendingCopies(d, scope, 'bible_state', model, PER_TURN + 20 + (taken.size - settled), opts.worldId)
        .filter((r) => !taken.has(`${r.id}|${scope}`) && (failures.get(`${r.id}|${scope}|${r.updated_at}`) ?? 0) < 3)
        .slice(0, Math.min(PER_TURN, budget));
      if (!rows.length) { dry++; continue; }
      dry = 0;
      for (const r of rows) {
        taken.add(`${r.id}|${scope}`);
        budget--;
        // The same text as another scope's copy of this page (the broker copy is often the party copy): read it once.
        const lead = r.hash ? twinsOf.get(`${r.id}|${r.hash}`) : undefined;
        if (lead) { lead.push(r); continue; }
        if (copyStored(r)) continue;
        if (r.hash) twinsOf.set(`${r.id}|${r.hash}`, []);
        buf.push(r);
      }
    }
    return buf.shift() ?? null;
  };

  // Pages read and waiting to be written: their facts are embedded together.
  let done: Read[] = [];
  let doneFacts = 0;
  const flush = async () => {
    const part = done;
    done = [];
    doneFacts = 0;
    if (!part.length) return;
    const vecs = await embedFacts(d, part.flatMap((p) => p.facts), batch, opts.signal);
    let at = 0;
    tx(d.db, () => {
      for (const { r: lead, facts, twins } of part) {
        const base = at;
        at += facts.length;
        // A twin that turns up later copies the stored facts instead (copyStored).
        if (lead.hash) twinsOf.delete(`${lead.id}|${lead.hash}`);
        // The page's own copy, then its twins (the same text in other scopes) with the same facts.
        [lead, ...twins].forEach((r, k) => {
          // Only what still matches the page's copy now is stored.
          if (!isCurrent(d, r)) return;
          run(d.db, 'DELETE FROM bible_facts WHERE page_id = ? AND scope = ?', r.id, r.scope);
          facts.forEach((f, i) => run(d.db, 'INSERT INTO bible_facts (world_id, page_id, scope, subject, subject_norm, kind, fact, idx, vec) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', r.world_id, r.id, r.scope, f.subject, normSubject(f.subject), f.kind, f.fact, i, vecs?.[base + i] ? toBlob(vecs[base + i]) : null));
          writeState(r, facts.length);
          counted(r, facts.length, k > 0);
        });
      }
    });
    opts.onPage?.({ pages: res.pages, facts: res.facts });
  };

  const readOne = async (r: Pending) => {
    const t0 = Date.now();
    const k = `${r.id}|${r.scope}`;
    let m = now.get(r.world_id);
    if (!m) now.set(r.world_id, (m = new Map()));
    m.set(k, { pageId: r.id, title: r.title, scope: r.scope, since: new Date().toISOString() });
    let facts: Fact[] | null;
    try { facts = await extract(d, job, r, opts.signal); } finally { m.delete(k); if (!m.size) now.delete(r.world_id); }
    if (!opts.signal?.aborted) noteLog({ at: new Date().toISOString(), worldId: r.world_id, pageId: r.id, title: r.title, scope: r.scope, ok: !!facts, facts: facts?.length ?? 0, ms: Date.now() - t0 });
    // Stopped part way (the session ended): not the model's failure, and nothing half-read is stored.
    if (opts.signal?.aborted) return;
    if (!facts) {
      // The model did not answer (or answered with something that is not JSON): try later, and stop this pass after two in a row.
      bad++;
      failed++;
      const fk = `${r.id}|${r.scope}|${r.updated_at}`;
      failures.set(fk, (failures.get(fk) ?? 0) + 1);
      return;
    }
    bad = 0;
    read++;
    done.push({ r, facts, twins: r.hash ? twinsOf.get(`${r.id}|${r.hash}`) ?? [] : [] });
    doneFacts += facts.length;
    if (doneFacts >= batch || done.length >= parallel * 2) await flush();
  };

  // Pages of one scope taken together while they fit (see PACK_CHARS); pages of another scope met on the way wait in `held`.
  const small = isSmallModel(cfg.model, cfg.options);
  const most = small ? 1 : packMax(d);
  const held: Pending[] = [];
  const sizeOf = (r: Pending) => Math.min(r.full.length, MAX_TEXT);
  const packable = (r: Pending) => most > 1 && PACK_SCOPES.includes(r.scope) && sizeOf(r) < PACK_CHARS / 2;
  const nextPack = (): Pending[] | null => {
    const first = held.shift() ?? nextPage();
    if (!first) return null;
    if (!packable(first)) return [first];
    const pack = [first];
    let size = sizeOf(first);
    const seen = [...held];
    held.length = 0;
    for (let pulls = 0; pack.length < most && pulls < most * 3; pulls++) {
      const r = seen.shift() ?? nextPage();
      if (!r) break;
      if (r.scope === first.scope && packable(r) && size + sizeOf(r) <= PACK_CHARS) { pack.push(r); size += sizeOf(r); } else held.push(r);
    }
    held.push(...seen);
    return pack;
  };

  const readPack = async (pack: Pending[]) => {
    if (pack.length === 1) return readOne(pack[0]);
    const t0 = Date.now();
    let m = now.get(pack[0].world_id);
    if (!m) now.set(pack[0].world_id, (m = new Map()));
    for (const r of pack) m.set(`${r.id}|${r.scope}`, { pageId: r.id, title: r.title, scope: r.scope, since: new Date().toISOString() });
    let got: Fact[][] | null;
    try { got = await extractPack(d, job, pack, opts.signal); } finally { for (const r of pack) m.delete(`${r.id}|${r.scope}`); if (!m.size) now.delete(pack[0].world_id); }
    if (opts.signal?.aborted) return;
    // No usable answer for the pack: each page on its own (the usual failure handling applies there).
    if (!got) { for (const r of pack) { if (stopped()) return; await readOne(r); } return; }
    bad = 0;
    const alone: Pending[] = [];
    pack.forEach((r, i) => {
      const facts = got![i];
      // A page of some length the model gave nothing for (it may have run out of room, or skipped it): read on its own.
      if (!facts.length && r.full.trim().length >= PACK_RECHECK) { alone.push(r); return; }
      noteLog({ at: new Date().toISOString(), worldId: r.world_id, pageId: r.id, title: r.title, scope: r.scope, ok: true, facts: facts.length, ms: Date.now() - t0 });
      read++;
      done.push({ r, facts, twins: r.hash ? twinsOf.get(`${r.id}|${r.hash}`) ?? [] : [] });
      doneFacts += facts.length;
    });
    for (const r of alone) { if (stopped()) break; await readOne(r); }
    if (doneFacts >= batch || done.length >= parallel * 2) await flush();
  };

  try {
    await pool(parallel, () => (stopped() ? null : nextPack()), readPack, stopped);
  } finally {
    // What was read before a stop is kept (unless the stop was an abort: then nothing more is written).
    if (!opts.signal?.aborted) await flush().catch(() => {});
  }
  // Two failures in a row, or nothing the model was asked for came back (one page and its twins): the model did not answer.
  if (bad >= 2 || (failed > 0 && read === 0)) res.skipped = 'the chat model did not answer';
  res.remaining = ORDER.some((s) => pendingCopies(d, s, 'bible_state', model, 1, opts.worldId).length > 0);
  return res;
}

/** Several short pages of one scope in one call: the facts of each, in order, or null when the model gave no usable answer. */
async function extractPack(d: Deps, job: BibleJob, pack: Pending[], signal?: AbortSignal): Promise<Fact[][] | null> {
  const user = pack.map((r, i) => `### Page ${i + 1}: ${r.title}\n\n${r.full.slice(0, MAX_TEXT).trim()}`).join('\n\n');
  // About 25 tokens a fact; short pages give few facts.
  const want = Math.min(4000, 900 + 350 * (pack.length - 1));
  const j = await chatJson<any>(d, job, [{ role: 'system', content: systemForPack(pack.length) }, { role: 'user', content: user }], signal, { maxTokens: jobBudget(d, job, want), schema: PACK_SCHEMA });
  if (!j || !Array.isArray(j.facts)) return null;
  const per: any[][] = pack.map(() => []);
  for (const f of j.facts) {
    const n = Number(f?.page);
    // A fact with no page, or a page that is not in the pack, is dropped.
    if (Number.isInteger(n) && n >= 1 && n <= pack.length) per[n - 1].push(f);
  }
  return per.map((facts) => cleanFacts({ facts }));
}

async function extract(d: Deps, job: BibleJob, r: Pending, signal?: AbortSignal): Promise<Fact[] | null> {
  if (!r.full.trim()) return [];
  const text = r.full.length > MAX_TEXT ? r.full.slice(0, MAX_TEXT) : r.full;
  const cfg = jobConfig(d, job);
  const small = !!cfg && isSmallModel(cfg.model, cfg.options);
  const pieces = small ? piecesOf(text, SMALL_PIECE) : [text];
  const max = small ? SMALL_FACTS : MAX_FACTS;
  const all: Fact[] = [];
  let answered = 0;
  for (const piece of pieces) {
    const j = await chatJson<any>(d, job, [{ role: 'system', content: systemFor(max) }, { role: 'user', content: `Page: ${r.title}\n\n${piece}` }], signal, { maxTokens: jobBudget(d, job, small ? 450 : 900), schema: FACTS_SCHEMA });
    if (!j || !Array.isArray(j.facts)) continue;
    answered++;
    // A small model now and then makes up a name: a fact about a subject the page never names is dropped.
    const page = normSubject(`${r.title} ${piece}`);
    all.push(...(small ? j.facts.filter((f: any) => page.includes(normSubject(String(f?.subject ?? '')))) : j.facts));
  }
  if (!answered) return null;
  return cleanFacts({ facts: all });
}

/**
 * Give every fact without a vector one (after the Historian got a new embeddings model, or facts read before any was
 * set), keeping the facts themselves (no page is read again by the chat model). Calls `onDone` as batches finish.
 * Returns how many facts got a vector.
 */
export async function revectorFacts(d: Deps, worldId: string, signal?: AbortSignal, onDone?: (done: number, total: number) => void): Promise<number> {
  if (!hasJob(d, 'extra')) return 0;
  // Only facts with no vector: a new embeddings model clears them first (dropFactVectors), so a build stopped half way
  // (a restart, Stop) carries on from where it was instead of embedding every fact again.
  const rows = d.db.prepare('SELECT id, subject, kind, fact FROM bible_facts WHERE world_id = ? AND vec IS NULL ORDER BY id').all(worldId) as { id: number; subject: string; kind: FactKind; fact: string }[];
  const batch = embedBatch(d);
  let done = 0;
  for (let i = 0; i < rows.length && !signal?.aborted; i += batch) {
    const part = rows.slice(i, i + batch);
    const vecs = await embedFacts(d, part, batch, signal);
    if (!vecs) break;
    tx(d.db, () => { part.forEach((r, k) => run(d.db, 'UPDATE bible_facts SET vec = ? WHERE id = ?', toBlob(vecs[k]), r.id)); });
    done += part.length;
    onDone?.(done, rows.length);
  }
  return done;
}

/** A new embeddings model: the facts' vectors no longer match it, so they are dropped (the facts are kept) for revectorFacts to make again. */
export function dropFactVectors(d: Deps, worldId: string) {
  run(d.db, 'UPDATE bible_facts SET vec = NULL WHERE world_id = ?', worldId);
}

/** Vectors of the facts for searching by meaning, `batch` facts a request; null when there is no embeddings model or it fails. */
async function embedFacts(d: Deps, facts: Fact[], batch: number, signal?: AbortSignal): Promise<Float32Array[] | null> {
  if (!facts.length || !hasJob(d, 'extra')) return null;
  try {
    const out: Float32Array[] = [];
    for (let i = 0; i < facts.length; i += batch) {
      const part = facts.slice(i, i + batch);
      const got = await embed(d, part.map((f) => `${f.subject}: ${f.fact}`), signal, 'document');
      if (got.length !== part.length || got.some((v) => !Array.isArray(v) || !v.length)) return null;
      for (const v of got) out.push(normalize(v));
    }
    return out;
  } catch { return null; }
}
