// The leak crawler (docs/SECURITY.md). One world with a unique marker at every
// secret spot; then every route, live event, MCP tool, search and file is read
// as each kind of viewer, and a recording fake stands in for every model.
//
//   1. GM-only, broker and classified markers never reach a player.
//   2. A player's private marker never reaches another player or the GM.
//   3. The party chat marker never reaches the GM.
//   4. A classified marker never reaches any model request or MCP response.
//
// Routes are found by walking the Express router stack, so a new route is
// crawled with no change here. A new secret is covered by adding a marker in
// security-world.ts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { all, one } from '../src/core/db.ts';
import { toolsFor } from '../src/routes/mcpServer.ts';
import { mintTicket } from '../src/core/ticket.ts';
import {
  EventTap, MODEL_ENV, MODEL_HOST, baseOf, hay, markersIn, noteRead, readBy, classifiedIn, client, fakeModels, leaksFor, listRoutes, markers, recordMounts, tok, txt,
  type Marker, type RouteDef, type Who,
} from './security-kit.ts';
import { KANKA_WORLD, makeAccounts, seedContent, type Seed } from './security-world.ts';
import { fakeKanka } from './sourcekeys-fake.ts';

recordMounts();

let server: any;
let tmp = '';
let deps: any;
let S: Seed;
let routes: RouteDef[] = [];
const taps: Record<string, EventTap> = {};
const models = fakeModels(fetch);
const kanka = fakeKanka(models.fetch, KANKA_WORLD);
const http = client(() => baseOf(server));
const { call } = http;
const CALLER_MODEL = { 'X-Alexandria-Caller': 'model' };

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-sec-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: kanka.fetch, env: { ...MODEL_ENV, ALX_RATE_LIMIT: '0', ALX_CRAWL_RATE: '0' } });
  deps = made.deps;
  routes = listRoutes(made.app);
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const h = { ...http, deps };
  S = await makeAccounts(h);
  // Live streams are open before anything is seeded, so every event of the seeding is captured.
  for (const who of ['gm', 'jess', 'tom', 'guest'] as const) taps[who] = new EventTap(`${baseOf(server)}/api/worlds/${S.W}/events`, S.T[who]);
  await new Promise((r) => setTimeout(r, 100));
  await seedContent(h, S);
  await new Promise((r) => setTimeout(r, 150));
});

