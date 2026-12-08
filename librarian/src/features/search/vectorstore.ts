// Where chunk vectors live. Today: SQLite (search_chunks), brute-force cosine in
// memory. The interface is small on purpose so another backend (a vector
// database service) can be added later without touching the callers: they only
// ask for the rows of one (world, scope) and write one page at a time.
//
// Permissions are not this layer's job: callers pick the scopes (scopes.ts) and
// check hits against the pages table.
import { type DB, all, one, run, tx } from '../../core/db.ts';
import type { VecScope } from './scopes.ts';

export interface VectorRow { page: string; idx: number; text: string; v: Float32Array }
export interface PageState { updatedAt: string; sig: number; model: string; hash: string | null }

export interface VectorStore {
  /** Every vector of one scope of one world (cached until the rows change). */
  rows(worldId: string, scope: VecScope): VectorRow[];
  /** Replace all of a page's vectors in one scope, and record what they were made from. */
  replacePage(worldId: string, pageId: string, scope: VecScope, chunks: { text: string; v: Float32Array }[], state: PageState): void;
  /** replacePage for many pages in one transaction (a bulk build writes a whole request's pages at once). `keep` runs inside it, per page, and false skips that page. */
  replacePages(items: { worldId: string; pageId: string; scope: VecScope; chunks: { text: string; v: Float32Array }[]; state: PageState }[], keep?: (i: number) => boolean): boolean[];
  /** Delete a page's vectors (one scope, or every scope). */
  deletePage(pageId: string, scope?: VecScope): void;
  /** Delete every vector of a world (re-embed). */
  deleteWorld(worldId: string): void;
  counts(worldId: string): Record<VecScope, number>;
}

/**
 * The rows of one scope packed for a fast scan: every vector of one length back to back in one shared buffer, and for
 * each row the index of its page. The rows' own vectors then become views into that buffer, so a world's vectors are
 * held once (before, the packed copy doubled them), and a worker thread can scan the same memory without a copy.
 * Built once per rows array (so it follows the rows cache) and per vector length.
 */
export interface Packed { dim: number; mat: Float32Array; rowPage: Int32Array; pages: string[]; rows: VectorRow[] }
const packs = new WeakMap<VectorRow[], Map<number, Packed>>();
export function packRows(rows: VectorRow[], dim: number): Packed {
  let byDim = packs.get(rows);
  if (!byDim) { byDim = new Map(); packs.set(rows, byDim); }
  const hit = byDim.get(dim);
  if (hit) return hit;
  const keep = rows.filter((r) => r.v.length === dim);
  const mat = new Float32Array(new SharedArrayBuffer(Math.max(1, keep.length * dim) * 4));
  const rowPage = new Int32Array(new SharedArrayBuffer(Math.max(1, keep.length) * 4));
  const pageIdx = new Map<string, number>();
  const pages: string[] = [];
  keep.forEach((r, i) => {
    mat.set(r.v, i * dim);
    r.v = mat.subarray(i * dim, (i + 1) * dim);
    let p = pageIdx.get(r.page);
    if (p === undefined) { p = pages.length; pages.push(r.page); pageIdx.set(r.page, p); }
    rowPage[i] = p;
  });
  const out = { dim, mat, rowPage, pages, rows: keep };
  byDim.set(dim, out);
  return out;
}

/** Best similarity and row per page (bestRow -1: no chunk of that page reached `min`). Shared by the inline scan and the worker. */
export function scanArrays(mat: Float32Array, rowPage: Int32Array, n: number, dim: number, nPages: number, qv: Float32Array, min: number): { bestSim: Float32Array; bestRow: Int32Array } {
  const bestSim = new Float32Array(nPages).fill(-2);
  const bestRow = new Int32Array(nPages).fill(-1);
  const d4 = dim - (dim % 4);
  for (let r = 0, off = 0; r < n; r++, off += dim) {
    let a = 0, b = 0, c = 0, e = 0, i = 0;
    for (; i < d4; i += 4) { a += qv[i] * mat[off + i]; b += qv[i + 1] * mat[off + i + 1]; c += qv[i + 2] * mat[off + i + 2]; e += qv[i + 3] * mat[off + i + 3]; }
    let dot = a + b + c + e;
    for (; i < dim; i++) dot += qv[i] * mat[off + i];
    if (dot < min) continue;
    const p = rowPage[r];
    if (dot > bestSim[p]) { bestSim[p] = dot; bestRow[p] = r; }
  }
  return { bestSim, bestRow };
}

const hitsOf = (pk: Packed, bestSim: Float32Array, bestRow: Int32Array, allow?: (page: string) => boolean) => {
  const out: { page: string; sim: number; text: string }[] = [];
  for (let p = 0; p < pk.pages.length; p++) if (bestRow[p] >= 0 && (!allow || allow(pk.pages[p]))) out.push({ page: pk.pages[p], sim: bestSim[p], text: pk.rows[bestRow[p]].text });
  return out;
};

