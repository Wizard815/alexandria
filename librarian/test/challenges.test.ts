// Scene challenges: the point rules, chases that slip away, alarms, thresholds in chat, players' own checks,
// hidden DCs, undo, light cues and the session draft line.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { outcomeOf, scoreOf, tally, TEMPLATES } from '../src/features/challenges/engine.ts';
import { momentsFor } from '../src/features/sessionlog/hooks.ts';

let base = '';
let server: any;
let db: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const A = (p = '') => `/api/worlds/${W}/challenges${p}`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-challenges-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  db = made.deps.db;
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Chaseford', gmAccountId: ID.gm })).id;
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




test('Challenges_Rules: outcomes by margin and naturals, onFail opposition, perRound opposition and rounds running out', () => {
  assert.equal(outcomeOf(25, 15), 'crit');
  assert.equal(outcomeOf(15, 15), 'success');
  assert.equal(outcomeOf(14, 15), 'fail');
  assert.equal(outcomeOf(5, 15), 'critfail');
  assert.equal(outcomeOf(14, 15, 'high'), 'success', 'a natural 20 moves it up one');
  assert.equal(outcomeOf(15, 15, 'low'), 'fail', 'a natural 1 moves it down one');
  assert.deepEqual(scoreOf({ oppRule: 'none' }, 'critfail'), { points: -1, opp: 0 });
  assert.deepEqual(scoreOf({ oppRule: 'onFail' }, 'critfail'), { points: 0, opp: 2 });
  const at = new Date().toISOString();
  const chase = TEMPLATES.chase;
  const t = tally(chase, [{ kind: 'check', skill: 'Athletics', points: 2, at }, { kind: 'round', at }, { kind: 'round', at }, { kind: 'round', at }, { kind: 'round', at }]);
  assert.equal(t.opp, 8);
  assert.equal(t.result, 'lost', 'the quarry got away');
  const montage = tally(TEMPLATES.montage, [{ kind: 'round', at }, { kind: 'round', at }, { kind: 'round', at }]);
  assert.equal(montage.result, 'lost', 'three rounds and not there');
  const neverBelowZero = tally(TEMPLATES.custom, [{ kind: 'check', points: -1, at }]);
  assert.equal(neverBelowZero.points, 0);
});

test('Challenges_PlayersRollAndSeeNoDCs: a player checks a listed skill, the DC rises on repeats, thresholds reveal and reach chat', async () => {
  await ok('POST', `/api/worlds/${W}/sessionchat/sessions/start`, T.gm, { title: 'Night one' });
  const c = await ok('POST', A('/c'), T.gm, { template: 'influence', title: 'Win over the mayor' });
  assert.equal(c.status, 'ready');
  assert.equal((await ok('GET', A(), T.jess)).challenges.length, 0, 'not shown until it starts');
  await ok('POST', A(`/c/${c.id}/start`), T.gm, {});
  const seen = (await ok('GET', A(), T.jess)).challenges[0];
  assert.equal(seen.goal, 8);
  assert.equal(seen.skills[0].dc, undefined, 'players never see DCs');
  assert.equal(seen.thresholds[0].text, '', 'what is ahead stays hidden');
  assert.equal((await call('POST', A(`/c/${c.id}/check`), T.jess, { skill: 'Arcana', total: 20 })).status, 400);
  assert.equal((await call('POST', A(`/c/${c.id}/check`), T.jess, { skill: 'Persuasion', outcome: 'crit' })).status, 403);
  const a = await ok('POST', A(`/c/${c.id}/check`), T.jess, { skill: 'Persuasion', total: 25 });
  assert.equal(a.outcome, 'crit');
  assert.equal(a.points, 2);
  const gm = (await ok('GET', A(), T.gm)).challenges[0];
  assert.equal(gm.skills.find((k: any) => k.name === 'Persuasion').dcNow, 17, 'trying Persuasion again is harder');
  const b = await ok('POST', A(`/c/${c.id}/check`), T.kit, { skill: 'Persuasion', total: 27 });
  assert.equal(b.outcome, 'crit', '27 beats 17 by 10');
  assert.ok(!('d20' in b), 'a typed total has no die to show');
  const after = (await ok('GET', A(), T.kit)).challenges[0];
  assert.equal(after.points, 4);
  assert.equal(after.thresholds[0].text, 'They start to listen.');
  const chat = await ok('GET', `/api/worlds/${W}/sessionchat/chat/table`, T.jess);
  const bodies = JSON.stringify(chat);
  assert.ok(bodies.includes('Win over the mayor: They start to listen.'), 'the threshold reached the table chat');
});

test('Challenges_AlarmLosesAndUndoReopens: failures raise the alarm, the alarm ends it, undo opens it again', async () => {
  const c = await ok('POST', A('/c'), T.gm, { template: 'infiltration', start: true, oppGoal: 2 });
  await ok('POST', A(`/c/${c.id}/check`), T.gm, { skill: 'Stealth', outcome: 'critfail', for: ID.jess });
  const lost = (await ok('GET', A(), T.gm)).challenges.find((x: any) => x.id === c.id);
  assert.equal(lost.status, 'ended');
  assert.equal(lost.result, 'lost');
  assert.equal(lost.opp, 2);
  assert.equal(lost.log[0].by, 'Jessamine');
  assert.equal((await call('POST', A(`/c/${c.id}/check`), T.jess, { skill: 'Stealth', total: 20 })).status, 409);
  const back = await ok('POST', A(`/c/${c.id}/undo`), T.gm, {});
  assert.equal(back.status, 'running');
  assert.equal(back.opp, 0);
});

