// End-to-end test of house rules: the Game Master opens Mods → Make or add one, starts a New house rule from the "Bonus
// action strike" example and saves it, which lands on the Mods list beside the other mods. There they ask for
// Suggest extras, add the roll button and pick where it shows up. Jess sees it on her Mods page with its House rule
// badge, rolls it from her home page, with its chat word, and finds it on her sheet. Screenshots go to SHOTS.
// Run from web/: npm run build && node e2e/homebrew.mjs   (HOMEBREW_PORT, default 19813)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.HOMEBREW_PORT || 19813);
const SHOTS = process.env.SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); } };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('homebrew'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json());
const gmLogin = await login('gm', 'game master 123');
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + gmLogin.token } })).json())[0].id;
const api = async (token, method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${WID}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};

const browser = await chromium.launch();
async function signIn(user, pass, opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`${user} page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/409/.test(m.text())) problems.push(`${user} console on ${page.url()}: ${m.text()}`); });
  page.on('dialog', (d) => void d.accept());
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/w\/saltreach/, { timeout: 15000 });
  return { ctx, page };
}

try {
  const scale = SHOTS ? 2 : 1;
  // 1. The Game Master makes a house rule in two fields, asks for extras, adds the roll button and picks its places.
  const { page: gm } = await signIn('gm', 'game master 123', { viewport: { width: 1366, height: 900 }, deviceScaleFactor: scale });
  await gm.goto(`${W}/gm/house-rules`);
  await gm.getByRole('tab', { name: 'Make or add one' }).click();
  await gm.getByRole('button', { name: 'Bonus action strike', exact: true }).click();
  check((await gm.getByLabel('Name').inputValue()) === 'Bonus action strike', 'the starter fills the name');
  await shot(gm, '1-gm-new-minimod');
  await gm.getByRole('button', { name: 'Save and turn on' }).click();
  // Saving lands on the Mods list, where the house rule sits with the other mods.
  await gm.getByRole('switch', { name: 'Bonus action strike on' }).and(gm.locator('[aria-checked=true]')).waitFor({ timeout: 8000 });
  check(await gm.getByRole('heading', { name: 'Table mods' }).isVisible(), 'the house rule is on the same page as the other mods');
  // It opens by itself with Suggest extras already asked.
  await gm.getByLabel('Suggested extras').waitFor({ timeout: 15000 });
  await shot(gm, '2-gm-suggested-extras');
  await gm.getByLabel('Suggested extras').getByRole('button', { name: 'Add' }).first().click();
  await gm.getByRole('checkbox', { name: /home page/ }).waitFor({ timeout: 8000 });
  await gm.getByRole('checkbox', { name: /home page/ }).check();
  await gm.getByLabel('Chat word').fill('bastrike');
  await gm.getByRole('button', { name: 'Save changes' }).click();
  await gm.getByText(/shows in .*\/bastrike/).waitFor({ timeout: 8000 });
  await shot(gm, '3-gm-shows-up-in-and-preview');
  const rule = (await api(gmLogin.token, 'GET', '/mods')).mods.find((m) => m.id === 'hb-bonus-action-strike');
  check(rule?.enabled && rule.rolls?.[0]?.mode === 'disadvantage' && rule.rolls[0].places.includes('home') && rule.rolls[0].word === 'bastrike', `the rule is on with its roll button in both places (${JSON.stringify(rule?.rolls)})`);
  note('gm: house rule made, extras added, places picked');

  // 1b. A house rule that flips a switch in Alexandria: half mana back on a long rest.
  await api(gmLogin.token, 'PUT', '/mods/mana-pool/enabled', { on: true });
  const thin = await api(gmLogin.token, 'POST', '/mods/homebrew', { name: 'Thin mana', text: 'Casters only get half their mana back on a long rest.' });
  const ideas = await api(gmLogin.token, 'POST', `/mods/homebrew/${thin.id}/suggest`);
  check(ideas.settings?.some((x) => x.id === 'mana-long-rest' && x.value === 'half'), `the words suggest the mana switch (${JSON.stringify(ideas.settings)})`);
  await gm.reload();
  await gm.getByRole('tab', { name: /^Rules/ }).click();
  await gm.getByLabel('House rule Thin mana').getByRole('button', { name: /Thin mana/ }).first().click();
  await gm.getByLabel('House rule Thin mana').getByRole('button', { name: /Suggest extras/ }).click();
  await gm.getByLabel('Suggested extras').getByRole('button', { name: 'Add' }).first().click();
  await gm.getByText('Alexandria does it for you, while the rule is on').waitFor({ timeout: 8000 });
  const ws = await api(gmLogin.token, 'GET', '/settings');
  check(ws.spellManaRest?.long === 'half', `half mana on a long rest is on (${JSON.stringify(ws.spellManaRest)})`);
  await gm.getByLabel('Changes in Alexandria', { exact: true }).scrollIntoViewIfNeeded();
  await gm.getByLabel('Changes in Alexandria', { exact: true }).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot(gm, '7-gm-house-rule-changes-mana');
  note('gm: a house rule flips half mana on a long rest');

  // 2. Jess sees it and rolls it.
  await api(gmLogin.token, 'POST', '/sessionchat/sessions/start', { title: 'Homebrew night' }).catch(() => {});
  const { page: pl } = await signIn('jess', 'player pass 123', { viewport: { width: 390, height: 844 }, deviceScaleFactor: scale, isMobile: true, hasTouch: true });
  await pl.goto(`${W}/house-rules`);
  await pl.getByRole('heading', { name: /Bonus action strike/ }).waitFor({ timeout: 8000 });
  await pl.getByText('House rule', { exact: true }).first().waitFor({ timeout: 5000 });
  await shot(pl, '3-player-house-rules-page');
  await pl.goto(`${W}`);
  await pl.getByRole('heading', { name: 'House rules' }).waitFor({ timeout: 8000 });
  await pl.getByLabel('Bonus for Bonus action attack').first().fill('5');
  await pl.getByRole('button', { name: 'Roll' }).first().click();
  await pl.getByText(/Rolled 2d20kl1\+5: \d+/).waitFor({ timeout: 8000 });
  await shot(pl, '4-player-homebrew-roll');
  await pl.goto(`${W}/chat`);
  await pl.getByText(/Bonus action strike at disadvantage \(Bonus action strike\)|at disadvantage \(Bonus action strike\)/).first().waitFor({ timeout: 8000 });
  await pl.getByLabel('Message').fill('/bastrike 2');
  await pl.getByLabel('Message').press('Enter');
  await pl.getByText(/2d20kl1\+2/).first().waitFor({ timeout: 8000 });
  await shot(pl, '5-player-roll-in-chat');
  await pl.goto(`${W}/sheet`);
  await pl.getByRole('heading', { name: 'House rules' }).first().waitFor({ timeout: 8000 });
  await pl.getByRole('heading', { name: 'House rules' }).first().scrollIntoViewIfNeeded();
  await pl.getByRole('heading', { name: 'House rules' }).first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await shot(pl, '6-player-sheet-module');
  note('player: saw the rule and rolled it at disadvantage');

} catch (e) { problems.push('run failed: ' + e.message); } finally { await browser.close(); srv.kill(); }
if (problems.length) { console.log('PROBLEMS:\n' + problems.map((p) => ' - ' + p).join('\n')); process.exit(1); }
console.log('homebrew ok');
