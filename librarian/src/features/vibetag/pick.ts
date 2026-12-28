// Music tagger step 3: picking music by vibe. A vibe is tags (from words: "tense forest fight"), words no tag took
// (Bard hears those as words, when it is set up) and a spot on the mood map. Each track gets a fit from what it has
// (tags, sound, mood spot); the tracks close to the best are the candidates, and among them a track played in the last
// hour or skipped for this vibe goes down the list.
//
// Modes (per world, the GM sets them on the Tags page): auto plays the pick (at most one switch every 90 seconds,
// except a fight starting), half (the default) shows the GM a card with Play and Skip, manual shows the top five.
// Signals that ask for music: a fight starts or ends, the party arrives in a town or leaves it. The play_music tool
// and Active mode's cues go through Sound's /music/mood, which asks pickFor() and plays at once (the GM asked).
// Step 5: when the world's music comes from Spotify (spotifylists.ts), the signals, the card and "What fits?" rank the
// approved playlists' songs by their tags and mood spot only (never by Bard), and play the pick on the GM's Spotify.
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { gmOnly } from '../../core/events.ts';
import { HttpError, id as newId, now } from '../../core/util.ts';
import { hasJob } from '../../core/ai.ts';
import { CORNERS, inArea, type Track } from '../sound/library.ts';
import { currentMusic, musicTracks, playMusicTrack } from '../sound/index.ts';
import { heardTracks, modelOf, tagTable, textVectors, vocab, wordsFit, wordsToTags, type Tag } from './tags.ts';
import { playTracks } from '../sound/spotify.ts';
import { SP, songTracks, sourceOf } from './spotifylists.ts';

export const PICK_SCHEMA = `
-- Music that played, for "passes over what played in the last hour".
CREATE TABLE IF NOT EXISTS sound_plays (world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE, track_id TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sound_plays_at ON sound_plays (world_id, at);
-- The GM skipped this track for this vibe: it goes down the list next time.
CREATE TABLE IF NOT EXISTS sound_skips (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE, vibe_key TEXT NOT NULL, track_id TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 1, at TEXT NOT NULL, PRIMARY KEY (world_id, vibe_key, track_id)
);
-- What the picker offered the GM (half and manual modes).
CREATE TABLE IF NOT EXISTS sound_queue (
  id TEXT PRIMARY KEY, world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE, mode TEXT NOT NULL,
  vibe TEXT NOT NULL, vibe_key TEXT NOT NULL, why TEXT NOT NULL, picks TEXT NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sound_queue_world ON sound_queue (world_id, state);
`;

export const MODES = ['auto', 'half', 'manual'] as const;
export type Mode = (typeof MODES)[number];
export const SWITCH_GAP_MS = 90_000;
const RECENT_MS = 3600_000;
const CLOSE = 0.15;

export interface Signal { on: boolean; vibe: string; mood: string | null }
export const SIGNALS: Record<string, Signal & { label: string; urgent?: boolean }> = {
  combatStart: { label: 'A fight starts', on: true, vibe: 'combat', mood: 'combat', urgent: true },
  combatEnd: { label: 'A fight ends', on: true, vibe: 'exploration', mood: 'calm' },
  arriveTown: { label: 'The party arrives in a town', on: true, vibe: 'town', mood: null },
  leaveTown: { label: 'The party leaves town', on: true, vibe: 'travel', mood: null },
};

export interface Vibe { tags: string[]; words: string; spot: { x: number; y: number } | null; area?: string }
export interface Pick { track: Track; score: number; fit: number; why: string[] }

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const cornerOf = (s: { x: number; y: number } | null) => (s ? Object.keys(CORNERS).find((k) => CORNERS[k].x === s.x && CORNERS[k].y === s.y) ?? null : null);
const CORNER_TAGS: Record<string, string[]> = { calm: ['calm'], tense: ['tense'], sneaky: ['sneaky'], combat: ['combat', 'action'] };

