// What shops stock and what things cost: the priced versions of "rarity varies" items, each kind's staples, price
// ceilings by settlement, templates keeping their kind, drafts showing real prices, and fair buying and selling.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all, one, run } from '../src/core/db.ts';
import { generateShop } from '../src/features/shop/gen.ts';
import { ensureSeeded } from '../src/features/shop/items.ts';
import { haggleOutcome, haggleTemper, purchaseRep, sellUnit } from '../src/features/shop/market.ts';
import { shopKindFor } from '../src/features/shop/templated.ts';
import { KIND_LABEL, SHOP_KINDS } from '../src/features/templates/shopblocks.ts';

let base = ''; let server: any; let tmp = ''; let deps: any; let W = '';
const T: Record<string, string> = {}; const ID: Record<string, string> = {};
const P = () => `/api/worlds/${W}/shop`;
async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const item = (name: string) => one<any>(deps.db, 'SELECT * FROM shop_items WHERE world_id = ? AND name = ?', W, name);
const setCoin = (cp: number) => { run(deps.db, 'DELETE FROM ledger WHERE world_id = ? AND owner = ?', W, ID.jess); run(deps.db, `INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, ?, ?, 'Test', ?, ?, 'approved')`, `led_${Math.random()}`, W, ID.jess, cp, ID.gm, new Date().toISOString()); };

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-shopstock-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Stockland', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' });
  T.jess = j.token; ID.jess = j.account.id;
  await generateShop(deps, W, {});
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestShopStock_VariesItemsGetPricedVersions', () => {
  assert.deepEqual([item('Shield').rarity, item('Shield').cost_cp], ['mundane', 1000], 'the plain Shield, not the unpriced +1, +2 or +3 entry');
  assert.deepEqual([item('Longsword, +1').rarity, item('Longsword, +1').cost_cp], ['uncommon', 41500]);
  assert.equal(item('Plate Armor, +1').rarity, 'rare');
  assert.equal(item('Shield, +1').rarity, 'uncommon');
  assert.ok(item('Arrow, +1'));
  assert.deepEqual([item('Potion of Healing (greater)').rarity, item('Potion of Healing (greater)').type], ['uncommon', 'potion']);
  const s = item('Spell Scroll: Fireball');
  assert.deepEqual([s.type, s.rarity, s.cost_cp], ['scroll', 'uncommon', 20000]);
  assert.match(s.properties, /Level 3 spell.*Wizard.*save DC 15, attack \+7/);
  assert.match(s.attribution, /Creative Commons Attribution 4\.0/);
  assert.equal(item('Case, Map or Scroll').type, 'gear', 'a scroll case is not a scroll');
});

test('TestShopStock_OldWorldsGetTheVersionsOnceAndKeepTheGMsChanges', () => {
  // An entry the GM edited themselves is left alone.
  const was = item('Shield').description;
  run(deps.db, `UPDATE shop_items SET rarity = 'varies', cost_cp = NULL, description = 'My own text', updated_by = 'acc_gm' WHERE world_id = ? AND name = 'Shield'`, W);
  run(deps.db, 'UPDATE shop_meta SET seed_version = 0 WHERE world_id = ?', W);
  ensureSeeded(deps.db, W, []);
  assert.deepEqual([item('Shield').description, item('Shield').cost_cp], ['My own text', null]);
  run(deps.db, `UPDATE shop_items SET description = ?, updated_by = NULL WHERE world_id = ? AND name = 'Shield'`, was, W);
  // A world filled before the versions existed: the unpriced Shield, no versions, and an item the GM deleted.
  run(deps.db, `DELETE FROM shop_items WHERE world_id = ? AND (tags LIKE '%spell-scroll%' OR tags LIKE '%plus-item%' OR name LIKE 'Potion of Healing (%' OR name = 'Torch')`, W);
  run(deps.db, `UPDATE shop_items SET rarity = 'varies', cost_cp = NULL, gm_notes = 'my note' WHERE world_id = ? AND name = 'Shield'`, W);
  run(deps.db, `UPDATE shop_items SET cost_cp = 1234 WHERE world_id = ? AND name = 'Longsword'`, W);
  run(deps.db, 'UPDATE shop_meta SET seed_version = 0 WHERE world_id = ?', W);
  ensureSeeded(deps.db, W, []);
  assert.deepEqual([item('Shield').cost_cp, item('Shield').gm_notes], [1000, 'my note']);
  assert.ok(item('Spell Scroll: Fireball') && item('Longsword, +1') && item('Potion of Healing (greater)'));
  assert.equal(item('Longsword').cost_cp, 1234, "the GM's own price stays");
  assert.equal(item('Torch'), undefined, 'what the GM deleted stays deleted');
  // Once: a version the GM deletes later does not come back.
  run(deps.db, `DELETE FROM shop_items WHERE world_id = ? AND name = 'Longsword, +1'`, W);
  ensureSeeded(deps.db, W, []);
  assert.equal(item('Longsword, +1'), undefined);
});

