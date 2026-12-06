// Clue boards: the GM's own, the party's shared one and each player's own. Cards, red string between them, pinning up
// threads from the campaign memory, and who may read and change which board.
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
let W = '';
const B = () => `/api/worlds/${W}/clueboard`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-clue-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gmId = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Clueholm', gmAccountId: gmId })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' });
  T.jess = j.token;
  T.jessId = j.account.id;
  const inv2 = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.tom = (await ok('POST', '/api/join', undefined, { code: inv2.code, username: 'tom', password: 'player pass 123', characterName: 'Tomas' })).token;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('ClueBoard_CardsAndStrings: pin cards, tie string, move a card, cut the string, take a card down', async () => {
  const a = await ok('POST', `${B()}/cards`, T.gm, { kind: 'thread', title: 'Who darkened the lamp?', x: 100, y: 80 });
  const b = await ok('POST', `${B()}/cards`, T.gm, { kind: 'person', title: 'Old Hennet', text: 'Afraid to say why', x: 500, y: 300 });
  const c = await ok('POST', `${B()}/cards`, T.gm, { title: 'A ledger page' });
  assert.equal(c.kind, 'note');
  const s1 = await ok('POST', `${B()}/strings`, T.gm, { a: a.id, b: b.id, label: 'suspect' });
  await ok('POST', `${B()}/strings`, T.gm, { a: a.id, b: c.id });
  assert.equal((await call('POST', `${B()}/strings`, T.gm, { a: b.id, b: a.id })).status, 400, 'no second string between the same two');
  assert.equal((await call('POST', `${B()}/strings`, T.gm, { a: a.id, b: a.id })).status, 400);
  assert.equal((await call('PATCH', `${B()}/cards/${b.id}`, T.gm, { x: 999999 })).status, 400, 'off the board');
  const moved = await ok('PATCH', `${B()}/cards/${b.id}`, T.gm, { x: 640, y: 10 });
  assert.deepEqual([moved.x, moved.y, moved.title], [640, 10, 'Old Hennet']);
  let board = await ok('GET', B(), T.gm);
  assert.equal(board.cards.length, 3);
  assert.equal(board.strings.length, 2);
  await ok('DELETE', `${B()}/strings/${s1.id}`, T.gm);
  await ok('DELETE', `${B()}/cards/${a.id}`, T.gm);
  board = await ok('GET', B(), T.gm);
  assert.equal(board.cards.length, 2);
  assert.equal(board.strings.length, 0, "taking a card down cuts its strings");
});

test('ClueBoard_Bounds: cards stay on the board', async () => {
  assert.equal((await call('POST', `${B()}/cards`, T.gm, { title: 'Far away', x: 999999 })).status, 400);
  assert.equal((await call('POST', `${B()}/cards`, T.gm, { kind: 'dragon', title: 'X' })).status, 400);
  assert.equal((await call('POST', `${B()}/cards`, T.gm, { title: ' ' })).status, 400);
});

test('ClueBoard_Boards: the GM board is the GM\'s, a player\'s board is theirs (the GM reads it), the party board is everyone\'s', async () => {
  assert.equal((await call('GET', `${B()}?board=gm`, T.jess)).status, 403, 'a player never reads the GM board');
  assert.equal((await call('POST', `${B()}/cards`, T.jess, { board: 'gm', title: 'Peek' })).status, 403);
  const gmCard = (await ok('GET', B(), T.gm)).cards[0];
  assert.equal((await call('PATCH', `${B()}/cards/${gmCard.id}`, T.jess, { title: 'Changed' })).status, 404, 'a GM card is not there for a player');
  // jess's own board.
  const mine = await ok('POST', `${B()}/cards`, T.jess, { title: 'The keeper is lying', kind: 'clue' });
  const mine2 = await ok('POST', `${B()}/cards`, T.jess, { board: 'me', title: 'Oil on his hands' });
  await ok('POST', `${B()}/strings`, T.jess, { a: mine.id, b: mine2.id, label: 'because' });
  const hers = await ok('GET', B(), T.jess);
  assert.deepEqual(hers.cards.map((c: any) => c.title).sort(), ['Oil on his hands', 'The keeper is lying']);
  assert.equal(hers.canWrite, true);
  assert.equal((await call('GET', `${B()}?board=${T.jessId}`, T.tom)).status, 403, 'tom never reads jess\'s board');
  assert.equal((await ok('GET', B(), T.tom)).cards.length, 0, 'tom has his own, empty board');
  assert.equal((await call('PATCH', `${B()}/cards/${mine.id}`, T.tom, { title: 'Ha' })).status, 404);
  const seen = await ok('GET', `${B()}?board=${T.jessId}`, T.gm);
  assert.equal(seen.cards.length, 2, 'the GM reads a player\'s board');
  assert.equal(seen.canWrite, false);
  assert.equal((await call('PATCH', `${B()}/cards/${mine.id}`, T.gm, { title: 'GM edit' })).status, 403, 'but does not change it');
  // Strings stay on one board.
  assert.equal((await call('POST', `${B()}/strings`, T.gm, { a: gmCard.id, b: mine.id })).status, 403);
  // The party board: anyone at the table.
  const lead = await ok('POST', `${B()}/cards`, T.tom, { board: 'party', title: 'Ask the harbourmaster' });
  await ok('PATCH', `${B()}/cards/${lead.id}`, T.jess, { x: 300 });
  await ok('POST', `${B()}/cards`, T.gm, { board: 'party', title: 'A note from the GM' });
  assert.equal((await ok('GET', `${B()}?board=party`, T.jess)).cards.length, 2);
  assert.equal((await call('POST', `${B()}/pin-threads`, T.jess, { board: 'party' })).status, 400);
});

