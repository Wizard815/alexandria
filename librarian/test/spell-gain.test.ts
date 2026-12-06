// Players gain and import spells by themselves (features/spells/gain.ts, changes.ts): spell picks per level up to a
// cap (any spell or only open ones on the tree; learned at once or a study with a head start), imports from the
// Character module, a pasted list or a handwritten page, edits the GM approves or denies, and the GM's per-player
// "Can edit freely" switch and bonus picks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { run } from '../src/core/db.ts';
import { checkPicks, matchNames, namesIn, pickBudget, pickCap, DEFAULT_PICKS } from '../src/features/spells/gain.ts';
import { srd } from '../src/features/spells/store.ts';

let base = '';
let server: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const SP = () => `/api/worlds/${W}/spells`;

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, text };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const settings = (patch: Record<string, unknown>) => ok('PATCH', `/api/worlds/${W}/settings`, T.gm, patch);
const known = async (who: string) => (await ok('GET', `${SP()}/characters/${ID[who]}`, T.gm)).known.map((s: any) => s.name).sort();

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-spellgain-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Pickford', gmAccountId: ID.gm })).id;
  for (const name of ['ann', 'bo']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name });
    T[name] = j.token;
    ID[name] = j.account.id;
  }
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// ---- pure parts --------------------------------------------------------------------------------------

test('SpellGain: names come out of lists, copied sheets and transcribed pages', () => {
  const text = `SPELLS
Cantrips: Fire Bolt, Mage Hand
1st Level: Magic Missile (PHB 257), Shield
- [x] Detect Magic (R)
☐ Tasha's Hideous Laughter
3. Fireball   3rd   Evocation
Misty Step [?]
Spell slots: 4 3 2`;
  const names = namesIn(text);
  for (const n of ['Fire Bolt', 'Mage Hand', 'Magic Missile', 'Shield', 'Detect Magic', "Tasha's Hideous Laughter", 'Fireball', 'Misty Step']) assert.ok(names.includes(n), `${n} in ${JSON.stringify(names)}`);
  assert.ok(!names.some((n) => /slot|^spells$|^cantrips$/i.test(n)), 'headings and slots go');
  const { matched, unmatched } = matchNames([...names, 'Firebal', 'Magik Misile', 'Bigby Smash'], srd().spells);
  const got = matched.map((m) => m.spell.name);
  for (const n of ['Fire Bolt', 'Mage Hand', 'Magic Missile', 'Shield', 'Detect Magic', 'Hideous Laughter', 'Fireball', 'Misty Step']) assert.ok(got.includes(n), `${n} matched`);
  assert.equal(got.filter((n) => n === 'Fireball').length, 1, 'a close spelling of a matched spell is not added twice');
  assert.ok(matched.find((m) => m.written === 'Magik Misile') === undefined || matched.find((m) => m.written === 'Magik Misile')!.close);
  assert.ok(unmatched.includes('Bigby Smash'));
});

test('SpellGain: the pick budget, the cap and the settings check', () => {
  const p = { ...DEFAULT_PICKS, on: true };
  const b = pickBudget(p, 5, { freeEdit: false, bonusPicks: 1, bonusCantrips: 0 }, { spells: 3, cantrips: 1 }, { spells: 1, cantrips: 0 });
  assert.deepEqual(b.spells, { total: 2 + 4 + 1, used: 3, pending: 1, left: 3 });
  assert.deepEqual(b.cantrips, { total: 2, used: 1, pending: 0, left: 1 });
  assert.equal(pickCap(p, 2, 3), 2);
  assert.equal(pickCap(p, null, 5), 3, 'no castable table: a full caster\'s');
  assert.equal(pickCap({ ...p, cap: 1 }, 5, 9), 1);
  assert.throws(() => checkPicks({ cap: 10 }));
  assert.throws(() => checkPicks({ from: 'shop' }));
  assert.throws(() => checkPicks({ sneaky: 1 }));
  checkPicks({ on: true, cap: 'castable', mode: 'study', headStart: 0.25 });
});

// ---- picks -------------------------------------------------------------------------------------------

