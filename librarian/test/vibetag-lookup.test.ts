// Music tagger step 4: who a file is (its tags, else its name or folders), genres from Wikidata and Discogs (both
// faked here), and how the genres push the tags Bard gives. Bard is faked as in vibetag-tags.test.ts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { one, run } from '../src/core/db.ts';
import { toneWav, baseOf } from './soundTone.ts';
import { fileKey, toBlob } from '../src/features/vibetag/clips.ts';
import { genreHints, nudge, whoFromName, whoOf, splitGenres } from '../src/features/vibetag/lookup.ts';
import { DEFAULT_VOCAB } from '../src/features/vibetag/vocab.ts';

const MODEL = 'Xenova/larger_clap_music_and_speech';
const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123';
let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
let W = '';
const V = () => `/api/worlds/${W}/vibetag`;
const TAGS = DEFAULT_VOCAB.map((t) => ({ ...t, parent: t.parent ?? null, x: t.x ?? null, y: t.y ?? null, shipped: true, on: true }));

const axisOf = (text: string): number[] => {
  const s = text.toLowerCase();
  if (/battle|fast|action|war|fight/.test(s)) return [1, 0, 0, 0];
  if (/calm|peaceful|resting|relaxing|gentle/.test(s)) return [0, 1, 0, 0];
  if (/town|tavern|market|lute/.test(s)) return [0, 0, 1, 0];
  return [0, 0, 0, 1];
};

// The fake web: artists Wikidata knows, the genres of their works, and Discogs releases.
const WD_ARTISTS: Record<string, string> = { 'iron anvil': 'Q101', 'the meadowlarks': 'Q102', 'harbor crew': 'Q103' };
const WD_ARTIST_GENRES: Record<string, string[]> = { Q101: ['heavy metal'], Q102: ['folk music'], Q103: ['pop music'] };
const WD_WORKS: Record<string, { q: string; title: string; genres: string[] }[]> = { Q103: [{ q: 'Q900', title: 'haul away', genres: ['sea shanty'] }] };
const seen: string[] = [];
let discogsAuth: string | null = null;
let discogsStatus = 200;
const fakeFetch: typeof fetch = async (input: any, init: any = {}) => {
  const u = new URL(String(input));
  seen.push(u.host);
  if (u.host === 'bard.test' && u.pathname === '/clap/text') {
    const j = JSON.parse(String(init.body));
    return Response.json({ model: MODEL, dims: 4, embeddings: j.texts.map(axisOf) });
  }
  const ua = new Headers(init.headers).get('user-agent') ?? '';
  assert.match(ua, /Alexandria/, 'every web call says who it is');
  if (u.host === 'www.wikidata.org') {
    const text = (u.searchParams.get('search') ?? '').toLowerCase();
    const id = WD_ARTISTS[text];
    const works = Object.values(WD_WORKS).flat().filter((w) => w.title === text).map((w) => ({ id: w.q }));
    return Response.json({ search: id ? [{ id: 'Q1' }, { id }] : [{ id: 'Q2' }, ...works] });
  }
  if (u.host === 'query.wikidata.org') {
    const q = u.searchParams.get('query') ?? '';
    const ids = [...(/VALUES \?a \{([^}]*)\}/.exec(q)?.[1] ?? '').matchAll(/wd:(Q\d+)/g)].map((m) => m[1]);
    const wantWorks = [...q.matchAll(/VALUES \?w \{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/wd:(Q\d+)/g)].map((x) => x[1]));
    const b: any[] = [];
    for (const a of ids) {
      for (const g of WD_ARTIST_GENRES[a] ?? []) b.push({ a: { value: `http://www.wikidata.org/entity/${a}` }, level: { value: 'artist' }, gl: { value: g } });
      for (const w of WD_WORKS[a] ?? []) if (wantWorks.includes(w.q)) for (const g of w.genres) b.push({ a: { value: `http://www.wikidata.org/entity/${a}` }, w: { value: `http://www.wikidata.org/entity/${w.q}` }, level: { value: 'song' }, gl: { value: g } });
    }
    return Response.json({ results: { bindings: b } });
  }
  if (u.host === 'api.discogs.com') {
    discogsAuth = new Headers(init.headers).get('authorization');
    if (discogsStatus !== 200) return new Response('{}', { status: discogsStatus });
    if ((u.searchParams.get('artist') ?? '').toLowerCase() === 'the meadowlarks') return Response.json({ results: [{ id: 7, uri: '/release/7-Meadow', genre: ['Folk, World, & Country'], style: ['Celtic'] }, { id: 8, uri: '/release/8', genre: ['Folk, World, & Country'], style: ['Celtic', 'Ballad'] }] });
    return Response.json({ results: [] });
  }
  return new Response('{}', { status: 404 });
};

