// The Shop end to end: the GM generates a shop in the browser and opens it to players; a player on a phone
// sees it (and never a hidden shop), buys with their own coin, and their coin and Inventory update live in
// another tab with no reload; a GM price change and closing the shop reach the phone live too.
// Run from web/: npm run build && node e2e/shop.mjs   (SHOP_PORT, default 8851)
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.SHOP_PORT || 8851);
const base = `http://127.0.0.1:${PORT}`;
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log('  ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('shop'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
const tokGM = await login('gm', 'game master 123');
const tokJess = await login('jess', 'player pass 123');
const world = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + tokGM } })).json())[0];
const api = async (tok, method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${world.id}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const W = `${base}/w/${world.slug}`;
const jessId = (await (await fetch(base + '/api/me', { headers: { Authorization: 'Bearer ' + tokJess } })).json()).account.id;

// A hidden shop the players must never see, and some coin for Jess.
const hidden = await api(tokGM, 'POST', '/shop/generate', { kind: 'fence', size: 'city', level: 5, seed: 'den', name: 'Secret Den of Knives', save: true, status: 'hidden' });
await api(tokGM, 'POST', '/live/ledger', { owner: jessId, amountCp: 50_000, note: 'Shopping money' });

const browser = await chromium.launch();
const errs = [];
const watch = (page, who) => {
  page.on('pageerror', (e) => errs.push(`${who}: page error ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/40[349]|402/.test(m.text())) errs.push(`${who}: console ${m.text().slice(0, 200)}`); });
};
async function signIn(user, pass, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: !!mobile, hasTouch: !!mobile });
  const page = await ctx.newPage();
  watch(page, user);
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(new RegExp(`/w/${world.slug}`), { timeout: 15000 });
  return { ctx, page };
}

try {
  // 1. The GM generates a blacksmith in the browser and saves it open.
  const { page: gm } = await signIn('gm', 'game master 123', { width: 1366, height: 900 });
  await gm.goto(`${W}/gm/shops?tab=generate`);
  await gm.getByTestId('gen-kind').selectOption('blacksmith');
  await gm.getByTestId('gen-size').selectOption('city');
  await gm.getByTestId('gen-go').click();
  await gm.getByTestId('gen-draft').waitFor({ timeout: 15000 });
  const draftName = (await gm.getByTestId('gen-draft').locator('h2').innerText()).trim();
  check((await gm.getByTestId('gen-draft').locator('tbody tr').count()) >= 5, 'the draft has stock');
  note(`draft: ${draftName}`);
  await gm.getByLabel('Open it to players when saved').check();
  await gm.getByTestId('gen-save').click();
  await gm.getByTestId('shop-status-open').waitFor({ timeout: 10000 });
  check(await gm.getByTestId('shop-status-open').getAttribute('aria-pressed') === 'true', 'the saved shop is open');
  check((await gm.getByTestId('gm-stock-line').count()) >= 5, 'the GM sees the stock lines');
  note('GM generated and opened a shop');

  // 2. A player on a phone: the open shop is there, the hidden one is not.
  const { ctx: pctx, page: pl } = await signIn('jess', 'player pass 123', { width: 390, height: 844 }, true);
  await pl.goto(`${W}/shop`);
  // On a phone the shop list folds away once a shop is picked (one open shop is picked at once).
  await pl.getByTestId('shop-card').first().waitFor({ state: 'attached', timeout: 10000 });
  const cards = await pl.getByTestId('shop-card').allTextContents();
  check(cards.some((t) => t.includes(draftName)), `the player sees ${draftName}: ${cards.join(' | ')}`);
  check(!(await pl.content()).includes('Secret Den'), 'the hidden shop is not in the page');
  check(!cards.some((t) => t.includes(hidden.shop.name)), 'the hidden shop is not listed');
  const hiddenRes = await fetch(`${base}/api/worlds/${world.id}/shop/shops/${hidden.shop.id}`, { headers: { Authorization: 'Bearer ' + tokJess } });
  check(hiddenRes.status === 404, `the hidden shop is a 404 for the player (got ${hiddenRes.status})`);
  const mine = pl.getByTestId('shop-card').filter({ hasText: draftName });
  if (await mine.getAttribute('aria-pressed') !== 'true') await mine.click();
  await pl.getByTestId('shop-line').first().waitFor();
  // No sideways scrolling on the phone.
  const wide = await pl.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(wide <= 1, `the shop page scrolls sideways by ${wide}px on a phone`);

  // A second tab on Inventory, to see the purchase arrive live.
  const inv = await pctx.newPage();
  watch(inv, 'jess-inventory');
  await inv.goto(`${W}/inventory`);
  await inv.waitForLoadState('networkidle').catch(() => {});
  await sleep(800);
  const coinBefore = await api(tokJess, 'GET', '/inventory/summary');

  // 3. Buy the cheapest line that has a price.
  const lines = pl.getByTestId('shop-line');
  const n = await lines.count();
  let pickIdx = 0;
  for (let i = 0; i < n; i++) if (!(await lines.nth(i).getByTestId('buy-btn').isDisabled())) { pickIdx = i; break; }
  const line = lines.nth(pickIdx);
  const itemName = (await line.getByTestId('shop-item').innerText()).trim();
  const qtyBefore = (await line.getByTestId('shop-qty').innerText()).trim();
  await line.getByTestId('buy-btn').click();
  await pl.getByTestId('buy-confirm').click();
  await pl.getByText(`Bought ${itemName}`).waitFor({ timeout: 10000 });
  note(`bought ${itemName} (${qtyBefore})`);
  // Inventory tab: the item and the coin, without a reload.
  const arrived = await inv.getByText(itemName, { exact: false }).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
  check(arrived, `${itemName} appeared in the open Inventory tab without a reload`);
  const coinAfter = await api(tokJess, 'GET', '/inventory/summary');
  check(coinAfter.mine.cp < coinBefore.mine.cp, `coin went down (${coinBefore.mine.cp} -> ${coinAfter.mine.cp})`);
  const fmt = (cp) => { const gp = Math.floor(cp / 100), sp = Math.floor((cp % 100) / 10), c = cp % 10; return [gp && `${gp.toLocaleString()} gp`, sp && `${sp} sp`, c && `${c} cp`].filter(Boolean).join(' ') || '0 cp'; };
  // The live update can land a moment after the purchase answer; wait for it rather than read once.
  const shownLive = await inv.waitForFunction((want) => document.body.innerText.includes(want), fmt(coinAfter.mine.cp), { timeout: 8000 }).then(() => true, () => false);
  check(shownLive, `the Inventory tab shows the new coin ${fmt(coinAfter.mine.cp)} live`);
  const qtyAfter = (await lines.nth(pickIdx).getByTestId('shop-qty').innerText()).trim();
  check(qtyAfter !== qtyBefore || qtyBefore === 'plenty', `the stock went down on the phone (${qtyBefore} -> ${qtyAfter})`);

  // 4. The GM changes a price: the phone shows it live.
  const gmShop = (await api(tokGM, 'GET', '/shop/shops')).shops.find((s) => s.name === draftName);
  const full = await api(tokGM, 'GET', `/shop/shops/${gmShop.id}`);
  const target = full.stock.find((l) => l.name === itemName);
  await api(tokGM, 'PATCH', `/shop/shops/${gmShop.id}/stock/${target.id}`, { priceCp: 1234 });
  const live = await pl.getByTestId('shop-price').filter({ hasText: '12 gp 3 sp 4 cp' }).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
  check(live, 'the new price reached the phone live');

  // 5. The GM hides the shop in the browser: it vanishes from the phone.
  await gm.getByTestId('shop-status-hidden').click();
  const gone = await pl.waitForFunction((name) => !document.body.innerText.includes(name), draftName, { timeout: 8000 }).then(() => true, () => false);
  check(gone, 'hiding the shop took it off the phone live');
  note('price change and hiding reached the phone live');

  // 6. A town, then the GM sends the (hidden) shop to Jess: it opens, pops up on her phone, and she haggles.
  const town = await api(tokGM, 'POST', '/shop/towns', { name: 'Harrowgate', pricePct: 25, description: 'A city under siege.' });
  await api(tokGM, 'PATCH', `/shop/shops/${gmShop.id}`, { townId: town.id, barterPct: 20 });
  await pl.goto(`${W}/shop`);
  await pl.waitForLoadState('networkidle').catch(() => {});
  await gm.reload();
  await gm.getByRole('tab', { name: 'Players', exact: true }).click();
  await gm.getByTestId('shop-send').waitFor({ timeout: 10000 });
  await gm.getByLabel('Jess', { exact: false }).first().check().catch(() => {});
  await gm.getByTestId('shop-send').click();
  const popped = await pl.getByTestId('shop-present').waitFor({ timeout: 8000 }).then(() => true, () => false);
  check(popped, 'the shop popped up on the phone');
  if (popped) {
    await pl.getByTestId('shop-present').getByRole('button', { name: 'Browse' }).click();
    await pl.waitForURL(new RegExp(`shop=${gmShop.id}`), { timeout: 8000 });
    await pl.getByTestId('shop-town').waitFor({ timeout: 8000 });
    check((await pl.getByTestId('shop-town').innerText()).includes('Harrowgate'), 'the town shows on the shop');
    const first = pl.getByTestId('shop-line').filter({ has: pl.getByTestId('haggle-btn') }).first();
    const haggled = (await first.getByTestId('shop-item').innerText()).trim();
    const hl = pl.getByTestId('shop-line').filter({ hasText: haggled }).first();
    await hl.getByTestId('haggle-btn').click();
    check(/enjoys a good haggle/.test(await pl.getByTestId('haggle-temper').innerText()), 'the dialog hints how the keeper takes to haggling');
    await pl.getByLabel('Percent off to ask for').fill('3');
    await pl.getByTestId('haggle-go').click();
    const agreed = await pl.getByText(/nods: 3% off/).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    check(agreed, 'a small haggle is agreed');
    const struck = await hl.locator('s').first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    check(struck, 'the usual price is struck through after the deal');
    // The Buy dialog follows a live price change, and the used deal shows as haggled today.
    await hl.getByTestId('buy-btn').click();
    check(await pl.getByTestId('buy-deal').isVisible(), 'the Buy dialog says the deal is used up');
    const hid = (await api(tokGM, 'GET', `/shop/shops/${gmShop.id}`)).stock.find((l) => l.name === haggled).id;
    await api(tokGM, 'PATCH', `/shop/shops/${gmShop.id}/stock/${hid}`, { priceCp: 200, qty: 5 });
    const moved = await pl.waitForFunction(() => document.querySelector('[data-testid=buy-total]')?.textContent === '1 gp 9 sp 4 cp', null, { timeout: 8000 }).then(() => true, () => false);
    check(moved, 'an open Buy dialog shows the new price');
    await pl.getByTestId('buy-confirm').click();
    const doneSign = await pl.getByTestId('haggle-done').first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    check(doneSign, 'after the deal is used the line says Haggled today');
    const wide2 = await pl.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(wide2 <= 1, `the shop page scrolls sideways by ${wide2}px on a phone after haggling`);
  }
  note('town, send to player, pop-up and haggle');

  // 7. A whole town in one press, then the party arrives: Jess hears about it, finds the shops on her home page, and
  // goes straight in.
  await gm.goto(`${W}/gm/shops`);
  await gm.getByTestId('setup-open').click();
  await gm.getByTestId('setup-town').selectOption('');
  await gm.getByTestId('setup-name').fill('Brindle');
  await gm.getByTestId('setup-size').selectOption('village');
  const ticked = await gm.locator('[data-testid=setup-kind][aria-pressed=true]').count();
  check(ticked === 3, `a village starts with three kinds ticked (${ticked})`);
  await gm.getByTestId('setup-kind').filter({ hasText: 'Alchemist' }).click();
  await gm.getByTestId('setup-go').click();
  await gm.getByText(/4 shops in Brindle/).waitFor({ timeout: 15000 });
  const made = (await api(tokGM, 'GET', '/shop/shops')).shops.filter((s) => s.town?.name === 'Brindle');
  check(made.length === 4 && made.every((s) => s.status === 'hidden' && s.stockCount > 3 && s.keeper?.name), 'four stocked shops with keepers, hidden until the party arrives');
  await pl.goto(W);
  await pl.getByRole('heading', { name: 'Next session' }).waitFor({ timeout: 10000 });
  check((await pl.getByTestId('shops-home').innerText().catch(() => '')).includes('Brindle') === false, 'nothing about Brindle before the party is there');
  await api(tokGM, 'POST', '/shop/here', { name: 'Brindle' });
  await pl.getByTestId('shop-arrived').waitFor({ timeout: 8000 });
  check(/4 shops are open/.test(await pl.getByTestId('shop-arrived').innerText()), 'the phone says the party arrived and how many shops are open');
  await pl.getByTestId('shop-arrived').getByRole('button', { name: 'Not now' }).click();
  await pl.getByTestId('shops-home').getByText('Shops in Brindle').waitFor({ timeout: 8000 });
  check((await pl.getByTestId('shops-home-shop').count()) === 4, 'the home page lists the four shops');
  await pl.getByTestId('shops-home-shop').first().click();
  await pl.getByTestId('shop-line').first().waitFor({ timeout: 8000 });
  // 8. Finding one thing in a longer shop.
  await api(tokGM, 'POST', '/shop/generate', { kind: 'general', size: 'metropolis', name: 'Big Store', save: true, status: 'open', seed: 'big' });
  const big = (await api(tokGM, 'GET', '/shop/shops')).shops.find((s) => s.name === 'Big Store');
  await pl.goto(`${W}/shop?shop=${big.id}`);
  await pl.getByTestId('shop-find').waitFor({ timeout: 8000 });
  const all = await pl.getByTestId('shop-line').count();
  await pl.getByTestId('shop-find').fill('rations');
  const few = await pl.getByTestId('shop-line').count();
  check(few >= 1 && few < all, `searching a shop narrows it (${all} -> ${few})`);
  await pl.getByTestId('shop-find').fill('');
  await pl.getByTestId('shop-sort').selectOption('high');
  const cp = (t) => (t.match(/([\d,]+) (gp|sp|cp)/g) ?? []).reduce((n, x) => { const [v, c] = x.replace(/,/g, '').split(' '); return n + Number(v) * { gp: 100, sp: 10, cp: 1 }[c]; }, 0);
  const costs = (await pl.getByTestId('shop-price').allInnerTexts()).map(cp);
  check(costs.every((c, i) => !i || c <= costs[i - 1]), 'dearest first sorts by price');
  const wide3 = await pl.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(wide3 <= 1, `a long shop scrolls sideways by ${wide3}px on a phone`);
  // 9. A world with platinum: prices stay in gold, silver and copper; the player's own purse uses platinum.
  await api(tokGM, 'PATCH', '/settings', { coins: 'pp,gp,sp,cp' });
  await pl.reload();
  await pl.getByTestId('shop-price').first().waitFor({ timeout: 8000 });
  check(!(await pl.getByTestId('shop-price').allInnerTexts()).some((t) => /pp/.test(t)), 'shelf prices never show platinum');
  check(/pp/.test(await pl.getByText(/^My coin:/).innerText()), 'the purse shows platinum');
  note('set up a town, arrive, home page card, search and sort');
} catch (e) {
  problems.push('crashed: ' + (e.stack || e));
} finally {
  await browser.close();
  srv.kill();
}

for (const e of errs) problems.push(e);
if (problems.length) { console.log(`\n${problems.length} problem(s):`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('shop ok: generated, opened, bought on a phone, live coin, inventory, price and hiding; hidden shop never shown; town, send to player and haggle');
