// The Money page end to end: the examples follow the slider before saving, saving moves a shop's price for a player,
// coins switch off, and the page fits a phone. Screenshots go to SHOTS (default: a temp folder).
// Run from web/: npm run build && node e2e/money.mjs   (MONEY_PORT, default 8861)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet, signIn } from './lib.mjs';

const PORT = Number(process.env.MONEY_PORT || 8861);
const base = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || tmpDir('money-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('money'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const tok = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'gm', password: 'game master 123' }) })).json()).token;
const world = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + tok } })).json())[0];
const api = async (method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${world.id}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${await r.text()}`);
  return r.json();
};
const browser = await chromium.launch();
try {
  await api('PUT', '/modules/enabled', { ids: ['dnd-2024', 'dnd-2014'] });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console ${m.text().slice(0, 200)}`); });
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill('gm');
  await page.getByLabel(/password/i).fill('game master 123');
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(new RegExp(`/w/${world.slug}`), { timeout: 15000 });
  await page.goto(`${base}/w/${world.slug}/gm/money`);
  const row = (name) => page.locator('.money-table tr', { hasText: name }).first().locator('.money-now');
  await row('Longsword').waitFor();
  check((await row('Longsword').textContent()) === '15 gp', `longsword at book price: ${await row('Longsword').textContent()}`);
  await page.screenshot({ path: path.join(SHOTS, '1-book-prices.png'), fullPage: true });

  // Electrum off, platinum on; the slider previews and saves nothing yet.
  await page.getByRole('checkbox', { name: /Platinum/ }).click();
  await page.waitForFunction(() => /shows as 12 pp/.test(document.querySelector('.money').textContent));
  check((await api('GET', '/settings')).coins === 'pp,gp,sp,cp', 'coins are platinum, gold, silver, copper');
  await page.getByRole('button', { name: /^Dear/ }).click();
  check((await row('Longsword').textContent()) === '18 gp 8 sp', `preview at +25%: ${await row('Longsword').textContent()}`);
  check((await api('GET', '/settings')).shopWorldPricePct === 0, 'the preview is not saved');
  await page.getByTestId('money-save').click();
  await page.getByText('Prices changed').waitFor();
  await page.screenshot({ path: path.join(SHOTS, '2-dear-world.png'), fullPage: true });

  // A player looking at a shop sees the new price without reloading.
  const sword = (await api('GET', '/shop/items?q=longsword')).items.find((x) => x.name === 'Longsword');
  const shop = await api('POST', '/shop/shops', { name: 'Money test smith', kind: 'blacksmith', status: 'open' });
  await api('POST', `/shop/shops/${shop.id}/stock`, { itemId: sword.id, qty: 1 });
  const pp = await (await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true)).page;
  await pp.goto(`${base}/w/${world.slug}/shop?shop=${shop.id}`);
  await pp.waitForTimeout(1500);
  const line = pp.locator('.shop-line', { hasText: 'Longsword' }).first();
  await line.waitFor();
  const was = await line.textContent();
  await api('PUT', '/money', { pricePct: 100 });
  await pp.waitForFunction((t) => { const l = [...document.querySelectorAll('.shop-line')].find((x) => x.textContent.includes('Longsword')); return l && l.textContent !== t; }, was);

  // What the page shows is what the server says, at several levels, for every example.
  for (const pct of [-90, -33, 7, 250]) {
    const v = await api('PUT', '/money', { pricePct: pct });
    await page.waitForFunction((t) => document.querySelector('[data-testid=money-level]').textContent.startsWith(t), `${pct > 0 ? '+' : ''}${pct}%`);
    const shown = await page.locator('.money-now').allTextContents();
    const want = v.groups.flatMap((g) => g.rows.map((x) => x.now.replaceAll(', ', ' ')));
    check(JSON.stringify(shown) === JSON.stringify(want), `page and server differ at ${pct}%`);
  }
  await page.getByTestId('money-basis').selectOption('dnd-2014');
  await page.getByText(/item prices? changed|Standard prices saved/).waitFor();
  await page.goto(`${base}/w/${world.slug}/gm/shops?tab=settings`);
  await page.getByTestId('shop-world-money').getByRole('link').click();
  await page.waitForURL(/gm\/money/);

  await page.setViewportSize({ width: 390, height: 844 });
  await api('PUT', '/money', { pricePct: 25, basis: 'dnd-2024' });
  await page.reload();
  await row('Longsword').waitFor();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(wide <= 0, `the phone page is ${wide}px too wide`);
  await page.screenshot({ path: path.join(SHOTS, '3-phone.png'), fullPage: true });
} catch (e) { problems.push(String(e?.stack ?? e).split('\n').slice(0, 6).join(' | ')); } finally { await browser.close(); srv.kill(); }
console.log(problems.length ? `money: ${problems.length} problem(s)\n- ${problems.join('\n- ')}` : `money: ok (screenshots in ${SHOTS})`);
process.exit(problems.length ? 1 : 0);
