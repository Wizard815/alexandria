#!/usr/bin/env node
// A stand-in Alexandria server for testing app updates end to end, with no librarian needed.
// Point an installed (old) app at it (settings.json {"server": "http://127.0.0.1:<port>"}) and
// start the app. The page it serves:
//   1. reports the app's version (window.__ALEXANDRIA_APP__) and a "sign-in" kept in localStorage,
//   2. on the old version: saves that sign-in, then asks the app to update through the same app
//      link the real web app uses (/app-link/update#f=&t=&s=), served from /api/apps/file/,
//   3. on the new version: reports again and the harness exits 0 if the sign-in survived.
// Every `alexandria-update` progress event the app sends is logged, so a failure says why.
//
//   node desktop/test/update-harness.mjs --build <new installer> --want <new version>
//        [--port 8877] [--out result.json] [--timeout 600]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const build = args.build, want = args.want;
if (!build || !want) { console.error('usage: --build <file> --want <version>'); process.exit(2); }
const port = Number(args.port || 8877);
const out = args.out || 'update-result.json';
const timeout = Number(args.timeout || 600) * 1000;
const file = path.basename(build);
const sha = crypto.createHash('sha256').update(fs.readFileSync(build)).digest('hex');
const ticket = crypto.randomBytes(12).toString('base64url');
const events = [];
const log = (e) => { const x = { at: new Date().toISOString(), ...e }; events.push(x); console.log(JSON.stringify(x)); };
let downloads = 0;

const page = `<!doctype html><meta charset="utf-8"><title>update test</title><body style="font:16px sans-serif;background:#222;color:#eee">
<h1 id="h">Alexandria update test</h1><pre id="p"></pre><script>
const say = (o) => { document.getElementById('p').textContent += JSON.stringify(o) + '\\n'; return fetch('/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) }).catch(() => {}); };
window.addEventListener('alexandria-update', (e) => say({ phase: 'event', ...e.detail }));
const app = window.__ALEXANDRIA_APP__ || null;
const login = localStorage.getItem('alx.test.login');
(async () => {
  await say({ phase: 'load', version: app && app.version, platform: app && app.platform, login });
  if (!app) return;
  if (app.version === ${JSON.stringify(want)}) { await say({ phase: 'done', version: app.version, login }); return; }
  if (!login) localStorage.setItem('alx.test.login', 'signed-in-' + Date.now());
  await say({ phase: 'saved', login: localStorage.getItem('alx.test.login') });
  location.href = '/app-link/update#f=${encodeURIComponent(file)}&t=${ticket}&s=${sha}';
})();
</script>`;

let firstLogin = null;
const finish = (code, why) => {
  const result = { ok: code === 0, why, file, sha256: sha, want, downloads, firstLogin, events };
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(`${code === 0 ? 'PASS' : 'FAIL'}: ${why}`);
  setTimeout(() => process.exit(code), 200);
};

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'GET' && u.pathname === '/health') { res.setHeader('Content-Type', 'application/json'); return res.end('{"status":"ok"}'); }
  if (req.method === 'GET' && u.pathname === '/') { res.setHeader('Content-Type', 'text/html'); res.setHeader('Cache-Control', 'no-store'); return res.end(page); }
  if ((req.method === 'GET' || req.method === 'HEAD') && u.pathname === `/api/apps/file/${file}`) {
    if (u.searchParams.get('t') !== ticket) { res.statusCode = 401; return res.end('bad ticket'); }
    downloads++;
    log({ phase: 'download', file });
    res.setHeader('Content-Length', String(fs.statSync(build).size));
    res.setHeader('Content-Type', 'application/octet-stream');
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(build).pipe(res);
  }
  if (req.method === 'POST' && u.pathname === '/report') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.end('ok');
      let o = {};
      try { o = JSON.parse(body); } catch { return; }
      log(o);
      if (o.phase === 'saved' && !firstLogin) firstLogin = o.login;
      if (o.phase === 'event' && o.state === 'failed') finish(1, `the app said: ${o.message}`);
      if (o.phase === 'done') {
        if (!firstLogin) finish(1, 'the new version loaded without the old one updating first');
        else if (o.login !== firstLogin) finish(1, `sign-in lost: had ${firstLogin}, now ${o.login}`);
        else finish(0, `updated to ${o.version}, sign-in kept`);
      }
    });
    return;
  }
  res.statusCode = 404; res.end();
}).listen(port, '127.0.0.1', () => console.log(`update harness on http://127.0.0.1:${port} serving ${file} (${sha.slice(0, 12)}…)`));

setTimeout(() => finish(1, 'timed out'), timeout);
