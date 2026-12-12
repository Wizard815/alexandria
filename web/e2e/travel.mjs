// End-to-end test of party travel: the GM draws a route on the map leg by leg (road, then mountains) and puts it to
// the party, sets the scale, a player votes for it, then another one; the GM drops a point of interest, presses Travel
// a day, and a player logs where they camped, which the GM accepts.
// Then a player draws on the map while another watches their pointer and drawing live, and the party talks under a proposal.
// Run from web/: npm run build && node e2e/travel.mjs   (TR_PORT, default 19841). TR_SHOTS=<dir> saves screenshots.
// TR_MAP=<picture> uploads that picture as the world's map first (for screenshots on a real map).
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
  if (process.env.TR_MAP) {
    const r = await fetch(`${base}${A}/files?name=${encodeURIComponent(path.basename(process.env.TR_MAP))}&kind=map&level=party`, { method: 'POST', headers: { Authorization: `Bearer ${gmTok}` }, body: fs.readFileSync(process.env.TR_MAP) });
    check(r.ok, `the map picture uploads (${r.status})`);
  }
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
  await pf.getByRole('radio', { name: 'A check' }).click();
  await pf.getByRole('spinbutton', { name: 'DC' }).fill('13');
  await pf.getByRole('combobox', { name: 'Who' }).selectOption('one');
  await pf.getByRole('button', { name: 'Save' }).click();
  await gm.getByTestId('travel-poi').filter({ hasText: 'Rockslide' }).waitFor({ timeout: 8000 });
  const rock = (await api('GET', `${A}/travel/pois`, gmTok)).find((p) => p.name === 'Rockslide');
  check(rock?.trigger?.what === 'check' && rock.trigger.check.dc === 13 && rock.trigger.who === 'one', `the POI keeps its trigger (${JSON.stringify(rock?.trigger)})`);
  check(await gm.getByTestId('travel-party').count() === 1, 'the party marker is on the map');
  await gm.getByRole('button', { name: /Select/ }).click();
  await shot(gm, 'travel-map-gm');
  await gm.goto(`${W}/gm/travel`);
  await closeQuick(gm);
  await gm.getByTestId('travel-where').getByRole('button', { name: 'Travel a day' }).click();
  await gm.getByTestId('travel-log').filter({ hasText: 'Day 1 on the road to Greystone' }).waitFor({ timeout: 8000 });
  // Pace and time: Fast from the Travel page, then 6 hours pass with 4 on the road.
  const tp = gm.getByTestId('travel-time');
  await tp.locator('summary').click();
  await tp.getByRole('radio', { name: /Fast/ }).click();
  await gm.waitForTimeout(600);
  check((await api('GET', `${A}/travel`, gmTok)).settings.perDay === 30, 'Fast pace is 30 miles a day');
  const x0 = (await api('GET', `${A}/travel/where`, gmTok)).x;
  await tp.getByRole('textbox', { name: 'Hours that pass' }).fill('6');
  await tp.getByRole('textbox', { name: 'Hours of travel' }).fill('4');
  await tp.getByRole('button', { name: 'Go' }).click();
  await gm.waitForTimeout(800);
  const x1 = (await api('GET', `${A}/travel/where`, gmTok)).x;
  check(x1 !== x0, `four hours on the road move the party (${x0} -> ${x1})`);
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

  // Live: Tomas draws with the Travel tool; Jessamine sees his pointer and his drawing as he goes.
  const { page: tm } = await signIn(browser, base, 'tom', 'player pass 123', { width: 1280, height: 900 });
  await pl.goto(`${W}/map`);
  await closeQuick(pl);
  await pl.getByRole('application').waitFor({ timeout: 10000 });
  await tm.goto(`${W}/map`);
  await closeQuick(tm);
  const tarea = tm.getByRole('application');
  await tarea.waitFor({ timeout: 10000 });
  await tm.getByRole('button', { name: /Travel$/ }).click();
  await tm.getByTestId('travel-draw').waitFor({ timeout: 8000 });
  const tb = await tarea.boundingBox();
  const tat = (x, y) => [tb.x + tb.width * x, tb.y + tb.height * y];
  await tm.getByTestId('travel-draw').getByRole('combobox', { name: 'Terrain of the next leg' }).selectOption('river-up');
  await tm.mouse.click(...tat(0.55, 0.6));
  await tm.mouse.move(...tat(0.62, 0.5), { steps: 4 });
  await tm.mouse.click(...tat(0.65, 0.48));
  await tm.mouse.move(...tat(0.7, 0.4), { steps: 6 });
  check(await pl.getByTestId('travel-cursor').filter({ hasText: 'Tomas' }).waitFor({ timeout: 8000 }).then(() => true, () => false), 'Jessamine sees Tomas\u2019s pointer');
  check(await pl.getByTestId('travel-other-draft').waitFor({ state: 'attached', timeout: 8000 }).then(() => true, () => false), 'and the route he is drawing');
  await tm.mouse.dblclick(...tat(0.72, 0.38));
  const tdraw = tm.getByTestId('travel-draw');
  await tdraw.getByRole('textbox', { name: 'Going to' }).fill('Sapporo');
  await tdraw.getByRole('textbox', { name: /Why this way/ }).fill('Up the river is safer');
  await tdraw.getByRole('button', { name: 'Propose to the party' }).click();
  await tdraw.waitFor({ state: 'detached', timeout: 8000 });
  // Jessamine answers under the proposal; the line's label counts votes and comments.
  const lbl = pl.getByTestId('travel-label').filter({ hasText: 'Sapporo' });
  await lbl.waitFor({ timeout: 8000 });
  await lbl.click();
  const rc = pl.getByTestId('travel-route').filter({ hasText: 'Sapporo' });
  await rc.getByRole('textbox', { name: 'Comment on this route' }).fill('Too close to the orc camp');
  await rc.getByRole('button', { name: 'Say' }).click();
  await rc.getByTestId('travel-comments').filter({ hasText: 'Too close to the orc camp' }).waitFor({ timeout: 8000 });
  check(await lbl.filter({ hasText: '💬1' }).waitFor({ timeout: 8000 }).then(() => true, () => false), 'the line shows the comment count');
  check(/👍1/.test(await lbl.innerText()), 'the line shows Tomas\u2019s own yes');
  await tm.mouse.move(...tat(0.4, 0.3));
  await shot(pl, 'travel-live-player');
  await tm.getByRole('button', { name: /Select/ }).click();
  check(await pl.getByTestId('travel-cursor').filter({ hasText: 'Tomas' }).waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false), 'the pointer goes when he puts the tool down');
  note('Live: pointer and drawing seen, comment on the line');

  // Trips for later: Jessamine plans one, proposes a route for it from the map, the GM chooses it, makes it the active trip
  // and swaps its direction. Nobody moves until they set out.
  await pl.goto(`${W}/travel`);
  await closeQuick(pl);
  await pl.getByTestId('travel-add').getByRole('tab', { name: /Trip plan/ }).click();
  const pf2 = pl.getByTestId('plan-form');
  await pf2.getByRole('textbox', { name: 'From' }).fill('Old bridge');
  await pf2.getByRole('textbox', { name: 'To' }).fill('Saltmarsh');
  await pf2.getByRole('textbox', { name: 'Why' }).fill('After the festival');
  await pf2.getByRole('button', { name: 'Save plan' }).click();
  const prow = pl.getByTestId('travel-plan').filter({ hasText: 'To Saltmarsh' });
  await prow.waitFor({ timeout: 8000 });
  check(/Later/.test(await prow.innerText()), 'a new plan waits for later');
  await prow.getByRole('button', { name: /To Saltmarsh/ }).click();
  await prow.getByRole('link', { name: /Propose a route/ }).click();
  const parea = pl.getByRole('application');
  await parea.waitFor({ timeout: 10000 });
  await pl.getByRole('button', { name: /Travel$/ }).click();
  const pb = await parea.boundingBox();
  const pat = (x, y) => [pb.x + pb.width * x, pb.y + pb.height * y];
  await pl.mouse.click(...pat(0.45, 0.5));
  await pl.mouse.click(...pat(0.3, 0.7));
  await pl.mouse.dblclick(...pat(0.2, 0.8));
  const pdraw = pl.getByTestId('travel-draw');
  const planId = await pdraw.getByTestId('route-plan').inputValue();
  check(!!planId, 'the route form picks the plan it came from');
  await pdraw.getByRole('button', { name: 'Propose to the party' }).click();
  await pdraw.waitFor({ state: 'detached', timeout: 8000 });
  ov = await api('GET', `${A}/travel`, gmTok);
  const pr = ov.routes.find((r) => r.planId === planId);
  check(pr && pr.toLabel === 'Saltmarsh', 'the route goes to the plan’s end');
  const ch = await api('POST', `${A}/travel/routes/${pr.id}/approve`, gmTok, {});
  check(ch.status === 'chosen', `approving a plan's route chooses it without moving anyone (${ch.status})`);
  check((await api('GET', `${A}/travel/where`, gmTok)).placeLabel === 'Old bridge', 'the party has not left');
  await gm.goto(`${W}/gm/travel`);
  await closeQuick(gm);
  const grow = gm.getByTestId('travel-plan').filter({ hasText: 'To Saltmarsh' });
  await grow.getByRole('button', { name: /To Saltmarsh/ }).click();
  await grow.getByRole('button', { name: 'Make active' }).click();
  await gm.getByTestId('travel-trip').filter({ hasText: 'To Saltmarsh' }).waitFor({ timeout: 8000 });
  check(await gm.getByRole('button', { name: /Set out: travel a day/ }).count() === 1, 'the active trip is ready to set out');
  await grow.getByRole('button', { name: /Swap/ }).first().click();
  await gm.getByTestId('travel-plan').filter({ hasText: 'Saltmarsh → Old bridge' }).filter({ hasText: 'To Old bridge' }).waitFor({ timeout: 8000 });
  await shot(gm, 'travel-plans-gm');
  note('Plans: made for later, route chosen, made active, swapped');

  // The GM drags the party marker on the map; the place name stays.
  await gm.goto(`${W}/gm/map`);
  await closeQuick(gm);
  await gm.getByRole('application').waitFor({ timeout: 10000 });
  await gm.getByRole('button', { name: /Select/ }).click();
  const before = await api('GET', `${A}/travel/where`, gmTok);
  const mk = await gm.getByTestId('travel-party').boundingBox();
  await gm.mouse.move(mk.x + mk.width / 2, mk.y + mk.height / 2);
  await gm.mouse.down();
  await gm.mouse.move(mk.x + mk.width / 2 + 120, mk.y + mk.height / 2 + 40, { steps: 8 });
  await gm.mouse.up();
  await gm.waitForTimeout(800);
  const moved = await api('GET', `${A}/travel/where`, gmTok);
  check(Math.abs(moved.x - before.x) > 3, `dragging moves the party marker (${before.x} -> ${moved.x})`);
  check(moved.placeLabel === before.placeLabel, 'and keeps where they are');
  note('Drag: party marker moved');

  const { page: ph } = await signIn(browser, base, 'ana', 'player pass 123', { width: 390, height: 844 }, true);
  await ph.goto(`${W}/travel`);
  await closeQuick(ph);
  await ph.getByTestId('travel-where').waitFor({ timeout: 8000 });
  const overflow = await ph.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 2, `no sideways scroll on a phone (${overflow}px)`);
  if (SHOTS) await ph.screenshot({ path: path.join(SHOTS, 'travel-phone.png'), fullPage: true });
} catch (e) {
  problems.push(String(e?.stack ?? e));
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('travel e2e: all good');