test('SpellGain: players pick spells up to the cap, learned at once or by the GM', async () => {
  assert.equal((await call('POST', `${SP()}/picks`, T.ann, { spellId: 'srd:shield' })).status, 403, 'off by default');
  await settings({ spellPicks: { on: true, first: 1, perLevel: 1, cantrips: 1, cap: 1 } });
  await ok('PUT', `${SP()}/characters/me`, T.ann, { level: 2, class: 'Wizard' });
  let g = await ok('GET', `${SP()}/gain`, T.ann);
  assert.equal(g.picks.spells.left, 2);
  assert.equal(g.picks.cantrips.left, 1);
  assert.ok(g.options.every((s: any) => s.level <= 1));
  assert.ok(g.options.some((s: any) => s.name === 'Shield'));
  assert.equal((await call('POST', `${SP()}/picks`, T.ann, { spellId: 'srd:fireball' })).status, 409, 'over the cap');
  const one = await ok('POST', `${SP()}/picks`, T.ann, { spellId: 'Shield' });
  assert.equal(one.status, 'approved');
  await ok('POST', `${SP()}/picks`, T.ann, { spellId: 'srd:fire-bolt' });
  assert.equal((await call('POST', `${SP()}/picks`, T.ann, { spellId: 'srd:light' })).status, 409, 'no cantrip picks left');
  assert.deepEqual(await known('ann'), ['Fire Bolt', 'Shield']);
  // The GM wants to see picks first.
  await settings({ spellPicks: { on: true, first: 1, perLevel: 1, cantrips: 1, cap: 1, approval: 'gm' } });
  const req = await ok('POST', `${SP()}/picks`, T.ann, { spellId: 'srd:magic-missile' });
  assert.equal(req.status, 'pending');
  g = await ok('GET', `${SP()}/gain`, T.ann);
  assert.equal(g.picks.spells.left, 0, 'a waiting pick counts');
  assert.equal((await call('POST', `${SP()}/changes/${req.id}/approve`, T.ann)).status, 403);
  await ok('POST', `${SP()}/changes/${req.id}/reject`, T.gm, { reason: 'not yet' });
  g = await ok('GET', `${SP()}/gain`, T.ann);
  assert.equal(g.picks.spells.left, 1, 'a denied pick comes back');
  // A bonus pick from the GM.
  await ok('PUT', `${SP()}/characters/${ID.ann}/rights`, T.gm, { bonusCantrips: 1 });
  assert.equal((await ok('GET', `${SP()}/gain`, T.ann)).picks.cantrips.left, 1);
  assert.equal((await call('PUT', `${SP()}/characters/${ID.ann}/rights`, T.ann, { freeEdit: true })).status, 403);
});

test('SpellGain: a pick can start a study with a head start, and tree-only picks need an open spell', async () => {
  await settings({ spellRulesOn: true, spellPicks: { on: true, first: 3, cantrips: 3, cap: 'castable', mode: 'study', headStart: 0.5, from: 'tree' } });
  await ok('PUT', `${SP()}/characters/me`, T.bo, { level: 3, class: 'Wizard', abilities: { int: 16 } });
  const g = await ok('GET', `${SP()}/gain`, T.bo);
  assert.equal(g.picks.mode, 'study');
  const tree = await ok('GET', `${SP()}/tree?compact=1&status=learn&limit=500`, T.bo);
  const open = new Set(tree.spells.map((s: any) => s.id));
  assert.ok(g.options.length > 0 && g.options.every((s: any) => open.has(s.id)), 'tree picks are the open ones');
  const shut = (await ok('GET', `${SP()}/tree?compact=1&status=dark,locked&limit=500`, T.bo)).spells.find((s: any) => s.level <= g.picks.cap);
  if (shut) assert.equal((await call('POST', `${SP()}/picks`, T.bo, { spellId: shut.id })).status, 409);
  const pick = g.options[0];
  await ok('POST', `${SP()}/picks`, T.bo, { spellId: pick.id });
  const st = (await ok('GET', `${SP()}/study`, T.bo)).studies.find((s: any) => s.spellId === pick.id);
  assert.ok(st, 'a study started');
  assert.equal(st.banked, Math.min(st.needed, Math.round(st.needed * 0.5)));
  assert.ok(!(await known('bo')).includes(pick.name), 'not known until the study is done');
  await settings({ spellRulesOn: false, spellPicks: { on: false } });
});

// ---- imports and edits --------------------------------------------------------------------------------

