// Pictures in the assistant chats on the demo world (fake models): the GM adds a picture with the picture button,
// sees it before sending, sends it with a question and gets an answer that read the Oracle's description; a player
// does the same from their phone, and has the mic and Read aloud buttons. Screenshots go to the e2e temp folder (path printed).
// Run from web/: npm run build && node e2e/pictures.mjs
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet } from './lib.mjs';

const PORT = Number(process.env.PICTURES_E2E_PORT || 8231);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const out = tmpDir('pictures');
const PIC = path.join(root, 'librarian/test/fixtures/handwriting/notebook-1.jpg');

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(out, 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
const watch = (page) => {
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console: ${m.text()}`); });
};
const sendPicture = async (page, question, shot) => {
  const box = page.locator('[data-ag-input]').first();
  await box.waitFor({ timeout: 15000 });
  const btn = page.getByTestId('ag-pic').first();
  await btn.waitFor({ timeout: 8000 }).catch(() => problems.push('no picture button by the chat box'));
  check(/Oracle/.test(await btn.getAttribute('title') ?? ''), 'the picture button should say the Oracle looks at it (the demo chat model cannot see)');
  await page.getByTestId('ag-pic-input').first().setInputFiles(PIC);
  await page.getByTestId('ag-pending-pics').locator('img').first().waitFor({ timeout: 8000 }).catch(() => problems.push('the picked picture did not show before sending'));
  await box.fill(question);
  await page.screenshot({ path: path.join(out, `${shot}-before-send.png`) });
  await box.press('Enter');
  await page.getByTestId('ag-sent-pic').first().waitFor({ timeout: 15000 }).catch(() => problems.push('the sent message does not show its picture'));
  await page.waitForFunction(() => !document.querySelector('.ag-cursor'), null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(800);
  check(!(await page.getByTestId('ag-pending-pics').count()), 'the picture should leave the box once sent');
  await page.screenshot({ path: path.join(out, `${shot}-sent.png`) });
};

try {
  // ---- the GM, desktop: Ctrl+K opens the assistant ----
  {
    const { page } = await signIn(browser, base, 'gm', 'game master 123', { width: 1400, height: 900 });
    watch(page);
    await page.goto(`${W}/gm`);
    await page.waitForTimeout(1200);
    await page.keyboard.press('Control+k');
    await sendPicture(page, 'Who did we meet at the quay?', '1-gm');
    note('the GM sent a picture and it shows in the chat');
    await page.getByTestId('ag-sent-pic').first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, '2-gm-picture-full-size.png') });
    await page.close();
  }
  // ---- a player, phone: the Ask page ----
  {
    const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
    watch(page);
    await page.goto(`${W}/assistant`);
    await sendPicture(page, 'What does my note say?', '3-player-phone');
    note('a player sent a picture from a phone');
    // Voice in a player's chat: the mic and Read aloud (the demo has speech and voice models).
    check(await page.getByTestId('ag-mic').first().isVisible().catch(() => false), 'a player chat should have the mic button');
    check(await page.getByTestId('ag-aloud').first().isVisible().catch(() => false), 'a player chat should have Read aloud');
    await page.getByTestId('ag-aloud').first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, '4-player-phone-voice.png') });
    note('a player chat has the mic and Read aloud');
    await page.close();
  }
} finally {
  await browser.close();
  srv.kill();
}
console.log(`screenshots: ${out}`);
if (problems.length) { console.error('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('pictures e2e: ok');
