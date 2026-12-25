// End-to-end test of the GM's quick chat and the ALT button on the demo world (fake models): no ALT button until an
// ALT model is set; once set, the docked assistant sends one request to it and the answer shows marked "ALT"; Alt+K
// opens the quick chat (one temporary chat), Alt+K hides it and brings it back as it was, closing it deletes it, and
// the quick chat has the ALT button too. Screenshots go to E2E_SHOTS when set.
// Run from web/: npm run build && node e2e/quickchat.mjs
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet, openChatTab } from './lib.mjs';

const PORT = Number(process.env.QUICKCHAT_E2E_PORT || 8231);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const SHOTS = process.env.E2E_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('quickchat'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const post = async (url, body, token) => (await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })).json();
const admin = (await post('/api/admin-auth/login', { username: 'admin', password: 'library admin 123' })).token;
const adminApi = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + admin }, body: b ? JSON.stringify(b) : undefined })).json().catch(() => ({}));

const browser = await chromium.launch();
const watch = (page, who) => {
  page.on('pageerror', (e) => problems.push(`${who} page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`${who} console: ${m.text()}`); });
};

try {
  const { page } = await signIn(browser, base, 'gm', 'game master 123', { width: 1400, height: 900 });
  watch(page, 'desktop');
  await page.goto(`${W}/gm`);
  await page.getByTestId('dock-chats').waitFor({ timeout: 15000 });
  await page.keyboard.press('Control+k');
  await page.locator('[data-ag-input]').waitFor({ timeout: 8000 });
  await page.waitForTimeout(800);
  check((await page.getByTestId('ag-alt').count()) === 0, 'the ALT button shows before an ALT model is set');

  // ---- set the ALT model (Admin → Models): the button appears without a reload ----
  const models = await adminApi('GET', '/api/admin/models');
  const providerId = models.providers?.[0]?.id;
  check(!!providerId, 'the demo has no model provider');
  check(models.jobs?.some((j) => j.job === 'alt' && j.source === 'none'), 'Admin → Models should list the ALT job, unset');
  await adminApi('PUT', '/api/admin/models', { jobs: { alt: { providerId, model: 'fake-alt', enabled: true } } });
  await page.getByTestId('ag-alt').first().waitFor({ timeout: 8000 }).catch(() => problems.push('the ALT button did not appear once the ALT model was set'));

  // ---- the docked assistant: ALT sends one request to the ALT model, the answer is marked ----
  const box = page.locator('[data-ag-input]');
  await box.fill('Make a small potion shop for the harbour');
  await page.getByTestId('ag-alt').first().click();
  await page.locator('.ag-panel [data-testid=ag-alt-tag]').nth(1).waitFor({ timeout: 15000 }).catch(() => problems.push('the ALT answer never showed in the docked assistant'));
  // The answer's tag shows as soon as it starts: wait for its words.
  await page.locator('.ag-panel .ag-msg.ag-alt').last().getByText('You said:').waitFor({ timeout: 15000 }).catch(() => {});
  const last = await page.locator('.ag-panel .ag-msg.ag-alt').last().innerText().catch(() => '');
  check(/You said: "Make a small potion shop/.test(last), `the ALT answer should be the model's reply, got: ${last.slice(0, 120)}`);
  check(/ALT · fake-alt/.test(await page.locator('.ag-panel').innerText()), 'the answer should name the ALT model');
  note('docked assistant: ALT answer shown');
  await shot(page, '1-assistant-alt');

  // ---- Alt+K: the quick chat, one temporary chat ----
  await page.keyboard.press('Alt+k');
  const qc = page.getByTestId('quick-chat');
  await qc.waitFor({ timeout: 5000 });
  const qbox = page.locator('[data-ag-quick-input]');
  check(await qbox.evaluate((el) => document.activeElement === el), 'the quick chat should put the cursor in its box');
  await qbox.fill('What happened last session?');
  await page.keyboard.press('Enter');
  await qc.locator('.ag-msg').nth(1).waitFor({ timeout: 15000 }).catch(() => problems.push('the quick chat got no answer'));
  // Wait for the answer to finish (Send is back in place of Stop).
  await qc.getByRole('button', { name: 'Send', exact: true }).waitFor({ timeout: 15000 }).catch(() => problems.push('the quick chat answer never finished'));
  // ALT from the quick chat, with Alt+Enter.
  await qbox.fill('Give me three names for the shopkeeper');
  await qbox.press('Alt+Enter');
  await qc.locator('[data-testid=ag-alt-tag]').nth(1).waitFor({ timeout: 15000 }).catch(() => problems.push('Alt+Enter in the quick chat did not send to the ALT model'));
  await page.waitForTimeout(400);
  const qcText = await qc.innerText();
  check(/three names for the shopkeeper/.test(qcText), 'the ALT request should show in the quick chat');
  check(!/Make a small potion shop/.test(qcText), 'the quick chat must not show the docked assistant\'s chat');
  note('quick chat: Minerva answer and ALT answer shown');
  await shot(page, '2-quick-chat');

  // Not listed among the GM's chats.
  const gmTok = (await post('/api/auth/login', { username: 'gm', password: 'game master 123' })).token;
  const wid = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + gmTok } })).json())[0].id;
  const listed = (await (await fetch(`${base}/api/worlds/${wid}/agent/chats`, { headers: { Authorization: 'Bearer ' + gmTok } })).json()).chats ?? [];
  check(!listed.some((c) => /shopkeeper|last session/.test(c.title)), 'the quick chat should never be listed');

  // ---- hide and bring back as it was ----
  await page.keyboard.press('Alt+k');
  await page.waitForTimeout(200);
  check(!(await qc.isVisible()), 'Alt+K should hide the quick chat');
  check((await page.getByTestId('dock-chats').getAttribute('aria-pressed')) === 'false', 'hiding the quick chat should leave no chat open');
  await page.keyboard.press('Alt+k');
  await qc.waitFor({ state: 'visible', timeout: 3000 });
  check(/three names for the shopkeeper/.test(await qc.innerText()), 'bringing the quick chat back should keep its messages');

  // ---- the Quick tab under Chats opens it too; closing deletes it ----
  await page.getByTestId('quick-chat-close').click();
  check((await qc.count()) === 0, 'closing should remove the quick chat');
  await openChatTab(page, 'quick');
  await qc.waitFor({ timeout: 3000 });
  await page.waitForTimeout(600);
  check(!/shopkeeper/.test(await qc.innerText()), 'a quick chat opened after closing should start empty');

  // ---- a phone: the quick chat is a bottom sheet ----
  const { page: ph } = await signIn(browser, base, 'gm', 'game master 123', { width: 412, height: 915 }, true);
  watch(ph, 'phone');
  await ph.goto(`${W}/gm`);
  await ph.waitForTimeout(1200);
  await ph.keyboard.press('Alt+k');
  const pq = ph.getByTestId('quick-chat');
  await pq.waitFor({ timeout: 5000 }).catch(() => problems.push('the quick chat did not open on a phone'));
  await ph.locator('[data-ag-quick-input]').fill('Describe the docks at dusk');
  await ph.getByTestId('ag-alt').last().click();
  await pq.locator('[data-testid=ag-alt-tag]').nth(1).waitFor({ timeout: 15000 }).catch(() => problems.push('the ALT answer did not show on a phone'));
  const box2 = await pq.boundingBox();
  check(!!box2 && box2.width >= 400, `the quick chat should span the phone's width, got ${box2?.width}`);
  await shot(ph, '3-phone-quick-chat');
} catch (e) {
  problems.push(`crashed: ${e?.stack ?? e}`);
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log(`quickchat e2e: ${problems.length} problem(s)`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('quickchat e2e: ok');
