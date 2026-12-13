// End-to-end test of the Crew page: the GM's Players area opens on it, with a card per player; the GM adds a pet for a
// player and a mount for the party; the player sees both on their own Crew page and cannot change them.
// Run from web/: npm run build && node e2e/crew.mjs   (CREW_PORT, default 19817)
// CREW_SHOTS=<dir> also saves screenshots there.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn } from './lib.mjs';

const PORT = Number(process.env.CREW_PORT || 19817);
const SHOTS = process.env.CREW_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); } };
const closeQuick = async (page) => { const c = page.locator('.modal[role=dialog]').getByRole('button', { name: 'Close' }); if (await c.waitFor({ timeout: 1200 }).then(() => true, () => false)) await c.click(); };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('crew'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
try {
  const { page: gm } = await signIn(browser, base, 'gm', 'game master 123', { width: 1366, height: 900 });
  await closeQuick(gm);
  // The Players area opens on the Crew, even after another page in it was open.
  await gm.goto(`${W}/gm/inbox`);
  await closeQuick(gm);
  await gm.locator('.dmx-area[data-group=players]').first().click();
  check(await gm.waitForURL(/\/gm\/crew$/, { timeout: 8000 }).then(() => true, () => false), 'the Players area opens on the Crew');
  const players = gm.getByTestId('crew-players').locator('.crew-card');
  await players.first().waitFor({ timeout: 8000 });
  check(await players.count() >= 2, 'a card per player');
  check(await gm.getByTestId('crew-tiles').locator('a').count() >= 5, 'links to the other party pages');
  note(`GM: Players opens on the Crew, ${await players.count()} player cards`);

  const add = async (kind, name, owner, maxHp, ac) => {
    await gm.getByTestId('crew-add').click();
    const f = gm.getByTestId('crew-form');
    await f.getByLabel('Kind').selectOption(kind);
    await f.getByLabel('Name').fill(name);
    if (owner) await f.getByLabel('With').selectOption({ label: owner });
    if (maxHp) await f.getByLabel('Max HP').fill(String(maxHp));
    if (ac) await f.getByLabel('AC').fill(String(ac));
    await f.getByRole('button', { name: 'Add' }).click();
    await f.waitFor({ state: 'detached', timeout: 8000 });
  };
  const jessName = (await gm.getByTestId('crew-players').locator('.crew-card strong').first().textContent()).trim();
  await add('pet', 'Biscuit', jessName, 6, 12);
  await add('mount', 'Old Clover', null, 19, 10);
  await gm.getByTestId('crew-mates').getByText('Old Clover').waitFor({ timeout: 8000 });
  check(await gm.getByTestId('crew-players').getByText('Biscuit').count() === 1, 'the pet shows on its owner\'s card');
  await gm.evaluate(() => window.scrollTo(0, 0));
  await shot(gm, 'crew-gm');
  await gm.getByTestId('crew-party').scrollIntoViewIfNeeded();
  await shot(gm, 'crew-gm-party');
  // Edit: the pet takes a hit.
  await gm.getByTestId('crew-mates').locator('.crew-card', { hasText: 'Biscuit' }).getByTestId('crew-edit').click();
  await gm.getByTestId('crew-form').getByLabel('HP', { exact: true }).fill('2');
  await gm.getByTestId('crew-form').getByRole('button', { name: 'Save' }).click();
  check(await gm.getByTestId('crew-mates').getByText('HP 2 / 6').waitFor({ timeout: 8000 }).then(() => true, () => false), 'editing changes the pet\'s HP');
  note('GM: added a pet and a mount, edited the pet');

  const { page: pl } = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
  await pl.goto(`${W}/crew`);
  await closeQuick(pl);
  await pl.getByTestId('crew-mates').getByText('Biscuit').waitFor({ timeout: 8000 });
  check(await pl.getByTestId('crew-mates').getByText('Old Clover').count() === 1, 'the player sees the mount');
  check(await pl.getByTestId('crew-add').count() === 0 && await pl.getByTestId('crew-edit').count() === 0, 'the player cannot add or edit');
  await shot(pl, 'crew-player-phone');
  note('Player: sees the crew, read only');
} catch (e) {
  problems.push('crashed: ' + (e.stack || e));
} finally {
  await browser.close();
  srv.kill();
}

if (problems.length) { console.log(`\n${problems.length} problem(s):`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('crew ok');
