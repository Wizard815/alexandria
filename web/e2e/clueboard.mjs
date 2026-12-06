// End-to-end test of the clue boards: the GM pins up the open threads, adds cards, ties red string between two pins,
// drags a card and cuts a string; a player keeps their own board and the party's on My journal; the GM reads theirs.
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

  // A player: their own board and the party's, on My journal.
  const { page: pl } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1280, height: 900 });
  await pl.goto(`${W}/journal`);
  await closeQuick(pl);
  await pl.getByRole('tab', { name: 'Clue board' }).click();
  await pl.getByTestId('journal-clueboard').waitFor({ timeout: 8000 });
  check(await pl.locator('.cb-card', { hasText: 'Old Hennet' }).count() === 0, "a player never sees the GM's cards");
  const padd = async (title) => {
    await pl.getByTestId('cb-add').click();
    const f = pl.getByTestId('cb-form');
    await f.getByRole('textbox', { name: 'Title' }).fill(title);
    await f.getByRole('button', { name: 'Pin it up' }).click();
    await f.waitFor({ state: 'detached', timeout: 8000 });
  };
  await pl.getByTestId('cb-pin-threads').click();
  await pl.locator('.cb-card').first().waitFor({ timeout: 8000 });
  await padd('The keeper is lying');
  check(await pl.locator('.cb-card', { hasText: 'The keeper is lying' }).count() === 1, 'a player pins a card on their own board');
  // Link: from the Compendium, pin an entry; the card links back to it.
  await pl.goto(`${W}/compendium`);
  await closeQuick(pl);
  const firstEntry = pl.getByTestId('cp-row').first();
  if (await firstEntry.waitFor({ timeout: 8000 }).then(() => true, () => false)) await firstEntry.click();
  const pinBtn = pl.getByTestId('pin-to-board').first();
  if (check(await pinBtn.waitFor({ timeout: 8000 }).then(() => true, () => false), 'a Compendium entry has Pin to clue board')) {
    await pinBtn.click();
    await pl.getByTestId('pin-mine').first().click();
    await pl.getByText('Pinned to your clue board').first().waitFor({ timeout: 8000 }).catch(() => problems.push('no toast after pinning'));
  }
  // Link: a card linked from its form, by search.
  await pl.goto(`${W}/journal`);
  await closeQuick(pl);
  await pl.getByRole('tab', { name: 'Clue board' }).click();
  await pl.getByTestId('cb-add').click();
  const lf = pl.getByTestId('cb-form');
  await lf.getByTestId('cb-link-search').fill('harbour');
  const hit = lf.getByTestId('cb-hit').first();
  if (check(await hit.waitFor({ timeout: 8000 }).then(() => true, () => false), 'the link search finds a page')) await hit.click();
  await lf.getByRole('button', { name: 'Pin it up' }).click();
  await lf.waitFor({ state: 'detached', timeout: 8000 });
  const links = pl.getByTestId('cb-link');
  check(await links.count() >= 2, `linked cards show their link (${await links.count()})`);
  await shot(pl, 'clueboard-player');
  const before = pl.url();
  await links.first().click();
  check(await pl.waitForURL((u) => u.toString() !== before && /(compendium\?entry=|library\?page=)/.test(u.toString()), { timeout: 8000 }).then(() => true, () => false), 'a card link opens what it links');
  await pl.goto(`${W}/journal`);
  await closeQuick(pl);
  await pl.getByRole('tab', { name: 'Clue board' }).click();
  await pl.getByTestId('journal-clueboard').waitFor({ timeout: 8000 });
  await pl.getByRole('tab', { name: 'Party board' }).click();
  await padd('Ask the harbourmaster');
  check(await pl.locator('.cb-card', { hasText: 'Ask the harbourmaster' }).count() === 1, 'a player pins a card on the party board');
  note('Player: own board and party board on My journal');

  // The GM reads jess's board, and sees the party's.
  await gm.getByRole('tab', { name: /Jessamine/ }).click();
  await gm.locator('.cb-card', { hasText: 'The keeper is lying' }).waitFor({ timeout: 8000 });
  check(await gm.getByTestId('cb-readonly').count() === 1 && await gm.getByTestId('cb-add').count() === 0, "the GM reads a player's board without changing it");
  await gm.getByRole('tab', { name: 'Party board' }).click();
  check(await gm.locator('.cb-card', { hasText: 'Ask the harbourmaster' }).waitFor({ timeout: 8000 }).then(() => true, () => false), 'the GM sees the party board');
  note("GM: reads jess's board, sees the party board");
} catch (e) {
  problems.push('crashed: ' + (e.stack || e));
} finally {
  await browser.close();
  srv.kill();
}

if (problems.length) { console.log(`\n${problems.length} problem(s):`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('clueboard ok');
