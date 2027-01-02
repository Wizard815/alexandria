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
import { blocksFromText, specFromBlocks } from '../src/features/templates/shopblocks.ts';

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

test('TestShopPlaces_DescribeTheShopFillsTheBlocks', async () => {
  const bs = blocksFromText('A pricey elven scroll shop, about 10 things, nothing above rare, always has a Spellbook, run by a nervous gnome', ['Spellbook', 'Book', 'Longsword']);
  const of = (k: string) => bs.filter((b) => b.kind === k);
  assert.equal(of('kind')[0].text, 'scribe');
  assert.deepEqual(of('item').map((b) => b.text), ['Spellbook'], 'whole names only, longest first');
  assert.equal(of('count')[0].n, 10);
  assert.equal(of('markup')[0].n, 20);
  assert.equal(of('rarity')[0].text, 'rare');
  assert.equal(of('keeper')[0].text, 'a nervous gnome');
  const cheap = blocksFromText('a cheap blacksmith, 15% off, no magic, a dozen items');
  assert.equal(cheap[0].text, 'blacksmith');
  assert.equal(cheap.find((b) => b.kind === 'markup')!.n, -15);
  assert.ok(cheap.some((b) => b.kind === 'nomagic'));
  assert.equal(cheap.find((b) => b.kind === 'count')!.n, 12);
  // Over the API, with the world's item database; players cannot.
  const r = await ok('POST', `${P()}/templates/describe`, T.gm, { text: 'an armorer that always has Chain Mail and a Shield' });
  assert.equal(r.blocks[0].text, 'armorer');
  assert.ok(r.blocks.some((b: any) => b.kind === 'item' && b.text === 'Chain Mail'));
  assert.equal((await call('POST', `${P()}/templates/describe`, T.jess, { text: 'x' })).status, 403);
});

test('TestShopPlaces_GettingInTakesAFeeACodeWordOrTheGM', async () => {
  const mk = async (name: string, entry: unknown) => (await ok('POST', `${P()}/shops`, T.gm, { name, kind: 'fence', status: 'open', entry, goldCp: 1000 })).id as string;
  const item = (await ok('GET', `${P()}/items?q=dagger&limit=1`, T.gm)).items[0];
  const fee = await mk('Velvet Door', { kind: 'fee', feeCp: 500, hint: 'Five gold at the door.' });
  const pw = await mk('Rat Cellar', { kind: 'password', password: 'Moonless Night', hint: 'Knock twice.' });
  const sec = await mk('Under the Bridge', { kind: 'secret', hint: 'Somewhere near the river.' });
  for (const sid of [fee, pw, sec]) await ok('POST', `${P()}/shops/${sid}/stock`, T.gm, { itemId: item.id, qty: 5 });
  // At the door: no stock, no code word, no buying.
  const door = await ok('GET', `${P()}/shops/${pw}`, T.jess);
  assert.deepEqual(door.stock, []);
  assert.equal(door.door.inside, false);
  assert.equal(door.door.hint, 'Knock twice.');
  assert.ok(!JSON.stringify(door).toLowerCase().includes('moonless'), 'the code word never reaches a player');
  const line = (await ok('GET', `${P()}/shops/${pw}`, T.gm)).stock[0].id;
  assert.equal((await call('POST', `${P()}/shops/${pw}/buy`, T.jess, { stockId: line })).status, 403);
  // Code word: case and punctuation ignored.
  assert.equal((await call('POST', `${P()}/shops/${pw}/enter`, T.jess, { password: 'full moon' })).status, 403);
  await ok('POST', `${P()}/shops/${pw}/enter`, T.jess, { password: 'moonless-night!' });
  assert.equal((await ok('GET', `${P()}/shops/${pw}`, T.jess)).stock.length, 1);
  assert.deepEqual((await ok('GET', `${P()}/shops/${pw}`, T.tom)).stock, [], 'each player gets in on their own');
  // Fee: from their own coin, into the purse.
  assert.equal((await call('POST', `${P()}/shops/${fee}/enter`, T.tom, {})).status, 402);
  await ok('POST', `/api/worlds/${W}/live/ledger`, T.gm, { owner: ID.tom, amountCp: 800, note: 'test' });
  const before = (await ok('GET', `${P()}/shops/${fee}`, T.gm)).goldCp;
  await ok('POST', `${P()}/shops/${fee}/enter`, T.tom, {});
  assert.equal((await ok('GET', `${P()}/shops/${fee}`, T.gm)).goldCp, before + 500);
  // Secret: only the GM lets them in, and can turn them out.
  assert.equal((await call('POST', `${P()}/shops/${sec}/enter`, T.jess, {})).status, 403);
  await ok('POST', `${P()}/shops/${sec}/entries`, T.gm, { accountId: ID.jess });
  assert.equal((await ok('GET', `${P()}/shops/${sec}`, T.jess)).stock.length, 1);
  const g = await ok('POST', `${P()}/shops/${sec}/entries`, T.gm, { accountId: ID.jess, inside: false });
  assert.equal(g.entries.length, 0);
  assert.equal(g.entry.kind, 'secret');
  assert.equal((await call('POST', `${P()}/shops/${sec}/entries`, T.jess, { accountId: ID.jess })).status, 403);
  // A bad rule is refused.
  assert.equal((await call('POST', `${P()}/shops`, T.gm, { name: 'x', entry: { kind: 'fee' } })).status, 400);
});

