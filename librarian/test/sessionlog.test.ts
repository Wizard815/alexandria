// Session log: drafts from players' lines only, a model summary and date
// proposal, versions, accepting the date, the leak check on publish, and
// what players see.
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
let modelOn = false;
let hang = false; // the model takes the request and never answers
const SL = () => `/api/worlds/${W}/sessionlog`;

const GM_LINE = 'the baron is actually a vampire who feeds on the orphans of the lower docks';
const ASIDE_LINE = 'privately the harbour master keeps a ledger of every smuggled crate beneath the north pier';
const PAGE_SECRET = 'The council vault hides a cursed crown that whispers to anyone who wears it at midnight.';

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, text };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const fakeFetch: typeof fetch = async (input: any, init?: any) => {
  const url = String(input);
  if (!url.startsWith('http://fake/')) return fetch(input, init);
  if (hang) return new Promise((_, no) => init.signal?.addEventListener('abort', () => no(new DOMException('Aborted', 'AbortError')), { once: true }));
  if (!modelOn) throw new Error('model down');
  const body = JSON.parse(init.body);
  const sys = String(body.messages[0].content);
  let content: string;
  if (sys.includes('keep notes for the next sessions')) content = JSON.stringify({ notes: [{ n: 1, verdict: 'settled', reason: 'The recap says Vex was paid.' }, { n: 2, verdict: 'ok', reason: '' }] });
  else if (body.response_format) content = JSON.stringify({ minutes: 4320, reason: 'Travelled to Saltmarsh', travel: { from: 'Greywater', to: 'Saltmarsh', days: 3, route: 'the coast road' }, rests: [{ kind: 'long', minutesIn: 1440 }] });
  else if (sys.includes('Return the full revised')) content = '## Recap\nA shorter recap.\n\n## Key moments\n- Arrived.\n';
  else content = '## Recap\nThe party reached Saltmarsh and met the council.\n\n## Key moments\n- A fight at the docks.\n\n## Loot & coin\n- Some coin.\n\n## People met\n- Captain Aldous\n\n## Open threads\n- Who owns the lighthouse?\n';
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-slog-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fakeFetch, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_MODEL_CHAT_URL: 'http://fake/v1', ALX_MODEL_CHAT_MODEL: 'fake' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' });
  ID.gm = gm.account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Logland', gmAccountId: ID.gm })).id;
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { aiPlayers: true }); // players may use an AI key on /mcp
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' });
  T.jess = j.token; ID.jess = j.account.id;

  await ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: 'gm/Crown', visibility: 'gm', markdown: `# Crown\n${PAGE_SECRET}\n` });
  await ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: 'places/Saltmarsh', visibility: 'party', markdown: `# Saltmarsh\nA fishing town.\n\n> [!secret] GM\n> The mayor poisons the wells with nightshade every single winter solstice.\n` });

  // A recorded session: a players' line, a GM-only line and an aside line.
  run(deps.db, "INSERT INTO audio_sessions (id, world_id, name, started_at, stopped_at) VALUES ('as1', ?, 'Table', '2026-01-01T18:00:00.000Z', '2026-01-01T21:00:00.000Z')", W);
  run(deps.db, "INSERT INTO audio_mics (id, world_id, account_id, device_id, label, mode, players_transcript, aside, room, created_at) VALUES ('mic_a', ?, ?, 'd1', 'Aside mic', 'always', 0, 1, 0, '2026-01-01T00:00:00.000Z')", W, ID.gm);
  const line = (n: number, text: string, audience: string, sources = '[]') => run(deps.db, 'INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_label, text, audience, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', `l${n}`, 'as1', W, n * 10000, n * 10000 + 5000, 'Someone', text, audience, '2026-01-01T18:00:00.000Z');
  line(1, 'We rode into Saltmarsh and met Captain Aldous at the busy harbour gate', 'players');
  line(2, GM_LINE, 'gm');
  line(3, ASIDE_LINE, 'gm');
  run(deps.db, "UPDATE audio_lines SET sources = '[\"mic_a\"]' WHERE id = 'l3'");
  run(deps.db, 'INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'lg1', W, 'party', 2500, 'Bandit purse', ID.gm, '2026-01-01T19:00:00.000Z', 'approved');
});
after(async () => { server?.close(); server?.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('SessionLog: a draft without a model uses only the players\' lines', async () => {
  modelOn = false;
  const d = await ok('POST', `${SL()}/drafts`, T.gm, { audioSessionId: 'as1' });
  assert.equal(d.usedModel, false);
  assert.equal(d.proposal, null);
  assert.equal(d.version, 1);
  for (const h of ['## Recap', '## Key moments', '## Loot & coin', '## People met', '## Open threads']) assert.ok(d.markdown.includes(h), h);
  assert.ok(d.markdown.includes('Captain Aldous'));
  assert.ok(d.markdown.includes('Bandit purse'));
  assert.ok(!d.markdown.includes('vampire'), 'GM line in summary');
  assert.ok(!d.markdown.includes('smuggled crate'), 'aside line in summary');
  assert.ok(d.gmNotes.includes('vampire'), 'GM notes keep the GM lines');
  assert.ok(d.gmNotes.includes('(aside)'));
});

let draftId = '';
test('SessionLog: with a model, a summary and a date proposal; revising makes a version', async () => {
  modelOn = true;
  const d = await ok('POST', `${SL()}/drafts`, T.gm, { audioSessionId: 'as1', title: 'The road to Saltmarsh' });
  draftId = d.id;
  assert.equal(d.usedModel, true);
  assert.ok(d.markdown.includes('met the council'));
  assert.equal(d.proposal.minutes, 4320);
  assert.equal(d.proposal.travel.to, 'Saltmarsh');
  assert.equal(d.dateStatus, 'pending');
  const rev = await ok('POST', `${SL()}/drafts/${draftId}/revise`, T.gm, { instruction: 'Make it shorter' });
  assert.equal(rev.version, 2);
  assert.ok(rev.markdown.includes('A shorter recap'));
  const put = await ok('PUT', `${SL()}/drafts/${draftId}`, T.gm, { markdown: '## Recap\nHand edit.\n' });
  assert.equal(put.version, 3);
  assert.equal(put.versions.length, 3);
  const back = await ok('POST', `${SL()}/drafts/${draftId}/restore`, T.gm, { version: 1 });
  assert.equal(back.version, 4);
  assert.ok(back.markdown.includes('met the council'));
  modelOn = false;
  const r = await call('POST', `${SL()}/drafts/${draftId}/revise`, T.gm, { instruction: 'x' });
  assert.equal(r.status, 503);
});

test('SessionLog: nothing moves until the GM accepts; accepting moves the clock and adds a travel event', async () => {
  const before = await ok('GET', `/api/worlds/${W}/clock`, T.gm);
  const d = await ok('GET', `${SL()}/drafts/${draftId}`, T.gm);
  assert.equal((await ok('GET', `/api/worlds/${W}/clock`, T.gm)).minutes, before.minutes);
  const out = await ok('POST', `${SL()}/drafts/${draftId}/date`, T.gm, { accept: true, minutes: 2880 });
  assert.equal(out.dateStatus, 'accepted');
  assert.equal(out.dateApplied.minutes, 2880);
  const after = await ok('GET', `/api/worlds/${W}/clock`, T.gm);
  assert.equal(after.minutes, before.minutes + 2880);
  const log = await ok('GET', `/api/worlds/${W}/clock/log`, T.gm);
  assert.ok(log.some((e: any) => /Saltmarsh/.test(e.reason)), JSON.stringify(log[0]));
  const events = await ok('GET', `/api/worlds/${W}/clock/events?from=${before.minutes - 10}&to=${after.minutes + 10}`, T.gm);
  const list = Array.isArray(events) ? events : events.events;
  const travel = list.find((e: any) => e.kind === 'travel');
  assert.ok(travel && travel.visibility === 'party');
  assert.equal((await call('POST', `${SL()}/drafts/${draftId}/date`, T.gm, { accept: true })).status, 409);
  assert.ok(d.id);
});

test('SessionLog: publish blocks GM-only overlaps; asides never publish, even with force', async () => {
  await ok('PUT', `${SL()}/drafts/${draftId}`, T.gm, { markdown: `## Recap\nWe learned that ${PAGE_SECRET.toLowerCase()}\n` });
  const blocked = await call('POST', `${SL()}/drafts/${draftId}/publish`, T.gm, {});
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.forceAllowed, true);
  assert.ok(blocked.body.overlaps[0].text.toLowerCase().includes('cursed crown'));
  assert.ok(blocked.body.overlaps[0].source.includes('gm/Crown'));

  await ok('PUT', `${SL()}/drafts/${draftId}`, T.gm, { markdown: '## Recap\nThe mayor poisons the wells with nightshade every single winter solstice.\n' });
  assert.equal((await call('POST', `${SL()}/drafts/${draftId}/publish`, T.gm, {})).status, 409, 'secret block');

  await ok('PUT', `${SL()}/drafts/${draftId}`, T.gm, { markdown: `## Recap\nThe baron: ${GM_LINE}.\n` });
  assert.equal((await call('POST', `${SL()}/drafts/${draftId}/publish`, T.gm, {})).status, 409, 'GM line');

  await ok('PUT', `${SL()}/drafts/${draftId}`, T.gm, { markdown: `## Recap\nWe heard ${ASIDE_LINE}.\n` });
  const a = await call('POST', `${SL()}/drafts/${draftId}/publish`, T.gm, { force: true });
  assert.equal(a.status, 409);
  assert.equal(a.body.forceAllowed, false);
  assert.ok(a.body.overlaps[0].aside);
  assert.equal((await ok('GET', SL(), T.gm)).length, 0);
});

test('SessionLog: players never see drafts or GM notes; a published entry reaches them with a live event', async () => {
  for (const p of [`${SL()}/drafts`, `${SL()}/drafts/${draftId}`, `${SL()}/drafts/${draftId}/leakcheck`]) assert.equal((await call('GET', p, T.jess)).status, 403, p);
  assert.equal((await call('POST', `${SL()}/drafts`, T.jess, { audioSessionId: 'as1' })).status, 403);
  assert.deepEqual(await ok('GET', SL(), T.jess), []);

  // A live stream for the player.
  const ctl = new AbortController();
  let streamed = '';
  const res = await fetch(`${base}/api/worlds/${W}/events`, { headers: { Authorization: `Bearer ${T.jess}` }, signal: ctl.signal });
  const reader = res.body!.getReader();
  const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; streamed += new TextDecoder().decode(value); } } catch { /* aborted */ } })();
  await new Promise((r) => setTimeout(r, 100));

  await ok('PUT', `${SL()}/drafts/${draftId}`, T.gm, { markdown: '## Recap\nThe party reached Saltmarsh and met Captain Aldous.\n' });
  const pub = await ok('POST', `${SL()}/drafts/${draftId}/publish`, T.gm, {});
  assert.equal(pub.number, 1);
  assert.ok(pub.worldFrom && pub.worldTo);
  await new Promise((r) => setTimeout(r, 150));
  ctl.abort();
  await pump.catch(() => {});
  assert.ok(streamed.includes('event: sessionlog'), streamed);

  const list = await ok('GET', SL(), T.jess);
  assert.equal(list.length, 1);
  assert.ok(list[0].summary.includes('Captain Aldous'));
  const text = JSON.stringify(list) + JSON.stringify(await ok('GET', `${SL()}/${pub.id}`, T.jess));
  for (const bad of ['vampire', 'smuggled', 'cursed crown', 'draftId', 'gmNotes']) assert.ok(!text.includes(bad), `leaked ${bad}`);

  // The calendar shows the session.
  const events = await ok('GET', `/api/worlds/${W}/clock/events?from=0&to=99999999`, T.jess);
  assert.ok((Array.isArray(events) ? events : events.events).some((e: any) => e.kind === 'session'));

  // Unpublish hides it from players, and the GM can republish it under the same number.
  await ok('POST', `${SL()}/${pub.id}/unpublish`, T.gm);
  assert.deepEqual(await ok('GET', SL(), T.jess), []);
  assert.equal((await call('GET', `${SL()}/${pub.id}`, T.jess)).status, 404);
  const again = await ok('POST', `${SL()}/drafts/${draftId}/publish`, T.gm, {});
  assert.equal(again.number, 1);
  assert.equal((await ok('GET', SL(), T.jess)).length, 1);
});

