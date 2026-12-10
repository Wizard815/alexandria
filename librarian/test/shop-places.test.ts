// Shops by place and by template: the Spell scribe and Master craftsman kinds, a template's items always stocked,
// shop templates built from blocks, a shop saved as a template, and "the party is here": arriving in a town opens
// its shops (per each shop's setting), leaving hides them, shops in no town are never touched, players learn only
// the town's public name.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { generateShop } from '../src/features/shop/gen.ts';
import { arriveAt } from '../src/features/shop/index.ts';
import { specFromBlocks } from '../src/features/shop/blocks.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const P = () => `/api/worlds/${W}/shop`;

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

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-shop-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Shopland', gmAccountId: ID.gm })).id;
  for (const [u, c] of [['jess', 'Jess'], ['tom', 'Tom']]) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: u, password: 'player pass 123', characterName: c });
    T[u] = j.token; ID[u] = j.account.id;
  }
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'guest' });
  T.guest = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'visitor', password: 'guest pass 1234', characterName: 'Visitor' })).token;
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestShopPlaces_NewKindsStockWhatTheySell', async () => {
  const scribe = await generateShop(deps, W, { kind: 'spell scribe', size: 'city', level: 9, seed: 's' });
  assert.equal(scribe.kind, 'scribe');
  assert.ok(scribe.stock.some((l) => /scroll/i.test(l.name)), 'a scribe sells scrolls');
  assert.ok(scribe.stock.every((l) => !/sword|armor|plate/i.test(l.name)), 'and no arms');
  const craft = await generateShop(deps, W, { kind: 'artisan', size: 'town', level: 3, seed: 'c' });
  assert.equal(craft.kind, 'craftsman');
  assert.ok(craft.stock.length > 0);
  const cfg = await ok('GET', `${P()}/config`, T.jess);
  assert.ok(cfg.kinds.some((k: any) => k.id === 'scribe') && cfg.kinds.some((k: any) => k.id === 'craftsman'));
  assert.deepEqual(cfg.groups.map((g: any) => g.id), ['magic', 'weapons', 'armor', 'alchemy', 'spells', 'craftsmen', 'general', 'other']);
});

test('TestShopPlaces_TemplateItemsAreAlwaysStocked', async () => {
  const dr = await generateShop(deps, W, { kind: 'alchemist', size: 'village', level: 2, seed: 'x', stock: ['Longsword', 'Gloves of Nowhere'] });
  assert.ok(dr.stock.some((l) => l.name === 'Longsword'), 'a named item is stocked even outside the kind');
  assert.ok(dr.notes.some((n) => n.includes('Gloves of Nowhere')), 'a missing name is reported');
});

test('TestShopPlaces_BlocksBecomeTheGeneratorsFields', () => {
  const sp = specFromBlocks([{ kind: 'kind', text: 'scribe' }, { kind: 'item', text: 'Ink' }, { kind: 'item', text: 'ink' }, { kind: 'count', text: '', n: 8 }, { kind: 'markup', text: '', n: -10 }, { kind: 'rarity', text: 'Uncommon' }, { kind: 'theme', text: 'Elven script' }, { kind: 'price', text: 'Scrolls at book price.' }]);
  assert.equal(sp.shopType, 'Spell scribe (scrolls)');
  assert.deepEqual(sp.stock, ['Ink']);
  assert.match(sp.guide, /8 items/);
  assert.match(sp.guide, /discount 10%/);
  assert.match(sp.guide, /max rarity uncommon/);
  assert.equal(sp.priceNotes, 'Scrolls at book price.');
});

