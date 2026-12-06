// The Squire's notebook: a small private wiki per player. Two kinds of entry:
//   note  one short fact the player (or their Squire) kept: a debt, a plan, a reminder, how they like answers
//   page  a titled page in a folder ("Plans/Heists"), longer Markdown, like a library page of their own
//   cache the session prep: what the Squire should have at hand for one game session (written by the session-cache
//         engine before the session starts, see features/agent; session_id ties it to that session). The newest one
//         rides at the top of every answer, so nothing has to be searched for it.
// Private to that player and the GM; no approval (Wizard's rule, 2026-12-06), because it is the player's own memory
// and not a fact about the world. The quick answers (the brief) and the full chat (its context block) both read it,
// so the Squire remembers across chats and sessions.
//
// Hidden vectors: with an embeddings model (the 'extra' job) each entry is cut into chunks and embedded into
// squire_vectors, machine data nobody browses. A question then finds entries by meaning as well as by words (the two
// lists merged like the library's hybrid search). Embedding follows the "no model calls all day" rule: an entry saved
// during a game session is embedded then; anything else waits for the end of the session (or a catch-up batch, which
// calls embedSquireWaiting). Without an embeddings model, search is by words only.
import type { Deps } from '../../app.ts';
import type { DB } from '../../core/db.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { embed, hasJob, jobConfig } from '../../core/ai.ts';
import { HttpError, id, now } from '../../core/util.ts';
import { worldInSession } from '../bible/when.ts';
import { chunkText, rrf } from '../search/embeddings.ts';
import { normalize } from '../search/vectorstore.ts';

export const NOTES_SCHEMA = `
CREATE TABLE IF NOT EXISTS squire_notes (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'page', 'cache')),
  session_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  by TEXT NOT NULL DEFAULT 'player',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS squire_notes_player ON squire_notes (world_id, account_id, updated_at);
CREATE TABLE IF NOT EXISTS squire_vectors (
  note_id TEXT NOT NULL REFERENCES squire_notes(id) ON DELETE CASCADE,
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  vec BLOB NOT NULL,
  model TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (note_id, idx)
);
CREATE INDEX IF NOT EXISTS squire_vectors_player ON squire_vectors (world_id, account_id);`;

export const NOTE_MAX = 300;
export const PAGE_MAX = 20000;
export const TITLE_MAX = 120;
export const FOLDER_MAX = 80;
/** A player keeps at most this many entries; the oldest notes go first (pages are kept). */
export const NOTES_KEPT = 300;

export interface SquireNote { id: string; kind: 'note' | 'page' | 'cache'; title: string; folder: string; text: string; by: 'player' | 'squire'; created_at: string; updated_at: string }

const COLS = 'id, kind, title, folder, text, by, created_at, updated_at';
/** The notes and pages (the cache is not browsed or matched; sessionCache reads it). */
const BOOK = "kind IN ('note', 'page')";
export const listNotes = (db: DB, w: string, a: string): SquireNote[] =>
  all<SquireNote>(db, `SELECT ${COLS} FROM squire_notes WHERE world_id = ? AND account_id = ? AND ${BOOK} ORDER BY updated_at DESC, rowid DESC`, w, a);

/**
 * The session prep for this player: the newest 'cache' entry (the session-cache engine writes it before a session,
 * `setSessionCache`). Read first by the quick answers and the full chat, with no search and no model call.
 */
export const sessionCache = (db: DB, w: string, a: string): { text: string; session_id: string | null; updated_at: string } | null =>
  one<any>(db, "SELECT text, session_id, updated_at FROM squire_notes WHERE world_id = ? AND account_id = ? AND kind = 'cache' ORDER BY updated_at DESC, rowid DESC LIMIT 1", w, a) ?? null;

