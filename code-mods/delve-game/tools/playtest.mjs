// Play this version of Lantern Deep without touching a real server: a throwaway Alexandria demo (made-up world
// "Saltreach", fake models, its own data folder wiped on every start) with this mod installed and approved, a delve
// ready to dive, and the players' sheets filled in so death saves, conditions, spells and turn order can be tried.
//
//   npm ci && npm --prefix web ci && npm run build      (once, from the Alexandria checkout)
//   node --experimental-strip-types code-mods/delve-game/tools/playtest.mjs [--port 8495] [--mana]
//
// --mana turns the MANA house rule on (heroes cast from a mana pool instead of spell slots).
// It listens on every network address of this machine, so other devices on the LAN can join as players.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def; };
const MANA = process.argv.includes('--mana');
const PORT = Number(arg('port', '8495'));
const INNER = PORT + 10; // the demo itself, on this machine only; PORT passes it on to the LAN
const HERE = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ALX = path.resolve(HERE, '../..');
if (!fs.existsSync(path.join(ALX, 'web/dist/index.html'))) { console.error('Build the web app first: npm --prefix web ci && npm run build'); process.exit(1); }
if (!fs.existsSync(path.join(HERE, 'web/index.wasm'))) { console.error('The game build is missing: code-mods/delve-game/web/index.wasm'); process.exit(1); }
const { folderHash } = await import(pathToFileURL(path.join(ALX, 'librarian/src/core/codemods.ts')).href);

// the mod as Alexandria's admin installs it: a folder in the code mods folder, approved for its exact files
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lantern-playtest-'));
const mods = path.join(tmp, 'code-mods');
const dest = path.join(mods, 'delve-game');
for (const f of ['codemod.json', 'alexandria', 'web', 'README.md', 'game']) if (fs.existsSync(path.join(HERE, f))) fs.cpSync(path.join(HERE, f), path.join(dest, f), { recursive: true, filter: (src) => !src.includes(`${path.sep}.godot`) });
fs.writeFileSync(path.join(mods, 'approved.json'), JSON.stringify({ 'delve-game': folderHash(dest) }));

console.log('Starting a throwaway Alexandria with Lantern Deep (about a minute)...');
const srv = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'librarian/scripts/demo.ts', '--port', String(INNER), '--models-port', String(INNER + 1), '--data', path.join(tmp, 'data'), '--web', path.join(ALX, 'web/dist')],
  { cwd: ALX, env: { ...process.env, ALX_CODE_MODS_DIR: mods }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });
const stop = () => { srv.kill(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (let i = 0; i < 900 && !log.includes('Alexandria demo is running'); i++) await new Promise((r) => setTimeout(r, 200));
if (!log.includes('Alexandria demo is running')) { console.log(log); srv.kill(); process.exit(1); }

const base = `http://127.0.0.1:${INNER}`, A = '/api/worlds/saltreach', M = `${A}/codemods/delve-game`;
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) console.log(`  (setup: ${method} ${url} -> ${r.status} ${j?.error ?? ''})`);
  return j;
};
const login = async (u, p) => (await api('POST', '/api/auth/login', undefined, { username: u, password: p })).token;
const gm = await login('gm', 'game master 123');
const pl = { jess: await login('jess', 'player pass 123'), tom: await login('tom', 'player pass 123'), ana: await login('ana', 'player pass 123') };

// a delve to dive: seven rooms, a plan with a locked door, a trap, wandering skeletons
await api('POST', `${A}/tables/t`, gm, { name: 'Crypt wanderers', die: 'd4', rows: [{ min: 1, max: 4, text: 'Skeletons, `1d4+2` of them' }] });
const dv = await api('POST', `${A}/delve/d`, gm, { name: 'The Sunken Crypt', place: 'Under the old abbey', encounterTable: 'Crypt wanderers', checkEvery: 2 });
await api('POST', `${A}/delve/d/${dv.id}/lights`, gm, { kind: 'lantern', label: 'The party lantern' });
let rooms = [];
for (const [name, notes] of [['Gatehouse', 'Rusted portcullis'], ['Bone hall', 'Skulls in niches'], ['Flooded well room', 'Knee-deep black water'], ['Chapel of hours', 'A bell that rings by itself'], ['Ossuary', 'The crypt lord waits here'], ['Collapsed stair', 'Down to level 2'], ["Embalmer's den", 'Jars, a locked chest']]) {
  rooms = (await api('POST', `${A}/delve/d/${dv.id}/rooms`, gm, { name, notes })).rooms ?? rooms;
}
const id = (n) => rooms.find((r) => r.name === n)?.id;
await api('POST', `${A}/delve/d/${dv.id}/traps`, gm, { name: 'Scything blade', trigger: 'The third flagstone', check: 'DEX save DC 14', effect: '2d10 slashing', roomId: id('Bone hall') });
await api('PUT', `${M}/map/${dv.id}`, gm, { rooms: {
  [id('Bone hall')]: { from: id('Gatehouse') }, [id('Flooded well room')]: { from: id('Gatehouse'), kind: 'water', content: 'foes', foes: '2 skeletons' }, [id('Chapel of hours')]: { from: id('Bone hall'), kind: 'shrine' },
  [id('Ossuary')]: { from: id('Chapel of hours'), kind: 'lair', lock: 13 }, [id('Collapsed stair')]: { from: id('Ossuary'), kind: 'stairs' }, [id("Embalmer's den")]: { from: id('Ossuary'), kind: 'treasure' },
} });
await api('POST', `${A}/delve/d/${dv.id}/rooms/${id('Gatehouse')}/enter`, gm, {});
await api('PUT', `${M}/state/${dv.id}`, gm, { atRoom: id('Gatehouse') });
await api('POST', `${M}/foes`, gm, { name: 'Crypt skeleton', look: 19, hp: 13, ac: 13, hit: 4, damage: '1d6+2', words: 'skeleton skeletons' });

