// End-to-end test of the GM's Pre-flight, on the demo world (fake Argos models): the button sits beside Start session,
// running it goes to the Table, loads and tests the models, checks the table, and lights up Start session without
// starting anything; starting the session hides the button; Stand down lets the models go.
// Run from web/: npm run build && node e2e/preflight.mjs   (PREFLIGHT_PORT; PREFLIGHT_SHOTS=<folder> saves screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet } from './lib.mjs';

const PORT = Number(process.env.PREFLIGHT_PORT || 8231);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const SHOTS = process.env.PREFLIGHT_SHOTS || '';
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shows = (loc, ms = 8000) => loc.waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const shot = async (page, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('preflight'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
const login = async (u, p) => (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
let token = '';
const api = async (method, p, body) => {
  const r = await fetch(`${base}/api/worlds/saltreach${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};

try {
  token = await login('gm', 'game master 123');
  // The demo starts with its own session open: end it, so the pre-flight comes first like on a real game night.
  await api('POST', '/sessionchat/sessions/end').catch(() => {});
  const st = await api('GET', '/audio/status').catch(() => null);
  if (st?.recording && st.session?.id) await api('POST', `/audio/sessions/${st.session.id}/stop`).catch(() => {});

  for (const [size, name] of [[{ width: 1440, height: 900 }, 'desktop'], [{ width: 390, height: 844 }, 'phone']]) {
    const { page } = await signIn(browser, base, 'gm', 'game master 123', size);
    page.on('pageerror', (e) => problems.push(`${name}: page error on ${page.url()}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`${name}: console on ${page.url()}: ${m.text()}`); });
    if (name === 'desktop') {
      await page.goto(`${W}/gm/compendium`);
      check(await shows(page.getByTestId('pf-btn')), `${name}: no Pre-flight button in the top bar`);
      await page.getByTestId('pf-btn').click();
      await shot(page, `${name}-1-before.png`);
      await page.getByTestId('pf-run').click();
      await page.waitForURL(/\/gm\/?$/, { timeout: 8000 }).catch(() => problems.push(`${name}: running the pre-flight did not go to the Table`));
    } else {
      await api('POST', '/preflight/stand-down');
      // A phone's top bar has no room for it: Start session's panel offers it, and the Table block has a Run button.
      await page.goto(`${W}/gm/compendium`);
      await page.getByTestId('session-btn').click();
      check(await shows(page.getByTestId('pf-instead')), `${name}: Start session's panel has no Pre-flight first`);
      await shot(page, `${name}-1-start-panel.png`);
      await page.getByTestId('pf-instead').click();
      await page.waitForURL(/\/gm\/?$/, { timeout: 8000 }).catch(() => problems.push(`${name}: Pre-flight first did not go to the Table`));
    }
    check(await shows(page.getByTestId('tb-preflight')), `${name}: no Pre-flight block on the Table`);
    await page.waitForFunction(() => document.documentElement.dataset.gmMode === 'ready' || document.querySelector('.pf-btn.pf-fail'), null, { timeout: 60_000 }).catch(() => problems.push(`${name}: the pre-flight did not finish in a minute`));
    const v = await api('GET', '/preflight');
    note(`${name}: ${v.run.steps.map((s) => `${s.id}=${s.state}`).join(' ')}`);
    check(v.run.done && v.run.ready, `${name}: not ready: ${JSON.stringify(v.run.steps)}`);
    check(v.run.steps.find((s) => s.id === 'models')?.state === 'ok', `${name}: models step not ok`);
    check(!v.sessionRunning, `${name}: the pre-flight started the session`);
    check(v.modelsHeld, `${name}: the models are not held`);
    check(/Ready/.test(await page.getByTestId('pf-btn').innerText()) || name === 'phone', `${name}: the button does not say Ready`);
    await shot(page, `${name}-2-table-ready.png`);
    if (name === 'desktop') {
      await page.getByTestId('pf-btn').click();
      await shows(page.locator('.pf-panel'));
      await shot(page, `${name}-3-panel.png`);
      await page.keyboard.press('Escape');
    }
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1
      ? [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 4).map((e) => `${e.tagName}.${e.className} "${(e.textContent ?? '').trim().slice(0, 40)}"`).join(', ') || 'yes'
      : '');
    check(!sideways, `${name}: the page scrolls sideways (${sideways})`);
    await page.close();
  }

  // Starting the session takes over: the button becomes Models (the in-session model popup), the pre-flight no longer holds the models.
  const { page } = await signIn(browser, base, 'gm', 'game master 123', { width: 1440, height: 900 });
  await page.goto(`${W}/gm`);
  check(await shows(page.getByTestId('pf-btn')), 'no Pre-flight button after a reload');
  await page.getByTestId('session-btn').click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.waitForFunction(() => /Models/.test(document.querySelector('[data-testid=pf-btn]')?.textContent ?? ''), null, { timeout: 8000 }).catch(() => problems.push('the Pre-flight button did not become Models after Start session'));
  const after = await api('GET', '/preflight');
  check(after.sessionRunning && !after.modelsHeld, `session start did not take the models over: ${JSON.stringify({ s: after.sessionRunning, h: after.modelsHeld })}`);
  await shot(page, 'desktop-4-session-started.png');
  note('Start session takes over from the pre-flight');

  // Stand down (no session): the hold ends.
  await api('POST', '/sessionchat/sessions/end');
  const st2 = await api('GET', '/audio/status').catch(() => null);
  if (st2?.recording && st2.session?.id) await api('POST', `/audio/sessions/${st2.session.id}/stop`).catch(() => {});
  await api('POST', '/preflight');
  await new Promise((r) => setTimeout(r, 500));
  const sd = await api('POST', '/preflight/stand-down');
  check(!sd.modelsHeld && sd.run.stopped, 'Stand down did not let the models go');
  note('Stand down lets the models go');
} catch (e) {
  problems.push(String(e?.stack ?? e));
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.error('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('preflight e2e ok');
