// Outside AI apps asking for a connection (features/appconnect): OAuth 2.1 with PKCE and dynamic registration (Claude's
// custom connectors and other MCP apps), client metadata documents, and device codes for apps without a browser. Only
// a signed-in person's yes makes a key, and the key is exactly what they picked: one world, read or (GM) write.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-appconnect-'));
let base = '';
let server: any;
let deps: any;
const T: Record<string, string> = {};
let W = '';
let W2 = '';
const CIMD = 'https://claude.ai/oauth/claude-client-metadata.json';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

async function call(method: string, url: string, token?: string, body?: unknown, form = false) {
  const r = await fetch(base + url, {
    method, redirect: 'manual',
    headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, headers: r.headers };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
const tools = async (key: string) => (await call('POST', '/mcp', key, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools.map((t: any) => t.name) as string[];

before(async () => {
  const { createApp } = await import('../src/app.ts');
  const fakeFetch: typeof fetch = async (input: any, init?: any) => {
    const u = String(input?.url ?? input);
    if (u === CIMD) return new Response(JSON.stringify({ client_id: CIMD, client_name: 'Claude', redirect_uris: [CALLBACK] }), { headers: { 'Content-Type': 'application/json' } });
    if (u.startsWith('https://')) throw new Error(`no outside calls in tests: ${u}`);
    return fetch(input, init);
  };
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fakeFetch, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Ravenmoor', gmAccountId: gm })).id;
  W2 = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Elsewhere', gmAccountId: (await ok('POST', '/api/admin/accounts', T.admin, { username: 'other', password: 'other password 1' })).account.id })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).token;
  T.key = (await ok('POST', '/api/keys', T.gm, { scope: 'scribe', worldId: W, label: 'k', access: 'write' })).key;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestAppConnect_DiscoveryAndTheMcpChallenge', async () => {
  const pr = await ok('GET', '/.well-known/oauth-protected-resource/mcp');
  assert.equal(pr.resource, `${base}/mcp`);
  assert.deepEqual(pr.authorization_servers, [base]);
  const as = await ok('GET', '/.well-known/oauth-authorization-server');
  assert.equal(as.token_endpoint, `${base}/oauth/token`);
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.ok(as.grant_types_supported.includes('urn:ietf:params:oauth:grant-type:device_code'));
  const r = await call('POST', '/mcp', undefined, { jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'), `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`);
});

test('TestAppConnect_RegistrationChecksRedirects', async () => {
  for (const uris of [[], ['http://evil.example/cb'], ['javascript:alert(1)'], ['https://x.example/cb#frag']]) {
    const r = await call('POST', '/oauth/register', undefined, { client_name: 'Bad', redirect_uris: uris });
    assert.equal(r.status, 400, JSON.stringify(uris));
    assert.equal(r.body.error, 'invalid_redirect_uri');
  }
  const r = await ok('POST', '/oauth/register', undefined, { client_name: 'Inspector', redirect_uris: ['http://localhost:6274/oauth/callback'] });
  assert.match(r.client_id, /^app_/);
  assert.equal(r.token_endpoint_auth_method, 'none');
});

async function authorize(clientId: string, redirect: string, challenge: string, scope = 'write') {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st8', scope, resource: `${base}/mcp` });
  return call('GET', `/oauth/authorize?${q}`);
}

test('TestAppConnect_OAuthCodeFlowGivesTheKeyThePersonPicked', async () => {
  const { client_id } = await ok('POST', '/oauth/register', undefined, { client_name: 'Claude', redirect_uris: [CALLBACK] });
  const p = pkce();
  const a = await authorize(client_id, CALLBACK, p.challenge);
  assert.equal(a.status, 302);
  const rid = new URL(a.headers.get('location')!, base).searchParams.get('request')!;
  assert.match(rid, /^req_/);

  // Only a signed-in person, never a key; the GM sees who asks.
  assert.equal((await call('GET', `/api/connect/requests/${rid}`, T.key)).status, 403);
  const v = (await ok('GET', `/api/connect/requests/${rid}`, T.gm)).request;
  assert.deepEqual([v.clientName, v.scope, v.returnsTo], ['Claude', 'write', 'claude.ai']);
  assert.equal((await call('POST', `/api/connect/requests/${rid}/decide`, T.gm, { approve: true, worldId: W2, access: 'read' })).status, 400, 'not their world');
  const dec = await ok('POST', `/api/connect/requests/${rid}/decide`, T.gm, { approve: true, worldId: W, access: 'write' });
  const back = new URL(dec.redirect);
  assert.equal(back.origin + back.pathname, CALLBACK);
  assert.equal(back.searchParams.get('state'), 'st8');
  assert.equal(back.searchParams.get('iss'), base);
  const code = back.searchParams.get('code')!;

  const bad = await call('POST', '/oauth/token', undefined, { grant_type: 'authorization_code', code, client_id, redirect_uri: CALLBACK, code_verifier: pkce().verifier }, true);
  assert.equal(bad.body.error, 'invalid_grant', 'wrong verifier');
  const burnt = await call('POST', '/oauth/token', undefined, { grant_type: 'authorization_code', code, client_id, redirect_uri: CALLBACK, code_verifier: p.verifier }, true);
  assert.equal(burnt.body.error, 'invalid_grant', 'a wrong verifier burns the code');

  // Again, properly this time.
  const p2 = pkce();
  const rid2 = new URL((await authorize(client_id, CALLBACK, p2.challenge)).headers.get('location')!, base).searchParams.get('request')!;
  const code2 = new URL((await ok('POST', `/api/connect/requests/${rid2}/decide`, T.gm, { approve: true, worldId: W, access: 'write' })).redirect).searchParams.get('code')!;
  const tok = await call('POST', '/oauth/token', undefined, { grant_type: 'authorization_code', code: code2, client_id, redirect_uri: CALLBACK, code_verifier: p2.verifier }, true);
  assert.equal(tok.status, 200, JSON.stringify(tok.body));
  assert.equal(tok.body.token_type, 'Bearer');
  assert.equal(tok.body.mcp_url, `${base}/mcp`);
  assert.equal(tok.body.world.name, 'Ravenmoor');
  assert.ok((await tools(tok.body.access_token)).includes('save_page'), 'a GM write key');
  const again = await call('POST', '/oauth/token', undefined, { grant_type: 'authorization_code', code: code2, client_id, redirect_uri: CALLBACK, code_verifier: p2.verifier }, true);
  assert.equal(again.body.error, 'invalid_grant', 'a code works once');
  // It shows on Connect an AI, where it is revoked.
  const keys = await ok('GET', '/api/keys', T.gm);
  assert.ok(keys.some((k: any) => k.label === 'Claude (connected app)' && k.access === 'write'));
});

test('TestAppConnect_PlayersGetReadOnlyAndNoIsNo', async () => {
  const { client_id } = await ok('POST', '/oauth/register', undefined, { client_name: 'Jess AI', redirect_uris: [CALLBACK] });
  const p = pkce();
  const rid = new URL((await authorize(client_id, CALLBACK, p.challenge)).headers.get('location')!, base).searchParams.get('request')!;
  assert.equal((await call('POST', `/api/connect/requests/${rid}/decide`, T.jess, { approve: true, worldId: W, access: 'write' })).status, 403);
  const off = await call('POST', `/api/connect/requests/${rid}/decide`, T.jess, { approve: true, worldId: W, access: 'read' });
  assert.equal(off.status, 403, 'players cannot approve an app until the GM turns player AI apps on');
  assert.match(JSON.stringify(off.body), /Players can connect AI apps/);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { aiPlayers: true });
  const code = new URL((await ok('POST', `/api/connect/requests/${rid}/decide`, T.jess, { approve: true, worldId: W, access: 'read' })).redirect).searchParams.get('code')!;
  const tok = (await ok('POST', '/oauth/token', undefined, { grant_type: 'authorization_code', code, client_id, redirect_uri: CALLBACK, code_verifier: p.verifier })).access_token;
  const list = await tools(tok);
  assert.ok(list.includes('world_info') && !list.includes('save_page'), 'read only');

  const p2 = pkce();
  const rid2 = new URL((await authorize(client_id, CALLBACK, p2.challenge)).headers.get('location')!, base).searchParams.get('request')!;
  const no = new URL((await ok('POST', `/api/connect/requests/${rid2}/decide`, T.jess, { approve: false })).redirect);
  assert.equal(no.searchParams.get('error'), 'access_denied');
  assert.equal((await call('POST', `/api/connect/requests/${rid2}/decide`, T.jess, { approve: true, worldId: W })).status, 409, 'answered once');
});

test('TestAppConnect_AuthorizeNeverRedirectsToAnUnregisteredAddress', async () => {
  const { client_id } = await ok('POST', '/oauth/register', undefined, { client_name: 'X', redirect_uris: [CALLBACK] });
  const r = await authorize(client_id, 'https://evil.example/cb', pkce().challenge);
  assert.equal(r.status, 400);
  assert.match(r.body, /did not register/);
  assert.equal((await authorize('app_nope', CALLBACK, pkce().challenge)).status, 400);
  const noPkce = await call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: CALLBACK, state: 's' })}`);
  assert.equal(noPkce.status, 302);
  assert.equal(new URL(noPkce.headers.get('location')!).searchParams.get('error'), 'invalid_request');
});

test('TestAppConnect_ClientMetadataDocumentNeedsNoRegistration', async () => {
  const p = pkce();
  const a = await authorize(CIMD, CALLBACK, p.challenge, 'read');
  assert.equal(a.status, 302, String(a.body).slice(0, 200));
  const rid = new URL(a.headers.get('location')!, base).searchParams.get('request')!;
  assert.equal((await ok('GET', `/api/connect/requests/${rid}`, T.gm)).request.clientName, 'Claude');
  // Another host is not fetched.
  assert.equal((await authorize('https://evil.example/meta.json', CALLBACK, p.challenge)).status, 400);
});

test('TestAppConnect_DeviceCodesForAppsWithoutABrowser', async () => {
  const dev = await ok('POST', '/oauth/device', undefined, { client_name: 'Hermes agent', scope: 'read' });
  assert.match(dev.user_code, /^[A-Z]{4}-[A-Z]{4}$/);
  assert.equal(dev.verification_uri_complete, `${base}/connect?code=${dev.user_code}`);
  const poll = () => call('POST', '/oauth/token', undefined, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: dev.device_code }, true);
  assert.equal((await poll()).body.error, 'authorization_pending');
  assert.equal((await poll()).body.error, 'slow_down', 'polled too fast');
  // The person types the code, any case or spacing.
  const typed = dev.user_code.toLowerCase().replace('-', ' ');
  assert.equal((await ok('GET', `/api/connect/requests/${encodeURIComponent(typed)}`, T.jess)).request.clientName, 'Hermes agent');
  const dec = await ok('POST', `/api/connect/requests/${encodeURIComponent(typed)}/decide`, T.jess, { approve: true, worldId: W, access: 'read' });
  assert.equal(dec.redirect, null);
  const tok = await poll();
  assert.equal(tok.status, 200, JSON.stringify(tok.body));
  assert.ok((await tools(tok.body.access_token)).includes('world_info'));
  assert.equal((await poll()).body.error, 'invalid_grant', 'once only');

  const dev2 = await ok('POST', '/oauth/device', undefined, { client_name: 'Nope' });
  await ok('POST', `/api/connect/requests/${dev2.user_code}/decide`, T.gm, { approve: false });
  const r = await call('POST', '/oauth/token', undefined, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: dev2.device_code });
  assert.equal(r.body.error, 'access_denied');
  assert.equal((await call('GET', '/api/connect/requests/ZZZZ-ZZZZ', T.gm)).status, 404);
});

test('TestAppConnect_ExpiredRequestsDoNotKeepNewAppsOut', async () => {
  let r = await call('POST', '/oauth/device', undefined, { client_name: 'Noise' });
  for (let i = 0; i < 310 && r.status === 200; i++) r = await call('POST', '/oauth/device', undefined, { client_name: 'Noise' });
  assert.equal(r.status, 429, 'too many at once is refused');
  // Ten minutes on, nobody can answer those any more.
  deps.db.prepare('UPDATE app_requests SET expires_ms = ?').run(Date.now() - 1);
  assert.equal((await call('POST', '/oauth/device', undefined, { client_name: 'A real app' })).status, 200);
});

test('TestAppConnect_AScribeKeyOfAnAdminDoesNotListApps', async () => {
  await ok('POST', '/oauth/register', undefined, { client_name: 'Listed app', redirect_uris: [CALLBACK] });
  assert.ok((await ok('GET', '/api/connect/clients', T.admin)).clients.length > 0);
  const { createKey } = await import('../src/core/auth.ts');
  const admin = (await ok('GET', '/api/me', T.admin)).account.id;
  assert.equal((await call('GET', '/api/connect/clients', createKey(deps.db, admin, 'scribe', 'k', W, 'read').key)).status, 403);
});
