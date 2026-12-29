// Music tagger steps 2 and 3: tags from Bard's vectors, the GM's fixes and what the tags learn from them, mood spots,
// tag packs, and picking music by vibe (modes, signals, skips). Bard is faked: a track's vector and a tag's words both
// point along four made-up axes (fight, calm, town, other), so the tests know what each track should be tagged.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { one, run } from '../src/core/db.ts';
import { arrivedHooks } from '../src/core/hooks.ts';
import { toneWav, baseOf, listen } from './soundTone.ts';
import { toBlob } from '../src/features/vibetag/clips.ts';
import { headP, trainHead, sure, doubt } from '../src/features/vibetag/learn.ts';
import { wordsToTags, spotFrom } from '../src/features/vibetag/tags.ts';
import { DEFAULT_VOCAB } from '../src/features/vibetag/vocab.ts';
import vibetag from '../src/features/vibetag/index.ts';

const MODEL = 'Xenova/larger_clap_music_and_speech';
let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
let W = '';
let W2 = '';
let stopTagger: (() => void) | undefined;
const V = (w = W) => `/api/worlds/${w}/vibetag`;

// Words -> one of the four axes.
const axisOf = (text: string): number[] => {
  const s = text.toLowerCase();
  if (/battle|fast|action|war|fight/.test(s)) return [1, 0, 0, 0];
  if (/calm|peaceful|resting|relaxing|gentle/.test(s)) return [0, 1, 0, 0];
  if (/town|tavern|market|lute/.test(s)) return [0, 0, 1, 0];
  return [0, 0, 0, 1];
};
let textCalls = 0;
const fakeFetch: typeof fetch = async (input: any, init: any = {}) => {
  const u = new URL(String(input));
  if (u.host !== 'bard.test') throw new Error(`unexpected fetch ${u}`);
  if (u.pathname === '/clap/text') {
    const j = JSON.parse(String(init.body));
    textCalls++;
    return Response.json({ model: MODEL, dims: 4, embeddings: j.texts.map(axisOf) });
  }
  return new Response('{}', { status: 404 });
};

// The library and how each track "sounds".
const LIB: Record<string, number[]> = {
  'battle/clash.wav': [1, 0, 0, 0.1],
  'battle/charge.wav': [0.9, 0.1, 0, 0.1],
  'peace/meadow.wav': [0, 1, 0, 0.1],
  'peace/brook.wav': [0.1, 0.9, 0, 0.1],
  'town/tavern.wav': [0, 0.2, 1, 0.1],
  'town/market.wav': [0.1, 0.1, 0.9, 0.2],
  'misc/odd.wav': [0.3, 0.3, 0.3, 1],
};
const keyOf = (rel: string) => Buffer.from(rel).toString('hex').slice(0, 32).padEnd(32, '0');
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
const trackId = async (rel: string) => (await ok('GET', `/api/worlds/${W}/sound/library`, T.gm)).music.find((t: any) => t.path === rel).id as string;
const tagsOf = (list: any[], rel: string) => list.find((t: any) => t.path === rel)?.tags ?? [];
/** The open suggestion once it is there (signals offer in the background). */
async function suggestion(want: string | null) {
  let s: any = null;
  for (let i = 0; i < 100; i++) {
    s = (await ok('GET', `${V()}/picker`, T.gm)).suggestion;
    if ((s?.why ?? null) === want) return s;
    await new Promise((r) => setTimeout(r, 20));
  }
  return s;
}
const has = (tags: any[], id: string) => tags.some((t: any) => t.id === id && t.state === 'on');

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-vibetags-'));
  for (const rel of Object.keys(LIB)) {
    fs.mkdirSync(path.dirname(path.join(tmp, 'data/music', rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data/music', rel), toneWav(1, 200 + rel.length));
  }
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_MODEL_LISTEN_URL: 'http://bard.test', ALX_MODEL_LISTEN_MODEL: 'music-speech' }, fetch: fakeFetch });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = baseOf(server);
  // The scheduler is off in tests: start the tagger's listeners (plays, fights, arrivals) by hand.
  stopTagger = vibetag.start!(deps) as () => void;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' });
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Songland', gmAccountId: gm.account.id })).id;
  W2 = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Other Shore', gmAccountId: gm.account.id })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).token;
  // What Bard "heard" (step 1 stores this; here it is put in directly).
  for (const [rel, v] of Object.entries(LIB)) {
    run(deps.db, 'INSERT INTO sound_listened (file_key, model, path, duration, clips, at) VALUES (?, ?, ?, 1, 1, ?)', keyOf(rel), MODEL, rel, new Date().toISOString());
    run(deps.db, 'INSERT INTO sound_vectors (file_key, model, clip_at, dims, vec) VALUES (?, ?, -1, 4, ?)', keyOf(rel), MODEL, toBlob(unit(v)));
  }
});
after(() => { stopTagger?.(); server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestVibetagLearn_SureAndDoubt', () => {
  assert.ok(sure(1.5) >= 0.7 && sure(0) < 0.4, 'clearly above the library applies the tag, the usual track does not');
  assert.ok(doubt([0.55, 0.5, 0.1]) > doubt([0.95, 0.05, 0.1]), 'maybes make a track less sure');
});

