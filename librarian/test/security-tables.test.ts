// Leaks and loopholes at the table, found in the 2027-01-01 security check: each one tries what a player, a guest or a
// past admin could do before it was fixed. The crawler (security-crawl.test.ts) covers the features seeded there; these
// need a story to happen first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { all, one, run } from '../src/core/db.ts';
import { VERSION } from '../src/version.ts';
import { rulesAnswer } from '../src/features/broker2/other.ts';
import { rulesSaid } from '../src/features/agent/harness.ts';
import { boot, type Kit } from './audit-kit.ts';
import { EventTap } from './security-kit.ts';

let k: Kit;
let inner: http.Server, outer: http.Server;
const hits: string[] = [];
before(async () => {
  // A service on the server's own network, and a public address that sends callers on to it.
  inner = http.createServer((q, s) => { hits.push(q.url!); s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ results: [{ key: 'x', name: 'INTERNAL-SECRET', description: 'x' }] })); }).listen(0);
  await new Promise((r) => inner.once('listening', r));
  outer = http.createServer((_q, s) => { s.statusCode = 302; s.setHeader('location', `http://127.0.0.1:${(inner.address() as AddressInfo).port}/internal`); s.end(); }).listen(0);
  await new Promise((r) => outer.once('listening', r));
  const f = ((u: any, i: any) => fetch(String(u).replace('http://public.example', `http://127.0.0.1:${(outer.address() as AddressInfo).port}`), i)) as typeof fetch;
  k = await boot({ fetch: f, settings: { playerChangesNeedApproval: false, partyPurse: true, monsterHealth: 'none' } });
});
after(() => { k?.close(); inner?.close(); outer?.close(); });

const on = (id: string) => k.ok('PUT', k.w(`/mods/${id}/enabled`), k.T.gm, { on: true });
const text = async (who: string, url: string) => (await k.call('GET', k.w(url), k.T[who])).text;

test('TestSecurityTables_DowntimeIdeaCannotPayItself', async () => {
  const { ok, w, T, deps } = k;
  await on('downtime');
  await ok('POST', w('/downtime/rounds'), T.gm, { days: 1 });
  await ok('POST', w('/downtime/rounds/current/pick'), T.jess, { picks: [{ days: 1, activity: { name: 'Nap', tier: 'common', days: 1, hoursPerDay: 8, eventChance: 100, events: [{ title: 'Luck', success: { gp: 100000, item: 'Vorpal Sword', qty: 999 } }] } }] });
  assert.ok(!all<any>(deps.db, 'SELECT * FROM downtime_events').some((e) => JSON.stringify(e).includes('Luck')));
  // And what can happen in the GM's own activities is a surprise.
  await ok('POST', w('/downtime/activities'), T.gm, { name: 'Work the docks', tier: 'common', events: [{ title: 'SECRETAMBUSH', check: 'Stealth', dc: 19, failure: { damage: 9 } }], eventChance: 35 });
  const a = (await ok('GET', w('/downtime/activities'), T.jess)).activities.find((x: any) => x.name === 'Work the docks');
  assert.deepEqual([a.events, a.eventChance, a.eventsPossible], [[], null, true]);
  assert.ok((await text('gm', '/downtime/activities')).includes('SECRETAMBUSH'));
});

test('TestSecurityTables_HiddenPlaceKeepsItsName', async () => {
  const { ok, w, T, base } = k;
  const tap = new EventTap(`${base}${w('/events')}`, T.jess);
  await new Promise((r) => setTimeout(r, 100));
  await ok('POST', w('/travel/pois'), T.gm, { name: 'SECRETLAIR', x: 30, y: 30, radius: 5, hidden: true, trigger: { what: 'check', mode: 'auto', who: 'party', check: { kind: 'notice', skill: 'Perception', dc: 17 } } });
  await ok('PUT', w('/travel/where'), T.gm, { x: 30, y: 30 });
  await new Promise((r) => setTimeout(r, 150));
  const q = await text('jess', '/quick-events');
  assert.ok(q.includes('Something nearby') && !q.includes('SECRETLAIR'), q.slice(0, 300));
  assert.ok(!tap.text.includes('SECRETLAIR'));
  await tap.close();
});

