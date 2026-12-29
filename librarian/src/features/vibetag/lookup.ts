// Step 4: genres looked up on the web, as hints next to what Bard heard. Only sources whose genre data may be used in
// a commercial product: Wikidata (CC0, no key) and Discogs (release genres and styles are CC0 data; the API needs the
// GM's own personal token and its terms ask for two notices, see DISCOGS_NOTICE). MusicBrainz tags are CC BY-NC-SA and
// Last.fm needs a deal for commercial use, so neither is used. The file's own genre tag counts too.
//
// Who a track is: the file's tags (artist, title, album, genre) first, else its name ("Artist - Song", "Song by
// Artist") or its folders ("Artist/Album/Song"). The genres become small pushes up or down on tags (GENRE_RULES and
// tag-name matches); Bard's score stays the larger part (WEB_PULL), and a track Bard has not heard gets no tags here.
import { execFile } from 'node:child_process';
import path from 'node:path';
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { HttpError, now } from '../../core/util.ts';
import type { Track } from '../sound/library.ts';
import { fileKey } from './clips.ts';
import { ALIASES } from './vocab.ts';
import type { Tag } from './tags.ts';

export const LOOKUP_SCHEMA = `
-- Who each file is (from its tags or its name). Per file, not per world: it is a fact about the file.
CREATE TABLE IF NOT EXISTS sound_meta (
  file_key TEXT PRIMARY KEY, artist TEXT, title TEXT, album TEXT, src TEXT NOT NULL, file_genres TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL
);
-- What each web source said about a file: genres as [{ name, level: 'song'|'album'|'artist' }], the item it matched.
CREATE TABLE IF NOT EXISTS sound_web (
  file_key TEXT NOT NULL, source TEXT NOT NULL, genres TEXT NOT NULL DEFAULT '[]', ref TEXT, url TEXT, error TEXT, at TEXT NOT NULL,
  PRIMARY KEY (file_key, source)
);
-- Per world: web lookup on or off (on by default) and the GM's Discogs token (never sent to a page).
CREATE TABLE IF NOT EXISTS vibetag_lookup (
  world_id TEXT PRIMARY KEY, on_ INTEGER NOT NULL DEFAULT 1, discogs_token TEXT
);
`;

export const SOURCES = ['wikidata', 'discogs'] as const;
export type Source = (typeof SOURCES)[number];
export const DISCOGS_NOTICE = "This application uses Discogs' API but is not affiliated with, sponsored or endorsed by Discogs.";
const UA = 'AlexandriaMusicTagger/1.0 (+https://github.com/Wizard815/alexandria)';
const WD_API = 'https://www.wikidata.org/w/api.php';
const WD_SPARQL = 'https://query.wikidata.org/sparql';
const DISCOGS = 'https://api.discogs.com/database/search';
/** How hard a full web hint (+1) pushes a tag, in log-odds. Bard's z alone spans about ±4. */
export const WEB_PULL = 1.2;
/** A song's own genres count fully, an album's a bit less, an artist's in general least. */
const LEVEL = { song: 1, album: 0.8, artist: 0.55 } as const;
/** A source's weight: the file's own tag and Wikidata are one item each; Discogs is an average of releases. */
const SOURCE_W: Record<string, number> = { file: 1, wikidata: 1, discogs: 0.9 };

export interface Who { artist: string | null; title: string | null; album: string | null; src: 'tags' | 'name' | 'none'; genres: string[] }
export interface Genre { name: string; level: keyof typeof LEVEL }

// ---------- Who a file is ----------

const JUNK = /\s*[([](?:official|lyrics?|audio|video|hd|hq|4k|remaster(?:ed)?|visuali[sz]er|music video|full album|free download|extended)[^)\]]*[)\]]\s*/gi;
const clean = (s: string) => s.replace(JUNK, ' ').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();