test('TestVibetagLearn_TrainHeadFollowsTheFixes', () => {
  // The words say nothing (z = 0 for all), the sound's first number decides: the head must learn that.
  const rows = [
    ...Array.from({ length: 6 }, (_, i) => ({ z: 0, vec: [1, 0.1 * i, 0], yes: true })),
    ...Array.from({ length: 6 }, (_, i) => ({ z: 0, vec: [-1, 0.1 * i, 0], yes: false })),
  ];
  const h = trainHead(rows);
  assert.equal(h.accuracy, 1);
  assert.ok(headP(h, 0, [1, 0, 0]) > 0.7 && headP(h, 0, [-1, 0, 0]) < 0.3);
  // With no fixes pulling it, the head is the words' own answer.
  const none = trainHead([{ z: 1.5, vec: [0, 0, 0], yes: true }], { steps: 0 });
  assert.ok(Math.abs(headP(none, 1.5, [0, 0, 0]) - sure(1.5)) < 1e-6);
});

test('TestVibetagPick_WordsBecomeTags', () => {
  const tags = DEFAULT_VOCAB.map((t) => ({ ...t, parent: t.parent ?? null, x: t.x ?? null, y: t.y ?? null, shipped: true, on: true }));
  const a = wordsToTags(tags, 'A tense boss fight in the castle, with choir!');
  assert.deepEqual(a.tags.sort(), ['boss', 'castle', 'choir', 'tense'], '"boss fight" is the boss tag, not also combat');
  assert.equal(a.rest, '');
  const b = wordsToTags(tags, 'spooky swamp');
  assert.deepEqual(b.tags, ['eerie']);
  assert.equal(b.rest, 'swamp', 'words no tag took are left for Bard to hear');
  const spot = spotFrom(tags, new Map([['action', { p: 0.9 }], ['calm', { p: 0.1 }]]));
  assert.ok(spot!.x > 0.9 && spot!.y > 0.9, 'a sure action track goes to the fight corner');
});

test('TestVibetagTags_PlayersCannotUseIt', async () => {
  for (const [m, u] of [['GET', '/tags'], ['POST', '/tags/run'], ['GET', '/review'], ['GET', '/picker'], ['POST', '/pick'], ['GET', '/pack']]) {
    assert.equal((await call(m, V() + u, T.jess, m === 'POST' ? { vibe: 'calm' } : undefined)).status, 403, `${m} ${u}`);
  }
});

test('TestVibetagTags_ZeroShotTagsTheLibrary', async () => {
  const before = await ok('GET', `${V()}/review`, T.gm);
  assert.equal(before.untagged, 7, 'heard but not tagged yet');
  const out = await ok('POST', `${V()}/tags/run`, T.gm);
  assert.equal(out.tracks, 7);
  assert.equal(out.model, MODEL);
  assert.ok(out.tags >= 40, 'the shipped tag list');
  const calls = textCalls;
  await ok('POST', `${V()}/tags/run`, T.gm);
  assert.equal(textCalls, calls, 'the tag words are heard once and kept');
  const r = await ok('GET', `${V()}/review?limit=50`, T.gm);
  assert.equal(r.total, 7);
  assert.ok(has(tagsOf(r.tracks, 'battle/clash.wav'), 'combat'));
  assert.ok(has(tagsOf(r.tracks, 'peace/meadow.wav'), 'calm'));
  assert.ok(has(tagsOf(r.tracks, 'town/tavern.wav'), 'tavern'));
  assert.ok(!has(tagsOf(r.tracks, 'peace/meadow.wav'), 'combat'));
  // Only one tag, only its sure tracks.
  const fights = await ok('GET', `${V()}/review?tag=combat&state=on`, T.gm);
  assert.deepEqual(fights.tracks.map((t: any) => t.path).sort(), ['battle/charge.wav', 'battle/clash.wav']);
});

