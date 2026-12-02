// End-to-end test of players gaining spells: the Game Master gives Jess a spell to learn instantly and one to start learning from
// her card on Codex → Characters; Jess, on a phone, opens New spells, takes Shield (known at once) and starts
// learning Sleep (a study with nothing banked); she pastes a spell list from another sheet, which goes to the
// Game Master; the Game Master approves part of it on the Requests tab and Jess sees the result. Also the
// "Can edit freely" switch and the studies-at-once line. Screenshots go to SPELLGAIN_SHOTS when set.
// Run from web/: npm run build && node e2e/spellgain.mjs   (SPELLGAIN_PORT, default 19817)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.SPELLGAIN_PORT || 19817);
const SHOTS = process.env.SPELLGAIN_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('spellgain'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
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
const jessId = jessLogin.account.id;
const knownNames = async () => (await api(gmLogin.token, 'GET', `/spells/characters/${jessId}`)).known.map((s) => s.name);

await api(gmLogin.token, 'PATCH', '/settings', { spellMana: true, spellRulesOn: true });
await api(jessLogin.token, 'PUT', '/spells/characters/me', { class: 'Wizard', level: 3, abilities: { int: 14 }, castingAbility: 'int' });
await api(gmLogin.token, 'POST', `/spells/characters/${jessId}/known`, { spellId: 'srd:fire-bolt' });

const browser = await chromium.launch();
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/409/.test(m.text())) problems.push(`${who} console on ${page.url()}: ${m.text()}`); });
}
async function signIn(user, pass, opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  watch(page, user);
  page.on('dialog', (d) => void d.accept('Not in this campaign'));
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/w\/saltreach/, { timeout: 15000 });
  return { ctx, page };
}
const closeQuick = async (page) => { const c = page.locator('.modal[role=dialog]').getByRole('button', { name: 'Close' }); if (await c.waitFor({ timeout: 1200 }).then(() => true, () => false)) await c.click(); };