/** Write (or replace) a player's session prep. One per session; older sessions' stay for search by the engine. */
export function setSessionCache(db: DB, w: string, a: string, sessionId: string | null, text: string): void {
  const t = now();
  const cur = one<{ id: string }>(db, "SELECT id FROM squire_notes WHERE world_id = ? AND account_id = ? AND kind = 'cache' AND session_id IS ?", w, a, sessionId);
  if (cur) run(db, 'UPDATE squire_notes SET text = ?, updated_at = ? WHERE id = ?', text.slice(0, PAGE_MAX), t, cur.id);
  else run(db, "INSERT INTO squire_notes (id, world_id, account_id, kind, title, folder, text, by, created_at, updated_at, session_id) VALUES (?, ?, ?, 'cache', 'Session prep', '', ?, 'squire', ?, ?, ?)", id('sqc_'), w, a, text.slice(0, PAGE_MAX), t, t, sessionId);
}
export const getNote = (db: DB, w: string, a: string, noteId: string): SquireNote => {
  const n = one<SquireNote>(db, `SELECT ${COLS} FROM squire_notes WHERE id = ? AND world_id = ? AND account_id = ? AND ${BOOK}`, noteId, w, a);
  if (!n) throw new HttpError(404, 'No such note');
  return n;
};

const oneLine = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const folderOf = (v: unknown): string => {
  const f = typeof v === 'string' ? v.split('/').map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join('/') : '';
  if (f.length > FOLDER_MAX) throw new HttpError(400, `A folder is at most ${FOLDER_MAX} characters`);
  return f;
};
const bodyOf = (kind: 'note' | 'page', v: unknown): string => {
  const t = kind === 'note' ? oneLine(v) : typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : '';
  const max = kind === 'note' ? NOTE_MAX : PAGE_MAX;
  if (t.length > max) throw new HttpError(400, `A ${kind} is at most ${max} characters`);
  return t;
};

/** Keep a note, or add a page ({ kind: 'page', title, folder?, text }). The same note twice is kept once. */
export function addNote(d: Deps, w: string, a: string, b: { text?: unknown; kind?: unknown; title?: unknown; folder?: unknown }, by: 'player' | 'squire' = 'player'): SquireNote {
  const kind = b.kind === 'page' ? 'page' : 'note';
  const text = bodyOf(kind, b.text);
  const title = oneLine(b.title);
  if (title.length > TITLE_MAX) throw new HttpError(400, `A title is at most ${TITLE_MAX} characters`);
  if (kind === 'page' && !title) throw new HttpError(400, 'A page needs a title');
  if (!text && kind === 'note') throw new HttpError(400, 'Say what to remember');
  const folder = folderOf(b.folder);
  const same = kind === 'note'
    ? one<SquireNote>(d.db, `SELECT ${COLS} FROM squire_notes WHERE world_id = ? AND account_id = ? AND kind = 'note' AND lower(text) = lower(?)`, w, a, text)
    : one<SquireNote>(d.db, `SELECT ${COLS} FROM squire_notes WHERE world_id = ? AND account_id = ? AND kind = 'page' AND lower(title) = lower(?) AND folder = ?`, w, a, title, folder);
  if (same) return kind === 'page' && text ? updateNote(d, w, a, same.id, { text }) : same;
  const t = now();
  const n: SquireNote = { id: id('sqn_'), kind, title, folder, text, by, created_at: t, updated_at: t };
  run(d.db, 'INSERT INTO squire_notes (id, world_id, account_id, kind, title, folder, text, by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', n.id, w, a, n.kind, n.title, n.folder, n.text, n.by, n.created_at, n.updated_at);
  run(d.db, `DELETE FROM squire_notes WHERE world_id = ? AND account_id = ? AND kind = 'note' AND id NOT IN
    (SELECT id FROM squire_notes WHERE world_id = ? AND account_id = ? AND kind = 'note' ORDER BY updated_at DESC, rowid DESC LIMIT ?)`, w, a, w, a, NOTES_KEPT);
  soon(d, w);
  return n;
}

