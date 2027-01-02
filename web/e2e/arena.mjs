// The battle simulator (Mods, Battle simulator) end to end: the party from the sheets, a creature from the Compendium,
// walls, a run, a changed version beside it, a range, ways to play, a replay, and saving and opening a setup. Then the
// same page on a phone. Screenshots go to SHOTS (default: a temp folder).
// Run from web/: npm run build && node e2e/arena.mjs   (ARENA_PORT, default 8864)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.ARENA_PORT || 8864);
const base = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || tmpDir('arena-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('arena'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'gm', password: 'game master 123' }) })).json();
const head = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + login.token };
const world = (await (await fetch(base + '/api/worlds', { headers: head })).json())[0];
const api = async (method, p, body) => { const r = await fetch(`${base}/api/worlds/${world.id}${p}`, { method, headers: head, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${await r.text()}`); return r.json(); };
const browser = await chromium.launch();
const open = async (viewport, name) => {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: viewport.width < 500 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => problems.push(`${name}: page error ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`${name}: console ${m.text().slice(0, 200)}`); });
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill('gm');
  await page.getByLabel(/password/i).fill('game master 123');
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(new RegExp(`/w/${world.slug}`));
  await page.goto(`${base}/w/${world.slug}/gm/house-rules`);
  await page.getByRole('tab', { name: 'Battle simulator' }).click();
  await page.locator('.arena').waitFor();
  return page;
};
const fits = async (page, name) => { const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); check(over <= 0, `${name} is ${over}px too wide`); };
try {
  await api('PUT', '/modules/enabled', { ids: ['dnd-2024', 'dnd-2014'] });
  await api('PUT', '/mods/encounter-dry-run/enabled', { on: true });
  const page = await open({ width: 1366, height: 900 }, 'desktop');
  const party = await page.getByRole('region', { name: 'Party' }).getByTestId('arena-unit').count();
  check(party > 0, 'the party came from the sheets');
  const foes = page.getByRole('region', { name: 'Creatures' });
  while (await foes.getByTestId('arena-unit').count()) { await foes.getByRole('button', { name: /^More for/ }).first().click(); await page.getByRole('menuitem', { name: 'Remove' }).click(); }
  await foes.getByLabel('Find a creature').fill('goblin warrior');
  await foes.getByRole('button', { name: /^Goblin Warrior/ }).first().click();
  await foes.getByTestId('arena-unit').waitFor();
  await foes.getByLabel('How many Goblin Warrior').fill('3');

  // Two walls on the field.
  await page.locator('summary', { hasText: 'Battlefield' }).click();
  const field = page.getByTestId('arena-field'), box = await field.boundingBox();
  for (const y of [0.1, 0.9]) await field.click({ position: { x: box.width / 2, y: box.height * y } });
  check(await field.locator('rect').count() === 2, 'two walls drawn');
  await page.screenshot({ path: path.join(SHOTS, '1-setup.png'), fullPage: true });
  await page.locator('summary', { hasText: 'Battlefield' }).click();

  await page.getByRole('button', { name: 'Run the fight' }).click();
  const result = page.getByTestId('arena-result');
  await result.waitFor();
  // A tougher version goes beside the first.
  await foes.getByRole('button', { name: 'Change', exact: true }).first().click();
  const form = page.getByTestId('arena-unit-form');
  await form.getByLabel('Hit points').fill('16');
  await page.screenshot({ path: path.join(SHOTS, '2-change.png') });
  await form.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Run this version' }).click();
  await result.getByText(/Goblin Warrior HP \d+ to 16/).waitFor();
  check(await result.locator('.ver').count() === 2, 'both versions are listed');

  const range = page.getByTestId('arena-range');
  await range.getByRole('button', { name: 'Try the range' }).click();
  await range.locator('svg').waitFor();
  const ways = page.getByTestId('arena-ways');
  await ways.getByRole('button', { name: /Try different ways/ }).click();
  await ways.locator('.ver').first().waitFor();

  await result.getByRole('button', { name: 'A typical fight' }).click();
  const film = page.getByTestId('arena-replay');
  await film.waitFor();
  await film.getByLabel('Step', { exact: true }).fill('12');
  check(await film.locator('.tok').count() >= 2, 'tokens stand on the map');
  const was = await film.locator('li.now').textContent();
  await film.getByRole('button', { name: 'Play' }).click();
  await page.waitForFunction((t) => document.querySelector('[data-testid="arena-replay"] li.now').textContent !== t, was);
  await film.getByRole('button', { name: 'Pause' }).click();
  await fits(page, 'desktop');
  await page.screenshot({ path: path.join(SHOTS, '3-results.png'), fullPage: true });

  // Saved and opened again.
  const [down] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as a file' }).click()]);
  const saved = path.join(SHOTS, 'setup.json');
  await down.saveAs(saved);
  await page.locator('input[type=file]').setInputFiles(saved);
  await result.waitFor({ state: 'detached' });
  check(/16 HP/.test(await foes.textContent()), 'the opened setup keeps the change');

  const phone = await open({ width: 390, height: 844 }, 'phone');
  await phone.locator('input[type=file]').setInputFiles(process.env.ARENA_FILE || saved);
  await phone.getByText(process.env.ARENA_FILE ? /178 HP/ : /16 HP/).waitFor();
  await phone.getByRole('button', { name: 'Run the fight' }).click();
  await phone.getByTestId('arena-result').waitFor();
  await phone.getByRole('button', { name: 'A typical fight' }).click();
  await phone.getByTestId('arena-replay').waitFor();
  await phone.getByTestId('arena-replay').getByLabel('Step', { exact: true }).fill('20');
  await fits(phone, 'phone');
  await phone.screenshot({ path: path.join(SHOTS, '4-phone.png'), fullPage: true });
} catch (e) { problems.push(String(e.stack ?? e).slice(0, 900)); } finally { await browser.close(); srv.kill(); }
console.log(problems.length ? `FAILED\n${problems.join('\n')}` : 'OK', `\nScreenshots: ${SHOTS}`);
process.exit(problems.length ? 1 : 0);
