// BetaV1.5 bugs from a live audit: a LegendKeeper resource whose first document is not called "Main" gave its page a tab
// title ("Timeline · Notes"), so the AI copy rewrote [[Timeline]] as [[Timeline · Notes|Timeline]] and the leak guard took
// the plain text around the link for classified words. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { one, openDb, run } from '../src/core/db.ts';
import { Library } from '../src/core/library.ts';
import { classifiedMatch } from '../src/core/levels.ts';
import { lkTitle } from '../src/intake/connectors/legendkeeper.ts';

function world() {
  const db = openDb(':memory:');
  run(db, `INSERT INTO worlds (id, slug, name, created_at) VALUES ('w', 'w', 'W', 'now')`);
  run(db, `INSERT INTO sources (id, world_id, kind, name, config, default_visibility) VALUES ('s', 'w', 'legendkeeper', 'LK', '{}', 'party')`);
  return { db, lib: new Library(db, null) };
}
const para = (...content: any[]) => ({ kind: 'paragraph', content });
const link = (ref: string, text: string) => ({ mention: { ref, name: text, text } });

test('TestLibrary_LinkRewrittenToATabTitleIsNotClassified', () => {
  const { db, lib } = world();
  // The resource the link points at was saved under a tab title, as BetaV1.5 did.
  lib.saveEntry('w', 's', 'lk', { externalId: 'tl', title: 'Timeline · Notes', visibility: 'party', tags: [], blocks: [para({ text: 'Notes on the ages.' })] as any }, null);
  lib.saveEntry('w', 's', 'lk', { externalId: 'cir', title: 'Ciridan · Overview', visibility: 'party', tags: [], blocks: [para({ text: 'The old campaign.' })] as any }, null);
  const home = lib.saveEntry('w', 's', 'lk', {
    externalId: 'home', title: 'BloodEarth', visibility: 'party', tags: [], blocks: [
      para({ text: 'Start with the ' }, link('tl', 'Timeline'), { text: ' and the sessions list before you read about the old wars of the north.' }),
      para(link('cir', 'Ciridan'), { text: ' was the first campaign we played and it is archived for anyone who wants it.' }),
    ] as any,
  }, null);
  lib.rebuildPlayerCopies('w');
  const row = one<any>(db, 'SELECT body, ai_body, player_body FROM pages WHERE id = ?', home.id);
  const grams = lib.classifiedGrams();
  // The page goes out with its links shown as their labels (what a model request or an embedding carries).
  const asLabels = (t: string) => t.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1');
  for (const [name, text] of [['GM copy', row.body], ['AI copy', row.ai_body], ['player copy', row.player_body]] as const) {
    assert.equal(classifiedMatch(asLabels(text), grams), null, `${name} as labels is refused: ${text}`);
    assert.equal(classifiedMatch(text, grams), null, `${name} is refused: ${text}`);
  }
});

test('TestLibrary_SecretIsStillClassifiedNextToLinks', () => {
  const { db, lib } = world();
  lib.saveEntry('w', 's', 'lk', { externalId: 'tl', title: 'Timeline · Notes', visibility: 'party', tags: [], blocks: [para({ text: 'Notes.' })] as any }, null);
  lib.saveEntry('w', 's', 'lk', {
    externalId: 'home', title: 'Home', visibility: 'party', tags: [], blocks: [
      para({ text: 'See the ' }, link('tl', 'Timeline'), { text: ' first.' }),
      { kind: 'secret', level: 'classified', children: [para({ text: 'The regent poisoned the old shogun with river bloom tea at the spring festival.' })] },
    ] as any,
  }, null);
  lib.rebuildPlayerCopies('w');
  assert.ok(one<any>(db, `SELECT 1 AS x FROM pages WHERE external_id = 'home'`));
  assert.ok(classifiedMatch('they say the regent poisoned the old shogun with river bloom tea at the spring festival', lib.classifiedGrams()));
});

test('TestLegendKeeper_FirstPageOfAResourceHasTheResourceName', () => {
  const r = { id: 'tl', name: 'Timeline' };
  const docs = [{ id: 'a', name: 'Notes', type: 'page' }, { id: 'b', name: 'Event Notes', type: 'page' }];
  assert.equal(lkTitle(r, docs, docs[0]), 'Timeline');
  assert.equal(lkTitle(r, docs, docs[1]), 'Timeline · Event Notes');
  assert.equal(lkTitle(r, [docs[0]], docs[0]), 'Timeline');
});

test('TestLibrary_LinkByNameFindsTheExactTitleNotAStaleFileName', () => {
  const { lib } = world();
  // A page whose tab was renamed keeps its first file name ("Ciridan · Government-….md"); that old name must not answer for it.
  const a = lib.saveEntry('w', 's', 'lk', { externalId: 'cir', title: 'Ciridan · Government', visibility: 'party', tags: [], blocks: [para({ text: 'x' })] as any }, null);
  lib.saveEntry('w', 's', 'lk', { externalId: 'cir', title: 'Ciridan', visibility: 'party', tags: [], blocks: [para({ text: 'y' })] as any }, null);
  const gov = lib.saveEntry('w', 's', 'lk', { externalId: 'cir#gov', title: 'Ciridan · Government', visibility: 'gm', tags: [], blocks: [para({ text: 'z' })] as any }, null);
  const R = lib.resolver('w');
  assert.equal(R.find({ name: 'Ciridan' } as any, 's')?.id, a.id);
  assert.equal(R.find({ name: 'Ciridan · Government' } as any, 's')?.id, gov.id);
  assert.equal(R.find({ name: a.path.split('/').pop()!.replace(/\.md$/, '') } as any, 's'), undefined, 'a connector page answers to its title, not its first file name');
});

test('TestSearch_GuardRuleChangeClearsOldRefusals', async () => {
  const { bindBackoff, noteRefused, isBackedOff, forgetBackoffMemory } = await import('../src/features/search/copies.ts');
  const db = openDb(':memory:');
  const r = { id: 'pg_home', scope: 'gm', updated_at: '2026-11-22' };
  bindBackoff(db);
  for (let i = 0; i < 8; i++) noteRefused(r);
  assert.ok(isBackedOff(r));
  // A restart under the same rule keeps it.
  forgetBackoffMemory();
  bindBackoff(db);
  assert.ok(isBackedOff(r));
  // A database left by an older guard (no rule stamp) starts over.
  run(db, 'DELETE FROM embed_backoff_meta');
  forgetBackoffMemory();
  bindBackoff(db);
  assert.equal(isBackedOff(r), false);
  forgetBackoffMemory();
});
