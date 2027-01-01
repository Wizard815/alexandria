// Phone audit for the full Game Master app (not the phone assistant): signs in as the GM on a
// small Android and an iPhone, visits every GM page (every area tab and every More item) and
// reports sideways scrolling, elements wider than the screen, touch targets under 40x40,
// inputs under 16px (iOS zooms them), text under 12px and console errors. Then checks the
// area rail and tab strip fit, the More menu fits on screen, and Phone mode is one tap away.
// Run from web/: npm run build && node e2e/gmmobile.mjs
//   GMMOBILE_PORT, GMMOBILE_SHOTS=<dir> (screenshots), GMMOBILE_VERBOSE=1, GMMOBILE_ONLY=<route>
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet, GM_ROUTES, AUDIT, LOOKS } from './lib.mjs';

const PORT = Number(process.env.GMMOBILE_PORT || 8861);
const base = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.GMMOBILE_SHOTS || tmpDir('gmmobile-shots');
const VERBOSE = !!process.env.GMMOBILE_VERBOSE;
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log('  ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uniq = (a) => [...new Set(a)];

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('gmmobile'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
const tokGM = await login('gm', 'game master 123');
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + tokGM } })).json())[0].id;
const gm = async (method, p, body) => (await fetch(`${base}/api/worlds/${WID}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokGM }, body: body ? JSON.stringify(body) : undefined })).json().catch(() => ({}));

// A fight in progress and an open shop, so Combat and Shops have something on them.
await gm('POST', '/live/combatants', { name: 'Sera Vane', initiative: 18, hp: 30, maxHp: 30 });
await gm('POST', '/live/combatants', { name: 'Goblin boss', initiative: 14, hp: 21, maxHp: 21 });
await gm('PUT', '/live/combat', { active: true, round: 1, turn: 0 });
await gm('POST', '/shop/generate', { kind: 'general', size: 'town', seed: 'gmmobile', save: true, status: 'open' });

const PROFILES = [
  { name: 'gm-android-360', viewport: { width: 360, height: 800 }, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36', dpr: 3 },
  { name: 'gm-iphone-390', viewport: { width: 390, height: 844 }, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1', dpr: 3 },
];

const browser = await chromium.launch();
async function open(profile) {
  const ctx = await browser.newContext({ viewport: profile.viewport, userAgent: profile.ua, isMobile: true, hasTouch: true, deviceScaleFactor: profile.dpr });
  // Skip the one-time phone-mode banner and the start-in-phone jump: this audits the full GM app.
  await ctx.addInitScript(() => { try { sessionStorage.setItem('alx.gmphone.started', '1'); } catch { /* */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) errors.push(`console: ${m.text()}`); });
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill('gm');
  await page.getByLabel(/password/i).fill('game master 123');
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/w\/saltreach/, { timeout: 15000 });
  await page.goto(base + '/w/saltreach/gm');
  await page.waitForSelector('.dmx-rail');
  return { ctx, page, errors };
}

// Every GM page: the fixed list plus whatever the rail, tabs and More menus link to.
const first = await open(PROFILES[1]);
const found = new Set();
const areas = await first.page.$$eval('.dmx-rail a[href]', (els) => els.map((e) => e.getAttribute('href')));
for (const a of areas) {
  await first.page.goto(base + a);
  await first.page.waitForSelector('[data-testid=gm-tabs]');
  for (const h of await first.page.$$eval('[data-testid=gm-tabs] a[href]', (els) => els.map((e) => e.getAttribute('href')))) found.add(h);
  const more = first.page.getByTestId('gm-more');
  if (await more.count()) {
    await more.first().click();
    await first.page.getByTestId('gm-more-menu').waitFor();
    for (const h of await first.page.$$eval('[data-testid=gm-more-menu] a[href]', (els) => els.map((e) => e.getAttribute('href')))) found.add(h);
    await first.page.keyboard.press('Escape');
  }
}
await first.ctx.close();
const toRoute = (h) => h.replace(/^\/w\/saltreach\/gm\/?/, '').replace(/[?#].*/, '');
const ROUTES = uniq([...GM_ROUTES, ...[...found].filter((h) => h.startsWith('/w/saltreach/gm')).map(toRoute)])
  .filter((r) => r !== 'phone' && r !== 'ws' && !r.startsWith('ws/'))
  .filter((r) => !process.env.GMMOBILE_ONLY || r === process.env.GMMOBILE_ONLY);
note(`${ROUTES.length} GM pages`);

for (const profile of PROFILES) {
  const { ctx, page, errors } = await open(profile);
  console.log(`${profile.name}  ${profile.viewport.width}x${profile.viewport.height}`);
  for (const r of ROUTES) {
    errors.length = 0;
    await page.goto(`${base}/w/saltreach/gm/${r}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.dmx-rail');
    await sleep(900);
    const a = await page.evaluate(AUDIT);
    const label = `${profile.name} /${r}`;
    const bad = [];
    if (a.scrollW > a.vw) bad.push(`sideways scroll (${a.scrollW} > ${a.vw})`);
    for (const [k, v] of [['wider than screen', a.wide], ['target < 40px', a.small], ['input < 16px', a.inputs], ['text < 12px', a.text]]) {
      if (v.length) bad.push(`${k}: ${uniq(v).length}${VERBOSE ? ' [' + uniq(v).slice(0, 8).join(' | ') + ']' : ''}`);
    }
    const l = await page.evaluate(LOOKS);
    for (const [k, v] of [['glued to the edge', l.edge], ['unstyled control', l.plain]]) if (v.length) bad.push(`${k}: ${uniq(v).slice(0, 4).join(' | ')}`);
    if (errors.length) bad.push(`console: ${uniq(errors).join(' | ').slice(0, 200)}`);
    for (const b of bad) problems.push(`${label}: ${b}`);
    note(`${bad.length ? 'FAIL' : 'ok  '} /${r || '(table)'}${bad.length ? '  ' + bad.join('; ') : ''}`);
    await page.screenshot({ path: path.join(SHOTS, `${profile.name}-${r.replace(/\//g, '_') || 'table'}.png`) }).catch(() => {});
  }

  // The shell: the rail and the tab strip stay on screen, More fits, Phone mode is one tap away.
  await page.goto(`${base}/w/saltreach/gm`);
  await page.waitForSelector('.dmx-rail');
  const rail = await page.locator('.dmx-rail').boundingBox();
  check(rail && rail.x >= 0 && rail.x + rail.width <= profile.viewport.width + 1 && rail.y + rail.height <= profile.viewport.height + 1, `${profile.name} area rail is off screen ${JSON.stringify(rail)}`);
  const more = page.getByTestId('gm-more');
  if (await more.count()) {
    await more.first().click();
    const menu = page.getByTestId('gm-more-menu');
    await menu.waitFor();
    const b = await menu.boundingBox();
    check(b && b.x >= 0 && b.x + b.width <= profile.viewport.width + 1 && b.y >= 0, `${profile.name} More menu does not fit the screen ${JSON.stringify(b)}`);
    const m = await page.evaluate(AUDIT);
    if (m.small.length) problems.push(`${profile.name} More menu: target < 40px: ${uniq(m.small).slice(0, 6).join(' | ')}`);
    await page.screenshot({ path: path.join(SHOTS, `${profile.name}-_more.png`) });
    await page.keyboard.press('Escape');
  }
  const ph = page.getByTestId('to-phone');
  check(await ph.isVisible(), `${profile.name} Phone mode button is not visible`);
  await ctx.close();
}

await browser.close();
srv.kill();
if (problems.length) {
  console.log(`\n${problems.length} problem(s):`);
  for (const p of problems) console.log(' - ' + p);
  console.log(`\nFAIL (screenshots in ${SHOTS})`);
  process.exit(1);
}
console.log(`\nPASS (screenshots in ${SHOTS})`);
