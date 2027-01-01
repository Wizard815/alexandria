// The world's money: which coins it uses, its price level (inflation), whose prices are the standard, and what follows
// them (shops, tavern menus, generated items, treasure when the GM ties it in).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { itemHints } from '../src/features/shop/assist.ts';
import { makeCtx } from '../src/features/sculpt/ctx.ts';
import { runExpr } from '../src/features/sculpt/gens.ts';
import { createApp } from '../src/app.ts';
import { atLevel, cleanCoins, coinList, coinsText } from '../src/core/money.ts';
import { genCoins } from '../src/features/quickgen/api.ts';
import { correctPrices } from '../src/features/shop/reprice.ts';
import { builtin } from '../src/features/modules/store.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
let W = '';
async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(`${base}${url.startsWith('/api') ? '' : `/api/worlds/${W}`}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const row = (v: any, name: string) => v.groups.flatMap((g: any) => g.rows).find((x: any) => x.name === name);

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-money-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Coinland', gmAccountId: gm })).id;
  const inv = await ok('POST', '/invites', T.gm, { role: 'player' });
  T.jess = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' })).token;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestMoney_CoinsInUse', () => {
  assert.deepEqual(coinList('pp,gp,sp,cp'), ['pp', 'gp', 'sp', 'cp']);
  assert.deepEqual(coinList('nonsense'), ['gp', 'sp', 'cp']);
  assert.equal(cleanCoins('cp,sp,gp,pp'), 'pp,gp,sp,cp');
  assert.equal(cleanCoins('gp,sp,cp'), 'gsc', 'a set with an older name keeps that name');
  assert.throws(() => cleanCoins('gp,doubloon'));
  assert.throws(() => cleanCoins(''));
  assert.equal(coinsText(4365, 'pp,gp,sp,cp'), '4 pp, 3 gp, 6 sp, 5 cp');
  assert.equal(coinsText(4365, 'all'), '4 pp, 3 gp, 1 ep, 1 sp, 5 cp');
  assert.equal(coinsText(1250, 'gold'), '12.5 gp');
  assert.equal(coinsText(125, 'gp,sp'), '1 gp, 2.5 sp', 'coins too small to pay show as part of the smallest');
  assert.equal(coinsText(0, 'gsc'), '0 cp');
});

test('TestMoney_PriceLevelIsTidyAndNeverFree', () => {
  assert.equal(atLevel(1500, 0), 1500);
  assert.equal(atLevel(1500, 20), 1800);
  assert.equal(atLevel(1, -90), 1, 'a torch still costs a copper');
  assert.equal(atLevel(41_500, 7), 44_400, 'whole gold from 100 gp');
  assert.equal(atLevel(0, 50), 0);
});

test('TestMoney_CoinRollsUseTheWorldsCoins', () => {
  for (const coins of ['pp,gp,sp,cp', 'gp,sp', 'sp,cp', 'pp,gp', 'gp', 'cp', 'pp']) for (let i = 0; i < 40; i++) for (const mode of ['individual', 'hoard']) {
    const c = genCoins({ mode, level: 1 + (i % 20), seed: `s${i}`, coins });
    const used = coinList(coins);
    for (const k of ['pp', 'gp', 'ep', 'sp', 'cp'] as const) { assert.ok(Number.isInteger(c[k]) && c[k] >= 0); if (!used.includes(k)) assert.equal(c[k], 0, `${coins} gave ${k}`); }
    assert.equal(c.pp * 1000 + c.gp * 100 + c.ep * 50 + c.sp * 10 + c.cp, c.totalCp);
    assert.ok(c.totalCp > 0);
  }
  const plain = genCoins({ mode: 'hoard', level: 5, seed: 'x', coins: 'cp' }).totalCp;
  assert.equal(genCoins({ mode: 'hoard', level: 5, seed: 'x', coins: 'cp', pricePct: 50 }).totalCp, plain * 1.5);
});

test('TestMoney_PageShowsPricesAndIsTheGMs', async () => {
  assert.equal((await call('GET', '/money', T.jess)).status, 403);
  assert.equal((await call('PUT', '/money', T.jess, { pricePct: 50 })).status, 403);
  const v = await ok('GET', '/money', T.gm);
  assert.equal(v.pricePct, 0);
  assert.equal(v.basis, 'dnd-2024');
  assert.deepEqual(v.groups.map((g: any) => g.id), ['goods', 'magic', 'crafting', 'services']);
  assert.equal(row(v, 'Longbow').cp, 5000);
  assert.equal(row(v, 'Materials for plate armor').cp, 75_000);
  assert.equal(row(v, 'Skilled hireling').now, '2 gp');
  const up = await ok('PUT', '/money', T.gm, { pricePct: 20, coins: ['pp', 'gp', 'sp', 'cp'] });
  assert.equal(up.coins, 'pp,gp,sp,cp');
  assert.equal(row(up, 'Longsword').now, '18 gp');
  assert.equal((await ok('GET', '/settings', T.gm)).shopWorldPricePct, 20, 'shops read the same setting');
  for (const bad of [{}, { pricePct: 900 }, { pricePct: 'lots' }, { coins: ['gp', 'xx'] }, { basis: 'nope' }, { lootFollows: 'yes' }]) assert.equal((await call('PUT', '/money', T.gm, bad)).status, 400, JSON.stringify(bad));
});

test('TestMoney_ShopsTavernsAndItemsFollow', async () => {
  await ok('PUT', '/money', T.gm, { pricePct: 0, coins: ['gp', 'sp', 'cp'] });
  const items = await ok('GET', '/shop/items?q=longsword', T.gm);
  const sword = items.items.find((x: any) => x.name === 'Longsword');
  const shop = await ok('POST', '/shop/shops', T.gm, { name: 'Smith', kind: 'blacksmith', status: 'open' });
  await ok('POST', `/shop/shops/${shop.id}/stock`, T.gm, { itemId: sword.id, qty: 1 });
  const price = async () => (await ok('GET', `/shop/shops/${shop.id}`, T.jess)).stock[0].priceCp;
  const tavern = async () => String((await ok('POST', '/generators/generate', T.gm, { kind: 'tavern', seed: 'inn' })).md);
  const gen = async () => (await ok('GET', '/quickgen/items?rarity=uncommon&seed=a&count=1', T.gm)).items[0].priceGp;
  const loot = async () => (await ok('GET', '/quickgen/coins?mode=hoard&level=5&seed=a', T.gm)).totalCp;
  const [p0, t0, g0, l0] = [await price(), await tavern(), await gen(), await loot()];
  assert.equal(p0, 1500);
  assert.match(t0, /private room: 5 sp/i);
  await ok('PUT', '/money', T.gm, { pricePct: 100 });
  assert.equal(await price(), 3000);
  assert.match(await tavern(), /private room: 1 gp/i);
  assert.equal(await gen(), g0 * 2);
  assert.equal(await loot(), l0, 'treasure stays as rolled unless the GM ties it in');
  await ok('PUT', '/money', T.gm, { lootFollows: true });
  assert.equal(await loot(), l0 * 2);
  await ok('PUT', '/money', T.gm, { pricePct: 0, lootFollows: false });
});

test('TestMoney_GemsArtAndMinervasItemPricesFollow', async () => {
  const loot = () => runExpr(makeCtx(deps, W, false), 'gen:valuables count=6', 'seed', 'loot', () => '');
  const hint = () => itemHints(deps.db, W, 'How much would a Longsword go for?').text;
  await ok('PUT', '/money', T.gm, { pricePct: 0, coins: ['gp', 'sp', 'cp'] });
  const gold = (s: string) => [...s.matchAll(/\(([\d,]+) gp\)/g)].map((m) => Number(m[1].replace(/,/g, '')));
  const book = gold(loot());
  assert.equal(book.length, 6);
  assert.match(hint(), /Longsword \([^)]*; 15 gp; id/);
  await ok('PUT', '/money', T.gm, { pricePct: 100 });
  assert.deepEqual(gold(loot()), book.map((x) => x * 2), 'without the treasure switch too');
  assert.match(hint(), /costs 30 gp in this world, 15 gp by the book/);
  const sword = (await ok('GET', '/shop/items?q=longsword', T.gm)).items.find((x: any) => x.name === 'Longsword');
  assert.deepEqual([sword.costCp, sword.worldCp], [1500, 3000]);
  await ok('PUT', '/money', T.gm, { pricePct: -90 });
  assert.match(loot(), / sp\)/);
  await ok('PUT', '/money', T.gm, { pricePct: 0 });
});

test('TestMoney_AnotherModulesPricesKeepWhatTheGMSet', async () => {
  await ok('PUT', '/modules/enabled', T.gm, { ids: ['dnd-2024', 'dnd-2014'] });
  const v = await ok('GET', '/money', T.gm);
  assert.deepEqual(v.modules.map((m: any) => m.id), ['dnd-2024', 'dnd-2014']);
  const find = async (n: string) => (await ok('GET', `/shop/items?q=${encodeURIComponent(n)}&limit=500`, T.gm)).items.find((x: any) => x.name === n);
  const kit = await find("Priest's Pack");
  assert.equal(kit.costCp, 3300);
  const dagger = await find('Dagger');
  await ok('PATCH', `/shop/items/${dagger.id}`, T.gm, { cost: '9 gp' });
  const out = await ok('PUT', '/money', T.gm, { basis: 'dnd-2014' });
  assert.equal(out.basis, 'dnd-2014');
  assert.ok(out.repriced >= 1);
  assert.equal((await find("Priest's Pack")).costCp, 1900);
  assert.equal((await find('Dagger')).costCp, 900, 'the GM’s own price stays');
  const mine = row(out, 'Dagger');
  assert.deepEqual([mine.cp, mine.from], [900, 'Your item list']);
  await ok('PUT', '/money', T.gm, { basis: 'dnd-2024' });
  assert.equal((await find("Priest's Pack")).costCp, 3300, 'and back again');
});

test('TestMoney_WrongBuiltInPricesAreCorrectedOnce', async () => {
  const cost = (n: string) => (builtin('dnd-2024')!.terms.find((t) => t.kind === 'item' && t.term === n)!.data as any).cost;
  assert.deepEqual(cost('Longbow'), { quantity: 50, unit: 'gp' });
  assert.deepEqual(cost('Blanket'), { quantity: 5, unit: 'sp' });
  const set = deps.db.prepare('UPDATE shop_items SET cost_cp = ?, updated_by = ? WHERE name = ?');
  set.run(500, null, 'Longbow'); set.run(500, 'acc_gm', 'Spear');
  correctPrices(deps.db);
  const get = (n: string) => (deps.db.prepare('SELECT cost_cp FROM shop_items WHERE name = ?').get(n) as any).cost_cp;
  assert.equal(get('Longbow'), 5000);
  assert.equal(get('Spear'), 500, 'a price the GM edited stays');
});

test('TestMoney_PricesFollowWhenTheStandardIsTurnedOffAndBackOn', async () => {
  const cost = (n: string) => (deps.db.prepare('SELECT cost_cp FROM shop_items WHERE world_id = ? AND name = ?').get(W, n) as any).cost_cp;
  const pack = () => cost("Priest's Pack");
  await ok('PUT', '/modules/enabled', T.gm, { ids: ['dnd-2024', 'dnd-2014'] });
  await ok('PUT', '/money', T.gm, { basis: 'dnd-2014' });
  assert.equal(pack(), 1900);
  await ok('PUT', '/modules/enabled', T.gm, { ids: ['dnd-2024'] });
  assert.equal(pack(), 3300, 'the standard is off: back to the module that is on');
  await ok('PUT', '/modules/enabled', T.gm, { ids: ['dnd-2024', 'dnd-2014'] });
  assert.equal(pack(), 1900, 'on again: the GM’s pick counts again');
  // A restart does not touch a world whose prices come from another module, even at an old wrong price.
  deps.db.prepare("UPDATE shop_items SET cost_cp = 500, updated_by = NULL, source = 'dnd-2024' WHERE world_id = ? AND name = 'Longbow'").run(W);
  correctPrices(deps.db);
  assert.equal(cost('Longbow'), 500);
  await ok('PUT', '/money', T.gm, { basis: 'dnd-2024' });
  assert.equal(cost('Longbow'), 5000, 'picking the standard puts it right, edited by nobody');
});