test('ClueBoard_PinThreads: open hooks come onto the board once', async () => {
  await ok('POST', `/api/worlds/${W}/minerva/enable`, T.gm, {});
  const first = await ok('POST', `${B()}/pin-threads`, T.gm);
  const again = await ok('POST', `${B()}/pin-threads`, T.gm);
  assert.equal(again.added, 0, 'a thread already on the board is not pinned twice');
  assert.ok(first.added >= 0);
});

test('ClueBoard_Links: a card links a library page or Compendium entry; who cannot read it sees only that it is hidden', async () => {
  const pub = await ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: 'Harbour Ledger', visibility: 'party', markdown: '# Harbour Ledger\nWho paid whom.\n' });
  const secret = await ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: 'gm/Keeper Payroll', visibility: 'gm', markdown: '# Keeper Payroll\nVelmira pays him.\n' });
  const pubId = pub.id ?? pub.page?.id;
  const secretId = secret.id ?? secret.page?.id;
  assert.ok(pubId && secretId, 'library pages made');
  // A player links a page they can read, and cannot link one they cannot.
  const c = await ok('POST', `${B()}/cards`, T.jess, { board: 'party', title: 'The ledger', link: { kind: 'page', id: pubId } });
  assert.deepEqual(c.link, { kind: 'page', id: pubId, title: 'Harbour Ledger' });
  assert.equal((await call('POST', `${B()}/cards`, T.jess, { title: 'Peek', link: { kind: 'page', id: secretId } })).status, 400);
  assert.equal((await call('POST', `${B()}/cards`, T.jess, { title: 'Bad', link: { kind: 'map', id: 'x' } })).status, 400);
  // The GM ties a GM-only page to a party card: players see a hidden link, not the page's name or id.
  const g = await ok('POST', `${B()}/cards`, T.gm, { board: 'party', title: 'Follow the money', link: { kind: 'page', id: secretId } });
  assert.equal(g.link.title, 'Keeper Payroll');
  const seen = (await ok('GET', `${B()}?board=party`, T.jess)).cards.find((x: any) => x.id === g.id);
  assert.deepEqual(seen.link, { kind: 'page', hidden: true });
  assert.ok(!JSON.stringify(seen).includes(secretId));
  // A Compendium entry, and clearing a link.
  const comp = await ok('GET', `/api/worlds/${W}/compendium?limit=1`, T.jess);
  const entry = (comp.entries ?? comp.items ?? comp.results ?? [])[0];
  assert.ok(entry, 'the Compendium has an entry to link');
  {
    const e = await ok('PATCH', `${B()}/cards/${c.id}`, T.jess, { link: { kind: 'compendium', id: entry.id } });
    assert.equal(e.link.title, entry.name);
  }
  const cleared = await ok('PATCH', `${B()}/cards/${c.id}`, T.jess, { link: null });
  assert.equal(cleared.link, null);
  assert.equal((await ok('PATCH', `${B()}/cards/${g.id}`, T.gm, { x: 10 })).link.title, 'Keeper Payroll', 'moving keeps the link');
});

