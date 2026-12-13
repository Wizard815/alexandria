// Times every GET route of the API on a copy of a real world's database, as the GM, a player and the admin.
// Finds the slow ones. From librarian/:
//   node --experimental-strip-types scripts/route-times.ts --db <librarian.db> [--top 30] [--out times.json]
// The database is copied first; nothing calls a model or a source (fetch answers 503).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { performance } from 'node:perf_hooks';

const arg = (k: string, d = '') => { const i = process.argv.indexOf(`--${k}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const SRC = arg('db');
if (!SRC) { console.error('--db is required'); process.exit(2); }
const TOP = Number(arg('top', '30'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-times-'));
const { DatabaseSync } = await import('node:sqlite');
{ const s = new DatabaseSync(SRC); s.exec(`VACUUM INTO '${path.join(dir, 'librarian.db')}'`); s.close(); }

// Every mount path is remembered so the routes can be listed with their full paths.
const proto: any = (express.Router as any).prototype;
const use = proto.use;
proto.use = function (this: any, ...args: any[]) { const b = this.stack.length; const r = use.apply(this, args); const p = typeof args[0] === 'string' ? args[0] : ''; for (let i = b; i < this.stack.length; i++) this.stack[i].__mount = p; return r; };

const t0 = performance.now();
const { createApp } = await import('../src/app.ts');
const made = createApp({ dbFile: path.join(dir, 'librarian.db'), dataDir: dir, noScheduler: true, fetch: (async () => new Response('{}', { status: 503 })) as any, env: { ALX_RATE_LIMIT: '0', ALX_ADMIN_TABLE_LOGIN: '1' } });
const bootMs = performance.now() - t0;
const server = made.app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const call = async (method: string, p: string, token: string | null, body?: unknown) => {
  const t = performance.now();
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, ms: performance.now() - t, bytes: text.length, text };
};
const login = JSON.parse((await call('POST', '/api/auth/login', null, { username: 'wizard', password: 'correct horse battery' })).text);
const admin = login.token as string;
const db: any = made.deps.db;
const world = String(db.prepare('SELECT world_id FROM pages GROUP BY world_id ORDER BY count(*) DESC LIMIT 1').get().world_id);
// The admin is the world's GM in these test databases; a player joins through an invite.
const inv = JSON.parse((await call('POST', `/api/worlds/${world}/invites`, admin, { role: 'player' })).text);
const jess = JSON.parse((await call('POST', '/api/join', null, { code: inv.code, username: 'jess' + Date.now() % 1000, password: 'player pass 123', characterName: 'Jess' })).text).token as string;
const page = db.prepare("SELECT id, path FROM pages WHERE world_id = ? AND visibility = 'party' ORDER BY length(body) DESC LIMIT 1").get(world);

const routes: { method: string; path: string }[] = [];
const walk = (stack: any[], prefix: string) => { for (const l of stack) { if (l.route) { if (typeof l.route.path === 'string') for (const m of Object.keys(l.route.methods)) if (m !== '_all') routes.push({ method: m.toUpperCase(), path: `${prefix}${l.route.path}`.replace(/\/{2,}/g, '/') }); } else if (l.handle?.stack) walk(l.handle.stack, prefix + (l.__mount ?? '')); } };
walk(made.app.router.stack, '');
const fill = (p: string) => p.replace(/:world\b|:wid\b|:w\b/g, world).replace(/:id\b|:pageId\b|:pid\b/g, page.id);
const gets = routes.filter((r) => r.method === 'GET' && !/\/events$|\/stream|\/media\/|\/download|\.(js|css|png)$/.test(r.path)).map((r) => ({ ...r, url: fill(r.path) })).filter((r) => !r.url.includes(':') && !r.url.includes('*'));
const rows: any[] = [];
for (const who of [['gm', admin], ['player', jess]] as const) {
  for (const r of gets) {
    if (who[0] === 'player' && r.url.startsWith('/api/admin')) continue;
    const a = await call('GET', r.url, who[1]);
    const b = await call('GET', r.url, who[1]);
    rows.push({ who: who[0], path: r.path, status: a.status, coldMs: Math.round(a.ms), warmMs: Math.round(b.ms), kb: Math.round(a.bytes / 1024) });
  }
}
// Searches the GM and players make all the time.
for (const q of ['dungeon', 'Valek blood magic', 'who rules Califauna', 'the twelve']) for (const who of [['gm', admin], ['player', jess]] as const) {
  const u = `/api/worlds/${world}/library/search?q=${encodeURIComponent(q)}`;
  const a = await call('GET', u, who[1]); const b = await call('GET', u, who[1]);
  rows.push({ who: who[0], path: `search "${q}"`, status: a.status, coldMs: Math.round(a.ms), warmMs: Math.round(b.ms), kb: Math.round(a.bytes / 1024) });
}
rows.sort((x, y) => y.coldMs - x.coldMs);
const out = { bootMs: Math.round(bootMs), pages: db.prepare('SELECT count(*) AS n FROM pages').get().n, routes: gets.length, totalColdMs: rows.reduce((n, r) => n + r.coldMs, 0), slowest: rows.slice(0, TOP) };
console.log(JSON.stringify(out, null, 1));
if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ ...out, all: rows }, null, 1));
server.close();
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
