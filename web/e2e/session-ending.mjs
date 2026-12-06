// End-to-end test of the ending session, on the demo world: ending the table chat and stopping the recording puts the
// session in "ending"; the GM's Table and the Recaps page say so; approving a recap finishes it (the after-session work
// runs then); "Close without a recap" also finishes one.
// Run from web/: npm run build && node e2e/session-ending.mjs   (ENDING_PORT; ENDING_SHOTS=<folder> saves screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet } from './lib.mjs';

const PORT = Number(process.env.ENDING_PORT || 8233);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const SHOTS = process.env.ENDING_SHOTS || '';
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shows = (loc, ms = 8000) => loc.waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const gone = (loc, ms = 8000) => loc.waitFor({ state: 'hidden', timeout: ms }).then(() => true, () => false);
const shot = async (page, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('ending'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
let token = '';
const api = async (method, p, body) => {
  const r = await fetch(`${base}/api/worlds/saltreach${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const endAll = async () => {
  await api('POST', '/sessionchat/sessions/end').catch(() => {});
  const st = await api('GET', '/audio/status').catch(() => null);
  if (st?.recording && st.session?.id) await api('POST', `/audio/sessions/${st.session.id}/stop`).catch(() => {});
};

try {
  token = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'gm', password: 'game master 123' }) })).json()).token;
  await endAll();
  const st = await api('GET', '/sessionlog/closing');
  check(st.ending && !st.live, `after ending the demo session it should be ending, got ${JSON.stringify(st)}`);

  const { page } = await signIn(browser, base, 'gm', 'game master 123', { width: 1440, height: 900 });
  page.on('pageerror', (e) => problems.push(`page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console on ${page.url()}: ${m.text()}`); });
  await page.goto(`${W}/gm`);
  check(await shows(page.getByTestId('session-ending')), 'no "session is ending" card on the Table');
  await shot(page, '1-table-ending.png');
  await page.getByTestId('session-ending').getByRole('link', { name: 'Write the recap' }).click();
  await page.waitForURL(/\/gm\/sessionlog/, { timeout: 8000 }).catch(() => problems.push('Write the recap did not open Recaps'));
  check(await shows(page.getByTestId('session-ending')), 'no ending notice on Recaps');
  await page.getByRole('button', { name: 'Draft a summary' }).click();
  check(await shows(page.getByTestId('approve-recap'), 30_000), 'no Approve button on the new draft');
  await shot(page, '2-recaps-ending.png');
  await page.getByTestId('approve-recap').click();
  check(await shows(page.getByText('The session is finished')), 'approving did not say the session finished');
  check(await gone(page.getByTestId('session-ending')), 'the ending notice stayed after approving');
  check(!(await api('GET', '/sessionlog/closing')).ending, 'still ending after approving');
  await shot(page, '3-recap-approved.png');

  // Close without a recap.
  await api('POST', '/sessionchat/sessions/start', { title: 'Quick night' });
  await endAll();
  await page.goto(`${W}/gm`);
  check(await shows(page.getByTestId('session-ending')), 'second night: no ending card');
  await page.getByTestId('session-ending').getByRole('button', { name: 'Close without a recap' }).click();
  check(await gone(page.getByTestId('session-ending')), 'Close without a recap left the card');
  check(!(await api('GET', '/sessionlog/closing')).ending, 'still ending after closing without a recap');
} catch (e) {
  problems.push(`crashed: ${e?.stack ?? e}`);
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.error('session ending: FAIL\n' + problems.map((p) => '  - ' + p).join('\n')); process.exit(1); }
console.log('session ending: OK');
