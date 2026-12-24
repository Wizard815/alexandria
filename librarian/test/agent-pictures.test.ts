// Pictures in the assistant chats (features/agent/pictures.ts): a chat model that can see gets the picture itself; a
// blind one gets the Oracle's description instead; no model that can see refuses the message before anything is kept;
// a player's picture is theirs alone and the GM can turn player pictures off. All with fake models.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { forgetVision } from '../src/features/fog/vision.ts';

const cleanups: (() => void)[] = [];
after(() => { for (const c of cleanups) c(); });

const HOST = 'http://pics.invalid';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a red dragon')]);
const SAW = 'A red dragon sits on a hill. A sign reads "Keep out".';

// The fake provider: 'eyes' takes pictures, 'blind' does not. Each request is kept.
const sent: { model: string; body: any; raw: string }[] = [];
const fake = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith(HOST)) return fetch(url, init);
  const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } });
  if (u.endsWith('/models')) return json({ data: [{ id: 'eyes', architecture: { input_modalities: ['text', 'image'] } }, { id: 'blind', architecture: { input_modalities: ['text'] } }] });
  if (u.endsWith('/embeddings')) { const b = JSON.parse(String(init?.body ?? '{}')); return json({ data: (Array.isArray(b.input) ? b.input : [b.input]).map((_x: unknown, i: number) => ({ index: i, embedding: [0.1, 0.2, 0.3] })) }); }
  const raw = String(init?.body ?? '{}');
  const body = JSON.parse(raw);
  sent.push({ model: body.model, body, raw });
  const sys = String(body.messages?.[0]?.content ?? '');
  const reply = sys.startsWith('You describe pictures') ? SAW : 'That is a dragon.';
  if (!body.stream) return json({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
  return new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } });
}) as typeof fetch;

async function boot(env: Record<string, string>) {
  forgetVision();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-pics-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fake, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ...env } });
  const server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanups.push(() => { server.close(); server.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const call = async (method: string, url: string, token?: string, body?: unknown, raw?: Buffer) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': raw ? 'image/png' : 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json: any = buf;
    try { json = JSON.parse(buf.toString('utf8')); } catch { /* bytes */ }
    return { status: r.status, body: json, type: r.headers.get('content-type') ?? '' };
  };
  const ok = async (method: string, url: string, token?: string, body?: unknown, raw?: Buffer) => {
    const r = await call(method, url, token, body, raw);
    assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', admin, { username: 'keeper', password: 'gm password 123' });
  const gmT = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  const W = (await ok('POST', '/api/admin/worlds', admin, { name: 'Picmoor', gmAccountId: gm.account.id })).id;
  const players: string[] = [];
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, gmT, { role: 'player' });
    players.push((await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name })).token);
  }
  const A = `/api/worlds/${W}/agent`;
  const settle = async (token: string, chatId: string) => {
    for (let i = 0; i < 200; i++) { const c = await ok('GET', `${A}/chats/${chatId}`, token); if (!c.busy) return c; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error('the reply never finished');
  };
  return { call, ok, gmT, jess: players[0], tom: players[1], A, W, deps: made.deps, settle };
}

const env = (chat: string, vision?: string) => ({ ALX_MODEL_CHAT_URL: `${HOST}/v1`, ALX_MODEL_CHAT_MODEL: chat, ...(vision ? { ALX_MODEL_VISION_URL: `${HOST}/v1`, ALX_MODEL_VISION_MODEL: vision } : {}) });
const chatCalls = (model: string) => sent.filter((s) => s.model === model && s.body.stream);
const hasImage = (s: { raw: string }) => s.raw.includes('image_url');

test('TestAgentPictures_BlindChatModelGetsTheOracleDescription', async () => {
  sent.length = 0;
  const { ok, gmT, A, settle } = await boot(env('blind', 'eyes'));
  assert.deepEqual(await ok('GET', `${A}/pictures`, gmT), { ok: true, how: 'oracle', model: 'eyes', sure: true });
  const c = await ok('POST', `${A}/chats`, gmT, {});
  const pic = await ok('POST', `${A}/chats/${c.id}/pictures`, gmT, undefined, PNG);
  assert.equal(pic.mime, 'image/png');
  await ok('POST', `${A}/chats/${c.id}/messages`, gmT, { text: 'What is on the sign?', pictures: [pic.id] });
  const done = await settle(gmT, c.id);
  assert.equal(done.messages.at(-1).text, 'That is a dragon.');
  assert.deepEqual(done.messages[0].pictures, [pic.id], 'the message shows its picture');
  const oracle = sent.filter((s) => s.model === 'eyes');
  assert.equal(oracle.length, 1, 'the Oracle looked once');
  assert.ok(hasImage(oracle[0]));
  assert.match(oracle[0].raw, /What is on the sign\?/, 'the Oracle is told the question');
  const asked = chatCalls('blind');
  assert.ok(asked.length >= 1);
  assert.ok(!asked.some(hasImage), 'the blind model is never sent a picture');
  assert.ok(asked[0].raw.includes('Keep out'), 'the blind model reads what the Oracle saw');

  // The next turn keeps the description in the history; the picture is not looked at again.
  sent.length = 0;
  await ok('POST', `${A}/chats/${c.id}/messages`, gmT, { text: 'Is it dangerous?' });
  await settle(gmT, c.id);
  assert.equal(sent.filter((s) => s.model === 'eyes').length, 0);
  assert.ok(chatCalls('blind')[0].raw.includes('Keep out'), 'the history carries the Oracle description');
});

