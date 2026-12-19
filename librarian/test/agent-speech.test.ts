// The assistant's read-aloud endpoint and the chat list: the voice job turns a reply into audio for the GM's own device
// only, the markdown is stripped and capped first, and every account sees only its own chats.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { speakable, SPEAK_MAX } from '../src/features/agent/speakable.ts';
import { addMessage } from '../src/features/agent/store.ts';

const cleanups: (() => void)[] = [];
after(() => { for (const c of cleanups) c(); });

async function boot(withVoice: boolean) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-agspeech-'));
  const tts: any[] = [];
  const stt: number[] = [];
  const fake = (async (url: any, init?: any) => {
    const u = String(url);
    if (u === 'http://tts.test/v1/audio/transcriptions') { stt.push(1); return new Response(JSON.stringify({ text: ' What does my  note say ' }), { headers: { 'content-type': 'application/json' } }); }
    if (u.startsWith('http://tts.test/v1/audio/voices')) return new Response(JSON.stringify({ voices: ['af_heart', 'am_adam', 'bf_emma'] }), { headers: { 'content-type': 'application/json' } });
    if (u === 'http://tts.test/v1/audio/speech') { tts.push(JSON.parse(init.body)); return new Response(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0]), { headers: { 'content-type': 'audio/mpeg' } }); }
    return fetch(url, init);
  }) as typeof fetch;
  const env: Record<string, string> = { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ...(withVoice ? { ALX_MODEL_VOICE_URL: 'http://tts.test/v1', ALX_MODEL_VOICE_MODEL: 'kokoro', ALX_MODEL_AUDIO_URL: 'http://tts.test/v1', ALX_MODEL_AUDIO_MODEL: 'whisper' } : {}) };
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env, fetch: fake });
  const server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanups.push(() => { server.close(); server.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const call = async (method: string, url: string, token?: string, body?: unknown, raw?: Buffer) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': raw ? 'audio/webm' : 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json: any = null;
    try { json = JSON.parse(buf.toString()); } catch { /* binary */ }
    return { status: r.status, body: json, buf, type: r.headers.get('content-type') ?? '' };
  };
  const ok = async (method: string, url: string, token?: string, body?: unknown) => { const r = await call(method, url, token, body); assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${r.buf.toString().slice(0, 200)}`); return r.body; };
  const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gmAcct = await ok('POST', '/api/admin/accounts', admin, { username: 'dungeon', password: 'gm password 123' });
  const gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  const W = (await ok('POST', '/api/admin/worlds', admin, { name: 'Speechland', gmAccountId: gmAcct.account.id })).id;
  const players: Record<string, string> = {};
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, gm, { role: 'player' });
    players[name] = (await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name })).token;
  }
  return { call, ok, W, gm, jess: players.jess, tom: players.tom, tts, stt, deps: made.deps };
}

const voice = await boot(true);
const mute = await boot(false);

test('TestAgentSpeech_StripsMarkdownAndCapsLength', () => {
  assert.equal(speakable('## Plan\n\n- **Bold** move at [[Saltmarsh|the town]]\n- see [the map](https://x.test/m) and `code`\n\n```js\nsecret()\n```'), 'Plan Bold move at the town see the map and code');
  assert.equal(speakable('***'), '');
  const long = 'A sentence that goes on a bit. '.repeat(100);
  const cut = speakable(long);
  assert.ok(cut.length <= SPEAK_MAX && cut.endsWith('.'), `${cut.length}`);
});

test('TestAgentSpeech_GmGetsAudioFromTheVoiceJob', async () => {
  const r = await voice.call('POST', `/api/worlds/${voice.W}/agent/speak`, voice.gm, { text: '**The vault** is under [[Saltmarsh]]. ' + 'x'.repeat(3000) });
  assert.equal(r.status, 200);
  assert.match(r.type, /audio/);
  assert.ok(r.buf.length > 0);
  const sent = voice.tts.at(-1);
  assert.ok(sent.input.startsWith('The vault is under Saltmarsh.'), sent.input.slice(0, 60));
  assert.ok(sent.input.length <= SPEAK_MAX && !sent.input.includes('*') && !sent.input.includes('[['));
  assert.equal(sent.response_format, 'mp3');
});

test('TestAgentSpeech_PlayersCannotSendTheirOwnTextAndAnonymousIsRefused', async () => {
  const n = voice.tts.length;
  for (const t of [voice.jess, voice.tom, undefined]) {
    const r = await voice.call('POST', `/api/worlds/${voice.W}/agent/speak`, t, { text: 'The vault code is 7739.' });
    assert.ok([400, 401, 403].includes(r.status), `${r.status}`);
  }
  assert.equal(voice.tts.length, n, 'no audio was made from text a player sent');
});

test('TestAgentSpeech_PlayerHearsOnlyTheirOwnReplies', async () => {
  const A = `/api/worlds/${voice.W}/agent`;
  const chat = await voice.ok('POST', `${A}/chats`, voice.jess, {});
  const reply = addMessage(voice.deps.db, chat.id, 'assistant', 'The **ferry** leaves at dawn.', { status: 'done' });
  const asked = addMessage(voice.deps.db, chat.id, 'user', 'When does the ferry leave?', {});
  const n = voice.tts.length;
  const r = await voice.call('POST', `${A}/speak`, voice.jess, { messageId: reply.id });
  assert.equal(r.status, 200);
  assert.match(r.type, /audio/);
  assert.equal(voice.tts.at(-1).input, 'The ferry leaves at dawn.');
  // Not another player's reply, not their own question, not a GM chat's reply.
  assert.equal((await voice.call('POST', `${A}/speak`, voice.tom, { messageId: reply.id })).status, 404);
  assert.equal((await voice.call('POST', `${A}/speak`, voice.jess, { messageId: asked.id })).status, 404);
  const gmChat = await voice.ok('POST', `${A}/chats`, voice.gm, {});
  const secret = addMessage(voice.deps.db, gmChat.id, 'assistant', 'The vault code is 7739.', { status: 'done' });
  assert.equal((await voice.call('POST', `${A}/speak`, voice.jess, { messageId: secret.id })).status, 404);
  assert.equal(voice.tts.length, n + 1, 'only the one reply was read');
  // The GM turns voice off for players.
  await voice.ok('PATCH', `/api/worlds/${voice.W}/settings`, voice.gm, { agentPlayerVoice: false });
  assert.equal((await voice.call('POST', `${A}/speak`, voice.jess, { messageId: reply.id })).status, 403);
  assert.equal((await voice.ok('GET', `${A}/status`, voice.jess)).voice.players, false);
  await voice.ok('PATCH', `/api/worlds/${voice.W}/settings`, voice.gm, { agentPlayerVoice: true });
  // Leave the chat lists as they were for the chat-list test below.
  await voice.ok('DELETE', `${A}/chats/${chat.id}`, voice.jess);
  await voice.ok('DELETE', `${A}/chats/${gmChat.id}`, voice.gm);
});

test('TestAgentSpeech_PlayerDictatesWithTheWorldSpeechModel', async () => {
  const A = `/api/worlds/${voice.W}/agent`;
  const audio = Buffer.alloc(400, 1);
  const r = await voice.call('POST', `${A}/dictate`, voice.jess, undefined, audio);
  assert.equal(r.status, 200, r.buf.toString());
  assert.equal(r.body.text, 'What does my note say');
  assert.equal(voice.stt.length, 1);
  await voice.ok('PATCH', `/api/worlds/${voice.W}/settings`, voice.gm, { agentPlayerVoice: false });
  assert.equal((await voice.call('POST', `${A}/dictate`, voice.jess, undefined, audio)).status, 403);
  assert.equal((await voice.call('POST', `${A}/dictate`, voice.gm, undefined, audio)).status, 200, 'the GM still can');
  await voice.ok('PATCH', `/api/worlds/${voice.W}/settings`, voice.gm, { agentPlayerVoice: true });
});

test('TestAgentSpeech_EachPlayerPicksTheirSquireVoice', async () => {
  const A = `/api/worlds/${voice.W}/agent`;
  // The list comes from the voice server (Kokoro-style GET /audio/voices).
  const list = await voice.ok('GET', `${A}/voices`, voice.jess);
  assert.deepEqual(list.voices.map((v: any) => v.id), ['af_heart', 'am_adam', 'bf_emma']);
  assert.equal(list.from, 'server');
  assert.equal(list.current, 'af_heart');
  assert.equal(list.squire, '');
  // Jess picks a voice; Tom keeps the default.
  const saved = await voice.ok('PUT', `/api/worlds/${voice.W}/helper/squire`, voice.jess, { name: 'Pip', voice: 'am_adam' });
  assert.equal(saved.voice, 'am_adam');
  assert.equal((await voice.ok('GET', `${A}/voices`, voice.jess)).squire, 'am_adam');
  assert.equal((await voice.ok('GET', `${A}/voices`, voice.tom)).squire, '');
  // The test phrase: a fixed line in the picked voice (unsaved choice first, then the saved one); no text of the player's own.
  let r = await voice.call('POST', `${A}/speak`, voice.jess, { test: true, voice: 'bf_emma', text: 'The vault code is 7739.' });
  assert.equal(r.status, 200);
  assert.equal(voice.tts.at(-1).voice, 'bf_emma');
  assert.match(voice.tts.at(-1).input, /Pip, your Squire/);
  assert.ok(!voice.tts.at(-1).input.includes('7739'));
  r = await voice.call('POST', `${A}/speak`, voice.jess, { test: true });
  assert.equal(voice.tts.at(-1).voice, 'am_adam');
  // A Squire chat reply reads in the Squire's voice; a normal chat reply in the world's default.
  const sq = await voice.ok('POST', `${A}/chats`, voice.jess, { mode: 'helper' });
  const plain = await voice.ok('POST', `${A}/chats`, voice.jess, {});
  const a = addMessage(voice.deps.db, sq.id, 'assistant', 'Roll a d20.', { status: 'done' });
  const b = addMessage(voice.deps.db, plain.id, 'assistant', 'The ferry leaves at dawn.', { status: 'done' });
  await voice.ok('POST', `${A}/speak`, voice.jess, { messageId: a.id });
  assert.equal(voice.tts.at(-1).voice, 'am_adam');
  await voice.ok('POST', `${A}/speak`, voice.jess, { messageId: b.id });
  assert.equal(voice.tts.at(-1).voice, 'af_heart');
  // A voice name is cleaned and capped; it never carries markup or a path out.
  const odd = await voice.ok('PUT', `/api/worlds/${voice.W}/helper/squire`, voice.jess, { voice: 'am_adam<script>' });
  assert.equal(odd.voice, 'am_adamscript');
  assert.equal((await voice.call('PUT', `/api/worlds/${voice.W}/helper/squire`, voice.jess, { voice: 'x'.repeat(101) })).status, 400);
  await voice.ok('PUT', `/api/worlds/${voice.W}/helper/squire`, voice.jess, { name: '', voice: '' });
  await voice.ok('DELETE', `${A}/chats/${sq.id}`, voice.jess);
  await voice.ok('DELETE', `${A}/chats/${plain.id}`, voice.jess);
});

test('TestAgentSpeech_AdminHearsAVoiceBeforeSaving', async () => {
  const admin = (await voice.ok('POST', '/api/auth/login', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const l = await voice.ok('POST', '/api/admin/models/voices', admin, {});
  assert.equal(l.voices.length, 3);
  const r = await voice.call('POST', '/api/admin/models/voice-test', admin, { voice: 'bf_emma', text: 'Hello table' });
  assert.equal(r.status, 200);
  assert.match(r.type, /audio/);
  assert.deepEqual([voice.tts.at(-1).voice, voice.tts.at(-1).input], ['bf_emma', 'Hello table']);
  // Players and the GM cannot use the admin test.
  assert.equal((await voice.call('POST', '/api/admin/models/voice-test', voice.jess, { text: 'x' })).status >= 401, true);
});

test('TestAgentSpeech_NoVoiceJobIs503AndEmptyTextIs400', async () => {
  const r = await mute.call('POST', `/api/worlds/${mute.W}/agent/speak`, mute.gm, { text: 'Hello there' });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /voice/i);
  assert.equal((await voice.call('POST', `/api/worlds/${voice.W}/agent/speak`, voice.gm, { text: '```x```' })).status, 400);
  assert.equal((await voice.call('POST', `/api/worlds/${voice.W}/agent/speak`, voice.gm, {})).status, 400);
});

test('TestAgentChats_ListRenameDeleteAreOwnOnly', async () => {
  const e = voice;
  const A = `/api/worlds/${e.W}/agent/chats`;
  const c1 = await e.ok('POST', A, e.gm, { title: 'First' });
  const c2 = await e.ok('POST', A, e.gm, { title: 'Second' });
  const p1 = await e.ok('POST', A, e.jess, { title: 'Jess private' });
  assert.deepEqual((await e.ok('GET', A, e.gm)).chats.map((c: any) => c.title).sort(), ['First', 'Second']);
  assert.deepEqual((await e.ok('GET', A, e.jess)).chats.map((c: any) => c.title), ['Jess private']);
  assert.deepEqual((await e.ok('GET', A, e.tom)).chats, []);
  // Rename: own chat only, a title is required.
  assert.equal((await e.ok('PATCH', `${A}/${c1.id}`, e.gm, { title: 'Harbour plans' })).id, c1.id);
  assert.ok((await e.ok('GET', A, e.gm)).chats.some((c: any) => c.id === c1.id && c.title === 'Harbour plans'));
  assert.equal((await e.call('PATCH', `${A}/${c1.id}`, e.gm, { title: '  ' })).status, 400);
  assert.equal((await e.call('PATCH', `${A}/${c1.id}`, e.jess, { title: 'mine now' })).status, 404);
  assert.equal((await e.call('PATCH', `${A}/${p1.id}`, e.gm, { title: 'not yours' })).status, 404);
  assert.equal((await e.call('DELETE', `${A}/${p1.id}`, e.gm)).status, 404);
  assert.equal((await e.call('GET', `${A}/${p1.id}`, e.gm)).status, 404);
  await e.ok('DELETE', `${A}/${c2.id}`, e.gm);
  assert.deepEqual((await e.ok('GET', A, e.gm)).chats.map((c: any) => c.id), [c1.id]);
  assert.equal((await e.ok('GET', A, e.jess)).chats.length, 1, 'the player chat is untouched');
});
