// Sound (PLAN §5): the music, ambience and effects libraries on the gateway,
// the GM's sound board, players' own on/off switches, and Spotify.
//
// Live event `sound`: { channel: 'music'|'ambience'|'sfx'|'voice', action:
// 'play'|'stop'|'set', url, volume, loop, fadeMs, target: 'table'|'players'|
// 'both', at, ... }. The GM's page plays what is aimed at the table; a
// player's device plays what is aimed at players on channels it switched on.
import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { one, all, run } from '../../core/db.ts';
import { requireGM } from '../../core/auth.ts';
import { HttpError, id as newId, now, oneOf, str } from '../../core/util.ts';
import { ctx, isGM, me, names } from '../../routes/_shared.ts';
import { gmOnly } from '../../core/events.ts';
import { MIME, sniff, serveFile } from './files.ts';
import { scan, withOverrides, nearest, nearestLayer, libraryHint, CORNERS, type Index, type Track } from './library.ts';
import { sendSound, TARGETS, toPlayers, type Target } from './send.ts';
import * as spotify from './spotify.ts';
import { mintTicket, readTicket } from '../../core/ticket.ts';

const schema = `
CREATE TABLE IF NOT EXISTS sound_moods (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL,
  PRIMARY KEY (world_id, track_id)
);
CREATE TABLE IF NOT EXISTS sound_scenes (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL, area TEXT NOT NULL DEFAULT '', layers TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sound_pads (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  label TEXT NOT NULL, file TEXT NOT NULL, bank TEXT NOT NULL DEFAULT 'general',
  volume REAL NOT NULL DEFAULT 0.8, loop INTEGER NOT NULL DEFAULT 0, key TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT 'table', created_at TEXT NOT NULL
);
-- What is playing now, for a device that joins late.
CREATE TABLE IF NOT EXISTS sound_state (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  music TEXT, ambience TEXT, updated_at TEXT
);
-- Files players may fetch: what is playing, or was sent to devices.
CREATE TABLE IF NOT EXISTS sound_allowed (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, file_id TEXT NOT NULL, expires_at TEXT,
  PRIMARY KEY (world_id, kind, file_id)
);
CREATE TABLE IF NOT EXISTS sound_listeners (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL, device TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
  music INTEGER NOT NULL DEFAULT 0, ambience INTEGER NOT NULL DEFAULT 0, sfx INTEGER NOT NULL DEFAULT 0,
  vol_music REAL NOT NULL DEFAULT 0.8, vol_ambience REAL NOT NULL DEFAULT 0.6, vol_sfx REAL NOT NULL DEFAULT 0.8,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id, device)
);
CREATE TABLE IF NOT EXISTS sound_spotify (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  client_id TEXT, refresh_token TEXT, access_token TEXT, expires_at INTEGER,
  events TEXT NOT NULL DEFAULT '{}', pending TEXT
);
`;

const KINDS = ['music', 'ambience', 'sfx'] as const;
type Kind = (typeof KINDS)[number];
const SFX_EXPIRY_MS = 15 * 60_000;
const UPLOAD_LIMIT: Record<string, number> = { sfx: 10 * 1024 * 1024, ambience: 25 * 1024 * 1024 };

const vol = (v: unknown, field: string, dflt: number) => {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new HttpError(400, `${field} must be from 0 to 1`);
  return Math.round(n * 100) / 100;
};
const fade = (v: unknown, dflt: number) => {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 30_000) throw new HttpError(400, 'fadeMs must be from 0 to 30000');
  return Math.round(n);
};
const target = (v: unknown, dflt: Target): Target => oneOf(v, 'target', TARGETS, dflt);
const spot = (v: unknown, f: string) => {
  const n = Number(v);
  if (v === null || v === '' || v === undefined || !Number.isFinite(n) || n < 0 || n > 1) throw new HttpError(400, `${f} must be from 0 to 1`);
  return n;
};
const cleanName = (v: unknown, f: string) => {
  const s = str(v, f, { max: 60 }).trim().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').trim();
  if (!s || s.startsWith('.')) throw new HttpError(400, `${f} needs letters or numbers`);
  return s;
};

// One index per app, rescanned on demand or after a minute.
const indexes = new WeakMap<Deps, Index>();
export function indexOf(d: Deps, force = false): Index {
  let i = indexes.get(d);
  if (force || !i || Date.now() - i.scannedAt > 60_000) { i = scan(d.dataDir); indexes.set(d, i); }
  return i;
}

// Plugins of Sound (the music tagger) can fill in mood spots for tracks that have none and choose which track a mood
// plays. Sound never imports them: they register here.
type MoodFill = (worldId: string, tracks: Track[]) => Map<string, { x: number; y: number }>;
/** Pick a track for a mood spot and/or a vibe in words ("tense forest"). Null: no opinion (the nearest track plays). */
export type MoodPicker = (worldId: string, ask: { spot: { x: number; y: number } | null; vibe: string | null; area?: string }, tracks: Track[], current: string | null) => Promise<Track | null> | Track | null;
const fills = new WeakMap<Deps, MoodFill>();
const pickers = new WeakMap<Deps, MoodPicker>();
export const setMoodFill = (d: Deps, fn: MoodFill | null) => { if (fn) fills.set(d, fn); else fills.delete(d); };
export const setMoodPicker = (d: Deps, fn: MoodPicker | null) => { if (fn) pickers.set(d, fn); else pickers.delete(d); };
/** A plugin that plays the world's music somewhere else (the music tagger with Spotify as the source) answers a mood or
 *  vibe ask itself; null means "not mine", and the library plays as usual. */
