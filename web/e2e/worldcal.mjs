// End-to-end test of the world calendar page: the GM's month grid with moons,
// a GM-only event, a party event and a secret for one player; a player adds
// their own private event on the phone, shares it with the GM, and never sees
// the GM-only event or another player's private one.
// Run from web/: npm run build && node e2e/worldcal.mjs   (WCAL_PORT, default 19821)
// WCAL_SHOTS=<dir> also saves screenshots there.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.WCAL_PORT || 19821);
const SHOTS = process.env.WCAL_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name, full = false) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full }); } };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('worldcal'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json());
const gmL = await login('gm', 'game master 123');
const jessL = await login('jess', 'player pass 123');
const tomL = await login('tom', 'player pass 123');
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + gmL.token } })).json())[0].id;
const api = async (token, method, p, body) => {
  const r = await fetch(`${base}/api/worlds/${WID}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};

// Two moons on the built-in calendar, and a few events around today.
const c = await api(gmL.token, 'GET', '/clock');
await api(gmL.token, 'PUT', '/clock/calendar', { definition: { ...c.calendar, moons: [{ name: 'Selûne', cycleDays: 30, offsetDays: 0 }, { name: 'The Ember', cycleDays: 11, offsetDays: 4 }] } });
const now = (await api(gmL.token, 'GET', '/clock')).date;
const on = (day, hour = 12) => ({ year: now.year, month: now.month, day: Math.min(day, 30), hour });
await api(gmL.token, 'POST', '/clock/events', { title: 'Harvest fair', start: on(now.day + 3, 10), durationMinutes: 2 * 1440, visibility: 'party', kind: 'holiday' });
await api(gmL.token, 'POST', '/clock/events', { title: 'Cult strikes the well', start: on(now.day + 5, 23), visibility: 'gm', kind: 'deadline' });
await api(gmL.token, 'POST', '/clock/events', { title: 'Dream of the tower', start: on(now.day + 1, 2), visibility: 'private', sharedWith: [jessL.account.id], kind: 'quest' });
await api(gmL.token, 'POST', '/clock/events', { title: 'Deliver the ruby to Mara', start: on(now.day + 8, 18), visibility: 'party', kind: 'quest' });
await api(tomL.token, 'POST', '/clock/events', { title: "Tom's secret plan", start: on(now.day + 2), kind: 'reminder' });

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

  // The GM's month, on the Clock page.
  await gm.goto(`${W}/gm/clock`);
  await gm.getByRole('tab', { name: 'Calendar', exact: true }).click();
  await gm.getByText('Harvest fair').first().waitFor({ timeout: 8000 });
  check(await gm.getByText('Cult strikes the well').count() > 0, 'the GM sees the GM-only event');
  check(await gm.getByText('Dream of the tower').count() > 0, 'the GM sees the secret they made');
  check(await gm.getByText("Tom's secret plan").count() === 0, "the GM does not see Tom's private event");
  check(await gm.locator('.wcal-day .moon-icon').count() >= 60, 'every day shows both moons');
  check(await gm.getByText(/Selûne.*(full moon|first quarter|last quarter|new moon)/).count() + await gm.locator('text=Coming up').count() > 0, 'the moons card lists what is coming');
  await shot(gm, '1-gm-calendar');
  note('GM month view ok');

  // The player's calendar on the phone.
  await jess.goto(`${W}/world-calendar`);
  await jess.getByText('Moons').first().waitFor({ timeout: 8000 });
  const page = await jess.content();
  check(!page.includes('Cult strikes'), 'the player never gets the GM-only event');
  check(!page.includes("Tom's secret plan"), "nor another player's private event");
  await shot(jess, '2-player-phone-month');
  // Tap the day of the GM's secret for her.
  await jess.getByRole('gridcell', { name: new RegExp(`^${Math.min(now.day + 1, 30)}[,]`) }).click();
  await jess.getByText('Dream of the tower').first().waitFor({ timeout: 8000 });
  check(await jess.getByRole('button', { name: 'Edit' }).count() === 0, "she cannot edit the GM's event");
  await jess.getByText('Dream of the tower').first().scrollIntoViewIfNeeded();
  await shot(jess, '3-player-day-shared-by-gm');

  // She adds her own event and shares it with the GM.
  await jess.getByRole('button', { name: 'Add an event on this day' }).click();
  await jess.getByLabel('Title').fill('Buy rope before the climb');
  await jess.getByLabel('The GM').check();
  await jess.getByLabel('Title').scrollIntoViewIfNeeded();
  await shot(jess, '4-player-new-event');
  await jess.getByRole('button', { name: 'Save' }).click();
  await jess.getByText('Buy rope before the climb').first().waitFor({ timeout: 8000 });
  check(await jess.getByRole('button', { name: 'Edit' }).count() >= 1, 'she can edit her own event');
  const gmList = await api(gmL.token, 'GET', `/clock/events?from=${now.year}-${now.month}-1&to=${now.year}-${now.month}-30`);
  const hers = gmList.find((e) => e.title === 'Buy rope before the climb');
  check(!!hers && hers.canEdit === false && hers.canDelete === true, 'the GM sees it (shared), may remove it, but not rewrite it');
  const tomList = await api(tomL.token, 'GET', `/clock/events?from=${now.year}-${now.month}-1&to=${now.year}-${now.month}-30`);
  check(!tomList.some((e) => e.title === 'Buy rope before the climb' || e.title === 'Dream of the tower'), 'Tom sees neither secret');
  await shot(jess, '5-player-saved');
  note('player event ok');

  // The GM sees her shared event appear live.
  await gm.getByText('Buy rope before the climb').first().waitFor({ timeout: 8000 });
  await gm.getByRole('gridcell', { name: new RegExp(`^${Math.min(now.day + 1, 30)}[,]`) }).click();
  await shot(gm, '6-gm-sees-shared-player-event');
  note('GM got the shared event live');

  // Tags and search: the GM tags a GM-only event; the search box finds it by #tag, the player's does not.
  await api(gmL.token, 'POST', '/clock/events', { title: 'Cult meets at the mill', start: on(now.day + 6, 22), visibility: 'gm', kind: 'deadline', tags: ['cult', 'mill'] });
  await api(gmL.token, 'POST', '/clock/events', { title: 'Mill fair', start: on(now.day + 7, 10), visibility: 'party', kind: 'holiday', tags: ['mill'] });
  await gm.getByLabel('Search events').fill('#cult');
  await gm.getByRole('button', { name: 'Search', exact: true }).click();
  await gm.getByRole('region', { name: 'Search results' }).getByText('Cult meets at the mill').waitFor({ timeout: 8000 });
  await shot(gm, '7-gm-search-tag');
  await jess.goto(`${W}/world-calendar`);
  await jess.getByLabel('Search events').fill('mill');
  await jess.getByRole('button', { name: 'Search', exact: true }).click();
  const res = jess.getByRole('region', { name: 'Search results' });
  await res.getByText('Mill fair').waitFor({ timeout: 8000 });
  check(await res.getByText('Cult meets').count() === 0, 'a player search never finds a GM-only event');
  note('tags and search ok');

  // Year, week and day views.
  await gm.getByRole('button', { name: 'Close' }).click();
  await gm.getByRole('tab', { name: 'Year' }).click();
  check(await gm.waitForFunction(() => document.querySelectorAll('.wcal-mini').length === 12, null, { timeout: 8000 }).then(() => true, () => false), 'the year shows twelve months');
  await shot(gm, '8-gm-year');
  await gm.getByRole('tab', { name: 'Week' }).click();
  check(await gm.waitForFunction(() => document.querySelectorAll('.wcal-grid.week [role=gridcell]').length === 10, null, { timeout: 8000 }).then(() => true, () => false), 'a week of this calendar has ten days');
  await shot(gm, '9-gm-week');
  await gm.getByRole('tab', { name: 'Day' }).click();
  await gm.locator('.wcal-hour').first().waitFor({ timeout: 8000 });
  check(await gm.locator('.wcal-hour').count() === 24, 'the day has 24 hours');
  note('year, week and day views ok');

  // A session: time passes with reasons, the GM edits the day-by-day log and publishes; players see it on the calendar.
  const t0 = new Date().toISOString();
  await api(gmL.token, 'POST', '/clock/advance', { minutes: 300, reason: 'Travelled to the Sunken Abbey' });
  await api(gmL.token, 'POST', '/clock/advance', { minutes: 90, reason: 'Searched the crypt for the relic' });
  const dr = await api(gmL.token, 'POST', '/sessionlog/drafts', { from: t0, title: 'The abbey' });
  check(dr.timeline.some((l) => l.text === 'Travelled to the Sunken Abbey' && l.kind === 'went'), 'the draft lists where the party went');
  await gm.goto(`${W}/gm/sessionlog?draft=${dr.id}`);
  const dbd = gm.getByRole('region', { name: 'Day by day' }).or(gm.locator('[aria-label="Day by day"]'));
  await dbd.first().waitFor({ timeout: 8000 });
  await dbd.first().getByRole('button', { name: 'Add a line' }).click();
  await dbd.first().locator('input[maxlength="300"]').last().fill('Jessamine bargained with the abbey ghost');
  await dbd.first().locator('select').last().selectOption({ label: 'Jessamine' }).catch(() => dbd.first().locator('select').last().selectOption({ index: 1 }));
  // No save button: the lines save as you type.
  let autosaved = false;
  for (let i = 0; i < 40 && !autosaved; i++) { await gm.waitForTimeout(250); autosaved = (await api(gmL.token, 'GET', `/sessionlog/drafts/${dr.id}`)).timeline.some((l) => l.text === 'Jessamine bargained with the abbey ghost' && l.who); }
  check(autosaved, 'the day by day saved itself');
  await dbd.first().getByText('All changes saved').waitFor({ timeout: 8000 });
  await dbd.first().scrollIntoViewIfNeeded();
  await shot(gm, '10-gm-day-by-day');
  const before = await api(jessL.token, 'GET', `/clock/days?from=${dr.worldStart}&days=2`);
  check(before.log.length === 0, 'nothing on the calendar before the GM publishes');
  await api(gmL.token, 'POST', `/sessionlog/drafts/${dr.id}/publish`, { force: true });
  await jess.goto(`${W}/world-calendar`);
  await jess.getByRole('tab', { name: 'Day' }).click();
  await jess.getByText('Searched the crypt for the relic').first().waitFor({ timeout: 8000 });
  check(await jess.getByText('Jessamine bargained with the abbey ghost').count() > 0, 'the GM\'s added line is on the calendar');
  await shot(jess, '11-player-day-what-happened', true);
  // After publishing, the GM edits the day by day live and the calendar follows.
  await gm.goto(`${W}/gm/sessionlog`);
  await gm.getByRole('button', { name: 'Edit', exact: true }).first().click();
  const dbd2 = gm.locator('[aria-label="Day by day"]').first();
  await dbd2.waitFor({ timeout: 8000 });
  await dbd2.locator('input[maxlength="300"]').last().fill('Jessamine bargained with the abbey ghost for a key');
  await dbd2.getByText('All changes saved').waitFor({ timeout: 8000 });
  await jess.getByText('Jessamine bargained with the abbey ghost for a key').first().waitFor({ timeout: 8000 });
  note('published day by day edits live');
  await jess.getByLabel('Search events').fill('abbey');
  await jess.getByRole('button', { name: 'Search', exact: true }).click();
  await jess.getByRole('region', { name: 'Search results' }).getByText('Travelled to the Sunken Abbey').waitFor({ timeout: 8000 });
  note('day-by-day log ok');
} catch (e) {
  problems.push('crashed: ' + (e.stack || e));
} finally {
  await browser.close();
  srv.kill();
}

if (problems.length) { console.log(`\n${problems.length} problem(s):`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('worldcal ok');
