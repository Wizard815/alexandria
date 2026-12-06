// One roll prompt everywhere (web/src/ui/DiceRoll.tsx): on a phone the player answers a quick-time check by tapping the
// d20 they rolled at the table (the bonus box adds to it), and rolls initiative the same way. Screenshots of each.
// Run from web/: npm run build && node e2e/rolls.mjs   (ROLLS_PORT, default 19853; E2E_DSF=2 for screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn } from './lib.mjs';

const PORT = Number(process.env.ROLLS_PORT || 19853);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const out = process.env.ROLLS_SHOTS || tmpDir('rolls');
fs.mkdirSync(out, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log(`  ✓ ${m}`);

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('rolls-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
const browser = await chromium.launch();
try {
  const gmL = await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' });
  const jessL = await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' });
  const worlds = await api('GET', '/api/worlds', gmL.token);
  const A = `/api/worlds/${(Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id}`;
  const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) }).catch(() => {});
  await page.goto(`${W}/live`);

  // ---- a quick-time check: bonus 2, the d20 showed 15 ----
  const ev = await api('POST', `${A}/quick-events`, gmL.token, { kind: 'notice', title: 'A sound in the reeds', prompt: 'Something moves out there.', skill: 'Perception', dc: 12 });
  await page.getByTestId('qe-roll').waitFor({ timeout: 10000 });
  await shot('1-quick-check');
  await page.getByTestId('qe-roll-bonus').fill('2');
  await page.getByTestId('qe-roll-table').click();
  await page.getByTestId('qe-roll-face-15').waitFor();
  await shot('2-quick-check-faces');
  await page.getByTestId('qe-roll-face-15').click();
  await page.waitForTimeout(800);
  const evs = await api('GET', `${A}/quick-events`, gmL.token);
  const mine = (Array.isArray(evs) ? evs : evs.events ?? []).find((e) => e.id === (ev.id ?? ev.event?.id));
  const ans = JSON.stringify(mine ?? {});
  if (check(/"total":17\b/.test(ans), `quick check total is not 15 + 2 (${ans.slice(0, 300)})`)) note('quick-time check: tapped 15 with bonus 2, the GM sees 17');
  const close = page.getByRole('button', { name: 'Close' });
  if (await close.count()) await close.first().click().catch(() => {});

  // ---- initiative, tapped ----
  for (const x of (await api('GET', `${A}/live/combat`, gmL.token)).combatants ?? []) await api('DELETE', `${A}/live/combatants/${x.id}`, gmL.token);
  await api('POST', `${A}/live/combatants`, gmL.token, { name: 'Jessamine', accountId: jessL.account.id, initiative: 0 });
  await page.goto(`${W}/live`);
  await page.getByTestId('my-roll-table').first().click({ timeout: 10000 });
  await shot('3-initiative-faces');
  await page.getByTestId('my-roll-face-12').first().click();
  const txt = await page.getByTestId('my-roll-text').first().textContent({ timeout: 8000 });
  if (check(/d20 12\b/.test(txt ?? ''), `initiative did not use the tapped 12 (${txt})`)) note(`initiative tapped: ${txt}`);
  await shot('4-initiative-done');
} catch (e) {
  problems.push(String(e?.stack ?? e));
} finally {
  await browser.close();
  srv.kill();
}
console.log(`screenshots: ${out}`);
if (problems.length) { console.error(problems.map((p) => `  ✗ ${p}`).join('\n')); process.exit(1); }
console.log('rolls: ok');
