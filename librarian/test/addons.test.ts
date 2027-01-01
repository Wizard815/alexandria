// Addon packages (core/addons.ts, features/addons, docs/ADDONS.md): a package is checked file by file, installs and
// runs on a live server (no restart), updates, goes back, turns off and on, refuses to leave while another needs it,
// comes from an update source with its sha256 checked, and bundled packages install on start.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-addons-'));
process.env.ALX_ADDONS_DIR = path.join(tmp, 'addons');
process.env.ALX_BUNDLED_ADDONS_DIR = path.join(tmp, 'bundled');
fs.mkdirSync(process.env.ALX_BUNDLED_ADDONS_DIR, { recursive: true });

const lib = await import('../src/core/addons.ts');
const tarball = await import('../src/core/tarball.ts');
const f = (name: string, text: string) => ({ name, data: Buffer.from(text) });

/** A small addon with one server part that imports the Base System, a package name and its own file, a rule and a web entry. */
function lantern(version: string, glow = `bright ${version}`) {
  return lib.makePackage({
    id: 'lantern', name: 'Lantern', version, kind: 'addon', summary: 'Test addon', base: '>=1', needs: {},
    gameSystem: '5e', parts: ['lantern'], web: { entry: 'index.js', css: ['lantern.css'] }, rules: ['lantern-dark'],
  }, [
    f('server/features/lantern/feature.json', JSON.stringify({ name: 'Lantern', version, kind: 'addon', addon: 'lantern', addonName: 'Lantern' })),
    f('server/features/lantern/glow.ts', `export const glow = (): string => '${glow}';`),
    f('server/features/lantern/index.ts', `
import { Router } from 'express';
import { HttpError } from '../../core/util.ts';
import { glow } from './glow.ts';
import type { Feature } from '../types.ts';
const feature: Feature = {
  id: 'lantern',
  schema: 'CREATE TABLE IF NOT EXISTS lantern_notes (id TEXT PRIMARY KEY)',
  mcpTools: [{ name: 'light_lantern', description: 'Light it.', props: {}, call: () => ({ method: 'GET', path: '/lantern/ping' }) }],
  worldRoutes: () => { const r = Router(); r.get('/ping', (_q, res) => res.json({ v: '${version}', glow: glow() })); r.get('/boom', () => { throw new HttpError(418, 'teapot'); }); return r; },
};
export default feature;
`),
    f('rules/lantern-dark.alxmod.json', JSON.stringify({ kit: 2, id: 'lantern-dark', name: 'Dark dungeons', version, summary: 'Light matters.', rules: [{ term: 'Darkness', text: 'Bring a lantern.' }] })),
    f('web/index.js', `export default { id: 'lantern' };`),
    f('web/lantern.css', `.lantern{}`),
  ]);
}
const wick = (needs = '^1') => lib.makePackage({
  id: 'wick', name: 'Wick', version: '1.0.0', kind: 'plugin', parent: 'lantern', summary: 'Needs the lantern', base: '*', needs: { lantern: needs },
  parts: [], web: null, rules: ['wick-rule'],
}, [f('rules/wick-rule.alxmod.json', JSON.stringify({ kit: 2, id: 'wick-rule', name: 'Wick', version: '1.0.0', summary: 'A wick.', rules: [{ term: 'Wick', text: 'Trim it.' }] }))]);

// A rules package in the bundled folder: installed on start.
fs.writeFileSync(path.join(process.env.ALX_BUNDLED_ADDONS_DIR, 'torch-1.0.0.alxaddon'), lib.makePackage({
  id: 'torch', name: 'Torch', version: '1.0.0', kind: 'rules', summary: 'Bundled rule', base: '*', needs: {}, parts: [], web: null, rules: ['torch-rule'],
}, [f('rules/torch-rule.alxmod.json', JSON.stringify({ kit: 2, id: 'torch-rule', name: 'Torch', version: '1.0.0', summary: 'A torch.', rules: [{ term: 'Torch', text: 'One hour.' }] }))]));

let base = '';
let server: any;
let db: any;
let source: http.Server;
let sourceUrl = '';
const served = new Map<string, Buffer>();
const T: Record<string, string> = {};
let W = '';
let W2 = '';