export type MoodElsewhere = (worldId: string, ask: { spot: { x: number; y: number } | null; vibe: string | null; area?: string }) => Promise<Record<string, unknown> | null>;
const elsewhere = new WeakMap<Deps, MoodElsewhere>();
export const setMoodElsewhere = (d: Deps, fn: MoodElsewhere | null) => { if (fn) elsewhere.set(d, fn); else elsewhere.delete(d); };

/** The world's music: the GM's own spots first, then moods.yaml and folder names, then the tagger's guess (src 'tagger'). */
export function musicTracks(d: Deps, worldId: string): Track[] {
  const over = new Map(all<any>(d.db, 'SELECT track_id, x, y FROM sound_moods WHERE world_id = ?', worldId).map((m) => [m.track_id, { x: m.x, y: m.y }]));
  const list = withOverrides(indexOf(d).music, over);
  const fill = fills.get(d);
  if (!fill || list.every((t) => t.mood)) return list;
  let spots: Map<string, { x: number; y: number }>;
  try { spots = fill(worldId, list.filter((t) => !t.mood)); } catch { return list; }
  return list.map((t) => (!t.mood && spots.has(t.id) ? { ...t, mood: { ...spots.get(t.id)!, src: 'tagger' as const } } : t));
}

/** What is playing on the music channel now (the sound_state row), or null. */
export function currentMusic(d: Deps, worldId: string): any {
  const s = one<any>(d.db, 'SELECT music FROM sound_state WHERE world_id = ?', worldId);
  return s?.music ? JSON.parse(s.music) : null;
}

/** Play a track on the music channel (the same as the board's Play): allows it for players if aimed at them, keeps it as what is playing, sends the event. */
export function playMusicTrack(d: Deps, worldId: string, t: Track, o: { volume: number; fadeMs: number; target: Target }) {
  const ev = {
    channel: 'music' as const, action: 'play' as const, url: `/api/worlds/${worldId}/sound/file/music/${t.id}`, volume: o.volume, loop: true, fadeMs: o.fadeMs, target: o.target,
    id: t.id, title: t.title,
  };
  run(d.db, 'DELETE FROM sound_allowed WHERE world_id = ? AND kind = ?', worldId, 'music');
  if (toPlayers(o.target)) run(d.db, 'INSERT OR REPLACE INTO sound_allowed (world_id, kind, file_id, expires_at) VALUES (?, ?, ?, NULL)', worldId, 'music', t.id);
  run(d.db, 'INSERT OR IGNORE INTO sound_state (world_id) VALUES (?)', worldId);
  run(d.db, 'UPDATE sound_state SET music = ?, updated_at = ? WHERE world_id = ?', JSON.stringify({ ...ev, at: now() }), now(), worldId);
  return sendSound(d, worldId, ev);
}

/** What to tell the GM about who can hear music aimed at players. */
export function musicHearing(d: Deps, worldId: string, t: Target): { playersHearing?: number; note?: string } {
  if (!toPlayers(t)) return {};
  const n = listeningPlayers(d, worldId, 'music');
  return n ? { playersHearing: n } : { playersHearing: 0, note: NO_ONE };
}

/** What the sound library really holds, as a sentence the sound tools carry (the moods that have a track, the music areas, the ambience layer kinds). */
export function soundHint(d: Deps, worldId: string): string {
  return libraryHint(indexOf(d), musicTracks(d, worldId));
}

/** How many players have the sound channel switched on (the GM's own devices do not count). */
function listeningPlayers(d: Deps, worldId: string, channel: 'music' | 'ambience' | 'sfx'): number {
  const col = channel;
  return one<{ n: number }>(d.db, `SELECT COUNT(DISTINCT l.account_id) AS n FROM sound_listeners l JOIN members m ON m.account_id = l.account_id AND m.world_id = l.world_id WHERE l.world_id = ? AND m.role <> 'gm' AND l.${col} = 1`, worldId)?.n ?? 0;
}
const NO_ONE = 'No player has "Allow sound" switched on, so players will not hear this. Tell the GM.';

/** May this person fetch this file now? A GM: any file. A player: only what is playing for them or was sent to devices. */
function fileFor(d: Deps, worldId: string, gm: boolean, kind: string, fid: string) {
  const f = indexOf(d).files.get(fid);
  if (!f || f.kind !== kind) return null;
  if (!gm && !one(d.db, 'SELECT 1 FROM sound_allowed WHERE world_id = ? AND kind = ? AND file_id = ? AND (expires_at IS NULL OR expires_at > ?)', worldId, kind, fid, now())) return null;
  return f;
}

