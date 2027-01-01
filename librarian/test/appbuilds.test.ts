// App builds hosted by the server (features/appbuilds): the public info, the signed-in list,
// download tickets, fetching the latest GitHub release, and version order.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { compareVersions, newestRelease, platformOf, versionIn } from '../src/features/appbuilds/index.ts';
import { RELEASE, VERSION } from '../src/version.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
let apps = '';
const fakeFetch: { release: any; files: Record<string, string>; calls: string[] } = { release: null, files: {}, calls: [] };

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json: any = null;
  try { json = JSON.parse(buf.toString()); } catch { json = null; }
  return { status: r.status, body: json, buf, headers: r.headers };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${r.buf.toString().slice(0, 200)}`);
  return r.body;
};
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-appbuilds-'));
  apps = path.join(tmp, 'data', 'apps');
  const realFetch = fetch;
  const fake = (async (url: any, init?: any) => {
    const u = String(url);
    if (!u.startsWith('https://')) return realFetch(url, init);
    fakeFetch.calls.push(u);
    if (u.includes('/releases?')) return new Response(JSON.stringify(fakeFetch.release ? [fakeFetch.release] : []), { status: 200 });
    const name = u.split('/').pop()!;
    if (name in fakeFetch.files) return new Response(fakeFetch.files[name], { status: 200 });
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fake, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_APPS_MAX_MB: '1' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  await ok('POST', '/api/admin/accounts', T.admin, { username: 'pat', password: 'player pass 123' });
  // Builds are for people who play here (a guest, or someone in no world, can't send one).
  const pat = (await ok('GET', '/api/admin/accounts', T.admin)).find((a: any) => a.username === 'pat').id;
  await ok('POST', '/api/admin/worlds', T.admin, { name: 'Harbourtown', gmAccountId: pat });
  T.pat = (await ok('POST', '/api/auth/login', undefined, { username: 'pat', password: 'player pass 123' })).token;
});
after(async () => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('AppBuilds_versions: names, platforms and semver order', () => {
  assert.equal(versionIn('Alexandria-AlphaV1-0.2.0-alpha.3-android.apk'), '0.2.0-alpha.3');
  assert.equal(versionIn('Alexandria-1.4.2-windows-x64-setup.exe'), '1.4.2');
  assert.equal(versionIn('Alexandria-AlphaV1-android.apk'), null);
  // A release name is not a version: 1.5.0-beta.2 is called BetaV1.5.2.
  assert.equal(versionIn('Alexandria-BetaV1.5.2-linux-x86_64.tar.gz'), null);
  assert.equal(versionIn('Alexandria-BetaV1.5.2-1.5.0-beta.2-linux-x86_64.tar.gz'), '1.5.0-beta.2');
  assert.equal(versionIn('Alexandria_v1.5.0-beta.2_android.apk'), '1.5.0-beta.2');
  assert.deepEqual(platformOf('Alexandria-AlphaV1-macos-universal.dmg'), { platform: 'macos', arch: 'universal' });
  assert.equal(platformOf('Alexandria-AlphaV1-linux-x86_64.tar.gz')?.platform, 'linux');
  assert.equal(platformOf('notes.txt'), null);
  const sorted = ['1.0.0', '0.1.0-alpha.1', '0.1.0', '0.1.0-alpha.10', '0.1.0-alpha.2', '0.1.0-beta'].sort(compareVersions);
  assert.deepEqual(sorted, ['0.1.0-alpha.1', '0.1.0-alpha.2', '0.1.0-alpha.10', '0.1.0-beta', '0.1.0', '1.0.0']);
  assert.equal(compareVersions(null, '0.0.1'), -1);
});

test('AppBuilds_public: GitHub link when nothing is hosted, overridable', async () => {
  const a = await ok('GET', '/api/apps');
  assert.match(a.downloads, /^https:\/\/github\.com\/.+\/releases$/);
  assert.equal(a.hosted, false);
  assert.ok(a.version && a.release);
  deps.env.ALX_APP_DOWNLOADS = 'https://files.example.com/alexandria/';
  assert.equal((await ok('GET', '/api/apps')).downloads, 'https://files.example.com/alexandria/');
  deps.env.ALX_APP_DOWNLOADS = 'javascript:alert(1)';
  assert.match((await ok('GET', '/api/apps')).downloads, /^https:\/\/github\.com/);
  delete deps.env.ALX_APP_DOWNLOADS;
});

test('AppBuilds_download: signed in only, through a ticket for that one file', async () => {
  fs.mkdirSync(apps, { recursive: true });
  fs.writeFileSync(path.join(apps, 'Alexandria-AlphaV1-0.1.0-android.apk'), 'old apk');
  fs.writeFileSync(path.join(apps, 'Alexandria-AlphaV1-0.2.0-android.apk'), 'new apk');
  fs.writeFileSync(path.join(apps, 'Alexandria-AlphaV1-0.2.0-windows-x64-setup.exe'), 'setup');
  fs.writeFileSync(path.join(apps, 'secrets.txt'), 'not a build');

  assert.equal((await call('GET', '/api/apps/builds')).status, 401);
  const list = await ok('GET', '/api/apps/builds', T.pat);
  assert.deepEqual(list.builds.map((b: any) => b.file), ['Alexandria-AlphaV1-0.2.0-android.apk', 'Alexandria-AlphaV1-0.1.0-android.apk', 'Alexandria-AlphaV1-0.2.0-windows-x64-setup.exe']);
  assert.equal(list.latest.android.version, '0.2.0');
  assert.equal(list.latest.android.sha256, sha('new apk'));
  assert.equal((await ok('GET', '/api/apps')).hosted, true);

  assert.equal((await call('POST', '/api/apps/builds/secrets.txt/ticket', T.pat)).status, 404);
  assert.equal((await call('POST', '/api/apps/builds/..%2Fsecrets.txt/ticket', T.pat)).status, 404);
  const t = await ok('POST', '/api/apps/builds/Alexandria-AlphaV1-0.2.0-android.apk/ticket', T.pat);
  assert.equal(t.sha256, sha('new apk'));
  const got = await call('GET', t.url);
  assert.equal(got.status, 200);
  assert.equal(got.buf.toString(), 'new apk');
  assert.equal(got.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.match(got.headers.get('content-disposition') ?? '', /attachment/);
  assert.equal((await call('GET', '/api/apps/file/Alexandria-AlphaV1-0.2.0-windows-x64-setup.exe?t=' + t.ticket)).status, 401, 'a ticket opens only its own file');
  assert.equal((await call('GET', '/api/apps/file/Alexandria-AlphaV1-0.2.0-android.apk')).status, 401, 'no ticket, no file');
  assert.equal((await call('GET', '/api/apps/file/Alexandria-AlphaV1-0.2.0-android.apk?t=nope')).status, 401);

  const key = await ok('POST', '/api/keys', T.admin, { scope: 'admin', label: 'k' });
  assert.equal((await call('POST', '/api/apps/builds/Alexandria-AlphaV1-0.2.0-android.apk/ticket', key.key)).status, 403, 'keys make no download links');
});

test('AppBuilds_fetch: the latest GitHub release replaces older builds', async () => {
  fakeFetch.release = {
    tag_name: 'v0.3.0-alpha.1', name: 'Alexandria BetaV2',
    assets: [
      { name: 'Alexandria-BetaV2-android.apk', size: 9, browser_download_url: 'https://github.com/x/releases/download/v0.3.0-alpha.1/Alexandria-BetaV2-android.apk' },
      { name: 'Alexandria-BetaV2-linux-x86_64.tar.gz', size: 7, browser_download_url: 'https://github.com/x/releases/download/v0.3.0-alpha.1/Alexandria-BetaV2-linux-x86_64.tar.gz' },
      { name: 'checksums.txt', size: 1, browser_download_url: 'https://github.com/x/checksums.txt' },
    ],
  };
  fakeFetch.files = { 'Alexandria-BetaV2-android.apk': 'apk v0.3', 'Alexandria-BetaV2-linux-x86_64.tar.gz': 'tarball' };
  assert.equal((await call('POST', '/api/admin/apps/fetch', T.pat)).status, 403);
  const started = await call('POST', '/api/admin/apps/fetch', T.admin);
  assert.equal(started.status, 202);
  let st: any;
  for (let i = 0; i < 50; i++) { st = await ok('GET', '/api/admin/apps', T.admin); if (!st.fetch.running) break; await new Promise((r) => setTimeout(r, 50)); }
  assert.equal(st.fetch.error, null);
  assert.deepEqual(st.fetch.files.sort(), ['Alexandria-BetaV2-android.apk', 'Alexandria-BetaV2-linux-x86_64.tar.gz']);
  assert.ok(!fakeFetch.calls.some((u) => u.endsWith('checksums.txt')), 'only app files are copied');
  const list = await ok('GET', '/api/apps/builds', T.pat);
  assert.deepEqual(list.builds.filter((b: any) => b.platform === 'android').map((b: any) => b.file), ['Alexandria-BetaV2-android.apk'], 'older APKs are replaced');
  assert.equal(list.latest.android.version, '0.3.0-alpha.1', 'the version comes from the release tag');
  assert.equal(list.latest.android.release, 'BetaV2');
  assert.equal(list.latest.windows.file, 'Alexandria-AlphaV1-0.2.0-windows-x64-setup.exe', 'a platform the release lacks keeps its build');

  assert.equal((await call('DELETE', '/api/admin/apps/Alexandria-BetaV2-linux-x86_64.tar.gz', T.admin)).status, 200);
  assert.ok(!fs.existsSync(path.join(apps, 'Alexandria-BetaV2-linux-x86_64.tar.gz')));

  // A newer build someone uploaded is not replaced by an older release.
  assert.equal((await put('Alexandria-0.3.5-android.apk', 'newer', T.admin)).status, 201);
  await ok('POST', '/api/admin/apps/fetch', T.admin);
  for (let i = 0; i < 50; i++) { st = await ok('GET', '/api/admin/apps', T.admin); if (!st.fetch.running) break; await new Promise((r) => setTimeout(r, 50)); }
  assert.equal((await ok('GET', '/api/apps/builds', T.pat)).latest.android.file, 'Alexandria-0.3.5-android.apk');
  await ok('DELETE', '/api/admin/apps/Alexandria-0.3.5-android.apk', T.admin);

  fakeFetch.release = null;
  await ok('POST', '/api/admin/apps/fetch', T.admin);
  for (let i = 0; i < 50; i++) { st = await ok('GET', '/api/admin/apps', T.admin); if (!st.fetch.running) break; await new Promise((r) => setTimeout(r, 50)); }
  assert.match(st.fetch.error, /no release with app files yet/);
});

test('AppBuilds_newestRelease: a beta server finds betas, a finished one does not, and the highest version wins', () => {
  const rel = (tag: string, more: object = {}) => ({ tag_name: tag, prerelease: tag.includes('-'), assets: [{ name: 'Alexandria-macos-universal.dmg' }], ...more });
  const list = [rel('v1.4.0'), rel('v1.5.0-beta.10'), rel('v1.5.0-beta.9'), rel('v2.0.0', { draft: true }), rel('v1.9.0', { assets: [{ name: 'catalog.json' }] })];
  assert.equal(newestRelease(list, true).tag_name, 'v1.5.0-beta.10');
  assert.equal(newestRelease(list, false).tag_name, 'v1.4.0');
  assert.equal(newestRelease({ message: 'rate limited' }, true), null);
});

const put = async (file: string, data: Buffer | string, token?: string, q = '') => {
  const r = await fetch(`${base}/api/admin/apps/${file}${q}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: data });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test('AppBuilds_upload: an admin uploads a build from any computer, the apps see it', async () => {
  assert.equal((await put('Alexandria-0.4.0-macos-universal.dmg', 'dmg', T.pat)).status, 403, 'not for players');
  const key = await ok('POST', '/api/keys', T.admin, { scope: 'admin', label: 'uploader' });
  assert.equal((await put('Alexandria-0.4.0-macos-universal.dmg', 'dmg', key.key)).status, 403, 'not with a key');
  assert.equal((await put('notes.txt', 'x', T.admin)).status, 400, 'only app files');
  assert.equal((await put('..%2Fescape.apk', 'x', T.admin)).status, 400, 'a name never leaves the folder');
  assert.equal((await put('Alexandria-macos-universal.dmg', 'x', T.admin)).status, 400, 'a version is needed');
  assert.equal((await put('Alexandria-0.4.0-android.apk', '', T.admin)).status, 400, 'not empty');
  assert.equal((await put('Alexandria-0.4.0-android.apk', Buffer.alloc(1048577), T.admin)).status, 413, 'ALX_APPS_MAX_MB');
  assert.ok(!fs.readdirSync(apps).some((f) => f.endsWith('.part')), 'a refused upload leaves nothing behind');

  const up = await put('Alexandria-macos-universal.dmg', 'mac build', T.admin, '?version=0.4.0');
  assert.equal(up.status, 201);
  assert.equal(up.body.build.version, '0.4.0');
  assert.equal(up.body.build.sha256, sha('mac build'));
  let list = await ok('GET', '/api/apps/builds', T.pat);
  assert.equal(list.latest.macos.file, 'Alexandria-macos-universal.dmg');
  const t = await ok('POST', '/api/apps/builds/Alexandria-macos-universal.dmg/ticket', T.pat);
  assert.equal((await call('GET', t.url)).buf.toString(), 'mac build', 'players download what the admin uploaded');

  const before = list.builds.filter((b: any) => b.platform === 'android').length;
  assert.ok(before >= 1);
  const apk = await put('Alexandria-0.5.0-android.apk', 'apk 0.5', T.admin, '?replace=1');
  assert.equal(apk.status, 201);
  assert.ok(apk.body.removed.length >= 1, 'replace=1 removes older builds of the platform');
  list = await ok('GET', '/api/apps/builds', T.pat);
  assert.deepEqual(list.builds.filter((b: any) => b.platform === 'android').map((b: any) => b.file), ['Alexandria-0.5.0-android.apk']);
  assert.equal(list.latest.macos.file, 'Alexandria-macos-universal.dmg', 'other platforms are left alone');
});

