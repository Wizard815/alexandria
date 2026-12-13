// Session Zero and Safety Tools: private lines and veils, a summary that never names anyone, the anonymous
// Pause, check-ins, the light cue seam and the assistant note.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { assistantNotes } from '../src/core/notes.ts';

let base = '';
let server: any;
let db: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const A = (p = '') => `/api/worlds/${W}/safety${p}`;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-safety-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  db = made.deps.db;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Safeton', gmAccountId: ID.gm })).id;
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


test('Safety_AnswersStayPrivate: players answer alone, the summary takes the strictest, the GM never sees anonymous answers', async () => {
  const start = await ok('GET', A(), T.jess);
  assert.ok(start.topics.length >= 20, 'the starter topics are there');
  assert.equal(start.mine.done, false);
  assert.equal(start.people, undefined, 'players never get the per-person list');
  const spiders = start.topics.find((t: any) => t.label === 'Spiders and insects').id;
  const torture = start.topics.find((t: any) => t.label === 'Torture').id;
  await ok('PUT', A('/mine'), T.jess, { answers: { [spiders]: 'veil', [torture]: 'fine' }, note: 'Nothing else', done: true });
  await ok('PUT', A('/mine'), T.kit, { answers: { [spiders]: 'line' }, anonymous: true, done: true });
  const bad = await call('PUT', A('/mine'), T.kit, { answers: { [spiders]: 'maybe' } });
  assert.equal(bad.status, 400);
  const other = await call('PUT', A('/mine'), T.kit, { answers: { stp_nope: 'line' } });
  assert.equal(other.status, 400);

  const kitView = await ok('GET', A(), T.kit);
  assert.deepEqual(kitView.mine.answers, { [spiders]: 'line' });
  assert.equal(kitView.summary.find((s: any) => s.topicId === spiders).level, 'line', 'strictest wins');
  assert.equal(kitView.summary.find((s: any) => s.topicId === torture).level, 'fine');
  assert.ok(!JSON.stringify(kitView).includes(ID.jess), 'a player never sees another player\'s id next to answers');

  const gm = await ok('GET', A(), T.gm);
  const jess = gm.people.find((p: any) => p.accountId === ID.jess);
  const kit = gm.people.find((p: any) => p.accountId === ID.kit);
  assert.equal(jess.answers[spiders], 'veil');
  assert.equal(jess.note, 'Nothing else');
  assert.equal(kit.anonymous, true);
  assert.equal(kit.answers, null, 'an anonymous answer is not shown per person');
  assert.equal(kit.done, true);

  const sum = await ok('GET', A('/summary'), T.jess);
  assert.deepEqual(sum.lines, ['Spiders and insects']);
  assert.deepEqual(sum.veils, []);
});

test('Safety_AssistantsKeepTheLines: the lines and veils go into every assistant\'s notes', async () => {
  const torture = (await ok('GET', A(), T.jess)).topics.find((t: any) => t.label === 'Torture').id;
  await ok('PUT', A('/mine'), T.jess, { answers: { [torture]: 'veil' } });
  for (const gm of [true, false]) {
    const note = assistantNotes(db, W, gm);
    assert.match(note, /Lines, never include these.*Spiders and insects/);
    assert.match(note, /Veils, .*Torture/);
  }
});

test('Safety_PauseIsAnonymous: anyone pauses, nobody is named, only the GM resumes', async () => {
  const p = await ok('POST', A('/pause'), T.kit, { kind: 'skip' });
  assert.equal(p.paused, true);
  const st = await ok('GET', A(), T.jess);
  assert.equal(st.state.paused, true);
  assert.equal(st.state.kind, 'skip');
  const gm = await ok('GET', A(), T.gm);
  assert.ok(!JSON.stringify(gm.state).includes(ID.kit), 'the GM is not told who pressed it');
  const again = await ok('POST', A('/pause'), T.jess, {});
  assert.equal(again.already, true);
  assert.equal((await call('POST', A('/resume'), T.jess, {})).status, 403);
  assert.equal((await ok('POST', A('/resume'), T.gm, {})).paused, false);
  // Pressed again at once: the short gap stops a double press from pausing twice.
  const soon = await ok('POST', A('/pause'), T.jess, {});
  assert.equal(soon.paused, false);
});

