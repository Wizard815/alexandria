// Living Factions: the threat list and faction turns, clocks to a goal, standing, what the party may see,
// rumours and jobs from moves, turns on the world clock, the driver seam and the session draft.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { factionTurn, setFactionDriver, standingLabel, turnRoll } from '../src/features/factions/index.ts';
import { momentsFor } from '../src/features/sessionlog/hooks.ts';
import { extraAlerts } from '../src/core/alerts.ts';

let base = '';
let server: any;
let db: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const A = (p = '') => `/api/worlds/${W}/factions${p}`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-factions-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  db = made.deps.db;
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Guildhall', gmAccountId: ID.gm })).id;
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







test('Factions_Rules: d6 plus half the tier, standing words', () => {
  assert.deepEqual(turnRoll(1, 1), { roll: 1, ticks: -1, outcome: 'setback' });
  assert.deepEqual(turnRoll(2, 2), { roll: 3, ticks: 1, outcome: 'progress' });
  assert.deepEqual(turnRoll(1, 5), { roll: 5, ticks: 1, outcome: 'rumour' });
  assert.deepEqual(turnRoll(5, 4), { roll: 6, ticks: 2, outcome: 'job' });
  assert.deepEqual([-3, 0, 3, 9].map(standingLabel), ['Hostile', 'Neutral', 'Allied', 'Allied']);
});

test('Factions_WhatThePartySees: hidden until shown, the goal and clock only once revealed, never GM notes', async () => {
  const f = await ok('POST', A('/f'), T.gm, { name: 'The Red Hand', goal: 'Take the harbour', town: 'Saltmarsh', tier: 3, clockSize: 4, notes: 'Led by the mayor' });
  assert.equal((await ok('GET', A(), T.jess)).factions.length, 0);
  await ok('PATCH', A(`/f/${f.id}`), T.gm, { visibility: 'party' });
  const seen = (await ok('GET', A(), T.jess)).factions[0];
  assert.equal(seen.goal, '');
  assert.equal(seen.clock, null);
  assert.equal(seen.notes, undefined);
  await ok('POST', A(`/f/${f.id}/tick`), T.gm, { by: 1, note: 'They bought the dock warden' });
  assert.equal((await ok('GET', A(`/f/${f.id}/moves`), T.jess)).length, 0, 'a move toward an unknown goal stays hidden');
  await ok('PATCH', A(`/f/${f.id}`), T.gm, { goalKnown: true });
  const known = (await ok('GET', A(), T.jess)).factions[0];
  assert.equal(known.goal, 'Take the harbour');
  assert.equal(known.clock, 1);
  assert.ok((await ok('GET', A(`/f/${f.id}/moves`), T.jess)).some((m: any) => m.text.startsWith('The party learns what The Red Hand are after')));
  await ok('POST', A(`/f/${f.id}/standing`), T.gm, { by: -2 });
  assert.equal((await ok('GET', A(), T.jess)).factions[0].standingLabel, 'Unfriendly');
  assert.equal((await call('POST', A(`/f/${f.id}/tick`), T.jess, { by: 1 })).status, 403);
  assert.equal((await call('POST', A('/f'), T.gm, { name: 'the red hand' })).status, 409);
});

test('Factions_ClockToGoal: a full clock reaches the goal, puts a rumour about and warns the GM one step before', async () => {
  const f = (await ok('GET', A(), T.gm)).factions.find((x: any) => x.name === 'The Red Hand');
  await ok('POST', A(`/f/${f.id}/tick`), T.gm, { by: 2 });
  const alerts = extraAlerts(deps, W, 'guildhall', ID.gm, true);
  assert.ok(alerts.some((a: any) => a.title === 'The Red Hand are one step from their goal'));
  const done = await ok('POST', A(`/f/${f.id}/tick`), T.gm, { by: 3 });
  assert.equal(done.status, 'done');
  assert.equal(done.clock, 4);
  const rumours = await ok('GET', `/api/worlds/${W}/rumours`, T.gm);
  assert.ok(rumours.rumours.some((r: any) => r.text === 'Everyone in Saltmarsh is talking: The Red Hand got what they wanted.'));
});

