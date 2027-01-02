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
  check(await G.p.getByText('Brin the porter').first().isVisible(), 'the Set up tab lists the companions');
  check(await G.p.getByText('Crypt skeleton').isVisible(), 'and the Foes list');
  await G.p.waitForTimeout(600);
  await G.p.screenshot({ path: path.join(OUT, '7-gm-setup.png'), fullPage: true });
  check(await G.p.getByRole('button', { name: 'Keep as a template' }).isVisible(), 'the dungeon plan offers Keep as a template');
  // 0.7: start a delve from a template: pick, fill in, the XP check, the draft to edit
  await G.p.getByRole('button', { name: 'From a template' }).click();
  await G.p.getByRole('button', { name: /^Tomb/ }).click();
  await G.p.getByLabel('Party level').fill('3');
  await G.p.getByRole('button', { name: 'Make the draft' }).click();
  await G.p.getByLabel('Fight check').waitFor({ timeout: 10000 });
  check(await G.p.getByText(/Fights for 4 heroes of level 3/).isVisible(), 'the template draft shows the XP check');
  check((await G.p.getByLabel('Foes here').count()) >= 5, 'and every room, with its door, contents and foes');
  await G.p.waitForTimeout(400);
  await G.p.screenshot({ path: path.join(OUT, '7b-gm-from-template.png'), fullPage: true });
  await G.p.getByRole('button', { name: 'Cancel' }).last().click();
  // the lists are still there
  await G.p.getByRole('tab', { name: 'Lists' }).click();
  check(await G.p.getByText('Rooms', { exact: true }).isVisible(), 'the Lists tab shows the old Delve page');
  // player ideas: a picture, a foe and an item; the GM takes or leaves them
  const PNG16 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABRElEQVR42mNkwAHs1Qz/o4sdvHWeEV2MkRiN+AxhxKdZd7oknH058zlWQ5iwaf4TwIqiGSaGTS0TuhP/BLAyGLqLYDjd0F0ExRAYYEEXiFpvwsCwHsL2kfOEi295tJ1Bk0GBYRXjcfwGXJ/xgCHMyoKBgYGBYeerTYjwEJNlYGBgYFilj6oewwswzZn6hxg0xGThOFP/ENZYwTDgxqvHOKMQmxyGF5a6nmGI3s3AMP2iHUNl/Ra4eP5ufYZLd54yYE1IyNES9t+SYVngGZTQP7/zDTyAkQPx4K3zjIzImnWnSzJoZihAAgsttMP+W8IDGTlRMSFr1lORZrg+4wGcrztdkiHsvyWKZj0VaZREhhIGl+48Zbic+ZxBk0EB7hKYgZoZChCbp6OFAbbMA0txLBt+Y+WjRCO2LGroLoKSnNH5yIEIAM8reFWiS/rmAAAAAElFTkSuQmCC';
  const il = await api('POST', `${M}/ideas`, jess, { kind: 'look', name: 'Moss cloak', sprite: PNG16 });
  check(il._status === 201, 'a player sends in their own 16 x 16 look');
  check((await api('POST', `${M}/ideas`, jess, { kind: 'look', name: 'Too big', sprite: 'iVBORw0KGgo=' }))._status === 400, 'a picture must be a 16 x 16 PNG');
  const ifoe = await api('POST', `${M}/ideas`, jess, { kind: 'foe', name: 'Bog lantern', hp: 9, ac: 12, hit: 3, damage: '1d6', words: 'bog lantern' });
  const iitem = await api('POST', `${M}/ideas`, jess, { kind: 'item', name: 'Grandfather\'s compass', note: 'Points to the nearest grave' });
  check((await api('POST', `${M}/ideas/${ifoe.id}/approve`, jess, {}))._status === 403, 'only the GM decides on ideas');
  const gi = await api('GET', `${M}/ideas`, gm);
  check(gi.ideas?.filter((x) => x.status === 'pending').length === 3, 'the GM sees the waiting ideas');
  const al = await api('POST', `${M}/ideas/${il.id}/approve`, gm, {});
  check(al.look >= 100 && (await api('GET', `${M}/sprites`, jess)).sprites?.some((x) => x.look === al.look), 'taking a look adds the picture for everyone and puts it on the player');
  const af = await api('POST', `${M}/ideas/${ifoe.id}/approve`, gm, {});
  check(!!af.foe && (await api('GET', `${M}/foes`, gm)).foes?.some((f) => f.name === 'Bog lantern'), 'taking a foe adds it to the Foes list');
  const ai = await api('POST', `${M}/ideas/${iitem.id}/approve`, gm, { owner: 'party' });
  check(!!ai.item, 'taking an item puts it in the party stash');
  const mine = await api('GET', `${M}/ideas`, jess);
  check(mine.ideas?.length === 3 && mine.ideas.every((x) => x.status === 'approved'), 'the player sees what the GM said');

  // a delve from a world page: the draft (here written by hand, no model in the demo) is saved through the Delve routes
  const pg = await api('PUT', `${A}/library/pages`, gm, { path: 'gm/Dungeons/Sunken Belfry', visibility: 'gm', markdown: '# Sunken Belfry\n\nA drowned bell tower. The bell room holds a ghost.' });
  check((await api('GET', `${M}/pages`, gm)).pages?.some((p) => p.title === 'Sunken Belfry'), 'dungeon pages are offered to start from');
  check((await api('POST', `${M}/draft`, jess, { pageId: pg.id }))._status === 403, 'players cannot make delves');
  const draft = { name: 'Sunken Belfry', place: 'The marsh', rooms: [
    { name: 'Flooded nave', notes: 'Knee-deep water.', kind: 'water', loot: ['a tin bell'] },
    { name: 'Rope stair', notes: 'Guess: rotten ropes.', from: 'Flooded nave', kind: 'stairs' },
    { name: 'Bell room', notes: 'The ghost rings it.', from: 'Rope stair', kind: 'lair' }],
    encounters: ['1d4 drowned bell ringers', '1 bell ghost'], signs: ['A far-off toll'],
    traps: [{ name: 'Rotten step', room: 'Rope stair', trigger: 'Climbing', check: 'DEX save DC 12', effect: '1d6 bludgeoning' }],
    foes: [{ name: 'Bell ghost', hp: 22, ac: 11, hit: 4, damage: '2d6', look: 8, words: 'bell ghost ghost' }] };
  const sv = await api('POST', `${M}/draft/save`, gm, { draft, pageId: pg.id });
  const bel = await api('GET', `${A}/delve/d/${sv.runId}`, gm);
  check(bel.rooms?.length === 3 && bel.traps?.length === 1 && /Loot: a tin bell/.test(bel.rooms[0].notes), 'saving makes the delve: rooms, loot notes, traps');
  check((await api('GET', `${A}/codemods/delve-game/state/${sv.runId}`, gm)).rooms?.[bel.rooms.find((r) => r.name === 'Bell room').id]?.kind === 'lair', 'and the plan with room kinds');
  check((await api('GET', `${M}/source/${sv.runId}`, gm)).title === 'Sunken Belfry', 'the delve remembers its page for Refresh');
  const sv2 = await api('POST', `${M}/draft/save`, gm, { draft: { ...draft, rooms: [...draft.rooms, { name: 'Belfry roof', notes: 'Wind.', from: 'Bell room', kind: 'exit' }] }, pageId: pg.id, runId: sv.runId });
  check(sv2.runId === sv.runId && (await api('GET', `${A}/delve/d/${sv.runId}`, gm)).rooms.length === 4, 'refreshing adds the new room to the same delve');
  // 0.7: dungeons from templates: a generated one, a premade one, the XP check, a secret door players can't see, keep as template
  const tl = await api('GET', `${M}/templates`, gm);
  check(tl.templates?.some((t) => t.id === 'five-room') && tl.premade?.some((p) => p.id === 'sunken-crypt'), 'templates and premade dungeons are listed');
  check((await api('GET', `${M}/templates`, jess))._status === 403, 'players cannot see the templates');
  const gen = await api('POST', `${M}/templates/draft`, gm, { id: 'tomb', size: 'medium', level: 3, party: 4, seed: 'e2e' });
  check(gen.draft?.rooms?.length === 7 && gen.check?.rooms?.length >= 2 && gen.check.budget?.moderate === 900, 'a tomb is generated with the XP check (level 3, 4 heroes)');
  const pre = await api('POST', `${M}/templates/draft`, gm, { id: 'sunken-crypt', level: 2, party: 4 });
  const ps = await api('POST', `${M}/draft/save`, gm, { draft: { ...pre.draft, name: 'Crypt from premade' } });
  const pd = await api('GET', `${A}/delve/d/${ps.runId}`, gm);
  const vault = pd.rooms?.find((r) => r.name === 'Drowned vault')?.id;
  const ossu = pd.rooms?.find((r) => r.name === 'Ossuary')?.id;
  const gst = await api('GET', `${M}/state/${ps.runId}`, gm);
  check(gst.rooms?.[vault]?.door === 'secret' && gst.rooms?.[ossu]?.links?.length === 1 && /specter/.test(gst.rooms?.[pd.rooms.find((r) => r.name === 'Bone chapel').id]?.foes ?? ''), 'the premade delve keeps doors, loops and room foes');
  const pvw = await api("GET", `${M}/state/${ps.runId}`, jess);
  check(pvw.rooms?.[vault]?.hidden === true && pvw.rooms?.[vault]?.door === undefined && !Object.values(pvw.rooms ?? {}).some((r) => r.foes || r.content), 'players do not see the secret room, room foes or contents');
  check(Object.values(pvw.rooms ?? {}).every((r) => r.kind === 'room' && (!r.door || !r.from)), 'nor the kind or door of any room before they stand next to it');
  await api('PUT', `${M}/map/${ps.runId}`, gm, { rooms: { [vault]: { open: true } } });
  check((await api('GET', `${M}/state/${ps.runId}`, jess)).rooms?.[vault]?.door === 'secret', 'once found, players see it');
  const kept = await api('POST', `${M}/templates`, gm, { runId: ps.runId, name: 'My crypt', level: 2 });
  check(kept.own?.some((t) => t.name === 'My crypt' && t.rooms === 7), 'the GM keeps a delve as a template');
  const again = await api('POST', `${M}/templates/draft`, gm, { id: kept.id, level: 2 });
  check(again.draft?.rooms?.find((r) => r.name === 'Drowned vault')?.door === 'secret' && again.draft.encounters.length === 5, 'and starts a new one from it');
  check((await api('DELETE', `${M}/templates/${kept.id}`, gm)).own?.length === 0, 'and can remove it');
  // 0.4: a locked door in the plan, initiative for the dive, a turn-based fight kept by the mod
  const ossuary = id('Ossuary');
  await api('PUT', `${M}/map/${dv.id}`, gm, { rooms: { [ossuary]: { lock: 14 } } });
  check((await api('GET', `${M}/state/${dv.id}`, gm)).rooms?.[ossuary]?.lock === 14, 'the GM locks a door (DC 14)');
  const pls = (await api('GET', `${M}/state/${dv.id}`, jess)).rooms?.[ossuary];
  check(pls?.locked === true && pls.lock === undefined, 'players see that it is locked, not the DC');
  await api('PUT', `${M}/map/${dv.id}`, gm, { rooms: { [ossuary]: { open: true } } });
  check((await api('GET', `${M}/state/${dv.id}`, gm)).rooms?.[ossuary]?.open === true, 'an opened door stays open');
  const party0 = await api('GET', `${M}/party/${dv.id}`, gm);
  const jessId = party0.heroes.find((h) => h.name.startsWith('Jess'))?.id;
  const ini = await api('PUT', `${M}/party/${dv.id}`, gm, { init: { [jessId]: 19 } });
  check(ini.init?.[jessId] === 19, 'initiative is kept for the whole dive');
  const uiFight = (await api('GET', `${M}/fight/${dv.id}`, gm)).fight;
  console.log(`  (a fight the GM's game started from an encounter card: ${uiFight ? uiFight.units.length + ' fighters, round ' + uiFight.round : 'none'})`);
  if (uiFight) await api('POST', `${M}/fight/${dv.id}/end`, gm, {});
  const fs = await api('POST', `${M}/fight/${dv.id}`, gm, { foes: [{ name: 'Crypt skeleton', hp: 13, ac: 13, hit: 4, damage: '1d6+2', look: 19 }], ai: true });
  check(fs._status === 201 && fs.fight?.units?.some((u) => u.ref === jessId && u.init === 19), 'a turn-based fight starts with the dive initiative');
  check((await api('GET', `${A}/live/combat`, gm)).combatants?.some((c) => /Crypt skeleton/.test(c.name)), 'the fight shows in the Combat tracker');
  const pf = await api('GET', `${M}/fight/${dv.id}`, jess);
  check(pf.fight?.units?.find((u) => u.side === 'foe')?.opts === undefined, "players do not get the foes' numbers");
  check(pf.fight?.units?.filter((u) => u.side === 'foe').every((u) => !('hp' in u) && !('max' in u) && u.health >= 0) && fs.fight.units.find((u) => u.side === 'foe').hp > 0, "nor their hit points: only how hurt they look");
  const jfx = (await api('GET', `${M}/state/${dv.id}`, jess)).fx;
  check(!jfx?.foes?.some((f) => 'hp' in f) && !jfx?.heroes?.some((h) => 'hp' in h && h.id !== jessId), 'nor in the quick fight they replay');
  const other = pf.fight.units.find((u) => u.kind === 'pc' && u.ref !== jessId);
  check(['hp', 'max', 'ac', 'opts', 'spells', 'slots', 'potions', 'init'].filter((k) => k in other).join() === 'init' && pf.fight.units.find((u) => u.ref === jessId)?.hp > 0, "nor the other heroes' numbers: her own hero's only");
  check(pf.fight.log.every((l) => l.total === undefined || l.unit === `h-${jessId}`) && !('start' in pf.fight), "nor anyone else's roll totals");
  check((await api('POST', `${M}/fight/${dv.id}/act`, jess, { unit: other.id, end: true }))._status === 403, "a player cannot run someone else's hero");
  const fe = await api('POST', `${M}/fight/${dv.id}/end`, gm, {});
  check(Array.isArray(fe.result?.heroes) && (await api('GET', `${M}/fight/${dv.id}`, gm)).fight === null, 'the GM ends it: hit points come back for the Apply card');
  check(!(await api('GET', `${A}/live/combat`, gm)).combatants?.some((c) => /Crypt skeleton/.test(c.name)), 'and the Combat tracker is cleared');

  // 0.5: spells and slots from the sheet, conditions both ways, the Combat tracker's turn, death saves
  const modsPut = await api('PUT', `${A}/sheet/me/modules`, jess, { modules: [
    { id: 'character', type: 'character', title: 'Character', wide: true, private: false, collapsed: false, data: { source: 'dndbeyond', name: 'Jessamine', level: 5, prof: 3, ac: 16, abilities: { str: 10, dex: 12, con: 14, int: 10, wis: 16, cha: 10 }, saves: ['wis', 'con'], spellDc: 14, spellAttack: 6, castingAbility: 'wis', spells: [{ name: 'Bless', level: 1 }, { name: 'Hold Person', level: 2 }, { name: 'Guiding Bolt', level: 1 }, { name: 'Sacred Flame', level: 0 }], skills: [{ name: 'Medicine' }], hp: { max: 30, now: 30, temp: 0 } } },
    { id: 'counters', type: 'counters', title: 'Counters', wide: false, private: false, collapsed: false, data: { entries: [{ label: 'Spell slots L1', value: 4, max: 4 }, { label: 'Spell slots L2', value: 3, max: 3 }] } },
  ] });
  check(modsPut._status === 200, 'a player sheet with spells and slot counters');
  await api('POST', `${A}/sheet/${jessId}/vitals`, gm, { conditions: ['Poisoned', 'Exhaustion 1'] });
  const ph = (await api('GET', `${M}/party/${dv.id}`, gm)).heroes.find((h) => h.id === jessId);
  console.log('  (hero:', JSON.stringify({ spells: ph?.spells?.map((x) => x.key), slots: ph?.slots, dc: ph?.spellDc, saves: ph?.saves }), ')');
  check(ph?.spells?.length === 3 && ph.slots?.[2] === 3 && ph.spellDc === 14 && ph.saves?.wis === 6, 'the GM gets her spells the board knows, slots left and saves');
  check(JSON.stringify(ph?.conditions) === '["poisoned"]', 'her sheet conditions the board plays come in (exhaustion stays on the sheet)');
  const f5 = await api('POST', `${M}/fight/${dv.id}`, gm, { foes: [{ name: 'Crypt skeleton', hp: 40, ac: 13, hit: 4, damage: '1d6+2', look: 19 }, { name: 'Wolf', hp: 30, ac: 13, hit: 4, damage: '2d4+2', look: 14, rider: { cond: 'prone', save: 'str', dc: 11 } }], ai: false });
  check(f5._status === 201, 'a fight with foes that do more than hit');
  const trackerNow = async () => { const t = await api('GET', `${A}/live/combat`, gm); return { t, cur: t.combatants?.[t.turn]?.name }; };
  let tk = await trackerNow();
  check(tk.t.combatants?.find((c) => c.account_id === jessId)?.effects?.some((e) => e.name === 'Poisoned'), 'the tracker shows her conditions as effects');
  const curName = () => api('GET', `${M}/fight/${dv.id}`, gm).then((x) => { const fx = x.fight; return fx.units.find((u) => u.id === fx.order[fx.turn]); });
  let cu = await curName();
  check(tk.cur && cu && tk.cur.startsWith(cu.name.split(' ')[0]), `the tracker's turn is the board's (${tk.cur})`);
  for (let i = 0; i < 8 && cu.ref !== jessId; i++) { await api('POST', `${M}/fight/${dv.id}/act`, gm, { unit: cu.id, end: true }); cu = await curName(); }
  const skel = f5.fight.units.find((u) => /skeleton/i.test(u.name));
  const cast = await api('POST', `${M}/fight/${dv.id}/act`, jess, { unit: cu.id, cast: { spell: 'hold person', target: skel.id } });
  const me5 = cast.fight?.units?.find((u) => u.ref === jessId);
  check(cast.fight?.log?.some((l) => l.kind === 'cast' && l.with === 'Hold Person' && l.level === 2) && me5?.slots?.[2] === 2, 'she casts Hold Person from her sheet with a level 2 slot');
  check(cast.fight?.log?.some((l) => l.kind === 'save' && l.unit === skel.id && l.total === undefined) && (await api('GET', `${M}/fight/${dv.id}`, gm)).fight?.log?.some((l) => l.kind === 'save' && l.unit === skel.id && l.dc === 14), 'the skeleton saves against her spell save DC; she does not see its roll');
  cu = await curName(); // the GM's game looks: the tracker catches up with a player's move
  tk = await trackerNow();
  console.log('  (after her turn: tracker', tk.cur, tk.t.turn, tk.t.combatants?.map((c) => c.name).join('/'), '; board', cu.name, ')');
  check(tk.cur && tk.cur.startsWith(cu.name.split(' ')[0]), "after her turn the tracker's turn moved with the board");
  const before5 = cu.id;
  await api('POST', `${A}/live/combat/next`, gm, {});
  cu = await curName();
  check(cu.id !== before5, "the Combat page's Next ends the board's turn too");
  const wolf = f5.fight.units.find((u) => u.name === 'Wolf');
  const cd = await api('POST', `${M}/fight/${dv.id}/cond`, gm, { unit: wolf.id, name: 'restrained', rounds: 2 });
  check(cd.fight?.units?.find((u) => u.id === wolf.id)?.conds?.some((c) => c.name === 'restrained'), 'the GM puts a condition on the wolf');
  check((await api('POST', `${M}/fight/${dv.id}/cond`, jess, { unit: wolf.id, name: 'prone' }))._status === 403, 'players cannot');
  tk = await trackerNow();
  check(tk.t.combatants?.find((c) => /Wolf/.test(c.name))?.effects?.some((e) => e.name === 'Restrained' && e.rounds === 2), 'it shows on the Combat page with its rounds');
  // two windows end it at the same moment: one of them gets the result, so there is one Apply card
  const both = await Promise.all([0, 1].map(() => api('POST', `${M}/fight/${dv.id}/end`, gm, {})));
  check(both.filter((x) => x.result).length === 1, 'a fight ends once, even from two windows');
  const end5 = both.find((x) => x.result);
  const r5 = end5.result?.heroes?.find((h) => h.id === jessId);
  check(r5?.spent?.['2'] === 1 && JSON.stringify(r5.sheetConds) === '["poisoned"]', 'the result has the slot she spent and her sheet conditions');
  const ap5 = { run: dv.id, fight: end5.result?.fight, spent: r5.spent, remove: ['poisoned'], add: ['prone'] };
  const ap = await api('POST', `${M}/apply/${jessId}`, gm, ap5);
  check((await api('POST', `${M}/apply/${jessId}`, gm, ap5)).already === true, 'a second Apply of the same fight changes nothing');
  check(ap.slots?.length === 1 && ap.conditions?.includes('Prone') && !ap.conditions.includes('Poisoned') && ap.conditions.includes('Exhaustion 1'), 'Apply: the slot comes off her counters, conditions change, exhaustion stays');
  check((await api('POST', `${M}/apply/${jessId}`, jess, { spent: { 1: 1 } }))._status === 403, 'only the GM applies');
  // death saves: she comes in at 0 HP and rolls on her turn
  await api('POST', `${A}/sheet/${jessId}/vitals`, gm, { hp: 0 });
  const f6 = await api('POST', `${M}/fight/${dv.id}`, gm, { foes: [{ name: 'Giant rat', hp: 7, ac: 12, hit: 4, damage: '1d4+2', look: 0 }], ai: false });
  const dj = f6.fight?.units?.find((u) => u.ref === jessId);
  check(dj?.down && dj.ds?.s === 0 && dj.ds.f === 0, 'a hero at 0 HP is dying, with death saves');
  cu = await curName();
  for (let i = 0; i < 8 && cu.ref !== jessId; i++) { await api('POST', `${M}/fight/${dv.id}/act`, gm, { unit: cu.id, end: true }); cu = await curName(); }
  check((await api('POST', `${M}/fight/${dv.id}/act`, jess, { unit: cu.id, end: true }))._status === 400, 'a dying hero cannot just end the turn');
  const ds = await api('POST', `${M}/fight/${dv.id}/act`, jess, { unit: cu.id, deathSave: true });
  check(ds.fight?.log?.some((l) => (l.kind === 'deathsave' || l.kind === 'rise') && l.unit === cu.id), 'she rolls her death save');
  await api('POST', `${M}/fight/${dv.id}/end`, gm, {});
  await api('POST', `${A}/sheet/${jessId}/vitals`, gm, { hp: 30, conditions: [] });

  // 0.6: a world that casts with mana (the MANA house rule): the spell book's spells and pool, Apply takes mana off
  await api('PATCH', `${A}/settings`, gm, { spellMana: true });
  await api('PUT', `${A}/spells/characters/${jessId}`, gm, { manaMax: 12, mana: 12 });
  const kn = await api('POST', `${A}/spells/characters/${jessId}/known`, gm, { spell: 'Magic Missile' });
  check(kn.ok === true, 'the GM gives her Magic Missile in the spell book');
  const pm = (await api('GET', `${M}/party/${dv.id}`, gm)).heroes.find((h) => h.id === jessId);
  console.log('  (mana hero:', JSON.stringify({ spells: pm?.spells?.map((x) => `${x.key}:${x.mana}`), mana: pm?.mana, slots: pm?.slots }), ')');
  check(pm?.mana?.now === 12 && pm.mana.max === 12 && JSON.stringify(pm.slots) === '{}', 'in a mana world she casts from her pool, not slots');
  check(pm?.spells?.find((x) => x.key === 'magic missile')?.mana === 2, 'a spell-book spell joins her sheet spells, with its mana cost');
  check((await api('GET', `${M}/party/${dv.id}`, jess)).heroes.find((h) => h.id === jessId)?.mana?.now === 12, 'she sees her own pool');
  const f7 = await api('POST', `${M}/fight/${dv.id}`, gm, { foes: [{ name: 'Giant rat', hp: 30, ac: 12, hit: 4, damage: '1d4+2', look: 0 }], ai: false });
  const rat7 = f7.fight.units.find((u) => u.side === 'foe');
  cu = await curName();
  for (let i = 0; i < 8 && cu.ref !== jessId; i++) { await api('POST', `${M}/fight/${dv.id}/act`, gm, { unit: cu.id, end: true }); cu = await curName(); }
  const mm = await api('POST', `${M}/fight/${dv.id}/act`, jess, { unit: cu.id, cast: { spell: 'magic missile', target: rat7.id } });
  check(mm.fight?.log?.some((l) => l.kind === 'cast' && l.with === 'Magic Missile' && l.mana === 2) && mm.fight.units.find((u) => u.ref === jessId)?.mana?.now === 10, 'Magic Missile costs her 2 mana');
  // 0.8: a health check uses her turn; only a good Insight roll gives her the rat's hit points
  cu = await curName();
  for (let i = 0; i < 8 && cu.ref !== jessId; i++) { await api('POST', `${M}/fight/${dv.id}/act`, gm, { unit: cu.id, end: true }); cu = await curName(); }
  const hc = await api('POST', `${M}/fight/${dv.id}/act`, jess, { unit: cu.id, insight: { target: rat7.id } });
  const roll = hc.fight?.log?.filter((l) => l.kind === 'insight').at(-1);
  const ratSeen = hc.fight?.units?.find((u) => u.id === rat7.id);
  check(roll && roll.ok === (roll.total >= 12) && ('hp' in ratSeen) === roll.ok && !('ac' in ratSeen), `her health check (${roll?.total}) ${roll?.ok ? 'shows' : 'does not show'} the rat's hit points`);
  check((await curName()).id !== cu.id, 'and it uses her turn');
  const r7 = (await api('POST', `${M}/fight/${dv.id}/end`, gm, {})).result?.heroes?.find((h) => h.id === jessId);
  check(r7?.spent?.mana === 2, 'the result has the mana she spent');
  const ap7 = await api('POST', `${M}/apply/${jessId}`, gm, { spent: r7.spent });
  const sc = await api('GET', `${A}/spells/characters/${jessId}`, gm);
  check(ap7.mana === 10 && sc.mana?.now === 10, 'Apply takes it off her spell book pool');
  const lg = await api('GET', `${A}/spells/log?accountId=${jessId}`, gm);
  check(JSON.stringify(lg).includes('Lantern Deep'), 'and the spells log says so');
  await api('PATCH', `${A}/settings`, gm, { spellMana: false });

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