const feature: Feature = {
  id: 'sound',
  schema,
  worldMount: 'sound',
  dataDirs: ['music', 'ambience', 'sfx'],
  // Audio tags play from /api/media/sound/<ticket> (see ticket.ts).
  appRoutes: (app, d) => {
    app.get('/api/media/sound/:ticket', (req, res) => {
      const t = readTicket(String(req.params.ticket));
      const m = t && one<{ role: string }>(d.db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', t.w, t.a);
      const f = t && m && fileFor(d, t.w, m.role === 'gm', t.k, t.f);
      if (!f) throw new HttpError(404, 'File not found');
      serveFile(req, res, f.abs, f.mime);
    });
  },
  mcpTools: [
    { name: 'list_sound_library', gmOnly: true, description: "GM: what the sound board can play: music tracks (id, area, mood spot), ambience layers, sound effects (id, bank, name), the mood corners and the saved scenes and pads.", props: {}, call: () => ({ method: 'GET', path: '/sound/library' }) },
    { name: 'list_sound_scenes', gmOnly: true, description: 'GM: the saved ambience scenes (name, layers) and the sound pads.', props: {}, call: () => ({ method: 'GET', path: '/sound/scenes' }) },
    { name: 'get_sound_now', description: 'What music and ambience are playing now (a player sees only what is aimed at players). For the GM it also says how many players have each sound channel on.', props: {}, call: () => ({ method: 'GET', path: '/sound/now' }) },
    {
      name: 'play_music', write: true,
      description: "GM: play background music. If the result has a note that no player has Allow sound on, tell the GM. Give a mood (calm, tense, sneaky or combat: the nearest track plays, in the area if given), a vibe in a few words (e.g. tense forest exploration, or tavern folk; with the music tagger on it picks by tags, else it plays by mood; when the world plays music from Spotify, the song plays on the GM's Spotify and players do not hear it), or a trackId from list_sound_library. target: table (the GM's device, default), players or both.",
      props: { mood: { type: 'string', enum: ['calm', 'tense', 'sneaky', 'combat'] }, vibe: { type: 'string', description: 'A few words: what the scene is, its mood, where it is' }, area: { type: 'string', description: 'Music folder, e.g. dungeon' }, trackId: { type: 'string' }, volume: { type: 'number', description: '0 to 1' }, fadeMs: { type: 'integer' }, target: { type: 'string', enum: [...TARGETS] } },
      call: (a) => (a.trackId ? { method: 'POST', path: '/sound/music/play', body: { trackId: a.trackId, volume: a.volume, fadeMs: a.fadeMs, target: a.target } } : { method: 'POST', path: '/sound/music/mood', body: { mood: a.mood ?? (a.vibe ? undefined : 'calm'), vibe: a.vibe, area: a.area, volume: a.volume, fadeMs: a.fadeMs, target: a.target } }),
    },
    { name: 'stop_music', write: true, description: 'GM: fade out the background music.', props: { fadeMs: { type: 'integer' } }, call: (a) => ({ method: 'POST', path: '/sound/music/stop', body: { fadeMs: a.fadeMs } }) },
    {
      name: 'play_ambience', write: true,
      description: "GM: set the ambience. Give a saved scene (name or id) or layers [{kind: 'rain', volume: 0.4}] (the kinds are listed in list_sound_library; an unknown kind plays the nearest). With neither, the ambience stops. If the result has a note that no player has Allow sound on, tell the GM.",
      props: { scene: { type: 'string', description: 'Saved scene name or id' }, layers: { type: 'array', items: { type: 'object' } }, fadeMs: { type: 'integer' }, target: { type: 'string', enum: [...TARGETS] } },
      call: (a) => (a.scene || a.layers?.length ? { method: 'POST', path: '/sound/ambience/scene', body: { scene: a.scene, layers: a.layers, fadeMs: a.fadeMs, target: a.target } } : { method: 'POST', path: '/sound/ambience/stop', body: { fadeMs: a.fadeMs, target: a.target } }),
    },
    {
      name: 'play_sfx', write: true,
      description: 'GM: play a sound effect: a pad (padId), a sound effect id, or a name (the first effect whose name contains it, e.g. "creak").',
      props: { padId: { type: 'string' }, id: { type: 'string' }, name: { type: 'string' }, volume: { type: 'number' }, target: { type: 'string', enum: [...TARGETS] } },
      call: (a) => ({ method: 'POST', path: '/sound/sfx/play', body: { padId: a.padId, id: a.id, name: a.name, volume: a.volume, target: a.target } }),
    },
  ],
  worldRoutes: (d: Deps) => {
    const r = Router({ mergeParams: true });
    const { db } = d;
    const idx = (force = false): Index => indexOf(d, force);
    const wid = (res: express.Response) => ctx(res).world.id;
    const url = (res: express.Response, kind: Kind, fid: string) => `/api/worlds/${wid(res)}/sound/file/${kind}/${fid}`;
    const tracks = (worldId: string): Track[] => musicTracks(d, worldId);
    const getState = (worldId: string) => {
      const s = one<any>(db, 'SELECT * FROM sound_state WHERE world_id = ?', worldId);
      return { music: s?.music ? JSON.parse(s.music) : null, ambience: s?.ambience ? JSON.parse(s.ambience) : null };
    };
    /** What to tell the GM about who can hear a sound aimed at players. */
    const hearing = (worldId: string, channel: 'music' | 'ambience' | 'sfx', t: Target) => {
      if (!toPlayers(t)) return {};
      const n = listeningPlayers(d, worldId, channel);
      return n ? { playersHearing: n } : { playersHearing: 0, note: NO_ONE };
    };
    const setState = (worldId: string, patch: { music?: unknown; ambience?: unknown }) => {
      run(db, 'INSERT OR IGNORE INTO sound_state (world_id) VALUES (?)', worldId);
      if ('music' in patch) run(db, 'UPDATE sound_state SET music = ?, updated_at = ? WHERE world_id = ?', patch.music ? JSON.stringify(patch.music) : null, now(), worldId);
      if ('ambience' in patch) run(db, 'UPDATE sound_state SET ambience = ?, updated_at = ? WHERE world_id = ?', patch.ambience ? JSON.stringify(patch.ambience) : null, now(), worldId);
    };
    const allow = (worldId: string, kind: Kind, fid: string, ttlMs: number | null) =>
      run(db, 'INSERT OR REPLACE INTO sound_allowed (world_id, kind, file_id, expires_at) VALUES (?, ?, ?, ?)', worldId, kind, fid, ttlMs === null ? null : new Date(Date.now() + ttlMs).toISOString());
    const clearAllowed = (worldId: string, kind: Kind) => run(db, 'DELETE FROM sound_allowed WHERE world_id = ? AND kind = ?', worldId, kind);

    // ---- the library -------------------------------------------------------
    r.get('/library', requireGM, (_req, res) => {
      const i = idx();
      const m = tracks(wid(res));
      const areas = [...new Set(m.map((t) => t.area).filter(Boolean))].sort();
      const layers = [...new Set(i.ambience.map((a) => a.layer))].sort();
      const banks = [...new Set(i.sfx.map((s) => s.bank))].sort();
      res.json({
        music: m, areas, ambience: i.ambience, layers, sfx: i.sfx, banks,
        configured: !!d.dataDir, scannedAt: new Date(i.scannedAt).toISOString(),
      });
    });
    r.post('/rescan', requireGM, (_req, res) => {
      const i = idx(true);
      res.json({ music: i.music.length, ambience: i.ambience.length, sfx: i.sfx.length });
    });
    r.put('/tracks/:id/mood', requireGM, (req, res) => {
      const t = idx().music.find((x) => x.id === String(req.params.id));
      if (!t) throw new HttpError(404, 'Track not found');
      if (req.body?.clear) run(db, 'DELETE FROM sound_moods WHERE world_id = ? AND track_id = ?', wid(res), t.id);
      else run(db, 'INSERT OR REPLACE INTO sound_moods (world_id, track_id, x, y) VALUES (?, ?, ?, ?)', wid(res), t.id, spot(req.body?.x, 'x'), spot(req.body?.y, 'y'));
      res.json(tracks(wid(res)).find((x) => x.id === t.id));
    });

    // Upload a sound effect or an ambience loop (GM). The body is the raw file.
    r.post('/upload', requireGM, express.raw({ type: () => true, limit: '26mb' }), (req, res) => {
      if (!d.dataDir) throw new HttpError(503, 'The gateway has no data folder for sounds');
      const kind = oneOf(req.query.kind, 'kind', ['sfx', 'ambience'] as const);
      const body = req.body as Buffer;
      if (!Buffer.isBuffer(body) || !body.length) throw new HttpError(400, 'Send the audio file as the request body');
      if (body.length > UPLOAD_LIMIT[kind]) throw new HttpError(413, `That file is over ${UPLOAD_LIMIT[kind] / 1024 / 1024} MB`);
      const type = sniff(body);
      if (!type) throw new HttpError(415, 'Only mp3, ogg, wav, flac or m4a audio can be uploaded');
      const folder = cleanName(req.query.bank ?? req.query.layer ?? (kind === 'sfx' ? 'general' : 'misc'), kind === 'sfx' ? 'bank' : 'layer');
      const base = cleanName(String(req.query.name ?? 'sound').replace(/\.[A-Za-z0-9]{1,5}$/, ''), 'name');
      const dir = path.join(d.dataDir, kind, kind === 'ambience' ? folder.toLowerCase() : folder);
      fs.mkdirSync(dir, { recursive: true });
      let file = `${base}.${type}`;
      for (let n = 2; fs.existsSync(path.join(dir, file)); n++) file = `${base} ${n}.${type}`;
      fs.writeFileSync(path.join(dir, file), body);
      const i = idx(true);
      const rel = `${kind === 'ambience' ? folder.toLowerCase() : folder}/${file}`;
      const hit = (kind === 'sfx' ? i.sfx : i.ambience).find((f) => f.path === rel);
      res.status(201).json(hit ?? { path: rel });
    });

    // Stream a file (Range supported). A player gets only what is playing
    // for them now, or was sent to devices.
    r.get('/file/:kind/:id', (req, res) => {
      const kind = oneOf(req.params.kind, 'kind', KINDS);
      const f = fileFor(d, wid(res), isGM(res), kind, String(req.params.id));
      if (!f) throw new HttpError(404, 'File not found');
      serveFile(req, res, f.abs, f.mime || MIME.mp3);
    });
    // A ticket for an <audio> tag to play the same file (same checks).
    r.get('/file/:kind/:id/ticket', (req, res) => {
      const kind = oneOf(req.params.kind, 'kind', KINDS);
      if (!fileFor(d, wid(res), isGM(res), kind, String(req.params.id))) throw new HttpError(404, 'File not found');
      res.json({ url: `/api/media/sound/${mintTicket({ w: wid(res), k: kind, f: String(req.params.id), a: me(res) })}` });
    });

    // What is playing now. Players see only what is aimed at them.
    r.get('/now', (_req, res) => {
      const s = getState(wid(res));
      if (isGM(res)) return res.json({ ...s, playersListening: { music: listeningPlayers(d, wid(res), 'music'), ambience: listeningPlayers(d, wid(res), 'ambience'), sfx: listeningPlayers(d, wid(res), 'sfx') } });
      res.json({
        music: s.music && toPlayers(s.music.target) ? s.music : null,
        ambience: s.ambience && toPlayers(s.ambience.target) ? s.ambience : null,
      });
    });

    // ---- music -------------------------------------------------------------
    const playTrack = (res: express.Response, t: Track, o: { volume: number; fadeMs: number; target: Target }) => playMusicTrack(d, wid(res), t, o);

    r.post('/music/play', requireGM, (req, res) => {
      const t = idx().music.find((x) => x.id === String(req.body?.trackId));
      if (!t) throw new HttpError(404, 'Track not found');
      const ev = playTrack(res, tracks(wid(res)).find((x) => x.id === t.id)!, { volume: vol(req.body?.volume, 'volume', 0.7), fadeMs: fade(req.body?.fadeMs, 1500), target: target(req.body?.target, 'table') });
      res.json({ track: t, event: ev, ...hearing(wid(res), 'music', ev.target) });
    });
    r.post('/music/mood', requireGM, async (req, res) => {
      // A corner name (calm, tense, sneaky, combat) stands for its spot on the map. A vibe ("tense forest") goes to the
      // music tagger when it is on; without it, a vibe with no mood or spot plays the calm corner's nearest track.
      const vibe = typeof req.body?.vibe === 'string' && req.body.vibe.trim() ? str(req.body.vibe, 'vibe', { max: 200 }).trim() : null;
      const corner = typeof req.body?.mood === 'string' ? CORNERS[req.body.mood.trim().toLowerCase()] : undefined;
      if (req.body?.mood !== undefined && req.body?.mood !== null && !corner) throw new HttpError(400, `mood must be one of ${Object.keys(CORNERS).join(', ')}`);
      const hasSpot = !!corner || (req.body?.x !== undefined && req.body?.y !== undefined);
      const spotAt = corner ? { ...corner } : hasSpot ? { x: spot(req.body?.x, 'x'), y: spot(req.body?.y, 'y') } : null;
      if (!spotAt && !vibe) throw new HttpError(400, 'Give a mood, a spot (x and y) or a vibe');
      const area = req.body?.area ? str(req.body.area, 'area', { max: 120 }) : undefined;
      const other = elsewhere.get(d);
      const played = other ? await other(wid(res), { spot: spotAt, vibe, area }) : null;
      if (played) return res.json(played);
      const list = tracks(wid(res));
      const cur = getState(wid(res)).music;
      // The music tagger (when on) picks by tags too and passes over what played lately; else the nearest track.
      let pick: Track | null = null;
      const picker = pickers.get(d);
      if (picker) { try { pick = await picker(wid(res), { spot: spotAt, vibe, area }, list, cur?.id ?? null); } catch { pick = null; } }
      const at = spotAt ?? CORNERS.calm;
      pick ??= nearest(list, at.x, at.y, area);
      if (!pick) return res.json({ track: null, changed: false, fadeMs: 0, note: 'No track with a mood spot in that area' });
      const fadeMs = fade(req.body?.fadeMs, 4000);
      // Same track as now, for the same listeners: leave it playing, no new event. (A new target is a change.)
      if (cur?.id === pick.id && (req.body?.target === undefined || req.body.target === cur.target)) return res.json({ track: pick, changed: false, fadeMs: 0 });
      const ev = playTrack(res, pick, { volume: vol(req.body?.volume, 'volume', cur?.volume ?? 0.7), fadeMs, target: target(req.body?.target, cur?.target ?? 'table') });
      res.json({ track: pick, changed: true, fadeMs, event: ev, ...hearing(wid(res), 'music', ev.target) });
    });
    r.post('/music/stop', requireGM, (req, res) => {
      const w = wid(res);
      const cur = getState(w).music;
      clearAllowed(w, 'music');
      setState(w, { music: null });
      const ev = sendSound(d, w, { channel: 'music', action: 'stop', url: null, volume: 0, loop: false, fadeMs: fade(req.body?.fadeMs, 1500), target: cur?.target ?? 'both' });
      res.json({ ok: true, event: ev });
    });

    // ---- ambience ----------------------------------------------------------
    const layersOf = (v: unknown) => {
      if (!Array.isArray(v) || v.length > 12) throw new HttpError(400, 'layers must be a list of up to 12 {kind, volume}');
      return v.map((l: any, i: number) => ({ kind: str(l?.kind, `layers[${i}].kind`, { max: 40 }).toLowerCase(), volume: vol(l?.volume, `layers[${i}].volume`, 0.5), file: l?.file ? String(l.file) : undefined }));
    };
    const applyScene = (res: express.Response, layers: ReturnType<typeof layersOf>, o: { fadeMs: number; target: Target }) => {
      const w = wid(res);
      const i = idx();
      const prev: any[] = getState(w).ambience?.layers ?? [];
      const next: any[] = [];
      const missing: string[] = [];
      const kinds = [...new Set(i.ambience.map((a) => a.layer))];
      const matched: { asked: string; used: string }[] = [];
      for (const l of layers) {
        let f = (l.file && i.ambience.find((a) => a.id === l.file && a.layer === l.kind)) || i.ambience.find((a) => a.layer === l.kind);
        let kind = l.kind;
        if (!f) {
          // An unknown layer name plays the nearest layer the library has.
          const near = nearestLayer(l.kind, kinds);
          f = near ? i.ambience.find((a) => a.layer === near) : undefined;
          if (f) { kind = f.layer; matched.push({ asked: l.kind, used: kind }); }
        }
        if (!f) { missing.push(l.kind); continue; }
        if (next.some((n) => n.kind === kind)) continue;
        next.push({ kind, id: f.id, volume: l.volume, url: url(res, 'ambience', f.id) });
      }
      clearAllowed(w, 'ambience');
      if (toPlayers(o.target)) for (const l of next) allow(w, 'ambience', l.id, null);
      setState(w, { ambience: next.length ? { layers: next, target: o.target, at: now() } : null });
      const events = [];
      for (const p of prev) if (!next.some((n) => n.kind === p.kind)) events.push(sendSound(d, w, { channel: 'ambience', action: 'stop', url: p.url, volume: 0, loop: true, fadeMs: o.fadeMs, target: o.target, layer: p.kind }));
      for (const l of next) {
        const was = prev.find((p) => p.kind === l.kind && p.id === l.id);
        events.push(sendSound(d, w, { channel: 'ambience', action: was ? 'set' : 'play', url: l.url, volume: l.volume, loop: true, fadeMs: o.fadeMs, target: o.target, layer: l.kind, id: l.id }));
      }
      return { layers: next.map((l) => ({ kind: l.kind, volume: l.volume })), missing, ...(matched.length ? { matched } : {}), ...(missing.length ? { available: kinds } : {}), events, ...(next.length ? hearing(w, 'ambience', o.target) : {}) };
    };
    r.post('/ambience/scene', requireGM, (req, res) => {
      // A saved scene by id or name, or the layers themselves.
      let layers = req.body?.layers ?? [];
      if (req.body?.scene !== undefined) {
        const want = String(req.body.scene).trim().toLowerCase();
        const sc = all<any>(db, 'SELECT * FROM sound_scenes WHERE world_id = ?', wid(res)).find((x) => x.id === req.body.scene || String(x.name).toLowerCase() === want);
        if (!sc) throw new HttpError(404, 'Scene not found');
        layers = JSON.parse(sc.layers);
      }
      res.json(applyScene(res, layersOf(layers), { fadeMs: fade(req.body?.fadeMs, 3000), target: target(req.body?.target, 'table') }));
    });
    r.post('/ambience/stop', requireGM, (req, res) => {
      res.json(applyScene(res, [], { fadeMs: fade(req.body?.fadeMs, 3000), target: target(req.body?.target, getState(wid(res)).ambience?.target ?? 'both') }));
    });

    const sceneOut = (s: any) => ({ id: s.id, name: s.name, area: s.area, layers: JSON.parse(s.layers) });
    r.get('/scenes', requireGM, (_req, res) => res.json(all<any>(db, 'SELECT * FROM sound_scenes WHERE world_id = ? ORDER BY name', wid(res)).map(sceneOut)));
    r.post('/scenes', requireGM, (req, res) => {
      const s = { id: newId('sc_'), name: str(req.body?.name, 'name', { max: 80 }).trim(), area: str(req.body?.area, 'area', { max: 120, optional: true }), layers: layersOf(req.body?.layers ?? []) };
      run(db, 'INSERT INTO sound_scenes (id, world_id, name, area, layers, created_at) VALUES (?, ?, ?, ?, ?, ?)', s.id, wid(res), s.name, s.area, JSON.stringify(s.layers), now());
      res.status(201).json(s);
    });
    r.put('/scenes/:id', requireGM, (req, res) => {
      const cur = one<any>(db, 'SELECT * FROM sound_scenes WHERE id = ? AND world_id = ?', String(req.params.id), wid(res));
      if (!cur) throw new HttpError(404, 'Scene not found');
      const name = req.body?.name !== undefined ? str(req.body.name, 'name', { max: 80 }).trim() : cur.name;
      const area = req.body?.area !== undefined ? str(req.body.area, 'area', { max: 120, optional: true }) : cur.area;
      const layers = req.body?.layers !== undefined ? layersOf(req.body.layers) : JSON.parse(cur.layers);
      run(db, 'UPDATE sound_scenes SET name = ?, area = ?, layers = ? WHERE id = ?', name, area, JSON.stringify(layers), cur.id);
      res.json({ id: cur.id, name, area, layers });
    });
    r.delete('/scenes/:id', requireGM, (req, res) => {
      if (!run(db, 'DELETE FROM sound_scenes WHERE id = ? AND world_id = ?', String(req.params.id), wid(res))) throw new HttpError(404, 'Scene not found');
      res.json({ ok: true });
    });
    r.post('/scenes/:id/play', requireGM, (req, res) => {
      const s = one<any>(db, 'SELECT * FROM sound_scenes WHERE id = ? AND world_id = ?', String(req.params.id), wid(res));
      if (!s) throw new HttpError(404, 'Scene not found');
      res.json({ scene: sceneOut(s), ...applyScene(res, JSON.parse(s.layers), { fadeMs: fade(req.body?.fadeMs, 3000), target: target(req.body?.target, 'table') }) });
    });

    // ---- sound effects and pads ---------------------------------------------
    r.post('/sfx/play', requireGM, (req, res) => {
      const w = wid(res);
      const pad = req.body?.padId ? one<any>(db, 'SELECT * FROM sound_pads WHERE id = ? AND world_id = ?', String(req.body.padId), w) : null;
      if (req.body?.padId && !pad) throw new HttpError(404, 'Pad not found');
      const fid = String(pad?.file ?? req.body?.id ?? '');
      // A sound effect can also be asked for by name ("creak"): the first whose name contains it.
      const byName = !pad && !req.body?.id && typeof req.body?.name === 'string' && req.body.name.trim() ? idx().sfx.find((s) => s.name.toLowerCase().includes(String(req.body.name).trim().toLowerCase())) : undefined;
      const f = byName ?? idx().sfx.find((s) => s.id === fid);
      if (!f) throw new HttpError(404, 'Sound effect not found');
      const tg = target(req.body?.target, (pad?.target as Target) ?? 'table');
      if (toPlayers(tg)) allow(w, 'sfx', f.id, SFX_EXPIRY_MS);
      const ev = sendSound(d, w, {
        channel: 'sfx', action: 'play', url: url(res, 'sfx', f.id), id: f.id, name: f.name,
        volume: vol(req.body?.volume, 'volume', pad?.volume ?? 0.8), loop: req.body?.loop !== undefined ? !!req.body.loop : !!pad?.loop, fadeMs: 0, target: tg,
      });
      res.json({ ok: true, event: ev, ...hearing(w, 'sfx', tg) });
    });
    r.post('/sfx/stop', requireGM, (req, res) => {
      const f = idx().sfx.find((s) => s.id === String(req.body?.id ?? ''));
      if (!f) throw new HttpError(404, 'Sound effect not found');
      res.json({ ok: true, event: sendSound(d, wid(res), { channel: 'sfx', action: 'stop', url: url(res, 'sfx', f.id), id: f.id, volume: 0, loop: false, fadeMs: fade(req.body?.fadeMs, 300), target: target(req.body?.target, 'both') }) });
    });

    const padOut = (p: any) => ({ id: p.id, label: p.label, file: p.file, bank: p.bank, volume: p.volume, loop: !!p.loop, key: p.key, target: p.target });
    const padFields = (b: any, cur?: any) => {
      const file = b?.file !== undefined ? String(b.file) : cur?.file;
      const f = idx().sfx.find((s) => s.id === file);
      if (!f) throw new HttpError(400, 'file must be the id of a sound effect in the library');
      const key = b?.key !== undefined ? str(b.key, 'key', { max: 1, optional: true }) : cur?.key ?? '';
      return {
        label: b?.label !== undefined ? str(b.label, 'label', { max: 60 }).trim() : cur?.label ?? f.name,
        file: f.id, bank: b?.bank !== undefined ? str(b.bank, 'bank', { max: 60, optional: true }) || f.bank : cur?.bank ?? f.bank,
        volume: vol(b?.volume, 'volume', cur?.volume ?? 0.8), loop: b?.loop !== undefined ? (b.loop ? 1 : 0) : cur?.loop ?? 0,
        key, target: target(b?.target, (cur?.target as Target) ?? 'table'),
      };
    };
    r.get('/pads', requireGM, (_req, res) => res.json(all<any>(db, 'SELECT * FROM sound_pads WHERE world_id = ? ORDER BY bank, label', wid(res)).map(padOut)));
    r.post('/pads', requireGM, (req, res) => {
      const p = padFields(req.body ?? {});
      const pid = newId('pd_');
      run(db, 'INSERT INTO sound_pads (id, world_id, label, file, bank, volume, loop, key, target, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', pid, wid(res), p.label, p.file, p.bank, p.volume, p.loop, p.key, p.target, now());
      res.status(201).json(padOut({ id: pid, ...p }));
    });
    r.put('/pads/:id', requireGM, (req, res) => {
      const cur = one<any>(db, 'SELECT * FROM sound_pads WHERE id = ? AND world_id = ?', String(req.params.id), wid(res));
      if (!cur) throw new HttpError(404, 'Pad not found');
      const p = padFields(req.body ?? {}, cur);
      run(db, 'UPDATE sound_pads SET label = ?, file = ?, bank = ?, volume = ?, loop = ?, key = ?, target = ? WHERE id = ?', p.label, p.file, p.bank, p.volume, p.loop, p.key, p.target, cur.id);
      res.json(padOut({ id: cur.id, ...p }));
    });
    r.delete('/pads/:id', requireGM, (req, res) => {
      if (!run(db, 'DELETE FROM sound_pads WHERE id = ? AND world_id = ?', String(req.params.id), wid(res))) throw new HttpError(404, 'Pad not found');
      res.json({ ok: true });
    });

    // ---- players' switches --------------------------------------------------
    const switchOut = (l: any) => ({ device: l.device, label: l.label, music: !!l.music, ambience: !!l.ambience, sfx: !!l.sfx, volumes: { music: l.vol_music, ambience: l.vol_ambience, sfx: l.vol_sfx } });
    const device = (v: unknown) => {
      const s = str(v, 'device', { max: 80 });
      if (!/^[A-Za-z0-9_-]{6,80}$/.test(s)) throw new HttpError(400, 'device must be 6 to 80 letters, numbers, - or _');
      return s;
    };
    r.get('/me/switches', (req, res) => {
      const dev = device(req.query.device);
      const l = one<any>(db, 'SELECT * FROM sound_listeners WHERE world_id = ? AND account_id = ? AND device = ?', wid(res), me(res), dev);
      res.json(l ? switchOut(l) : { device: dev, label: '', music: false, ambience: false, sfx: false, volumes: { music: 0.8, ambience: 0.6, sfx: 0.8 } });
    });
    r.put('/me/switches', (req, res) => {
      const w = wid(res);
      const b = req.body ?? {};
      const dev = device(b.device);
      const cur = one<any>(db, 'SELECT * FROM sound_listeners WHERE world_id = ? AND account_id = ? AND device = ?', w, me(res), dev);
      const flag = (k: string) => (b[k] !== undefined ? (b[k] ? 1 : 0) : cur?.[k] ?? 0);
      const v = b.volumes ?? {};
      const next = {
        label: b.label !== undefined ? str(b.label, 'label', { max: 40, optional: true }) : cur?.label ?? '',
        music: flag('music'), ambience: flag('ambience'), sfx: flag('sfx'),
        vm: vol(v.music, 'volumes.music', cur?.vol_music ?? 0.8), va: vol(v.ambience, 'volumes.ambience', cur?.vol_ambience ?? 0.6), vs: vol(v.sfx, 'volumes.sfx', cur?.vol_sfx ?? 0.8),
      };
      run(db, `INSERT OR REPLACE INTO sound_listeners (world_id, account_id, device, label, music, ambience, sfx, vol_music, vol_ambience, vol_sfx, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        w, me(res), dev, next.label, next.music, next.ambience, next.sfx, next.vm, next.va, next.vs, now());
      d.hub.emit(w, 'sound-listeners', { at: now() }, gmOnly);
      res.json(switchOut(one<any>(db, 'SELECT * FROM sound_listeners WHERE world_id = ? AND account_id = ? AND device = ?', w, me(res), dev)));
    });
    // Who hears what (GM). Devices not seen for 12 hours are marked stale.
    r.get('/listeners', requireGM, (_req, res) => {
      const w = wid(res);
      const who = names(db, w);
      const cut = new Date(Date.now() - 12 * 3600_000).toISOString();
      const rows = all<any>(db, 'SELECT * FROM sound_listeners WHERE world_id = ? ORDER BY account_id, device', w);
      res.json(rows.map((l) => ({ account: l.account_id, name: who[l.account_id] ?? 'Someone', ...switchOut(l), seenAt: l.seen_at, stale: l.seen_at < cut })));
    });

    // ---- Spotify (GM) --------------------------------------------------------
    r.get('/spotify', requireGM, (_req, res) => res.json(spotify.spotifyStatus(d, wid(res))));
    r.put('/spotify', requireGM, (req, res) => {
      spotify.setClientId(d, wid(res), str(req.body?.clientId, 'clientId', { max: 64 }).trim());
      res.json(spotify.spotifyStatus(d, wid(res)));
    });
    r.post('/spotify/login', requireGM, (req, res) => res.json({ url: spotify.loginUrl(d, wid(res), str(req.body?.redirectUri, 'redirectUri', { max: 500 })) }));
    // The web page Spotify sends the GM back to posts the code here.
    r.post('/spotify/callback', requireGM, async (req, res) => {
      await spotify.finishLogin(d, wid(res), str(req.body?.code, 'code', { max: 2000 }), str(req.body?.state, 'state', { max: 200 }));
      res.json(spotify.spotifyStatus(d, wid(res)));
    });
    r.put('/spotify/events', requireGM, (req, res) => {
      spotify.setEvents(d, wid(res), req.body?.events);
      res.json(spotify.spotifyStatus(d, wid(res)));
    });
    r.post('/spotify/play', requireGM, async (req, res) => res.json(await spotify.playEvent(d, wid(res), str(req.body?.event, 'event', { max: 40 }))));
    r.delete('/spotify', requireGM, (_req, res) => { spotify.disconnect(d, wid(res)); res.json(spotify.spotifyStatus(d, wid(res))); });

    return r;
  },
};
export default feature;