test('TestSecurityTables_GmOnlyQuestsChallengesAndFactionsAreNotNamed', async () => {
  const { ok, w, T } = k;
  const f = await ok('POST', w('/factions/f'), T.gm, { name: 'Guild', visibility: 'party', tier: 1 });
  const q = await ok('POST', w('/quests/q'), T.gm, { title: 'SECRETQUEST', visibility: 'gm', status: 'active', giverFactionId: f.id, standingBy: 1 });
  await ok('POST', w(`/quests/q/${q.id}/status`), T.gm, { status: 'done' });
  const pq = await ok('POST', w('/quests/q'), T.gm, { title: 'Open quest', visibility: 'party', status: 'active' });
  const c = await ok('POST', w('/challenges/c'), T.gm, { title: 'SECRETCHAL', visibility: 'gm', links: { factionId: f.id, questId: pq.id } });
  await ok('POST', w(`/challenges/c/${c.id}/start`), T.gm, {});
  await ok('POST', w(`/challenges/c/${c.id}/end`), T.gm, { result: 'won' });
  const seen = (await text('jess', `/factions/f/${f.id}/moves`)) + (await text('jess', `/quests/q/${pq.id}`));
  assert.ok(!/SECRETQUEST|SECRETCHAL/.test(seen), seen);
  assert.ok(seen.includes('Won a scene challenge'));
  await ok('POST', w('/factions/f'), T.gm, { name: 'SECRETCULT', visibility: 'gm', tier: 5, mode: 'turns', town: 'Saltmarsh' });
  for (let i = 0; i < 12; i++) await ok('POST', w('/factions/turn'), T.gm, {});
  assert.ok(!(await text('jess', '/quests')).includes('SECRETCULT'));
});

test('TestSecurityTables_RumoursOnlyFromWhereThePartyIs', async () => {
  const { ok, w, T } = k;
  await ok('POST', w('/rumours/r'), T.gm, { text: 'x', town: 'HIDDENTOWN', status: 'draft', truth: 'true' });
  await ok('POST', w('/rumours/r'), T.gm, { text: 'faraway talk', town: 'FARAWAY', status: 'circulating', truth: 'true' });
  assert.deepEqual((await ok('GET', w('/rumours'), T.jess)).towns, []);
  assert.equal((await ok('POST', w('/rumours/gather'), T.jess, { town: 'FARAWAY' })).heard, null);
});

test('TestSecurityTables_GmNoteStaysANoteWhenItRolls', async () => {
  const { ok, w, T } = k;
  await on('play-by-post');
  const t = await ok('POST', w('/pbp'), T.gm, { title: 'Scene', open: true, everyone: true });
  await ok('POST', w(`/pbp/${t.id}/posts`), T.gm, { body: '/roll d20+7 SECRETASSASSIN stealth', voice: 'note' });
  assert.ok((await text('gm', `/pbp/${t.id}`)).includes('SECRETASSASSIN'));
  assert.ok(!(await text('jess', `/pbp/${t.id}`)).includes('SECRETASSASSIN'));
});

test('TestSecurityTables_HiddenMonsterIsNotAnnounced', async () => {
  const { ok, w, T, deps } = k;
  await on('bloodied');
  await ok('POST', w('/sessionchat/sessions/start'), T.gm, { title: 'S1' });
  const add = (name: string, hidden: boolean) => ok('POST', w('/live/combatants'), T.gm, { name, initiative: 12, hp: 40, maxHp: 40, hidden });
  for (const [n, h] of [['Invisible Stalker', true], ['Plain Ogre', false]] as const) {
    const c = await add(n, h);
    await ok('PATCH', w(`/live/combatants/${c.id ?? one<any>(deps.db, 'SELECT id FROM combatants WHERE name = ?', n).id}`), T.gm, { damage: 21 });
  }
  await new Promise((r) => setTimeout(r, 100));
  const chat = await text('tom', '/sessionchat/chat/table');
  assert.ok(chat.includes('Plain Ogre') && !chat.includes('Invisible Stalker'), chat.slice(0, 400));
});

test('TestSecurityTables_GmOnlyRuleRecordsAreTheGms', async () => {
  const { ok, call, w, T } = k;
  await on('gm-screen');
  await ok('POST', w('/mods/gm-screen/records/add-card'), T.gm, { values: { title: 'Duke', kind: 'npc', text: 'The duke is the lich' } });
  for (const p of ['records', 'records-log']) assert.equal((await call('GET', w(`/mods/gm-screen/${p}`), T.tom)).status, 404, p);
  assert.equal((await call('POST', w('/mods/gm-screen/records/add-card'), T.tom, { values: {} })).status, 404);
  assert.equal((await call('POST', w('/mods/gm-screen/act'), T.tom, { action: 'x' })).status, 404);
  assert.ok((await text('gm', '/mods/gm-screen/records')).includes('the lich'));
});

