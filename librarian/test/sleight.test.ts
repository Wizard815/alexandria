// Sleight of hand: a player's secret move in or out of the party stash or pouch.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { boot, type Kit } from './audit-kit.ts';

let k: Kit;
before(async () => { k = await boot(); await k.ok('POST', k.w('/live/ledger'), k.T.gm, { owner: 'party', amountCp: 500, note: 'loot' }); });
after(() => k?.close());
const list = async (who: string) => (await k.ok('GET', k.w('/inventory/transfers'), k.T[who])).transfers as any[];

test('Sleight_PocketUnseen: a high roll takes from the stash with only the GM and the mover knowing', async () => {
  const gem = await k.ok('POST', k.w('/inventory'), k.T.gm, { owner: 'party', name: 'Ruby', qty: 3 });
  const r = await k.ok('POST', k.w(`/inventory/${gem.id}/move`), k.T.jess, { to: 'me', qty: 1, sleight: { d20: 20 } });
  assert.equal(r.sleight.d20, 20);
  assert.ok(r.sleight.total >= 20);
  const mine = (await list('jess')).find((t) => t.item_name === 'Ruby');
  assert.ok(mine?.secret && mine.sleight.total >= 20, 'the mover sees their roll');
  assert.ok(!(await list('tom')).some((t) => t.item_name === 'Ruby'), 'tom never sees it');
  const gm = (await list('gm')).find((t) => t.item_name === 'Ruby');
  assert.deepEqual(gm.noticedBy, []);
  assert.equal(gm.sleight.d20, 20);
  // The stash row left behind names nobody.
  const left = (await k.ok('GET', k.w('/inventory?owner=party'), k.T.tom)).items.find((i: any) => i.name === 'Ruby');
  assert.equal(left.qty, 2);
  assert.equal(left.updated_by, '');
});

test('Sleight_Noticed: a low roll is seen by players whose passive Perception beats it', async () => {
  const r = await k.ok('POST', k.w('/inventory/coin/transfer'), k.T.jess, { from: 'party', to: 'me', amountCp: 50, sleight: { d20: 1 } });
  assert.ok(r.sleight.total <= 6);
  const seen = (await list('tom')).find((t) => t.kind === 'coin' && t.amount_cp === 50);
  assert.ok(seen, 'tom noticed');
  assert.equal(seen.noticed, true);
  assert.equal(seen.sleight, undefined, 'only the mover and GM see the roll');
  const gm = (await list('gm')).find((t) => t.kind === 'coin' && t.amount_cp === 50);
  assert.deepEqual(gm.noticedBy, ['tom']);
  // The pouch's own line does not name jess.
  const pouch = await k.ok('GET', k.w('/live'), k.T.tom);
  const line = (pouch.purse.recent as any[]).find((x) => x.amount_cp === -50);
  assert.ok(line && !/jess/i.test(line.note), `pouch line: ${line?.note}`);
});

test('Sleight_Limits: only players, only on the party stash, and the d20 must be a face', async () => {
  const it = await k.ok('POST', k.w('/inventory'), k.T.gm, { owner: k.ID.jess, name: 'Note', qty: 1, reason: 'given' });
  assert.equal((await k.call('POST', k.w(`/inventory/${it.id}/move`), k.T.jess, { to: k.ID.tom, sleight: {} })).status, 400, 'player to player');
  assert.equal((await k.call('POST', k.w(`/inventory/${it.id}/move`), k.T.jess, { to: 'party', sleight: { d20: 25 } })).status, 400);
  const p = await k.ok('POST', k.w('/inventory'), k.T.gm, { owner: 'party', name: 'Lamp', qty: 1 });
  assert.equal((await k.call('POST', k.w(`/inventory/${p.id}/move`), k.T.gm, { to: k.ID.tom, sleight: {} })).status, 400, 'GM uses quiet');
  // Rolled on the server when no face is given.
  const r = await k.ok('POST', k.w(`/inventory/${it.id}/move`), k.T.jess, { to: 'party', sleight: {} });
  assert.ok(r.sleight.d20 >= 1 && r.sleight.d20 <= 20);
  // A plain move is still public.
  const q = await k.ok('POST', k.w('/inventory'), k.T.gm, { owner: 'party', name: 'Rope', qty: 1 });
  await k.ok('POST', k.w(`/inventory/${q.id}/move`), k.T.jess, { to: 'me' });
  assert.ok((await list('tom')).some((t) => t.item_name === 'Rope' && !t.secret));
});
