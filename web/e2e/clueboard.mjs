// End-to-end test of the GM's clue board: pin up the open threads, add cards, tie red string between two pins, drag a
// card, cut a string; a player cannot open it.
// Run from web/: npm run build && node e2e/clueboard.mjs   (CB_PORT, default 19823). CB_SHOTS=<dir> saves screenshots.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn } from './lib.mjs';

const PORT = Number(process.env.CB_PORT || 19823);
const SHOTS = process.env.CB_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const closeQuick = async (page) => { const c = page.locator('.modal[role=dialog]').getByRole('button', { name: 'Close' }); if (await c.waitFor({ timeout: 1200 }).then(() => true, () => false)) await c.click(); };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('cb'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
try {
  const { page: gm } = await signIn(browser, base, 'gm', 'game master 123', { width: 1440, height: 1000 });
  await gm.goto(`${W}/gm/clueboard`);
  await closeQuick(gm);
  await gm.getByTestId('cb-board').waitFor({ timeout: 8000 });
  await gm.getByTestId('cb-pin-threads').click();
  await gm.locator('.cb-card').first().waitFor({ timeout: 8000 });
  const threads = await gm.locator('.cb-card').count();
  check(threads >= 3, `open threads are pinned up (${threads})`);
  const add = async (kind, title, text) => {
    await gm.getByTestId('cb-add').click();
    const f = gm.getByTestId('cb-form');
    await f.getByRole('combobox', { name: 'Kind' }).selectOption(kind);
    await f.getByRole('textbox', { name: 'Title' }).fill(title);
    if (text) await f.getByRole('textbox', { name: 'Note' }).fill(text);
    await f.getByRole('button', { name: 'Pin it up' }).click();
    await f.waitFor({ state: 'detached', timeout: 8000 });
    return gm.locator('.cb-card', { hasText: title });
  };
  const hennet = await add('person', 'Old Hennet', 'The keeper. Afraid to say why the lamp went dark.');
  const ledger = await add('clue', 'Ledger page', 'Lists the darkened nights.');
  // The new cards land in the same spot: drag one aside.
  const box = await ledger.boundingBox();
  await gm.mouse.move(box.x + 100, box.y + 60);
  await gm.mouse.down();
  await gm.mouse.move(box.x + 420, box.y + 260, { steps: 8 });
  await gm.mouse.up();
  await gm.waitForTimeout(600);
  const moved = await ledger.boundingBox();
  check(Math.abs(moved.x - box.x - 320) < 30, 'a card drags to a new spot');
  // Tie: Hennet -> ledger -> the first thread.
  await hennet.getByTestId('cb-pin').click();
  await ledger.getByTestId('cb-pin').click();
  await gm.locator('[data-testid=cb-string]').first().waitFor({ timeout: 8000 });
  await ledger.getByTestId('cb-pin').click();
  await gm.locator('.cb-card').first().getByTestId('cb-pin').click();
  check(await gm.locator('[data-testid=cb-string]').count().then(async (n) => n === 2 || (await gm.waitForTimeout(800), await gm.locator('[data-testid=cb-string]').count()) === 2), 'two strings tied');
  note(`GM: ${threads} threads pinned, two cards added, two strings tied`);
  await gm.reload();
  await closeQuick(gm);
  await gm.locator('[data-testid=cb-string]').first().waitFor({ timeout: 8000 });
  check(await gm.locator('[data-testid=cb-string]').count() === 2, 'strings stay after a reload');
  await shot(gm, 'clueboard-gm');
  gm.once('dialog', (d) => d.accept());
  await gm.locator('.cb-knot').first().click();
  check(await gm.waitForFunction(() => document.querySelectorAll('[data-testid=cb-string]').length === 1, null, { timeout: 8000 }).then(() => true, () => false), 'tapping a knot cuts the string');
  note('GM: board kept after reload, string cut');

  const { page: ph } = await signIn(browser, base, 'gm', 'game master 123', { width: 390, height: 844 }, true);
  await ph.goto(`${W}/gm/clueboard`);
  await closeQuick(ph);
  await ph.locator('.cb-card').first().waitFor({ timeout: 8000 });
  await shot(ph, 'clueboard-phone');

  const { page: pl } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1280, height: 800 });
  await pl.goto(`${W}/gm/clueboard`);
  check(await pl.locator('.cb-card').count() === 0, 'a player never sees the board');
  note('Player: no board');
} catch (e) {
  problems.push('crashed: ' + (e.stack || e));
} finally {
  await browser.close();
  srv.kill();
}

if (problems.length) { console.log(`\n${problems.length} problem(s):`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('clueboard ok');
