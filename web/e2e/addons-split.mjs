// End-to-end test of the Base System build (docs/ADDONS.md): build Alexandria split (scripts/addons/build.mjs), run the
// demo from the split server with no addon compiled in, and check that the packaged addons arrive at start (bundled),
// their pages work in the browser against the Base System's shared modules, the admin's Addons page lists them, and
// turning one off and on, and installing an update, change the running app with no rebuild and no restart.
// Run from web/: node e2e/addons-split.mjs   (ADDONS_PORT, default 19866; SHOTS=<folder> for screenshots)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.ADDONS_PORT || 19866);
const SHOTS = process.env.SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); else note(`ok: ${msg}`); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

// ---- build split and lay it out like the Docker image ----
const tmp = tmpDir('addons-split');
const split = path.join(tmp, 'split');
const b = spawnSync(process.execPath, [path.join(root, 'scripts/addons/build.mjs'), split], { stdio: 'inherit' });
if (b.status !== 0) throw new Error('split build failed');
const run = path.join(tmp, 'run');
fs.mkdirSync(path.join(run, 'librarian'), { recursive: true });
fs.cpSync(path.join(split, 'server'), path.join(run, 'librarian', 'src'), { recursive: true });
fs.cpSync(path.join(root, 'librarian', 'scripts'), path.join(run, 'librarian', 'scripts'), { recursive: true });
fs.copyFileSync(path.join(root, 'librarian', 'package.json'), path.join(run, 'librarian', 'package.json'));
fs.symlinkSync(path.join(root, 'node_modules'), path.join(run, 'librarian', 'node_modules'));
fs.cpSync(path.join(split, 'mods'), path.join(run, 'mods'), { recursive: true });
fs.cpSync(path.join(split, 'addons'), path.join(run, 'addons'), { recursive: true });
check(!fs.existsSync(path.join(run, 'librarian/src/features/tavern')), 'the Base System server has no Tavern code');

const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(run, 'librarian/scripts/demo.ts'), '--port', String(PORT), '--data', path.join(tmp, 'data'), '--web', path.join(split, 'web')], {
  cwd: run, env: { ...process.env, ALX_BUNDLED_ADDONS_DIR: path.join(run, 'addons') }, stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
srv.stdout.on('data', (d) => { out += d; });
srv.stderr.on('data', (d) => { out += d; if (process.env.E2E_VERBOSE) process.stderr.write(d); });
for (let i = 0; i < 300 && !out.includes('Alexandria demo is running'); i++) await new Promise((r) => setTimeout(r, 200));
if (!out.includes('Alexandria demo is running')) { console.log(out); srv.kill(); throw new Error('demo did not start'); }
const failedSeeds = out.split('\n').filter((l) => l.includes('✗'));
check(!failedSeeds.length, `the demo seeds every feature, packaged ones included${failedSeeds.length ? `: ${failedSeeds.join(' | ')}` : ''}`);

const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
const admin = (await (await fetch(base + '/api/admin-auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'library admin 123' }) })).json()).token;
const api = async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + admin }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};

const browser = await chromium.launch();
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/40[09]/.test(m.text())) problems.push(`${who} console on ${page.url()}: ${m.text()}`); });
}
async function signIn(user, pass, landing) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  watch(page, user);
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(landing, { timeout: 15000 });
  return page;
}

