// Code mods as super addons (core/codemods.ts, features/codemods, core/hooks.ts): plugins listed in codemod.json are
// parts and per-world switches, pages are served sandboxed, health and release tags show on Admin → Code mods, and the
// clock, arrival and town price hooks reach a code mod only where its house rule is on.
import { createHash } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-codeparts-'));
const dir = path.join(tmp, 'code-mods');
const write = (id: string, files: Record<string, string>) => { fs.mkdirSync(path.join(dir, id), { recursive: true }); for (const [n, b] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, id, n)), { recursive: true }); fs.writeFileSync(path.join(dir, id, n), b); } };
write('living', {
  'codemod.json': JSON.stringify({
    id: 'living', name: 'Living world', version: '2.3.0', api: 1, entry: 'index.mjs', summary: 'test',
    requires: { clock: '^1' }, worksWith: { shop: '*' },
    source: { repo: 'https://github.com/example/living', tags: 'v*' },
    plugins: [{ id: 'market', name: 'Market prices', summary: 'Towns follow the sim' }, { id: 'news', name: 'News', default: false }],
    pages: [{ id: 'gm', title: 'Living world', file: 'pages/gm.html' }, { id: 'news', title: 'News', file: 'pages/news.html', audience: 'everyone' }],
  }),
  'index.mjs': `
export const seen = [];
globalThis.__living = seen;
const on = (d, w, p) => { const r = d.db.prepare('SELECT enabled FROM codemod_plugins WHERE world_id = ? AND mod = ? AND plugin = ?').get(w, 'living', p); return r ? r.enabled === 1 : p === 'market'; };
let D;
export default {
  houseRules: [{ kit: 2, id: 'living', name: 'Living world', version: '2.3.0', summary: 'test' }],
  hooks: (d) => { D = d; return {
    clockPassed(w, a, b) { seen.push(['clock', w, a, b]); },
    arrived(w, t, via) { seen.push(['arrived', w, t && t.name, via]); },
    townPrices(w, t) { return on(D, w, 'market') && t.name === 'Brindle' ? 50 : null; },
  }; },
  health: async () => ({ ok: true, detail: '1 world loaded' }),
  worldRoutes: (d) => { const r = d.Router(); r.get('/status', (_q, res) => res.json({ ok: true })); r.get('/seen', (_q, res) => res.json({ seen })); return r; },
};`,
  'pages/gm.html': '<!doctype html><head></head><p>GM page</p><script>window.a = 1;</script><script src="https://evil.example/x.js"></script><script>window.b = 2;</script>',
  'pages/news.html': '<!doctype html><p>News page</p>',
});
write('badpage', { 'codemod.json': JSON.stringify({ id: 'badpage', name: 'Bad', api: 1, pages: [{ id: 'x', file: '../secret.html' }] }), 'index.mjs': 'export default {}' });
process.env.ALX_CODE_MODS_DIR = dir;

let base = '';
let server: any;
const T: Record<string, string> = {};
let W = '';

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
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

let APP: any = null;
let codeModPageHashes: () => string[] = () => [];
before(async () => {
  const lib = await import('../src/core/codemods.ts');
  codeModPageHashes = lib.codeModPageHashes;
  lib.writeApprovals({ living: lib.folderHash(path.join(dir, 'living')), badpage: lib.folderHash(path.join(dir, 'badpage')) });
  const { createApp } = await import('../src/app.ts');
  const tags = [{ name: 'v2.2.0' }, { name: 'v2.10.1' }, { name: 'nightly' }, { name: 'v3.0.0-rc1' }];
  const fakeFetch = (async (url: any, o: any) => (String(url).startsWith('https://api.github.com/repos/example/living/tags') ? new Response(JSON.stringify(tags), { status: 200 }) : fetch(url, o))) as typeof fetch;
  const made = APP = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' }, fetch: fakeFetch } as any);
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Livingholm', gmAccountId: gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).token;
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestCodeModParts_AiJsonSaysWhyThereIsNoModel', async () => {
  // No model is set up in this app: a code mod hears why, so it can tell the GM, instead of a silent null.
  await assert.rejects(APP.deps.ai.json('gm', [{ role: 'user', content: 'hi' }]), /model/i);
});

test('TestCodeModParts_ABadPageFileIsRefused', async () => {
  const by = Object.fromEntries((await ok('GET', '/api/admin/code-mods', T.admin)).mods.map((m: any) => [m.id, m]));
  assert.match(by.badpage.error, /pages\[0\]\.file/);
  assert.equal(by.badpage.loaded, false);
});

test('TestCodeModParts_PluginsArePartsUnderTheMod', async () => {
  const r = await ok('GET', '/api/admin/parts', T.admin);
  const by = Object.fromEntries(r.parts.map((p: any) => [p.id, p]));
  assert.deepEqual([by['code-living'].name, by['code-living'].version, by['code-living'].requires.clock], ['Living world', '2.3.0', '^1']);
  assert.deepEqual([by['code-living-market'].kind, by['code-living-market'].parent, by['code-living-news'].kind], ['plugin', 'code-living', 'plugin']);
  assert.deepEqual(r.check.errors, []);
});

