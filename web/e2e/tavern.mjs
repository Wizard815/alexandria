// End-to-end test of Tavern games: the demo turns the house rule on and seats Jessamine and Anselm at a Dragon's Hoard
// table with three gamblers. The GM opens the House screen (every hidden detail), Jess plays her turns on her phone
// (push, bank), studies a gambler for a tell, asks to cheat; the GM approves it; the table shows on the players'
// screen and on the GM's Table; the player never sees a gambler's purse, temperament or loaded dice.
// Screenshots go to SHOTS. Run from web/: npm run build && node e2e/tavern.mjs   (TAVERN_PORT, default 19844)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.TAVERN_PORT || 19844);
const SHOTS = process.env.SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('tavern'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json());
const gmTok = (await login('gm', 'game master 123')).token;
const jessLogin = await login('jess', 'player pass 123');
const jessTok = jessLogin.token;
const jessId = jessLogin.account?.id;
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + gmTok } })).json())[0].id;
const api = async (token, method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${WID}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};

const browser = await chromium.launch();
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/40[09]/.test(m.text())) problems.push(`${who} console on ${page.url()}: ${m.text()}`); });
}
/** The player's overview: back to All games, then the game's card. */
async function openGame(page, name) {
  const back = page.getByTestId('tavern-all-games');
  await page.getByTestId('tavern-overview').or(back).first().waitFor({ timeout: 10000 });
  if (await back.isVisible().catch(() => false)) await back.click();
  await page.getByTestId('tavern-overview').waitFor({ timeout: 10000 });
  await page.getByTestId('tavern-game-card').filter({ has: page.locator('b', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).first().click();
  await page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 8000 });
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
  const tables = (await api(gmTok, 'GET', '/tavern/tables')).tables;
  const dog = tables.find((t) => t.name === 'The Salty Dog');
  check(!!dog && dog.status === 'playing', 'the demo starts The Salty Dog');
  note(`tables: ${tables.map((t) => `${t.name} (${t.status})`).join(', ')}`);

  // The GM: the House screen with every secret.
  const gm = await signIn('gm', 'game master 123', { viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
  await gm.page.goto(`${W}/gm/tavern`);
  await gm.page.getByRole('heading', { name: 'The Salty Dog' }).waitFor({ timeout: 10000 });
  const gmText = await gm.page.locator('main, body').first().innerText();
  check(/Brann Duskwind/.test(gmText), 'the GM sees the roster gambler');
  check(/Cheat|Cautious|Steady|Reckless|Sore loser/.test(gmText), 'the GM sees temperaments');
  await shot(gm.page, 'tavern-house');

  // Jess on her phone: her turn, big buttons.
  const jess = await signIn('jess', 'player pass 123', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await jess.page.goto(`${W}/tavern`);
  await jess.page.getByTestId('tavern-overview').waitFor({ timeout: 10000 });
  await shot(jess.page, 'tavern-overview-start');
  await openGame(jess.page, 'The Salty Dog');
  const pText = await jess.page.locator('body').innerText();
  check(!/Cheat\b|Cautious|Reckless|Sore loser|purse 80 gp|loaded/.test(pText.replace(/Call cheat|Try a trick/g, '')), `the player sees no gambler secrets: ${pText.slice(0, 200)}`);
  // Play until it is not her turn any more (a push or two, then bank).
  for (let i = 0; i < 6; i++) {
    const t = (await api(jessTok, 'GET', `/tavern/tables/${dog.id}?wait=1`));
    const mine = t.mySeats[0];
    if (!t.moves[mine]?.length) break;
    if (i === 0) await shot(jess.page, 'tavern-phone-turn');
    const push = jess.page.getByRole('button', { name: /push|roll again/i }).first();
    const bank = jess.page.getByRole('button', { name: /bank|stand|keep/i }).first();
    if (i < 1 && await push.isVisible().catch(() => false)) await push.click(); else await bank.click();
    await jess.page.waitForTimeout(700);
  }
  // Watch a gambler for a tell.
  const watchBtn = jess.page.getByRole('button', { name: /watch/i }).first();
  if (await watchBtn.isVisible().catch(() => false)) {
    await watchBtn.click();
    // The shared roll prompt: this time she rolled a real d20 at the table and taps its face.
    await jess.page.getByTestId('tavern-roll-table').click();
    await jess.page.getByTestId('tavern-roll-face-17').click();
    await jess.page.waitForTimeout(600);
  }
  // Ask to cheat; the GM sees the request.
  const trick = jess.page.getByRole('button', { name: /try a trick/i });
  if (await trick.isVisible().catch(() => false)) {
    await trick.click();
    await jess.page.getByTestId('tavern-roll-bonus').fill('6');
    await jess.page.getByRole('dialog').getByLabel(/What you do/).fill('Palm a die and swap it');
    await jess.page.getByTestId('tavern-roll-here').click();
    await jess.page.waitForTimeout(800);
    await gm.page.getByRole('button', { name: 'Let it happen' }).first().waitFor({ timeout: 8000 });
    await shot(gm.page, 'tavern-house-trick');
    await gm.page.getByRole('button', { name: 'Let it happen' }).first().click();
    await gm.page.waitForTimeout(600);
  }
  await jess.page.reload();
  await jess.page.getByRole('heading', { name: 'The Salty Dog' }).waitFor({ timeout: 10000 });
  await shot(jess.page, 'tavern-phone');

  // The players' screen (opened on the GM's computer).
  const tv = await gm.ctx.newPage();
  watch(tv, 'screen');
  await tv.setViewportSize({ width: 1600, height: 900 });
  await tv.goto(`${W}/screen/players`);
  await tv.locator('.tv-screen').waitFor({ timeout: 10000 });
  const unlock = tv.getByTestId('unlock-sound');
  if (await unlock.isVisible().catch(() => false)) await unlock.click();
  await tv.waitForTimeout(500);
  const tvText = await tv.locator('.tv-screen').innerText();
  check(/The Salty Dog/.test(tvText) && /Pot/.test(tvText), 'the table is on the players\' screen');
  await shot(tv, 'tavern-screen');

  // The GM's Table block.
  await gm.page.goto(`${W}/gm`);
  const block = gm.page.getByTestId('tb-tavern');
  if (check(await block.first().waitFor({ timeout: 10000 }).then(() => true, () => false), 'the Tavern block is on the GM\'s Table')) await block.first().scrollIntoViewIfNeeded();
  await shot(gm.page, 'tavern-table-block');

  // A second table: the GM runs a gambler and clicks its move.
  await gm.page.goto(`${W}/gm/tavern`);
  const back = (await api(gmTok, 'GET', '/tavern/tables')).tables.find((t) => t.name === 'The back room');
  const npc = back.seats.find((s) => s.kind === 'npc');
  await api(gmTok, 'PATCH', `/tavern/tables/${back.id}/seats/${npc.id}`, { control: 'gm' });
  await api(gmTok, 'POST', `/tavern/tables/${back.id}/start?wait=1`);
  await gm.page.reload();
  const bar = gm.page.getByTestId(`moves-${npc.id}`);
  if (check(await bar.waitFor({ timeout: 10000 }).then(() => true, () => false), 'the GM gets buttons for a gambler it runs')) {
    await shot(gm.page, 'tavern-house-gm-move');
    await bar.getByRole('button').last().click();
    await gm.page.waitForTimeout(600);
  }

  // The overhauled games: real cards, the wheel with one-number bets, the reels with a pay table, and real dice.
  check(!!jessId, 'jess has an account id');
  const mk = (game, name, extra = {}) => api(gmTok, 'POST', '/tavern/tables?wait=1', { game, name, players: [jessId], fill: 1, mode: 'auto', onScreen: false, start: true, useModels: false, ...extra });
  const cards = await mk('giants-twenty-one', 'The Card Room', { changes: { rounds: 3 } });
  const wheel = await mk('wyrms-wheel', 'The Wheel', { onScreen: true, changes: { rounds: 3 } });
  const reels = await mk('gnome-reels', 'Gnome Reels', { fill: 0, changes: { rounds: 3 } });
  const bones = await mk('kings-gambit', 'Real Bones', { fill: 1, changes: { buyInCp: 0, rounds: 1 }, options: { tableDice: true } });
  const tab = (name) => openGame(jess.page, name);
  await jess.page.reload();
  // Twenty-one: stake, then the cards are real cards (the House's hole card face down).
  await tab('The Card Room');
  await jess.page.getByTestId('tavern-bet').click();
  await jess.page.locator('.tv-card').first().waitFor({ timeout: 8000 });
  check(await jess.page.getByTestId('tavern-blackjack').isVisible(), 'twenty-one is laid out as a blackjack table');
  check(/Shoe \d+\/208/.test(await jess.page.getByTestId('tavern-shoe').innerText()), 'the shoe shows the cards left');
  await jess.page.waitForTimeout(600);
  check(await jess.page.locator('.tv-card.back').count() >= 1 || (await api(jessTok, 'GET', `/tavern/tables/${cards.id}`)).round > 1, 'the House keeps a card face down');
  const faces = (await api(jessTok, 'GET', `/tavern/tables/${cards.id}`)).seats.find((x) => x.you).hand?.faces ?? [];
  check(faces.every((f) => /^(A|[2-9]|10|J|Q|K)[♠♥♦♣]$/.test(f)), `cards have ranks and suits: ${faces.join(' ')}`);
  await jess.page.getByTestId('tavern-blackjack').scrollIntoViewIfNeeded();
  await shot(jess.page, 'tavern-cards');
  // The wheel: one number from the board, a stake typed by hand.
  await tab('The Wheel');
  await jess.page.getByTestId('tavern-felt').waitFor({ timeout: 8000 });
  await jess.page.getByTestId('tavern-number-17').click();
  await jess.page.getByTestId('tavern-stake-amount').fill('1 gp 5 sp');
  check(/Pays ×36/.test(await jess.page.getByTestId('tavern-stake').innerText()), 'the odds show for one number');
  await shot(jess.page, 'tavern-wheel-bet');
  await jess.page.getByTestId('tavern-bet').click();
  await jess.page.locator('.tv-wheel').waitFor({ timeout: 8000 });
  await jess.page.waitForTimeout(1500);
  await jess.page.locator('.tv-wheel').scrollIntoViewIfNeeded();
  await shot(jess.page, 'tavern-wheel-spinning');
  await jess.page.waitForTimeout(3500);
  const wv = await api(jessTok, 'GET', `/tavern/tables/${wheel.id}`);
  check(wv.seats.find((x) => x.you).history.length >= 1, 'the wheel spun for her bet');
  await shot(jess.page, 'tavern-wheel');
  // The reels: the pay table is in the rules.
  await tab('Gnome Reels');
  await jess.page.getByTestId('tavern-bet').click();
  await jess.page.waitForTimeout(800);
  await jess.page.locator('summary', { hasText: 'How Gnome Reels works' }).click();
  check(/three crowns/.test(await jess.page.locator('.tv-paytable').innerText()), 'the reels show their pay table');
  await shot(jess.page, 'tavern-reels');
  // Real dice: she rolled 4d4 at the table and taps the faces.
  await tab('Real Bones');
  await jess.page.getByTestId('tavern-move-roll').click();
  await jess.page.getByTestId('tavern-dice-table').click();
  for (const f of [4, 4, 3, 4]) await jess.page.getByTestId(`tavern-dice-face-${f}`).click();
  await jess.page.waitForTimeout(250);
  await shot(jess.page, 'tavern-dice-dropping');
  await jess.page.waitForTimeout(1200);
  check(await jess.page.locator('.tv3').count() >= 4, 'the dice are 3D');
  const bv = await api(jessTok, 'GET', `/tavern/tables/${bones.id}`);
  check(JSON.stringify(bv.seats.find((x) => x.you).history[0]?.dice) === '[4,4,3,4]', `her tapped faces are her roll: ${JSON.stringify(bv.seats.find((x) => x.you).history[0]?.dice)}`);
  await shot(jess.page, 'tavern-real-dice');
  // The wheel on the players' screen.
  await tv.reload();
  await tv.locator('.tv-screen .tv-wheel').first().waitFor({ timeout: 10000 }).catch(() => problems.push('the wheel is not on the players\' screen'));
  await tv.waitForTimeout(400);
  await shot(tv, 'tavern-screen-dice-rolling');
  await tv.waitForTimeout(1600);
  await shot(tv, 'tavern-screen-wheel');
  if (SHOTS) {
    // Close-ups of the solids: the TV dice at rest and the d4s on a phone.
    await tv.locator('.tv3').first().locator('xpath=..').screenshot({ path: path.join(SHOTS, 'tavern-dice-closeup-d6.png') }).catch(() => {});
    await jess.page.locator('.tv3').first().locator('xpath=..').screenshot({ path: path.join(SHOTS, 'tavern-dice-closeup-d4.png') }).catch(() => {});
  }
  // The House screen: add to the pot (a pot game).
  await gm.page.goto(`${W}/gm/tavern`);
  await gm.page.getByRole('heading', { name: 'The Salty Dog' }).waitFor({ timeout: 10000 });
  await shot(gm.page, 'tavern-house-all');

  // A casino: the GM makes one from the six answers, plays an hour ahead, and simulates it.
  await gm.page.getByRole('tab', { name: 'Buildings' }).click();
  await gm.page.getByTestId('tavern-new-casino').click();
  await gm.page.getByTestId('casino-people').fill('24');
  await shot(gm.page, 'tavern-casino-new');
  await gm.page.getByText('Choose more yourself').click();
  await gm.page.getByTestId('casino-name').fill('The Gilded Wyrm');
  await gm.page.getByLabel('Where', { exact: true }).fill('Saltreach docks');
  await gm.page.getByTestId('casino-hours-mode').selectOption('set');
  await shot(gm.page, 'tavern-casino-hours');
  await gm.page.getByTestId('casino-hours-mode').selectOption('always');
  await gm.page.getByTestId('casino-high').fill('20');
  await gm.page.getByTestId('casino-town').fill('30');
  await gm.page.getByTestId('casino-size').selectOption('hall');
  await gm.page.getByTestId('casino-legal').selectOption('no');
  await gm.page.getByTestId('casino-generate').click();
  const card = gm.page.getByTestId('tavern-casino');
  await card.waitFor({ timeout: 10000 });
  const casino = (await api(gmTok, 'GET', '/tavern/casinos')).casinos[0];
  check(casino && casino.legal === false && casino.tables.length >= 3, `the casino is an illegal hall with its tables: ${JSON.stringify(casino && { legal: casino.legal, tables: casino.tables.length })}`);
  check(casino?.crowd.total === 24, 'its crowd is the size the GM asked');
  await card.getByRole('button', { name: 'Play an hour now' }).click();
  await gm.page.getByTestId('tavern-casino-summary').waitFor({ timeout: 60000 });
  check(/The house (made|lost)/.test(await gm.page.getByTestId('tavern-casino-summary').innerText()), 'playing ahead says how the house did');
  await card.getByRole('button', { name: 'Open to players' }).click();
  await card.getByTestId('tavern-casino-state').getByText(/Open to players/).waitFor({ timeout: 8000 });
  await card.getByRole('button', { name: 'Simulate' }).click();
  await card.getByTestId('tavern-casino-state').getByText(/Simulating/).waitFor({ timeout: 8000 });
  await gm.page.waitForTimeout(1500);
  await card.screenshot({ path: SHOTS ? path.join(SHOTS, 'tavern-casino.png') : '/dev/null' }).catch(() => {});
  // A player sees the running tables and joins the next game.
  await jess.page.goto(`${W}/tavern`);
  const cTable = (await api(jessTok, 'GET', '/tavern/tables')).tables.find((t) => t.casino && !t.mySeats.length && t.status !== 'setup');
  if (check(!!cTable, 'the player sees a running casino table')) {
    await jess.page.getByTestId('tavern-overview').waitFor({ timeout: 10000 });
    await shot(jess.page, 'tavern-overview');
    await openGame(jess.page, cTable.name);
    await jess.page.getByTestId('tavern-casino-join').waitFor({ timeout: 8000 });
    await shot(jess.page, 'tavern-casino-join');
    await jess.page.getByRole('button', { name: 'Join the next game' }).click();
    await jess.page.getByText('You sit down when this game ends.').waitFor({ timeout: 8000 });
    await api(jessTok, 'POST', `/tavern/tables/${cTable.id}/leave`).catch(() => {});
  }
  // Closing time: hours that leave out the world clock's hour now. The player sees the closed sign, not the tables.
  {
    const clock = await api(gmTok, 'GET', '/clock').catch(() => null);
    const hr = Math.floor(((clock?.minutes ?? clock?.clock?.minutes ?? 0) % 1440) / 60);
    await api(gmTok, 'PATCH', `/tavern/casinos/${casino.id}`, { hours: { from: ((hr + 2) % 24) * 60, to: ((hr + 6) % 24) * 60 } });
    await jess.page.goto(`${W}/tavern`);
    const closed = await jess.page.getByTestId('tavern-casino-closed').first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    check(closed, 'outside its hours the player sees the closed sign');
    await shot(jess.page, 'tavern-casino-closed');
    check((await fetch(`${base}/api/worlds/${WID}/tavern/tables/${cTable?.id}/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jessTok}` }, body: '{}' })).status === 403, 'a closed casino takes no players');
    await api(gmTok, 'PATCH', `/tavern/casinos/${casino.id}`, { hours: { always: true } });
  }
  // The GM's fixes on a table of the casino: set a gambler's purse, then undo the round.
  await gm.page.getByRole('tab', { name: 'Tables' }).click();
  let sim = null;
  for (let i = 0; i < 20 && !sim; i++) {
    sim = (await api(gmTok, 'GET', '/tavern/tables')).tables.find((t) => t.casino && t.status === 'playing' && t.seats.some((x) => x.kind === 'npc'));
    if (!sim) await gm.page.waitForTimeout(1000);
  }
  if (sim) await api(gmTok, 'POST', `/tavern/tables/${sim.id}/pause`).catch(() => {});
  if (sim) { await gm.page.reload(); sim = await api(gmTok, 'GET', `/tavern/tables/${sim.id}`); }
  if (check(!!sim, 'a casino table is playing')) {
    const sec = gm.page.locator('section[data-testid="tavern-table"]', { has: gm.page.getByRole('heading', { name: sim.name, exact: true }) });
    const nps = sim.seats.find((x) => x.kind === 'npc');
    await sec.getByRole('button', { name: `Change ${nps.name}'s seat` }).click();
    await gm.page.getByTestId('tavern-fix-purse').fill('123 gp');
    await shot(gm.page, 'tavern-fix-seat');
    await gm.page.getByTestId('tavern-fix-save').click();
    await gm.page.waitForTimeout(500);
    const after = await api(gmTok, 'GET', `/tavern/tables/${sim.id}`);
    check(after.seats.find((x) => x.id === nps.id)?.purseCp === 12300 || after.log.some((l) => /set .* purse to 123 gp/.test(l.text)), 'the GM set the gambler\'s purse');
    await api(gmTok, 'POST', `/tavern/casinos/${casino.id}/sim`, { on: false });
    const u = await api(gmTok, 'POST', `/tavern/tables/${sim.id}/undo`).catch((e) => ({ error: e.message }));
    check(u.status === 'paused' || /nothing before|Nothing to undo/.test(u.error ?? ''), `undo puts the round back: ${u.status ?? u.error}`);
  }

  // A building with its own tables: the GM starts from a ready-made inn card room, changes a table, adds one and saves it.
  await gm.page.getByRole('tab', { name: 'Buildings' }).click();
  await gm.page.getByTestId('tavern-new-casino').click();
  await gm.page.getByTestId('casino-from').selectOption('inn-card-room');
  await gm.page.getByTestId('casino-layout').waitFor({ timeout: 5000 });
  check((await gm.page.getByTestId('casino-people').inputValue()) === '12', 'the ready-made building fills in its crowd');
  await gm.page.getByTestId('casino-layout-add').click();
  await gm.page.getByLabel('Game at table 3').selectOption('wyrms-wheel');
  await gm.page.getByLabel('Name of table 3').fill('The little wheel');
  await gm.page.getByLabel('Who sits at table 3').selectOption('0');
  await shot(gm.page, 'tavern-building-new');
  await gm.page.getByTestId('casino-generate').click();
  const inn = gm.page.locator('section[data-testid="tavern-casino"]', { has: gm.page.getByRole('heading', { name: 'Inn card room', exact: true }) });
  await inn.waitFor({ timeout: 10000 });
  const innData = (await api(gmTok, 'GET', '/tavern/casinos')).casinos.find((c) => c.name === 'Inn card room');
  check(innData?.kind === 'inn' && innData.tables.length === 3, `the inn has its three set tables: ${JSON.stringify(innData && innData.tables.map((t) => t.name))}`);
  const houseOnly = innData?.tables.filter((t) => t.npcSeats === 0) ?? [];
  check(houseOnly.length === 2 && houseOnly.every((t) => t.seated === 0), 'the House-only tables have nobody at them');
  await inn.getByLabel('Who sits at The bluffing table').selectOption('3');
  await gm.page.waitForTimeout(400);
  check((await api(gmTok, 'GET', '/tavern/casinos')).casinos.find((c) => c.name === 'Inn card room')?.tables.find((t) => t.name === 'The bluffing table')?.npcSeats === 3, 'the GM capped the gamblers at a table');
  // Bring the menu button to the middle first: a scroll while the menu is open closes it.
  const innMore = inn.getByRole('button', { name: 'More for Inn card room', exact: true });
  await innMore.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await gm.page.waitForTimeout(300);
  await innMore.click();
  await gm.page.getByRole('menuitem', { name: /Save as a ready-made building/ }).click();
  await gm.page.getByTestId('tavern-save-building-name').fill('Our inn');
  await gm.page.getByTestId('tavern-save-building').click();
  await gm.page.waitForTimeout(500);
  check((await api(gmTok, 'GET', '/tavern/buildings')).buildings.some((b) => b.name === 'Our inn' && b.source === 'world'), 'the building is saved to make more like it');
  await inn.screenshot({ path: SHOTS ? path.join(SHOTS, 'tavern-building.png') : '/dev/null' }).catch(() => {});

  // An empty table with just the House.
  await gm.page.getByRole('tab', { name: 'Tables' }).click();
  await gm.page.getByRole('button', { name: '＋ New table' }).click();
  await gm.page.getByTestId('tavern-new-who').selectOption('empty');
  await shot(gm.page, 'tavern-table-empty-new');
  await gm.page.getByRole('button', { name: 'Set up', exact: true }).click();
  await gm.page.waitForTimeout(600);
  const emptyT = (await api(gmTok, 'GET', '/tavern/tables')).tables.find((t) => t.npcSeats === 0 && !t.casino);
  check(!!emptyT && emptyT.seats.every((x) => x.kind === 'house') && emptyT.status === 'setup', `an empty table waits with only the House: ${JSON.stringify(emptyT && emptyT.seats.map((x) => x.kind))}`);
} catch (e) {
  problems.push(`crashed: ${e.stack ?? e}`);
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log('PROBLEMS:\n' + problems.map((p) => ' - ' + p).join('\n')); process.exit(1); }
console.log('tavern e2e: ok');