test('Factions_TurnsMoveAndPostJobs: faction turns move clocks, put rumours about and jobs on the board; a driver can decide', async () => {
  const from = new Date(Date.now() - 1000).toISOString();
  const big = await ok('POST', A('/f'), T.gm, { name: 'The Iron Bank', town: 'Elsewhere', tier: 5, clockSize: 12, mode: 'turns', visibility: 'party', goalKnown: true, goal: 'Own the city' });
  await ok('POST', A('/f'), T.gm, { name: 'Sleepers', mode: 'threat' });
  const moves = factionTurn(deps, W);
  assert.deepEqual(moves.map((m) => m.faction), ['The Iron Bank'], 'only factions run by turns move');
  const after = (await ok('GET', A(), T.gm)).factions.find((x: any) => x.id === big.id);
  assert.ok(after.clock >= 1, 'tier 5 always moves forward');
  if (moves[0].roll! >= 6) {
    const qs = await ok('GET', `/api/worlds/${W}/quests`, T.gm);
    assert.ok(qs.quests.some((q: any) => q.status === 'posted' && q.place === 'Elsewhere'), 'a job on the board');
  }
  setFactionDriver((_db, _w, f) => (f.name === 'The Iron Bank' ? { ticks: 3, text: 'The Iron Bank calls in its loans.', rumour: 'Debts are being called in.' } : null));
  try { assert.equal(factionTurn(deps, W)[0].text, 'The Iron Bank calls in its loans.'); } finally { setFactionDriver(null); }
  assert.ok((await ok('GET', `/api/worlds/${W}/rumours`, T.gm)).rumours.some((r: any) => r.text === 'Debts are being called in.'));
  const lines = momentsFor(db, W, from, new Date(Date.now() + 1000).toISOString());
  assert.ok(lines.includes('The Iron Bank calls in its loans.'), JSON.stringify(lines));
});

test('Factions_OnTheWorldClock: weekly turns run when a week passes, at most four at once', async () => {
  await ok('PUT', A('/settings'), T.gm, { cadence: 'weekly' });
  assert.equal((await call('PUT', A('/settings'), T.gm, { cadence: 'hourly' })).status, 400);
  const bank = () => ok('GET', A(), T.gm).then((x) => x.factions.find((f: any) => f.name === 'The Iron Bank'));
  const before = (await ok('GET', `/api/worlds/${W}/factions/f/${(await bank()).id}/moves`, T.gm)).length;
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 6 * 24 * 60 });
  await ok('GET', A(), T.gm);
  assert.equal((await ok('GET', `/api/worlds/${W}/factions/f/${(await bank()).id}/moves`, T.gm)).length, before, 'six days is not a week');
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 60 * 24 * 60 });
  await new Promise((r) => setTimeout(r, 50));
  await ok('GET', A(), T.gm);
  const moved = (await ok('GET', `/api/worlds/${W}/factions/f/${(await bank()).id}/moves`, T.gm)).length - before;
  assert.ok(moved >= 1 && moved <= 4 * 2, `moved ${moved}`);
});

