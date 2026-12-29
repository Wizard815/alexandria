// The GM's model switcher (features/models/gmswitch.ts) and failover health (core/ai.ts): the GM picks a model and a
// backup per role, the admin's access level is enforced, the Historian asks before a re-index, a dead main model moves
// to its backup with a notice to the GM, is skipped while it rests, and the notice clears when it is back.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { looksLikeEmbedding } from '../src/features/models/index.ts';
import { chat, clearJobHealth, jobHealth, setRestMs } from '../src/core/ai.ts';
import { startFakeModels, type FakeModels } from '../scripts/fake-models.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
let fake: FakeModels;
const T: Record<string, string> = {};
let W = '';
let live: AbortController | null = null;
const heard: any[] = [];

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
const S = () => `/api/worlds/${W}/models`;
const role = (v: any, job: string) => v.roles.find((r: any) => r.job === job);

before(async () => {
  fake = await startFakeModels(0, '127.0.0.1');
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-gmswitch-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' });
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Switchland', gmAccountId: gm.account.id })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.player = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' })).token;
  deps.hub.tap((_w: string, type: string, data: unknown) => { if (type === 'models-health') heard.push(data); });
});

after(async () => {
  live?.abort();
  server?.close();
  server?.closeAllConnections?.();
  await fake.close();
  setRestMs(60_000);
  clearJobHealth(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The GM has the world open (an event stream), so health notices have somewhere to go. */
async function openLive() {
  live = new AbortController();
  const r = await fetch(`${base}/api/worlds/${W}/events`, { headers: { Authorization: `Bearer ${T.gm}` }, signal: live.signal });
  assert.equal(r.status, 200);
  void r.body?.getReader().read().catch(() => {});
}

test('ModelsGmSwitch_GmPicksAModelAndBackupFromSavedProviders', async () => {
  const p = (await ok('POST', '/api/admin/models/providers', T.admin, { name: 'Box', kind: 'openai-compatible', baseUrl: fake.baseUrl, location: 'local' })).provider;
  assert.equal((await call('GET', `${S()}/switch`, T.player)).status, 403, 'players never see it');
  let v = await ok('GET', `${S()}/switch`, T.gm);
  assert.equal(v.access, 'setup', 'the default lets the GM set up models');
  assert.ok(v.providers.some((x: any) => x.id === p.id));
  assert.ok(!JSON.stringify(v).includes('apiKey'), 'no key field reaches the GM');
  assert.equal(role(v, 'gm').follows, 'chat');
  const found = await ok('POST', `${S()}/switch/discover`, T.gm, { providerId: p.id });
  assert.ok(found.ok && found.models.some((m: any) => m.id === 'fake-chat'));
  v = await ok('PUT', `${S()}/switch`, T.gm, { job: 'gm', providerId: p.id, model: 'fake-chat', fallback: { providerId: p.id, model: 'fake-audit' } });
  assert.equal(role(v, 'gm').model, 'fake-chat');
  assert.equal(role(v, 'gm').follows, null);
  assert.equal(role(v, 'gm').fallback.model, 'fake-audit');
  const t = await ok('POST', `${S()}/switch/test`, T.gm, { job: 'gm', which: 'fallback' });
  assert.equal(t.ok, true, JSON.stringify(t));
  // The admin page shows what the GM set, and the audit says which world did it.
  const adm = await ok('GET', '/api/admin/models', T.admin);
  assert.equal(adm.jobs.find((j: any) => j.job === 'gm').model, 'fake-chat');
  const row = deps.db.prepare("SELECT world_id, detail FROM audit WHERE action = 'models.gm_switch' ORDER BY id DESC LIMIT 1").get();
  assert.equal(row.world_id, W);
  assert.match(row.detail, /gm: fake-chat, backup fake-audit/);
  // Back to following the Chat model.
  v = await ok('PUT', `${S()}/switch`, T.gm, { job: 'gm', follow: true });
  assert.equal(role(v, 'gm').follows, 'chat');
  assert.equal((await call('PUT', `${S()}/switch`, T.gm, { job: 'chat', follow: true })).status, 400, 'Chat has nothing to follow');
});

test('ModelsGmSwitch_AdminAccessLevelIsEnforced', async () => {
  const p = (await ok('POST', `${S()}/switch/providers`, T.gm, { name: 'GM box', kind: 'openai-compatible', baseUrl: fake.baseUrl, location: 'local' })).provider;
  assert.equal(p.name, 'GM box');
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'switch' });
  assert.equal((await call('POST', `${S()}/switch/providers`, T.gm, { name: 'x', baseUrl: fake.baseUrl })).status, 403, 'switch: no new providers');
  const cloud = (await ok('POST', '/api/admin/models/providers', T.admin, { name: 'Cloud', kind: 'openai-compatible', baseUrl: fake.baseUrl, location: 'cloud' })).provider;
  assert.equal((await call('PUT', `${S()}/switch`, T.gm, { job: 'chat', providerId: p.id, model: 'fake-chat', fallback: { providerId: cloud.id, model: 'fake-chat', allowCloud: true } })).status, 403, 'switch: no local to cloud fallback');
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'chat', providerId: p.id, model: 'fake-chat', fallback: { providerId: cloud.id, model: 'fake-chat' } });
  assert.equal(role(await ok('GET', `${S()}/switch`, T.gm), 'chat').fallbackBlocked, true, 'the cloud backup stays unused');
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'off' });
  assert.equal((await ok('GET', `${S()}/switch`, T.gm)).access, 'off');
  assert.equal((await call('PUT', `${S()}/switch`, T.gm, { job: 'chat', providerId: p.id, model: 'fake-audit' })).status, 403);
  assert.equal((await call('PUT', '/api/admin/models/gm-access', T.admin, { level: 'all' })).status, 400);
  assert.equal((await call('PUT', '/api/admin/models/gm-access', T.gm, { level: 'setup' })).status, 403, 'a GM cannot raise it');
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'setup' });
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'chat', providerId: p.id, model: 'fake-chat', fallback: null });
});

