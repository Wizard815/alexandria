// Skills and bonuses on the sheet: every check, save and skill with where its number comes from; the GM adds an
// item's advantage and an effect, a condition takes its toll, and the roll prompt starts from the sheet's bonus.
// Squire answers "what's my Stealth?" from the same numbers.
// Run from web/: npm run build && node e2e/skills.mjs   (SKILLS_PORT, default 19821; E2E_DSF=2 for screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet, openChatTab } from './lib.mjs';

const PORT = Number(process.env.SKILLS_PORT || 19821);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const out = process.env.SKILLS_SHOTS || tmpDir('skills');
fs.mkdirSync(out, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log(`  ✓ ${m}`);
for (const k of ['ALX_MODEL_HELPER_URL', 'ALX_MODEL_HELPER_MODEL']) delete process.env[k];

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('skills-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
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
  const A = (p) => `/api/worlds/${WID}${p}`;
  await api('PATCH', A('/settings'), gm, { sheetDdbImport: true });
  const fixture = JSON.parse(fs.readFileSync(path.join(root, 'web/e2e/fixtures/ddb-character.json'), 'utf8'));
  await api('POST', A('/sheet/me/import/ddb'), jess, { json: fixture });
  const jessId = (await api('GET', A('/sheet/me'), jess)).accountId;
  // The fixture character is Poisoned with two levels of Exhaustion: start healthy.
  await api('POST', A(`/sheet/${jessId}/vitals`), gm, { conditions: [] });
  const before = await api('GET', A('/sheet/me/bonuses'), jess);
  const stealth0 = before.lines.find((l) => l.key === 'stealth').total;
  const perc0 = before.lines.find((l) => l.key === 'perception').total;
  check(Number.isInteger(stealth0), 'the import gives a Stealth number');

  // The GM: a cloak that gives advantage on Stealth, Guidance +1 on checks, a Ring of Protection +1 on saves.
  const cloak = await api('POST', A('/inventory'), gm, { owner: jessId, name: 'Cloak of Elvenkind', qty: 1, reason: 'loot' });
  const ring = await api('POST', A('/inventory'), gm, { owner: jessId, name: 'Ring of Protection', qty: 1, reason: 'loot' });
  await api('POST', A(`/sheet/${jessId}/bonuses`), gm, { target: 'stealth', amount: 0, roll: 'adv', source: 'item', itemId: cloak.item?.id ?? cloak.id });
  await api('POST', A(`/sheet/${jessId}/bonuses`), gm, { target: 'saves', amount: 1, source: 'item', itemId: ring.item?.id ?? ring.id });
  await api('POST', A(`/sheet/${jessId}/bonuses`), gm, { target: 'perception', amount: 2, source: 'effect', label: 'Owl sight', note: 'until dawn' });

  // ---- the player: desktop ----
  const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1280, height: 900 });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console: ${m.text()}`); });
  await page.goto(`${W}/sheet`);
  const mod = page.getByTestId('skills');
  await mod.waitFor({ timeout: 15000 }).catch(() => problems.push('no Skills and bonuses module on the sheet'));
  await mod.getByTestId('sk-stealth-total').waitFor({ timeout: 8000 });
  check((await mod.getByTestId('sk-stealth').innerText()).includes('ADV'), 'Stealth does not show the cloak\'s advantage');
  check((await mod.getByTestId('sk-perception-total').innerText()).replace('−', '-') === `${perc0 + 2 >= 0 ? '+' : '-'}${Math.abs(perc0 + 2)}`, 'Perception does not add Owl sight');
  await mod.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(out, '1-player-skills.png') });
  await mod.getByTestId('sk-stealth').click();
  await mod.getByTestId('sk-stealth-detail').waitFor({ timeout: 5000 });
  check(/Cloak of Elvenkind/.test(await mod.getByTestId('sk-stealth-detail').innerText()), 'the Stealth breakdown does not name the cloak');
  await mod.getByTestId('sk-stealth-detail').screenshot({ path: path.join(out, '2-stealth-breakdown.png') }).catch(() => {});
  await page.screenshot({ path: path.join(out, '2b-player-stealth-open.png') });
  note('the player sees every bonus and why');

  // Poisoned: disadvantage on checks, and the sheet says so.
  await api('POST', A(`/sheet/${jessId}/vitals`), gm, { conditions: ['Poisoned'] });
  await page.waitForFunction(() => document.querySelector('[data-testid="sk-perception"]')?.textContent?.includes('DIS'), null, { timeout: 8000 }).catch(() => problems.push('Poisoned did not give disadvantage on Perception'));
  check(!(await mod.getByTestId('sk-stealth').innerText()).includes('ADV') && !(await mod.getByTestId('sk-stealth').innerText()).includes('DIS'), 'advantage and disadvantage on Stealth should cancel');
  check(/Disadvantage on every ability check: Poisoned/.test(await mod.getByTestId('sk-why').innerText().catch(() => '')), 'the sheet does not say why rolls have disadvantage');
  await page.screenshot({ path: path.join(out, '3-player-poisoned.png') });
  note('a condition changes the rolls on its own');

  // A quick event asks for Perception: the roll prompt starts from the sheet.
  await api('POST', A('/quick-events'), gm, { kind: 'notice', title: 'Footsteps behind you', prompt: 'Roll Perception', skill: 'Perception', audience: [jessId], timerS: 120 });
  const box = page.getByTestId('qe-roll-bonus');
  await box.waitFor({ timeout: 10000 }).catch(() => problems.push('no quick event roll prompt'));
  await page.waitForFunction((v) => document.querySelector('[data-testid="qe-roll-bonus"]')?.value === v, String(perc0 + 2), { timeout: 8000 })
    .catch(async () => problems.push(`the roll prompt did not start at the sheet's Perception (${perc0 + 2}); it shows ${await box.inputValue().catch(() => '?')}`));
  check(await page.getByTestId('qe-roll-adv').isVisible().catch(() => false), 'the roll prompt does not say disadvantage');
  await page.screenshot({ path: path.join(out, '4-roll-prompt-from-sheet.png') });
  await page.getByRole('button', { name: 'Pass' }).click().catch(() => {});
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.locator('.modal-back').waitFor({ state: 'detached', timeout: 5000 }).catch(() => problems.push('the quick event did not close after Pass'));
  note('the roll prompt starts from the sheet');

  // Squire answers "what's my stealth?" from the same numbers, with no model.
  await openChatTab(page, 'squire');
  const panel = page.getByTestId('squire-panel');
  await panel.waitFor({ timeout: 8000 });
  await panel.getByLabel('Quick question').fill("what's my stealth?");
  await panel.getByRole('button', { name: 'Ask', exact: true }).click();
  await panel.getByTestId('quick-scripted').waitFor({ timeout: 8000 }).catch(() => problems.push('Squire did not answer Stealth from the sheet'));
  const ans = await panel.getByTestId('quick-answer').innerText().catch(() => '');
  check(/Stealth/.test(ans) && /Cloak of Elvenkind/.test(ans), `Squire's Stealth answer: ${ans.slice(0, 160)}`);
  await page.screenshot({ path: path.join(out, '5-squire-stealth.png') });
  await page.keyboard.press('Escape');
  note('Squire explains the bonus');

  // The player adds a bonus from their own build (a feat); items and effects are not offered to them.
  await mod.getByTestId('sk-add').click();
  const pf = page.getByTestId('sk-form');
  check(!(await pf.getByTestId('sk-form-source').innerText()).includes('An item'), 'a player is offered item bonuses');
  await pf.getByTestId('sk-form-target').selectOption('initiative');
  await pf.getByTestId('sk-form-amount').fill('5');
  await pf.getByTestId('sk-form-source').selectOption('feat');
  await pf.getByTestId('sk-form-label').fill('Ale');
  // The name comes from the Compendium: feats from the core rules, books, mods and homebrew.
  const hit = pf.getByTestId('sk-form-hits').getByRole('option', { name: /Alert/ }).first();
  await hit.waitFor({ timeout: 8000 }).catch(() => problems.push('the Compendium offers no Alert feat'));
  await page.waitForFunction(() => document.querySelector('[data-testid=sk-form-hits] [role=option]')?.textContent?.startsWith('Alert'), null, { timeout: 5000 }).catch(() => problems.push('the feat search does not put Alert first for "Ale"'));
  await page.screenshot({ path: path.join(out, '5b-player-feat-search.png') });
  await hit.click().catch(() => {});
  await pf.getByTestId('sk-form-picked').waitFor({ timeout: 5000 }).catch(() => problems.push('picking a Compendium feat shows no summary'));
  check((await pf.getByTestId('sk-form-label').inputValue()) === 'Alert', 'picking the feat does not fill its name');
  await page.screenshot({ path: path.join(out, '5c-player-feat-picked.png') });
  await pf.getByTestId('sk-form-save').click();
  await pf.waitFor({ state: 'detached', timeout: 8000 }).catch(() => problems.push('the player could not add a feat bonus'));
  check(/Alert/.test(await mod.innerText()), 'the feat is not listed');
  note('the player adds a feat bonus of their own');

  // ---- the phone ----
  const ph = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
  ph.page.on('pageerror', (e) => problems.push(`phone page error: ${e.message}`));
  await ph.page.goto(`${W}/sheet`);
  await ph.page.getByTestId('skills').waitFor({ timeout: 15000 });
  // The quick event Jess already passed on the desktop shows here too: close it.
  await ph.page.getByRole('button', { name: 'Close', exact: true }).click({ timeout: 4000 }).catch(() => {});
  await ph.page.getByTestId('sk-ab-dex').scrollIntoViewIfNeeded();
  await ph.page.screenshot({ path: path.join(out, '6-phone-skills.png') });
  const over = await ph.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(over <= 1, `the phone page scrolls sideways by ${over}px`);

  // ---- the GM: edits from the player's sheet ----
  const g = await signIn(browser, base, 'gm', 'game master 123', { width: 1280, height: 900 });
  g.page.on('pageerror', (e) => problems.push(`gm page error: ${e.message}`));
  await g.page.goto(`${W}/gm/sheets?player=${jessId}`);
  const gmod = g.page.getByTestId('skills');
  await gmod.waitFor({ timeout: 15000 }).catch(() => problems.push('the GM does not see Skills and bonuses'));
  await gmod.getByTestId('sk-arcana').click();
  await gmod.getByTestId('sk-arcana-mark').selectOption('expert');
  await g.page.waitForFunction(() => document.querySelector('[data-testid="sk-arcana"] .sk-dot')?.classList.contains('expert'), null, { timeout: 8000 }).catch(() => problems.push('the GM could not mark expertise'));
  await gmod.getByTestId('sk-arcana-add').click();
  const form = g.page.getByTestId('sk-form');
  await form.getByTestId('sk-form-amount').fill('-2');
  await form.getByTestId('sk-form-source').selectOption('effect');
  await form.getByTestId('sk-form-label').fill('Cursed tome');
  await form.getByTestId('sk-form-until').selectOption('time');
  await form.getByTestId('sk-form-dur').fill('8');
  await form.getByTestId('sk-form-unit').selectOption('60');
  await g.page.screenshot({ path: path.join(out, '7-gm-add-bonus.png') });
  await form.getByTestId('sk-form-save').click();
  await form.waitFor({ state: 'detached', timeout: 8000 }).catch(() => problems.push('the bonus form did not close'));
  check(/Cursed tome/.test(await gmod.innerText()), 'the GM\'s new bonus is not listed');
  check(/Cursed tome[^\n]*until /.test(await gmod.innerText()), 'the timed bonus does not say when it ends');
  await gmod.getByText('In play').scrollIntoViewIfNeeded();
  await g.page.screenshot({ path: path.join(out, '8-gm-player-skills.png') });
  // Eight in-world hours later it is gone.
  await api('POST', A('/clock/advance'), gm, { minutes: 480, reason: 'test' });
  await g.page.waitForFunction(() => !document.querySelector('[data-testid="skills"]')?.textContent?.includes('Cursed tome'), null, { timeout: 8000 }).catch(() => problems.push('the timed bonus did not end with the clock'));
  const after = await api('GET', A('/sheet/me/bonuses'), jess);
  check(after.lines.find((l) => l.key === 'arcana').mark === 'expert', 'expertise did not save');
  const log = await api('GET', A('/sheet/log'), jess);
  check(log.log.some((x) => x.kind === 'bonus' && /Added Cursed tome/.test(x.note)), 'the log does not show the GM\'s bonus');
  check(log.log.some((x) => x.kind === 'bonus' && /Ended \(its time ran out on the clock\): Cursed tome/.test(x.note)), 'the log does not say the bonus ended');
  note('the GM marks expertise and adds a bonus; both are logged');
} catch (e) {
  problems.push(String(e?.stack ?? e));
} finally {
  await browser.close();
  srv.kill();
}
console.log(`screenshots: ${out}`);
if (problems.length) { console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`); process.exit(1); }
console.log('skills: ok');
