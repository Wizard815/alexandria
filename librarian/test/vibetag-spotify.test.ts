// Music tagger step 5: approved Spotify playlists (song name, artist and playlist only), the GM's playlist labels and
// song tags, genres by name from the web, and the picker playing a song on the GM's own Spotify. Spotify and Wikidata
// are faked. Bard is not set up at all: nothing here may need it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { all, run } from '../src/core/db.ts';
import { baseOf } from './soundTone.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
let W = '';
const V = () => `/api/worlds/${W}/vibetag`;
const PL1 = '37i9dQZF1DXabc0000001';
const PL2 = '37i9dQZF1DXabc0000002';

const song = (id: string, name: string, artist: string) => ({ item: { type: 'track', id, name, uri: `spotify:track:${id}`, artists: [{ name: artist }], duration_ms: 1, popularity: 50 } });
const PLAYLISTS: Record<string, { name: string; pages: any[][] }> = {
  [PL1]: { name: 'Tavern nights', pages: [[song('sp00000000001', 'Drunken Sailor Jig', 'The Meadowlarks'), song('sp00000000002', 'Ale and Song', 'Harbor Crew')], [song('sp00000000003', 'Hearthfire', 'The Meadowlarks'), { item: { type: 'episode', id: 'ep0000000001', name: 'A podcast' } }, { item: { type: 'track', id: null, is_local: true, name: 'local.mp3' } }]] },
  [PL2]: { name: 'Battle!', pages: [[{ track: song('sp00000000009', 'Steel Rain', 'Iron Anvil').item }, song('sp00000000002', 'Ale and Song', 'Harbor Crew')]] },
};
const spotifyCalls: { method: string; path: string; body: any }[] = [];
let refuse = false;
const fakeFetch: typeof fetch = async (input: any, init: any = {}) => {
  const u = new URL(String(input));
  if (u.host === 'api.spotify.com') {
    spotifyCalls.push({ method: init.method ?? 'GET', path: u.pathname + u.search, body: init.body ? JSON.parse(String(init.body)) : null });
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer live-token');
    if (refuse) return new Response('{}', { status: 403 });
    if (u.pathname === '/v1/me/player/play') return new Response(null, { status: 204 });
    const m = /^\/v1\/playlists\/([^/]+)(\/items)?$/.exec(u.pathname);
    const pl = m && PLAYLISTS[m[1]];
    if (!pl) return new Response('{}', { status: 404 });
    if (!m![2]) return Response.json({ name: pl.name });
    const page = Number(u.searchParams.get('offset') ?? 0) / 50;
    const next = page + 1 < pl.pages.length ? `https://api.spotify.com/v1/playlists/${m![1]}/items?limit=50&offset=${(page + 1) * 50}` : null;
    return Response.json({ items: pl.pages[page] ?? [], next });
  }
  if (u.host === 'www.wikidata.org') {
    const q = (u.searchParams.get('search') ?? '').toLowerCase();
    return Response.json({ search: q === 'iron anvil' ? [{ id: 'Q101' }] : [] });
  }
  if (u.host === 'query.wikidata.org') return Response.json({ results: { bindings: [{ a: { value: 'http://www.wikidata.org/entity/Q101' }, level: { value: 'artist' }, gl: { value: 'heavy metal' } }] } });
  throw new Error(`unexpected fetch ${u}`);
};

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
const songs = async (qs = '') => (await ok('GET', `${V()}/spotify/songs?limit=100${qs}`, T.gm)).songs as any[];
const tagOf = (s: any, id: string) => s.tags.find((t: any) => t.id === id);

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-vibespotify-'));
  fs.mkdirSync(path.join(tmp, 'data/music'), { recursive: true });
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_LOOKUP_GAP_MS: '0' }, fetch: fakeFetch });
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
  // The GM signed in to Spotify before (sound/spotify.ts keeps this).
  run(deps.db, 'INSERT INTO sound_spotify (world_id, client_id, refresh_token, access_token, expires_at) VALUES (?, ?, ?, ?, ?)', W, 'abcdef0123456789', 'refresh', 'live-token', Date.now() + 3600_000);
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestVibetagSpotify_PlayersCannotUseIt', async () => {
  for (const [m, u] of [['GET', '/spotify'], ['PUT', '/spotify'], ['POST', '/spotify/playlists'], ['GET', '/spotify/songs'], ['PUT', '/spotify/songs/x/combat']]) {
    assert.equal((await call(m, V() + u, T.jess, m === 'GET' ? undefined : {})).status, 403, `${m} ${u}`);
  }
});