test('SessionLog: MCP tools: players read the log, only the GM write key drafts', async () => {
  const dk = await ok('POST', '/api/keys', T.gm, { scope: 'scribe', worldId: W, label: 'gm ai', access: 'write' });
  const pk = await ok('POST', '/api/keys', T.jess, { scope: 'scribe', worldId: W, label: 'ai', access: 'read' });
  const rpc = async (key: string, method: string, params?: unknown) => JSON.stringify((await call('POST', '/mcp', key, { jsonrpc: '2.0', id: 1, method, params })).body);
  assert.ok((await rpc(dk.key, 'tools/list')).includes('draft_session_summary'));
  const pl = await rpc(pk.key, 'tools/list');
  assert.ok(pl.includes('list_session_log') && !pl.includes('draft_session_summary'));
  const got = await rpc(pk.key, 'tools/call', { name: 'list_session_log', arguments: {} });
  assert.ok(got.includes('Captain Aldous') && !got.includes('vampire'));
  assert.ok((await rpc(pk.key, 'tools/call', { name: 'draft_session_summary', arguments: {} })).includes('error'));
});

test('SessionLog: the assistant may only accept a date change a draft actually proposes', async () => {
  deps.db.prepare("UPDATE sessionlog_drafts SET date_status = 'none', proposal = NULL WHERE id = ?").run(draftId);
  const r = await call('POST', `${SL()}/drafts/${draftId}/date`, T.gm, { accept: true, requireProposal: true });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.match(String(r.body?.error), /nothing to accept/);
  const given = await ok('POST', `${SL()}/drafts/${draftId}/date`, T.gm, { accept: true, minutes: 1440, requireProposal: true });
  assert.equal(given.dateStatus, 'accepted', 'a time the GM gave is set');
  const tool = (await import('../src/features/sessionlog/index.ts')).default.mcpTools!.find((t) => t.name === 'decide_session_date')!;
  assert.equal((tool.call({ draftId: 'x', accept: true }) as any).body.requireProposal, true, 'the tool always asks for a real proposal');
});

