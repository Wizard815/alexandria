// Squire in the dock: one tap from every player page (desktop and phone), the instant lookups answered from the sheet
// by scripts (no model call), naming the Squire, and a hand-off to the Ask page.
// Run from web/: npm run build && node e2e/squire.mjs   (SQUIRE_PORT, default 19817; E2E_DSF=2 for screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet, openChatTab } from './lib.mjs';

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
  const imp = await api('POST', `/api/worlds/${WID}/sheet/me/import/ddb`, jess, { json: fixture });
  check(!imp.notes.some((n) => /mana/.test(n)), 'a slots world says nothing about mana');

  // ---- desktop: the Squire button on the home page, one tap ----
  const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1280, height: 860 });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console: ${m.text()}`); });
  await page.goto(W);
  await page.getByTestId('dock-chats').waitFor({ timeout: 15000 }).catch(() => problems.push('no Chats button in the dock'));
  await openChatTab(page, 'squire').catch(() => problems.push('no Squire tab under Chats'));
  const panel = page.getByTestId('squire-panel');
  await panel.waitFor({ timeout: 8000 }).catch(() => problems.push('the Squire panel did not open'));
  // Name it.
  await panel.getByTestId('squire-edit').click();
  await panel.getByLabel("Your Squire's name").fill('Pip');
  await panel.getByLabel("Your Squire's personality").fill('a nervous halfling who loves pies');
  await panel.getByRole('button', { name: 'Save' }).click();
  await panel.getByTestId('squire-name').filter({ hasText: 'Pip' }).waitFor({ timeout: 8000 }).catch(() => problems.push('the name did not stick'));
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-tab-squire"]')?.textContent?.includes('Pip'), null, { timeout: 8000 })
    .catch(() => problems.push('the Squire tab did not take the new name'));
  // The lookups: no model, instant.
  for (const [task, want] of [['hp', /HP \d+/], ['slots', /Spell slots left:\s*L1 \d\/\d/], ['items', /Pack|Coin/], ['spells', /Spells/], ['stats', /AC \d+/]]) {
    await panel.getByTestId(`quick-${task}`).click();
    await panel.getByTestId('quick-scripted').waitFor({ timeout: 8000 }).catch(() => problems.push(`${task}: no instant answer`));
    const text = await panel.getByTestId('quick-answer').innerText().catch(() => '');
    check(want.test(text), `${task}: unexpected answer ${text.slice(0, 120)}`);
    if (task === 'slots') await page.screenshot({ path: path.join(out, '1-desktop-squire-slots.png') });
    if (task === 'stats') await page.screenshot({ path: path.join(out, '2-desktop-squire-stats.png') });
  }
  note('the five lookups answer from the sheet with no model');
  // A spell name in the Spells answer is a link, like a highlighted word in the transcript: it opens the Compendium.
  await panel.getByTestId('quick-spells').click();
  const link = panel.getByTestId('quick-answer').locator('a.wikilink').first();
  const linkName = (await link.innerText().catch(() => '')).trim();
  check(!!linkName, 'Spells: the spell names are not links');
  if (linkName) {
    await link.click();
    await page.waitForURL(/\/compendium\?entry=/, { timeout: 8000 }).catch(() => problems.push(`clicking ${linkName} did not open the Compendium`));
    await page.getByText(linkName).first().waitFor({ timeout: 8000 }).catch(() => problems.push(`the Compendium did not show ${linkName}`));
    await page.getByTestId('squire-panel').waitFor({ state: 'detached', timeout: 5000 }).catch(() => problems.push('desktop: the Squire panel stays open over the Compendium'));
    note(`a spell name (${linkName}) opens its Compendium entry`);
    await page.goto(W);
    await openChatTab(page, 'squire');
    await panel.waitFor({ timeout: 8000 });
  }
  // A typed lookup is a script too.
  await panel.getByLabel('Quick question').fill("what's in my pack?");
  await panel.getByRole('button', { name: 'Ask', exact: true }).click();
  await panel.getByTestId('quick-scripted').waitFor({ timeout: 8000 }).catch(() => problems.push('a typed lookup did not run the script'));
  await page.screenshot({ path: path.join(out, '3-desktop-typed-pack.png') });
  // Anything else hands off; from the dock that opens the Ask page with the question waiting.
  await panel.getByLabel('Quick question').fill('Write my journal entry about climbing the lighthouse');
  await panel.getByRole('button', { name: 'Ask', exact: true }).click();
  await panel.getByTestId('quick-handoff').waitFor({ timeout: 8000 }).catch(() => problems.push('writing did not hand off'));
  await panel.getByTestId('quick-handoff').getByRole('button', { name: 'Ask in the full chat' }).click();
  await page.waitForURL(/\/assistant$/, { timeout: 8000 }).catch(() => problems.push('the hand-off did not open the Ask page'));
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => t.value.includes('climbing the lighthouse')), null, { timeout: 8000 })
    .catch(() => problems.push("the table helper's box did not get the question"));
  note('a real question hands off to the Ask page with the question in the box');

  // ---- phone: the Squire button stays out while the rest of the dock folds ----
  const ph = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
  ph.page.on('pageerror', (e) => problems.push(`phone page error: ${e.message}`));
  await ph.page.goto(`${W}/sheet`);
  const pbtn = ph.page.getByTestId('dock-chats');
  await pbtn.waitFor({ timeout: 15000 }).catch(() => problems.push('no Chats button on the phone'));
  check(await pbtn.isVisible(), 'the Chats button is hidden behind the folded dock on a phone');
  await ph.page.screenshot({ path: path.join(out, '4-phone-squire-button.png') });
  await openChatTab(ph.page, 'squire');
  const pp = ph.page.getByTestId('squire-panel');
  await pp.getByTestId('quick-hp').click();
  await pp.getByTestId('quick-scripted').waitFor({ timeout: 8000 }).catch(() => problems.push('phone: no instant HP'));
  const box = await pp.boundingBox();
  check(box && box.x >= 0 && box.x + box.width <= 390, `phone: the panel does not fit the screen ${JSON.stringify(box)}`);
  await ph.page.screenshot({ path: path.join(out, '5-phone-squire-hp.png') });
  await pp.getByTestId('quick-items').click();
  await ph.page.waitForTimeout(400);
  await ph.page.screenshot({ path: path.join(out, '6-phone-squire-pack.png') });
  note('phone: Squire under Chats, the panel fits the screen');

  // ---- a world with mana: slots give way to mana, spells come from the codex ----
  await api('PATCH', `/api/worlds/${WID}/settings`, gm, { spellMana: true });
  const imp2 = await api('POST', `/api/worlds/${WID}/sheet/me/import/ddb`, jess, { json: fixture });
  check(imp2.notes.some((n) => /uses mana instead of spell slots/.test(n)), `mana world: the import should say mana replaces slots (${imp2.notes.join(' | ')})`);
  check(imp2.notes.some((n) => /ones in your codex/.test(n)), 'mana world: the import should say spells come from the codex');
  await ph.page.goto(`${W}/sheet`);
  await ph.page.getByTestId('ddb-mana').waitFor({ timeout: 10000 }).catch(() => problems.push('the Character module does not show mana in place of slots'));
  check(!(await ph.page.getByLabel('Spell slots', { exact: true }).count()), 'mana world: the Character module still shows spell slots');
  await ph.page.getByTestId('ddb-mana').scrollIntoViewIfNeeded().catch(() => {});
  await ph.page.screenshot({ path: path.join(out, '7-phone-mana-world-character.png') });
  await openChatTab(ph.page, 'squire');
  const mp = ph.page.getByTestId('squire-panel');
  await mp.getByTestId('quick-slots').click();
  await mp.getByTestId('quick-scripted').waitFor({ timeout: 8000 }).catch(() => problems.push('mana world: no instant slots answer'));
  const ms = await mp.getByTestId('quick-answer').innerText().catch(() => '');
  check(/Mana: \d+ \/ \d+/.test(ms) && !/not spell slots/.test(ms) && !/L1 \d/.test(ms), `mana world Slots: ${ms.slice(0, 160)}`);
  await ph.page.mouse.move(0, 0);
  await ph.page.screenshot({ path: path.join(out, '8-phone-mana-world-slots.png') });
  await mp.getByTestId('quick-spells').click();
  await ph.page.waitForFunction(() => /from your D&D Beyond import (is|are) not in your codex/.test(document.querySelector('[data-testid="quick-answer"]')?.textContent ?? ''), null, { timeout: 8000 })
    .catch(() => problems.push('mana world Spells: imported spells are not counted apart'));
  check(!/Magic Missile/.test(await mp.getByTestId('quick-answer').innerText().catch(() => '')), 'mana world Spells: imported spells listed as if learned');
  await ph.page.mouse.move(0, 0);
  await ph.page.screenshot({ path: path.join(out, '9-phone-mana-world-spells.png') });
  note('mana world: mana instead of slots, imported spells only counted, with an Import offer');
  // Import them into the codex from the card. The player-import route comes with the spell gain work; without it
  // the card says to ask the GM.
  await mp.getByTestId('quick-import-spells').click();
  const outcome = await Promise.race([
    mp.getByTestId('quick-imported').waitFor({ timeout: 10000 }).then(() => 'imported'),
    mp.getByText(/ask your GM to add them/).waitFor({ timeout: 10000 }).then(() => 'no-route'),
  ]).catch(() => 'nothing');
  check(outcome !== 'nothing', 'Import did nothing');
  await ph.page.mouse.move(0, 0);
  await ph.page.screenshot({ path: path.join(out, '10-phone-mana-world-import.png') });
  note(`Import from the Squire card: ${outcome}`);
  if (outcome === 'imported') {
    // A spell name in the answer is a link, like a highlighted word in the transcript: it opens the Compendium entry.
    const spellLink = mp.getByTestId('quick-answer').locator('a.wikilink').filter({ hasNotText: /^codex$/ }).first();
    const spellName = (await spellLink.innerText().catch(() => '')).trim();
    check(!!spellName, 'mana world Spells: the spell names are not links');
    if (spellName) {
      await spellLink.click();
      await ph.page.waitForURL(/\/compendium\?entry=/, { timeout: 8000 }).catch(() => problems.push(`clicking ${spellName} did not open the Compendium`));
      await ph.page.getByText(spellName).first().waitFor({ timeout: 8000 }).catch(() => problems.push(`the Compendium did not show ${spellName}`));
      await ph.page.getByTestId('squire-panel').waitFor({ state: 'detached', timeout: 5000 }).catch(() => problems.push('phone: the Squire panel stays open over the Compendium'));
      await ph.page.waitForTimeout(500);
      await ph.page.screenshot({ path: path.join(out, '11-phone-spell-link-compendium.png') });
      note(`a spell name (${spellName}) opens its Compendium entry`);
    }
  }
  await api('PATCH', `/api/worlds/${WID}/settings`, gm, { spellMana: false });

  // The GM has no Squire button.
  const g = await signIn(browser, base, 'gm', 'game master 123', { width: 1280, height: 860 }, false, /\/w\/saltreach\/gm/);
  await g.page.waitForTimeout(1500);
  await g.page.getByTestId('dock-chats').click();
  await g.page.waitForTimeout(400);
  check(!(await g.page.getByTestId('chat-tab-squire').count()), 'the GM should not get a Squire tab');
} finally {
  await browser.close();
  srv.kill();
}
console.log(`screenshots: ${out}`);
if (problems.length) { console.log('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('squire: ok');