test('Factions_PeopleStandingMembersAndQuestGivers: people have standing, members come from Relations, finishing a quest moves standing once', async () => {
  const f = await ok('POST', A('/f'), T.gm, { name: 'The Lamplighters', visibility: 'party' });
  await ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: 'people/Odda.md', title: 'Odda', body: 'A lamplighter.', frontmatter: { member_of: '[[The Lamplighters]]' }, visibility: 'party' });
  const odda = await ok('POST', `/api/worlds/${W}/people`, T.gm, { name: 'Odda', role: 'Lamplighter', visibility: 'party' });
  const spy = await ok('POST', `/api/worlds/${W}/people`, T.gm, { name: 'The spymaster', visibility: 'gm' });
  let g = await ok('GET', A(), T.gm);
  assert.deepEqual(g.factions.find((x: any) => x.id === f.id).members, ['Odda']);
  assert.ok(g.people.some((p: any) => p.id === spy.id));
  const pl = await ok('GET', A(), T.jess);
  assert.ok(!pl.people.some((p: any) => p.id === spy.id), 'players see only party people');
  assert.equal((await call('POST', A(`/people/${odda.id}/standing`), T.jess, { by: 1 })).status, 403);
  assert.equal((await call('POST', A('/people/nope/standing'), T.gm, { by: 1 })).status, 404);
  await ok('POST', A(`/people/${odda.id}/standing`), T.gm, { by: 2, note: 'saved her lamp' });
  g = await ok('GET', A(), T.gm);
  assert.equal(g.people.find((p: any) => p.id === odda.id).standing, 2);
  // A quest given by Odda for the Lamplighters: done moves both by 1, once.
  const q = await ok('POST', `/api/worlds/${W}/quests/q`, T.gm, { title: 'Relight the bridge lamps', giverId: odda.id, giverFactionId: f.id });
  assert.equal((await call('POST', `/api/worlds/${W}/quests/q`, T.gm, { title: 'x', giverFactionId: 'nope' })).status, 400);
  assert.equal(q.giverFaction.name, 'The Lamplighters');
  await ok('POST', `/api/worlds/${W}/quests/q/${q.id}/status`, T.gm, { status: 'done' });
  await ok('POST', `/api/worlds/${W}/quests/q/${q.id}/status`, T.gm, { status: 'active' });
  await ok('POST', `/api/worlds/${W}/quests/q/${q.id}/status`, T.gm, { status: 'done' });
  g = await ok('GET', A(), T.gm);
  assert.equal(g.factions.find((x: any) => x.id === f.id).standing, 1);
  assert.equal(g.people.find((p: any) => p.id === odda.id).standing, 3);
  // standingBy 2 and a failure lowers it.
  const q2 = await ok('POST', `/api/worlds/${W}/quests/q`, T.gm, { title: 'Guard the oil', giverFactionId: f.id, standingBy: 2 });
  await ok('POST', `/api/worlds/${W}/quests/q/${q2.id}/status`, T.gm, { status: 'failed' });
  assert.equal((await ok('GET', A(), T.gm)).factions.find((x: any) => x.id === f.id).standing, -1);
});

test('Factions_HidePersonStanding: the GM hides one person\'s standing from players and shows it again', async () => {
  const p = await ok('POST', `/api/worlds/${W}/people`, T.gm, { name: 'Brother Fen', visibility: 'party' });
  await ok('POST', A(`/people/${p.id}/standing`), T.gm, { by: -2, note: 'caught lying' });
  assert.ok((await ok('GET', A(), T.jess)).people.some((x: any) => x.id === p.id));
  assert.equal((await call('POST', A(`/people/${p.id}/standing`), T.jess, { by: 0, hidden: true })).status, 403);
  assert.equal((await call('POST', A(`/people/${p.id}/standing`), T.gm, { by: 0, hidden: 'yes' })).status, 400);
  await ok('POST', A(`/people/${p.id}/standing`), T.gm, { by: 0, hidden: true });
  const g = (await ok('GET', A(), T.gm)).people.find((x: any) => x.id === p.id);
  assert.equal(g.hidden, true);
  assert.equal(g.standing, -2, 'hiding does not move standing');
  assert.ok(!(await ok('GET', A(), T.jess)).people.some((x: any) => x.id === p.id), 'players no longer see it');
  // Moving standing keeps it hidden.
  await ok('POST', A(`/people/${p.id}/standing`), T.gm, { by: 1 });
  assert.ok(!(await ok('GET', A(), T.jess)).people.some((x: any) => x.id === p.id));
  await ok('POST', A(`/people/${p.id}/standing`), T.gm, { by: 0, hidden: false });
  const back = (await ok('GET', A(), T.jess)).people.find((x: any) => x.id === p.id);
  assert.equal(back.standing, -1);
  assert.equal(back.hidden, undefined, 'players never get the flag');
  // Hiding someone with no standing row yet works too.
  const q = await ok('POST', `/api/worlds/${W}/people`, T.gm, { name: 'Quiet Mara', visibility: 'party' });
  await ok('POST', A(`/people/${q.id}/standing`), T.gm, { by: 0, hidden: true });
  assert.ok(!(await ok('GET', A(), T.jess)).people.some((x: any) => x.id === q.id));
});