try {
  // 1. World settings: the new section is there, studies at once default to proficiency + INT.
  const { page: gm } = await signIn('gm', 'game master 123', { viewport: { width: 1366, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await closeQuick(gm);
  await gm.goto(`${W}/gm/settings`);
  await gm.getByRole('tab', { name: 'Spells & mana' }).click();
  const sec = gm.getByRole('region', { name: 'Players gain spells' }).or(gm.locator('section[aria-label="Players gain spells"]'));
  await sec.first().scrollIntoViewIfNeeded();
  check(/Proficiency bonus \+ Intelligence modifier/.test(await sec.first().innerText()), 'studies at once default to proficiency + INT');
  await shot(gm, '1-gm-settings');
  note('settings: Players gain spells section');

  // 2. The GM gives Jess a spell to learn instantly (up to level 1) and one to start learning.
  await gm.goto(`${W}/gm/codex`);
  await gm.getByRole('tab', { name: 'Characters' }).click();
  const jessName = (await api(gmLogin.token, 'GET', '/spells/characters')).characters.find((c) => c.accountId === jessId).name;
  const jessCard = gm.getByLabel(`Character ${jessName}`, { exact: true });
  await jessCard.scrollIntoViewIfNeeded();
  // One menu: Jess (ticked from her card) and Tomas; three gifts: a choice to learn instantly up to level 1, a choice to
  // start learning, and Mending picked by the GM for both.
  await jessCard.getByRole('button', { name: /^Gift spells to / }).click();
  const dlg = gm.getByRole('dialog', { name: 'Gift spells' });
  const tomas = (await api(gmLogin.token, 'GET', '/spells/characters')).characters.find((c) => /tom/i.test(c.name));
  await dlg.getByLabel(`Gift ${tomas.name}`).check();
  const g1 = dlg.getByLabel('Gift 1', { exact: true });
  await g1.getByRole('radio', { name: 'They choose' }).click();
  await g1.getByLabel('Up to').selectOption('1');
  await dlg.getByRole('button', { name: 'Add another gift' }).click();
  const g2 = dlg.getByLabel('Gift 2', { exact: true });
  await g2.getByRole('radio', { name: 'Start learning' }).click();
  await g2.getByRole('radio', { name: 'They choose' }).click();
  await dlg.getByRole('button', { name: 'Add another gift' }).click();
  const g3 = dlg.getByLabel('Gift 3', { exact: true });
  await g3.getByRole('radio', { name: 'Learn instantly' }).click();
  // Search, then tap: capitals and spaces don't matter.
  await g3.getByLabel('Gift 3: spell').fill('MEND ing');
  await g3.getByRole('option', { name: /^Mending/ }).click();
  check(/Mending/.test(await g3.innerText()), 'the gift spell is picked from the list');
  // Who gets what: the second gift only for Jess.
  await g2.getByLabel(`Gift 2 for ${tomas.name}`).uncheck();
  await dlg.getByLabel('Why (they see this)').fill('For saving the lighthouse keeper');
  await shot(gm, '3-gm-gift-spells');
  await dlg.getByRole('button', { name: 'Give 3 gifts to 2 players' }).click();
  await dlg.getByRole('status').waitFor({ timeout: 5000 });
  check(/Mending/.test(await dlg.getByRole('status').innerText()), 'the summary names the gifted spell');
  await dlg.getByRole('button', { name: 'Done' }).click();
  check((await knownNames()).includes('Mending'), 'Mending is known at once');
  check((await api(gmLogin.token, 'GET', `/spells/characters/${tomas.accountId}`)).known.some((s) => s.name === 'Mending'), 'Tomas got Mending too');
  check((await api(gmLogin.token, 'GET', `/spells/gain?accountId=${tomas.accountId}&options=0`)).grants.length === 1, 'Tomas has 1 choice (the second gift was only for Jess)');
  const g = await api(jessLogin.token, 'GET', '/spells/gain?options=0');
  check(g.grants.length === 2, `Jess has 2 free spells (${g.grants.length})`);
  note('GM gave a spell to learn instantly and one to start learning');

  // 3. Jess on a phone: New spells, take Shield, learn Sleep.
  const { page: pl } = await signIn('jess', 'player pass 123', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  await closeQuick(pl);
  await pl.goto(`${W}/codex`);
  await pl.getByRole('tab', { name: /New spells \(2 free\)/ }).click();
  const castCard = pl.locator('section[aria-label="Spell to learn instantly"]');
  await castCard.waitFor({ timeout: 8000 });
  check(/lighthouse keeper/.test(await castCard.innerText()), 'the reason shows on the free spell');
  await shot(pl, '4-player-free-spells');
  await castCard.getByRole('button', { name: 'Choose a spell' }).click();
  await castCard.getByLabel(/Find a spell/).fill('shield');
  await shot(pl, '5-player-choose-shield');
  await castCard.getByRole('button', { name: 'Learn Shield', exact: true }).click();
  await castCard.waitFor({ state: 'detached', timeout: 8000 });
  check((await knownNames()).includes('Shield'), 'Shield is known at once');
  const learnCard = pl.locator('section[aria-label="Spell to start learning"]');
  await learnCard.getByRole('button', { name: 'Choose a spell' }).click();
  await learnCard.getByLabel(/Find a spell/).fill('sleep');
  await learnCard.getByRole('button', { name: 'Start Sleep', exact: true }).click();
  await learnCard.waitFor({ state: 'detached', timeout: 8000 });
  const st = (await api(jessLogin.token, 'GET', '/spells/study')).studies.find((x) => x.spellId === 'srd:sleep');
  check(st && st.status === 'studying' && st.banked === 0 && st.materials === 0, `Sleep's study started free (${JSON.stringify(st && { s: st.status, b: st.banked, m: st.materials })})`);
  const room = pl.getByLabel('Studies at once');
  await room.waitFor({ timeout: 5000 });
  check(/Studying 1 of 4/.test(await room.innerText()), `studies at once: ${await room.innerText()}`);
  note('player took Shield and started learning Sleep; studies 1 of 4 (prof 2 + INT 2)');

  // 4. Jess pastes her list from another sheet: usable now, the GM reviews it.
  const imp = pl.locator('section[aria-label="Import spells"]');
  await imp.scrollIntoViewIfNeeded();
  // Browse all spells: search, filter by level, tick.
  const br = imp.getByLabel('Browse all spells');
  await br.getByLabel('Search spells').fill('fall');
  await br.getByLabel('Level').selectOption('1');
  await br.getByLabel('Import Feather Fall').check();
  check(await br.getByRole('button', { name: 'Add 1 spell' }).count() === 1, 'browse: ticking a spell offers to add it');
  await shot(pl, '6b-player-browse-spells');
  await br.getByRole('button', { name: 'Clear' }).click();
  await imp.getByRole('radio', { name: 'Type or paste' }).click();
  // Typing ahead from the world's spells adds a name to the list.
  await imp.getByLabel('Add a spell by name').fill('featherfall');
  await imp.getByRole('option', { name: /^Feather Fall/ }).click();
  check(/Feather Fall/.test(await imp.getByLabel('Spell names').inputValue()), 'searching and tapping a spell adds it to the list');
  await imp.getByLabel('Spell names').fill('Cantrips: Fire Bolt, Light, Mage Hand\n1st level: Shield, Magic Misile, Feather Fall\nBigby Smash');
  await imp.getByRole('button', { name: 'Find spells' }).click();
  await imp.getByLabel('Spells found').waitFor({ timeout: 5000 });
  const found = await imp.getByLabel('Spells found').innerText();
  check(/Magic Missile/.test(found) && /read as “Magic Misile”/.test(found) && /Bigby Smash/.test(found) && /already known/.test(found), `the import preview (${found.replace(/\n/g, ' | ')})`);
  await imp.getByRole('button', { name: 'Select none' }).click();
  check(await imp.getByRole('button', { name: /Add 0 spells/ }).count() === 1, 'Select none unticks every spell');
  await imp.getByRole('button', { name: 'Select all' }).click();
  await shot(pl, '6-player-import-preview');
  await imp.getByRole('button', { name: 'Add 4 spells' }).click();
  await pl.locator('section[aria-label="My spell requests"]').waitFor({ timeout: 5000 });
  await shot(pl, '7-player-request-waiting');
  const now = await knownNames();
  check(['Light', 'Mage Hand', 'Magic Missile', 'Feather Fall'].every((n) => now.includes(n)), `imported spells work at once: ${now.join(', ')}`);
  note('player added 4 spells; usable now while the GM reviews');

  // 5. The GM keeps all but Feather Fall, which goes away.
  await gm.goto(`${W}/gm/codex`);
  await gm.getByRole('tab', { name: /Requests \(1\)/ }).click();
  const req = gm.getByLabel(/Spell request from/).first();
  await req.waitFor({ timeout: 5000 });
  check(/Bigby Smash/.test(await req.innerText()), 'the GM sees the unmatched name');
  await req.getByLabel('Approve Feather Fall').uncheck();
  await shot(gm, '8-gm-approve-some');
  await req.getByRole('button', { name: 'Keep 3' }).click();
  await gm.waitForTimeout(500);
  const k = await knownNames();
  check(['Light', 'Mage Hand', 'Magic Missile'].every((n) => k.includes(n)) && !k.includes('Feather Fall'), `known after keeping 3: ${k.join(', ')}`);
  note('GM kept 3 of 4; Feather Fall taken back');

  // 6. Free edit for Jess: her next edit goes straight in.
  await gm.getByRole('tab', { name: 'Characters' }).click();
  await jessCard.getByRole('switch', { name: /can edit their spells freely/ }).click();
  await jessCard.scrollIntoViewIfNeeded();
  await gm.waitForTimeout(400);
  await shot(gm, '9-gm-character-card');
  await pl.reload();
  await pl.getByRole('tab', { name: /New spells/ }).click();
  const rm = pl.locator('section[aria-label="Remove a spell"]');
  await rm.getByLabel('Spell to remove').selectOption({ label: 'Light (Cantrip)' });
  await rm.getByRole('button', { name: 'Remove', exact: true }).click();
  await pl.waitForTimeout(500);
  check(!(await knownNames()).includes('Light'), 'free edit: Light removed at once');
  note('free edit works');
} catch (e) {
  problems.push(`crashed: ${e.stack || e}`);
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log('PROBLEMS:\n' + problems.map((p) => ' - ' + p).join('\n')); process.exit(1); }
console.log('spellgain e2e: all good');
