// What the Log of Beholding study brought to the audio pipeline: sound-alike name repair, the voice gate and
// whisper.cpp's audio window sized to the chunk. Synthetic audio only (the harness of audio2.test.ts). A chunk's
// bytes are `FAKE2:<json>`; the fake speech model answers verbose_json built from
// that json, so a test controls every segment (text, words, log probability,
// no-speech probability, compression ratio) and sees exactly what was asked
// (prompt, model, temperature). No real model is ever called.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { one, run } from '../src/core/db.ts';
import { engine } from '../src/features/audio/engine.ts';
import type { Pw } from '../src/features/audio/clean.ts';
import { buildHint, visibleNames } from '../src/features/audio/hint.ts';
import { matchName, phraseKey, repairNames, soundIndex, soundKey } from '../src/features/audio/soundalike.ts';
import { audioCtxFor } from '../src/core/ai.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
const MIC: Record<string, string> = {};
let W = '';
const A = () => `/api/worlds/${W}/audio`;
const GM_TITLE = 'The Drowned King';

interface Asked { prompt: string; model: string; temperature: string | null; format: string; audioCtx: string | null }
const asked: Asked[] = [];
/** A test may answer the next request itself. */
let override: ((form: FormData, text: string) => unknown) | null = null;

const fakeFetch: typeof fetch = async (input: any, init?: any) => {
  const url = String(input);
  if (!url.endsWith('/audio/transcriptions')) return new Response('nope', { status: 404 });
  const form = init.body as FormData;
  asked.push({ prompt: String(form.get('prompt') ?? ''), model: String(form.get('model') ?? ''), temperature: form.has('temperature') ? String(form.get('temperature')) : null, format: String(form.get('response_format') ?? ''), audioCtx: form.has('audio_ctx') ? String(form.get('audio_ctx')) : null });
  const text = Buffer.from(await (form.get('file') as Blob).arrayBuffer()).toString('latin1');
  if (override) { const r = override(form, text); if (r) return Response.json(r); }
  const at = text.indexOf('FAKE2:');
  if (at < 0) return Response.json({ text: '', segments: [] });
  const j = JSON.parse(text.slice(at + 6));
  const segments = (j.segs as any[]).map((s) => ({
    start: s.start, end: s.end, text: s.text, avg_logprob: s.lp ?? -0.2, no_speech_prob: s.ns ?? 0.01, compression_ratio: s.cr ?? 1.2,
    words: s.words.map(([word, start, end, probability]: any) => ({ word: ' ' + word, start, end, probability: probability ?? 0.9 })),
  }));
  return Response.json({ text: segments.map((s) => s.text).join(' '), language: 'en', segments });
};

interface SegSpec { lp?: number; ns?: number; cr?: number }
/** A segment saying `text`, one word every 0.4 s from `from` seconds into the chunk. */
const seg = (text: string, from = 0, o: SegSpec = {}) => {
  const ws = text.split(/\s+/).filter(Boolean);
  return { text, start: from, end: from + ws.length * 0.4, ...o, words: ws.map((w, i) => [w, from + i * 0.4, from + i * 0.4 + 0.35, 0.9]) };
};
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
const payload = (segs: unknown[]) => Buffer.concat([WEBM, Buffer.from('FAKE2:' + JSON.stringify({ segs }))]);

