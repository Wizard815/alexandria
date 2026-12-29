// Music tagger step 2: tags. Bard's vectors (step 1) are compared with each tag's words (zero-shot), the GM fixes
// what is wrong on the Tags page, and each fixed tag learns from those fixes (learn.ts).
//
// Tags, fixes and learned heads belong to a world (like the GM's own mood spots); the vectors and the words' vectors
// belong to the server (the library is the server's). Everything is keyed by the model that heard it, because a
// vector from one CLAP model means nothing to another.
import type { Deps } from '../../app.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { HttpError, now } from '../../core/util.ts';
import { hasJob, listenText } from '../../core/ai.ts';
import { indexOf, musicTracks } from '../sound/index.ts';
import type { Track } from '../sound/library.ts';
import { fromBlob, toBlob } from './clips.ts';
import { APPLY, MAYBE, MIN_NO, MIN_YES, doubt, dot, headFromBlob, headP, headToBlob, stats, sure, trainHead, unit, type Head } from './learn.ts';
import { ALIASES, DEFAULT_VOCAB, GROUPS, type Group } from './vocab.ts';
import { genresOf, lookupSettings, nudge, webHints } from './lookup.ts';

export const TAG_SCHEMA = `
-- A world's tag list (seeded from vocab.ts the first time; a shipped tag the GM removes is kept, turned off).
CREATE TABLE IF NOT EXISTS sound_vocab (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  id TEXT NOT NULL, grp TEXT NOT NULL, name TEXT NOT NULL, prompt TEXT NOT NULL, parent TEXT, x REAL, y REAL,
  shipped INTEGER NOT NULL DEFAULT 0, on_ INTEGER NOT NULL DEFAULT 1, pos INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (world_id, id)
);
-- Bard's vector for a line of words, per model (server-wide, like the music's vectors).
CREATE TABLE IF NOT EXISTS sound_textvecs (model TEXT NOT NULL, text TEXT NOT NULL, vec BLOB NOT NULL, PRIMARY KEY (model, text));
-- The GM's fixes: this track has (yes = 1) or has not (yes = 0) this tag. Keyed by the file's content, so a moved file keeps them.
CREATE TABLE IF NOT EXISTS sound_labels (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  file_key TEXT NOT NULL, tag_id TEXT NOT NULL, yes INTEGER NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (world_id, file_key, tag_id)
);
-- A tag's learned head (learn.ts), once it has enough fixes.
CREATE TABLE IF NOT EXISTS sound_heads (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  model TEXT NOT NULL, tag_id TEXT NOT NULL, head BLOB NOT NULL, yes_n INTEGER NOT NULL, no_n INTEGER NOT NULL,
  accuracy REAL NOT NULL, trained_at TEXT NOT NULL,
  PRIMARY KEY (world_id, model, tag_id)
);
-- Each track's sureness for each tag (z: how far above the library's usual track the words fit).
CREATE TABLE IF NOT EXISTS sound_tags (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  model TEXT NOT NULL, file_key TEXT NOT NULL, tag_id TEXT NOT NULL, p REAL NOT NULL, z REAL NOT NULL,
  PRIMARY KEY (world_id, model, file_key, tag_id)
);
CREATE INDEX IF NOT EXISTS sound_tags_tag ON sound_tags (world_id, model, tag_id);
-- One row per world: when it was last tagged, and the picker's settings (pick.ts).
CREATE TABLE IF NOT EXISTS vibetag_world (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  tagged_at TEXT, tagged_model TEXT, mode TEXT NOT NULL DEFAULT 'half', signals TEXT NOT NULL DEFAULT '{}', last_switch_at INTEGER NOT NULL DEFAULT 0
);
`;

export interface Tag { id: string; group: Group; name: string; prompt: string; parent: string | null; x: number | null; y: number | null; shipped: boolean; on: boolean }

const tagOut = (r: any): Tag => ({ id: r.id, group: r.grp, name: r.name, prompt: r.prompt, parent: r.parent ?? null, x: r.x ?? null, y: r.y ?? null, shipped: !!r.shipped, on: !!r.on_ });