/** Make a vibe from what was asked: words, tag ids, a corner or a spot. */
export function vibeOf(tags: Tag[], ask: { vibe?: string | null; tags?: string[]; mood?: string | null; spot?: { x: number; y: number } | null; area?: string }): Vibe {
  const fromWords = ask.vibe ? wordsToTags(tags, ask.vibe) : { tags: [], rest: '' };
  const want = new Set<string>([...(ask.tags ?? []).filter((t) => tags.some((x) => x.id === t)), ...fromWords.tags]);
  let spot = ask.spot ?? null;
  if (ask.mood) {
    const c = CORNERS[ask.mood];
    if (!c) throw new HttpError(400, `mood must be one of ${Object.keys(CORNERS).join(', ')}`);
    spot = { ...c };
  }
  const corner = cornerOf(spot);
  // A corner is also a mood tag, when the world still has it.
  if (corner) for (const t of CORNER_TAGS[corner]) if (tags.some((x) => x.id === t)) want.add(t);
  return { tags: [...want].sort(), words: fromWords.rest, spot, area: ask.area };
}

export const vibeKey = (v: Vibe) => `${v.tags.join('+')}|${v.words}|${cornerOf(v.spot) ?? (v.spot ? `${v.spot.x.toFixed(1)},${v.spot.y.toFixed(1)}` : '')}|${v.area ?? ''}`;

/** Rank the world's tracks for a vibe. `useBard: false` never calls Bard (words then only match tags). */
export async function rank(d: Deps, worldId: string, v: Vibe, o: { tracks?: Track[]; current?: string | null; limit?: number; useBard?: boolean; spotify?: ReturnType<typeof songTracks> } = {}): Promise<Pick[]> {
  const sp = o.spotify;
  // Spotify songs: their area is "spotify", so a scene area does not filter them out.
  const tracks = sp ? sp.tracks : (o.tracks ?? musicTracks(d, worldId)).filter((t) => inArea(t, v.area));
  if (!tracks.length) return [];
  const tags = vocab(d, worldId);
  // Bard never hears or judges a Spotify song: only its tags (GM, playlist labels, web genres) and mood spot count.
  const model = sp ? null : modelOf(d);
  const heard = model ? heardTracks(d, worldId, model, tracks) : [];
  const keyOf = new Map(heard.map((h) => [h.track.id, h]));
  const table = model && v.tags.length ? tagTable(d, worldId, model) : null;
  // Words no tag took: how well each track's sound fits them.
  let textFit: Map<string, number> | null = null;
  if (model && v.words && heard.length > 1 && o.useBard !== false && (hasJob(d, 'listen') || one(d.db, 'SELECT 1 FROM sound_textvecs WHERE model = ? AND text = ?', model, v.words))) {
    try {
      const tv = (await textVectors(d, model, [v.words], AbortSignal.timeout(20_000))).get(v.words)!;
      const tagWords = await textVectors(d, model, tags.map((t) => t.prompt)).catch(() => new Map<string, Float32Array>());
      const fits = wordsFit(heard, tv, [...tagWords.values()]);
      textFit = new Map(heard.map((h, i) => [h.track.id, fits[i]]));
    } catch { textFit = null; }
  }
  const cutoff = Date.now() - RECENT_MS;
  const recent = new Set(all<{ track_id: string }>(d.db, 'SELECT DISTINCT track_id FROM sound_plays WHERE world_id = ? AND at > ?', worldId, cutoff).map((r) => r.track_id));
  const key = vibeKey(v);
  const skips = new Map(all<{ track_id: string; n: number }>(d.db, 'SELECT track_id, n FROM sound_skips WHERE world_id = ? AND vibe_key = ?', worldId, key).map((r) => [r.track_id, r.n]));
  const names = new Map(tags.map((t) => [t.id, t.name]));

  const scored: Pick[] = [];
  for (const t of tracks) {
    let sum = 0, w = 0;
    const why: string[] = [];
    const h = keyOf.get(t.id);
    const row = sp ? sp.table.get(t.id) : table && h ? table.get(h.key) : undefined;
    if (row && v.tags.length) {
      const ps = v.tags.map((id) => row.get(id)?.p ?? 0);
      const fit = ps.reduce((a, b) => a + b, 0) / ps.length;
      sum += fit; w += 1;
      const hit = v.tags.filter((id) => (row.get(id)?.p ?? 0) >= 0.7).map((id) => names.get(id) ?? id);
      if (hit.length) why.push(`tagged ${hit.join(', ')}`);
    }
    const tf = textFit?.get(t.id);
    if (tf !== undefined) { sum += 0.7 * tf; w += 0.7; if (tf >= 0.7) why.push(`sounds like "${v.words}"`); }
    if (v.spot && t.mood) {
      const mf = 1 - Math.hypot(t.mood.x - v.spot.x, t.mood.y - v.spot.y) / Math.SQRT2;
      sum += 0.6 * mf; w += 0.6;
      if (mf >= 0.8) why.push(`near ${cornerOf(v.spot) ?? 'the spot'} on the mood map`);
    }
    if (!w) continue;
    const fit = sum / w;
    let score = fit;
    if (t.id === o.current) { score *= 1.05; why.push('playing now'); }
    else if (recent.has(t.id)) { score *= 0.35; why.push('played in the last hour'); }
    const n = skips.get(t.id);
    if (n) { score *= 0.5 ** Math.min(3, n); why.push(`skipped ${n === 1 ? 'once' : `${n} times`} for this`); }
    scored.push({ track: t, fit: r3(fit), score: r3(score), why });
  }
  if (!scored.length) return [];
  // Only tracks that fit nearly as well as the best are candidates; "played lately" reorders them, it never makes a poor fit win.
  const best = Math.max(...scored.map((s) => s.fit));
  const near = scored.filter((s) => s.fit >= best - CLOSE).sort((a, b) => b.score - a.score || b.fit - a.fit || a.track.path.localeCompare(b.track.path));
  const rest = scored.filter((s) => s.fit < best - CLOSE).sort((a, b) => b.fit - a.fit || a.track.path.localeCompare(b.track.path));
  return [...near, ...rest].slice(0, o.limit ?? 5);
}