test('TestSecurityTables_SoldItemThatWasGivenAwayIsNotTaken', async () => {
  const { ok, call, w, T, ID } = k;
  await ok('PATCH', w('/settings'), T.gm, { shopSellBack: true });
  const sh = await ok('POST', w('/shop/shops'), T.gm, { name: 'Pawn', status: 'open' });
  await ok('POST', w('/shop/items'), T.gm, { name: 'Ruby ring', costCp: 10000, type: 'other', rarity: 'mundane' });
  const inv = await ok('POST', w('/inventory'), T.gm, { owner: ID.jess, name: 'Ruby ring', qty: 1, reason: 'x' });
  const sell = await ok('POST', w(`/shop/shops/${sh.id}/sell`), T.jess, { itemId: inv.id });
  await ok('POST', w(`/inventory/${inv.id}/move`), T.jess, { to: ID.tom });
  const cp = (await ok('GET', w('/live/ledger?owner=me'), T.jess)).cp;
  assert.equal((await call('POST', w(`/shop/orders/${sell.order.id}`), T.gm, { action: 'approve' })).status, 409);
  assert.equal((await ok('GET', w('/live/ledger?owner=me'), T.jess)).cp, cp);
  assert.ok((await text('tom', '/inventory?owner=me')).includes('Ruby ring'));
});

test('TestSecurityTables_RevertCannotCopyAStack', async () => {
  const { ok, call, w, T, ID, deps } = k;
  const inv = await ok('POST', w('/inventory'), T.gm, { owner: ID.jess, name: 'Potion', qty: 5, reason: 'x' });
  await ok('PATCH', w(`/inventory/${inv.id}`), T.gm, { note: 'hm', reason: 'note' });
  const ch = one<any>(deps.db, "SELECT id FROM item_changes WHERE item_id = ? AND kind = 'edit'", inv.id);
  await ok('POST', w(`/inventory/${inv.id}/move`), T.jess, { to: ID.tom, qty: 4 });
  await ok('POST', w(`/approvals/${ch.id}/dispute`), T.jess, { note: 'put it back' });
  assert.equal((await call('POST', w(`/approvals/${ch.id}`), T.gm, { action: 'revert' })).status, 409);
  assert.equal(all<any>(deps.db, "SELECT qty FROM items WHERE name = 'Potion'").reduce((n, x) => n + x.qty, 0), 5);
});

test('TestSecurityTables_SecretPouchTheftNamesNoOne', async () => {
  const { ok, w, T, ID } = k;
  await ok('POST', w('/live/ledger'), T.gm, { owner: 'party', amountCp: 500, note: 'loot' });
  await ok('POST', w('/inventory/coin/transfer'), T.jess, { from: 'party', to: ID.jess, amountCp: 100, sleight: { d20: 20 } });
  for (const who of ['tom', 'visitor']) assert.ok(!(await text(who, '/live/ledger?owner=party')).includes(ID.jess), who);
  assert.ok((await text('gm', '/live/ledger?owner=party')).includes(ID.jess));
});

test('TestSecurityTables_GuestsGetNoTranscriptAndAnswerNoChanges', async () => {
  const { ok, call, w, W, T, ID, deps } = k;
  const v: Record<string, any> = { id: 'aus_1', world_id: W, name: 'Mill', started_at: new Date().toISOString() };
  for (const c of all<any>(deps.db, 'PRAGMA table_info(audio_sessions)')) if (c.notnull && c.dflt_value === null && v[c.name] === undefined) v[c.name] = c.type === 'INTEGER' ? 0 : ID.gm;
  const ks = Object.keys(v);
  run(deps.db, `INSERT INTO audio_sessions (${ks}) VALUES (${ks.map(() => '?')})`, ...Object.values(v));
  run(deps.db, "INSERT INTO audio_lines (session_id, world_id, start_ms, end_ms, speaker_account, text, audience, updated_at) VALUES ('aus_1', ?, 0, 10, ?, 'I hide the letter', 'players', ?)", W, ID.jess, new Date().toISOString());
  assert.ok((await text('tom', '/glance?panels=1')).includes('I hide the letter'));
  assert.ok(!(await text('visitor', '/glance?panels=1')).includes('I hide the letter'));
  await ok('POST', w('/inventory'), T.gm, { owner: 'party', name: 'Rope', qty: 1, reason: 'x' });
  const ch = one<any>(deps.db, "SELECT id FROM item_changes WHERE owner = 'party' AND status = 'alert'");
  for (const a of ['ack', 'dispute']) assert.equal((await call('POST', w(`/approvals/${ch.id}/${a}`), T.visitor, { note: 'no' })).status, 403);
});

