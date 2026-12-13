// Music tagger (vibetag), a plugin of Sound. Step 1 of the plan: Bard (the 'listen' model job, a CLAP model in the
// bard/ service) listens to the music library and its vectors are kept, so tagging, the review page and the picker
// (later steps) never listen to a track twice. Also a timing run, so a GM knows how long a whole library takes.
//
// The music library is the server's (ALX_DATA_DIR/music), not one world's, so the vectors are too. Any GM may start a
// run; only one runs at a time.
//
//   GET  /api/worlds/:w/vibetag/status   Bard set or not, library and listened counts, the run going now, the last runs
//   POST /api/worlds/:w/vibetag/time     { count?: 1..200 = 50 }  listen to that many tracks again and time it
//   POST /api/worlds/:w/vibetag/listen   { limit? }               listen to every track Bard has not heard yet
//   POST /api/worlds/:w/vibetag/stop
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { requireGM } from '../../core/auth.ts';
import { HttpError, id as newId, now } from '../../core/util.ts';
import { hasJob, jobConfig, listenAudio, listenText, ModelUnavailable } from '../../core/ai.ts';
import { indexOf } from '../sound/index.ts';
import type { Track } from '../sound/library.ts';
import { clipStarts, decodeClip, fileKey, meanUnit, probeDuration, toBlob } from './clips.ts';

const schema = `
-- What Bard heard: one vector per clip (clip_at = where it starts, in seconds) and the track's mean (clip_at = -1).
CREATE TABLE IF NOT EXISTS sound_vectors (
  file_key TEXT NOT NULL, model TEXT NOT NULL, clip_at REAL NOT NULL, dims INTEGER NOT NULL, vec BLOB NOT NULL,
  PRIMARY KEY (file_key, model, clip_at)
);
-- One row per file Bard listened to (or failed to), per model.
CREATE TABLE IF NOT EXISTS sound_listened (
  file_key TEXT NOT NULL, model TEXT NOT NULL, path TEXT NOT NULL, duration REAL, clips INTEGER NOT NULL DEFAULT 0,
  decode_ms INTEGER NOT NULL DEFAULT 0, model_ms INTEGER NOT NULL DEFAULT 0, error TEXT, at TEXT NOT NULL,
  PRIMARY KEY (file_key, model)
);
CREATE INDEX IF NOT EXISTS sound_listened_path ON sound_listened (path);
-- Listening and timing runs, newest last.
CREATE TABLE IF NOT EXISTS vibetag_runs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL, finished_at TEXT,
  state TEXT NOT NULL, total INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0, clips INTEGER NOT NULL DEFAULT 0, decode_ms INTEGER NOT NULL DEFAULT 0,
  model_ms INTEGER NOT NULL DEFAULT 0, warm_ms INTEGER NOT NULL DEFAULT 0, library INTEGER NOT NULL DEFAULT 0,
  errors TEXT NOT NULL DEFAULT '[]', by_account TEXT
);
`;

type Kind = 'listen' | 'time';
interface Live { id: string; kind: Kind; abort: AbortController }
const live = new WeakMap<Deps, Live>();

const NO_BARD = 'Bard is not set up. Start the bard service and set the Bard (listen) model under Admin → Models.';

/** The run as the page shows it. */
function runView(r: any, libraryNow: number) {
  if (!r) return null;
  const heard = r.done;
  const perTrackMs = heard ? Math.round((r.decode_ms + r.model_ms) / heard) : null;
  const perClipMs = r.clips ? Math.round(r.model_ms / r.clips) : null;
  return {
    id: r.id, kind: r.kind, model: r.model, state: r.state, startedAt: r.started_at, finishedAt: r.finished_at,
    total: r.total, done: r.done, cached: r.cached, failed: r.failed, clips: r.clips,
    decodeMs: r.decode_ms, modelMs: r.model_ms, warmMs: r.warm_ms,
    perTrackMs, perClipMs,
    // How long the whole library would take at this speed (a timing run's answer).
    libraryTracks: r.library || libraryNow,
    wholeLibraryMs: perTrackMs === null ? null : perTrackMs * (r.library || libraryNow),
    errors: JSON.parse(r.errors || '[]'),
  };
}

