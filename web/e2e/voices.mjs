// Voices on the demo world (fake models): the admin picks the Voice job's default voice from the list the voice server
// gives and hears a test phrase; a player picks their Squire's voice and hears it say its own line. Screenshots go to the
// e2e temp folder (path printed). Run from web/: npm run build && node e2e/voices.mjs
import path from 'node:path';
import { chromium, startScript, tmpDir, signIn, quiet, root } from './lib.mjs';

const PORT = Number(process.env.VOICES_E2E_PORT || 8233);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const out = tmpDir('voices');

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(out, 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
const watch = (page) => {
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  // The fake voice answers a few bytes that are not real audio: the browser may refuse to play them.
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/NotSupported|no supported source|media/i.test(m.text())) problems.push(`console: ${m.text()}`); });
};

try {
  // ---- the admin: Models, the Voice job ----
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...(process.env.E2E_DSF ? { deviceScaleFactor: Number(process.env.E2E_DSF) } : {}) });
    const page = await ctx.newPage();
    watch(page);
    await page.goto(base + '/admin/login');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('library admin 123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL((u) => u.pathname.startsWith('/admin') && !u.pathname.startsWith('/admin/login'), { timeout: 15000 });
    await page.goto(`${base}/admin/models`);
    const card = page.locator('section[data-job="voice"]');
    await card.waitFor({ timeout: 15000 });
    const pick = card.getByTestId('voice-pick').locator('select');
    await pick.waitFor({ timeout: 10000 }).catch(() => problems.push('no voice dropdown on the Voice job'));
    const opts = await pick.locator('option').allTextContents();
    check(opts.length >= 3, `the dropdown should list the server's voices, got ${JSON.stringify(opts)}`);
    note(`voices listed: ${opts.join(', ')}`);
    await pick.selectOption({ index: 2 });
    const chosen = await pick.inputValue();
    check((await card.locator('input[placeholder="{}"]').inputValue()).includes(`"voice":"${chosen}"`), 'picking a voice should write it into the Extra options');
    await card.getByLabel('Test phrase').fill('The ferry leaves at dawn.');
    const [res] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/admin/models/voice-test')), card.getByTestId('voice-pick-play').click()]);
    check(res.status() === 200, `the test phrase should come back as audio, got ${res.status()}`);
    note(`test phrase played (${res.status()}, ${res.headers()['content-type']})`);
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(out, '1-admin-voice-job.png') });
    await ctx.close();
  }
  // ---- the GM (not an admin): Setup → Models, the Voice card ----
  {
    const { page } = await signIn(browser, base, 'gm', 'game master 123', { width: 1280, height: 900 });
    watch(page);
    await page.goto(`${W}/gm/models`);
    const card = page.getByTestId('gm-voice-card');
    await card.waitFor({ timeout: 15000 }).catch(() => problems.push('no Voice card on the GM Models page'));
    const sel = card.locator('select');
    const n = await sel.locator('option').count();
    check(n >= 3, `the GM's dropdown should list the voices, got ${n}`);
    await sel.selectOption({ index: 3 });
    const v = await sel.inputValue();
    await card.getByLabel('Test phrase').fill('Roll for initiative.');
    const [res] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/models/switch/voice/test')), card.getByTestId('gm-voice-pick-play').click()]);
    check(res.status() === 200, `the GM's test phrase should come back as audio, got ${res.status()}`);
    const [saved] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/models/switch/voice') && r.request().method() === 'PUT'), card.getByTestId('gm-voice-save').click()]);
    check(saved.status() === 200 && (await saved.json()).voice === v, 'the GM should save the voice');
    note(`the GM saved the default voice ${v}`);
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(out, '3-gm-voice-card.png') });
    await page.close();
  }
  // ---- a player, phone: the Squire's voice ----
  {
    const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
    watch(page);
    await page.goto(`${W}/assistant`);
    await page.getByTestId('ask-helper').click({ timeout: 15000 }).catch(() => {});
    await page.getByTestId('squire-edit').first().click({ timeout: 15000 });
    const box = page.getByTestId('squire-voice');
    await box.waitFor({ timeout: 10000 }).catch(() => problems.push('no Squire voice picker'));
    const sel = box.locator('select');
    const names = await sel.locator('option').allTextContents();
    check(/World default/.test(names[0] ?? ''), `the first choice should be the world default, got ${names[0]}`);
    await sel.selectOption({ index: 2 });
    const v = await sel.inputValue();
    const [res] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/agent/speak')), box.getByTestId('squire-voice-pick-play').click()]);
    check(res.status() === 200, `the Squire's test line should come back as audio, got ${res.status()}`);
    await page.screenshot({ path: path.join(out, '2-player-squire-voice.png') });
    await page.getByTestId('squire-setup').getByRole('button', { name: 'Save' }).click();
    await page.waitForTimeout(600);
    const saved = await page.evaluate(async (w) => {
      const tok = localStorage.getItem('alx.token');
      const r = await fetch(`/api/worlds/${w}/agent/voices`, { headers: { Authorization: `Bearer ${tok}` } });
      return (await r.json()).squire;
    }, 'saltreach');
    check(saved === v, `the Squire voice should be saved (${v}), got ${saved}`);
    note(`Jess's Squire now reads in ${saved}`);
  }
} finally {
  await browser.close();
  srv.kill();
}
console.log(`Screenshots: ${out}`);
if (problems.length) { console.log('PROBLEMS:\n' + problems.map((p) => ' - ' + p).join('\n')); process.exit(1); }
console.log('voices e2e: all good');
