// Rumour Mill and Broadsheet: truth stays the GM's, players hear rumours by asking around (aimed ones first),
// the mill after a session, rumours into quests, seeds from the tables, and the broadsheet's leak check.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { millChange, turnMill } from '../src/features/rumours/index.ts';
import { linkFor } from '../src/features/downtime/hooks.ts';

let base = '';
let server: any;
let db: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const A = (p = '') => `/api/worlds/${W}/rumours${p}`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-rumours-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  db = made.deps.db;
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Gossipton', gmAccountId: ID.gm })).id;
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






const at = (place: string) => db.prepare("INSERT INTO travel_state (world_id, place_label, updated_at) VALUES (?, ?, ?) ON CONFLICT (world_id) DO UPDATE SET place_label = excluded.place_label").run(W, place, new Date().toISOString());

test('Rumours_TruthStaysWithTheGm: players hear by asking around where the party is, aimed rumours first, never the truth', async () => {
  at('Saltmarsh');
  await ok('POST', A('/r'), T.gm, { text: 'The lighthouse keeper sold his soul', truth: 'false', truthNote: 'He just drinks', town: 'Saltmarsh', source: 'a fishwife' });
  await ok('POST', A('/r'), T.gm, { text: 'Someone has been asking after Kit by name', town: 'Saltmarsh', about: ID.kit });
  await ok('POST', A('/r'), T.gm, { text: 'Wolves in the north woods', town: 'Elsewhere' });
  await ok('POST', A('/r'), T.gm, { text: 'Secret draft', town: 'Saltmarsh', status: 'draft' });
  assert.equal((await ok('GET', A(), T.kit)).rumours.length, 0, 'nothing heard yet');
  const k = await ok('POST', A('/gather'), T.kit, {});
  assert.equal(k.heard.text, 'Someone has been asking after Kit by name', 'a rumour aimed at you comes first');
  const k2 = await ok('POST', A('/gather'), T.kit, {});
  assert.equal(k2.heard.text, 'The lighthouse keeper sold his soul');
  assert.equal(k2.heard.truth, undefined);
  assert.equal((await ok('POST', A('/gather'), T.kit, {})).heard, null, 'drafts and other towns are not heard here');
  const seen = await ok('GET', A(), T.kit);
  assert.equal(seen.rumours.length, 2);
  assert.deepEqual(seen.towns, ['Saltmarsh'], 'no town a player has heard nothing from');
  assert.ok(!JSON.stringify(seen).includes('He just drinks'));
  assert.equal((await ok('GET', A(), T.jess)).rumours.length, 0, 'what Kit heard is Kit\'s');
  const gm = await ok('GET', A(), T.gm);
  assert.equal(gm.rumours.find((r: any) => r.text.startsWith('The lighthouse')).truth, 'false');
  assert.equal((await call('POST', A('/r'), T.jess, { text: 'mine' })).status, 403);
});

test('Rumours_TellAndQuest: the GM tells the party, one tap makes a lead with the truth in the GM notes', async () => {
  const r = (await ok('GET', A(), T.gm)).rumours.find((x: any) => x.text === 'Wolves in the north woods');
  await ok('POST', A(`/r/${r.id}/tell`), T.gm, { to: 'party' });
  assert.ok((await ok('GET', A(), T.jess)).rumours.some((x: any) => x.text === 'Wolves in the north woods'));
  const lie = (await ok('GET', A(), T.gm)).rumours.find((x: any) => x.text.startsWith('The lighthouse'));
  const q = await ok('POST', A(`/r/${lie.id}/quest`), T.gm, {});
  const quest = await ok('GET', `/api/worlds/${W}/quests/q/${q.questId}`, T.gm);
  assert.equal(quest.status, 'rumoured');
  assert.match(quest.gmNotes, /false\. He just drinks/);
  assert.equal((await call('POST', A(`/r/${lie.id}/quest`), T.gm, {})).status, 409);
});

test('Rumours_Mill: 2d6 changes, spreading copies to another town, approve or refuse', async () => {
  assert.deepEqual([2, 5, 6, 8, 9, 11, 12].map(millChange), ['dies', 'dies', 'stays', 'stays', 'spreads', 'spreads', 'grows']);
  for (let i = 0; i < 8; i++) await ok('POST', A('/r'), T.gm, { text: `Mill rumour ${i}`, town: i % 2 ? 'Saltmarsh' : 'Elsewhere' });
  let n = 0;
  for (let i = 0; i < 10 && !n; i++) n = turnMill(deps, W);
  assert.ok(n > 0, 'with 10 rumours some change');
  const mill = await ok('GET', A('/mill'), T.gm);
  assert.equal(mill.length, n);
  for (const m of mill) {
    const before = (await ok('GET', A(), T.gm)).rumours.length;
    await ok('POST', A(`/mill/${m.id}`), T.gm, { approve: true });
    const after = await ok('GET', A(), T.gm);
    if (m.change === 'spreads') assert.ok(after.rumours.some((x: any) => x.text === m.text && x.town === m.town && x.source.startsWith('travellers from')), 'a copy in the new town');
    if (m.change === 'dies') assert.equal(after.rumours.find((x: any) => x.id === m.rumourId).status, 'spent');
    if (m.change !== 'spreads') assert.equal(after.rumours.length, before);
  }
  assert.equal((await ok('GET', A('/mill'), T.gm)).length, 0);
  assert.equal((await call('GET', A('/mill'), T.jess)).status, 403);
});

