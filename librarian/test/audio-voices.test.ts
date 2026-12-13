// Voices on the table mic (features/audio/voices.ts): prints sent with a device's text, table-mic lines shown as
// Voice 1 to 9 for the session (or Unknown), cut where the voice changes, and the transcript files (each person by
// line, the word log). Prints here are made-up vectors, one direction per person.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all, one, run } from '../src/core/db.ts';
import { engine } from '../src/features/audio/engine.ts';
import { cosine, decodePrint, encodePrint, isNewVoice, matchPrint, splitByVoice, unit, VOICE_DIM, type Voice } from '../src/features/audio/voices.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
const MIC: Record<string, string> = {};
let W = '';
const A = () => `/api/worlds/${W}/audio`;
let asked = 0;
const upstream: string[] = [];

const fakeFetch: typeof fetch = async (input: any, init?: any) => {
  const url = String(input);
  if (url.startsWith('https://cdn.example/') || url.startsWith('https://models.example/')) {
    upstream.push(url);
    if (url.includes('missing')) return new Response('no', { status: 404 });
    return new Response(`// ${url.split('/').pop()}\n`, { status: 200, headers: { 'Content-Type': 'text/plain' } });
  }
  if (!url.endsWith('/audio/transcriptions')) return new Response('nope', { status: 404 });
  asked++;
  const text = Buffer.from(await (init.body.get('file') as Blob).arrayBuffer()).toString('latin1');
  const m = /FAKE:([^\u0000]*)/.exec(text);
  const ws = (m?.[1] ?? '').trim().split(/\s+/).filter(Boolean);
  const words = ws.map((word, i) => ({ word: ' ' + word, start: i * 0.4, end: i * 0.4 + 0.35, probability: 0.9 }));
  return Response.json({ text: ws.join(' '), language: 'en', segments: ws.length ? [{ start: 0, end: ws.length * 0.4, text: ws.join(' '), avg_logprob: -0.1, no_speech_prob: 0.01, words }] : [] });
};

async function call(method: string, url: string, token?: string, body?: unknown, raw?: Buffer) {
  const r = await fetch(base + url, {
    method,
    headers: { ...(raw ? { 'Content-Type': 'audio/webm' } : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, text, headers: r.headers };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
const audio = (text: string) => Buffer.concat([WEBM, Buffer.from('FAKE:' + text)]);
const setting = (k: string, v: unknown) => ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { [k]: v });

/** Upload a chunk. `wait`: the device promises its own text. `sent`: the device's own clock reading at sending. */
async function upload(who: string, sid: string, mic: string, start: number, serverText: string, o: { wait?: boolean; end?: number; level?: number; sent?: number } = {}) {
  const end = o.end ?? start + 5000;
  const q = `mic=${MIC[mic]}&seq=${Math.floor(start / 10)}&start=${start}&end=${end}&level=${o.level ?? 0.5}${o.wait ? '&wait=1' : ''}${o.sent !== undefined ? `&sent=${o.sent}` : ''}`;
  const r = await call('POST', `${A()}/sessions/${sid}/chunks?${q}`, T[who], undefined, audio(serverText));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
/** The text a device made: `text` spoken from `from` ms into the chunk, one word every `step` ms. */
const deviceText = (text: string, from = 0, step = 400) => ({
  segments: [{ start: from / 1000, end: (from + text.split(' ').length * step) / 1000, text, words: text.split(' ').map((w, i) => ({ word: ' ' + w, start: (from + i * step) / 1000, end: (from + i * step + step * 0.85) / 1000, probability: 0.92 })) }],
  stt: { model: 'whisper-base', backend: 'webgpu', ms: 600, rtf: 0.12 },
});
const sendText = (who: string, sid: string, mic: string, start: number, body: unknown) => call('POST', `${A()}/sessions/${sid}/chunks/${Math.floor(start / 10)}/text?mic=${MIC[mic]}`, T[who], body);
const chunkRow = (sid: string, mic: string, start: number) => one<any>(deps.db, 'SELECT * FROM audio_chunks WHERE session_id = ? AND mic_id = ? AND start_ms = ?', sid, MIC[mic], start);
async function newSession(name = 'Device test') {
  const act = await ok('GET', `${A()}/status`, T.gm);
  if (act.session) await ok('POST', `${A()}/sessions/${act.session.id}/stop`, T.gm);
  return (await ok('POST', `${A()}/sessions`, T.gm, { name })).id as string;
}
const lines = async (who: string, sid: string, q = '') => (await ok('GET', `${A()}/sessions/${sid}/lines${q}`, T[who])).lines as any[];

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-voices-'));
  const made = createApp({
    noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fakeFetch,
    env: {
      ALX_MODEL_AUDIO_URL: 'http://fake/v1', ALX_AUDIO_MERGE_MS: '0', ALX_AUDIO_SETTLE_MAX_MS: '0', ALX_AUDIO_REFINE_DELAY_MS: '3600000', ALX_AUDIO_FINAL_WAIT_MS: '0', ALX_ADMIN_TABLE_LOGIN: '1',
      ALX_STT_LIB_URL: 'https://cdn.example/dist/', ALX_STT_MODEL_URL: 'https://models.example/',
    },
  });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' });
  ID.gm = gm.account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Voiceland', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom', 'kim']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name === 'jess' ? 'Jessamine' : name === 'tom' ? 'Tomas' : 'Kimber' });
    T[name] = j.token;
    ID[name] = j.account.id;
    await ok('POST', `${A()}/consent`, T[name], { agree: true });
  }
  const mic = async (who: string, key: string, body: any) => { MIC[key] = (await ok('POST', `${A()}/mics`, T[who], { deviceId: 'dev-' + key, ...body })).id; };
  await mic('gm', 'table', { label: 'Table mic', mode: 'always' });
  await mic('jess', 'jess', { label: 'Jess phone', mode: 'always' });
  await mic('tom', 'tom', { label: 'Tom phone', mode: 'always' });
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// ---- made-up voices: a direction per person, each print that direction plus a little noise ----
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const VOICES: Record<string, Float32Array> = {};
for (const who of ['gm', 'jess', 'tom', 'kim']) VOICES[who] = unit(Float32Array.from({ length: VOICE_DIM }, gauss));
const printOf = (who: string, noise = 0.5) => encodePrint(unit(VOICES[who].map((x) => x + gauss() * noise * 0.09)));
/** Prints every 1.5 s across `secs` seconds of a chunk, `who` speaking. */
const printsFor = (who: string | ((t: number) => string), secs: number) => Array.from({ length: Math.floor(secs / 1.5) }, (_, i) => ({ t: i * 1.5, e: printOf(typeof who === 'string' ? who : who(i * 1.5)) }));

