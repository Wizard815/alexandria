// Pre-flight: the Game Master gets a session ready without starting it (features/preflight).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { run } from '../src/core/db.ts';
import { manualBy, sessionLive } from '../src/features/models/lifecycle.ts';
import { runPreflight, standDown, registerPreflightStep } from '../src/features/preflight/index.ts';
import { forgetSteps } from '../src/features/preflight/steps.ts';

function setup(reply: (body: any) => Response | Promise<Response>) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-pf-'));
  const calls: any[] = [];
  const fakeFetch: any = async (_url: string, init: any) => { const b = JSON.parse(init?.body ?? '{}'); calls.push(b); return reply(b); };
  const { deps } = createApp({
    dbFile: path.join(tmp, 'a.db'), dataDir: tmp, noScheduler: true, fetch: fakeFetch,
    env: { ALX_MODEL_CHAT_URL: 'https://api.example.com/v1', ALX_MODEL_CHAT_MODEL: 'fake-chat', ALX_PREFLIGHT_POLL_MS: '5' },
  }) as any;
  const at = new Date().toISOString();
  run(deps.db, 'INSERT INTO worlds (id, slug, name, settings, created_at) VALUES (?, ?, ?, ?, ?)', 'w1', 'w1', 'One', JSON.stringify({ bibleRuns: 'off' }), at);
  for (const [id, role] of [['gm1', 'gm'], ['p1', 'player'], ['p2', 'player']]) {
    run(deps.db, 'INSERT INTO accounts (id, username, display_name, created_at) VALUES (?, ?, ?, ?)', id, id, id, at);
    run(deps.db, 'INSERT INTO members (world_id, account_id, role) VALUES (?, ?, ?)', 'w1', id, role);
  }
  const events: any[] = [];
  deps.hub.tap((w: string, type: string, data: unknown) => { if (type === 'preflight') events.push(data); });
  return { deps, calls, events, at };
}
const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: 'ready' } }] }), { headers: { 'content-type': 'application/json' } });

test('TestPreflight_ChecksEverythingWithoutStartingTheSession', async () => {
  const { deps, calls, events, at } = setup(ok);
  run(deps.db, 'INSERT INTO combat (world_id, active, round, turn) VALUES (?, 1, 4, 0)', 'w1');
  run(deps.db, 'INSERT INTO presence (world_id, account_id, location, at) VALUES (?, ?, ?, ?)', 'w1', 'p1', 'Here', at);
  const r = await runPreflight(deps, 'w1', 'gm1');
  const step = (id: string) => r.steps.find((s) => s.id === id)!;
  assert.equal(r.done, true);
  assert.equal(r.ready, true, JSON.stringify(r.steps));
  assert.equal(step('models').state, 'ok', JSON.stringify(step('models')));
  assert.match(step('models').lines![0].text, /fake-chat answered/);
  assert.ok(calls.some((b) => b.max_tokens === 16 || b.max_completion_tokens === 16 || /ready/.test(JSON.stringify(b.messages))), 'one tiny test request');
  assert.equal(step('reading').state, 'skip', 'no search model and the story bible is off');
  assert.equal(step('table').state, 'warn');
  assert.ok(step('table').lines!.some((l) => /round 4/.test(l.text) && l.link === 'combat'));
  assert.ok(step('table').lines!.some((l) => /1 of 2 players checked in/.test(l.text)));
  // Not started: no table chat, no recording; the models are held by the pre-flight itself.
  assert.deepEqual(sessionLive(deps).reasons, ['manual']);
  assert.equal(manualBy(deps), 'preflight');
  assert.ok(events.length >= 3, 'the GM pages hear each step');
  assert.equal(events.at(-1).run.ready, true);
});

test('TestPreflight_ModelDownFails', async () => {
  const { deps } = setup(() => new Response('{"error":"nope"}', { status: 500, headers: { 'content-type': 'application/json' } }));
  const r = await runPreflight(deps, 'w1');
  const m = r.steps.find((s) => s.id === 'models')!;
  assert.equal(m.state, 'fail');
  assert.equal(m.link, 'models');
  assert.equal(r.ready, false);
});

test('TestPreflight_RealSessionTakesOverTheModels', async () => {
  const { deps, at } = setup(ok);
  await runPreflight(deps, 'w1');
  assert.equal(manualBy(deps), 'preflight');
  run(deps.db, 'INSERT INTO sessionchat_sessions (id, world_id, title, started_at) VALUES (?, ?, ?, ?)', 's1', 'w1', 'Night', at);
  deps.hub.emit('w1', 'chat-session', {}, () => true);
  assert.equal(manualBy(deps), undefined, 'the pre-flight hold ends once the session runs');
  assert.deepEqual(sessionLive(deps).reasons, ['chat']);
});

test('TestPreflight_StandDownLetsTheModelsGo', async () => {
  const { deps } = setup(ok);
  await runPreflight(deps, 'w1');
  await standDown(deps, 'w1');
  assert.equal(sessionLive(deps).live, false);
});

