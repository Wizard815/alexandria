// The Compendium: one list over the modules, add-on books, mod rule text and the
// world's own spells and items, with sources and filters, player visibility,
// highlights and the assistant tools.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { FEATURES } from '../src/features/registry.ts';

let base = '';
let server: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const C = () => `/api/worlds/${W}/compendium`;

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

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-comp-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' });
  ID.gm = gm.account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Compland', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' });
  T.jess = j.token;
  ID.jess = j.account?.id ?? j.accountId;
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestCompendium_core rules are one source, with kinds and weapon types', async () => {
  const s = await ok('GET', `${C()}/sources`, T.gm);
  const core = s.sources.find((x: any) => x.id === 'dnd-2024');
  assert.equal(core.type, 'core');
  assert.equal(core.on, true);
  assert.ok(core.counts.spell > 100 && core.counts.monster > 100 && core.counts.item > 100);
  // The 2014 rules are a separate source the GM can turn on; off, they show with their size.
  const old = s.sources.find((x: any) => x.id === 'dnd-2014');
  assert.equal(old.on, false);
  assert.ok(old.count > 100);

  const fb = await ok('GET', `${C()}?q=fireball`, T.jess);
  assert.equal(fb.entries[0].name, 'Fireball');
  assert.equal(fb.entries[0].sourceType, 'core');
  assert.match(fb.entries[0].type, /Level 3 Evocation/);

  const weapons = await ok('GET', `${C()}?kind=weapon&limit=500`, T.jess);
  assert.ok(weapons.total > 20);
  assert.ok(weapons.entries.every((e: any) => e.kind === 'item' && e.type === 'weapon'));
  assert.ok(weapons.entries.some((e: any) => e.name === 'Longsword'));
  assert.ok(weapons.counts.armor > 5 && weapons.counts.spell > 100);
  assert.equal((await call('GET', `${C()}?kind=dragons`, T.jess)).status, 400);

  // The sheet's bonus form looks names up by type: feats, species traits, classes.
  const feats = await ok('GET', `${C()}?kind=other&type=feat&q=alert`, T.jess);
  assert.equal(feats.entries[0].name, 'Alert');
  assert.equal(feats.entries[0].type, 'feat');
  const traits = await ok('GET', `${C()}?kind=other&type=species,trait&q=darkvision`, T.jess);
  assert.ok(traits.entries.length && traits.entries.every((e: any) => e.type === 'trait' || e.type === 'species'));
  assert.equal((await ok('GET', `${C()}?kind=other&type=feat&q=darkvision`, T.jess)).total, 0);
});

test('TestCompendium_homebrew spells merge in and follow who may read them', async () => {
  const sp = await ok('POST', `/api/worlds/${W}/spells/s`, T.gm, { name: 'Glimmerlash', level: 2, school: 'Evocation', castingTime: '1 action', range: '30 feet', components: 'V, S', duration: 'Instantaneous', text: 'A whip of light deals 3d6 radiant damage.' });
  const gmHit = await ok('GET', `${C()}?q=glimmer`, T.gm);
  assert.equal(gmHit.entries[0].id, `spell:${sp.id}`);
  assert.equal(gmHit.entries[0].sourceType, 'homebrew');
  assert.equal(gmHit.entries[0].public, false);
  assert.equal(gmHit.entries[0].editable, 'spell');
  // GM only until it is made public.
  assert.equal((await ok('GET', `${C()}?q=glimmer`, T.jess)).total, 0);
  assert.equal((await call('GET', `${C()}/entry/${encodeURIComponent(`spell:${sp.id}`)}`, T.jess)).status, 404);
  await ok('PUT', `/api/worlds/${W}/spells/s/${encodeURIComponent(sp.id)}/meta`, T.gm, { public: true });
  const pl = await ok('GET', `${C()}?q=glimmer`, T.jess);
  assert.equal(pl.total, 1);
  assert.equal(pl.entries[0].public, undefined);
  const full = await ok('GET', `${C()}/entry/${encodeURIComponent(`spell:${sp.id}`)}`, T.jess);
  assert.match(full.text, /\*\*Range:\*\* 30 feet/);
  assert.match(full.text, /3d6 radiant/);
  // Homebrew is a source of its own, and a filter.
  const home = await ok('GET', `${C()}?sourceType=homebrew`, T.gm);
  assert.deepEqual(home.entries.map((e: any) => e.name), ['Glimmerlash']);
  const srcs = (await ok('GET', `${C()}/sources`, T.jess)).sources;
  assert.ok(srcs.some((x: any) => x.type === 'homebrew' && x.count === 1));
});