test('TestSecurityTables_ClosedCasinoStaysUnknown', async () => {
  const { ok, w, T, deps } = k;
  await on('tavern-games');
  const c = await ok('POST', w('/tavern/casinos'), T.gm, { name: 'The Drowned Smuggler', place: 'Secret Cove', people: 12, legal: false });
  const cid = c.id ?? c.casino.id;
  await ok('POST', w(`/tavern/casinos/${cid}/fast`), T.gm, { minutes: 30 });
  await ok('POST', w(`/tavern/casinos/${cid}/raid`), T.gm, {});
  assert.ok((await ok('GET', w('/tavern/results'), T.gm)).length > 1);
  assert.deepEqual(await ok('GET', w('/tavern/results'), T.tom), []);
  assert.ok(!/Recent games|Secret Cove|Smuggler/.test(await text('tom', '/tavern/status')));
  assert.ok(!all<any>(deps.db, 'SELECT body FROM sessionchat_messages').some((m) => /Smuggler/.test(m.body)));
  // Once it is open, players hear of it.
  await ok('PATCH', w(`/tavern/casinos/${cid}`), T.gm, { open: true });
  await ok('POST', w(`/tavern/casinos/${cid}/raid`), T.gm, {});
  assert.equal((await ok('GET', w('/tavern/results'), T.tom)).length, 1);
});

test('TestSecurityTables_PrivateSpellsAreNotOnTheTree', async () => {
  const { ok, w, T } = k;
  await ok('PATCH', w('/settings'), T.gm, { spellMana: true, spellRulesOn: true, spellRules: { learning: { weave: { on: false } } } });
  await ok('POST', w('/spells/s'), T.gm, { name: 'Aab Kharzul Doomfire', level: 0, school: 'Evocation', castingTime: 'Action', range: '60 feet', components: { v: true, s: true }, duration: 'Instantaneous', text: 'x', public: false });
  assert.ok(!(await text('tom', '/spells/tree')).includes('Kharzul'));
});

test('TestSecurityTables_MonsterNumbersStayTheGms', async () => {
  const { ok, w, W, T, ID, deps } = k;
  for (const u of ['/search?q=goblin&kinds=term', '/compendium?q=goblin&kind=monster']) {
    const p = await text('jess', u);
    assert.ok(/goblin/i.test(p), u);
    assert.ok(!/AC \d|HP \d|CR \d/.test(p), `${u}: ${p.slice(0, 300)}`);
    assert.match(await text('gm', u), /AC \d/, u);
  }
  assert.equal((await ok('GET', w('/compendium?q=AC%2017&kind=monster&text=1'), T.jess)).total, 0, 'nor can they be searched for');
  const said = rulesSaid(deps, { worldId: W, viewer: { role: 'player', accountId: ID.jess } }, 'The goblin boss attacks!');
  assert.ok(/goblin boss/i.test(said) && !/AC \d|CR \d/.test(said), said);
  const ans = rulesAnswer(deps, W, 'How does a goblin boss work?').answer;
  assert.ok(!/\*\*AC\*\*|\*\*HP\*\*|\*\*CR\*\*|\| ?STR/.test(ans), ans);
});

test('TestSecurityTables_HiddenPagesAreNotNamedByAliasOrPath', async () => {
  const { ok, call, w, T } = k;
  const put = (p: string, visibility: string, markdown: string) => ok('PUT', w('/library/pages'), T.gm, { path: p, visibility, markdown });
  await put('lore/Hidden Cult', 'gm', '---\naliases: [Ashen Hand]\n---\n# Hidden Cult\nsecret');
  const t = await put('lore/Town', 'party', '---\nrelations:\n  - to: "[[Ashen Hand]]"\n    kind: b\n  - to: "[[lore/Hidden Cult]]"\n    kind: c\nenemy: "[[Ashen Hand]]"\nfoe: "[[lore/Hidden Cult]]"\n---\nHello');
  const seen = (await text('jess', `/library/pages/${t.id}`)) + (await text('jess', '/library/relations'));
  assert.ok(!/Ashen Hand|Hidden Cult/.test(seen), seen);
  // Nor can a player test for a page by its path.
  const un = (p: string) => call('DELETE', w(`/library/pages/${encodeURIComponent(p)}/share`), T.jess);
  assert.equal((await un('lore/Hidden Cult.md')).status, 404);
  assert.equal((await un('lore/Nothing.md')).status, 404);
});