const listenedCount = (d: Deps, model: string, paths: Set<string>) =>
  all<{ path: string }>(d.db, 'SELECT path FROM sound_listened WHERE model = ? AND error IS NULL', model).filter((r) => paths.has(r.path)).length;

/** Listen to one track: cut its clips, send them to Bard, keep the vectors. */
async function listenOne(d: Deps, t: Track, abs: string, model: string, force: boolean, signal: AbortSignal) {
  const key = fileKey(abs);
  if (!force && one(d.db, 'SELECT 1 FROM sound_listened WHERE file_key = ? AND model = ? AND error IS NULL', key, model)) return { cached: true as const };
  const t0 = performance.now();
  const duration = t.duration ?? (await probeDuration(abs, d.env));
  const starts = clipStarts(duration);
  const clips: Float32Array[] = [];
  for (const s of starts) clips.push(await decodeClip(abs, s, d.env, signal));
  const decodeMs = Math.round(performance.now() - t0);
  const t1 = performance.now();
  const heard = await listenAudio(d, clips, signal);
  const modelMs = Math.round(performance.now() - t1);
  tx(d.db, () => {
    run(d.db, 'DELETE FROM sound_vectors WHERE file_key = ? AND model = ?', key, model);
    starts.forEach((s, i) => run(d.db, 'INSERT INTO sound_vectors (file_key, model, clip_at, dims, vec) VALUES (?, ?, ?, ?, ?)', key, model, s, heard.vectors[i].length, toBlob(heard.vectors[i])));
    const mean = meanUnit(heard.vectors);
    run(d.db, 'INSERT INTO sound_vectors (file_key, model, clip_at, dims, vec) VALUES (?, ?, -1, ?, ?)', key, model, mean.length, toBlob(mean));
    run(d.db, `INSERT INTO sound_listened (file_key, model, path, duration, clips, decode_ms, model_ms, error, at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(file_key, model) DO UPDATE SET path = excluded.path, duration = excluded.duration, clips = excluded.clips, decode_ms = excluded.decode_ms, model_ms = excluded.model_ms, error = NULL, at = excluded.at`,
      key, model, t.path, duration, clips.length, decodeMs, modelMs, now());
  });
  return { cached: false as const, clips: clips.length, decodeMs, modelMs };
}

/** Pick n tracks spread over the library (every k-th one, so each folder is in the sample). */
export function sample<T>(list: T[], n: number): T[] {
  if (list.length <= n) return [...list];
  const step = list.length / n;
  return Array.from({ length: n }, (_, i) => list[Math.floor(i * step)]);
}

/** Start a run in the background. Throws 409 when one is going, 400 when Bard is not set. */
function startRun(d: Deps, kind: Kind, tracks: Track[], force: boolean, accountId: string | null, libraryNow: number) {
  if (live.get(d)) throw new HttpError(409, 'Bard is already listening. Wait for it to finish or stop it.');
  if (!hasJob(d, 'listen')) throw new HttpError(400, NO_BARD);
  const id = newId();
  const abort = new AbortController();
  live.set(d, { id, kind, abort });
  run(d.db, 'INSERT INTO vibetag_runs (id, kind, started_at, state, total, library, by_account) VALUES (?, ?, ?, ?, ?, ?, ?)', id, kind, now(), 'warming', tracks.length, libraryNow, accountId);
  const files = indexOf(d).files;
  const errors: { path: string; error: string }[] = [];
  const bump = (sql: string, ...p: unknown[]) => run(d.db, `UPDATE vibetag_runs SET ${sql} WHERE id = ?`, ...p, id);
  (async () => {
    try {
      // Warm up first (loads, or downloads, the model) and learn its full name, so loading is not counted per track.
      const w0 = performance.now();
      const { model } = await listenText(d, ['music'], abort.signal);
      bump('model = ?, warm_ms = ?, state = ?', model, Math.round(performance.now() - w0), 'listening');
      for (const t of tracks) {
        if (abort.signal.aborted) break;
        const f = files.get(t.id);
        if (!f) { bump('failed = failed + 1'); continue; }
        try {
          const r = await listenOne(d, t, f.abs, model, force, abort.signal);
          if (r.cached) bump('cached = cached + 1');
          else bump('done = done + 1, clips = clips + ?, decode_ms = decode_ms + ?, model_ms = model_ms + ?', r.clips, r.decodeMs, r.modelMs);
        } catch (e: any) {
          if (abort.signal.aborted) break;
          const msg = String(e?.message ?? e).slice(0, 200);
          if (errors.length < 5) errors.push({ path: t.path, error: msg });
          bump('failed = failed + 1, errors = ?', JSON.stringify(errors));
          try {
            run(d.db, `INSERT INTO sound_listened (file_key, model, path, error, at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(file_key, model) DO UPDATE SET error = excluded.error, at = excluded.at`, fileKey(f.abs), model, t.path, msg, now());
          } catch { /* the file itself is gone */ }
          // Bard itself is down: stop rather than fail every track.
          if (e instanceof ModelUnavailable) break;
        }
      }
      bump('state = ?, finished_at = ?', abort.signal.aborted ? 'stopped' : 'finished', now());
    } catch (e: any) {
      errors.push({ path: '', error: String(e?.message ?? e).slice(0, 200) });
      bump('state = ?, finished_at = ?, errors = ?', abort.signal.aborted ? 'stopped' : 'failed', now(), JSON.stringify(errors));
    } finally {
      if (live.get(d)?.id === id) live.delete(d);
    }
  })();
  return id;
}