test('Challenges_WinCuesAndDraft: reaching the goal wins, light cues are named, the session draft gets a line', async () => {
  const from = new Date(Date.now() - 1000).toISOString();
  const cues = await ok('GET', `/api/worlds/${W}/lights/cues`, T.gm);
  for (const k of ['start', 'point', 'setback', 'threshold', 'won', 'lost']) assert.ok(cues.some((c: any) => c.key === `challenge-${k}`), k);
  const c = await ok('POST', A('/c'), T.gm, { template: 'custom', title: 'Quick sprint', size: 'quick', start: true, skills: [{ name: 'Athletics', dc: 10 }] });
  assert.equal(c.goal, 4);
  await ok('POST', A(`/c/${c.id}/adjust`), T.gm, { points: 3 });
  const done = await ok('POST', A(`/c/${c.id}/check`), T.jess, { skill: 'Athletics', total: 12 });
  assert.equal(done.challenge.result, 'won');
  await ok('PATCH', A(`/c/${c.id}`), T.gm, { sounds: { won: 'fanfare' } });
  assert.equal((await call('PATCH', A(`/c/${c.id}`), T.gm, { sounds: { nope: 'x' } })).status, 400);
  const lines = momentsFor(db, W, from, new Date(Date.now() + 1000).toISOString());
  assert.ok(lines.includes('Quick sprint: won with 4 of 4 points.'), JSON.stringify(lines));
});

test('Challenges_Links: a win ticks the quest step and raises faction standing once; thresholds pin clues; bad links refused', async () => {
  const q = await ok('POST', `/api/worlds/${W}/quests/q`, T.gm, { title: 'The drowned bell', steps: ['Win over the council', 'Dive'] });
  const step = q.steps[0].id;
  const f = await ok('POST', `/api/worlds/${W}/factions/f`, T.gm, { name: 'The Harbour Council', visibility: 'party' });
  assert.equal((await call('POST', A('/c'), T.gm, { template: 'influence', links: { questId: 'qst_nope' } })).status, 400);
  assert.equal((await call('POST', A('/c'), T.gm, { template: 'influence', links: { questId: q.id, stepId: 'nope' } })).status, 400);
  assert.equal((await call('POST', A('/c'), T.gm, { template: 'influence', links: { factionId: 'nope' } })).status, 400);
  assert.equal((await call('POST', A('/c'), T.gm, { template: 'influence', links: { clues: 'everyone' } })).status, 400);
  const c = await ok('POST', A('/c'), T.gm, { template: 'custom', title: 'Sway the council', size: 'quick', start: true, skills: [{ name: 'Persuasion', dc: 10 }],
    thresholds: [{ at: 2, text: 'The treasurer owes the mayor money' }], links: { questId: q.id, stepId: step, factionId: f.id, clues: 'party' } });
  assert.deepEqual(c.links, { questId: q.id, stepId: step, factionId: f.id, clues: 'party' });
  const seen = (await ok('GET', A(), T.jess)).challenges.find((x: any) => x.id === c.id);
  assert.equal(seen.links, undefined, 'players never see the links');
  await ok('POST', A(`/c/${c.id}/adjust`), T.gm, { points: 2 });
  const board = await ok('GET', `/api/worlds/${W}/clueboard?board=party`, T.jess);
  assert.ok(board.cards.some((x: any) => x.title === 'The treasurer owes the mayor money' && x.kind === 'clue'), 'the threshold is on the party board');
  await ok('POST', A(`/c/${c.id}/adjust`), T.gm, { points: 2 });
  const after = await ok('GET', `/api/worlds/${W}/quests`, T.gm);
  const qq = after.quests.find((x: any) => x.id === q.id);
  assert.equal(qq.steps[0].done, true, 'winning ticked the step');
  assert.equal(qq.steps[1].done, false);
  const fs = (await ok('GET', `/api/worlds/${W}/factions`, T.gm)).factions.find((x: any) => x.id === f.id);
  assert.equal(fs.standing, 1);
  // Undo and win again: the result is not applied twice.
  await ok('POST', A(`/c/${c.id}/undo`), T.gm, {});
  await ok('POST', A(`/c/${c.id}/adjust`), T.gm, { points: 2 });
  assert.equal((await ok('GET', `/api/worlds/${W}/factions`, T.gm)).factions.find((x: any) => x.id === f.id).standing, 1);
  // A loss logs it on the quest and lowers standing.
  const l = await ok('POST', A('/c'), T.gm, { template: 'custom', title: 'Second try', start: true, links: { questId: q.id, factionId: f.id } });
  await ok('POST', A(`/c/${l.id}/end`), T.gm, { result: 'lost' });
  assert.equal((await ok('GET', `/api/worlds/${W}/factions`, T.gm)).factions.find((x: any) => x.id === f.id).standing, 0);
  const full = await ok('GET', `/api/worlds/${W}/quests/q/${q.id}`, T.gm);
  assert.ok(JSON.stringify(full).includes('Lost the scene challenge'), JSON.stringify(full).slice(0, 600));
});

test('Challenges_HidingOneTakesItOffTheScreens: players hear the change that hides it, and nothing of one they never saw', async () => {
  const c = await ok('POST', A('/c'), T.gm, { template: 'custom', title: 'Now you see it', start: true });
  const heard: boolean[] = [];
  const off = deps.hub.tap((_w: string, type: string, _d: any, aud: any) => { if (type === 'challenge') heard.push(aud({ accountId: ID.jess, role: 'player' })); });
  try {
    await ok('PATCH', A(`/c/${c.id}`), T.gm, { visibility: 'gm' });
    await ok('PATCH', A(`/c/${c.id}`), T.gm, { notes: 'still hidden' });
    await ok('DELETE', A(`/c/${c.id}`), T.gm);
    assert.deepEqual(heard, [true, false, false]);
  } finally { off(); }
});
