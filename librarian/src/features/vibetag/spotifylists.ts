// Step 5: Spotify playlists the GM approved. From Spotify this keeps only each song's name, artists and track id (to
// play it) and which approved playlist it is in: no audio, no previews, no Spotify genres or audio features, and no
// model ever sees any of it (Spotify's Developer Policy forbids analysing Spotify content or feeding it to AI).
//
// A Spotify song's tags come from, strongest first:
//   1. the GM's own tag on the song (yes or no),
//   2. the GM's labels on a playlist it is in ("this playlist is tavern, joyful"),
//   3. genres looked up on Wikidata and Discogs by song name and artist (step 4), turned into tags by fixed rules
//      (lookup.ts GENRE_RULES), never by a model. On their own they only reach "maybe".
// The picker (pick.ts) ranks these songs when the world's music comes from Spotify, and plays the pick on the GM's own
// Spotify app (sound/spotify.ts); Spotify audio never goes to players.
import type { Deps } from '../../app.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { HttpError, now } from '../../core/util.ts';
import { normalizeUri, spotifyGet } from '../sound/spotify.ts';
import type { Track } from '../sound/library.ts';
import { spotFrom, stateOf, vocab, type Tag, type TrackTag } from './tags.ts';
import { forgetSpotifySongs, genresOf, lookupSettings, lookupTrackWho, nudge, webHints, type LookupOpts } from './lookup.ts';

export const SPOTIFY_SCHEMA = `
CREATE TABLE IF NOT EXISTS vibetag_spotify (world_id TEXT PRIMARY KEY, source TEXT NOT NULL DEFAULT 'library');
CREATE TABLE IF NOT EXISTS sp_playlists (
  world_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]', songs INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT, error TEXT, pos INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (world_id, id)
);
CREATE TABLE IF NOT EXISTS sp_songs (world_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, artists TEXT NOT NULL, PRIMARY KEY (world_id, id));
CREATE TABLE IF NOT EXISTS sp_members (world_id TEXT NOT NULL, playlist_id TEXT NOT NULL, song_id TEXT NOT NULL, PRIMARY KEY (world_id, playlist_id, song_id));
CREATE TABLE IF NOT EXISTS sp_song_tags (world_id TEXT NOT NULL, song_id TEXT NOT NULL, tag_id TEXT NOT NULL, yes INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (world_id, song_id, tag_id));
`;

export const SOURCES = ['library', 'spotify'] as const;
export type MusicSource = (typeof SOURCES)[number];
/** A playlist label makes a song this sure of the tag; the GM's own song tag makes it 1 or 0. */
export const LABEL_P = 0.85;
/** Where a song with no label or tag for a tag starts, before web genres push it (so genres alone stay "maybe"). */
const BASE_P = 0.35;
const MAX_SONGS = 2000;
export const SP = 'sp:';
const songKey = (id: string) => `${SP}${id}`;

export function sourceOf(d: Deps, worldId: string): MusicSource {
  const r = one<{ source: string }>(d.db, 'SELECT source FROM vibetag_spotify WHERE world_id = ?', worldId);
  return r?.source === 'spotify' ? 'spotify' : 'library';
}
export function setSource(d: Deps, worldId: string, source: unknown) {
  if (!(SOURCES as readonly string[]).includes(String(source))) throw new HttpError(400, `source must be one of ${SOURCES.join(', ')}`);
  run(d.db, 'INSERT INTO vibetag_spotify (world_id, source) VALUES (?, ?) ON CONFLICT(world_id) DO UPDATE SET source = excluded.source', worldId, source);
  return sourceOf(d, worldId);
}

const checkTags = (tags: Tag[], ids: unknown): string[] => {
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw new HttpError(400, 'tags must be a list of tag ids');
  const known = new Set(tags.map((t) => t.id));
  const bad = (ids as string[]).filter((x) => !known.has(x));
  if (bad.length) throw new HttpError(400, `unknown tags: ${bad.join(', ')}`);
  return [...new Set(ids as string[])].slice(0, 20);
};