async function call(method: string, url: string, token?: string, body?: unknown, raw?: Buffer) {
  const r = await fetch(base + url, {
    method,
    headers: { ...(raw ? { 'Content-Type': 'audio/webm' } : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, text };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
/** Send one chunk (start..end ms) of segments from a mic. */
async function send(who: string, sid: string, mic: string, seq: number, start: number, segs: unknown[], level = 0.5, end = start + 5000, extra = '') {
  const r = await call('POST', `${A()}/sessions/${sid}/chunks?mic=${MIC[mic]}&seq=${seq}&start=${start}&end=${end}&level=${level}${extra}`, T[who], undefined, payload(segs));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
async function newSession() {
  const act = await ok('GET', `${A()}/status`, T.gm);
  if (act.session) await ok('POST', `${A()}/sessions/${act.session.id}/stop`, T.gm);
  return (await ok('POST', `${A()}/sessions`, T.gm, { name: 'Speech test' })).id as string;
}
const lines = async (who: string, sid: string) => (await ok('GET', `${A()}/sessions/${sid}/lines`, T[who])).lines as any[];
const page = (p: string, visibility: string, markdown: string, fm = '') => ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: p, visibility, markdown: fm + markdown });
const setting = (k: string, v: unknown) => ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { [k]: v });

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-audio-sound-'));
  const made = createApp({
    noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fakeFetch,
    env: { ALX_MODEL_AUDIO_URL: 'http://fake/v1', ALX_MODEL_AUDIO_OPTIONS: '{"audioCtx":true}', ALX_AUDIO_MERGE_MS: '0', ALX_AUDIO_SETTLE_MAX_MS: '0', ALX_AUDIO_REFINE_DELAY_MS: '3600000', ALX_ADMIN_TABLE_LOGIN: '1' },
  });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' });
  ID.gm = gm.account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Soundland', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name === 'jess' ? 'Jessamine' : 'Tomas' });
    T[name] = j.token;
    ID[name] = j.account.id;
    await ok('POST', `${A()}/consent`, T[name], { agree: true });
  }
  const mic = async (who: string, key: string, body: any) => { MIC[key] = (await ok('POST', `${A()}/mics`, T[who], { deviceId: 'dev-' + key, ...body })).id; };
  await mic('gm', 'table', { label: 'Table mic', mode: 'always' });
  await mic('gm', 'mix', { label: 'mix', mode: 'always' });
  await mic('jess', 'jess', { label: 'Jess phone', mode: 'always' });
  await mic('tom', 'tom', { label: 'Tom phone', mode: 'always' });
  // Pages at every level; only the party ones (with a player copy) may reach the speech model.
  await page('places/Saltmarsh.md', 'party', '# Saltmarsh\nA fishing town.\n');
  await page('people/Odda Brightwater.md', 'party', '# Odda Brightwater\nThe innkeeper.\n', '---\naliases: [Old Odda]\n---\n');
  await page('misc/Calendar.md', 'party', '# Calendar\nDays.\n');
  await page('misc/Session 21.md', 'party', '# Session 21\nWhat happened.\n');
  await page('misc/Bonds.md', 'party', '# Bonds\nBonds.\n');
  await page('gm/Drowned King.md', 'gm', `# ${GM_TITLE}\nThe tide cult serves him.\n`, '---\naliases: [Lord of Brine]\n---\n');
  await page('broker/Tide Cult.md', 'broker', '# Tide Cult Elders\nThey whisper.\n');
  await page('classified/Pale Vault.md', 'classified', '# Pale Vault Chamber\nSealed.\n');
  engine(deps).resetHint();
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });


const said = (text: string, conf = 0.6): Pw[] => text.split(' ').map((w, i) => [w, i * 400, i * 400 + 350, conf]);
const fixed = (text: string, names: string[], conf = 0.6) => repairNames(said(text, conf), soundIndex(names)).words.map((w) => w[0]).join(' ');

// ---- sound-alike name repair (pure) ------------------------------------------------------------------

test('AudioSound_key: spellings that sound the same get the same key', () => {
  assert.equal(soundKey('Ancelm'), soundKey('Anselm'));
  assert.equal(soundKey('Jessamyn'), soundKey('Jessamine'));
  assert.equal(phraseKey('Ann Selm'), phraseKey('Anselm'));
  assert.equal(phraseKey('Mort a Kai'), phraseKey('Mordecai'));
  assert.equal(soundKey('knight'), soundKey('night'));
  assert.equal(soundKey(''), '');
});

test('AudioSound_repair: misheard names, one word or several, are put back with their times', () => {
  const names = ['Anselm', 'Saltmarsh', 'Odda Brightwater', 'Neverwinter', 'Tiamat', 'Strahd'];
  assert.equal(fixed('I go with Ancelm to the docks.', names), 'I go with Anselm to the docks.');
  assert.equal(fixed('we walk to salt marsh tonight', names), 'we walk to Saltmarsh tonight');
  assert.equal(fixed('ask Ota Bright water about it', names), 'ask Odda Brightwater about it');
  assert.equal(fixed('never winter is far,', names), 'Neverwinter is far,');
  assert.equal(fixed('Tia Matt rises', names), 'Tiamat rises');
  assert.equal(fixed('straud is here', names), 'Strahd is here');
  const r = repairNames(said('ask Ota Bright water now'), soundIndex(names));
  assert.deepEqual(r.fixes, [{ from: 'Ota Bright water', to: 'Odda Brightwater' }]);
  // Two spoken words become two name words with the same times; three become two spread over the same span.
  assert.deepEqual(r.words.slice(1, 3).map((w) => [w[1], w[2]]), [[400, 975], [975, 1550]]);
  const two = repairNames(said('to salt marsh'), soundIndex(names)).words;
  assert.deepEqual(two.map((w) => w[0]), ['to', 'Saltmarsh']);
  assert.deepEqual([two[1][1], two[1][2]], [400, 1150]);
});