test('SessionLog: the day-by-day log is built from the records, edited by the GM, and on the calendar only once published', async () => {
  modelOn = false;
  const C = `/api/worlds/${W}/clock`;
  await new Promise((r) => setTimeout(r, 5));
  const t0 = new Date().toISOString();
  const start = (await ok('GET', C, T.gm)).minutes;
  await ok('POST', `${C}/advance`, T.gm, { minutes: 600, reason: 'Travelled to the Sunken Abbey' });
  await ok('POST', `${C}/advance`, T.gm, { minutes: 120, reason: 'Searched the crypt' });
  await ok('POST', `${C}/advance`, T.gm, { preset: 'short-rest' });
  const d = await ok('POST', `${SL()}/drafts`, T.gm, { from: t0, to: new Date(Date.now() + 1000).toISOString(), title: 'The abbey' });
  assert.deepEqual(d.timeline.map((x: any) => [x.kind, x.text, x.minutes]), [
    ['went', 'Travelled to the Sunken Abbey', start], ['did', 'Searched the crypt', start + 600], ['rest', 'Short rest', start + 720],
  ]);
  // Not on the calendar until the GM publishes the session log.
  const days = () => ok('GET', `${C}/days?from=${start}&days=3`, T.jess);
  assert.deepEqual((await days()).log, []);
  // The GM edits it: one line for Jess.
  const items = [...d.timeline, { minutes: start + 650, kind: 'met', text: 'Jessamine bargained with the abbey ghost', who: ID.jess }];
  assert.equal((await call('PUT', `${SL()}/drafts/${d.id}/timeline`, T.gm, { items: [{ minutes: 1, text: 'x', who: 'acc_nobody' }] })).status, 400);
  assert.equal((await call('PUT', `${SL()}/drafts/${d.id}/timeline`, T.gm, { items: [{ minutes: 1, text: 'x', kind: 'flew' }] })).status, 400);
  assert.equal((await call('PUT', `${SL()}/drafts/${d.id}/timeline`, T.jess, { items })).status, 403);
  const edited = await ok('PUT', `${SL()}/drafts/${d.id}/timeline`, T.gm, { items });
  assert.equal(edited.timeline.length, 4);
  assert.equal(edited.timeline[2].who, ID.jess, 'kept in time order');
  const pub = await ok('POST', `${SL()}/drafts/${d.id}/publish`, T.gm, { force: true });
  assert.equal(pub.timeline.length, 4);
  const log = (await days()).log;
  assert.deepEqual(log.map((l: any) => l.text), ['Travelled to the Sunken Abbey', 'Searched the crypt', 'Jessamine bargained with the abbey ghost', 'Short rest']);
  assert.equal(log[2].whoName, 'Jessamine');
  assert.equal(log[0].session, pub.number);
  const found = await ok('GET', `${C}/search?q=abbey ghost`, T.jess);
  assert.deepEqual(found.log.map((l: any) => l.text), ['Jessamine bargained with the abbey ghost']);
  // After publishing, an edit to the draft's day by day goes live on the calendar.
  const live = [...pub.timeline]; live[2] = { ...live[2], text: 'Jessamine bargained with the abbey ghost for a key' };
  await ok('PUT', `${SL()}/drafts/${d.id}/timeline`, T.gm, { items: live });
  assert.equal((await days()).log[2].text, 'Jessamine bargained with the abbey ghost for a key');
  // Pulled back: gone from the calendar again.
  await ok('POST', `${SL()}/${pub.id}/unpublish`, T.gm);
  assert.deepEqual((await days()).log, []);
});

