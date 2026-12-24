// Collections and Adventure packs: the file format (checked with the rule and template checkers), the preview, install
// and uninstall in a world (never replacing, recording what was added, keeping what the GM changed), GM-only routes,
// the example that ships in collections/, and an export that installs into another world.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all } from '../src/core/db.ts';
import { checkCollection } from '../src/features/collections/format.ts';
import { loadCollectionsDir, COLLECTIONS_DIR } from '../src/features/collections/shipped.ts';

let base = ''; let server: any; let tmp = ''; let deps: any; let W = ''; let W2 = '';
const T: Record<string, string> = {};

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const w = (p: string, world = W) => `/api/worlds/${world}${p}`;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-collections-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Saltmarsh', gmAccountId: gm })).id;
  W2 = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Ironvale', gmAccountId: gm })).id;
  const inv = await ok('POST', w('/invites'), T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Brindle' })).token;
});
after(() => { server?.close(); server?.closeAllConnections?.(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ } });

const mod = (id: string, extra: Record<string, unknown> = {}) => ({ kit: 2, id, name: `Rule ${id}`, version: '1.0.0', summary: 'A test rule.', rules: [{ term: id, text: 'Say it out loud.' }], ...extra });
const encounter = { kind: 'event', name: 'Lantern in the fog', npcName: 'A bobbing lantern', npcBlurb: 'Light on the marsh.', places: ['swamp'], script: { start: 'a', nodes: [{ id: 'a', text: 'A lantern bobs in the fog.', options: [{ label: 'Follow it', next: null }, { label: 'Leave', next: null }] }] } };
const pack = (extra: Record<string, unknown> = {}, parts: Record<string, unknown> = {}) => ({
  type: 'alexandria-collection', kit: 1, id: 'lantern-hollow', name: 'Lantern Hollow', version: '1.2.0', author: 'Tester', summary: 'A short adventure.', alexandria: '>=0.1',
  parts: {
    mods: [mod('hollow-fog')],
    templates: [{ kind: 'macro', name: 'Hollow opening', description: 'Start at the hollow.', triggers: [], enabled: true, spec: { prompt: 'Open the session in Lantern Hollow.', params: [], mode: 'propose', tools: '' } }],
    pages: [{ title: 'Lantern Hollow', template: 'location', summary: 'A marsh village.', body: 'Stilt houses and fog.', level: 'party' }, { title: 'The Drowned Chapel', template: 'location', parent: 'Lantern Hollow', body: 'Secret: the bell rings by itself.' }],
    people: [{ title: 'Marta Reed', template: 'character', summary: 'The ferrywoman.', body: 'Knows every channel.' }],
    places: [{ name: 'Hollow Landing', mapId: 'world', x: 40, y: 55, kind: 'settlement', note: 'The dock.' }],
    encounters: [encounter],
    ...parts,
  },
  ...extra,
});

test('TestCollections_ShippedFilesAreValid', () => {
  const { list, problems } = loadCollectionsDir(COLLECTIONS_DIR);
  assert.deepEqual(problems, []);
  const g = list.find((c) => c.id === 'gritty-survival');
  assert.ok(g, 'gritty-survival ships');
  assert.deepEqual(g.parts.mods.map((m) => m.id).sort(), ['expedition-kit', 'gritty-rests', 'harvest-craft', 'lingering-injuries', 'seventh-stat']);
  for (const c of list) assert.ok(!/\bD&D\b|\bDnD\b|\bDM\b/.test(JSON.stringify(c)), `${c.id} uses the wrong wording`);
});

test('TestCollections_CheckRefusesWhatIsWrong', () => {
  assert.equal(checkCollection(pack()).errors.length, 0);
  const bad = (o: unknown, re: RegExp) => { const r = checkCollection(o); assert.equal(r.collection, null); assert.match(r.errors.join('\n'), re); };
  bad('not json{', /not valid JSON/);
  bad({ type: 'alexandria-house-rules', mods: [] }, /house rules file/);
  bad({ type: 'alexandria-templates' }, /templates file/);
  bad(pack({ id: 'Bad Id' }), /"id"/);
  bad(pack({ version: 'soon' }), /"version"/);
  bad(pack({ alexandria: 'banana' }), /version range/);
  bad(pack({ kit: 9 }), /newer Alexandria/);
  bad(pack({}, { mods: [{ id: 'x' }] }), /parts\.mods/);
  bad(pack({}, { templates: [{ kind: 'nope' }] }), /parts\.templates/);
  bad(pack({}, { pages: [{ title: 'A' }, { title: 'a' }] }), /twice/);
  bad(pack({}, { pages: [{ title: 'Child', parent: 'Missing' }] }), /not in the file/);
  bad(pack({}, { places: [{ name: 'Off map', x: 400, y: 1 }] }), /percentages/);
  bad(pack({}, { encounters: [{ name: 'Empty', script: { nodes: [] } }] }), /parts\.encounters/);
  bad(pack({}, { zzz: [] }), /not something a collection can hold/);
  bad(pack({}, { mods: [], templates: [], pages: [], people: [], places: [], encounters: [] }), /holds nothing/);
  bad(pack({ needs: { mods: { 'a-rule': 'oops' } } }), /version range/);
});

