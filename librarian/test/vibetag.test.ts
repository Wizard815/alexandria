// Music tagger step 1: Bard (the 'listen' job) hears the music library, vectors are kept, timing runs report speed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../src/app.ts';
import { all, one } from '../src/core/db.ts';
import { toneWav, baseOf } from './soundTone.ts';
import { clipStarts, decodeClip, fileKey, meanUnit, CLIP_SECONDS } from '../src/features/vibetag/clips.ts';
import { sample } from '../src/features/vibetag/index.ts';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); execFileSync('ffprobe', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const noFfmpeg = hasFfmpeg ? false : 'ffmpeg is not installed';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
let W = '';
const V = () => `/api/worlds/${W}/vibetag`;
const peak = (f: Float32Array) => f.reduce((m, x) => Math.max(m, Math.abs(x)), 0);

// Pretends to be Bard. Each clip's vector says how loud it was, so tests can tell clips apart.
const bardCalls: { path: string; clips?: number; model?: string | null; bytes?: number }[] = [];
let bardDown = false;
let gate: Promise<void> | null = null;
const fakeFetch: typeof fetch = async (input: any, init: any = {}) => {
  const u = new URL(String(input));
  if (u.host !== 'bard.test') throw new Error(`unexpected fetch ${u}`);
  if (gate) await gate;
  if (bardDown) return new Response('{"error":"down"}', { status: 503 });
  if (u.pathname === '/clap/text') {
    const j = JSON.parse(String(init.body));
    bardCalls.push({ path: u.pathname, model: j.model ?? null });
    return Response.json({ model: 'Xenova/larger_clap_music_and_speech', dims: 4, embeddings: j.texts.map(() => [1, 0, 0, 0]) });
  }
  if (u.pathname === '/clap/audio') {
    const body = init.body as Uint8Array;
    const n = Number(u.searchParams.get('clips'));
    assert.equal(init.headers['Content-Type'], 'application/octet-stream');
    bardCalls.push({ path: u.pathname, clips: n, model: u.searchParams.get('model'), bytes: body.byteLength });
    const f = new Float32Array(body.byteLength / 4);
    new Uint8Array(f.buffer).set(body);
    const per = f.length / n;
    const embeddings = Array.from({ length: n }, (_, i) => { let s = 0; for (let k = i * per; k < (i + 1) * per; k++) s += Math.abs(f[k]); return [s / per, 1, i, 0]; });
    return Response.json({ model: 'Xenova/larger_clap_music_and_speech', dims: 4, embeddings });
  }
  return new Response('{}', { status: 404 });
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
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${r.text.slice(0, 200)}`);
  return r.body;
};
const put = (rel: string, buf: Buffer) => { fs.mkdirSync(path.dirname(path.join(tmp, 'data', rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, 'data', rel), buf); };
async function settle() {
  for (let i = 0; i < 400; i++) {
    const s = await ok('GET', `${V()}/status`, T.gm);
    if (!s.running) return s;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the run never finished');
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-vibe-'));
  put('music/combat/boss.wav', toneWav(40, 220));
  put('music/village/meadow.wav', toneWav(2, 440));
  put('music/dungeon/drip.wav', toneWav(12, 330));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_MODEL_LISTEN_URL: 'http://bard.test', ALX_MODEL_LISTEN_MODEL: 'music-speech' }, fetch: fakeFetch });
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
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestVibetag_ClipStarts', () => {
  assert.deepEqual(clipStarts(null), [0]);
  assert.deepEqual(clipStarts(12), [0], 'a short track is one clip');
  assert.deepEqual(clipStarts(100), [15, 45, 75], '20%, 50% and 80%, centred');
  for (const s of clipStarts(31)) assert.ok(s >= 0 && s + CLIP_SECONDS <= 31, 'every clip fits in the track');
});

test('TestVibetag_SampleSpreadsOverTheLibrary', () => {
  const list = Array.from({ length: 10 }, (_, i) => i);
  assert.deepEqual(sample(list, 5), [0, 2, 4, 6, 8]);
  assert.deepEqual(sample(list, 50), list);
});

test('TestVibetag_MeanUnitAndFileKey', () => {
  const m = meanUnit([[1, 0], [0, 1]]);
  assert.ok(Math.abs(Math.hypot(...m) - 1) < 1e-9 && Math.abs(m[0] - m[1]) < 1e-9);
  const a = path.join(tmp, 'k1.wav');
  const b = path.join(tmp, 'k2.wav');
  fs.writeFileSync(a, toneWav(3, 300));
  fs.copyFileSync(a, b);
  assert.equal(fileKey(a), fileKey(b), 'a copied or moved file keeps its key');
  fs.writeFileSync(b, toneWav(3, 301));
  assert.notEqual(fileKey(a), fileKey(b));
});

test('TestVibetag_DecodeClipIsTenSecondsAt48k', { skip: noFfmpeg }, async () => {
  const f = path.join(tmp, 'short.wav');
  fs.writeFileSync(f, toneWav(2, 440));
  const c = await decodeClip(f, 0);
  assert.equal(c.length, CLIP_SECONDS * 48_000, 'padded with silence to 10 seconds');
  assert.ok(peak(c.subarray(0, 48_000)) > 0.1, 'the tone is there');
  assert.equal(peak(c.subarray(3 * 48_000)), 0, 'then silence');
  await assert.rejects(decodeClip(path.join(tmp, 'nope.wav'), 0), /could not read|no audio/);
});

test('TestVibetag_PlayersCannotUseIt', async () => {
  assert.equal((await call('GET', `${V()}/status`, T.jess)).status, 403);
  assert.equal((await call('POST', `${V()}/time`, T.jess, {})).status, 403);
});

test('TestVibetag_TimingRunListensAndReportsSpeed', { skip: noFfmpeg }, async () => {
  const s0 = await ok('GET', `${V()}/status`, T.gm);
  assert.equal(s0.bard.set, true);
  assert.equal(s0.library.tracks, 3);
  assert.equal((await call('POST', `${V()}/time`, T.gm, { count: 0 })).status, 400);
  bardCalls.length = 0;
  const { id } = await ok('POST', `${V()}/time`, T.gm, { count: 2 });
  assert.ok(id);
  const s = await settle();
  const t = s.last.time;
  assert.equal(t.state, 'finished');
  assert.equal(t.total, 2);
  assert.equal(t.done, 2);
  assert.equal(t.model, 'Xenova/larger_clap_music_and_speech', 'the full model name Bard answered with');
  assert.ok(t.perTrackMs >= 0 && t.wholeLibraryMs === t.perTrackMs * 3);
  // Warm-up first (one text call with the configured model), then one audio call per track.
  assert.equal(bardCalls[0].path, '/clap/text');
  assert.equal(bardCalls[0].model, 'music-speech');
  const audio = bardCalls.filter((c) => c.path === '/clap/audio');
  assert.equal(audio.length, 2);
  for (const c of audio) assert.equal(c.bytes, c.clips! * CLIP_SECONDS * 48_000 * 4);
});

test('TestVibetag_ListenKeepsVectorsAndSkipsHeardTracks', { skip: noFfmpeg }, async () => {
  bardCalls.length = 0;
  await ok('POST', `${V()}/listen`, T.gm, {});
  let s = await settle();
  assert.equal(s.last.listen.state, 'finished');
  assert.equal(s.last.listen.done + s.last.listen.cached, 3);
  assert.equal(s.library.listened, 3);
  // The 40 s track has three clips plus its mean; the short ones one clip plus the mean.
  const rows = all<any>(deps.db, 'SELECT l.path, COUNT(v.clip_at) AS n FROM sound_listened l JOIN sound_vectors v ON v.file_key = l.file_key AND v.model = l.model GROUP BY l.path ORDER BY l.path');
  assert.deepEqual(rows.map((r) => [r.path, r.n]), [['combat/boss.wav', 4], ['dungeon/drip.wav', 2], ['village/meadow.wav', 2]]);
  const boss = all<any>(deps.db, "SELECT clip_at FROM sound_vectors v JOIN sound_listened l USING (file_key, model) WHERE l.path = 'combat/boss.wav' ORDER BY clip_at");
  assert.deepEqual(boss.map((r) => r.clip_at), [-1, 3, 15, 27]);
  // Again: every track is already heard, so Bard gets no audio.
  bardCalls.length = 0;
  await ok('POST', `${V()}/listen`, T.gm, {});
  s = await settle();
  assert.equal(s.last.listen.cached, 3);
  assert.equal(s.last.listen.done, 0);
  assert.equal(bardCalls.filter((c) => c.path === '/clap/audio').length, 0);
});

test('TestVibetag_OneRunAtATimeAndStop', { skip: noFfmpeg }, async () => {
  let open!: () => void;
  gate = new Promise((r) => { open = r; });
  await ok('POST', `${V()}/time`, T.gm, { count: 3 });
  assert.equal((await call('POST', `${V()}/listen`, T.gm, {})).status, 409);
  const st = await ok('GET', `${V()}/status`, T.gm);
  assert.equal(st.running.kind, 'time');
  assert.deepEqual(await ok('POST', `${V()}/stop`, T.gm), { stopped: true });
  gate = null;
  open();
  const s = await settle();
  assert.equal(s.last.time.state, 'stopped');
});

test('TestVibetag_BardDownStopsTheRun', { skip: noFfmpeg }, async () => {
  bardDown = true;
  try {
    await ok('POST', `${V()}/time`, T.gm, { count: 3 });
    const s = await settle();
    assert.equal(s.last.time.state, 'failed');
    assert.equal(s.last.time.done, 0);
    assert.match(s.last.time.errors[0].error, /listen|503|down/i);
  } finally { bardDown = false; }
  assert.ok(one(deps.db, 'SELECT 1 FROM vibetag_runs WHERE state = ?', 'failed'));
});

test('TestVibetag_ModelsPageTestsBard', async () => {
  const t = await ok('POST', '/api/admin/models/listen/test', T.admin);
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.match(t.sample, /larger_clap_music_and_speech: 4-dimension vectors/);
});