test('TestShopPlaces_TemplateFromBlocksMakesAShop', async () => {
  const t = await ok('POST', `/api/worlds/${W}/templates`, T.gm, { kind: 'shop', name: 'Swamp scribe', spec: { blocks: [{ kind: 'kind', text: 'scribe' }, { kind: 'item', text: 'Longsword' }, { kind: 'count', n: 5, text: '' }, { kind: 'theme', text: 'mossy' }] } });
  // The server writes the generator's fields from the blocks.
  assert.equal(t.spec.shopType, 'Spell scribe (scrolls)');
  assert.deepEqual(t.spec.stock, ['Longsword']);
  assert.equal(t.spec.blocks.length, 4);
  const list = await ok('GET', `${P()}/templates`, T.gm);
  const mine = list.templates.find((x: any) => x.id === t.id);
  assert.equal(mine.kind, 'scribe');
  const g = await ok('POST', `${P()}/generate`, T.gm, { templateId: t.id, size: 'town', level: 5, seed: 'q' });
  assert.equal(g.draft.kind, 'scribe');
  assert.ok(g.draft.stock.some((l: any) => l.name === 'Longsword'));
  assert.ok(g.draft.stock.length <= 5 || g.draft.stock.length === 1);
  assert.equal(g.draft.template.id, t.id);
  const saved = await ok('POST', `${P()}/generate`, T.gm, { templateId: t.id, size: 'town', level: 5, seed: 'q', save: true, hereStatus: 'closed' });
  assert.equal(saved.shop.hereStatus, 'closed');
  assert.equal(saved.shop.gen.templateId, t.id);
  // Players and a wrong id.
  assert.equal((await call('GET', `${P()}/templates`, T.jess)).status, 403);
  assert.equal((await call('POST', `${P()}/generate`, T.gm, { templateId: 'tpl_nope' })).status, 400);
  // A shop saved back as a template keeps its kind and shelves.
  const back = await ok('POST', `${P()}/shops/${saved.shop.id}/template`, T.gm, { name: 'Copy of the swamp scribe' });
  const got = await ok('GET', `/api/worlds/${W}/templates/${back.template.id}`, T.gm);
  assert.equal(got.spec.shopType, 'Spell scribe (scrolls)');
  assert.ok(got.spec.stock.includes('Longsword'));
  assert.ok(got.spec.blocks.some((b: any) => b.kind === 'count'));
});

test('TestShopPlaces_PartyArrivingOpensTheTownsShops', async () => {
  const town = await ok('POST', `${P()}/towns`, T.gm, { name: 'Brindle', description: 'A river market.' });
  const other = await ok('POST', `${P()}/towns`, T.gm, { name: 'Oakhollow' });
  const mk = async (name: string, townId: string | null, hereStatus: string, status = 'hidden') => (await ok('POST', `${P()}/shops`, T.gm, { name, kind: 'general', status, townId, hereStatus })).id as string;
  const a = await mk('Brindle Goods', town.id, 'open');
  const b = await mk('Brindle Night Market', town.id, 'closed');
  const c = await mk('Brindle Secret Den', town.id, 'stay');
  const g = await mk('Wandering Pedlar', null, 'open', 'open');
  const o = await mk('Oak Smith', other.id, 'open');
  const st = async (id: string) => (await ok('GET', `${P()}/shops/${id}`, T.gm)).status;

  // Players cannot move the party.
  assert.equal((await call('POST', `${P()}/here`, T.jess, { townId: town.id })).status, 403);
  const r = await ok('POST', `${P()}/here`, T.gm, { name: 'brindle' });
  assert.equal(r.here.townId, town.id);
  assert.deepEqual([await st(a), await st(b), await st(c), await st(g), await st(o)], ['open', 'closed', 'hidden', 'open', 'hidden']);
  // Players see the town's name, not its id, and which shops are here.
  const pl = await ok('GET', `${P()}/shops`, T.jess);
  assert.equal(pl.here.name, 'Brindle');
  assert.ok(pl.groups.some((g: any) => g.id === 'spells'));
  assert.equal(pl.here.townId, undefined);
  assert.equal(pl.shops.find((s: any) => s.id === a).here, true);
  assert.equal(pl.shops.find((s: any) => s.id === g).here, false);
  assert.ok(!pl.shops.some((s: any) => s.id === c), 'a stay shop stays hidden');
  assert.equal(pl.shops.find((s: any) => s.id === a).group, 'general');

  // Travel on: Brindle's following shops hide again, Oakhollow's open. The general list is untouched.
  const moved = arriveAt(deps, W, { townId: other.id }, { via: 'travel' })!;
  assert.equal(moved.left?.name, 'Brindle');
  assert.deepEqual([await st(a), await st(b), await st(c), await st(g), await st(o)], ['hidden', 'hidden', 'hidden', 'open', 'open']);
  const towns = await ok('GET', `${P()}/towns`, T.gm);
  assert.equal(towns.towns.find((t: any) => t.id === other.id).here, true);
  assert.equal(towns.here.via, 'travel');
  // No match is null, not a move.
  assert.equal(arriveAt(deps, W, { name: 'Atlantis' }), null);
  // Leave town: on the road, Oakhollow hides.
  await ok('POST', `${P()}/here`, T.gm, { townId: null });
  assert.equal(await st(o), 'hidden');
  assert.equal((await ok('GET', `${P()}/here`, T.jess)).here, null);
  // A location page finds its town.
  await ok('POST', `${P()}/here`, T.gm, { townId: town.id });
  await ok('DELETE', `${P()}/towns/${town.id}`, T.gm);
  assert.equal((await ok('GET', `${P()}/here`, T.gm)).here, null, 'deleting the town the party is in leaves them on the road');
});
