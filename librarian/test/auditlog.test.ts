// The session audit log (features/auditlog): what the server did in a world, kept for the GM to check after a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './audit-kit.ts';
import { trail } from '../src/core/trail.ts';
import { chat, withAsker } from '../src/core/ai.ts';
import { clean, prune, recorderOf } from '../src/features/auditlog/store.ts';
import { run } from '../src/core/db.ts';
import { levelWords } from '../src/core/levels.ts';
import { pruneReports } from '../src/features/auditlog/reports.ts';

test('TestAuditLog_ChangesAreKeptWithTheirSessionAndSecretsHidden', async () => {
  const k = await boot();
  try {
    const s = await k.ok('POST', k.w('/sessionchat/sessions/start'), k.T.gm, { title: 'Night one' });
    const sid = s.session?.id ?? s.id;
    assert.ok(sid, JSON.stringify(s));
    await k.ok('POST', k.w('/sessionchat/messages'), k.T.jess, { body: 'Hello table', channel: 'table' }).catch(() => null);
    await k.call('POST', k.w('/invites'), k.T.gm, { role: 'player', password: 'hunter22', apiKey: 'sk-live-123' });
    await k.ok('GET', k.w('/auditlog/sessions'), k.T.gm); // a read that went well is not kept
    const list = (await k.ok('GET', k.w(`/auditlog?session=${sid}&kind=request`), k.T.gm)).entries;
    const invite = list.find((e: any) => e.name === 'POST /invites');
    assert.ok(invite, JSON.stringify(list.map((e: any) => e.name)));
    assert.equal(invite.sessionId, sid);
    assert.equal(invite.status, 201);
    assert.equal(invite.role, 'gm');
    assert.equal(invite.detail.body.password, '[hidden]');
    assert.equal(invite.detail.body.apiKey, '[hidden]');
    assert.ok(!JSON.stringify(list).includes('hunter22'));
    assert.ok(!list.some((e: any) => e.name === 'GET /auditlog/sessions'), 'good reads are left out by default');
    const actions = (await k.ok('GET', k.w(`/auditlog?session=${sid}&kind=action`), k.T.gm)).entries;
    assert.ok(actions.some((e: any) => e.name === 'invite.create'));
    const events = (await k.ok('GET', k.w(`/auditlog?session=${sid}&kind=event`), k.T.gm)).entries;
    assert.ok(events.length >= 1, 'live events are kept');
    const sessions = (await k.ok('GET', k.w('/auditlog/sessions'), k.T.gm)).sessions;
    assert.equal(sessions[0].id, sid);
    assert.ok(sessions[0].entries >= 3);
  } finally { k.close(); }
});