test('Voices_prints: a print survives the trip (int8, base64) and points the same way', () => {
  const v = unit(Float32Array.from({ length: VOICE_DIM }, gauss));
  const back = decodePrint(encodePrint(v))!;
  assert.ok(cosine(v, back) > 0.999, String(cosine(v, back)));
  assert.equal(decodePrint('short'), null);
  assert.ok(cosine(decodePrint(printOf('jess'))!, VOICES.jess) > 0.6, 'made-up prints are near their voice');
  assert.ok(cosine(decodePrint(printOf('jess'))!, VOICES.tom) < 0.3);
});

const V = (who: string, idx: number): Voice => ({ label: `Voice ${idx}`, idx, vec: VOICES[who], n: 10 });

test('Voices_match: closest clearly, nobody when unsure; a clearly different voice is new', () => {
  const vs = [V('jess', 1), V('tom', 2)];
  assert.equal(matchPrint(vs, decodePrint(printOf('tom'))!)?.voice.label, 'Voice 2');
  assert.equal(matchPrint(vs, decodePrint(printOf('kim'))!), null, 'an unheard voice is nobody');
  assert.equal(matchPrint(vs, unit(VOICES.jess.map((x, i) => x + VOICES.tom[i]))), null, 'halfway between two voices is nobody');
  assert.equal(isNewVoice(vs, [decodePrint(printOf('kim'))!, decodePrint(printOf('kim'))!]), true);
  assert.equal(isNewVoice(vs, [decodePrint(printOf('kim'))!]), false, 'one print is not enough to start a voice');
  assert.equal(isNewVoice(vs, [decodePrint(printOf('kim'))!, decodePrint(printOf('gm'))!]), false, 'a mix is not a voice');
  assert.equal(isNewVoice(vs, [decodePrint(printOf('jess'))!, decodePrint(printOf('jess'))!]), false);
});

test('Voices_split: a line with two voices is cut where the voice changes', () => {
  const vs = [V('gm', 1), V('kim', 2)];
  const words = 'roll for initiative everyone now I attack the goblin with my axe'.split(' ').map((w, i) => ({ w, s: i * 500, e: i * 500 + 400, c: 0.9, mic: 'table' }));
  const line = { start: 0, end: 6000, words, text: words.map((w) => w.w).join(' '), mics: ['table'], stats: {} };
  const prints = [0, 1500, 3000, 4500].map((t) => ({ t, mic: 'table', v: decodePrint(printOf(t < 2500 ? 'gm' : 'kim'))!, l: 0.5 }));
  const parts = splitByVoice(line, prints, vs);
  assert.deepEqual(parts.map((p) => p.voice?.label), ['Voice 1', 'Voice 2']);
  assert.match(parts[0].line.text, /^roll for initiative/);
  assert.match(parts[1].line.text, /axe$/);
});

