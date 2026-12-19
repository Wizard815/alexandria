// Sharing into session chat: a Compendium entry, a transcript line, an
// assistant reply and a combatant become a card with a snapshot. A player can
// only share what they can see; a GM shares the player's view; old cards do
// not change when the original does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { run } from '../src/core/db.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const C = (p = '') => `/api/worlds/${W}/sessionchat${p}`;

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
const share = (who: string, ch: string, type: string, id: string, body = '') => call('POST', C(`/chat/${ch}`), T[who], { body, share: { type, id } });

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-share-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Shareland', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name });
    T[name] = j.token;
    ID[name] = j.account.id;
  }
  await ok('POST', C('/sessions/start'), T.gm, { title: 'Night one' });
});

after(async () => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('TestSessionChatShare_CompendiumEntryOnlyWhenPlayersCanSeeIt', async () => {
  const fb = (await ok('GET', `/api/worlds/${W}/compendium?q=fireball&kind=spell`, T.jess)).entries[0];
  const r = await share('jess', 'table', 'compendium', fb.id, 'look at this');
  assert.equal(r.status, 201);
  assert.equal(r.body.kind, 'share');
  assert.equal(r.body.body, 'look at this');
  assert.equal(r.body.share.title, 'Fireball');
  assert.equal(r.body.share.go.page, 'compendium');
  assert.equal(r.body.share.go.query.entry, fb.id);
  assert.match(r.body.share.text, /fire/i);
  // The GM reads it in the table chat too.
  const gmList = await ok('GET', C('/chat/table'), T.gm);
  assert.ok(gmList.messages.some((m: any) => m.share?.title === 'Fireball'));

  const sp = await ok('POST', `/api/worlds/${W}/spells/s`, T.gm, { name: 'Glimmerlash', level: 2, school: 'Evocation', castingTime: '1 action', range: '30 feet', components: 'V, S', duration: 'Instantaneous', text: 'A whip of light deals 3d6 radiant damage.', gmNotes: 'secret twist' });
  const id = `spell:${sp.id}`;
  assert.equal((await share('jess', 'table', 'compendium', id)).status, 404);
  // The GM cannot leak a hidden entry to the table either.
  assert.equal((await share('gm', 'table', 'compendium', id)).status, 400);
  await ok('PUT', `/api/worlds/${W}/spells/s/${encodeURIComponent(sp.id)}/meta`, T.gm, { public: true });
  const g = await share('gm', 'table', 'compendium', id);
  assert.equal(g.status, 201);
  assert.match(g.body.share.text, /3d6 radiant/);
  assert.doesNotMatch(JSON.stringify(g.body.share), /secret twist/);
  // A custom item is the GM's alone.
  const item = await ok('POST', `/api/worlds/${W}/shop/items`, T.gm, { name: 'Thornspear', type: 'weapon', cost: '40 gp', description: 'A briar spear.' });
  assert.equal((await share('gm', 'table', 'compendium', `item:${item.id}`)).status, 400);
});

test('TestSessionChatShare_TranscriptLineNeverAGMAside', async () => {
  const line = (id: string, text: string, audience: string) => run(deps.db, `INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, speaker_label, text, sources, audience, updated_at) VALUES (?, 'as_x', ?, 0, 1000, ?, 'Tom', ?, '[]', ?, ?)`, id, W, ID.tom, text, audience, new Date().toISOString());
  run(deps.db, "INSERT INTO audio_sessions (id, world_id, name, started_at) VALUES ('as_x', ?, 'Session X', ?)", W, new Date().toISOString());
  line('ln_open', 'I cast Fireball at the door', 'players');
  line('ln_aside', 'the duke is the traitor', 'gm');
  const r = await share('jess', 'party', 'transcript', 'ln_open');
  assert.equal(r.status, 201);
  assert.equal(r.body.share.title, 'Tom');
  assert.match(r.body.share.text, /Fireball at the door/);
  assert.deepEqual(r.body.share.go, { page: 'audio', query: { line: 'ln_open', session: 'as_x' } });
  assert.equal((await share('jess', 'table', 'transcript', 'ln_aside')).status, 404);
  assert.equal((await share('gm', 'table', 'transcript', 'ln_aside')).status, 404);
});

test('TestSessionChatShare_AssistantReplyOnlyFromMyOwnChat', async () => {
  const now = new Date().toISOString();
  run(deps.db, "INSERT INTO agent_chats (id, world_id, account_id, harness, created_at, updated_at) VALUES ('ch_j', ?, ?, 'player', ?, ?)", W, ID.jess, now, now);
  run(deps.db, "INSERT INTO agent_messages (id, chat_id, role, content, status, created_at) VALUES ('am_1', 'ch_j', 'assistant', 'Grappling uses Athletics.', 'done', ?)", now);
  run(deps.db, "INSERT INTO agent_messages (id, chat_id, role, content, status, created_at) VALUES ('am_2', 'ch_j', 'assistant', 'half writ', 'working', ?)", now);
  run(deps.db, "INSERT INTO agent_messages (id, chat_id, role, content, status, created_at) VALUES ('am_q', 'ch_j', 'user', 'how do I grapple', 'done', ?)", now);
  const r = await share('jess', 'table', 'assistant', 'am_1');
  assert.equal(r.status, 201);
  assert.equal(r.body.share.text, 'Grappling uses Athletics.');
  assert.equal(r.body.share.go, null);
  assert.equal((await share('tom', 'table', 'assistant', 'am_1')).status, 404);
  assert.equal((await share('jess', 'table', 'assistant', 'am_2')).status, 404);
  assert.equal((await share('jess', 'table', 'assistant', 'am_q')).status, 404);
});

test('TestSessionChatShare_CombatantAsThePlayersSeeIt', async () => {
  const L = `/api/worlds/${W}/live`;
  const ogre = await ok('POST', `${L}/combatants`, T.gm, { name: 'Ogre', initiative: 12, hp: 59, maxHp: 59 });
  const spy = await ok('POST', `${L}/combatants`, T.gm, { name: 'Hidden spy', initiative: 8, hp: 10, maxHp: 10 });
  await ok('PATCH', `${L}/combatants/${spy.id}`, T.gm, { hidden: true });
  await ok('PATCH', `${L}/combatants/${ogre.id}`, T.gm, { damage: 40 });
  const r = await share('tom', 'table', 'combatant', ogre.id);
  assert.equal(r.status, 201);
  assert.equal(r.body.share.title, 'Ogre');
  // HP numbers stay hidden (the random id is left out so it can't hold "19" by chance).
  const { id: _id, ...seen } = r.body.share;
  assert.doesNotMatch(JSON.stringify(seen), /\b(59|19)\b/);
  assert.equal((await share('tom', 'table', 'combatant', spy.id)).status, 404);
  assert.equal((await share('gm', 'table', 'combatant', spy.id)).status, 404);
});

test('TestSessionChatShare_BadInputAndNoEdits', async () => {
  assert.equal((await share('jess', 'table', 'page', 'x')).status, 400);
  assert.equal((await call('POST', C('/chat/table'), T.jess, { share: { type: 'compendium' } })).status, 400);
  const fb = (await ok('GET', `/api/worlds/${W}/compendium?q=fireball&kind=spell`, T.jess)).entries[0];
  const m = (await share('jess', 'table', 'compendium', fb.id)).body;
  assert.equal(m.body, '');
  assert.equal((await call('PATCH', C(`/messages/${m.id}`), T.jess, { body: 'now text' })).status, 400);
});