test('TestVibetagTags_TaggerPutsTracksOnTheMoodMap', async () => {
  const lib = await ok('GET', `/api/worlds/${W}/sound/library`, T.gm);
  const clash = lib.music.find((t: any) => t.path === 'battle/clash.wav');
  assert.equal(clash.mood.src, 'tagger');
  assert.ok(clash.mood.x > 0.8 && clash.mood.y > 0.8, 'a fight track sits in the fight corner');
  const meadow = lib.music.find((t: any) => t.path === 'peace/meadow.wav');
  assert.ok(meadow.mood.x < 0.2 && meadow.mood.y < 0.2, 'a calm track sits in the calm corner');
  // The GM's own spot wins.
  await ok('PUT', `/api/worlds/${W}/sound/tracks/${meadow.id}/mood`, T.gm, { x: 0.5, y: 0.5 });
  const again = (await ok('GET', `/api/worlds/${W}/sound/library`, T.gm)).music.find((t: any) => t.id === meadow.id);
  assert.deepEqual(again.mood, { x: 0.5, y: 0.5, src: 'gm' });
  await ok('PUT', `/api/worlds/${W}/sound/tracks/${meadow.id}/mood`, T.gm, { clear: true });
});

test('TestVibetagTags_GmFixesTeachTheTag', async () => {
  // A tag of the GM's own whose words Bard cannot tell apart ("other" axis for every track): only the fixes can teach it.
  const add = await ok('POST', `${V()}/vocab`, T.gm, { group: 'extra', name: 'Bright', prompt: 'shimmering bright music' });
  assert.equal(add.tag.id, 'bright');
  const lib = (await ok('GET', `/api/worlds/${W}/sound/library`, T.gm)).music;
  const id = (rel: string) => lib.find((t: any) => t.path === rel).id;
  // Bright: the town and fight tracks yes, the calm and odd ones no. Not enough fixes yet: no head.
  const yes = ['battle/clash.wav', 'battle/charge.wav', 'town/tavern.wav', 'town/market.wav'];
  const no = ['peace/meadow.wav', 'peace/brook.wav', 'misc/odd.wav'];
  for (const rel of yes) await ok('PUT', `${V()}/review/${id(rel)}/bright`, T.gm, { yes: true });
  let r = await ok('PUT', `${V()}/review/${id(no[0])}/bright`, T.gm, { yes: false });
  assert.equal(r.head.learned, false);
  assert.deepEqual(r.head.needs, { yes: 1, no: 4 });
  const fixed = r.track.tags.find((t: any) => t.id === 'bright');
  assert.deepEqual([fixed.src, fixed.p, fixed.state], ['gm', 0, 'off'], "the GM's no shows, and counts as sure");
  // Taking a fix back.
  r = await ok('PUT', `${V()}/review/${id(no[0])}/bright`, T.gm, { yes: null });
  assert.equal(r.head.no, 0);
  assert.equal((await call('PUT', `${V()}/review/${id(no[0])}/bright`, T.gm, { yes: 'maybe' })).status, 400);
  assert.equal((await call('PUT', `${V()}/review/${id(no[0])}/nope`, T.gm, { yes: true })).status, 404);
  // Heads need 5 and 5: with only 7 tracks, give the same tracks' fixes to a second world? No: check the counts and
  // train directly on this world's 4 yes + 3 no by lowering nothing; the head stays off and the GM is told what it needs.
  for (const rel of no) await ok('PUT', `${V()}/review/${id(rel)}/bright`, T.gm, { yes: false });
  const heads = await ok('GET', `${V()}/tags`, T.gm);
  const b = heads.heads.find((h: any) => h.id === 'bright');
  assert.deepEqual([b.yes, b.no, b.learned], [4, 3, false]);
  assert.deepEqual(b.needs, { yes: 1, no: 2 });
});

