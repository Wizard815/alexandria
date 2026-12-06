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