// ---- the world's picker settings -----------------------------------------------------------------------------------

export function settingsOf(d: Deps, worldId: string): { mode: Mode; signals: Record<string, Signal>; lastSwitchAt: number } {
  const r = one<any>(d.db, 'SELECT mode, signals, last_switch_at FROM vibetag_world WHERE world_id = ?', worldId);
  let saved: Record<string, Partial<Signal>> = {};
  try { saved = JSON.parse(r?.signals ?? '{}'); } catch { saved = {}; }
  const signals: Record<string, Signal> = {};
  for (const [k, s] of Object.entries(SIGNALS)) signals[k] = { on: saved[k]?.on ?? s.on, vibe: saved[k]?.vibe ?? s.vibe, mood: saved[k]?.mood !== undefined ? saved[k]!.mood! : s.mood };
  return { mode: (MODES as readonly string[]).includes(r?.mode) ? r.mode : 'half', signals, lastSwitchAt: r?.last_switch_at ?? 0 };
}

export function saveSettings(d: Deps, worldId: string, b: any) {
  const cur = settingsOf(d, worldId);
  const mode = b?.mode === undefined ? cur.mode : b.mode;
  if (!(MODES as readonly string[]).includes(mode)) throw new HttpError(400, `mode must be one of ${MODES.join(', ')}`);
  const signals = { ...cur.signals };
  if (b?.signals !== undefined) {
    if (typeof b.signals !== 'object' || !b.signals) throw new HttpError(400, 'signals must be an object');
    for (const [k, s] of Object.entries<any>(b.signals)) {
      if (!SIGNALS[k]) throw new HttpError(400, `unknown signal ${k}`);
      const vibe = s?.vibe === undefined ? signals[k].vibe : String(s.vibe).trim().slice(0, 120);
      const mood = s?.mood === undefined ? signals[k].mood : s.mood === null || s.mood === '' ? null : String(s.mood);
      if (mood !== null && !CORNERS[mood]) throw new HttpError(400, `signals.${k}.mood must be one of ${Object.keys(CORNERS).join(', ')} or empty`);
      if (!vibe && !mood) throw new HttpError(400, `signals.${k} needs a vibe or a mood`);
      signals[k] = { on: s?.on === undefined ? signals[k].on : !!s.on, vibe, mood };
    }
  }
  run(d.db, 'INSERT INTO vibetag_world (world_id, mode, signals) VALUES (?, ?, ?) ON CONFLICT(world_id) DO UPDATE SET mode = excluded.mode, signals = excluded.signals', worldId, mode, JSON.stringify(signals));
  return settingsOf(d, worldId);
}

