// The GM's ALT model (features/agent/alt.ts) and the quick chat: the ALT button sends one request, with the chat and
// Minerva's context, to a second model set on its own; the quick chat is a temporary chat, one at a time.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { jobConfig } from '../src/core/ai.ts';
import { historyFor } from '../src/features/agent/harness.ts';
import { altHistory } from '../src/features/agent/alt.ts';

const cleanups: (() => void)[] = [];
after(() => { for (const c of cleanups) c(); });

// The fake ALT model: records each request and streams `reply` back.
const sent: any[] = [];
let reply = '**The Gilded Flask**: potions of healing (50 gp), antitoxin (50 gp).';
let fail = false;
const fake = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith('http://alt.invalid/') && !u.startsWith('http://chat.invalid/')) return fetch(url, init);
  if (fail) return new Response('{"error":"overloaded"}', { status: 503, headers: { 'Content-Type': 'application/json' } });
  const body = JSON.parse(String(init?.body ?? '{}'));
  sent.push({ url: u, body });
  if (!body.stream) return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const half = Math.floor(reply.length / 2);
  const sse = [reply.slice(0, half), reply.slice(half)].map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`).join('')
    + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
  return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}) as typeof fetch;

async function boot(env: Record<string, string> = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-alt-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fake, env: { ALX_ADMIN_TABLE_LOGIN: '1', ...env } });
  const server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanups.push(() => { server.close(); server.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const call = async (method: string, url: string, token?: string, body?: unknown) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* text */ }
    return { status: r.status, body: json };
  };
  const ok = async (method: string, url: string, token?: string, body?: unknown) => {
    const r = await call(method, url, token, body);
    assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', admin, { username: 'dungeon', password: 'gm password 123' });
  const gmT = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  const W = (await ok('POST', '/api/admin/worlds', admin, { name: 'Altmoor', gmAccountId: gm.account.id })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, gmT, { role: 'player' });
  const jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).token;
  const A = `/api/worlds/${W}/agent`;
  const settle = async (chatId: string) => {
    for (let i = 0; i < 100; i++) { const c = await ok('GET', `${A}/chats/${chatId}`, gmT); if (!c.busy) return c; await new Promise((r) => setTimeout(r, 30)); }
    throw new Error('the ALT reply never finished');
  };
  return { call, ok, gmT, jess, A, W, deps: made.deps, settle };
}

const ALT_ENV = { ALX_MODEL_ALT_URL: 'http://alt.invalid/v1', ALX_MODEL_ALT_MODEL: 'frontier-fast', MODEL_BASE_URL: 'http://chat.invalid/v1', MODEL_NAME: 'local-slow' };

test('AgentAlt: the ALT job never falls back to the chat model, so no ALT button shows until it is set', async () => {
  const { ok, gmT, jess, A, call, deps } = await boot({ MODEL_BASE_URL: 'http://chat.invalid/v1', MODEL_NAME: 'local-slow' });
  assert.ok(jobConfig(deps, 'chat'), 'the chat model is set');
  assert.equal(jobConfig(deps, 'alt'), null);
  assert.equal((await ok('GET', `${A}/status`, gmT)).alt, null);
  const c = await ok('POST', `${A}/chats`, gmT, {});
  const r = await call('POST', `${A}/chats/${c.id}/alt`, gmT, { text: 'A potion shop' });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /No ALT model is set/);
  // Set it: the GM's screens are told the model and where it runs; a player never sees it.
  deps.env.ALX_MODEL_ALT_URL = 'http://alt.invalid/v1';
  deps.env.ALX_MODEL_ALT_MODEL = 'frontier-fast';
  assert.deepEqual((await ok('GET', `${A}/status`, gmT)).alt, { model: 'frontier-fast', location: 'cloud' });
  assert.equal((await ok('GET', `${A}/status`, jess)).alt, null);
});

test('AgentAlt: one request goes to the ALT model with the chat and the context, and stays in the chat marked', async () => {
  const { ok, call, gmT, jess, A, W, deps, settle } = await boot(ALT_ENV);
  const page = await ok('PUT', `/api/worlds/${W}/library/pages`, gmT, { path: 'places/Brindle Market', visibility: 'gm', markdown: '# Brindle Market\nBrindle Market sells only goods blessed by the Moon Abbess.\n' });
  const c = await ok('POST', `${A}/chats`, gmT, {});
  // Players have no ALT button.
  const pc = await ok('POST', `${A}/chats`, jess, {});
  assert.equal((await call('POST', `${A}/chats/${pc.id}/alt`, jess, { text: 'hi' })).status, 403);
  sent.length = 0;
  const started = await ok('POST', `${A}/chats/${c.id}/alt`, gmT, { text: 'Make an alchemy shop for Brindle Market', page: page.id });
  assert.equal(started.messages.at(-1).status, 'working');
  const done = await settle(c.id);
  const [q, a] = done.messages.slice(-2);
  assert.deepEqual([q.role, q.text, q.alt], ['user', 'Make an alchemy shop for Brindle Market', 'frontier-fast']);
  assert.deepEqual([a.role, a.text, a.status, a.alt], ['assistant', reply, 'done', 'frontier-fast']);
  assert.equal(done.title, 'Make an alchemy shop for Brindle Market');
  const req = sent.find((s) => s.url.startsWith('http://alt.invalid/'));
  assert.ok(req, 'sent to the ALT model, not the chat model');
  assert.equal(req.body.model, 'frontier-fast');
  assert.equal(req.body.tools, undefined, 'the ALT model gets no tools');
  assert.match(req.body.messages[0].content, /You are the ALT model/);
  assert.match(req.body.messages[0].content, /Altmoor/);
  const last = req.body.messages.at(-1).content;
  assert.match(last, /^<context>\n/);
  assert.match(last, /Today in the real world/);
  assert.match(last, /Moon Abbess/, 'the page on screen goes along');
  assert.match(last, /Make an alchemy shop for Brindle Market\n\n\(Answer terse, caveman style, fewest words\.\)$/);
  assert.match(req.body.messages[0].content, /smart caveman/);

  // Minerva's history shows what the ALT model wrote, marked as not hers.
  const h = historyFor(deps, c.id).messages;
  assert.match(String(h.at(-2)!.content), /^\[sent to the ALT model, frontier-fast\] Make an alchemy shop/);
  assert.match(String(h.at(-1)!.content), /^\[the ALT model \(frontier-fast\) wrote this, not you; no tools ran\]\n\*\*The Gilded Flask\*\*/);

  // A second ALT request carries the chat so far; with context off, no context block.
  sent.length = 0;
  await ok('POST', `${A}/chats/${c.id}/alt`, gmT, { text: 'Add two rare items', context: false });
  await settle(c.id);
  const req2 = sent.find((s) => s.url.startsWith('http://alt.invalid/'))!;
  assert.equal(req2.body.messages.at(-1).content, 'Add two rare items\n\n(Answer terse, caveman style, fewest words.)');
  assert.ok(req2.body.messages.some((m: any) => m.role === 'assistant' && String(m.content).includes('The Gilded Flask')));
  assert.ok(!req2.body.messages.some((m: any) => /no write tool calls this turn/.test(String(m.content))), 'Minerva\'s tool tags are taken off');
});

test('AgentAlt: a failing ALT model leaves an error reply and frees the chat', async () => {
  const { ok, gmT, A, settle } = await boot(ALT_ENV);
  const c = await ok('POST', `${A}/chats`, gmT, {});
  fail = true;
  try {
    await ok('POST', `${A}/chats/${c.id}/alt`, gmT, { text: 'Name five dwarves', context: false });
    const done = await settle(c.id);
    const a = done.messages.at(-1);
    assert.equal(a.status, 'error');
    assert.match(a.text, /ALT model is not available/);
  } finally { fail = false; }
  // The chat takes the next request.
  await ok('POST', `${A}/chats/${c.id}/alt`, gmT, { text: 'Name five dwarves', context: false });
  assert.equal((await settle(c.id)).messages.at(-1).status, 'done');
});

test('AgentAlt: history for the ALT model is cut to the last messages, without tool tags', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `m${i}${i % 2 ? '\n[no write tool calls this turn]' : ''}` }));
  const h = altHistory(many);
  assert.equal(h.length, 12);
  assert.equal(h[0].content, 'm18');
  assert.equal(h.at(-1)!.content, 'm29');
  assert.equal(altHistory([{ role: 'user', content: 'x'.repeat(5000) }])[0].content!.length, 2502);
});

test('AgentAlt: the quick chat is a temporary chat, one at a time, apart from an incognito chat', async () => {
  const { ok, call, gmT, jess, A } = await boot();
  const inc = await ok('POST', `${A}/chats`, gmT, { incognito: true });
  const q1 = await ok('POST', `${A}/chats`, gmT, { quick: true });
  assert.equal(q1.quick, true);
  assert.equal(q1.incognito, true);
  assert.equal((await ok('GET', `${A}/chats`, gmT)).chats.length, 0, 'never listed');
  // A second quick chat ends the first, and leaves the incognito chat alone.
  const q2 = await ok('POST', `${A}/chats`, gmT, { quick: true });
  assert.equal((await call('GET', `${A}/chats/${q1.id}`, gmT)).status, 404);
  assert.equal((await call('GET', `${A}/chats/${inc.id}`, gmT)).status, 200);
  // A new incognito chat leaves the quick chat alone.
  await ok('POST', `${A}/chats`, gmT, { incognito: true });
  assert.equal((await call('GET', `${A}/chats/${inc.id}`, gmT)).status, 404);
  assert.equal((await call('GET', `${A}/chats/${q2.id}`, gmT)).status, 200);
  // Players have no quick chat: the flag is ignored.
  const p = await ok('POST', `${A}/chats`, jess, { quick: true });
  assert.equal(p.quick, undefined);
  assert.equal(p.incognito, false);
});