test('TestVibetagSpotify_ApprovedPlaylistsKeepOnlyNameArtistPlaylist', async () => {
  const v0 = await ok('GET', `${V()}/spotify`, T.gm);
  assert.equal(v0.source, 'library', 'the library stays the source until the GM picks Spotify');
  assert.equal(v0.connected, true);
  assert.equal((await call('POST', `${V()}/spotify/playlists`, T.gm, { link: 'https://example.com/x' })).status, 400);
  assert.equal((await call('POST', `${V()}/spotify/playlists`, T.gm, { link: `https://open.spotify.com/playlist/${PL1}`, tags: ['nope'] })).status, 400);
  const v1 = await ok('POST', `${V()}/spotify/playlists`, T.gm, { link: `https://open.spotify.com/playlist/${PL1}?si=abc`, tags: ['tavern', 'joyful'] });
  assert.equal(v1.playlists[0].name, 'Tavern nights');
  assert.equal(v1.playlists[0].songs, 3, 'both pages read; the episode and the local file left out');
  assert.ok(spotifyCalls.some((c) => c.path.startsWith(`/v1/playlists/${PL1}/items`)), 'the 2026 /items endpoint is used');
  await ok('POST', `${V()}/spotify/playlists`, T.gm, { link: `spotify:playlist:${PL2}`, tags: ['combat'] });
  // Nothing but the name, the artists, the id and the playlist is kept.
  const cols = all<any>(deps.db, 'PRAGMA table_info(sp_songs)').map((c) => c.name);
  assert.deepEqual(cols.sort(), ['artists', 'id', 'name', 'world_id']);
  assert.ok(!JSON.stringify(all(deps.db, 'SELECT * FROM sp_songs')).includes('popularity'));

  const list = await songs();
  assert.equal(list.length, 4, 'a song in two playlists is one song');
  const ale = list.find((s) => s.name === 'Ale and Song');
  assert.deepEqual(ale.playlists.sort(), [PL1, PL2].sort());
  assert.equal(tagOf(ale, 'tavern').src, 'playlist');
  assert.equal(tagOf(ale, 'combat').src, 'playlist', 'labels of every playlist a song is in count');
  // The GM's own tag on a song beats the playlist label.
  await ok('PUT', `${V()}/spotify/songs/sp00000000002/combat`, T.gm, { yes: false });
  const ale2 = (await songs()).find((s) => s.name === 'Ale and Song');
  assert.equal(tagOf(ale2, 'combat').src, 'gm');
  assert.equal(tagOf(ale2, 'combat').p, 0);
  assert.equal((await songs('&q=meadowlarks')).length, 2);
  assert.equal((await songs(`&playlist=${PL2}`)).length, 2);
});

test('TestVibetagSpotify_GenresByNameOnlyReachMaybe', async () => {
  // The lookup run (POST /lookup/run) needs music files; this world has only Spotify, so the songs' part runs alone.
  const { lookupSongs } = await import('../src/features/vibetag/spotifylists.ts');
  await lookupSongs(deps, W, { token: null, gapMs: 0 });
  const steel = (await songs()).find((s) => s.name === 'Steel Rain');
  assert.deepEqual(steel.web.sources.map((x: any) => [x.source, x.genres]), [['wikidata', ['heavy metal']]]);
  assert.equal(tagOf(steel, 'action').src, 'web');
  assert.equal(tagOf(steel, 'action').state, 'maybe', 'web genres alone never make a sure tag');
  assert.equal(tagOf(steel, 'combat').src, 'playlist', 'a playlist label beats a web genre');
});