test('TestCompendium_imported spells and module copies are not listed twice', async () => {
  // A JSON import, as the world spell list takes it.
  await ok('POST', `/api/worlds/${W}/spells/import`, T.gm, { type: 'json', source: 'Frost Tome', json: [{ name: 'Rime Needle', level: 0, school: 'Evocation', text: 'A needle of ice: 1d8 cold.' }] });
  const r = await ok('GET', `${C()}?q=rime`, T.gm);
  assert.equal(r.entries[0].sourceName, 'Frost Tome');
  assert.equal(r.entries[0].sourceType, 'import');
  // Feeding the core module's spells into the Codex copies them; the Compendium still shows Fireball once.
  await ok('POST', `/api/worlds/${W}/modules/feed`, T.gm, { id: 'dnd-2024', spells: true, items: false });
  const fb = await ok('GET', `${C()}?q=fireball&kind=spell`, T.gm);
  assert.equal(fb.entries.filter((e: any) => e.name === 'Fireball').length, 1);
});

test('TestCompendium_custom items are the GM’s; module copies stay out', async () => {
  const it = await ok('POST', `/api/worlds/${W}/shop/items`, T.gm, { name: 'Thornspear', type: 'weapon', cost: '40 gp', properties: 'Damage: 1d8 piercing; Reach', description: 'A spear grown from a briar.' });
  const r = await ok('GET', `${C()}?kind=weapon&q=thorn`, T.gm);
  assert.equal(r.entries[0].id, `item:${it.id}`);
  assert.equal(r.entries[0].editable, 'item');
  const e = await ok('GET', `${C()}/entry/${encodeURIComponent(`item:${it.id}`)}`, T.gm);
  assert.match(e.text, /\*\*Cost:\*\* 40 gp/);
  assert.equal((await ok('GET', `${C()}?q=thornspear`, T.jess)).total, 0);
  // The item database was seeded from the core rules; those rows are the module's entries, not a second copy.
  const ls = await ok('GET', `${C()}?q=longsword&kind=weapon`, T.gm);
  assert.equal(ls.entries.filter((x: any) => x.name === 'Longsword').length, 1);
});

test('TestCompendium_an add-on module is its own source that can be turned off', async () => {
  await ok('POST', `/api/worlds/${W}/modules/import`, T.gm, { type: 'json', json: { id: 'frost-book', name: 'Book of Frost', terms: [{ term: 'Ice Wyrmling', kind: 'monster', text: '**AC** 16 · **HP** 52 (8d8 + 16) · **Speed** 30 ft.\n\nA small white dragon.', data: { ac: 16, hp: 52 } }, { term: 'Frostbite', kind: 'condition', text: 'Speed halved.' }] } });
  let src = (await ok('GET', `${C()}/sources`, T.gm)).sources.find((x: any) => x.id === 'frost-book');
  assert.equal(src.type, 'import');
  assert.equal(src.on, true);
  const only = await ok('GET', `${C()}?source=frost-book`, T.jess);
  assert.deepEqual(only.entries.map((e: any) => e.name).sort(), ['Frostbite', 'Ice Wyrmling']);
  // A player's monster card has no AC or HP.
  const card = await ok('GET', `${C()}/entry/${encodeURIComponent(only.entries.find((e: any) => e.kind === 'monster').id)}`, T.jess);
  assert.doesNotMatch(card.text, /\*\*AC\*\*/);
  assert.equal(card.data.ac, undefined);
  await ok('PUT', `/api/worlds/${W}/modules/enabled`, T.gm, { ids: ['dnd-2024'] });
  assert.equal((await ok('GET', `${C()}?q=ice%20wyrmling`, T.gm)).total, 0);
  src = (await ok('GET', `${C()}/sources`, T.gm)).sources.find((x: any) => x.id === 'frost-book');
  assert.equal(src.on, false);
  assert.equal(src.count, 2);
  // Players see only the sources the world uses.
  assert.equal((await ok('GET', `${C()}/sources`, T.jess)).sources.some((x: any) => x.id === 'frost-book'), false);
});

test('TestCompendium_match adds the world’s own spells to transcript highlights', async () => {
  const r = await ok('POST', `${C()}/match`, T.jess, { text: 'She casts Glimmerlash, then Fireball at the goblins.', spoken: true });
  const g = r.matches.find((m: any) => m.term === 'Glimmerlash');
  assert.equal(g.source, 'compendium');
  assert.ok(g.id.startsWith('spell:'));
  assert.ok(r.matches.some((m: any) => m.term === 'Fireball' && m.source === 'module'));
  // A GM-only item never lights up for a player.
  const p = await ok('POST', `${C()}/match`, T.jess, { text: 'He swings the Thornspear.' });
  assert.equal(p.matches.some((m: any) => m.term === 'Thornspear'), false);
  const gm = await ok('POST', `${C()}/match`, T.gm, { text: 'He swings the Thornspear.' });
  assert.equal(gm.matches.some((m: any) => m.term === 'Thornspear'), true);
});