test('TestCodeModParts_AdminSeesHealthAndNewestRelease', async () => {
  const m = (await ok('GET', '/api/admin/code-mods', T.admin)).mods.find((x: any) => x.id === 'living');
  assert.deepEqual(m.health, { ok: true, detail: '1 world loaded' });
  assert.deepEqual(m.plugins, ['Market prices', 'News']);
  const u = await ok('GET', '/api/admin/code-mods/living/updates', T.admin);
  assert.deepEqual([u.installed, u.newest.tag, u.update], ['2.3.0', 'v2.10.1', true], 'semver, not text order; pre-releases and other tags skipped');
});

test('TestCodeModParts_PluginsAndPagesPerWorld', async () => {
  const P = `/api/worlds/${W}/codemod-parts`;
  let mine = (await ok('GET', P, T.gm)).mods.find((m: any) => m.id === 'living');
  assert.equal(mine.active, false);
  assert.deepEqual(mine.pages, [], 'no pages while its house rule is off');
  assert.deepEqual(mine.plugins.map((p: any) => [p.id, p.enabled]), [['market', true], ['news', false]], 'defaults from codemod.json');
  await ok('PUT', `/api/worlds/${W}/mods/living/enabled`, T.gm, { on: true });
  mine = (await ok('GET', P, T.gm)).mods.find((m: any) => m.id === 'living');
  assert.deepEqual(mine.pages.map((p: any) => p.id), ['gm', 'news']);
  const theirs = (await ok('GET', P, T.jess)).mods.find((m: any) => m.id === 'living');
  assert.deepEqual([theirs.pages.map((p: any) => p.id), theirs.plugins], [['news'], []], 'players: pages open to everyone, no switches');
  assert.equal((await call('PUT', `${P}/living/plugins/news`, T.jess, { enabled: true })).status, 403);
  assert.equal((await call('PUT', `${P}/living/plugins/nope`, T.gm, { enabled: true })).status, 404);
  assert.equal((await ok('PUT', `${P}/living/plugins/news`, T.gm, { enabled: true })).enabled, true);
});

test('TestCodeModParts_PagesAreServedSandboxed', async () => {
  const r = await call('GET', '/codemod-pages/living/gm');
  assert.equal(r.status, 200);
  assert.match(String(r.body), /GM page/);
  assert.match(r.headers.get('content-security-policy') ?? '', /^sandbox allow-scripts allow-forms; default-src 'none'.*frame-ancestors 'self'$/);
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN', 'framed by Alexandria only');
  assert.equal((await call('GET', '/health')).headers.get('x-frame-options'), 'DENY', 'everything else stays unframeable');
  assert.equal((await call('GET', '/codemod-pages/living/nope')).status, 404);
  // Inside the app the page is drawn from srcdoc: inline scripts stay and run by hash, outside scripts are dropped.
  const f = await call('GET', '/codemod-pages/living/gm/frame');
  assert.equal(f.status, 200);
  const { html, hashes } = f.body as { html: string; hashes: string[] };
  assert.match(html, /<p>GM page<\/p><script>window\.a = 1;<\/script><script>window\.b = 2;<\/script>$/);
  assert.doesNotMatch(html, /evil/);
  const want = (code: string) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`;
  assert.deepEqual(hashes, [want('window.a = 1;'), want('window.b = 2;')]);
  assert.deepEqual(codeModPageHashes().filter((h) => hashes.includes(h)), hashes, 'the app CSP lists every mod page script hash');
  assert.equal((await call('GET', '/codemod-pages/badpage/x')).status, 404, 'a mod that did not load serves nothing');
});

test('TestCodeModParts_ClockArrivalAndPriceHooks', async () => {
  const S = `/api/worlds/${W}/shop`;
  const town = await ok('POST', `${S}/towns`, T.gm, { name: 'Brindle', pricePct: 10 });
  const seen = () => ok('GET', `/api/worlds/${W}/codemods/living/seen`, T.gm).then((x) => x.seen);
  const before = (await seen()).length;
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 1440 });
  await ok('POST', `${S}/here`, T.gm, { townId: town.id });
  const got = (await seen()).slice(before);
  assert.equal(got[0][0], 'clock');
  assert.equal(got[0][3] - got[0][2], 1440);
  assert.deepEqual(got[1], ['arrived', W, 'Brindle', 'gm']);
  const towns = (await ok('GET', `${S}/towns`, T.gm)).towns;
  const t = towns.find((x: any) => x.id === town.id);
  assert.deepEqual([t.pricePct, t.livePct], [10, 65], 'the GM keeps their own level; the sim adds +50% on top (1.1 x 1.5)');
  await ok('PUT', `/api/worlds/${W}/codemod-parts/living/plugins/market`, T.gm, { enabled: false });
  assert.equal((await ok('GET', `${S}/towns`, T.gm)).towns.find((x: any) => x.id === town.id).livePct, 10, 'plugin off: no sim prices');
  await ok('PUT', `/api/worlds/${W}/codemod-parts/living/plugins/market`, T.gm, { enabled: true });
  await ok('PUT', `/api/worlds/${W}/mods/living/enabled`, T.gm, { on: false });
  const n = (await seen()).length;
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 60 });
  assert.equal((await seen()).length, n, 'house rule off: the hooks are not called');
  assert.equal((await ok('GET', `${S}/towns`, T.gm)).towns.find((x: any) => x.id === town.id).livePct, 10);
});
