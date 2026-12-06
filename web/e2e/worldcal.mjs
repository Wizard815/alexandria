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
} catch (e) {
  problems.push('crashed: ' + (e.stack || e));
} finally {
  await browser.close();
  srv.kill();
}

if (problems.length) { console.log(`\n${problems.length} problem(s):`); for (const p of problems) console.log(' - ' + p); process.exit(1); }
console.log('worldcal ok');
