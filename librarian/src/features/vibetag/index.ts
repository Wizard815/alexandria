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
//
// Step 2, tags (tags.ts; docs/MUSIC_TAGGER.md):
//   GET  /tags                       the tag list, each tag's fixes and whether it learned, when the world was tagged
//   POST /tags/run                   tag every heard track (Bard learns new tag words first)
//   POST /vocab  PUT|DELETE /vocab/:id   add, change or remove a tag
//   GET  /review?tag&state&q&offset&limit   tracks least sure first, with their tags
//   PUT  /review/:trackId/:tagId     { yes: true | false | null }  the GM's fix; the tag learns from it
//   GET  /review/:trackId/like       "Sounds like this": the 10 tracks that sound nearest
//   GET  /pack  POST /pack           export or import a tag pack (tags, learned heads, optionally the fixes)
// Step 3, picking by vibe (pick.ts):
//   GET|PUT /picker                  mode (auto, half, manual) and the signals
//   POST /pick                       { vibe?, tags?, mood?, area? }  the ranked picks, nothing plays
//   POST /offer                      the same, as a signal would: auto plays, half and manual show the GM a card
//   POST /suggestions/:id/play|skip|dismiss
// Step 4, genres from the web (lookup.ts):
//   GET|PUT /lookup                  on/off (on by default) and the GM's Discogs token; counts and the run going now
//   POST /lookup/run  { force? }     read every music file's tags or name and ask Wikidata (and Discogs) for genres
//   POST /lookup/stop
// Step 5, Spotify playlists (spotifylists.ts): song name, artist and playlist only, never seen by a model.
//   GET|PUT /spotify                 { source: library | spotify }  where the picker's music comes from
//   POST /spotify/playlists          { link, tags? }  approve a playlist and label it; PUT|DELETE /spotify/playlists/:id
//   POST /spotify/playlists/:id/sync read it again
//   GET  /spotify/songs?q&playlist   songs with their tags; PUT /spotify/songs/:songId/:tagId { yes }  the GM's song tag
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { requireGM } from '../../core/auth.ts';
import { HttpError, id as newId, now } from '../../core/util.ts';
import { hasJob, jobConfig, listenAudio, listenText, ModelUnavailable } from '../../core/ai.ts';
import { indexOf, setMoodElsewhere, setMoodFill, setMoodPicker } from '../sound/index.ts';
import { addHookRunner, removeHookRunner } from '../../core/hooks.ts';
import { partOffIn } from '../../core/worldaddons.ts';
import { ctx } from '../../routes/_shared.ts';
import { APPLY, MAYBE, MIN_NO, MIN_YES } from './learn.ts';
import { GROUPS } from './vocab.ts';
import { TAG_SCHEMA, checkGroup, headsView, modelOf, retag, reviewList, setLabel, slug, soundsLike, taggerSpots, tagsChanged, vocab, type TagState } from './tags.ts';
import { MODES, PICK_SCHEMA, SIGNALS, dismissSuggestion, notePlay, offer, openSuggestion, pickFor, pickOut, playSpotifyFor, playSuggestion, rankHere, saveSettings, settingsOf, skipSuggestion, suggestionView, usesSound, vibeOf } from './pick.ts';
import { exportPack, importPack } from './pack.ts';
import { DISCOGS_NOTICE, LOOKUP_SCHEMA, lookupCounts, lookupSettings, lookupTrack, saveLookupSettings, type LookupCounts } from './lookup.ts';
import { ALIASES } from './vocab.ts';
import { CORNERS } from '../sound/library.ts';
import { spotifyStatus } from '../sound/spotify.ts';
import { SPOTIFY_SCHEMA, addPlaylist, labelPlaylist, lookupSongs, playlists, removePlaylist, setSongTag, setSource, songList, songsOf, sourceOf, syncPlaylist } from './spotifylists.ts';
import type { Track } from '../sound/library.ts';
import { clipStarts, decodeClip, fileKey, meanUnit, probeDuration, toBlob } from './clips.ts';

