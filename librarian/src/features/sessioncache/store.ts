// The assistant's session cache (Wizard, 2026-12-06): a shelf of short notes the assistant keeps for itself, one for
// the GM's assistant (account 'gm') and one per player (their account id; that player and the GM can read it). It is
// the first thing the assistant reads on every message, so what it already dug out of the library is there at once.
//
//   live      the working shelf (session_id 'live'): preloaded into every message, grows and changes during a session.
//             The assistant adds to it (cache_keep), a deep read it quoted in an answer (a library page, a rule) is
//             added on its own, and a note it used counts up.
//   archive   when a game session ends, the live shelf is copied under that session's id: what the assistant thought
//             was important that night, searchable later (cache_lookup), never preloaded.
//
// The end of a session ("sealing", the last step of the after-session batch): the archive copy is made, notes that
// went unused for two sessions in a row leave the live shelf (they stay in the archives; `keep` notes never leave), and
// the shelf's hidden vectors are made in one embeddings batch, so the next session starts with it ready. No chat
// model is ever called here; the only model call outside a session is the GM's own Review (index.ts), which reads the
// library pages the notes came from and brings changed ones up to date before a session.
import type { Deps } from '../../app.ts';
import type { DB } from '../../core/db.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { embed, hasJob, jobConfig } from '../../core/ai.ts';
import { HttpError, id, now } from '../../core/util.ts';
import { chunkText, rrf } from '../search/embeddings.ts';
import { normalize } from '../search/vectorstore.ts';

export const CACHE_SCHEMA = `
CREATE TABLE IF NOT EXISTS session_cache (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT 'live',
  session_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  source_hash TEXT NOT NULL DEFAULT '',
  keep INTEGER NOT NULL DEFAULT 0,
  uses INTEGER NOT NULL DEFAULT 0,
  idle INTEGER NOT NULL DEFAULT 0,
  stale INTEGER NOT NULL DEFAULT 0,
  by TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS session_cache_shelf ON session_cache (world_id, account_id, session_id);
CREATE TABLE IF NOT EXISTS session_cache_vectors (
  note_id TEXT NOT NULL REFERENCES session_cache(id) ON DELETE CASCADE,
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  vec BLOB NOT NULL,
  model TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (note_id, idx)
);
CREATE INDEX IF NOT EXISTS session_cache_vectors_shelf ON session_cache_vectors (world_id, account_id);`;

export const GM_SHELF = 'gm';
export const LIVE = 'live';
export const TITLE_MAX = 120;
export const TEXT_MAX = 1200;
/** At most this many notes on a live shelf: the least used, oldest, not-kept ones go first. */
export const LIVE_MAX = 80;
/** A live note unused for this many sessions in a row leaves the shelf at the next session's end (its archive copies stay). */
export const IDLE_SESSIONS = 2;
/** Archives kept per shelf (sessions); the oldest go first. */
export const ARCHIVES_KEPT = 50;

export type CacheBy = 'agent' | 'auto' | 'gm' | 'player';
export interface CacheNote { id: string; sessionId: string; sessionName: string; title: string; text: string; source: string; keep: boolean; uses: number; idle: number; stale: boolean; by: CacheBy; createdAt: string; updatedAt: string; usedAt: string | null }

const view = (r: any): CacheNote => ({ id: r.id, sessionId: r.session_id, sessionName: r.session_name, title: r.title, text: r.text, source: r.source, keep: !!r.keep, uses: r.uses, idle: r.idle, stale: !!r.stale, by: r.by, createdAt: r.created_at, updatedAt: r.updated_at, usedAt: r.used_at ?? null });
const clean = (s: unknown, max: number) => String(s ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
export const hashOf = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return `${s.length}:${h.toString(36)}`; };

export const liveShelf = (db: DB, w: string, a: string): CacheNote[] =>
  all<any>(db, 'SELECT * FROM session_cache WHERE world_id = ? AND account_id = ? AND session_id = ? ORDER BY keep DESC, uses DESC, updated_at DESC', w, a, LIVE).map(view);

export function getCache(db: DB, w: string, a: string, noteId: string): CacheNote {
  const r = one<any>(db, 'SELECT * FROM session_cache WHERE id = ? AND world_id = ? AND account_id = ?', noteId, w, a);
  if (!r) throw new HttpError(404, 'No such note in the session cache');
  return view(r);
}