test('TestSecurityTables_PublishChecksTheTitleAndTheDayByDay', async () => {
  const { ok, call, w, T } = k;
  const secret = 'The duke poisoned his own brother with silver nightshade on midwinter eve';
  await ok('PUT', w('/library/pages'), T.gm, { path: 'gm/duke', visibility: 'gm', markdown: secret });
  const dr = await ok('POST', w('/sessionlog/drafts'), T.gm, { title: 'S1' });
  const publish = () => call('POST', w(`/sessionlog/drafts/${dr.id}/publish`), T.gm, {});
  await ok('PUT', w(`/sessionlog/drafts/${dr.id}`), T.gm, { markdown: 'Nothing much.', title: secret });
  assert.equal((await publish()).status, 409, 'title');
  await ok('PUT', w(`/sessionlog/drafts/${dr.id}`), T.gm, { markdown: 'Nothing much.', title: 'S1' });
  const line = (t: string, force?: boolean) => call('PUT', w(`/sessionlog/drafts/${dr.id}/timeline`), T.gm, { items: [{ minutes: 5, kind: 'did', text: t }], force });
  assert.equal((await line(secret)).status, 200, 'a draft may say anything');
  assert.equal((await publish()).status, 409, 'timeline');
  await line('Bought rope');
  assert.equal((await publish()).status, 200);
  assert.equal((await line(secret)).status, 409, 'a published one is checked at once');
  assert.ok(!(await text('jess', '/sessionlog')).includes('nightshade'));
  assert.equal((await line(secret, true)).status, 200, 'the GM can insist');
});

test('TestSecurityTables_ImportsDoNotFollowARedirectInside', async () => {
  const { ok, call, w, T } = k;
  const body = (url: string) => ({ type: 'api', url, itemsPath: 'results', mapping: { term: 'name', text: 'description' }, module: { name: 'x' } });
  for (const u of ['http://public.example/x', 'http://localhost.:1/x', 'http://[::ffff:127.0.0.1]:1/x', 'http://[::]:1/x']) {
    const r = await call('POST', w('/modules/import/preview'), T.gm, body(u));
    assert.equal(r.status, 400, `${u}: ${r.text.slice(0, 200)}`);
  }
  await ok('PATCH', w('/settings'), T.gm, { open5e: true });
  assert.ok(!(await text('gm', `/modules/sources?open5e=${encodeURIComponent('http://public.example')}`)).includes('INTERNAL-SECRET'));
  assert.deepEqual(hits, []);
});

test('TestSecurityTables_AppBuildsNeedAPlayerAndCurrentRights', async () => {
  const { ok, call, T, ID, deps, base, tmp } = k;
  const file = `Alexandria-${VERSION}-linux-x86_64.tar.gz`;
  for (const u of ['ticket', 'updater']) assert.equal((await call('POST', `/api/apps/source/linux/${u}`, T.visitor)).status, 403, u);
  deps.env.ALX_APPS_REVIEW_BUILDS = '1';
  run(deps.db, 'UPDATE accounts SET is_admin = 1 WHERE id = ?', ID.gm2);
  const key = (await ok('POST', '/api/apps/source/linux/updater', T.gm2)).key;
  run(deps.db, 'UPDATE accounts SET is_admin = 0 WHERE id = ?', ID.gm2);
  const put = () => fetch(`${base}/api/apps/source/upload/${file}?k=${key}`, { method: 'PUT', body: 'BUILD' });
  const r = await put();
  assert.deepEqual([r.status, ((await r.json()) as any).pending], [201, true], 'a past admin is not an admin');
  assert.ok(!fs.existsSync(path.join(tmp, 'data/apps', file)));
  await ok('DELETE', `/api/admin/accounts/${ID.gm2}`, T.admin);
  assert.equal((await put()).status, 401, 'nor is a deleted one anyone');
  delete deps.env.ALX_APPS_REVIEW_BUILDS;
});

test('TestSecurityTables_ExpiredAppRequestsDoNotBlockNewOnes', async () => {
  const { call, deps } = k;
  const ask = () => call('POST', '/oauth/device', null, { client_name: 'x' });
  let last = 0;
  for (let i = 0; i < 310 && last !== 429; i++) last = (await ask()).status;
  assert.equal(last, 429);
  run(deps.db, 'UPDATE app_requests SET expires_ms = ?', Date.now() - 1000);
  assert.equal((await ask()).status, 200);
});
