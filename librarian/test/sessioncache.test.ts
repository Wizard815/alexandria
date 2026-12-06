// The assistant's session cache: a live shelf per GM and per player, preloaded on every message, sealed into a
// per-session archive when a session ends (then embedded, after the batch), and brought up to date by the GM's Review.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { all, run } from '../src/core/db.ts';
import { GM_SHELF, LIVE, cacheWaiting, embedCacheWaiting, keepNote, liveShelf, markUsed, preloadPart, searchCache, sealSession } from '../src/features/sessioncache/store.ts';
import { reviewCache, sealAfterSession } from '../src/features/sessioncache/index.ts';

const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
let embedCalls = 0;
let chatCalls = 0;
const meaning = (t: string) => (/keeper|lighthouse|lamp/i.test(t) ? [1, 0, 0] : /grapple|grappled|wrestle/i.test(t) ? [0, 1, 0] : [0, 0, 1]);
const fake = (async (url: any, init?: any) => {
  const body = JSON.parse(init?.body ?? '{}');
  if (String(url).endsWith('/embeddings')) { embedCalls++; return json({ data: body.input.map((t: string, i: number) => ({ index: i, embedding: meaning(t) })) }); }
  if (String(url).endsWith('/chat/completions')) { chatCalls++; return json({ choices: [{ message: { role: 'assistant', content: 'Old Hennet keeps the lighthouse; he relit the lamp last week.' }, finish_reason: 'stop' }] }); }
  return new Response('{}', { status: 404 });
}) as typeof fetch;

const made = createApp({ noScheduler: true, fetch: fake, env: { ALX_RATE_LIMIT: '0', ALX_CACHE_WAIT_MS: '1', ALX_MODEL_EXTRA_URL: 'http://small/v1', ALX_MODEL_EXTRA_MODEL: 'nomic-embed-text-v1.5', ALX_MODEL_CHAT_URL: 'http://chat/v1', ALX_MODEL_CHAT_MODEL: 'hy4' } });
const d = made.deps;
after(() => d.db.close?.());
const W = 'w_cache', JESS = 'acc_jess';
const at = (min: number) => new Date(Date.UTC(2026, 11, 6, 18, min)).toISOString();
run(d.db, "INSERT INTO worlds (id, slug, name, settings, created_at) VALUES (?, 'cache', 'Cache', '{}', ?)", W, at(0));
run(d.db, "INSERT INTO accounts (id, username, display_name, created_at) VALUES (?, 'jess_c', 'Jess', ?)", JESS, at(0));
run(d.db, "INSERT INTO members (world_id, account_id, role, character_name) VALUES (?, ?, 'player', 'Brindle')", W, JESS);

test('TestSessionCache_ShelvesArePreloadedAndKeptApart', () => {
  keepNote(d.db, W, GM_SHELF, { title: 'Old Hennet', text: 'The keeper. Secretly dims the lamp for smugglers.', source: 'page:pg_x', by: 'agent' });
  keepNote(d.db, W, JESS, { title: 'Old Hennet', text: 'The keeper; would not look Jess in the eye.', by: 'agent' });
  const gm = preloadPart(d.db, W, GM_SHELF, 2000);
  const jess = preloadPart(d.db, W, JESS, 2000);
  assert.match(gm.text, /smugglers/);
  assert.ok(!jess.text.includes('smugglers'), "a player's shelf never holds the GM's notes");
  // Same title on a shelf: one note, updated. An automatic copy never overwrites the assistant's own words.
  keepNote(d.db, W, JESS, { title: 'old hennet', text: 'The keeper; washed oil off his hands.', by: 'agent' });
  keepNote(d.db, W, JESS, { title: 'Old Hennet', text: 'auto excerpt', by: 'auto' });
  assert.equal(liveShelf(d.db, W, JESS).length, 1);
  assert.match(liveShelf(d.db, W, JESS)[0].text, /oil/);
  // Within the size given: kept notes first, then the most used.
  keepNote(d.db, W, JESS, { title: 'Grapple', text: 'Speed 0; disadvantage on attacks against others.', keep: true, by: 'agent' });
  const small = preloadPart(d.db, W, JESS, 120);
  assert.deepEqual(small.notes.map((n) => n.title), ['Grapple']);
});

test('TestSessionCache_ASessionEndSealsAnArchiveThenEmbedsAfterTheBatch', async () => {
  run(d.db, 'INSERT INTO audio_sessions (id, world_id, name, started_at, stopped_at) VALUES (?, ?, ?, ?, ?)', 'ses_1', W, 'Session 21', at(1), at(50));
  const hennet = liveShelf(d.db, W, JESS).find((n) => n.title === 'Old Hennet')!;
  markUsed(d.db, [hennet.id]);
  embedCalls = 0;
  const r = sealAfterSession(d, W)!;
  assert.equal(r.archived, 3);
  assert.equal(all(d.db, 'SELECT 1 FROM session_cache WHERE world_id = ? AND session_id = ?', W, 'ses_1').length, 3, 'an archive copy per note');
  assert.equal(sealAfterSession(d, W)!.archived, 0, 'a session is sealed once');
  // The embeddings run once the batch is done (here at once): the shelf is ready for the next session.
  for (let i = 0; i < 50 && cacheWaiting(d, W).length; i++) await new Promise((res) => setTimeout(res, 10));
  assert.equal(cacheWaiting(d, W).length, 0);
  assert.ok(embedCalls >= 1);
  // Found by meaning in the archives and the live shelf (no shared word with "who looks after the lamp").
  const found = await searchCache(d, W, JESS, 'who looks after the lamp?');
  assert.equal(found[0].title, 'Old Hennet');
});