test('TestCollections_OnlyTheGMUsesThem', async () => {
  for (const [m, p, b] of [['GET', '/collections'], ['POST', '/collections/preview', { shipped: 'gritty-survival' }], ['POST', '/collections/install', { shipped: 'gritty-survival' }], ['DELETE', '/collections/gritty-survival'], ['GET', '/collections/choices'], ['POST', '/collections/export', { name: 'x' }]] as const) {
    assert.equal((await call(m, w(p), T.jess, b)).status, 403, `${m} ${p}`);
  }
});

test('TestCollections_ShippedPreviewInstallAndUninstall', async () => {
  const list = await ok('GET', w('/collections'), T.gm);
  assert.ok(list.shipped.some((c: any) => c.id === 'gritty-survival' && c.counts.mods === 5));
  assert.deepEqual(list.installed, []);
  const pre = await ok('POST', w('/collections/preview'), T.gm, { shipped: 'gritty-survival' });
  assert.equal(pre.canInstall, true, JSON.stringify(pre.blockers));
  assert.deepEqual(pre.parts.mods.map((m: any) => m.status), ['builtin', 'builtin', 'builtin', 'builtin', 'builtin']);
  assert.equal(pre.parts.pages[0].status, 'new');
  // The preview changes nothing.
  assert.equal(((await ok('GET', w('/mods'), T.gm)).mods).find((m: any) => m.id === 'gritty-rests').enabled, false);

  const done = await ok('POST', w('/collections/install'), T.gm, { shipped: 'gritty-survival' });
  assert.ok(done.added.enabled.includes('gritty-rests'));
  assert.equal(done.added.pages.length, 1);
  const mods = (await ok('GET', w('/mods'), T.gm)).mods;
  for (const id of ['gritty-rests', 'seventh-stat', 'expedition-kit', 'harvest-craft', 'lingering-injuries']) {
    const m = mods.find((x: any) => x.id === id);
    assert.equal(m.enabled, m.needs.length ? false : true, id);
  }
  assert.equal(mods.find((m: any) => m.id === 'gritty-rests').enabled, true);
  assert.equal((await ok('GET', w('/collections'), T.gm)).installed[0].id, 'gritty-survival');
  assert.equal((await call('POST', w('/collections/install'), T.gm, { shipped: 'gritty-survival' })).status, 409, 'twice is refused');
  assert.equal((await ok('POST', w('/collections/preview'), T.gm, { shipped: 'gritty-survival' })).installed, '1.0.0');
  assert.ok((await ok('GET', w('/library/pages'), T.jess)).some((p: any) => p.title.startsWith('Gritty survival')), 'a party page is readable by players');

  const undone = await ok('DELETE', w('/collections/gritty-survival'), T.gm);
  assert.ok(undone.turnedOff.includes('gritty-rests'));
  assert.deepEqual(undone.removed.pages, ['Gritty survival: how this table plays']);
  assert.equal(((await ok('GET', w('/mods'), T.gm)).mods).find((m: any) => m.id === 'gritty-rests').enabled, false);
  assert.deepEqual((await ok('GET', w('/collections'), T.gm)).installed, []);
  assert.equal((await call('DELETE', w('/collections/gritty-survival'), T.gm)).status, 404);
});

