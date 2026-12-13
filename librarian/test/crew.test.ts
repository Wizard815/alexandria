// The crew: pets, companions, mounts and NPCs travelling with the party. The GM adds, changes and removes them;
// players only read; owners must be players in the world (or the party).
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
const ID: Record<string, string> = {};
let W = '';
const C = () => `/api/worlds/${W}/crew`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-crew-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Crewholm', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' });
  T.jess = j.token;
  ID.jess = j.account.id;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('Crew_GMAddsChangesRemoves: pet, mount and companion with owners, HP and AC', async () => {
  const pet = await ok('POST', C(), T.gm, { kind: 'pet', name: 'Biscuit', owner: ID.jess, maxHp: 4, ac: 12, note: 'A very good dog' });
  assert.equal(pet.owner, ID.jess);
  assert.equal(pet.hp, 4);
  const mount = await ok('POST', C(), T.gm, { kind: 'mount', name: 'Old Clover' });
  assert.equal(mount.owner, 'party');
  assert.equal(mount.maxHp, null);
  const hurt = await ok('PATCH', `${C()}/${pet.id}`, T.gm, { hp: 1 });
  assert.equal(hurt.hp, 1);
  assert.equal(hurt.name, 'Biscuit');
  const list = await ok('GET', C(), T.gm);
  assert.deepEqual(list.crew.map((c: any) => c.name), ['Biscuit', 'Old Clover']);
  await ok('DELETE', `${C()}/${mount.id}`, T.gm);
  assert.equal((await call('DELETE', `${C()}/${mount.id}`, T.gm)).status, 404);
});

test('Crew_PlayersOnlyRead: a player sees the crew and cannot change it', async () => {
  const list = await ok('GET', C(), T.jess);
  assert.ok(list.crew.some((c: any) => c.name === 'Biscuit'));
  assert.deepEqual(list.kinds, ['pet', 'companion', 'mount', 'npc']);
  assert.equal((await call('POST', C(), T.jess, { kind: 'pet', name: 'Sneaky' })).status, 403);
  const id = list.crew[0].id;
  assert.equal((await call('PATCH', `${C()}/${id}`, T.jess, { hp: 99 })).status, 403);
  assert.equal((await call('DELETE', `${C()}/${id}`, T.jess)).status, 403);
  assert.equal((await call('GET', C())).status, 401);
});

test('Crew_Validation: kind, name and owner are checked', async () => {
  assert.equal((await call('POST', C(), T.gm, { kind: 'dragon', name: 'X' })).status, 400);
  assert.equal((await call('POST', C(), T.gm, { kind: 'pet', name: '  ' })).status, 400);
  assert.equal((await call('POST', C(), T.gm, { kind: 'pet', name: 'X', owner: ID.gm })).status, 400);
  assert.equal((await call('POST', C(), T.gm, { kind: 'pet', name: 'X', maxHp: -3 })).status, 400);
});