export function updateNote(d: Deps, w: string, a: string, noteId: string, b: { text?: unknown; title?: unknown; folder?: unknown }): SquireNote {
  const n = getNote(d.db, w, a, noteId);
  const next = { ...n };
  if (b.text !== undefined) next.text = bodyOf(n.kind === 'page' ? 'page' : 'note', b.text);
  if (b.title !== undefined) { next.title = oneLine(b.title); if (next.title.length > TITLE_MAX) throw new HttpError(400, `A title is at most ${TITLE_MAX} characters`); }
  if (b.folder !== undefined) next.folder = folderOf(b.folder);
  if (n.kind === 'page' && !next.title) throw new HttpError(400, 'A page needs a title');
  if (n.kind === 'note' && !next.text) throw new HttpError(400, 'A note needs some text');
  next.updated_at = now();
  run(d.db, 'UPDATE squire_notes SET title = ?, folder = ?, text = ?, updated_at = ? WHERE id = ?', next.title, next.folder, next.text, next.updated_at, n.id);
  soon(d, w);
  return next;
}

export function deleteNote(db: DB, w: string, a: string, noteId: string): void {
  const n = run(db, "DELETE FROM squire_notes WHERE id = ? AND world_id = ? AND account_id = ? AND kind IN ('note', 'page')", noteId, w, a);
  if (!n) throw new HttpError(404, 'No such note');
  run(db, 'DELETE FROM squire_vectors WHERE note_id = ?', noteId);
}

// ---- hidden vectors --------------------------------------------------------------------------------------------

const embedText = (n: Pick<SquireNote, 'kind' | 'title' | 'folder' | 'text'>) => (n.kind === 'page' ? `${n.folder ? `${n.folder} / ` : ''}${n.title}\n${n.text}` : n.text);
const hashOf = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return `${s.length}:${h.toString(36)}`; };

/** Entries of this world whose hidden vectors are missing or stale for the current embeddings model. */
export function squireWaiting(d: Deps, w: string): SquireNote[] {
  const model = jobConfig(d, 'extra')?.model;
  if (!model) return [];
  const have = new Map(all<{ note_id: string; hash: string; model: string }>(d.db, 'SELECT note_id, hash, model FROM squire_vectors WHERE world_id = ? AND idx = 0', w).map((r) => [r.note_id, r]));
  return all<SquireNote & { account_id: string }>(d.db, `SELECT ${COLS}, account_id FROM squire_notes WHERE world_id = ? AND ${BOOK}`, w)
    .filter((n) => { const h = have.get(n.id); return !h || h.model !== model || h.hash !== hashOf(embedText(n)); });
}

const running = new Set<string>();
/** Embed what waits in this world (one batch). Returns how many entries were embedded. */
export async function embedSquireWaiting(d: Deps, w: string): Promise<number> {
  if (!hasJob(d, 'extra') || running.has(w)) return 0;
  const model = jobConfig(d, 'extra')!.model;
  const todo = squireWaiting(d, w) as (SquireNote & { account_id: string })[];
  if (!todo.length) return 0;
  running.add(w);
  try {
    let done = 0;
    for (let i = 0; i < todo.length; i += 16) {
      const part = todo.slice(i, i + 16);
      const chunks = part.map((n) => chunkText(embedText(n)).slice(0, 40));
      const flat = chunks.flat();
      if (!flat.length) continue;
      const vecs = await embed(d, flat, undefined, 'document');
      if (vecs.length !== flat.length) break;
      let k = 0;
      tx(d.db, () => {
        part.forEach((n, j) => {
          run(d.db, 'DELETE FROM squire_vectors WHERE note_id = ?', n.id);
          // Still there (not deleted while the model worked)?
          const alive = !!one(d.db, 'SELECT 1 FROM squire_notes WHERE id = ?', n.id);
          chunks[j].forEach((text, idx) => {
            const v = normalize(vecs[k++]);
            if (alive) run(d.db, 'INSERT INTO squire_vectors (note_id, world_id, account_id, idx, text, vec, model, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', n.id, w, n.account_id, idx, text, new Uint8Array(v.buffer), model, hashOf(embedText(n)));
          });
          if (alive) done++;
        });
      });
    }
    return done;
  } catch (e: any) {
    console.warn(`squire notebook: embedding waits (${e?.message ?? e})`);
    return 0;
  } finally { running.delete(w); }
}

