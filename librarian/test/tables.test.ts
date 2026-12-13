// Random tables and decks: rolls, nested tables, inline dice, imports, starters, decks with private hands, chat words,
// and that players never reach GM tables or other players' hands.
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
const A = (p = '') => `/api/worlds/${W}/tables${p}`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-tables-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Tableton', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' });
  T.jess = j.token;
  ID.jess = j.account.id;
  const inv2 = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const k = await ok('POST', '/api/join', undefined, { code: inv2.code, username: 'kit', password: 'player pass 456', characterName: 'Kit' });
  T.kit = k.token;
  ID.kit = k.account.id;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('Tables_RollNestedAndInlineDice: a row rolls on another table and fills in its dice', async () => {
  await ok('POST', A('/t'), T.gm, { name: 'Gem', die: 'd4', rows: [{ min: 1, max: 4, text: 'a ruby worth `2d6` gp' }] });
  const loot = await ok('POST', A('/t'), T.gm, { name: 'Loot', die: 'd6', rows: [{ min: 1, max: 3, text: '2x [[gem]]' }, { min: 4, max: 6, text: 'nothing but [[Missing]]' }] });
  assert.deepEqual(loot.calls, ['gem', 'Missing']);
  assert.deepEqual(loot.problems, []);
  const hit = await ok('POST', A(`/t/${loot.id}/roll`), T.gm, { value: 2 });
  assert.equal(hit.roll, 2);
  assert.match(hit.text, /^a ruby worth \d+ gp, a ruby worth \d+ gp$/);
  const n = Number(/worth (\d+)/.exec(hit.text)![1]);
  assert.ok(n >= 2 && n <= 12);
  assert.equal(hit.steps.length, 3);
  const miss = await ok('POST', A(`/t/${loot.id}/roll`), T.gm, { value: 5 });
  assert.equal(miss.text, 'nothing but [[Missing?]]');
  const byName = await ok('POST', A('/roll'), T.gm, { name: 'LOOT' });
  assert.ok(byName.roll >= 1 && byName.roll <= 6);
});

test('Tables_SelfCallStops: a table that calls itself ends instead of looping', async () => {
  const t = await ok('POST', A('/t'), T.gm, { name: 'Echo', die: 'd4', rows: [{ min: 1, max: 4, text: 'echo [[Echo]]' }] });
  const r = await ok('POST', A(`/t/${t.id}/roll`), T.gm, {});
  assert.ok(r.steps.length <= 60);
  assert.match(r.text, /^echo /);
});

test('Tables_CheckRows: bad rows, gaps, duplicate names and dice are refused or reported', async () => {
  assert.equal((await call('POST', A('/t'), T.gm, { name: 'Bad', die: 'd6', rows: [{ min: 0, max: 3, text: 'x' }] })).status, 400);
  assert.equal((await call('POST', A('/t'), T.gm, { name: 'Bad', die: 'd7', rows: [] })).status, 400);
  assert.equal((await call('POST', A('/t'), T.gm, { name: 'gem', die: 'd4', rows: [] })).status, 409);
  assert.equal((await call('POST', A('/t'), T.gm, { name: 'Br[a]ckets', die: 'd4', rows: [] })).status, 400);
  const holes = await ok('POST', A('/t'), T.gm, { name: 'Holes', die: 'd6', rows: [{ min: 1, max: 2, text: 'a' }, { min: 2, max: 3, text: 'b' }] });
  const full = await ok('GET', A(`/t/${holes.id}`), T.gm);
  assert.ok(full.problems.some((p: string) => p.startsWith('No row for 4, 5, 6')));
  assert.ok(full.problems.includes('2 is on 2 rows'));
  const w = await ok('POST', A('/t'), T.gm, { name: 'Weighted', die: 'weights', rows: [{ text: 'common', weight: 9 }, { text: 'rare', weight: 1 }] });
  assert.equal((await ok('POST', A(`/t/${w.id}/roll`), T.gm, { value: 10 })).text, 'rare');
  assert.equal((await ok('POST', A(`/t/${w.id}/roll`), T.gm, { value: 3 })).text, 'common');
});