test('TestVibetagSpotify_PickerPlaysOnTheGMsSpotify', async () => {
  // Library source: no Spotify songs in the picks (and the library is empty).
  assert.deepEqual((await ok('POST', `${V()}/pick`, T.gm, { vibe: 'tavern' })).picks, []);
  assert.equal((await call('PUT', `${V()}/spotify`, T.gm, { source: 'radio' })).status, 400);
  await ok('PUT', `${V()}/spotify`, T.gm, { source: 'spotify' });
  const picks = (await ok('POST', `${V()}/pick`, T.gm, { vibe: 'tavern' })).picks;
  assert.ok(picks.length >= 3 && picks.every((p: any) => p.id.startsWith('sp:')));
  assert.ok(!picks.slice(0, 3).some((p: any) => p.id === 'sp:sp00000000009'), 'the battle song is not a tavern pick');
  const fight = (await ok('POST', `${V()}/pick`, T.gm, { vibe: 'combat' })).picks;
  assert.equal(fight[0].id, 'sp:sp00000000009');

  // Half mode: a card, then Play starts it on the GM's Spotify by track URI.
  const o = await ok('POST', `${V()}/offer`, T.gm, { vibe: 'tavern', mode: 'half' });
  assert.equal(o.action, 'offered');
  const first = o.suggestion.picks[0];
  assert.match(first.title, / · /, 'the card shows song and artist');
  const before = spotifyCalls.length;
  await ok('POST', `${V()}/suggestions/${o.suggestion.id}/play`, T.gm, {});
  const playCall = spotifyCalls.slice(before).find((c) => c.path === '/v1/me/player/play')!;
  assert.deepEqual(playCall.body, { uris: [`spotify:track:${first.id.slice(3)}`] });
  // It counts as playing now: the same ask does not offer it again.
  const again = await ok('POST', `${V()}/offer`, T.gm, { vibe: 'tavern', mode: 'half' });
  assert.ok(again.action === 'none' || again.suggestion.picks[0].id !== first.id);

  // Auto mode plays straight away; a fight starting is urgent.
  await ok('PUT', `${V()}/picker`, T.gm, { mode: 'auto' });
  const a = await ok('POST', `${V()}/offer`, T.gm, { vibe: 'combat', urgent: true });
  assert.equal(a.action, 'played');
  assert.equal(a.track.id, 'sp:sp00000000009');
  await ok('PUT', `${V()}/picker`, T.gm, { mode: 'half' });

  // Minerva's play_music and cues go through Sound's /music/mood: with Spotify as the source they play there too.
  const n = spotifyCalls.length;
  const m = await ok('POST', `/api/worlds/${W}/sound/music/mood`, T.gm, { vibe: 'tavern' });
  assert.equal(m.where, 'spotify');
  assert.equal(m.changed, true);
  assert.ok(m.track.id.startsWith('sp:'));
  assert.deepEqual(spotifyCalls.slice(n).find((c) => c.path === '/v1/me/player/play')!.body, { uris: [`spotify:track:${m.track.id.slice(3)}`] });
  const same = await ok('POST', `/api/worlds/${W}/sound/music/mood`, T.gm, { vibe: 'combat' });
  assert.equal(same.where, 'spotify');
});

test('TestVibetagSpotify_OldSignInAndRemoving', async () => {
  refuse = true;
  const r = await call('POST', `${V()}/spotify/playlists/${PL1}/sync`, T.gm, {});
  assert.equal(r.status, 403);
  assert.match(r.body.error, /sign in again/);
  refuse = false;
  await ok('DELETE', `${V()}/spotify/playlists/${PL2}`, T.gm);
  const left = await songs();
  assert.equal(left.length, 3);
  assert.ok(!left.some((s) => s.name === 'Steel Rain'));
  assert.equal(all(deps.db, "SELECT 1 FROM sound_web WHERE file_key = 'sp:sp00000000009'").length, 0, 'what was looked up for a removed song is forgotten');
  const ale = left.find((s) => s.name === 'Ale and Song');
  assert.equal(tagOf(ale, 'combat').src, 'gm', 'the GM tag on a song still approved stays');
});