/** Read a playlist's songs from Spotify (name, artists, id) and keep them. */
export async function syncPlaylist(d: Deps, worldId: string, id: string) {
  const meta = await spotifyGet(d, worldId, `/playlists/${id}?fields=name`);
  const songs = new Map<string, { name: string; artists: string }>();
  let url: string | null = `/playlists/${id}/items?limit=50&offset=0`;
  while (url && songs.size < MAX_SONGS) {
    const page: any = await spotifyGet(d, worldId, url);
    for (const it of (page?.items ?? []) as any[]) {
      // The February 2026 API calls the entry `item` (it was `track`); episodes and local files are left out.
      const t = it?.item ?? it?.track;
      if (!t || t.type !== 'track' || t.is_local || typeof t.id !== 'string') continue;
      songs.set(t.id, { name: String(t.name ?? '').slice(0, 200), artists: ((t.artists ?? []) as any[]).map((a) => String(a?.name ?? '')).filter(Boolean).join(', ').slice(0, 200) });
    }
    url = typeof page?.next === 'string' ? page.next.replace(/^https:\/\/api\.spotify\.com\/v1/, '') : null;
  }
  tx(d.db, () => {
    run(d.db, 'DELETE FROM sp_members WHERE world_id = ? AND playlist_id = ?', worldId, id);
    for (const [sid, s] of songs) {
      run(d.db, 'INSERT INTO sp_songs (world_id, id, name, artists) VALUES (?, ?, ?, ?) ON CONFLICT(world_id, id) DO UPDATE SET name = excluded.name, artists = excluded.artists', worldId, sid, s.name, s.artists);
      run(d.db, 'INSERT OR IGNORE INTO sp_members (world_id, playlist_id, song_id) VALUES (?, ?, ?)', worldId, id, sid);
    }
    run(d.db, 'UPDATE sp_playlists SET name = ?, songs = ?, synced_at = ?, error = NULL WHERE world_id = ? AND id = ?', String(meta?.name ?? id).slice(0, 200), songs.size, now(), worldId, id);
    // Songs no approved playlist holds any more are forgotten (their GM tags too).
    run(d.db, 'DELETE FROM sp_songs WHERE world_id = ? AND id NOT IN (SELECT song_id FROM sp_members WHERE world_id = ?)', worldId, worldId);
    run(d.db, 'DELETE FROM sp_song_tags WHERE world_id = ? AND song_id NOT IN (SELECT id FROM sp_songs WHERE world_id = ?)', worldId, worldId);
    forgetSpotifySongs(d);
  });
  return songs.size;
}

/** Approve a playlist by link or URI, label it, and read it. */
export async function addPlaylist(d: Deps, worldId: string, link: unknown, tagIds: unknown = []) {
  const uri = normalizeUri(String(link ?? ''));
  const [, kind, id] = uri.split(':');
  if (kind !== 'playlist') throw new HttpError(400, 'That is not a playlist link');
  const tags = checkTags(vocab(d, worldId, false), tagIds);
  if (!one(d.db, 'SELECT 1 FROM sp_playlists WHERE world_id = ? AND id = ?', worldId, id)) {
    const n = one<{ n: number }>(d.db, 'SELECT COUNT(*) AS n FROM sp_playlists WHERE world_id = ?', worldId)!.n;
    if (n >= 50) throw new HttpError(400, 'A world can approve up to 50 playlists');
    run(d.db, 'INSERT INTO sp_playlists (world_id, id, name, tags, pos) VALUES (?, ?, ?, ?, ?)', worldId, id, id, JSON.stringify(tags), n);
  } else run(d.db, 'UPDATE sp_playlists SET tags = ? WHERE world_id = ? AND id = ?', JSON.stringify(tags), worldId, id);
  try { await syncPlaylist(d, worldId, id); } catch (e: any) {
    run(d.db, 'UPDATE sp_playlists SET error = ? WHERE world_id = ? AND id = ?', String(e?.message ?? e).slice(0, 200), worldId, id);
    throw e;
  }
  return playlistView(d, worldId, id);
}