// ---- offers, plays and skips --------------------------------------------------------------------------------------

const pickOut = (p: Pick) => ({ id: p.track.id, title: p.track.title, path: p.track.path, area: p.track.area, score: p.score, fit: p.fit, why: p.why });

export function suggestionView(d: Deps, row: any) {
  if (!row) return null;
  const ids: string[] = JSON.parse(row.picks);
  const byId = new Map([...musicTracks(d, row.world_id), ...(ids.some((i) => i.startsWith(SP)) ? songTracks(d, row.world_id).tracks : [])].map((t) => [t.id, t]));
  return {
    id: row.id, mode: row.mode, why: row.why, state: row.state, at: row.at, vibe: JSON.parse(row.vibe),
    picks: ids.map((i) => byId.get(i)).filter(Boolean).map((t: any) => ({ id: t.id, title: t.title, path: t.path, area: t.area })),
  };
}

export const openSuggestion = (d: Deps, worldId: string) => one<any>(d.db, "SELECT * FROM sound_queue WHERE world_id = ? AND state = 'open' ORDER BY at DESC, rowid DESC LIMIT 1", worldId);

const tell = (d: Deps, worldId: string, what: string, data: unknown) => d.hub.emit(worldId, 'vibetag', { what, ...(data as object) }, gmOnly);

/** Play a picked track, the way the board would, keeping the volume and listeners of what plays now. A Spotify song
 *  plays on the GM's own Spotify app instead. */
export async function playPick(d: Deps, worldId: string, t: Track, o: { fadeMs?: number; volume?: number; target?: any } = {}) {
  let ev: unknown;
  if (t.id.startsWith(SP)) {
    ev = await playTracks(d, worldId, [`spotify:track:${t.id.slice(SP.length)}`]);
    notePlay(d, worldId, t.id);
  } else {
    const cur = currentMusic(d, worldId);
    ev = playMusicTrack(d, worldId, t, { volume: o.volume ?? cur?.volume ?? 0.7, fadeMs: o.fadeMs ?? 4000, target: o.target ?? cur?.target ?? 'table' });
  }
  run(d.db, 'INSERT INTO vibetag_world (world_id, last_switch_at) VALUES (?, ?) ON CONFLICT(world_id) DO UPDATE SET last_switch_at = excluded.last_switch_at', worldId, Date.now());
  return ev;
}

/** What plays now: the board's track, or with Spotify as the source the last song the picker started (Spotify itself
 *  is not asked; a song counts as playing for six minutes). */
export function nowPlaying(d: Deps, worldId: string): string | null {
  if (sourceOf(d, worldId) === 'spotify') {
    const r = one<{ track_id: string }>(d.db, "SELECT track_id FROM sound_plays WHERE world_id = ? AND track_id LIKE 'sp:%' AND at > ? ORDER BY at DESC LIMIT 1", worldId, Date.now() - 6 * 60_000);
    return r?.track_id ?? null;
  }
  return currentMusic(d, worldId)?.id ?? null;
}

/** Rank for the world's music source. */
export const rankHere = (d: Deps, worldId: string, v: Vibe, o: { limit?: number } = {}) =>
  rank(d, worldId, v, { current: nowPlaying(d, worldId), limit: o.limit, ...(sourceOf(d, worldId) === 'spotify' ? { spotify: songTracks(d, worldId) } : {}) });

