// End-to-end test of initiative rolls with a crit check: the GM turns on the
// Initiative crits house rule, adds a monster with the Roll (d20) button,
// presses Roll all and answers the Crit? prompt; a player rolls their own
// initiative on their phone and sees the mark the GM confirmed.
// Run from web/: npm run build && node e2e/initiative.mjs   (INIT_PORT, default 19817)
// INIT_SHOTS=<dir> also saves screenshots there.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.INIT_PORT || 19817);
const SHOTS = process.env.INIT_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); } };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('initiative'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json());
const gmLogin = await login('gm', 'game master 123');
const jessLogin = await login('jess', 'player pass 123');
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + gmLogin.token } })).json())[0].id;
const api = async (token, method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${WID}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
// A clean tracker, the rule on, and Jessamine in the fight with Initiative +3 on her sheet.
for (const x of (await api(gmLogin.token, 'GET', '/live/combat')).combatants ?? []) await api(gmLogin.token, 'DELETE', `/live/combatants/${x.id}`);
await api(gmLogin.token, 'PUT', '/live/combat', { active: false, round: 1, turn: 0 });
await api(gmLogin.token, 'PUT', '/mods/initiative-crits/enabled', { on: true });
await api(jessLogin.token, 'PUT', '/sheet/me/modules', { modules: [{ id: 'stats', type: 'stats', title: 'Stats', data: { entries: [{ id: 's1', label: 'Initiative', value: '+3' }] } }] }).catch((e) => problems.push('sheet: ' + e.message));
await api(gmLogin.token, 'POST', '/live/combatants', { name: 'Jessamine', accountId: jessLogin.account.id, initiative: 0 });
const capt = (await api(gmLogin.token, 'POST', '/live/combatants', { name: 'Bandit captain', monster: true, initiative: 10, hp: 50, maxHp: 65, ac: 15 })).id;
await api(gmLogin.token, 'POST', '/live/combatants', { name: 'Bandit', monster: true, initiative: 10, hp: 11, maxHp: 11, ac: 12 });
await api(gmLogin.token, 'PATCH', '/settings', { combatAllyHealth: 'bar' });

const browser = await chromium.launch();
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`${who} console on ${page.url()}: ${m.text()}`); });
}
async function signIn(user, pass, opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  watch(page, user);
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/w\/saltreach/, { timeout: 15000 });
  return { ctx, page };
}

try {
  const { page: gm } = await signIn('gm', 'game master 123', { viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
  const { page: jess } = await signIn('jess', 'player pass 123', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  // The player rolls her own initiative on her phone.
  await jess.goto(`${W}/live`);
  await jess.getByTestId('my-roll-here').first().click();
  const txt = await jess.getByTestId('my-roll-text').first().textContent({ timeout: 8000 });
  check(/^\d+ \(d20 \d+ \+3\)$/.test(txt ?? ''), `the player's roll reads like "13 (d20 10 +3)": ${txt}`);
  check(await jess.getByTestId('my-roll').count() === 0, 'she can roll only once');
  await shot(jess, '1-player-rolled');
  note(`player rolled ${txt}`);

  // The GM adds a monster with the Roll button.
  await gm.goto(`${W}/gm/combat`);
  await gm.getByPlaceholder('Dock thug').fill('Dock thug');
  await gm.getByTestId('add-roll').click();
  await gm.waitForFunction(() => /^\d+$/.test(document.querySelector('input[aria-label="Initiative"]')?.value ?? ''));
  await shot(gm, '2-gm-add-form-rolled');
  await gm.getByRole('button', { name: 'Add', exact: true }).click();
  await gm.getByText('Dock thug').first().waitFor({ timeout: 8000 });
  note('GM added a monster with Roll');

  // Roll all until someone shows a natural 20 or 1, then confirm it.
  let asked = false;
  for (let i = 0; i < 60 && !asked; i++) {
    await gm.getByTestId('roll-all').click();
    await gm.waitForTimeout(250);
    asked = await gm.locator('.init-pick.asking').count() > 0;
  }
  if (check(asked, 'Roll all brought up a Crit? prompt within 60 tries')) {
    await shot(gm, '3-gm-crit-prompt');
    const p = gm.locator('.init-pick.asking').first();
    const high = await p.getByText('natural 20').count() > 0;
    await p.getByRole('button', { name: high ? '20 success' : '1 fail' }).click();
    await gm.locator(`.init-chip.crit-${high ? 'high' : 'low'}`).first().waitFor({ timeout: 8000 });
    await shot(gm, '4-gm-crit-marked');
    note(`GM confirmed a ${high ? 'natural 20' : 'natural 1'}`);
    // The player's turn order shows the mark.
    await api(gmLogin.token, 'PUT', `/combat-reveal/${capt}`, { ac: 'range', hp: 'bar' });
    await api(gmLogin.token, 'PUT', '/live/combat', { active: true, round: 1, turn: 0 });
    await jess.goto(`${W}/live`);
    await jess.getByTestId('init-mark').first().waitFor({ timeout: 8000 });
    await jess.getByText(/^AC \d+–\d+$/).first().waitFor({ timeout: 8000 });
    await shot(jess, '5-player-sees-mark');
    // Tapping a name puts it in the table chat.
    await jess.getByRole('button', { name: 'Mention Bandit captain in the chat' }).click();
    check((await jess.locator('#sc-text').inputValue()).includes('@Bandit captain'), 'the name went into the chat box');
    await jess.locator('#sc-text').scrollIntoViewIfNeeded();
    await shot(jess, '6-player-mention-in-chat');
  }
  await gm.goto(`${W}/gm/combat`);
  await gm.getByText('Players see AC').first().waitFor({ timeout: 8000 });
  await shot(gm, '7-gm-rows-hp-ac-reveal');
} catch (e) {
  problems.push('crashed: ' + (e.stack || e));
} finally {
  await browser.close();
  srv.kill();
}

if (problems.length) { console.log(`\n${problems.length} problem(s):`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('initiative ok');
