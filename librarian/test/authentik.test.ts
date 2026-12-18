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
    assert.equal((await h.call('/api/setup', {}, 'GET')).body.authentik, true, 'the web app is told to ask');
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
    assert.equal((await h.call('/api/auth/authentik', { 'X-Authentik-Gate': '', 'X-Authentik-Username': 'wizard', 'X-Authentik-Groups': 'admin' })).status, 401);
  } finally { h.close(); }
});

test('TestAuthentik_OffMeansTheWebAppNeverAsks', async () => {
  const h = await boot({});
  try { assert.equal((await h.call('/api/setup', {}, 'GET')).body.authentik, undefined); } finally { h.close(); }
});