/**
 * Best chunk per page at or above `min` similarity (vectors are normalized, so the dot product is the cosine).
 * One pass over one packed array, unrolled by four.
 */
export function scanBest(pk: Packed, qv: Float32Array, min: number, allow?: (page: string) => boolean): { page: string; sim: number; text: string }[] {
  const { bestSim, bestRow } = scanArrays(pk.mat, pk.rowPage, pk.rows.length, pk.dim, pk.pages.length, qv, min);
  return hitsOf(pk, bestSim, bestRow, allow);
}

/**
 * The same scan, on a worker thread when the scope is big (ALX_VECTOR_WORKER_AT numbers, rows x length, default 4M:
 * about 5,000 chunks of 768). A 3,000-page world's scan took 25-40 ms, and on the main thread that stalls every other
 * request; the worker reads the shared buffer, so nothing is copied. Small scopes, or a worker that fails, scan inline.
 */
type Slot = { w: import('node:worker_threads').Worker; out: Map<number, (r: { bestSim: Float32Array; bestRow: Int32Array } | null) => void> };
/** Two workers (one on a 2-core box): several players searching at once are not lined up behind one scan. */
const POOL = Math.max(1, Math.min(2, (globalThis as any).navigator?.hardwareConcurrency ? (globalThis as any).navigator.hardwareConcurrency - 1 : 2));
const pool: Slot[] = [];
let workerBroken = false;
let seq = 0;
async function scanWorker(): Promise<Slot | null> {
  if (workerBroken) return null;
  if (pool.length < POOL) {
    try {
      const { Worker } = await import('node:worker_threads');
      const w = new Worker(new URL('./scanworker.ts', import.meta.url));
      const slot: Slot = { w, out: new Map() };
      w.on('message', (m: any) => { const f = slot.out.get(m.id); slot.out.delete(m.id); if (!slot.out.size) w.unref(); f?.(m.err ? null : { bestSim: m.bestSim, bestRow: m.bestRow }); });
      const fail = () => { workerBroken = true; for (const s of pool.splice(0)) { for (const f of s.out.values()) f(null); s.out.clear(); void s.w.terminate(); } };
      w.on('error', fail);
      w.on('exit', fail);
      // Held only while a scan is out (ref below), so an idle worker never keeps the process alive. Listeners re-ref it: unref after them.
      w.unref();
      pool.push(slot);
    } catch { workerBroken = true; }
  }
  // The least busy worker.
  return pool.length ? pool.reduce((a, b) => (b.out.size < a.out.size ? b : a)) : null;
}
export async function scanBestAsync(pk: Packed, qv: Float32Array, min: number, allow?: (page: string) => boolean, workerAt = 4_000_000): Promise<{ page: string; sim: number; text: string }[]> {
  if (pk.rows.length * pk.dim < workerAt) return scanBest(pk, qv, min, allow);
  const slot = await scanWorker();
  if (!slot) return scanBest(pk, qv, min, allow);
  const id = ++seq;
  const got = await new Promise<{ bestSim: Float32Array; bestRow: Int32Array } | null>((res) => {
    slot.out.set(id, res);
    slot.w.ref();
    slot.w.postMessage({ id, mat: pk.mat, rowPage: pk.rowPage, n: pk.rows.length, dim: pk.dim, nPages: pk.pages.length, qv, min });
  });
  return got ? hitsOf(pk, got.bestSim, got.bestRow, allow) : scanBest(pk, qv, min, allow);
}

export const normalize = (v: number[]): Float32Array => {
  const f = new Float32Array(v.length);
  let n = 0;
  for (let i = 0; i < v.length; i++) { f[i] = v[i]; n += v[i] * v[i]; }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < f.length; i++) f[i] /= n;
  return f;
};
const toBlob = (f: Float32Array) => new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
const fromBlob = (b: Uint8Array): Float32Array => {
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer);
};
export { toBlob, fromBlob };

class SqliteVectorStore implements VectorStore {
  db: DB;
  cache = new Map<string, { stamp: string; n: number; max: number; sum: number; rows: VectorRow[] }>();
  constructor(db: DB) { this.db = db; }