export function labelPlaylist(d: Deps, worldId: string, id: string, tagIds: unknown) {
  const tags = checkTags(vocab(d, worldId, false), tagIds);
  if (!run(d.db, 'UPDATE sp_playlists SET tags = ? WHERE world_id = ? AND id = ?', JSON.stringify(tags), worldId, id)) throw new HttpError(404, 'That playlist is not approved here');
  return playlistView(d, worldId, id);
}

export function removePlaylist(d: Deps, worldId: string, id: string) {
  if (!run(d.db, 'DELETE FROM sp_playlists WHERE world_id = ? AND id = ?', worldId, id)) throw new HttpError(404, 'That playlist is not approved here');
  tx(d.db, () => {
    run(d.db, 'DELETE FROM sp_members WHERE world_id = ? AND playlist_id = ?', worldId, id);
    run(d.db, 'DELETE FROM sp_songs WHERE world_id = ? AND id NOT IN (SELECT song_id FROM sp_members WHERE world_id = ?)', worldId, worldId);
    run(d.db, 'DELETE FROM sp_song_tags WHERE world_id = ? AND song_id NOT IN (SELECT id FROM sp_songs WHERE world_id = ?)', worldId, worldId);
    forgetSpotifySongs(d);
  });
}

const playlistOut = (r: any) => ({ id: r.id, name: r.name, tags: JSON.parse(r.tags) as string[], songs: r.songs, syncedAt: r.synced_at, error: r.error, url: `https://open.spotify.com/playlist/${r.id}` });
export const playlistView = (d: Deps, worldId: string, id: string) => playlistOut(one(d.db, 'SELECT * FROM sp_playlists WHERE world_id = ? AND id = ?', worldId, id));
export const playlists = (d: Deps, worldId: string) => all<any>(d.db, 'SELECT * FROM sp_playlists WHERE world_id = ? ORDER BY pos, rowid', worldId).map(playlistOut);

export async function setSongTag(d: Deps, worldId: string, songId: string, tagId: string, yes: boolean | null) {
  if (!one(d.db, 'SELECT 1 FROM sp_songs WHERE world_id = ? AND id = ?', worldId, songId)) throw new HttpError(404, 'That song is not in an approved playlist');
  checkTags(vocab(d, worldId, false), [tagId]);
  if (yes === null) run(d.db, 'DELETE FROM sp_song_tags WHERE world_id = ? AND song_id = ? AND tag_id = ?', worldId, songId, tagId);
  else run(d.db, 'INSERT INTO sp_song_tags (world_id, song_id, tag_id, yes, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(world_id, song_id, tag_id) DO UPDATE SET yes = excluded.yes, at = excluded.at', worldId, songId, tagId, yes ? 1 : 0, now());
}

export interface Song { id: string; name: string; artists: string; playlists: string[] }
export const songsOf = (d: Deps, worldId: string): Song[] => {
  const member = new Map<string, string[]>();
  for (const m of all<{ playlist_id: string; song_id: string }>(d.db, 'SELECT playlist_id, song_id FROM sp_members WHERE world_id = ?', worldId)) member.set(m.song_id, [...(member.get(m.song_id) ?? []), m.playlist_id]);
  return all<any>(d.db, 'SELECT id, name, artists FROM sp_songs WHERE world_id = ? ORDER BY artists, name', worldId).map((s) => ({ ...s, playlists: member.get(s.id) ?? [] }));
};