test('SpellGain: imports from a list, the Character module and a handwritten page go to the GM to approve', async () => {
  await settings({ spellPlayerEdits: 'approve' });
  // A pasted list from any other sheet.
  const pv = await ok('POST', `${SP()}/changes/preview`, T.bo, { source: 'list', text: 'Cantrips: Light, Prestidigitation\n1st: Sleep, Charm Persn\nSecret Homebrew Bolt' });
  assert.deepEqual(pv.matched.map((m: any) => m.name).sort(), ['Charm Person', 'Light', 'Prestidigitation', 'Sleep']);
  assert.ok(pv.matched.find((m: any) => m.name === 'Charm Person').close);
  assert.deepEqual(pv.unmatched, ['Secret Homebrew Bolt']);
  assert.equal(pv.edits, 'approve');
  const req = await ok('POST', `${SP()}/changes`, T.bo, { kind: 'import', source: 'list', add: pv.matched.map((m: any) => m.id), unmatched: pv.unmatched });
  assert.equal(req.status, 'pending');
  const gmList = await ok('GET', `${SP()}/changes?status=pending`, T.gm);
  assert.ok(gmList.changes.some((c: any) => c.id === req.id && c.unmatched[0] === 'Secret Homebrew Bolt'));
  assert.equal((await ok('GET', `${SP()}/changes`, T.ann)).changes.some((c: any) => c.id === req.id), false, 'other players do not see it');
  // The GM approves only some of it.
  await ok('POST', `${SP()}/changes/${req.id}/approve`, T.gm, { spellIds: ['srd:light', 'srd:sleep'] });
  assert.deepEqual(await known('bo'), ['Light', 'Sleep']);

  // A hidden homebrew spell is never matched for a player (that would say it exists).
  await ok('POST', SP() + '/s', T.gm, { name: 'Gloom Lance', level: 1, school: 'Necromancy', text: 'Hidden.' });
  const hid = await ok('POST', `${SP()}/changes/preview`, T.bo, { source: 'list', text: 'Gloom Lance' });
  assert.equal(hid.matched.length, 0);
  assert.equal((await ok('POST', `${SP()}/changes/preview`, T.gm, { accountId: ID.bo, source: 'list', text: 'Gloom Lance' })).matched.length, 1);

  // The Character module (the 5e sheet import fills it).
  assert.equal((await call('POST', `${SP()}/changes/preview`, T.ann, { source: 'sheet' })).status, 409);
  run(deps.db, `INSERT INTO sheets (world_id, account_id, conditions, modules, updated_at) VALUES (?, ?, '[]', ?, ?) ON CONFLICT (world_id, account_id) DO UPDATE SET modules = excluded.modules`,
    W, ID.ann, JSON.stringify([{ id: 'character', type: 'character', title: 'Character', data: { spells: [{ name: 'Shield', level: 1 }, { name: 'Misty Step', level: 2 }] } }]), new Date().toISOString());
  const sh = await ok('POST', `${SP()}/changes/preview`, T.ann, { source: 'sheet' });
  assert.deepEqual(sh.matched.map((m: any) => [m.name, m.known]), [['Shield', true], ['Misty Step', false]]);

  // A handwritten page Oracle read (handwriting intake on).
  await settings({ handwritingOn: true });
  const now = new Date().toISOString();
  run(deps.db, "INSERT INTO handwriting_docs (id, world_id, owner_id, gm, title, kind, version, share, created_at, updated_at) VALUES ('hwd_ann', ?, ?, 0, 'Spellbook', 'photo', 1, 'me', ?, ?)", W, ID.ann, now, now);
  run(deps.db, "INSERT INTO handwriting_pages (id, doc_id, world_id, version, n, hash, status, text) VALUES ('hwp_1', 'hwd_ann', ?, 1, 1, 'h', 'done', ?)", W, 'My spells\n- Thunderwave\n- Burning Hands');
  const pp = await ok('POST', `${SP()}/changes/preview`, T.ann, { source: 'paper', docId: 'hwd_ann' });
  assert.deepEqual(pp.matched.map((m: any) => m.name).sort(), ['Burning Hands', 'Thunderwave']);
  assert.equal((await call('POST', `${SP()}/changes/preview`, T.bo, { source: 'paper', docId: 'hwd_ann' })).status, 404, "another player's page");
});