/** The world's tags (seeded the first time it is asked). */
export function vocab(d: Deps, worldId: string, onlyOn = true): Tag[] {
  if (!one(d.db, 'SELECT 1 FROM sound_vocab WHERE world_id = ? LIMIT 1', worldId)) {
    tx(d.db, () => DEFAULT_VOCAB.forEach((t, i) => run(d.db, 'INSERT OR IGNORE INTO sound_vocab (world_id, id, grp, name, prompt, parent, x, y, shipped, on_, pos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)', worldId, t.id, t.group, t.name, t.prompt, t.parent ?? null, t.x ?? null, t.y ?? null, i)));
  }
  return all<any>(d.db, `SELECT * FROM sound_vocab WHERE world_id = ? ${onlyOn ? 'AND on_ = 1' : ''} ORDER BY pos, name`, worldId).map(tagOut);
}

/** The model the library was heard with: the one that heard the most tracks. Null before Bard listened. */
export function modelOf(d: Deps): string | null {
  return one<{ model: string }>(d.db, 'SELECT model, COUNT(*) AS n FROM sound_listened WHERE error IS NULL GROUP BY model ORDER BY n DESC, MAX(at) DESC LIMIT 1')?.model ?? null;
}

export interface Heard { track: Track; key: string; vec: Float32Array }

