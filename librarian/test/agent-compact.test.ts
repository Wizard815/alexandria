// Tool answers are made smaller before they reach the model: no editor blocks beside a Markdown body,
// one title -> id map for links, no HTML twins of snippets, no empty values. Text values all stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactForModel } from '../src/features/agent/compact.ts';

test('TestAgentCompact_PageKeepsItsTextAndLinksButNotItsBlocks', () => {
  const page = { id: 'pg_1', title: 'Las Vegra', tags: ['town'], aliases: [], icon: null, pictures: [], blocks: [{ kind: 'paragraph', content: [{ mention: { ref: 'q4' } }] }],
    links: { 'ref:q4': 'pg_2', 'ref:zz': 'pg_3' }, linkTitles: { 'ref:q4': 'The Keeper' }, properties: [], frontmatter: {}, body: 'Ruled by [[The Keeper]].' };
  const out = JSON.parse(compactForModel(JSON.stringify(page)));
  assert.deepEqual(out, { id: 'pg_1', title: 'Las Vegra', tags: ['town'], links: { 'The Keeper': 'pg_2', 'ref:zz': 'pg_3' }, body: 'Ruled by [[The Keeper]].' });
});

test('TestAgentCompact_SearchResultsLoseHtmlTwinsAndAppLinks', () => {
  const r = { query: 'vegra', results: [{ id: 'pg_1', title: 'Las Vegra', titleHtml: '<mark>Las</mark> Vegra', snippet: 'a town', snippetHtml: 'a <mark>town</mark>', link: 'gm/library?page=pg_1', score: 1 }] };
  assert.deepEqual(JSON.parse(compactForModel(JSON.stringify(r))), { query: 'vegra', results: [{ id: 'pg_1', title: 'Las Vegra', snippet: 'a town', score: 1 }] });
});

test('TestAgentCompact_BlocksStayWhenThereIsNoBodyAndTextIsLeftAlone', () => {
  const noBody = { id: 'pg_1', blocks: [{ kind: 'paragraph', content: [{ text: 'only here' }] }] };
  assert.deepEqual(JSON.parse(compactForModel(JSON.stringify(noBody))), noBody);
  assert.equal(compactForModel('Proposed to the GM as action act_1.'), 'Proposed to the GM as action act_1.');
  assert.equal(compactForModel('{ not json'), '{ not json');
});

test('TestAgentCompact_FitKeepsJsonWholeAndSaysWhatWasLeftOut', async () => {
  const { fitForModel } = await import('../src/features/agent/compact.ts');
  const r = { query: 'rest', results: Array.from({ length: 5 }, (_, i) => ({ term: `Rule ${i}`, passage: 'x'.repeat(1200), score: 10 - i })) };
  const text = JSON.stringify(r);
  assert.equal(fitForModel(text, text.length), text, 'a fitting answer is left alone');
  const out = fitForModel(text, 2000);
  assert.ok(out.length <= 2000);
  const j = JSON.parse(out);
  assert.equal(j.query, 'rest');
  assert.ok(j.results.length >= 1 && j.results[0].term === 'Rule 0', 'the best results stay, in order');
  assert.ok(j.results.every((x: any) => x.passage.endsWith('…')), 'long text is shortened, not cut off mid-JSON');
  if (j.results.length < 5) assert.equal(j.resultsOmitted, 5 - j.results.length);
  assert.ok(fitForModel('plain '.repeat(500), 100).length <= 100, 'plain text is cut as before');
  // Every page of a large world: cut to whole entries, and quickly (this used to stop the server for seconds).
  const pages = JSON.stringify(Array.from({ length: 3000 }, (_, i) => ({ id: `pg_${i}`, path: `people/Name ${i}`, title: `Name ${i}`, visibility: 'gm', category: 'people', updated_at: '2026-01-01T00:00:00Z' })));
  const t0 = performance.now();
  const short = JSON.parse(fitForModel(pages, 12_000)) as unknown[];
  assert.ok(short.length > 50, `${short.length} pages kept`);
  assert.ok(performance.now() - t0 < 600, 'quick');
});

test('TestAgentCompact_ToolShareSplitsWhatIsLeftOfTheWindow', async () => {
  const { toolShare, budgetFrom } = await import('../src/features/agent/harness.ts');
  const small = budgetFrom(4096);
  const msgs = [{ role: 'system' as const, content: 'x'.repeat(6000) }];
  const one = toolShare(msgs, small, 1);
  const three = toolShare(msgs, small, 3);
  assert.ok(one <= small.toolChars && three < one && three >= 800);
  assert.equal(toolShare([{ role: 'system', content: 'x'.repeat(20000) }], small, 2), 800, 'never below 800');
  assert.equal(toolShare([], budgetFrom(128000), 1), budgetFrom(128000).toolChars, 'a big window keeps the full toolChars');
});
