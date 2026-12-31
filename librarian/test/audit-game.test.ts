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

test('AuditGame_Sheet: damage typed on the sheet asks for the concentration save, and dropping ends the spell', async () => {
  const { id } = await k.ok('POST', k.w('/live/combatants'), k.T.gm, { name: 'jess', accountId: k.ID.jess, initiative: 9, hp: 40, maxHp: 40, concentration: 'Bless' });
  const row = async () => (await k.ok('GET', k.w('/live/combat'), k.T.gm)).combatants.find((x: any) => x.id === id);
  const hit = await k.ok('POST', k.w('/sheet/me/vitals'), k.T.jess, { damage: 24 });
  assert.match(hit.notes.join(' '), /save DC 12 .*Bless/);
  assert.deepEqual((await row()).concentration, { spell: 'Bless', dc: 12 });
  await k.ok('POST', k.w('/sheet/me/vitals'), k.T.jess, { hp: 0 });
  assert.equal((await row()).concentration, null);
});
