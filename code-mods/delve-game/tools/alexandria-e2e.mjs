// End-to-end check on a real Alexandria: installs this mod into a fresh demo server, opens the Delve page as the Game
// Master and as a player, walks the party, answers a trap card and checks that both views and the Delve log agree.
// Writes screenshots to <out>.
//
//   node --experimental-strip-types code-mods/delve-game/tools/alexandria-e2e.mjs [alexandria checkout, default: this one] [out]
//   (web/dist built first: npm run build)
//
// Needs Playwright with Chromium. Alexandria's demo world (librarian/scripts/demo.ts) supplies the GM and players.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const ALX = path.resolve(process.argv[2] || path.join(path.dirname(new URL(import.meta.url).pathname), '../../..'));
const OUT = path.resolve(process.argv[3] || '/tmp/delve-game-shots');
const HERE = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
fs.mkdirSync(OUT, { recursive: true });
const require = createRequire(path.join(ALX, 'web', 'package.json'));
const { chromium } = require('playwright');
const { folderHash } = await import(pathToFileURL(path.join(ALX, 'librarian/src/core/codemods.ts')).href);

// the mod, installed as Alexandria's admin would: a folder in the code mods folder, approved for its exact files
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'delve-game-'));
const mods = path.join(tmp, 'code-mods');
const dest = path.join(mods, 'delve-game');
for (const f of ['codemod.json', 'alexandria', 'web', 'README.md', 'game']) if (fs.existsSync(path.join(HERE, f))) fs.cpSync(path.join(HERE, f), path.join(dest, f), { recursive: true, filter: (src) => !src.includes(`${path.sep}.godot`) });
fs.writeFileSync(path.join(mods, 'approved.json'), JSON.stringify({ 'delve-game': folderHash(dest) }));

