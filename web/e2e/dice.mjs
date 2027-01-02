// End-to-end test of the Base System's 3D dice (web/src/ui/DiceTray.tsx): a roll made in the app lands with the rolled
// face towards the player and the same sum as the server's answer; dice tapped in at the table show no tray; the tray
// never takes a tap; plain numbers, no dice, and reduced motion are kept to; the GM's own dice and the phone too.
// Run from web/: npm run build && node e2e/dice.mjs   (DICE_PORT, default 19874). DICE_SHOTS=<dir> saves pictures.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, quiet, root, signIn, startScript, tmpDir } from './lib.mjs';

const PORT = Number(process.env.DICE_PORT || 19874);
const SHOTS = process.env.DICE_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`, A = '/api/worlds/saltreach';
const problems = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok' : 'NOT OK'}  ${msg}`); if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
/** The value on the face that points most towards the viewer, for each die on the tray. */
const facing = (page) => page.evaluate(() => [...document.querySelectorAll('.dice-tray .tv3')].map((die) => {
  if (die.classList.contains('plain')) return Number(die.textContent);
  const body = new DOMMatrix(getComputedStyle(die.querySelector('.tv3-body')).transform);
  let best = null, z = -2;
  for (const f of die.querySelectorAll('.tv3-face')) { const m = body.multiply(new DOMMatrix(getComputedStyle(f).transform)); if (m.m33 > z) { z = m.m33; best = f; } }
  return best.querySelector('b') ? Number(best.textContent) : best.querySelectorAll('.pip').length;
}));
const tray = (page) => page.getByTestId('dice-tray');
const landed = (page) => page.locator('.dice-tray.landed').waitFor({ timeout: 6000 });
const gone = (page) => tray(page).waitFor({ state: 'detached', timeout: 8000 });

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('dice'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
try {
  const gm = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const jl = await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' });
  const jess = jl.token, jessId = jl.account.id;
  for (const q of await api('GET', `${A}/quick-events`, gm)) if (q.status === 'open') await api('POST', `${A}/quick-events/${q.id}/cancel`, gm);
  const { page } = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console: ${m.text()}`); });
  const say = async (text) => { await page.locator('#sc-text').fill(text); await page.locator('#sc-text').press('Enter'); };
  const lastRoll = async () => (await api('GET', `${A}/sessionchat/chat/table?limit=5`, jess)).messages.filter((m) => m.roll).at(-1).roll;

  // Table chat: every kind of die lands on what the server rolled.
  await page.goto(`${W}/chat`);
  await page.locator('#sc-text').waitFor();
  for (const expr of ['2d6+3', 'd4+d8+d10+d12+d20']) {
    await say(`/roll ${expr}`);
    await tray(page).waitFor({ timeout: 5000 });
    if (expr === '2d6+3') {
      await page.waitForTimeout(350);
      check(!(await page.locator('.dice-tray.landed').count()), 'the sum waits until the dice land');
      await shot(page, '1-tumbling');
      check(await page.evaluate(() => { const r = document.querySelector('.dice-tray').getBoundingClientRect(); return !document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.dice-tray'); }), 'the tray does not take taps');
    }
    await landed(page);
    const r = await lastRoll(), faces = r.terms.flatMap((t) => t.dice);
    const up = await facing(page);
    check(JSON.stringify(up) === JSON.stringify(faces), `${expr}: the faces up are the server's (${up.join(', ')} = ${faces.join(', ')})`);
    check((await page.locator('.dice-tray-sum b').innerText()) === String(r.total), `${expr}: and so is the sum, ${r.total}`);
    const box = await tray(page).boundingBox();
    check(box.x >= 0 && box.x + box.width <= 390, `${expr}: the tray fits the phone`);
    await shot(page, expr === '2d6+3' ? '2-two-d6' : '3-all-kinds');
    await gone(page);
  }
  await say('/roll 30d6');
  await tray(page).getByText('and 18 more').waitFor({ timeout: 5000 });
  check(await page.locator('.dice-tray .tv3').count() === 12, 'a big handful draws twelve dice and counts the rest');
  await say('hello all');
  await gone(page);

  // The shared roll prompt: rolled here shows dice, tapped in does not.
  const ask = (title) => api('POST', `${A}/quick-events`, gm, { kind: 'notice', title, prompt: 'Something moves.', skill: 'Perception', dc: 12, audience: [jessId] });
  const mine = async (id) => (await api('GET', `${A}/quick-events`, jess)).find((e) => e.id === id).mine;
  const closeIt = async () => page.locator('.modal[role=dialog]').getByRole('button', { name: /close|ok|done/i }).first().click().catch(() => {});
  let q = await ask('A sound in the reeds');
  await page.getByTestId('qe-roll-bonus').fill('4');
  await page.getByTestId('qe-roll-here').click();
  await landed(page);
  let m = await mine(q.id);
  check((await facing(page))[0] === m.roll && (await page.locator('.dice-tray-sum b').innerText()) === String(m.total), `a quick check: the d20 lands on ${m.roll}, ${m.total} in all`);
  await shot(page, '4-quick-check');
  await gone(page);
  await closeIt();
  q = await ask('Another sound');
  await page.getByTestId('qe-roll-table').click();
  await page.getByTestId('qe-roll-face-15').click();
  await page.waitForTimeout(500);
  check((await mine(q.id)).roll === 15 && !(await tray(page).count()), 'real dice tapped in: no tray');
  await closeIt();

  // This device: plain numbers, then none; the choice stays after a reload.
  await page.goto(`${W}/app`);
  await page.getByTestId('dice-plain').check();
  await page.getByTestId('dice-try').click();
  await landed(page);
  check(await page.locator('.dice-tray .tv3.plain').count() === 3 && !(await page.locator('.dice-tray .tv3-face').count()), 'plain numbers: flat tiles at once, nothing in 3D');
  await shot(page, '5-plain');
  await page.reload();
  check(await page.getByTestId('dice-plain').isChecked(), 'the choice stays on this device');
  await page.getByTestId('dice-off').check();
  check(await page.getByTestId('dice-try').isDisabled(), 'no dice: nothing to try');
  await page.goto(`${W}/chat`);
  await say('/roll d20');
  await page.waitForTimeout(700);
  check(!(await tray(page).count()), 'no dice: a roll shows only its words');
  await page.evaluate(() => localStorage.setItem('alx.dice', '3d'));

  // Nothing moves for someone who asked for that, on the device or through the accessibility addon.
  const still = async () => { await say('/roll d20'); await landed(page); const a = await facing(page); await page.waitForTimeout(200); return JSON.stringify(a) === JSON.stringify(await facing(page)) && a[0] === (await lastRoll()).total; };
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  check(await still(), 'reduced motion: the die is simply there, on its number');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  await page.locator('#sc-text').waitFor();
  await page.evaluate(() => { document.documentElement.dataset.still = 'on'; });
  await say('/roll d8');
  await tray(page).waitFor();
  check(await page.locator('.dice-tray.landed').count() === 1, 'data-still: no tumble either');

  // The GM's private dice.
  const { page: g } = await signIn(browser, base, 'gm', 'game master 123', { width: 1366, height: 900 });
  g.on('pageerror', (e) => problems.push(`GM page error: ${e.message}`));
  await g.goto(`${W}/gm`);
  await g.locator('.tb-dice').getByRole('button', { name: 'd20', exact: true }).click();
  await landed(g);
  check((await facing(g))[0] === Number(await g.getByTestId('tb-roll').locator('b').innerText()), 'the GM’s own d20 lands on its number');
  await shot(g, '6-gm');
} catch (e) { problems.push(e.stack ?? String(e)); } finally { await browser.close(); srv.kill('SIGINT'); }
if (problems.length) { console.log(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`); process.exit(1); }
console.log('\ndice: all good');
process.exit(0);