  rows(worldId: string, scope: VecScope): VectorRow[] {
    const st = one<any>(this.db, 'SELECT count(*) AS n, coalesce(max(id), 0) AS m, coalesce(sum(id), 0) AS s FROM search_chunks WHERE world_id = ? AND scope = ?', worldId, scope)!;
    const n = Number(st.n), max = Number(st.m), sum = Number(st.s);
    const key = `${worldId}|${scope}`;
    const hit = this.cache.get(key);
    if (hit && hit.n === n && hit.max === max && hit.sum === sum) return hit.rows;
    // Only rows that have a state row: chunks cut under an older level scheme or left without state are never read.
    const select = `SELECT c.id, c.page_id, c.idx, c.text, c.vec FROM search_chunks c JOIN search_chunk_state s ON s.page_id = c.page_id AND s.scope = c.scope
      WHERE c.world_id = ? AND c.scope = ? ${scope === 'gm' ? "AND s.model LIKE '%|lv1'" : ''}`;
    const toRow = (r: any): VectorRow & { id: number } => ({ id: Number(r.id), page: r.page_id as string, idx: Number(r.idx), text: r.text as string, v: fromBlob(r.vec) });
    // While pages are being embedded the rows only grow: read just the new ones (ids above the newest held) and check the totals add up.
    // Anything else (a page re-embedded, rows deleted) reads the scope again.
    if (hit && hit.rows.length && max > hit.max && n >= hit.n) {
      const added = all<any>(this.db, `${select} AND c.id > ? ORDER BY c.page_id, c.idx`, worldId, scope, hit.max).map(toRow);
      const addedSum = added.reduce((a, r) => a + r.id, 0);
      if (n === hit.n + added.length && sum === hit.sum + addedSum) {
        const rows = hit.rows.concat(added);
        this.cache.set(key, { stamp: '', n, max, sum, rows });
        if (rows.length) packRows(rows, rows[0].v.length);
        return rows;
      }
    }
    const rows = all<any>(this.db, `${select} ORDER BY c.page_id, c.idx`, worldId, scope).map(toRow);
    this.cache.set(key, { stamp: '', n, max, sum, rows });
    // Packed at once: the rows' vectors become views into one shared buffer (held once, scanned by the worker).
    if (rows.length) packRows(rows, rows[0].v.length);
    return rows;
  }

  replacePage(worldId: string, pageId: string, scope: VecScope, chunks: { text: string; v: Float32Array }[], st: PageState) {
    this.replacePages([{ worldId, pageId, scope, chunks, state: st }]);
  }

  replacePages(items: { worldId: string; pageId: string; scope: VecScope; chunks: { text: string; v: Float32Array }[]; state: PageState }[], keep?: (i: number) => boolean): boolean[] {
    const wrote = items.map(() => false);
    if (!items.length) return wrote;
    const del = this.db.prepare('DELETE FROM search_chunks WHERE page_id = ? AND scope = ?');
    const ins = this.db.prepare('INSERT INTO search_chunks (world_id, page_id, scope, idx, text, vec) VALUES (?, ?, ?, ?, ?, ?)');
    const state = this.db.prepare(`INSERT INTO search_chunk_state (page_id, scope, world_id, updated_at, sig, model, hash) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (page_id, scope) DO UPDATE SET updated_at = excluded.updated_at, sig = excluded.sig, model = excluded.model, world_id = excluded.world_id, hash = excluded.hash`);
    tx(this.db, () => {
      items.forEach((it, n) => {
        if (keep && !keep(n)) return;
        del.run(it.pageId, it.scope);
        it.chunks.forEach((c, i) => ins.run(it.worldId, it.pageId, it.scope, i, c.text, toBlob(c.v)));
        state.run(it.pageId, it.scope, it.worldId, it.state.updatedAt, it.state.sig, it.state.model, it.state.hash);
        wrote[n] = true;
      });
    });
    return wrote;
  }

  deletePage(pageId: string, scope?: VecScope) {
    tx(this.db, () => {
      run(this.db, `DELETE FROM search_chunks WHERE page_id = ? ${scope ? 'AND scope = ?' : ''}`, pageId, ...(scope ? [scope] : []));
      run(this.db, `DELETE FROM search_chunk_state WHERE page_id = ? ${scope ? 'AND scope = ?' : ''}`, pageId, ...(scope ? [scope] : []));
    });
  }

  deleteWorld(worldId: string) {
    tx(this.db, () => {
      run(this.db, 'DELETE FROM search_chunks WHERE world_id = ?', worldId);
      run(this.db, 'DELETE FROM search_chunk_state WHERE world_id = ?', worldId);
    });
  }

  counts(worldId: string): Record<VecScope, number> {
    const out: Record<VecScope, number> = { gm: 0, broker: 0, party: 0, lifted: 0 };
    for (const r of all<any>(this.db, 'SELECT scope, count(*) AS n FROM search_chunks WHERE world_id = ? GROUP BY scope', worldId)) if (r.scope in out) out[r.scope as VecScope] = Number(r.n);
    return out;
  }
}

const stores = new WeakMap<DB, VectorStore>();
/** The vector store of a database. */
export function vectorStore(db: DB): VectorStore {
  let s = stores.get(db);
  if (!s) { s = new SqliteVectorStore(db); stores.set(db, s); }
  return s;
}

/** Forget the vectors held in memory (they are read again from the database when next needed): for a memory squeeze. */
export function dropVectorCaches(db: DB) {
  const s = stores.get(db) as SqliteVectorStore | undefined;
  s?.cache.clear();
}
