// Shops by place and by template, end to end: the GM builds a shop template in Blocks view, looks at it in Tree
// view, makes a shop from it, marks the party in a location (its shops open, the last location's hide), and a
// player on a phone sees "Here in …" with the shops there first and filters by kind (Spells). Screenshots go to
// SHOTS (default: a temp folder).
// Run from web/: npm run build && node e2e/shopplaces.mjs   (SHOPPLACES_PORT, default 8857)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.SHOPPLACES_PORT || 8857);
const base = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || tmpDir('shopplaces-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log('  ' + m);

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('shopplaces'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
const tokGM = await login('gm', 'game master 123');
const world = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + tokGM } })).json())[0];
const api = async (tok, method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${world.id}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const W = `${base}/w/${world.slug}`;

// Two locations with shops, and one shop on the general list.
const brindle = await api(tokGM, 'POST', '/shop/towns', { name: 'Brindle', size: 'town', description: 'A river market town; barges unload every morning.' });
const oak = await api(tokGM, 'POST', '/shop/towns', { name: 'Oakhollow', size: 'village' });
const gen = (o) => api(tokGM, 'POST', '/shop/generate', { level: 5, save: true, ...o });
await gen({ kind: 'blacksmith', townId: brindle.id, seed: 'b1' });
await gen({ kind: 'scribe', townId: brindle.id, seed: 'b2' });
await gen({ kind: 'alchemist', townId: brindle.id, seed: 'b3', hereStatus: 'closed' });
const oakShop = await gen({ kind: 'magic', townId: oak.id, seed: 'o1' });
await gen({ kind: 'curio', seed: 'g1', status: 'open' });

const browser = await chromium.launch();
const errs = [];
const watch = (page, who) => {
  page.on('pageerror', (e) => errs.push(`${who}: page error ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/40[349]/.test(m.text())) errs.push(`${who}: console ${m.text().slice(0, 200)}`); });
};
async function signIn(user, pass, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: !!mobile, hasTouch: !!mobile, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  watch(page, user);
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(new RegExp(`/w/${world.slug}`), { timeout: 15000 });
  return { ctx, page };
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name) });

try {
  const { page: gm } = await signIn('gm', 'game master 123', { width: 1366, height: 900 });

  // 1. A template in Blocks view: an elven jeweller (another trade), two items always stocked, 8 items, a theme.
  await gm.goto(`${W}/gm/shops?tab=templates`);
  await gm.getByTestId('tpl-new').click();
  const b = gm.getByTestId('shop-tpl-builder');
  await b.getByTestId('tpl-name').fill('Elven scroll house');
  await b.getByTestId('tpl-sec-kind').getByRole('combobox', { name: 'Kind of shop' }).selectOption('scribe');
  const addTo = async (sec, label) => { await b.getByTestId(`tpl-sec-${sec}`).locator('.blk-palette-open').click(); await b.getByTestId(`tpl-sec-${sec}`).getByRole('button', { name: label }).click(); };
  await addTo('stock', /Item/);
  await b.getByTestId('tpl-sec-stock').getByRole('combobox', { name: 'Item it always stocks' }).last().fill('Longsword');
  await addTo('stock', /Item/);
  await b.getByTestId('tpl-sec-stock').getByRole('combobox', { name: 'Item it always stocks' }).last().fill('Spellbook');
  await b.getByTestId('tpl-sec-rules').getByRole('spinbutton', { name: 'How many items' }).fill('8');
  await addTo('rules', /Rarity cap/);
  await addTo('feel', /Theme/);
  await b.getByTestId('tpl-sec-feel').getByRole('textbox', { name: 'Theme' }).fill('elven, moonlight, silver ink');
  await addTo('feel', /Keeper/);
  await b.getByTestId('tpl-sec-feel').getByRole('textbox', { name: 'The keeper' }).fill('an ancient elf who reads every customer like a scroll');
  await b.getByTestId('tpl-save').click();
  await gm.getByText('Saved').first().waitFor({ timeout: 10000 });
  await gm.waitForTimeout(400);
  await shot(gm, '1-template-blocks.png');
  const tpls = (await api(tokGM, 'GET', '/shop/templates')).templates;
  const tpl = tpls.find((t) => t.name === 'Elven scroll house');
  check(tpl && tpl.kind === 'scribe' && tpl.stock.includes('Longsword') && /8 items/.test(tpl.guide) && /max rarity uncommon/.test(tpl.guide), `the template's fields come from the blocks: ${JSON.stringify(tpl)}`);

  // 1b. Or just describe it: plain words fill the blocks.
  await gm.getByTestId('tpl-new').click();
  const b2 = gm.getByTestId('shop-tpl-builder');
  await b2.getByTestId('tpl-describe').locator('textarea').fill('A pricey dwarven armorer, about 10 things, nothing above uncommon, always has Chain Mail and a Shield, run by a grumpy old smith');
  await b2.getByTestId('tpl-describe-go').click();
  await b2.getByTestId('tpl-sec-stock').getByRole('combobox', { name: 'Item it always stocks' }).first().waitFor({ timeout: 10000 });
  check((await b2.getByTestId('tpl-sec-kind').getByRole('combobox', { name: 'Kind of shop' }).inputValue()) === 'armorer', 'the description picks the kind');
  check((await b2.getByTestId('tpl-sec-stock').getByRole('combobox', { name: 'Item it always stocks' }).count()) === 2, 'and the two named items');
  await shot(gm, '1b-template-describe.png');
  await gm.getByTestId('shop-tpl').filter({ hasText: 'Elven scroll house' }).click();
  await b.getByTestId('tpl-name').waitFor();

  // 2. The same template in Tree view; tap a node to edit it.
  await b.getByRole('tab', { name: 'Tree' }).click();
  await gm.getByTestId('shop-tpl-tree').waitFor();
  check((await gm.getByTestId('shop-tpl-tree').getByTestId('ng-node').count()) >= 5 + 6, 'the tree has the shop, four parts and a node per block');
  await gm.getByTestId('shop-tpl-tree').locator('[data-name="stock-0"] .ng-head').click();
  check(await gm.getByTestId('tpl-tree-edit').isVisible(), 'tapping a node opens its editor');
  await shot(gm, '2-template-tree.png');
  await b.getByRole('tab', { name: 'Blocks' }).click();

  // 3. Make a shop from it.
  await b.getByTestId('tpl-make').click();
  // The list of templates loads a moment after the page.
  await gm.locator(`[data-testid=gen-template] option[value="${tpl.id}"]`).waitFor({ state: 'attached' });
  check((await gm.getByTestId('gen-template').inputValue()) === tpl.id, 'Generate opens with the template picked');
  await gm.getByTestId('gen-go').click();
  await gm.getByTestId('gen-draft').waitFor({ timeout: 15000 });
  const draftText = await gm.getByTestId('gen-draft').innerText();
  check(/Longsword/.test(draftText) && /Spellbook/.test(draftText), 'the template\'s items are on the shelves');
  check(/Spell scribe/.test(draftText), 'the template\'s kind is used');
  await shot(gm, '3-generate-from-template.png');

  // 4. The party arrives in Brindle: its shops open (the alchemist shows closed), Oakhollow's stay hidden.
  await gm.goto(`${W}/gm/shops`);
  await gm.getByTestId('party-here-override').locator('summary').click();
  await gm.getByTestId('party-here-pick').selectOption(brindle.id);
  await gm.getByTestId('party-here-go').click();
  await gm.getByText(/The party is in Brindle/).first().waitFor({ timeout: 10000 });
  await gm.waitForTimeout(400);
  const list = (await api(tokGM, 'GET', '/shop/shops')).shops;
  const st = (re) => list.find((s) => re.test(s.kindLabel))?.status;
  check(st(/Blacksmith/) === 'open' && st(/Spell scribe/) === 'open' && st(/Alchemist/) === 'closed', `Brindle's shops follow their setting: ${list.map((s) => `${s.name}=${s.status}`).join(', ')}`);
  check(list.find((s) => s.id === oakShop.shop.id).status === 'hidden', 'Oakhollow stays hidden');
  check((await gm.getByTestId('gm-shop-loc').first().innerText()).includes('Brindle'), 'the party\'s location is listed first');
  await shot(gm, '4-gm-party-is-here.png');
  await gm.goto(`${W}/gm/shops?tab=towns`);
  await gm.getByTestId('town-card').first().waitFor();
  await shot(gm, '5-gm-locations.png');

  // 5. A player's phone: Here in Brindle, the shops there first, the general list after; filter by Spells.
  const { page: ph } = await signIn('jess', 'player pass 123', { width: 390, height: 844 }, true);
  await ph.goto(`${W}/shop`);
  await ph.getByTestId('shop-here').waitFor({ timeout: 10000 });
  check(/Here in Brindle/.test(await ph.getByTestId('shop-here').innerText()), 'the player sees where the party is');
  const names = await ph.getByTestId('shop-card').allInnerTexts();
  check(names.length === 4, `the player sees Brindle's three shops and the general-list shop: ${names.length}`);
  check(!names.some((n) => n.includes(oakShop.shop.name)), 'never a hidden shop of another location');
  await shot(ph, '6-player-here-phone.png');
  await ph.getByTestId('shop-group').filter({ hasText: 'Spells' }).click();
  check((await ph.getByTestId('shop-card').count()) === 1, 'the Spells chip shows the spell scribe only');
  await ph.getByTestId('shop-card').first().click();
  await ph.getByTestId('shop-view').waitFor();
  await shot(ph, '7-player-spells-phone.png');

  // 6. They travel on: Brindle's shops hide, live on the phone.
  await api(tokGM, 'POST', '/shop/here', { name: 'Oakhollow', via: 'travel' });
  await ph.goto(`${W}/shop`);
  await ph.getByTestId('shop-here').waitFor({ timeout: 10000 });
  check(/Oakhollow/.test(await ph.getByTestId('shop-here').innerText()), 'the phone follows the move');
  check((await ph.getByTestId('shop-card').count()) === 2, 'Oakhollow\'s shop and the general list only');
  // 7. A shop with a code word: the door, then the stock. On a phone the picked shop fills the screen.
  await api(tokGM, 'PATCH', `/shop/shops/${oakShop.shop.id}`, { entry: { kind: 'password', password: 'Silver Moth', hint: 'A moth is painted on the door. The keeper waits for a word.' } });
  await ph.goto(`${W}/shop?shop=${oakShop.shop.id}`);
  await ph.getByTestId('shop-door').waitFor({ timeout: 10000 });
  check(!(await ph.getByTestId('shop-card').first().isVisible()), 'on a phone the list hides while a shop is open');
  check(await ph.getByTestId('shop-back').isVisible(), 'with an All shops button');
  await shot(ph, '8-player-door-phone.png');
  await ph.getByTestId('door-word').fill('silver moth');
  await ph.getByTestId('door-say').click();
  await ph.getByRole('heading', { name: 'For sale' }).waitFor({ timeout: 10000 });
  await ph.getByTestId('shop-back').click();
  await ph.getByTestId('shop-card').first().waitFor();
  await gm.goto(`${W}/gm/shops?shop=${oakShop.shop.id}`);
  await gm.getByRole('tab', { name: 'Shop', exact: true }).click();
  await gm.getByTestId('shop-entry').waitFor();
  await gm.getByTestId('shop-entry').scrollIntoViewIfNeeded();
  await shot(gm, '9-gm-getting-in.png');
  // 8. Opening hours: the GM sets them, outside them the player sees a closed sign, live.
  const clk = await api(tokGM, 'GET', '/clock');
  const day = ((clk.minutes % 1440) + 1440) % 1440;
  await gm.getByTestId('shop-hours-mode').scrollIntoViewIfNeeded();
  await gm.getByTestId('shop-hours-mode').selectOption('set');
  const hh = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  await gm.getByTestId('shop-hours-from').fill(hh((day + 120) % 1440));
  await gm.getByTestId('shop-hours-to').fill(hh((day + 180) % 1440));
  await gm.getByRole('button', { name: 'Save', exact: true }).first().click();
  await gm.getByTestId('shop-after-hours').waitFor({ timeout: 10000 });
  await gm.getByTestId('shop-hours-mode').scrollIntoViewIfNeeded();
  await shot(gm, '10-gm-hours.png');
  // 9. Other locations fold away (only the party's is open); tap a name to open it. Hidden ones say why.
  await gm.evaluate(() => localStorage.removeItem('alx-shop-folds'));
  await gm.goto(`${W}/gm/shops`);
  await gm.getByTestId('gm-shop-loc').first().waitFor();
  const shown = await gm.getByTestId('gm-shop').count();
  const brindleHead = gm.getByTestId('gm-shop-loc-head').filter({ hasText: 'Brindle' });
  check((await brindleHead.getAttribute('aria-expanded')) === 'false', 'a location the party is not in starts folded');
  await brindleHead.click();
  await gm.waitForFunction((n) => document.querySelectorAll('[data-testid=gm-shop]').length > n, shown);
  check(/party away/.test(await gm.getByTestId('gm-shop-loc').filter({ hasText: 'Brindle' }).innerText()), 'hidden shops say the party is away');
  await shot(gm, '12-gm-folded-locations.png');
  await ph.goto(`${W}/shop?shop=${oakShop.shop.id}`);
  await ph.getByTestId('shop-closed-sign').waitFor({ timeout: 10000 });
  check(/Opens at/.test(await ph.getByTestId('shop-closed-sign').innerText()), 'the player sees the closed sign');
  await shot(ph, '11-player-closed-sign.png');
  await api(tokGM, 'POST', '/clock/advance', { minutes: 125 });
  await ph.getByRole('heading', { name: 'For sale' }).waitFor({ timeout: 10000 });
  check(true, 'the doors open when the clock reaches the hour');
  // 10. Side by side: what a player sees on a computer, and the GM's normal shop page (from the top, whole page).
  await api(tokGM, 'PATCH', `/shop/shops/${oakShop.shop.id}`, { hours: { always: true }, barterPct: 4 });
  const { page: pd } = await signIn('jess', 'player pass 123', { width: 1366, height: 900 });
  await pd.goto(`${W}/shop`);
  await pd.getByTestId('shop-card').first().waitFor({ timeout: 10000 });
  await pd.screenshot({ path: path.join(SHOTS, '13-player-shop-menu.png'), fullPage: true });
  await pd.goto(`${W}/shop?shop=${oakShop.shop.id}`);
  await pd.getByRole('heading', { name: 'For sale' }).waitFor({ timeout: 10000 });
  await pd.screenshot({ path: path.join(SHOTS, '14-player-shop-open.png'), fullPage: true });
  await gm.goto(`${W}/gm/shops?shop=${oakShop.shop.id}`);
  await gm.getByRole('tab', { name: 'Shop', exact: true }).click();
  await gm.getByTestId('shop-entry').waitFor();
  await gm.screenshot({ path: path.join(SHOTS, '15-gm-shop-page.png'), fullPage: true });
  // 11. Haggling with a Persuasion check: Quill & Lantern haggles up to 4%, so asking 3% needs a roll.
  await pd.getByTestId('haggle-btn').first().click();
  await pd.getByRole('slider', { name: 'Percent off to ask for' }).fill('3');
  await pd.getByTestId('haggle-go').click();
  await pd.getByTestId('haggle-roll').waitFor({ timeout: 10000 });
  check(/Persuasion/.test(await pd.getByTestId('haggle-roll').innerText()), 'the keeper asks for a Persuasion check');
  await shot(pd, '16-player-haggle-roll.png');
  await pd.getByTestId('haggle-dice-bonus').fill('5');
  await pd.getByTestId('haggle-dice-here').click();
  await pd.getByTestId('haggle-roll').waitFor({ state: 'hidden', timeout: 10000 });
  await pd.waitForTimeout(400);
  await shot(pd, '17-player-haggle-result.png');
} catch (e) {
  problems.push(`crashed: ${e.stack || e}`);
} finally {
  await browser.close();
  srv.kill();
}
for (const e of errs) problems.push(e);
console.log(`Screenshots: ${SHOTS}`);
if (problems.length) { console.log('PROBLEMS:'); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('shopplaces e2e: all checks passed');