/**
 * Add a note to the live shelf, or update the one with the same title (one note per subject). An automatic copy
 * never overwrites what the assistant or a person wrote. `keep` only turns on here.
 */
export function keepNote(db: DB, w: string, a: string, n: { title: unknown; text: unknown; source?: unknown; sourceText?: string; keep?: boolean; by?: CacheBy }): CacheNote {
  const title = clean(n.title, TITLE_MAX).replace(/\s+/g, ' ');
  const text = clean(n.text, TEXT_MAX);
  if (!title) throw new HttpError(400, 'A cache note needs a title');
  if (!text) throw new HttpError(400, 'A cache note needs some text');
  const source = clean(n.source, 200);
  const sh = n.sourceText ? hashOf(n.sourceText) : '';
  const at = now();
  const same = one<any>(db, 'SELECT * FROM session_cache WHERE world_id = ? AND account_id = ? AND session_id = ? AND lower(title) = lower(?)', w, a, LIVE, title);
  if (same) {
    if (n.by === 'auto' && same.by !== 'auto') return view(same);
    run(db, 'UPDATE session_cache SET text = ?, source = ?, source_hash = ?, keep = ?, by = ?, stale = 0, idle = 0, updated_at = ? WHERE id = ?',
      text, source || same.source, sh || same.source_hash, n.keep || same.keep ? 1 : 0, n.by ?? same.by, at, same.id);
    return view(one<any>(db, 'SELECT * FROM session_cache WHERE id = ?', same.id));
  }
  const nid = id('scn_');
  run(db, 'INSERT INTO session_cache (id, world_id, account_id, session_id, title, text, source, source_hash, keep, by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    nid, w, a, LIVE, title, text, source, sh, n.keep ? 1 : 0, n.by ?? 'agent', at, at);
  const count = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM session_cache WHERE world_id = ? AND account_id = ? AND session_id = ?', w, a, LIVE)?.n ?? 0;
  if (count > LIVE_MAX) run(db, `DELETE FROM session_cache WHERE id IN (SELECT id FROM session_cache WHERE world_id = ? AND account_id = ? AND session_id = ? AND keep = 0 AND id != ? ORDER BY uses, updated_at LIMIT ?)`, w, a, LIVE, nid, count - LIVE_MAX);
  return view(one<any>(db, 'SELECT * FROM session_cache WHERE id = ?', nid));
}

export function editCache(db: DB, w: string, a: string, noteId: string, p: { title?: unknown; text?: unknown; keep?: unknown }, by: CacheBy): CacheNote {
  const n = getCache(db, w, a, noteId);
  if (n.sessionId !== LIVE) throw new HttpError(409, 'Notes of past sessions are kept as they were');
  const title = p.title === undefined ? n.title : clean(p.title, TITLE_MAX).replace(/\s+/g, ' ');
  const text = p.text === undefined ? n.text : clean(p.text, TEXT_MAX);
  if (!title || !text) throw new HttpError(400, 'A cache note needs a title and some text');
  const keep = p.keep === undefined ? n.keep : p.keep === true;
  const wrote = p.title !== undefined || p.text !== undefined;
  run(db, 'UPDATE session_cache SET title = ?, text = ?, keep = ?, by = ?, stale = ?, updated_at = ? WHERE id = ?', title, text, keep ? 1 : 0, wrote ? by : n.by, wrote ? 0 : n.stale ? 1 : 0, now(), n.id);
  return getCache(db, w, a, noteId);
}

export function dropCache(db: DB, w: string, a: string, noteId: string): void {
  const n = getCache(db, w, a, noteId);
  if (n.sessionId !== LIVE) throw new HttpError(409, 'Notes of past sessions are kept as they were');
  run(db, 'DELETE FROM session_cache WHERE id = ?', n.id);
}

/** The notes an answer used (named in it): counted, so the useful ones stay on top and on the shelf. */
export function markUsed(db: DB, ids: string[]) {
  const at = now();
  for (const i of ids) run(db, 'UPDATE session_cache SET uses = uses + 1, idle = 0, used_at = ? WHERE id = ?', at, i);
}

/** The live shelf for the context block, within `max` characters: kept notes first, then the most used and newest. */
export function preloadPart(db: DB, w: string, a: string, max: number): { text: string; notes: CacheNote[] } {
  const notes: CacheNote[] = [];
  const lines: string[] = [];
  let used = 0;
  for (const n of liveShelf(db, w, a)) {
    const line = `- [${n.title}] (${n.id}${n.keep ? ', kept' : ''}${n.stale ? ', its source changed since' : ''}${n.source ? `, from ${n.source}` : ''}): ${n.text.replace(/\s+/g, ' ')}`;
    if (used + line.length > max) continue;
    used += line.length + 1;
    lines.push(line);
    notes.push(n);
  }
  return { notes, text: lines.length ? `Your session cache (notes you kept from earlier digging; use them first, before any search. cache_keep adds or updates one, cache_lookup finds notes of past sessions):\n${lines.join('\n')}` : '' };
}

// ---- the end of a session ---------------------------------------------------------------------------------------

/**
 * A session ended: copy every live shelf of the world under the session's id (the archive), age the live notes that
 * went unused this session, and drop those idle for IDLE_SESSIONS sessions (never `keep` ones). Done once per session.
 */
export function sealSession(db: DB, w: string, session: { id: string; name: string }): { shelves: number; archived: number; dropped: number } {
  if (!session.id || one(db, 'SELECT 1 FROM session_cache WHERE world_id = ? AND session_id = ? LIMIT 1', w, session.id)) return { shelves: 0, archived: 0, dropped: 0 };
  const live = all<any>(db, 'SELECT * FROM session_cache WHERE world_id = ? AND session_id = ?', w, LIVE);
  const startedAt = one<{ s: string }>(db, 'SELECT started_at AS s FROM audio_sessions WHERE id = ?', session.id)?.s ?? '';
  let dropped = 0;
  tx(db, () => {
    for (const r of live) {
      run(db, 'INSERT INTO session_cache (id, world_id, account_id, session_id, session_name, title, text, source, source_hash, keep, uses, by, created_at, updated_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id('scn_'), w, r.account_id, session.id, session.name, r.title, r.text, r.source, r.source_hash, r.keep, r.uses, r.by, r.created_at, r.updated_at, r.used_at);
      const usedNow = (r.used_at && r.used_at >= startedAt) || r.updated_at >= startedAt;
      const idle = usedNow ? 0 : r.idle + 1;
      if (!r.keep && idle >= IDLE_SESSIONS) { run(db, 'DELETE FROM session_cache WHERE id = ?', r.id); dropped++; }
      else run(db, 'UPDATE session_cache SET idle = ? WHERE id = ?', idle, r.id);
    }
    // Old archives go, oldest session first.
    const sessions = all<{ s: string }>(db, `SELECT session_id AS s, MIN(created_at) AS c FROM session_cache WHERE world_id = ? AND session_id != ? GROUP BY session_id ORDER BY c DESC`, w, LIVE);
    for (const s of sessions.slice(ARCHIVES_KEPT)) run(db, 'DELETE FROM session_cache WHERE world_id = ? AND session_id = ?', w, s.s);
  });
  return { shelves: new Set(live.map((r) => r.account_id)).size, archived: live.length, dropped };
}

// ---- hidden vectors (made only in the after-session batch, or with a Review) -----------------------------------

const embedText = (n: { title: string; text: string }) => `${n.title}\n${n.text}`;

export function cacheWaiting(d: Deps, w: string): any[] {
  const model = jobConfig(d, 'extra')?.model;
  if (!model) return [];
  const have = new Map(all<{ note_id: string; hash: string; model: string }>(d.db, 'SELECT note_id, hash, model FROM session_cache_vectors WHERE world_id = ? AND idx = 0', w).map((r) => [r.note_id, r]));
  return all<any>(d.db, 'SELECT * FROM session_cache WHERE world_id = ?', w).filter((n) => { const h = have.get(n.id); return !h || h.model !== model || h.hash !== hashOf(embedText(n)); });
}

const embedding = new Set<string>();
/** Embed what waits in this world, in batches of 32 notes. Returns how many notes got vectors. */
export async function embedCacheWaiting(d: Deps, w: string): Promise<number> {
  if (!hasJob(d, 'extra') || embedding.has(w)) return 0;
  const model = jobConfig(d, 'extra')!.model;
  const todo = cacheWaiting(d, w);
  if (!todo.length) return 0;
  embedding.add(w);
  try {
    let done = 0;
    for (let i = 0; i < todo.length; i += 32) {
      const part = todo.slice(i, i + 32);
      const chunks = part.map((n) => chunkText(embedText(n)).slice(0, 8));
      const flat = chunks.flat();
      if (!flat.length) continue;
      const vecs = await embed(d, flat, undefined, 'document');
      if (vecs.length !== flat.length) break;
      let k = 0;
      tx(d.db, () => {
        part.forEach((n, j) => {
          run(d.db, 'DELETE FROM session_cache_vectors WHERE note_id = ?', n.id);
          const alive = !!one(d.db, 'SELECT 1 FROM session_cache WHERE id = ?', n.id);
          chunks[j].forEach((text, idx) => {
            const v = normalize(vecs[k++]);
            if (alive) run(d.db, 'INSERT INTO session_cache_vectors (note_id, world_id, account_id, idx, text, vec, model, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', n.id, w, n.account_id, idx, text, new Uint8Array(v.buffer), model, hashOf(embedText(n)));
          });
          if (alive) done++;
        });
      });
    }
    return done;
  } catch (e: any) {
    console.warn(`session cache: embedding waits (${e?.message ?? e})`);
    return 0;
  } finally { embedding.delete(w); }
}

// ---- finding notes ------------------------------------------------------------------------------------------------

const WORD = /[\p{L}\p{N}']{3,}/gu;
const words = (s: string) => new Set(s.toLowerCase().match(WORD) ?? []);

/** Notes of every session on this shelf (live and archives) for a question: by words and, with vectors, by meaning. */
export async function searchCache(d: Deps, w: string, a: string, q: string, limit = 8): Promise<CacheNote[]> {
  const notes = all<any>(d.db, 'SELECT * FROM session_cache WHERE world_id = ? AND account_id = ? ORDER BY updated_at DESC LIMIT 3000', w, a).map(view);
  if (!notes.length) return [];
  const qw = words(q);
  const byWords = notes.map((n) => { const t = words(n.title); const b = words(n.text); let s = 0; for (const x of qw) s += (t.has(x) ? 3 : 0) + (b.has(x) ? 1 : 0); return { n, s }; })
    .filter((x) => x.s > 0).sort((x, y) => y.s - x.s).map((x) => x.n.id);
  let byMeaning: string[] = [];
  const vrows = q.trim() && hasJob(d, 'extra') ? all<{ note_id: string; vec: Uint8Array }>(d.db, 'SELECT note_id, vec FROM session_cache_vectors WHERE world_id = ? AND account_id = ? AND model = ?', w, a, jobConfig(d, 'extra')!.model) : [];
  if (vrows.length) {
    try {
      const got = await embed(d, [q.slice(0, 500)], undefined, 'query');
      if (got[0]?.length) {
        const qv = normalize(got[0]);
        const best = new Map<string, number>();
        for (const r of vrows) {
          const b = new Uint8Array(r.vec.byteLength); b.set(r.vec);
          const v = new Float32Array(b.buffer);
          let s = 0; for (let i = 0; i < v.length && i < qv.length; i++) s += v[i] * qv[i];
          if (s > (best.get(r.note_id) ?? -1)) best.set(r.note_id, s);
        }
        byMeaning = [...best.entries()].filter(([, s]) => s >= Number(d.env.ALX_SEARCH_MIN_SIM ?? 0.2)).sort((x, y) => y[1] - x[1]).map(([k]) => k);
      }
    } catch { /* the model is down: words only */ }
  }
  const byId = new Map(notes.map((n) => [n.id, n]));
  // The same note in several archives: the newest copy only.
  const seen = new Set<string>();
  const out: CacheNote[] = [];
  for (const [k] of [...rrf([byWords, byMeaning]).entries()].sort((x, y) => y[1] - x[1])) {
    const n = byId.get(k);
    if (!n || seen.has(n.title.toLowerCase())) continue;
    seen.add(n.title.toLowerCase());
    out.push(n);
    if (out.length >= limit) break;
  }
  return out;
}

/** The archives of a shelf: one row per past session, newest first. */
export const archives = (db: DB, w: string, a: string) =>
  all<{ sessionId: string; sessionName: string; notes: number; at: string }>(db, `SELECT session_id AS sessionId, MAX(session_name) AS sessionName, COUNT(*) AS notes, MAX(updated_at) AS at FROM session_cache WHERE world_id = ? AND account_id = ? AND session_id != ? GROUP BY session_id ORDER BY at DESC`, w, a, LIVE);

export const archiveNotes = (db: DB, w: string, a: string, sessionId: string): CacheNote[] =>
  all<any>(db, 'SELECT * FROM session_cache WHERE world_id = ? AND account_id = ? AND session_id = ? ORDER BY keep DESC, uses DESC, title', w, a, sessionId).map(view);