test('Rumours_SeedAndDowntime: seeds come from the Rumour seed table as drafts; a downtime day hears a rumour', async () => {
  assert.equal((await call('POST', A('/seed'), T.gm, { count: 2 })).status, 409, 'no table yet');
  await ok('POST', `/api/worlds/${W}/tables/starters`, T.gm, {});
  const s = await ok('POST', A('/seed'), T.gm, { count: 3 });
  assert.equal(s.added, 3);
  assert.ok(s.rumours.every((r: any) => r.status === 'draft' && r.town === 'Saltmarsh' && ['true', 'partial', 'false'].includes(r.truth)));
  const link = linkFor('rumours')!;
  assert.equal(link.activities!(db, W, ID.jess)[0].name, 'Gather rumours');
  const line = link.onComplete!(deps, W, { account_id: ID.jess }, { kind: 'rumours' });
  assert.match(String(line), /^Heard: "|^Nobody had anything new to say$/);
});

test('Rumours_BroadsheetLeakCheck: a draft from the news, a GM secret stops publishing, players read published ones only', async () => {
  db.prepare("INSERT INTO pages (id, world_id, path, title, visibility, body, updated_at) VALUES ('pg_secret', ?, 'secret.md', 'Secret', 'gm', 'The mayor keeps the stolen bell hidden under the old chapel floor.', ?)").run(W, new Date().toISOString());
  const sh = await ok('POST', A('/sheets'), T.gm, {});
  assert.match(sh.body, /Word on the street/);
  assert.equal((await ok('GET', A('/sheets'), T.jess)).length, 0, 'a draft is the GM\'s');
  await ok('PATCH', A(`/sheets/${sh.id}`), T.gm, { body: `${sh.body}\n\nWe hear the mayor keeps the stolen bell hidden under the old chapel floor.` });
  const blocked = await call('POST', A(`/sheets/${sh.id}/publish`), T.gm, {});
  assert.equal(blocked.status, 409);
  await ok('PATCH', A(`/sheets/${sh.id}`), T.gm, { body: sh.body });
  await ok('POST', A(`/sheets/${sh.id}/publish`), T.gm, {});
  const read = await ok('GET', A('/sheets'), T.jess);
  assert.equal(read.length, 1);
  assert.equal(read[0].title, 'The Broadsheet, issue 1');
});

test('Rumours_OverheardOnArrival: arriving in a town, players whose passive Perception meets the DC hear its rumours', async () => {
  const mk = (b: any) => ok('POST', A('/r'), T.gm, { town: 'Saltmere', ...b });
  const easy = await mk({ text: 'The ferryman cheats at dice', dc: 10 });
  const aimed = await mk({ text: 'Someone asked after Kit by name', dc: 8, about: ID.kit });
  const third = await mk({ text: 'The well water tastes of iron', dc: 9 });
  const hard = await mk({ text: 'The mayor meets smugglers at night', dc: 15 });
  await mk({ text: 'Not overheard, only asked about', dc: null });
  assert.equal(easy.dc, 10);
  assert.equal((await call('POST', A('/r'), T.gm, { text: 'x', dc: 40 })).status, 400);
  const wait = () => new Promise((r) => setTimeout(r, 80));
  await ok('PUT', `/api/worlds/${W}/travel/where`, T.gm, { placeLabel: 'Saltmere' });
  await wait();
  const kit = (await ok('GET', A(), T.kit)).rumours.map((x: any) => x.text);
  const jess = (await ok('GET', A(), T.jess)).rumours.map((x: any) => x.text);
  // No sheet: passive Perception 10. At most two each; Kit's own rumour comes first.
  assert.equal(kit.filter((t: string) => [easy.text, aimed.text, third.text].includes(t)).length, 2, `kit heard ${kit}`);
  assert.ok(kit.includes(aimed.text));
  assert.ok(!kit.includes(hard.text) && !jess.includes(hard.text), 'DC 15 is beyond passive 10');
  assert.ok(!jess.includes(aimed.text) || jess.length >= 1);
  assert.ok(!jess.some((t: string) => t.startsWith('Not overheard')));
  // Staying put does not overhear again; the GM can make it happen.
  const before = (await ok('GET', A(), T.jess)).rumours.length;
  await ok('PUT', `/api/worlds/${W}/travel/where`, T.gm, { placeLabel: 'Saltmere' });
  await wait();
  assert.equal((await ok('GET', A(), T.jess)).rumours.length, before);
  const now = await ok('POST', A('/overhear'), T.gm, { town: 'Saltmere' });
  assert.equal(now.town, 'Saltmere');
  assert.ok(now.heard.every((h: any) => h.text !== hard.text));
  assert.equal((await call('POST', A('/overhear'), T.jess, { town: 'Saltmere' })).status, 403);
  // Lowering the DC with a PATCH, then arriving again, lets them hear the hard one.
  await ok('PATCH', A(`/r/${hard.id}`), T.gm, { dc: 5 });
  await ok('PUT', `/api/worlds/${W}/travel/where`, T.gm, { placeLabel: 'Open road' });
  await wait();
  await ok('PUT', `/api/worlds/${W}/travel/where`, T.gm, { placeLabel: 'Saltmere' });
  await wait();
  assert.ok((await ok('GET', A(), T.jess)).rumours.some((x: any) => x.text === hard.text));
  const g = (await ok('GET', A(), T.gm)).rumours.find((x: any) => x.id === hard.id);
  assert.equal(g.dc, 5);
  assert.ok(g.heard.includes(ID.jess));
});
