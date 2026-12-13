// Code mods (core/codemods.ts): only approved folders load, an approval is for the exact files, a code mod is a
// Feature (routes, house rules, hooks) and its hooks run only where its house rule is on. Admin → Code mods.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-codemods-'));
const dir = path.join(tmp, 'code-mods');
const write = (id: string, files: Record<string, string>) => { fs.mkdirSync(path.join(dir, id), { recursive: true }); for (const [n, b] of Object.entries(files)) fs.writeFileSync(path.join(dir, id, n), b); };
const manifest = (id: string) => JSON.stringify({ id, name: id, version: '1.0.0', api: 1, entry: 'index.mjs', summary: `${id} test` });
const BOOST = `export default {
  id: 'boost',
  houseRules: [{ kit: 2, id: 'boost-rule', name: 'Boost', version: '1.0.0', summary: 'Adds 100 to boosted rolls.' }],
  hooks: (_d, kit) => ({ roll(w, roll) {
    if (!/boost/.test(roll.note)) return null;
    return { roll: { ...roll, total: roll.total + 100, note: roll.note + ' (+100 code)' }, after: [() => kit.chat(w, 'Boosted!')] };
  } }),
  worldRoutes: (d) => { const r = d.Router(); r.get('/ping', (_q, res) => res.json({ pong: true })); return r; },
};`;
write('boost', { 'codemod.json': manifest('boost'), 'index.mjs': BOOST });
write('unapproved', { 'codemod.json': manifest('unapproved'), 'index.mjs': 'throw new Error("must never run")' });
write('changed', { 'codemod.json': manifest('changed'), 'index.mjs': 'throw new Error("must never run")' });
write('broken', { 'codemod.json': '{ not json' });
process.env.ALX_CODE_MODS_DIR = dir;

let base = '';
let server: any;
const T: Record<string, string> = {};
let W = '';
let lib: typeof import('../src/core/codemods.ts');

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

before(async () => {
  lib = await import('../src/core/codemods.ts');
  // The admin approved boost and changed; changed was edited afterwards.
  lib.writeApprovals({ boost: lib.folderHash(path.join(dir, 'boost')), changed: lib.folderHash(path.join(dir, 'changed')) });
  fs.appendFileSync(path.join(dir, 'changed', 'index.mjs'), '\n// edited');
  const { createApp } = await import('../src/app.ts');
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Codeholm', gmAccountId: gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).token;
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestCodeMods_OnlyApprovedUnchangedFoldersLoad', async () => {
  const list = (await ok('GET', '/api/admin/code-mods', T.admin)).mods;
  const by = Object.fromEntries(list.map((m: any) => [m.id, m]));
  assert.deepEqual([by.boost.approved, by.boost.loaded], [true, true]);
  assert.deepEqual([by.unapproved.approved, by.unapproved.loaded], [false, false]);
  assert.deepEqual([by.changed.approved, by.changed.changed, by.changed.loaded], [false, true, false], 'edited after approval: waits for approval again');
  assert.match(by.broken.error, /not valid JSON/);
  assert.equal((await call('GET', '/api/admin/code-mods', T.gm)).status, 403, 'admins only');
});

test('TestCodeMods_ApproveAndWithdrawNeedARestart', async () => {
  const a = await ok('PUT', '/api/admin/code-mods/unapproved', T.admin, { approved: true });
  assert.deepEqual([a.approved, a.loaded, a.restart], [true, false, true]);
  const b = await ok('PUT', '/api/admin/code-mods/unapproved', T.admin, { approved: false });
  assert.deepEqual([b.approved, b.restart], [false, false]);
  assert.equal((await call('PUT', '/api/admin/code-mods/broken', T.admin, { approved: true })).status, 400);
});

test('TestCodeMods_ACodeModIsAFeatureSwitchedPerWorld', async () => {
  assert.deepEqual(await ok('GET', `/api/worlds/${W}/codemods/boost/ping`, T.jess), { pong: true });
  const rule = (await ok('GET', `/api/worlds/${W}/mods`, T.gm)).mods.find((m: any) => m.id === 'boost-rule');
  assert.equal(rule.feature, 'code-boost');
  const CH = `/api/worlds/${W}/sessionchat`;
  await ok('POST', `${CH}/sessions/start`, T.gm, { title: 'Code night' });
  const roll = async () => { const r = (await ok('POST', `${CH}/chat/table`, T.jess, { body: '/roll d20 boost' })).roll; return typeof r === 'string' ? JSON.parse(r) : r; };
  let r = await roll();
  assert.equal(r.total, r.terms[0].dice[0], 'off in this world: the code hook does nothing');
  await ok('PUT', `/api/worlds/${W}/mods/boost-rule/enabled`, T.gm, { on: true });
  r = await roll();
  assert.equal(r.total, r.terms[0].dice[0] + 100);
  await new Promise((res) => setTimeout(res, 30));
  assert.equal((await ok('GET', `${CH}/chat/table`, T.gm)).messages.at(-1).body, 'Boosted!');
});

test('TestCodeMods_TheShippedExampleIsAValidCodeMod', async () => {
  const ex = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'code-mods', 'examples', 'wild-surge');
  const mod = (await import(path.join(ex, 'index.mjs'))).default;
  assert.equal(JSON.parse(fs.readFileSync(path.join(ex, 'codemod.json'), 'utf8')).api, lib.CODEMOD_API);
  const { checkMod } = await import('../src/features/mods/format.ts');
  assert.deepEqual(checkMod(mod.houseRules[0]).errors, []);
  const said: string[] = [];
  const h = mod.hooks({}, { chat: (_w: string, t: string) => said.push(t), gmNote: () => {} });
  assert.equal(h.roll('w', { terms: [{ term: '+1d20', dice: [2], sum: 2 }], total: 2, note: 'spell attack' }), null);
  const out = h.roll('w', { terms: [{ term: '+1d20', dice: [1], sum: 1 }], total: 1, note: 'spell attack' });
  out.after[0]();
  assert.match(said[0], /^Wild magic surge! /);
});

test('TestCodeMods_ShowUpAsAddonsOnAdminParts', async () => {
  const r = await ok('GET', '/api/admin/parts', T.admin);
  const by = Object.fromEntries(r.parts.map((p: any) => [p.id, p]));
  assert.deepEqual([by['code-boost']?.kind, by['code-boost']?.source], ['addon', 'code-mod']);
  assert.equal(by.search.kind, 'base');
  assert.ok(r.addons.some((a: any) => a.id === 'minerva' && a.parts.includes('agent')), 'parts group into addons');
  assert.deepEqual(r.check.errors, []);
  const sheet = await ok('GET', '/api/admin/parts/sheet', T.admin);
  assert.ok(sheet.pullsIn.includes('clock') && sheet.neededBy.includes('downtime'));
  assert.equal((await call('GET', '/api/admin/parts', T.gm)).status, 403, 'admins only');
  assert.equal((await call('GET', '/api/admin/parts/nope', T.admin)).status, 404);
});
