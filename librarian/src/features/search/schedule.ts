// When the background model work may run, so it does not add up calls all day:
//
//   embedRuns  (world setting, like the story bible's bibleRuns)
//     session  embeddings run while a game session runs in that world (the default)
//     always   whenever pages are waiting (the old behaviour)
//     off      never by itself
//
// Outside a session nothing is sent. What came in meanwhile (a source sync, an edit) waits and goes in one batch:
//   - when the session ends (recording stopped, or the table chat's session ended)
//   - once a day at `modelsDaily` (world setting, "HH:MM" server time, default 04:00; "off" for never)
//   - when the GM presses "Update now" (POST /search/catch-up) or "Refresh world"
// The daily batch alone reads the story bible with the small "night" model job when few pages changed: at most
// `modelsBigAt` pages (world setting, default 40). More than that, or no night model set: the story bible's model.
// A batch is one bulk build (bulkbuild.ts) of only what waits, and stops when that is done. With nothing waiting it
// makes no call at all. The story bible joins the batch unless its bibleRuns is off; embeddings unless embedRuns is off.
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import type { DB } from '../../core/db.ts';
import { featureSetting } from '../../core/policy.ts';
import { hasJob } from '../../core/ai.ts';
import { now } from '../../core/util.ts';
import { bibleRuns, worldInSession } from '../bible/when.ts';
import { bibleCoverage } from '../bible/assemble.ts';
import { embeddingCoverage } from './embeddings.ts';
import { bulkRunning, factsWithoutVectors, startBulkBuild } from './bulkbuild.ts';

export const EMBED_RUNS = ['session', 'always', 'off'] as const;
export type EmbedRuns = (typeof EMBED_RUNS)[number];
export const DAILY_DEFAULT = '04:00';
/** Most changed pages the daily batch still gives the small model. */
export const BIG_AT_DEFAULT = 40;

export const SCHEDULE_SCHEMA = `
CREATE TABLE IF NOT EXISTS model_batches (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  last_daily TEXT,
  last_at TEXT,
  last_reason TEXT,
  last_what TEXT
);`;

const settingsOf = (db: DB, worldId: string): Record<string, unknown> | null => {
  const row = one<{ settings: string }>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId);
  if (!row) return null;
  try { return JSON.parse(row.settings || '{}'); } catch { return {}; }
};

export function embedRuns(db: DB, worldId: string): EmbedRuns {
  const s = settingsOf(db, worldId);
  if (!s) return 'off';
  const v = featureSetting<EmbedRuns>(s as any, 'embedRuns');
  return EMBED_RUNS.includes(v as EmbedRuns) ? v : 'session';
}

/** May the background tick embed this world's waiting pages now? */
export function mayEmbed(db: DB, worldId: string, at = Date.now()): boolean {
  const when = embedRuns(db, worldId);
  return when === 'always' || (when === 'session' && worldInSession(db, worldId, at));
}

/** The daily batch time ("HH:MM", server time), or null when it is off. */
export function dailyAt(db: DB, worldId: string): string | null {
  const s = settingsOf(db, worldId);
  if (!s) return null;
  const v = String(featureSetting<string>(s as any, 'modelsDaily') ?? DAILY_DEFAULT).trim();
  if (/^off$/i.test(v)) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v);
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : DAILY_DEFAULT;
}

/** The world's `modelsBigAt`: above this many changed pages the daily batch uses the story bible's own model. */
export function bigAt(db: DB, worldId: string): number {
  const s = settingsOf(db, worldId);
  const n = Number(s ? featureSetting<number>(s as any, 'modelsBigAt') ?? BIG_AT_DEFAULT : BIG_AT_DEFAULT);
  return Number.isInteger(n) && n >= 0 ? n : BIG_AT_DEFAULT;
}

/** Pages (not copies) the story bible has still to read. */
function changedPages(d: Deps, worldId: string): number {
  const p = bibleCoverage(d, worldId).pages;
  return Math.max(0, p.eligible - p.indexed);
}

