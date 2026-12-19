// Small local models name players the way people do and write tool calls as text: both must still reach the data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { stripTextCalls, textToolCalls } from '../src/features/agent/textcalls.ts';
import { blankMemoryPage } from '../src/features/agent/harness.ts';

const TOOLS = ['get_inventory', 'search_library', 'read_page'];
const args = (t: string) => textToolCalls(t, TOOLS).map((c) => [c.function.name, JSON.parse(c.function.arguments)]);

test('TextCalls: bracket, backtick, tool_code and <tool_call> forms become real calls', () => {
  assert.deepEqual(args('Jessamine has 127 copper. [get_inventory(owner="Jessamine")]'), [['get_inventory', { owner: 'Jessamine' }]]);
  assert.deepEqual(args('```tool_code\nsearch_library(query="ferry price", limit=5)\n```'), [['search_library', { query: 'ferry price', limit: 5 }]]);
  assert.deepEqual(args("Let me check `read_page(id='pg_1')`"), [['read_page', { id: 'pg_1' }]]);
  assert.deepEqual(args('<tool_call>{"name": "get_inventory", "arguments": {"owner": "all", "q": "potion"}}</tool_call>'), [['get_inventory', { owner: 'all', q: 'potion' }]]);
  assert.deepEqual(args('{"name": "search_library", "arguments": {"query": "lighthouse"}}'), [['search_library', { query: 'lighthouse' }]]);
  assert.deepEqual(args('[{"name": "read_page", "arguments": {"id": "pg_2"}}, {"name": "search_library", "arguments": {"query": "ships"}}]'), [['read_page', { id: 'pg_2' }], ['search_library', { query: 'ships' }]]);
  assert.deepEqual(args('[TOOL_CALLS] [{"name": "get_inventory", "arguments": {"owner": "Tomas"}}]'), [['get_inventory', { owner: 'Tomas' }]]);
});

test('TextCalls: citations, prose and tools not offered are left alone', () => {
  assert.deepEqual(args('Two silver a head. [Greywater Ferry]'), []);
  assert.deepEqual(args('He cast fireball(s) at them (twice).'), []);
  assert.deepEqual(args('[delete_world(id="w1")]'), [], 'only offered tools');
  assert.deepEqual(args('[get_inventory(owner=Jessamine)]'), [], 'arguments that do not read cleanly are not guessed');
  assert.equal(textToolCalls('a(1) '.repeat(3) + 'get_inventory(owner="a") get_inventory(owner="b") get_inventory(owner="a")', TOOLS).length, 2, 'the same call once');
});

test('TextCalls: campaign memory pages still as Minerva made them count as blank', () => {
  assert.equal(blankMemoryPage('# Bonds\n\nPeople, places and factions Anselm cares about.\n'), true);
  assert.equal(blankMemoryPage('# Anselm\n\nPlayed by ana.\n\n## Who they are\n_The character in a few lines._\n\n## What they want\n_See the goals folder._\n'), true);
  assert.equal(blankMemoryPage('# Anselm\n\nPlayed by ana.\n\n## Who they are\nA disgraced ferryman who owes the guild 300 gold.\n'), false);
});

test('TextCalls: calls written into a final reply are cut, citations stay', () => {
  const known = ['play_music', 'get_inventory', 'add_recall'];
  assert.equal(stripTextCalls('Velmira holds Pip [The Dark Lighthouse]. [play_music(scene="ominous")]', known), 'Velmira holds Pip [The Dark Lighthouse].');
  assert.equal(stripTextCalls('Tomas has 2 potions. [get_inventory]', known), 'Tomas has 2 potions.');
  assert.equal(stripTextCalls('Answer.\n\n[write_tool]\n```json\n[{"function": "add_recall", "parameters": {"who": "Hennet"}}]\n```', known), 'Answer.');
  assert.equal(stripTextCalls('Stats:\n```json\n{"ac": 13}\n```', known), 'Stats:\n```json\n{"ac": 13}\n```', 'other JSON stays');
});

let base = '';
let server: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-names-'));
  const { app } = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: null, env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'gm', password: 'gm password 123' });
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gm', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Saltreach', gmAccountId: gm.account.id })).id;
  for (const [name, char] of [['jess', 'Jessamine'], ['tom', 'Tomas']]) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: char });
    T[name] = j.token;
    ID[name] = j.account.id;
  }
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestInventory_GmNamesPlayersByCharacterOrUsername', async () => {
  const A = `/api/worlds/${W}`;
  await ok('POST', `${A}/live/ledger`, T.gm, { owner: 'Jessamine', amountCp: 4250, note: 'Reward' });
  await ok('POST', `${A}/inventory`, T.gm, { owner: 'tomas', name: 'Healing potion', qty: 2, reason: 'Temple' });
  await ok('POST', `${A}/inventory`, T.gm, { owner: ID.jess, name: 'Arrows', qty: 20, reason: 'Market' });
  const jess = await ok('GET', `${A}/inventory?owner=Jessamine`, T.gm);
  assert.equal(jess.owner, ID.jess);
  assert.equal(jess.name, 'Jessamine');
  assert.equal(jess.cp, 4250);
  assert.equal(jess.coin, '42 gp 5 sp');
  assert.equal((await ok('GET', `${A}/inventory?owner=jess`, T.gm)).owner, ID.jess, 'the username works too');
  assert.equal((await ok('GET', `${A}/live/ledger?owner=JESSAMINE`, T.gm)).cp, 4250);
  const miss = await call('GET', `${A}/inventory?owner=Jess%20the%20Bold`, T.gm);
  assert.equal(miss.status, 404);
  assert.match(miss.body.error, /Players: .*Jessamine \(acc_.*Tomas \(acc_/, 'the error names who is there');
});

test('TestInventory_GmAllFindsWhoHoldsAnItem', async () => {
  const A = `/api/worlds/${W}`;
  const all = await ok('GET', `${A}/inventory?owner=all&q=potion`, T.gm);
  assert.deepEqual(all.owners.map((o: any) => [o.name, o.items.map((i: any) => `${i.qty} ${i.name}`)]), [['Tomas', ['2 Healing potion']]]);
  assert.deepEqual((await ok('GET', `${A}/inventory?owner=all&q=healing%20potions`, T.gm)).owners.map((o: any) => o.name), ['Tomas'], 'plurals and word order do not matter');
  assert.match((await ok('GET', `${A}/inventory?owner=all&q=crown`, T.gm)).note, /Nobody holds/);
  const every = await ok('GET', `${A}/inventory?owner=all`, T.gm);
  assert.deepEqual(every.owners.map((o: any) => o.name).sort(), ['Jessamine', 'Party pouch', 'Tomas']);
  assert.equal((await call('GET', `${A}/inventory?owner=all`, T.jess)).status, 403, 'players never see everyone');
  assert.equal((await call('GET', `${A}/inventory?owner=Tomas`, T.jess)).status, 403, "or another player's by name");
});
