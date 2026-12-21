// The Tool picker plugin: a decision model names the tools a message needs, and the assistant is offered them.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { withPicks } from '../src/features/agent/harness.ts';
import { readPick, toolboxText } from '../src/features/toolpick/picker.ts';

test('ToolPick_ReadPick: JSON names, known tools only, capped', () => {
  const known = new Set(['get_combat', 'search_library', 'read_page', 'play_music']);
  assert.deepEqual(readPick('{"tools": ["search_library", "read_page"], "note": "lore"}', known, 4), ['search_library', 'read_page']);
  assert.deepEqual(readPick('Sure! ```json\n{"tools": ["get_combat", "delete_world"]}\n```', known, 4), ['get_combat'], 'unknown names dropped');
  assert.deepEqual(readPick('{"tools": []}', known, 4), [], 'an empty pick stays empty');
  assert.deepEqual(readPick('I would use play_music then search_library.', known, 4), ['play_music', 'search_library'], 'no JSON: known names in the text');
  assert.deepEqual(readPick('{"tools": ["get_combat", "search_library", "read_page"]}', known, 2), ['get_combat', 'search_library']);
});

test('ToolPick_WithPicks: add keeps the usual tools, narrow keeps the core tools only', () => {
  const names = ['search_library', 'read_page', 'who_is', 'get_combat', 'travel_where', 'lookup_rule', 'play_music'];
  const usual = ['search_library', 'lookup_rule', 'play_music'];
  assert.deepEqual(withPicks(usual, null, names, true), usual);
  assert.deepEqual(withPicks(usual, { names: ['nope'], mode: 'narrow' }, names, true), usual, 'a pick of unknown tools changes nothing');
  assert.deepEqual(withPicks(usual, { names: ['get_combat'], mode: 'add' }, names, true), ['get_combat', 'search_library', 'lookup_rule', 'play_music']);
  const narrow = withPicks(usual, { names: ['travel_where'], mode: 'narrow' }, names, true);
  assert.ok(narrow.includes('travel_where') && narrow.includes('search_library'));
  assert.ok(!narrow.includes('play_music'), 'narrow drops usual tools that are not core');
});

test('ToolPick_Toolbox: sorted, one line per tool', () => {
  const t = toolboxText([{ name: 'zeta', description: 'Last one. More words here.' }, { name: 'alpha', description: 'First tool does things.\nSecond line.' }]);
  assert.equal(t, '- alpha: First tool does things. Second line.\n- zeta: Last one. More words here.', 'a short first sentence brings the next');
});

const cleanups: (() => void)[] = [];
after(() => { for (const c of cleanups) c(); });

test('ToolPick_Harness: the picked tool is offered to Minerva, and the picker can be switched off', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-pick-'));
  const seen = { chat: [] as any[], pick: [] as any[] };
  let pickAnswer = '{"tools": ["travel_where"], "note": "where the party is"}';
  const json = (message: any) => new Response(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const fake = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.startsWith('http://pick.test/v1/chat/completions')) { seen.pick.push(JSON.parse(init.body)); return json({ role: 'assistant', content: pickAnswer }); }
    if (u.startsWith('http://fake.test/v1/chat/completions')) { seen.chat.push(JSON.parse(init.body)); return json({ role: 'assistant', content: 'They are in Saltmarsh.' }); }
    return fetch(url, init);
  }) as typeof fetch;
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_MODEL_CHAT_URL: 'http://fake.test/v1', ALX_MODEL_CHAT_MODEL: 'fake', ALX_MODEL_PICK_URL: 'http://pick.test/v1', ALX_MODEL_PICK_MODEL: 'picker' }, fetch: fake });
  const server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  cleanups.push(() => { server.close(); server.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ok = async (method: string, url: string, token?: string, body?: unknown) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const b = await r.json().catch(() => null);
    assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(b)}`);
    return b;
  };
  const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', admin, { username: 'gamemaster', password: 'gm password 123' });
  const tgm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  const W = (await ok('POST', '/api/admin/worlds', admin, { name: 'Pickland', gmAccountId: gm.account.id })).id;
  const ask = async (text: string) => {
    const id = (await ok('POST', `/api/worlds/${W}/agent/chats`, tgm, {})).id;
    await ok('POST', `/api/worlds/${W}/agent/chats/${id}/messages`, tgm, { text });
    for (let i = 0; i < 200; i++) { const c = await ok('GET', `/api/worlds/${W}/agent/chats/${id}`, tgm); if (!c.busy) return c; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error('never finished');
  };
  const offered = () => (seen.chat.at(-1)?.tools ?? []).map((t: any) => t.function.name);

  const st = await ok('GET', '/api/admin/toolpick', admin);
  assert.equal(st.model, true);
  await ask('Remind me about the old lighthouse keeper.');
  assert.equal(seen.pick.length, 1, 'the picker was asked once');
  assert.match(seen.pick[0].messages[0].content, /- travel_where: /, 'it sees the whole toolbox');
  assert.ok(offered().includes('travel_where'), `picked tool offered: ${offered().join(', ')}`);

  const tried = await ok('POST', '/api/admin/toolpick/test', admin, { text: 'Where is the party?', harness: 'gm' });
  assert.deepEqual(tried.names, ['travel_where']);
  assert.ok(tried.toolbox > 100);

  await ok('PUT', '/api/admin/toolpick', admin, { on: false });
  pickAnswer = '{"tools": ["get_combat"]}';
  const before = seen.pick.length;
  await ask('Something else about the lighthouse keeper.');
  assert.equal(seen.pick.length, before, 'off: not asked');

  await ok('PUT', '/api/admin/toolpick', admin, { on: true });
  pickAnswer = 'not json at all, sorry';
  await ask('And one more thing about the lighthouse.');
  assert.ok(seen.chat.length >= 3, 'a pick that names nothing still answers');
});

test('ToolPick_Toolbox: "e.g." does not end a line, and long ones are cut at a word', () => {
  const t = toolboxText([{ name: 'house_rule_prompt', description: "GM: open one of a house rule's prompts, e.g. a downtime day: every player gets its choices. Then more." }, { name: 'long', description: 'word '.repeat(80) }]);
  assert.match(t, /e\.g\. a downtime day: every player gets its choices\./);
  assert.ok(t.split('\n').every((l) => l.length < 260));
});