test('TestPreflight_OtherFeaturesAddSteps', async () => {
  const { deps } = setup(ok);
  const order: string[] = [];
  registerPreflightStep({ id: 'zz-mod', label: 'A mod', order: 60, after: ['models'], run: async () => { order.push('mod'); return { state: 'ok', note: 'fine' }; } });
  try {
    const r = await runPreflight(deps, 'w1');
    assert.deepEqual(r.steps.map((s) => s.id).filter((id) => id !== 'cache'), ['models', 'reading', 'table', 'zz-mod']);
    assert.equal(r.steps.at(-1)!.state, 'ok');
  } finally { forgetSteps((id) => id !== 'zz-mod'); }
});

test('TestPreflight_SessionCacheReviewWhenThisBuildHasIt', async () => {
  const has = fs.existsSync(new URL('../src/features/sessioncache/index.ts', import.meta.url));
  const { deps } = setup(ok);
  const r = await runPreflight(deps, 'w1');
  const c = r.steps.find((s) => s.id === 'cache');
  if (!has) { assert.equal(c, undefined, 'no session cache feature: no step'); return; }
  assert.ok(c, 'the session cache step is listed');
  assert.equal(c!.state, 'ok', JSON.stringify(c));
  assert.ok(c!.lines!.some((l) => /Squire prep written for \d+ player/.test(l.text)), JSON.stringify(c!.lines));
  run(deps.db, 'UPDATE worlds SET settings = ? WHERE id = ?', JSON.stringify({ bibleRuns: 'off', sessionCache: false }), 'w1');
  const off = await runPreflight(deps, 'w1');
  assert.equal(off.steps.find((s) => s.id === 'cache')!.state, 'skip', 'switched off for the world');
});

test('TestPreflight_RedoOnlyWhatFailed', async () => {
  let down = false;
  const { deps, calls } = setup(() => (down ? new Response('{"error":"nope"}', { status: 500, headers: { 'content-type': 'application/json' } }) : ok()));
  run(deps.db, 'INSERT INTO combat (world_id, active, round, turn) VALUES (?, 1, 2, 0)', 'w1');
  const first = await runPreflight(deps, 'w1');
  const state = (r: any, id: string) => r.steps.find((s: any) => s.id === id)!.state;
  assert.equal(state(first, 'models'), 'ok');
  assert.equal(state(first, 'table'), 'warn');
  const n = calls.length;
  run(deps.db, 'UPDATE combat SET active = 0 WHERE world_id = ?', 'w1');
  const redo = await runPreflight(deps, 'w1', null, { redo: 'failed' });
  assert.equal(calls.length, n, 'the models passed: not tested again');
  assert.equal(state(redo, 'models'), 'ok', 'kept as it was');
  assert.equal(state(redo, 'table'), 'ok', 'the warning was checked again');
  // One step on its own (its refresh button), even one that passed.
  down = true;
  const one = await runPreflight(deps, 'w1', null, { step: 'models' });
  assert.ok(calls.length > n, 'the models were tested again');
  assert.equal(state(one, 'models'), 'fail');
  assert.equal(state(one, 'table'), 'ok', 'the other steps keep their result');
  assert.equal(one.ready, false);
  // Fixed: redo the failed one, by its line.
  down = false;
  const key = one.steps.find((s) => s.id === 'models')!.lines![0].key!;
  assert.ok(key, 'model lines carry a key');
  const fixed = await runPreflight(deps, 'w1', null, { step: 'models', line: key });
  assert.equal(state(fixed, 'models'), 'ok');
  assert.equal(fixed.ready, true);
});

test('TestPreflight_WarnsWhenNothingCanTellTheGmSpeaks', async () => {
  const { deps } = setup(ok);
  const text = async () => (await runPreflight(deps, 'w1')).steps.find((s) => s.id === 'table')!.lines!.map((l) => l.text).join('\n');
  const gm = 'gm-preflight', pl = 'pl-preflight';
  for (const [id, role] of [[gm, 'gm'], [pl, 'player']]) {
    run(deps.db, "INSERT INTO accounts (id, username, display_name, created_at) VALUES (?, ?, ?, '2026-01-01')", id, id, id);
    run(deps.db, 'INSERT INTO members (world_id, account_id, role) VALUES (?, ?, ?)', 'w1', id, role);
  }
  run(deps.db, "INSERT INTO audio_mics (id, world_id, account_id, device_id, label, mode, players_transcript, aside, room, created_at) VALUES ('m1', 'w1', ?, 'd1', 'Desk', 'always', 1, 0, 1, '2026-01-01')", gm);
  assert.doesNotMatch(await text(), /cannot tell when you speak/, 'nobody needs the GM voice');
  run(deps.db, "INSERT INTO squire_watch (world_id, account_id, on_, updated_at) VALUES ('w1', ?, 1, '2026-01-01')", pl);
  assert.match(await text(), /A player’s Squire cannot tell when you speak/);
  run(deps.db, 'UPDATE audio_mics SET room = 0');
  assert.doesNotMatch(await text(), /cannot tell when you speak/);
});
