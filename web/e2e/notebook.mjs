// The Squire notebook: a player's own small wiki, laid out like the library. Jess adds a note and a page from the page,
// her Squire's tool adds another (the API with ?by=squire), they sort into Notes and folders; the GM reads it, read only.
// Run from web/: npm run build && node e2e/notebook.mjs   (NOTEBOOK_PORT, default 19855; E2E_DSF=2 for screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn } from './lib.mjs';

const PORT = Number(process.env.NOTEBOOK_PORT || 19855);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const out = process.env.NOTEBOOK_SHOTS || tmpDir('notebook');
fs.mkdirSync(out, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log(`  ✓ ${m}`);

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('notebook-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
const browser = await chromium.launch();
try {
  const jessL = await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' });
  const worlds = await api('GET', '/api/worlds', jessL.token);
  const A = `/api/worlds/${(Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id}`;
  // What her Squire kept on its own in a chat (squire_remember).
  await api('POST', `${A}/helper/notes?by=squire`, jessL.token, { text: 'Owes Marrow 5 gold from the dice game' });
  await api('POST', `${A}/helper/notes?by=squire`, jessL.token, { kind: 'page', title: 'Marrow', folder: 'People', text: '## Marrow\n- Runs dice at the Gull\n- Owed 5 gp\n- Hates the watch' });

  const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1280, height: 860 });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  const shot = (p, n) => p.screenshot({ path: path.join(out, `${n}.png`) }).catch(() => {});
  await page.goto(`${W}/squire-notebook`);
  await page.getByTestId('nb-tree').waitFor({ timeout: 10000 });
  // A note and a page of her own.
  await page.getByTestId('nb-new-note').click();
  await page.getByTestId('nb-editor').locator('textarea').fill('Use Bardic Inspiration before the boss, not after');
  await page.getByTestId('nb-save').click();
  await page.getByTestId('nb-new-page').click();
  await page.getByLabel('Title').fill('Lighthouse heist');
  await page.getByLabel('Folder').fill('Plans');
  await page.getByLabel('Page text (Markdown)').fill('## The plan\n1. Low tide\n2. Cellar door\n3. Rope of climbing');
  await page.getByTestId('nb-save').click();
  await page.getByText('Low tide').first().waitFor({ timeout: 8000 });
  await page.getByTestId('nb-tree').getByText('Plans (1)').waitFor({ timeout: 8000 });
  const tree = await page.getByTestId('nb-tree').innerText();
  check(/Notes \(2\)/.test(tree) && /People \(1\)/.test(tree) && /Plans \(1\)/.test(tree), `the tree is not sorted into Notes and folders: ${tree}`);
  await page.getByTestId('nb-item').filter({ hasText: 'Marrow' }).last().click();
  await page.getByText('Kept by your Squire').waitFor();
  await shot(page, '1-desktop-notebook');
  note('Jess: 2 notes (one kept by her Squire), pages in People and Plans');

  // The phone: the list, then a page with a back button.
  const ph = (await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 })).page;
  await ph.goto(`${W}/squire-notebook`);
  await ph.getByTestId('nb-tree').waitFor({ timeout: 10000 });
  await shot(ph, '2-phone-list');
  await ph.getByTestId('nb-item').filter({ hasText: 'Lighthouse heist' }).click();
  await ph.getByText('Cellar door').waitFor();
  await shot(ph, '3-phone-page');
  note('phone: list, then the page');

  // The GM reads it, without edit buttons.
  const gm = (await signIn(browser, base, 'gm', 'game master 123', { width: 1280, height: 860 })).page;
  await gm.goto(`${W}/gm/squire-notebook`);
  await gm.getByTestId('nb-player').waitFor({ timeout: 10000 });
  await gm.getByTestId('nb-player').selectOption({ label: await gm.getByTestId('nb-player').locator('option').filter({ hasText: /Brindle|Jess/ }).first().innerText() });
  await gm.getByTestId('nb-tree').waitFor({ timeout: 10000 });
  check(!(await gm.getByTestId('nb-new-note').count()), 'the GM can add to a player notebook');
  await shot(gm, '4-gm-reads');
  note('GM reads it, read only');
} catch (e) {
  problems.push(String(e?.stack ?? e));
} finally {
  await browser.close();
  srv.kill();
}
console.log(`screenshots: ${out}`);
if (problems.length) { console.error(problems.map((p) => `  ✗ ${p}`).join('\n')); process.exit(1); }
console.log('notebook: ok');