test('TestAgentPictures_SeeingChatModelGetsThePicture', async () => {
  sent.length = 0;
  const { ok, gmT, A, settle } = await boot(env('eyes', 'blind'));
  assert.equal((await ok('GET', `${A}/pictures`, gmT)).how, 'direct');
  const c = await ok('POST', `${A}/chats`, gmT, {});
  const pic = await ok('POST', `${A}/chats/${c.id}/pictures`, gmT, undefined, PNG);
  // Only a picture, no words: a question is filled in.
  await ok('POST', `${A}/chats/${c.id}/messages`, gmT, { pictures: [pic.id] });
  const done = await settle(gmT, c.id);
  assert.equal(done.messages[0].text, 'What is in this picture?');
  assert.equal(done.title, 'Picture');
  const asked = chatCalls('eyes');
  assert.ok(asked.length >= 1 && hasImage(asked[0]), 'the chat model sees the picture');
  assert.equal(sent.filter((s) => s.model === 'blind').length, 0, 'no Oracle call');
  // A picture is sent once: a later turn does not send it again.
  sent.length = 0;
  await ok('POST', `${A}/chats/${c.id}/messages`, gmT, { text: 'And now?' });
  await settle(gmT, c.id);
  assert.ok(!chatCalls('eyes').some(hasImage));
});

test('TestAgentPictures_NoModelThatSeesRefusesBeforeStoring', async () => {
  const { ok, call, gmT, A, deps } = await boot(env('blind'));
  // The Oracle unset follows the GM model, which is the same blind model.
  const info = await ok('GET', `${A}/pictures`, gmT);
  assert.equal(info.ok, false);
  assert.match(info.why, /cannot see pictures/);
  const c = await ok('POST', `${A}/chats`, gmT, {});
  const pic = await ok('POST', `${A}/chats/${c.id}/pictures`, gmT, undefined, PNG);
  const r = await call('POST', `${A}/chats/${c.id}/messages`, gmT, { text: 'Look', pictures: [pic.id] });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Oracle \(Vision\)/);
  assert.equal((await ok('GET', `${A}/chats/${c.id}`, gmT)).messages.length, 0, 'nothing kept');
  // Not a picture, or a picture from another chat.
  assert.equal((await call('POST', `${A}/chats/${c.id}/pictures`, gmT, undefined, Buffer.from('just text'))).status, 415);
  const other = await ok('POST', `${A}/chats`, gmT, {});
  assert.equal((await call('POST', `${A}/chats/${other.id}/messages`, gmT, { text: 'x', pictures: [pic.id] })).status, 400);
  void deps;
});

test('TestAgentPictures_PlayerPicturesArePrivateAndCanBeTurnedOff', async () => {
  const { ok, call, gmT, jess, tom, A, settle } = await boot(env('blind', 'eyes'));
  const c = await ok('POST', `${A}/chats`, jess, {});
  const pic = await ok('POST', `${A}/chats/${c.id}/pictures`, jess, undefined, PNG);
  await ok('POST', `${A}/chats/${c.id}/messages`, jess, { text: 'What is this?', pictures: [pic.id] });
  await settle(jess, c.id);
  const mine = await call('GET', `${A}/chats/${c.id}/pictures/${pic.id}`, jess);
  assert.equal(mine.status, 200);
  assert.equal(mine.type, 'image/png');
  assert.ok(Buffer.from(mine.body).equals(PNG));
  assert.equal((await call('GET', `${A}/chats/${c.id}/pictures/${pic.id}`, tom)).status, 404, 'another player cannot see it');
  assert.equal((await call('POST', `${A}/chats/${c.id}/pictures`, tom, undefined, PNG)).status, 404);
  // The GM turns player pictures off.
  await ok('PATCH', `/api/worlds/${(A.split('/')[3])}/settings`, gmT, { agentPlayerPictures: false });
  assert.equal((await call('POST', `${A}/chats/${c.id}/pictures`, jess, undefined, PNG)).status, 403);
  assert.equal((await ok('GET', `${A}/pictures`, jess)).ok, false);
  assert.equal((await ok('GET', `${A}/pictures`, gmT)).ok, true, 'the GM still can');
});
