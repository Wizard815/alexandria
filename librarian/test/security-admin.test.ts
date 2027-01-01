// Ways around the separate admin sign-in (features/adminauth) that a table session had.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { createSession } from '../src/core/auth.ts';
import { one } from '../src/core/db.ts';
import { boot } from './audit-kit.ts';

test('TestSecurityAdmin_TableSessionCannotMakeAnAdminKeyWhereItCannotBeAdmin', async () => {
  const k = await boot();
  try {
    // boot() allows the table sign-in to be admin; this server now has several people, so turn that off.
    k.deps.env.ALX_ADMIN_TABLE_LOGIN = '0';
    assert.equal((await k.call('GET', '/api/admin/accounts', k.T.admin)).status, 403);
    assert.equal((await k.call('POST', '/api/keys', k.T.admin, { scope: 'admin', label: 'x' })).status, 403);
    const s = (await k.ok('POST', '/api/admin-auth/login', null, { username: 'wizard', password: 'correct horse battery' })).token;
    assert.ok((await k.ok('POST', '/api/admin/keys', s, { label: 'x' })).key, 'the admin sign-in makes them');
  } finally { k.close(); }
});

test('TestSecurityAdmin_AddressLimitHoldsInAnyCase', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-admin-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_ADMIN_ALLOW: '203.0.113.0/24' } });
  const server = made.app.listen(0);
  try {
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { 'Content-Type': 'application/json' };
    const { token } = await (await fetch(`${base}/api/setup`, { method: 'POST', headers, body: JSON.stringify({ username: 'wizard', password: 'correct horse battery' }) })).json() as any;
    assert.ok(token);
    for (const p of ['/api/admin/accounts', '/API/Admin/accounts']) {
      const r = await fetch(base + p, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(r.status, 403, p);
      assert.match(await r.text(), /not allowed from this address/, p);
    }
  } finally { server.close(); made.deps.db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('TestSecurityAdmin_PasswordChangeEndsAdminSessionsAndGuessesAreSlowed', async () => {
  const k = await boot();
  try {
    const P = 'correct horse battery';
    const s = (await k.ok('POST', '/api/admin-auth/login', null, { username: 'wizard', password: P })).token;
    await k.ok('POST', '/api/me/password', k.T.admin, { current: P, password: 'another long password' });
    assert.equal((await k.call('GET', '/api/admin/accounts', s)).status, 401);
    const id = one<any>(k.deps.db, "SELECT id FROM accounts WHERE username = 'jess'").id;
    const t = createSession(k.deps.db, id);
    let st = 0;
    for (let i = 0; i < 6; i++) st = (await k.call('POST', '/api/me/password', t, { current: `guess ${i}`, password: 'another long password' })).status;
    assert.equal(st, 429);
  } finally { k.close(); }
});