test('ModelsGmSwitch_AdminCanDenyCloudOrLocalProvidersButNotTheGmsOwn', async () => {
  const cloud = (await ok('POST', '/api/admin/models/providers', T.admin, { name: 'Admin cloud', kind: 'openai-compatible', baseUrl: fake.baseUrl, location: 'cloud' })).provider;
  const local = (await ok('GET', `${S()}/switch`, T.gm)).providers.find((x: any) => x.name === 'Box');
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { cloud: false });
  let v = await ok('GET', `${S()}/switch`, T.gm);
  assert.deepEqual(v.providerRules, { cloud: false, local: true });
  assert.ok(!v.providers.some((p: any) => p.id === cloud.id), 'the admin cloud provider is not offered');
  const no = await call('PUT', `${S()}/switch`, T.gm, { job: 'audit', providerId: cloud.id, model: 'fake-audit' });
  assert.equal(no.status, 403);
  assert.match(no.body.error, /cloud providers set up in Admin/);
  assert.equal((await call('PUT', `${S()}/switch`, T.gm, { job: 'audit', providerId: local.id, model: 'fake-audit', fallback: { providerId: cloud.id } })).status, 403, 'not as a backup either');
  // The GM brings their own cloud API: theirs to use.
  const mine = (await ok('POST', `${S()}/switch/providers`, T.gm, { name: 'My OpenRouter', baseUrl: fake.baseUrl, location: 'cloud', apiKey: 'sk-mine' })).provider;
  assert.equal(mine.mine, true);
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'audit', providerId: mine.id, model: 'fake-audit' });
  // The admin page shows who brought it, and the same setting.
  const adm = await ok('GET', '/api/admin/models', T.admin);
  assert.equal(adm.providers.find((p: any) => p.id === mine.id).addedBy, 'dungeon');
  assert.equal(adm.jobs.find((j: any) => j.job === 'audit').providerId, mine.id);
  // Local denied too: only the GM's own are left.
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { local: false });
  v = await ok('GET', `${S()}/switch`, T.gm);
  assert.ok(v.providers.length >= 1 && v.providers.every((p: any) => p.mine), 'only the GM\'s own providers are left');
  assert.ok(v.providers.some((p: any) => p.id === mine.id));
  assert.equal((await call('POST', `${S()}/switch/discover`, T.gm, { providerId: local.id })).status, 403);
  assert.deepEqual(await ok('GET', '/api/admin/models/gm-access', T.admin), { level: 'setup', cloud: false, local: false });
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { cloud: true, local: true });
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'audit', providerId: local.id, model: 'fake-audit' });
});