async function call(method: string, url: string, token?: string, body?: unknown, raw?: Buffer) {
  const r = await fetch(base + url, {
    method,
    headers: { ...(raw ? { 'Content-Type': 'application/octet-stream' } : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, type: r.headers.get('content-type') ?? '' };
}
const ok = async (method: string, url: string, token?: string, body?: unknown, raw?: Buffer) => {
  const r = await call(method, url, token, body, raw);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

before(async () => {
  source = http.createServer((req, res) => {
    const b = served.get(req.url ?? '');
    if (!b) { res.statusCode = 404; return res.end(); }
    res.end(b);
  }).listen(0);
  await new Promise((r) => source.once('listening', r));
  sourceUrl = `http://127.0.0.1:${(source.address() as AddressInfo).port}/rel/catalog.json`;
  const { createApp } = await import('../src/app.ts');
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  db = made.deps.db;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Lampholm', gmAccountId: gm })).id;
  W2 = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Dimvale', gmAccountId: gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.player = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'lamplighter', password: 'player pass 123', characterName: 'Pip' })).token;
});

after(() => { server?.close(); source?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestAddons_APackageIsCheckedFileByFile', () => {
  const good = lantern('1.0.0');
  assert.equal(lib.readPackage(good).manifest.id, 'lantern');
  const files = tarball.unpackTarGz(good);
  const tampered = tarball.packTarGz(files.map((x) => (x.name === 'server/features/lantern/glow.ts' ? f(x.name, 'export const glow = () => "evil";') : x)));
  assert.throws(() => lib.readPackage(tampered), /does not match its sha256/);
  const extra = tarball.packTarGz([...files, f('server/features/lantern/extra.ts', '')]);
  assert.throws(() => lib.readPackage(extra), /not in addon.json/);
  const noManifest = tarball.packTarGz(files.filter((x) => x.name !== 'addon.json'));
  assert.throws(() => lib.readPackage(noManifest), /no addon.json/);
  assert.throws(() => tarball.packTarGz([f('../escape.txt', 'x')]) && tarball.unpackTarGz(tarball.packTarGz([f('../escape.txt', 'x')])), /unsafe path/);
  assert.throws(() => lib.checkManifest({ format: 1, id: 'Bad Id', version: 'x', kind: 'mod', files: { '/etc/passwd': 'x' } }), /id: lowercase.*version must look like.*kind must be/);
});

test('TestAddons_ImportsFromAnAddonResolveIntoTheBaseSystem', () => {
  const root = path.join(lib.addonsDir(), 'x', '1.0.0', 'server');
  const from = path.join(root, 'features', 'x', 'index.ts');
  assert.equal(lib.mapAddonImport('../../core/db.ts', from)?.file, path.join(lib.SERVER_SRC, 'core', 'db.ts'));
  assert.equal(lib.mapAddonImport('../sessionchat/hooks.ts', from)?.file, path.join(lib.SERVER_SRC, 'features', 'sessionchat', 'hooks.ts'));
  assert.equal(lib.mapAddonImport('express', from)?.bareFrom, path.join(lib.SERVER_SRC, 'index.ts'));
  assert.equal(lib.mapAddonImport('node:fs', from), null);
  assert.equal(lib.mapAddonImport('../../core/db.ts', path.join(lib.SERVER_SRC, 'app.ts')), null, 'the Base System resolves as usual');
});

test('TestAddons_BundledPackagesInstallOnStart', async () => {
  const v = await ok('GET', '/api/admin/addons', T.admin);
  const torch = v.addons.find((a: any) => a.id === 'torch');
  assert.deepEqual([torch.version, torch.from, torch.on, torch.running], ['1.0.0', 'bundled', true, true]);
  const rules = (await ok('GET', `/api/worlds/${W}/mods`, T.gm)).mods.map((m: any) => m.id);
  assert.ok(rules.includes('torch-rule'), 'its rule is offered to worlds');
});

test('TestAddons_InstallsAndRunsWithoutARestart', async () => {
  const toolNames = async (world: string) => { const { toolsForWorld } = await import('../src/routes/mcpServer.ts'); return toolsForWorld(db, world, null, 'gm', true).map((t) => t.name); };
  assert.equal((await call('GET', `/api/worlds/${W}/lantern/ping`, T.gm)).status, 404, 'not there yet');
  assert.equal((await call('POST', '/api/admin/addons/upload', T.gm, undefined, lantern('1.0.0'))).status, 403, 'admins only');
  const v = await ok('POST', '/api/admin/addons/upload', T.admin, undefined, lantern('1.0.0'));
  assert.deepEqual(v.installed, { id: 'lantern', version: '1.0.0' });
  // New on the server: off in every world until the admin sends it out or a GM turns it on.
  assert.equal((await call('GET', `/api/worlds/${W}/lantern/ping`, T.gm)).status, 404, 'off in the world');
  assert.ok(!(await ok('GET', `/api/worlds/${W}/mods`, T.gm)).mods.some((m: any) => m.id === 'lantern-dark'), 'its rules too');
  assert.deepEqual((await ok('GET', `/api/worlds/${W}/addons/web`, T.gm)).addons, [], 'and its code is not sent');
  const wl = await ok('GET', `/api/worlds/${W}/addons`, T.gm);
  assert.deepEqual(wl.addons.map((a: any) => [a.id, a.on, a.available]), [['lantern', false, true]], 'rules packages are house rules, not listed');
  assert.equal((await call('PUT', `/api/worlds/${W}/addons/lantern`, T.player, { on: true })).status, 403, 'GMs only');
  assert.ok(!(await toolNames(W)).includes('light_lantern'), 'its assistant tools too');
  await ok('PUT', `/api/worlds/${W}/addons/lantern`, T.gm, { on: true });
  assert.ok((await toolNames(W)).includes('light_lantern'), 'on: the assistant can use its tools');
  assert.ok(!(await toolNames(W2)).includes('light_lantern'), 'still off in the other world');
  assert.deepEqual(await ok('GET', `/api/worlds/${W}/lantern/ping`, T.gm), { v: '1.0.0', glow: 'bright 1.0.0' });
  assert.equal((await call('GET', `/api/worlds/${W}/lantern/boom`, T.gm)).status, 418, 'its HttpError is the Base System one');
  const rules = (await ok('GET', `/api/worlds/${W}/mods`, T.gm)).mods.map((m: any) => m.id);
  assert.ok(rules.includes('lantern-dark'));
  const web = await ok('GET', `/api/worlds/${W}/addons/web`, T.gm);
  assert.deepEqual((await ok('GET', '/api/admin/addons/web', T.admin)).addons.map((a: any) => a.id), ['lantern'], 'admin pages get every addon in use');
  const entry = web.addons.find((a: any) => a.id === 'lantern');
  assert.deepEqual([entry.entry, entry.css], ['/addons/lantern/web/index.js', ['/addons/lantern/web/lantern.css']]);
  const js = await call('GET', entry.entry);
  assert.equal(js.status, 200);
  assert.match(js.type, /javascript/);
  assert.equal((await call('GET', '/addons/lantern/web/../addon.json')).status, 404, 'only the web folder is served');
  assert.equal((await call('GET', '/addons/lantern/server/features/lantern/index.ts')).status, 404);
});

test('TestAddons_UpdateGoBackOffAndOn', async () => {
  const stamp = (await ok('GET', `/api/worlds/${W}/addons/web`, T.gm)).stamp;
  await ok('POST', '/api/admin/addons/upload', T.admin, undefined, lantern('1.1.0'));
  assert.deepEqual(await ok('GET', `/api/worlds/${W}/lantern/ping`, T.gm), { v: '1.1.0', glow: 'bright 1.1.0' }, 'the new code runs at once');
  assert.notEqual((await ok('GET', `/api/worlds/${W}/addons/web`, T.gm)).stamp, stamp, 'browsers learn there is something new');
  let v = await ok('POST', '/api/admin/addons/lantern/back', T.admin);
  assert.equal(v.addons.find((a: any) => a.id === 'lantern').version, '1.0.0');
  assert.deepEqual(await ok('GET', `/api/worlds/${W}/lantern/ping`, T.gm), { v: '1.0.0', glow: 'bright 1.0.0' });
  v = await ok('POST', '/api/admin/addons/lantern/off', T.admin);
  assert.equal((await call('GET', `/api/worlds/${W}/lantern/ping`, T.gm)).status, 404, 'off: its routes stop answering');
  assert.ok(!(await ok('GET', `/api/worlds/${W}/mods`, T.gm)).mods.some((m: any) => m.id === 'lantern-dark'), 'and its rules are hidden');
  assert.ok(!(await ok('GET', `/api/worlds/${W}/addons/web`, T.gm)).addons.some((a: any) => a.id === 'lantern'));
  await ok('POST', '/api/admin/addons/lantern/on', T.admin);
  assert.equal((await ok('GET', `/api/worlds/${W}/lantern/ping`, T.gm)).v, '1.0.0');
  await ok('POST', '/api/admin/addons/upload', T.admin, undefined, lantern('1.1.0'));
});

test('TestAddons_NeedsAreCheckedBothWays', async () => {
  const lonely = await ok('POST', '/api/admin/addons/upload', T.admin, undefined, wick('^2'));
  assert.match(lonely.addons.find((a: any) => a.id === 'wick').problem, /needs lantern \^2 \(here: 1.1.0\)/, 'installed but not running');
  const v = await ok('POST', '/api/admin/addons/upload', T.admin, undefined, wick('^1'));
  const w = v.addons.find((a: any) => a.id === 'wick');
  assert.deepEqual([w.running, w.problem], [true, null]);
  assert.deepEqual(v.addons.find((a: any) => a.id === 'lantern').neededBy, ['wick']);
  const refused = await call('POST', '/api/admin/addons/lantern/off', T.admin);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /wick needs it/);
  await ok('DELETE', '/api/admin/addons/wick', T.admin);
  assert.ok(!fs.existsSync(path.join(lib.addonsDir(), 'wick')), 'its files are gone');
  assert.ok((await ok('GET', '/api/admin/addons', T.admin)).removed.includes('wick'));
});

test('TestAddons_UpdatesComeFromASourceAndAreChecked', async () => {
  const pkg = lantern('1.2.0');
  const hash = (await import('node:crypto')).createHash('sha256').update(pkg).digest('hex');
  const entry = { id: 'lantern', name: 'Lantern', kind: 'addon', version: '1.2.0', base: '>=1', needs: {}, summary: '', url: 'lantern-1.2.0.alxaddon', sha256: hash, size: pkg.length };
  served.set('/rel/catalog.json', Buffer.from(JSON.stringify({ format: 1, name: 'Test releases', base: { version: '9.0.0', release: 'V9' }, addons: [entry, { id: 'broken entry' }] })));
  served.set('/rel/lantern-1.2.0.alxaddon', pkg);
  assert.equal((await call('PUT', '/api/admin/addons/sources', T.admin, { sources: ['ftp://nope'] })).status, 400);
  await ok('PUT', '/api/admin/addons/sources', T.admin, { sources: [sourceUrl] });
  const u = await ok('GET', '/api/admin/addons/updates', T.admin);
  assert.deepEqual(u.sources.map((s: any) => [s.ok, s.count]), [[true, 1]], 'the bad entry is dropped, the rest kept');
  assert.deepEqual([u.base.latest, u.base.newer], ['9.0.0', true], 'a newer Base System is reported');
  const l = u.addons.find((a: any) => a.id === 'lantern');
  assert.deepEqual([l.installed, l.latest, l.newer], ['1.1.0', '1.2.0', true]);
  const all = await ok('POST', '/api/admin/addons/update-all', T.admin);
  assert.deepEqual(all.updated, [{ id: 'lantern', version: '1.2.0' }]);
  assert.equal((await ok('GET', `/api/worlds/${W}/lantern/ping`, T.gm)).v, '1.2.0');
  // A package that does not match the catalog is refused.
  served.set('/rel/catalog.json', Buffer.from(JSON.stringify({ format: 1, addons: [{ ...entry, version: '1.3.0', url: 'lantern-1.2.0.alxaddon', sha256: '0'.repeat(64) }] })));
  const bad = await call('POST', '/api/admin/addons/lantern/install', T.admin, {});
  assert.equal(bad.status, 502);
  assert.match(bad.body.error, /does not match the catalog's sha256/);
  assert.equal((await ok('GET', `/api/worlds/${W}/lantern/ping`, T.gm)).v, '1.2.0', 'nothing changed');
});

test('TestAddons_ASameVersionBuildWithNewCodeIsAnUpdate', async () => {
  // A release whose lantern code changed but whose version did not: offered, and Update all installs it.
  const stamp = (await ok('GET', `/api/worlds/${W}/addons/web`, T.gm)).stamp;
  const pkg = lantern('1.2.0', 'brighter 1.2.0');
  const hash = (await import('node:crypto')).createHash('sha256').update(pkg).digest('hex');
  const entry = { id: 'lantern', name: 'Lantern', kind: 'addon', version: '1.2.0', base: '>=1', needs: {}, summary: '', url: 'lantern-1.2.0b.alxaddon', sha256: hash, size: pkg.length };
  served.set('/rel/catalog.json', Buffer.from(JSON.stringify({ format: 1, name: 'Test releases', addons: [entry] })));
  served.set('/rel/lantern-1.2.0b.alxaddon', pkg);
  const l = (await ok('GET', '/api/admin/addons/updates', T.admin)).addons.find((a: any) => a.id === 'lantern');
  assert.deepEqual([l.installed, l.latest, l.newer, l.rebuilt], ['1.2.0', '1.2.0', true, true]);
  const all = await ok('POST', '/api/admin/addons/update-all', T.admin);
  assert.deepEqual(all.updated, [{ id: 'lantern', version: '1.2.0' }]);
  assert.equal((await ok('GET', `/api/worlds/${W}/lantern/ping`, T.gm)).glow, 'brighter 1.2.0', 'the new code runs');
  assert.equal(lib.readState().addons.lantern.version, '1.2.0');
  assert.equal((await ok('GET', `/api/worlds/${W}/addons/web`, T.gm)).stamp === stamp, true, 'same web files: browsers keep theirs');
  // Now it is the same package: nothing more to update.
  const again = (await ok('GET', '/api/admin/addons/updates', T.admin)).addons.find((a: any) => a.id === 'lantern');
  assert.deepEqual([again.newer, again.rebuilt], [false, false]);
  assert.deepEqual((await ok('POST', '/api/admin/addons/update-all', T.admin)).updated, []);
});

test('TestAddons_SameContentComparesEveryFile', () => {
  const a = { files: { 'server/x.ts': '1'.repeat(64), 'web/index.js': '2'.repeat(64) } };
  assert.equal(lib.sameContent(a, { files: { 'web/index.js': '2'.repeat(64), 'server/x.ts': '1'.repeat(64) } }), true, 'order does not matter');
  assert.equal(lib.sameContent(a, { files: { 'server/x.ts': '1'.repeat(64), 'web/index.js': '3'.repeat(64) } }), false, 'a changed file');
  assert.equal(lib.sameContent(a, { files: { 'server/x.ts': '1'.repeat(64) } }), false, 'a file gone');
  assert.equal(lib.sameContent(null, a), false, 'nothing installed');
});

test('TestAddons_ARemovedBundledAddonStaysRemoved', async () => {
  await ok('DELETE', '/api/admin/addons/torch', T.admin);
  const s = lib.readState();
  assert.ok(s.removed.includes('torch') && !s.addons.torch);
  assert.ok(!(await ok('GET', `/api/worlds/${W}/mods`, T.gm)).mods.some((m: any) => m.id === 'torch-rule'));
});

test('TestAddons_EachWorldGetsTheBaseSystemAndItsOwnAddons', async () => {
  // Lampholm has the lantern on (an earlier test); Dimvale never turned it on.
  assert.equal((await ok('GET', `/api/worlds/${W}/lantern/ping`, T.gm)).v, '1.2.0');
  assert.equal((await call('GET', `/api/worlds/${W2}/lantern/ping`, T.gm)).status, 404, 'another world on the same server does not have it');
  assert.deepEqual((await ok('GET', `/api/worlds/${W2}/addons/web`, T.gm)).addons, []);
  // A plugin turned on in a world brings its addon with it; the addon cannot go while the plugin is on.
  await ok('POST', '/api/admin/addons/upload', T.admin, undefined, wick('^1'));
  let v = await ok('PUT', `/api/worlds/${W2}/addons/wick`, T.gm, { on: true });
  assert.deepEqual(v.addons.filter((a: any) => a.on).map((a: any) => a.id), ['lantern', 'wick']);
  const refused = await call('PUT', `/api/worlds/${W2}/addons/lantern`, T.gm, { on: false });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /wick needs it/);
  await ok('PUT', `/api/worlds/${W2}/addons/wick`, T.gm, { on: false });
  await ok('PUT', `/api/worlds/${W2}/addons/lantern`, T.gm, { on: false });
  // The gateway (the admin) sends an addon out to every world, or takes it back.
  let a = await ok('PUT', '/api/admin/addons/lantern/worlds', T.admin, { worlds: 'all', on: true });
  assert.equal(a.addons.find((x: any) => x.id === 'lantern').worlds, 2);
  assert.equal((await ok('GET', `/api/worlds/${W2}/lantern/ping`, T.gm)).v, '1.2.0');
  a = await ok('PUT', '/api/admin/addons/lantern/worlds', T.admin, { worlds: [W2], on: false });
  assert.equal(a.addons.find((x: any) => x.id === 'lantern').worlds, 1);
  assert.equal((await call('PUT', '/api/admin/addons/lantern/worlds', T.admin, { worlds: ['wld_nope'], on: true })).status, 400);
  // A world made after an addon arrived starts with the Base System alone.
  const gm = (await ok('GET', '/api/admin/accounts', T.admin)).find((x: any) => x.username === 'keeper').id;
  const W3 = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Newmere', gmAccountId: gm })).id;
  v = await ok('GET', `/api/worlds/${W3}/addons`, T.gm);
  assert.deepEqual(v.addons.filter((x: any) => x.on), []);
});