/** Something was said at the table, so the session has something to recap. */
const say = (body = 'We open the door') => ok('POST', `/api/worlds/${W}/sessionchat/chat/table`, T.gm, { body });

test('SessionLog: ending a session waits for the GM to approve the recap (the model drafts it); approval closes it once', async () => {
  const { startClosing } = await import('../src/features/sessionlog/closing.ts');
  const stop = startClosing(deps);
  const closed: any[] = [];
  const untap = deps.hub.tap((w: string, type: string, data: unknown) => { if (w === W && type === 'session-closed') closed.push(data); });
  try {
    const CS = `/api/worlds/${W}/sessionchat/sessions`;
    const state = () => ok('GET', `${SL()}/closing`, T.gm);
    const drafted = async () => { for (let i = 0; i < 100; i++) { const s = await state(); if (!s.drafting) return s; await new Promise((r) => setTimeout(r, 20)); } throw new Error('still drafting'); };
    assert.equal((await state()).ending, false);
    assert.equal((await call('GET', `${SL()}/closing`, T.jess)).status, 403);
    // The table chat and a recording; the chat ends first: still live, nothing closes.
    await ok('POST', `${CS}/start`, T.gm, { title: 'Night one' });
    await say();
    run(deps.db, "INSERT INTO audio_sessions (id, world_id, name, started_at) VALUES ('as_close', ?, 'Night one', ?)", W, new Date().toISOString());
    run(deps.db, "INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, text, audience, updated_at) VALUES ('l_close', 'as_close', ?, 0, 900, ?, 'We bar the door behind us', 'players', ?)", W, ID.jess, new Date().toISOString());
    await ok('POST', `${CS}/end`, T.gm);
    assert.equal((await state()).live, true);
    assert.equal(closed.length, 0);
    // The recording stops: the session is ending, not closed.
    run(deps.db, "UPDATE audio_sessions SET stopped_at = ? WHERE id = 'as_close'", new Date().toISOString());
    deps.hub.emit(W, 'recording', { on: false, sessionId: null }, () => true);
    const s = await state();
    assert.equal(s.ending, true); assert.equal(s.live, false); assert.equal(s.waitsForRecap, true);
    assert.equal(closed.length, 0, 'no after-session work until the recap is approved');
    // The model drafts the recap right away, for the GM to edit and approve.
    const auto = await drafted();
    assert.ok(auto.draftId, 'a recap was drafted when the session ended');
    const ad = await ok('GET', `${SL()}/drafts/${auto.draftId}`, T.gm);
    assert.equal(ad.title, 'Night one'); assert.equal(ad.approvedAt, null); assert.equal(ad.versions[0].note, 'drafted when the session ended');
    assert.equal(closed.length, 0, 'drafting is not approving');
    // Players cannot close it; the GM approves a recap and the session closes, once.
    const d = await ok('POST', `${SL()}/drafts`, T.gm, { audioSessionId: 'as1', title: 'Night one' });
    assert.equal(d.approvedAt, null);
    assert.equal((await call('POST', `${SL()}/drafts/${d.id}/approve`, T.jess)).status, 403);
    assert.equal((await call('POST', `${SL()}/closing/close`, T.jess)).status, 403);
    // An older night's recap finishes only itself; this night keeps waiting for its own.
    assert.equal((await ok('POST', `${SL()}/drafts/${d.id}/approve`, T.gm)).sessionClosed, false);
    assert.equal((await state()).draftId, auto.draftId);
    const a = await ok('POST', `${SL()}/drafts/${auto.draftId}/approve`, T.gm);
    assert.equal(a.sessionClosed, true);
    assert.ok(a.approvedAt);
    assert.equal(closed.length, 1);
    assert.equal(closed[0].how, 'recap'); assert.equal(closed[0].draftId, auto.draftId); assert.equal(closed[0].audioSessionId, 'as_close'); assert.ok(closed[0].chatSessionId);
    assert.equal((await state()).ending, false);
    assert.equal((await ok('POST', `${SL()}/drafts/${auto.draftId}/approve`, T.gm)).sessionClosed, false, 'nothing ending: approving again closes nothing');
    assert.equal(closed.length, 1);
    // Publishing approves too.
    await ok('POST', `${CS}/start`, T.gm, { title: 'Night two' });
    await say();
    await ok('POST', `${CS}/end`, T.gm);
    const two = await drafted();
    assert.equal(two.ending, true);
    const pub = await ok('POST', `${SL()}/drafts/${two.draftId}/publish`, T.gm, { force: true });
    assert.equal(pub.sessionClosed, true);
    assert.equal(closed.length, 2);
    // "Approve the recap as is": the model's draft, unchanged, approved by the GM.
    await ok('POST', `${CS}/start`, T.gm, { title: 'Night three' });
    await say();
    await ok('POST', `${CS}/end`, T.gm);
    const asIs = await ok('POST', `${SL()}/closing/close`, T.gm);
    assert.equal(closed[2].how, 'as-is');
    assert.equal(closed[2].draftId, asIs.draftId);
    const three = await ok('GET', `${SL()}/drafts/${asIs.draftId}`, T.gm);
    assert.equal(three.title, 'Night three'); assert.ok(three.approvedAt); assert.equal(three.version, 1);
    assert.equal((await call('POST', `${SL()}/closing/close`, T.gm)).status, 409, 'nothing is ending');
    // recapClosesSession off: closes as soon as it ends (the old behaviour).
    await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { recapClosesSession: false });
    await ok('POST', `${CS}/start`, T.gm, { title: 'Night four' });
    await say();
    await ok('POST', `${CS}/end`, T.gm);
    assert.equal(closed.length, 4);
    assert.equal(closed[3].how, 'auto');
    assert.equal((await state()).ending, false);
    await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { recapClosesSession: true });
  } finally { untap(); stop(); }
});