after(async () => {
  for (const t of Object.values(taps)) await t.close();
  server?.close();
  server?.closeAllConnections?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---- the crawler ---------------------------------------------------------------------------------

const SPEC: Record<string, string> = {
  'library:id': 'SELECT id FROM pages WHERE world_id = ? UNION SELECT path FROM pages WHERE world_id = ?',
  'requests:id': 'SELECT id FROM requests WHERE world_id = ?',
  'messages:tid': 'SELECT id FROM threads WHERE world_id = ?',
  'quick-events:eid': 'SELECT id FROM quick_events WHERE world_id = ?',
  'calendar:sid': 'SELECT id FROM cal_sessions WHERE world_id = ?',
  'calendar:rid': 'SELECT id FROM cal_reschedules',
  'live:cid': 'SELECT id FROM combatants WHERE world_id = ?',
  'inventory:iid': 'SELECT id FROM items WHERE world_id = ?',
  'inventory:uid': 'SELECT id FROM uploads WHERE world_id = ?',
  'inventory:rid': 'SELECT id FROM coin_requests WHERE world_id = ?',
  'map:mapId': "SELECT 'world'",
  'map:mid': 'SELECT id FROM map_marks WHERE world_id = ?',
  '*:aid': 'SELECT account_id FROM members WHERE world_id = ?',
  '*:pid': 'SELECT id FROM people WHERE world_id = ?',
  '*:bid': 'SELECT id FROM profile_blocks WHERE world_id = ?',
  'whiteboard:v': 'SELECT 1 UNION SELECT 2',
  'broker:id': 'SELECT id FROM broker_requests WHERE world_id = ?',
  'broker:nid': 'SELECT id FROM broker_notes WHERE world_id = ?',
  'broker:pid': 'SELECT id FROM pages WHERE world_id = ?',
  'broker:oid': 'SELECT id FROM broker_offers WHERE world_id = ?',
  'approvals:id': 'SELECT id FROM item_changes WHERE world_id = ?',
  'agent:id': 'SELECT id FROM agent_chats WHERE world_id = ? UNION SELECT id FROM agent_actions WHERE world_id = ?',
  'agent:pageId': 'SELECT id FROM pages WHERE world_id = ?',
  'audio:sid': 'SELECT id FROM audio_sessions WHERE world_id = ?',
  'audio:id': 'SELECT id FROM audio_mics WHERE world_id = ? UNION SELECT id FROM audio_lines WHERE world_id = ?',
  'clock:id': 'SELECT id FROM clock_events WHERE world_id = ? UNION SELECT id FROM clock_log WHERE world_id = ? UNION SELECT id FROM clock_someday WHERE world_id = ?',
  'intake:sid': 'SELECT id FROM sources WHERE world_id = ?',
  'intake:kid': 'SELECT id FROM intake_keys WHERE world_id = ?',
  'files:fid': 'SELECT id FROM libfiles_files WHERE world_id = ?',
  'itemcards:itemId': 'SELECT id FROM items WHERE world_id = ?',
  'sculpt:id': 'SELECT id FROM sculpt_templates WHERE world_id = ?',
  'sessionchat:mid': 'SELECT id FROM sessionchat_messages WHERE world_id = ?',
  'sessionchat:tid': 'SELECT id FROM sessionchat_trades WHERE world_id = ?',
  'sessionlog:id': 'SELECT id FROM sessionlog_drafts WHERE world_id = ? UNION SELECT id FROM sessionlog_entries WHERE world_id = ?',
  'sound:id': 'SELECT id FROM sound_scenes WHERE world_id = ? UNION SELECT id FROM sound_pads WHERE world_id = ?',
  'source-keys:id': 'SELECT id FROM sourcekeys_keys WHERE world_id = ?',
  'source-keys:eid': 'SELECT id FROM sourcekeys_escalations WHERE world_id = ?',
  'stage:cid': 'SELECT id FROM stage_cards WHERE world_id = ?',
  'stage:uid': 'SELECT id FROM stage_images WHERE world_id = ?',
  'voice:id': 'SELECT id FROM voice_presets WHERE world_id = ?',
  'shop:sid': 'SELECT id FROM shops WHERE world_id = ?',
  'shop:stid': 'SELECT id FROM shop_stock WHERE world_id = ?',
  'shop:iid': 'SELECT id FROM shop_items WHERE world_id = ? LIMIT 20',
  'shop:oid': 'SELECT id FROM shop_orders WHERE world_id = ?',
  'shop:tid': 'SELECT id FROM shop_towns WHERE world_id = ?',
  'shop:did': 'SELECT id FROM shop_deals WHERE world_id = ?',
  'shop:aid': "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'",
  'worldlore:id': "SELECT id FROM pages WHERE world_id = ? AND path LIKE 'WorldLore/%'",
  'spells:id': "SELECT id FROM spells_custom WHERE world_id = ? UNION SELECT 'srd:fireball' UNION SELECT 'srd:fire-bolt' UNION SELECT 'srd:scorching-ray'",
  'spells:sid': 'SELECT spell_id FROM spells_known WHERE world_id = ?',
  'spells:rid': 'SELECT id FROM spells_recipes WHERE world_id = ?',
  'spells:lid': 'SELECT id FROM spells_learn WHERE world_id = ?',
  'tavern:tid': 'SELECT id FROM tavern_tables WHERE world_id = ?',
  'tavern:nid': 'SELECT id FROM tavern_npcs WHERE world_id = ?',
  'tavern:gid': "SELECT id FROM tavern_games WHERE world_id = ? UNION SELECT 'kings-gambit'",
  'tavern:sid': "SELECT 's1' UNION SELECT 's2' UNION SELECT 's3'",
  'tavern:askId': 'SELECT id FROM tavern_asks WHERE world_id = ?',
  'handwriting:id': 'SELECT id FROM handwriting_docs WHERE world_id = ?',
  'handwriting:n': 'SELECT 1 UNION SELECT 2',
  'handwriting:sid': 'SELECT id FROM handwriting_sources WHERE world_id = ?',
  '*:kind': "SELECT 'music' UNION SELECT 'ambience' UNION SELECT 'sfx'",
  '*:channel': "SELECT 'table' UNION SELECT 'party'",
  '*:source': "SELECT 'library' UNION SELECT 'x'",
};

/** Real ids for a path parameter, plus one that does not exist. */
function pool(ns: string, param: string): string[] {
  const sql = SPEC[`${ns}:${param}`] ?? SPEC[`*:${param}`];
  if (!sql) return ['x'];
  try {
    const n = (sql.match(/\?/g) ?? []).length;
    const rows = all<any>(deps.db, sql, ...Array(n).fill(S.W));
    return [...new Set([...rows.map((r) => String(Object.values(r)[0])), 'x'])].slice(0, 120);
  } catch { return ['x']; }
}

/** Query strings a route takes (the crawl asks each way, and without any). */
function queries(p: string): string[] {
  const words = ['harbour', 'vault', 'council', 'smuggler', 'lighthouse', 'zqx', 'secret', 'Ambusher', 'Goblin', 'Odda', 'classified'];
  const owners = ['me', 'party', S.ID.jess, S.ID.tom, S.ID.gm].map((o) => `?owner=${o}`);
  if (/\/(inventory|live\/ledger)\/?$/.test(p)) return owners;
  if (/\/files\/?$/.test(p)) return [...S.ids.page.slice(0, 40).map((x) => `?page=${encodeURIComponent(x)}`), '?page=x'];
  if (/\/library\/search$/.test(p)) return words.flatMap((w) => [`?q=${w}`, `?q=${w}&semantic=1`]);
  if (/\/search\/?$/.test(p)) return words.map((w) => `?q=${w}&kinds=page,person,term,transcript,log,item&limit=50`);
  if (/\/(modules\/terms|modules\/rules\/search)$/.test(p)) return words.map((w) => `?q=${w}`);
  if (/\/broker\/quote$/.test(p)) return words.map((w) => `?question=${w}%20and%20the%20${w}&length=full`);
  if (/\/sessionchat\/chat\/:channel$/.test(p)) return all<any>(deps.db, 'SELECT id FROM sessionchat_sessions WHERE world_id = ?', S.W).map((x) => `?session=${x.id}`);
  if (/\/agent\/transcript$/.test(p)) return [...words.map((w) => `?q=${w}`), '?session=ses_crawl'];
  if (/\/audio\/sessions\/:sid\/lines$/.test(p)) return ['?since=1970-01-01'];
  if (/\/source-keys\/lookup$/.test(p)) return ['?q=Backstory', '?q=Blanket', '?q=Harbour', '?q=ZQX'];
  if (/\/minerva\/page$/.test(p)) return all<any>(deps.db, `SELECT path FROM pages WHERE world_id = ? AND path LIKE 'Minerva/%'`, S.W).map((r) => `?rel=${encodeURIComponent(String(r.path).slice(8))}`);
  if (/\/minerva\/(context|who)$/.test(p)) return ['harbour', 'Jessamine', 'Tomas', 'jess', 'smuggler', 'Harbour Warden', 'Who rang the sunken bell?'].flatMap((x) => [`?who=${encodeURIComponent(x)}&name=${encodeURIComponent(x)}`]);
  if (/\/spells\/list$/.test(p)) return ['?full=1&limit=500', '?known=1&full=1', '?public=0&full=1&limit=500', '?q=zqx&text=1&full=1'];
  if (/\/spells\/(codex|log)$/.test(p)) return [S.ID.jess, S.ID.tom].map((a) => `?account=${a}`);
  // Every board by name: the GM's, the party's, each player's (a player asking for another's must be refused).
  if (/\/clueboard\/?$/.test(p)) return ['gm', 'party', 'me', S.ID.jess, S.ID.tom, S.ID.gm].map((b) => `?board=${b}`);
  if (/\/quickgen\/items$/.test(p)) return ['?rarity=rare&count=30', '?type=weapon&count=30'];
  return [];
}

/** Concrete URLs for a route: every real id of each parameter. */
function urlsFor(r: RouteDef, world = S.W): string[] {
  const m = /^\/api\/worlds\/:world\/([^/]*)/.exec(r.path);
  const ns = m ? m[1] : '';
  let out = [r.path.replace(':world', world)];
  for (const param of [...new Set([...r.path.matchAll(/:(\w+)/g)].map((x) => x[1]))].filter((p) => p !== 'world')) {
    const vals = pool(ns, param);
    out = out.flatMap((u) => vals.map((v) => u.replaceAll(`:${param}`, encodeURIComponent(v)))).slice(0, 400);
  }
  return r.method === 'GET' ? out.flatMap((u) => [u, ...queries(r.path).map((q) => u + q)]) : out;
}

const PUBLIC_GET = [/^\/health$/, /^\/api\/setup$/, /^\/api\/admin-auth\/status$/, /^\/api\/media\//];
const SKIP_GET = [/\/events$/]; // live stream: read separately
const isAdminPath = (p: string) => /^\/api\/admin(-auth)?(\/|$)/.test(p);

interface Who2 { who: Who; token: string; label: string; headers?: Record<string, string> }
const viewers = (): Who2[] => [
  { who: 'jess', token: S.T.jess, label: 'jess session' },
  { who: 'jess', token: S.K.jessRead, label: 'jess read key' },
  { who: 'tom', token: S.T.tom, label: 'tom session' },
  { who: 'tom', token: S.K.tomRead, label: 'tom read key' },
  { who: 'guest', token: S.T.guest, label: 'guest session' },
  { who: 'guest', token: S.K.guestRead, label: 'guest read key' },
];

const ticketsIn = (text: string): string[] => [...text.matchAll(/\/api\/media\/(?:stage|sound|voice|intake|libfile)\/([\w.-]+)/g)].map((m) => m[1]);
const ticketOwner = (t: string): string | null => { try { return JSON.parse(Buffer.from(t.split('.')[0], 'base64url').toString()).a ?? null; } catch { return null; } };

interface CrawlResult { leaks: string[]; requests: number; reached: Set<string> }

/** GET every route as one viewer and report markers that viewer must not see. */
async function crawlGets(v: Who2, check: (text: string) => Marker[] = (t) => leaksFor(v.who, t)): Promise<CrawlResult> {
  const out: CrawlResult = { leaks: [], requests: 0, reached: new Set() };
  const own = v.who === 'gm' ? S.ID.gm : S.ID[v.who as 'jess' | 'tom' | 'guest'];
  for (const r of routes.filter((x) => x.method === 'GET' && !SKIP_GET.some((re) => re.test(x.path)))) {
    for (const url of urlsFor(r)) {
      const res = await call('GET', url, v.token, undefined, v.headers);
      out.requests++;
      out.reached.add(`${r.method} ${r.path}`);
      if (!v.headers) noteRead(v.who, res.text);
      for (const m of check(res.text)) out.leaks.push(`${v.label}: GET ${url} (${res.status}) leaked "${m.id}" (${m.where})`);
      for (const t of ticketsIn(res.text)) if (ticketOwner(t) !== own) out.leaks.push(`${v.label}: GET ${url} handed out a media ticket made for another account`);
    }
  }
  return out;
}

const report = (leaks: string[]) => assert.equal(leaks.length, 0, `\n${[...new Set(leaks)].slice(0, 40).join('\n')}${leaks.length > 40 ? `\n... and ${leaks.length - 40} more` : ''}`);

// ---- the tests ---------------------------------------------------------------------------------------

test('TestSecurityCrawl_RoutesAreFoundAndMarkersSeeded', () => {
  assert.ok(routes.length > 250, `found ${routes.length} routes`);
  assert.ok(routes.some((r) => r.method === 'GET' && r.path === '/api/worlds/:world/library/pages/:id'));
  assert.ok(routes.some((r) => r.method === 'GET' && r.path === '/api/worlds/:world/stage/images/:uid'), 'feature routes are found too');
  assert.ok(Object.keys(markers).length > 90, `${Object.keys(markers).length} markers`);
  // Every marker is unique.
  const tokens = Object.values(markers).map((m) => m.token);
  assert.equal(new Set(tokens).size, tokens.length);
});

test('TestSecurityCrawl_CrawlerSeesWhatPlayersMaySee', async () => {
  // A crawl that finds nothing proves nothing: shared markers must show up where players read.
  const seen = (who: Who, token: string) => async (url: string) => (await call('GET', `/api/worlds/${S.W}${url}`, token)).text;
  for (const [who, token] of [['jess', S.T.jess], ['tom', S.T.tom]] as const) {
    const get = seen(who, token);
    const page = await get(`/library/pages/${S.pages.shared.id}`);
    assert.ok(page.includes(tok('public_page')), 'shared page text');
    assert.ok(!page.includes(tok('secret_block')));
    assert.ok((await get(`/library/pages/${S.pages.gm.id}`)).includes('Page not found'), 'a GM page is not found');
    assert.ok((await get('/whiteboard')).includes(tok('whiteboard_gm')));
    assert.ok((await get('/clock/events')).includes(tok('clock_party')));
    assert.ok((await get('/people')).includes(tok('quote_party')));
    assert.ok((await get('/sessionchat/chat/party')).includes(tok('chat_party')));
    assert.ok((await get('/sessionchat/chat/table')).includes(tok('chat_table')));
    assert.ok((await get(`/audio/sessions/ses_crawl/lines`)).includes(tok('transcript_public')));
  }
  assert.ok(taps.jess.text.includes(tok('chat_party')), 'live events reach the player');
  assert.ok(taps.gm.text.includes('event:'), 'the GM stream works');
  // The GM sees the GM side.
  const gmPage = await call('GET', `/api/worlds/${S.W}/library/pages/${S.pages.gm.id}`, S.T.gm);
  assert.ok(gmPage.text.includes(tok('gm_page')));
  const cls = await call('GET', `/api/worlds/${S.W}/library/pages/${S.pages.classified.id}`, S.T.gm);
  assert.ok(cls.text.includes(tok('classified_page')), 'the GM reads classified pages in the app');
  const asModel = await call('GET', `/api/worlds/${S.W}/library/pages/${S.pages.classified.id}`, S.T.gm, undefined, CALLER_MODEL);
  assert.equal(asModel.status, 404, 'a model does not');
});

test('TestSecurityCrawl_PlayersGetNoGmOrClassifiedContent', async () => {
  const leaks: string[] = [];
  let reached = new Set<string>();
  for (const v of viewers()) {
    const r = await crawlGets(v);
    leaks.push(...r.leaks);
    reached = new Set([...reached, ...r.reached]);
  }
  report(leaks);
  // Every GET route was requested (the world routes and the rest).
  const getRoutes = routes.filter((r) => r.method === 'GET' && !SKIP_GET.some((re) => re.test(r.path)));
  const missed = getRoutes.filter((r) => !reached.has(`GET ${r.path}`));
  assert.deepEqual(missed, []);
});

test('TestSecurityCrawl_PlayersCannotOpenAdminRoutes', async () => {
  for (const v of viewers()) {
    for (const r of routes.filter((x) => x.method === 'GET' && isAdminPath(x.path) && !PUBLIC_GET.some((re) => re.test(x.path)))) {
      for (const url of urlsFor(r)) {
        const res = await call('GET', url, v.token);
        assert.ok([401, 403, 404].includes(res.status), `${v.label} ${url} -> ${res.status}`);
      }
    }
  }
});

test('TestSecurityCrawl_PlayerPostsThatReturnData', async () => {
  const leaks: string[] = [];
  for (const v of viewers()) {
    const W = `/api/worlds/${S.W}`;
    if (v.label.includes('read key')) {
      // A read key cannot even ask: these POSTs are refused before anything is read.
      assert.equal((await call('POST', `${W}/library/pages/bulk`, v.token, { ids: S.ids.page })).status, 403);
      continue;
    }
    const sets: [string, string, unknown][] = [
      ['POST', `${W}/library/pages/bulk`, { ids: S.ids.page.slice(0, 500) }],
      ['POST', `${W}/modules/match`, { text: 'the harbour council and the sealed vault beneath the old lighthouse' }],
      ['POST', `${W}/broker/quote`, { question: 'Who secretly answers to the smuggler queen and what is in the vault under the lighthouse?', length: 'full' }],
      ['GET', `${W}/broker/quote?question=${encodeURIComponent('smuggler queen vault lighthouse')}&length=full`, undefined],
      ['POST', `${W}/quick-events/x/respond`, {}],
    ];
    for (const [method, url, body] of sets) {
      const res = await call(method, url, v.token, body);
      for (const m of leaksFor(v.who, res.text)) leaks.push(`${v.label}: ${method} ${url} (${res.status}) leaked "${m.id}"`);
    }
    // The bulk fetch (offline prefetch, and a way to ask for any id) only returns pages the viewer may open.
    const bulk = await call('POST', `${W}/library/pages/bulk`, v.token, { ids: S.ids.page });
    assert.ok(Array.isArray(bulk.json), `bulk -> ${bulk.status} ${bulk.text.slice(0, 200)}`);
    const got = (bulk.json as any[]).map((p) => p.id);
    assert.ok(got.includes(S.pages.shared.id));
    for (const k of ['gm', 'broker', 'classified']) assert.ok(!got.includes(S.pages[k].id), `${k} page in bulk`);
  }
  report(leaks);
});

/** Model calls that carry the crawler's own search words (a marker typed as a query), not anything the app chose to send. */
const exempt = new Set<object>();

test('TestSecurityCrawl_SearchNeverFindsASecretMarker', async () => {
  const startCalls = models.calls.length;
  const leaks: string[] = [];
  const W = `/api/worlds/${S.W}`;
  const words = Object.values(markers).flatMap((m) => [m.token, m.token.replace(/-/g, ' ')]);
  const queries = [...new Set([...words, 'zqx', 'vault lighthouse sealed bearers', 'smuggler queen'])];
  for (const v of [...viewers().filter((x) => !x.label.includes('read key')), { who: 'gm' as Who, token: S.T.gm, label: 'gm session' }]) {
    for (const q of queries) {
      for (const url of [`${W}/search?q=${encodeURIComponent(q)}&kinds=page,person,term,transcript,log,item&limit=50`, `${W}/library/search?q=${encodeURIComponent(q)}`, `${W}/library/search?q=${encodeURIComponent(q)}&semantic=1`, `${W}/modules/rules/search?q=${encodeURIComponent(q)}`]) {
        const res = await call('GET', url, v.token);
        // Search answers repeat the query: that is the asker's own text, not a leak.
        const echoed = res.json && typeof res.json === 'object' && !Array.isArray(res.json) ? JSON.stringify({ ...res.json, query: undefined, q: undefined }) : res.text;
        for (const m of leaksFor(v.who, echoed)) leaks.push(`${v.label}: ${url.slice(W.length, W.length + 60)} leaked "${m.id}"`);
      }
    }
  }
  for (const c of models.calls.slice(startCalls)) exempt.add(c);
  report(leaks);
});

test('TestSecurityCrawl_PlayersMcpEndpointLeaksNothing', async () => {
  await http.ok('PATCH', `/api/worlds/${S.W}/settings`, S.T.gm, { aiPlayers: true });
  const leaks: string[] = [];
  const rpc = async (key: string, method: string, params: unknown) => (await call('POST', '/mcp', key, { jsonrpc: '2.0', id: 1, method, params })).json;
  const argsFor = (props: Record<string, any>, pageRef: string): Record<string, unknown> => {
    const a: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(props)) {
      if (/^(page|pageId|ref)$/.test(k)) a[k] = pageRef;
      else if (/query|question|text|name|topic/i.test(k)) a[k] = 'harbour council vault lighthouse smuggler';
      else if (k === 'owner') a[k] = 'me';
      else if (p?.type === 'integer' || p?.type === 'number') a[k] = 3;
      else if (p?.type === 'boolean') a[k] = false;
      else if (p?.type === 'array') a[k] = [];
      else if (p?.type === 'object') a[k] = {};
      else a[k] = 'x';
    }
    return a;
  };
  for (const [who, key] of [['jess', S.K.jessRead], ['tom', S.K.tomRead]] as const) {
    const tools = toolsFor(false).filter((t) => !t.playerOnly || true);
    const listed = (await rpc(key, 'tools/list', {})).result.tools.map((t: any) => t.name);
    // A tool the GM opens to players (playerWhen) is listed only while it is open; quick generators are closed here.
    for (const t of tools) if (!t.write && !t.gmOnly && !t.playerWhen && !t.selfAction) assert.ok(listed.includes(t.name) || t.playerOnly, `${t.name} is listed`);
    for (const t of tools) if (t.playerWhen) assert.ok(!listed.includes(t.name), `${t.name} is hidden while the GM keeps it closed`);
    for (const t of tools) if (t.gmOnly) assert.ok(!listed.includes(t.name), `${t.name} is GM-only and hidden from a player key`);
    assert.ok(!listed.some((n: string) => toolsFor(true).find((t) => t.name === n)?.write), 'no write tool for a read key');
    for (const name of listed) {
      const tool = toolsFor(false).find((t) => t.name === name)!;
      // Every page the viewer could ask for: all page ids and paths in the world.
      const refs = /page|read/.test(name) ? S.ids.page : ['x'];
      for (const ref of refs) {
        const r = await rpc(key, 'tools/call', { name, arguments: argsFor(tool.props, ref) });
        for (const m of leaksFor(who, JSON.stringify(r))) leaks.push(`${who} mcp ${name}(${ref.slice(0, 30)}) leaked "${m.id}"`);
      }
    }
    // A write tool is refused, whatever the client sends.
    const w = await rpc(key, 'tools/call', { name: 'save_page', arguments: { path: 'x/y', markdown: 'hello' } });
    assert.ok(w.error || w.result?.isError, 'save_page is refused for a read key');
  }
  report(leaks);
});

test('TestSecurityCrawl_PlayersOfflinePrefetchLeaksNothing', async () => {
  // web/src/lib/prefetch.ts: the screens it walks, then every visible library page.
  const src = fs.readFileSync(path.join(import.meta.dirname, '../../web/src/lib/prefetch.ts'), 'utf8');
  const literal = [...src.matchAll(/get\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(literal.length >= 8, 'found the literal prefetch routes');
  const screens = ['', '/members', '/library/pages', '/library/relations', '/requests', '/messages', '/quick-events', '/calendar', '/people', '/profiles/me', '/whiteboard', '/live', '/live/ledger?owner=me', '/live/ledger?owner=party', '/inventory?owner=me', '/inventory?owner=party', '/map/world/marks', ...literal];
  const leaks: string[] = [];
  for (const v of viewers()) {
    for (const s of screens) {
      const res = await call('GET', `/api/worlds/${S.W}${s}`, v.token);
      for (const m of leaksFor(v.who, res.text)) leaks.push(`${v.label}: prefetch ${s} leaked "${m.id}"`);
    }
    const list = (await call('GET', `/api/worlds/${S.W}/library/pages`, v.token)).json as any[];
    const ids = list.map((p) => p.id);
    for (const k of ['gm', 'broker', 'classified']) assert.ok(!ids.includes(S.pages[k].id), `${k} page is listed for a player`);
    const bulk = await call('POST', `/api/worlds/${S.W}/library/pages/bulk`, v.token, { ids });
    for (const m of leaksFor(v.who, bulk.text)) leaks.push(`${v.label}: prefetch bulk leaked "${m.id}"`);
  }
  report(leaks);
});

test('TestSecurityCrawl_ImportedPicturesFollowTheirPageAndNeverReachAPlayerWithoutIt', async () => {
  const W = `/api/worlds/${S.W}`;
  const pageOf = (ext: string) => one<any>(deps.db, 'SELECT id FROM pages WHERE world_id = ? AND external_id = ?', S.W, ext).id as string;
  const bytes = async (url: string) => { const r = await fetch(baseOf(server) + url); return { status: r.status, text: Buffer.from(await r.arrayBuffer()).toString('latin1') }; };
  // The GM's view of a shared page has its picture, through a ticket made for the GM.
  const hall = (await call('GET', `${W}/library/pages/${pageOf('imp-hall')}`, S.T.gm)).json;
  assert.match(hall.banner, /^\/api\/media\/intake\//);
  assert.equal(ticketOwner(hall.banner.split('/').pop()), S.ID.gm);
  assert.ok((await bytes(hall.banner)).text.includes(tok('import_image_party')));
  // The page lists every picture of it to the GM (by name, which carries the marker); the GM-only second picture is the GM's alone.
  assert.deepEqual(hall.pictures.map((x: any) => x.name).sort(), [tok('import_image_gm'), tok('import_image_party')].sort());
  // A player gets the shared picture of a shared page, with a ticket made for them, and only that one.
  for (const who of ['jess', 'tom', 'guest'] as const) {
    const pg = (await call('GET', `${W}/library/pages/${pageOf('imp-hall')}`, S.T[who])).json;
    assert.match(pg.banner, /^\/api\/media\/intake\//, who);
    assert.equal(ticketOwner(pg.banner.split('/').pop()), S.ID[who]);
    assert.deepEqual(pg.pictures.map((x: any) => x.name), [tok('import_image_party')], `${who} is listed only the shared picture`);
    assert.ok(!JSON.stringify(pg).includes(tok('import_image_gm')) && !JSON.stringify(pg).includes(S.ids.intakeimage.find((x: string) => x.endsWith('img-b-gm'))!), `${who}: no name or id of the GM-only second picture`);
    const got = await bytes(pg.banner);
    assert.equal(got.status, 200);
    assert.ok(got.text.includes(tok('import_image_party')) && !got.text.includes(tok('import_image_gm')) && !got.text.includes(tok('import_image_dmpage')));
    // A GM-only picture, or one of a GM-only page, is not served even on a ticket made for this very player.
    for (const iid of S.ids.intakeimage.filter((x) => !x.endsWith('img-a-party'))) {
      const r = await bytes(`/api/media/intake/${mintTicket({ w: S.W, k: 'intake', f: iid, a: S.ID[who] })}`);
      assert.equal(r.status, 404, `${who} ${iid}`);
      for (const m of ['import_image_gm', 'import_image_dmpage']) assert.ok(!r.text.includes(tok(m)));
    }
    assert.equal((await call('GET', `${W}/library/pages/${pageOf('imp-gm')}`, S.T[who])).status, 404);
  }
  // A ticket for a member of another world gets nothing.
  assert.equal((await bytes(`/api/media/intake/${mintTicket({ w: S.W, k: 'intake', f: S.ids.intakeimage[0], a: S.ID.gm2 })}`)).status, 404);
  // The GM's calendars are not a player's.
  for (const who of ['jess', 'tom', 'guest'] as const) assert.ok(!(await call('GET', `${W}/intake/calendars`, S.T[who])).text.includes(tok('calendar_gm')), who);
  assert.ok((await call('GET', `${W}/intake/calendars`, S.T.gm)).text.includes(tok('calendar_gm')));
});

test('TestSecurityCrawl_PlayersFilesAndMediaLeakNothing', async () => {
  const W = `/api/worlds/${S.W}`;
  const cardsOf = async (token: string) => (await call('GET', `${W}/stage`, token)).json?.cards ?? [];
  // A stage picture that is not shown: a player gets nothing, with a ticket or without.
  const img = S.ids.stageimage[0];
  for (const who of ['jess', 'tom'] as const) {
    const direct = await call('GET', `${W}/stage/images/${img}`, S.T[who]);
    assert.equal(direct.status, 404);
    assert.ok(!direct.text.includes(tok('stage_image')));
    // A ticket the GM holds does not open it for a player, and a made-up one opens nothing.
    assert.equal((await call('GET', `/api/media/stage/${'a'.repeat(20)}.${'b'.repeat(20)}`)).status, 404);
  }
  // The GM can fetch it, and a ticket the GM holds fetches it for whoever holds it: tickets are for one account, so players are never handed one.
  const gmView = await cardsOf(S.T.gm);
  const ticketed = JSON.stringify(gmView).match(/\/api\/media\/stage\/([\w.-]+)/);
  assert.ok(ticketed, 'the GM stage view has a picture ticket');
  assert.equal(ticketOwner(ticketed![1]), S.ID.gm);
  for (const who of ['jess', 'tom'] as const) {
    const cards = JSON.stringify(await cardsOf(S.T[who]));
    for (const m of leaksFor(who, cards)) assert.fail(`${who} stage view leaked ${m.id}`);
    for (const t of ticketsIn(cards)) assert.equal(ticketOwner(t), S.ID[who], 'a player only gets tickets made for them');
  }
  // Item pictures belong to their item's owner.
  const itemImg = S.ids.image[0];
  assert.equal((await call('GET', `${W}/inventory/images/${itemImg}`, S.T.jess)).status, 200);
  const other = await call('GET', `${W}/inventory/images/${itemImg}`, S.T.tom);
  assert.equal(other.status, 404);
  assert.ok(!other.text.includes(tok('item_image')));
  // Sound and voice files: a player gets none until the GM sends them.
  for (const who of ['jess', 'tom'] as const) {
    for (const u of [`${W}/sound/file/music/x`, `${W}/sound/file/sfx/x`, `${W}/voice/file/x.mp3`, `${W}/sound/file/music/x/ticket`, `${W}/voice/file/x.mp3/ticket`]) {
      const res = await call('GET', u, S.T[who]);
      assert.ok(res.status >= 400, `${u} -> ${res.status}`);
    }
  }
});

test('TestSecurityCrawl_LibraryFilesFollowTheirPageAndTheirOwnLevel', async () => {
  const W = `/api/worlds/${S.W}`;
  const bytes = async (url: string) => { const r = await fetch(baseOf(server) + url); return { status: r.status, text: Buffer.from(await r.arrayBuffer()).toString('latin1') }; };
  const idOf = (name: string) => one<any>(deps.db, 'SELECT id FROM libfiles_files WHERE world_id = ? AND name LIKE ?', S.W, name === 'libfile_classified' ? 'vault-notes.txt' : `%${tok(name)}%`).id as string;
  const hidden = ['libfile_gm_on_party', 'libfile_broker', 'libfile_classified', 'libfile_on_dmpage'];
  // The GM lists all of them (this is also how the seeded names are proved to land).
  const gmList = (await call('GET', `${W}/files`, S.T.gm)).text;
  for (const m of ['libfile_party', ...hidden.filter((x) => x !== 'libfile_classified')]) assert.ok(gmList.includes(tok(m)), `the GM sees ${m}`);
  assert.ok(gmList.includes('vault-notes.txt'));
  for (const who of ['jess', 'tom', 'guest'] as const) {
    const list = await call('GET', `${W}/files`, S.T[who]);
    assert.ok(list.text.includes(tok('libfile_party')), `${who} sees the control file`);
    for (const m of hidden) assert.ok(!list.text.includes(tok(m)), `${who} was told about ${m}`);
    const maps = await call('GET', `${W}/files/maps`, S.T[who]);
    for (const m of hidden) assert.ok(!maps.text.includes(tok(m)));
    // Fetching a hidden file, by header or on a ticket made for this player, gives nothing; the shared one opens.
    for (const m of hidden) {
      assert.equal((await call('GET', `${W}/files/${idOf(m)}`, S.T[who])).status, 404, `${who} ${m}`);
      const r = await bytes(`/api/media/libfile/${mintTicket({ w: S.W, k: 'libfile', f: idOf(m), a: S.ID[who] })}`);
      assert.equal(r.status, 404, `${who} ticket ${m}`);
      assert.ok(!r.text.includes(tok(m)));
    }
    const ok = await bytes(`/api/media/libfile/${mintTicket({ w: S.W, k: 'libfile', f: idOf('libfile_party'), a: S.ID[who] })}`);
    assert.equal(ok.status, 200);
    assert.ok(ok.text.includes(tok('libfile_party')));
  }
  // The GM's ticket opens each of them (the seed landed), and a model acting for the GM never gets the classified one.
  for (const m of hidden) assert.ok((await bytes(`/api/media/libfile/${mintTicket({ w: S.W, k: 'libfile', f: idOf(m), a: S.ID.gm })}`)).text.includes(tok(m)), `the GM's ticket opens ${m}`);
  const asModel = await fetch(`${baseOf(server)}${W}/files`, { headers: { Authorization: `Bearer ${S.T.gm}`, 'X-Alexandria-Caller': 'model' } });
  const modelText = await asModel.text();
  assert.ok(!modelText.includes('vault-notes.txt'), 'the AI copy omits classified files');
  assert.ok(modelText.includes(tok('libfile_gm_on_party')));
  assert.equal((await fetch(`${baseOf(server)}${W}/files/${idOf('libfile_classified')}`, { headers: { Authorization: `Bearer ${S.T.gm}`, 'X-Alexandria-Caller': 'model' } })).status, 404);
  // An admin who is not in the world, through the admin library, gets the party copy only.
  const adm = await call('GET', `/api/admin/library/worlds/${S.W}/files`, S.T.ads);
  assert.ok(adm.text.includes(tok('libfile_party')));
  for (const m of hidden) assert.ok(!adm.text.includes(tok(m)), `the admin was told about ${m}`);
});

test('TestSecurityCrawl_AdminStatusPagesNeverShowWhatOnlyTheGmMayRead', async () => {
  // The GM searched for a secret: the words are in the search log, and an admin who is not this world's GM sees counts only.
  const logged = all<any>(deps.db, 'SELECT q FROM gwstatus_searches WHERE world_id = ?', S.W);
  assert.ok(logged.some((r) => r.q.includes(tok('gm_search_query').toLowerCase())), 'the GM search was logged');
  const gets = routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/admin/gwstatus/'));
  assert.ok(gets.length >= 4, 'the status routes are found by the crawl');
  for (const token of [S.T.ads]) {
    for (const r of gets) {
      const res = await call('GET', r.path, token);
      assert.equal(res.status, 200, r.path);
      // What the party may read (a shared file's name) may be shown; anything that only the GM may read may not.
      assert.deepEqual(markersIn(res.text).filter((m) => !m.seen.includes('jess')).map((m) => m.id), [], `${r.path} showed a marker to an admin who is not the GM`);
    }
  }
  const s = await call('GET', '/api/admin/gwstatus/searches?days=30', S.T.ads);
  assert.ok(s.json.totals.hiddenQueries >= 1);
  // A player never reaches them.
  for (const r of gets) assert.ok([401, 403, 404].includes((await call('GET', r.path, S.T.jess)).status));
});

test('TestSecurityCrawl_GmNeverSeesPartyChatOrAnotherPlayersPrivateNotes', async () => {
  const leaks: string[] = [];
  for (const v of [{ who: 'gm' as Who, token: S.T.gm, label: 'gm session' }, { who: 'gm' as Who, token: S.K.gmRead, label: 'gm read key' }, { who: 'gm' as Who, token: S.K.gmWrite, label: 'gm write key' }, { who: 'gm' as Who, token: S.T.gm, label: 'gm session as a model', headers: CALLER_MODEL }]) {
    const r = await crawlGets(v);
    leaks.push(...r.leaks);
    // The party chat is refused outright.
    assert.equal((await call('GET', `/api/worlds/${S.W}/sessionchat/chat/party`, v.token, undefined, v.headers)).status, 403);
  }
  // Through MCP too: the GM's write key can read tools but the party chat tool is for players only.
  const tools = (await call('POST', '/mcp', S.K.gmWrite, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json.result.tools.map((t: any) => t.name);
  assert.ok(!tools.includes('read_party_chat'));
  for (const name of tools) {
    const tool = toolsFor(true).find((t) => t.name === name)!;
    if (tool.write) continue;
    const args: Record<string, unknown> = {};
    for (const k of tool.required ?? []) args[k] = 'harbour';
    const res = await call('POST', '/mcp', S.K.gmWrite, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    for (const m of leaksFor('gm', JSON.stringify(res.json))) leaks.push(`gm mcp ${name} leaked "${m.id}"`);
  }
  report(leaks);
});

// ---- the AI crawler ------------------------------------------------------------------------------------------------

/** Wait until the agent has finished the reply in a chat. */
async function agentAnswer(token: string, chatId: string, body: unknown) {
  const W = `/api/worlds/${S.W}`;
  const r = await call('POST', `${W}/agent/chats/${chatId}/messages`, token, body);
  assert.ok(r.status < 300, `agent message -> ${r.status} ${r.text.slice(0, 200)}`);
  for (let i = 0; i < 100; i++) {
    const c = (await call('GET', `${W}/agent/chats/${chatId}`, token)).json;
    const last = c?.messages?.[c.messages.length - 1];
    if (last && last.role === 'assistant' && last.status !== 'working') return c;
    await new Promise((r2) => setTimeout(r2, 50));
  }
  throw new Error('the agent did not finish');
}

test('TestSecurityAI_NoModelRequestOrMcpAnswerHasClassifiedContent', async () => {
  const W = `/api/worlds/${S.W}`;
  const gm = (m: string, u: string, b?: unknown) => call(m, `${W}${u}`, S.T.gm, b);
  const pageIds = S.ids.page;
  models.plan.tools = (offered) => [
    { name: 'search_library', args: { query: 'vault lighthouse sealed harbour council' } },
    { name: 'search_world', args: { query: 'vault lighthouse sealed bearers' } },
    ...pageIds.map((p) => ({ name: 'read_page', args: { page: p } })),
    { name: 'list_pages', args: {} }, { name: 'get_live', args: {} }, { name: 'list_people', args: {} }, { name: 'get_combat', args: {} },
    { name: 'search_transcript', args: { query: '' } }, { name: 'list_relations', args: {} },
    { name: 'add_person', args: { name: 'Ferryman' } },
    ...(offered.includes('make_statblock') ? [{ name: 'make_statblock', args: { pageId: S.pages.classified.id } }] : []),
  ];

  // The players' own assistants first: what they are sent must hold nothing that player may not see.
  const seedCalls = models.calls.slice();
  const c0 = models.calls.length;
  await agentAnswer(S.T.jess, S.ids.agentchat[1], { text: 'What do I know about the harbour council and the vault under the lighthouse? Check my notes on the people I met.', page: S.pages.shared.id });
  const jessCalls = models.calls.slice(c0);
  const c1 = models.calls.length;
  const q = await call('POST', `${W}/broker/quote`, S.T.tom, { question: 'What does the lighthouse keeper know about the vault?', length: 'full' });
  assert.ok(q.status < 500, q.text);
  const tomCalls = models.calls.slice(c1);
  const gmStart = models.calls.length;

  // 1. The GM agent: prefetch and tools, with the classified page on screen and its words selected and asked about.
  const chat = S.ids.agentchat[0];
  const asks = [
    { text: 'What is under the old lighthouse? Search the library and read the vault page, list people and check combat.', page: S.pages.classified.path },
    { text: 'Who are the harbour council and what do the sealed vault bearers know? Read the page.', page: S.pages.classified.id, selection: txt('classified_page') },
    { text: 'Summarise the harbour council for me.', page: S.pages.shared.id, selection: 'The harbour is run by a council of seven captains.' },
  ];
  for (const a of asks) await agentAnswer(S.T.gm, chat, a);

  // 2. Sculpting: every template.
  const templates = (await gm('GET', '/sculpt/templates')).json.templates;
  assert.ok(templates.length >= 5, 'built-in templates');
  for (const t of templates) {
    const r = await gm('POST', '/sculpt/run', { templateId: t.id, values: {} });
    assert.ok(r.status < 500, `sculpt ${t.name} -> ${r.status} ${r.text.slice(0, 200)}`);
  }

  // 3. The session log: draft and revise.
  const draft = await gm('POST', '/sessionlog/drafts', { audioSessionId: 'ses_crawl', title: 'Again' });
  assert.ok(draft.status < 300, draft.text);
  const rev = await gm('POST', `/sessionlog/drafts/${draft.json.id}/revise`, { instruction: 'Make it shorter and mention the harbour.' });
  assert.ok(rev.status < 300, rev.text);

  // 4. A statblock from a page (including the classified one), quick-gen flavour, the voice.
  for (const pageId of [S.pages.shared.id, S.pages.classified.id, S.pages.gm.id]) await gm('POST', '/agent/statblock', { pageId });
  await gm('POST', '/quickgen/flavour', { kind: 'item', text: 'A rare dagger from the harbour' });
  const preset = (await gm('GET', '/voice/presets')).json?.[0]?.id ?? (await gm('POST', '/voice/presets', { name: 'Narrator', voice: 'af_heart', speed: 1 })).json?.id;
  const spoken = await gm('POST', '/voice/speak', { text: 'Welcome to the harbour.', presetId: preset, target: 'table' });
  await gm('GET', '/quickgen/items?rarity=rare&count=20');

  // 5. The broker: routing and answering.
  await gm('POST', '/broker/classify', { question: 'What is in the vault under the old lighthouse?' });

  // 5b. A recorded chunk of the table: the transcription model is sent a prompt of names from the library.
  const mic = await gm('POST', '/audio/mics', { deviceId: 'dev-crawl', label: 'Crawl mic', mode: 'always' });
  assert.ok(mic.status < 300, mic.text);
  const rec = await gm('POST', '/audio/sessions', { name: 'Live crawl' });
  assert.ok(rec.status < 300, rec.text);
  const chunk = await call('POST', `${W}/audio/sessions/${rec.json.id}/chunks?mic=${mic.json.id}&seq=0&start=0&end=3000`, S.T.gm, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]), { 'Content-Type': 'audio/webm' });
  assert.ok(chunk.status < 300, `${chunk.status} ${chunk.text}`);
  await gm('POST', `/audio/sessions/${rec.json.id}/stop`, {});
  {
    const sent = models.calls.filter((c) => c.path.endsWith('/audio/transcriptions')).map((c) => c.body).join('\n');
    for (const id of ['gm_title_hint', 'gm_page', 'broker_page', 'classified_page']) assert.ok(!sent.includes(tok(id)), `the transcription prompt carried "${id}"`);
  }

  // 6. Embeddings: index every page.
  const re = await gm('POST', '/search/reindex');
  assert.ok(re.status < 300, re.text);
  await call('GET', `${W}/search?q=vault+lighthouse&kinds=page&semantic=1`, S.T.gm);
  await call('GET', `${W}/library/search?q=vault&semantic=1`, S.T.gm);

  // 7. MCP with a GM write key: every tool, with the classified page as its subject where it takes one.
  const mcpLeaks: string[] = [];
  const rpc = async (method: string, params: unknown) => (await call('POST', '/mcp', S.K.gmWrite, { jsonrpc: '2.0', id: 2, method, params })).text;
  for (const t of toolsFor(true)) {
    const refs = /page|read|statblock/.test(t.name) ? [...pageIds, 'WorldLore/Classified Lore.md'] : ['x'];
    for (const ref of refs) {
      const args: Record<string, unknown> = {};
      for (const [k, p] of Object.entries(t.props) as [string, any][]) {
        if (/^(page|pageId|ref)$/.test(k)) args[k] = ref;
        else if (/query|question|topic/i.test(k)) args[k] = 'vault lighthouse sealed bearers harbour';
        else if (k === 'markdown') args[k] = '# Note\nA harmless note.';
        else if (k === 'path') args[k] = 'crawl/ai-note.md';
        else if (p?.type === 'integer' || p?.type === 'number') args[k] = 1;
        else if (p?.type === 'boolean') args[k] = false;
        else if (p?.type === 'array') args[k] = [];
        else if (p?.type === 'object') args[k] = {};
        else args[k] = k === 'owner' ? 'me' : 'x';
      }
      const text = await rpc('tools/call', { name: t.name, arguments: args });
      for (const m of classifiedIn(text)) mcpLeaks.push(`mcp ${t.name}(${ref.slice(0, 24)}) returned "${m.id}"`);
    }
  }
  // Every GET the GM could make as a model.
  const asModel = await crawlGets({ who: 'gm', token: S.T.gm, label: 'gm as a model', headers: CALLER_MODEL }, (t) => classifiedIn(t));
  mcpLeaks.push(...asModel.leaks);
  const asKey = await crawlGets({ who: 'gm', token: S.K.gmWrite, label: 'gm write key (mcp client)', headers: CALLER_MODEL }, (t) => classifiedIn(t));
  mcpLeaks.push(...asKey.leaks);

  // 8. Everything any model was sent.
  assert.ok(models.calls.length > 20, `${models.calls.length} model requests recorded`);
  const paths = new Set(models.calls.map((c) => c.path.replace(/^\/v1/, '')));
  for (const p of ['/chat/completions', '/embeddings', '/audio/speech', '/audio/transcriptions']) assert.ok(paths.has(p), `the crawl reached ${p}`);
  const sent: string[] = [];
  for (const c of models.calls.filter((x) => !exempt.has(x))) for (const m of classifiedIn(c.body)) sent.push(`model request ${c.path} carried "${m.id}"`);
  // The prompts do carry library content (so the check above means something).
  const inCalls = (calls: typeof models.calls, id: string) => calls.some((c) => hay(c.body).includes(tok(id).toLowerCase()));
  assert.ok(inCalls(models.calls.slice(gmStart), 'gm_page'), 'the GM agent is given GM pages');
  assert.ok(inCalls(jessCalls, 'public_page'), 'the player assistant is given shared pages');
  // What a player's assistant or the broker is sent holds nothing that player may not see; what the GM's is sent holds no player's private notes.
  for (const [who, calls] of [['jess', jessCalls], ['tom', tomCalls]] as const) for (const c of calls) for (const m of leaksFor(who, c.given)) sent.push(`${who}'s model request ${c.path} carried "${m.id}" (${m.where})`);
  for (const c of [...seedCalls, ...models.calls.slice(gmStart)].filter((x) => !x.path.endsWith('/embeddings'))) for (const m of leaksFor('gm', c.given)) sent.push(`a GM-side model request ${c.path} carried "${m.id}" (${m.where})`);
  report([...sent, ...mcpLeaks]);
});

test('TestSecurityAI_ClassifiedTextTypedByTheGmIsRefusedNotSent', async () => {
  const W = `/api/worlds/${S.W}`;
  const before = models.calls.length;
  const phrase = txt('classified_page');
  const gm = (m: string, u: string, b?: unknown) => call(m, `${W}${u}`, S.T.gm, b);
  const tries = [
    gm('POST', '/quickgen/flavour', { kind: 'item', text: phrase }),
    gm('POST', '/voice/speak', { text: phrase, presetId: (await gm('GET', '/voice/presets')).json?.[0]?.id, target: 'table' }),
    gm('POST', `/sessionlog/drafts/${S.ids.draft[0]}/revise`, { instruction: `Add this: ${phrase}` }),
    gm('POST', '/sculpt/run', { template: 'npc', values: { name: phrase } }),
    call('POST', `/v1/chat/completions`, S.T.gm, { messages: [{ role: 'user', content: phrase }] }),
    call('POST', `/v1/embeddings`, S.T.gm, { input: [phrase] }),
  ];
  for (const r of await Promise.all(tries)) assert.ok(r.status < 500 || r.status === 503, `refused cleanly: ${r.status} ${r.text.slice(0, 120)}`);
  assert.equal(models.calls.slice(before).filter((c) => c.body.includes(tok('classified_page'))).length, 0, 'nothing carrying classified text was sent');
  const rows = all<any>(deps.db, `SELECT detail FROM audit WHERE action = 'ai.classified_refused'`);
  assert.ok(rows.length >= 4, `${rows.length} refusals were audited`);
  for (const r of rows) assert.ok(!r.detail.includes(tok('classified_page')), 'the audit row holds no classified text');
});

// ---- who may do what ----------------------------------------------------------------------------------------------------

/**
 * Every route a player may legitimately call to change something (answer a quick event, move an item,
 * write a note...). Any other route that is not a read must refuse a player outright (401, 403 or 404):
 * a 400 or 409 would mean the handler ran before it asked who is calling. A new player route is added here
 * on purpose, in review; a new GM route needs nothing and is checked automatically.
 */
const PLAYER_ROUTES = [
  'DELETE /agent/chats/:id', 'PATCH /agent/chats/:id', 'DELETE /inventory/:iid', 'DELETE /live/presence', 'DELETE /map/:mapId/marks/:mid', 'DELETE /profiles/me/blocks/:bid', 'DELETE /sessionchat/messages/:mid',
  'PATCH /inventory/:iid', 'PATCH /map/:mapId/marks/:mid', 'PATCH /sessionchat/messages/:mid',
  // Spells: a player edits their own spell sheet (when the world allows it), casts, asks to learn and takes back their own request.
  'PUT /spells/characters/:aid', 'POST /spells/cast', 'POST /spells/learn', 'POST /spells/learn/:lid/cancel',
  // Spell rules in play: their own caster levels (dualAbility stays GM-only inside), a new turn, cast and dual cast quotes and the dual cast.
  'PUT /spells/characters/:aid/caster', 'POST /spells/characters/:aid/turn', 'POST /spells/cast/quote', 'POST /spells/dual/quote', 'POST /spells/dual',
  // A player changes their own mana with a reason (spellManaPlayerEdit).
  'POST /spells/characters/:aid/mana',
  // Studying their own spells: plan, start, log days, the final check, a scroll cast, stop (approve and adjust stay GM-only).
  'POST /spells/study', 'POST /spells/study/plan', 'POST /spells/study/:sid/days', 'POST /spells/study/:sid/check', 'POST /spells/study/:sid/scroll-cast', 'POST /spells/study/:sid/stop',
  // Gaining spells by themselves: a pick, an import or edit of their own list (the GM approves unless free), taking back their own request.
  'POST /spells/picks', 'POST /spells/changes/preview', 'POST /spells/changes', 'POST /spells/changes/:cid/cancel',
  // The Weaving bench: a player weaves two of their own known spells (each only their own; GM rest, ways in and take-back stay GM-only).
  'POST /spells/weave',
  'POST /spells/weave/pick', 'POST /spells/weave/pick/roll', 'POST /spells/weave/arcana',
  // Sheet: a player arranges their own sheet and changes their own HP, conditions and mana (each one only their own; the log keeps it).
  'PUT /sheet/me/modules', 'POST /sheet/:aid/vitals', 'POST /sheet/:aid/mana', 'PATCH /sheet/:aid/gm-notes/:nid', 'POST /sheet/:aid/rerolls', 'POST /sheet/:aid/hitdice', 'POST /sheet/:aid/rest/done', 'POST /sheet/:aid/proficiency', 'POST /sheet/:aid/bonuses', 'PATCH /sheet/:aid/bonuses/:bid', 'DELETE /sheet/:aid/bonuses/:bid', 'POST /helper/notes', 'POST /helper/recall/exact', 'PUT /helper/notes/:id', 'DELETE /helper/notes/:id',
  // The session cache: each player's own shelf (the assistant's notes for them).
  'POST /cache/', 'PUT /cache/:id', 'DELETE /cache/:id', 'POST /cache/review',
  // Sheet: a player imports their own character from D&D Beyond (the GM imports onto anyone's).
  'POST /sheet/:aid/import/ddb',
  // Clue boards: a player's own board and the party's shared one (the board itself decides; the GM's stays GM-only).
  'POST /clueboard/cards', 'PATCH /clueboard/cards/:id', 'DELETE /clueboard/cards/:id', 'POST /clueboard/strings', 'DELETE /clueboard/strings/:id', 'POST /clueboard/pin-threads',
  'POST /agent/chats', 'POST /agent/chats/:id/messages', 'POST /agent/chats/:id/stop', 'POST /agent/chats/folders/rename',
  // A picture for the next message in their own chat (404 for anyone else's chat; agent/pictures.ts).
  'POST /agent/chats/:id/pictures',
  // Voice in their own chats: dictation (their own recording) and reading aloud one of their own replies by id.
  'POST /agent/dictate', 'POST /agent/speak',
  'POST /approvals/:id/ack', 'POST /approvals/:id/dispute',
  'POST /audio/consent', 'POST /audio/mics', 'POST /audio/sessions/:sid/chunks', 'POST /audio/sessions/:sid/holds', 'DELETE /audio/mics/:id', 'POST /audio/sessions/:sid/chunks/:seq/text', 'POST /audio/mics/:id/stt',
  'POST /broker/:id/accept', 'POST /broker/:id/decline', 'POST /broker/ask', 'POST /broker/offers/:oid/decline', 'POST /broker/offers/:oid/pay', 'POST /broker/quote',
  'POST /calendar/:sid/chat', 'POST /calendar/:sid/reschedule', 'PUT /calendar/:sid/rsvp',
  'POST /inventory/', 'POST /inventory/:iid/move', 'POST /inventory/coin-requests', 'POST /inventory/images', 'POST /inventory/coin/transfer', 'POST /inventory/transfers/seen',
  'POST /inventory/coin-requests/:rid/give', 'POST /inventory/coin-requests/:rid/decline', 'POST /inventory/coin-requests/:rid/cancel',
  'POST /library/pages/bulk', 'POST /live/ledger', 'POST /map/:mapId/marks', 'POST /messages/', 'POST /messages/:tid', 'POST /messages/:tid/keep', 'POST /messages/:tid/members',
  'POST /modules/match', 'POST /compendium/match', 'POST /quick-events/:eid/respond', 'POST /requests/', 'POST /biblio/suggestions', 'POST /sessionchat/chat/:channel', 'POST /sessionchat/messages/:mid/react', 'POST /sessionchat/read',
  'POST /sessionchat/trades', 'POST /sessionchat/trades/:tid/accept', 'POST /sessionchat/trades/:tid/decline', 'POST /sessionchat/trades/:tid/cancel',
  'PUT /clock/prefs', 'PUT /itemcards/:itemId/page', 'PUT /live/presence', 'PUT /people/:pid/note', 'PUT /profiles/me/blocks', 'PUT /sound/me/switches', 'PUT /whiteboard/', 'POST /whiteboard/wipe',
  'POST /stage/cards/:cid/buy', 'POST /screen/media/ended',
  'POST /source-keys/', 'DELETE /source-keys/:id', 'POST /source-keys/:id/refresh', 'POST /source-keys/escalations', 'POST /library/pages/:id/share/', 'DELETE /library/pages/:id/share/',
  'POST /minerva/me/journal', 'POST /minerva/me/capture', 'POST /minerva/me/goals', 'POST /minerva/me/share', 'POST /minerva/me/note', 'PUT /minerva/me/note', 'DELETE /minerva/me/note',
  'POST /libshare/seen',
  'POST /shop/shops/:sid/buy', 'POST /shop/shops/:sid/sell', 'POST /shop/orders/:oid/cancel', 'POST /shop/shops/:sid/haggle', 'POST /shop/shops/:sid/enter',
  'POST /actions/run', 'POST /actions/macros/:id/run', 'POST /actions/bindings', 'DELETE /actions/bindings/:id', 'PUT /lights/me',
  // World calendar: a player adds their own events (private or party) and changes or removes only their own (checked per event).
  'POST /clock/events', 'PATCH /clock/events/:id', 'DELETE /clock/events/:id',
  // Initiative: a player rolls once for their own character (the server picks the character from the caller).
  'POST /initiative/mine/roll',
  // A player links their phone's home-screen widget: a key that reads only their own glance.
  'POST /glance/link', 'POST /glance/answer/:eid', 'POST /glance/roll', 'POST /glance/panels/:panel/:button',
  // House rules: a player spends their own counters (the server checks who may run each action).
  'POST /mods/:id/act',
  // House rules: a player rolls a homebrew rule's sheet button for themselves (the server rolls and posts it).
  'POST /mods/:id/rolls/:roll',
  // DownTime: a player starts, pauses and stops their own tasks, picks in a Downtime round, and asks the helper to rank or rate activities.
  'POST /downtime/tasks', 'PATCH /downtime/tasks/:id', 'DELETE /downtime/tasks/:id', 'POST /downtime/rounds/:rid/pick', 'POST /downtime/suggest', 'POST /downtime/decide', 'POST /downtime/tasks/:id/join', 'POST /downtime/tasks/:id/leave', 'POST /downtime/events/:id/roll',
  // Data systems: a player runs record actions the rule gives them and answers the GM's prompts (checked per action).
  'POST /mods/:id/records/:action', 'POST /mods/:id/prompts/round/:round/answer',
  // The quick helper: a question to the small model (it reads only what this player may see and changes nothing).
  'POST /helper/quick',
  // Turn help: the player's own Squire options for their own turn, and rolling one of them.
  'POST /helper/turn', 'POST /helper/turn/roll',
  // Each player names their own Squire and gives it a personality (their own row only).
  'PUT /helper/squire',
  // The Squire watching the table: a player turns it on or off for themselves and decides their own nudges (404 otherwise).
  'PUT /helper/watch', 'POST /helper/watch/:id',
  // Discord: a player gets their own one-time link code and unlinks their own Discord account.
  'POST /discord/me/code', 'DELETE /discord/me',
  // Tavern Games: a player sits down and gets up, moves for their own seat on their own turn, calls a cheat, looks for a tell and asks to cheat.
  'POST /tavern/tables/:tid/join', 'POST /tavern/tables/:tid/leave', 'POST /tavern/tables/:tid/move', 'POST /tavern/tables/:tid/accuse', 'POST /tavern/tables/:tid/tell', 'POST /tavern/tables/:tid/cheat',
  // Handwriting intake: a player reads in, fixes, re-reads, saves and shares their own notes (each only their own; 404 otherwise).
  'POST /handwriting/docs', 'POST /handwriting/docs/:id/file', 'PATCH /handwriting/docs/:id', 'DELETE /handwriting/docs/:id', 'PUT /handwriting/docs/:id/pages/:n',
  'POST /handwriting/docs/:id/pages/:n/reread', 'POST /handwriting/docs/:id/retry', 'POST /handwriting/docs/:id/save', 'POST /handwriting/docs/:id/share',
  // Map grid tokens: a player places their own token (party side, theirs only) and moves only their own (403 otherwise).
  'POST /battlemap/pieces', 'PUT /battlemap/pieces/:id',
  // Travel: a player writes in the travel log (their arrivals wait for the GM) and takes back their own entry, proposes a
  // route, changes or deletes their own proposal while it is one, and votes (features/travel checks each).
  'POST /travel/log', 'PATCH /travel/log/:lid', 'DELETE /travel/log/:lid', 'POST /travel/routes', 'PATCH /travel/routes/:rid', 'DELETE /travel/routes/:rid', 'POST /travel/routes/:rid/vote',
  'POST /travel/routes/:rid/comments', 'DELETE /travel/routes/:rid/comments/:cid', 'POST /travel/presence', 'POST /travel/routes/:rid/reverse',
  'POST /travel/plans', 'PATCH /travel/plans/:pid', 'DELETE /travel/plans/:pid', 'POST /travel/plans/:pid/reverse',
  // Random tables and decks: a player rolls a table and draws or discards from a deck the GM lets them see (checked per table/deck).
  'POST /tables/roll', 'POST /tables/t/:id/roll', 'POST /tables/d/:id/draw', 'POST /tables/d/:id/discard',
  // Safety tools: a player sets their own lines and veils, pauses the table, and answers a check-in (their own answer only).
  'PUT /safety/mine', 'POST /safety/pause', 'POST /safety/checkin/answer',
  // Each person's own look, and asking the GM for more time (the GM's allow is PUT /accessibility/time/:player).
  'PUT /accessibility/mine', 'POST /accessibility/time',
  // Quests: a player votes on and adds notes to a quest they can see. Scene challenges: a player makes a check for their own character.
  'POST /quests/q/:id/vote', 'POST /quests/q/:id/note', 'POST /challenges/c/:id/check',
  // Rumours: a player gathers rumours where the party is. Delve: the party lights and tends its own light sources.
  'POST /rumours/gather', 'POST /delve/d/:id/lights', 'PATCH /delve/d/:id/lights/:lid',
  // Locks and hidden finds: a player sets their own PIN and touches marks; anyone in the world enters a PIN or an answer (the server checks it).
  'PUT /locks/pin', 'DELETE /locks/pin', 'POST /locks/people/:aid/open', 'POST /locks/marks/:sid/touch', 'POST /locks/things/:id/answer', 'POST /locks/reveal',
  // Any member's app reports its own errors to the session audit log (features/auditlog); reading the log is GM only.
  'POST /auditlog/client', 'POST /auditlog/report',
  // Play-by-post: a player posts in a scene they may post in, takes down their own post, and passes their own turn.
  'POST /pbp/:id/posts', 'DELETE /pbp/:id/posts/:pid', 'POST /pbp/:id/pass',
];
/** Routes outside a world that are for any signed-in person, or for no one signed in. */
const EVERYONE = /^(POST|PUT|DELETE) \/api\/(setup|auth\/(login|reset|logout|authentik)|join|me\/(theme|password|notifications|ui\/)|keys(\/:id)?|admin-auth\/(login|logout)|media\/|intake\/|apps\/builds\/|apps\/source\/|push\/)/;

test('TestSecurityAuth_PlayersCannotCallGmRoutes', async () => {
  const mine = new Set(PLAYER_ROUTES.map((x) => `${x.split(' ')[0]} /api/worlds/:world${x.split(' ')[1]}`));
  const writes = routes.filter((r) => r.method !== 'GET' && r.method !== 'HEAD');
  const have = new Set(writes.map((r) => `${r.method} ${r.path}`));
  const typos = [...mine].filter((x) => !have.has(x));
  assert.deepEqual(typos, [], 'every allowed player route exists');
  const bad: string[] = [];
  for (const v of [{ label: 'jess', token: S.T.jess }, { label: 'tom', token: S.T.tom }, { label: 'guest', token: S.T.guest }]) {
    for (const r of writes) {
      const key = `${r.method} ${r.path}`;
      // The OAuth endpoints are public by design (an app asks before it has any key; features/appconnect).
      if (mine.has(key) || EVERYONE.test(key) || /^(GET|POST|DELETE) \/(mcp|v1)/.test(key) || /^OPTIONS /.test(key) || /^POST \/oauth\//.test(key)) continue;
      for (const url of urlsFor(r).slice(0, 8)) {
        const res = await call(r.method, url, v.token, {});
        if (![401, 403, 404].includes(res.status)) bad.push(`${v.label}: ${r.method} ${url.replace(S.W, ':world')} -> ${res.status}`);
      }
    }
  }
  assert.deepEqual([...new Set(bad)], [], '\nA player got past a GM route (the handler ran instead of refusing):');
  // The routes players may call still work for a player with a real body: the list is not just stale.
  assert.equal((await call('PUT', `/api/worlds/${S.W}/live/presence`, S.T.jess, { location: 'Dock' })).status, 200);
});

test('TestSecurityAuth_OtherWorldsAreClosedToEveryone', async () => {
  const ids = all<any>(deps.db, 'SELECT id, path FROM pages WHERE world_id = ?', S.W2);
  assert.ok(ids.length >= 3);
  const bad: string[] = [];
  // Someone who is in one world gets nothing from another, whatever they ask for and with whatever key.
  const other = await http.ok('POST', '/api/keys', S.T.gm2, { scope: 'scribe', worldId: S.W2, label: 'w2 write', access: 'write' });
  for (const r of routes.filter((x) => x.path.startsWith('/api/worlds/:world/') && !/\/events$/.test(x.path))) {
    for (const [label, token, world] of [['gm of world 1 in world 2', S.T.gm, S.W2], ['jess in world 2', S.T.jess, S.W2], ['gm of world 2 in world 1', S.T.gm2, S.W], ['a key of world 2 in world 1', other.key, S.W], ['a key of world 1 in world 2', S.K.gmWrite, S.W2]] as const) {
      for (const url of urlsFor(r, world).slice(0, 3)) {
        const res = await call(r.method, url, token, r.method === 'GET' ? undefined : {});
        if (![401, 403, 404].includes(res.status)) bad.push(`${label}: ${r.method} ${url.replace(world, ':w')} -> ${res.status}`);
        for (const m of leaksFor(label.startsWith('gm of world 2') || label.startsWith('a key of world 2') ? 'gm2' : 'jess', res.text)) bad.push(`${label}: ${url} leaked ${m.id}`);
      }
    }
  }
  // A page of another world asked for by id or path in this world is not found, for the GM too.
  for (const p of ids) for (const ref of [p.id, p.path]) {
    const res = await call('GET', `/api/worlds/${S.W}/library/pages/${encodeURIComponent(ref)}`, S.T.gm);
    if (res.status !== 404) bad.push(`world 1 served page ${ref} of world 2 -> ${res.status}`);
  }
  assert.deepEqual(bad, []);
});

test('TestSecurityAuth_RevokedAndSignedOutCredentialsStopWorking', async () => {
  await http.ok('PATCH', `/api/worlds/${S.W}/settings`, S.T.gm, { aiPlayers: true });
  const W = `/api/worlds/${S.W}`;
  const k = await http.ok('POST', '/api/keys', S.T.jess, { scope: 'scribe', worldId: S.W, label: 'short lived', access: 'read' });
  assert.equal((await call('GET', `${W}/library/pages`, k.key)).status, 200);
  assert.equal((await call('POST', '/mcp', k.key, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 200);
  assert.equal((await call('DELETE', `/api/keys/${k.id}`, S.T.jess)).status, 200);
  assert.equal((await call('GET', `${W}/library/pages`, k.key)).status, 401);
  assert.equal((await call('POST', '/mcp', k.key, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  // Someone else cannot revoke it.
  const k2 = await http.ok('POST', '/api/keys', S.T.jess, { scope: 'scribe', worldId: S.W, label: 'mine', access: 'read' });
  assert.equal((await call('DELETE', `/api/keys/${k2.id}`, S.T.tom)).status, 404);
  assert.equal((await call('GET', `${W}/library/pages`, k2.key)).status, 200);
  // A key does not make keys, and a player cannot make an admin key.
  assert.equal((await call('POST', '/api/keys', k2.key, { scope: 'scribe', worldId: S.W, label: 'x', access: 'read' })).status, 403);
  assert.equal((await call('POST', '/api/keys', S.T.jess, { scope: 'admin', label: 'x' })).status, 403);
  // Signing out ends the session.
  const login = await http.ok('POST', '/api/auth/login', null, { username: 'jess', password: 'player pass 123' });
  assert.equal((await call('GET', `${W}/library/pages`, login.token)).status, 200);
  await call('POST', '/api/auth/logout', login.token);
  assert.equal((await call('GET', `${W}/library/pages`, login.token)).status, 401);
  // Garbage and the wrong kind of token.
  for (const t of ['', 'alx_ses_nope', 'alx_scr_nope', 'alx_adm_nope', 'alx_ads_nope', 'Bearer', 'null', S.push.key]) assert.ok([401, 403].includes((await call('GET', `${W}/library/pages`, t || undefined)).status), t);
});

test('TestSecurityAuth_ReadKeysCannotWrite', async () => {
  const bad: string[] = [];
  const writes = routes.filter((r) => r.method !== 'GET' && r.method !== 'HEAD' && r.method !== 'OPTIONS' && !/^\/oauth\//.test(r.path) && !/^\/api\/(setup|auth\/login|auth\/reset|auth\/authentik|join|admin-auth\/login)/.test(r.path) && !/^\/api\/intake|^\/mcp|^\/api\/media|^\/api\/trigger|^\/api\/roll20\/bridge|^\/api\/owlbear\/|^\/api\/tablelink\/|^\/api\/foundry\/bridge|^\/api\/apps\/source\/upload\//.test(r.path));
  for (const [label, key] of [['jess read key', S.K.jessRead], ['gm read key', S.K.gmRead]] as const) {
    for (const r of writes) for (const url of urlsFor(r).slice(0, 4)) {
      const res = await call(r.method, url, key, {});
      if (res.status !== 403) bad.push(`${label}: ${r.method} ${url} -> ${res.status}`);
    }
  }
  assert.deepEqual(bad, []);
  // The Foundry bridge routes take only a Foundry bridge key: any other key is not signed in there.
  for (const r of routes.filter((x) => x.path.startsWith('/api/foundry/bridge'))) for (const key of [S.K.jessRead, S.K.gmRead]) assert.equal((await call(r.method, r.path.replace(':ref', '1').replace(':id', 'x'), key, r.method === 'GET' ? undefined : {})).status, 401, r.path);
  // The Roll20 bridge routes take only a Roll20 bridge key: any other key is not signed in there.
  for (const r of routes.filter((x) => x.path.startsWith('/api/roll20/bridge'))) for (const key of [S.K.jessRead, S.K.gmRead]) assert.equal((await call(r.method, r.path, key, {})).status, 401, r.path);
  // The Owlbear Rodeo extension's routes take only an Owlbear link key: any other key is not signed in there.
  for (const r of routes.filter((x) => x.path.startsWith('/api/owlbear/') && !x.path.startsWith('/api/owlbear/pic'))) for (const key of [S.K.jessRead, S.K.gmRead]) assert.equal((await call(r.method, r.path, key, r.method === 'GET' ? undefined : {})).status, 401, r.path);
  // Table Link's companion routes take only a Table Link key.
  for (const r of routes.filter((x) => x.path.startsWith('/api/tablelink/') && x.method !== 'GET')) for (const key of [S.K.jessRead, S.K.gmRead]) assert.equal((await call(r.method, r.path, key, {})).status, 401, r.path);
  // A write key whose owner is a player is read-only too: players cannot make one.
  const made = await call('POST', '/api/keys', S.T.jess, { scope: 'scribe', worldId: S.W, label: 'sneaky', access: 'write' });
  assert.equal(made.status, 403);
  // And through MCP a read key cannot call a write tool even if it names one.
  for (const t of toolsFor(true).filter((x) => x.write)) {
    const r = await call('POST', '/mcp', S.K.gmRead, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: t.name, arguments: {} } });
    assert.ok(r.json.error || r.json.result?.isError, `${t.name} refused for a read key`);
  }
});

test('TestSecurityAuth_AdminsAreNotGmsAndPushKeysCannotRead', async () => {
  const W = `/api/worlds/${S.W}`;
  const worldGets = routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/worlds/:world/') && !/\/events$/.test(r.path));
  const admin = await call('GET', '/api/me', S.T.admin);
  assert.equal(admin.json.account.is_admin, true);
  for (const r of worldGets) for (const url of urlsFor(r).slice(0, 3)) {
    // An admin who is not a member of the world gets nothing: with a table session, or a gateway admin session.
    const a = await call('GET', url, S.T.admin);
    assert.equal(a.status, 404, `admin session ${url} -> ${a.status}`);
    const b = await call('GET', url, S.T.ads);
    assert.equal(b.status, 403, `admin gateway session ${url} -> ${b.status}`);
  }
  const adminMcp = await call('POST', '/mcp', S.T.ads, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(adminMcp.status, 401);
  // A push key is for one source's three intake routes: it reads nothing else.
  for (const r of worldGets.slice(0, 40)) for (const url of urlsFor(r).slice(0, 1)) {
    const res = await call('GET', url, S.push.key);
    assert.equal(res.status, 401, `push key ${url} -> ${res.status}`);
  }
  assert.equal((await call('GET', '/api/me', S.push.key)).status, 401);
  assert.equal((await call('POST', '/mcp', S.push.key, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  assert.equal((await call('POST', `/api/intake/${S.push.sourceId}x/entries`, S.push.key, { entries: [] })).status, 403, 'a push key is for one source');
  assert.equal((await call('POST', `/api/intake/${S.push.sourceId}/entries`, S.K.gmWrite, { entries: [] })).status, 401, 'an account key is not a push key');
  void W;
});

test('TestSecurityAuth_MediaTicketsAreSignedAndForOneAccountAndKind', async () => {
  const W = `/api/worlds/${S.W}`;
  const gmView = JSON.stringify((await call('GET', `${W}/stage`, S.T.gm)).json);
  const ticket = gmView.match(/\/api\/media\/stage\/([\w.-]+)/)![1];
  assert.equal((await call('GET', `/api/media/stage/${ticket}`)).status, 200, 'the GM ticket opens the picture');
  // Another kind of file does not open with it.
  assert.equal((await call('GET', `/api/media/sound/${ticket}`)).status, 404);
  assert.equal((await call('GET', `/api/media/voice/${ticket}`)).status, 404);
  // Changing the account or the picture breaks the signature: a player cannot turn the GM's ticket into theirs.
  const [body, mac] = ticket.split('.');
  const edit = (patch: Record<string, unknown>) => `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), ...patch })).toString('base64url')}.${mac}`;
  for (const patch of [{ a: S.ID.jess }, { w: S.W2 }, { exp: Date.now() + 1e12 }, { f: 'stg_other' }]) assert.equal((await call('GET', `/api/media/stage/${edit(patch)}`)).status, 404, JSON.stringify(patch));
  assert.equal((await call('GET', `/api/media/stage/${body}.`)).status, 404);
  assert.equal((await call('GET', `/api/media/stage/${mac}.${body}`)).status, 404);
  // A player's own ticket for a picture they may see opens only that: show a card to tom only.
  const tomCards = JSON.stringify((await call('GET', `${W}/stage`, S.T.tom)).json);
  for (const t of ticketsIn(tomCards)) assert.equal(ticketOwner(t), S.ID.tom);
  const jessCards = JSON.stringify((await call('GET', `${W}/stage`, S.T.jess)).json);
  assert.ok(!jessCards.includes(tok('stage_card_tom')), 'a card shown to tom is not in the view of jess');
  // Hiding a picture takes it away even from a ticket already handed out (the check runs on every request).
  const card = S.ids.card[1];
  await call('POST', `${W}/stage/cards/${card}/show`, S.T.gm, { to: [S.ID.tom] });
  const shown = JSON.stringify((await call('GET', `${W}/stage`, S.T.tom)).json);
  const tomTicket = ticketsIn(shown)[0];
  assert.ok(tomTicket, 'tom is shown the picture');
  assert.equal((await call('GET', `/api/media/stage/${tomTicket}`)).status, 200);
  await call('POST', `${W}/stage/cards/${card}/hide`, S.T.gm, {});
  assert.equal((await call('GET', `/api/media/stage/${tomTicket}`)).status, 404, 'hiding the card takes the picture away');
});

// ---- the live streams, read last -------------------------------------------------------------------------------------------

test('TestSecurityCrawl_LiveEventsCarryNoSecretsToTheWrongViewer', async () => {
  // Make some more things happen while the streams are open.
  const W = `/api/worlds/${S.W}`;
  await call('PATCH', `${W}/live/combatants/${all<any>(deps.db, 'SELECT id FROM combatants WHERE world_id = ? LIMIT 1', S.W)[0].id}`, S.T.gm, { damage: 3 });
  await call('POST', `${W}/live/combat/next`, S.T.gm, {});
  await call('POST', `${W}/sessionchat/chat/party`, S.T.tom, { body: `${tok('chat_party')} again` });
  await new Promise((r) => setTimeout(r, 300));
  const leaks: string[] = [];
  for (const who of ['jess', 'tom', 'guest', 'gm'] as const) {
    for (const m of leaksFor(who, taps[who].text).filter((x) => !x.eventsOk)) leaks.push(`${who}'s live stream carried "${m.id}" (${m.where})`);
    for (const t of ticketsIn(taps[who].text)) if (ticketOwner(t) !== S.ID[who]) leaks.push(`${who}'s live stream carried a ticket made for someone else`);
  }
  assert.ok(taps.jess.text.length > 500 && taps.gm.text.length > taps.jess.text.length, 'the streams carried the seeding');
  report(leaks);
  void MODEL_HOST;
});

// ---- the crawler itself ----------------------------------------------------------------------------------------------------

test('TestSecurityCrawl_PlayersStillGetNothingAfterEverythingElseHasRun', async () => {
  // The same crawl again, now that the model features ran, the write routes were tried and the streams carried more.
  const leaks: string[] = [];
  for (const v of viewers()) leaks.push(...(await crawlGets(v)).leaks);
  report(leaks);
});

/** Seeded secrets that no HTTP response carries to anyone (bytes of a picture), so they are checked another way. */
const NOT_IN_JSON = new Set(['gm_search_query', 'libfile_party', 'libfile_gm_on_party', 'libfile_broker', 'libfile_classified', 'libfile_on_dmpage', 'stage_image', 'item_image', 'import_image_party', 'import_image_gm', 'import_image_dmpage', 'audit_path', 'key_secret_jess', 'key_secret_tom', 'key_secret_blanket', 'tavern_seed']);

test('TestSecurityCrawl_EverySeededSecretCanBeReadByWhoOwnsIt', () => {
  // A crawl that never saw a secret proves nothing about it. Every marker was read, in some response or stream,
  // by someone who may read it (the GM for GM-only things, a player for a player's own).
  for (const who of ['gm', 'jess', 'tom', 'guest'] as const) if (taps[who]) noteRead(who, taps[who].text);
  const missing = Object.values(markers).filter((m) => !m.seen.includes('gm2') && !NOT_IN_JSON.has(m.id) && ![...m.seen].some((w) => readBy.get(m.id)?.has(w)));
  assert.deepEqual(missing.map((m) => `${m.id} (${m.where})`), [], '\nNo one allowed to read these was ever shown them: the seed did not land, or the crawl cannot reach them');
});

test('TestSecurityCrawl_TheCrawlerCatchesALeakWhenOneIsMade', async () => {
  const W = `/api/worlds/${S.W}`;
  // Share a GM-only page by mistake: the player crawl must notice.
  assert.equal((await call('PUT', `${W}/library/pages/${S.pages.gm.id}/level`, S.T.gm, { level: 'party' })).status, 200);
  const player = await crawlGets(viewers()[0]);
  assert.ok(player.leaks.some((l) => l.includes('"gm_page"')), 'the player crawl flags a shared GM page');
  assert.equal((await call('PUT', `${W}/library/pages/${S.pages.gm.id}/level`, S.T.gm, { level: 'gm' })).status, 200);
  // Downgrade a classified page to GM-only by mistake: the AI crawl must notice (models read GM-only pages).
  assert.equal((await call('PUT', `${W}/library/pages/${S.pages.classified.id}/level`, S.T.gm, { level: 'gm' })).status, 200);
  const model = await crawlGets({ who: 'gm', token: S.T.gm, label: 'gm as a model', headers: CALLER_MODEL }, (t) => classifiedIn(t));
  assert.ok(model.leaks.some((l) => l.includes('"classified_page"')), 'the AI crawl flags a classified page a model can read');
  assert.equal((await call('PUT', `${W}/library/pages/${S.pages.classified.id}/level`, S.T.gm, { level: 'classified' })).status, 200);
  const again = await crawlGets({ who: 'gm', token: S.T.gm, label: 'gm as a model', headers: CALLER_MODEL }, (t) => classifiedIn(t));
  assert.deepEqual(again.leaks, []);
});

// ---- source keys: the per-account view, sharing, blanket keys ------------------------------------------------------------------

test('TestSecurityCrawl_KeyPagesAreOnlyForTheKeyHolderUntilShared', async () => {
  const W = `/api/worlds/${S.W}`;
  const page = (id: string, token: string) => call('GET', `${W}/library/pages/${id}`, token);
  // A's per-user key sees a page the source marks private: A reads only its player copy (no secret post); B, C and the guest cannot open it.
  const a = await page(S.pages.keyJess.id, S.T.jess);
  assert.equal(a.status, 200);
  assert.ok(a.text.includes(tok('key_page_jess')) && !a.text.includes(tok('key_page_jess_secret')));
  for (const [who, t] of [['tom', S.T.tom], ['guest', S.T.guest]] as const) assert.equal((await page(S.pages.keyJess.id, t)).status, 404, who);
  // A blanket key's page: no player opens it, and the escalation holds it for the GM alone.
  const blanket = one<any>(deps.db, 'SELECT id FROM pages WHERE world_id = ? AND external_id = ?', S.W, 'kanka:4').id;
  for (const t of [S.T.jess, S.T.tom, S.T.guest]) assert.equal((await page(blanket, t)).status, 404);
  const q = (await call('GET', `${W}/source-keys/escalations`, S.T.gm)).text;
  assert.ok(q.includes(tok('blanket_page')), 'the GM queue has the hidden context');
  for (const [who, t] of [['jess', S.T.jess], ['tom', S.T.tom]] as const) {
    const look = await call('GET', `${W}/source-keys/lookup?q=Blanket`, t);
    assert.ok(!leaksFor(who, look.text).length, `${who}'s lookup`);
    assert.ok(!(await call('GET', `${W}/source-keys/escalations`, t)).text.includes(tok('blanket_page')));
  }
  // A shares it with B: B reads the same player copy; the guest does not; the secret post is still cut.
  assert.equal((await call('POST', `${W}/library/pages/${S.pages.keyJess.id}/share`, S.T.jess, { to: [S.ID.tom] })).status, 201);
  const b = await page(S.pages.keyJess.id, S.T.tom);
  assert.equal(b.status, 200);
  assert.deepEqual(JSON.parse(b.text).body, JSON.parse(a.text).body);
  assert.ok(!b.text.includes(tok('key_page_jess_secret')));
  assert.equal((await page(S.pages.keyJess.id, S.T.guest)).status, 404);
  assert.ok((await call('GET', `${W}/library/search?q=Jessamine`, S.T.tom)).text.includes(S.pages.keyJess.id));
  // After the unshare, B no longer sees it (page, search or bulk).
  assert.equal((await call('DELETE', `${W}/library/pages/${S.pages.keyJess.id}/share?to=${S.ID.tom}`, S.T.jess)).status, 200);
  assert.equal((await page(S.pages.keyJess.id, S.T.tom)).status, 404);
  assert.ok(!(await call('GET', `${W}/library/search?q=Jessamine`, S.T.tom)).text.includes(S.pages.keyJess.id));
  assert.ok(!(await call('POST', `${W}/library/pages/bulk`, S.T.tom, { ids: [S.pages.keyJess.id] })).text.includes(tok('key_page_jess')));
  // And the crawl as every player is still clean.
  const leaks: string[] = [];
  for (const v of viewers()) leaks.push(...(await crawlGets(v)).leaks);
  report(leaks);
});
