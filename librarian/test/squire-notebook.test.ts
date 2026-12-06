// The Squire's notebook finds entries by meaning through hidden vectors, and those vectors are only made when the
// rules allow (no model calls outside a session; one batch after it).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { all, run } from '../src/core/db.ts';
import { addNote, embedSquireWaiting, findNotes, squireWaiting, updateNote } from '../src/features/playerhelp/notebook.ts';

const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
let calls = 0;
// A tiny "meaning": money talk points one way, breaking in another, anything else a third.
const meaning = (t: string) => (/gold|owe|coin|debt|pay/i.test(t) ? [1, 0, 0] : /tide|cellar|heist|break in|sneak/i.test(t) ? [0, 1, 0] : [0, 0, 1]);
const fake = (async (url: any, init?: any) => {
  const body = JSON.parse(init?.body ?? '{}');
  if (String(url).endsWith('/embeddings')) { calls++; return json({ data: body.input.map((t: string, i: number) => ({ index: i, embedding: meaning(t) })) }); }
  return new Response('{}', { status: 404 });
}) as typeof fetch;

const made = createApp({ noScheduler: true, fetch: fake, env: { ALX_RATE_LIMIT: '0', ALX_MODEL_EXTRA_URL: 'http://small/v1', ALX_MODEL_EXTRA_MODEL: 'nomic-embed-text-v1.5' } });
const d = made.deps;
after(() => d.db.close?.());
const W = 'w_notebook', A = 'acc_jess';
run(d.db, "INSERT INTO worlds (id, slug, name, settings, created_at) VALUES (?, 'nb', 'Notebook', '{}', ?)", W, new Date().toISOString());

test('TestSquireNotebook_HiddenVectorsFindByMeaning', async () => {
  const debt = addNote(d, W, A, { text: 'I still have to pay Marrow back' });
  const plan = addNote(d, W, A, { kind: 'page', title: 'Plan', folder: 'Plans', text: 'Go in through the cellar at low tide.' }, 'squire');
  addNote(d, W, A, { text: 'Likes short answers' });
  assert.equal(calls, 0, 'outside a session nothing is embedded on save');
  assert.equal(squireWaiting(d, W).length, 3);
  assert.equal(await embedSquireWaiting(d, W), 3, 'the batch (session end, catch-up) embeds what waited');
  assert.equal(squireWaiting(d, W).length, 0);
  const n = calls;
  assert.equal(await embedSquireWaiting(d, W), 0);
  assert.equal(calls, n, 'nothing waiting: no call');
  // No shared words with "when do we sneak inside?", found by meaning.
  assert.equal((await findNotes(d, W, A, 'when do we sneak inside?'))[0].id, plan.id);
  assert.equal((await findNotes(d, W, A, 'how much do I owe?'))[0].id, debt.id);
  // An edit makes it wait again; the vectors are machine data, never listed as entries.
  updateNote(d, W, A, plan.id, { text: 'Go in through the cellar at low tide. Bring rope.' });
  assert.deepEqual(squireWaiting(d, W).map((x) => x.id), [plan.id]);
  assert.ok(all(d.db, 'SELECT 1 FROM squire_vectors WHERE world_id = ?', W).length >= 3);
});

test('TestSquireNotebook_SessionPrepRidesFirst', async () => {
  const { setSessionCache, sessionCache, notesPart, listNotes } = await import('../src/features/playerhelp/notebook.ts');
  setSessionCache(d.db, W, A, 'ses_1', 'Last time: you fled the lighthouse. Open: pay Marrow; find the Grey Lady.');
  setSessionCache(d.db, W, A, 'ses_1', 'Last time: you fled the lighthouse. Open: pay Marrow.');
  assert.match(sessionCache(d.db, W, A)!.text, /pay Marrow\.$/, 'one prep per session, replaced');
  const part = await notesPart(d, W, A, 'what now?');
  assert.ok(part.startsWith('Prepared for this session:\nLast time: you fled'), part.slice(0, 80));
  assert.ok(!listNotes(d.db, W, A).some((n) => n.kind === 'cache'), 'the prep is not a notebook entry');
});