test('SpellGain: edits are off, need the GM, or free; the GM lets one player edit freely', async () => {
  // Removing a spell is an edit too; the player can take it back while it waits.
  const rm = await ok('POST', `${SP()}/changes`, T.bo, { kind: 'edit', remove: ['srd:light'] });
  assert.equal(rm.status, 'pending');
  await ok('POST', `${SP()}/changes/${rm.id}/cancel`, T.bo);
  assert.deepEqual(await known('bo'), ['Light', 'Sleep']);
  // Free for this player only.
  await ok('PUT', `${SP()}/characters/${ID.bo}/rights`, T.gm, { freeEdit: true });
  const free = await ok('POST', `${SP()}/changes`, T.bo, { kind: 'edit', add: ['srd:shield'], remove: ['srd:light'] });
  assert.equal(free.status, 'approved');
  assert.deepEqual(await known('bo'), ['Shield', 'Sleep']);
  assert.equal((await ok('POST', `${SP()}/changes`, T.ann, { kind: 'edit', add: ['srd:light'] })).status, 'pending', 'ann still asks');
  // Off for the world: the free player keeps their switch, others are stopped.
  await settings({ spellPlayerEdits: 'off' });
  assert.equal((await call('POST', `${SP()}/changes`, T.ann, { kind: 'edit', add: ['srd:sleep'] })).status, 403);
  assert.equal((await call('POST', `${SP()}/changes/preview`, T.ann, { source: 'list', text: 'Sleep' })).status, 403);
  assert.equal((await ok('POST', `${SP()}/changes`, T.bo, { kind: 'edit', add: ['srd:light'] })).status, 'approved');
  // Free for everyone.
  await settings({ spellPlayerEdits: 'free' });
  assert.equal((await ok('POST', `${SP()}/changes`, T.ann, { kind: 'edit', add: ['srd:sleep'] })).status, 'approved');
  // Every change is in the spell log.
  const log = await ok('GET', `${SP()}/log?accountId=${ID.bo}`, T.gm);
  assert.ok(JSON.stringify(log).includes('Removed (an edit): Light'));
});

test('SpellGain: in trial mode a change works at once; keep holds it, deny takes it back', async () => {
  await settings({ spellPlayerEdits: 'trial' });
  await ok('PUT', `${SP()}/characters/${ID.bo}/rights`, T.gm, { freeEdit: false });
  const before = await known('bo');
  assert.ok(before.includes('Shield') && !before.includes('Feather Fall'));
  // Usable now, still waiting for the GM.
  const t = await ok('POST', `${SP()}/changes`, T.bo, { kind: 'import', source: 'manual', add: ['srd:feather-fall', 'srd:mage-armor'], remove: ['srd:shield'] });
  assert.equal(t.status, 'pending');
  assert.equal(t.applied, true);
  let now = await known('bo');
  assert.ok(now.includes('Feather Fall') && now.includes('Mage Armor') && !now.includes('Shield'), 'applied at once');
  // The GM keeps Feather Fall only: Mage Armor goes away, Shield comes back.
  await ok('POST', `${SP()}/changes/${t.id}/approve`, T.gm, { spellIds: ['srd:feather-fall'] });
  now = await known('bo');
  assert.ok(now.includes('Feather Fall') && !now.includes('Mage Armor') && now.includes('Shield'));
  // Deny takes it all back.
  const d = await ok('POST', `${SP()}/changes`, T.bo, { kind: 'edit', add: ['srd:mage-armor'], remove: ['srd:feather-fall'] });
  assert.ok((await known('bo')).includes('Mage Armor'));
  await ok('POST', `${SP()}/changes/${d.id}/reject`, T.gm, { reason: 'Not yet' });
  assert.deepEqual(await known('bo'), now);
  // The player can take back their own trial too.
  const c = await ok('POST', `${SP()}/changes`, T.bo, { kind: 'edit', add: ['srd:mage-armor'] });
  await ok('POST', `${SP()}/changes/${c.id}/cancel`, T.bo);
  assert.deepEqual(await known('bo'), now);
  await settings({ spellPlayerEdits: 'free' });
});

// ---- free spells the GM bestows, and the studies-at-once limit -------------------------------------------

