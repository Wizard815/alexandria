// Outside AI apps ask Alexandria for a connection, and a person says yes. Two ways in, one result: a scribe key for one
// world (read, or write for its GM), the same key Connect an AI makes, which the app then uses on /mcp.
//
//   OAuth 2.1 (what Claude's custom connectors, ChatGPT and other MCP apps do): /.well-known/oauth-protected-resource,
//     /.well-known/oauth-authorization-server, POST /oauth/register (dynamic client registration), GET /oauth/authorize
//     (PKCE S256 only) -> the person approves on /connect -> POST /oauth/token. A client_id that is an https URL on an
//     allowed host is read as a client metadata document (Claude's "published identity").
//   Device codes (RFC 8628), for any LLM, agent or script that cannot open a browser: POST /oauth/device gives a short
//     code and a link; the person opens it in Alexandria and approves; the app polls POST /oauth/token.
//
// Nothing is granted without a signed-in person's tap, the key is only made when the app redeems its code, and codes
// are stored as hashes. The key shows on Connect an AI like any other, where it is revoked.
import express, { Router, type Request, type Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import type { Deps } from '../../app.ts';
import type { Feature } from '../types.ts';
import { all, one, run } from '../../core/db.ts';
import { type Auth, authenticate, createKey } from '../../core/auth.ts';
import { HttpError, id, now, parseJson, sha256 } from '../../core/util.ts';
import { baseUrl } from '../../routes/mcpBundle.ts';
import { PLAYERS_OFF, mayConnect } from './policy.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_requests (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, client_id TEXT, client_name TEXT NOT NULL,
  redirect_uri TEXT, state TEXT, code_challenge TEXT, scope TEXT NOT NULL DEFAULT 'read',
  user_code TEXT, device_hash TEXT, code_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending', account_id TEXT, world_id TEXT, access TEXT,
  created_at TEXT NOT NULL, expires_ms INTEGER NOT NULL, polled_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS app_requests_user_code ON app_requests(user_code);
`;

/** The audit log (app.ts has its own; importing it from a feature would loop at start-up). */
const audit = (db: Deps['db'], worldId: string | null, accountId: string | null, action: string, detail = '') =>
  run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());

const DEVICE_TTL = 10 * 60_000;
const CODE_TTL = 10 * 60_000;
const INTERVAL_S = 5;
const MAX_PENDING = 300;
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** Hosts whose https client_id is fetched as a client metadata document. Everyone else registers (DCR). */
const cimdHosts = () => (process.env.ALX_OAUTH_CIMD_HOSTS ?? 'claude.ai,claude.com').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
/** Off with ALX_APP_CONNECT=0: no registration, no requests (keys made by hand still work). */
const enabled = () => process.env.ALX_APP_CONNECT !== '0';

const b64url = (b: Buffer) => b.toString('base64url');
const s256 = (v: string) => b64url(createHash('sha256').update(v).digest());
/** A user code people can type: 8 letters without look-alikes, shown as ABCD-EFGH. */
function userCode(): string {
  const A = 'BCDFGHJKLMNPQRSTVWXZ';
  const b = randomBytes(8);
  const s = Array.from(b, (x) => A[x % A.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
const normCode = (c: unknown) => String(c ?? '').toUpperCase().replace(/[^A-Z]/g, '').replace(/^(.{4})(.{4})$/, '$1-$2');

function okRedirect(u: string): boolean {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.protocol === 'https:') return true;
    if (x.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
    // Native apps' own schemes (cursor://, vscode://...), never script-like ones.
    return /^[a-z][a-z0-9+.-]{2,30}:$/.test(x.protocol) && !['javascript:', 'data:', 'file:', 'blob:', 'vbscript:'].includes(x.protocol);
  } catch { return false; }
}

const oauthError = (res: Response, status: number, error: string, description: string) => res.status(status).json({ error, error_description: description });
/** Form posts (the OAuth way) and JSON both work; values are plain strings. */
const field = (req: Request, k: string): string => { const v = req.body?.[k]; return typeof v === 'string' ? v.trim() : ''; };

interface Client { id: string; name: string; redirect_uris: string[] }

function prune(d: Deps) {
  run(d.db, "DELETE FROM app_requests WHERE expires_ms < ? OR status = 'used'", Date.now() - 60 * 60_000);
}

async function findClient(d: Deps, clientId: string): Promise<Client | null> {
  const row = one<any>(d.db, 'SELECT * FROM oauth_clients WHERE id = ?', clientId);
  if (row && (row.kind !== 'cimd' || Date.parse(row.created_at) > Date.now() - 24 * 3600_000)) return { id: row.id, name: row.name, redirect_uris: JSON.parse(row.redirect_uris) };
  // A client metadata document: client_id is the https address of a JSON file describing the client.
  let u: URL;
  try { u = new URL(clientId); } catch { return null; }
  if (u.protocol !== 'https:' || !cimdHosts().some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) return null;
  try {
    const r = await d.fetch(u.href, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (!r.ok) return null;
    const text = await r.text();
    if (text.length > 64_000) return null;
    const m = JSON.parse(text);
    if (m?.client_id !== clientId || !Array.isArray(m.redirect_uris)) return null;
    const uris = m.redirect_uris.filter((x: unknown) => typeof x === 'string' && okRedirect(x)).slice(0, 10);
    if (!uris.length) return null;
    const name = typeof m.client_name === 'string' && m.client_name.trim() ? m.client_name.trim().slice(0, 60) : u.hostname;
    run(d.db, 'INSERT OR REPLACE INTO oauth_clients (id, name, redirect_uris, kind, created_at) VALUES (?, ?, ?, ?, ?)', clientId, name, JSON.stringify(uris), 'cimd', now());
    return { id: clientId, name, redirect_uris: uris };
  } catch { return null; }
}

function metadata(req: Request) {
  const b = baseUrl(req);
  return {
    issuer: b,
    authorization_endpoint: `${b}/oauth/authorize`,
    token_endpoint: `${b}/oauth/token`,
    registration_endpoint: `${b}/oauth/register`,
    device_authorization_endpoint: `${b}/oauth/device`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', DEVICE_GRANT],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['read', 'write'],
    client_id_metadata_document_supported: true,
    service_documentation: `${b}/connect`,
  };
}

const protectedResource = (req: Request) => ({
  resource: `${baseUrl(req)}/mcp`,
  authorization_servers: [baseUrl(req)],
  scopes_supported: ['read', 'write'],
  bearer_methods_supported: ['header'],
  resource_name: 'Alexandria',
});

/** The key an approved request turns into, with what the app needs to start. */
function redeem(d: Deps, req: Request, r: any) {
  const label = `${String(r.client_name).slice(0, 40)} (connected app)`;
  const k = createKey(d.db, r.account_id, 'scribe', label, r.world_id, r.access === 'write' ? 'write' : 'read');
  run(d.db, "UPDATE app_requests SET status = 'used', code_hash = NULL, device_hash = NULL WHERE id = ?", r.id);
  audit(d.db, r.world_id, r.account_id, 'appconnect.key', `${label}: ${r.access}`);
  const w = one<any>(d.db, 'SELECT name, slug FROM worlds WHERE id = ?', r.world_id);
  return { access_token: k.key, token_type: 'Bearer', scope: r.access, mcp_url: `${baseUrl(req)}/mcp`, world: w ? { id: r.world_id, name: w.name, slug: w.slug } : undefined };
}

const cors = (_req: Request, res: Response, next: () => void) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, MCP-Protocol-Version');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  next();
};

function appRoutes(app: express.Express, d: Deps) {
  const { db } = d;
  const form = express.urlencoded({ extended: false, limit: '32kb' });

  for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    app.options(p, cors, (_q, res) => res.status(204).end());
    app.get(p, cors, (req, res) => res.json(protectedResource(req)));
  }
  for (const p of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration']) {
    app.options(p, cors, (_q, res) => res.status(204).end());
    app.get(p, cors, (req, res) => (enabled() ? res.json(metadata(req)) : res.status(404).json({ error: 'App connections are turned off on this server' })));
  }
  for (const p of ['/oauth/register', '/oauth/token', '/oauth/device']) app.options(p, cors, (_q, res) => res.status(204).end());

  // Dynamic client registration (RFC 7591): public clients only (no secret), redirect addresses checked.
  app.post('/oauth/register', cors, form, (req, res) => {
    if (!enabled()) return oauthError(res, 403, 'access_denied', 'App connections are turned off on this server');
    const b = req.body ?? {};
    const uris: unknown[] = Array.isArray(b.redirect_uris) ? b.redirect_uris : [];
    if (!uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && u.length <= 500 && okRedirect(u))) return oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris must be 1 to 10 https addresses (http only on localhost)');
    const name = typeof b.client_name === 'string' && b.client_name.trim() ? b.client_name.trim().slice(0, 60) : 'An AI app';
    if ((one<any>(db, "SELECT COUNT(*) AS n FROM oauth_clients WHERE created_at > ?", new Date(Date.now() - 3600_000).toISOString())?.n ?? 0) > 200) return oauthError(res, 429, 'temporarily_unavailable', 'Too many apps registered this hour');
    const cid = id('app_');
    run(db, 'INSERT INTO oauth_clients (id, name, redirect_uris, kind, created_at) VALUES (?, ?, ?, ?, ?)', cid, name, JSON.stringify(uris), 'dcr', now());
    res.status(201).json({ client_id: cid, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', DEVICE_GRANT], response_types: ['code'] });
  });

  // The browser comes here from the app. Problems with the client or its redirect address are shown, never redirected.
  app.get('/oauth/authorize', async (req, res) => {
    const q = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string) : '');
    const page = (msg: string) => res.status(400).type('html').send(`<!doctype html><meta charset="utf-8"><title>Alexandria</title><body style="font-family:sans-serif;max-width:32rem;margin:4rem auto"><h1>This app cannot connect</h1><p>${msg.replace(/[<>&"]/g, '')}</p></body>`);
    if (!enabled()) return page('App connections are turned off on this server.');
    const client = await findClient(d, q('client_id'));
    if (!client) return page('Alexandria does not know this app. It has to register first.');
    const redirect = q('redirect_uri') || (client.redirect_uris.length === 1 ? client.redirect_uris[0] : '');
    if (!client.redirect_uris.includes(redirect)) return page('The app asked to come back to an address it did not register.');
    const back = (params: Record<string, string>) => { const u = new URL(redirect); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v); if (q('state')) u.searchParams.set('state', q('state')); u.searchParams.set('iss', baseUrl(req)); return res.redirect(302, u.href); };
    if (q('response_type') !== 'code') return back({ error: 'unsupported_response_type', error_description: 'Only response_type=code' });
    if (q('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q('code_challenge'))) return back({ error: 'invalid_request', error_description: 'PKCE with S256 is required' });
    prune(d);
    if ((one<any>(db, "SELECT COUNT(*) AS n FROM app_requests WHERE status = 'pending' AND expires_ms > ?", Date.now())?.n ?? 0) > MAX_PENDING) return back({ error: 'temporarily_unavailable', error_description: 'Too many waiting requests' });
    const rid = id('req_');
    const scope = /\bwrite\b/.test(q('scope')) ? 'write' : 'read';
    run(db, 'INSERT INTO app_requests (id, kind, client_id, client_name, redirect_uri, state, code_challenge, scope, created_at, expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      rid, 'code', client.id, client.name, redirect, q('state').slice(0, 500), q('code_challenge'), scope, now(), Date.now() + CODE_TTL);
    res.redirect(302, `/connect?request=${encodeURIComponent(rid)}`);
  });

  // Device authorization (RFC 8628): for apps without a browser. client_id is optional; client_name names it.
  app.post('/oauth/device', cors, form, async (req, res) => {
    if (!enabled()) return oauthError(res, 403, 'access_denied', 'App connections are turned off on this server');
    const cid = field(req, 'client_id');
    const client = cid ? await findClient(d, cid) : null;
    if (cid && !client) return oauthError(res, 400, 'invalid_client', 'Unknown client_id (register first, or leave it out and send client_name)');
    const name = client?.name ?? (field(req, 'client_name').slice(0, 60) || 'An AI app');
    prune(d);
    if ((one<any>(db, "SELECT COUNT(*) AS n FROM app_requests WHERE status = 'pending' AND expires_ms > ?", Date.now())?.n ?? 0) > MAX_PENDING) return oauthError(res, 429, 'slow_down', 'Too many waiting requests');
    const device = `alx_dev_${b64url(randomBytes(24))}`;
    let code = userCode();
    while (one(db, "SELECT 1 FROM app_requests WHERE user_code = ? AND status = 'pending'", code)) code = userCode();
    const scope = /\bwrite\b/.test(field(req, 'scope')) ? 'write' : 'read';
    run(db, 'INSERT INTO app_requests (id, kind, client_id, client_name, scope, user_code, device_hash, created_at, expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id('req_'), 'device', client?.id ?? null, name, scope, code, sha256(device), now(), Date.now() + DEVICE_TTL);
    const b = baseUrl(req);
    res.json({ device_code: device, user_code: code, verification_uri: `${b}/connect`, verification_uri_complete: `${b}/connect?code=${code}`, expires_in: DEVICE_TTL / 1000, interval: INTERVAL_S });
  });

  app.post('/oauth/token', cors, form, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const grant = field(req, 'grant_type');
    if (grant === 'authorization_code') {
      const code = field(req, 'code');
      const r = code ? one<any>(db, "SELECT * FROM app_requests WHERE kind = 'code' AND code_hash = ?", sha256(code)) : null;
      if (!r || r.status !== 'approved' || r.expires_ms < Date.now()) return oauthError(res, 400, 'invalid_grant', 'The code is wrong, used or expired');
      if (field(req, 'client_id') && field(req, 'client_id') !== r.client_id) return oauthError(res, 400, 'invalid_grant', 'The code was given to another app');
      if (field(req, 'redirect_uri') && field(req, 'redirect_uri') !== r.redirect_uri) return oauthError(res, 400, 'invalid_grant', 'redirect_uri does not match');
      if (s256(field(req, 'code_verifier')) !== r.code_challenge) {
        run(db, "UPDATE app_requests SET status = 'used', code_hash = NULL WHERE id = ?", r.id);
        return oauthError(res, 400, 'invalid_grant', 'code_verifier does not match');
      }
      return res.json(redeem(d, req, r));
    }
    if (grant === DEVICE_GRANT) {
      const dc = field(req, 'device_code');
      const r = dc ? one<any>(db, "SELECT * FROM app_requests WHERE kind = 'device' AND device_hash = ?", sha256(dc)) : null;
      if (!r) return oauthError(res, 400, 'invalid_grant', 'Unknown device_code');
      if (r.expires_ms < Date.now()) return oauthError(res, 400, 'expired_token', 'The code ran out. Ask for a new one.');
      if (r.status === 'denied') { run(db, "UPDATE app_requests SET status = 'used', device_hash = NULL WHERE id = ?", r.id); return oauthError(res, 400, 'access_denied', 'The person said no'); }
      if (r.status === 'pending') {
        const t = Date.now();
        const fast = t - r.polled_ms < INTERVAL_S * 1000 - 500;
        run(db, 'UPDATE app_requests SET polled_ms = ? WHERE id = ?', t, r.id);
        return fast ? oauthError(res, 400, 'slow_down', `Wait ${INTERVAL_S} seconds between polls`) : oauthError(res, 400, 'authorization_pending', 'Waiting for the person to approve');
      }
      if (r.status !== 'approved') return oauthError(res, 400, 'invalid_grant', 'Already used');
      return res.json(redeem(d, req, r));
    }
    return oauthError(res, 400, 'unsupported_grant_type', 'Use authorization_code or the device_code grant');
  });

  // ---- the approve page's API (a signed-in person, never a key)
  const r = Router();
  r.use(authenticate(db));
  r.use((_req, res, next) => { if ((res.locals.auth as Auth).via !== 'session') throw new HttpError(403, 'Approve apps while signed in, not with a key'); next(); });
  const load = (req: Request): any => {
    const ref = String(req.params.ref ?? '');
    const row = ref.startsWith('req_')
      ? one<any>(db, "SELECT * FROM app_requests WHERE id = ? AND kind = 'code'", ref)
      : one<any>(db, "SELECT * FROM app_requests WHERE user_code = ? AND kind = 'device' AND status = 'pending'", normCode(ref));
    if (!row || row.expires_ms < Date.now()) throw new HttpError(404, 'No app is waiting with that code. It may have run out: ask the app for a new one.');
    if (row.status !== 'pending') throw new HttpError(409, 'This request was already answered');
    return row;
  };
  const view = (row: any) => ({ id: row.id, kind: row.kind, clientName: row.client_name, scope: row.scope, returnsTo: row.redirect_uri ? (() => { try { return new URL(row.redirect_uri).host || new URL(row.redirect_uri).protocol; } catch { return ''; } })() : null, expiresAt: new Date(row.expires_ms).toISOString() });
  r.get('/:ref', (req, res) => res.json({ request: view(load(req)) }));
  r.post('/:ref/decide', (req, res) => {
    const row = load(req);
    const auth = res.locals.auth as Auth;
    const back = (params: Record<string, string>) => { if (!row.redirect_uri) return null; const u = new URL(row.redirect_uri); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v); if (row.state) u.searchParams.set('state', row.state); u.searchParams.set('iss', baseUrl(req)); return u.href; };
    if (req.body?.approve !== true) {
      run(db, "UPDATE app_requests SET status = 'denied', account_id = ? WHERE id = ?", auth.account.id, row.id);
      audit(db, null, auth.account.id, 'appconnect.deny', row.client_name);
      return res.json({ ok: true, redirect: back({ error: 'access_denied', error_description: 'The person said no' }) });
    }
    const worldId = String(req.body?.worldId ?? '');
    const m = one<{ role: string }>(db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', worldId, auth.account.id);
    if (!m) throw new HttpError(400, 'Pick one of your worlds');
    if (!mayConnect(db, worldId, m.role)) throw new HttpError(403, PLAYERS_OFF);
    const access = req.body?.access === 'write' ? 'write' : 'read';
    if (access === 'write' && m.role !== 'gm') throw new HttpError(403, "Only the world's GM can give an app write access");
    const code = row.kind === 'code' ? `alx_cod_${b64url(randomBytes(24))}` : null;
    run(db, "UPDATE app_requests SET status = 'approved', account_id = ?, world_id = ?, access = ?, code_hash = ?, expires_ms = ? WHERE id = ?",
      auth.account.id, worldId, access, code ? sha256(code) : null, row.kind === 'code' ? Date.now() + CODE_TTL : row.expires_ms, row.id);
    audit(db, worldId, auth.account.id, 'appconnect.approve', `${row.client_name}: ${access}`);
    res.json({ ok: true, redirect: code ? back({ code }) : null });
  });
  app.use('/api/connect/requests', r);

  // Apps that registered, for the admin (names only).
  app.get('/api/connect/clients', authenticate(db), (_req, res) => {
    const a = res.locals.auth as Auth;
    if (!a.account.is_admin || a.via === 'scribe_key') throw new HttpError(403, 'Admins only');
    res.json({ clients: all<any>(db, 'SELECT id, name, kind, created_at FROM oauth_clients ORDER BY created_at DESC LIMIT 200') });
  });
}

/**
 * aiPlayers came in after players already got an AI key when they joined. Worlds that existed then keep that
 * (turned on once, the first time this runs); worlds made later start with it off until their GM turns it on.
 */
function migrate(db: Deps['db']) {
  db.exec('CREATE TABLE IF NOT EXISTS appconnect_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  if (one(db, "SELECT 1 FROM appconnect_meta WHERE k = 'aiPlayers-kept'")) return;
  for (const w of all<{ id: string; settings: string }>(db, "SELECT id, settings FROM worlds WHERE id IN (SELECT world_id FROM members WHERE role = 'player')")) {
    const s = parseJson<Record<string, unknown>>(w.settings ?? '{}', {});
    if (s.aiPlayers === undefined) run(db, 'UPDATE worlds SET settings = ? WHERE id = ?', JSON.stringify({ ...s, aiPlayers: true }), w.id);
  }
  run(db, "INSERT INTO appconnect_meta (k, v) VALUES ('aiPlayers-kept', ?)", now());
}

const feature: Feature = {
  id: 'appconnect',
  schema: SCHEMA,
  migrate,
  settings: { aiPlayers: { type: 'boolean', default: false } },
  appRoutes,
};
export default feature;