test('TestCollections_AdventurePackInstallsAndUninstallsWhatItAdded', async () => {
  const file = pack();
  const pre = await ok('POST', w('/collections/preview'), T.gm, { collection: file });
  assert.equal(pre.canInstall, true, JSON.stringify(pre.blockers));
  assert.deepEqual(pre.adds, { mods: 1, templates: 1, pages: 2, people: 1, places: 1, encounters: 1 });
  const done = await ok('POST', w('/collections/install'), T.gm, { collection: file });
  assert.deepEqual(done.added.mods, ['hollow-fog']);
  assert.equal(done.added.pages.length, 3);
  // Pages: the chapel sits under the village, GM-only by default, the village is for the party.
  const arts = (await ok('GET', w('/biblio'), T.gm)).articles ?? [];
  const chapel = arts.find((a: any) => a.title === 'The Drowned Chapel');
  const village = arts.find((a: any) => a.title === 'Lantern Hollow');
  assert.ok(chapel && village, JSON.stringify(arts.map((a: any) => a.title)));
  assert.equal(chapel.parentId, village.id);
  const seen = (await ok('GET', w('/library/pages'), T.jess)).map((p: any) => p.title);
  assert.ok(seen.includes('Lantern Hollow') && !seen.includes('The Drowned Chapel'), 'players only read the party page');
  assert.equal(all<any>(deps.db, 'SELECT 1 FROM travel_pois WHERE world_id = ? AND name = ?', W, 'Hollow Landing').length, 1);
  assert.equal(all<any>(deps.db, "SELECT 1 FROM encounter_templates WHERE world_id = ? AND kind = 'event' AND wander = 0", W).length, 1);
  assert.equal(((await ok('GET', w('/mods'), T.gm)).mods).find((m: any) => m.id === 'hollow-fog').enabled, true, 'its rule is on');

  // The GM edits one page; it stays when the collection goes.
  await ok('PATCH', w(`/biblio/articles/${chapel.id}`), T.gm, { body: 'My own notes now.' });
  const undone = await ok('DELETE', w('/collections/lantern-hollow'), T.gm);
  assert.ok(undone.kept.some((k: string) => k.includes('The Drowned Chapel')), JSON.stringify(undone.kept));
  assert.ok(undone.kept.some((k: string) => k.includes('Lantern Hollow')), 'a page with a page of the GM under it stays');
  assert.deepEqual(undone.removed.mods, ['hollow-fog']);
  assert.deepEqual(undone.removed.places, ['Hollow Landing']);
  assert.deepEqual(undone.removed.encounters, ['Lantern in the fog']);
  assert.deepEqual(undone.removed.templates, ['Hollow opening']);
  assert.deepEqual(undone.removed.pages, ['Marta Reed']);
  assert.equal(((await ok('GET', w('/mods'), T.gm)).mods).some((m: any) => m.id === 'hollow-fog'), false);
  const left = (await ok('GET', w('/biblio'), T.gm)).articles.map((a: any) => a.title);
  assert.ok(left.includes('The Drowned Chapel') && left.includes('Lantern Hollow') && !left.includes('Marta Reed'));
});

test('TestCollections_NeverReplacesWhatIsHere', async () => {
  // A page, a place and a rule of the same name already exist: the install leaves them as they are.
  await ok('POST', w('/biblio/articles'), T.gm, { title: 'Marta Reed', template: 'character', body: 'MY MARTA' });
  await ok('POST', w('/mods/import'), T.gm, { mod: mod('hollow-fog', { summary: 'Mine, version two.', version: '2.0.0' }) });
  const file = pack({ id: 'lantern-two' }, { pages: [], places: [], encounters: [], templates: [] });
  const pre = await ok('POST', w('/collections/preview'), T.gm, { collection: file });
  assert.equal(pre.parts.people[0].status, 'exists');
  assert.equal(pre.parts.mods[0].status, 'exists');
  assert.equal(pre.adds.people, 0);
  const done = await ok('POST', w('/collections/install'), T.gm, { collection: file });
  assert.deepEqual(done.added.pages, []);
  assert.deepEqual(done.added.mods, []);
  const marta = (await ok('GET', w('/biblio'), T.gm)).articles.find((a: any) => a.title === 'Marta Reed');
  const mine = await ok('GET', w(`/biblio/articles/${marta.id}`), T.gm); assert.equal((mine.article ?? mine).body, 'MY MARTA', JSON.stringify(mine).slice(0, 300));
  assert.equal(((await ok('GET', w('/mods'), T.gm)).mods).find((m: any) => m.id === 'hollow-fog').version, '2.0.0');
  // Uninstalling it removes nothing of the GM's.
  await ok('DELETE', w('/collections/lantern-two'), T.gm);
  assert.ok(((await ok('GET', w('/mods'), T.gm)).mods).some((m: any) => m.id === 'hollow-fog'));
  assert.ok((await ok('GET', w('/biblio'), T.gm)).articles.some((a: any) => a.title === 'Marta Reed'));
});

