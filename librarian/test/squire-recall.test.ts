// Squire recall (features/playerhelp/recall.ts): moments of every recorded session the party heard, found by words with
// no model; the gist is free, the exact words are a History check. And the Arbiter's look at broker questions
// (features/broker2/arbiter.ts): a public affiliation is sold, a hidden one goes to the GM.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { run } from '../src/core/db.ts';
import { findMoments, ideasOf, momentsText } from '../src/features/playerhelp/recall.ts';
import { arbiterCuts, sigmoid } from '../src/features/broker2/arbiter.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const A = () => `/api/worlds/${W}`;

// The fake Arbiter: a line about the hidden syndicate answers "affiliated" questions best, the public guild line a
// little; anything about the parasite's true form only from the GM side. Raw logits, like llama.cpp sends.
let rerankCalls = 0;
let rankerOn = true;
const logit = (q: string, doc: string) => {
  const ql = q.toLowerCase(), dl = doc.toLowerCase();
  if (/affiliat|part of|work for/.test(ql)) return /syndicate/.test(dl) ? 1.0 : /guild|leader/.test(dl) ? -0.5 : -6;
  if (/human|true form|really/.test(ql)) return /parasite|centipede/.test(dl) ? 4 : -2.5;
  if (/sell|trade|deal/.test(ql)) return /deal|trade|dealer/.test(dl) ? 3 : -4;
  return -5;
};
const fake = (async (url: any, init?: any) => {
  const u = String(url);
  if (u.startsWith('http://rank.invalid/')) {
    if (!rankerOn) throw new TypeError('fetch failed');
    rerankCalls++;
    const b = JSON.parse(String(init?.body ?? '{}'));
    return new Response(JSON.stringify({ results: b.documents.map((doc: string, index: number) => ({ index, relevance_score: logit(b.query, doc) })) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return fetch(url, init);
}) as typeof fetch;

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

let n = 0;
/** A transcript line as the audio pipeline stores it. */
function say(session: string, who: string | null, label: string, text: string, audience: 'players' | 'gm' = 'players') {
  const id = `ln_r${++n}`;
  run(deps.db, `INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, speaker_label, text, sources, audience, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`,
    id, session, W, n * 5000, n * 5000 + 3000, who, label, text, audience, new Date().toISOString());
  return id;
}
const lines: Record<string, string> = {};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-recall-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fake, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_MODEL_RERANK_URL: 'http://rank.invalid/v1', ALX_MODEL_RERANK_MODEL: 'fake-rerank' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' });
  ID.gm = gm.account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Recall', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `${A()}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Brindle' });
  T.jess = j.token;
  ID.jess = j.account.id;
  // Two sessions: an older one, and tonight's.
  const t0 = new Date(Date.now() - 7 * 86400_000).toISOString();
  run(deps.db, `INSERT INTO audio_sessions (id, world_id, name, started_at, stopped_at) VALUES ('ses_old', ?, 'Session 1', ?, ?)`, W, t0, t0);
  run(deps.db, `INSERT INTO audio_sessions (id, world_id, name, started_at) VALUES ('ses_new', ?, 'Session 2', ?)`, W, new Date().toISOString());
  say('ses_old', null, 'GM', 'Sora slides a small paper folded into a crane across the table.');
  say('ses_old', ID.jess, 'jess', 'I take it.');
  lines.crane = say('ses_old', null, 'GM', "Inside: 'White Basin Emporium. Ask for Ciridan. Do not mention Mori Shin.'");
  say('ses_old', null, 'GM', 'A secret: Sora is the spy.', 'gm');
  say('ses_new', null, 'GM', 'The Kuroi Inn is black shutters and a blue lantern.');
  for (const t of ['The innkeeper is Arwen.', 'Rooms? Food?', 'All three.', 'Two rooms, one with a lock.']) say('ses_new', null, 'GM', t);
  lines.room = say('ses_new', null, 'GM', "Arwen: 'Two rooms, ten gold each for three nights.'");
  say('ses_new', ID.jess, 'jess', 'Ten gold? In this economy?');
  for (const t of ['We leave the inn.', 'Fog everywhere.', 'Forge Row clangs.', 'A desk sits overturned.']) say('ses_new', null, 'GM', t);
  say('ses_new', ID.jess, 'jess', 'I check the strongbox for traps.');
  lines.chest = say('ses_new', null, 'GM', 'The lock clicks open. Inside are twenty-five gold and a silver key.');
});
after(() => { server?.close(); deps?.db.close?.(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestSquireRecall_FindsMomentsInEverySessionByIdeas', async () => {
  assert.deepEqual(ideasOf('How much did the room at the Kuroi Inn cost us?').map((x) => x.word), ['much', 'room', 'Kuroi Inn']);
  rankerOn = false;
  const room = await findMoments(deps, W, 'How much did the room at the Kuroi Inn cost us?');
  assert.ok(room[0].lines.some((l) => /ten gold each/.test(l.text)), 'the price line, though "Kuroi Inn" was said five lines earlier');
  const chest = await findMoments(deps, W, 'What was in the chest we opened?');
  assert.ok(chest[0].lines.some((l) => /silver key/.test(l.text)), 'chest meets strongbox, opened meets "clicks open"');
  const crane = await findMoments(deps, W, 'What did the crane note say?');
  assert.ok(crane[0].lines.some((l) => /Ask for Ciridan/.test(l.text)), 'an earlier session is searched too');
  assert.equal(crane[0].current, false);
  assert.ok(!crane[0].lines.some((l) => /spy/.test(l.text)), 'a GM aside is never a moment line');
  assert.match(momentsText(crane, true), /roll History/);
  rankerOn = true;
});

test('TestSquireRecall_ExactWordsAreAHistoryCheck', async () => {
  const r = await ok('GET', `${A()}/helper/recall?q=${encodeURIComponent('What did the crane note say?')}`, T.jess);
  const m = r.moments[0];
  assert.equal(m.session, 'Session 1');
  assert.equal(m.lines, undefined, 'no words before the roll');
  assert.equal(m.check.dc, 15, 'an earlier session: DC 12 + 3');
  const miss = await ok('POST', `${A()}/helper/recall/exact`, T.jess, { line: m.id, d20s: [3] });
  assert.equal(miss.pass, false);
  assert.equal(miss.lines, undefined);
  assert.equal((await call('POST', `${A()}/helper/recall/exact`, T.jess, { line: m.id, d20s: [20] })).status, 409, 'one try a session');
  assert.equal((await ok('GET', `${A()}/helper/recall/moment/${m.id}`, T.jess)).check.locked, true);
  // Tonight's moment: DC 12, a 15 passes, then the words stay remembered.
  const pass = await ok('POST', `${A()}/helper/recall/exact`, T.jess, { line: lines.room, d20s: [15] });
  assert.equal(pass.pass, true);
  assert.ok(pass.lines.some((l: any) => /ten gold each/.test(l.text)));
  const again = await ok('GET', `${A()}/helper/recall/moment/${lines.room}`, T.jess);
  assert.equal(again.check.remembered, true);
  assert.ok(again.lines.length > 0);
  // The GM does not roll.
  assert.equal((await call('POST', `${A()}/helper/recall/exact`, T.gm, { line: lines.room, d20s: [15] })).status, 403);
  // With the roll off the words come free.
  await ok('PATCH', `${A()}/settings`, T.gm, { squireRecallRoll: false });
  const free = await ok('GET', `${A()}/helper/recall?q=${encodeURIComponent('What was in the chest we opened?')}`, T.jess);
  assert.ok(free.moments[0].lines.some((l: any) => /silver key/.test(l.text)));
  await ok('PATCH', `${A()}/settings`, T.gm, { squireRecallRoll: true, squireRecallDc: 14 });
  assert.equal((await ok('GET', `${A()}/helper/recall/moment/${lines.chest}`, T.jess)).check.dc, 14);
});

test('TestBrokerArbiter_PublicAffiliationIsSoldHiddenOneGoesToTheGM', async () => {
  await ok('PUT', `${A()}/library/pages`, T.gm, { path: 'npcs/Mr Five', visibility: 'party', markdown: `---\nknowledge: local\n---\n# Mr Five\nShady dealer and leader of the Change Coin guild in the harbour.\n\n> [!secret] GM\n> Affiliation: Mr Five belongs to a shadowy syndicate that trades blood relics.\n> True form: a parasite centipede wearing a human body.\n` });
  assert.ok(sigmoid(4) > 0.95 && sigmoid(-4) < 0.05);
  assert.equal(arbiterCuts({}).public, 0.3);
  const q = async (question: string) => (await ok('GET', `${A()}/broker/quote?question=${encodeURIComponent(question)}`, T.jess));
  const calls = rerankCalls;
  const aff = await q('Who is Mr Five affiliated with?');
  assert.equal(aff.secret, false, 'the public guild is sold');
  assert.equal(aff.delivery, 'review', 'the GM-only side answers it better: the GM looks first');
  assert.ok(rerankCalls > calls, 'the Arbiter was asked');
  const cls = await ok('POST', `${A()}/broker/classify`, T.gm, { question: 'Who is Mr Five affiliated with?' });
  assert.equal(cls.verdict, 'shared');
  assert.match(cls.player.answer, /Change Coin/);
  assert.doesNotMatch(cls.player.answer, /syndicate/);
  assert.match(cls.reason, /The Arbiter/);
  // Asking for the hidden truth, or for what only the GM side says, stays a secret.
  assert.equal((await q('What syndicate is Mr Five really part of?')).secret, true);
  assert.equal((await q('Is Mr Five even human?')).secret, true);
  // Without a ranker the word verdict stands (here: the GM-only text fits the words better).
  rankerOn = false;
  assert.equal((await q('Who is Mr Five affiliated with?')).secret, true);
  rankerOn = true;
});

test('TestSquireRecall_LastSessionWithoutAPublishedRecapSaysSo', async () => {
  rankerOn = false;
  const { buildContext } = await import('../src/features/agent/harness.ts');
  const { recapPart } = await import('../src/features/playerhelp/quick.ts');
  const ask = async (text: string) => (await buildContext(deps, { worldId: W, accountId: ID.jess, harness: 'player', mode: 'helper', token: T.jess, port: (server.address() as AddressInfo).port, viewer: { accountId: ID.jess, role: 'player' }, settings: {} } as any, { text, context: {} } as any) as any).text as string;
  // "happened" names nothing: it must not fetch every line where someone said it.
  assert.deepEqual(ideasOf('What happened last session?'), []);
  const at = new Date(Date.now() - 20 * 3600_000).toISOString();
  run(deps.db, "UPDATE audio_sessions SET started_at = ?, stopped_at = ? WHERE id = 'ses_new'", new Date(Date.now() - 24 * 3600_000).toISOString(), at);
  say('ses_new', null, 'GM', 'Pass me the pizza, would you.');
  run(deps.db, "INSERT INTO audio_summaries (session_id, audience, world_id, text, upto, lines, updated_at) VALUES ('ses_new', 'party', ?, '**So far**: The party slept at the Kuroi Inn.', '', 9, ?), ('ses_new', 'gm', ?, 'Arwen is a spy.', '', 9, ?)", W, new Date().toISOString(), W, new Date().toISOString());
  const night = (await ok('GET', `${A()}/helper/recap`, T.jess)).unpublished;
  assert.equal(night.name, 'Session 2'); assert.match(night.notes, /Kuroi Inn/); assert.doesNotMatch(night.notes, /spy/);
  const ctx = await ask('What happened last session?');
  assert.match(ctx, /no published recap yet/); assert.match(ctx, /slept at the Kuroi Inn/);
  assert.doesNotMatch(ctx, /pizza|spy/, "the notes, not the night's last lines, and nothing of the GM's");
  assert.match(recapPart(deps, W, ID.jess), /no published recap yet[\s\S]*slept at the Kuroi Inn/);
  // The GM keeps a line back afterwards: the notes may repeat it, so they go.
  run(deps.db, "UPDATE audio_lines SET audience = 'gm', audience_override = 'gm', updated_at = ? WHERE id = ?", new Date(Date.now() + 1000).toISOString(), lines.room);
  assert.equal((await ok('GET', `${A()}/helper/recap`, T.jess)).unpublished.notes, '');
  // Published: the recap itself answers.
  const d = await ok('POST', `${A()}/sessionlog/drafts`, T.gm, { audioSessionId: 'ses_new' });
  await ok('PUT', `${A()}/sessionlog/drafts/${d.id}`, T.gm, { markdown: 'The party found a silver key.' });
  await ok('POST', `${A()}/sessionlog/drafts/${d.id}/publish`, T.gm, { force: true });
  const after_ = await ok('GET', `${A()}/helper/recap`, T.jess);
  assert.equal(after_.unpublished, null); assert.match(after_.entries[0].summary, /silver key/);
  assert.doesNotMatch(await ask('What happened last session?'), /no published recap/);
  rankerOn = true;
});
