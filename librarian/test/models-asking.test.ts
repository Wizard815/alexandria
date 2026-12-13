// Who is asking which model: a call made for a person of a world shows in askingIn while it waits and runs, and is
// gone once it ends; background work (withoutAsker) and other worlds are not listed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askingIn, gateFor, withAsker, withoutAsker } from '../src/core/ai.ts';

test('TestModels_AskingListsWhoIsWaitingAndAnswering', async () => {
  const g = gateFor({ baseUrl: 'http://asking-test', model: 'tiny-model', options: { maxConcurrent: 1 } } as any);
  let release1!: () => void; let release2!: () => void;
  const first = withAsker({ worldId: 'w1', accountId: 'jess', role: 'player' }, () => g.run('chat' as any, 1, () => new Promise<void>((r) => { release1 = r; })));
  const second = withAsker({ worldId: 'w1', accountId: 'gm1', role: 'gm' }, () => g.run('chat' as any, 1, () => new Promise<void>((r) => { release2 = r; })));
  const bg = withAsker({ worldId: 'w1', accountId: 'gm1', role: 'gm' }, () => withoutAsker(() => g.run('extra' as any, 0, async () => {})));
  await new Promise((r) => setTimeout(r, 10));
  const now = askingIn('w1').map((a) => [a.accountId, a.state, a.model]).sort();
  assert.deepEqual(now, [['gm1', 'waiting', 'tiny-model'], ['jess', 'answering', 'tiny-model']]);
  assert.deepEqual(askingIn('w2'), [], 'other worlds see nothing');
  release1(); await first;
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(askingIn('w1').map((a) => [a.accountId, a.state]), [['gm1', 'answering']]);
  release2(); await second; await bg;
  assert.deepEqual(askingIn('w1'), []);
});