test('TestSessionCache_UnusedNotesLeaveTheLiveShelfAfterTwoSessionsButKeptOnesStay', () => {
  keepNote(d.db, W, GM_SHELF, { title: 'Tide tables', text: 'Low tide at dawn.', by: 'agent' });
  run(d.db, "UPDATE session_cache SET updated_at = ?, created_at = ? WHERE world_id = ? AND session_id = 'live'", at(0), at(0), W);
  for (const [sid, start] of [['ses_2', 60], ['ses_3', 70]] as const) {
    run(d.db, 'INSERT INTO audio_sessions (id, world_id, name, started_at, stopped_at) VALUES (?, ?, ?, ?, ?)', sid, W, sid, at(start), at(start + 5));
    sealSession(d.db, W, { id: sid, name: sid });
  }
  const titles = liveShelf(d.db, W, GM_SHELF).map((n) => n.title);
  assert.ok(!titles.includes('Tide tables'), 'unused for two sessions: off the live shelf');
  assert.ok(liveShelf(d.db, W, JESS).some((n) => n.title === 'Grapple'), 'a kept note stays');
  assert.ok(all(d.db, "SELECT 1 FROM session_cache WHERE world_id = ? AND title = 'Tide tables' AND session_id != 'live'", W).length >= 1, 'still in the archives');
});

test('TestSessionCache_ReviewRefreshesNotesWhosePageChanged', async () => {
  const pg: any = d.library.save(W, { path: 'People/Old Hennet', title: 'Old Hennet', body: 'The lighthouse keeper. The lamp has been dark a month.', visibility: 'party' }, null);
  const page = d.library.get(W, pg.id ?? pg.page?.id ?? 'People/Old Hennet', { accountId: GM_SHELF, role: 'gm', audience: 'ai' } as any) as any;
  keepNote(d.db, W, JESS, { title: 'Hennet page', text: 'The lighthouse keeper. The lamp has been dark a month.', source: `page:${page.id}`, sourceText: page.body, by: 'auto' });
  keepNote(d.db, W, GM_SHELF, { title: 'Hennet', text: 'Keeper; lamp dark a month.', source: `page:${page.id}`, sourceText: page.body, by: 'agent' });
  let r = await reviewCache(d, W);
  assert.equal(r.current, 2);
  assert.equal(chatCalls, 0, 'nothing changed: no model call');
  d.library.save(W, { path: 'People/Old Hennet', title: 'Old Hennet', body: 'The lighthouse keeper. He relit the lamp last week.', visibility: 'party' }, null);
  r = await reviewCache(d, W);
  assert.equal(r.refreshed, 1, 'the automatic copy is refreshed from the page');
  assert.equal(r.rewritten, 1, "the assistant's own note is rewritten by the model");
  assert.equal(chatCalls, 1);
  assert.match(liveShelf(d.db, W, JESS).find((n) => n.title === 'Hennet page')!.text, /relit/);
  assert.match(liveShelf(d.db, W, GM_SHELF).find((n) => n.title === 'Hennet')!.text, /relit/);
  // Each player's Squire gets its prep for the coming session, read first by its quick answers and its chat.
  assert.equal(r.prepped, 1);
  const { sessionCache } = await import('../src/features/playerhelp/notebook.ts');
  const prep = sessionCache(d.db, W, JESS)!;
  assert.match(prep.text, /session cache[\s\S]*Hennet page: The lighthouse keeper\. He relit/);
  assert.match(prep.text, /Grapple/);
});

test('TestSessionCache_PastSessionsAreKeptAsTheyWere', async () => {
  const { editCache, dropCache } = await import('../src/features/sessioncache/store.ts');
  const arch = all<any>(d.db, "SELECT id FROM session_cache WHERE world_id = ? AND session_id = 'ses_1' AND account_id = ? LIMIT 1", W, JESS)[0];
  assert.throws(() => editCache(d.db, W, JESS, arch.id, { text: 'changed' }, 'player'), /past sessions/);
  assert.throws(() => dropCache(d.db, W, JESS, arch.id), /past sessions/);
  assert.throws(() => editCache(d.db, W, GM_SHELF, arch.id, { keep: true }, 'gm'), /No such note/, "one shelf's id does not reach another");
  assert.throws(() => keepNote(d.db, W, JESS, { title: '', text: 'x' }), /title/);
});

test('TestSessionCache_APlayerReviewsOnlyTheirOwnShelf', async () => {
  const pg: any = d.library.save(W, { path: 'Places/Gull Rock', title: 'Gull Rock', body: 'A bare rock with gulls.', visibility: 'party' }, null);
  const page = d.library.get(W, pg.id ?? pg.page?.id ?? 'Places/Gull Rock', { accountId: GM_SHELF, role: 'gm', audience: 'ai' } as any) as any;
  keepNote(d.db, W, JESS, { title: 'Gull Rock', text: 'A bare rock with gulls.', source: `page:${page.id}`, sourceText: page.body, by: 'auto' });
  keepNote(d.db, W, GM_SHELF, { title: 'Gull Rock', text: 'A bare rock with gulls.', source: `page:${page.id}`, sourceText: page.body, by: 'auto' });
  d.library.save(W, { path: 'Places/Gull Rock', title: 'Gull Rock', body: 'A bare rock; a wreck lies on its north side.', visibility: 'party' }, null);
  const r = await reviewCache(d, W, { shelf: JESS, max: 5 });
  assert.equal(r.refreshed, 1, "only Jess's copy");
  assert.equal(r.prepped, 1, "only Jess's prep");
  assert.match(liveShelf(d.db, W, JESS).find((n) => n.title === 'Gull Rock')!.text, /wreck/);
  assert.doesNotMatch(liveShelf(d.db, W, GM_SHELF).find((n) => n.title === 'Gull Rock')!.text, /wreck/, "the GM's shelf waits for the GM's review");
});