test('TestShopPlaces_OpeningHoursCloseTheShopOnTheWorldClock', async () => {
  const item = (await ok('GET', `${P()}/items?q=dagger&limit=1`, T.gm)).items[0];
  const sid = (await ok('POST', `${P()}/shops`, T.gm, { name: 'Early Bakery', kind: 'general', status: 'open' })).id as string;
  await ok('POST', `${P()}/shops/${sid}/stock`, T.gm, { itemId: item.id, qty: 5 });
  const line = (await ok('GET', `${P()}/shops/${sid}`, T.gm)).stock[0].id;
  const m = (await ok('GET', `/api/worlds/${W}/clock`, T.gm)).minutes as number;
  const day = ((m % 1440) + 1440) % 1440;
  // Open from two hours from now for an hour: closed right now.
  await ok('PATCH', `${P()}/shops/${sid}`, T.gm, { hours: { always: false, from: (day + 120) % 1440, to: (day + 180) % 1440 } });
  const shut = await ok('GET', `${P()}/shops/${sid}`, T.jess);
  assert.equal(shut.status, 'closed');
  assert.match(shut.sign, /^Closed\. Opens at /);
  assert.deepEqual(shut.stock, []);
  const listed = (await ok('GET', `${P()}/shops`, T.jess)).shops.find((x: any) => x.id === sid);
  assert.equal(listed.status, 'closed');
  assert.equal(listed.stockCount, 0);
  assert.equal((await call('POST', `${P()}/shops/${sid}/buy`, T.jess, { stockId: line })).status, 409);
  const gm = await ok('GET', `${P()}/shops/${sid}`, T.gm);
  assert.equal(gm.status, 'open', 'the GM still sees the status they set');
  assert.equal(gm.openNow, false);
  assert.match(gm.afterHours, /Opens at/);
  // Two hours pass: the doors open.
  await ok('POST', `/api/worlds/${W}/clock/advance`, T.gm, { minutes: 125 });
  const open = await ok('GET', `${P()}/shops/${sid}`, T.jess);
  assert.equal(open.status, 'open');
  assert.equal(open.stock.length, 1);
  assert.equal((await ok('GET', `${P()}/shops/${sid}`, T.gm)).closesInMin, 55);
  // Open all day and night again.
  await ok('PATCH', `${P()}/shops/${sid}`, T.gm, { hours: { always: true } });
  assert.equal((await ok('GET', `${P()}/shops/${sid}`, T.gm)).hours.always, true);
});

test('TestShopPlaces_WorldPriceLevelScalesEveryPrice', async () => {
  const item = (await ok('GET', `${P()}/items?q=dagger&limit=1`, T.gm)).items[0];
  const sid = (await ok('POST', `${P()}/shops`, T.gm, { name: 'Coin Test', kind: 'general', status: 'open' })).id as string;
  await ok('POST', `${P()}/shops/${sid}/stock`, T.gm, { itemId: item.id, qty: 5 });
  const before = (await ok('GET', `${P()}/shops/${sid}`, T.jess)).stock[0].priceCp as number;
  assert.equal(before, item.costCp, 'book price with no levels');
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { shopWorldPricePct: 60 });
  assert.equal((await ok('GET', `${P()}/shops/${sid}`, T.jess)).stock[0].priceCp, Math.round(item.costCp * 1.6), 'gold 1.6x as common: 1.6x the price');
  assert.equal((await ok('GET', `${P()}/config`, T.gm)).worldPricePct, 60);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { shopWorldPricePct: 0 });
});

