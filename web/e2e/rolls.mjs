// One roll prompt everywhere (web/src/ui/DiceRoll.tsx): on a phone the player answers a quick-time check by tapping the
// d20 they rolled at the table (the bonus box adds to it), and rolls initiative the same way (sheet bonus, changeable).
// A passive Perception check reaches only the players whose passive score meets the DC. Screenshots of each.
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
  // Jess gets an imported character: Initiative and Passive Perception on her sheet.
  await api('PATCH', `${A}/settings`, gmL.token, { sheetDdbImport: true });
  await api('POST', `${A}/sheet/me/import/ddb`, jessL.token, { json: JSON.parse(fs.readFileSync(path.join(root, 'web/e2e/fixtures/ddb-character.json'), 'utf8')) });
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

  // ---- a passive Perception check: Jess's passive meets DC 1, so she sees it at once; one far over it reaches nobody ----
  // (DC 1: the imported sheet is Poisoned with Exhaustion, and Skills and bonuses takes 5 off a passive with disadvantage.)
  const pv = await api('POST', `${A}/quick-events`, gmL.token, { kind: 'passive', title: 'Glint in the reeds', prompt: 'A glint of steel in the reeds: someone is waiting.', dc: 1 });
  check(pv.audience.includes(jessL.account.id), `Jess's passive did not meet DC 1 (${JSON.stringify(pv.responses)})`);
  await page.getByTestId('qe-passive').waitFor({ timeout: 10000 });
  await shot('3a-passive-noticed');
  note(`passive Perception DC 1: Jess notices (${pv.responses.map((r) => r.total).join(', ')})`);
  await page.getByRole('button', { name: 'Close' }).first().click();
  const hi = await api('POST', `${A}/quick-events`, gmL.token, { kind: 'passive', title: 'Hidden door', prompt: 'A seam in the stone.', dc: 40 });
  check(hi.audience.length === 0, 'DC 40 reached someone');
  await page.waitForTimeout(800);
  check(!(await page.getByTestId('qe-passive').count()), 'a passive nobody met still popped up');
  const gmP = (await signIn(browser, base, 'gm', 'game master 123', { width: 1280, height: 860 })).page;
  await gmP.goto(`${W}/gm/quick`);
  await gmP.getByText('Glint in the reeds').first().waitFor({ timeout: 10000 });
  await gmP.screenshot({ path: path.join(out, '3b-gm-passive.png') }).catch(() => {});
  note('passive DC 40: nobody sees it; the GM sees every score');

  // ---- initiative, tapped, with a potion on top of the sheet bonus ----
  for (const x of (await api('GET', `${A}/live/combat`, gmL.token)).combatants ?? []) await api('DELETE', `${A}/live/combatants/${x.id}`, gmL.token);
  await api('POST', `${A}/live/combatants`, gmL.token, { name: 'Jessamine', accountId: jessL.account.id, initiative: 0 });
  await page.goto(`${W}/live`);
  const sheetBonus = await page.getByTestId('my-roll-bonus').first().inputValue({ timeout: 10000 });
  await page.getByTestId('my-roll-bonus').first().fill(String(Number(sheetBonus) + 5));
  check(await page.getByTestId('my-roll-bonus-changed').count() > 0, 'no "sheet says" note after changing the bonus');
  await page.getByTestId('my-roll-table').first().click({ timeout: 10000 });
  await shot('3-initiative-faces');
  await page.getByTestId('my-roll-face-12').first().click();
  const txt = await page.getByTestId('my-roll-text').first().textContent({ timeout: 8000 });
  if (check(new RegExp(`d20 12 \\+${Number(sheetBonus) + 5}\\b`).test(txt ?? ''), `initiative did not use the tapped 12 + changed bonus (${txt})`)) note(`initiative tapped with sheet ${sheetBonus} + 5: ${txt}`);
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
