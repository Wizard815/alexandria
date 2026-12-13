// BetaV1.5 audit: a source removed without its pages left 587 frozen pages behind, 473 of them shown to players.
// The world page now counts them and removes them on request. Synthetic data only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { one, run } from '../src/core/db.ts';

let server: any;
let base = '';
let tmp = '';
let deps: any;
let admin = '';
let W = '';

async function call(method: string, url: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: `Bearer ${admin}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* text */ }
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${text}`);
  return json;
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-leftovers-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await call('POST', '/api/setup', { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await call('POST', '/api/admin/accounts', { username: 'keeper', password: 'gm password 123' });
  W = (await call('POST', '/api/admin/worlds', { name: 'Leftland', gmAccountId: gm.account.id })).id;
});
after(() => { server?.close(); server?.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestSources_LeftoverPagesOfARemovedSourceAreCountedAndRemoved', async () => {
  for (const sid of ['s_old', 's_new']) run(deps.db, `INSERT INTO sources (id, world_id, kind, name, config, default_visibility) VALUES (?, ?, 'api', ?, '{}', 'party')`, sid, W, sid);
  const page = (sid: string, ext: string, vis: string) => deps.library.saveEntry(W, sid, sid, { externalId: ext, title: `Harbour ${ext}`, visibility: vis, tags: [], blocks: [{ kind: 'paragraph', content: [{ text: `The harbour ${ext}.` }] }] }, null);
  page('s_old', 'a', 'party'); page('s_old', 'b', 'party'); page('s_old', 'c', 'gm');
  const keep = page('s_new', 'a', 'party');
  deps.library.rebuildPlayerCopies(W);
  // Removed the BetaV1.5 way: the source goes, its pages stay.
  await call('DELETE', '/api/admin/sources/s_old');
  let ov = await call('GET', `/api/admin/worlds/${W}/overview`);
  assert.deepEqual(ov.leftovers, { pages: 3, shared: 2, folders: ['s_old'] });

  const out = await call('DELETE', `/api/admin/worlds/${W}/leftovers`);
  assert.equal(out.removed, 3);
  ov = await call('GET', `/api/admin/worlds/${W}/overview`);
  assert.equal(ov.leftovers.pages, 0);
  assert.ok(one<any>(deps.db, 'SELECT 1 AS x FROM pages WHERE id = ?', keep.id), 'the live source keeps its pages');
  assert.equal(one<any>(deps.db, `SELECT COUNT(*) AS n FROM pages WHERE path LIKE 's_old/%'`).n, 0);
});
