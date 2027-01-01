// Query embeddings are kept per model for an hour: the same search question in a session costs one request.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { clearQueryEmbedCache, embed } from '../src/core/ai.ts';

let calls = 0;
let inputs: string[][] = [];
const fake = (async (url: any, init?: any) => {
  if (String(url).endsWith('/embeddings')) {
    const body = JSON.parse(init.body);
    calls++; inputs.push(body.input);
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify({ data: body.input.map((t: string, i: number) => ({ index: i, embedding: [t.length, i + 1, 1] })) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('{}', { status: 404 });
}) as typeof fetch;
const made = createApp({ noScheduler: true, fetch: fake, env: { ALX_RATE_LIMIT: '0', ALX_MODEL_EXTRA_URL: 'http://e/v1', ALX_MODEL_EXTRA_MODEL: 'emb' } });
const d = made.deps;
after(() => d.db.close?.());

test('TestQueryEmbedCache_ARepeatedQuestionIsEmbeddedOnce', async () => {
  clearQueryEmbedCache(); calls = 0;
  const a = await embed(d, ['Who runs  Saltmarsh?'], undefined, 'query');
  const b = await embed(d, ['who runs saltmarsh?'], undefined, 'query');
  assert.equal(calls, 1, 'same question (case and spaces aside): one request');
  assert.deepEqual(a, b);
  // Asked twice at once: still one request.
  calls = 0;
  const [x, y] = await Promise.all([embed(d, ['the lighthouse'], undefined, 'query'), embed(d, ['the lighthouse'], undefined, 'query')]);
  assert.equal(calls, 1);
  assert.deepEqual(x, y);
});

test('TestQueryEmbedCache_OnlyNewQuestionsAreSentAndDocumentsNeverCached', async () => {
  clearQueryEmbedCache(); calls = 0; inputs = [];
  await embed(d, ['grapple'], undefined, 'query');
  const got = await embed(d, ['grapple', 'shove'], undefined, 'query');
  assert.equal(got.length, 2);
  assert.deepEqual(inputs.at(-1), ['shove'], 'only the new question goes out');
  calls = 0;
  await embed(d, ['a page chunk'], undefined, 'document');
  await embed(d, ['a page chunk'], undefined, 'document');
  assert.equal(calls, 2, 'library texts are not cached');
});

test('TestQueryEmbedCache_OneCallerGivingUpDoesNotFailAnotherWithTheSameQuestion', async () => {
  clearQueryEmbedCache(); calls = 0;
  const ac = new AbortController();
  const slow = { ...d, fetch: ((u: any, init: any) => new Promise((res, rej) => { init.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true }); fake(u, init).then(res, rej); })) as typeof fetch };
  const first = embed(slow, ['the drowned bell'], ac.signal, 'query');
  const second = embed(slow, ['the drowned bell'], undefined, 'query');
  setTimeout(() => ac.abort(), 5);
  await assert.rejects(first, (e: any) => e.name === 'AbortError');
  assert.equal((await second)[0].length, 3, 'the other caller still gets its answer');
});