test('TestCollections_NeedsBlockTheInstall', async () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ id: 'too-new', alexandria: '>=99' }, /built for Alexandria >=99/],
    [{ id: 'needs-mod', needs: { mods: { 'not-here': '*' } } }, /needs the house rule not-here/],
    [{ id: 'needs-old', needs: { mods: { 'gritty-rests': '>=9' } } }, /gritty-rests|Gritty/],
    [{ id: 'needs-addon', needs: { addons: ['no-such-addon'] } }, /no-such-addon/],
  ];
  for (const [extra, re] of cases) {
    const file = pack(extra, { pages: [], places: [], encounters: [], templates: [], people: [] });
    const pre = await ok('POST', w('/collections/preview'), T.gm, { collection: file });
    assert.equal(pre.canInstall, false);
    assert.match(pre.blockers.join('\n'), re);
    const r = await call('POST', w('/collections/install'), T.gm, { collection: file });
    assert.equal(r.status, 409);
  }
  // A page that needs a library template this world does not have.
  const bad = pack({ id: 'no-tpl' }, { mods: [], templates: [], places: [], encounters: [], people: [], pages: [{ title: 'Odd', template: 'no-such-template' }] });
  assert.equal((await ok('POST', w('/collections/preview'), T.gm, { collection: bad })).canInstall, false);
  // A rule built for a part this world lacks is added but stays off, with a warning.
  const off = pack({ id: 'stays-off' }, { templates: [], pages: [], places: [], encounters: [], people: [], mods: [mod('needs-auto-life', { targets: { builtFor: ['auto-life'] } })] });
  const pre = await ok('POST', w('/collections/preview'), T.gm, { collection: off });
  assert.equal(pre.canInstall, true);
  assert.equal(pre.parts.mods[0].willEnable, false);
  assert.match(pre.warnings.join('\n'), /stay off/);
  await ok('POST', w('/collections/install'), T.gm, { collection: off });
  assert.equal(((await ok('GET', w('/mods'), T.gm)).mods).find((m: any) => m.id === 'needs-auto-life').enabled, false);
  await ok('DELETE', w('/collections/stays-off'), T.gm);
});

test('TestCollections_ExportInstallsInAnotherWorld', async () => {
  await ok('POST', w('/collections/install'), T.gm, { collection: pack({ id: 'for-export' }, { people: [] }) });
  const pick = await ok('GET', w('/collections/choices'), T.gm);
  const pickIds = (list: any[], f: (x: any) => boolean) => list.filter(f).map((x) => x.id);
  const out = await ok('POST', w('/collections/export'), T.gm, {
    name: 'Hollow export', version: '0.3.0', author: 'GM', summary: 'Exported.',
    mods: ['hollow-fog'], templates: pickIds(pick.templates, (t) => t.name === 'Hollow opening'),
    pages: pickIds(pick.pages, (p) => ['Lantern Hollow', 'The Drowned Chapel'].includes(p.title)), places: pickIds(pick.places, () => true), encounters: pickIds(pick.encounters, () => true),
  });
  assert.equal(out.type, 'alexandria-collection');
  assert.equal(out.id, 'hollow-export');
  assert.deepEqual(out.parts.pages.map((p: any) => p.title).sort(), ['Lantern Hollow', 'The Drowned Chapel']);
  assert.equal(out.parts.pages.find((p: any) => p.title === 'The Drowned Chapel').parent, 'Lantern Hollow');
  assert.ok(!JSON.stringify(out).includes('"id":"ba_'), 'no ids of this world travel');
  assert.equal((await call('POST', w('/collections/export'), T.gm, { mods: ['hollow-fog'] })).status, 400, 'a name is needed');
  assert.equal(checkCollection(out).errors.length, 0);

  // Another world installs it, and gets the same things.
  const pre = await ok('POST', w('/collections/preview', W2), T.gm, { collection: out });
  assert.equal(pre.canInstall, true, JSON.stringify(pre.blockers));
  assert.deepEqual(pre.adds, { mods: 1, templates: 1, pages: 2, people: 0, places: 1, encounters: 1 });
  await ok('POST', w('/collections/install', W2), T.gm, { collection: out });
  assert.ok((await ok('GET', w('/biblio', W2), T.gm)).articles.some((a: any) => a.title === 'The Drowned Chapel'));
  // The first world still has its own copy, untouched by the other world's install and uninstall.
  await ok('DELETE', w('/collections/hollow-export', W2), T.gm);
  assert.ok((await ok('GET', w('/biblio'), T.gm)).articles.some((a: any) => a.title === 'The Drowned Chapel'));
  await ok('DELETE', w('/collections/for-export'), T.gm);
});
