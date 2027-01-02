// Bulk indexing: a whole world's embeddings go in a few large requests, several
// in flight at once; the story bible reads several pages at once and embeds
// their facts together; one bulk build (a job) does both after an import; and
// a single edit afterwards is still one small request.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all } from '../src/core/db.ts';
import { embeddingCoverage, semanticPages, syncEmbeddings } from '../src/features/search/embeddings.ts';
import { forgetRefusals } from '../src/features/search/copies.ts';
import { revectorFacts, syncBible } from '../src/features/bible/extract.ts';
import { forgetBulkCooldown, startBulkIfBacklog } from '../src/features/search/bulkbuild.ts';
import { bibleCoverage } from '../src/features/bible/assemble.ts';
import { pool } from '../src/features/search/batching.ts';

const cleanups: (() => void)[] = [];
after(() => { for (const c of cleanups) c(); });

const stats = { embedCalls: 0, embedInputs: 0, chatCalls: 0, pagesAsked: 0, inFlight: 0, maxEmbedInFlight: 0, maxChatInFlight: 0 };
const reset = () => Object.assign(stats, { embedCalls: 0, embedInputs: 0, chatCalls: 0, pagesAsked: 0, inFlight: 0, maxEmbedInFlight: 0, maxChatInFlight: 0 });
let chatIn = 0;
/** The page titles of each chat call. */
const packs: string[][] = [];
const sentInputs: string[] = [];
let embedIn = 0;
const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fake = (async (url: any, init?: any) => {
  const u = String(url);
  const body = JSON.parse(init?.body ?? '{}');
  if (u.endsWith('/embeddings')) {
    stats.embedCalls++;
    if (u.includes('//bulk-down/')) return new Response('{"error":"loading"}', { status: 503 });
    stats.embedInputs += body.input.length;
    sentInputs.push(...body.input);
    embedIn++;
    stats.maxEmbedInFlight = Math.max(stats.maxEmbedInFlight, embedIn);
    await sleep(15);
    embedIn--;
    return json({ data: body.input.map((t: string, i: number) => ({ index: i, embedding: [t.length % 7 + 1, 1, 0.5] })) });
  }
  if (u.endsWith('/chat/completions')) {
    stats.chatCalls++;
    chatIn++;
    stats.maxChatInFlight = Math.max(stats.maxChatInFlight, chatIn);
    await sleep(20);
    chatIn--;
    const u = `${url}\n${String(body.messages.at(-1).content)}`;
    const two = (title: string, page?: number) => [{ page, subject: title, kind: 'place', fact: `${title} stands by the harbour.` }, { page, subject: title, kind: 'lore', fact: `${title} is old.` }];
    // Several pages in one call ("### Page 2: Title" headings): each page's facts carry its number.
    const heads = [...u.matchAll(/^### Page (\d+): (.*)$/gm)];
    stats.pagesAsked += heads.length || 1;
    packs.push(heads.map((m) => m[2]));
    // Host packmix: Place 0's facts come back under a page number the pack does not have, and the Long page gets none.
    const facts = heads.length ? heads.flatMap((m) => {
      if (u.includes('//packmix/') && m[2] === 'Place 0') return two(m[2], 99);
      if (u.includes('//packmix/') && m[2] === 'Long') return [];
      return two(m[2], Number(m[1]));
    }) : two(/^Page: (.*)$/m.exec(u)?.[1] ?? 'Page');
    return json({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ facts }) } }] });
  }
  return new Response('{}', { status: 404 });
}) as typeof fetch;