test('SessionLog: the recap drafted when a session ends is about that night, all of it, and never last week\'s', async () => {
  const { startClosing } = await import('../src/features/sessionlog/closing.ts');
  const stop = startClosing(deps);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const rec = (sid: string, from: number, to: number, said: string) => {
    run(deps.db, 'INSERT INTO audio_sessions (id, world_id, name, started_at, stopped_at) VALUES (?, ?, ?, ?, ?)', sid, W, sid, ago(from), ago(to));
    run(deps.db, "INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, text, audience, updated_at) VALUES (?, ?, ?, 0, 900, ?, ?, 'players', ?)", `l_${sid}`, sid, W, ID.jess, said, ago(to));
  };
  const ended = async (sid: string) => {
    deps.hub.emit(W, 'recording', { on: false, sessionId: sid }, () => true);
    for (let i = 0; i < 200; i++) { const s = await ok('GET', `${SL()}/closing`, T.gm); if (!s.drafting) return s; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error('still drafting');
  };
  const text = async (did: string) => (await ok('GET', `${SL()}/drafts/${did}`, T.gm)).markdown as string;
  const was = modelOn;
  modelOn = false; // the draft then quotes the lines it was made from
  try {
    run(deps.db, 'DELETE FROM session_closing WHERE world_id = ?', W);
    rec('as_week1', 60 * 24 * 7 + 200, 60 * 24 * 7, 'We burned the old windmill down to the ground last week');
    const one_ = await ended('as_week1');
    assert.equal(one_.modelFailed, true, 'the card says the model did not write it');
    assert.match(await text(one_.draftId), /old windmill/);
    // Approved: tonight is another session, with a recap of its own, and last week's stays on the list.
    await ok('POST', `${SL()}/closing/close`, T.gm);
    rec('as_half1', 300, 200, 'Tonight we crossed the frozen river on a borrowed sledge');
    const half = await ended('as_half1');
    assert.notEqual(half.draftId, one_.draftId);
    assert.match(await text(half.draftId), /frozen river/);
    assert.doesNotMatch(await text(half.draftId), /old windmill/, 'only the night that ended');
    assert.match(await text(one_.draftId), /old windmill/, "last week's draft is kept");
    // A break (the recording stopped and started again): the recap covers both halves, once.
    rec('as_half2', 180, 1, 'After the break we freed the giant from the salt mine');
    const both = await ended('as_half2');
    const md = await text(both.draftId);
    assert.match(md, /frozen river/); assert.match(md, /salt mine/);
    const drafts = await ok('GET', `${SL()}/drafts`, T.gm);
    assert.ok(drafts.some((x: any) => x.id === half.draftId), 'the first half is kept next to it, for the GM to pick');
    // An edited recap is the GM's: a third part gets a new draft and the edit stays.
    await ok('PUT', `${SL()}/drafts/${both.draftId}`, T.gm, { markdown: 'My own words.' });
    rec('as_half3', 0.5, 0, 'One last thing we hid the sledge in the barn');
    const third = await ended('as_half3');
    assert.notEqual(third.draftId, both.draftId);
    assert.equal((await text(both.draftId)).trim(), 'My own words.');
    assert.match(await text(third.draftId), /sledge in the barn/);
    await ok('POST', `${SL()}/closing/close`, T.gm);
    // A recording nobody stopped, closed by itself after a while, ends the session too.
    rec('as_idle', 90, 40, 'We camped under the crooked pine and told stories');
    deps.hub.emit(W, 'audio-closed', { sessionId: 'as_idle', at: ago(40), reason: 'idle' }, () => true);
    for (let i = 0; i < 100 && (await ok('GET', `${SL()}/closing`, T.gm)).drafting; i++) await new Promise((r) => setTimeout(r, 20));
    const idle = await ok('GET', `${SL()}/closing`, T.gm);
    assert.equal(idle.ending, true);
    assert.match(await text(idle.draftId), /crooked pine/);
    await ok('POST', `${SL()}/closing/close`, T.gm);
  } finally { modelOn = was; stop(); }
});

test('SessionLog: the wrap-up shows the ended session; notes for next session go into the session cache', async () => {
  const CS = `/api/worlds/${W}/sessionchat/sessions`;
  await ok('POST', `${CS}/start`, T.gm, { title: 'Night five' });
  await say();
  await ok('POST', `${CS}/end`, T.gm);
  const wu = await ok('GET', `${SL()}/wrapup`, T.gm);
  assert.equal(wu.chat.title, 'Night five');
  assert.ok(Array.isArray(wu.players) && wu.players.some((p: any) => p.id === ID.jess));
  assert.equal((await call('GET', `${SL()}/wrapup`, T.jess)).status, 403);
  assert.equal((await call('POST', `${SL()}/wrapup/notes`, T.jess, { text: 'x' })).status, 403);
  assert.equal((await call('POST', `${SL()}/wrapup/notes`, T.gm, { text: '  ' })).status, 400);
  assert.equal((await call('POST', `${SL()}/wrapup/notes`, T.gm, { text: 'x', for: 'acc_nobody' })).status, 400);
  // One quick line for Minerva (title made from it), one for every player, a world note for Jess.
  await ok('POST', `${SL()}/wrapup/notes`, T.gm, { text: 'The party owes Vex fifty gold. He wants it by the new moon.' });
  await ok('POST', `${SL()}/wrapup/notes`, T.gm, { text: 'You still carry the sealed letter from the abbey.', title: 'The sealed letter', for: 'players' });
  const r = await ok('POST', `${SL()}/wrapup/notes`, T.gm, { text: 'Jessamine is sworn to the abbey ghost.', title: 'Oath', for: ID.jess, keep: true });
  assert.deepEqual(r.notes.map((n: any) => [n.title, n.for === ID.jess ? 'jess' : n.for, n.keep]).sort(), [['Oath', 'jess', true], ['The party owes Vex fifty gold', 'gm', false], ['The sealed letter', 'players', false]]);
  // In the shelves the assistants read: Minerva's and Jess's Squire.
  const gmShelf = await ok('GET', `/api/worlds/${W}/cache`, T.gm);
  assert.ok(gmShelf.notes.some((n: any) => n.title === 'The party owes Vex fifty gold'));
  const jessShelf = (await ok('GET', `/api/worlds/${W}/cache`, T.jess)).notes.map((n: any) => n.title);
  assert.ok(jessShelf.includes('The sealed letter') && jessShelf.includes('Oath'));
  assert.ok(!jessShelf.includes('The party owes Vex fifty gold'), "the GM's own note stays on Minerva's shelf");
  // Writing it again updates it; deleting takes it off every shelf it went to.
  const again = await ok('POST', `${SL()}/wrapup/notes`, T.gm, { text: 'Bring the sealed letter to the bishop.', title: 'The sealed letter', for: 'players' });
  assert.equal(again.notes.find((n: any) => n.title === 'The sealed letter').text, 'Bring the sealed letter to the bishop.');
  const left = await ok('DELETE', `${SL()}/wrapup/notes?key=${encodeURIComponent('players|The sealed letter')}`, T.gm);
  assert.equal(left.notes.length, 2);
  assert.ok(!(await ok('GET', `/api/worlds/${W}/cache`, T.jess)).notes.some((n: any) => n.title === 'The sealed letter'));
  // Each note says when the assistant last used it.
  const vex = left.notes.find((n: any) => n.title === 'The party owes Vex fifty gold');
  assert.equal(vex.uses, 0); assert.equal(vex.usedAt, null);
  // Check notes: the model reads the newest recap and marks what it settled; nothing is removed.
  modelOn = true;
  const chk = await ok('POST', `${SL()}/wrapup/notes/check`, T.gm);
  assert.equal(chk.checked, 2); assert.equal(chk.flagged, 1);
  const flagged = chk.notes.find((n: any) => n.check?.verdict === 'settled');
  assert.ok(flagged && flagged.check.reason.includes('Vex was paid'));
  assert.equal((await ok('GET', `${SL()}/wrapup`, T.gm)).notes.length, 2, 'checking removes nothing');
  // Editing a note clears its mark, can move it to other people, and keeps one note per title.
  const ed = await ok('PUT', `${SL()}/wrapup/notes?key=${encodeURIComponent(flagged.key)}`, T.gm, { text: 'Vex was paid; he still distrusts Tomas.', keep: true });
  const now = ed.notes.find((n: any) => n.text.startsWith('Vex was paid'));
  assert.ok(now.keep); assert.equal(now.check, null);
  assert.equal(ed.notes.length, 2);
  assert.equal((await call('PUT', `${SL()}/wrapup/notes?key=${encodeURIComponent(now.key)}`, T.gm, { for: 'acc_nobody' })).status, 400);
  assert.equal((await ok('GET', `${SL()}/wrapup`, T.gm)).notes.length, 2, 'a bad edit removes nothing');
  assert.equal((await call('PUT', `${SL()}/wrapup/notes?key=nobody|x`, T.gm, { text: 'x' })).status, 404);
  await ok('POST', `${SL()}/closing/close`, T.gm).catch(() => {});
});

test('SessionLog: the GM model glance shows models and work, never to players', async () => {
  const g = await ok('GET', `/api/worlds/${W}/models/glance`, T.gm);
  for (const k of ['phase', 'live', 'jobs', 'loaded', 'busy', 'work']) assert.ok(k in g, k);
  assert.ok(!JSON.stringify(g).includes('http://fake'), 'no server addresses');
  assert.equal((await call('GET', `/api/worlds/${W}/models/glance`, T.jess)).status, 403);
});

test('SessionLog: Load now / Unload now from the Models popup follow the GM access level', async () => {
  assert.equal((await call('POST', `/api/worlds/${W}/models/switch/unload-now`, T.jess)).status, 403);
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'off' });
  assert.equal((await ok('GET', `/api/worlds/${W}/models/glance`, T.gm)).canLoad, false);
  assert.equal((await call('POST', `/api/worlds/${W}/models/switch/load-now`, T.gm)).status, 403);
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'switch' });
  assert.equal((await ok('GET', `/api/worlds/${W}/models/glance`, T.gm)).canLoad, true);
  const u = await ok('POST', `/api/worlds/${W}/models/switch/unload-now`, T.gm);
  assert.ok(Array.isArray(u.results));
  // Not while a session runs.
  const CS = `/api/worlds/${W}/sessionchat/sessions`;
  await ok('POST', `${CS}/start`, T.gm, { title: 'Live' });
  assert.equal((await call('POST', `/api/worlds/${W}/models/switch/unload-now`, T.gm)).status, 409);
  await ok('POST', `${CS}/end`, T.gm);
  const l = await call('POST', `/api/worlds/${W}/models/switch/load-now`, T.gm);
  assert.equal(l.status, 202);
});

