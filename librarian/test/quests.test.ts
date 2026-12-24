// Quest Log and Job Board: quests with hidden steps, the job board with votes, rewards to the party purse,
// deadlines on the world clock, the session draft lines, and what players never see.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { createQuest } from '../src/features/quests/index.ts';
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
const A = (p = '') => `/api/worlds/${W}/quests${p}`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-quests-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  db = made.deps.db;
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Questholm', gmAccountId: ID.gm })).id;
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



test('Quests_HiddenStepsAndGmQuests: players see party quests without hidden steps, never GM notes', async () => {
  const q = await ok('POST', A('/q'), T.gm, { title: 'The drowned bell', summary: 'Find out why the bell rings at night', giverName: 'Old Hennet', placeLabel: 'Saltmarsh', rewardCp: 5000, rewardText: 'a boat ride', steps: ['Ask at the docks', { text: 'The bell is cursed by the mayor', hidden: true }], gmNotes: 'The mayor did it' });
  assert.equal(q.status, 'active');
  assert.equal(q.reward.label, '50 gp + a boat ride');
  await ok('POST', A('/q'), T.gm, { title: 'Secret plot', visibility: 'gm' });
  const p = await ok('GET', A(), T.jess);
  assert.deepEqual(p.quests.map((x: any) => x.title), ['The drowned bell']);
  const mine = p.quests[0];
  assert.equal(mine.steps.length, 1);
  assert.equal(mine.hiddenSteps, 1);
  assert.equal(mine.gmNotes, undefined);
  assert.ok(!JSON.stringify(p).includes('cursed by the mayor'));
  assert.ok(!JSON.stringify(p).includes('The mayor did it'));
  const hidden = (await ok('GET', A(`/q/${q.id}`), T.gm)).steps.find((s: any) => s.hidden);
  await ok('POST', A(`/q/${q.id}/step`), T.gm, { stepId: hidden.id, hidden: false });
  const after = await ok('GET', A(`/q/${q.id}`), T.jess);
  assert.equal(after.steps.length, 2);
  assert.ok(after.log.some((l: any) => l.text === 'New step: The bell is cursed by the mayor'));
  assert.equal((await call('POST', A('/q'), T.jess, { title: 'Mine' })).status, 403);
  assert.equal((await call('GET', A(`/q/${(await ok('GET', A(), T.gm)).quests.find((x: any) => x.title === 'Secret plot').id}`), T.jess)).status, 404);
});

test('Quests_JobBoardVotes: players vote on a posted job, the GM sees who and gets an alert, taking it clears the votes', async () => {
  const job = await ok('POST', A('/q'), T.gm, { title: 'Rats in the cellar', status: 'posted', placeLabel: 'The Rusty Anchor', rewardCp: 200 });
  const list = await ok('GET', A(), T.jess);
  assert.deepEqual(list.boards, ['The Rusty Anchor']);
  await ok('POST', A(`/q/${job.id}/vote`), T.jess, { vote: 'take' });
  await ok('POST', A(`/q/${job.id}/vote`), T.kit, { vote: 'take' });
  assert.equal((await call('POST', A(`/q/${job.id}/vote`), T.kit, { vote: 'maybe' })).status, 400);
  const gm = await ok('GET', A(`/q/${job.id}`), T.gm);
  assert.equal(gm.votes.take, 2);
  assert.equal(gm.votes.who.length, 2);
  const kit = await ok('GET', A(`/q/${job.id}`), T.kit);
  assert.equal(kit.votes.mine, 'take');
  assert.equal(kit.votes.who, undefined, 'players see counts, not who');
  const alerts = extraAlerts(deps, W, 'questholm', ID.gm, true);
  assert.ok(alerts.some((a: any) => a.title === 'The party wants a job: Rats in the cellar'));
  await ok('POST', A(`/q/${job.id}/status`), T.gm, { status: 'active' });
  assert.equal((await ok('GET', A(`/q/${job.id}`), T.gm)).votes.take, 0);
  assert.equal((await call('POST', A(`/q/${job.id}/vote`), T.jess, { vote: 'pass' })).status, 409);
});

test('Quests_RewardToThePartyOnce: done with pay puts the coin in the party purse once and writes a session line', async () => {
  const from = new Date(Date.now() - 1000).toISOString();
  const q = await ok('POST', A('/q'), T.gm, { title: 'Escort the cart', rewardCp: 1500 });
  const before = (await ok('GET', A(), T.gm)).quests.length;
  assert.ok(before > 0);
  const done = await ok('POST', A(`/q/${q.id}/status`), T.gm, { status: 'done', pay: true });
  assert.equal(done.paid, true);
  await ok('POST', A(`/q/${q.id}/status`), T.gm, { status: 'done', pay: true });
  const cp = db.prepare("SELECT COALESCE(SUM(amount_cp), 0) AS cp FROM ledger WHERE world_id = ? AND owner = 'party' AND note LIKE 'Quest reward: Escort%'").get(W).cp;
  assert.equal(cp, 1500, 'paid once');
  const lines = momentsFor(db, W, from, new Date(Date.now() + 1000).toISOString());
  assert.ok(lines.includes('Quest Escort the cart: done (15 gp to the party purse).'), JSON.stringify(lines));
  assert.ok(!lines.some((l) => l.includes('Secret plot')), 'GM quests stay out of the draft');
});

test('Quests_DeadlineOnTheWorldClock: deadlineDays counts from the world clock and shows what is left', async () => {
  const q = await ok('POST', A('/q'), T.gm, { title: 'Before the full moon', deadlineDays: 0.5 });
  assert.equal(q.deadline.left, 12 * 60);
  const alerts = extraAlerts(deps, W, 'questholm', ID.jess, false);
  assert.ok(alerts.some((a: any) => a.title === 'Due soon: Before the full moon'));
  await ok('PATCH', A(`/q/${q.id}`), T.gm, { deadlineMin: null });
  assert.equal((await ok('GET', A(`/q/${q.id}`), T.gm)).deadline, null);
});

test('Quests_OtherAddonsAndNotes: createQuest from another addon, a player note only the GM and its writer see', async () => {
  const qid = createQuest(deps, W, { title: 'Follow the rumour', status: 'rumoured', source: 'rumours' });
  const q = await ok('GET', A(`/q/${qid}`), T.jess);
  assert.equal(q.status, 'rumoured');
  await ok('POST', A(`/q/${qid}/note`), T.jess, { text: 'I think the baker knows' });
  assert.ok((await ok('GET', A(`/q/${qid}`), T.gm)).log.some((l: any) => l.text === 'I think the baker knows'));
  assert.ok(!(await ok('GET', A(`/q/${qid}`), T.kit)).log.some((l: any) => l.text === 'I think the baker knows'));
  assert.throws(() => createQuest(deps, W, { title: '  ' }), /title is required/);
});