const PORT = 19911, base = `http://127.0.0.1:${PORT}`, A = '/api/worlds/saltreach';
const srv = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'librarian/scripts/demo.ts', '--port', String(PORT), '--data', path.join(tmp, 'data'), '--web', path.join(ALX, 'web/dist')], { cwd: ALX, env: { ...process.env, ALX_CODE_MODS_DIR: mods }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 300 && !log.includes('Alexandria demo is running'); i++) await new Promise((r) => setTimeout(r, 200));
if (!log.includes('Alexandria demo is running')) { console.log(log); srv.kill(); process.exit(1); }

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return Object.assign(j, { _status: r.status });
};
const login = async (u, p) => (await api('POST', '/api/auth/login', undefined, { username: u, password: p })).token;
const dsf = Number(process.env.DSF || 1);

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const gm = await login('gm', 'game master 123'), jess = await login('jess', 'player pass 123');
  const info = await api('GET', `${A}/codemods/delve-game/info`, gm);
  check(info.built === true, 'the mod is loaded and the game is built');
  const page = await fetch(`${base}/codemod-games/delve-game/index.html`);
  check(page.ok && page.headers.get('x-frame-options') === 'SAMEORIGIN', 'the game page is served and may sit in a frame here');
  const wasm = await fetch(`${base}/codemod-games/delve-game/index.wasm`, { headers: { 'Accept-Encoding': 'gzip' } });
  check(wasm.headers.get('content-type') === 'application/wasm', 'the engine is served as wasm');
  const outside = await (await fetch(`${base}/codemod-games/delve-game/..%2fcodemod.json`)).text();
  check(!outside.includes('"entry"'), 'no files outside the build');

  // a delve like the one in the Delve page's screenshot, with more rooms
  await api('POST', `${A}/tables/t`, gm, { name: 'Crypt wanderers', die: 'd4', rows: [{ min: 1, max: 4, text: 'Skeletons, `1d4+2` of them' }] });
  const dv = await api('POST', `${A}/delve/d`, gm, { name: 'The Sunken Crypt', place: 'Under the old abbey', encounterTable: 'Crypt wanderers', checkEvery: 2 });
  await api('POST', `${A}/delve/d/${dv.id}/lights`, jess, { kind: 'torch', label: "Jessamine's torch" });
  await api('POST', `${A}/delve/d/${dv.id}/lights`, gm, { kind: 'lantern', label: "Tomas's lantern" });
  const names = [['Gatehouse', 'Rusted portcullis'], ['Bone hall', 'Skulls in niches'], ['Flooded well room', 'Knee-deep black water'], ['Chapel of hours', 'A bell that rings by itself'], ['Ossuary', 'The lich hides here'], ['Collapsed stair', 'Down to level 2'], ["Embalmer's den", 'Jars and a locked chest']];
  let rooms = [];
  for (const [name, notes] of names) rooms = (await api('POST', `${A}/delve/d/${dv.id}/rooms`, gm, { name, notes })).rooms;
  const id = (n) => rooms.find((r) => r.name === n).id;
  await api('POST', `${A}/delve/d/${dv.id}/traps`, gm, { name: 'Scything blade', trigger: 'The third flagstone', check: 'DEX save DC 14', effect: '2d10 slashing', roomId: id('Bone hall') });
  await api('POST', `${A}/delve/d/${dv.id}/rooms/${id('Gatehouse')}/enter`, gm, {});
  await api('PATCH', `${A}/delve/d/${dv.id}/rooms/${id('Gatehouse')}`, gm, { state: 'cleared' });
  const put = await api('PUT', `${A}/codemods/delve-game/state/${dv.id}`, gm, { atRoom: id('Gatehouse') });
  check(put.atRoom === id('Gatehouse') && put.order.length === 7, 'the mod keeps where the party stands');
  check((await api('PUT', `${A}/codemods/delve-game/state/${dv.id}`, jess, { atRoom: id('Ossuary') }))._status === 403, 'players cannot move the party');
  check((await api('PUT', `${A}/codemods/delve-game/state/${dv.id}`, gm, { atRoom: 'drm_nope' }))._status === 400, 'only this delve\'s rooms');
  const pst = await api('GET', `${A}/codemods/delve-game/state/${dv.id}`, jess);
  check(pst.order.length === 7 && !JSON.stringify(pst).includes('lich'), 'players get the room order, never names or notes');

  // 0.2: the dungeon plan, the party, looks, votes, foes, companions
  const M = `${A}/codemods/delve-game`;
  const plan = await api('PUT', `${M}/map/${dv.id}`, gm, { rooms: { [id('Chapel of hours')]: { from: id('Bone hall'), kind: 'shrine' }, [id('Collapsed stair')]: { from: id('Ossuary'), kind: 'stairs' }, [id("Embalmer's den")]: { from: id('Ossuary'), kind: 'treasure' } } });
  check(plan.rooms?.[id('Chapel of hours')]?.kind === 'shrine', 'the GM plans the dungeon: which room opens off which, room kinds');
  check((await api('PUT', `${M}/map/${dv.id}`, gm, { rooms: { [id('Bone hall')]: { from: id('Chapel of hours') } } }))._status === 400, 'a plan cannot loop');
  check((await api('PUT', `${M}/map/${dv.id}`, jess, { rooms: {} }))._status === 403, 'players do not plan the dungeon');
  const gp = await api('GET', `${M}/party/${dv.id}`, gm);
  check(gp.heroes?.length >= 2 && gp.heroes.every((h) => h.attack && h.ac), 'the GM gets every player\'s fight stats from their sheet');
  const jp = await api('GET', `${M}/party/${dv.id}`, jess);
  check(jp.heroes?.some((h) => h.mine && h.attack) && jp.heroes.filter((h) => !h.mine).every((h) => h.hp === undefined), 'a player gets their own stats, not the others\'');
  check((await api('PUT', `${M}/looks/me`, jess, { look: 21 })).look === 21, 'a player picks their look');
  check((await api('PUT', `${M}/looks/${gp.heroes.find((h) => !h.mine && h.id !== jp.heroes.find((x) => x.mine).id)?.id}`, jess, { look: 3 }))._status === 403, 'but not someone else\'s');
  const vt = await api('POST', `${M}/vote/${dv.id}`, jess, { room: id('Bone hall') });
  check(vt.votes?.[id('Bone hall')]?.length === 1, 'a player votes for where to go');
  check((await api('POST', `${M}/vote/${dv.id}`, gm, { room: id('Bone hall') }))._status === 403, 'the GM moves, players vote');
  const nf = await api('POST', `${M}/foes`, gm, { name: 'Crypt skeleton', look: 19, hp: 13, ac: 13, hit: 4, damage: '1d6+2', words: 'skeleton skeletons' });
  check(nf._status === 201, 'the GM adds their own foe');
  check((await api('GET', `${M}/foes`, jess))._status === 403, 'players do not see the Foes list');
  check((await api('POST', `${M}/foes`, gm, { name: 'Bad', damage: 'lots' }))._status === 400, 'foe damage must be dice');
  const np = await api('PUT', `${M}/party/${dv.id}`, gm, { npcs: [{ name: 'Brin the porter', look: 14, hp: 11, maxHp: 11, ac: 12, hit: 3, damage: '1d6+1' }] });
  check(np.heroes?.some((h) => h.kind === 'npc' && h.name === 'Brin the porter'), 'the GM adds a companion to the party');

  const open = async (user, pass, tag) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: dsf });
    const p = await ctx.newPage();
    p.on('console', (m) => { if ((process.env.VERBOSE || m.type() === 'error') && !/favicon|40[34]/.test(m.text())) console.log(`  [${tag} console]`, m.text().slice(0, 200)); });
    if (process.env.VERBOSE) p.on('requestfinished', async (r) => { if (r.url().includes('/api/')) console.log(`  [${tag} req]`, r.method(), r.url().replace(base, ''), (await r.response())?.status()); });
    if (process.env.VERBOSE) p.on('requestfailed', (r) => console.log(`  [${tag} failed]`, r.method(), r.url().replace(base, ''), r.failure()?.errorText));
    await p.goto(base + '/login');
    await p.getByLabel(/username/i).fill(user);
    await p.getByLabel(/password/i).fill(pass);
    await p.getByRole('button', { name: /sign in|log in/i }).click();
    await p.waitForURL(/\/w\/saltreach/, { timeout: 15000 });
    await p.goto(base + (tag === 'gm' ? '/w/saltreach/gm/delve' : '/w/saltreach/delve'));
    const frame = p.frameLocator('iframe[title="Delve game view"]');
    await p.waitForSelector('iframe[title="Delve game view"]', { timeout: 15000 });
    const handle = await p.$('iframe[title="Delve game view"]');
    const f = await handle.contentFrame();
    let view = null;
    for (let i = 0; i < 120 && !view; i++) { await p.waitForTimeout(250); view = await f.evaluate(() => window.delveGameView ? JSON.parse(window.delveGameView) : null).catch(() => null); }
    return { ctx, p, f, frame, handle, view: async () => f.evaluate(() => window.delveGameView ? JSON.parse(window.delveGameView) : null) };
  };
  const clickAt = async (g, xy) => {
    const box = await g.handle.boundingBox();
    await g.p.mouse.click(box.x + box.width * xy[0], box.y + box.height * xy[1]);
  };
  const waitIdle = async (g, ms = 20000) => {
    await g.p.waitForTimeout(1200); // the game publishes its state twice a second: let a click start first
    for (let i = 0; i < ms / 250; i++) { const v = await g.view(); if (v && !v.busy) return v; if (v?.card) return v; await g.p.waitForTimeout(250); } return g.view(); };

  const G = await open('gm', 'game master 123', 'gm');
  let v = await G.view();
  check(!!v && v.at === id('Gatehouse'), 'the GM\'s game shows the party in the Gatehouse');
  check(!!v && Object.keys(v.rooms).length === 7, 'the GM sees every room on the map');
  await G.p.waitForTimeout(1500);
  await G.p.screenshot({ path: path.join(OUT, '1-gm-delve-game.png') });

  const P = await open('jess', 'player pass 123', 'player');
  let pv = await P.view();
  check(!!pv && Object.keys(pv.rooms).length === 1, 'the player sees only the room the party found');
  check(!!pv && pv.search === undefined && Array.isArray(pv.torch), 'players get the torch button, not the GM\'s');
  check(!!pv && Array.isArray(pv.look) && pv.loot === undefined, 'players get the look button, not loot');
  await clickAt(P, pv.look);
  await P.p.waitForTimeout(900);
  await P.p.screenshot({ path: path.join(OUT, '1c-player-look-picker.png') });
  await clickAt(P, pv.look);

  // the GM walks the party into the Bone hall: a turn passes, the trap card comes up, the GM springs it
  const turns0 = v.turns;
  await clickAt(G, v.map); // the whole dungeon, so every room is on screen
  await G.p.waitForTimeout(1200);
  v = await G.view();
  await G.p.screenshot({ path: path.join(OUT, '1b-gm-map.png') });
  await clickAt(G, v.rooms[id('Bone hall')]);
  v = await waitIdle(G);
  for (let i = 0; i < 6 && v?.card; i++) {
    await G.p.screenshot({ path: path.join(OUT, `2-gm-card-${i + 1}.png`) });
    await clickAt(G, v.cardButtons[0]);
    await G.p.waitForTimeout(400);
    v = await waitIdle(G, 30000);
  }
  const run = await api('GET', `${A}/delve/d/${dv.id}`, gm);
  check(run.turns > turns0, 'walking took a Delve turn on the world clock');
  check(run.rooms.find((r) => r.id === id('Bone hall')).state !== 'unexplored', 'the room is explored in Alexandria');
  check(run.traps[0].sprung, 'the trap was sprung from the game');
  check((await api('GET', `${A}/codemods/delve-game/state/${dv.id}`, gm)).atRoom === id('Bone hall'), 'the mod knows the party moved');
  await G.p.waitForTimeout(800);
  await G.p.screenshot({ path: path.join(OUT, '3-gm-after-walk.png') });

  // the player's game follows on its own
  for (let i = 0; i < 40; i++) { pv = await P.view(); if (pv?.at === id('Bone hall') && !pv.busy) break; await P.p.waitForTimeout(250); }
  check(pv?.at === id('Bone hall'), 'the player\'s view walked the party there too');
  check(Object.keys(pv.rooms).length === 2, 'the player now sees the Bone hall as well');
  await P.p.waitForTimeout(800);
  await P.p.screenshot({ path: path.join(OUT, '4-player-delve-game.png') });

  // rest by the campfire (back to the close view)
  v = await G.view();
  await clickAt(G, v.map);
  await G.p.waitForTimeout(800);
  v = await G.view();
  await clickAt(G, v.rest);
  await G.p.waitForTimeout(700);
  await G.p.screenshot({ path: path.join(OUT, '5-gm-rest.png') });
  v = await waitIdle(G);
  for (let i = 0; i < 6 && v?.card; i++) { await G.p.screenshot({ path: path.join(OUT, `6-gm-rest-card-${i + 1}.png`) }); await clickAt(G, v.cardButtons[0]); await G.p.waitForTimeout(3000); await G.p.screenshot({ path: path.join(OUT, `6-gm-fight-${i + 1}.png`) }); v = await waitIdle(G, 30000); }
  const run2 = await api('GET', `${A}/delve/d/${dv.id}`, gm);
  check(run2.turns >= run.turns + 6, 'resting took six turns');

  const log = (await api('GET', `${A}/delve/d/${dv.id}`, gm)).log.map((l) => l.text).join('\n');
  console.log('  (quick fight in the log: ' + /Quick fight/.test(log) + ')');

  // the GM's set-up page
  await G.p.getByRole('tab', { name: 'Set up the game' }).click();
  await G.p.getByText('Who is diving').waitFor({ timeout: 10000 });
  check(await G.p.getByText('Brin the porter').isVisible(), 'the Set up tab lists the companions');
  check(await G.p.getByText('Crypt skeleton').isVisible(), 'and the Foes list');
  await G.p.waitForTimeout(600);
  await G.p.screenshot({ path: path.join(OUT, '7-gm-setup.png'), fullPage: true });
  // the lists are still there
  await G.p.getByRole('tab', { name: 'Lists' }).click();
  check(await G.p.getByText('Rooms', { exact: true }).isVisible(), 'the Lists tab shows the old Delve page');
  await G.ctx.close();
  await P.ctx.close();
} catch (e) {
  console.log(e);
  failures++;
} finally {
  await browser.close();
  srv.kill();
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
