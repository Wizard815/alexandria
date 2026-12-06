// Rests and Compendium cards on the sheet. The GM takes a short rest on the clock: the player gets the "Short rest"
// card wherever they are, spends a hit die (rolled at the table, typed in) and the HP goes up; short-rest uses come
// back. A long rest gives full HP and everything back. Names on the Character module (attacks, uses, feats, skills)
// show their Compendium card on hover (desktop) and on a tap or a press and hold (phone), with "Go to".
// Run from web/: npm run build && node e2e/rests.mjs   (RESTS_PORT, default 19851; E2E_DSF=2 for screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet } from './lib.mjs';

const PORT = Number(process.env.RESTS_PORT || 19851);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const out = process.env.RESTS_SHOTS || tmpDir('rests');
fs.mkdirSync(out, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log(`  ✓ ${m}`);
for (const k of ['ALX_MODEL_HELPER_URL', 'ALX_MODEL_HELPER_MODEL']) delete process.env[k];

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('rests-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
const browser = await chromium.launch();
try {
  const gm = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const jess = (await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' })).token;
  const worlds = await api('GET', '/api/worlds', jess);
  const WID = (Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id;
  const A = `/api/worlds/${WID}`;
  await api('PATCH', `${A}/settings`, gm, { sheetDdbImport: true });
  await api('POST', `${A}/sheet/me/import/ddb`, jess, { json: JSON.parse(fs.readFileSync(path.join(root, 'web/e2e/fixtures/ddb-character.json'), 'utf8')) });
  await api('POST', `${A}/sheet/me/vitals`, jess, { hp: 12 });

  // ---- desktop: hover a name for its card ----
  const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1280, height: 860 });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console: ${m.text()}`); });
  await page.goto(`${W}/sheet`);
  const term = page.getByTestId('sheet-term').filter({ hasText: /^Dagger$/ }).first();
  await term.waitFor({ timeout: 15000 }).catch(() => problems.push('Dagger is not a Compendium name on the Character module'));
  const names = await page.getByTestId('sheet-term').allInnerTexts();
  note(`Compendium names on the Character module: ${names.join(', ')}`);
  await term.hover();
  await page.getByTestId('sheet-term-card').waitFor({ timeout: 8000 }).catch(() => problems.push('hovering Dagger shows no card'));
  check(!(await page.getByTestId('au-goto').count()), 'a hover card has no Go to (it cannot be clicked)');
  check(await page.getByTestId('sheet-term-card').getByText(/Click the name to keep this open/).count() > 0, 'the hover card does not say how to get to the Compendium');
  await page.screenshot({ path: path.join(out, '1-desktop-hover-dagger.png') });
  await term.click();
  await page.getByTestId('au-goto').waitFor({ timeout: 8000 }).catch(() => problems.push('clicking Dagger does not keep the card with Go to'));
  await page.getByTestId('au-goto').click();
  await page.waitForURL(/\/compendium\?entry=/, { timeout: 8000 }).catch(() => problems.push('Go to did not open the Compendium'));
  note('desktop: hover shows the card, a click keeps it, Go to opens the Compendium');

  // ---- phone: press and hold ----
  const ph = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
  ph.page.on('pageerror', (e) => problems.push(`phone page error: ${e.message}`));
  await ph.page.goto(`${W}/sheet`);
  const pt = ph.page.getByTestId('sheet-term').filter({ hasText: /Second Wind/ }).first();
  await pt.waitFor({ timeout: 15000 }).catch(() => problems.push('phone: Second Wind is not a Compendium name'));
  await pt.scrollIntoViewIfNeeded();
  const box = await pt.boundingBox();
  if (box) {
    await ph.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  }
  await ph.page.getByTestId('sheet-term-card').waitFor({ timeout: 8000 }).catch(() => problems.push('phone: tapping Second Wind shows no card'));
  const cb = await ph.page.getByTestId('sheet-term-card').boundingBox();
  check(cb && cb.x >= 0 && cb.x + cb.width <= 390, `phone: the card does not fit ${JSON.stringify(cb)}`);
  check(await ph.page.getByTestId('au-goto').count() > 0, 'phone: the kept card has no Go to');
  await ph.page.screenshot({ path: path.join(out, '2-phone-card-second-wind.png') });
  note('phone: a tap (or press and hold) keeps the card, with Go to');

  // ---- a short rest: the card on any page, a hit die typed in ----
  await ph.page.goto(W);
  await ph.page.waitForTimeout(800);
  const before = await api('GET', `${A}/sheet/me`, jess);
  await api('POST', `${A}/clock/advance`, gm, { preset: 'short-rest' });
  const prompt = ph.page.getByTestId('rest-prompt');
  await prompt.waitFor({ timeout: 10000 }).catch(() => problems.push('the short rest card did not show on the home page'));
  await ph.page.screenshot({ path: path.join(out, '3-phone-short-rest-card.png') });
  const typedBtn = prompt.locator('[data-testid^="rest-typed-d"]').first();
  const die = Number((await typedBtn.getAttribute('data-testid')).replace('rest-typed-d', ''));
  await typedBtn.click();
  await prompt.getByTestId('rest-face-4').waitFor({ timeout: 5000 }).catch(() => problems.push('no number buttons after "I rolled at the table"'));
  await ph.page.screenshot({ path: path.join(out, '3b-phone-short-rest-pick-roll.png') });
  await prompt.getByTestId('rest-face-4').click();
  await prompt.getByTestId('rest-results').waitFor({ timeout: 8000 }).catch(() => problems.push('no result after using a typed roll'));
  await prompt.locator('[data-testid^="rest-roll-d"]').first().click();
  await ph.page.waitForFunction(() => document.querySelectorAll('[data-testid="rest-results"] li').length >= 2, null, { timeout: 8000 }).catch(() => problems.push('rolling here did not add a line'));
  await ph.page.screenshot({ path: path.join(out, '4-phone-short-rest-spent.png') });
  const mid = await api('GET', `${A}/sheet/me`, jess);
  check(mid.hp > before.hp, `HP did not go up on the short rest (${before.hp} -> ${mid.hp})`);
  const sw = mid.modules.find((m) => m.type === 'counters').data.entries.find((e) => e.label === 'Second Wind');
  check(sw && sw.value === sw.max, 'Second Wind did not come back on the short rest');
  await prompt.getByTestId('rest-done').click();
  await prompt.waitFor({ state: 'detached', timeout: 8000 }).catch(() => problems.push('Done did not close the card'));
  note(`short rest: card on the home page, d${die} picked (4) and one rolled here, HP ${before.hp} -> ${mid.hp}, Second Wind back`);

  // ---- a long rest: everything back ----
  await api('POST', `${A}/clock/advance`, gm, { preset: 'long-rest' });
  const after = await api('GET', `${A}/sheet/me`, jess);
  check(after.maxHp !== null && after.hp === after.maxHp, `long rest: HP ${after.hp} / ${after.maxHp}`);
  const notFull = after.modules.find((m) => m.type === 'counters').data.entries.filter((e) => /Spell slots|Hit dice|Arcane|Second Wind|Lucky/.test(e.label) && e.value !== e.max).map((e) => e.label);
  check(!notFull.length, `long rest: not refilled: ${notFull.join(', ')}`);
  await ph.page.goto(`${W}/sheet`);
  await ph.page.waitForTimeout(1200);
  await ph.page.screenshot({ path: path.join(out, '5-phone-after-long-rest.png') });
  note(`long rest: HP ${after.hp} / ${after.maxHp}, slots, uses and hit dice back`);
} finally {
  await browser.close();
  srv.kill();
}
console.log(`screenshots: ${out}`);
if (problems.length) { console.log('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('rests: ok');
