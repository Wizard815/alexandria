// End-to-end test of party travel: the GM draws a route on the map leg by leg (road, then mountains) and puts it to
// the party, sets the scale, a player votes for it, then another one; the GM drops a point of interest, presses Travel
// a day, and a player logs where they camped, which the GM accepts.
// Run from web/: npm run build && node e2e/travel.mjs   (TR_PORT, default 19841). TR_SHOTS=<dir> saves screenshots.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn } from './lib.mjs';

const PORT = Number(process.env.TR_PORT || 19841);
const SHOTS = process.env.TR_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const closeQuick = async (page) => { const c = page.locator('.modal[role=dialog]').getByRole('button', { name: 'Close' }); if (await c.waitFor({ timeout: 1200 }).then(() => true, () => false)) await c.click(); };
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return r.json();
};

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('travel'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
try {
  const gmTok = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const A = '/api/worlds/saltreach';
  const { page: gm } = await signIn(browser, base, 'gm', 'game master 123', { width: 1440, height: 1000 });
  await gm.goto(`${W}/gm/map`);
  await closeQuick(gm);
  const area = gm.getByRole('application');
  await area.waitFor({ timeout: 10000 });
  await gm.getByRole('button', { name: /Travel$/ }).click();
  const draw = gm.getByTestId('travel-draw');
  await draw.waitFor({ timeout: 8000 });
  const box = await area.boundingBox();
  const at = (x, y) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
  await gm.mouse.click(at(0.2, 0.5).x, at(0.2, 0.5).y);
  await gm.mouse.click(at(0.35, 0.45).x, at(0.35, 0.45).y);
  await draw.getByRole('combobox', { name: 'Terrain of the next leg' }).selectOption('mountains');
  await gm.mouse.click(at(0.5, 0.55).x, at(0.5, 0.55).y);
  await draw.getByRole('button', { name: 'Done drawing' }).click();
  check(await draw.getByRole('combobox', { name: 'Leg 2 terrain' }).inputValue() === 'mountains', 'the second leg is mountains');
  await draw.getByRole('textbox', { name: 'Going to' }).fill('Greystone');
  await draw.getByRole('radio', { name: 'Put to the party' }).click();
  await draw.getByRole('button', { name: 'Save route' }).click();
  await draw.waitFor({ state: 'detached', timeout: 8000 });
  let ov = await api('GET', `${A}/travel`, gmTok);
  const route = ov.routes.find((r) => r.toLabel === 'Greystone');
  check(route && route.legs.length === 2 && route.legs[1].terrain === 'mountains', 'the route is saved with its terrain');
  await api('PUT', `${A}/map/scale`, gmTok, { pic: route.pic, width: 300, unit: 'miles' });
  note(`GM: route drawn on ${route.pic}, scale set`);

  // A player sees the proposal and votes for it; a second yes makes it the party's route.
  const { page: pl } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1280, height: 900 });
  await pl.goto(`${W}/travel`);
  await closeQuick(pl);
  const card = pl.getByTestId('travel-route').filter({ hasText: 'Greystone' });
  await card.waitFor({ timeout: 8000 });
  await card.getByRole('button', { name: /Go this way/ }).click();
  await pl.waitForTimeout(500);
  const tomTok = (await api('POST', '/api/auth/login', undefined, { username: 'tom', password: 'player pass 123' })).token;
  const after = await api('POST', `${A}/travel/routes/${route.id}/vote`, tomTok, { yes: true });
  check(after.status === 'active', `two yes votes of three make it the route (${after.status})`);
  await pl.getByTestId('travel-where').filter({ hasText: 'On the road to Greystone' }).waitFor({ timeout: 8000 });
  note('Players: voted the route in');

  // The GM drops a POI on the mountain leg and travels a day.
  await gm.reload();
  await closeQuick(gm);
  await gm.getByRole('button', { name: /POI$/ }).click();
  await gm.mouse.click(at(0.42, 0.5).x, at(0.42, 0.5).y);
  const pf = gm.getByTestId('poi-form');
  await pf.getByRole('textbox', { name: 'Name' }).fill('Rockslide');
  await pf.getByRole('textbox', { name: 'What players see' }).fill('Fresh rubble across the path.');
  await pf.getByRole('button', { name: 'Save' }).click();
  await gm.getByTestId('travel-poi').filter({ hasText: 'Rockslide' }).waitFor({ timeout: 8000 });
  check(await gm.getByTestId('travel-party').count() === 1, 'the party marker is on the map');
  await gm.getByRole('button', { name: /Select/ }).click();
  await shot(gm, 'travel-map-gm');
  await gm.goto(`${W}/gm/travel`);
  await closeQuick(gm);
  await gm.getByTestId('travel-where').getByRole('button', { name: 'Travel a day' }).click();
  await gm.getByTestId('travel-log').filter({ hasText: 'Day 1 on the road to Greystone' }).waitFor({ timeout: 8000 });
  note('GM: POI added, travelled a day');

  // A player logs a camp; the GM accepts it and the party is there.
  await pl.reload();
  await closeQuick(pl);
  await pl.getByRole('combobox', { name: 'What happened' }).selectOption('camp');
  await pl.getByRole('textbox', { name: 'Travel log entry' }).fill('Camped under the old bridge');
  await pl.getByRole('textbox', { name: 'Where' }).fill('Old bridge');
  await pl.getByRole('button', { name: 'Add' }).click();
  await pl.getByText('Waiting for the GM').first().waitFor({ timeout: 8000 });
  await shot(pl, 'travel-player');
  await gm.reload();
  await closeQuick(gm);
  await gm.getByRole('button', { name: 'Accept' }).click();
  await gm.getByTestId('travel-where').filter({ hasText: 'Old bridge' }).waitFor({ timeout: 8000 });
  await shot(gm, 'travel-gm');
  ov = await api('GET', `${A}/travel/where`, gmTok);
  check(ov.placeLabel === 'Old bridge', 'the accepted camp moves the party');
  note('GM: accepted the camp');

  const { page: ph } = await signIn(browser, base, 'ana', 'player pass 123', { width: 390, height: 844 }, true);
  await ph.goto(`${W}/travel`);
  await closeQuick(ph);
  await ph.getByTestId('travel-where').waitFor({ timeout: 8000 });
  const overflow = await ph.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 2, `no sideways scroll on a phone (${overflow}px)`);
  await shot(ph, 'travel-phone');
} catch (e) {
  problems.push(String(e?.stack ?? e));
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('travel e2e: all good');