const schema = TAG_SCHEMA + PICK_SCHEMA + LOOKUP_SCHEMA + SPOTIFY_SCHEMA + `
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
// Step 4: one web lookup at a time per server (the web sources ask for one request a second).
interface LookupRun { worldId: string; abort: AbortController; startedAt: string; finishedAt: string | null; state: 'running' | 'finished' | 'stopped' | 'failed'; error: string | null; counts: LookupCounts }
const lookups = new WeakMap<Deps, LookupRun>();

function startLookup(d: Deps, worldId: string, tracks: Track[], force: boolean) {
  const cur = lookups.get(d);
  if (cur?.state === 'running') throw new HttpError(409, 'A genre lookup is already running. Wait for it or stop it.');
  const s = lookupSettings(d, worldId);
  if (!s.on) throw new HttpError(400, 'Web lookup is off for this world. Turn it on first.');
  const gapMs = d.env.ALX_LOOKUP_GAP_MS !== undefined ? Number(d.env.ALX_LOOKUP_GAP_MS) : 1100;
  const songs = songsOf(d, worldId).length;
  const job: LookupRun = { worldId, abort: new AbortController(), startedAt: now(), finishedAt: null, state: 'running', error: null, counts: { total: tracks.length + songs, done: 0, found: 0, failed: 0, skipped: 0 } };
  lookups.set(d, job);
  // Scene and mood folder names are never read as an artist or album.
  const skip = new Set(['music', ...Object.keys(CORNERS), ...Object.keys(ALIASES), ...vocab(d, worldId, false).flatMap((t) => [t.id, t.name.toLowerCase()])]);
  const files = indexOf(d).files;
  (async () => {
    try {
      for (const t of tracks) {
        if (job.abort.signal.aborted) break;
        const f = files.get(t.id);
        if (!f) { job.counts.skipped++; continue; }
        const r = await lookupTrack(d, t, f.abs, { token: s.token, force, skip, gapMs, signal: job.abort.signal });
        job.counts.done++;
        if (!r.who.artist) job.counts.skipped++;
        if (r.found) job.counts.found++;
        if (r.failed) job.counts.failed++;
        if (r.asked) await new Promise((res) => setTimeout(res, gapMs));
      }
      // The approved Spotify playlists' songs: name and artist are search words; nothing of Spotify's goes to a model.
      if (songs && !job.abort.signal.aborted) await lookupSongs(d, worldId, { token: s.token, force, gapMs, signal: job.abort.signal, onSong: (found, failed) => { job.counts.done++; if (found) job.counts.found++; if (failed) job.counts.failed++; } });
      job.state = job.abort.signal.aborted ? 'stopped' : 'finished';
    } catch (e: any) {
      job.state = 'failed';
      job.error = String(e?.message ?? e).slice(0, 200);
    }
    job.finishedAt = now();
    // The new genres count at once, if the world was tagged before.
    try { if (modelOf(d) && one(d.db, 'SELECT 1 FROM vibetag_world WHERE world_id = ? AND tagged_at IS NOT NULL', worldId)) await retag(d, worldId); } catch { /* tag again by hand */ }
  })();
}
const lookupView = (j: LookupRun | undefined) => j && { state: j.state, startedAt: j.startedAt, finishedAt: j.finishedAt, error: j.error, ...j.counts };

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
    // Signals: a fight starting or ending, the party arriving in a town or leaving it.
    const signal = (w: string, name: string, why: string) => {
      try {
        if (partOffIn(d.db, w, 'vibetag') || !usesSound(d, w)) return;
        const s = settingsOf(d, w).signals[name];
        if (!s?.on) return;
        void offer(d, w, { vibe: s.vibe, mood: s.mood }, why, { urgent: !!SIGNALS[name].urgent }).catch(() => { /* a signal never breaks what sent it */ });
      } catch { /* ignore */ }
    };
    const fights = new Map<string, boolean>(all<{ world_id: string; active: number }>(d.db, 'SELECT world_id, active FROM combat').map((r) => [r.world_id, !!r.active]));
    const off = d.hub.tap((w, type, data: any) => {
      if (type === 'sound' && data?.channel === 'music' && data.action === 'play' && typeof data.id === 'string') { try { notePlay(d, w, data.id); } catch { /* ignore */ } }
      if (type === 'combat' && data && typeof data.active === 'boolean') {
        const was = fights.get(w) ?? false;
        fights.set(w, data.active);
        if (was !== data.active) signal(w, data.active ? 'combatStart' : 'combatEnd', data.active ? 'A fight started' : 'The fight ended');
      }
    });
    const runner = { arrived: (w: string, town: { name: string } | null) => signal(w, town ? 'arriveTown' : 'leaveTown', town ? `The party arrived in ${town.name}` : 'The party left town') };
    addHookRunner(d.db, runner);
    return () => { off(); removeHookRunner(d.db, runner); };
  },
  worldRoutes: (d: Deps) => {
    const r = Router({ mergeParams: true });
    // Sound asks the tagger for mood spots it lacks and for which track a mood or vibe plays (not in a world that
    // turned the tagger off).
    setMoodFill(d, (w, tracks) => (partOffIn(d.db, w, 'vibetag') ? new Map() : taggerSpots(d, w, tracks)));
    setMoodPicker(d, (w, ask, tracks, current) => (partOffIn(d.db, w, 'vibetag') ? null : pickFor(d, w, ask, tracks, current)));
    // With Spotify as the world's music source, play_music, cues and mood asks play a song on the GM's Spotify.
    setMoodElsewhere(d, (w, ask) => (partOffIn(d.db, w, 'vibetag') || sourceOf(d, w) !== 'spotify' ? Promise.resolve(null) : playSpotifyFor(d, w, ask)));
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

    // ---- step 4: genres from the web ----------------------------------------------------------------------------------
    r.get('/lookup', requireGM, (_req, res) => {
      const w = ctx(res).world.id;
      const s = lookupSettings(d, w);
      const files = indexOf(d).files;
      const keys = music().map((t) => files.get(t.id)?.abs).filter((x): x is string => !!x).map(fileKey);
      const j = lookups.get(d);
      res.json({ on: s.on, discogs: s.discogs, discogsNotice: DISCOGS_NOTICE, counts: lookupCounts(d, keys), running: j?.worldId === w || j?.state === 'running' ? lookupView(j) : null });
    });
    r.put('/lookup', requireGM, (req, res) => res.json(saveLookupSettings(d, ctx(res).world.id, req.body ?? {})));
    r.post('/lookup/run', requireGM, (req, res) => {
      const m = music();
      if (!m.length) throw new HttpError(400, 'The music library is empty. Put music in the music folder first.');
      startLookup(d, ctx(res).world.id, m, req.body?.force === true);
      res.status(202).json(lookupView(lookups.get(d)));
    });
    r.post('/lookup/stop', requireGM, (_req, res) => {
      const j = lookups.get(d);
      if (j?.state === 'running') j.abort.abort();
      res.json({ stopped: j?.state === 'running' });
    });

    // ---- step 5: Spotify playlists (song name, artist and playlist only) ------------------------------------------
    const spotifyView = (w: string) => ({ source: sourceOf(d, w), connected: spotifyStatus(d, w).connected, playlists: playlists(d, w), songs: songsOf(d, w).length });
    r.get('/spotify', requireGM, (_req, res) => res.json(spotifyView(wid(res))));
    r.put('/spotify', requireGM, (req, res) => { setSource(d, wid(res), req.body?.source); res.json(spotifyView(wid(res))); });
    r.post('/spotify/playlists', requireGM, async (req, res) => { await addPlaylist(d, wid(res), req.body?.link, req.body?.tags ?? []); res.status(201).json(spotifyView(wid(res))); });
    r.put('/spotify/playlists/:id', requireGM, (req, res) => { labelPlaylist(d, wid(res), String(req.params.id), req.body?.tags); res.json(spotifyView(wid(res))); });
    r.post('/spotify/playlists/:id/sync', requireGM, async (req, res) => {
      const w = wid(res);
      if (!playlists(d, w).some((p) => p.id === req.params.id)) throw new HttpError(404, 'That playlist is not approved here');
      await syncPlaylist(d, w, String(req.params.id));
      res.json(spotifyView(w));
    });
    r.delete('/spotify/playlists/:id', requireGM, (req, res) => { removePlaylist(d, wid(res), String(req.params.id)); res.json(spotifyView(wid(res))); });
    r.get('/spotify/songs', requireGM, (req, res) => {
      const q = req.query as Record<string, string | undefined>;
      const offset = Math.max(0, Number(q.offset ?? 0) || 0);
      const limit = Math.min(100, Math.max(1, Number(q.limit ?? 30) || 30));
      res.json(songList(d, wid(res), { q: q.q?.slice(0, 100), playlist: q.playlist, offset, limit }));
    });
    r.put('/spotify/songs/:songId/:tagId', requireGM, async (req, res) => {
      const yes = req.body?.yes;
      if (yes !== true && yes !== false && yes !== null) throw new HttpError(400, 'yes must be true, false or null');
      await setSongTag(d, wid(res), String(req.params.songId), String(req.params.tagId), yes);
      res.json({ ok: true });
    });

    // ---- step 2: tags -------------------------------------------------------------------------------------------
    const wid = (res: any): string => ctx(res).world.id;
    const tagsView = (w: string) => {
      const row = one<any>(d.db, 'SELECT tagged_at, tagged_model FROM vibetag_world WHERE world_id = ?', w);
      const model = modelOf(d);
      return {
        model, taggedAt: row?.tagged_at ?? null, stale: !!model && row?.tagged_model !== model,
        groups: GROUPS, thresholds: { apply: APPLY, maybe: MAYBE, learnAt: { yes: MIN_YES, no: MIN_NO } },
        vocab: vocab(d, w, false), heads: headsView(d, w),
      };
    };
    r.get('/tags', requireGM, (_req, res) => res.json(tagsView(wid(res))));
    r.post('/tags/run', requireGM, async (_req, res) => {
      const out = await retag(d, wid(res), { train: true });
      res.json({ ...out, ...tagsView(wid(res)) });
    });
    // A changed tag is tagged again at once when Bard can learn its words; else on the next "Tag the library".
    const retagOne = async (w: string, id: string) => {
      try { await retag(d, w, { only: [id], train: true }); return null; } catch (e: any) { return String(e?.message ?? e); }
    };
    const field = (v: unknown, f: string, max: number) => {
      if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${f} is needed`);
      if (v.length > max) throw new HttpError(400, `${f} is at most ${max} characters`);
      return v.trim();
    };
    r.post('/vocab', requireGM, async (req, res) => {
      const w = wid(res);
      const all_ = vocab(d, w, false);
      const group = checkGroup(req.body?.group);
      const name = field(req.body?.name, 'name', 40);
      const prompt = req.body?.prompt === undefined ? `${name.toLowerCase()} music` : field(req.body.prompt, 'prompt', 200);
      const parent = req.body?.parent ? String(req.body.parent) : null;
      if (parent && !all_.some((t) => t.id === parent && t.group === 'category')) throw new HttpError(400, 'parent must be a category tag');
      if (all_.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'There is a tag with that name already');
      let id = slug(name);
      for (let n = 2; all_.some((t) => t.id === id); n++) id = `${slug(name)}-${n}`;
      const pos = (one<{ p: number }>(d.db, 'SELECT MAX(pos) AS p FROM sound_vocab WHERE world_id = ?', w)?.p ?? 0) + 1;
      run(d.db, 'INSERT INTO sound_vocab (world_id, id, grp, name, prompt, parent, shipped, on_, pos) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?)', w, id, group, name, prompt, parent, pos);
      const note = modelOf(d) ? await retagOne(w, id) : null;
      res.status(201).json({ tag: vocab(d, w, false).find((t) => t.id === id), ...(note ? { note } : {}) });
    });
    r.put('/vocab/:id', requireGM, async (req, res) => {
      const w = wid(res);
      const cur = vocab(d, w, false).find((t) => t.id === String(req.params.id));
      if (!cur) throw new HttpError(404, 'Tag not found');
      const name = req.body?.name === undefined ? cur.name : field(req.body.name, 'name', 40);
      const prompt = req.body?.prompt === undefined ? cur.prompt : field(req.body.prompt, 'prompt', 200);
      const on = req.body?.on === undefined ? cur.on : !!req.body.on;
      run(d.db, 'UPDATE sound_vocab SET name = ?, prompt = ?, on_ = ? WHERE world_id = ? AND id = ?', name, prompt, on ? 1 : 0, w, cur.id);
      tagsChanged(w);
      const note = on && modelOf(d) && (prompt !== cur.prompt || !cur.on) ? await retagOne(w, cur.id) : null;
      res.json({ tag: vocab(d, w, false).find((t) => t.id === cur.id), ...(note ? { note } : {}) });
    });
    r.delete('/vocab/:id', requireGM, (req, res) => {
      const w = wid(res);
      const cur = vocab(d, w, false).find((t) => t.id === String(req.params.id));
      if (!cur) throw new HttpError(404, 'Tag not found');
      tx(d.db, () => {
        // A shipped tag is turned off (so it does not come back); the GM's own goes, with its fixes.
        if (cur.shipped) run(d.db, 'UPDATE sound_vocab SET on_ = 0 WHERE world_id = ? AND id = ?', w, cur.id);
        else {
          run(d.db, 'DELETE FROM sound_vocab WHERE world_id = ? AND id = ?', w, cur.id);
          run(d.db, 'DELETE FROM sound_labels WHERE world_id = ? AND tag_id = ?', w, cur.id);
          run(d.db, 'UPDATE sound_vocab SET parent = NULL WHERE world_id = ? AND parent = ?', w, cur.id);
        }
        run(d.db, 'DELETE FROM sound_tags WHERE world_id = ? AND tag_id = ?', w, cur.id);
        run(d.db, 'DELETE FROM sound_heads WHERE world_id = ? AND tag_id = ?', w, cur.id);
      });
      tagsChanged(w);
      res.json({ ok: true, removed: cur.shipped ? 'off' : 'deleted' });
    });

    r.get('/review', requireGM, (req, res) => {
      const lim = req.query.limit === undefined ? 30 : Number(req.query.limit);
      const off = req.query.offset === undefined ? 0 : Number(req.query.offset);
      if (!Number.isInteger(lim) || lim < 1 || lim > 200) throw new HttpError(400, 'limit must be 1 to 200');
      if (!Number.isInteger(off) || off < 0) throw new HttpError(400, 'offset must be 0 or more');
      const state = req.query.state ? String(req.query.state) : undefined;
      if (state && !['on', 'maybe', 'off'].includes(state)) throw new HttpError(400, 'state must be on, maybe or off');
      res.json(reviewList(d, wid(res), { tag: req.query.tag ? String(req.query.tag) : undefined, state: state as TagState | undefined, q: req.query.q ? String(req.query.q).slice(0, 100) : undefined, offset: off, limit: lim }));
    });
    r.put('/review/:trackId/:tagId', requireGM, async (req, res) => {
      const yes = req.body?.yes;
      if (yes !== true && yes !== false && yes !== null) throw new HttpError(400, 'yes must be true, false or null');
      const w = wid(res);
      await setLabel(d, w, String(req.params.trackId), String(req.params.tagId), yes);
      const one_ = reviewList(d, w, { offset: 0, limit: 100000 }).tracks.find((t) => t.id === String(req.params.trackId));
      res.json({ track: one_ ?? null, head: headsView(d, w).find((h) => h.id === String(req.params.tagId)) });
    });
    r.get('/review/:trackId/like', requireGM, (req, res) => res.json(soundsLike(d, wid(res), String(req.params.trackId))));

    r.get('/pack', requireGM, (req, res) => {
      res.setHeader('Content-Disposition', 'attachment; filename="music-tags.alxtags.json"');
      res.json(exportPack(d, wid(res), { labels: req.query.labels === '1' || req.query.labels === 'true' }));
    });
    r.post('/pack', requireGM, async (req, res) => res.json(await importPack(d, wid(res), req.body)));

    // ---- step 3: picking by vibe ----------------------------------------------------------------------------------
    const askOf = (b: any) => {
      const vibe = b?.vibe === undefined || b.vibe === null ? null : field(b.vibe, 'vibe', 200);
      const tags = b?.tags === undefined ? [] : Array.isArray(b.tags) && b.tags.length <= 20 && b.tags.every((t: unknown) => typeof t === 'string') ? b.tags as string[] : (() => { throw new HttpError(400, 'tags must be a list of up to 20 tag ids'); })();
      const mood = b?.mood === undefined || b.mood === null || b.mood === '' ? null : String(b.mood);
      const area = b?.area ? String(b.area).slice(0, 120) : undefined;
      if (!vibe && !tags.length && !mood) throw new HttpError(400, 'Give a vibe, tags or a mood');
      return { vibe, tags, mood, area };
    };
    const pickerView = (w: string) => {
      const s = settingsOf(d, w);
      return { mode: s.mode, modes: MODES, signals: Object.fromEntries(Object.entries(s.signals).map(([k, v]) => [k, { ...v, label: SIGNALS[k].label }])), suggestion: suggestionView(d, openSuggestion(d, w)) };
    };
    r.get('/picker', requireGM, (_req, res) => res.json(pickerView(wid(res))));
    r.put('/picker', requireGM, (req, res) => { saveSettings(d, wid(res), req.body); res.json(pickerView(wid(res))); });
    r.post('/pick', requireGM, async (req, res) => {
      const w = wid(res);
      const ask = askOf(req.body);
      const lim = req.body?.limit === undefined ? 5 : Number(req.body.limit);
      if (!Number.isInteger(lim) || lim < 1 || lim > 50) throw new HttpError(400, 'limit must be 1 to 50');
      const v = vibeOf(vocab(d, w), ask);
      const picks = await rankHere(d, w, v, { limit: lim });
      res.json({ vibe: v, picks: picks.map(pickOut) });
    });
    r.post('/offer', requireGM, async (req, res) => {
      const mode = req.body?.mode === undefined ? undefined : String(req.body.mode);
      if (mode !== undefined && !(MODES as readonly string[]).includes(mode)) throw new HttpError(400, `mode must be one of ${MODES.join(', ')}`);
      const why = req.body?.why ? String(req.body.why).slice(0, 120) : 'The GM asked what fits now';
      res.json(await offer(d, wid(res), askOf(req.body), why, { urgent: !!req.body?.urgent, mode: mode as any }));
    });
    const trackIdOf = (b: any) => (b?.trackId === undefined ? undefined : String(b.trackId));
    r.post('/suggestions/:id/play', requireGM, async (req, res) => res.json(await playSuggestion(d, wid(res), String(req.params.id), trackIdOf(req.body))));
    r.post('/suggestions/:id/skip', requireGM, (req, res) => res.json({ suggestion: skipSuggestion(d, wid(res), String(req.params.id), trackIdOf(req.body)) }));
    r.post('/suggestions/:id/dismiss', requireGM, (req, res) => { dismissSuggestion(d, wid(res), String(req.params.id)); res.json({ ok: true }); });
    return r;
  },
};

export default feature;