/** Every song's tags: GM song tag, else playlist label, else web genres on a low start. */
export function songTable(d: Deps, worldId: string, tags: Tag[], songs = songsOf(d, worldId)) {
  const labels = new Map(all<{ id: string; tags: string }>(d.db, 'SELECT id, tags FROM sp_playlists WHERE world_id = ?', worldId).map((p) => [p.id, JSON.parse(p.tags) as string[]]));
  const gm = new Map<string, Map<string, boolean>>();
  for (const r of all<{ song_id: string; tag_id: string; yes: number }>(d.db, 'SELECT song_id, tag_id, yes FROM sp_song_tags WHERE world_id = ?', worldId)) {
    const m = gm.get(r.song_id) ?? new Map();
    m.set(r.tag_id, !!r.yes);
    gm.set(r.song_id, m);
  }
  const web = webHints(d, worldId, tags);
  const out = new Map<string, Map<string, { p: number; src: TrackTag['src'] | 'playlist' | 'web' }>>();
  for (const s of songs) {
    const row = new Map<string, { p: number; src: TrackTag['src'] | 'playlist' | 'web' }>();
    const labelled = new Set(s.playlists.flatMap((p) => labels.get(p) ?? []));
    const hints = web.get(songKey(s.id));
    for (const t of tags) {
      const g = gm.get(s.id)?.get(t.id);
      if (g !== undefined) { row.set(t.id, { p: g ? 1 : 0, src: 'gm' }); continue; }
      if (labelled.has(t.id)) { row.set(t.id, { p: LABEL_P, src: 'playlist' }); continue; }
      const h = hints?.get(t.id);
      if (h) row.set(t.id, { p: Math.min(0.69, nudge(BASE_P, h)), src: 'web' });
    }
    out.set(s.id, row);
  }
  return out;
}

/** A song as a picker track: id sp:<id>, area "spotify", its mood spot from its mood tags. */
export function songTracks(d: Deps, worldId: string): { tracks: Track[]; table: Map<string, Map<string, { p: number }>>; uri: Map<string, string> } {
  const tags = vocab(d, worldId);
  const songs = songsOf(d, worldId);
  const table = songTable(d, worldId, tags, songs);
  const byTrack = new Map<string, Map<string, { p: number }>>();
  const uri = new Map<string, string>();
  const tracks = songs.map((s) => {
    const id = songKey(s.id);
    const row = table.get(s.id)!;
    byTrack.set(id, row);
    uri.set(id, `spotify:track:${s.id}`);
    const spot = spotFrom(tags, row);
    return { id, kind: 'music' as const, path: `Spotify/${s.artists} - ${s.name}`, area: 'spotify', sub: '', title: `${s.name} · ${s.artists}`, duration: null, mood: spot ? { ...spot, src: 'tagger' as const } : null };
  });
  return { tracks, table: byTrack, uri };
}

/** The Spotify tab's song list, with tags as the review page shows them. */
export function songList(d: Deps, worldId: string, o: { q?: string; playlist?: string; offset: number; limit: number }) {
  const tags = vocab(d, worldId);
  let songs = songsOf(d, worldId);
  if (o.playlist) songs = songs.filter((s) => s.playlists.includes(o.playlist!));
  if (o.q) { const q = o.q.toLowerCase(); songs = songs.filter((s) => `${s.name} ${s.artists}`.toLowerCase().includes(q)); }
  const table = songTable(d, worldId, tags, songs);
  const discogs = lookupSettings(d, worldId).discogs;
  return {
    total: songs.length,
    songs: songs.slice(o.offset, o.offset + o.limit).map((s) => ({
      ...s, url: `https://open.spotify.com/track/${s.id}`,
      tags: tags.map((t) => { const v = table.get(s.id)?.get(t.id); return v ? { id: t.id, name: t.name, group: t.group, p: Math.round(v.p * 1000) / 1000, src: v.src, state: stateOf(v.p) } : null; })
        .filter((x): x is NonNullable<typeof x> => !!x && (x.state !== 'off' || x.src === 'gm')).sort((a, b) => b.p - a.p),
      web: genresOf(d, songKey(s.id), discogs),
    })),
  };
}

/** Step 4 for Spotify songs: who they are is already known (name and artists), so only the web is asked. */
export async function lookupSongs(d: Deps, worldId: string, o: LookupOpts & { token: string | null; force?: boolean; onSong?: (found: boolean, failed: boolean) => void }) {
  for (const s of songsOf(d, worldId)) {
    if (o.signal?.aborted) break;
    const artist = s.artists.split(', ')[0] || null;
    const r = await lookupTrackWho(d, songKey(s.id), { artist, title: s.name, album: null, src: 'tags', genres: [] }, { ...o, srcName: 'spotify' });
    o.onSong?.(r.found, r.failed > 0);
    if (r.asked) await new Promise((res) => setTimeout(res, o.gapMs ?? 0));
  }
}