/** Artist and title from a path under the music folder. `skip` are folder names that are scene or mood folders. */
export function whoFromName(rel: string, skip: Set<string> = new Set()): Pick<Who, 'artist' | 'title' | 'album'> | null {
  const base = clean(path.basename(rel, path.extname(rel)).replace(/^\d{1,3}\s*[-.)]\s*/, ''));
  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  if (dash) {
    // "01 - Artist - Song" was cut to "Artist - Song" above; "Artist - Album - Song" keeps the last part as the title.
    const parts = base.split(/\s+[-–—]\s+/);
    return { artist: parts[0], title: parts[parts.length - 1], album: parts.length > 2 ? parts.slice(1, -1).join(' - ') : null };
  }
  const by = /^(.+?)\s+by\s+(.+)$/i.exec(base);
  if (by) return { artist: by[2], title: by[1], album: null };
  const dirs = path.dirname(rel).split(/[\\/]/).filter((s) => s && s !== '.');
  if (dirs.length >= 2) {
    const [artist, album] = dirs.slice(-2).map(clean);
    if (![artist, album].some((x) => skip.has(x.toLowerCase()))) return { artist, title: base, album };
  }
  return null;
}

/** The file's own tags, through ffprobe. Tag names differ in case between formats (ARTIST in FLAC, artist in MP3). */
export function readFileTags(abs: string, env: Record<string, string | undefined> = process.env): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    execFile(env.ALX_FFPROBE || 'ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', abs], { timeout: 20_000 }, (err, out) => {
      if (err) return resolve({});
      try {
        const tags = JSON.parse(String(out)).format?.tags ?? {};
        resolve(Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toLowerCase(), String(v)])));
      } catch { resolve({}); }
    });
  });
}

export const splitGenres = (s: string | undefined) => (s ?? '').split(/[;,/\\|]|\u0000/).map((g) => g.trim()).filter((g) => g && g.length <= 60 && !/^\(?\d+\)?$/.test(g)).slice(0, 8);

export function whoOf(tags: Record<string, string>, rel: string, skip?: Set<string>): Who {
  const genres = splitGenres(tags.genre);
  const artist = clean(tags.artist ?? tags.album_artist ?? tags.albumartist ?? '');
  const title = clean(tags.title ?? '');
  if (artist && title) return { artist, title, album: clean(tags.album ?? '') || null, src: 'tags', genres };
  const n = whoFromName(rel, skip);
  if (n?.artist && n.title) return { ...n, src: 'name', genres };
  return { artist: artist || null, title: title || null, album: null, src: 'none', genres };
}

// ---------- The web ----------

export interface LookupOpts { gapMs?: number; signal?: AbortSignal }
const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => { if (ms <= 0) return res(); const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });

async function getJson(d: Deps, url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<any> {
  let r: Response;
  try { r = await d.fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal }); } catch (e: any) { throw new Error(`could not reach ${new URL(url).host}: ${String(e?.message ?? e).slice(0, 100)}`); }
  if (r.status === 401 || r.status === 403) throw new HttpError(400, `${new URL(url).host} refused the key (${r.status})`);
  if (r.status === 429) throw new Error(`${new URL(url).host} says slow down (429)`);
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
}

/**
 * Wikidata: search the artist, the song and the album by name (up to 5 items each), then one small query for the
 * artist's genres (P136) and the genres of a found song or album made by them (performer P175, composer P86, producer
 * P162). Filtering labels inside the query instead times out on the public endpoint.
 */