test('SessionLog: a session where nothing happened makes no recap, and a recap that waits is never replaced', async () => {
  const { startClosing } = await import('../src/features/sessionlog/closing.ts');
  const stop = startClosing(deps);
  const CS = `/api/worlds/${W}/sessionchat/sessions`;
  const state = () => ok('GET', `${SL()}/closing`, T.gm);
  const settled = async () => { for (let i = 0; i < 200; i++) { const s = await state(); if (!s.drafting && (!s.ending || s.draftId)) return s; await new Promise((r) => setTimeout(r, 20)); } throw new Error('still drafting'); };
  const ids = async () => (await ok('GET', `${SL()}/drafts`, T.gm)).map((x: any) => x.id).sort();
  try {
    run(deps.db, 'DELETE FROM session_closing WHERE world_id = ?', W);
    const none = await ids();
    // Opened by mistake and ended, with nothing waiting: no recap, nothing to approve.
    await ok('POST', `${CS}/start`, T.gm, {});
    await ok('POST', `${CS}/end`, T.gm);
    assert.equal((await settled()).ending, false);
    assert.deepEqual(await ids(), none);

    // A real night, eight days ago; nobody approved its recap yet.
    await ok('POST', `${CS}/start`, T.gm, { title: 'The long road' });
    await say('We set out at dawn');
    await ok('POST', `${CS}/end`, T.gm);
    const first = await settled();
    assert.equal(first.ending, true);
    assert.deepEqual(first.waiting, { title: 'The long road', nextPart: 2 });
    const old = (s: string) => new Date(Date.now() - 8 * 864e5 + (s === 'end' ? 3_600_000 : 0)).toISOString();
    run(deps.db, "UPDATE sessionchat_sessions SET started_at = ?, ended_at = ? WHERE world_id = ? AND title = 'The long road'", old('start'), old('end'), W);
    run(deps.db, 'UPDATE sessionchat_messages SET at = ? WHERE world_id = ?', old('start'), W);
    run(deps.db, 'UPDATE session_closing SET since = ?, from_at = ? WHERE world_id = ?', old('end'), old('start'), W);
    run(deps.db, 'UPDATE sessionlog_drafts SET from_at = ?, to_at = ? WHERE id = ?', old('start'), old('end'), first.draftId);
    const kept = await ids();

    // No other session starts meanwhile: not the chat, not a recording, not someone checking in.
    for (const url of [`${CS}/start`, `/api/worlds/${W}/audio/sessions`]) {
      const no = await call('POST', url, T.gm, {});
      assert.equal(no.status, 409); assert.equal(no.body.code, 'recap-waiting'); assert.match(no.body.error, /The long road.*part 2/);
    }
    await ok('PUT', `/api/worlds/${W}/live/presence`, T.jess, { location: 'At the table' });
    const cur = await ok('GET', `/api/worlds/${W}/sessionchat/current`, T.gm);
    assert.equal(cur.session, null); assert.deepEqual(cur.waiting, { title: 'The long road', nextPart: 2 });
    assert.equal((await ok('GET', `/api/worlds/${W}/sessionchat/current`, T.jess)).waiting, undefined, 'players are not told');
    await ok('DELETE', `/api/worlds/${W}/live/presence`, T.jess);

    // Carrying on and ending at once: nothing happened, so the same recap still waits.
    assert.equal((await ok('POST', `${CS}/start`, T.gm, { continue: true })).title, 'The long road, part 2');
    await ok('POST', `${CS}/end`, T.gm);
    const same = await settled();
    assert.equal(same.draftId, first.draftId); assert.deepEqual(same.waiting, first.waiting);
    assert.deepEqual(await ids(), kept);

    // Part 2, with its recording: one recap for the whole session, and the first part's stays to pick from.
    const p2 = await ok('POST', `${CS}/start`, T.gm, { continue: true });
    assert.equal(p2.title, 'The long road, part 2');
    const rec = await ok('POST', `/api/worlds/${W}/audio/sessions`, T.gm, { continue: true });
    await say('We reach the pass');
    await ok('POST', `/api/worlds/${W}/audio/sessions/${rec.id}/stop`, T.gm);
    await ok('POST', `${CS}/end`, T.gm);
    for (let i = 0; i < 200 && (await state()).draftId === first.draftId; i++) await new Promise((r) => setTimeout(r, 20));
    const second = await settled();
    assert.notEqual(second.draftId, first.draftId);
    assert.deepEqual(second.waiting, { title: 'The long road', nextPart: 3 });
    const d2 = await ok('GET', `${SL()}/drafts/${second.draftId}`, T.gm);
    assert.equal(d2.title, 'The long road (parts 1 to 2)');
    assert.deepEqual(await ids(), [...kept, second.draftId].sort());

    // The GM picks the first part's recap: that finishes the session too, and a new one starts as usual.
    assert.equal((await ok('POST', `${SL()}/drafts/${first.draftId}/approve`, T.gm)).sessionClosed, true);
    assert.equal((await state()).waiting, null);
    assert.equal((await ok('POST', `${CS}/start`, T.gm, {})).title, 'Game night');
    await ok('POST', `${CS}/end`, T.gm);
    assert.equal((await settled()).ending, false);
    assert.deepEqual(await ids(), [...kept, second.draftId].sort());

    // A night that was only a fight (no chat, no recording) still gets its recap.
    await ok('POST', `${CS}/start`, T.gm, { title: 'The ambush' });
    deps.hub.emit(W, 'combat', {}, () => false);
    await ok('POST', `${CS}/end`, T.gm);
    assert.equal((await settled()).ending, true);
    await ok('POST', `${SL()}/closing/close`, T.gm);
  } finally { stop(); }
});