test('TestShopStock_StaplesScrollsAndPriceCeilings', async () => {
  const scrolls = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const seed = `s${i}`;
    const names = async (o: object) => (await generateShop(deps, W, { seed, level: 5, ...o })).stock.map((x) => x.name);
    const store = await names({ kind: 'general', size: 'town' });
    assert.ok(store.includes('Rations') && store.includes('Rope'), store.join());
    assert.ok((await names({ kind: 'alchemist', size: 'hamlet' })).includes('Potion of Healing'));
    assert.ok((await names({ kind: 'armorer', size: 'village' })).includes('Shield'));
    const scribe = await generateShop(deps, W, { kind: 'scribe', size: 'city', level: 7, seed });
    const sc = scribe.stock.filter((x) => x.name.startsWith('Spell Scroll: '));
    assert.ok(sc.length >= 4, `a scribe sells scrolls of real spells (${sc.length})`);
    sc.forEach((x) => scrolls.add(x.name));
    for (const kind of ['armorer', 'curio', 'blacksmith']) {
      const h = await generateShop(deps, W, { kind, size: 'hamlet', level: 10, seed });
      assert.ok(h.stock.every((x) => x.rarity !== 'mundane' || x.costCp! <= 10_000), `${kind}: ${JSON.stringify(h.stock.map((x) => [x.name, x.costCp]))}`);
    }
  }
  assert.ok(scrolls.size > 40, `scribes differ (${scrolls.size} different scrolls)`);
});

test('TestShopStock_EveryKindSurvivesATemplate', async () => {
  for (const k of SHOP_KINDS) { assert.equal(shopKindFor(KIND_LABEL[k]), k); assert.equal(shopKindFor(k), k); }
  const g = await ok('POST', `${P()}/generate`, T.gm, { kind: 'blacksmith', size: 'town', level: 5, seed: 'tp', save: true });
  const t = await ok('POST', `${P()}/shops/${g.shop.id}/template`, T.gm, {});
  const again = await ok('POST', `${P()}/generate`, T.gm, { templateId: t.template.id, size: 'town', level: 5, seed: 'other' });
  assert.equal(again.draft.kind, 'blacksmith');
  // The template's keeper block is the new keeper's manner.
  assert.equal(again.draft.keeper.personality, g.shop.keeper.personality);
});

test('TestShopStock_ThemeMatchesWholeWords', async () => {
  run(deps.db, `INSERT INTO shop_items (id, world_id, name, name_key, type, cost_cp, description, created_at, updated_at) VALUES ('sit_old', ?, 'Old Map', 'old map', 'gear', 100, '', '', ''), ('sit_gold', ?, 'Golden Fork', 'golden fork', 'gear', 100, '', '', '')`, W, W);
  let old = 0; let gold = 0;
  for (let i = 0; i < 150; i++) { const d = await generateShop(deps, W, { kind: 'general', size: 'town', level: 3, theme: 'old', seed: `t${i}` }); if (d.stock.some((x) => x.name === 'Old Map')) old++; if (d.stock.some((x) => x.name === 'Golden Fork')) gold++; }
  assert.ok(old > gold * 1.5, `"old" favours Old Map (${old}) over Golden Fork (${gold})`);
});

test('TestShopStock_DraftPricesAreThePricesPlayersSee', async () => {
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { shopWorldPricePct: 50 });
  const town = await ok('POST', `${P()}/towns`, T.gm, { name: 'Siegeton', size: 'town', pricePct: 25 });
  const o = { kind: 'general', townId: town.id, level: 3, seed: 'dp' };
  const { draft } = await ok('POST', `${P()}/generate`, T.gm, o);
  const { shop } = await ok('POST', `${P()}/generate`, T.gm, { ...o, save: true, status: 'open' });
  assert.equal(draft.pricePct, 88);
  const seen = await ok('GET', `${P()}/shops/${shop.id}`, T.jess);
  for (const l of draft.stock) assert.equal(seen.stock.find((x: any) => x.name === l.name).priceCp, l.priceCp, l.name);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { shopWorldPricePct: 0 });
});