test('AppBuilds_source: no Mac build, a player builds it from source, the admin approves, the next Mac updates', async () => {
  const mac = `Alexandria-${RELEASE}-${VERSION}-macos-universal.dmg`;
  let list = await ok('GET', '/api/apps/builds', T.pat);
  assert.ok(list.source.platforms.includes('macos'), 'an older (or no) Mac build: macOS can be built from source');
  assert.equal(list.source.version, VERSION);
  assert.deepEqual(list.source.pending, []);

  assert.equal((await call('POST', '/api/apps/source/windows/ticket', T.pat)).status, 400, 'only macOS and Linux');
  assert.equal((await call('POST', '/api/apps/source/macos/ticket')).status, 401, 'signed in only');
  const t = await ok('POST', '/api/apps/source/macos/ticket', T.pat);
  assert.match(t.script, /^\/api\/apps\/source\/build\.sh\?t=/);

  const script = await call('GET', t.script);
  assert.equal(script.status, 200);
  const text = script.buf.toString();
  const ticket = new URL(base + t.script).searchParams.get('t')!;
  assert.ok(text.startsWith('#!/usr/bin/env bash'));
  assert.ok(text.includes(`AUTH='t=${ticket}'`) && text.includes(`VERSION='${VERSION}'`) && text.includes(`PLATFORM='macos'`));
  assert.ok(text.includes(`/tar.gz/refs/tags/v${VERSION}'`) && text.includes('/tar.gz/refs/heads/main'), 'the tag first, then main');
  assert.ok(!/__[A-Z]+__/.test(text.replaceAll(ticket, '')), 'every placeholder is filled'); // a random ticket can hold "__" itself
  assert.equal((await call('GET', '/api/apps/source/build.sh?t=nope')).status, 401);

  const up = (file: string, data: string, q = ticket) => fetch(`${base}/api/apps/source/upload/${file}?t=${q}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: data }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  assert.equal((await up(`Alexandria-${VERSION}-android.apk`, 'x')).status, 400, 'a macOS link takes a macOS build only');
  assert.equal((await up('Alexandria-0.0.1-macos-universal.dmg', 'x')).status, 400, "only the server's own version");
  assert.equal((await up(mac, 'x', 'nope')).status, 401);
  const done = await up(mac, 'mac from source');
  assert.equal(done.status, 201);
  assert.equal(done.body.pending, true, "a player's build waits for an admin");
  assert.equal((await up(mac, 'again')).status, 401, 'the link works once');
  const t2 = new URL(base + (await ok('POST', '/api/apps/source/macos/ticket', T.pat)).script).searchParams.get('t')!;
  assert.equal((await up(mac, 'swapped', t2)).status, 409, 'the build an admin looks at is not swapped');
  assert.equal((await call('GET', t.script)).status, 401, 'a used link no longer gives out the script');

  list = await ok('GET', '/api/apps/builds', T.pat);
  assert.notEqual(list.latest.macos?.file, mac, 'never offered to the apps before the OK');
  assert.deepEqual(list.source.pending, ['macos'], 'others see one is waiting, so nobody builds it twice');
  const adm = await ok('GET', '/api/admin/apps', T.admin);
  assert.equal(adm.pending.length, 1);
  assert.equal(adm.pending[0].by, 'pat');
  assert.equal(adm.pending[0].sha256, sha('mac from source'));
  assert.equal((await call('POST', `/api/admin/apps/pending/${mac}/approve`, T.pat)).status, 403, 'admins only');

  const ap = await ok('POST', `/api/admin/apps/pending/${mac}/approve`, T.admin);
  assert.equal(ap.build.version, VERSION);
  assert.equal(ap.build.by, 'pat');
  assert.deepEqual(ap.removed, [], 'the older Mac build stays, to go back to');
  list = await ok('GET', '/api/apps/builds', T.pat);
  assert.equal(list.latest.macos.file, mac, 'the next Mac person updates from it');
  assert.ok(!list.source.platforms.includes('macos'), 'nothing left to build');
  assert.deepEqual((await ok('GET', '/api/admin/apps', T.admin)).pending, []);
  const dl = await ok('POST', `/api/apps/builds/${mac}/ticket`, T.pat);
  assert.equal((await call('GET', dl.url)).buf.toString(), 'mac from source');

  assert.equal((await call('POST', '/api/apps/source/macos/ticket', T.pat)).status, 409, 'built once: nobody replaces it this way');

  // A rejected build is thrown away.
  assert.equal((await ok('GET', '/api/admin/apps', T.admin)).review, true);
  const pt = await ok('POST', '/api/apps/source/linux/ticket', T.pat);
  await up(`Alexandria-${VERSION}-linux-arm64.tar.gz`, 'other', new URL(base + pt.script).searchParams.get('t')!);
  assert.equal((await ok('GET', '/api/admin/apps', T.admin)).pending.length, 1);
  await ok('DELETE', `/api/admin/apps/pending/Alexandria-${VERSION}-linux-arm64.tar.gz`, T.admin);
  assert.deepEqual((await ok('GET', '/api/admin/apps', T.admin)).pending, []);

  // A server can offer a player's build to everyone at once, and the build it replaces stays so the
  // apps can go back to it.
  deps.env.ALX_APPS_REVIEW_BUILDS = '0';
  const old = 'Alexandria-0.3.0-linux-x86_64.tar.gz';
  assert.equal((await put('Alexandria-0.2.0-linux-x86_64.tar.gz', 'linux 0.2', T.admin)).status, 201);
  assert.equal((await put(old, 'linux 0.3', T.admin)).status, 201);
  const dt = await ok('POST', '/api/apps/source/linux/ticket', T.pat);
  const lin = `Alexandria-${RELEASE}-${VERSION}-linux-x86_64.tar.gz`;
  const live = await up(lin, 'linux from source', new URL(base + dt.script).searchParams.get('t')!);
  assert.equal(live.body.pending, false);
  const all = await ok('GET', '/api/apps/builds', T.pat);
  assert.equal(all.latest.linux.file, lin);
  assert.equal(all.latest.linux.by, 'pat', 'it says who built it');
  assert.deepEqual(all.builds.filter((b: any) => b.platform === 'linux').map((b: any) => b.file), [lin, old], 'the one before stays to go back to; older ones go');

  // An admin's own build never waits, even when the server holds players' builds.
  delete deps.env.ALX_APPS_REVIEW_BUILDS;
  await ok('DELETE', `/api/admin/apps/${lin}`, T.admin);
  const at = await ok('POST', '/api/apps/source/linux/ticket', T.admin);
  assert.equal((await up(lin, 'admin linux', new URL(base + at.script).searchParams.get('t')!)).body.pending, false);
});

test('AppBuilds_updater: the Mac updater file downloads the build, builds when there is none, and can be revoked', async () => {
  assert.equal((await call('POST', '/api/apps/source/windows/updater', T.pat)).status, 400);
  const made = await ok('POST', '/api/apps/source/macos/updater', T.pat);
  assert.match(made.key, /^alx_upd_/);
  const k = encodeURIComponent(made.key);

  const file = await call('GET', `/api/apps/source/updater.command?k=${k}&s=${encodeURIComponent('http://192.168.1.5:8090')}`);
  assert.equal(file.status, 200);
  const text = file.buf.toString();
  assert.ok(text.startsWith('#!/bin/bash') && text.includes(`curl -fsSL 'http://192.168.1.5:8090/api/apps/source/run.sh?k=${made.key}' | bash -s -- 'http://192.168.1.5:8090'`));
  assert.equal((await call('GET', `/api/apps/source/updater.command?k=${k}&s=${encodeURIComponent("http://x'; rm -rf ~; '")}`)).status, 400, 'a server address cannot break out of the file');
  const zip = await call('GET', `/api/apps/source/updater.zip?k=${k}&s=${encodeURIComponent('https://table.example')}`);
  assert.equal(zip.buf.readUInt32LE(0), 0x04034b50, 'a zip');
  assert.ok(zip.buf.includes(Buffer.from('Update Alexandria.command')));
  const cd = zip.buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.equal((zip.buf.readUInt32LE(cd + 38) >>> 16) & 0o777, 0o755, 'it keeps its run permission');

  const run = await call('GET', `/api/apps/source/run.sh?k=${k}`);
  assert.ok(run.buf.toString().includes(`AUTH='k=${made.key}'`) && run.buf.toString().includes(`PLATFORM='macos'`));

  // The server has a Mac build of its version (the source test made one): the updater downloads it.
  let latest = (await call('GET', `/api/apps/source/latest?k=${k}`)).buf.toString();
  const kv = Object.fromEntries(latest.trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
  assert.equal(kv.VERSION, VERSION);
  assert.equal(kv.FILE, `Alexandria-${RELEASE}-${VERSION}-macos-universal.dmg`);
  assert.equal((await call('GET', kv.URL)).buf.toString(), 'mac from source', 'its download link works without signing in');
  assert.equal(kv.SHA, sha('mac from source'));
  assert.equal((await fetch(`${base}/api/apps/source/upload/${kv.FILE}?k=${k}`, { method: 'PUT', body: 'x' })).status, 409, 'it never replaces a build of this version');

  // No Mac build: the updater gets no FILE, so it builds, and its upload waits for the admin.
  await ok('DELETE', `/api/admin/apps/${kv.FILE}`, T.admin);
  for (const b of (await ok('GET', '/api/apps/builds', T.pat)).builds.filter((x: any) => x.platform === 'macos' && x.version === VERSION)) await ok('DELETE', `/api/admin/apps/${b.file}`, T.admin);
  latest = (await call('GET', `/api/apps/source/latest?k=${k}`)).buf.toString();
  assert.ok(!latest.includes('FILE='));
  const upd = await fetch(`${base}/api/apps/source/upload/${kv.FILE}?k=${k}`, { method: 'PUT', body: 'mac by updater' });
  assert.equal(upd.status, 201);
  assert.notEqual((await ok('GET', '/api/apps/builds', T.pat)).latest.macos?.file, kv.FILE);
  await ok('POST', `/api/admin/apps/pending/${kv.FILE}/approve`, T.admin);
  assert.equal((await ok('GET', '/api/apps/builds', T.pat)).latest.macos.by, 'pat');

  // A new updater turns off the old one; an admin can revoke one.
  const again = await ok('POST', '/api/apps/source/macos/updater', T.pat);
  assert.equal((await call('GET', `/api/apps/source/run.sh?k=${k}`)).status, 401, 'the old file stops working');
  const list = (await ok('GET', '/api/admin/apps', T.admin)).updaters;
  assert.equal(list.length, 1);
  assert.ok(!('hash' in list[0]), 'the key hash is never shown');
  await ok('DELETE', `/api/admin/apps/updaters/${list[0].id}`, T.admin);
  assert.equal((await call('GET', `/api/apps/source/latest?k=${encodeURIComponent(again.key)}`)).status, 401);
});

test('AppBuilds_cancelled: a download that is cancelled does not leave the build open on the server', { skip: !fs.existsSync('/proc/self/fd') }, async () => {
  const file = 'Alexandria-0.0.1-android-cancelled.apk';
  const abs = path.join(apps, file);
  fs.mkdirSync(apps, { recursive: true });
  fs.writeFileSync(abs, Buffer.alloc(20_000_000));
  const open = () => fs.readdirSync('/proc/self/fd').filter((f) => { try { return fs.readlinkSync(`/proc/self/fd/${f}`) === fs.realpathSync(abs); } catch { return false; } }).length;
  const t = await ok('POST', `/api/apps/builds/${file}/ticket`, T.pat);
  await new Promise<void>((done) => { const q = http.get(base + t.url, (r) => r.once('data', () => { q.destroy(); done(); })); q.on('error', () => { /* cut on purpose */ }); });
  for (let i = 0; i < 50 && open(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(open(), 0);
  fs.rmSync(abs);
});
