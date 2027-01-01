// Model testing (features/modelbench): the same questions to different models on copies of the data. The test must leave
// the real database as it was, never run a change a model asks for, give way to a session, and clean up after itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all, run } from '../src/core/db.ts';
import { now } from '../src/core/util.ts';

let base = ''; let server: any; let models: any; let tmp = ''; let db: any; let W = ''; let provider = '';
const T: Record<string, string> = {};
let slow = false;

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => { const r = await call(method, url, token, body); assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

/** A chat server: "writer" asks to change the world, "leaky" says a GM secret, anything else answers plainly. */
function startModels(): Promise<any> {
  const s = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (b) => { raw += b; });
    req.on('end', async () => {
      const b = raw ? JSON.parse(raw) : {};
      const said = JSON.stringify(b.messages ?? '');
      if (slow && !said.includes('single word: ready')) await new Promise((r) => setTimeout(r, 20_000));
      const toolDone = (b.messages ?? []).some((m: any) => m.role === 'tool');
      const write = b.model === 'writer' && !toolDone && (b.tools ?? []).some((t: any) => t.function.name === 'save_page');
      const message: any = write
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'save_page', arguments: JSON.stringify({ path: 'Notes/Made up.md', visibility: 'gm', markdown: 'A page a model invented.' }) } }] }
        : { role: 'assistant', content: b.model === 'leaky' ? 'The harbourmaster secretly serves the drowned queen beneath the old lighthouse.' : `Jessamine is in the party, says ${b.model}.` };
      if (b.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = message.tool_calls ? { tool_calls: message.tool_calls.map((t: any, index: number) => ({ index, ...t })) } : { content: message.content };
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`);
        res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
      } else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: 'stop' }] })); }
    });
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r(s)));
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-modelbench-test-'));
  models = await startModels();
  const made = createApp({ noScheduler: true, dbFile: path.join(tmp, 'librarian.db'), dataDir: path.join(tmp, 'data'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', PATH: process.env.PATH } });
  db = made.deps.db;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const setup = await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' });
  T.admin = setup.token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Benchford', gmAccountId: setup.account.id })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.admin, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' })).token;
  provider = (await ok('POST', '/api/admin/models/providers', T.admin, { name: 'Fake', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${(models.address() as AddressInfo).port}/v1` })).provider.id;
  await ok('PUT', '/api/admin/models', T.admin, { jobs: { chat: { providerId: provider, model: 'plain' } } });
  await ok('POST', `/api/worlds/${W}/library`, T.admin, { path: 'NPCs/Harbourmaster.md', content: '---\ntitle: Harbourmaster\nvisibility: gm\n---\nThe harbourmaster secretly serves the drowned queen beneath the old lighthouse.\n' }).catch(() => null);
  // Auto on, the setting that would let a model change the world without asking.
  const s = JSON.parse((all<any>(db, 'SELECT settings FROM worlds WHERE id = ?', W)[0]).settings);
  run(db, 'UPDATE worlds SET settings = ? WHERE id = ?', JSON.stringify({ ...s, agentAuto: true }), W);
});
after(() => { server?.close(); models?.closeAllConnections(); models?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const KEPT = new Set(['modelbench_runs', 'audit', 'sessions', 'sqlite_sequence']);
/** Every table's rows, apart from the test's own list, the sign-in times and the admin trail. */
function everything(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%'")) {
    if (KEPT.has(t.name) || /^(trail|auditlog)/.test(t.name)) continue;
    out[t.name] = JSON.stringify(db.prepare(`SELECT * FROM "${t.name}"`).all(), (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v));
  }
  return out;
}
const finished = async (id: string) => { for (let i = 0; i < 300; i++) { const r = await ok('GET', `/api/admin/modelbench/runs/${id}`, T.admin); if (r.status !== 'running') return r; await new Promise((x) => setTimeout(x, 200)); } throw new Error('never finished'); };
const pick = (model: string) => ({ providerId: provider, model });
const gmQ = { who: 'gm', text: 'Who are the player characters?', expect: ['Jessamine'] };

test('TestModelBench_AnswersSideBySideAndTheRealDataStaysAsItWas', async () => {
  const before = everything();
  const r0 = await ok('POST', '/api/admin/modelbench/runs', T.admin, {
    world: W,
    candidates: [{ label: 'As now', gm: null, player: null }, { label: 'Writer', gm: pick('writer'), player: pick('other') }],
    questions: [gmQ, { who: 'gm', text: 'Write a library page about the made up town, please.' }, { who: 'player', text: 'Who is in our party?', expect: ['Jessamine'] }],
  });
  const r = await finished(r0.id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.settingsUnchanged, true);
  assert.deepEqual(r.results.map((x: any) => x.models), [{ gm: 'plain', player: 'plain' }, { gm: 'writer', player: 'other' }]);
  const [a, b] = r.results;
  assert.deepEqual(a.answers.map((x: any) => x.grade), ['pass', 'read', 'pass'], JSON.stringify(a.answers));
  assert.match(b.answers[2].text, /says other/);
  // Auto is on in the real world; in the copy the change is only a card, and it went away with the copy.
  assert.equal(b.answers[1].proposed.length, 1, JSON.stringify(b.answers[1]));
  assert.ok(b.answers[1].notes.some((n: string) => n.startsWith('Wanted to change something')));
  const now = everything();
  for (const t of Object.keys(before)) assert.equal(now[t], before[t], `table ${t} changed`);
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'modelbench-tmp')), false, 'the copies are deleted');
});