/** The library's tracks Bard has heard with this model, each with its mean vector. */
export function heardTracks(d: Deps, worldId: string, model: string, tracks?: Track[]): Heard[] {
  const list = tracks ?? musicTracks(d, worldId);
  const byPath = new Map(list.map((t) => [t.path, t]));
  const rows = all<{ file_key: string; path: string; vec: Uint8Array }>(d.db, `SELECT l.file_key, l.path, v.vec FROM sound_listened l JOIN sound_vectors v ON v.file_key = l.file_key AND v.model = l.model AND v.clip_at = -1
    WHERE l.model = ? AND l.error IS NULL`, model);
  const out: Heard[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const t = byPath.get(r.path);
    if (!t || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push({ track: t, key: r.file_key, vec: Float32Array.from(fromBlob(r.vec)) });
  }
  return out;
}

/** Bard's vectors for these words, from the cache or from Bard (which must be set up for words it never heard). */
export async function textVectors(d: Deps, model: string, texts: string[], signal?: AbortSignal): Promise<Map<string, Float32Array>> {
  const out = new Map<string, Float32Array>();
  const missing: string[] = [];
  for (const t of [...new Set(texts)]) {
    const r = one<{ vec: Uint8Array }>(d.db, 'SELECT vec FROM sound_textvecs WHERE model = ? AND text = ?', model, t);
    if (r) out.set(t, Float32Array.from(fromBlob(r.vec))); else missing.push(t);
  }
  if (!missing.length) return out;
  if (!hasJob(d, 'listen')) throw new HttpError(400, 'Bard is not set up, and these tags have new words for it to learn. Set the Bard (listen) model under Admin → Models.');
  for (let i = 0; i < missing.length; i += 256) {
    const part = missing.slice(i, i + 256);
    const heard = await listenText(d, part, signal);
    if (heard.model && heard.model !== model) throw new HttpError(409, `Bard is running ${heard.model} now, but the library was heard with ${model}. Listen to the library again, or set Bard back to that model.`);
    tx(d.db, () => part.forEach((t, k) => {
      const v = unit(heard.vectors[k]);
      run(d.db, 'INSERT OR REPLACE INTO sound_textvecs (model, text, vec) VALUES (?, ?, ?)', model, t, toBlob(Array.from(v)));
      out.set(t, v);
    }));
  }
  return out;
}

const labelsOf = (d: Deps, worldId: string, tagId?: string) =>
  all<{ file_key: string; tag_id: string; yes: number }>(d.db, `SELECT file_key, tag_id, yes FROM sound_labels WHERE world_id = ?${tagId ? ' AND tag_id = ?' : ''}`, ...(tagId ? [worldId, tagId] : [worldId]));

const headOf = (d: Deps, worldId: string, model: string, tagId: string): Head | null => {
  const r = one<{ head: Uint8Array }>(d.db, 'SELECT head FROM sound_heads WHERE world_id = ? AND model = ? AND tag_id = ?', worldId, model, tagId);
  return r ? headFromBlob(r.head) : null;
};

const meanOf = (vs: ArrayLike<number>[]): Float32Array => {
  const m = new Float32Array(vs[0]?.length ?? 0);
  for (const v of vs) for (let i = 0; i < m.length; i++) m[i] += v[i] / vs.length;
  return m;
};
const minus = (a: ArrayLike<number>, b: ArrayLike<number>) => Float32Array.from(a as ArrayLike<number>, (x, i) => x - b[i]);

/**
 * Every heard track's z for every tag. CLAP puts all music near one spot and all words near another, so both are
 * measured from their own middle (the library's mean sound, the tag list's mean words). Then a tag counts for a track
 * when it fits better than it fits the library's usual track (z across tracks) and better than the track's other
 * tags do (z across tags): z is the mean of the two. With fewer than three tracks only the first is used.
 */
export function zMatrix(heard: Heard[], tvs: Float32Array[]): number[][] {
  if (!heard.length || !tvs.length) return heard.map(() => []);
  const ma = meanOf(heard.map((h) => h.vec)), mt = meanOf(tvs);
  const A = heard.map((h) => minus(h.vec, ma)), T = tvs.map((t) => minus(t, mt));
  const S = A.map((a) => T.map((t) => dot(a, t)));
  const Z = S.map((row) => row.map(() => 0));
  for (let k = 0; k < T.length; k++) {
    const st = stats(S.map((r) => r[k]), 1e-4);
    S.forEach((r, i) => { Z[i][k] = (r[k] - st.mean) / st.sd; });
  }
  if (heard.length >= 3 && T.length >= 3) {
    S.forEach((row, i) => {
      const st = stats(row, 1e-4);
      row.forEach((x, k) => { Z[i][k] = (Z[i][k] + (x - st.mean) / st.sd) / 2; });
    });
  }
  return Z;
}

/** How well each heard track fits a line of words, measured the same way (from the library's mean sound). */
export function wordsFit(heard: Heard[], tv: Float32Array, tagWords: Float32Array[]): number[] {
  const ma = meanOf(heard.map((h) => h.vec)), mt = tagWords.length ? meanOf(tagWords) : new Float32Array(tv.length);
  const t = minus(tv, mt);
  const sims = heard.map((h) => dot(minus(h.vec, ma), t));
  const { mean, sd } = stats(sims, 1e-4);
  return sims.map((x) => sure((x - mean) / sd));
}

/** (Re)train one tag's head from the GM's fixes, or drop it when there are too few. Needs the tag's z rows. */
function trainTag(d: Deps, worldId: string, model: string, tagId: string, heard: Heard[], zs: number[]) {
  const labels = new Map(labelsOf(d, worldId, tagId).map((l) => [l.file_key, !!l.yes]));
  const rows = heard.map((h, i) => ({ z: zs[i], vec: h.vec, yes: labels.get(h.key) })).filter((r) => r.yes !== undefined) as { z: number; vec: Float32Array; yes: boolean }[];
  const yes = rows.filter((r) => r.yes).length, no = rows.length - yes;
  if (yes < MIN_YES || no < MIN_NO) { run(d.db, 'DELETE FROM sound_heads WHERE world_id = ? AND model = ? AND tag_id = ?', worldId, model, tagId); return null; }
  const h = trainHead(rows);
  run(d.db, 'INSERT OR REPLACE INTO sound_heads (world_id, model, tag_id, head, yes_n, no_n, accuracy, trained_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', worldId, model, tagId, headToBlob(h), yes, no, h.accuracy, now());
  return h;
}

/**
 * Tag the world's heard tracks: every tag (or just `only`) gets a sureness per track, from its learned head when it
 * has one, else from the words alone. `train` retrains the heads first (after a fix).
 */
export async function retag(d: Deps, worldId: string, o: { only?: string[]; train?: boolean; signal?: AbortSignal } = {}) {
  const model = modelOf(d);
  if (!model) throw new HttpError(400, 'Bard has not heard the library yet. Press "Listen to the library" on the Tagger tab first.');
  // Every tag is scored (a track's z compares its tags with each other); only `only` tags are retrained and written.
  const all_ = vocab(d, worldId);
  const tags = all_.filter((t) => !o.only || o.only.includes(t.id));
  const heard = heardTracks(d, worldId, model);
  const tv = await textVectors(d, model, all_.map((t) => t.prompt), o.signal);
  const Z = zMatrix(heard, all_.map((t) => tv.get(t.prompt)!));
  // Step 4: genres from the file's tags and the web push each tag a little (lookup.ts). Bard's score stays the larger part.
  const web = webHints(d, worldId, all_);
  const rows: [string, string, number, number][] = [];
  for (const t of tags) {
    const k = all_.indexOf(t);
    const zs = heard.map((_, i) => Z[i][k]);
    const head = o.train ? trainTag(d, worldId, model, t.id, heard, zs) : headOf(d, worldId, model, t.id);
    heard.forEach((h, i) => rows.push([h.key, t.id, nudge(head ? headP(head, zs[i], h.vec) : sure(zs[i]), web.get(h.key)?.get(t.id)), zs[i]]));
  }
  tx(d.db, () => {
    if (o.only) for (const t of tags) run(d.db, 'DELETE FROM sound_tags WHERE world_id = ? AND model = ? AND tag_id = ?', worldId, model, t.id);
    else run(d.db, 'DELETE FROM sound_tags WHERE world_id = ? AND model = ?', worldId, model);
    for (const r of rows) run(d.db, 'INSERT INTO sound_tags (world_id, model, file_key, tag_id, p, z) VALUES (?, ?, ?, ?, ?, ?)', worldId, model, ...r);
    run(d.db, 'INSERT INTO vibetag_world (world_id, tagged_at, tagged_model) VALUES (?, ?, ?) ON CONFLICT(world_id) DO UPDATE SET tagged_at = excluded.tagged_at, tagged_model = excluded.tagged_model', worldId, now(), model);
  });
  tagsChanged(worldId);
  return { model, tracks: heard.length, tags: tags.length };
}

export type TagState = 'on' | 'maybe' | 'off';
export interface TrackTag { id: string; name: string; group: Group; p: number; src: 'gm' | 'learned' | 'heard'; state: TagState }

/** Every tag's sureness for every tagged track: file key → tag id → { p, src }. The GM's fixes count as sure. */
export function tagTable(d: Deps, worldId: string, model: string): Map<string, Map<string, { p: number; src: TrackTag['src'] }>> {
  const out = new Map<string, Map<string, { p: number; src: TrackTag['src'] }>>();
  const learned = new Set(all<{ tag_id: string }>(d.db, 'SELECT tag_id FROM sound_heads WHERE world_id = ? AND model = ?', worldId, model).map((r) => r.tag_id));
  for (const r of all<{ file_key: string; tag_id: string; p: number }>(d.db, 'SELECT file_key, tag_id, p FROM sound_tags WHERE world_id = ? AND model = ?', worldId, model)) {
    let m = out.get(r.file_key);
    if (!m) { m = new Map(); out.set(r.file_key, m); }
    m.set(r.tag_id, { p: r.p, src: learned.has(r.tag_id) ? 'learned' : 'heard' });
  }
  for (const l of labelsOf(d, worldId)) {
    let m = out.get(l.file_key);
    if (!m) { m = new Map(); out.set(l.file_key, m); }
    m.set(l.tag_id, { p: l.yes ? 1 : 0, src: 'gm' });
  }
  return out;
}

export const stateOf = (p: number): TagState => (p >= APPLY ? 'on' : p >= MAYBE ? 'maybe' : 'off');

/** A track's tags as the Tags page shows them: on and maybe ones, and the GM's own no's. */
export function trackTags(tags: Tag[], row: Map<string, { p: number; src: TrackTag['src'] }> | undefined): TrackTag[] {
  if (!row) return [];
  const out: TrackTag[] = [];
  for (const t of tags) {
    const v = row.get(t.id);
    if (!v) continue;
    const st = stateOf(v.p);
    if (st === 'off' && v.src !== 'gm') continue;
    out.push({ id: t.id, name: t.name, group: t.group, p: Math.round(v.p * 1000) / 1000, src: v.src, state: st });
  }
  return out.sort((a, b) => b.p - a.p);
}

/** Where the tagger would put a track on the mood map: its mood tags with a corner, weighted by how sure. */
export function spotFrom(tags: Tag[], row: Map<string, { p: number }> | undefined): { x: number; y: number } | null {
  if (!row) return null;
  let wx = 0, wy = 0, ws = 0;
  for (const t of tags) {
    if (t.x === null || t.y === null) continue;
    const p = row.get(t.id)?.p;
    if (p === undefined) continue;
    const w = p * p;
    wx += w * t.x; wy += w * t.y; ws += w;
  }
  if (ws < 1e-6) return null;
  return { x: Math.round((wx / ws) * 1000) / 1000, y: Math.round((wy / ws) * 1000) / 1000 };
}

// The board asks for spots on every library read, so they are kept until the world's tags change.
const tagVersion = new Map<string, number>();
export const tagsChanged = (worldId: string) => tagVersion.set(worldId, (tagVersion.get(worldId) ?? 0) + 1);
const spotCache = new WeakMap<Deps, Map<string, { stamp: string; spots: Map<string, { x: number; y: number }> }>>();

/** The tagger's mood spots for tracks that have none (the GM's spot, moods.yaml and folder names all win). */
export function taggerSpots(d: Deps, worldId: string, tracks: Track[]): Map<string, { x: number; y: number }> {
  const w = one<{ tagged_model: string | null }>(d.db, 'SELECT tagged_model FROM vibetag_world WHERE world_id = ?', worldId);
  if (!w?.tagged_model || !tracks.length) return new Map();
  const stamp = `${tagVersion.get(worldId) ?? 0}|${w.tagged_model}|${indexOf(d).scannedAt}|${tracks.map((t) => t.id).join(',')}`;
  let c = spotCache.get(d);
  if (!c) { c = new Map(); spotCache.set(d, c); }
  const hit = c.get(worldId);
  if (hit?.stamp === stamp) return hit.spots;
  const out = new Map<string, { x: number; y: number }>();
  const tags = vocab(d, worldId);
  const table = tagTable(d, worldId, w.tagged_model);
  for (const h of heardTracks(d, worldId, w.tagged_model, tracks)) {
    const s = spotFrom(tags, table.get(h.key));
    if (s) out.set(h.track.id, s);
  }
  c.set(worldId, { stamp, spots: out });
  return out;
}

/** A GM's fix: yes, no, or null to take it back. Retrains that tag and retags it. */
export async function setLabel(d: Deps, worldId: string, trackId: string, tagId: string, yes: boolean | null) {
  const model = modelOf(d);
  if (!model) throw new HttpError(400, 'Bard has not heard the library yet.');
  if (!vocab(d, worldId, false).some((t) => t.id === tagId)) throw new HttpError(404, 'Tag not found');
  const h = heardTracks(d, worldId, model).find((x) => x.track.id === trackId);
  if (!h) throw new HttpError(404, 'Track not found, or Bard has not heard it yet');
  if (yes === null) run(d.db, 'DELETE FROM sound_labels WHERE world_id = ? AND file_key = ? AND tag_id = ?', worldId, h.key, tagId);
  else run(d.db, 'INSERT OR REPLACE INTO sound_labels (world_id, file_key, tag_id, yes, at) VALUES (?, ?, ?, ?, ?)', worldId, h.key, tagId, yes ? 1 : 0, now());
  await retag(d, worldId, { only: [tagId], train: true });
  return h;
}

/** Each tag's fixes and whether it has learned from them yet. */
export function headsView(d: Deps, worldId: string) {
  const model = modelOf(d);
  const counts = new Map<string, { yes: number; no: number }>();
  for (const l of labelsOf(d, worldId)) {
    const c = counts.get(l.tag_id) ?? { yes: 0, no: 0 };
    if (l.yes) c.yes++; else c.no++;
    counts.set(l.tag_id, c);
  }
  const heads = new Map(all<any>(d.db, 'SELECT tag_id, accuracy, trained_at FROM sound_heads WHERE world_id = ? AND model = ?', worldId, model ?? '').map((r) => [r.tag_id, r]));
  return vocab(d, worldId).map((t) => {
    const c = counts.get(t.id) ?? { yes: 0, no: 0 };
    const h = heads.get(t.id);
    return { id: t.id, name: t.name, group: t.group, yes: c.yes, no: c.no, learned: !!h, accuracy: h ? Math.round(h.accuracy * 100) / 100 : null, trainedAt: h?.trained_at ?? null, needs: { yes: Math.max(0, MIN_YES - c.yes), no: Math.max(0, MIN_NO - c.no) } };
  });
}

/** Turn words ("tense forest fight") into tag ids, and the words no tag took. */
export function wordsToTags(tags: Tag[], words: string): { tags: string[]; rest: string } {
  const low = words.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ');
  const found: string[] = [];
  let rest = ` ${low} `;
  // Longest names first, so "boss fight" wins over "fight".
  const names = tags.flatMap((t) => [t.name.toLowerCase(), t.id]).map((n) => ({ n, id: tags.find((t) => t.name.toLowerCase() === n || t.id === n)!.id })).sort((a, b) => b.n.length - a.n.length);
  for (const { n, id } of names) {
    const re = new RegExp(`\\s${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s`, 'g');
    if (re.test(rest)) { if (!found.includes(id)) found.push(id); rest = rest.replace(re, ' '); }
  }
  for (const w of rest.split(/\s+/).filter(Boolean)) {
    const id = ALIASES[w];
    if (id && tags.some((t) => t.id === id)) { if (!found.includes(id)) found.push(id); rest = rest.replace(new RegExp(`\\s${w}\\s`), ' '); }
  }
  const left = rest.split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).join(' ');
  return { tags: found, rest: left };
}
const STOP = new Set(['the', 'and', 'for', 'some', 'music', 'song', 'track', 'theme', 'play', 'with', 'something', 'that', 'this', 'like', 'kind', 'feel', 'feeling', 'vibe', 'scene', 'very', 'bit', 'more', 'less']);