test('SessionLog: a model that never answers holds nothing up: edit, stop, approve, ask again', async () => {
  const draft = (id: string) => ok('GET', `${SL()}/drafts/${id}`, T.gm);
  const quiet = async (id: string) => { for (let i = 0; i < 200; i++) { const x = await draft(id); if (!x.writing) return x; await new Promise((r) => setTimeout(r, 20)); } throw new Error('still writing'); };
  const make = () => ok('POST', `${SL()}/drafts`, T.gm, { audioSessionId: 'as1', background: true });
  const was = modelOn;
  modelOn = true; hang = true;
  try {
    // There at once, from the data, while the model hangs.
    const a = await make();
    assert.equal(a.writing.step, 'summary'); assert.equal(a.usedModel, false); assert.match(a.markdown, /Saltmarsh/);
    assert.equal((await call('POST', `${SL()}/drafts/${a.id}/stop`, T.jess)).status, 403);
    assert.equal((await call('POST', `${SL()}/drafts/${a.id}/revise`, T.gm, { instruction: 'shorter' })).status, 409, 'one thing at a time');
    await ok('PUT', `${SL()}/drafts/${a.id}`, T.gm, { markdown: 'By hand.' });
    assert.equal((await ok('POST', `${SL()}/drafts/${a.id}/stop`, T.gm)).stopped, true);
    const stopped = await quiet(a.id);
    assert.equal(stopped.markdown, 'By hand.'); assert.match(stopped.modelError, /stopped/);
    // Asked again, the model answers: a new version, and the error is gone.
    hang = false;
    await ok('POST', `${SL()}/drafts/${a.id}/write`, T.gm);
    const wrote = await quiet(a.id);
    assert.equal(wrote.modelError, null); assert.equal(wrote.usedModel, true); assert.equal(wrote.version, 3);
    assert.match(wrote.markdown, /met the council/); assert.equal(wrote.dateStatus, 'pending');
    hang = true;
    const b = await make();
    await ok('POST', `${SL()}/drafts/${b.id}/approve`, T.gm);
    assert.ok((await quiet(b.id)).approvedAt, 'approving does not wait for the model');
    // The time limit ends it by itself, and says so.
    deps.env.ALX_RECAP_TIMEOUT_MS = '1000';
    const c = await quiet((await make()).id);
    assert.match(c.modelError, /no answer in 1 seconds/); assert.equal(c.usedModel, false); assert.match(c.markdown, /Saltmarsh/);
    const rev = await call('POST', `${SL()}/drafts/${c.id}/revise`, T.gm, { instruction: 'shorter' });
    assert.equal(rev.status, 504); assert.equal((await draft(c.id)).version, 1);
    // Deleting a draft the model still works on is fine.
    const e = await make();
    await ok('DELETE', `${SL()}/drafts/${e.id}`, T.gm);
    // The model down: the reason is on the draft.
    hang = false; modelOn = false;
    assert.match((await ok('POST', `${SL()}/drafts`, T.gm, { audioSessionId: 'as1' })).modelError, /model/);
  } finally { hang = false; modelOn = was; delete deps.env.ALX_RECAP_TIMEOUT_MS; }
});

test('SessionLog: text saved while the model writes stays current, and the model\'s joins the versions', async () => {
  const { keepModelText } = await import('../src/features/sessionlog/drafts.ts');
  const was = modelOn; modelOn = false;
  const a = await ok('POST', `${SL()}/drafts`, T.gm, { audioSessionId: 'as1' });
  modelOn = was;
  await ok('PUT', `${SL()}/drafts/${a.id}`, T.gm, { markdown: 'Mine.' });
  keepModelText(deps, a.id, 1, 'The model text.', 'drafted by the model', null, true);
  const x = await ok('GET', `${SL()}/drafts/${a.id}`, T.gm);
  assert.equal(x.markdown.trim(), 'Mine.'); assert.equal(x.version, 2);
  assert.match(x.versions[0].note, /your text was kept/);
});