test('Tables_PlayersSeeOnlyParty: GM tables stay hidden, and a party table never reveals a GM one it calls', async () => {
  const pub = await ok('POST', A('/t'), T.gm, { name: 'Public', die: 'd4', visibility: 'party', rows: [{ min: 1, max: 4, text: 'you find [[gem]]' }] });
  const list = await ok('GET', A(), T.jess);
  assert.deepEqual(list.tables.map((t: any) => t.name), ['Public']);
  const r = await ok('POST', A(`/t/${pub.id}/roll`), T.jess, {});
  assert.equal(r.text, 'you find [[gem?]]');
  const gem = (await ok('GET', A(), T.gm)).tables.find((t: any) => t.name === 'Gem');
  assert.equal((await call('GET', A(`/t/${gem.id}`), T.jess)).status, 404);
  assert.equal((await call('POST', A('/roll'), T.jess, { name: 'Gem' })).status, 404);
  assert.equal((await call('POST', A('/t'), T.jess, { name: 'Mine', die: 'd4', rows: [] })).status, 403);
  assert.equal((await call('PATCH', A(`/t/${pub.id}`), T.jess, { name: 'x' })).status, 403);
});

test('Tables_Import: numbered lines, d100 with 00, CSV, Foundry JSON and plain lists', async () => {
  const a = await ok('POST', A('/import'), T.gm, { text: 'd6 Strange smells:\n1-2 Wet dog\n3. Burnt sugar\n4: Old pennies\n5–6 Roses' });
  assert.equal(a.table.name, 'Strange smells');
  assert.equal(a.table.die, 'd6');
  assert.deepEqual(a.table.rows.map((r: any) => [r.min, r.max]), [[1, 2], [3, 3], [4, 4], [5, 6]]);
  assert.deepEqual(a.notes, []);
  const b = await ok('POST', A('/import'), T.gm, { text: '01-50 Nothing\n51-99 A coin\n00 A dragon' });
  assert.equal(b.table.die, 'd100');
  assert.deepEqual(b.table.rows.at(-1), { min: 100, max: 100, text: 'A dragon', weight: 1 });
  const c = await ok('POST', A('/import'), T.gm, { text: '1,4,Rain\n5,8,Sun' });
  assert.equal(c.table.die, 'd8');
  const fj = JSON.stringify({ name: 'Foundry bats', formula: '1d4', results: [{ range: [1, 2], text: 'One bat' }, { range: [3, 4], text: '<p>Many bats</p>' }] });
  const d = await ok('POST', A('/import'), T.gm, { text: fj });
  assert.equal(d.table.name, 'Foundry bats');
  assert.equal(d.table.rows[1].text, 'Many bats');
  const e = await ok('POST', A('/import'), T.gm, { text: '- apple\n- pear\n- plum\n- fig' });
  assert.equal(e.table.die, 'd4');
  const f = await ok('POST', A('/import'), T.gm, { text: 'one\ntwo\nthree' });
  assert.equal(f.table.die, 'weights');
  const g = await ok('POST', A('/import'), T.gm, { text: '11 Fox\n12 Owl\n21 Bear\n66 Wyrm' });
  assert.equal(g.table.die, 'd66');
  assert.ok(g.notes.some((n: string) => n.startsWith('No row for')));
});

