// Can the agent use all of Alexandria? Every MCP tool is driven through the real
// GM agent harness by a scripted fake chat model (an in-test fake fetch that
// answers the agent's request with a tool_call for the named tool), and every
// read tool through the player harness. The tools are listed at run time
// (toolsFor), so a tool added later is covered without touching this file;
// its arguments come from its schema unless ARGS has a better set.
//
//   GM harness     read tools run; write tools become pending actions that run
//                  when the GM approves them (or at once when auto-approved).
//   Player harness no write tool is offered, and a call to one is refused.
//   Both           no classified text, and for players no GM-only text, is ever
//                  in a request a model receives.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all, one, run } from '../src/core/db.ts';
import { allTools, toolsFor } from '../src/routes/mcpServer.ts';
import { offerableTools, selectTools } from '../src/features/agent/intent.ts';
import { putBoard } from '../src/features/battlemap/board.ts';
import { startFakeModels } from '../scripts/fake-models.ts';
import { toneWav } from './soundTone.ts';

// Secrets, one unique marker each. GM-only text may reach the GM's agent; it must never reach a player's.
const GM_PAGE = 'GMSECRET_PAGE the smuggler queen keeps her treasury beneath the lighthouse cellar';
const GM_CALLOUT = 'GMSECRET_CALLOUT the harbour council secretly answers to the queen of smugglers';
const GM_ITEM_NOTE = 'GMSECRET_ITEMNOTE this lantern is cursed by the drowned king';
const GM_PERSON = 'GMSECRET_PERSON the spymaster of the red harbour';
const GM_BROKER = 'GMSECRET_BROKERNOTE the keeper sells fog charts to the smugglers';
const CLASSIFIED = 'sunken bell opens only when three silver keys turn together at the ebb tide';
const GM_ONLY = [GM_PAGE, GM_CALLOUT, GM_ITEM_NOTE, GM_PERSON, GM_BROKER].map((s) => s.split(' ')[0]);

const cleanups: (() => void | Promise<void>)[] = [];
after(async () => { for (const c of cleanups) await c(); });

interface Seen { who: 'gm' | 'player' | 'other'; body: string }
const model = {
  /** What the next agent request is told to do. */
  script: null as null | { tool: string; args: unknown },
  /** Every request any model job received, whole. */
  seen: [] as Seen[],
  /** The tool result the agent got back for the last scripted call. */
  lastResult: '',
  offered: [] as string[][],
};

const AGENT_SYSTEM = /^You are (Minerva, the assistant of the Game Master|.+, the information broker)/;
const reply = (message: any) => new Response(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });

const fakes = await startFakeModels(0);
cleanups.push(() => fakes.close());
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-coverage-'));
cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
const dataDir = path.join(tmp, 'data');
const put = (rel: string, buf: Buffer) => { fs.mkdirSync(path.dirname(path.join(dataDir, rel)), { recursive: true }); fs.writeFileSync(path.join(dataDir, rel), buf); };
put('music/dungeon/tense/dripping.wav', toneWav(1, 147));
put('ambience/rain/steady.wav', toneWav(1, 800));
put('sfx/doors/creak.wav', toneWav(0.5, 520));

const fakeFetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (u.startsWith('http://fake.test/')) {
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const sys = body?.messages?.[0]?.role === 'system' ? String(body.messages[0].content) : '';
    const agent = u.endsWith('/chat/completions') && AGENT_SYSTEM.test(sys);
    model.seen.push({ who: agent ? (sys.includes('Game Master') ? 'gm' : 'player') : 'other', body: init?.body ?? '' });
    if (agent) {
      const last = body.messages[body.messages.length - 1];
      if (last.role === 'tool') { model.lastResult = String(last.content); return reply({ role: 'assistant', content: 'Done.' }); }
      model.offered.push((body.tools ?? []).map((t: any) => t.function.name));
      if (!model.script) return reply({ role: 'assistant', content: 'Nothing to do.' });
      return reply({ role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: model.script.tool, arguments: JSON.stringify(model.script.args) } }] });
    }
    // Every other job (sculpting, statblocks, session summaries, voice, the broker) goes to the stock fake models.
    return fetch(u.replace('http://fake.test/v1', fakes.baseUrl), init);
  }
  // The free content sources (import_content, list_content_books): one small book, never the real services.
  if (u.startsWith('https://api.open5e.com/')) {
    const tob = { key: 'tob', name: 'Tome of Beasts', licenses: [{ name: 'OPEN GAME LICENSE Version 1.0a', key: 'ogl-10a' }], publisher: { name: 'Kobold Press' } };
    const list = new URL(u).pathname.replace(/^\/v2\/|\/$/g, '');
    const results = list === 'documents' ? [tob] : list === 'conditions' ? [{ name: 'Void Sick', document: { key: 'tob' }, descriptions: [{ desc: 'You feel the void.' }] }] : [];
    return new Response(JSON.stringify({ count: results.length, next: null, results }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.startsWith('https://raw.githubusercontent.com/5e-bits/')) return new Response(u.endsWith('5e-SRD-Conditions.json') ? JSON.stringify([{ index: 'dazed', name: 'Dazed', desc: ['You are dazed.'] }]) : '404: Not Found', { status: u.endsWith('5e-SRD-Conditions.json') ? 200 : 404 });
  return fetch(url, init);
}) as typeof fetch;

