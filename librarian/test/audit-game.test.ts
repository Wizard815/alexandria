// Game-table edges: approvals and reverts keep the right things, the session calendar, numbered map stops, and
// damage typed on the sheet. Turn order and undo are in combat-rules.test.ts, coin in audit-money.test.ts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, type Kit } from './audit-kit.ts';

let k: Kit;
before(async () => { k = await boot({ settings: { playerChangesNeedApproval: true } }); });
after(() => k?.close());

const items = async (who: string) => (await k.ok('GET', k.w(`/inventory?owner=${k.ID[who]}`), k.T.gm)).items as any[];
const approvals = () => k.ok('GET', k.w('/approvals'), k.T.gm);

test('AuditGame_Approve: what the GM changed on a waiting item stays when it is approved', async () => {
  const p = await k.ok('POST', k.w('/inventory'), k.T.jess, { name: 'Odd ring', qty: 5 });
  await k.ok('PATCH', k.w(`/inventory/${p.id}`), k.T.gm, { qty: 1, gmNote: 'cursed', quiet: true });
  const ch = (await approvals()).items.find((x: any) => x.item_id === p.id);
  assert.equal(ch.after.qty, 1, 'the list shows the item as it is now');
  await k.ok('POST', k.w(`/approvals/${ch.id}`), k.T.gm, { action: 'approve' });
  const it = (await items('jess')).find((x) => x.id === p.id);
  assert.deepEqual([it.status, it.qty, it.gm_note], ['approved', 1, 'cursed']);
});

test('AuditGame_Approve: deleting a waiting item closes its request', async () => {
  const p = await k.ok('POST', k.w('/inventory'), k.T.jess, { name: 'Cloud in a jar' });
  await k.ok('DELETE', k.w(`/inventory/${p.id}?quiet=1`), k.T.gm);
  assert.ok(!(await approvals()).items.some((x: any) => x.item_id === p.id));
});

test('AuditGame_Transfers: an odd limit is not a server error', async () => {
  for (const n of ['1.5', '-3', 'x']) assert.equal((await k.call('GET', k.w(`/inventory/transfers?limit=${n}`), k.T.jess)).status, 200);
});

test('AuditGame_Calendar: a bad new time leaves the ask to reschedule open', async () => {
  const s = await k.ok('POST', k.w('/calendar'), k.T.gm, { title: 'Session', startsAt: '2027-01-01T18:00:00Z', endsAt: '2027-01-01T21:00:00Z' });
  const ask = await k.ok('POST', k.w(`/calendar/${s.id}/reschedule`), k.T.jess, { reason: 'Away' });
  assert.equal((await k.call('POST', k.w(`/calendar/${s.id}/reschedule/${ask.id}`), k.T.gm, { status: 'accepted', moveTo: 'next week' })).status, 400);
  const open = (await k.ok('GET', k.w('/calendar?from=2026-12-01&to=2027-02-01'), k.T.gm))[0].reschedules;
  assert.deepEqual(open.map((x: any) => x.id), [ask.id]);
});

test('AuditGame_Map: a new stop never repeats a number after one is erased', async () => {
  const stop = async () => k.ok('POST', k.w('/map/world/marks'), k.T.gm, { kind: 'stop', x: 10, y: 10 });
  const one = await stop();
  assert.equal((await stop()).data.n, 2);
  await k.ok('DELETE', k.w(`/map/world/marks/${one.id}`), k.T.gm);
  assert.equal((await stop()).data.n, 3);
});

test('AuditGame_Sheet: damage typed on the sheet asks for the concentration save, and dropping ends the spell', async () => {
  const { id } = await k.ok('POST', k.w('/live/combatants'), k.T.gm, { name: 'jess', accountId: k.ID.jess, initiative: 9, hp: 40, maxHp: 40, concentration: 'Bless' });
  const row = async () => (await k.ok('GET', k.w('/live/combat'), k.T.gm)).combatants.find((x: any) => x.id === id);
  const hit = await k.ok('POST', k.w('/sheet/me/vitals'), k.T.jess, { damage: 24 });
  assert.match(hit.notes.join(' '), /save DC 12 .*Bless/);
  assert.deepEqual((await row()).concentration, { spell: 'Bless', dc: 12 });
  await k.ok('POST', k.w('/sheet/me/vitals'), k.T.jess, { hp: 0 });
  assert.equal((await row()).concentration, null);
});