test('Tables_Starters: installs once, and the starters roll through their nested tables', async () => {
  const first = await ok('POST', A('/starters'), T.gm, {});
  assert.ok(first.added.includes('Tavern tonight'));
  assert.ok(first.added.includes('Fortune deck'));
  const again = await ok('POST', A('/starters'), T.gm, {});
  assert.deepEqual(again.added, []);
  for (let i = 0; i < 20; i++) {
    const r = await ok('POST', A('/roll'), T.gm, { name: 'Small treasure' });
    assert.doesNotMatch(r.text, /\?\]\]|`/);
  }
});

test('Tables_Decks: draw to the table and to hands, hands stay private, discard and shuffle', async () => {
  const deck = await ok('POST', A('/d'), T.gm, { name: 'Events', visibility: 'party', cards: ['Ambush', 'Storm', 'Merchant', 'Ghost'] });
  assert.equal(deck.drawCount, 4);
  const t = await ok('POST', A(`/d/${deck.id}/draw`), T.gm, { to: 'table' });
  assert.equal(t.deck.table.length, 1);
  const h = await ok('POST', A(`/d/${deck.id}/draw`), T.gm, { to: ID.jess, count: 2 });
  assert.equal(h.drawn.length, 2);
  const mine = await ok('GET', A(`/d/${deck.id}`), T.jess);
  assert.equal(mine.myHand.length, 2);
  assert.equal(mine.cards, undefined, 'players never get the whole deck list');
  const kits = await ok('GET', A(`/d/${deck.id}`), T.kit);
  assert.equal(kits.myHand.length, 0);
  assert.equal(kits.handCounts[ID.jess], 2);
  assert.equal(kits.hands, undefined);
  assert.equal((await call('POST', A(`/d/${deck.id}/draw`), T.jess, {})).status, 403, 'no player draws until the GM allows it');
  await ok('POST', A(`/d/${deck.id}/discard`), T.jess, { cardId: mine.myHand[0].id });
  assert.equal((await call('POST', A(`/d/${deck.id}/discard`), T.kit, { cardId: mine.myHand[1].id })).status, 404);
  assert.equal((await call('POST', A(`/d/${deck.id}/draw`), T.gm, { count: 2 })).status, 409);
  const sh = await ok('POST', A(`/d/${deck.id}/shuffle`), T.gm, {});
  assert.equal(sh.drawCount, 2);
  assert.equal(sh.discardCount, 0);
  await ok('PATCH', A(`/d/${deck.id}`), T.gm, { playerDraw: true });
  const self = await ok('POST', A(`/d/${deck.id}/draw`), T.kit, {});
  assert.equal(self.to, ID.kit);
  assert.equal((await call('POST', A(`/d/${deck.id}/draw`), T.kit, { to: ID.jess })).status, 403);
  const all = await ok('POST', A(`/d/${deck.id}/shuffle`), T.gm, { all: true });
  assert.equal(all.drawCount, 4);
  const edited = await ok('PATCH', A(`/d/${deck.id}`), T.gm, { cards: [...all.cards.slice(0, 3), 'Dragon'] });
  assert.equal(edited.size, 4);
  assert.equal(edited.drawCount, 4);
  const hidden = await ok('POST', A('/d'), T.gm, { name: 'Secret', cards: ['x'] });
  assert.equal((await call('GET', A(`/d/${hidden.id}`), T.jess)).status, 404);
});

test('Tables_ChatWords: /table and /draw post results in session chat', async () => {
  await ok('POST', `/api/worlds/${W}/sessionchat/sessions/start`, T.gm, { title: 'Table night' });
  await ok('POST', `/api/worlds/${W}/sessionchat/chat/table`, T.jess, { body: '/table public' });
  await ok('POST', `/api/worlds/${W}/sessionchat/chat/table`, T.jess, { body: '/table gem' });
  await ok('POST', `/api/worlds/${W}/sessionchat/chat/table`, T.gm, { body: '/draw fortune deck' });
  await ok('POST', A('/t/' + (await ok('GET', A(), T.gm)).tables.find((t: any) => t.name === 'Gem').id + '/roll'), T.gm, { to: 'chat', value: 1 });
  const msgs = (await ok('GET', `/api/worlds/${W}/sessionchat/chat/table`, T.gm)).messages.map((m: any) => m.body);
  assert.ok(msgs.some((b: string) => /^🎲 Public \(\d\): you find \[\[gem\?\]\]$/.test(b)));
  assert.ok(msgs.includes('(No table called gem)'), 'a player cannot roll a GM table from chat');
  assert.ok(msgs.some((b: string) => b.startsWith('🃏 Fortune deck: ')));
  assert.ok(msgs.some((b: string) => /^🎲 Gem \(1\): a ruby worth \d+ gp$/.test(b)));
});