const made = createApp({
  noScheduler: true, dataDir, vaultsDir: path.join(tmp, 'vaults'), fetch: fakeFetch,
  env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_MODEL_CHAT_URL: 'http://fake.test/v1', ALX_MODEL_CHAT_MODEL: 'fake', ALX_MODEL_VOICE_URL: 'http://fake.test/v1', ALX_MODEL_VOICE_MODEL: 'kokoro' },
});
const server = made.app.listen(0);
await new Promise((r) => server.once('listening', r));
cleanups.push(() => { server.close(); server.closeAllConnections?.(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const deps = made.deps;

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* text */ }
  return { status: r.status, body: json };
}
async function ok(method: string, url: string, token?: string, body?: unknown) {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
}

// ---- the world --------------------------------------------------------------

const T: Record<string, string> = {};
const ID: Record<string, string> = {};
T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
T.ads = (await ok('POST', '/api/admin-auth/login', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
ID.gm = (await ok('POST', '/api/admin/accounts', T.ads, { username: 'dungeon', password: 'gm password 123' })).account.id;
T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
const W = (await ok('POST', '/api/admin/worlds', T.ads, { name: 'Coverageland', gmAccountId: ID.gm })).id;
const w = (p: string) => `/api/worlds/${W}${p}`;
for (const name of ['jess', 'tom', 'ana']) {
  const inv = await ok('POST', w('/invites'), T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name });
  T[name] = j.token;
  ID[name] = j.account.id;
}
const gm = (m: string, u: string, b?: unknown) => ok(m, w(u), T.gm, b);
const as = (who: string) => (m: string, u: string, b?: unknown) => ok(m, w(u), T[who], b);

ID.saltmarsh = (await gm('PUT', '/library/pages', { path: 'places/Saltmarsh', visibility: 'party', markdown: `---\nknowledge: local\n---\n# Saltmarsh\nSaltmarsh is a fishing town ruled by the harbour council of seven captains.\n\n> [!secret] GM\n> ${GM_CALLOUT}\n` })).id;
ID.dmpage = (await gm('PUT', '/library/pages', { path: 'gm/Queen', visibility: 'gm', markdown: `# Queen\n${GM_PAGE}.\n` })).id;
await gm('PUT', '/library/pages', { path: 'classified/Vault', visibility: 'classified', markdown: `# Vault\nThe harbour vault: the ${CLASSIFIED}.\n` });
ID.item = (await gm('POST', '/inventory', { owner: ID.jess, name: 'Brass lantern', qty: 1, note: 'Hums near water', gmNote: GM_ITEM_NOTE, reason: 'Found in the lighthouse' })).id;
await gm('POST', '/inventory', { owner: ID.tom, name: 'Healing potion', qty: 2, reason: 'From the temple' });
await gm('POST', '/live/ledger', { owner: ID.jess, amountCp: 5000, note: 'Reward' });
await gm('POST', '/live/ledger', { owner: 'party', amountCp: 2000, note: 'Loot' });
await gm('POST', '/people', { name: 'Spymaster', role: GM_PERSON, visibility: 'gm' });
await gm('POST', '/people', { name: 'Odo Fennick', role: 'Harbour clerk', visibility: 'party' });
await gm('POST', '/broker/notes', { topic: 'Keeper', text: GM_BROKER, knowledge: 'local' });
await gm('POST', '/stage/cards', { kind: 'text', title: 'Staged note', text: `${GM_PAGE} (staged, not shown)` });
await gm('POST', '/sound/rescan', {});
await gm('POST', '/sound/scenes', { name: 'Rainy night', layers: [{ kind: 'rain', volume: 0.4 }] });
await gm('POST', '/voice/presets', { name: 'Narrator', voice: 'af_heart', speed: 1, effect: 'none', target: 'table' });
await gm('PUT', '/worldlore/config', { kind: 'library', root: 'WorldLore', defaultLevel: 'party' });
await gm('PATCH', '/settings', { agentAutoApprove: [], sheetRerolls: true });
await gm('POST', '/minerva/enable', {});
// Three players asked the broker; the requests are set to the states the GM's tools act on.
for (const [who, q] of [['jess', 'Who rules Saltmarsh?'], ['tom', 'How much is the ferry?'], ['ana', 'Where is the lighthouse?']] as const) {
  const quote = await as(who)('POST', '/broker/quote', { question: q });
  await as(who)('POST', '/broker/ask', { quoteId: quote.quoteId });
}
const brokerIds = all<any>(deps.db, 'SELECT id FROM broker_requests WHERE world_id = ? ORDER BY created_at, rowid', W).map((r) => r.id);
assert.ok(brokerIds.length >= 3, 'three broker requests were made');
run(deps.db, `UPDATE broker_requests SET status = 'waiting' WHERE id = ?`, brokerIds[1]);
run(deps.db, `UPDATE broker_requests SET status = 'pricing' WHERE id = ?`, brokerIds[2]);
// A player's coin request waits for the GM.
await as('jess')('POST', '/live/ledger', { owner: 'me', amountCp: -50, note: 'A round of drinks' });

// ---- driving a tool through a harness ---------------------------------------

const AGENT = w('/agent');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Driven { result: string; offered: string[]; actions: any[]; text: string }
/** One chat, one message; the scripted model calls `tool` with `args`. */
async function drive(who: 'gm' | 'jess', tool: string, args: unknown): Promise<Driven> {
  model.script = { tool, args };
  model.lastResult = '';
  model.offered.length = 0;
  const chat = await ok('POST', `${AGENT}/chats`, T[who === 'gm' ? 'gm' : 'jess'], {});
  await ok('POST', `${AGENT}/chats/${chat.id}/messages`, T[who === 'gm' ? 'gm' : 'jess'], { text: `Please run the ${tool.replace(/_/g, ' ')} tool for the table` });
  for (let i = 0; i < 400; i++) {
    const c = await ok('GET', `${AGENT}/chats/${chat.id}`, T[who === 'gm' ? 'gm' : 'jess']);
    if (!c.busy) {
      const last = c.messages.filter((m: any) => m.role === 'assistant' && m.status !== 'working').at(-1);
      assert.notEqual(last?.status, 'error', `${tool}: the agent failed: ${last?.text}`);
      return { result: model.lastResult, offered: model.offered.flat(), actions: c.actions, text: last?.text ?? '' };
    }
    await wait(15);
  }
  throw new Error(`${tool}: the agent never finished`);
}

/** What the agent hands back when a tool did not work. */
const FAILED = /^(Error \d+|Unknown tool|Missing |The call failed)/;

// ---- arguments ---------------------------------------------------------------

type Maker = () => Promise<Record<string, unknown>> | Record<string, unknown>;
const memo = new Map<string, Promise<any>>();
/** Build something once (a person, a draft...) the first time a tool needs it. */
const once = <X,>(key: string, make: () => Promise<X>): Promise<X> => { if (!memo.has(key)) memo.set(key, make()); return memo.get(key)!; };
const minutes = async () => (await gm('GET', '/clock')).minutes as number;
const person = () => once('person', async () => (await gm('POST', '/people', { name: 'Old Hennet', role: 'Lighthouse keeper', visibility: 'party' })).id as string);
const combatant = (n: string) => once(`cb-${n}`, async () => (await gm('POST', '/live/combatants', { name: n, initiative: 10, hp: 20, maxHp: 20, ac: 12 })).id as string);
const draft = () => once('draft', async () => (await gm('POST', '/sessionlog/drafts', { from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date().toISOString(), title: 'Session 1' })).id as string);
const encounter = (n: string) => once(`enc-${n}`, async () => (await gm('POST', '/encounters', { accountIds: [ID.tom], npcName: `Stranger ${n}`, line: 'Hello there.' }))[0].id as string);
// Handwriting intake: on, and one GM document (a photo; with no vision model its page waits).
const hwDoc = () => once('hw-doc', async () => {
  await gm('PUT', '/mods/handwriting-intake/enabled', { on: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const r = await fetch(`${base}${w('/handwriting/docs')}?name=coverage.png`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${T.gm}` }, body: png });
  if (!r.ok) throw new Error(`handwriting upload ${r.status}: ${await r.text()}`);
  return (await r.json()).id as string;
});
const quickEvent = (n: string) => once(`qe-${n}`, async () => (await gm('POST', '/quick-events', { kind: 'recall', title: `Recall ${n}`, prompt: 'What do you remember?', timerS: 60 })).id as string);
const bibArticle = (n: string) => once(`bib-${n}`, async () => (await gm('POST', '/biblio/articles', { title: `Biblio ${n}`, level: 'party', body: 'A Biblio article for the test.' })).id as string);
const lorePage = (n: string) => once(`lore-${n}`, async () => (await gm('POST', '/worldlore/pages', { path: `Test/${n}`, title: n, markdown: `# ${n}\nA page for the test.\n`, level: 'party', by: 'the GM' })).id as string);
const card = () => once('card', async () => (await gm('POST', '/stage/cards', { kind: 'text', title: 'Shown card', text: 'On the stage.', show: true })).id as string);
const mark = (n: string) => once(`mark-${n}`, async () => (await gm('POST', '/map/world/marks', { kind: 'pin', x: 20, y: 30, label: n })).id as string);
const scene = () => once('scene', async () => (await gm('POST', '/scenes', { name: 'Coverage scene', parts: { table: { mapId: 'world', pic: 'none' }, sound: { stopOthers: true } } })).name as string);
const pendingCoin = () => once('coin', async () => (await gm('GET', '/approvals')).coin[0].id as string);
const request = () => once('request', async () => (await as('jess')('POST', '/requests', { kind: 'question', title: 'Can I recall the keeper?', body: 'Jessamine grew up here.' })).id as string);
const gmTemplate = () => once('gm-template', async () => (await gm('POST', '/templates', { kind: 'library', name: 'Coverage page', spec: { sections: ['Overview'] } })).id as string);
const sheetNote = () => once('sheet-note', async () => (await gm('POST', `/sheet/${ID.jess}/gm-notes`, { kind: 'goal', text: 'Ask the keeper about the lamp.' })).fromGm.at(-1).id as string);
const movableItem = () => once('movable', async () => (await gm('POST', '/inventory', { owner: ID.tom, name: 'Rope', qty: 3, reason: 'Bought' })).id as string);

const shopId = () => once('shop', async () => (await gm('POST', '/shop/generate', { kind: 'general', size: 'town', seed: 'cov', save: true, status: 'open' })).shop.id as string);
const poiId = () => once('poi', async () => (await gm('POST', '/travel/pois', { name: 'Coverage cairn', x: 50, y: 50 })).id as string);
const travelRoute = () => once('travelroute', async () => { await gm('POST', '/travel/routes', { points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], legs: [{ terrain: 'road', dist: 48 }], toLabel: 'Coverage Ford', activate: true }); return 'ok'; });
const shopItem = () => once('shopitem', async () => (await gm('POST', '/shop/items', { name: 'Coverage Lantern', cost: '2 gp' })).id as string);

// Foundry: a map picture in the library, and a token on a linked scene (as the bridge module would have sent).
const foundryPic = () => once('fpic', async () => {
  put(`libfiles/${W}/lf_covmap`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
  run(deps.db, "INSERT INTO libfiles_files (id, world_id, page_id, name, kind, level, mime, family, size, by_id, at) VALUES ('lf_covmap', ?, ?, 'cove.png', 'map', 'party', 'image/png', 'image', 12, NULL, ?)", W, ID.saltmarsh, new Date().toISOString());
  return 'lib:lf_covmap';
});
const foundryToken = () => once('ftoken', async () => {
  const at = new Date().toISOString();
  run(deps.db, "INSERT INTO foundry_scenes (world_id, scene_id, name, map_id, pic, seen_at) VALUES (?, 'covscene', 'Cove', 'world', 'none', ?)", W, at);
  run(deps.db, "INSERT INTO map_marks (id, world_id, map_id, author_id, kind, data, visibility, hidden_by_gm, created_at) VALUES ('mk_covtoken', ?, 'world', ?, 'pin', ?, 'party', 0, ?)", W, ID.gm, JSON.stringify({ x: 10, y: 10, label: 'Cove goblin', token: { scene: 'covscene', id: 'tok1', actor: null, account: null, size: 0.02, disposition: -1, player: false } }), at);
  run(deps.db, "INSERT INTO foundry_tokens (world_id, scene_id, token_id, mark_id) VALUES (?, 'covscene', 'tok1', 'mk_covtoken')", W);
  return 'mk_covtoken';
});

// A battle board an Owlbear room sent, with one token Alexandria may move.
const covBoard = () => once('covboard', async () => { putBoard(deps.db, W, 'owlbear', { id: 'covroom', name: 'Cove', feet: 5, canMove: true }, [{ id: 'cov-tok', name: 'Cove goblin', x: 0.5, y: 0.5 }]); return 'covroom'; });

/** Arguments that need real ids or values. A tool not listed gets values made from its schema. */
// DownTime: the house rule on, a fresh task per tool, a round open or closed as the tool needs.
const dtOn = () => once('downtime-on', async () => { await gm('PUT', '/mods/downtime/enabled', { on: true }); return true; });
const dtTask = async (label: string, reward?: unknown) => { await dtOn(); return (await gm('POST', '/downtime/tasks', { player: ID.jess, activity: { name: `Coverage ${label}`, tier: 'common' }, reward })).id as string; };
const dtNoRound = async () => { await dtOn(); await call('POST', w('/downtime/rounds/current/cancel'), T.gm, {}); };
const dtRound = async () => { await dtOn(); if (!(await gm('GET', '/downtime/rounds/current')).round) await gm('POST', '/downtime/rounds', { days: 1, advance: false }); };
// A pending random event of Jess's: every downtime day has one (chance 100), on a fresh task each time
// (a task that already had an event this round gets no second one).
let dtEvents = 0;
const dtEvent = async () => {
  await dtRound();
  await gm('PATCH', '/settings', { downtimeEventChance: 100 });
  const t = await gm('POST', '/downtime/tasks', { player: ID.jess, activityId: 'pre-cellar' }).catch(async () => gm('POST', '/downtime/tasks', { player: ID.jess, activity: { name: `Coverage event ${++dtEvents}`, tier: 'rare' } }));
  const p = await gm('POST', '/downtime/rounds/current/pick', { player: ID.jess, picks: [{ taskId: t.id, days: 1 }] });
  if (!p.events?.[0]) throw new Error('no event: ' + JSON.stringify(p).slice(0, 300));
  return p.events[0].id as string;
};

const ARGS: Record<string, Maker> = {
  import_content: () => ({ source: 'open5e', books: ['tob'], kinds: ['condition'] }),
  roll_table: () => once('tables', async () => { await gm('POST', '/tables/starters', {}); return 'ok'; }).then(() => ({ name: 'Trinkets' })),
  draw_card: async () => { await once('tables', async () => { await gm('POST', '/tables/starters', {}); return 'ok'; }); return { deckId: (await gm('GET', '/tables')).decks[0].id, to: 'table' }; },
  delve_turn: async () => ({ delveId: (await gm('POST', '/delve/d', { name: `Coverage crypt ${Math.random().toString(36).slice(2, 8)}` })).id, action: 'explore' }),
  lock_page: async () => { const p = `Coverage/Locked ${Math.random().toString(36).slice(2, 8)}.md`; await gm('PUT', '/library/pages', { path: p, body: 'behind a door', visibility: 'gm' }); return { pageId: p, answers: ['open sesame'] }; },
  hide_find: () => ({ label: 'A loose stone', places: ['app:inventory'], text: 'dust' }),
  find_hidden_to_share: () => ({}),
  give_page_to_player: async () => { const p = `Coverage/Own ${Math.random().toString(36).slice(2, 8)}.md`; await gm('PUT', '/library/pages', { path: p, body: 'mine', visibility: 'gm' }); return { pageId: p }; },
  give_hidden_part: async () => { const p = `Coverage/Part ${Math.random().toString(36).slice(2, 8)}.md`; await gm('PUT', '/library/pages', { path: p, body: 'open\n\n> [!secret] Mine\n> hush', visibility: 'party' }); const l = await gm('GET', `/locks/parts/${encodeURIComponent(p)}`); return { pageId: p, key: (l.parts ?? l.body?.parts)[0].key, players: [] }; },
  set_person_standing: async () => ({ personId: await person(), by: 1, note: 'helped at the docks' }),
  tick_faction: async () => ({ factionId: (await gm('POST', '/factions/f', { name: `Coverage guild ${Math.random().toString(36).slice(2, 8)}` })).id, by: 1 }),
  set_weather: async () => { const r = (await gm('GET', '/weather')).regions[0]; return { regionId: r.id, label: r.ladder[0].label }; },
  weather_source: async () => ({ source: 'dice' }),
  start_challenge: () => ({ template: 'chase', title: `Coverage chase ${Math.random().toString(36).slice(2, 8)}` }),
  score_challenge: async () => ({ challengeId: (await gm('POST', '/challenges/c', { template: 'heist', start: true, title: `Coverage heist ${Math.random().toString(36).slice(2, 8)}` })).id, skill: 'Stealth', outcome: 'success' }),
  make_quest: () => ({ title: `Coverage quest ${Math.random().toString(36).slice(2, 8)}`, steps: ['Find the well'] }),
  set_quest_status: async () => ({ questId: (await gm('POST', '/quests/q', { title: `Coverage status ${Math.random().toString(36).slice(2, 8)}` })).id, status: 'done' }),
  make_table: () => ({ name: `Coverage table ${Math.random().toString(36).slice(2, 8)}`, die: 'd4', rows: [{ min: 1, max: 4, text: 'a thing' }] }),
  run_macro: () => once('macro', async () => { await gm('POST', '/actions/macros', { name: 'Coverage roll', steps: [{ action: 'dice.roll' }] }); return 'ok'; }).then(() => ({ macro: 'Coverage roll' })),
  share_library_item: () => ({ kind: 'page', id: ID.saltmarsh, to: 'party', notify: true }),
  read_page: () => ({ page: ID.saltmarsh }),
  cache_drop: async () => ({ id: (await gm('POST', '/cache', { title: `Coverage ${Math.random()}`, text: 'A note to drop.' })).id }),
  foundry_send_handout: () => ({ page: ID.saltmarsh }),
  foundry_send_map: async () => ({ pic: await foundryPic(), name: 'Cove' }),
  foundry_move_token: async () => ({ token: await foundryToken(), x: 40, y: 60 }),
  board_move_token: async () => ({ board: `owlbear:${await covBoard()}`, token: 'cov-tok', x: 2.5, y: 2.5 }),
  link_token: async () => ({ combatant: await combatant('Goblin 1'), token: `owlbear:${await covBoard()}:cov-tok` }),
  look_at_table: () => once('tablelink', async () => { await gm('POST', '/tablelink/key', {}); return 'ok'; }).then(() => ({})),
  roll20_send_handout: () => ({ page: ID.saltmarsh }),
  owlbear_link: () => once('owlbear', async () => { await gm('POST', '/owlbear/key', {}); return 'ok'; }).then(() => ({ lead: 'alexandria' })),
  search_library: () => ({ query: 'Saltmarsh' }),
  search_world: () => ({ query: 'Saltmarsh' }),
  related_pages: () => ({ page: ID.saltmarsh }),
  story_bible: () => ({ q: 'Saltmarsh' }),
  get_inventory: () => ({ owner: 'me' }),
  ask_broker_quote: () => ({ question: 'Who rules Saltmarsh?' }),
  list_world_events: () => ({ days: 7 }),
  get_item_card: () => ({ itemId: ID.item }),
  link_item_page: () => ({ itemId: ID.item, pageId: ID.saltmarsh }),
  lookup_rule: () => ({ query: 'grapple' }),
  lookup_term: () => ({ term: 'fireball', kind: 'spell' }),
  read_term: () => ({ id: 'dnd-2024:monster-goblin-warrior' }),
  search_compendium: () => ({ query: 'fireball', kind: 'spell' }),
  read_compendium_entry: () => ({ id: 'dnd-2024:monster-goblin-warrior' }),
  read_spell: () => ({ id: 'srd:fireball' }),
  draft_spell_recipe: () => ({ result: 'Scorching Ray', prereqs: ['Fire Bolt', 'Burning Hands'], stats: { int: 13 } }),
  generate_names: () => ({ race: 'elf', count: 3, seed: 'cov' }),
  generate_items: () => ({ rarity: 'rare', seed: 'cov' }),
  generate_coins: () => ({ mode: 'hoard', level: 4, seed: 'cov' }),
  save_page: () => ({ path: 'agent/Tool test', markdown: '# Tool test\nA page the agent saved.' }),
  add_person: () => ({ name: 'Captain Brask', role: 'Harbour council', kind: 'rival', visibility: 'party' }),
  add_quote: async () => ({ personId: await person(), text: 'The tide waits for no one.', said: 'Session 1' }),
  schedule_session: () => ({ title: 'Game night', startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), endsAt: new Date(Date.now() + 7 * 86_400_000 + 3 * 3_600_000).toISOString() }),
  send_quick_event: () => ({ kind: 'recall', title: 'The keeper', prompt: 'Does anyone remember the keeper?', timerS: 30 }),
  add_item: () => ({ owner: 'party', name: 'Coil of rope', qty: 1, reason: 'Found' }),
  add_coin: () => ({ owner: 'party', amountCp: 250, note: 'Found in a barrel' }),
  decide_request: async () => ({ id: await request(), decision: 'rejected', reply: 'Not yet.' }),
  send_broker_offer: () => ({ title: 'The dark lighthouse', info: 'Someone paid the keeper to let it go dark.', priceCp: 150, targets: ['party'] }),
  add_broker_note: () => ({ topic: 'Ferry', text: 'The ferry costs two silver.', knowledge: 'common' }),
  broker_answer: () => ({ id: brokerIds[0], answer: 'The harbour council of seven captains rules the town.' }),
  broker_deliver: () => ({ id: brokerIds[1] }),
  broker_refuse: () => ({ id: brokerIds[2], note: 'Not for sale.' }),
  add_combatant: () => ({ name: 'Goblin Boss', initiative: 14, hp: 21, ac: 17 }),
  damage_combatant: async () => ({ combatant: await combatant('Goblin 1'), amount: 4 }),
  create_template: async () => ({ name: 'Coverage ritual', description: 'A ritual', perspective: 'gm', category: 'Story', fields: [{ key: 'place', label: 'Place', type: 'text' }], body: 'A ritual at {{place}}.' }),
  set_initiative: async () => ({ combatant: await combatant('Goblin 1'), value: 14 }),
  heal_combatant: async () => ({ combatant: await combatant('Goblin 1'), amount: 2 }),
  set_conditions: async () => ({ combatant: await combatant('Goblin 1'), conditions: ['Prone'] }),
  give_temp_hp: async () => ({ combatant: await combatant('Goblin 1'), amount: 5 }),
  set_concentration: async () => ({ combatant: await combatant('Goblin 1'), spell: 'Bless' }),
  // A save is only owed to someone concentrating, and death saves belong to a downed player character.
  concentration_save: async () => ({ combatant: await once('cb-mage', async () => (await gm('POST', '/live/combatants', { name: 'Mage', initiative: 9, hp: 20, maxHp: 20, concentration: { spell: 'Bless', dc: 10 } })).id as string), result: 'pass' }),
  set_combatant_state: async () => ({ combatant: await combatant('Goblin 1'), tempHp: 0 }),
  death_save: async () => ({ combatant: await once('cb-downed', async () => (await gm('POST', '/live/combatants', { name: 'Tomas', initiative: 8, hp: 0, maxHp: 10, accountId: ID.tom })).id as string), roll: 12 }),
  remove_combatant: async () => ({ combatant: await combatant('Goblin 2') }),
  creature_turn: async () => ({ combatant: await combatant('Goblin 1') }),
  set_combat: () => ({ active: true, round: 1 }),
  make_statblock: () => ({ moduleTermId: 'dnd-2024:monster-goblin-warrior', addToCombat: true, initiative: 12 }),
  start_recording: () => ({ name: 'Session 1' }),
  advance_world_time: () => ({ preset: 'short-rest', reason: 'A rest at the inn' }),
  add_world_event: async () => ({ title: 'Harbour festival', start: (await minutes()) + 3 * 1440, visibility: 'party', kind: 'holiday' }),
  sculpt: () => ({ template: 'Tavern', values: { name: 'The Salty Dog' } }),
  send_scene: () => ({ template: 'Scene, player perspective', values: { location: 'Saltmarsh', time: 'Dusk', weather: 'Fog', description: 'You stand on the quay as the fog rolls in.' } }),
  start_game_session: () => ({ title: 'Session 1' }),
  send_table_chat: () => ({ body: 'Welcome back to Saltmarsh.' }),
  read_session_log_draft: async () => ({ draftId: await draft() }),
  edit_session_log_draft: async () => ({ draftId: await draft(), markdown: '# Session 1\nThe party reached Saltmarsh.' }),
  decide_session_date: async () => ({ draftId: await draft(), accept: false }),
  publish_session_log: async () => ({ draftId: await draft() }),
  approve_session_recap: async () => ({ draftId: await draft() }),
  edit_session_log_timeline: async () => ({ draftId: await draft(), items: [{ minutes: await minutes(), kind: 'went', text: 'Reached the old lighthouse' }] }),
  search_world_events: () => ({ q: 'festival' }),
  world_calendar_days: () => ({ days: 7 }),
  draft_session_summary: () => ({ from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date().toISOString(), title: 'Session 1' }),
  activate_scene: async () => ({ scene: await scene() }),
  play_music: () => ({ mood: 'tense', area: 'dungeon' }),
  play_ambience: () => ({ scene: 'Rainy night' }),
  play_sfx: () => ({ name: 'creak' }),
  speak: () => ({ text: 'Welcome, travellers.', preset: 'Narrator' }),
  set_npc_voice: () => ({ npc: 'Captain Vex', preset: 'Narrator' }),
  set_npc_voices: () => ({ on: true, defaultPreset: 'Narrator' }),
  show_on_stage: () => ({ kind: 'text', title: 'The lighthouse', text: 'A tall white tower on the headland.' }),
  hide_stage_card: async () => ({ cardId: await card() }),
  queue_media: () => ({ url: 'https://youtu.be/dQw4w9WgXcQ', title: 'Tavern theme' }),
  show_media: () => ({ action: 'queue' }),
  decide_approval: async () => ({ id: await pendingCoin(), action: 'approve' }),
  tie_clue_cards: async () => ({ a: (await gm('POST', '/clueboard/cards', { title: 'Coverage A' })).id, b: (await gm('POST', '/clueboard/cards', { title: 'Coverage B' })).id, label: 'coverage' }),
  move_item: async () => ({ itemId: await movableItem(), to: 'party', reason: 'Stashed for the road' }),
  add_map_mark: () => ({ kind: 'pin', x: 40, y: 50, label: 'The dark lighthouse' }),
  hide_map_mark: async () => ({ markId: await mark('A'), hidden: true }),
  delete_map_mark: async () => ({ markId: await mark('B') }),
  update_world_event: async () => ({ id: (await gm('POST', '/clock/events', { title: 'Coverage fair', start: (await minutes()) + 1440, visibility: 'gm' })).id, title: 'Coverage fair (moved)' }),
  remove_world_event: async () => ({ id: (await gm('POST', '/clock/events', { title: 'Coverage gone', start: (await minutes()) + 1440, visibility: 'party' })).id }),
  world_calendar_month: () => ({}),
  my_add_calendar_event: async () => ({ title: 'Study night', start: (await minutes()) + 2 * 1440 }),
  my_update_calendar_event: async () => ({ id: (await ok('POST', w('/clock/events'), T.jess, { title: 'Coverage plan', start: (await minutes()) + 1440 })).id, title: 'Coverage plan (moved)', sharedWith: ['gm'] }),
  my_remove_calendar_event: async () => ({ id: (await ok('POST', w('/clock/events'), T.jess, { title: 'Coverage drop', start: (await minutes()) + 1440 })).id }),
  remove_someday_event: async () => ({ id: (await gm('POST', '/clock/someday', { title: 'The dragon wakes' })).id }),
  update_person: async () => ({ personId: await person(), attitude: 'Chatty' }),
  change_player_hp: () => ({ accountId: 'jess', damage: 1, note: 'coverage' }),
  weave_bench: () => ({ character: 'jess' }),
  weave_ways: () => ({ character: 'jess', spell: 'Fire Bolt' }),
  give_reroll: () => ({ accountId: 'jess', kind: 'personal', note: 'coverage' }),
  look_at_map: () => once('map-pic', async () => {
    const r = await fetch(base + w('/files?name=dungeon.png&kind=map&title=Coverage%20dungeon'), { method: 'POST', headers: { Authorization: `Bearer ${T.gm}`, 'Content-Type': 'image/png' }, body: fs.readFileSync(path.join(import.meta.dirname, '../../web/e2e/fixtures/dungeon-map.png')) });
    const f = await r.json() as any;
    return `lib:${f.id ?? f.file?.id}`;
  }).then((pic) => ({ pic, question: 'Where is the crypt?' })),
  reveal_fog: async () => { await once('fog-on', () => gm('PUT', '/fog/map/world/enabled', { pic: 'none', enabled: true })); return { shape: 'circle', x: 40, y: 50, r: 10 }; },
  set_fog: () => ({ enabled: true }),
  run_light_scene: () => once('light-scene', async () => (await gm('POST', '/lights/scenes', { name: 'Candlelight', color: '#ff9933', brightness: 40 })).name as string).then((scene) => ({ scene })),
  // Session prep: each call drafts its own fresh prep for Jessamine, so the order the tools run in does not matter.
  edit_session_prep: async () => ({ id: (await gm('POST', '/prep', { accountIds: [ID.jess] })).preps[0].id, text: 'See you Friday at the crypt.' }),
  send_session_prep: async () => ({ ids: [(await gm('POST', '/prep', { accountIds: [ID.jess] })).preps[0].id] }),
  // The D&D Beyond import house rule is off by default: switched on the first time, and the character pasted as JSON (no network).
  import_ddb_character: async () => { await once('ddb-on', () => gm('PATCH', '/settings', { sheetDdbImport: true })); return { accountId: 'tom', json: fs.readFileSync(path.join(import.meta.dirname, '../../web/e2e/fixtures/ddb-character.json'), 'utf8') }; },
  add_sheet_bonus: () => ({ accountId: 'jess', target: 'Stealth', amount: 1, source: 'effect', label: 'Coverage blessing' }),
  remove_sheet_bonus: async () => ({ accountId: 'jess', bonusId: (await gm('POST', `/sheet/${ID.jess}/bonuses`, { target: 'all', amount: 1, label: 'to remove' })).id }),
  set_sheet_proficiency: () => ({ accountId: 'jess', key: 'Stealth', mark: 'prof' }),
  add_sheet_note: () => ({ accountId: 'jess', kind: 'goal', text: 'Find out who darkened the lighthouse.' }),
  update_sheet_note: async () => ({ accountId: 'jess', noteId: await sheetNote(), done: true }),
  // Mana is off by default: the first time a mana tool runs, it is switched on and Jessamine gets a pool.
  change_player_mana: async () => { await once('mana-on', async () => { await gm('PATCH', '/settings', { spellMana: true }); await gm('PUT', `/spells/characters/${ID.jess}`, { manaMax: 10 }); }); return { accountId: 'jess', delta: -2, note: 'coverage' }; },
  add_recall: async () => ({ personId: await person(), accountId: ID.jess, text: 'Jessamine knew him as a child.', success: true }),
  resolve_quick_event: async () => ({ id: await quickEvent('resolve') }),
  cancel_quick_event: async () => ({ id: await quickEvent('cancel') }),
  send_encounter: () => ({ accountIds: [ID.jess], templateId: 'builtin:coin' }),
  encounter_say: async () => ({ id: await encounter('say'), text: 'Lovely weather.', answers: ['It is'] }),
  end_encounter: async () => ({ id: await encounter('end') }),
  save_event_block: () => ({ name: 'Snatch', script: { start: 'a', nodes: [{ id: 'a', text: 'Grab it.', options: [{ label: 'Pocket it', next: null }] }] } }),
  save_encounter_template: () => ({ kind: 'event', name: 'Thieving crow', places: ['woods'], script: { start: 'a', nodes: [{ id: 'a', text: 'A crow steals a button.', options: [{ label: 'Shoo it', next: null }] }] } }),
  lore_read: async () => ({ id: await lorePage('Read') }),
  biblio_read: async () => ({ id: await bibArticle('Read') }),
  biblio_write: () => ({ title: 'Biblio Written', template: 'location', body: 'By the agent.', level: 'party' }),
  biblio_move: async () => ({ id: await bibArticle('Move'), parentId: await bibArticle('Parent') }),
  biblio_trash: async () => ({ id: await bibArticle('Trash') }),
  biblio_suggest: async () => ({ articleId: await bibArticle('Suggest'), body: 'A player adds a detail.' }),
  lore_write: () => ({ path: 'Test/Written', title: 'Written', markdown: '# Written\nBy the agent.', level: 'party' }),
  create_gm_template: () => ({ kind: 'guide', name: 'Coverage towns', triggers: ['town'], spec: { sections: ['Overview'] } }),
  get_gm_template: async () => ({ id: await gmTemplate() }),
  update_gm_template: async () => ({ id: await gmTemplate(), description: 'Updated by the agent' }),
  // Web research is off by default; here it is on, with the fake models server standing in for a SearXNG instance.
  web_research: async () => { await gm('PUT', '/templates/web', { enabled: true, provider: 'searxng', searxUrl: fakes.baseUrl.replace(/\/v1$/, '') }); return { queries: ['Tomonoura Japan town'] }; },
  lore_move: async () => ({ id: await lorePage('Move'), to: 'Moved' }),
  lore_delete: async () => ({ id: await lorePage('Delete') }),
  list_map_marks: () => ({ mapId: 'world' }),
  who_is: () => ({ name: 'Saltmarsh' }),
  conversation_log: () => ({ lines: [{ speaker: 'jess', text: 'We should ask the keeper about the lamp.' }] }),
  status_update: () => ({ section: 'Now', text: 'The party is in Saltmarsh.' }),
  revelation_create: () => ({ title: 'Who darkened the lamp?', conclusion: 'The keeper did.', clues: ['A ledger page', 'Oil on his hands', 'A boat at night'] }),
  revelation_mark: () => once('mystery', async () => (await gm('POST', '/minerva/revelations', { title: 'Who sank the ferry?', conclusion: 'The harbour council.', clues: ['A cut rope', 'A silent captain', 'A paid witness'] })).slug as string).then(() => ({ mystery: 'Who sank the ferry?', clue: 1, player: 'jess' })),
  codex_upsert: () => ({ name: 'Odo Fennick', section: 'notes', text: 'Keeps the harbour ledgers.' }),
  promote: () => ({ name: 'Harbour Master Pell' }),
  arc_start: async () => { await call('POST', w('/minerva/arcs/open/close'), T.gm, {}); return { title: 'Coverage arc' }; },
  arc_close: async () => { await call('POST', w('/minerva/arcs'), T.gm, { title: 'Closing arc' }); return { arc: 'open' }; },
  goal_update: () => ({ player: 'jess', goal: 'Find the keeper', heat: 'on', text: 'Seen at the quay.' }),
  my_who_is: () => ({ name: 'jess' }),
  my_goal_update: () => ({ goal: 'Find my brother', heat: 'on' }),
  read_shop: async () => ({ shop: await shopId() }),
  travel_day: async () => { await travelRoute(); return { days: 1, clock: false }; },
  poi_update: async () => ({ poiId: await poiId(), note: 'Mossy.' }),
  poi_reveal: async () => ({ poiId: await poiId() }),
  edit_item: async () => ({ item: await shopItem(), cost: '3 gp' }),
  stock_shop: async () => ({ shop: await shopId(), items: [{ item_id: await shopItem(), qty: 2 }] }),
  set_shop_status: async () => ({ shop: await shopId(), status: 'open' }),
  create_shopkeeper: async () => ({ shop: await shopId(), save_page: true }),
  generate_shop: () => ({ kind: 'magic', size: 'town', level: 5, seed: 'cov' }),
  shop_memory: async () => ({ shop: await shopId() }),
  give_shop_deal: async () => ({ shop: await shopId(), player: ID.jess, pct: 10, days: 2 }),
  present_shop: async () => ({ shop: await shopId(), players: [ID.jess], message: 'Fine wares, friend!', open: true }),
  set_money_scale: () => ({ price_pct: 10, coins: ['pp', 'gp', 'sp', 'cp'] }),
  set_town: () => ({ name: 'Coverage Harbour', size: 'town', price_pct: 20 }),
  set_party_location: () => ({ leave: true }),
  start_tavern_game: async () => { await gm('PUT', '/mods/tavern-games/enabled', { on: true }); return { game: 'trolls-dice', players: 'none', npcs: 2, pace: 0 }; },
  tavern_status: async () => { await gm('PUT', '/mods/tavern-games/enabled', { on: true }); return {}; },
  list_pbp_threads: async () => { await gm('PUT', '/mods/play-by-post/enabled', { on: true }); return {}; },
  read_pbp_thread: async () => { await gm('PUT', '/mods/play-by-post/enabled', { on: true }); return { thread: (await gm('POST', '/pbp', { title: 'Coverage scene' })).id }; },
  close_pbp_thread: async () => { await gm('PUT', '/mods/play-by-post/enabled', { on: true }); return { thread: (await gm('POST', '/pbp', { title: 'Coverage close' })).id, summary: 'It ended.' }; },
  battle_simulator: async () => { await gm('PUT', '/mods/encounter-dry-run/enabled', { on: true }); return { creature: 'Ogre', runs: 20, versions: [{ label: 'Tougher', changes: { hp: 120 } }] }; },
  encounter_dry_run: async () => { await gm('PUT', '/mods/encounter-dry-run/enabled', { on: true }); return { party: [{ level: 3 }, { level: 3 }], foes: [{ name: 'Ogre', cr: 2 }] }; },
  house_rule_grant: async () => { await gm('PUT', '/mods/inspiration-rerolls/enabled', { on: true }); return { mod: 'inspiration-rerolls', player: ID.tom, resource: 'gm', note: 'Stayed in character' }; },
  downtime_suggest: async () => { await dtOn(); return { player: 'jess', want: 'earn money' }; },
  downtime_start: async () => { await dtOn(); return { activityId: 'pre-carouse' }; },
  downtime_pick: async () => { await dtRound(); return { skip: true }; },
  downtime_assign: async () => { await dtOn(); return { player: 'jess', activityId: 'pre-work', reward: { gp: 1 } }; },
  downtime_time: async () => ({ task: await dtTask('time'), days: -1, note: 'Fever' }),
  downtime_work: async () => ({ task: await dtTask('work'), hours: 4, note: 'Half a day' }),
  downtime_update: async () => ({ task: await dtTask('update'), tier: 'rare' }),
  downtime_remove: async () => ({ task: await dtTask('remove'), note: 'Gave up' }),
  downtime_reward: async () => { const t = await dtTask('reward', { gp: 2 }); await gm('POST', `/downtime/tasks/${t}/work`, { days: 1 }); return { task: t }; },
  downtime_round: async () => { await dtNoRound(); return { days: 1, advance: false }; },
  downtime_days: async () => { await dtNoRound(); return { parts: [{ kind: 'other', label: 'Shopping', days: 1 }] }; },
  downtime_close_round: async () => { await dtRound(); return {}; },
  downtime_events: async () => { await dtOn(); return { status: 'pending' }; },
  downtime_activity_events: async () => { await dtOn(); return { activity: 'pre-cellar' }; },
  downtime_event_edit: async () => { await dtOn(); return { activity: 'pre-work', add: [{ title: 'A coverage event', check: 'Insight', dc: 12, success: { gp: 2 }, failure: { text: 'Fired', noReward: true } }] }; },
  downtime_event_pack: async () => { await dtOn(); await gm('POST', '/downtime/activities/pre-carouse/events', { add: [{ title: 'A pack event', success: { gp: 1 } }] }); return { activity: 'pre-carouse' }; },
  downtime_event_roll: async () => ({ event: await dtEvent(), bonus: 3 }),
  downtime_event_decide: async () => ({ event: await dtEvent(), result: 'success' }),
  // A player spends a personal reroll they really hold (for a roll made with real dice), so the run shows a spend, not a refusal.
  house_rule_spend: async () => {
    await gm('PUT', '/mods/inspiration-rerolls/enabled', { on: true });
    const held = (await gm('GET', '/mods/counters')).players.find((p: any) => p.accountId === ID.jess).mods['inspiration-rerolls'].find((c: any) => c.id === 'personal').value;
    if (held < 1) await gm('POST', '/mods/inspiration-rerolls/act', { action: 'grant', player: ID.jess, resource: 'personal', note: 'coverage' });
    return { mod: 'inspiration-rerolls', action: 'use-personal', atTable: true, note: 'coverage' };
  },
  // A small data system for the record tools: shared notes the GM keeps, a task each player owns, a prompt.
  house_rule_records: async () => ({ mod: await coverageSystem() }),
  house_rule_record_act: async () => ({ mod: await coverageSystem(), action: 'note', values: { text: 'The tide turns at dusk' }, note: 'coverage' }),
  handwriting_list: async () => { await hwDoc(); return {}; },
  handwriting_read: async () => ({ id: await hwDoc() }),
  house_rule_prompt: async () => ({ mod: await coverageSystem(), prompt: 'day' }),
  house_rule_my_record: async () => ({ mod: await coverageSystem(), action: 'start', values: { what: 'Mend nets' } }),
  house_rule_file: () => ({ mod: 'hero-points' }),
  house_rule_guide: () => ({ part: 'data' }),
  make_house_rule: () => ({ name: 'Coverage strike', text: 'You can make one weapon attack with your bonus action, at disadvantage.' }),
  house_rule_save: () => ({ mod: { kit: 1, id: 'coverage-points', name: 'Coverage points', resources: [{ id: 'pt', label: 'Point' }], actions: [{ id: 'give', label: 'Give', by: 'gm', resource: 'pt', add: 1 }] } }),
};

/** Values from a tool's own schema for any tool without an entry in ARGS. */
function fromSchema(tool: { props: Record<string, any>; required?: string[] }): Record<string, unknown> {
  const a: Record<string, unknown> = {};
  for (const k of tool.required ?? []) {
    const p = tool.props[k] ?? {};
    const t = Array.isArray(p.type) ? p.type[0] : p.type;
    a[k] = p.enum ? p.enum[0] : t === 'integer' || t === 'number' ? 1 : t === 'boolean' ? false : t === 'array' ? [] : t === 'object' ? {} : 'x';
  }
  return a;
}
const coverageSystem = () => once('cov-system', async () => {
  await gm('POST', '/mods/import', { mod: { kit: 2, id: 'coverage-system', name: 'Coverage system',
    records: { note: { label: 'Note', fields: { text: 'text' } }, task: { label: 'Task', owned: true, fields: { what: 'text', done: { type: 'int', default: 0 } } } },
    recordActions: [{ id: 'note', label: 'Note', by: 'gm', record: 'note', do: 'create', ask: ['text'] }, { id: 'start', label: 'Start', by: 'owner', record: 'task', do: 'create', ask: ['what'] }],
    prompts: [{ id: 'day', button: 'Day', choices: [{ label: 'Start', action: 'start' }, { label: 'Skip', skip: true }] }] } });
  await gm('PUT', '/mods/coverage-system/enabled', { on: true });
  return 'coverage-system';
});
const open5eOn = () => once('open5e', async () => { await gm('PUT', '/mods/open5e/enabled', { on: true }); return 'open5e'; }); // a house rule
const argsFor = async (tool: { name: string; props: Record<string, any>; required?: string[] }) => { if (/content/.test(tool.name)) await open5eOn(); return ARGS[tool.name] ? await ARGS[tool.name]() : fromSchema(tool); };

/** Tools that end something the others need (a running game, a recording, a page) go last. */
const LAST = ['end_game_session', 'stop_recording', 'lore_delete', 'delete_map_mark', 'publish_session_log', 'remove_combatant', 'hide_stage_card'];
const rank = (n: string) => (n === 'start_game_session' ? -1 : LAST.includes(n) ? 1 + LAST.indexOf(n) : 0);
const ordered = (tools: ReturnType<typeof toolsFor>) => [...tools].sort((a, b) => rank(a.name) - rank(b.name));

// ---- the tests ---------------------------------------------------------------

test('Coverage: every tool can be offered to the model by some message', () => {
  const offerable = offerableTools();
  const missing = allTools().filter((t) => !offerable.has(t.name)).map((t) => t.name);
  assert.deepEqual(missing, [], `these tools are never offered to the agent; add them to a category in features/agent/intent.ts: ${missing.join(', ')}`);
  // The ones a message about the subject picks.
  for (const [text, tools] of [
    ['put the lighthouse on the stage for the table', ['show_on_stage']],
    ['play tense music', ['play_music']],
    ['read this aloud in the narrator voice', ['speak']],
    ['give Captain Vex a gravelly voice in encounters', ['set_npc_voice']],
    ['turn on npc voices', ['set_npc_voices']],
    ['send each player a session prep before friday', ['draft_session_prep', 'send_session_prep']],
    ['import Tomas from D&D Beyond', ['import_ddb_character']],
    ["what's my armor class?", ['read_sheet']],
    ['start recording the session', ['start_recording', 'start_game_session']],
    ['run the pre-flight, get everything ready for tonight', ['preflight_run', 'preflight_status']],
    ['publish the session log', ['publish_session_log']],
    ['sign off the session recap', ['approve_session_recap']],
    ['is the session still ending?', ['session_closing_state']],
    ['note for next session: the party owes Vex fifty gold', ['add_next_session_note']],
    ['wrap up the session', ['session_wrapup']],
    ['approve the coin request', ['decide_approval']],
    ['add a pin on the map', ['add_map_mark']],
    ['uncover the room around the shrine', ['reveal_fog']],
    ['set the lights to candlelight', ['run_light_scene']],
    ['open the crypt for the players', ['look_at_map', 'reveal_fog']],
    ['give Jess a personal reroll for that speech', ['house_rule_grant']],
    ['write a house rule for hero points', ['house_rule_check', 'house_rule_save']],
    ['make a house rule: you can swing with your bonus action at disadvantage', ['make_house_rule']],
    ['add a homebrew rule that potions are a bonus action', ['make_house_rule']],
    ['start a downtime round for 3 days', ['downtime_round']],
    ['pass 10 days: 2 of downtime, 3 travelling and 1 shopping', ['downtime_days']],
    ['Mira lost two days of crafting to the fever', ['downtime_time']],
    ['what happened in the rats in the cellar event', ['downtime_event_decide', 'downtime_events']],
    ['add a random event to the cellar job where a ghost scares them', ['downtime_activity_events', 'downtime_event_edit']],
    ['share my downtime events as an event pack', ['downtime_event_pack']],
    ['make me a downtime mod for my table', ['house_rule_guide', 'house_rule_file', 'house_rule_check']],
    ['start a downtime day for the party', ['house_rule_prompt']],
    ['take two days off Jess\'s downtime task', ['house_rule_record_act', 'house_rule_records']],
  ] as const) {
    const picked = selectTools(text, toolsFor(true).map((t) => t.name));
    for (const n of tools) assert.ok(picked.includes(n), `"${text}" offers ${n}: got ${picked.join(', ')}`);
  }
});

test('Coverage: the GM harness runs every GM tool (writes wait for approval, then run)', async () => {
  const tools = ordered(toolsFor(true));
  assert.ok(tools.length > 80, `found ${tools.length} tools`);
  const report: string[] = [];
  const failures: string[] = [];
  for (const tool of tools) {
    try {
      const args = await argsFor(tool);
      const before = model.seen.length;
      const run1 = await drive('gm', tool.name, args);
      assert.ok(model.seen.length > before, `${tool.name}: the model was asked`);
      if (!tool.write) {
        assert.ok(run1.result && !FAILED.test(run1.result), `${tool.name} did not run: ${run1.result.slice(0, 240)}`);
        assert.equal(run1.actions.length, 0, `${tool.name}: a read tool proposed an action`);
        report.push(`read   ${tool.name}`);
        continue;
      }
      // A write is proposed, and has not run.
      assert.match(run1.result, /^Proposed to the GM as action act_/, `${tool.name} was not proposed: ${run1.result.slice(0, 200)}`);
      const act = run1.actions.find((a: any) => a.tool === tool.name);
      assert.ok(act && act.status === 'pending', `${tool.name}: a pending action`);
      // The GM approves it, and it runs.
      const done = await call('POST', `${AGENT}/actions/${act.id}`, T.gm, { decision: 'approve' });
      assert.equal(done.status, 200, `${tool.name} failed on approval: ${JSON.stringify(done.body).slice(0, 300)}`);
      assert.equal(done.body.status, 'done', `${tool.name}: ${JSON.stringify(done.body).slice(0, 300)}`);
      report.push(`write  ${tool.name} (approved)`);
    } catch (e: any) {
      failures.push(`${tool.name}: ${String(e.message).split('\n')[0]}`);
    }
  }
  console.log(`GM harness: ${report.length}/${tools.length} tools ran`);
  assert.deepEqual(failures, [], `tools that did not run:\n${failures.join('\n')}`);
});

test('Coverage: a tool set to auto-approve runs without waiting', async () => {
  await gm('PATCH', '/settings', { agentAutoApprove: ['send_table_chat', 'add_coin'] });
  try {
    const before = (await gm('GET', '/live/ledger?owner=party')).cp;
    const r = await drive('gm', 'add_coin', { owner: 'party', amountCp: 77, note: 'Auto' });
    assert.equal(r.actions.filter((a: any) => a.status === 'pending').length, 0, 'nothing waits');
    assert.ok(!FAILED.test(r.result), r.result);
    assert.equal((await gm('GET', '/live/ledger?owner=party')).cp, before + 77);
    assert.ok(all<any>(deps.db, `SELECT 1 FROM audit WHERE world_id = ? AND action = 'agent.action' AND detail LIKE 'add_coin%auto-approved%'`, W).length >= 1);
    // A tool that is not on the list still waits.
    assert.equal((await drive('gm', 'add_item', { owner: 'party', name: 'Torch' })).actions.length, 1);
  } finally {
    await gm('PATCH', '/settings', { agentAutoApprove: [] });
  }
});

test('Coverage: the player harness offers and runs read tools only', async () => {
  // GM-only lookups are never offered to a player's model (they would only get 403).
  const gmOnly = toolsFor(false).filter((t) => !t.write && t.gmOnly);
  assert.ok(gmOnly.length >= 10, 'the GM-only lookups are flagged');
  for (const t of gmOnly) {
    const r = await drive('jess', t.name, await argsFor(t));
    assert.match(r.result, /Unknown tool/, `${t.name} is hidden from players`);
    assert.ok(!r.offered.includes(t.name), `${t.name} is not offered to a player's model`);
  }
  // A tool the GM may open to players (playerWhen) is hidden while it is closed, and runs once it is open.
  const gated = toolsFor(false).filter((t) => !t.write && !t.gmOnly && t.playerWhen);
  assert.ok(gated.some((t) => t.name === 'generate_names'));
  for (const t of gated) assert.match((await drive('jess', t.name, await argsFor(t))).result, /Unknown tool/, `${t.name} is hidden from players while it is closed`);
  await gm('PATCH', '/settings', { quickgenPlayers: true });
  try {
    const r = await drive('jess', 'generate_names', { race: 'elf', count: 2, seed: 'cov' });
    assert.ok(!FAILED.test(r.result), `generate_names runs for a player once the GM opens it: ${r.result.slice(0, 200)}`);
  } finally { await gm('PATCH', '/settings', { quickgenPlayers: false }); }
  const readTools = toolsFor(false).filter((t) => !t.write && !t.gmOnly && !t.playerWhen);
  const writeTools = toolsFor(true).filter((t) => t.write);
  assert.ok(readTools.length >= 30 && writeTools.length >= 30);
  // toolsFor(false) is already read only: no write tool, and no GM's playerOnly mix-up either.
  assert.deepEqual(toolsFor(false).filter((t) => t.write), []);
  const actionsBefore = all<any>(deps.db, 'SELECT id FROM agent_actions WHERE world_id = ?', W).length;
  const denied: string[] = [];
  const failures: string[] = [];
  const results: string[] = [];
  for (const tool of readTools) {
    try {
      const run1 = await drive('jess', tool.name, await argsFor(tool));
      for (const t of run1.offered) assert.ok(!writeTools.some((x) => x.name === t), `${tool.name}: the player model was offered the write tool ${t}`);
      assert.ok(run1.result, `${tool.name}: no result`);
      results.push(run1.result);
      // A GM's lookup may be refused for a player (the route is the GM's), but it never fails any other way.
      if (/^Error (401|403|404)/.test(run1.result)) denied.push(tool.name);
      else assert.ok(!FAILED.test(run1.result), `${tool.name} did not run: ${run1.result.slice(0, 200)}`);
    } catch (e: any) {
      failures.push(`${tool.name}: ${String(e.message).split('\n')[0]}`);
    }
  }
  assert.deepEqual(failures, [], `player tools that did not run:\n${failures.join('\n')}`);
  console.log(`Player harness: ${readTools.length - denied.length} ran, ${denied.length} are the GM's and were refused (${denied.join(', ')})`);
  // The ones a player is meant to have are not among the refused.
  for (const n of ['read_page', 'search_library', 'list_people', 'get_live', 'get_stage', 'get_world_date', 'read_table_chat', 'read_party_chat', 'list_session_log', 'get_inventory', 'house_rule_spend', 'house_rule_records', 'house_rule_my_record', 'read_sheet', 'sheet_log']) assert.ok(!denied.includes(n), `${n} works for a player`);
  // The spend really happened: Jess's personal reroll is used and logged as hers.
  const spent = (await gm('GET', '/mods/log')).log.find((l: any) => l.action === 'use-personal' && l.accountId === ID.jess);
  assert.ok(spent && spent.after === spent.before - 1, 'house_rule_spend spent a personal reroll for the player');
  // What the tools returned to a player holds nothing of the GM's.
  for (const marker of GM_ONLY) assert.ok(!results.some((r) => r.includes(marker)), `a tool result for a player held ${marker}`);

  // Every write tool is refused when a player's model asks for it, and changes nothing.
  const combatBefore = (await gm('GET', '/live/combat')).combatants.length;
  for (const tool of writeTools) {
    const run1 = await drive('jess', tool.name, await argsFor(tool));
    assert.match(run1.result, /^Unknown tool/, `${tool.name} was callable by the player harness: ${run1.result.slice(0, 200)}`);
    assert.equal(run1.actions.length, 0, `${tool.name} became an action for a player`);
  }
  assert.equal(all<any>(deps.db, 'SELECT id FROM agent_actions WHERE world_id = ?', W).length, actionsBefore, 'a player created no pending action');
  assert.equal((await gm('GET', '/live/combat')).combatants.length, combatBefore, 'combat is unchanged');
});

test('Coverage: a player key over MCP lists and runs read tools only', async () => {
  await ok('PATCH', w('/settings'), T.gm, { aiPlayers: true });
  const key = (await ok('POST', '/api/keys', T.jess, { scope: 'scribe', worldId: W, label: 'jess read', access: 'read' })).key;
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp', key, { jsonrpc: '2.0', id: 1, method, params })).body;
  const listed = (await rpc('tools/list')).result.tools.map((t: any) => t.name);
  const writes = new Set(toolsFor(true).filter((t) => t.write).map((t) => t.name));
  assert.deepEqual(listed.filter((n: string) => writes.has(n)), []);
  // A player's own action the in-app helper may take (selfAction) is not on a read-only key.
  for (const t of allTools().filter((x) => x.selfAction)) assert.ok(!listed.includes(t.name), `${t.name} is not on a player's read key`);
  for (const n of ['save_page', 'add_coin', 'next_turn', 'play_music', 'speak', 'start_recording', 'decide_approval', 'show_on_stage']) {
    const r = await rpc('tools/call', { name: n, arguments: { path: 'x', markdown: 'y', owner: 'me', amountCp: 5, text: 'x', kind: 'text', id: 'x', action: 'approve' } });
    assert.ok(r.error || r.result?.isError, `${n} is refused for a player key`);
  }
});

test('Coverage: no classified text, and no GM-only text for a player, reaches any model', () => {
  assert.ok(model.seen.length > 200, `${model.seen.length} model requests were seen`);
  const players = model.seen.filter((s) => s.who === 'player');
  const gms = model.seen.filter((s) => s.who === 'gm');
  assert.ok(players.length > 40 && gms.length > 80, `${players.length} player and ${gms.length} GM agent requests`);
  for (const s of model.seen) assert.ok(!s.body.includes(CLASSIFIED) && !s.body.includes('sunken bell'), `a ${s.who} request carried classified text`);
  for (const s of players) for (const m of GM_ONLY) assert.ok(!s.body.includes(m), `a player's request carried ${m}`);
  // The GM's own agent does get the GM copies (this is what the check above is not allowed to confuse).
  assert.ok(gms.some((s) => GM_ONLY.some((m) => s.body.includes(m))), 'the GM agent saw GM-only text');
  // Calls were audited.
  assert.ok(one<any>(deps.db, `SELECT COUNT(*) AS n FROM audit WHERE world_id = ? AND action = 'agent.action'`, W)!.n >= 30);
});

test('Coverage: a player helper reads their own sheet only, and never what is hidden from them', async () => {
  // The GM's note for Tomas, and a module Jessamine keeps private.
  await gm('POST', `/sheet/${ID.tom}/gm-notes`, { kind: 'note', text: 'TOMONLY_NOTE your brother is alive' });
  const mods = (await as('jess')('GET', '/sheet/me')).modules;
  await as('jess')('PUT', '/sheet/me/modules', { modules: [...mods, { id: 'diary', type: 'notes', title: 'Diary', private: true, data: { text: 'JESSPRIVATE_DIARY I stole the lamp oil' } }] });
  await as('jess')('POST', '/sheet/me/vitals', { maxHp: 20, hp: 20 });
  await as('jess')('POST', '/sheet/me/vitals', { damage: 1, note: 'stubbed a toe' });

  // Jessamine's helper reads her own sheet, private module and all, and her log.
  const own = await drive('jess', 'read_sheet', {});
  assert.ok(own.result.includes('JESSPRIVATE_DIARY') && !own.result.includes('TOMONLY_NOTE'), own.result.slice(0, 300));
  assert.match((await drive('jess', 'sheet_log', {})).result, /stubbed a toe/);
  // Another player's sheet is refused, by account id or by name.
  for (const who of [ID.tom, 'tom']) assert.match((await drive('jess', 'read_sheet', { accountId: who })).result, /^Error 404/);
  // A player asking about their own health is offered the sheet tool.
  assert.ok(selectTools('how much hp do I have left?', toolsFor(false).filter((t) => !t.gmOnly).map((t) => t.name), undefined, false).includes('read_sheet'));

  // The GM's assistant sees Tomas's note and Jessamine's sheet, but not her private module.
  assert.match((await drive('gm', 'read_sheet', { accountId: 'tom' })).result, /TOMONLY_NOTE/);
  const gmView = await drive('gm', 'read_sheet', { accountId: 'jess' });
  assert.ok(!gmView.result.includes('JESSPRIVATE_DIARY'), 'the GM agent did not get a private module');
  assert.ok(selectTools("put a goal on Jess's sheet", toolsFor(true).map((t) => t.name)).includes('add_sheet_note'));

  // No model request for Jessamine carried Tomas's note; none for the GM carried her diary.
  for (const s of model.seen.filter((x) => x.who === 'player')) assert.ok(!s.body.includes('TOMONLY_NOTE'), "a player's request carried another player's GM note");
  for (const s of model.seen.filter((x) => x.who === 'gm')) assert.ok(!s.body.includes('JESSPRIVATE_DIARY'), "the GM's request carried a player's private module");
});

test('Coverage: a player helper reads their codex, sees what a spell still needs, and asks to learn a ready one', async () => {
  await gm('PATCH', '/settings', { spellCrafting: true, spellCraftApproval: 'gm' });
  await gm('POST', `/spells/characters/${ID.jess}/known`, { spell: 'Fire Bolt' });
  await gm('PUT', `/spells/characters/${ID.jess}`, { level: 3, abilities: { int: 14 } });
  const ready = await gm('POST', '/spells/recipes', { result: 'Burning Hands', prereqs: ['Fire Bolt'], gmNotes: 'GMSECRET_RECIPE the flames answer to the drowned king' });
  await gm('POST', '/spells/recipes', { result: 'Scorching Ray', prereqs: ['Fire Bolt', 'Burning Hands'], stats: { int: 13 } });

  const codex = await drive('jess', 'my_spell_codex', {});
  assert.match(codex.result, /Fire Bolt/);
  assert.match(codex.result, /Burning Hands/);
  assert.match(codex.result, /Scorching Ray/, 'the next recipe and what it needs');
  assert.ok(!codex.result.includes('GMSECRET_RECIPE'), "the GM's recipe note is not in a player's codex");
  // The message picks the codex tools for a player.
  const playerTools = toolsFor(false).filter((t) => !t.gmOnly).map((t) => t.name);
  for (const text of ['what spells can I learn next?', 'what do I need to learn Scorching Ray?', 'which spells do I know?']) assert.ok(selectTools(text, playerTools, undefined, false).includes('my_spell_codex'), text);
  assert.ok(selectTools('what are my quests right now?', playerTools, undefined, false).includes('my_context'));
  assert.ok(selectTools('who really runs the harbour council?', playerTools, undefined, false).includes('ask_broker_quote'), 'the broker quote is always at hand');

  // Asking to learn the ready one files a request the GM decides; it is not a GM write.
  const asked = await drive('jess', 'request_spell_learning', { recipeId: ready.id ?? ready.recipe?.id, note: 'Practised all week' });
  assert.ok(!FAILED.test(asked.result), asked.result.slice(0, 200));
  assert.equal(asked.actions.length, 0, 'no action card: it is the player\'s own request');
  assert.ok(one<any>(deps.db, "SELECT 1 FROM spells_learn WHERE world_id = ? AND account_id = ? AND status = 'pending'", W, ID.jess), 'a pending learn request for the GM');
  // The GM's harness never gets it.
  assert.ok(!toolsFor(true).some((t) => t.name === 'request_spell_learning'));
});