const feature: Feature = {
  id: 'vibetag',
  schema,
  worldMount: 'vibetag',
  start: (d) => {
    // A run cut off by a restart is marked as stopped.
    run(d.db, "UPDATE vibetag_runs SET state = 'stopped', finished_at = ? WHERE state IN ('warming', 'listening')", now());
  },
  worldRoutes: (d: Deps) => {
    const r = Router({ mergeParams: true });
    const music = () => indexOf(d).music;
    const accountOf = (res: any): string | null => res.locals?.auth?.account?.id ?? null;
    const lastOf = (kind: Kind, n: number) => runView(one(d.db, 'SELECT * FROM vibetag_runs WHERE kind = ? ORDER BY started_at DESC, rowid DESC LIMIT 1', kind), n);

    r.get('/status', requireGM, (_req, res) => {
      const m = music();
      const c = jobConfig(d, 'listen');
      const cur = live.get(d);
      const curRow = cur ? one<any>(d.db, 'SELECT * FROM vibetag_runs WHERE id = ?', cur.id) : null;
      const lastModel = one<{ model: string }>(d.db, "SELECT model FROM vibetag_runs WHERE model <> '' ORDER BY started_at DESC, rowid DESC LIMIT 1")?.model ?? '';
      res.json({
        bard: { set: !!c, model: c?.model ?? null, heardAs: lastModel || null, note: c ? null : NO_BARD },
        library: { tracks: m.length, listened: lastModel ? listenedCount(d, lastModel, new Set(m.map((t) => t.path))) : 0 },
        running: curRow ? runView(curRow, m.length) : null,
        last: { time: lastOf('time', m.length), listen: lastOf('listen', m.length) },
      });
    });

    r.post('/time', requireGM, (req, res) => {
      const n = req.body?.count === undefined ? 50 : Number(req.body.count);
      if (!Number.isInteger(n) || n < 1 || n > 200) throw new HttpError(400, 'count must be 1 to 200');
      const m = music();
      if (!m.length) throw new HttpError(400, 'The music library is empty. Put music in the music folder first.');
      // A timing run listens again even to tracks heard before, so the time is real.
      const id = startRun(d, 'time', sample(m, n), true, accountOf(res), m.length);
      res.status(202).json({ id });
    });

    r.post('/listen', requireGM, (req, res) => {
      const limit = req.body?.limit === undefined ? null : Number(req.body.limit);
      if (limit !== null && (!Number.isInteger(limit) || limit < 1)) throw new HttpError(400, 'limit must be a whole number above 0');
      const m = music();
      if (!m.length) throw new HttpError(400, 'The music library is empty. Put music in the music folder first.');
      const id = startRun(d, 'listen', limit ? m.slice(0, limit) : m, false, accountOf(res), m.length);
      res.status(202).json({ id });
    });

    r.post('/stop', requireGM, (_req, res) => {
      const cur = live.get(d);
      if (cur) cur.abort.abort();
      res.json({ stopped: !!cur });
    });
    return r;
  },
};

export default feature;