test('ModelsGmSwitch_GmPicksHowLongEachModelStaysLoaded', async () => {
  let v = await ok('GET', `${S()}/switch`, T.gm);
  assert.equal(role(v, 'extra').load, 'hold', 'the default: kept loaded during a session');
  v = await ok('PUT', `${S()}/switch/load`, T.gm, { job: 'extra', policy: 'always' });
  assert.equal(role(v, 'extra').load, 'always');
  assert.equal((await ok('GET', '/api/admin/models/lifecycle', T.admin)).policies.extra, 'always', 'the same setting as Admin → Models → Game night');
  assert.equal((await call('PUT', `${S()}/switch/load`, T.gm, { job: 'extra', policy: 'forever' })).status, 400);
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'off' });
  assert.equal((await call('PUT', `${S()}/switch/load`, T.gm, { job: 'extra', policy: 'hold' })).status, 403);
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'setup' });
  await ok('PUT', '/api/admin/models/lifecycle', T.admin, { policies: { extra: 'hold' } });
  assert.equal(role(await ok('GET', `${S()}/switch`, T.gm), 'extra').load, 'hold', 'an admin change shows on the GM page');
});

test('ModelsGmSwitch_AdminChangesReachTheGmPage', async () => {
  await openLive();
  const seen: string[] = [];
  const off = deps.hub.tap((_w: string, type: string) => { if (type === 'models-changed') seen.push(type); });
  const p = (await ok('GET', `${S()}/switch`, T.gm)).providers.find((x: any) => x.name === 'Box');
  await ok('PUT', '/api/admin/models', T.admin, { jobs: { rerank: { providerId: p.id, model: 'fake-rerank' } } });
  assert.ok(seen.length >= 1, 'an admin save tells the GM pages');
  assert.equal(role(await ok('GET', `${S()}/switch`, T.gm), 'rerank').model, 'fake-rerank');
  off();
});

test('ModelsGmSwitch_HistorianAsksBeforeANewEmbedder', async () => {
  const p = (await ok('GET', `${S()}/switch`, T.gm)).providers[0];
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'extra', providerId: p.id, model: 'fake-embed' });
  const r = await call('PUT', `${S()}/switch`, T.gm, { job: 'extra', providerId: p.id, model: 'other-embed' });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'reindex');
  assert.match(r.body.error, /embedded again/);
  assert.match(r.body.error, /keeps its facts/);
  assert.equal(role(await ok('GET', `${S()}/switch`, T.gm), 'extra').model, 'fake-embed', 'nothing changed');
  const fb = await call('PUT', `${S()}/switch`, T.gm, { job: 'extra', providerId: p.id, model: 'fake-embed', fallback: { providerId: p.id, model: 'other-embed' } });
  assert.equal(fb.status, 409, 'a backup that is another embedder is asked about too');
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'extra', providerId: p.id, model: 'fake-embed', fallback: { providerId: p.id, model: 'fake-embed' } });
  const yes = await ok('PUT', `${S()}/switch`, T.gm, { job: 'extra', providerId: p.id, model: 'other-embed', fallback: null, confirmReindex: true });
  assert.equal(yes.reembed, true);
  assert.equal(role(yes, 'extra').model, 'other-embed');
  // The admin page asks the same question.
  const adm = await call('PUT', '/api/admin/models', T.admin, { jobs: { extra: { providerId: p.id, model: 'fake-embed' } } });
  assert.equal(adm.status, 409);
  assert.equal(adm.body.code, 'reindex');
  await ok('PUT', '/api/admin/models', T.admin, { jobs: { extra: { providerId: p.id, model: 'fake-embed' } }, confirmReindex: true });
  const audits = deps.db.prepare("SELECT detail FROM audit WHERE action = 'models.reindex'").all();
  assert.equal(audits.length, 2, 'both yeses are in the audit log');
});