test('Safety_LightCue: the pause is a light cue the GM can switch on; unknown cues are refused', async () => {
  const cues = await ok('GET', `/api/worlds/${W}/lights/cues`, T.gm);
  assert.ok(cues.some((c: any) => c.key === 'safety-pause' && c.from === 'Safety tools'));
  const h = await ok('PUT', `/api/worlds/${W}/lights/hooks`, T.gm, { cues: { 'safety-pause': { on: true, color: '#112233' } } });
  assert.deepEqual(h.cues['safety-pause'], { on: true, scene: '', color: '#112233' });
  const h2 = await ok('PUT', `/api/worlds/${W}/lights/hooks`, T.gm, { combatStart: { on: false } });
  assert.equal(h2.cues['safety-pause'].on, true, 'other hook changes keep the cue');
  assert.equal((await call('PUT', `/api/worlds/${W}/lights/hooks`, T.gm, { cues: { nope: { on: true } } })).status, 400);
});

test('Safety_CheckIn: one answer each, anonymous ones keep no name, players see it on their glance', async () => {
  await ok('POST', A('/checkin'), T.gm, { title: 'After session 3' });
  const jess = await ok('GET', A(), T.jess);
  assert.equal(jess.checkin.title, 'After session 3');
  assert.equal(jess.checkin.answered, false);
  await ok('POST', A('/checkin/answer'), T.jess, { mood: 'good' });
  await ok('POST', A('/checkin/answer'), T.kit, { mood: 'talk', note: 'The cellar scene was a lot', anonymous: true });
  assert.equal((await call('POST', A('/checkin/answer'), T.kit, { mood: 'good' })).status, 409);
  assert.equal((await call('POST', A('/checkin/answer'), T.kit, { mood: 'meh' })).status, 400);
  const gm = await ok('GET', A(), T.gm);
  assert.equal(gm.checkinWaiting, 0);
  assert.deepEqual(gm.checkinAnswers.map((a: any) => [a.accountId, a.mood]), [[ID.jess, 'good'], [null, 'talk']]);
  await ok('DELETE', A('/checkin'), T.gm);
  assert.equal((await ok('GET', A(), T.jess)).checkin, null);
});

test('Safety_TopicsAndQuestions: the GM edits the list and answers session zero; players only read', async () => {
  assert.equal((await call('POST', A('/topics'), T.jess, { label: 'Clowns' })).status, 403);
  const t = await ok('POST', A('/topics'), T.gm, { label: 'Clowns' });
  assert.equal((await call('POST', A('/topics'), T.gm, { label: 'clowns' })).status, 409);
  await ok('PATCH', A(`/topics/${t.id}`), T.gm, { label: 'Clowns and jesters', group: 'Fears' });
  await ok('PUT', A('/mine'), T.jess, { answers: { [t.id]: 'line' } });
  assert.ok((await ok('GET', A('/summary'), T.kit)).lines.includes('Clowns and jesters'));
  await ok('DELETE', A(`/topics/${t.id}`), T.gm);
  assert.ok(!(await ok('GET', A('/summary'), T.kit)).lines.includes('Clowns and jesters'), 'a removed topic takes its answers with it');
  assert.equal((await ok('POST', A('/starters'), T.gm, {})).added, 0, 'the starters are all there already');

  const q = await ok('PUT', A('/questions'), T.gm, { questions: [{ q: 'Tone?', a: 'Heroic with some grim bits' }, { q: 'PvP?', a: '' }] });
  assert.equal(q.questions.length, 2);
  assert.deepEqual((await ok('GET', A('/summary'), T.jess)).questions, [{ q: 'Tone?', a: 'Heroic with some grim bits' }], 'only answered questions');
  assert.equal((await call('PUT', A('/questions'), T.jess, { questions: [] })).status, 403);
});