export async function wikidataGenres(d: Deps, who: Who, o: LookupOpts = {}): Promise<{ genres: Genre[]; ref: string | null; url: string | null }> {
  if (!who.artist) return { genres: [], ref: null, url: null };
  const search = async (text: string) => {
    const q = new URLSearchParams({ action: 'wbsearchentities', search: text, language: 'en', uselang: 'en', type: 'item', limit: '5', format: 'json' });
    const found = await getJson(d, `${WD_API}?${q}`, {}, o.signal);
    return ((found?.search ?? []) as any[]).map((s) => String(s.id)).filter((x) => /^Q\d+$/.test(x));
  };
  const ids = await search(who.artist);
  if (!ids.length) return { genres: [], ref: null, url: null };
  const works: { level: 'song' | 'album'; ids: string[] }[] = [];
  for (const [level, name] of [['song', who.title], ['album', who.album]] as const) {
    if (!name) continue;
    await wait(o.gapMs ?? 0, o.signal);
    const w = await search(name);
    if (w.length) works.push({ level, ids: w });
  }
  await wait(o.gapMs ?? 0, o.signal);
  const vals = (xs: string[]) => xs.map((x) => `wd:${x}`).join(' ');
  const A = `VALUES ?a { ${vals(ids)} }`;
  // Each branch starts from its own small VALUES and the label service names the genres: a plain rdfs:label join
  // after the UNION makes the public endpoint time out.
  const sparql = `SELECT ?a ?w ?level ?gl WHERE {
  { ${A} ?a wdt:P136 ?g . BIND("artist" AS ?level) }
${works.map((w) => `  UNION { ${A} VALUES ?w { ${vals(w.ids)} } ?w wdt:P175|wdt:P86|wdt:P162 ?a . ?w wdt:P136 ?g . BIND("${w.level}" AS ?level) }`).join('\n')}
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". ?g rdfs:label ?gl . }
} LIMIT 300`;
  const j = await getJson(d, `${WD_SPARQL}?${new URLSearchParams({ query: sparql, format: 'json' })}`, { Accept: 'application/sparql-results+json' }, o.signal);
  const rows = ((j?.results?.bindings ?? []) as any[]).map((b) => ({ a: String(b.a?.value ?? '').split('/').pop()!, w: b.w ? String(b.w.value).split('/').pop()! : null, level: String(b.level?.value) as Genre['level'], name: String(b.gl?.value ?? '') }));
  // The first search hit with any genre is the artist (Wikidata's best match comes first); a work must be by them.
  const a = ids.find((x) => rows.some((r) => r.a === x));
  if (!a) return { genres: [], ref: null, url: null };
  const mine = rows.filter((r) => r.a === a && r.name && !/^Q\d+$/.test(r.name)); // the label service gives the id when a genre has no English name
  const best = (['song', 'album', 'artist'] as const).find((l) => mine.some((r) => r.level === l))!;
  const work = mine.find((r) => r.level === best && r.w)?.w ?? null;
  const genres = [...new Map(mine.filter((r) => r.level === best && (!work || r.w === work || best === 'artist')).map((r) => [r.name.toLowerCase(), { name: r.name, level: best }])).values()].slice(0, 10);
  const ref = work ?? a;
  return { genres, ref, url: `https://www.wikidata.org/wiki/${ref}` };
}

/** Discogs: releases with this artist and track (or album); genres and styles counted over the first five. */
export async function discogsGenres(d: Deps, who: Who, token: string, o: LookupOpts = {}): Promise<{ genres: Genre[]; ref: string | null; url: string | null }> {
  if (!who.artist || !(who.title || who.album)) return { genres: [], ref: null, url: null };
  const q = new URLSearchParams({ type: 'release', artist: who.artist, per_page: '5' });
  if (who.title) q.set('track', who.title); else q.set('release_title', who.album!);
  const j = await getJson(d, `${DISCOGS}?${q}`, { Authorization: `Discogs token=${token}` }, o.signal);
  const res = ((j?.results ?? []) as any[]).slice(0, 5);
  if (!res.length) return { genres: [], ref: null, url: null };
  const n = new Map<string, { name: string; c: number }>();
  for (const r of res) for (const g of [...(r.genre ?? []), ...(r.style ?? [])]) {
    const k = String(g).toLowerCase();
    n.set(k, { name: String(g), c: (n.get(k)?.c ?? 0) + 1 });
  }
  // A genre on at least two of the releases (or on the only one) counts.
  const need = res.length === 1 ? 1 : 2;
  const genres = [...n.values()].filter((g) => g.c >= need).sort((a, b) => b.c - a.c).slice(0, 10).map((g) => ({ name: g.name, level: (who.title ? 'song' : 'album') as Genre['level'] }));
  const top = res[0];
  return { genres, ref: top?.id ? String(top.id) : null, url: top?.uri ? `https://www.discogs.com${String(top.uri)}` : null };
}

// ---------- Settings ----------

export function lookupSettings(d: Deps, worldId: string) {
  const r = one<{ on_: number; discogs_token: string | null }>(d.db, 'SELECT on_, discogs_token FROM vibetag_lookup WHERE world_id = ?', worldId);
  return { on: r ? !!r.on_ : true, discogs: !!r?.discogs_token, token: r?.discogs_token ?? null };
}