test('ModelsGmSwitch_DeadMainMovesToBackupAndTellsTheGM', async () => {
  await openLive();
  const dead = (await ok('POST', '/api/admin/models/providers', T.admin, { name: 'Dead box', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', location: 'local' })).provider;
  const good = (await ok('GET', `${S()}/switch`, T.gm)).providers.find((x: any) => x.name === 'Box');
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'gm', providerId: dead.id, model: 'fake-chat', fallback: { providerId: good.id, model: 'fake-chat' } });
  heard.length = 0;
  const seen0 = fake.requests.length;
  const r1 = await chat(deps, 'gm', { messages: [{ role: 'user', content: 'hello' }], maxTokens: 8, noFloor: true });
  assert.ok(r1.content.length > 0);
  assert.equal(fake.requests.length - seen0, 1, 'the backup answered');
  const h = jobHealth().find((x) => x.job === 'gm');
  assert.equal(h?.state, 'fallback');
  assert.equal(h?.using, 'fake-chat');
  assert.equal(heard.length, 1, 'one notice, not one per call');
  assert.equal(heard[0].state, 'fallback');
  assert.equal((await ok('GET', `${S()}/health`, T.gm)).jobs[0].job, 'gm');
  assert.equal((await call('GET', `${S()}/health`, T.player)).status, 403);
  // While the dead one rests, calls go to the backup first and say nothing new.
  await chat(deps, 'gm', { messages: [{ role: 'user', content: 'again' }], maxTokens: 8, noFloor: true });
  assert.equal(heard.length, 1);
  // The GM switches the main model: the notice clears.
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'gm', providerId: good.id, model: 'fake-chat', fallback: null });
  assert.equal(jobHealth().length, 0);
  assert.equal(heard.at(-1).state, 'ok');
});

test('ModelsGmSwitch_NoBackupSaysDownThenBackWhenItAnswers', async () => {
  const v = await ok('GET', `${S()}/switch`, T.gm);
  const good = v.providers.find((x: any) => x.name === 'Box');
  const dead = v.providers.find((x: any) => x.name === 'Dead box');
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'player', providerId: dead.id, model: 'fake-chat', fallback: null });
  heard.length = 0;
  await assert.rejects(chat(deps, 'player', { messages: [{ role: 'user', content: 'hi' }], maxTokens: 8, noFloor: true }));
  assert.equal(jobHealth().find((x) => x.job === 'player')?.state, 'down');
  assert.equal(heard[0].state, 'down');
  // The main model comes back (here: the provider is pointed at a live server): the first answer clears it.
  setRestMs(0);
  await ok('PUT', `/api/admin/models/providers/${dead.id}`, T.admin, { baseUrl: fake.baseUrl });
  await chat(deps, 'player', { messages: [{ role: 'user', content: 'hi' }], maxTokens: 8, noFloor: true });
  assert.equal(jobHealth().length, 0);
  assert.equal(heard.at(-1).state, 'ok');
  await ok('PUT', `${S()}/switch`, T.gm, { job: 'player', providerId: good.id, model: 'fake-chat' });
  setRestMs(60_000);
});