test('TestShopStock_BuyingSellingAndGoodwillAreFair', async () => {
  assert.deepEqual([purchaseRep(1), purchaseRep(1, false), purchaseRep(12_000, false), purchaseRep(1e9)], [1, 0, 2, 5]);
  assert.deepEqual([sellUnit(1000, 1300, 50), sellUnit(1000, 600, 50)], [500, 300]);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { shopSellBack: true });
  const rope = item('Rope');
  const shop = await ok('POST', `${P()}/shops`, T.gm, { name: 'Cut Price', kind: 'general', status: 'open', markupPct: -60, barterPct: 20, stock: [{ itemId: rope.id, qty: 50 }] });
  const line = shop.stock[0];
  setCoin(100_000);
  // The price moved after the dialog opened: nothing is charged.
  const old = line.priceCp;
  await ok('PATCH', `${P()}/shops/${shop.id}`, T.gm, { markupPct: 0 });
  assert.equal((await call('POST', `${P()}/shops/${shop.id}/buy`, T.jess, { stockId: line.id, expectCp: old })).status, 409);
  await ok('PATCH', `${P()}/shops/${shop.id}`, T.gm, { markupPct: -60 });
  // Ten small purchases in a day are one bit of goodwill.
  for (let i = 0; i < 10; i++) await ok('POST', `${P()}/shops/${shop.id}/buy`, T.jess, { stockId: line.id, expectCp: old });
  const mem = (await ok('GET', `${P()}/shops/${shop.id}/memory`, T.gm)).players.find((p: any) => p.accountId === ID.jess);
  assert.deepEqual([mem.rep, mem.purchases], [1, 10]);
  // A keeper who barely haggles turns an ordinary ask down; only a greedy one is an insult. The page hints, never the number.
  assert.deepEqual([5, 12, 40].map((askPct) => haggleOutcome({ askPct, barterPct: 2, rep: 0, roll: 0.5 }).mood), ['refused', 'refused', 'insulted']);
  assert.deepEqual([haggleTemper(0, 50), haggleTemper(4, 0), haggleTemper(10, 0), haggleTemper(10, 100)], ['none', 'tight', 'fair', 'keen']);
  // Selling it back at this cut-price shop pays less than it cost there; a quote saves nothing.
  const inv = one<any>(deps.db, `SELECT id FROM items WHERE world_id = ? AND owner = ? AND name = 'Rope'`, W, ID.jess);
  const q = await ok('POST', `${P()}/shops/${shop.id}/sell`, T.jess, { itemId: inv.id, qty: 3, quote: true });
  assert.deepEqual([q.known, q.unitCp, q.totalCp], [true, Math.floor(old / 2), Math.floor(old / 2) * 3]);
  assert.equal(all(deps.db, `SELECT 1 FROM shop_orders WHERE kind = 'sell' AND shop_id = ?`, shop.id).length, 0);
  // A quote never prices what the shop does not show: that would read the GM's item database.
  await ok('POST', `/api/worlds/${W}/inventory`, T.gm, { owner: ID.jess, name: 'Plate Armor', reason: 'test' });
  const plate = one<any>(deps.db, `SELECT id FROM items WHERE world_id = ? AND owner = ? AND name = 'Plate Armor'`, W, ID.jess);
  const hush = await ok('POST', `${P()}/shops/${shop.id}/sell`, T.jess, { itemId: plate.id, quote: true });
  assert.deepEqual([hush.known, hush.unitCp], [false, 0]);
  // One haggle a day on a line: once the deal is used the page knows not to offer another.
  assert.equal((await ok('GET', `${P()}/shops/${shop.id}`, T.jess)).stock[0].haggled, false);
  await ok('POST', `${P()}/shops/${shop.id}/haggle`, T.jess, { stockId: line.id, pct: 10 });
  await ok('POST', `${P()}/shops/${shop.id}/buy`, T.jess, { stockId: line.id });
  const after = (await ok('GET', `${P()}/shops/${shop.id}`, T.jess)).stock[0];
  assert.deepEqual([after.dealPct, after.haggled], [0, true]);
  assert.equal((await call('POST', `${P()}/shops/${shop.id}/haggle`, T.jess, { stockId: line.id, pct: 5 })).status, 429);
});