test('AudioSound_precision: everyday speech is never rewritten into a name', () => {
  const names = 'Anselm Rose Hope Stone River Mira Iris Grace Knight Baker Storm Dawn Mason Hunter Sildar Gundren Phandalin Cragmaw Harbin Wester Agatha Marcus Talia Garret Lyra Selene Orin Kael Davin Edric Elara Brom Hilda Theron Ronan Silas Felix Petra Hugo Ivy Oscar'.split(' ');
  const plain = [
    'and some goblins attack', 'the sun rows over the hill', 'the rose is red', 'I think we should go back to the inn',
    'can you roll a perception check for me please', 'the creature has iris like a cat', 'we need more arrows before the hunt',
    'the mirror on the wall cracks', 'after the storm passes the sky is clear', 'the ship docks at dawn tomorrow morning',
    'we could try talking to the guards first', 'let me check my spell slots real quick', 'I take a short rest and spend two hit dice',
    'the harbor master waves at you', 'she sells the gems to the baker', 'you find a silver ring and some copper coins',
    'he rolls a 17 on the save', 'the river runs past the old mill', 'okay so what are we doing about the money',
  ];
  for (const t of plain) for (const conf of [0.5, 0.95]) assert.equal(fixed(t, names, conf), t, `changed: ${t}`);
  // A short name needs a near-exact match: "Mira" does not take "mirror", "Rose" does not take "rows".
  assert.equal(matchName(['mirror'], 0.5, soundIndex(['Mira'])), null);
  assert.equal(matchName(['rows'], 0.5, soundIndex(['Rose'])), null);
  // A word the model was sure of needs a perfect sound match.
  assert.equal(fixed('I go with Anselmo', ['Anselm'], 0.95), 'I go with Anselmo');
});

// ---- through the pipeline ------------------------------------------------------------------------------

test('AudioSound_pipeline: names in lines are repaired toward every name players can read, never a GM-only one', async () => {
  // More names than the 150-character prompt can hold: the repair still knows the last one.
  for (let i = 0; i < 14; i++) await page(`people/Filler${i}.md`, 'party', `# Wanderer Number${String.fromCharCode(65 + i)}lin\nx\n`);
  await page('places/Kethvarrow.md', 'party', '# Kethvarrow\nA far town.\n');
  engine(deps).resetHint();
  assert.ok(!buildHint(deps.db, W).includes('Kethvarrow') || visibleNames(deps.db, W).length > 8, 'the list goes past the prompt');
  assert.ok(visibleNames(deps.db, W).includes('Kethvarrow'));
  assert.ok(!visibleNames(deps.db, W).some((n) => /Drowned|Brine|Tide Cult|Pale Vault/.test(n)), 'no GM-only, broker or classified name');
  const sid = await newSession();
  // The model is unsure of the words it misheard (probability 0.5), as it is with names it does not know.
  const unsure = seg('we ride for Keth Varrow and meet Ota Bright water there');
  unsure.words = unsure.words.map((w: any) => [w[0], w[1], w[2], /Keth|Varrow|Ota|Bright|water/.test(w[0]) ? 0.5 : 0.9]);
  await send('gm', sid, 'table', 0, 0, [unsure], 0.5);
  await send('gm', sid, 'table', 1, 6000, [seg('the drown king waits below')], 0.5, 11000);
  const text = (await lines('gm', sid)).map((l) => l.text).join(' | ');
  assert.match(text, /Kethvarrow/);
  assert.match(text, /Odda Brightwater/);
  assert.match(text, /the drown king waits below/, 'never repaired toward a GM-only title');
  assert.ok((await ok('GET', `${A()}/status`, T.gm)).namesFixed >= 2);
});

test('AudioSound_pipeline: the world setting transcriptNameFix turns the repair off; default is on', async () => {
  assert.equal((await ok('GET', `${A()}/status`, T.gm)).transcription.nameFix, 'on');
  assert.equal((await call('PATCH', `/api/worlds/${W}/settings`, T.gm, { transcriptNameFix: 'maybe' })).status, 400);
  await setting('transcriptNameFix', 'off');
  engine(deps).resetHint();
  try {
    const sid = await newSession();
    await send('gm', sid, 'table', 0, 0, [seg('we ride for Keth Varrow')], 0.5);
    assert.equal((await lines('gm', sid))[0].text, 'we ride for Keth Varrow');
  } finally { await setting('transcriptNameFix', 'on'); engine(deps).resetHint(); }
});