test('TestShopPlaces_HaggleAsksForAPersuasionCheck', async () => {
  const items = (await ok('GET', `${P()}/items?q=a&limit=3&type=weapon`, T.gm)).items;
  const sid = (await ok('POST', `${P()}/shops`, T.gm, { name: 'Haggle Hall', kind: 'general', status: 'open', barterPct: 20 })).id as string;
  for (const it of items) await ok('POST', `${P()}/shops/${sid}/stock`, T.gm, { itemId: it.id, qty: 5 });
  const lines = (await ok('GET', `${P()}/shops/${sid}`, T.gm)).stock.map((l: any) => l.id);
  // A modest ask (half the limit or less) is agreed with no roll.
  assert.equal((await ok('POST', `${P()}/shops/${sid}/haggle`, T.tom, { stockId: lines[0], pct: 5 })).mood, 'agreed');
  // In between: the keeper asks for a Persuasion check (DC 15 here, never shown), then the total decides.
  const ask = await ok('POST', `${P()}/shops/${sid}/haggle`, T.jess, { stockId: lines[0], pct: 15 });
  assert.equal(ask.needRoll, true);
  assert.equal(ask.check, 'Persuasion');
  assert.ok(!('dc' in ask), 'the DC stays hidden');
  const won = await ok('POST', `${P()}/shops/${sid}/haggle`, T.jess, { stockId: lines[0], pct: 15, total: 15 });
  assert.equal(won.accepted, true);
  assert.equal(won.pct, 15);
  const lost = await ok('POST', `${P()}/shops/${sid}/haggle`, T.jess, { stockId: lines[1], pct: 15, total: 14 });
  assert.equal(lost.accepted, false);
  assert.equal(lost.pct, 10, 'refused with a counter-offer of half the limit');
  // Rolled in the app: the d20 comes back for the dice tray; a typed total has none.
  const here = await ok('POST', `${P()}/shops/${sid}/haggle`, T.tom, { stockId: lines[2], pct: 15, modifier: 2 });
  assert.equal(here.total, here.d20 + 2);
  assert.ok(!('d20' in won));
  // Too greedy: refused without a roll. The GM can turn rolling off (the old hidden chance comes back).
  assert.equal((await ok('POST', `${P()}/shops/${sid}/haggle`, T.tom, { stockId: lines[1], pct: 45 })).mood, 'insulted');
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { shopHaggleRoll: false });
  assert.equal((await ok('GET', `${P()}/config`, T.gm)).haggleRoll, false);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { shopHaggleRoll: true });
});

test('TestShopPlaces_SetUpAWholeLocation', async () => {
  const S = `${P()}/setup`;
  const r = await ok('POST', S, T.gm, { name: 'Quayside', size: 'village', kinds: ['general', 'blacksmith', 'general'] });
  assert.equal(r.town.name, 'Quayside');
  assert.equal(r.here, false);
  assert.equal(r.shops.length, 3);
  assert.equal(new Set(r.shops.map((s: any) => s.name)).size, 3, 'no two shops share a name');
  for (const s of r.shops) {
    const v = await ok('GET', `${P()}/shops/${s.id}`, T.gm);
    assert.equal(v.status, 'hidden');
    assert.equal(v.townId, r.town.id);
    assert.ok(v.stock.length >= 5 && v.keeper.name, 'stocked, with a keeper');
  }
  // More shops for the same location, and the party is there: all of them open.
  const more = await ok('POST', S, T.gm, { townId: r.town.id, kinds: ['alchemist'], here: true });
  assert.equal(more.here, true);
  const seen = (await ok('GET', `${P()}/shops`, T.jess)).shops.filter((s: any) => s.here);
  assert.deepEqual(new Set(seen.map((s: any) => s.id)), new Set([...r.shops, ...more.shops].map((s: any) => s.id)));
  assert.ok(seen.every((s: any) => s.status === 'open'));
  // With the party already there, new shops open at once.
  const again = await ok('POST', S, T.gm, { townId: r.town.id, kinds: ['tavern'] });
  assert.equal(again.shops[0].status, 'open');
  // Refused: a player, no kinds, an unknown kind, a name that is taken (nothing half-made).
  const before = (await ok('GET', `${P()}/shops`, T.gm)).shops.length;
  assert.equal((await call('POST', S, T.jess, { name: 'X', kinds: ['general'] })).status, 403);
  assert.equal((await call('POST', S, T.gm, { name: 'X', kinds: [] })).status, 400);
  assert.equal((await call('POST', S, T.gm, { name: 'X', kinds: ['bakery'] })).status, 400);
  assert.equal((await call('POST', S, T.gm, { name: 'quayside', kinds: ['general'] })).status, 409);
  assert.equal((await ok('GET', `${P()}/shops`, T.gm)).shops.length, before);
});

test('TestShopPlaces_PricesAreTidyAndNeverFree', async () => {
  const { listPrice, personalPrice, tidyCp } = await import('../src/features/shop/pricing.ts');
  assert.deepEqual([0, 0.2, 7, 194, 1187, 14_253].map(tidyCp), [0, 1, 7, 194, 1190, 14_300]);
  assert.equal(listPrice(-90, { markup_pct: 0 }, { price_cp: null }, { cost_cp: 1 }), 1, 'a torch still costs a copper');
  assert.equal(listPrice(25, { markup_pct: -5 }, { price_cp: null }, { cost_cp: 5000 }), 5940);
  assert.equal(listPrice(25, { markup_pct: -5 }, { price_cp: 1234 }, { cost_cp: 5000 }), 1234, "a line's own price is left alone");
  assert.equal(personalPrice(1234, 0, 0), 1234);
  assert.equal(personalPrice(10_000, 0, 1), 9900, 'one percent off still shows');
});
