// Trinkets in a real browser: the GM hides a puzzle across pages in one go and moves a part of it; a player on a phone
// plays each thing where it is, carries the pieces in the satchel and puts them in the dial, by dragging and by pressing.
// Run from web/ after npm run build: node e2e/trinkets.mjs [screenshot dir]   (E2E_DSF=2 for sharp pictures)
import path from 'node:path';
import fs from 'node:fs';
import { chromium, quiet, root, startScript, tmpDir, signIn } from './lib.mjs';

const OUT = process.argv[2] || path.join(tmpDir('trinkets-shots'));
fs.mkdirSync(OUT, { recursive: true });
const PORT = 19894, base = `http://127.0.0.1:${PORT}`, W = `${base}/w/saltreach`;
let failed = 0;
const ok = (c, what) => { console.log(`${c ? '  ok  ' : 'FAIL  '}${what}`); if (!c) failed++; };
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('trinkets'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
const errors = [];
const watch = (page, who) => { page.setDefaultTimeout(8000); page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`)); page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) errors.push(`${who}: ${m.text()}`); }); page.on('dialog', (d) => void d.accept()); };
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
try {
  const { page: gm } = await signIn(browser, base, 'gm', 'game master 123', { width: 1280, height: 900 });
  watch(gm, 'gm');
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
  const dlg = gm.getByRole('dialog');
  const row = (name) => gm.getByTestId('lock-row').filter({ has: gm.locator('.lk-name', { hasText: name }) });
  await gm.goto(`${W}/gm/secrets`);
  await gm.getByRole('tab', { name: 'Hidden finds' }).click();
  await gm.getByRole('button', { name: 'Puzzle across pages' }).click();
  await dlg.getByLabel('The star dial').selectOption('app:people');
  await dlg.getByLabel(/^A mouse/).selectOption('app:messages');
  await dlg.getByLabel('What the owl says').fill('They never counted the lamps. There was always one more than the book said.');
  await dlg.getByLabel('What players read when the dial opens').fill('Somewhere below you, a door unlatches.');
  await shot(gm, 'gm-set');
  await dlg.getByRole('button', { name: 'Hide it all' }).click();
  await row('The star dial').getByText('Ember shard: “Three candles”').waitFor();
  ok(await gm.getByTestId('lock-row').count() === 5, 'the GM hides a whole puzzle in one go');
  await shot(gm, 'gm-list');
  // Move the box, and make a find by hand that gives a piece.
  await row('The ringed box').getByRole('button', { name: 'Change' }).click();
  await dlg.getByLabel('Hide it on a page of the app').selectOption('app:map');
  ok(await dlg.locator('.lk-spot').count() === 1, 'something played on a page goes in one place');
  await dlg.locator('.lk-spot select').selectOption('top');
  await shot(gm, 'gm-change');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await row('The ringed box').getByText('Hidden on: Map').waitFor();
  await gm.getByRole('button', { name: 'Hide something' }).click();
  await dlg.getByLabel(/^What it is(?! called)/).selectOption('candles');
  await dlg.getByLabel('Hide it on a page of the app').selectOption('app:calendar');
  ok(await dlg.getByRole('button', { name: 'Hide it', exact: true }).isDisabled(), 'candles need an order first');
  for (const c of ['Short red candle', 'Tall blue candle', 'Candle in a jar']) await dlg.getByRole('button', { name: c }).click();
  await dlg.getByLabel('A piece for a dial').selectOption({ index: 1 });
  await shot(gm, 'gm-candles');
  await dlg.getByRole('button', { name: 'Hide it', exact: true }).click();
  await gm.getByText('Sun shard: “Three candles”, “The ringed box”').or(gm.getByText('Sun shard: “The ringed box”, “Three candles”')).waitFor();
  await gm.setViewportSize({ width: 390, height: 844 });
  ok(await fits(gm), 'the GM list fits a phone');
  await shot(gm, 'gm-list-phone');

  const { page: p } = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
  watch(p, 'jess');
  const d = p.getByRole('dialog');
  const close = () => d.getByRole('button', { name: 'Close', exact: true }).first().click();
  const bag = p.getByTestId('satchel');
  await p.goto(W);
  await p.getByRole('button', { name: 'A wooden owl' }).waitFor();
  await shot(p, 'home');
  await p.getByRole('button', { name: 'A wooden owl' }).click();
  await d.getByText('never counted the lamps').waitFor();
  await close();
  await p.goto(`${W}/library`);
  const light = async (...l) => { for (const c of l) await p.getByRole('button', { name: c }).click(); };
  await light('Tall blue candle', 'Short red candle');
  await shot(p, 'library');
  await light('Candle in a jar');
  await p.getByText('They all go out again', { exact: false }).waitFor();
  await light('Candle in a jar', 'Tall blue candle', 'Short red candle');
  await d.getByText('ember shard').waitFor();
  await shot(p, 'found-shard');
  await close();
  ok(await bag.getByRole('button', { name: 'Ember shard' }).isVisible(), 'the candles give the ember shard');
  await p.goto(`${W}/messages`);
  const mouse = p.getByRole('button', { name: 'A mouse with something shiny' });
  await mouse.scrollIntoViewIfNeeded();
  await shot(p, 'messages');
  for (let i = 0; i < 3; i++) { await mouse.click(); await p.waitForTimeout(400); }
  await d.getByText('moon shard').waitFor();
  await close();
  ok(!(await mouse.count()), 'the mouse is caught on the third try');
  await p.goto(`${W}/map`);
  await p.waitForTimeout(600);
  await shot(p, 'map');
  await p.getByRole('button', { name: 'A small box' }).click();
  await d.getByText('Turn the rings').waitFor();
  await shot(p, 'box');
  for (const r of ['outer', 'middle', 'inner']) for (let i = 0; i < 4; i++) {
    const b = d.getByRole('button', { name: new RegExp(`Turn the ${r} ring`) });
    if (!(await b.count()) || (await b.getAttribute('aria-label')).endsWith('up')) break;
    await b.click();
  }
  await d.getByText('sun shard').waitFor();
  await close();
  await bag.getByRole('button', { name: 'Sun shard' }).waitFor();
  ok(await bag.locator('.lk-piece').count() === 3, 'three pieces in the satchel');
  await p.goto(`${W}/people`);
  await p.getByRole('group', { name: /A dial, 0 of 3/ }).waitFor();
  await shot(p, 'dial');
  const drag = async (piece, shape, pic) => {
    const a = await bag.getByRole('button', { name: piece }).boundingBox(), b = await p.getByRole('button', { name: `hollow shaped like a ${shape}` }).boundingBox();
    await p.mouse.move(a.x + 20, a.y + 20); await p.mouse.down(); await p.mouse.move(a.x + 40, a.y - 60, { steps: 4 }); await p.mouse.move(b.x + 30, b.y + 30, { steps: 8 });
    if (pic) await shot(p, pic);
    await p.mouse.up();
  };
  await drag('Sun shard', 'moon', 'dragging');
  await p.getByText('It does not sit there.').waitFor();
  await drag('Sun shard', 'sun');
  await p.getByRole('group', { name: /A dial, 1 of 3/ }).waitFor();
  ok(true, 'a piece is dragged into its hollow, and only its own');
  for (const [piece, shape] of [['Moon shard', 'moon'], ['Ember shard', 'flame']]) { await bag.getByRole('button', { name: piece }).click(); await p.getByRole('button', { name: `hollow shaped like a ${shape}` }).click(); }
  await d.getByText('a door unlatches').waitFor();
  await shot(p, 'dial-open');
  await close();
  await p.getByRole('group', { name: /A dial, 3 of 3/ }).waitFor();
  await bag.locator('.lk-piece').first().waitFor({ state: 'detached' });
  ok(!(await bag.count()) || !(await bag.locator('.lk-piece').count()), 'the last piece opens the dial and the satchel is empty');
  await p.goto(`${W}/secrets`);
  await p.getByText('Help me see what I can touch').click();
  await shot(p, 'secrets');
  await p.goto(W);
  await p.getByRole('button', { name: 'A wooden owl' }).waitFor();
  ok(await p.evaluate(() => document.documentElement.hasAttribute('data-lk-outline')), 'the outlines stay on');
  for (const x of ['', '/library', '/people', '/calendar', '/secrets', '/map']) { await p.goto(W + x); await p.waitForTimeout(250); ok(await fits(p), `${x || 'home'} fits a phone`); }

  const { page: t } = await signIn(browser, base, 'tom', 'player pass 123', { width: 1280, height: 800 });
  watch(t, 'tom');
  for (const x of ['', '/people', '/calendar', '/map', '/library']) { await t.goto(W + x); await t.waitForTimeout(500); await shot(t, `desktop${x.replace('/', '-') || '-home'}`); }
  ok(!errors.length, `no errors on any page${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
} catch (e) { failed++; console.log('FAIL ', e.message); let i = 0; for (const c of browser.contexts()) for (const pg of c.pages()) await pg.screenshot({ path: path.join(OUT, `failed-${i++}.png`) }).catch(() => {}); } finally {
  await browser.close();
  srv.kill();
}
console.log(failed ? `${failed} failed` : 'all good');
process.exit(failed ? 1 : 0);
