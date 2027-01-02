// One fast pass over a whole world: embed every page that is waiting, then
// read every page that is waiting into the story bible. Started after a first
// import (a crawl), a re-embed or a story bible rebuild, and by
// POST /worlds/:w/search/build, instead of leaving the backlog to the small
// background ticks (25 pages every 20 s, 3 pages every 30 s during sessions).
//
// It is a job (Admin > Jobs lists it with a progress bar, it can be stopped, a
// restart starts it again where it left off: every page and fact it finished is
// already stored). Its model calls go in at background priority, so the Game
// Master's own requests still go first, and it is as wide as the models allow
// (search/batching.ts). The background ticks keep handling small edits.
//
// Nobody has to ask for it: when a world has a backlog of at least
// ALX_EMBED_BULK_AT copies (40 by default) waiting for the embeddings model, the
// background tick starts this build instead of reading a few pages a tick. That
// covers the first embeddings model ever set, a new world, and any import
// (Open5e books, library files, a source sync), not only a crawl.
import type { Deps } from '../../app.ts';
import { hasJob, withPriority } from '../../core/ai.ts';
import { bibleCoverage } from '../bible/assemble.ts';
import { type BibleJob, bibleRunning, forgetFailures, revectorFacts, syncBible } from '../bible/extract.ts';
import { embeddingBacklog, embeddingCoverage, syncEmbeddings } from './embeddings.ts';
import { VEC_SCOPES } from './scopes.ts';

export const BULK_KIND = 'index-build';
/** bibleVectors: give the story bible facts that have no vector one (after a new embeddings model, or facts read before any was set); the facts are kept. */
/** bibleJob: which model job reads the story bible pages (unset: the story bible's own). */
export interface BulkWhat { embeddings?: boolean; bible?: boolean; bibleVectors?: boolean; bibleJob?: BibleJob }
export interface BulkResult { bibleVectors?: number; embeddings?: { pages: number; chunks: number; error?: string }; bible?: { pages: number; facts: number; skipped?: string } }

const waitingBible = (d: Deps, worldId: string) => { const c = bibleCoverage(d, worldId); return VEC_SCOPES.reduce((n, s) => n + c.scopes[s].pending, 0); };

/** Is a bulk build running for this world? */
export const bulkRunning = (d: Deps, worldId: string) => d.jobs.running(BULK_KIND, worldId);

/** A backlog of at least this many waiting copies is read as one bulk build, not a few pages a tick. */
export const bulkAt = (d: Deps): number => { const n = Number(d.env.ALX_EMBED_BULK_AT); return Number.isFinite(n) && n >= 1 ? Math.round(n) : 40; };

/** Story bible facts of a world with no vector yet. */
export const factsWithoutVectors = (d: Deps, worldId: string): number => {
  try { return Number((d.db.prepare('SELECT count(*) AS n FROM bible_facts WHERE world_id = ? AND vec IS NULL').get(worldId) as any)?.n ?? 0); } catch { return 0; }
};

// A build that stopped on a model error is not started again by the tick every 20 seconds: the wait doubles, 1 to 30 minutes.
const cooldown = new Map<string, { until: number; fails: number }>();
const noteOutcome = (worldId: string, failed: boolean) => {
  if (!failed) { cooldown.delete(worldId); return; }
  const fails = (cooldown.get(worldId)?.fails ?? 0) + 1;
  cooldown.set(worldId, { fails, until: Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** (fails - 1)) });
};
/** Tests: forget the waits after failed builds. */
export const forgetBulkCooldown = () => cooldown.clear();

/**
 * The tick's check, per world: when enough is waiting for the embeddings model (a new world, a first embeddings model,
 * a big import), start one bulk build for it. True when one runs for this world now (started here or already running),
 * so the tick leaves that world to it.
 */
export function startBulkIfBacklog(d: Deps, worldId: string): boolean {
  if (bulkRunning(d, worldId)) return true;
  if (!hasJob(d, 'extra') || (cooldown.get(worldId)?.until ?? 0) > Date.now()) return false;
  const at = bulkAt(d);
  const pages = embeddingBacklog(d, worldId, at) >= at;
  const facts = factsWithoutVectors(d, worldId) >= at;
  if (!pages && !facts) return false;
  return startBulkBuild(d, worldId, { embeddings: pages, bibleVectors: facts });
}

/**
 * Start a bulk build of one world in the background. False when one is already
 * running for it, or when no model is set for anything asked for.
 */