export function saveLookupSettings(d: Deps, worldId: string, b: { on?: unknown; discogsToken?: unknown }) {
  run(d.db, 'INSERT OR IGNORE INTO vibetag_lookup (world_id) VALUES (?)', worldId);
  if (b.on !== undefined) {
    if (typeof b.on !== 'boolean') throw new HttpError(400, 'on must be true or false');
    run(d.db, 'UPDATE vibetag_lookup SET on_ = ? WHERE world_id = ?', b.on ? 1 : 0, worldId);
  }
  if (b.discogsToken !== undefined) {
    const t = b.discogsToken === null ? '' : String(b.discogsToken).trim();
    if (t && !/^[A-Za-z0-9]{20,80}$/.test(t)) throw new HttpError(400, 'That does not look like a Discogs personal token (Discogs → Settings → Developers → Generate new token)');
    run(d.db, 'UPDATE vibetag_lookup SET discogs_token = ? WHERE world_id = ?', t || null, worldId);
  }
  const s = lookupSettings(d, worldId);
  return { on: s.on, discogs: s.discogs };
}

// ---------- Looking up ----------

export interface LookupCounts { total: number; done: number; found: number; failed: number; skipped: number }

/** Who the track is (cached per file), then each source not asked yet (or all again with force). */
export async function lookupTrack(d: Deps, t: Track, abs: string, o: LookupOpts & { token: string | null; force?: boolean; skip?: Set<string> }) {
  const key = fileKey(abs);
  const m = one<any>(d.db, 'SELECT * FROM sound_meta WHERE file_key = ?', key);
  const who: Who = m && !o.force ? { artist: m.artist, title: m.title, album: m.album, src: m.src, genres: JSON.parse(m.file_genres) } : whoOf(await readFileTags(abs, d.env), t.path, o.skip);
  return lookupTrackWho(d, key, who, o);
}

/** Keep who a file (or a Spotify song, key sp:<id>) is, then ask each web source not asked yet. */
export async function lookupTrackWho(d: Deps, key: string, who: Who, o: LookupOpts & { token: string | null; force?: boolean; srcName?: string }) {
  run(d.db, `INSERT INTO sound_meta (file_key, artist, title, album, src, file_genres, at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(file_key) DO UPDATE SET artist = excluded.artist, title = excluded.title, album = excluded.album, src = excluded.src, file_genres = excluded.file_genres, at = excluded.at`,
    key, who.artist, who.title, who.album, o.srcName ?? who.src, JSON.stringify(who.genres), now());
  let found = who.genres.length > 0;
  let failed = 0;
  let asked = 0;
  for (const source of SOURCES) {
    if (source === 'discogs' && !o.token) continue;
    if (!o.force && one(d.db, 'SELECT 1 FROM sound_web WHERE file_key = ? AND source = ? AND error IS NULL', key, source)) { found ||= hasWeb(d, key, source); continue; }
    if (!who.artist) continue;
    if (asked++) await wait(o.gapMs ?? 0, o.signal);
    if (o.signal?.aborted) break;
    try {
      const r = source === 'wikidata' ? await wikidataGenres(d, who, o) : await discogsGenres(d, who, o.token!, o);
      run(d.db, `INSERT INTO sound_web (file_key, source, genres, ref, url, error, at) VALUES (?, ?, ?, ?, ?, NULL, ?)
        ON CONFLICT(file_key, source) DO UPDATE SET genres = excluded.genres, ref = excluded.ref, url = excluded.url, error = NULL, at = excluded.at`,
        key, source, JSON.stringify(r.genres), r.ref, r.url, now());
      found ||= r.genres.length > 0;
    } catch (e: any) {
      if (e instanceof HttpError) throw e; // a refused key stops the whole run
      failed++;
      run(d.db, `INSERT INTO sound_web (file_key, source, error, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(file_key, source) DO UPDATE SET error = excluded.error, at = excluded.at`, key, source, String(e?.message ?? e).slice(0, 200), now());
    }
  }
  return { who, found, failed, asked };
}

/** Forget what was looked up for Spotify songs no world has approved any more (names stay only while needed). */
export function forgetSpotifySongs(d: Deps) {
  for (const t of ['sound_meta', 'sound_web']) run(d.db, `DELETE FROM ${t} WHERE file_key LIKE 'sp:%' AND substr(file_key, 4) NOT IN (SELECT id FROM sp_songs)`);
}

