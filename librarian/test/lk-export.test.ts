// A LegendKeeper export (.lk) for a LegendKeeper source: every page GM-only at once, players only after the API's own
// permission check, and that check reads no document text the export already has. A fake LegendKeeper counts every call.
// Synthetic data only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { one } from '../src/core/db.ts';
import { detailTick, resetFailures } from '../src/intake/detail.ts';
import { resetAncestorMemo } from '../src/intake/connectors/legendkeeper.ts';
import { lkExportBlocks, parseLkExport } from '../src/intake/connectors/lkexport.ts';
import { depthCounts, resetBuckets } from '../src/intake/tiers.ts';

const cleanups: (() => void)[] = [];
after(() => { for (const c of cleanups) c(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const LK_BASE = 'https://www.legendkeeper.com/api/v3/projects/px';
const T0 = '2026-11-01T10:00:00.000Z';
const T1 = '2026-11-20T10:00:00.000Z';

// r1 open, r2 hidden, r3 closed to members, r4 open with a secret, r5 open but edited after the export was made, r6 under r2 (a hidden folder).
interface Res { id: string; name: string; parentId: string | null; isHidden: boolean; perms: Record<string, number>; text: string; secret?: string; docAt: string; exportAt: string }
const RES: Res[] = [
  { id: 'r1', name: 'Harbour', parentId: null, isHidden: false, perms: { MEMBER: 5 }, text: 'OPENWORDS the harbour has seven piers.', docAt: T0, exportAt: T0 },
  { id: 'r2', name: 'Vault', parentId: null, isHidden: true, perms: { MEMBER: 5 }, text: 'HIDDENWORDS the vault under the temple.', docAt: T0, exportAt: T0 },
  { id: 'r3', name: 'Cult', parentId: null, isHidden: false, perms: { MEMBER: 0 }, text: 'DENIEDWORDS the cult meets on new moons.', docAt: T0, exportAt: T0 },
  { id: 'r4', name: 'Mayor', parentId: null, isHidden: false, perms: { MEMBER: 5 }, text: 'MAYORWORDS the mayor is kind.', secret: 'SECRETWORDS the mayor took the bribe.', docAt: T0, exportAt: T0 },
  { id: 'r5', name: 'Market', parentId: null, isHidden: false, perms: { MEMBER: 5 }, text: 'NEWMARKETWORDS the market moved to the square.', docAt: T1, exportAt: T0 },
  { id: 'r6', name: 'Vault Door', parentId: 'r2', isHidden: false, perms: { MEMBER: 5 }, text: 'DOORWORDS the door is iron.', docAt: T0, exportAt: T0 },
];
const calls = { list: 0, detail: 0, blocks: 0 };
const listItem = (r: Res) => ({ id: r.id, name: r.name, parentId: r.parentId, tags: [], aliases: [], rank: r.id, isHidden: r.isHidden, updatedAt: r.docAt, documents: [{ id: `d-${r.id}`, name: 'Main', type: 'page' }] });
const lkFake = (async (url: any) => {
  const u = new URL(String(url));
  if (!String(url).startsWith(LK_BASE)) return json({ error: 'unexpected ' + url }, 500);
  const p = u.pathname.slice('/api/v3/projects/px'.length);
  if (p === '/resources') { calls.list++; return json({ data: RES.map(listItem), hasMore: false, nextCursor: null }); }
  if (p === '/calendars') return json({ data: [] });
  let m = /^\/resources\/([^/]+)\/docs\/([^/]+)\/blocks$/.exec(p);
  if (m) {
    calls.blocks++;
    const r = RES.find((x) => x.id === m![1])!;
    return json({ blocks: [{ kind: 'paragraph', content: [{ text: r.text }] }, ...(r.secret ? [{ kind: 'secret', children: [{ kind: 'paragraph', content: [{ text: r.secret }] }] }] : [])] });
  }
  m = /^\/resources\/([^/]+)$/.exec(p);
  if (m) {
    calls.detail++;
    const r = RES.find((x) => x.id === m![1]);
    if (!r) return json({ code: 'NOT_FOUND' }, 404);
    return json({ ...listItem(r), permissions: r.perms, ancestors: [], properties: [], documents: [{ id: `d-${r.id}`, name: 'Main', type: 'page', isHidden: false, rank: 'a', updatedAt: r.docAt }] });
  }
  return json({ code: 'NOT_FOUND' }, 404);
}) as typeof fetch;

/** The project as LegendKeeper exports it (ProseMirror), as of the export's own time. */
const pm = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const lkFile = () => zlib.gzipSync(JSON.stringify({
  version: 1, exportId: 'x1', exportedAt: T0, resourceCount: RES.length + 1, hash: 'h',
  resources: [
    ...RES.map((r) => ({
      id: r.id, name: r.name, parentId: r.parentId ?? undefined, isHidden: r.isHidden, pos: r.id, tags: [], aliases: [], properties: [], iconGlyph: 'pin', iconColor: '#000000',
      documents: [{ id: `d-${r.id}`, name: 'Main', type: 'page', isHidden: false, isFirst: true, pos: 'a', updatedAt: r.exportAt, content: { type: 'doc', content: [pm(r.id === 'r5' ? 'OLDMARKETWORDS the market by the gate.' : r.text), ...(r.secret ? [{ type: 'bodiedExtension', attrs: { extensionKey: 'block-secret' }, content: [pm(r.secret)] }] : [])] } }],
    })),
    // A template: never a page.
    { id: 'tpl', name: 'NPC template', parentId: 'templates', isHidden: true, pos: 'z', tags: [], aliases: [], properties: [], documents: [{ id: 'd-tpl', name: 'Main', type: 'page', isHidden: false, isFirst: true, updatedAt: T0, content: { type: 'doc', content: [pm('TEMPLATEWORDS')] } }] },
  ],
}));

async function boot() {
  resetBuckets();
  resetFailures();
  resetAncestorMemo();
  Object.assign(calls, { list: 0, detail: 0, blocks: 0 });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-lkx-'));
  const made = createApp({ noScheduler: true, dataDir, dbFile: path.join(dataDir, 'librarian.db'), fetch: lkFake, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_CRAWL_RATE: '0' } });
  const server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  cleanups.push(() => { server.close(); server.closeAllConnections?.(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, p: string, token: string | null, body?: unknown, raw?: Buffer) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const text = await r.text();
    let j: any = text;
    try { j = JSON.parse(text); } catch { /* text */ }
    return { status: r.status, body: j, text };
  };
  const a = (await call('POST', '/api/setup', null, { username: 'wizard', password: 'correct horse battery' })).body;
  const admin = a.token as string;
  const ok = async (method: string, p: string, body?: unknown, raw?: Buffer) => { const r = await call(method, p, admin, body, raw); assert.ok(r.status < 300, `${method} ${p} -> ${r.status} ${r.text.slice(0, 300)}`); return r.body; };
  const wid = (await ok('POST', '/api/admin/worlds', { name: 'Export World', gmAccountId: a.account.id })).id as string;
  const sid = (await ok('POST', `/api/admin/worlds/${wid}/sources`, { kind: 'legendkeeper-api', name: 'Lore', config: { apiUrl: LK_BASE, apiKey: 'lk_testkey_1234567890' }, defaultVisibility: 'party' })).id as string;
  const inv = await ok('POST', `/api/worlds/${wid}/invites`, { role: 'player' });
  const jess = (await call('POST', '/api/join', null, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).body.token as string;
  const sd = () => ({ db: made.deps.db, library: made.deps.library, dataDir, vaultsDir: null, fetch: lkFake, env: { ALX_CRAWL_RATE: '0' } as Record<string, string | undefined>, mcp: undefined });
  return { ...made, call, ok, admin, wid, sid, jess, sd, dataDir };
}
type B = Awaited<ReturnType<typeof boot>>;
const idOf = (b: B, title: string) => one<any>(b.deps.db, 'SELECT id FROM pages WHERE world_id = ? AND title = ?', b.wid, title)?.id as string;
const textOf = async (b: B, token: string, title: string) => { const r = await b.call('GET', `/api/worlds/${b.wid}/library/pages/${idOf(b, title)}`, token); return r.status === 200 ? JSON.stringify(r.body) : ''; };
const until = async (f: () => boolean, ms = 5000) => { for (let i = 0; i < ms / 20 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };

test('TestLkExport_EveryPageIsTheGmsAtOnceAndNoPlayersUntilTheApiSaysSo', async () => {
  const b = await boot();
  const up = await b.ok('POST', `/api/admin/connections/tiers/${b.sid}/lk-export`, undefined, lkFile());
  assert.equal(up.pages, 6, 'six pages, the template left out');
  assert.equal(up.alreadyRead, 0);
  assert.equal(up.tiers.fetchAll, true, 'every page is read through the API next');
  // The GM has the text at once, with no call for any page's text.
  assert.equal(calls.blocks + calls.detail, 0);
  // Players: nothing yet, not even the open pages: every page is GM-only until the API has been asked.
  assert.equal(one<any>(b.deps.db, "SELECT count(*) AS n FROM pages WHERE world_id = ? AND visibility <> 'gm'", b.wid)!.n, 0);
  assert.equal((b.deps.library.list(b.wid, { accountId: 'p', role: 'player' }) as any[]).length, 0);
  // The GM has the export's text (opening a page also has it checked with the API, which is what makes it the party's).
  assert.ok((await textOf(b, b.admin, 'Harbour')).includes('OPENWORDS'));
  assert.ok((await textOf(b, b.admin, 'Mayor')).includes('SECRETWORDS'));
  assert.equal(idOf(b, 'NPC template'), undefined);

  // The listing the upload started.
  await until(() => !b.deps.jobs.running('crawl', b.wid));
  assert.equal(calls.list, 1);
  // A player opening a page that is still GM-only spends no call and gets nothing.
  const before = calls.detail + calls.blocks;
  assert.equal(await textOf(b, b.jess, 'Market'), '');
  assert.equal(calls.detail + calls.blocks, before);

  // The background reader does the rest.
  for (let i = 0; i < 10 && depthCounts(b.deps.db, b.sid).full < 6; i++) await detailTick(b.sd() as any, { at: Date.now() + i * 120_000 });
  assert.equal(depthCounts(b.deps.db, b.sid).full, 6, 'every page read through the API');
  // One detail call a resource; text only for the page edited since the export.
  assert.equal(calls.blocks, 1, `blocks calls: ${calls.blocks}`);
  assert.ok((await textOf(b, b.admin, 'Market')).includes('NEWMARKETWORDS'), 'the newer text from the API, not the export');

  // Now the API's permissions decide: open pages are the party's, hidden, closed and under-hidden pages are not.
  assert.ok((await textOf(b, b.jess, 'Harbour')).includes('OPENWORDS'));
  assert.ok((await textOf(b, b.jess, 'Market')).includes('NEWMARKETWORDS'));
  const mayor = await textOf(b, b.jess, 'Mayor');
  assert.ok(mayor.includes('MAYORWORDS') && !mayor.includes('SECRETWORDS'), 'the secret block stays the GM\'s');
  for (const t of ['Vault', 'Cult', 'Vault Door']) assert.equal(await textOf(b, b.jess, t), '', `${t} stays GM-only`);

  // The same export again: pages already read keep what the API said.
  const again = await b.ok('POST', `/api/admin/connections/tiers/${b.sid}/lk-export`, undefined, lkFile());
  assert.equal(again.alreadyRead, 6);
  assert.equal(again.pages, 0);
  assert.ok((await textOf(b, b.jess, 'Harbour')).includes('OPENWORDS'));
});

test('TestLkExport_OnlyALegendKeeperExportForALegendKeeperSourceByAnAdmin', async () => {
  const b = await boot();
  assert.equal((await b.call('POST', `/api/admin/connections/tiers/${b.sid}/lk-export`, b.admin, undefined, Buffer.from('not json'))).status, 400);
  assert.equal((await b.call('POST', `/api/admin/connections/tiers/${b.sid}/lk-export`, b.admin, undefined, Buffer.from('{"hello":1}'))).status, 400);
  assert.ok((await b.call('POST', `/api/admin/connections/tiers/${b.sid}/lk-export`, b.jess, undefined, lkFile())).status >= 401);
  const md = await b.ok('POST', `/api/admin/worlds/${b.wid}/sources`, { kind: 'push', name: 'Pushed' });
  assert.equal((await b.call('POST', `/api/admin/connections/tiers/${md.id}/lk-export`, b.admin, undefined, lkFile())).status, 400);
  assert.equal(one<any>(b.deps.db, 'SELECT count(*) AS n FROM pages WHERE world_id = ?', b.wid)!.n, 0);
});

test('TestLkExport_UnknownExportNodesAreDroppedNotShown', () => {
  const blocks = lkExportBlocks({ type: 'doc', content: [pm('KEEP'), { type: 'bodiedExtension', attrs: { extensionKey: 'block-something-new' }, content: [pm('UNKNOWNWORDS')] }, { type: 'strangeNode', content: [pm('STRANGEWORDS')] }] });
  const s = JSON.stringify(blocks);
  assert.ok(s.includes('KEEP'));
  assert.ok(!s.includes('UNKNOWNWORDS') && !s.includes('STRANGEWORDS'), s);
  assert.equal(blocks.filter((x) => x.kind === 'unsupported').length, 2);
  assert.throws(() => parseLkExport(Buffer.from('[]')));
  assert.equal(parseLkExport(lkFile()).resources.length, 7);
});