test('TestCompendium_assistant tools search it for GM and players', () => {
  const f = FEATURES.find((x) => x.id === 'compendium')!;
  const s = f.mcpTools!.find((t) => t.name === 'search_compendium')!;
  assert.ok(!s.write && !s.gmOnly && !s.playerOnly);
  assert.equal(s.call({ query: 'thorn', kind: 'weapon', homebrew: true }).path, '/compendium?q=thorn&kind=weapon&sourceType=homebrew&limit=10');
  const r = f.mcpTools!.find((t) => t.name === 'read_compendium_entry')!;
  assert.equal(r.call({ id: 'spell:w:1' }).path, '/compendium/entry/spell%3Aw%3A1');
});

test('TestCompendium_match as a list: a common one-word name (Dagger) counts on the sheet, not in speech', async () => {
  const text = 'Dagger\nLight Crossbow\nSecond Wind';
  const spoken = (await ok('POST', `/api/worlds/${W}/compendium/match`, T.jess, { text, spoken: true })).matches.map((m: any) => m.term);
  const list = (await ok('POST', `/api/worlds/${W}/compendium/match`, T.jess, { text, list: true })).matches.map((m: any) => m.term);
  assert.ok(!spoken.includes('Dagger'), 'a transcript does not outline "dagger"');
  assert.ok(list.includes('Dagger') && list.includes('Light Crossbow'), `as a list: ${list.join(', ')}`);
});

test('TestCompendium_one version per name: newest wins, the rest are alternatives the GM may allow or use', async () => {
  const names = async (n: string, t = T.gm) => (await ok('GET', `${C()}?q=${encodeURIComponent(n)}&limit=50`, t)).entries.filter((e: any) => e.name === n);
  // Both cores on, 2014 listed first: the 2024 Fireball still wins, the 2014 one is its alternative.
  await ok('PUT', `/api/worlds/${W}/modules/enabled`, T.gm, { ids: ['dnd-2014', 'dnd-2024'] });
  let fb = await names('Fireball');
  assert.deepEqual(fb.map((e: any) => e.source), ['dnd-2024']);
  assert.deepEqual(fb[0].alternatives.map((a: any) => [a.sourceName, a.inUse]), [['5e 2014 (SRD 5.1)', false]]);
  // The same for items, monsters and conditions.
  for (const n of ['Longsword', 'Owlbear', 'Blinded']) assert.equal((await names(n)).length, 1, n);
  // The official-book spells (facts only) are in the Compendium too.
  assert.equal((await names('Toll the Dead')).length, 1);
  // Quotes fold: a curly apostrophe finds the straight one.
  assert.ok((await ok('GET', `${C()}?q=${encodeURIComponent('Dragon’s Breath')}`, T.gm)).total >= 1);
  // A homebrew Fireball is an alternative, not a second Fireball; the GM allows it, then uses it.
  const hb = await ok('POST', `/api/worlds/${W}/spells/s`, T.gm, { name: 'Fireball', level: 3, school: 'Evocation', text: 'House fireball.' });
  fb = await names('Fireball');
  assert.equal(fb.length, 1);
  assert.ok(fb[0].alternatives.some((a: any) => a.id === `spell:${hb.id}` && !a.inUse));
  const alt = await ok('GET', `${C()}/entry/${encodeURIComponent(`spell:${hb.id}`)}`, T.gm);
  assert.equal(alt.inUse, false);
  await ok('PUT', `${C()}/entry/${encodeURIComponent(`spell:${hb.id}`)}/version`, T.gm, { role: 'allowed' });
  assert.equal((await names('Fireball')).length, 2);
  await ok('PUT', `${C()}/entry/${encodeURIComponent(`spell:${hb.id}`)}/version`, T.gm, { role: 'main' });
  assert.deepEqual((await names('Fireball')).map((e: any) => e.id), [`spell:${hb.id}`]);
  // The Codex follows the Compendium's pick for a spell from the world's list.
  assert.equal((await ok('GET', `/api/worlds/${W}/spells/list?q=fireball&limit=20`, T.gm)).spells.filter((s: any) => s.name === 'Fireball')[0].id, hb.id);
  assert.equal((await call('PUT', `${C()}/entry/${encodeURIComponent(`spell:${hb.id}`)}/version`, T.jess, { role: null })).status, 403);
  await ok('PUT', `${C()}/entry/${encodeURIComponent(`spell:${hb.id}`)}/version`, T.gm, { role: null });
  await ok('DELETE', `/api/worlds/${W}/spells/s/${hb.id}`, T.gm);
  // A custom item named like a book item is an alternative too.
  await ok('POST', `/api/worlds/${W}/shop/items`, T.gm, { name: 'Longsword', type: 'weapon', description: 'Ours.' });
  const ls = await names('Longsword');
  assert.equal(ls.length, 1);
  assert.ok(ls[0].alternatives.some((a: any) => a.sourceName === 'Custom'));
  await ok('PUT', `/api/worlds/${W}/modules/enabled`, T.gm, { ids: ['dnd-2024'] });
});