const hasWeb = (d: Deps, key: string, source: string) => {
  const r = one<{ genres: string }>(d.db, 'SELECT genres FROM sound_web WHERE file_key = ? AND source = ?', key, source);
  return !!r && JSON.parse(r.genres).length > 0;
};

/** Every genre a file has, by source, for the review page. Discogs data goes out with its link (their terms). */
export function genresOf(d: Deps, key: string, withDiscogs: boolean) {
  const m = one<any>(d.db, 'SELECT artist, title, album, src, file_genres FROM sound_meta WHERE file_key = ?', key);
  if (!m) return null;
  const web = all<any>(d.db, 'SELECT source, genres, url, error FROM sound_web WHERE file_key = ?', key)
    .filter((r) => withDiscogs || r.source !== 'discogs')
    .map((r) => ({ source: r.source as Source, genres: (JSON.parse(r.genres) as Genre[]).map((g) => g.name), url: r.url as string | null, error: r.error as string | null }));
  const file = JSON.parse(m.file_genres) as string[];
  return { artist: m.artist, title: m.title, album: m.album, from: m.src, sources: [...(file.length ? [{ source: 'file' as const, genres: file, url: null, error: null }] : []), ...web] };
}

// ---------- Genres → tag hints ----------

/** Genre words → pushes on the shipped tags. A GM's own tags get pushes when a genre names them (see hintsFor). */
export const GENRE_RULES: [RegExp, Record<string, number>][] = [
  [/soundtrack|film score|\bscore\b|video game music|game music/, { orchestral: 0.3, epic: 0.2, instrumental: 0.3 }],
  [/dark ambient|dungeon synth/, { dark: 0.7, eerie: 0.5, dungeon: 0.5, ambient: 0.5 }],
  [/ambient|drone|new age|meditation/, { ambient: 0.8, calm: 0.5, loop: 0.4, instrumental: 0.4, action: -0.4 }],
  [/horror/, { horror: 0.8, eerie: 0.5, calm: -0.4 }],
  [/metal/, { action: 0.6, combat: 0.5, dark: 0.3, drums: 0.3, calm: -0.6, rest: -0.5 }],
  [/\brock\b|punk|grunge/, { action: 0.4, calm: -0.3 }],
  [/folk|bluegrass|country/, { folk: 0.7, tavern: 0.4 }],
  [/celtic|irish|scottish|gaelic|breton/, { celtic: 0.8, tavern: 0.5, folk: 0.4 }],
  [/medieval|renaissance|early music|minstrel|bardcore/, { tavern: 0.5, court: 0.3, folk: 0.3 }],
  [/shant(y|ies)|sea song/, { voyage: 0.9, tavern: 0.4, vocals: 0.5 }],
  [/classical|baroque|romantic(ism)? music|symphon|orchestra/, { orchestral: 0.7, instrumental: 0.3 }],
  [/choral|choir|gregorian|chant/, { choir: 0.8, temple: 0.4 }],
  [/piano/, { piano: 0.8 }],
  [/electronic|synth|techno|\bedm\b|\bhouse\b|trance|dubstep|electro/, { electronic: 0.8 }],
  [/epic|trailer music/, { epic: 0.8, boss: 0.3 }],
  [/lullab|lo-?fi|chill/, { calm: 0.6, rest: 0.5, action: -0.4 }],
  [/middle eastern|arabic|persian|turkish/, { desert: 0.7 }],
  [/christmas|winter/, { snow: 0.4, joyful: 0.3 }],
  [/\bmarch(es)?\b|military/, { war: 0.4, drums: 0.3 }],
  [/taiko|percussion|drum and bass|drumline/, { drums: 0.6 }],
  [/opera/, { vocals: 0.5, orchestral: 0.3 }],
  [/a cappella|vocal|\bpop\b|hip hop|\brap\b|r&b|soul|gospel/, { vocals: 0.5, instrumental: -0.4 }],
  [/jazz|swing|ragtime/, { tavern: 0.3 }],
  [/industrial|noise/, { tense: 0.4, dark: 0.4, calm: -0.4 }],
  [/funeral|doom|requiem|elegy/, { sad: 0.5, sorrow: 0.5, dark: 0.3 }],
];