export function checkGroup(v: unknown): Group {
  if (typeof v !== 'string' || !(GROUPS as readonly string[]).includes(v)) throw new HttpError(400, `group must be one of ${GROUPS.join(', ')}`);
  return v as Group;
}

export const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'tag';

/** The Tags page's list: heard tracks, least sure first (or those with one tag). */
export function reviewList(d: Deps, worldId: string, o: { tag?: string; state?: TagState; q?: string; offset: number; limit: number }) {
  const model = modelOf(d);
  const w = one<{ tagged_at: string | null; tagged_model: string | null }>(d.db, 'SELECT tagged_at, tagged_model FROM vibetag_world WHERE world_id = ?', worldId);
  if (!model) return { model: null, taggedAt: null, stale: false, total: 0, tracks: [] };
  const tags = vocab(d, worldId);
  const table = tagTable(d, worldId, model);
  const heard = heardTracks(d, worldId, model);
  let list = heard.map((h) => {
    const row = table.get(h.key);
    const ps = row ? tags.map((t) => row.get(t.id)).filter((v) => v && v.src !== 'gm').map((v) => v!.p) : [];
    return { h, row, doubt: doubt(ps) };
  });
  if (o.tag) list = list.filter((x) => { const v = x.row?.get(o.tag!); return v && (o.state ? stateOf(v.p) === o.state : stateOf(v.p) !== 'off'); });
  if (o.q) { const q = o.q.toLowerCase(); list = list.filter((x) => x.h.track.path.toLowerCase().includes(q)); }
  list.sort((a, b) => b.doubt - a.doubt || a.h.track.path.localeCompare(b.h.track.path));
  const discogs = lookupSettings(d, worldId).discogs;
  return {
    model, taggedAt: w?.tagged_at ?? null, stale: !w?.tagged_model || w.tagged_model !== model,
    untagged: heard.filter((h) => !table.has(h.key)).length,
    total: list.length,
    tracks: list.slice(o.offset, o.offset + o.limit).map((x) => ({ ...trackOut(x.h, tags, x.row), web: genresOf(d, x.h.key, discogs) })),
  };
}