test('TestVibetagTags_HeadLearnsAtFiveAndFive', async () => {
  // Five more heard tracks (only in the database: the head needs vectors, not files) bring Bright to 5 yes and 5 no.
  const extra: Record<string, number[]> = { 'x/a.wav': [0.8, 0, 0.5, 0.1], 'x/b.wav': [0, 0.9, 0.1, 0.3], 'x/c.wav': [0.1, 0.8, 0, 0.5] };
  for (const [rel, v] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(tmp, 'data/music', rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data/music', rel), toneWav(1, 300));
    run(deps.db, 'INSERT INTO sound_listened (file_key, model, path, duration, clips, at) VALUES (?, ?, ?, 1, 1, ?)', keyOf(rel), MODEL, rel, new Date().toISOString());
    run(deps.db, 'INSERT INTO sound_vectors (file_key, model, clip_at, dims, vec) VALUES (?, ?, -1, 4, ?)', keyOf(rel), MODEL, toBlob(unit(v)));
  }
  await ok('POST', `/api/worlds/${W}/sound/rescan`, T.gm);
  const lib = (await ok('GET', `/api/worlds/${W}/sound/library`, T.gm)).music;
  const id = (rel: string) => lib.find((t: any) => t.path === rel).id;
  await ok('PUT', `${V()}/review/${id('x/a.wav')}/bright`, T.gm, { yes: true });
  await ok('PUT', `${V()}/review/${id('x/b.wav')}/bright`, T.gm, { yes: false });
  const r = await ok('PUT', `${V()}/review/${id('x/c.wav')}/bright`, T.gm, { yes: false });
  assert.equal(r.head.learned, true);
  assert.ok(r.head.accuracy >= 0.8, `learned the fixes (${r.head.accuracy})`);
  // A fixed track keeps the GM's answer; the head shows on the others.
  const list = (await ok('GET', `${V()}/review?limit=50`, T.gm)).tracks;
  assert.equal(tagsOf(list, 'battle/clash.wav').find((t: any) => t.id === 'bright').src, 'gm');
});

test('TestVibetagTags_SoundsLikeThis', async () => {
  const like = await ok('GET', `${V()}/review/${await trackId('battle/clash.wav')}/like`, T.gm);
  assert.equal(like[0].path, 'battle/charge.wav');
  assert.ok(like.length <= 10 && !like.some((t: any) => t.path === 'battle/clash.wav'));
});

test('TestVibetagTags_TagListChanges', async () => {
  assert.equal((await call('POST', `${V()}/vocab`, T.gm, { group: 'nope', name: 'X' })).status, 400);
  assert.equal((await call('POST', `${V()}/vocab`, T.gm, { group: 'mood', name: 'Calm' })).status, 409, 'names are unique');
  const sub = await ok('POST', `${V()}/vocab`, T.gm, { group: 'subcategory', name: 'Duel', prompt: 'a tense duel', parent: 'combat' });
  assert.equal(sub.tag.parent, 'combat');
  assert.equal((await call('POST', `${V()}/vocab`, T.gm, { group: 'subcategory', name: 'Bad', parent: 'calm' })).status, 400, 'a parent is a category');
  // A shipped tag is turned off, not deleted (so it does not come back); the GM's own is deleted.
  assert.equal((await ok('DELETE', `${V()}/vocab/desert`, T.gm)).removed, 'off');
  assert.equal((await ok('DELETE', `${V()}/vocab/duel`, T.gm)).removed, 'deleted');
  const t = await ok('GET', `${V()}/tags`, T.gm);
  assert.equal(t.vocab.find((x: any) => x.id === 'desert').on, false);
  assert.ok(!t.vocab.some((x: any) => x.id === 'duel'));
  assert.ok(!t.heads.some((x: any) => x.id === 'desert'), 'an off tag is not shown for fixes');
  await ok('PUT', `${V()}/vocab/desert`, T.gm, { on: true });
  // New words for an old tag: tagged again at once.
  const calls = textCalls;
  await ok('PUT', `${V()}/vocab/forest`, T.gm, { prompt: 'calm music among old trees' });
  assert.equal(textCalls, calls + 1);
  const forest = (await ok('GET', `${V()}/review?tag=forest&state=on`, T.gm)).tracks.map((x: any) => x.path);
  assert.ok(forest.includes('peace/meadow.wav'));
});

test('TestVibetagTags_TagPackMovesToAnotherWorld', async () => {
  const pack = await ok('GET', `${V()}/pack?labels=1`, T.gm);
  assert.equal(pack.format, 'alexandria-music-tags');
  assert.equal(pack.model, MODEL);
  assert.ok(pack.heads.some((h: any) => h.tag === 'bright' && h.w.length === 4));
  assert.ok(pack.labels.length >= 10);
  const out = await ok('POST', `${V(W2)}/pack`, T.gm, pack);
  assert.equal(out.heads, pack.heads.length);
  assert.equal(out.note, undefined);
  const t2 = await ok('GET', `${V(W2)}/tags`, T.gm);
  assert.equal(t2.heads.find((h: any) => h.id === 'bright').learned, true);
  // A pack from another model brings only its tag list.
  const other = await ok('POST', `${V(W2)}/pack`, T.gm, { ...pack, model: 'laion/some-other-clap', labels: undefined });
  assert.equal(other.heads, 0);
  assert.match(other.note, /only the tag list/);
  assert.equal((await call('POST', `${V(W2)}/pack`, T.gm, { format: 'nope' })).status, 400);
});

test('TestVibetagPick_RanksByTagsAndPassesOverRecentAndSkipped', async () => {
  const first = await ok('POST', `${V()}/pick`, T.gm, { vibe: 'battle music' });
  assert.deepEqual(first.vibe.tags, ['combat']);
  assert.deepEqual(first.picks.slice(0, 2).map((p: any) => p.path).sort(), ['battle/charge.wav', 'battle/clash.wav']);
  const top = first.picks[0];
  assert.ok(top.why.some((w: string) => /tagged Combat/.test(w)));
  // Play the top pick, then something else: the top pick is "played in the last hour" and goes down.
  await ok('POST', `/api/worlds/${W}/sound/music/play`, T.gm, { trackId: top.id });
  await ok('POST', `/api/worlds/${W}/sound/music/play`, T.gm, { trackId: await trackId('peace/brook.wav') });
  const next = await ok('POST', `${V()}/pick`, T.gm, { vibe: 'battle music' });
  assert.notEqual(next.picks[0].id, top.id);
  assert.ok(next.picks.find((p: any) => p.id === top.id).why.includes('played in the last hour'));
  // A poor fit never wins just because the good ones played lately.
  assert.ok(!['peace/meadow.wav', 'peace/brook.wav'].includes(next.picks[0].path));
  assert.equal((await call('POST', `${V()}/pick`, T.gm, {})).status, 400);
});

test('TestVibetagPick_HalfModeOffersACardWithPlayAndSkip', async () => {
  const p = await ok('GET', `${V()}/picker`, T.gm);
  assert.equal(p.mode, 'half', 'Half is the default');
  const live = await listen(base, W, T.gm);
  const o = await ok('POST', `${V()}/offer`, T.gm, { vibe: 'tavern' });
  assert.equal(o.action, 'offered');
  const s = o.suggestion;
  assert.equal(s.picks[0].path, 'town/tavern.wav');
  assert.equal((await ok('GET', `${V()}/picker`, T.gm)).suggestion.id, s.id);
  // Skip: the card moves on, and the skipped track goes down for this vibe.
  const sk = await ok('POST', `${V()}/suggestions/${s.id}/skip`, T.gm, {});
  assert.notEqual(sk.suggestion.picks[0].id, s.picks[0].id);
  const again = await ok('POST', `${V()}/pick`, T.gm, { vibe: 'tavern' });
  assert.ok(again.picks.find((x: any) => x.path === 'town/tavern.wav').why.some((w: string) => /skipped once/.test(w)));
  const played = await ok('POST', `${V()}/suggestions/${s.id}/play`, T.gm, {});
  assert.equal(played.track.id, sk.suggestion.picks[0].id);
  const now = await ok('GET', `/api/worlds/${W}/sound/now`, T.gm);
  assert.equal(now.music.id, played.track.id);
  assert.equal((await call('POST', `${V()}/suggestions/${s.id}/play`, T.gm, {})).status, 409, 'answered once');
  await new Promise((r) => setTimeout(r, 50));
  live.stop();
  const ev = live.events.filter((e) => e.type === 'vibetag').map((e) => e.data.what);
  assert.deepEqual(ev.slice(0, 3), ['offer', 'offer', 'closed']);
});

test('TestVibetagPick_AutoWaitsBetweenSwitches', async () => {
  await ok('PUT', `${V()}/picker`, T.gm, { mode: 'auto' });
  run(deps.db, 'UPDATE vibetag_world SET last_switch_at = 0 WHERE world_id = ?', W);
  const a = await ok('POST', `${V()}/offer`, T.gm, { vibe: 'calm' });
  assert.equal(a.action, 'played');
  const b = await ok('POST', `${V()}/offer`, T.gm, { vibe: 'battle' });
  assert.equal(b.action, 'held', 'not within 90 seconds of the last switch');
  const c = await ok('POST', `${V()}/offer`, T.gm, { vibe: 'battle', urgent: true });
  assert.equal(c.action, 'played', 'a fight starting switches at once');
  const d = await ok('POST', `${V()}/offer`, T.gm, { vibe: 'battle', urgent: true });
  assert.equal(d.action, 'none', 'what plays already fits');
  assert.equal((await call('PUT', `${V()}/picker`, T.gm, { mode: 'sometimes' })).status, 400);
  await ok('PUT', `${V()}/picker`, T.gm, { mode: 'half' });
});

test('TestVibetagPick_SignalsOfferMusic', async () => {
  await ok('PUT', `${V()}/picker`, T.gm, { mode: 'manual', signals: { leaveTown: { on: false } } });
  await ok('POST', `/api/worlds/${W}/sound/music/play`, T.gm, { trackId: await trackId('peace/meadow.wav') });
  // A fight starts.
  await ok('PUT', `/api/worlds/${W}/live/combat`, T.gm, { active: true });
  let s = await suggestion('A fight started');
  assert.equal(s?.why, 'A fight started');
  assert.equal(s.mode, 'manual');
  assert.ok(s.picks.length >= 2 && s.picks.length <= 5);
  assert.ok(s.picks[0].path.startsWith('battle/'));
  await ok('POST', `${V()}/suggestions/${s.id}/dismiss`, T.gm);
  // The party arrives in a town, then leaves (that signal is off).
  arrivedHooks(deps.db, W, { id: 'tw1', name: 'Brindle', pageId: null }, 'gm');
  s = await suggestion('The party arrived in Brindle');
  assert.equal(s?.why, 'The party arrived in Brindle');
  assert.ok(s.picks[0].path.startsWith('town/'));
  await ok('POST', `${V()}/suggestions/${s.id}/dismiss`, T.gm);
  arrivedHooks(deps.db, W, null, 'gm');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await ok('GET', `${V()}/picker`, T.gm)).suggestion, null, 'that signal is off');
  await ok('PUT', `/api/worlds/${W}/live/combat`, T.gm, { active: false });
  await ok('PUT', `${V()}/picker`, T.gm, { mode: 'half', signals: { leaveTown: { on: true } } });
});

test('TestVibetagPick_PlayMusicTakesAVibe', async () => {
  // play_music's vibe goes through Sound's mood route; the tagger picks.
  const r = await ok('POST', `/api/worlds/${W}/sound/music/mood`, T.gm, { vibe: 'merry tavern' });
  assert.equal(r.track.path, 'town/tavern.wav');
  // A mood alone still works, and now prefers tracks tagged for it.
  const m = await ok('POST', `/api/worlds/${W}/sound/music/mood`, T.gm, { mood: 'combat' });
  assert.ok(m.track.path.startsWith('battle/'));
  const tools = await ok('GET', `/api/worlds/${W}/mcp/tools`, T.gm).catch(() => null);
  if (tools) assert.ok(JSON.stringify(tools).includes('vibe'));
  assert.equal((await call('POST', `/api/worlds/${W}/sound/music/mood`, T.gm, {})).status, 400);
});
