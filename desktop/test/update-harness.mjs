#!/usr/bin/env node
// App update test against a real Alexandria server (the gateway). Starts the librarian with
// the new build in its apps folder (ALX_APPS_DIR), exactly as a server hosts builds, and in
// front of it serves one test page at "/" (everything else goes to the real server).
//
// Point an installed old app at it (settings.json {"server": "http://127.0.0.1:<port>"}) and
// start the app. The page, running inside the app:
//   1. old version: signs in to the server (POST /api/auth/login, token kept under the web
//      app's own key alx.token), asks GET /api/apps/builds for the newest build for this
//      platform, gets a 15-minute ticket (POST /api/apps/builds/<file>/ticket) and hands the
//      app /app-link/update#f=&t=&s=, the same link the real web app uses;
//   2. the app downloads /api/apps/file/<file>, checks the SHA-256, installs, restarts;
//   3. new version: GET /api/me with the kept token. Passes only when the server still
//      accepts it, so the sign-in survived the update.
// Progress events from the app (`alexandria-update`) are logged. The harness fails early when
// nothing happens for --stall seconds (stuck), and prints a heartbeat every 30 seconds.
//
//   node desktop/test/update-harness.mjs --build <new installer> --want <new version>
//        [--port 8877] [--out result.json] [--timeout 900] [--stall 300]
// Needs the root npm install (librarian's packages) and Node 22.18+ (runs librarian's .ts).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const build = args.build, want = args.want;
if (!build || !want) { console.error('usage: --build <file> --want <version>'); process.exit(2); }
const port = Number(args.port || 8877);
const out = path.resolve(args.out || 'update-result.json');
const timeout = Number(args.timeout || 900) * 1000;
const stall = Number(args.stall || 300) * 1000;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ---- the gateway: the real librarian, hosting the new build ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-update-'));
const appsDir = path.join(tmp, 'apps');
fs.mkdirSync(appsDir, { recursive: true });
// Hosted under a name carrying the version, as builds dropped in ALX_APPS_DIR are.
const ext = /\.tar\.gz$/i.test(build) ? '.tar.gz' : path.extname(build);
const tag = { '.apk': 'android', '.exe': 'windows-x64-setup', '.msi': 'windows-x64', '.dmg': 'macos-universal', '.tar.gz': 'linux-x86_64', '.appimage': 'linux-x86_64' }[ext.toLowerCase()];
if (!tag) { console.error(`not an app build: ${build}`); process.exit(2); }
const file = `Alexandria-${want}-${tag}${ext}`;
fs.copyFileSync(build, path.join(appsDir, file));