// Files: by name, by folders, by the file's own tags (written by ffmpeg), and one nobody can name.
const LIB: Record<string, { v: number[]; meta?: Record<string, string> }> = {
  'battle/Iron Anvil - Hammerfall.wav': { v: [0.6, 0.4, 0, 0.3] },
  'The Meadowlarks/Green Hills/02 - Dawn.wav': { v: [0.1, 0.7, 0.3, 0.2] },
  'sea/track01.wav': { v: [0.2, 0.2, 0.6, 0.4], meta: { artist: 'Harbor Crew', title: 'Haul Away', genre: 'Shanty' } },
  'town/calm/brook.wav': { v: [0, 0.9, 0.2, 0.1] },
  'misc/odd.wav': { v: [0.3, 0.3, 0.3, 1] },
};
const abs = (rel: string) => path.join(tmp, 'data/music', rel);
const unit = (v: number[]) => { const n = Math.hypot(...v); return v.map((x) => x / n); };

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body: json, text };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
async function lookupDone() {
  for (let i = 0; i < 200; i++) {
    const s = await ok('GET', `${V()}/lookup`, T.gm);
    if (s.running && s.running.state !== 'running') return s;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('the lookup never finished');
}
const review = async () => (await ok('GET', `${V()}/review?limit=50`, T.gm)).tracks as any[];
const byPath = (list: any[], rel: string) => list.find((t) => t.path === rel);
const pOf = (t: any, id: string) => t.tags.find((x: any) => x.id === id)?.p ?? 0;
/** The stored chance, also for a tag too unlikely to be shown. */
const rawP = (rel: string, id: string) => one<{ p: number }>(deps.db, 'SELECT p FROM sound_tags WHERE world_id = ? AND file_key = ? AND tag_id = ?', W, fileKey(abs(rel)), id)!.p;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-vibelookup-'));
  for (const [rel, f] of Object.entries(LIB)) {
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
    if (f.meta) {
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=1', ...Object.entries(f.meta).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), '-y', abs(rel)]);
    } else fs.writeFileSync(abs(rel), toneWav(1, 200 + rel.length));
  }
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_MODEL_LISTEN_URL: 'http://bard.test', ALX_MODEL_LISTEN_MODEL: 'music-speech', ALX_LOOKUP_GAP_MS: '0' }, fetch: fakeFetch });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = baseOf(server);
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' });
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Songland', gmAccountId: gm.account.id })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).token;
  for (const [rel, f] of Object.entries(LIB)) {
    const key = fileKey(abs(rel));
    run(deps.db, 'INSERT INTO sound_listened (file_key, model, path, duration, clips, at) VALUES (?, ?, ?, 1, 1, ?)', key, MODEL, rel, new Date().toISOString());
    run(deps.db, 'INSERT INTO sound_vectors (file_key, model, clip_at, dims, vec) VALUES (?, ?, -1, 4, ?)', key, MODEL, toBlob(unit(f.v)));
  }
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestVibetagLookup_WhoFromTheName', () => {
  assert.deepEqual(whoFromName('battle/Iron Anvil - Hammerfall.mp3'), { artist: 'Iron Anvil', title: 'Hammerfall', album: null });
  assert.deepEqual(whoFromName('07. Iron Anvil – Hammerfall (Official Video).mp3'), { artist: 'Iron Anvil', title: 'Hammerfall', album: null }, 'track numbers and video junk go');
  assert.deepEqual(whoFromName('Dawn by The Meadowlarks.flac'), { artist: 'The Meadowlarks', title: 'Dawn', album: null });
  assert.deepEqual(whoFromName('The Meadowlarks/Green Hills/02 - Dawn.flac'), { artist: 'The Meadowlarks', title: 'Dawn', album: 'Green Hills' });
  assert.equal(whoFromName('town/calm/brook.mp3', new Set(['town', 'calm'])), null, 'scene and mood folders are not an artist');
  assert.equal(whoFromName('misc/odd.mp3'), null);
  const w = whoOf({ artist: 'Harbor Crew', title: 'Haul Away', genre: 'Shanty; Folk' }, 'sea/track01.mp3');
  assert.equal(w.src, 'tags');
  assert.deepEqual(w.genres, ['Shanty', 'Folk']);
  assert.deepEqual(splitGenres('(17)'), [], 'old numbered ID3 genres are dropped');
});

test('TestVibetagLookup_GenresPushTags', () => {
  const metal = genreHints('heavy metal', TAGS);
  assert.ok(metal.get('action')! > 0 && metal.get('combat')! > 0 && metal.get('calm')! < 0);
  const celtic = genreHints('Celtic folk', TAGS);
  assert.ok(celtic.get('celtic')! > 0.5 && celtic.get('folk')! > 0.5 && celtic.get('tavern')! > 0);
  const mine = genreHints('swamp blues', [...TAGS, { id: 'swamp', group: 'setting', name: 'Swamp', prompt: 'murky swamp music', parent: null, x: null, y: null, shipped: false, on: true }]);
  assert.equal(mine.get('swamp'), 0.5, 'a genre that names a GM tag pushes it');
  assert.equal(nudge(0.6, undefined), 0.6);
  assert.ok(nudge(0.5, 1) > 0.7 && nudge(0.5, -1) < 0.3);
  assert.ok(nudge(0.1, 1) < 0.4, 'a web push alone does not beat a clear no from Bard');
});