const localDay = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
const localHm = (t: Date) => `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;

/** Is this world's daily batch due (its time has passed today and it has not run today)? */
export function dailyDue(db: DB, worldId: string, at = new Date()): boolean {
  const when = dailyAt(db, worldId);
  if (!when || localHm(at) < when) return false;
  const last = one<{ last_daily: string | null }>(db, 'SELECT last_daily FROM model_batches WHERE world_id = ?', worldId)?.last_daily;
  return last !== localDay(at);
}

export interface Waiting { embeddings: number; bible: number; factVectors: number }
/** What a batch would send now (page copies to embed, page copies for the story bible to read, facts without a vector). */
export function waiting(d: Deps, worldId: string): Waiting {
  const out: Waiting = { embeddings: 0, bible: 0, factVectors: 0 };
  if (hasJob(d, 'extra') && embedRuns(d.db, worldId) !== 'off') {
    try { out.embeddings = embeddingCoverage(d, worldId).progress.pending ?? 0; } catch { /* no search tables */ }
    try { out.factVectors = factsWithoutVectors(d, worldId); } catch { /* no bible tables */ }
  }
  if ((hasJob(d, 'bible') || hasJob(d, 'night')) && bibleRuns(d.db, worldId) !== 'off') {
    try { out.bible = Object.values(bibleCoverage(d, worldId).scopes).reduce((n, s) => n + s.pending, 0); } catch { /* no bible tables */ }
  }
  return out;
}

export interface BatchResult { started: boolean; reason: string; waiting: Waiting; note?: string }

/** One batch of whatever waits, as a bulk build. Nothing waiting: nothing is sent. */
export function catchUp(d: Deps, worldId: string, reason: 'session ended' | 'daily' | 'manual'): BatchResult {
  const w = waiting(d, worldId);
  const note = (what: string) => run(d.db, `INSERT INTO model_batches (world_id, last_at, last_reason, last_what) VALUES (?, ?, ?, ?)
    ON CONFLICT (world_id) DO UPDATE SET last_at = excluded.last_at, last_reason = excluded.last_reason, last_what = excluded.last_what`, worldId, now(), reason, what);
  if (bulkRunning(d, worldId)) return { started: false, reason, waiting: w, note: 'A batch is already running' };
  if (!w.embeddings && !w.bible && !w.factVectors) { note('nothing waited'); return { started: false, reason, waiting: w, note: 'Nothing is waiting' }; }
  // A quiet night: the small model reads the few pages that changed, and the big one stays unloaded.
  const small = reason === 'daily' && w.bible > 0 && hasJob(d, 'night') && changedPages(d, worldId) <= bigAt(d.db, worldId);
  const bibleJob = small ? 'night' : 'bible';
  const bible = w.bible > 0 && hasJob(d, bibleJob);
  const started = startBulkBuild(d, worldId, { embeddings: w.embeddings > 0, bible, bibleVectors: w.factVectors > 0, bibleJob });
  if (started) note([w.embeddings && `${w.embeddings} page copies to embed`, bible && `${w.bible} for the story bible${small ? ' (small model)' : ''}`, w.factVectors && `${w.factVectors} fact vectors`].filter(Boolean).join(', '));
  return { started, reason, waiting: w };
}

/** What the GM sees: the settings, what waits, the last batch and the next daily one. */
export function scheduleStatus(d: Deps, worldId: string) {
  const last = one<any>(d.db, 'SELECT * FROM model_batches WHERE world_id = ?', worldId);
  return {
    embedRuns: embedRuns(d.db, worldId), bibleRuns: bibleRuns(d.db, worldId), daily: dailyAt(d.db, worldId), inSession: worldInSession(d.db, worldId),
    running: bulkRunning(d, worldId), waiting: waiting(d, worldId),
    last: last?.last_at ? { at: last.last_at, reason: last.last_reason, what: last.last_what } : null,
  };
}

/** The session-closed hook (the GM approved the recap, sessionlog/closing.ts) and the daily clock. Returns a stop function. */
export function startSchedule(d: Deps): () => void {
  const ended = (worldId: string) => { try { if (!worldInSession(d.db, worldId)) catchUp(d, worldId, 'session ended'); } catch (e) { console.error('models: after-session batch failed', (e as any)?.message ?? e); } };
  const untap = d.hub.tap((worldId, type, data: any) => {
    if (type === 'session-closed') ended(worldId);
  });
  const daily = setInterval(() => {
    const at = new Date();
    for (const w of all<{ id: string }>(d.db, 'SELECT id FROM worlds')) {
      try {
        if (!dailyDue(d.db, w.id, at)) continue;
        run(d.db, `INSERT INTO model_batches (world_id, last_daily) VALUES (?, ?) ON CONFLICT (world_id) DO UPDATE SET last_daily = excluded.last_daily`, w.id, localDay(at));
        catchUp(d, w.id, 'daily');
      } catch (e) { console.error('models: daily batch failed', (e as any)?.message ?? e); }
    }
  }, 60_000);
  daily.unref?.();
  return () => { clearInterval(daily); if (typeof untap === 'function') untap(); };
}