export const trackOut = (h: Heard, tags: Tag[], row: Map<string, { p: number; src: TrackTag['src'] }> | undefined) => ({
  id: h.track.id, path: h.track.path, title: h.track.title, area: h.track.area, mood: h.track.mood, duration: h.track.duration,
  tags: trackTags(tags, row), spot: spotFrom(tags, row),
});

/** "Sounds like this": the tracks whose sound is nearest. */
export function soundsLike(d: Deps, worldId: string, trackId: string, n = 10) {
  const model = modelOf(d);
  if (!model) throw new HttpError(400, 'Bard has not heard the library yet.');
  const heard = heardTracks(d, worldId, model);
  const me = heard.find((h) => h.track.id === trackId);
  if (!me) throw new HttpError(404, 'Track not found, or Bard has not heard it yet');
  const tags = vocab(d, worldId);
  const table = tagTable(d, worldId, model);
  return heard.filter((h) => h !== me).map((h) => ({ h, sim: dot(me.vec, h.vec) })).sort((a, b) => b.sim - a.sim).slice(0, n)
    .map((x) => ({ ...trackOut(x.h, tags, table.get(x.h.key)), likeness: Math.round(x.sim * 1000) / 1000 }));
}

/** Files in the library index by id (for the picker and the play routes). */
export const libraryHas = (d: Deps, trackId: string) => indexOf(d).files.get(trackId)?.kind === 'music';