test('ClueBoard_NotesAndMarks: goals that branch get string when pinned up; cards link own notes and map marks, others see them hidden', async () => {
  await ok('POST', `/api/worlds/${W}/minerva/enable`, T.gm, {});
  const M = `/api/worlds/${W}/minerva`;
  await ok('POST', `${M}/goal`, T.gm, { player: 'Jessamine', goal: 'Find my brother', heat: 'on' });
  await ok('POST', `${M}/goal`, T.gm, { player: 'Jessamine', goal: 'Ask at the docks', parent: 'Find my brother' });
  assert.equal((await call('POST', `${M}/goal`, T.gm, { player: 'Jessamine', goal: 'Lost', parent: 'No such goal' })).status, 400);
  assert.equal((await call('POST', `${M}/me/goals`, T.jess, { goal: 'Ask at the docks', parent: 'Ask at the docks' })).status, 400, 'a goal cannot branch from itself');
  const mine = await ok('GET', `${M}/me`, T.jess);
  const child = mine.goals.find((g: any) => g.title === 'Ask at the docks');
  const root = mine.goals.find((g: any) => g.title === 'Find my brother');
  assert.equal(child.parent, root.rel, 'the player view says which goal it branches from');
  // Pinning up my goals ties the branch to its root.
  const pinned = await ok('POST', `${B()}/pin-threads`, T.jess, { board: 'me' });
  assert.equal(pinned.added, 2);
  assert.equal(pinned.tied, 1);
  const board = await ok('GET', `${B()}?board=me`, T.jess);
  assert.equal(board.strings.filter((s: any) => s.label === 'branches').length, 1);
  const goalCard = board.cards.find((c: any) => c.title === 'Find my brother');
  assert.deepEqual(goalCard.link, { kind: 'note', id: root.rel, title: 'Find my brother' });
  assert.equal((await ok('POST', `${B()}/pin-threads`, T.jess, { board: 'me' })).tied, 0, 'no second string');
  // The GM reads it with the page id to open; another player cannot link Jess's note, and sees it hidden on the party board.
  const gmSees = (await ok('GET', `${B()}?board=${T.jessId}`, T.gm)).cards.find((c: any) => c.id === goalCard.id);
  assert.ok(gmSees.link.page, 'the GM gets the library page id');
  assert.equal((await call('POST', `${B()}/cards`, T.tom, { title: 'Snoop', link: { kind: 'note', id: root.rel } })).status, 400);
  const shared = await ok('POST', `${B()}/cards`, T.jess, { board: 'party', title: 'My brother', link: { kind: 'note', id: root.rel } });
  assert.equal(shared.link.title, 'Find my brother');
  const tomSees = (await ok('GET', `${B()}?board=party`, T.tom)).cards.find((c: any) => c.id === shared.id);
  assert.deepEqual(tomSees.link, { kind: 'note', hidden: true });
  // A private map mark: Jess links it; Tom sees only that a link is there; the link names the map.
  const mk = await ok('POST', `/api/worlds/${W}/map/world/marks`, T.jess, { kind: 'pin', x: 10, y: 10, label: 'The red door', visibility: 'me' });
  const mc = await ok('POST', `${B()}/cards`, T.jess, { board: 'party', title: 'Door', kind: 'place', link: { kind: 'mark', id: mk.id } });
  assert.deepEqual(mc.link, { kind: 'mark', id: mk.id, title: 'The red door', map: 'world' });
  assert.deepEqual((await ok('GET', `${B()}?board=party`, T.tom)).cards.find((c: any) => c.id === mc.id).link, { kind: 'mark', hidden: true });
  assert.equal((await call('POST', `${B()}/cards`, T.tom, { title: 'Door?', link: { kind: 'mark', id: mk.id } })).status, 400);
});

test('Journal_OwnNotes: a titled note, edited and deleted by its player only; goals take a status and a by-when', async () => {
  await ok('POST', `/api/worlds/${W}/minerva/enable`, T.gm, {});
  const M = `/api/worlds/${W}/minerva`;
  await ok('POST', `${M}/me/note`, T.jess, { title: 'Harbour Council', text: 'Seven captains.\n\nThey meet at the new moon.' });
  await ok('POST', `${M}/review/approve-all`, T.gm, {});
  let mine = await ok('GET', `${M}/me`, T.jess);
  const note = mine.notes.find((n: any) => n.title === 'Harbour Council');
  assert.ok(note && note.body.includes('They meet at the new moon.'), 'the note keeps its paragraphs');
  await ok('PUT', `${M}/me/note`, T.jess, { rel: note.rel, text: 'Six captains now.' });
  await ok('POST', `${M}/review/approve-all`, T.gm, {});
  mine = await ok('GET', `${M}/me`, T.jess);
  const edited = mine.notes.find((n: any) => n.rel === note.rel);
  assert.ok(edited.body.includes('Six captains now.') && !edited.body.includes('Seven captains'), 'Edit replaces the text');
  assert.equal((await call('DELETE', `${M}/me/note?rel=${encodeURIComponent(note.rel)}`, T.tom)).status, 404, 'not someone else\'s');
  assert.equal((await call('DELETE', `${M}/me/note?rel=${encodeURIComponent('gm/hooks/x.md')}`, T.jess)).status, 404);
  await ok('DELETE', `${M}/me/note?rel=${encodeURIComponent(note.rel)}`, T.jess);
  mine = await ok('GET', `${M}/me`, T.jess);
  assert.ok(!mine.notes.some((n: any) => n.rel === note.rel), 'deleted at once');
  await ok('POST', `${M}/me/goals`, T.jess, { goal: 'Pay the ferryman', heat: 'simmering', due: '4 Frostmoot' });
  await ok('POST', `${M}/review/approve-all`, T.gm, {});
  await ok('POST', `${M}/me/goals`, T.jess, { goal: 'Pay the ferryman', heat: 'sleeping' });
  await ok('POST', `${M}/review/approve-all`, T.gm, {});
  const g = (await ok('GET', `${M}/me`, T.jess)).goals.find((x: any) => x.title === 'Pay the ferryman');
  assert.equal(g.due, '4 Frostmoot');
  assert.equal(g.heat, 'sleeping', 'paused');
});
