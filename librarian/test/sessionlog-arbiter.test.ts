// The session log's model judge: Arbiter (the rerank job) scores each GM-only
// sentence against the recap's lines, quickly and with no thinking; the audit
// model is the fallback when Arbiter is not set or does not answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { fullLeakCheck, rerankProbabilities, standAlone } from '../src/features/sessionlog/leak.ts';

let server: any;
let tmp = '';
let deps: any;
let W = '';
let base = '';
let arbiter: 'up' | 'down' = 'up';
const calls = { rerank: 0, audit: 0 };
const sent: string[] = [];

// No name and no eight-word run from the note: only a judge that reads meaning catches it.
const LEAK = 'The kindly old woman who sells herbs is really a dragon who only pretended to die.';
const CLEAN = 'The party visited Mother Tansy for healing herbs and paid her in copper.';

// A stand-in for llama.cpp's /rerank: raw logits, high when the line says what the note says.
const fakeFetch: typeof fetch = async (input: any, init?: any) => {
  const url = String(input);
  if (!url.startsWith('http://fake')) return fetch(input, init);
  const body = JSON.parse(init.body);
  sent.push(JSON.stringify(body));
  if (url.includes('/rerank')) {
    calls.rerank++;
    if (arbiter === 'down') throw new Error('rerank down');
    const q = String(body.query).toLowerCase();
    const results = (body.documents as string[]).map((doc, index) => {
      const d = doc.toLowerCase();
      const says = q.includes('vyrnax') && d.includes('dragon');
      return { index, relevance_score: says ? 4.2 : d.includes('tansy') ? -3 : -10 };
    });
    return new Response(JSON.stringify({ results }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  calls.audit++;
  const content = JSON.stringify({ leaks: [{ sentence: LEAK, why: '[1] the dragon note' }] });
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

async function ok(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j: any = await r.json().catch(() => null);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-slarb-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fakeFetch, env: {
    ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0',
    ALX_MODEL_AUDIT_URL: 'http://fake/v1', ALX_MODEL_AUDIT_MODEL: 'fake',
    ALX_MODEL_RERANK_URL: 'http://fake-rr/v1', ALX_MODEL_RERANK_MODEL: 'bge-reranker-v2-m3',
  } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', admin, { username: 'gamemaster', password: 'gm password 123' });
  const gmTok = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', admin, { name: 'Arbiterland', gmAccountId: gm.account.id })).id;
  const put = (p: string, visibility: 'gm' | 'party', markdown: string) => ok('PUT', `/api/worlds/${W}/library/pages`, gmTok, { path: p, visibility, markdown });
  await put('gm/Tansy', 'gm', '# Mother Tansy\n\nThe dragon Vyrnax is not dead; she faked her death and now lives disguised as the old herbalist Mother Tansy.\n');
  await put('gm/Vault', 'gm', '# Vault\n\n> [!classified] The vault\n> CLASSIFIEDMARK the herbalist hides nine pewter keys.\n');
  await put('places/Herb shop', 'party', '# Herb shop\n\nMother Tansy sells healing herbs to anyone who pays in copper.\n');
});
after(() => { server?.close(); server?.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });

const reset = () => { calls.rerank = 0; calls.audit = 0; sent.length = 0; };

test('SessionLogArbiter: llama.cpp logits become 0..1, probabilities stay as they are', () => {
  assert.deepEqual(rerankProbabilities([0.2, 0.9]), [0.2, 0.9]);
  const p = rerankProbabilities([4.2, -10, 0.5]);
  assert.ok(p[0]! > 0.98 && p[1]! < 0.001 && Math.abs(p[2]! - 0.6225) < 0.001, JSON.stringify(p));
});

test('SessionLogArbiter: a GM sentence is written to stand alone before it is scored', () => {
  assert.equal(standAlone('Lord Ardent', 'He owes a huge debt to the guild.'), 'Lord Ardent: Lord Ardent owes a huge debt to the guild.');
  assert.equal(standAlone('Lord Ardent', 'His steward knows.'), "Lord Ardent: Lord Ardent's steward knows.");
  assert.equal(standAlone('Lord Ardent', 'The steward knows.'), 'Lord Ardent: The steward knows.');
  assert.equal(standAlone('', 'He owes.'), 'He owes.');
});

test('SessionLogArbiter: Arbiter judges the recap and the audit model is not asked', async () => {
  reset(); arbiter = 'up'; delete deps.env.ALX_LEAK_JUDGE;
  const r = await fullLeakCheck(deps, W, `${CLEAN} ${LEAK}`);
  assert.deepEqual(r.judges, ['arbiter']);
  assert.ok(calls.rerank >= 1);
  assert.equal(calls.audit, 0, 'Arbiter answered: no chat model call');
  const a = r.overlaps.filter((o) => o.kind === 'arbiter');
  assert.equal(a.length, 1, JSON.stringify(r.overlaps));
  assert.equal(a[0]!.text, LEAK);
  assert.match(a[0]!.source, /^GM page: gm\/Tansy/);
  assert.ok(a[0]!.score! > 0.9 && a[0]!.aside === false);
  // The same-topic line is not flagged.
  assert.ok(!r.overlaps.some((o) => o.text === CLEAN), 'naming Mother Tansy is not a leak');
  for (const b of sent) assert.ok(!b.includes('CLASSIFIEDMARK') && !b.includes('pewter'), 'classified text left the building');
});

test('SessionLogArbiter: a clean recap passes with Arbiter alone', async () => {
  reset(); arbiter = 'up';
  const r = await fullLeakCheck(deps, W, CLEAN);
  assert.deepEqual(r.overlaps, []);
  assert.deepEqual(r.judges, ['arbiter']);
  assert.equal(r.audited, true);
});

test('SessionLogArbiter: Arbiter down, the audit model judges instead', async () => {
  reset(); arbiter = 'down';
  const r = await fullLeakCheck(deps, W, `${CLEAN} ${LEAK}`);
  assert.deepEqual(r.judges, ['audit']);
  assert.equal(calls.audit, 1);
  assert.ok(r.overlaps.some((o) => o.kind === 'model' && o.text === LEAK), JSON.stringify(r.overlaps));
  arbiter = 'up';
});

test('SessionLogArbiter: ALX_LEAK_JUDGE picks the judge', async () => {
  reset(); deps.env.ALX_LEAK_JUDGE = 'audit';
  let r = await fullLeakCheck(deps, W, LEAK);
  assert.deepEqual(r.judges, ['audit']);
  assert.equal(calls.rerank, 0);
  reset(); deps.env.ALX_LEAK_JUDGE = 'both';
  r = await fullLeakCheck(deps, W, LEAK);
  assert.deepEqual(r.judges, ['arbiter', 'audit']);
  assert.equal(r.overlaps.filter((o) => o.text === LEAK).length, 1, 'one flag for one line, not one per judge');
  reset(); deps.env.ALX_LEAK_JUDGE = 'arbiter'; arbiter = 'down';
  r = await fullLeakCheck(deps, W, LEAK);
  assert.deepEqual(r.judges, [], 'arbiter only: no fallback');
  assert.equal(r.audited, false);
  arbiter = 'up'; delete deps.env.ALX_LEAK_JUDGE;
});