const { createApp } = await import(pathToFileURL(path.join(root, 'librarian/src/app.ts')).href);
const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_APPS_DIR: appsDir, ALX_ADMIN_TABLE_LOGIN: '1' } });
const gateway = made.app.listen(0, '127.0.0.1');
await new Promise((r) => gateway.once('listening', r));
const gw = `http://127.0.0.1:${gateway.address().port}`;
const call = async (method, p, token, body) => {
  const r = await fetch(gw + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const admin = (await call('POST', '/api/setup', null, { username: 'wizard', password: 'correct horse battery' })).token;
await call('POST', '/api/admin/accounts', admin, { username: 'player', password: 'player pass 123' });
const hosted = await call('GET', '/api/apps/builds', (await call('POST', '/api/auth/login', null, { username: 'player', password: 'player pass 123' })).token);
console.log(`gateway ${gw} hosts: ${hosted.builds.map((b) => `${b.file} (${b.platform} ${b.version})`).join(', ')}`);

// ---- what the app sees ----
const page = `<!doctype html><meta charset="utf-8"><title>update test</title><body style="font:16px sans-serif;background:#222;color:#eee">
<h1>Alexandria update test</h1><pre id="p"></pre><script>
const say = (o) => { document.getElementById('p').textContent += JSON.stringify(o) + '\\n'; return fetch('/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) }).catch(() => {}); };
window.addEventListener('alexandria-update', (e) => say({ phase: 'event', ...e.detail }));
const api = async (method, p, token, body) => {
  const r = await fetch(p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(method + ' ' + p + ' -> ' + r.status + ' ' + JSON.stringify(j));
  return j;
};
const app = window.__ALEXANDRIA_APP__ || null;
(async () => {
  const token = localStorage.getItem('alx.token');
  await say({ phase: 'load', version: app && app.version, platform: app && app.platform, signedIn: !!token });
  if (!app) return;
  if (app.version === ${JSON.stringify(want)}) {
    // The new version: is the old sign-in still there, and does the gateway still take it?
    let me = null;
    try { me = token ? (await api('GET', '/api/me', token)).account.username : null; } catch (e) { await say({ phase: 'error', message: String(e) }); }
    await say({ phase: 'done', version: app.version, signedInAs: me });
    return;
  }
  try {
    const t = (await api('POST', '/api/auth/login', null, { username: 'player', password: 'player pass 123' })).token;
    localStorage.setItem('alx.token', t);
    const b = await api('GET', '/api/apps/builds', t);
    const next = b.latest[app.platform];
    await say({ phase: 'offered', file: next && next.file, version: next && next.version });
    if (!next || next.version === app.version) return say({ phase: 'error', message: 'the gateway offers no newer build for ' + app.platform });
    const k = await api('POST', '/api/apps/builds/' + encodeURIComponent(next.file) + '/ticket', t);
    await say({ phase: 'ticket', file: k.file });
    location.href = '/app-link/update#f=' + encodeURIComponent(k.file) + '&t=' + encodeURIComponent(k.ticket) + '&s=' + k.sha256;
  } catch (e) { say({ phase: 'error', message: String(e) }); }
})();
</script>`;

const events = [];
let last = Date.now();
let lastWhat = 'waiting for the app to open the page';
const log = (e) => { const x = { at: new Date().toISOString(), ...e }; events.push(x); last = Date.now(); lastWhat = e.phase + (e.message ? `: ${e.message}` : ''); console.log(JSON.stringify(x)); };
let done = false;
const finish = (code, why) => {
  if (done) return;
  done = true;
  fs.writeFileSync(out, JSON.stringify({ ok: code === 0, why, file, want, gateway: gw, events }, null, 2));
  console.log(`${code === 0 ? 'PASS' : 'FAIL'}: ${why}`);
  setTimeout(() => process.exit(code), 300);
};

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'GET' && u.pathname === '/') { res.setHeader('Content-Type', 'text/html'); res.setHeader('Cache-Control', 'no-store'); return res.end(page); }
  if (req.method === 'POST' && u.pathname === '/report') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.end('ok');
      let o = {};
      try { o = JSON.parse(body); } catch { return; }
      log(o);
      if (o.phase === 'error') finish(1, o.message);
      if (o.phase === 'event' && o.state === 'failed') finish(1, `the app said: ${o.message}`);
      if (o.phase === 'done') {
        if (!events.some((e) => e.phase === 'ticket')) finish(1, 'the new version loaded without the old one updating first');
        else if (o.signedInAs !== 'player') finish(1, 'the sign-in was lost in the update');
        else finish(0, `updated to ${o.version} from the gateway, still signed in as ${o.signedInAs}`);
      }
    });
    return;
  }
  // Everything else is the gateway's: /health, /api/apps/..., the download.
  if (u.pathname.startsWith('/api/apps/file/')) log({ phase: 'download', path: u.pathname });
  const p = http.request(gw + req.url, { method: req.method, headers: { ...req.headers, host: new URL(gw).host } }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  p.on('error', () => { res.statusCode = 502; res.end(); });
  req.pipe(p);
}).listen(port, '127.0.0.1', () => console.log(`update test page on http://127.0.0.1:${port}, offering ${file}`));

// Heartbeat, and stop early when stuck.
setInterval(() => {
  const quiet = Math.round((Date.now() - last) / 1000);
  console.log(`[monitor] last: ${lastWhat} (${quiet}s ago)`);
  if (Date.now() - last > stall) finish(1, `stuck: nothing for ${quiet}s after "${lastWhat}"`);
}, 30_000).unref();
setTimeout(() => finish(1, `timed out after "${lastWhat}"`), timeout);
