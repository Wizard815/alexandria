// Skills and bonuses on the sheet: every d20 bonus built from ability scores and proficiency, the Stats module's typed
// numbers, item bonuses that count only while carried, condition bonuses and the 5e conditions' own effects, GM edits
// (players may only mark proficiencies), and the initiative and passive checks reading the same numbers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { conditionRules, rowFor, explain } from '../src/features/sheet/bonuses.ts';
import { pcModifier } from '../src/features/initiative/index.ts';
import { passiveOf } from '../src/routes/quick.ts';

let base = '', server: any, tmp = '', deps: any, W = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const A = (p: string) => `/api/worlds/${W}${p}`;
const line = (s: any, key: string) => s.lines.find((l: any) => l.key === key);

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-bonus-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Bonusholm', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', A('/invites'), T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name });
    T[name] = j.token; ID[name] = j.account.id;
  }
  await ok('PUT', A(`/spells/characters/${ID.jess}`), T.gm, { level: 5, abilities: { str: 8, dex: 16, con: 12, int: 14, wis: 12, cha: 10 } });
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('Bonuses_RowFor: names a player or a check uses', () => {
  assert.equal(rowFor('Arcana')?.key, 'arcana');
  assert.equal(rowFor('DEX save')?.key, 'save:dex');
  assert.equal(rowFor('Wisdom saving throw')?.key, 'save:wis');
  assert.equal(rowFor('Strength (Athletics)')?.key, 'athletics');
  assert.equal(rowFor('Sleight of hand')?.key, 'sleight-of-hand');
  assert.equal(rowFor('init')?.key, 'initiative');
  assert.equal(rowFor('Dexterity')?.key, 'dex');
  assert.equal(rowFor('flying'), null);
});

test('Bonuses_ConditionRules: 2024 and 2014 exhaustion, poisoned, paralyzed', () => {
  assert.deepEqual(conditionRules(['Exhaustion 2'], '2024').map((x) => [x.target, x.amount]), [['all', -4]]);
  assert.deepEqual(conditionRules(['Exhaustion 3'], '2014').map((x) => [x.target, x.roll]), [['checks', 'dis'], ['saves', 'dis']]);
  assert.deepEqual(conditionRules(['Poisoned'], '2024').map((x) => x.roll), ['dis']);
  assert.deepEqual(conditionRules(['Stunned'], '2024').map((x) => [x.target, x.roll]), [['save:str', 'fail'], ['save:dex', 'fail']]);
});

test('Bonuses_FromScoresAndMarks: ability + proficiency, the player marks, the GM marks expertise', async () => {
  let s = await ok('GET', A('/sheet/me/bonuses'), T.jess);
  assert.equal(s.proficiency, 3);
  assert.equal(line(s, 'stealth').total, 3);
  assert.equal(line(s, 'arcana').total, 2);
  assert.equal(line(s, 'perception').passive, 11);
  assert.equal(s.canMark, true);
  assert.equal(s.canBonus, false);
  s = await ok('POST', A('/sheet/me/proficiency'), T.jess, { key: 'Stealth', mark: 'prof' });
  assert.equal(line(s, 'stealth').total, 6);
  s = await ok('POST', A(`/sheet/${ID.jess}/proficiency`), T.gm, { key: 'stealth', mark: 'expert' });
  assert.equal(line(s, 'stealth').total, 9);
  assert.equal(line(s, 'stealth').markFrom, 'gm');
  // Tom cannot touch Jess's sheet.
  assert.equal((await call('POST', A(`/sheet/${ID.jess}/proficiency`), T.tom, { key: 'stealth', mark: 'none' })).status, 404);
  assert.equal((await call('GET', A(`/sheet/${ID.jess}/bonuses`), T.tom)).status, 404);
  const log = await ok('GET', A('/sheet/log'), T.jess);
  assert.ok(log.log.some((x: any) => x.kind === 'bonus' && /Stealth: proficient → expertise/.test(x.note)));
});