test('Voices_lines: table-mic lines become Voice 1, 2... for the session, Unknown when unclear; a mixed line is cut; own mics keep names', async () => {
  await setting('transcriptVoices', 'on');
  assert.equal((await ok('GET', `${A()}/status`, T.kim)).transcription.voices, 'on');
  await setting('speechToText', 'device');
  const sid = await newSession('Voices');
  // Jess on her own phone: named by her mic, as before.
  await upload('jess', sid, 'jess', 0, '', { wait: true, end: 10000 });
  await sendText('jess', sid, 'jess', 0, { ...deviceText('we should head back to Saltmarsh before nightfall', 0, 600), voices: printsFor('jess', 6) });
  // Only the table mic: the GM, then Kimber, then the GM and Kimber in one breath, then a voice too short to tell.
  await upload('gm', sid, 'table', 20000, '', { wait: true, end: 26000 });
  await sendText('gm', sid, 'table', 20000, { ...deviceText('the gate creaks open and a cold wind blows', 0, 500), voices: printsFor('gm', 6) });
  await upload('gm', sid, 'table', 30000, '', { wait: true, end: 36000 });
  await sendText('gm', sid, 'table', 30000, { ...deviceText('I want to persuade the captain of the Sea Ghost to take us', 0, 450), voices: printsFor('kim', 6) });
  await upload('gm', sid, 'table', 40000, '', { wait: true, end: 47000 });
  await sendText('gm', sid, 'table', 40000, { ...deviceText('roll a dexterity saving throw difficulty fifteen I rolled a natural twenty', 0, 500), voices: printsFor((t) => (t < 3 ? 'gm' : 'kim'), 7) });
  await upload('gm', sid, 'table', 50000, '', { wait: true, end: 52000 });
  await sendText('gm', sid, 'table', 50000, { ...deviceText('what', 0, 500), voices: [{ t: 0, e: printOf('tom') }] });
  const ls = await lines('gm', sid);
  const by = (re: RegExp) => ls.filter((l) => re.test(l.text));
  const show = JSON.stringify(ls.map((l) => [l.speaker, l.text]));
  assert.equal(by(/Saltmarsh/)[0]?.speaker, 'Jessamine', show);
  assert.equal(by(/cold wind/)[0]?.speaker, 'Voice 1', show);
  assert.equal(by(/Sea Ghost/)[0]?.speaker, 'Voice 2', show);
  const dex = by(/dexterity/)[0], nat = by(/nat 20|natural twenty/)[0];
  assert.ok(dex && nat && dex.id !== nat.id, 'cut where the voice changes: ' + show);
  assert.deepEqual([dex.speaker, nat.speaker], ['Voice 1', 'Voice 2']);
  assert.equal(by(/^what$/i)[0]?.speaker, 'Unknown', show);
  // The final pass keeps the numbers.
  await ok('POST', `${A()}/sessions/${sid}/stop`, T.gm);
  await ok('POST', `${A()}/sessions/${sid}/final`, T.gm, {});
  for (let i = 0; i < 50 && (await ok('GET', `${A()}/sessions/${sid}/final`, T.gm)).status !== 'done'; i++) await new Promise((r) => setTimeout(r, 100));
  const fin = await lines('gm', sid);
  assert.equal(fin.find((l) => /Sea Ghost/.test(l.text))?.speaker, 'Voice 2', JSON.stringify(fin.map((l) => [l.speaker, l.text])));
  // Each person by line, and every word with its time and speaker.
  const txt = (await ok('GET', `${A()}/sessions/${sid}/transcript`, T.gm)).text as string;
  assert.match(txt, /\[0:00:30\] Voice 2: I want to persuade/);
  const csv = (await ok('GET', `${A()}/sessions/${sid}/transcript?format=csv`, T.jess)).text as string;
  assert.match(csv.split('\n')[0], /^start_s,end_s,speaker,word/);
  assert.ok(csv.includes(',Voice 2,Ghost,'), csv.slice(0, 400));
  assert.ok(!csv.includes('gm_only'), 'players get no GM column');
  await setting('transcriptVoices', 'off');
});

test('Voices_off: off by default; prints are not kept and the table mic stays Table', async () => {
  await setting('speechToText', 'device');
  const sid = await newSession('No voices');
  await upload('gm', sid, 'table', 0, '', { wait: true, end: 6000 });
  await sendText('gm', sid, 'table', 0, { ...deviceText('Brother Ulric warned us about the Whispering Crypt', 0, 500), voices: printsFor('kim', 6) });
  assert.equal(one<any>(deps.db, 'SELECT voices FROM audio_chunks WHERE session_id = ?', sid).voices, null);
  assert.equal((await lines('gm', sid))[0]?.speaker, 'Table');
});
