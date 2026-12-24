// Encounter dry run (features/dryrun): XP difficulty against the party's budget and quick simulated fights, from a
// list or from the combat tracker, only while the GM-only house rule is on.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { crForHp, difficulty, foesFrom, pcFrom, simulate } from '../src/features/dryrun/sim.ts';

let base = '';
let server: any;
let tmp = '';
const T: Record<string, string> = {};
let W = '';

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => { const r = await call(method, url, token, body); assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-dryrun-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Dryford', gmAccountId: gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' })).token;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// A fixed sequence so the odds are the same every run.
const seeded = (seed = 7) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

test('TestDryRun_DifficultyAndOddsMoveTheRightWay', () => {
  const party = [1, 2, 3, 4].map(() => pcFrom({ level: 3 }, 0));
  assert.equal(party[0].hp, 24);
  const easy = foesFrom([{ name: 'Goblin', cr: 0.25, count: 2 }]);
  const brutal = foesFrom([{ name: 'Ogre', cr: 2, count: 4 }]);
  assert.equal(easy.length, 2);
  assert.equal(brutal[3].name, 'Ogre 4');
  assert.equal(difficulty(party, easy).label, 'trivial');
  assert.equal(difficulty(party, brutal).label, 'over the top');
  assert.equal(difficulty(party, foesFrom([{ cr: 2, count: 2 }])).label, 'moderate');
  const a = simulate(party, easy, 400, seeded());
  const b = simulate(party, brutal, 400, seeded());
  assert.ok(a.win > 95, `easy fight won ${a.win}%`);
  assert.ok(b.win < a.win && b.wipe > a.wipe && b.anyDown > a.anyDown, `brutal is worse: ${JSON.stringify(b)}`);
  assert.equal(crForHp(55), 1);
});

test('TestDryRun_RouteNeedsTheRuleAndReadsTheTracker', async () => {
  const D = `/api/worlds/${W}/dryrun`;
  assert.equal((await call('POST', D, T.gm, { party: [{ level: 3 }], foes: [{ cr: 1 }] })).status, 409, 'off until the GM turns it on');
  await ok('PUT', `/api/worlds/${W}/mods/encounter-dry-run/enabled`, T.gm, { on: true });
  assert.equal((await call('POST', D, T.jess, { party: [{ level: 3 }], foes: [{ cr: 1 }] })).status, 403, 'GM only');
  const listed = await ok('POST', D, T.gm, { party: [{ level: 5 }, { level: 5 }], foes: [{ name: 'Wolf', cr: '1/4', count: 3 }], runs: 200 });
  assert.equal(listed.foes.length, 3);
  assert.equal(listed.sim.runs, 200);
  assert.match(listed.says, /^Looks (trivial|low)/);
  await ok('POST', `/api/worlds/${W}/live/combatants`, T.gm, { name: 'Troll', monster: true, initiative: 5, hp: 84, maxHp: 84 });
  const tracked = await ok('POST', D, T.gm, { fromCombat: true });
  assert.equal(tracked.party[0].name, 'Jessamine', 'no character in the fight: every player');
  assert.equal(tracked.foes[0].hp, 84);
});