test('TestVibetagLookup_PlayersCannotUseIt', async () => {
  for (const [m, u] of [['GET', '/lookup'], ['PUT', '/lookup'], ['POST', '/lookup/run'], ['POST', '/lookup/stop']]) {
    assert.equal((await call(m, V() + u, T.jess, m === 'GET' ? undefined : {})).status, 403, `${m} ${u}`);
  }
});

test('TestVibetagLookup_WikidataGenresMoveTags', async () => {
  await ok('POST', `${V()}/tags/run`, T.gm, {});
  const before_ = await review();
  const s0 = await ok('GET', `${V()}/lookup`, T.gm);
  assert.equal(s0.on, true, 'web lookup is on by default');
  assert.equal(s0.discogs, false);
  await ok('POST', `${V()}/lookup/run`, T.gm, {});
  const s = await lookupDone();
  assert.equal(s.running.state, 'finished');
  assert.equal(s.running.done, 5);
  assert.equal(s.counts.known, 3, 'three of five files have an artist and a title');
  assert.equal(s.counts.bySource.wikidata, 3);
  assert.ok(!seen.includes('api.discogs.com'), 'no Discogs call without a token');

  const after_ = await review();
  const metal = byPath(after_, 'battle/Iron Anvil - Hammerfall.wav');
  assert.deepEqual(metal.web.sources.map((x: any) => [x.source, x.genres]), [['wikidata', ['heavy metal']]]);
  assert.equal(metal.web.from, 'name');
  assert.ok(pOf(metal, 'action') > pOf(byPath(before_, 'battle/Iron Anvil - Hammerfall.wav'), 'action'), 'the tags were done again with the genres');
  const sea = byPath(after_, 'sea/track01.wav');
  assert.equal(sea.web.from, 'tags');
  assert.deepEqual(sea.web.sources.map((x: any) => [x.source, x.genres]), [['file', ['Shanty']], ['wikidata', ['sea shanty']]], 'the song itself wins over the artist');
  assert.match(sea.web.sources[1].url, /wikidata\.org\/wiki\/Q900$/);
  const seaBefore = byPath(before_, 'sea/track01.wav');
  assert.ok(pOf(sea, 'voyage') > pOf(seaBefore, 'voyage') + 0.1, 'a sea shanty leans to Sea voyage');
  assert.equal(byPath(after_, 'town/calm/brook.wav').web.from, 'none');

  // Off: the genres stop counting (they are kept).
  await ok('PUT', `${V()}/lookup`, T.gm, { on: false });
  await ok('POST', `${V()}/tags/run`, T.gm, {});
  assert.ok(pOf(byPath(await review(), 'sea/track01.wav'), 'voyage') < pOf(sea, 'voyage'));
  assert.equal((await call('POST', `${V()}/lookup/run`, T.gm, {})).status, 400);
  await ok('PUT', `${V()}/lookup`, T.gm, { on: true });
});

test('TestVibetagLookup_DiscogsWithTheGMsToken', async () => {
  assert.equal((await call('PUT', `${V()}/lookup`, T.gm, { discogsToken: 'short' })).status, 400);
  const saved = await ok('PUT', `${V()}/lookup`, T.gm, { discogsToken: TOKEN });
  assert.deepEqual(saved, { on: true, discogs: true });
  const view = await call('GET', `${V()}/lookup`, T.gm);
  assert.ok(!view.text.includes(TOKEN), 'the token never goes back to a page');
  assert.match(view.body.discogsNotice, /not affiliated/);
  const pre = rawP('The Meadowlarks/Green Hills/02 - Dawn.wav', 'celtic');
  await ok('POST', `${V()}/lookup/run`, T.gm, {});
  const s = await lookupDone();
  assert.equal(s.running.state, 'finished');
  assert.equal(discogsAuth, `Discogs token=${TOKEN}`);
  const dawn = byPath(await review(), 'The Meadowlarks/Green Hills/02 - Dawn.wav');
  const dg = dawn.web.sources.find((x: any) => x.source === 'discogs');
  assert.deepEqual(dg.genres, ['Folk, World, & Country', 'Celtic'], 'only genres on both releases count');
  assert.equal(dg.url, 'https://www.discogs.com/release/7-Meadow', 'Discogs data goes out with its link');
  assert.ok(rawP('The Meadowlarks/Green Hills/02 - Dawn.wav', 'celtic') > pre + 0.05, 'Discogs says Celtic, so the tag leans that way');

  // A refused token stops the run with a plain error.
  discogsStatus = 401;
  await ok('POST', `${V()}/lookup/run`, T.gm, { force: true });
  const bad = await lookupDone();
  assert.equal(bad.running.state, 'failed');
  assert.match(bad.running.error, /refused the key/);
  discogsStatus = 200;
  // Removing the token hides Discogs genres again.
  await ok('PUT', `${V()}/lookup`, T.gm, { discogsToken: null });
  const again = byPath(await review(), 'The Meadowlarks/Green Hills/02 - Dawn.wav');
  assert.ok(!again.web.sources.some((x: any) => x.source === 'discogs'));
});