// ---- the voice gate --------------------------------------------------------------------------------------

test('AudioSound_gate: a chunk the device heard no voice in is not sent to the model; the audio is kept', async () => {
  const sid = await newSession();
  asked.length = 0;
  const r = await send('gm', sid, 'table', 0, 0, [seg('thank you for watching')], 0.5, 5000, '&speech=0.01');
  assert.equal(asked.length, 0, 'the model was not asked');
  assert.equal(r.status, 'done');
  const ch = one<any>(deps.db, 'SELECT file, words FROM audio_chunks WHERE id = ?', r.id);
  assert.ok(ch.file && fs.existsSync(path.join(deps.dataDir, ch.file)), 'the audio is still kept');
  assert.equal(ch.words, '[]');
  assert.ok((await ok('GET', `${A()}/status`, T.gm)).dropped['no-voice'] >= 1);
  // A chunk with voice, and a chunk from an app that does not send the share, are transcribed as before.
  await send('gm', sid, 'table', 1, 5000, [seg('open the door')], 0.5, 10000, '&speech=0.4');
  await send('gm', sid, 'table', 2, 10000, [seg('then we run')], 0.5, 15000);
  assert.equal(asked.length, 2);
  assert.equal((await call('POST', `${A()}/sessions/${sid}/chunks?mic=${MIC.table}&seq=9&start=40000&end=45000&level=0.5&speech=lots`, T.gm, undefined, payload([seg('x')]))).status, 400);
});

test('AudioSound_gate: little voice means a doubtful answer is not asked for again; transcriptVoiceGate off restores both', async () => {
  const sid = await newSession();
  const loop = () => ({ text: 'x', segments: [{ start: 0, end: 4, text: 'the the the the', avg_logprob: -0.3, no_speech_prob: 0.01, compression_ratio: 5, words: [] }] });
  asked.length = 0;
  override = loop;
  try { await send('gm', sid, 'table', 0, 0, [seg('x')], 0.5, 5000, '&speech=0.08'); } finally { override = null; }
  assert.equal(asked.length, 1, 'one ask, no retries, on a chunk with little voice');
  assert.equal((await call('PATCH', `/api/worlds/${W}/settings`, T.gm, { transcriptVoiceGate: 'maybe' })).status, 400);
  await setting('transcriptVoiceGate', 'off');
  try {
    assert.equal((await ok('GET', `${A()}/status`, T.gm)).transcription.voiceGate, 'off');
    asked.length = 0;
    await send('gm', sid, 'table', 1, 5000, [seg('quiet words here')], 0.5, 10000, '&speech=0.0');
    assert.equal(asked.length, 1, 'off: transcribed whatever the device says');
    asked.length = 0;
    override = loop;
    try { await send('gm', sid, 'table', 2, 10000, [seg('x')], 0.5, 15000, '&speech=0.08'); } finally { override = null; }
    assert.equal(asked.length, 3, 'off: the retries come back');
  } finally { await setting('transcriptVoiceGate', 'on'); }
});

// ---- whisper.cpp audio window ------------------------------------------------------------------------

test('AudioSound_audioCtx: sized to the chunk, capped, and only when asked for', () => {
  assert.equal(audioCtxFor(true, 8000), 512, '8 s + 1 s spare = 450 positions, rounded up to 512');
  assert.equal(audioCtxFor(true, 5000), 320);
  assert.equal(audioCtxFor(true, 1000), 256, 'never below 256');
  assert.equal(audioCtxFor(true, 60_000), null, 'a long window uses the whole 30 s (the server default)');
  assert.equal(audioCtxFor(true, undefined), null, 'unknown length: nothing sent');
  assert.equal(audioCtxFor(768, 8000), 768);
  assert.equal(audioCtxFor(4000, 8000), 1500);
  assert.equal(audioCtxFor(undefined, 8000), null);
  assert.equal(audioCtxFor('yes', 8000), null);
});

test('AudioSound_audioCtx: a chunk is sent audio_ctx when the audio job says audioCtx: true', async () => {
  const sid = await newSession();
  asked.length = 0;
  await send('gm', sid, 'table', 0, 0, [seg('roll for initiative')], 0.5, 8000);
  assert.equal(asked[0].audioCtx, '512');
});
