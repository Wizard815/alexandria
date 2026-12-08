// End-to-end test of the Codex: the GM turns on mana and spell crafting in
// World settings, makes Fire Bolt + Burning Hands -> Scorching Ray with an
// INT 13 minimum in the recipe editor; a player on a phone sees it locked
// (and why), raises INT to 13 on their spell sheet, sees it ready, asks to
// learn it; the GM approves; the player has the spell, sees the mana pool and
// casts it. Also: the GM's notes on the recipe never reach the player's page.
// Run from web/: npm run build && node e2e/spells.mjs   (SPELLS_PORT, default 19811)
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.SPELLS_PORT || 19811);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('spells'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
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

// Jess starts as a level 3 wizard with INT 12 who knows Fire Bolt and Burning Hands.
await api(gmLogin.token, 'POST', `/spells/characters/${jessId}/known`, { spellId: 'srd:fire-bolt' });
await api(gmLogin.token, 'POST', `/spells/characters/${jessId}/known`, { spellId: 'srd:burning-hands' });
await api(jessLogin.token, 'PUT', '/spells/characters/me', { class: 'Wizard', level: 3, abilities: { int: 12 }, castingAbility: 'int' });

const browser = await chromium.launch();
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/409/.test(m.text())) problems.push(`${who} console on ${page.url()}: ${m.text()}`); });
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
const closeQuick = async (page) => { const c = page.locator('.modal[role=dialog]').getByRole('button', { name: 'Close' }); if (await c.waitFor({ timeout: 1200 }).then(() => true, () => false)) await c.click(); };