test('ModelsGmSwitch_EmbeddingModelIsRefusedForATextJob', async () => {
  // BetaV1.5 audit: the yes/no checks (audit) were set to qwen3-embedding-0.6b, which answers chat requests with garbage.
  const p = (await ok('GET', `${S()}/switch`, T.gm)).providers[0];
  for (const job of ['audit', 'chat', 'bible']) {
    const r = await call('PUT', '/api/admin/models', T.admin, { jobs: { [job]: { providerId: p.id, model: 'qwen3-embedding-0.6b-q8_0-gpu' } } });
    assert.equal(r.status, 400, job);
    assert.match(r.body.error, /embeddings model/);
  }
  // The Historian (search) is where it belongs.
  assert.equal(looksLikeEmbedding('nomic-embed-text-v1.5'), true);
  assert.equal(looksLikeEmbedding('BAAI/bge-m3'), true);
  assert.equal(looksLikeEmbedding('ternary-bonsai-2.5-27b-q2_0-mtp'), false);
  assert.equal(looksLikeEmbedding('tencent/hy4-flash'), false);
});

test('ModelsGmSwitch_GmPicksTheDefaultVoiceAndPlayersCannot', async () => {
  const p = (await ok('POST', '/api/admin/models/providers', T.admin, { name: 'Voice box', kind: 'argos', baseUrl: fake.baseUrl, location: 'local' })).provider;
  await ok('PUT', '/api/admin/models', T.admin, { jobs: { voice: { providerId: p.id, model: 'fake-kokoro', options: '{"speed":1.1}', enabled: true } } });
  // Players can't list, hear or change it.
  assert.equal((await call('GET', `${S()}/switch/voice`, T.player)).status, 403);
  assert.equal((await call('POST', `${S()}/switch/voice/test`, T.player, { voice: 'bf_emma', text: 'x' })).status, 403);
  assert.equal((await call('PUT', `${S()}/switch/voice`, T.player, { voice: 'bf_emma' })).status, 403);
  // The GM (not an admin) lists the provider's voices and hears one.
  let v = await ok('GET', `${S()}/switch/voice`, T.gm);
  assert.equal(v.canChange, true);
  assert.equal(v.model, 'fake-kokoro');
  assert.ok(v.list.voices.length >= 2, JSON.stringify(v.list));
  const pick = v.list.voices[1].id;
  const r = await fetch(`${base}${S()}/switch/voice/test`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${T.gm}` }, body: JSON.stringify({ voice: pick, text: 'The ferry leaves at dawn.' }) });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /audio/);
  assert.ok((await r.arrayBuffer()).byteLength > 0);
  // Saving changes only the voice; the job's other options stay.
  v = await ok('PUT', `${S()}/switch/voice`, T.gm, { voice: pick });
  assert.equal(v.voice, pick);
  const job = (await ok('GET', '/api/admin/models', T.admin)).jobs.find((j: any) => j.job === 'voice');
  assert.deepEqual(job.options, { speed: 1.1, voice: pick });
  assert.equal(job.providerId, p.id);
  assert.equal(job.model, 'fake-kokoro');
  assert.equal((await call('PUT', `${S()}/switch/voice`, T.gm, { voice: 'x'.repeat(101) })).status, 400);
  // Access "off": the GM still lists and hears, but can't save.
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'off' });
  v = await ok('GET', `${S()}/switch/voice`, T.gm);
  assert.equal(v.canChange, false);
  assert.match(v.why, /not let GMs change models/);
  assert.equal((await call('PUT', `${S()}/switch/voice`, T.gm, { voice: '' })).status, 403);
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'switch' });
  // "switch" is enough; '' goes back to the provider's default.
  v = await ok('PUT', `${S()}/switch/voice`, T.gm, { voice: '' });
  assert.equal(v.voice, '');
  assert.deepEqual((await ok('GET', '/api/admin/models', T.admin)).jobs.find((j: any) => j.job === 'voice').options, { speed: 1.1 });
  await ok('PUT', '/api/admin/models/gm-access', T.admin, { level: 'setup' });
});