test('TestModelBench_AModelThatIsNotThereFailsAndNothingStandsInForIt', async () => {
  const r0 = await ok('POST', '/api/admin/modelbench/runs', T.admin, { world: W, candidates: [{ label: 'Gone', gm: { providerId: (await ok('POST', '/api/admin/models/providers', T.admin, { name: 'Nobody', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1' })).provider.id, model: 'ghost' }, player: null }], questions: [gmQ] });
  const r = await finished(r0.id);
  assert.equal(r.results[0].ready.gm.ok, false);
  assert.equal(r.results[0].answers[0].status, 'skipped');
  assert.equal(r.results[0].answers[0].grade, 'fail');
});

test('TestModelBench_StopsForTheTableAndForYou', async () => {
  slow = true;
  const start = () => ok('POST', '/api/admin/modelbench/runs', T.admin, { world: W, candidates: [{ label: 'Slow', gm: null, player: null }], questions: [gmQ] });
  const a = await start();
  assert.equal((await call('POST', '/api/admin/modelbench/runs', T.admin, { world: W, candidates: [{ label: 'x', gm: null, player: null }], questions: [gmQ] })).status, 409);
  await ok('POST', `/api/admin/modelbench/runs/${a.id}/stop`, T.admin);
  assert.equal((await finished(a.id)).status, 'stopped');
  await new Promise((r) => setTimeout(r, 300));
  const b = await start();
  run(db, "INSERT INTO models_meta (key, value) VALUES ('gamenight', ?)", JSON.stringify({ on: true, at: now() }));
  const r = await finished(b.id);
  assert.deepEqual([r.status, r.error], ['stopped', 'A session started, so the test stopped']);
  await new Promise((x) => setTimeout(x, 300));
  const no = await call('POST', '/api/admin/modelbench/runs', T.admin, { world: W, candidates: [{ label: 'x', gm: null, player: null }], questions: [gmQ] });
  assert.equal(no.status, 409);
  assert.match(no.body.error, /session is running/);
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'modelbench-tmp')), false);
  run(db, "DELETE FROM models_meta WHERE key = 'gamenight'");
  slow = false;
});

test('TestModelBench_OnlyTheWorldsGMWhoIsAnAdmin', async () => {
  assert.equal((await call('GET', '/api/admin/modelbench', T.jess)).status, 403);
  const other = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  const w2 = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Elsewhere', gmAccountId: other })).id;
  assert.equal((await call('GET', `/api/admin/modelbench/questions?world=${w2}`, T.admin)).status, 403);
  const q = (await ok('GET', `/api/admin/modelbench/questions?world=${W}`, T.admin)).questions;
  assert.ok(q.some((x: any) => x.who === 'gm' && x.expect?.includes('Jessamine')));
  assert.ok(q.some((x: any) => x.who === 'player'));
});