export function startBulkBuild(d: Deps, worldId: string, what: BulkWhat = { embeddings: true, bible: true }): boolean {
  const emb = !!what.embeddings && hasJob(d, 'extra');
  const bibleJob = what.bibleJob ?? 'bible';
  const bib = !!what.bible && hasJob(d, bibleJob);
  const vec = !!what.bibleVectors && hasJob(d, 'extra');
  if ((!emb && !bib && !vec) || bulkRunning(d, worldId)) return false;
  void runBulkBuild(d, worldId, { embeddings: emb, bible: bib, bibleVectors: vec, ...(bibleJob === 'night' ? { bibleJob } : {}) }).then((r) => noteOutcome(worldId, !!r.embeddings?.error || (vec && factsWithoutVectors(d, worldId) >= bulkAt(d))), () => noteOutcome(worldId, true));
  return true;
}

/** The bulk build itself, as a tracked job. Resolves when it is done or stopped. */
export function runBulkBuild(d: Deps, worldId: string, what: BulkWhat): Promise<BulkResult> {
  const title = what.embeddings && what.bible ? 'Indexing the world (embeddings and story bible)' : what.embeddings ? 'Indexing the world (embeddings)' : what.bible ? 'Reading the world into the story bible' : 'Indexing the world (story bible vectors)';
  return d.jobs.track({ kind: BULK_KIND, title, worldId, resume: { worldId, embeddings: !!what.embeddings, bible: !!what.bible, bibleVectors: !!what.bibleVectors, ...(what.bibleJob ? { bibleJob: what.bibleJob } : {}) } }, (job) => withPriority(0, async () => {
    const out: BulkResult = {};
    if (what.bibleVectors && hasJob(d, 'extra')) {
      out.bibleVectors = await revectorFacts(d, worldId, job.signal, (n, total) => job.progress(n, total, `Story bible: new vectors for ${n} of ${total} facts (the facts are kept)`));
    }
    if (what.embeddings && hasJob(d, 'extra')) {
      const e = (out.embeddings = { pages: 0, chunks: 0 } as NonNullable<BulkResult['embeddings']>);
      const total = embeddingCoverage(d, worldId).progress.pending;
      const say = () => job.progress(e.pages, Math.max(total, e.pages), `Embeddings: ${e.pages} of ${Math.max(total, e.pages)} page copies`);
      say();
      // One pass reads everything waiting; another only when pages changed while it ran.
      for (let round = 0; round < 5 && !job.signal.aborted; round++) {
        const p0 = e.pages;
        const c0 = e.chunks;
        const r = await syncEmbeddings(d, { maxPages: 1_000_000, worldId, signal: job.signal, onPage: (x) => { e.pages = p0 + x.pages; e.chunks = c0 + x.embedded; say(); } });
        e.pages = p0 + r.pages;
        e.chunks = c0 + r.embedded;
        if (r.error) { e.error = r.error; break; }
        if (!r.remaining || r.pages === 0) break;
      }
    }
    const bibleJob = what.bibleJob ?? 'bible';
    if (what.bible && hasJob(d, bibleJob) && !job.signal.aborted) {
      const b = (out.bible = { pages: 0, facts: 0 } as NonNullable<BulkResult['bible']>);
      // A page that failed earlier gets its chances again in a build someone asked for.
      forgetFailures();
      const total = waitingBible(d, worldId);
      const say = () => job.progress(b.pages, Math.max(total, b.pages), `Story bible: ${b.pages} of ${Math.max(total, b.pages)} page copies, ${b.facts} facts`);
      say();
      for (let round = 0; round < 5 && !job.signal.aborted; round++) {
        // The background reader may hold this world for a moment: wait for it to let go.
        for (let i = 0; i < 120 && bibleRunning(d, worldId) && !job.signal.aborted; i++) await new Promise((r) => setTimeout(r, 500));
        const p0 = b.pages;
        const f0 = b.facts;
        const r = await syncBible(d, { maxPages: 1_000_000, worldId, job: bibleJob, signal: job.signal, onPage: (x) => { b.pages = p0 + x.pages; b.facts = f0 + x.facts; say(); } });
        b.pages = p0 + r.pages;
        b.facts = f0 + r.facts;
        if (r.skipped) { b.skipped = r.skipped; if (r.skipped !== 'already running') break; continue; }
        if (!r.remaining || r.pages === 0) break;
      }
      say();
    }
    return out;
  }));
}
