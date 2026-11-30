// Squire in the dock: one tap from every player page (desktop and phone), the instant lookups answered from the sheet
// by scripts (no model call), naming the Squire, and a hand-off to the Ask page.
// Run from web/: npm run build && node e2e/squire.mjs   (SQUIRE_PORT, default 19817; E2E_DSF=2 for screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet } from './lib.mjs';

const PORT = Number(process.env.SQUIRE_PORT || 19817);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const out = process.env.SQUIRE_SHOTS || tmpDir('squire');
fs.mkdirSync(out, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log(`  ✓ ${m}`);
for (const k of ['ALX_MODEL_HELPER_URL', 'ALX_MODEL_HELPER_MODEL']) delete process.env[k];

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('squire-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
const browser = await chromium.launch();
try {
  // Jess imports a character, so the sheet has HP, slots, spells and stats to read.
  const gm = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const jess = (await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' })).token;
  const worlds = await api('GET', '/api/worlds', jess);
  const WID = (Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id;
  await api('PATCH', `/api/worlds/${WID}/settings`, gm, { sheetDdbImport: true });
  const fixture = JSON.parse(fs.readFileSync(path.join(root, 'web/e2e/fixtures/ddb-character.json'), 'utf8'));
  await api('POST', `/api/worlds/${WID}/sheet/me/import/ddb`, jess, { json: fixture });

  // ---- desktop: the Squire button on the home page, one tap ----
  const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1280, height: 860 });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console: ${m.text()}`); });
  await page.goto(W);
  const btn = page.getByTestId('dock-squire');
  await btn.waitFor({ timeout: 15000 }).catch(() => problems.push('no Squire button in the dock'));
  await btn.click();
  const panel = page.getByTestId('squire-panel');
  await panel.waitFor({ timeout: 8000 }).catch(() => problems.push('the Squire panel did not open'));
  // Name it.
  await panel.getByTestId('squire-edit').click();
  await panel.getByLabel("Your Squire's name").fill('Pip');
  await panel.getByLabel("Your Squire's personality").fill('a nervous halfling who loves pies');
  await panel.getByRole('button', { name: 'Save' }).click();
  await panel.getByTestId('squire-name').filter({ hasText: 'Pip' }).waitFor({ timeout: 8000 }).catch(() => problems.push('the name did not stick'));
  await page.waitForFunction(() => document.querySelector('[data-testid="dock-squire"]')?.getAttribute('aria-label') === 'Pip', null, { timeout: 8000 })
    .catch(() => problems.push('the dock button did not take the new name'));
  // The lookups: no model, instant.
  for (const [task, want] of [['hp', /HP \d+/], ['slots', /Spell slots left/], ['items', /Pack|Coin/], ['spells', /Spells/], ['stats', /AC \d+/]]) {
    await panel.getByTestId(`quick-${task}`).click();
    await panel.getByTestId('quick-scripted').waitFor({ timeout: 8000 }).catch(() => problems.push(`${task}: no instant answer`));
    const text = await panel.getByTestId('quick-answer').innerText().catch(() => '');
    check(want.test(text), `${task}: unexpected answer ${text.slice(0, 120)}`);
    if (task === 'slots') await page.screenshot({ path: path.join(out, '1-desktop-squire-slots.png') });
    if (task === 'stats') await page.screenshot({ path: path.join(out, '2-desktop-squire-stats.png') });
  }
  note('the five lookups answer from the sheet with no model');
  // A typed lookup is a script too.
  await panel.getByLabel('Quick question').fill("what's in my pack?");
  await panel.getByRole('button', { name: 'Ask', exact: true }).click();
  await panel.getByTestId('quick-scripted').waitFor({ timeout: 8000 }).catch(() => problems.push('a typed lookup did not run the script'));
  await page.screenshot({ path: path.join(out, '3-desktop-typed-pack.png') });
  // Anything else hands off; from the dock that opens the Ask page with the question waiting.
  await panel.getByLabel('Quick question').fill('Write my journal entry about climbing the lighthouse');
  await panel.getByRole('button', { name: 'Ask', exact: true }).click();
  await panel.getByTestId('quick-handoff').waitFor({ timeout: 8000 }).catch(() => problems.push('writing did not hand off'));
  await panel.getByTestId('quick-handoff').getByRole('button', { name: 'Ask the table helper' }).click();
  await page.waitForURL(/\/assistant$/, { timeout: 8000 }).catch(() => problems.push('the hand-off did not open the Ask page'));
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => t.value.includes('climbing the lighthouse')), null, { timeout: 8000 })
    .catch(() => problems.push("the table helper's box did not get the question"));
  note('a real question hands off to the Ask page with the question in the box');

  // ---- phone: the Squire button stays out while the rest of the dock folds ----
  const ph = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
  ph.page.on('pageerror', (e) => problems.push(`phone page error: ${e.message}`));
  await ph.page.goto(`${W}/sheet`);
  const pbtn = ph.page.getByTestId('dock-squire');
  await pbtn.waitFor({ timeout: 15000 }).catch(() => problems.push('no Squire button on the phone'));
  check(await pbtn.isVisible(), 'the Squire button is hidden behind the folded dock on a phone');
  await ph.page.screenshot({ path: path.join(out, '4-phone-squire-button.png') });
  await pbtn.click();
  const pp = ph.page.getByTestId('squire-panel');
  await pp.getByTestId('quick-hp').click();
  await pp.getByTestId('quick-scripted').waitFor({ timeout: 8000 }).catch(() => problems.push('phone: no instant HP'));
  const box = await pp.boundingBox();
  check(box && box.x >= 0 && box.x + box.width <= 390, `phone: the panel does not fit the screen ${JSON.stringify(box)}`);
  await ph.page.screenshot({ path: path.join(out, '5-phone-squire-hp.png') });
  await pp.getByTestId('quick-items').click();
  await ph.page.waitForTimeout(400);
  await ph.page.screenshot({ path: path.join(out, '6-phone-squire-pack.png') });
  note('phone: one tap to Squire, the panel fits the screen');

  // The GM has no Squire button.
  const g = await signIn(browser, base, 'gm', 'game master 123', { width: 1280, height: 860 }, false, /\/w\/saltreach\/gm/);
  await g.page.waitForTimeout(1500);
  check(!(await g.page.getByTestId('dock-squire').count()), 'the GM should not get a Squire button');
} finally {
  await browser.close();
  srv.kill();
}
console.log(`screenshots: ${out}`);
if (problems.length) { console.log('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('squire: ok');