/** One genre → pushes on this world's tags: the rules, plus any tag whose name, id or alias the genre says. */
export function genreHints(genre: string, tags: Tag[]): Map<string, number> {
  const g = genre.toLowerCase();
  const ids = new Set(tags.map((t) => t.id));
  const out = new Map<string, number>();
  for (const [re, push] of GENRE_RULES) if (re.test(g)) for (const [id, v] of Object.entries(push)) if (ids.has(id)) out.set(id, (out.get(id) ?? 0) + v);
  const words = new Set(g.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
  for (const t of tags) {
    if (out.has(t.id)) continue;
    const names = [t.id, t.name.toLowerCase(), ...Object.entries(ALIASES).filter(([, v]) => v === t.id).map(([k]) => k)];
    if (names.some((n) => n.includes(' ') ? g.includes(n) : words.has(n))) out.set(t.id, 0.5);
  }
  return out;
}

/** Every file's pushes for this world: per source the strongest push per tag, then summed and kept within ±1. */
export function webHints(d: Deps, worldId: string, tags: Tag[]): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  if (!lookupSettings(d, worldId).on) return out;
  const useDiscogs = lookupSettings(d, worldId).discogs;
  const bySource = new Map<string, { source: string; genres: Genre[] }[]>();
  const add = (key: string, source: string, genres: Genre[]) => { if (!genres.length) return; const l = bySource.get(key) ?? []; l.push({ source, genres }); bySource.set(key, l); };
  for (const m of all<{ file_key: string; file_genres: string }>(d.db, 'SELECT file_key, file_genres FROM sound_meta')) add(m.file_key, 'file', (JSON.parse(m.file_genres) as string[]).map((name) => ({ name, level: 'song' })));
  for (const w of all<{ file_key: string; source: string; genres: string }>(d.db, 'SELECT file_key, source, genres FROM sound_web WHERE error IS NULL')) {
    if (w.source === 'discogs' && !useDiscogs) continue;
    add(w.file_key, w.source, JSON.parse(w.genres));
  }
  const cache = new Map<string, Map<string, number>>();
  const hintsOf = (g: string) => { let h = cache.get(g); if (!h) { h = genreHints(g, tags); cache.set(g, h); } return h; };
  for (const [key, list] of bySource) {
    const sum = new Map<string, number>();
    for (const { source, genres } of list) {
      const best = new Map<string, number>();
      for (const g of genres) for (const [id, v] of hintsOf(g.name)) {
        const x = v * LEVEL[g.level] * (SOURCE_W[source] ?? 0.8);
        const cur = best.get(id);
        if (cur === undefined || Math.abs(x) > Math.abs(cur)) best.set(id, x);
      }
      for (const [id, v] of best) sum.set(id, (sum.get(id) ?? 0) + v);
    }
    for (const [id, v] of sum) sum.set(id, Math.max(-1, Math.min(1, v)));
    if (sum.size) out.set(key, sum);
  }
  return out;
}

/** Bard's chance with the web's push added in log-odds. */
export function nudge(p: number, hint: number | undefined): number {
  if (!hint) return p;
  const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return 1 / (1 + Math.exp(-(Math.log(q / (1 - q)) + WEB_PULL * hint)));
}

/** How many music files are known, looked up and found, for the Tagger page. */
export function lookupCounts(d: Deps, keys: string[]) {
  const set = new Set(keys);
  const meta = all<{ file_key: string; src: string; file_genres: string }>(d.db, 'SELECT file_key, src, file_genres FROM sound_meta').filter((m) => set.has(m.file_key));
  const web = all<{ file_key: string; source: string; genres: string; error: string | null }>(d.db, 'SELECT file_key, source, genres, error FROM sound_web').filter((w) => set.has(w.file_key));
  const withGenres = new Set([...meta.filter((m) => m.file_genres !== '[]').map((m) => m.file_key), ...web.filter((w) => !w.error && w.genres !== '[]').map((w) => w.file_key)]);
  return {
    library: set.size, known: meta.filter((m) => m.src !== 'none').length, read: meta.length,
    withGenres: withGenres.size, failed: new Set(web.filter((w) => w.error).map((w) => w.file_key)).size,
    bySource: Object.fromEntries(SOURCES.map((s) => [s, web.filter((w) => w.source === s && !w.error && w.genres !== '[]').length])),
  };
}
