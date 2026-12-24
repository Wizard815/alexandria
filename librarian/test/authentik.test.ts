// Sign in with Authentik through the gated reverse proxy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

const GATE = 'gate-secret-0123456789abcdef';

async function boot(env: Record<string, string>) {
  const { app } = createApp({ noScheduler: true, env });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (url: string, headers: Record<string, string> = {}, method = 'POST', body?: unknown, token?: string) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  await call('/api/setup', {}, 'POST', { username: 'wizard', password: 'correct horse battery' });
  return { call, close: () => server.close() };
}

test('TestAuthentik_GateSecretMapsToAnExistingAccount', async () => {
  const h = await boot({ ALX_AUTHENTIK_GATE_SECRET: GATE, ALX_AUTHENTIK_USERS: 'blake=wizard' });
  try {
    assert.equal((await h.call('/api/auth/authentik', { 'X-Authentik-Username': 'blake', 'X-Authentik-Groups': 'admin' })).status, 401, 'no secret');
    assert.equal((await h.call('/api/auth/authentik', { 'X-Authentik-Gate': 'nope', 'X-Authentik-Username': 'blake', 'X-Authentik-Groups': 'admin' })).status, 401, 'wrong secret');
    assert.equal((await h.call('/api/auth/authentik', { 'X-Authentik-Gate': GATE, 'X-Authentik-Username': 'stranger', 'X-Authentik-Groups': 'admin' })).status, 401, 'no account');
    assert.equal((await h.call('/api/auth/authentik', { 'X-Authentik-Gate': GATE, 'X-Authentik-Username': 'blake', 'X-Authentik-Groups': 'parent' })).status, 403, 'an admin account needs the admin group');
    const r = await h.call('/api/auth/authentik', { 'X-Authentik-Gate': GATE, 'X-Authentik-Username': 'blake', 'X-Authentik-Groups': 'authentik Admins|admin' });
    assert.equal(r.status, 200);
    assert.ok(String(r.body.token).startsWith('alx_ses_'));
    assert.equal(r.body.account.username, 'wizard');
    assert.equal((await h.call('/api/me', {}, 'GET', undefined, r.body.token)).status, 200, 'the session works');
  } finally { h.close(); }
});

test('TestAuthentik_OffWithoutSecret', async () => {
  const h = await boot({});
  try {
    assert.equal((await h.call('/api/auth/authentik', { 'X-Authentik-Gate': '', 'X-Authentik-Username': 'wizard', 'X-Authentik-Groups': 'admin' })).status, 204, 'off: no session, and no error for the web app');
  } finally { h.close(); }
});

test('TestAuthentik_CreateMakesAPlayerAccount', async () => {
  const h = await boot({ ALX_AUTHENTIK_GATE_SECRET: GATE, ALX_AUTHENTIK_CREATE: 'on' });
  try {
    const hdr = (user: string, groups: string, extra: Record<string, string> = {}) => ({ 'X-Authentik-Gate': GATE, 'X-Authentik-Username': user, 'X-Authentik-Groups': groups, ...extra });
    assert.equal((await h.call('/api/auth/authentik', hdr('stranger', 'constructor'))).status, 401, 'no house group, no account');
    assert.equal((await h.call('/api/auth/authentik', hdr('bad name!', 'friends'))).status, 401, 'a bad name makes nothing');
    const r = await h.call('/api/auth/authentik', hdr('sam', 'friends', { 'X-Authentik-Name': 'Sam the Bard' }));
    assert.equal(r.status, 200);
    assert.equal(r.body.account.username, 'sam');
    assert.equal(r.body.account.display_name, 'Sam the Bard');
    assert.equal(r.body.account.is_admin, 0, 'never an admin, even from the admin group');
    const again = await h.call('/api/auth/authentik', hdr('sam', 'friends'));
    assert.equal(again.body.account.id, r.body.account.id, 'the second sign-in finds the same account');
    const boss = await h.call('/api/auth/authentik', hdr('boss', 'admin'));
    assert.equal(boss.body.account.is_admin, 0, 'the admin group makes a player, not an admin');
    assert.equal((await h.call('/api/auth/login', {}, 'POST', { username: 'sam', password: 'anything at all' })).status, 401, 'no password opens a made account');
  } finally { h.close(); }
});

test('TestAuthentik_CreateOffByDefault', async () => {
  const h = await boot({ ALX_AUTHENTIK_GATE_SECRET: GATE });
  try {
    assert.equal((await h.call('/api/auth/authentik', { 'X-Authentik-Gate': GATE, 'X-Authentik-Username': 'sam', 'X-Authentik-Groups': 'friends' })).status, 401);
  } finally { h.close(); }
});

test('TestAuthentik_SetupSaysWhetherTheGateIsOn', async () => {
  const on = await boot({ ALX_AUTHENTIK_GATE_SECRET: GATE });
  try { assert.equal((await on.call('/api/setup', {}, 'GET')).body.authentik, true); } finally { on.close(); }
  const off = await boot({});
  try { assert.equal((await off.call('/api/setup', {}, 'GET')).body.authentik, false); } finally { off.close(); }
});