test('SpellGain: the GM bestows free spells, learn instantly or start learning; studies at once are limited', async () => {
  await settings({ spellRulesOn: true, spellPicks: { on: false } });
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'cy', password: 'player pass 123', characterName: 'cy' });
  T.cy = j.token; ID.cy = j.account.id;
  await ok('PUT', `${SP()}/characters/me`, T.cy, { level: 1, class: 'Wizard', abilities: { int: 10 } });
  assert.equal((await call('POST', `${SP()}/characters/${ID.cy}/grants`, T.cy, { type: 'unlock' })).status, 403, 'only the GM bestows');
  await ok('POST', `${SP()}/characters/${ID.cy}/grants`, T.gm, { type: 'unlock', cap: 1, note: 'for saving the mayor' });
  await ok('POST', `${SP()}/characters/${ID.cy}/grants`, T.gm, { type: 'study', count: 2 });
  let g = await ok('GET', `${SP()}/gain`, T.cy);
  assert.equal(g.grants.length, 3);
  const unlock = g.grants.find((x: any) => x.type === 'unlock');
  assert.ok(unlock.options.every((s: any) => s.level <= 1));
  assert.equal((await call('POST', `${SP()}/picks`, T.cy, { spellId: 'srd:fireball', grantId: unlock.id })).status, 409, 'over its cap');
  assert.equal((await ok('POST', `${SP()}/picks`, T.cy, { spellId: 'srd:shield', grantId: unlock.id })).status, 'approved');
  assert.deepEqual(await known('cy'), ['Shield'], 'learn instantly: known at once');
  assert.equal((await call('POST', `${SP()}/picks`, T.cy, { spellId: 'srd:sleep', grantId: unlock.id })).status, 404, 'spent');
  // Start learning: the study starts at once, nothing banked, no materials, even past the gates.
  const [s1, s2] = (await ok('GET', `${SP()}/gain`, T.cy)).grants;
  await ok('POST', `${SP()}/picks`, T.cy, { spellId: 'srd:sleep', grantId: s1.id });
  const st = (await ok('GET', `${SP()}/study`, T.cy)).studies.find((x: any) => x.spellId === 'srd:sleep');
  assert.deepEqual([st.status, st.banked, st.materials], ['studying', 0, 0]);
  // Level 1, INT 10: proficiency 2 + 0 = 2 studies at once.
  g = await ok('GET', `${SP()}/gain`, T.cy);
  assert.deepEqual([g.studies.limit, g.studies.open, g.studies.full], [2, 1, false]);
  await ok('POST', `${SP()}/picks`, T.cy, { spellId: 'srd:magic-missile', grantId: s2.id });
  assert.equal((await ok('GET', `${SP()}/gain`, T.cy)).studies.full, true);
  const plan = (await ok('GET', `${SP()}/tree?compact=1&status=learn&limit=5`, T.cy)).spells[0];
  if (plan) {
    const r = await call('POST', `${SP()}/study`, T.cy, { spellId: plan.id });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /2 spells at once/);
  }
  // The GM revokes an unused free spell; the GM can switch the limit off.
  const g2 = await ok('POST', `${SP()}/characters/${ID.cy}/grants`, T.gm, { type: 'unlock' });
  await ok('DELETE', `${SP()}/characters/${ID.cy}/grants/${g2.grants[0].id}`, T.gm);
  assert.equal((await ok('GET', `${SP()}/gain`, T.cy)).grants.length, 0);
  await settings({ spellStudyLimit: { mode: 'off' } });
  assert.equal((await ok('GET', `${SP()}/gain`, T.cy)).studies.limit, null);
  assert.equal((await call('PATCH', `/api/worlds/${W}/settings`, T.gm, { spellStudyLimit: { mode: 'wis' } })).status, 400);
  await settings({ spellRulesOn: false, spellStudyLimit: { mode: 'int' } });
});

test('SpellGain: the type-ahead names are what the player could see, never hidden homebrew', async () => {
  const names = (await ok('GET', `${SP()}/changes/names`, T.ann)).spells.map((s: any) => s.name);
  assert.ok(names.includes('Fireball'));
  assert.ok(!names.includes('Gloom Lance'), 'hidden homebrew stays hidden');
  assert.ok((await ok('GET', `${SP()}/changes/names?accountId=${ID.ann}`, T.gm)).spells.some((s: any) => s.name === 'Gloom Lance'));
});

test('SpellGain: gift spells to several players at once, named spells now and choices for later', async () => {
  await settings({ spellRulesOn: true });
  assert.equal((await call('POST', `${SP()}/gifts`, T.ann, { accountIds: 'all', gifts: [{ type: 'unlock', spellId: 'srd:light' }] })).status, 403);
  const out = await ok('POST', `${SP()}/gifts`, T.gm, { accountIds: [ID.ann, ID.bo], note: 'midwinter', gifts: [
    { type: 'unlock', spellId: 'Mending' }, { type: 'study', spellId: 'srd:web' }, { type: 'unlock', cap: 1, count: 2 },
  ] });
  const ann = out.given.find((g: any) => g.accountId === ID.ann);
  assert.deepEqual([ann.spells, ann.choices], [['Mending', 'Web'], 2]);
  assert.ok((await known('bo')).includes('Mending'));
  const st = (await ok('GET', `${SP()}/study?accountId=${ID.ann}`, T.gm)).studies.find((x: any) => x.spellId === 'srd:web');
  assert.deepEqual([st.status, st.banked, st.materials], ['studying', 0, 0]);
  // Again: a known spell is skipped, not doubled.
  const again = await ok('POST', `${SP()}/gifts`, T.gm, { accountIds: [ID.ann], gifts: [{ type: 'unlock', spellId: 'Mending' }] });
  assert.deepEqual(again.given[0].skipped, ['Mending']);
  assert.equal((await call('POST', `${SP()}/gifts`, T.gm, { accountIds: [], gifts: [{ type: 'unlock' }] })).status, 400);
  await settings({ spellRulesOn: false });
});
