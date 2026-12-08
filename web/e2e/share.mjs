// End-to-end test of sharing into session chat: Share puts the thing in the
// open chat box (or opens the chat), Table or Party by tab. A player on a phone
// shares a Compendium entry to the table and a combatant to the party, the GM
// sees the table card (not the party one) and
// "Go to" opens the Compendium entry; the GM shares a transcript line. A
// hidden foe has no Share button.
// Screenshots go to SHARE_SHOTS (default: none).
// Run from web/: npm run build && node e2e/share.mjs   (SHARE_PORT, default 19843)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.SHARE_PORT || 19843);
const SHOTS = process.env.SHARE_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('share'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json());
const gmLogin = await login('gm', 'game master 123');
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + gmLogin.token } })).json())[0].id;
const api = async (method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${WID}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + gmLogin.token }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok && r.status !== 409) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
await api('POST', '/sessionchat/sessions/start', { title: 'Share night' });
const ogre = await api('POST', '/live/combatants', { name: 'Ogre', initiative: 14, hp: 59, maxHp: 59 });
const spy = await api('POST', '/live/combatants', { name: 'Masked spy', initiative: 9, hp: 12, maxHp: 12 });
await api('PATCH', `/live/combatants/${spy.id}`, { hidden: true });
await api('PATCH', `/live/combatants/${ogre.id}`, { damage: 35 });
await api('PUT', '/live/combat', { active: true, round: 1, turn: 0 });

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
// Share puts the thing in the open chat box (the drawer opens when none is); pick Table or Party there and send.
const sendShare = async (page, channel, note) => {
  const chip = page.getByTestId('sc-attach');
  await chip.waitFor();
  if (channel) await page.getByRole('tab', { name: new RegExp(`^${channel}`) }).click();
  if (note) await page.locator('#sc-text').fill(note);
  return chip;
};
const pressShare = (page) => page.locator('.sc-compose').getByRole('button', { name: 'Share' }).click();
try {
  const jess = await signIn('jess', 'player pass 123', { width: 390, height: 844 }, true);
  await jess.goto(`${W}/compendium?q=fireball`);
  await jess.getByTestId('cp-row').first().click();
  await jess.getByTestId('cp-entry').getByTestId('share-btn').click();
  const chip = await sendShare(jess, 'Table', 'Can I drop this on the camp?');
  check(/Fireball/.test(await chip.innerText()) && /Table/.test(await chip.innerText()), 'the chip names Fireball and the Table chat');
  await shot(jess, '1-player-share-chip.png');
  await pressShare(jess);
  await jess.getByTestId('sc-share').filter({ hasText: 'Fireball' }).waitFor();
  note('player shared Fireball');

  await jess.goto(`${W}/live`);
  const order = jess.locator('.cb-order');
  await order.waitFor();
  check(!(await order.getByText('Masked spy').count()), 'a hidden foe is not in the player turn order');
  // A name in the turn order goes into the chat box; with no box on screen the chat opens with it.
  await order.locator('li', { hasText: 'Ogre' }).locator('.cb-ref').click();
  await jess.waitForFunction(() => /@Ogre/.test(document.querySelector('#sc-text')?.value ?? ''));
  await jess.locator('#sc-text').fill('');
  await order.locator('li', { hasText: 'Ogre' }).getByTestId('share-btn').click();
  await sendShare(jess, 'Party', 'Focus the big one');
  await pressShare(jess);
  await jess.getByTestId('sc-share').filter({ hasText: 'Ogre' }).waitFor();
  note('player shared the Ogre to party chat');

  await jess.goto(`${W}/chat`);
  await jess.getByRole('tab', { name: /^Party/ }).click();
  const ogreBox = jess.getByTestId('sc-share').filter({ hasText: 'Ogre' });
  await ogreBox.waitFor();
  const ogreCard = await ogreBox.innerText();
  check(/Ogre/.test(ogreCard) && !/59|24/.test(ogreCard), `the Ogre card shows no HP numbers: ${ogreCard}`);
  await shot(jess, '2-player-phone-chat.png');

  const gm = await signIn('gm', 'game master 123', { width: 1360, height: 860 });
  await gm.goto(`${W}/gm/chat`);
  const fire = gm.getByTestId('sc-share').filter({ hasText: 'Fireball' }).first();
  await fire.waitFor();
  check(/Can I drop this on the camp/.test(await gm.locator('.sc-msg', { has: fire }).innerText()), 'the note shows over the card');
  await shot(gm, '3-gm-chat-cards.png');
  await fire.getByTestId('sc-share-go').click();
  await gm.waitForURL(/gm\/compendium\?entry=/);
  await gm.getByTestId('cp-entry').getByText(/Fireball/).first().waitFor();
  note('GM: Go to opens the Compendium');

  await gm.goto(`${W}/gm/combat`);
  const spyRow = gm.locator('.cb-row', { hasText: 'Masked spy' });
  await spyRow.waitFor();
  check(!(await spyRow.getByTestId('share-btn').count()), 'a hidden foe has no Share button');

  await gm.goto(`${W}/gm/audio`);
  await gm.getByRole('button', { name: /open the transcript/i }).click({ timeout: 5000 }).catch(() => note('transcript button not found (already open?)'));
  const bubble = gm.locator('.au-bubble:not(.gm)').first();
  await bubble.waitFor({ timeout: 15000 });
  await bubble.getByTestId('share-btn').click();
  await sendShare(gm);
  await shot(gm, '4-gm-transcript-chip.png');
  await pressShare(gm);
  await gm.goto(`${W}/gm/chat`);
  await gm.getByTestId('sc-share').filter({ hasText: 'Said at the table' }).waitFor();
  await shot(gm, '5-gm-transcript-share.png');
  check(!(await gm.getByTestId('sc-share').filter({ hasText: 'Ogre' }).count()), 'the GM does not see the party-chat share');
  note('GM shared a transcript line');
  await jess.close();
  await gm.close();
} catch (e) {
  problems.push(`stopped: ${e.message}`);
}
await browser.close();
srv.kill();
if (problems.length) { console.log('Share e2e problems:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('Share e2e passed');