async function boot(host: string, env: Record<string, string> = {}) {
  forgetRefusals();
  const made = createApp({ noScheduler: true, fetch: fake, env: {
    ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0',
    ALX_MODEL_EXTRA_URL: `http://${host}/v1`, ALX_MODEL_EXTRA_MODEL: 'fake-embed',
    ALX_MODEL_CHAT_URL: `http://${host}/v1`, ALX_MODEL_CHAT_MODEL: 'fake-chat',
    ...env,
  } });
  const server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  cleanups.push(() => { server.close(); server.closeAllConnections?.(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, token: string | null, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let j: any = text;
    try { j = JSON.parse(text); } catch { /* text */ }
    return { status: r.status, body: j, text };
  };
  const a = (await call('POST', '/api/setup', null, { username: 'wizard', password: 'correct horse battery' })).body;
  const tok = a.token as string;
  const ok = async (method: string, path: string, body?: unknown) => {
    const r = await call(method, path, tok, body);
    assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${r.text.slice(0, 300)}`);
    return r;
  };
  const world = (await ok('POST', '/api/admin/worlds', { name: 'Bulkhaven', gmAccountId: a.account.id })).body.id as string;
  const put = async (path: string, markdown: string, visibility = 'gm') => (await ok('PUT', `/api/worlds/${world}/library/pages`, { path, visibility, markdown })).body;
  return { ...made, call, ok, world, put };
}

const seed = async (h: Awaited<ReturnType<typeof boot>>, n: number) => {
  for (let i = 0; i < n; i++) await h.put(`Places/Place ${i}`, `# Place ${i}\n\nPlace ${i} is a small town by the grey harbour, known for its lanterns and its quiet market.\n`);
};

test('TestBulk_EmbeddingsPackManyPagesIntoFewParallelRequests', async () => {
  const h = await boot('bulk-embed', { ALX_EMBED_BATCH: '8', ALX_EMBED_PARALLEL: '4' });
  await seed(h, 40);
  reset();
  const r = await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.equal(r.error, undefined);
  assert.equal(r.pages, 40, 'every page in one pass');
  assert.equal(r.remaining, false);
  assert.equal(embeddingCoverage(h.deps, h.world).progress.pending, 0);
  // One short chunk a page, eight chunks a request: five requests, not forty.
  assert.equal(stats.embedInputs, 40);
  assert.ok(stats.embedCalls <= 6, `few requests (${stats.embedCalls})`);
  // A local model takes two at a time (the queue in core/ai.ts): both slots are used, never more.
  assert.equal(stats.maxEmbedInFlight, 2, `in flight at once: ${stats.maxEmbedInFlight}`);
  const perPage = all<any>(h.deps.db, `SELECT page_id, count(*) AS n FROM search_chunks WHERE world_id = ? AND scope = 'gm' GROUP BY page_id`, h.world);
  assert.equal(perPage.length, 40);
  assert.ok(perPage.every((x) => Number(x.n) === 1), 'each page has its own chunks, none mixed up');

  // A single edit afterwards is one small request.
  await h.put('Places/Place 7', '# Place 7\n\nPlace 7 burned down last winter; only the lighthouse is left.\n');
  reset();
  const one = await syncEmbeddings(h.deps, { worldId: h.world });
  assert.equal(one.pages, 1);
  assert.equal(stats.embedCalls, 1);
});

test('TestBulk_BibleReadsSeveralPagesAtOnceAndEmbedsFactsTogether', async () => {
  const h = await boot('bulk-bible', { ALX_EMBED_BATCH: '64', ALX_BIBLE_PARALLEL: '4' });
  await seed(h, 12);
  await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  reset();
  const r = await syncBible(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.equal(r.skipped, undefined);
  assert.equal(r.pages, 12);
  assert.equal(r.facts, 24);
  assert.equal(r.remaining, false);
  assert.equal(stats.pagesAsked, 12, 'each page asked about once');
  // Short pages go several to a call (eight at most), and the calls run at once.
  assert.ok(stats.chatCalls <= 4, `chat calls: ${stats.chatCalls}`);
  assert.ok(stats.maxChatInFlight >= 2, `calls at once: ${stats.maxChatInFlight}`);
  // 24 facts: embedded in a few requests, not one per page.
  assert.ok(stats.embedCalls < 12, `fact embedding requests: ${stats.embedCalls}`);
  const withVec = all<any>(h.deps.db, 'SELECT count(*) AS n, sum(vec IS NOT NULL) AS v FROM bible_facts WHERE world_id = ?', h.world)[0];
  assert.equal(Number(withVec.n), 24);
  assert.equal(Number(withVec.v), 24, 'every fact has its vector');

  // The budget still holds for the small background passes.
  await h.put('Places/Place 3', '# Place 3\n\nPlace 3 now has a new mayor.\n');
  await h.put('Places/Place 4', '# Place 4\n\nPlace 4 lost its bridge.\n');
  const small = await syncBible(h.deps, { worldId: h.world, maxPages: 1 });
  assert.equal(small.pages, 1);
  assert.equal(small.remaining, true);
});

test('TestBulk_BuildEndpointIndexesTheWholeWorldAsOneJob', async () => {
  const h = await boot('bulk-build', { ALX_EMBED_BATCH: '16' });
  await seed(h, 20);
  reset();
  const r = await h.ok('POST', `/api/worlds/${h.world}/search/build`, {});
  assert.equal(r.status, 202);
  assert.equal(r.body.started, true);
  const again = await h.ok('POST', `/api/worlds/${h.world}/search/build`, {});
  assert.equal(again.body.started, false, 'one build per world at a time');
  for (let i = 0; i < 400 && h.deps.jobs.running('index-build', h.world); i++) await sleep(20);
  assert.equal(h.deps.jobs.running('index-build', h.world), false);
  const job = h.deps.jobs.list().find((j: any) => j.kind === 'index-build' && j.worldId === h.world)!;
  assert.equal(job.status, 'done', job.error ?? '');
  assert.equal(embeddingCoverage(h.deps, h.world).progress.pending, 0, 'every page embedded');
  assert.equal(bibleCoverage(h.deps, h.world).progress.pending, 0, 'every page read into the story bible');
  assert.ok(stats.pagesAsked >= 20);
  // The GM-only endpoint.
  const player = await h.call('POST', `/api/worlds/${h.world}/search/build`, null, {});
  assert.ok(player.status >= 400);
});

test('TestBulk_PoolStopsAtTheFirstErrorAndRunsInParallel', async () => {
  let inFlight = 0;
  let most = 0;
  const items = Array.from({ length: 12 }, (_, i) => i);
  let i = 0;
  const seen: number[] = [];
  await pool(3, () => (i < items.length ? items[i++] : null), async (x) => { inFlight++; most = Math.max(most, inFlight); await sleep(5); seen.push(x); inFlight--; });
  assert.equal(most, 3);
  assert.deepEqual([...seen].sort((a, b) => a - b), items);
  i = 0;
  let ran = 0;
  await assert.rejects(pool(2, () => (i < items.length ? items[i++] : null), async (x) => { ran++; await sleep(2); if (x === 3) throw new Error('down'); }), /down/);
  assert.ok(ran < items.length, 'the rest were not started');
});

test('TestBulk_WrongKeyStopsThePassInsteadOfBackingOffEveryPage', async () => {
  const h = await boot('bulk-badkey', { ALX_EMBED_BATCH: '8' });
  await seed(h, 20);
  let calls = 0;
  const real = h.deps.fetch;
  h.deps.fetch = (async (url: any, init?: any) => {
    if (String(url).endsWith('/embeddings')) { calls++; return new Response(JSON.stringify({ error: { message: 'User not found.', code: 401 } }), { status: 401, headers: { 'Content-Type': 'application/json' } }); }
    return real(url, init);
  }) as typeof fetch;
  const r = await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.ok(r.error, 'the pass reports the error');
  assert.equal(r.refused, undefined, 'no page is blamed for a wrong key');
  assert.ok(calls <= 2, `stops early (${calls} requests)`);
  assert.equal(embeddingCoverage(h.deps, h.world).progress.refused ?? 0, 0);
  // With the key fixed, every page goes at once, with no wait.
  h.deps.fetch = real;
  const ok = await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.equal(ok.error, undefined);
  assert.equal(ok.pages, 20);
});

test('TestBulk_IdenticalCopiesOfAPageAreReadOnce', async () => {
  const h = await boot('bulk-twins', { ALX_BIBLE_PARALLEL: '4' });
  // Party pages: the party, broker and GM copies hold the same text.
  await seed(h, 10);
  for (let i = 0; i < 10; i++) await h.put(`Open/Open ${i}`, `# Open ${i}\n\nOpen ${i} is a ferry landing where everyone may go, with tar barrels and gulls.\n`, 'party');
  reset();
  const e = await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.equal(e.error, undefined);
  const copies = embeddingCoverage(h.deps, h.world).progress.eligible;
  assert.ok(copies >= 30, `the party pages have several copies (${copies})`);
  assert.equal(e.pages, copies, 'every copy is indexed');
  assert.equal(stats.embedInputs, 20, 'each distinct text is embedded once');
  assert.equal(e.reused, copies - 20);
  // The twins hold the very same vectors as the copy that was embedded.
  const vecs = all<any>(h.deps.db, `SELECT c.scope, hex(c.vec) AS v FROM search_chunks c JOIN pages p ON p.id = c.page_id WHERE p.path LIKE 'Open/Open 3%'`);
  assert.ok(vecs.length >= 2 && new Set(vecs.map((x) => x.v)).size === 1, JSON.stringify(vecs.map((x) => x.scope)));
  reset();
  const b = await syncBible(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.ok((b.reused ?? 0) >= 10, `facts reused for the twin copies (${b.reused})`);
  assert.equal(stats.pagesAsked, 20, 'each distinct text asked about once');
  assert.equal(bibleCoverage(h.deps, h.world).progress.pending, 0, 'every copy has its facts');
  // An edit that changes one copy only: that copy alone is read again, the others keep theirs.
  await h.put('Open/Open 3', '# Open 3\n\nThe ferry landing burned down.\n', 'party');
  reset();
  await syncEmbeddings(h.deps, { worldId: h.world });
  assert.equal(stats.embedInputs, 1, 'one new text, embedded once for all its copies');
});

test('TestBulk_ShortPagesShareACallButNeverAcrossScopes', async () => {
  const h = await boot('bulk-pack', { ALX_BIBLE_PARALLEL: '2' });
  await seed(h, 6);
  for (let i = 0; i < 6; i++) await h.put(`Open/Open ${i}`, `# Open ${i}\n\nOpen ${i} is a ferry landing where everyone may go, with tar barrels and gulls.\n`, 'party');
  await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  reset();
  packs.length = 0;
  const b = await syncBible(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.equal(b.skipped, undefined);
  assert.equal(bibleCoverage(h.deps, h.world).progress.pending, 0);
  assert.ok(packs.some((p) => p.length > 1), `some calls hold several pages: ${JSON.stringify(packs)}`);
  // The party's pages (Open) and the GM-only ones (Place) are never in the same call.
  for (const p of packs) assert.ok(!(p.some((t) => t.startsWith('Open')) && p.some((t) => t.startsWith('Place'))), JSON.stringify(p));
  // Each page's facts are its own.
  const wrong = all<any>(h.deps.db, `SELECT p.title, f.subject FROM bible_facts f JOIN pages p ON p.id = f.page_id WHERE f.world_id = ? AND f.subject <> p.title`, h.world);
  assert.deepEqual(wrong, []);
  // ALX_BIBLE_PACK=1: one page a call, as before.
  const one = await boot('bulk-pack-off', { ALX_BIBLE_PARALLEL: '2', ALX_BIBLE_PACK: '1' });
  await seed(one, 5);
  reset();
  await syncBible(one.deps, { worldId: one.world, maxPages: 1_000_000 });
  assert.equal(stats.chatCalls, 5);
});

test('TestBulk_PackedFactsUnderAWrongPageAreDroppedAndAnEmptyLongPageIsReadAlone', async () => {
  const h = await boot('packmix', { ALX_BIBLE_PARALLEL: '1', ALX_BIBLE_PACK: '4' });
  await h.put('Long/Long', `# Long\n\n${'The long road runs past the old mill and the river ford. '.repeat(10)}\n`);
  for (let i = 0; i < 3; i++) await h.put(`Places/Place ${i}`, `# Place ${i}\n\nPlace ${i} is a small town by the grey harbour.\n`);
  reset();
  packs.length = 0;
  const b = await syncBible(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.equal(b.skipped, undefined);
  assert.equal(b.pages, 4);
  // Place 0's facts said "page 99": dropped, so that page has none (it is short); nothing landed on another page.
  const wrong = all<any>(h.deps.db, `SELECT p.title, f.subject FROM bible_facts f JOIN pages p ON p.id = f.page_id WHERE f.world_id = ? AND f.subject <> p.title`, h.world);
  assert.deepEqual(wrong, []);
  assert.equal(all<any>(h.deps.db, `SELECT 1 FROM bible_facts f JOIN pages p ON p.id = f.page_id WHERE p.title = 'Place 0'`).length, 0);
  // The long page that got nothing in the pack was asked about again on its own, and has its facts.
  assert.deepEqual(packs.map((p) => p.length), [4, 0], JSON.stringify(packs));
  assert.ok(packs.slice(1).some((p) => p.length === 0), 'a call for one page alone');
  assert.equal(all<any>(h.deps.db, `SELECT 1 FROM bible_facts f JOIN pages p ON p.id = f.page_id WHERE p.title = 'Long'`).length, 2);
});

test('TestBulk_DocumentAndQueryPrefixesFromTheModelOptions', async () => {
  const h = await boot('bulk-prefix', { ALX_MODEL_EXTRA_OPTIONS: JSON.stringify({ docPrefix: 'search_document: ', queryPrefix: 'search_query: ' }) });
  await seed(h, 3);
  sentInputs.length = 0;
  await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  assert.ok(sentInputs.length > 0 && sentInputs.every((t) => t.startsWith('search_document: Place ')), sentInputs[0]);
  sentInputs.length = 0;
  await semanticPages(h.deps, h.world, 'gm', 'lanterns by the harbour');
  assert.deepEqual(sentInputs, ['search_query: lanterns by the harbour']);
  // The prefix is part of what the chunks were made with: changing it embeds the world again.
  const state = all<any>(h.deps.db, 'SELECT DISTINCT model FROM search_chunk_state WHERE world_id = ?', h.world).map((x) => x.model);
  assert.equal(state.length, 1);
  assert.match(state[0], /^fake-embed\|p:[0-9a-f]{8}\|lv1$/);
});

const waitBuild = async (h: { deps: any; world: string }) => {
  for (let i = 0; i < 500 && h.deps.jobs.running('index-build', h.world); i++) await sleep(20);
  assert.equal(h.deps.jobs.running('index-build', h.world), false, 'the build ended');
  return h.deps.jobs.list().find((j: any) => j.kind === 'index-build' && j.worldId === h.world);
};

test('TestBulk_BigBacklogBecomesOneBulkBuildOnItsOwn', async () => {
  forgetBulkCooldown();
  const h = await boot('bulk-auto', { ALX_EMBED_BATCH: '16', ALX_EMBED_BULK_AT: '10' });
  await seed(h, 30);
  reset();
  // What the background tick does per world: 30 waiting, at least 10 is a backlog, so one bulk build (a job) reads it.
  assert.equal(startBulkIfBacklog(h.deps, h.world), true);
  assert.equal(startBulkIfBacklog(h.deps, h.world), true, 'already running: the tick leaves the world to it');
  const job = await waitBuild(h);
  assert.equal(job.status, 'done', job.error ?? '');
  assert.equal(job.progress.done, 30, 'the job counted every page for its progress bar');
  assert.equal(embeddingCoverage(h.deps, h.world).progress.pending, 0);
  assert.equal(stats.embedInputs, 30);
  assert.ok(stats.embedCalls <= 3, `30 pages in a few requests (${stats.embedCalls})`);
  // A couple of edits afterwards are not a backlog: the tick's small pass reads them, one request.
  await h.put('Places/Place 2', '# Place 2\n\nPlace 2 has a new well.\n');
  await h.put('Places/Place 5', '# Place 5\n\nPlace 5 has a new gate.\n');
  assert.equal(startBulkIfBacklog(h.deps, h.world), false);
  reset();
  const r = await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 40 });
  assert.equal(r.pages, 2);
  assert.equal(stats.embedCalls, 1);
});

test('TestBulk_FirstEmbeddingsModelReadsEveryWorldInOneBuild', async () => {
  forgetBulkCooldown();
  // No embeddings model yet: the library has pages but nothing is embedded.
  const h = await boot('bulk-first', { ALX_MODEL_EXTRA_URL: '', ALX_MODEL_EXTRA_MODEL: '', ALX_EMBED_BATCH: '32', ALX_EMBED_BULK_AT: '10' });
  await seed(h, 25);
  reset();
  await h.ok('PUT', '/api/admin/models', { jobs: { extra: { baseUrl: 'http://bulk-first/v1', model: 'fake-embed' } } });
  // Listed, running or already done: on a slow machine the small build can end before the answer to the save arrives.
  assert.ok(h.deps.jobs.list().some((j: any) => j.kind === 'index-build' && j.worldId === h.world), 'setting the model started the build right away');
  const job = await waitBuild(h);
  assert.equal(job.status, 'done', job.error ?? '');
  assert.equal(embeddingCoverage(h.deps, h.world).progress.pending, 0);
  assert.ok(stats.embedCalls <= 2, `25 pages in a request or two (${stats.embedCalls})`);
});

test('TestBulk_FactVectorsCarryOnWhereTheyStopped', async () => {
  const h = await boot('bulk-facts', { ALX_EMBED_BATCH: '64' });
  await seed(h, 6);
  await syncEmbeddings(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  await syncBible(h.deps, { worldId: h.world, maxPages: 1_000_000 });
  // A new embeddings model dropped every fact's vector, and a restart came half way through making them again.
  const ids = all<any>(h.deps.db, 'SELECT id FROM bible_facts WHERE world_id = ? ORDER BY id', h.world).map((r) => r.id);
  assert.equal(ids.length, 12);
  h.deps.db.prepare(`UPDATE bible_facts SET vec = NULL WHERE id IN (${ids.slice(0, 5).join(',')})`).run();
  reset();
  const n = await revectorFacts(h.deps, h.world);
  assert.equal(n, 5, 'only the facts still without a vector');
  assert.equal(stats.embedInputs, 5);
  const left = all<any>(h.deps.db, 'SELECT count(*) AS n FROM bible_facts WHERE world_id = ? AND vec IS NULL', h.world)[0];
  assert.equal(Number(left.n), 0);
});

test('TestBulk_AFailedBuildIsNotStartedAgainEveryTick', async () => {
  forgetBulkCooldown();
  const h = await boot('bulk-down', { ALX_EMBED_BULK_AT: '5' });
  await seed(h, 10);
  assert.equal(startBulkIfBacklog(h.deps, h.world), true);
  await waitBuild(h);
  await sleep(20);
  assert.ok(embeddingCoverage(h.deps, h.world).progress.pending > 0, 'the model was down: nothing embedded');
  // The next ticks wait (1 minute, doubling) instead of starting a build that fails again at once.
  reset();
  assert.equal(startBulkIfBacklog(h.deps, h.world), false);
  assert.equal(stats.embedCalls, 0);
  forgetBulkCooldown();
});

test('TestBulk_OutsideASessionNothingIsSentUntilOneBatch', async () => {
  forgetBulkCooldown();
  const { mayEmbed, catchUp, dailyDue, startSchedule, embedRuns } = await import('../src/features/search/schedule.ts');
  const h = await boot('bulk-sched', { ALX_EMBED_BATCH: '64' });
  const stop = startSchedule(h.deps);
  cleanups.push(stop);
  const { startClosing } = await import('../src/features/sessionlog/closing.ts');
  cleanups.push(startClosing(h.deps));
  await h.ok('PATCH', `/api/worlds/${h.world}/settings`, { bibleRuns: 'off' });
  await seed(h, 5);
  assert.equal(embedRuns(h.deps.db, h.world), 'session', 'the default');
  assert.equal(mayEmbed(h.deps.db, h.world), false, 'no session: the tick leaves the pages waiting');
  reset();
  // "Update now": one batch of what waits, then it stops.
  const r = catchUp(h.deps, h.world, 'manual');
  assert.equal(r.started, true);
  assert.equal(r.waiting.embeddings, 5);
  await waitBuild(h);
  assert.equal(embeddingCoverage(h.deps, h.world).progress.pending, 0);
  assert.equal(stats.embedCalls, 1, 'five pages, one request');
  reset();
  const again = catchUp(h.deps, h.world, 'manual');
  assert.equal(again.started, false);
  assert.equal(stats.embedCalls + stats.chatCalls, 0, 'nothing waiting: not one call');
  const sched = (await h.ok('GET', `/api/worlds/${h.world}/search/schedule`)).body;
  assert.equal(sched.last.reason, 'manual');
  assert.equal(sched.daily, '04:00');
  // A session: the tick may embed while it runs; when it closes (the recap approved), what waits goes in one batch.
  await h.ok('POST', `/api/worlds/${h.world}/sessionchat/sessions/start`, {});
  assert.equal(mayEmbed(h.deps.db, h.world), true);
  await h.ok('POST', `/api/worlds/${h.world}/sessionchat/chat/table`, { body: 'We cross the new bridge' });
  await h.put('Places/Place 1', '# Place 1\n\nPlace 1 has a new bridge.\n');
  await h.put('Places/Place 3', '# Place 3\n\nPlace 3 has a new tower.\n');
  reset();
  await h.ok('POST', `/api/worlds/${h.world}/sessionchat/sessions/end`, {});
  assert.equal(mayEmbed(h.deps.db, h.world), false);
  assert.equal(h.deps.jobs.running('index-build', h.world), false, 'ending: the batch waits for the recap');
  assert.equal((await h.ok('GET', `/api/worlds/${h.world}/sessionlog/closing`)).body.ending, true);
  await h.ok('POST', `/api/worlds/${h.world}/sessionlog/closing/close`, {});
  assert.equal(h.deps.jobs.running('index-build', h.world), true, 'the session closing started the batch');
  await waitBuild(h);
  assert.equal(embeddingCoverage(h.deps, h.world).progress.pending, 0);
  assert.equal(stats.embedCalls, 1);
  assert.equal((await h.ok('GET', `/api/worlds/${h.world}/search/schedule`)).body.last.reason, 'session ended');
  // The daily batch: due once its time has passed, and once a day.
  await h.ok('PATCH', `/api/worlds/${h.world}/settings`, { modelsDaily: '03:30' });
  assert.equal(dailyDue(h.deps.db, h.world, new Date(2026, 11, 6, 3, 0)), false, 'not yet');
  assert.equal(dailyDue(h.deps.db, h.world, new Date(2026, 11, 6, 3, 31)), true);
  h.deps.db.prepare("UPDATE model_batches SET last_daily = '2026-12-06' WHERE world_id = ?").run(h.world);
  assert.equal(dailyDue(h.deps.db, h.world, new Date(2026, 11, 6, 9, 0)), false, 'ran today');
  assert.equal(dailyDue(h.deps.db, h.world, new Date(2026, 11, 7, 3, 31)), true, 'tomorrow again');
  await h.ok('PATCH', `/api/worlds/${h.world}/settings`, { modelsDaily: 'off' });
  assert.equal(dailyDue(h.deps.db, h.world, new Date(2026, 11, 7, 23, 0)), false, 'off');
  assert.equal((await h.call('PATCH', `/api/worlds/${h.world}/settings`, (await h.ok('POST', '/api/auth/login', { username: 'wizard', password: 'correct horse battery' })).body.token, { modelsDaily: 'noon' })).status, 400);
  // embedRuns always: the old behaviour.
  await h.ok('PATCH', `/api/worlds/${h.world}/settings`, { embedRuns: 'always' });
  assert.equal(mayEmbed(h.deps.db, h.world), true);
});

test('TestBulk_TheDailyBatchUsesTheSmallModelOnlyWhenLittleChanged', async () => {
  const { catchUp } = await import('../src/features/search/schedule.ts');
  const { run } = await import('../src/core/db.ts');
  const models: string[] = [];
  const h = await boot('night', { ALX_MODEL_NIGHT_URL: 'http://night/v1', ALX_MODEL_NIGHT_MODEL: 'fake-small' });
  const inner = h.deps.fetch!;
  h.deps.fetch = (async (url: any, init?: any) => { if (String(url).endsWith('/chat/completions')) models.push(JSON.parse(init.body).model); return inner(url, init); }) as typeof fetch;
  const settle = async () => { for (let i = 0; i < 200 && h.deps.jobs.running('index-build', h.world); i++) await sleep(20); };
  const write = (n: string) => h.deps.library.save(h.world, { path: `${n}.md`, title: n, body: `${n} is a quiet place by the sea, known for ${n}.`, visibility: 'party' }, null);
  const limit = (n: number) => run(h.deps.db, 'UPDATE worlds SET settings = ? WHERE id = ?', JSON.stringify({ modelsBigAt: n }), h.world);
  const batch = async (reason: 'daily' | 'manual') => { models.length = 0; catchUp(h.deps, h.world, reason); await settle(); return [...new Set(models)]; };

  await batch('manual'); // whatever the world started with is read
  limit(1);
  write('Alder');
  assert.deepEqual(await batch('daily'), ['fake-small'], 'one changed page: the small model');
  assert.deepEqual(await batch('daily'), [], 'nothing changed: no model call');
  write('Birch'); write('Cedar');
  assert.deepEqual(await batch('daily'), ['fake-chat'], 'more than the limit: the story bible model');
  write('Dogwood');
  assert.deepEqual(await batch('manual'), ['fake-chat'], 'only the daily batch uses the small model');
});