// the players' sheets, as a D&D Beyond import leaves them: a cleric with spells and slot counters, a fighter, a rogue
const sheet = (data, counters = []) => [
  { id: 'character', type: 'character', title: 'Character', wide: true, private: false, collapsed: false, data: { source: 'dndbeyond', ...data } },
  ...(counters.length ? [{ id: 'counters', type: 'counters', title: 'Counters', wide: false, private: false, collapsed: false, data: { entries: counters } }] : []),
];
await api('PUT', `${A}/sheet/me/modules`, pl.jess, { modules: sheet({ name: 'Jessamine', level: 5, prof: 3, ac: 16, abilities: { str: 10, dex: 12, con: 14, int: 10, wis: 16, cha: 10 }, saves: ['wis', 'cha'], spellDc: 14, spellAttack: 6, castingAbility: 'wis',
  spells: [{ name: 'Sacred Flame', level: 0 }, { name: 'Bless', level: 1 }, { name: 'Guiding Bolt', level: 1 }, { name: 'Healing Word', level: 1 }, { name: 'Hold Person', level: 2 }, { name: 'Shatter', level: 2 }],
  skills: [{ name: 'Medicine' }, { name: 'Insight' }], hp: { max: 38, now: 38, temp: 0 } }, [{ label: 'Spell slots L1', value: 4, max: 4 }, { label: 'Spell slots L2', value: 3, max: 3 }, { label: 'Spell slots L3', value: 2, max: 2 }]) });
await api('PUT', `${A}/sheet/me/modules`, pl.ana, { modules: sheet({ name: 'Anselm', level: 5, prof: 3, ac: 18, abilities: { str: 16, dex: 10, con: 16, int: 8, wis: 12, cha: 10 }, saves: ['str', 'con'],
  attacks: [{ name: 'Longsword', hit: 6, damage: '1d8+3' }], skills: [{ name: 'Athletics' }], hp: { max: 44, now: 44, temp: 0 } }) });
await api('PUT', `${A}/sheet/me/modules`, pl.tom, { modules: sheet({ name: 'Tomas', level: 5, prof: 3, ac: 15, abilities: { str: 8, dex: 18, con: 12, int: 12, wis: 10, cha: 14 }, saves: ['dex', 'int'],
  attacks: [{ name: 'Shortbow', hit: 7, damage: '1d6+4' }], skills: [{ name: 'Medicine' }], hp: { max: 33, now: 33, temp: 0 } }) });
const party = await api('GET', `${M}/party/${dv.id}`, gm);
const heroId = (n) => party.heroes?.find((h) => h.name.startsWith(n))?.id;
// Tomas starts the dive at 0 HP (dying), and Anselm poisoned, so death saves and sheet conditions show at once
if (heroId('Tomas')) await api('POST', `${A}/sheet/${heroId('Tomas')}/vitals`, gm, { hp: 0 });
if (heroId('Anselm')) await api('POST', `${A}/sheet/${heroId('Anselm')}/vitals`, gm, { conditions: ['Poisoned'] });
await api('PUT', `${M}/party/${dv.id}`, gm, { npcs: [{ name: 'Brin the porter', look: 14, hp: 11, maxHp: 11, ac: 12, hit: 3, damage: '1d6+1' }] });

if (MANA) {
  await api('PATCH', `${A}/settings`, gm, { spellMana: true });
  const jid = heroId('Jess');
  if (jid) {
    await api('PUT', `${A}/spells/characters/${jid}`, gm, { manaMax: 20, mana: 20 });
    for (const s of ['Magic Missile', 'Burning Hands', 'Fireball']) await api('POST', `${A}/spells/characters/${jid}/known`, gm, { spell: s });
  }
}

// the demo only answers on this machine: pass PORT on from every address, event streams included
const proxy = http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port: INNER, method: req.method, path: req.url, headers: req.headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(up);
});
proxy.on('upgrade', (req, sock, head) => {
  const up = net.connect(INNER, '127.0.0.1', () => {
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    up.pipe(sock); sock.pipe(up);
  });
  up.on('error', () => sock.destroy());
  sock.on('error', () => up.destroy());
});
await new Promise((r) => proxy.listen(PORT, '0.0.0.0', r));
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)?.address ?? '127.0.0.1';

console.log(`
Lantern Deep playtest is running${MANA ? ' (mana world)' : ''}: http://${lan}:${PORT}  (or http://127.0.0.1:${PORT} here)

  Game Master   gm / game master 123
  Players       jess (Jessamine, cleric with spells), ana (Anselm, fighter, poisoned), tom (Tomas, rogue, at 0 HP)
                password: player pass 123   (a private window or another device per player)

  Delve page -> The Sunken Crypt -> Game. Nothing here touches your real server; the data is thrown away on Ctrl+C.
`);