test('TestAuditLog_GmOnlyButEveryoneReportsAppErrors', async () => {
  const k = await boot();
  try {
    assert.equal((await k.call('GET', k.w('/auditlog'), k.T.jess)).status, 403);
    assert.equal((await k.call('GET', k.w('/auditlog/report'), k.T.jess)).status, 403);
    assert.equal((await k.call('GET', k.w2('/auditlog'), k.T.gm)).status, 404, 'not a member of the other world');
    assert.equal((await k.call('POST', k.w('/auditlog/client'), k.T.jess, { message: 'TypeError: x is undefined', stack: 'at Sheet.tsx:12', page: '/w/h/sheet' })).status, 202);
    const rep = await k.ok('GET', k.w('/auditlog/report'), k.T.gm);
    assert.equal(rep.verdict, 'problems');
    assert.equal(rep.byKind.client, 1);
    assert.ok(rep.lines.some((l: string) => /someone's app/.test(l)));
    const e = (await k.ok('GET', k.w('/auditlog?kind=client'), k.T.gm)).entries[0];
    assert.equal(e.accountId, k.ID.jess);
    assert.match(e.who, /jess/);
    assert.equal(e.detail.page, '/w/h/sheet');
    // A page stuck in a loop cannot fill the log.
    for (let i = 0; i < 25; i++) await k.call('POST', k.w('/auditlog/client'), k.T.tom, { message: 'loop' });
    const tom = (await k.ok('GET', k.w('/auditlog?kind=client&q=loop&limit=100'), k.T.gm)).entries;
    assert.equal(tom.length, 20);
  } finally { k.close(); }
});

test('TestAuditLog_ReportGroupsErrorsSlowAndFailedRequests', async () => {
  const k = await boot();
  try {
    for (let i = 0; i < 3; i++) trail(k.deps.db, { worldId: k.W, kind: 'error', name: 'POST /sheet/hp', level: 'error', status: 500, detail: { message: 'boom', stack: 'Error: boom\n at hp.ts:3' } });
    trail(k.deps.db, { worldId: k.W, kind: 'request', name: 'GET /map', level: 'info', status: 200, ms: 4200, detail: { write: false } });
    trail(k.deps.db, { worldId: k.W2, kind: 'error', name: 'other world', level: 'error' });
    await k.call('GET', k.w('/library/pages/nope-not-here'), k.T.gm);
    await k.ok('POST', k.w('/auditlog/note'), k.T.gm, { text: 'Map froze for Tom' });
    const rep = await k.ok('GET', k.w('/auditlog/report'), k.T.gm);
    assert.equal(rep.verdict, 'problems');
    assert.equal(rep.errors[0].name, 'POST /sheet/hp');
    assert.equal(rep.errors[0].count, 3);
    assert.equal(rep.errors[0].sample.message, 'boom');
    assert.ok(!rep.errors.some((g: any) => g.name === 'other world'), 'only this world');
    assert.equal(rep.slow[0].name, 'GET /map', 'a slow read is kept and counted as a warning');
    assert.ok(rep.warnings.some((g: any) => /GET \/library/.test(g.name)), JSON.stringify(rep.warnings));
    assert.equal(rep.notes[0].text, 'Map froze for Tom');
    const md = await k.call('GET', k.w('/auditlog/export?format=md'), k.T.gm);
    assert.equal(md.status, 200);
    assert.match(md.headers.get('content-disposition') ?? '', /attachment; filename=".+\.md"/);
    assert.match(md.text, /Verdict: problems/);
    assert.match(md.text, /POST \/sheet\/hp \(error, 500\) × 3/);
    const nd = await k.call('GET', k.w('/auditlog/export'), k.T.gm);
    const lines = nd.text.trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(lines[0].meta.version);
    assert.ok(lines.length > 5);
  } finally { k.close(); }
});

test('TestAuditLog_ModelCallsCarryTheWorldOfWhoAsked', async () => {
  const fakeFetch: any = async () => new Response('{"error":"down"}', { status: 500, headers: { 'content-type': 'application/json' } });
  const k = await boot({ fetch: fakeFetch, env: { ALX_MODEL_CHAT_URL: 'https://api.example.com/v1', ALX_MODEL_CHAT_MODEL: 'fake-chat' } });
  try {
    await withAsker({ worldId: k.W, accountId: k.ID.gm, role: 'gm' }, () => chat(k.deps, 'chat', { messages: [{ role: 'user', content: 'hi' }] }).catch(() => null));
    const rep = await k.ok('GET', k.w('/auditlog/report'), k.T.gm);
    const m = rep.models.find((x: any) => x.job === 'chat');
    assert.ok(m, JSON.stringify(rep.models));
    assert.ok(m.failed >= 1);
    assert.ok(rep.lines.some((l: string) => /Model calls failed: chat/.test(l)));
    const e = (await k.ok('GET', k.w('/auditlog?kind=model'), k.T.gm)).entries[0];
    assert.equal(e.detail.model, 'fake-chat');
    assert.ok(!JSON.stringify(e).includes('"hi"'), 'never the prompt');
  } finally { k.close(); }
});

test('TestAuditLog_SettingsTurnItOffOrLightAndOldEntriesGo', async () => {
  const k = await boot();
  try {
    await k.ok('PATCH', k.w('/settings'), k.T.gm, { auditLogDetail: 'light' });
    recorderOf(k.deps.db).forget(k.W);
    await k.call('POST', k.w('/invites'), k.T.gm, { role: 'guest' });
    const inv = (await k.ok('GET', k.w('/auditlog?q=invites'), k.T.gm)).entries.find((e: any) => e.name === 'POST /invites');
    assert.ok(inv);
    assert.equal(inv.detail.body, undefined, 'light keeps no body');
    await k.ok('PATCH', k.w('/settings'), k.T.gm, { auditLog: false });
    recorderOf(k.deps.db).forget(k.W);
    const before = (await k.ok('GET', k.w('/auditlog?limit=1000'), k.T.gm)).entries.length;
    await k.call('POST', k.w('/invites'), k.T.gm, { role: 'guest' });
    await k.ok('POST', k.w('/auditlog/note'), k.T.gm, { text: 'still kept' });
    const after = (await k.ok('GET', k.w('/auditlog?limit=1000'), k.T.gm)).entries;
    assert.equal(after.length, before + 1, 'off keeps only notes');
    assert.equal(after[0].kind, 'note');
    run(k.deps.db, `UPDATE auditlog_entries SET at = '2000-01-01T00:00:00.000Z' WHERE world_id = ?`, k.W);
    assert.ok(prune(k.deps.db) >= after.length);
    assert.equal((await k.ok('GET', k.w('/auditlog'), k.T.gm)).entries.length, 0);
    assert.equal((await k.call('GET', k.w('/auditlog/report?session=nope'), k.T.gm)).status, 404);
  } finally { k.close(); }
});

test('TestAuditLog_CleanCutsAndHides', () => {
  const big = 'x'.repeat(5000);
  const c: any = clean({ token: 'abc', nested: { Authorization: 'Bearer z', note: big }, image: 'y'.repeat(300), shot: 'data:image/png;base64,' + big, list: Array.from({ length: 30 }, (_, i) => i) });
  assert.equal(c.token, '[hidden]');
  assert.equal(c.nested.Authorization, '[hidden]');
  assert.ok(c.nested.note.length < 700);
  assert.equal(c.image, '[300 chars]');
  assert.match(c.shot, /^\[image\/png \d+ chars\]$/);
  assert.equal(c.list.length, 21);
  // What a change carried: written text is kept as its length, never the words (no second copy of the world's text).
  const p: any = clean({ path: 'gm/Vault.md', markdown: 'The vault opens at midnight', title: 'Vault', note: 'x'.repeat(100) }, 0, true);
  assert.equal(p.markdown, '[27 chars of text]');
  assert.equal(p.title, 'Vault');
  assert.equal(p.path, 'gm/Vault.md');
  assert.equal(p.note, '[100 chars of text]');
});

test('TestAuditLog_ProblemReportCarriesTheirLogAndTheGmMarksItFixed', async () => {
  const k = await boot();
  try {
    const events: any[] = [];
    k.deps.hub.tap((w: string, type: string, data: any) => { if (w === k.W && type === 'audit-report') events.push(data); });
    // What happened to Jess before she pressed the flag: a failed read on the server and an error in her app.
    await k.call('GET', k.w('/library/pages/nope-not-here'), k.T.jess);
    await k.call('POST', k.w('/auditlog/client'), k.T.jess, { message: 'TypeError: pack is undefined' });
    await k.call('GET', k.w('/library/pages/other-missing'), k.T.tom);
    assert.equal((await k.call('POST', k.w('/auditlog/report'), k.T.jess, { summary: '' })).status, 400, 'needs words');
    const sent = await k.ok('POST', k.w('/auditlog/report'), k.T.jess, {
      category: 'bug', summary: 'My pack went blank after I bought a rope', page: '/w/h/inventory',
      client: { recent: [{ at: '2026-12-18T17:00:00Z', kind: 'error', message: 'TypeError: pack is undefined' }, { kind: 'call', path: '/inventory', status: 500, token: 'abc' }], pages: [{ path: '/w/h/shop' }, { path: '/w/h/inventory' }], screen: '412x915' },
    });
    assert.ok(sent.id);
    assert.equal(events.at(-1).open, 1, 'the GM hears of it');
    // Players cannot read reports.
    assert.equal((await k.call('GET', k.w('/auditlog/reports'), k.T.jess)).status, 403);
    const list = await k.ok('GET', k.w('/auditlog/reports?status=open'), k.T.gm);
    assert.equal(list.open, 1);
    const rep = list.reports[0];
    assert.equal(rep.summary, 'My pack went blank after I bought a rope');
    assert.match(rep.who, /jess/);
    assert.equal(rep.page, '/w/h/inventory');
    assert.equal(rep.client.recent[1].token, '[hidden]', 'secrets cut from what the app sent');
    assert.ok(rep.server.some((e: any) => e.name === 'GET /library/pages/nope-not-here'), 'her server log is attached');
    assert.ok(rep.server.some((e: any) => e.kind === 'client'), 'and her app errors the server saw');
    assert.ok(!rep.server.some((e: any) => /other-missing/.test(e.name)), 'only her own log');
    const md = await k.ok('GET', k.w(`/auditlog/reports/${sent.id}?format=md`), k.T.gm);
    assert.match(md.text, /## What they said\n\nMy pack went blank/);
    assert.match(md.text, /Pages before: \/w\/h\/shop → \/w\/h\/inventory/);
    assert.match(md.file, /\.md$/);
    // The session report counts it.
    const health = await k.ok('GET', k.w('/auditlog/report'), k.T.gm);
    assert.equal(health.reports.length, 1);
    assert.ok(health.lines.some((l: string) => /1 problem report from the table \(1 still open\)/.test(l)));
    const fixed = await k.ok('PATCH', k.w(`/auditlog/reports/${sent.id}`), k.T.gm, { status: 'fixed', note: 'Shop did not refresh the pack; fixed in 1.5.5' });
    assert.equal(fixed.status, 'fixed');
    assert.equal((await k.ok('GET', k.w('/auditlog/reports'), k.T.gm)).open, 0);
    // The GM can keep the flag to themselves.
    await k.ok('PATCH', k.w('/settings'), k.T.gm, { auditReportButton: 'gm' });
    assert.equal((await k.call('POST', k.w('/auditlog/report'), k.T.tom, { summary: 'Map froze' })).status, 403);
    assert.equal((await k.call('POST', k.w('/auditlog/report'), k.T.gm, { summary: 'Map froze' })).status, 201);
  } finally { k.close(); }
});

test('TestAuditLog_UploadsAreNeverWalkedByteByByte', () => {
  const big = Buffer.alloc(11 * 1024 * 1024);
  const t0 = performance.now();
  const c: any = clean({ file: big, nested: { bytes: new Uint8Array(1000) } });
  assert.ok(performance.now() - t0 < 50, 'cleaning an 11 MB upload is instant');
  assert.equal(c.file, `[${big.length} bytes]`);
  assert.equal(c.nested.bytes, '[1000 bytes]');
  assert.equal(clean(big), `[${big.length} bytes]`);
});

test('TestAuditLog_AdminSeesReportsFromEveryWorldWithSecretsKeptOut', async () => {
  const k = await boot();
  try {
    const secret = 'the harbour master is secretly the drowned king returned from the deep';
    k.deps.library.classifiedGrams = () => levelWords(secret);
    const a = await k.ok('POST', k.w('/auditlog/report'), k.T.jess, { category: 'slow', summary: 'The map took a minute to load' });
    const b = await k.ok('POST', k.w2('/auditlog/report'), k.T.wendy, { category: 'bug', summary: 'Dice tray is empty' });
    const s = await k.ok('POST', k.w('/auditlog/report'), k.T.gm, { category: 'wrong', summary: `Recap said ${secret} out loud` });
    // Only the server admin, never a GM or a player.
    assert.equal((await k.call('GET', '/api/admin/auditlog/reports', k.T.gm)).status, 403);
    assert.equal((await k.call('GET', '/api/admin/auditlog/reports', k.T.jess)).status, 403);
    const all = await k.ok('GET', '/api/admin/auditlog/reports', k.T.admin);
    assert.equal(all.reports.length, 3);
    assert.equal(all.open, 3);
    assert.deepEqual(all.worlds.map((w: any) => [w.name, w.open]).sort(), [['Elsewhere', 1], ['Harbourtown', 2]]);
    assert.equal(all.reports.find((r: any) => r.id === b.id).world, 'Elsewhere');
    const hid = all.reports.find((r: any) => r.id === s.id);
    assert.equal(hid.hidden, true);
    assert.ok(!JSON.stringify(all).includes('drowned king'), 'classified text stays in its page');
    assert.ok(!(await k.ok('GET', `/api/admin/auditlog/reports/${s.id}?format=md`, k.T.admin)).text.includes('drowned king'));
    // The GM of that world still reads it in full.
    assert.match((await k.ok('GET', k.w(`/auditlog/reports/${s.id}`), k.T.gm)).summary, /drowned king/);
    // Filter by world, then fix one from the admin page.
    assert.equal((await k.ok('GET', `/api/admin/auditlog/reports?world=${k.W2}`, k.T.admin)).reports.length, 1);
    const fixed = await k.ok('PATCH', `/api/admin/auditlog/reports/${a.id}`, k.T.admin, { status: 'fixed', note: 'Tiles cached now' });
    assert.equal(fixed.status, 'fixed');
    assert.equal((await k.ok('GET', k.w('/auditlog/reports'), k.T.gm)).open, 1, 'the world sees the admin\'s fix');
    assert.equal((await k.call('PATCH', `/api/admin/auditlog/reports/${s.id}`, k.T.admin, { status: 'fixed', note: '' })).status, 200, 'a hidden summary can still be closed');
    assert.equal((await k.call('PATCH', '/api/admin/auditlog/reports/rep_nope', k.T.admin, { status: 'fixed' })).status, 404);
  } finally { k.close(); }
});

test('TestAuditLog_ClosedReportsGoAfterTheirDaysOpenOnesStay', async () => {
  const k = await boot();
  try {
    const old = await k.ok('POST', k.w('/auditlog/report'), k.T.jess, { summary: 'Old and fixed' });
    const open = await k.ok('POST', k.w('/auditlog/report'), k.T.jess, { summary: 'Old but still open' });
    const fresh = await k.ok('POST', k.w('/auditlog/report'), k.T.jess, { summary: 'Fixed yesterday' });
    await k.ok('PATCH', k.w(`/auditlog/reports/${old.id}`), k.T.gm, { status: 'fixed' });
    await k.ok('PATCH', k.w(`/auditlog/reports/${fresh.id}`), k.T.gm, { status: 'wontfix' });
    const long = new Date(Date.now() - 200 * 86_400_000).toISOString();
    run(k.deps.db, 'UPDATE auditlog_reports SET at = ?, updated_at = ? WHERE id IN (?, ?)', long, long, old.id, open.id);
    run(k.deps.db, 'UPDATE auditlog_reports SET updated_at = ? WHERE id = ?', new Date(Date.now() - 86_400_000).toISOString(), fresh.id);
    assert.equal(pruneReports(k.deps.db), 1, 'the default keeps closed reports 180 days');
    const ids = (await k.ok('GET', k.w('/auditlog/reports'), k.T.gm)).reports.map((r: any) => r.id).sort();
    assert.deepEqual(ids, [open.id, fresh.id].sort());
    // 0 keeps them all; a short setting drops the one closed yesterday.
    await k.ok('PATCH', k.w('/settings'), k.T.gm, { auditReportDays: 0 });
    run(k.deps.db, 'UPDATE auditlog_reports SET updated_at = ? WHERE id = ?', long, fresh.id);
    assert.equal(pruneReports(k.deps.db), 0);
    await k.ok('PATCH', k.w('/settings'), k.T.gm, { auditReportDays: 30 });
    assert.equal(pruneReports(k.deps.db), 1);
    assert.equal((await k.ok('GET', k.w('/auditlog/reports'), k.T.gm)).reports.length, 1, 'the open one stays');
  } finally { k.close(); }
});

test('TestAuditLog_AnAdminsScribeKeyDoesNotReadTheServersOwnEntries', async () => {
  const k = await boot();
  try {
    // The admin runs this table too, and gave an AI app a key for it.
    run(k.deps.db, "INSERT INTO members (world_id, account_id, role) SELECT ?, id, 'gm' FROM accounts WHERE username = 'wizard'", k.W);
    trail(k.deps.db, { worldId: null, kind: 'server', name: 'server-only entry' });
    const key = (await k.ok('POST', '/api/keys', k.T.admin, { scope: 'scribe', worldId: k.W, label: 'ai', access: 'read' })).key;
    const has = async (t: string) => (await k.ok('GET', k.w('/auditlog?limit=200'), t)).entries.some((e: any) => e.name === 'server-only entry');
    assert.equal(await has(k.T.admin), true, 'signed in, the admin sees them');
    assert.equal(await has(key), false, 'a key for one world does not');
  } finally { k.close(); }
});

test('TestAuditLog_NeverSaysWhoUsedTheSafetyTools: no name, role or answer in the log, its report, its export or a problem report', async () => {
  const k = await boot({ settings: { auditLogReads: 'all' } });
  try {
    const topics = (await k.ok('GET', k.w('/safety'), k.T.jess)).topics;
    await k.ok('PUT', k.w('/safety/mine'), k.T.jess, { answers: { [topics[0].id]: 'line' }, anonymous: true, done: true });
    await k.ok('POST', k.w('/safety/pause'), k.T.jess, { kind: 'skip' });
    await k.ok('POST', k.w('/safety/checkin'), k.T.gm, {});
    await k.ok('POST', k.w('/safety/checkin/answer'), k.T.jess, { mood: 'talk', anonymous: true });
    // Rows an older version wrote, with the name on them.
    run(k.deps.db, `INSERT INTO auditlog_entries (world_id, at, kind, name, account_id, role, detail) VALUES (?, ?, 'request', 'POST /safety/pause', ?, 'player', '{"body":{"kind":"skip"}}')`, k.W, new Date().toISOString(), k.ID.jess);
    const rep = await k.ok('POST', k.w('/auditlog/report'), k.T.jess, { summary: 'The map is slow', client: { recent: [{ kind: 'call', method: 'POST', path: '/safety/pause', status: 0 }, { kind: 'call', method: 'GET', path: '/map/ids', status: 500 }] } });

    const list = (await k.ok('GET', k.w('/auditlog?limit=500'), k.T.gm)).entries;
    const safety = list.filter((e: any) => / \/safety/.test(e.name));
    assert.ok(safety.filter((e: any) => e.name === 'POST /safety/pause').length === 2 && safety.some((e: any) => e.name === 'PUT /safety/mine'), 'the log still shows that it happened');
    for (const e of safety) assert.deepEqual([e.accountId, e.who, e.role, e.detail?.body], [null, null, null, undefined], JSON.stringify(e));
    const exported = (await k.call('GET', k.w('/auditlog/export?format=ndjson'), k.T.gm)).text;
    for (const l of exported.split('\n').filter((x) => / \/safety/.test(x))) assert.ok(!/jess|player|"line"|talk|skip/.test(l) && !l.includes(k.ID.jess), l);
    const full = await k.ok('GET', k.w(`/auditlog/reports/${rep.id}`), k.T.gm);
    assert.ok(!/safety/.test(JSON.stringify(full)), JSON.stringify(full));
    assert.equal(full.client.recent.length, 1);
  } finally { k.close(); }
});

test('TestAuditLog_WhatAPlayerKeepsPrivateIsNotInIt: titles, searches and chats between players are not for the GM', async () => {
  const k = await boot({ settings: { auditLogReads: 'all' } });
  try {
    const J = k.T.jess;
    const chat1 = await k.ok('POST', k.w('/agent/chats'), J, { title: 'zz agent chat' });
    await k.ok('PATCH', k.w(`/agent/chats/${chat1.id ?? chat1.chat.id}`), J, { title: 'zzrenamed', folder: 'zzfolder' });
    await k.ok('PUT', k.w('/profiles/me/blocks'), J, { section: 'story', title: 'zzcursed', body: 'zz body', visibility: 'me' });
    await k.ok('POST', k.w('/messages'), J, { members: [k.ID.tom], title: 'zz plot against the GM' });
    const mark = await k.ok('POST', k.w('/map/world/marks'), J, { kind: 'pin', x: 1, y: 1, label: 'zzstash', visibility: 'me' });
    await k.ok('GET', k.w('/search?q=zzsearch'), J);
    await k.ok('POST', k.w('/helper/notes'), J, { title: 'zznote', text: 'zz note text' });
    await k.ok('PUT', k.w('/helper/squire'), J, { name: 'zzsquire' });
    // The GM's own changes, and a player's change the GM hears of, keep their detail.
    await k.ok('POST', k.w('/people'), k.T.gm, { name: 'Old Marta' });
    await k.ok('POST', k.w('/map/world/marks'), J, { kind: 'pin', x: 2, y: 2, label: 'Our camp', visibility: 'party' });
    // A row an older version kept.
    run(k.deps.db, `INSERT INTO auditlog_entries (world_id, at, kind, name, account_id, role, detail) VALUES (?, ?, 'request', 'PUT /helper/squire', ?, 'player', '{"write":true,"body":{"name":"zzold"}}')`, k.W, new Date().toISOString(), k.ID.jess);
    const text = (await k.call('GET', k.w('/auditlog/export?format=ndjson'), k.T.gm)).text;
    const lines = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    // the whole markers above, not a bare "zz": a random account id can hold that too
    const secret = /zz(?: agent| body| plot| note|renamed|folder|cursed|stash|search|note|squire|old)/;
    assert.ok(!secret.test('acc_lhhC3RVKzzsp'));
    assert.deepEqual(lines.filter((l) => secret.test(JSON.stringify(l))), []);
    const sent = lines.find((l) => l.name === 'POST /map/world/marks');
    assert.deepEqual([sent.accountId, sent.detail.body.kind, sent.detail.body.visibility, sent.detail.body.x], [k.ID.jess, 'pin', 'me', 1], 'still says what kind of change it was');
    assert.ok(lines.some((l) => l.name === 'event map-mark' && l.detail.data === '[not for the GM]') && mark.id);
    assert.ok(/Old Marta/.test(text) && /Our camp/.test(text));
  } finally { k.close(); }
});