/**
 * Something asks for music (a signal, or the GM's "What fits now?"). Auto plays the pick (not within 90 seconds of the
 * last switch unless urgent), half and manual put a card in front of the GM. Nothing happens when what plays already
 * fits best.
 */
export async function offer(d: Deps, worldId: string, ask: { vibe?: string | null; tags?: string[]; mood?: string | null; area?: string }, why: string, o: { urgent?: boolean; mode?: Mode } = {}) {
  const s = settingsOf(d, worldId);
  const mode = o.mode ?? s.mode;
  const v = vibeOf(vocab(d, worldId), ask);
  const cur = nowPlaying(d, worldId);
  const picks = await rankHere(d, worldId, v, { limit: 5 });
  if (!picks.length) return { action: 'none' as const, note: sourceOf(d, worldId) === 'spotify' ? 'No Spotify song fits that vibe yet: label your playlists or tag songs on the Spotify tab.' : 'No track fits that vibe yet: tag the library or give tracks a mood spot.' };
  if (picks[0].track.id === cur) return { action: 'none' as const, note: 'What plays now already fits.', picks: picks.map(pickOut) };
  if (mode === 'auto') {
    if (!o.urgent && Date.now() - s.lastSwitchAt < SWITCH_GAP_MS) return { action: 'held' as const, note: 'The music changed less than 90 seconds ago.', picks: picks.map(pickOut) };
    const ev = await playPick(d, worldId, picks[0].track, { fadeMs: o.urgent ? 1500 : 4000 });
    tell(d, worldId, 'played', { why, track: pickOut(picks[0]) });
    return { action: 'played' as const, track: pickOut(picks[0]), event: ev };
  }
  run(d.db, "UPDATE sound_queue SET state = 'gone' WHERE world_id = ? AND state = 'open'", worldId);
  const id = newId('sq_');
  run(d.db, 'INSERT INTO sound_queue (id, world_id, mode, vibe, vibe_key, why, picks, state, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, worldId, mode, JSON.stringify({ ...v, asked: ask.vibe ?? null, mood: ask.mood ?? null }), vibeKey(v), why, JSON.stringify(picks.map((p) => p.track.id)), 'open', now());
  const view = { ...suggestionView(d, one(d.db, 'SELECT * FROM sound_queue WHERE id = ?', id))!, picks: picks.map(pickOut) };
  tell(d, worldId, 'offer', { suggestion: view });
  return { action: 'offered' as const, suggestion: view };
}

export async function playSuggestion(d: Deps, worldId: string, id: string, trackId?: string) {
  const row = one<any>(d.db, "SELECT * FROM sound_queue WHERE id = ? AND world_id = ?", id, worldId);
  if (!row) throw new HttpError(404, 'Suggestion not found');
  if (row.state !== 'open') throw new HttpError(409, 'That suggestion was already answered or replaced');
  const ids: string[] = JSON.parse(row.picks);
  const tid = trackId ?? ids[0];
  if (!ids.includes(tid)) throw new HttpError(400, 'trackId must be one of the suggested tracks');
  const t = (tid.startsWith(SP) ? songTracks(d, worldId).tracks : musicTracks(d, worldId)).find((x) => x.id === tid);
  if (!t) throw new HttpError(404, tid.startsWith(SP) ? 'That song is no longer in an approved playlist' : 'That track is no longer in the library');
  const ev = await playPick(d, worldId, t);
  run(d.db, "UPDATE sound_queue SET state = 'played' WHERE id = ?", id);
  tell(d, worldId, 'closed', { id });
  return { track: { id: t.id, title: t.title, path: t.path }, event: ev };
}

/** The GM skipped a pick: it goes down the list for this vibe from now on, and the card moves to the next one. */
export function skipSuggestion(d: Deps, worldId: string, id: string, trackId?: string) {
  const row = one<any>(d.db, 'SELECT * FROM sound_queue WHERE id = ? AND world_id = ?', id, worldId);
  if (!row) throw new HttpError(404, 'Suggestion not found');
  if (row.state !== 'open') throw new HttpError(409, 'That suggestion was already answered or replaced');
  const ids: string[] = JSON.parse(row.picks);
  const tid = trackId ?? ids[0];
  if (!ids.includes(tid)) throw new HttpError(400, 'trackId must be one of the suggested tracks');
  run(d.db, `INSERT INTO sound_skips (world_id, vibe_key, track_id, n, at) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(world_id, vibe_key, track_id) DO UPDATE SET n = n + 1, at = excluded.at`, worldId, row.vibe_key, tid, now());
  const left = ids.filter((x) => x !== tid);
  run(d.db, 'UPDATE sound_queue SET picks = ?, state = ? WHERE id = ?', JSON.stringify(left), left.length ? 'open' : 'skipped', id);
  const view = suggestionView(d, one(d.db, 'SELECT * FROM sound_queue WHERE id = ?', id));
  tell(d, worldId, left.length ? 'offer' : 'closed', left.length ? { suggestion: view } : { id });
  return view;
}

export function dismissSuggestion(d: Deps, worldId: string, id: string) {
  if (!run(d.db, "UPDATE sound_queue SET state = 'gone' WHERE id = ? AND world_id = ? AND state = 'open'", id, worldId)) throw new HttpError(404, 'No open suggestion with that id');
  tell(d, worldId, 'closed', { id });
}

/** Sound's /music/mood asks this (play_music, Active mode, the board's mood buttons): the best track, or null for "the nearest one". */
export async function pickFor(d: Deps, worldId: string, ask: { spot: { x: number; y: number } | null; vibe: string | null; area?: string }, tracks: Track[], current: string | null): Promise<Track | null> {
  const v = vibeOf(vocab(d, worldId), { vibe: ask.vibe, spot: ask.spot, area: ask.area });
  if (!v.tags.length && !v.words && !v.spot) return null;
  const picks = await rank(d, worldId, v, { tracks, current, limit: 1 });
  return picks[0]?.track ?? null;
}

/** Sound's /music/mood with Spotify as the source: the best song plays on the GM's Spotify (the GM or Minerva asked). */
export async function playSpotifyFor(d: Deps, worldId: string, ask: { spot: { x: number; y: number } | null; vibe: string | null; area?: string }) {
  const v = vibeOf(vocab(d, worldId), { vibe: ask.vibe, spot: ask.spot });
  const picks = await rankHere(d, worldId, v, { limit: 1 });
  if (!picks.length) return { track: null, changed: false, fadeMs: 0, where: 'spotify', note: 'No Spotify song fits that: label your playlists or tag songs on the Spotify tab.' };
  const track = { id: picks[0].track.id, title: picks[0].track.title, path: picks[0].track.path };
  if (picks[0].track.id === nowPlaying(d, worldId)) return { track, changed: false, fadeMs: 0, where: 'spotify' };
  await playPick(d, worldId, picks[0].track);
  tell(d, worldId, 'played', { why: ask.vibe ? `Asked for "${ask.vibe}"` : 'Asked for a mood', track: pickOut(picks[0]) });
  return { track, changed: true, fadeMs: 0, where: 'spotify', note: 'Playing on your Spotify.' };
}

/** Keep the plays list short: a day is plenty for "the last hour". */
export function notePlay(d: Deps, worldId: string, trackId: string) {
  run(d.db, 'INSERT INTO sound_plays (world_id, track_id, at) VALUES (?, ?, ?)', worldId, trackId, Date.now());
  run(d.db, 'DELETE FROM sound_plays WHERE world_id = ? AND at < ?', worldId, Date.now() - 24 * RECENT_MS);
}

/** Does this world use the sound board (so signals may offer music)? */
export const usesSound = (d: Deps, worldId: string) => !!one(d.db, 'SELECT 1 FROM vibetag_world WHERE world_id = ?', worldId) || !!one(d.db, 'SELECT 1 FROM sound_state WHERE world_id = ?', worldId);

export { pickOut };