test('Bonuses_ItemsEffectsConditions: item counts while carried, condition while had, GM only adds', async () => {
  const item = await ok('POST', A('/inventory'), T.gm, { owner: ID.jess, name: 'Cloak of Elvenkind', qty: 1, reason: 'loot' });
  const itemId = item.item?.id ?? item.id;
  assert.equal((await call('POST', A('/sheet/me/bonuses'), T.jess, { target: 'stealth', amount: 5 })).status, 403);
  let s = await ok('POST', A(`/sheet/${ID.jess}/bonuses`), T.gm, { target: 'Stealth', amount: 0, roll: 'adv', source: 'item', itemId });
  assert.equal(line(s, 'stealth').roll, 'adv');
  assert.equal(line(s, 'stealth').passive, 10 + 9 + 5);
  s = await ok('POST', A(`/sheet/${ID.jess}/bonuses`), T.gm, { target: 'all', amount: 1, source: 'effect', label: 'Bless-ish', note: 'until the end of the fight' });
  assert.equal(line(s, 'save:wis').total, 2);
  assert.equal(line(s, 'initiative').total, 4);
  s = await ok('POST', A(`/sheet/${ID.jess}/bonuses`), T.gm, { target: 'perception', amount: -2, source: 'condition', condition: 'Deafened' });
  assert.equal(line(s, 'perception').total, 2, 'the Deafened bonus waits for the condition');
  assert.ok(s.bonuses.some((b: any) => !b.active && /Deafened/.test(b.why)));
  await ok('POST', A(`/sheet/${ID.jess}/vitals`), T.gm, { conditions: ['Deafened', 'Exhaustion 1'] });
  s = await ok('GET', A(`/sheet/${ID.jess}/bonuses?text=1`), T.gm);
  // WIS +1, Bless-ish +1, Deafened -2, Exhaustion -2.
  assert.equal(line(s, 'perception').total, -2);
  assert.match(s.text, /Exhaustion 1: -2 on every d20 test/);
  assert.match(s.text, /- Perception -2 \(Wisdom 12 \+1, Deafened \(fails any check that needs hearing\), Exhaustion 1 -2, Bless-ish \+1 \(until the end of the fight\), Deafened -2\)/);
  assert.doesNotMatch(s.text, /- Arcana/);
  assert.match(explain(line(s, 'stealth')), /Cloak of Elvenkind \(advantage\)/);
  // The roll helpers read the same numbers.
  assert.equal(pcModifier(deps.db, W, ID.jess), 3 + 1 - 2);
  assert.equal(passiveOf(deps.db, W, ID.jess, 'Perception'), 10 - 2);
  // Gave the cloak away: its advantage stops.
  await ok('DELETE', A(`/inventory/${itemId}`), T.gm, { reason: 'traded' }).catch(async () => ok('POST', A(`/inventory/${itemId}/remove`), T.gm, { reason: 'traded' }));
  s = await ok('GET', A(`/sheet/${ID.jess}/bonuses`), T.gm);
  assert.equal(line(s, 'stealth').roll, null);
  const gone = s.bonuses.find((b: any) => b.source === 'item');
  assert.equal(gone.active, false);
  s = await ok('DELETE', A(`/sheet/${ID.jess}/bonuses/${gone.id}`), T.gm);
  assert.ok(!s.bonuses.some((b: any) => b.id === gone.id));
});

test('Bonuses_TypedStatsAndSet: a typed Stats row is the base, a GM set replaces it', async () => {
  await ok('PUT', A('/sheet/me/modules'), T.tom, { modules: [{ id: 'stats', type: 'stats', title: 'Stats', data: { entries: [{ id: 'a', label: 'Arcana', value: '+7' }, { id: 'b', label: 'Passive Perception', value: '14' }, { id: 'c', label: 'Initiative', value: '+2' }] } }] });
  let s = await ok('GET', A('/sheet/me/bonuses'), T.tom);
  assert.equal(line(s, 'arcana').total, 7);
  assert.equal(line(s, 'perception').passive, 14);
  assert.equal(line(s, 'initiative').total, 2);
  assert.equal(line(s, 'stealth').total, null, 'no scores and nothing typed: unknown');
  s = await ok('POST', A(`/sheet/${ID.tom}/bonuses`), T.gm, { target: 'arcana', amount: 4, mode: 'set', label: 'GM ruling' });
  assert.equal(line(s, 'arcana').total, 4);
  assert.equal((await call('POST', A(`/sheet/${ID.tom}/bonuses`), T.gm, { target: 'flying', amount: 1 })).status, 400);
});
