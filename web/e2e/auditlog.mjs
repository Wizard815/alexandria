// End-to-end check of the session audit log: the GM starts a session, a player's app hits an error, the GM marks a
// moment, then reads the report and the entries on Setup → Audit log (desktop and phone) and saves a bug report.
// Run from web/: npm run build && node e2e/auditlog.mjs   (AL_PORT, default 19841). AL_SHOTS=<dir> saves screenshots.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn } from './lib.mjs';

const PORT = Number(process.env.AL_PORT || 19841);
const SHOTS = process.env.AL_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); else note(`ok: ${msg}`); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); } };
const closeQuick = async (page) => { const c = page.locator('.modal[role=dialog]').getByRole('button', { name: 'Close' }); if (await c.waitFor({ timeout: 1200 }).then(() => true, () => false)) await c.click(); };
const api = (page, method, p, body) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('alx.token')}` }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, p, body]);

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('al'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
try {
  const { page: gm } = await signIn(browser, base, 'gm', 'game master 123', { width: 1440, height: 1500 });
  await closeQuick(gm);
  const started = await api(gm, 'POST', '/api/worlds/saltreach/sessionchat/sessions/start', { title: 'Night at the lighthouse' });
  check(started.status < 300 || started.status === 409, `a session is running (${started.status})`);

  const { page: pl } = await signIn(browser, base, 'jess', 'player pass 123', { width: 412, height: 915 }, true);
  await closeQuick(pl);
  await pl.waitForTimeout(800);
  // An error in the player's app: the reporter sends it to the log.
  await pl.evaluate(() => { setTimeout(() => { throw new Error('Inventory list could not draw: item.name is undefined'); }, 0); });
  await pl.waitForTimeout(800);
  await api(pl, 'GET', '/api/worlds/saltreach/library/pages/not-a-real-page');
  // Jess presses the flag in the corner (folded behind the dock's button on a phone) and tells the GM.
  const toggle = pl.locator('.dock-toggle');
  if (await toggle.isVisible()) await toggle.click();
  await pl.getByTestId('dock-report').click();
  const panel = pl.getByTestId('report-panel');
  await panel.waitFor({ timeout: 5000 });
  await panel.getByRole('radio', { name: 'Something broke' }).click();
  await panel.getByLabel('What went wrong').fill('My pack went blank after I bought a rope at the chandler');
  check(await panel.getByText(/recent error/).isVisible(), 'the form says her recent app errors go with it');
  await shot(pl, '5-player-report-form');
  await panel.getByRole('button', { name: 'Send to the GM' }).click();
  await panel.getByText(/Sent to the GM/).waitFor({ timeout: 5000 });
  check(true, 'the player sends a problem report');
  await api(gm, 'POST', '/api/worlds/saltreach/sessionchat/messages', { body: 'Roll for initiative!', channel: 'table' });

  await gm.goto(`${W}/gm/audit-log`);
  await closeQuick(gm);
  await gm.getByTestId('audit-log-page').waitFor({ timeout: 10000 });
  await gm.getByLabel('What went wrong').fill('Jess says her pack went blank');
  await gm.getByRole('button', { name: /Mark this moment/ }).click();
  await gm.getByText('Jess says her pack went blank').first().waitFor({ timeout: 8000 });
  const probs = gm.getByTestId('problem-reports');
  await probs.getByText(/My pack went blank/).first().waitFor({ timeout: 8000 });
  check(await probs.getByText('1 open').isVisible(), 'the GM sees one open report');
  check(await gm.getByTestId('dock-report').locator('.dock-badge').isVisible(), 'the GM\'s flag shows the open count');
  await probs.getByTestId('problem-report').first().locator('.al-row').click();
  check(await probs.getByRole('heading', { name: 'Their app' }).isVisible() && await probs.getByText(/Inventory list could not draw/).first().isVisible(), 'the report carries her app error');
  check(await probs.getByText(/not-a-real-page/).first().isVisible(), 'and her server log');
  await probs.getByTestId('problem-report').first().scrollIntoViewIfNeeded();
  await shot(gm, '6-gm-problem-report');
  const [rdl] = await Promise.all([gm.waitForEvent('download', { timeout: 8000 }), probs.getByRole('button', { name: /Save for a fix/ }).click()]);
  const rmd = fs.readFileSync(await rdl.path(), 'utf8');
  check(/## What they said\n\nMy pack went blank/.test(rmd), `the report saves for a fix (${rdl.suggestedFilename()})`);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'problem-report-example.md'), rmd);
  await probs.getByLabel('GM note').fill('Shop did not refresh the pack');
  await probs.getByRole('button', { name: /Mark fixed/ }).click();
  await probs.getByText('No open reports.').waitFor({ timeout: 8000 });
  check(true, 'the GM marks it fixed');

  // The server admin sees reports from every world on Admin → Problem reports.
  await api(pl, 'POST', '/api/worlds/saltreach/auditlog/report', { category: 'slow', summary: 'The map took a minute to open' });
  const actx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const ad = await actx.newPage();
  await ad.goto(base + '/admin/login');
  await ad.getByLabel('Username').fill('admin');
  await ad.getByLabel('Password').fill('library admin 123');
  await ad.getByRole('button', { name: /sign in|log in/i }).click();
  await ad.waitForURL((u) => u.pathname.startsWith('/admin') && !u.pathname.startsWith('/admin/login'), { timeout: 15000 });
  await ad.goto(`${base}/admin/problem-reports`);
  const adm = ad.getByTestId('admin-reports');
  await adm.getByText(/The map took a minute/).first().waitFor({ timeout: 10000 });
  check(await adm.locator('.al-world').first().isVisible(), 'the admin sees which world a report came from');
  await adm.getByRole('tab', { name: 'All' }).click();
  await adm.getByText(/My pack went blank/).first().waitFor({ timeout: 8000 });
  check(true, 'the admin sees the fixed report too');
  await adm.getByRole('tab', { name: 'Open' }).click();
  await adm.getByTestId('problem-report').first().locator('.al-row').click();
  await shot(ad, '7-admin-problem-reports');
  await adm.getByRole('button', { name: /Mark fixed/ }).click();
  await adm.getByText('No open reports in any world.').waitFor({ timeout: 8000 });
  check(true, 'the admin marks it fixed');
  await actx.close();
  const rep = gm.getByTestId('audit-report');
  check(await rep.getByText('Something went wrong').isVisible(), 'the report says something went wrong');
  check(await rep.getByText(/error.* in someone's app/).isVisible(), 'the app error is in the report');
  await gm.getByTestId('audit-entries').getByText(/Inventory list could not draw/).first().click();
  await gm.waitForTimeout(300);
  check(await gm.locator('.al-json').first().isVisible(), 'an entry opens to its detail');
  await gm.evaluate(() => window.scrollTo(0, 0));
  await shot(gm, '1-gm-audit-report');
  await gm.getByRole('tab', { name: 'Everything' }).click();
  await gm.waitForTimeout(600);
  const rows = await gm.locator('.al-entry').count();
  check(rows >= 5, `everything lists the session's entries (${rows})`);
  await gm.getByTestId('audit-entries').scrollIntoViewIfNeeded();
  await shot(gm, '2-gm-every-entry');
  const [dl] = await Promise.all([gm.waitForEvent('download', { timeout: 8000 }), gm.getByRole('button', { name: /Bug report/ }).click()]);
  const md = fs.readFileSync(await dl.path(), 'utf8');
  check(/Verdict: problems/.test(md) && /Inventory list could not draw/.test(md), `the bug report has the verdict and the error (${dl.suggestedFilename()})`);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'bug-report-example.md'), md);

  await gm.goto(`${W}/gm/settings`);
  await closeQuick(gm);
  await gm.getByRole('tab', { name: 'Session audit log' }).click();
  const set = gm.getByTestId('auditlog-settings');
  await set.waitFor({ timeout: 8000 });
  await set.scrollIntoViewIfNeeded();
  if (SHOTS) await set.screenshot({ path: path.join(SHOTS, '3-gm-audit-settings.png') });

  const { page: phone } = await signIn(browser, base, 'gm', 'game master 123', { width: 412, height: 915 }, true);
  await phone.goto(`${W}/gm/audit-log`);
  await closeQuick(phone);
  await phone.getByTestId('audit-report').waitFor({ timeout: 10000 });
  await shot(phone, '4-gm-phone-audit-log');
  const scroll = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(scroll <= 2, `no sideways scroll on a phone (${scroll}px)`);
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('Audit log e2e passed');
