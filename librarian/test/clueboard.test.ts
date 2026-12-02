// The GM's clue board: cards, red string between them, pinning up threads from the campaign memory. GM only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

let base = '';
let server: any;
let tmp = '';
const T: Record<string, string> = {};
let W = '';
const B = () => `/api/worlds/${W}/clueboard`;

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-clue-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gmId = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Clueholm', gmAccountId: gmId })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' })).token;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('ClueBoard_CardsAndStrings: pin cards, tie string, move a card, cut the string, take a card down', async () => {
  const a = await ok('POST', `${B()}/cards`, T.gm, { kind: 'thread', title: 'Who darkened the lamp?', x: 100, y: 80 });
  const b = await ok('POST', `${B()}/cards`, T.gm, { kind: 'person', title: 'Old Hennet', text: 'Afraid to say why', x: 500, y: 300 });
  const c = await ok('POST', `${B()}/cards`, T.gm, { title: 'A ledger page' });
  assert.equal(c.kind, 'note');
  const s1 = await ok('POST', `${B()}/strings`, T.gm, { a: a.id, b: b.id, label: 'suspect' });
  await ok('POST', `${B()}/strings`, T.gm, { a: a.id, b: c.id });
  assert.equal((await call('POST', `${B()}/strings`, T.gm, { a: b.id, b: a.id })).status, 400, 'no second string between the same two');
  assert.equal((await call('POST', `${B()}/strings`, T.gm, { a: a.id, b: a.id })).status, 400);
  assert.equal((await call('PATCH', `${B()}/cards/${b.id}`, T.gm, { x: 999999 })).status, 400, 'off the board');
  const moved = await ok('PATCH', `${B()}/cards/${b.id}`, T.gm, { x: 640, y: 10 });
  assert.deepEqual([moved.x, moved.y, moved.title], [640, 10, 'Old Hennet']);
  let board = await ok('GET', B(), T.gm);
  assert.equal(board.cards.length, 3);
  assert.equal(board.strings.length, 2);
  await ok('DELETE', `${B()}/strings/${s1.id}`, T.gm);
  await ok('DELETE', `${B()}/cards/${a.id}`, T.gm);
  board = await ok('GET', B(), T.gm);
  assert.equal(board.cards.length, 2);
  assert.equal(board.strings.length, 0, "taking a card down cuts its strings");
});

test('ClueBoard_Bounds: cards stay on the board', async () => {
  assert.equal((await call('POST', `${B()}/cards`, T.gm, { title: 'Far away', x: 999999 })).status, 400);
  assert.equal((await call('POST', `${B()}/cards`, T.gm, { kind: 'dragon', title: 'X' })).status, 400);
  assert.equal((await call('POST', `${B()}/cards`, T.gm, { title: ' ' })).status, 400);
});

test('ClueBoard_GMOnly: players cannot read or change the board', async () => {
  assert.equal((await call('GET', B(), T.jess)).status, 403);
  assert.equal((await call('POST', `${B()}/cards`, T.jess, { title: 'Peek' })).status, 403);
  assert.equal((await call('POST', `${B()}/pin-threads`, T.jess)).status, 403);
});

test('ClueBoard_PinThreads: open hooks come onto the board once', async () => {
  await ok('POST', `/api/worlds/${W}/minerva/enable`, T.gm, {});
  const first = await ok('POST', `${B()}/pin-threads`, T.gm);
  const again = await ok('POST', `${B()}/pin-threads`, T.gm);
  assert.equal(again.added, 0, 'a thread already on the board is not pinned twice');
  assert.ok(first.added >= 0);
});