/** A save during a game session is embedded right away; otherwise it waits for the session's end or a batch. */
function soon(d: Deps, w: string) {
  try { if (hasJob(d, 'extra') && worldInSession(d.db, w)) void embedSquireWaiting(d, w); } catch { /* no session tables */ }
}

/** After a session ends (recording stopped, table chat ended): one batch of what waited. Returns a stop function. */
export function startNotebookEmbedding(d: Deps): () => void {
  const off = d.hub.tap((w: string, type: string, data: any) => {
    if ((type === 'recording' && data?.on === false) || type === 'session-end') void embedSquireWaiting(d, w);
  });
  return typeof off === 'function' ? off : () => {};
}

// ---- finding entries for a question ----------------------------------------------------------------------------

const WORD = /[a-z0-9']{4,}/g;
const words = (s: string) => new Set(s.toLowerCase().match(WORD) ?? []);

/** Entries for a question: by words and (with vectors) by meaning, merged; the newest fill the rest. */
export async function findNotes(d: Deps, w: string, a: string, question: string, limit = 12): Promise<SquireNote[]> {
  const notes = listNotes(d.db, w, a);
  if (!notes.length) return [];
  const q = words(question);
  const byWords = notes.map((n) => ({ n, s: [...words(embedText(n))].filter((x) => q.has(x)).length })).filter((x) => x.s > 0).sort((x, y) => y.s - x.s).map((x) => x.n.id);
  let byMeaning: string[] = [];
  const vrows = question.trim() && hasJob(d, 'extra') ? all<{ note_id: string; vec: Uint8Array }>(d.db, 'SELECT note_id, vec FROM squire_vectors WHERE world_id = ? AND account_id = ? AND model = ?', w, a, jobConfig(d, 'extra')!.model) : [];
  if (vrows.length) {
    try {
      const got = await embed(d, [question.slice(0, 500)], undefined, 'query');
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
  const ranked = [...rrf([byWords, byMeaning]).entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k);
  const seen = new Set(ranked);
  const order = [...ranked, ...notes.map((n) => n.id).filter((k) => !seen.has(k))];
  const byId = new Map(notes.map((n) => [n.id, n]));
  return order.slice(0, limit).map((k) => byId.get(k)!).filter(Boolean);
}

/** The notebook for a prompt, within `max` characters: notes as lines, pages as their title and start. */
export async function notesPart(d: Deps, w: string, a: string, question = '', max = 1200): Promise<string> {
  const found = await findNotes(d, w, a, question, 20);
  const out: string[] = [];
  let used = 0;
  // The session prep comes first, whole up to half the room: it was made for exactly this.
  const prep = sessionCache(d.db, w, a);
  if (prep?.text.trim()) { const t = `Prepared for this session:\n${prep.text.trim().slice(0, Math.floor(max / 2))}`; out.push(t); used += t.length + 1; }
  for (const n of found) {
    const line = n.kind === 'page'
      ? `- Page "${n.folder ? `${n.folder}/` : ''}${n.title}" (${n.id}): ${n.text.replace(/\s+/g, ' ').slice(0, 300)}${n.text.length > 300 ? '…' : ''}`
      : `- ${n.text} (${n.updated_at.slice(0, 10)}, note ${n.id})`;
    if (used + line.length > max) break;
    out.push(line);
    used += line.length + 1;
  }
  return out.join('\n');
}
