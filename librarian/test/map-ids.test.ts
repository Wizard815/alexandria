// GET /map/ids: the maps a world already has (marks, fog, the table screen), so a new device or a reinstalled app gets its
// old map tabs back. Players only learn of maps with a mark they can see.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

let base = '';
let server: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let json: any = null;
  try { json = JSON.parse(t); } catch { json = null; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const api = (p: string) => `/api/worlds/${W}${p}`;
const PIC = 'lib:lf_cave';

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-mapids-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Mapland', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', api('/invites'), T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' });
  T.jess = j.token;
  ID.jess = j.account.id;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });


test('TestMapIds_OldMapsComeBackOnANewDevice', async () => {
  assert.deepEqual((await ok('GET', api('/map/ids'), T.gm)).ids, ['world'], 'a new world has only the default map');
  await ok('POST', api('/map/old-kesh/marks'), T.gm, { kind: 'pin', x: 10, y: 10, label: 'Gate', visibility: 'party' });
  await ok('POST', api('/map/secret-lair/marks'), T.gm, { kind: 'pin', x: 20, y: 20, label: 'Lair', visibility: 'gm' });
  await ok('POST', api('/map/jess-notes/marks'), T.jess, { kind: 'note', x: 30, y: 30, text: 'Mine', visibility: 'me' });
  await ok('PUT', api('/fog/map/dungeon-2/enabled'), T.gm, { pic: 'lib:lf_cave', enabled: true });
  await ok('PUT', api('/fog/table'), T.gm, { mapId: 'arena', pic: 'none' });

  const gm = (await ok('GET', api('/map/ids'), T.gm)).ids;
  for (const m of ['world', 'old-kesh', 'secret-lair', 'jess-notes', 'dungeon-2', 'arena']) assert.ok(gm.includes(m), `the GM gets ${m}: ${gm}`);
  assert.equal(gm[0], 'world');
  assert.equal(new Set(gm).size, gm.length, 'no duplicates');

  const jess = (await ok('GET', api('/map/ids'), T.jess)).ids;
  assert.deepEqual([...jess].sort(), ['jess-notes', 'old-kesh', 'world'], 'a player gets party maps and her own, never the GM-only ones');
});

test('TestMapIds_HiddenMarksDoNotLeakTheMap', async () => {
  const m = await ok('POST', api('/map/hidden-place/marks'), T.gm, { kind: 'pin', x: 5, y: 5, label: 'Not yet', visibility: 'party' });
  await ok('PATCH', api(`/map/hidden-place/marks/${m.id}`), T.gm, { hidden: true });
  assert.ok(!(await ok('GET', api('/map/ids'), T.jess)).ids.includes('hidden-place'));
  assert.ok((await ok('GET', api('/map/ids'), T.gm)).ids.includes('hidden-place'));
});
