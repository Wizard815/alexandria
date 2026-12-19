// Presence on /live: a check-in has to stay fresh, so a closed tab does not
// leave a phantom person (and a phantom table chat session) behind.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { EventTap } from './security-kit.ts';
import { boot, type Kit } from './audit-kit.ts';
import { run } from '../src/core/db.ts';
import { PRESENCE_TTL_MS } from '../src/core/presence.ts';

let k: Kit;
before(async () => { k = await boot(); });
after(() => k?.close());
const settle = () => new Promise((r) => setTimeout(r, 150));
const age = (accountId: string) => run(k.deps.db, 'UPDATE presence SET at = ? WHERE world_id = ? AND account_id = ?', new Date(Date.now() - PRESENCE_TTL_MS - 60_000).toISOString(), k.W, accountId);
const here = async () => ((await k.ok('GET', k.w('/live'), k.T.gm)).here as any[]).map((h) => h.account_id).sort();
const glanceHere = async () => (await k.ok('GET', k.w('/glance'), k.T.gm)).session?.here;

test('TestPresence_StaleCheckInIsDropped', async () => {
  await k.ok('PUT', k.w('/live/presence'), k.T.jess, { location: 'At the table' });
  await k.ok('PUT', k.w('/live/presence'), k.T.tom, { location: 'Discord' });
  assert.deepEqual(await here(), [k.ID.jess, k.ID.tom].sort());
  // Jess closed her tab long ago: nothing refreshed her check-in.
  age(k.ID.jess);
  const tap = new EventTap(k.base + k.w('/events'), k.T.gm);
  await settle();
  assert.deepEqual(await here(), [k.ID.tom]);
  await settle();
  await tap.close();
  assert.ok(tap.text.includes(`"accountId":"${k.ID.jess}","location":null`), 'viewers are told the phantom left');
  // Checking in again brings her back.
  await k.ok('PUT', k.w('/live/presence'), k.T.jess, { location: 'Back' });
  assert.deepEqual(await here(), [k.ID.jess, k.ID.tom].sort());
  await k.ok('DELETE', k.w('/live/presence/all'), k.T.gm);
});

test('TestPresence_OpenStreamKeepsCheckInFresh', async () => {
  await k.ok('PUT', k.w('/live/presence'), k.T.jess, { location: 'At the table' });
  age(k.ID.jess);
  // Her tab is still open: the stream refreshes the check-in (on open and on every ping).
  const tap = new EventTap(k.base + k.w('/events'), k.T.jess);
  await settle();
  assert.deepEqual(await here(), [k.ID.jess]);
  await tap.close();
  // Tab closed: no more pings, so once it goes stale it is gone.
  age(k.ID.jess);
  assert.deepEqual(await here(), []);
});

test('TestPresence_StaleRowsDoNotCountElsewhere', async () => {
  await k.ok('PUT', k.w('/live/presence'), k.T.tom, { location: 'Discord' });
  age(k.ID.tom);
  const g = await glanceHere();
  assert.equal(g, 0, 'the glance does not count a stale check-in');
  // A stale check-in never starts or keeps a table chat session.
  assert.equal((await k.ok('GET', k.w('/sessionchat/current'), k.T.gm)).session, null);
});