try {
  const v = await api('GET', '/api/admin/addons');
  const ids = v.addons.map((a) => a.id);
  check(['tavern', 'crew', 'open5e', 'foundry', 'roll20', 'owlbear', 'discord'].every((x) => ids.includes(x)), `packaged addons installed from the bundle (${v.addons.length} packages)`);
  check(v.addons.every((a) => a.running && !a.problem), `every package runs${v.addons.filter((a) => a.problem).map((a) => ` | ${a.id}: ${a.problem}`).join('')}`);
  check(v.builtIn.some((x) => x.id === 'player-sheet'), 'addons the base still needs are listed as compiled in');

  // GM: the packaged Tavern page draws from the addon's own files and the base's shared modules.
  const gm = await signIn('gm', 'game master 123', /\/w\/saltreach/);
  const loaded = [];
  gm.on('response', (r) => { const u = new URL(r.url()).pathname; if (u.startsWith('/addons/') || u.startsWith('/share/')) loaded.push(`${r.status()} ${u}`); });
  await gm.goto(`${base}/w/saltreach/gm/tavern`);
  await gm.getByRole('heading', { name: /tavern/i }).first().waitFor({ timeout: 15000 });
  // What the page loaded (the addons load as the app starts, so read the page's own list of resources).
  const res = await gm.evaluate(() => performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname));
  check(res.some((u) => u.startsWith('/addons/tavern/web/')), 'the Tavern page came from its package');
  check(res.some((u) => u.startsWith('/share/')), 'and loaded against the Base System\'s shared modules');
  check(!loaded.some((l) => !l.startsWith('200') && !l.startsWith('304')), `every addon and shared file loaded${loaded.filter((l) => !/^(200|304)/.test(l)).map((l) => ` | ${l}`).join('')}`);
  await shot(gm, '1-gm-tavern-from-package');
  await gm.goto(`${base}/w/saltreach/gm/crew`);
  await gm.getByRole('heading', { name: /crew/i }).first().waitFor({ timeout: 15000 });
  check(true, 'the packaged Crew page opens');
  await shot(gm, '2-gm-crew-from-package');

  // Admin: the Addons page.
  const actx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const ad = await actx.newPage();
  watch(ad, 'admin');
  await ad.goto(base + '/admin/login');
  await ad.getByLabel('Username').fill('admin');
  await ad.getByLabel('Password').fill('library admin 123');
  await ad.getByRole('button', { name: /sign in|log in/i }).click();
  await ad.waitForURL((u) => u.pathname.startsWith('/admin') && !u.pathname.startsWith('/admin/login'), { timeout: 15000 });
  await ad.goto(`${base}/admin/addons`);
  await ad.getByTestId('addon-tavern').waitFor({ timeout: 15000 });
  check(await ad.getByTestId('addons-base').isVisible(), 'Admin → Addons shows the Base System');
  await shot(ad, '3-admin-addons');

  // Turn the Tavern off: its page and menu entry are gone after a reload, the server answers 404, nothing restarts.
  await api('POST', '/api/admin/addons/tavern/off');
  const r404 = await fetch(`${base}/api/worlds/${(await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + (await login('gm', 'game master 123')) } })).json())[0].id}/tavern/tables`, { headers: { Authorization: 'Bearer ' + (await login('gm', 'game master 123')) } });
  check(r404.status === 404, 'off: the Tavern API stops answering');
  await gm.goto(`${base}/w/saltreach/gm/tavern`);
  await gm.waitForTimeout(2500);
  check(!(await gm.getByRole('heading', { name: /tavern/i }).count()), 'off: the Tavern page is gone from the app');
  check(!(await gm.locator('a[href$="/gm/tavern"]').count()), 'off: and from the GM menu');
  await shot(gm, '3b-gm-tavern-off');
  await api('POST', '/api/admin/addons/tavern/on');
  await gm.goto(`${base}/w/saltreach/gm/tavern`);
  try { await gm.getByRole('heading', { name: /tavern/i }).first().waitFor({ timeout: 15000 }); } catch (e) {
    console.log('debug url', gm.url());
    console.log('debug admin', JSON.stringify((await api('GET', '/api/admin/addons')).addons.find((a) => a.id === 'tavern')));
    await shot(gm, 'debug-on');
    throw e;
  }
  check(true, 'on again: the Tavern page is back');

  // Addons per world: a second world on the same gateway gets the Base System alone until it is sent addons.
  const gmId = (await api('GET', '/api/admin/accounts')).find((a) => a.username === 'gm').id;
  const dim = await api('POST', '/api/admin/worlds', { name: 'Dimvale', gmAccountId: gmId });
  const gmTok = await login('gm', 'game master 123');
  const asGm = async (method, p, body) => fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + gmTok }, body: body ? JSON.stringify(body) : undefined });
  check((await asGm('GET', `/api/worlds/${dim.slug}/tavern/tables`)).status === 404, 'a new world: the Tavern API does not answer there');
  check((await (await asGm('GET', `/api/worlds/${dim.slug}/addons/web`)).json()).addons.length === 0, 'a new world: no addon code is sent');
  check((await asGm('GET', `/api/worlds/saltreach/tavern/tables`)).status === 200, 'while Saltreach keeps its Tavern');
  await gm.goto(`${base}/w/${dim.slug}/gm/settings`);
  await gm.getByRole('tab', { name: 'Addons' }).click();
  await gm.getByTestId('world-addons').waitFor({ timeout: 15000 });
  const tavernSwitch = gm.getByRole('switch', { name: 'Tavern games in this world' });
  check((await tavernSwitch.getAttribute('aria-checked')) === 'false', 'World settings → Addons: the Tavern is off in Dimvale');
  const dimRes = await gm.evaluate(() => performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname));
  check(!dimRes.some((u) => u.startsWith('/addons/')), 'a page in Dimvale loads no addon code');
  check(!(await gm.locator('a[href$="/gm/tavern"]').count()), 'and the Tavern is not in Dimvale\'s menu');
  await shot(gm, '5-gm-world-addons');
  await tavernSwitch.click();
  await gm.waitForFunction(() => document.querySelector('[role=switch][aria-label="Tavern games in this world"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 15000 });
  await gm.goto(`${base}/w/${dim.slug}/gm/tavern`);
  await gm.getByRole('heading', { name: /tavern/i }).first().waitFor({ timeout: 15000 });
  check(true, 'the GM turned the Tavern on in Dimvale: its page opens there');
  // The admin sees where each addon is, and sends one to worlds.
  await ad.reload();
  await ad.getByTestId('addon-worlds-crew').waitFor({ timeout: 15000 });
  check(/In 1 of 2 worlds/.test(await ad.getByTestId('addon-worlds-crew').innerText()), 'Admin → Addons: Crew is in 1 of 2 worlds');
  // Scroll first: the menu shuts when the page moves, so a click that scrolls to its button would close it again.
  await ad.getByTestId('addon-more-crew').scrollIntoViewIfNeeded();
  await ad.waitForTimeout(300);
  await ad.getByTestId('addon-more-crew').click();
  await ad.getByRole('menuitem', { name: /send to worlds/i }).click();
  await ad.getByTestId('addon-send').waitFor({ timeout: 10000 });
  await ad.getByRole('checkbox', { name: 'Dimvale' }).check();
  await shot(ad, '6-admin-send-to-worlds');
  await ad.getByTestId('addon-send-save').click();
  await ad.waitForFunction(() => /In 2 of 2 worlds/.test(document.querySelector('[data-testid="addon-worlds-crew"]')?.textContent ?? ''), null, { timeout: 15000 });
  const dimList = (await (await asGm('GET', `/api/worlds/${dim.slug}/addons/web`)).json()).addons.map((a) => a.id);
  check(dimList.includes('crew') && dimList.includes('tavern') && !dimList.includes('foundry'), `Dimvale now gets Crew and Tavern, nothing else (${dimList.join(', ')})`);

  // An update for one addon (a rebuilt package with a higher version) installs live.
  const { makePackage, readPackage } = await import(path.join(root, 'librarian/src/core/addons.ts'));
  const cur = readPackage(fs.readFileSync(path.join(split, 'addons', fs.readdirSync(path.join(split, 'addons')).find((n) => n.startsWith('crew-')))));
  const { files: _f, format: _x, ...m } = cur.manifest;
  const newer = m.version.replace(/\d+$/, (x) => String(Number(x) + 1));
  const next = makePackage({ ...m, version: newer }, cur.files);
  const up = await fetch(base + '/api/admin/addons/upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer ' + admin }, body: next });
  const uj = await up.json();
  check(up.ok && uj.addons.find((a) => a.id === 'crew')?.version === newer && uj.addons.find((a) => a.id === 'crew')?.previous === m.version, `one addon updated on its own (Crew ${m.version} → ${newer}), the one before kept`);
  await ad.reload();
  await ad.getByTestId('addon-crew').waitFor({ timeout: 15000 });
  check((await ad.getByTestId('addon-crew').innerText()).includes(newer), 'the Addons page shows the new version');
  await shot(ad, '4-admin-addons-after-update');
} catch (e) {
  problems.push(`stopped: ${e.message}`);
} finally {
  await browser.close();
  srv.kill();
}

if (problems.length) { console.log(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`); process.exit(1); }
console.log('\naddons-split: all good');
