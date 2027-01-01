import { Router, type Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { Deps } from '../app.ts';
import { audit } from '../app.ts';
import { one, all, run, tx } from '../core/db.ts';
import {
  type Auth, authenticate, checkAdminGate, resolveToken, checkPassword, createAccount, createKey, createSession, hashPassword,
  validatePassword, validateUsername, Throttle,
} from '../core/auth.ts';
import { HttpError, now, oneOf, sha256, str } from '../core/util.ts';
import { mayConnect } from '../features/appconnect/policy.ts';

/** Ready-to-paste MCP settings for a scribe key (Claude, Claude Code, Cursor...). */
export function mcpConnection(req: Request, key: string, access: 'read' | 'write') {
  // ALX_PUBLIC_URL (e.g. https://alexandria.example.com) wins over what the request says.
  const pub = process.env.ALX_PUBLIC_URL?.replace(/\/$/, '');
  const url = `${pub || `${req.protocol}://${req.get('host')}`}/mcp`;
  return {
    url,
    key,
    access,
    // Claude Desktop: the Alexandria extension (routes/mcpBundle.ts); it asks for the address and this key on install.
    desktopBundle: `${url}/claude-desktop.mcpb`,
    config: { mcpServers: { alexandria: { type: 'http', url, headers: { Authorization: `Bearer ${key}` } } } },
    claudeCode: `claude mcp add --transport http alexandria ${url} --header "Authorization: Bearer ${key}"`,
  };
}

/** The house tiers (shared with Cloudflare Access) and FAITH's old role groups. */
const HOUSE_TIERS = new Set(['admin', 'household', 'family', 'friends', 'guests', 'parent', 'kid-pro', 'kid-lite']);

function sameSecret(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export default function authRoutes(d: Deps) {
  // 20 failed sign-ins from one address, whatever the usernames, locks that address for a minute.
  const ipThrottle = new Throttle(20, 60_000);
  const r = Router();
  const { db } = d;

  // First run: the first account becomes the admin. Closed once any account exists.
  // authentik says whether the Authentik header sign-in is on, so the page only
  // tries it then (no 401 in every console when it is off).
  r.get('/setup', (_req, res) => {
    res.json({ needsSetup: !one(db, 'SELECT 1 FROM accounts LIMIT 1'), authentik: !!d.env.ALX_AUTHENTIK_GATE_SECRET });
  });
  r.post('/setup', (req, res) => {
    const username = validateUsername(req.body?.username);
    const password = validatePassword(req.body?.password);
    const acc = tx(db, () => {
      if (one(db, 'SELECT 1 FROM accounts LIMIT 1')) throw new HttpError(409, 'Setup is already done');
      return createAccount(db, username, password, true);
    });
    audit(db, null, acc.id, 'setup', username);
    res.status(201).json({ account: acc, token: createSession(db, acc.id) });
  });

  r.post('/auth/login', (req, res) => {
    const username = str(req.body?.username, 'username', { max: 40 });
    const password = str(req.body?.password, 'password', { max: 200 });
    const key = `${username.toLowerCase()}|${req.ip}`;
    // One address trying many usernames is slowed down too, not just many tries at one name.
    const ipKey = `ip|${req.ip}`;
    d.throttle.check(key);
    ipThrottle.check(ipKey);
    const acc = one<any>(db, 'SELECT id, username, display_name, is_admin, pass_hash FROM accounts WHERE username = ?', username);
    if (!checkPassword(password, acc?.pass_hash ?? null) || !acc) {
      d.throttle.fail(key);
      ipThrottle.fail(ipKey);
      throw new HttpError(401, 'Wrong username or password');
    }
    d.throttle.ok(key);
    const { pass_hash: _, ...account } = acc;
    res.json({ account, token: createSession(db, acc.id) });
  });

  // Sign in with Authentik through the gated reverse proxy. The proxy sends
  // X-authentik-* headers and a shared secret (X-Authentik-Gate); without the
  // right secret (ALX_AUTHENTIK_GATE_SECRET, unset = off) the headers mean
  // nothing. The Authentik user maps to an existing account (ALX_AUTHENTIK_USERS
  // "blake=wizard", else the same username); nobody is created unless
  // ALX_AUTHENTIK_CREATE=on (below). An admin account
  // also needs the Authentik admin group. Returns a normal table session.
  r.post('/auth/authentik', (req, res) => {
    const secret = d.env.ALX_AUTHENTIK_GATE_SECRET ?? '';
    // Off (no secret set): nothing to sign in with. 204, not 401, so the web app's check on every page load is not an
    // error in the browser console.
    if (!secret) { res.status(204).end(); return; }
    const gate = String(req.headers['x-authentik-gate'] ?? '');
    if (!gate || !sameSecret(gate, secret)) throw new HttpError(401, 'Not signed in through Authentik');
    const user = String(req.headers['x-authentik-username'] ?? '').trim().toLowerCase();
    const map = new Map((d.env.ALX_AUTHENTIK_USERS ?? '').split(',').map((p) => p.split('=').map((x) => x.trim().toLowerCase())).filter((p) => p.length === 2 && p[0] && p[1]) as [string, string][]);
    const name = map.get(user) ?? user;
    let acc = name ? one<any>(db, 'SELECT id, username, display_name, is_admin FROM accounts WHERE lower(username) = ?', name) : undefined;
    const groups = String(req.headers['x-authentik-groups'] ?? '').split('|').map((g) => g.trim());
    // ALX_AUTHENTIK_CREATE=on: a person in one of the house tiers with no account
    // gets a player account (never an admin, no password) on first sign-in.
    // Who may come in is decided by the Authentik app's group bindings.
    if (!acc && d.env.ALX_AUTHENTIK_CREATE === 'on' && name && /^[a-z0-9_.-]{2,40}$/.test(name)
      && groups.some((g) => HOUSE_TIERS.has(g.toLowerCase()))) {
      const display = String(req.headers['x-authentik-name'] ?? '').trim().slice(0, 80) || name;
      acc = createAccount(db, name, null, false, display);
      audit(db, null, acc.id, 'account.authentik', user);
    }
    if (!acc) throw new HttpError(401, 'No Alexandria account for this Authentik user');
    if (acc.is_admin && !groups.includes('admin')) throw new HttpError(403, 'An admin account needs the Authentik admin group');
    audit(db, null, acc.id, 'login.authentik', user);
    res.json({ account: acc, token: createSession(db, acc.id) });
  });

  // Reset a password with a one-time code from an admin.
  r.post('/auth/reset', (req, res) => {
    const username = validateUsername(req.body?.username);
    const code = str(req.body?.code, 'code', { max: 100 });
    const password = validatePassword(req.body?.password);
    const key = `reset|${username.toLowerCase()}`;
    d.throttle.check(key);
    const row = one<any>(db, `SELECT rc.code_hash, a.id FROM reset_codes rc JOIN accounts a ON a.id = rc.account_id
      WHERE a.username = ? AND rc.code_hash = ? AND rc.used = 0 AND rc.expires_at > ?`, username, sha256(code), now());
    if (!row) {
      d.throttle.fail(key);
      throw new HttpError(400, 'That code is wrong or has expired');
    }
    tx(db, () => {
      run(db, 'UPDATE reset_codes SET used = 1 WHERE code_hash = ?', row.code_hash);
      run(db, 'UPDATE accounts SET pass_hash = ? WHERE id = ?', hashPassword(password), row.id);
      run(db, 'DELETE FROM sessions WHERE account_id = ?', row.id);
      run(db, 'DELETE FROM adminauth_sessions WHERE account_id = ?', row.id);
    });
    audit(db, null, row.id, 'password.reset');
    res.json({ token: createSession(db, row.id) });
  });

  // Join a world with an invite code from its GM.
  // Join a world with an invite code from its GM. New players make an
  // account here; someone already signed in (Bearer session) just joins.
  // Every join also makes the player's read-only AI key for that world, so
  // their MCP integration works with no setup.
  r.post('/join', (req, res) => {
    const code = str(req.body?.code, 'code', { max: 100 });
    d.throttle.check(`join|${req.ip}`);
    const inv = one<any>(db, 'SELECT * FROM invites WHERE code_hash = ? AND used_by IS NULL AND expires_at > ?', sha256(code), now());
    if (!inv) {
      d.throttle.fail(`join|${req.ip}`);
      throw new HttpError(400, 'That invite code is wrong or has expired');
    }
    const h = req.headers.authorization;
    const signedIn = h?.startsWith('Bearer alx_ses_') ? resolveToken(db, h.slice(7).trim()) : null;
    const character = str(req.body?.characterName, 'characterName', { max: 80, optional: true }) || null;
    let token: string;
    const acc = tx(db, () => {
      let a;
      if (signedIn) {
        a = signedIn.account;
        if (one(db, 'SELECT 1 FROM members WHERE world_id = ? AND account_id = ?', inv.world_id, a.id)) throw new HttpError(409, 'You are already in this world');
      } else {
        a = createAccount(db, validateUsername(req.body?.username), validatePassword(req.body?.password), false, str(req.body?.displayName, 'displayName', { max: 60, optional: true }) || undefined);
      }
      run(db, 'INSERT INTO members (world_id, account_id, role, character_name) VALUES (?, ?, ?, ?)', inv.world_id, a.id, inv.role, character);
      run(db, 'UPDATE invites SET used_by = ? WHERE code_hash = ?', a.id, inv.code_hash);
      return a;
    });
    token = signedIn ? h!.slice(7).trim() : createSession(db, acc.id);
    // A player gets a read-only AI key at once only where the GM lets players connect AI apps.
    const k = mayConnect(db, inv.world_id, inv.role) ? createKey(db, acc.id, 'scribe', 'AI connection (read-only, made at join)', inv.world_id, 'read') : null;
    audit(db, inv.world_id, acc.id, 'join', `${inv.role}${signedIn ? ' existing account' : ''}`);
    const world = one<any>(db, 'SELECT slug FROM worlds WHERE id = ?', inv.world_id);
    res.status(201).json({ account: acc, token, worldId: inv.world_id, worldSlug: world?.slug, mcp: k ? mcpConnection(req, k.key, 'read') : null });
  });

  const A = authenticate(db);

  r.post('/auth/logout', A, (req, res) => {
    const tok = req.headers.authorization?.slice(7) ?? '';
    run(db, 'DELETE FROM sessions WHERE token_hash = ?', sha256(tok));
    res.json({ ok: true });
  });

  r.get('/me', A, (_req, res) => {
    const a = (res.locals.auth as Auth).account;
    const worlds = all(db, `SELECT w.id, w.slug, w.name, m.role, m.character_name FROM members m JOIN worlds w ON w.id = m.world_id WHERE m.account_id = ? ORDER BY w.name`, a.id);
    const theme = one<{ theme: string | null }>(db, 'SELECT theme FROM accounts WHERE id = ?', a.id)?.theme;
    res.json({ account: { ...a, is_admin: !!a.is_admin }, theme: theme ? JSON.parse(theme) : null, worlds });
  });

  // Per-account look: race theme, light/dark, effects on or off.
  r.put('/me/theme', A, (req, res) => {
    const a = (res.locals.auth as Auth).account;
    const theme = {
      race: str(req.body?.race, 'race', { max: 30, optional: true }) || 'human',
      mode: oneOf(req.body?.mode, 'mode', ['dark', 'light'] as const, 'dark'),
      effects: req.body?.effects !== false,
    };
    run(db, 'UPDATE accounts SET theme = ? WHERE id = ?', JSON.stringify(theme), a.id);
    res.json(theme);
  });

  r.post('/me/password', A, (req, res) => {
    const a = (res.locals.auth as Auth).account;
    if ((res.locals.auth as Auth).via !== 'session') throw new HttpError(403, 'Change your password from a signed-in session, not with a key');
    // A borrowed session can't guess the password either.
    const tries = `password|${a.id}`;
    d.throttle.check(tries);
    const row = one<any>(db, 'SELECT pass_hash FROM accounts WHERE id = ?', a.id);
    if (!checkPassword(str(req.body?.current, 'current', { max: 200 }), row?.pass_hash)) { d.throttle.fail(tries); throw new HttpError(400, 'Current password is wrong'); }
    d.throttle.ok(tries);
    const next = hashPassword(validatePassword(req.body?.password));
    const auth = res.locals.auth as Auth;
    // Every other session is signed out: someone holding an old session must not outlive the change. This one stays.
    const keep = auth.via === 'session' ? sha256(req.headers.authorization?.slice(7).trim() ?? '') : '';
    tx(db, () => {
      run(db, 'UPDATE accounts SET pass_hash = ? WHERE id = ?', next, a.id);
      run(db, 'DELETE FROM sessions WHERE account_id = ? AND token_hash <> ?', a.id, keep);
      run(db, 'DELETE FROM adminauth_sessions WHERE account_id = ?', a.id);
    });
    audit(db, null, a.id, 'password.change');
    res.json({ ok: true });
  });

  // MCP / app keys. Shown once; only the hash is kept.
  r.get('/keys', A, (_req, res) => {
    const a = (res.locals.auth as Auth).account;
    res.json(all(db, 'SELECT id, scope, access, world_id, label, prefix, created_at, last_used_at, revoked FROM api_keys WHERE account_id = ? ORDER BY created_at DESC', a.id));
  });
  r.post('/keys', A, (req, res) => {
    const auth = res.locals.auth as Auth;
    if (auth.via !== 'session') throw new HttpError(403, 'Make keys from a signed-in session, not with another key');
    const scope = oneOf(req.body?.scope, 'scope', ['admin', 'scribe'] as const);
    const label = str(req.body?.label, 'label', { max: 60 });
    // read: players' apps and MCP clients. write: the GM's own tools.
    const access = oneOf(req.body?.access, 'access', ['read', 'write'] as const, scope === 'admin' ? 'write' : 'read');
    let worldId: string | null = null;
    if (scope === 'admin') {
      if (!auth.account.is_admin) throw new HttpError(403, 'Only admins can make admin keys');
      // An admin key opens every admin page, so a table sign-in that may not open them (a server with several people, or an
      // account with an authenticator) can't make one either.
      checkAdminGate(req, auth);
    } else {
      worldId = str(req.body?.worldId, 'worldId', { max: 60 });
      const m = one<{ role: string }>(db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', worldId, auth.account.id);
      if (!m) throw new HttpError(404, 'World not found');
      if (access === 'write' && m.role !== 'gm') throw new HttpError(403, 'Only the GM can make a write key. Players get read-only keys.');
    }
    const k = createKey(db, auth.account.id, scope, label, worldId, access);
    audit(db, worldId, auth.account.id, 'key.create', `${scope} ${access} ${label}`);
    res.status(201).json({ id: k.id, key: k.key, access, note: 'Copy this key now. It will not be shown again.', ...(scope === 'scribe' ? { mcp: mcpConnection(req, k.key, access) } : {}) });
  });
  r.delete('/keys/:id', A, (req, res) => {
    const a = (res.locals.auth as Auth).account;
    if (!run(db, 'UPDATE api_keys SET revoked = 1 WHERE id = ? AND account_id = ?', String(req.params.id), a.id)) throw new HttpError(404, 'Key not found');
    audit(db, null, a.id, 'key.revoke', String(req.params.id));
    res.json({ ok: true });
  });

  return r;
}