try {
  // 1. The GM turns on mana and spell crafting in World settings.
  const { page: gm } = await signIn('gm', 'game master 123', { viewport: { width: 1366, height: 900 } });
  await gm.goto(`${W}/gm/settings`);
  await gm.getByRole('tab', { name: 'Spells & mana' }).click();
  await gm.getByRole('switch', { name: 'Use mana' }).click();
  await gm.getByRole('switch', { name: 'Learn spells by combining known ones' }).click();
  await gm.getByRole('switch', { name: 'Learn spells by combining known ones' }).and(gm.locator('[aria-checked=true]')).waitFor({ timeout: 5000 });
  const s = await api(gmLogin.token, 'GET', '/settings');
  check(s.spellMana === true && s.spellCrafting === true, `mana and crafting are on (${s.spellMana}, ${s.spellCrafting})`);
  note('settings: mana and crafting on');

  // 2. The GM makes the recipe in the editor.
  await gm.goto(`${W}/gm/codex`);
  await gm.getByRole('tab', { name: 'Recipes' }).click();
  await gm.getByRole('button', { name: 'New recipe' }).click();
  const ed = gm.getByRole('dialog', { name: 'New recipe' });
  await ed.getByLabel('Spell learned', { exact: true }).fill('Scorching Ray');
  await ed.getByLabel('Prerequisite 1', { exact: true }).fill('Fire Bolt');
  await ed.getByLabel('Prerequisite 2', { exact: true }).fill('Burning Hands');
  await ed.getByLabel('Minimum INT', { exact: true }).fill('13');
  await ed.getByLabel('GM notes (never shown to players)').fill('ZQX-E2E-RECIPENOTE the volcano teaches it');
  await ed.getByRole('button', { name: 'Save recipe' }).click();
  await ed.waitFor({ state: 'detached', timeout: 5000 });
  const card = gm.getByTestId('recipe-Scorching Ray');
  await card.waitFor({ timeout: 5000 });
  check(/Fire Bolt/.test(await card.innerText()) && /Burning Hands/.test(await card.innerText()) && /INT 13\+/.test(await card.innerText()), 'the recipe card shows its prerequisites and INT 13');
  check(await gm.getByRole('heading', { name: 'Tier 1' }).isVisible(), 'the recipe sits in tier 1');
  note('recipe: Fire Bolt + Burning Hands -> Scorching Ray, INT 13');

  // 3. The player on a phone: locked, and why.
  const { page: pl } = await signIn('jess', 'player pass 123', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await closeQuick(pl);
  await pl.goto(`${W}/codex`);
  await pl.getByRole('tab', { name: /^Learn/ }).click();
  const rc = pl.getByTestId('recipe-Scorching Ray');
  await rc.waitFor({ timeout: 8000 });
  check(/Locked/.test(await rc.innerText()), 'the recipe is locked for the player');
  check(await pl.getByRole('list', { name: 'Still needed for Scorching Ray' }).getByText('Intelligence 13 (12)').isVisible(), 'it says INT 13 is missing (12 now)');
  check(!(await pl.content()).includes('ZQX-E2E-RECIPENOTE'), 'the GM note on the recipe is not on the player page');
  const wide = await pl.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(wide <= 1, `no sideways scrolling on the phone (${wide}px)`);
  note('player (phone): locked, needs Intelligence 13');

  // 4. The player raises INT to 13 on the spell sheet: learnable now; asks the GM.
  await pl.getByRole('button', { name: 'My spell sheet' }).click();
  const sheet = pl.getByRole('dialog', { name: 'My spell sheet' });
  await sheet.getByLabel('INT', { exact: true }).fill('13');
  await sheet.getByRole('button', { name: 'Save sheet' }).click();
  await sheet.waitFor({ state: 'detached', timeout: 5000 });
  await pl.getByText('Ready to learn', { exact: true }).first().waitFor({ timeout: 8000 });
  check(/Ready to learn/.test(await rc.innerText()), 'the recipe is ready once INT is 13');
  check(await rc.evaluate((e) => e.classList.contains('ready')), 'the ready recipe is highlighted');
  await rc.getByRole('button', { name: 'Ask to learn Scorching Ray' }).click();
  await rc.getByText('Waiting for the GM.').waitFor({ timeout: 8000 });
  note('player: ready, asked to learn');

  // 5. The GM approves.
  await gm.getByRole('tab', { name: /^Requests/ }).click();
  const req = gm.getByRole('button', { name: 'Approve' }).first();
  await req.waitFor({ timeout: 8000 });
  await req.click();
  await gm.getByText(/approved/).first().waitFor({ timeout: 8000 });
  note('GM: approved');

  // 6. The player knows it (live), sees the mana pool and casts it.
  await pl.getByRole('tab', { name: /^My spells/ }).click();
  await pl.getByRole('button', { name: 'Cast Scorching Ray' }).waitFor({ timeout: 8000 });
  const mana = pl.getByTestId('mana').first();
  const before = await mana.innerText();
  check(/13 \/ 13/.test(before), `a full pool of 13 (level 3 × 4 + INT mod 1): ${before.replace(/\s+/g, ' ')}`);
  await pl.getByRole('button', { name: 'Cast Scorching Ray' }).click();
  await pl.getByTestId('mana').first().getByText('10 / 13').waitFor({ timeout: 8000 });
  note('player: cast Scorching Ray, mana 13 -> 10');
  const me = await api(jessLogin.token, 'GET', '/spells/characters/me');
  check(me.known.some((x) => x.name === 'Scorching Ray' && x.how === 'crafted') && me.mana.now === 10, 'the server agrees: known, crafted, 10 mana');
  const pc = await pl.content();
  check(!pc.includes('ZQX-E2E-RECIPENOTE'), 'still no GM note on the player page');

  // 7. The spell tree (spell rules on, the Weaving bench by default): the character's own map, the bench, studying from the panel.
  await api(gmLogin.token, 'PATCH', '/settings', { spellRulesOn: true, spellCraftApproval: 'auto' });
  await api(gmLogin.token, 'PUT', `/spells/characters/${jessId}/caster`, { casterLevels: { full: 3 } });
  await api(gmLogin.token, 'POST', '/spells/recipes', { result: 'Shatter', prereqs: ['Burning Hands', 'Magic Missile'] });
  await api(gmLogin.token, 'POST', `/spells/characters/${jessId}/known`, { spellId: 'srd:magic-missile' });
  await pl.getByRole('tab', { name: 'Spell tree' }).click();
  // Your tree: Jess at the centre, the spells she started with around her, the ones recipes teach sprouting from their parents.
  await pl.locator('.gm svg').waitFor({ timeout: 8000 });
  check(await pl.getByRole('button', { name: 'Scorching Ray, Level 2, Known' }).count() === 1, 'Scorching Ray shows as known on your tree');
  check(await pl.getByRole('button', { name: 'Shatter, Level 2, Can learn' }).count() === 1, 'Shatter sprouts on your tree (a GM recipe teaches it)');
  check(await pl.getByRole('button', { name: /^Fire Bolt, Cantrip, (Known|Gift)$/ }).count() === 1, 'Fire Bolt is a root of the tree');
  if (process.env.SHOT_DIR) { await pl.setViewportSize({ width: 1280, height: 860 }); await pl.screenshot({ path: `${process.env.SHOT_DIR}/your-tree-desktop.png` }); await pl.setViewportSize({ width: 390, height: 844 }); await pl.locator('.gm').scrollIntoViewIfNeeded(); await pl.screenshot({ path: `${process.env.SHOT_DIR}/your-tree-phone.png` }); await pl.setViewportSize({ width: 1280, height: 860 }); }
  // By school: the old map, only what Jess knows, studies or found.
  await pl.getByRole('button', { name: 'By school' }).click();
  await pl.getByRole('group', { name: 'Evocation' }).waitFor({ timeout: 8000 });
  const nodes = await pl.locator('.stg-node').count();
  check(nodes > 0 && nodes < 40, `the map shows only what Jess knows, studies or found (${nodes})`);
  // The Weaving bench: two known spells, one weave.
  check(await pl.getByTestId('tree-arcana').waitFor({ timeout: 8000 }).then(() => true, () => false), 'the tree views ask for the day\'s Arcana roll too');
  if (process.env.SHOT_DIR) { await pl.getByTestId('tree-arcana').scrollIntoViewIfNeeded(); await pl.screenshot({ path: `${process.env.SHOT_DIR}/tree-arcana.png` }); }
  await pl.getByRole('button', { name: 'Weaving bench' }).click();
  // The bench opens on the day's Arcana roll, like the hit dice prompt: tap the face rolled at the table.
  const gate = pl.getByRole('region', { name: "Today's Arcana roll" });
  await gate.getByTestId('day-arcana-table').click();
  if (process.env.SHOT_DIR) { await pl.screenshot({ path: `${process.env.SHOT_DIR}/arcana-roll.png` }); }
  await gate.getByTestId('day-arcana-face-17').click();
  const bench = pl.getByRole('region', { name: 'Weaving bench' });
  await bench.getByText(/Weaves left today 2 of 2 \(INT mod \+ 1\)/).waitFor({ timeout: 8000 });
  await pl.getByRole('button', { name: 'Magic Missile', exact: true }).click();
  await pl.getByRole('button', { name: 'Scorching Ray', exact: true }).click();
  await bench.getByRole('button', { name: 'Weave' }).click();
  await bench.getByText(/Weaves left today 1 of 2/).waitFor({ timeout: 8000 });
  const said = (await bench.getByRole('status').textContent()) ?? '';
  check(/found its recipe|stirs/.test(said), `the bench says what the weave made: ${said}`);
  note(`player: wove Magic Missile + Scorching Ray: ${said.trim()}`);
  // Branch sideways: the same pair again, the other way, is a try of its own.
  await bench.getByRole('button', { name: 'Branch sideways' }).click();
  await bench.getByText(/Ready to branch sideways: a new level 2 spell/).waitFor({ timeout: 8000 });
  await bench.getByRole('button', { name: 'Weave' }).click();
  // One Arcana roll a day: the second weave asks for none.
  check(await pl.getByTestId('day-arcana').count() === 0, 'no new roll for the rest of the day');
  await bench.getByTestId('arcana-today').getByText(/d20 17 \+ \d+ = \d+/).waitFor({ timeout: 8000 });
  await bench.getByText(/Weaves left today 0 of 2/).waitFor({ timeout: 8000 });
  const side = (await bench.getByRole('status').textContent()) ?? '';
  check(/found its recipe|stirs|Nothing/.test(side), `the sideways weave says what it made: ${side}`);
  note(`player: wove them sideways: ${side.trim()}`);
  // A level-up recipe: Jess is a level 3 caster, so 2 to take; the one picked opens to study.
  const picks = pl.getByRole('region', { name: 'Level-up recipes' });
  await picks.getByText(/Level-up recipe: 2 left to take/).waitFor({ timeout: 8000 });
  // The day's Arcana roll (from the weave) already drew the list: a few of the spells they could take, not all.
  await picks.getByText(/came to mind\. Pick one\./).waitFor({ timeout: 8000 });
  const shownN = await picks.locator('.wb-chip').count();
  if (process.env.SHOT_DIR) { await picks.scrollIntoViewIfNeeded(); await pl.screenshot({ path: `${process.env.SHOT_DIR}/levelup-pick.png` }); }
  check(shownN > 0 && shownN <= 8, `the roll shows a few spells, not all (${shownN})`);
  // The draw is random: a spell with a costly component wants its catalyst, so take the first one that needs none.
  let pickedName = '';
  for (let i = 0; i < shownN && !pickedName; i++) {
    const chip = picks.locator('.wb-chip').nth(i);
    const name = ((await chip.textContent()) ?? '').replace(/\s*L\d+\s*$/, '').trim();
    await chip.click();
    await picks.getByText(new RegExp(`Take the recipe of ${name}`)).waitFor({ timeout: 8000 });
    await picks.getByRole('button', { name: 'Take it' }).click();
    const done = await pl.getByRole('complementary', { name: `${name} details` }).waitFor({ timeout: 4000 }).then(() => true, () => false);
    if (done) pickedName = name; else await picks.getByRole('button', { name: 'Back' }).click();
  }
  await pl.getByRole('complementary', { name: `${pickedName} details` }).getByRole('button', { name: 'Start learning' }).waitFor({ timeout: 8000 });
  await picks.getByText(/Level-up recipe: 1 left to take/).waitFor({ timeout: 8000 });
  check(await picks.getByText(/Your next weave draws a new list/).count() === 1, 'the rest of the list stays until the next weave');
  note(`player: today's Arcana roll drew ${shownN} spells, took ${pickedName}`);
  // The spell panel can sit over the list on narrower layouts: close it first.
  await pl.getByRole('button', { name: 'Close' }).click();
  await pl.getByText('Your attempts').click();
  check(await pl.locator('.wb-tries > div').count() >= 2, 'the attempts list shows each combo tried');
  if (process.env.SHOT_DIR) { await pl.locator('.wb-tries').scrollIntoViewIfNeeded(); await pl.screenshot({ path: `${process.env.SHOT_DIR}/attempts.png` }); }
  const wv = await api(jessLogin.token, 'GET', '/spells/weave');
  check(wv.found.concat(wv.tried).some((x) => x.way === 'side'), 'the server kept the sideways try');
  if (process.env.SHOT_DIR) { await pl.setViewportSize({ width: 1280, height: 860 }); await pl.screenshot({ path: `${process.env.SHOT_DIR}/weaving-bench-desktop.png` }); await pl.setViewportSize({ width: 390, height: 844 }); await pl.screenshot({ path: `${process.env.SHOT_DIR}/weaving-bench-phone.png`, fullPage: true }); await pl.setViewportSize({ width: 1280, height: 860 }); }
  await pl.getByRole('button', { name: 'Your tree', exact: true }).click();
  await pl.waitForTimeout(500);
  check(await pl.getByTestId('tree-arcana').count() === 0, 'once rolled, no view asks again today');
  await pl.locator('.gm svg').waitFor({ timeout: 8000 });
  if (wv.found[0]) await pl.getByRole('button', { name: new RegExp(`^${wv.found[0].name}, `) }).waitFor({ timeout: 8000 });
  for (const f of wv.found) check(await pl.getByRole('button', { name: new RegExp(`^${f.name}, `) }).waitFor({ timeout: 8000 }).then(() => true, () => false), `${f.name} sprouts on your tree after the weave`);
  await pl.getByLabel('Search spells').fill('Shatter');
  await pl.getByLabel('Search spells').press('Enter');
  const panel = pl.getByRole('complementary', { name: 'Shatter details' });
  await panel.getByRole('button', { name: 'Start learning' }).click();
  await panel.getByLabel('Downtime days').fill('3');
  await panel.getByRole('button', { name: 'Log study days' }).click();
  await panel.getByTestId('final-check-table').click();
  await panel.getByTestId('final-check-face-18').click();
  await panel.getByText(/Shatter is learned!/).waitFor({ timeout: 8000 });
  note('player: studied Shatter on the spell tree and learned it');
  await gm.getByRole('tab', { name: 'Spell tree' }).click();
  await gm.locator('.stack > label select').first().selectOption(jessId);
  await gm.getByRole('button', { name: 'Shatter, Level 2, Known' }).waitFor({ timeout: 8000 });
  if (process.env.SHOT_DIR) { await gm.locator('.gm').scrollIntoViewIfNeeded(); await gm.screenshot({ path: `${process.env.SHOT_DIR}/your-tree-gm.png` }); await pl.setViewportSize({ width: 390, height: 844 }); await pl.getByRole('button', { name: 'Weaving bench' }).click(); await pl.getByRole('region', { name: 'Weaving bench' }).scrollIntoViewIfNeeded(); await pl.screenshot({ path: `${process.env.SHOT_DIR}/bench-sideways-phone.png` }); }
  note('GM: sees the same tree for Jess');

  // Versions: an add-on Fireball is an alternative of the 2024 one; the GM allows it.
  await api(gmLogin.token, 'POST', '/spells/import', { type: 'json', json: [{ name: 'Fireball', level: 3, school: 'Evocation', text: 'An add-on take.' }], source: 'Some Add-on' });
  await gm.goto(`${W}/gm/codex`);
  await gm.getByLabel('Find a spell').fill('Fireball');
  await gm.getByRole('listitem').filter({ hasText: 'Fireball' }).first().click();
  const fb = gm.getByRole('article', { name: 'Fireball' });
  await fb.getByRole('button', { name: 'Alternatives (1)' }).click();
  const alts = fb.getByRole('list', { name: 'Other versions of Fireball' });
  check(/Some Add-on/.test(await alts.innerText()) && /Not in use \(the GM may allow it\)/.test(await alts.innerText()), 'the add-on Fireball is an alternative, not in use');
  if (process.env.SHOT_DIR) await gm.screenshot({ path: `${process.env.SHOT_DIR}/alternatives-gm.png` });
  await alts.getByRole('button', { name: 'Allow too' }).click();
  await alts.getByText('Allowed by the GM').waitFor({ timeout: 8000 });
  note('GM: an alternative Fireball, allowed');
} catch (e) {
  problems.push('crashed: ' + (e.stack || e));
} finally {
  await browser.close();
  srv.kill();
}

if (problems.length) { console.log(`\n${problems.length} problem(s):`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('spells ok');
