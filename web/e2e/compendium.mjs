// End-to-end test of the Compendium: the GM finds a core-rules spell and
// filters weapons, opens Books and sources and turns the 2014 rules on and off,
// makes a homebrew spell from the page; a player on a phone does not see the
// homebrew spell until the GM shows it, then reads it. On the GM's transcript a
// click on a highlighted word keeps its card, and "Go to" opens the Compendium.
// Screenshots go to COMPENDIUM_SHOTS (default: none).
// Run from web/: npm run build && node e2e/compendium.mjs   (COMPENDIUM_PORT, default 19841)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.COMPENDIUM_PORT || 19841);
const SHOTS = process.env.COMPENDIUM_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('compendium'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json());
const gmLogin = await login('gm', 'game master 123');
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + gmLogin.token } })).json())[0].id;
const api = async (method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${WID}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + gmLogin.token }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
await api('POST', '/shop/items', { name: 'Thornspear', type: 'weapon', cost: '40 gp', properties: 'Damage: 1d8 piercing; Reach', description: 'A spear grown from a briar. On a hit, the target’s speed drops by 10 feet until the start of your next turn.' });

const browser = await chromium.launch();
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`${who} console on ${page.url()}: ${m.text()}`); });
}
async function signIn(user, pass, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: !!mobile, hasTouch: !!mobile, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  watch(page, user);
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/w\/saltreach/, { timeout: 15000 });
  return page;
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };

try {
  const gm = await signIn('gm', 'game master 123', { width: 1360, height: 860 });
  await gm.goto(`${W}/gm/compendium`);
  await gm.getByTestId('cp-search').fill('fireball');
  await gm.getByTestId('cp-row').first().click();
  const entry = gm.getByTestId('cp-entry');
  await entry.waitFor();
  check(/Fireball/.test(await entry.innerText()) && /Core rules/.test(await entry.innerText()), 'Fireball shows with the Core rules tag');
  check(/entry=dnd-2024/.test(gm.url()), `the entry is in the address: ${gm.url()}`);
  await shot(gm, '1-gm-fireball.png');
  note('core-rules spell found');

  // Both cores on: still one Fireball, the 2014 one behind Alternatives.
  const H = { Authorization: 'Bearer ' + gmLogin.token, 'Content-Type': 'application/json' };
  await fetch(`${base}/api/worlds/${WID}/modules/enabled`, { method: 'PUT', headers: H, body: JSON.stringify({ ids: ['dnd-2024', 'dnd-2014'] }) });
  await gm.reload();
  await entry.waitFor();
  await entry.getByRole('button', { name: 'Alternatives (1)' }).click();
  const alts = entry.getByRole('list', { name: 'Other versions of Fireball' });
  check(/5e 2014 \(SRD 5\.1\)/.test(await alts.innerText()) && /Not in use/.test(await alts.innerText()), 'the 2014 Fireball is an alternative, not in use');
  const fbs = (await (await fetch(`${base}/api/worlds/${WID}/compendium?q=fireball&limit=50`, { headers: H })).json()).entries.filter((e) => e.name === 'Fireball');
  check(fbs.length === 1, `one Fireball in the list (${fbs.length})`);
  await shot(gm, '1b-gm-fireball-alternatives.png');
  await fetch(`${base}/api/worlds/${WID}/modules/enabled`, { method: 'PUT', headers: H, body: JSON.stringify({ ids: ['dnd-2024'] }) });
  await gm.reload();
  await entry.waitFor();
  note('2014 + 2024: one Fireball with an alternative');

  await gm.getByTestId('cp-search').fill('');
  await gm.getByRole('radio', { name: /^Weapons/ }).click();
  await gm.getByText('Thornspear').first().waitFor();
  await gm.getByText('Thornspear').first().click();
  await entry.getByText(/40 gp/).waitFor();
  check(/Homebrew/.test(await entry.innerText()), 'a custom weapon is tagged Homebrew');
  await shot(gm, '2-gm-weapons.png');
  note('weapons filter with a homebrew weapon');

  await gm.getByTestId('cp-sources-btn').click();
  const panel = gm.getByTestId('cp-sources');
  await panel.waitFor();
  const old = panel.getByRole('switch', { name: /SRD 5\.1.*on in this world/i });
  check(await old.getAttribute('aria-checked') === 'false', 'the 2014 rules start off');
  await shot(gm, '3-gm-books-and-sources.png');
  await old.click();
  await gm.waitForFunction(() => document.querySelector('[role=switch][aria-label*="5.1"]')?.getAttribute('aria-checked') === 'true');
  const src = await (await fetch(`${base}/api/worlds/${WID}/compendium/sources`, { headers: { Authorization: 'Bearer ' + gmLogin.token } })).json();
  check(src.sources.find((s) => s.id === 'dnd-2014')?.on === true, 'turning a book on reaches the server');
  await old.click();
  await gm.waitForFunction(() => document.querySelector('[role=switch][aria-label*="5.1"]')?.getAttribute('aria-checked') === 'false');
  note('book on and off');
  await gm.getByTestId('cp-sources-btn').click();

  await gm.getByTestId('cp-new-spell').click();
  const dlg = gm.getByRole('dialog');
  await dlg.getByLabel('Name').fill('Glimmerlash');
  await dlg.getByLabel('Level').selectOption('2');
  await dlg.getByLabel('Range').fill('30 feet');
  await dlg.getByLabel(/Description/).fill('A whip of light lashes one creature you can see. It makes a Dexterity saving throw, taking 3d6 Radiant damage on a failed save or half as much on a success.');
  await shot(gm, '4-gm-new-spell.png');
  await dlg.getByRole('button', { name: 'Save spell' }).click();
  await entry.getByText(/3d6 Radiant/).waitFor();
  check(/Homebrew/.test(await entry.innerText()) && /Game Master only/.test(await entry.innerText()), 'the new spell opens, Homebrew and Game Master only');
  await shot(gm, '5-gm-homebrew-spell.png');
  const spellUrl = new URL(gm.url()).searchParams.get('entry');
  note(`homebrew spell made: ${spellUrl}`);

  const jess = await signIn('jess', 'player pass 123', { width: 390, height: 844 }, true);
  await jess.goto(`${W}/compendium?q=glimmerlash`);
  await jess.getByText(/Nothing matches/).waitFor();
  note('player does not see the hidden spell');
  // Show to players sits in the entry's ⋯ menu.
  await entry.getByTestId('more-menu').click();
  await gm.getByRole('menuitem', { name: 'Show to players' }).click();
  await entry.getByTestId('more-menu').click();
  await gm.getByRole('menuitem', { name: 'Hide from players' }).waitFor();
  await gm.keyboard.press('Escape');
  await jess.reload();
  await jess.getByTestId('cp-row').first().click();
  await jess.getByTestId('cp-entry').getByText(/3d6 Radiant/).waitFor();
  check(!(await jess.getByText('Thornspear').count()), 'a player never sees custom items');
  await shot(jess, '6-player-phone-spell.png');
  await jess.getByRole('button', { name: /Back to the list/ }).click();
  await jess.getByTestId('cp-search').fill('');
  await jess.getByRole('radio', { name: /^Monsters/ }).click();
  await jess.getByTestId('cp-row').first().waitFor();
  await shot(jess, '7-player-phone-monsters.png');
  note('player reads it once shown');

  // The transcript: a click keeps the card, Go to opens the Compendium.
  await gm.goto(`${W}/gm/audio`);
  await gm.getByRole('button', { name: /open the transcript/i }).click({ timeout: 5000 }).catch(() => note('transcript button not found (already open?)'));
  const mark = gm.locator('mark.au-kw', { hasText: 'Fireball' }).first();
  await mark.waitFor({ timeout: 15000 });
  await mark.click();
  const goto = gm.getByTestId('au-goto');
  await goto.waitFor();
  await shot(gm, '8-gm-transcript-card.png');
  await goto.click();
  await gm.waitForURL(/compendium\?entry=dnd-2024/);
  await entry.getByText(/Fireball/).first().waitFor();
  note('transcript word -> card -> Compendium');
  await jess.close();
  await gm.close();
} catch (e) {
  problems.push(`stopped: ${e.message}`);
}
await browser.close();
srv.kill();
if (problems.length) { console.log('Compendium e2e problems:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('Compendium e2e passed');
