// The battle board: token positions from the VTT bridges (Owlbear Rodeo, Roll20, Foundry VTT, Table Link for Arkenforge
// and Material Plane minis), matched to combatants, so Minerva plays a creature's turn from real distances: who it can
// reach, how far it moves, advantage from Pack Tactics, long range. Models are scripted fakes; nothing real is called.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all, run } from '../src/core/db.ts';
import { adjacent, allBoards, feetBetween, hexAt, hexCenter, matchTokens, speedOf, stepToward, walk, type Board } from '../src/features/battlemap/board.ts';
import { snapCell } from '../src/features/battlemap/grid.ts';
import { parseAction, proposeTurn, turnsIdle } from '../src/features/active/turns.ts';
import { forgetVision } from '../src/features/fog/vision.ts';
import { floorFrom, nameTouches, sensorToSquares } from '../src/features/tablelink/index.ts';
import { makeTuio, oscMessages } from '../src/features/tablelink/client/tablelink.mjs';
import { cornersFromMarkers, decode, drawGrid, encodePng, findMarkers, markerSvg, type Rgba } from '../src/features/tablelink/picture.ts';

let base = '', server: any, tmp = '', deps: any, W = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
const realFetch = globalThis.fetch;
const model = { seen: [] as any[], creature: '', vision: '' };
const fake: typeof fetch = async (input: any, init: any = {}) => {
  const u = String(input);
  if (u.startsWith('http://127.0.0.1')) return realFetch(input, init);
  if (u.startsWith('http://chat.test/') && u.endsWith('/models')) return new Response('{}', { status: 404 });
  if (u.startsWith('http://chat.test/')) {
    const body = JSON.parse(init.body);
    model.seen.push(body);
    const sys = String(body.messages?.[0]?.content ?? '');
    const content = sys.startsWith('You decide one creature') ? model.creature : /^You read a (picture|photo|screenshot)/.test(sys) ? model.vision : 'nothing';
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { cost: 0.0001 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error(`unexpected fetch ${u}`);
};
const call = async (method: string, url: string, token?: string, body?: unknown, type?: string) => {
  const r = await realFetch(base + url, { method, headers: { 'Content-Type': type ?? 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : type ? (body as any) : JSON.stringify(body) });
  const text = await r.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* text */ }
  return { status: r.status, body: json };
};
const ok = async (method: string, url: string, token?: string, body?: unknown, type?: string) => { const r = await call(method, url, token, body, type); assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const w = (p: string) => `/api/worlds/${W}${p}`;
const inSession = (on: boolean) => {
  if (on) run(deps.db, "INSERT OR REPLACE INTO audio_sessions (id, world_id, name, started_at) VALUES ('as_b', ?, 'Session B', ?)", W, new Date().toISOString());
  else run(deps.db, "UPDATE audio_sessions SET stopped_at = ? WHERE id = 'as_b'", new Date().toISOString());
};
const line = (id: string, text: string) => run(deps.db, `INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, speaker_label, text, sources, audience, updated_at) VALUES (?, 'as_b', ?, 1000, 2000, ?, 'GM', ?, '[]', 'players', ?)`, id, W, ID.gm, text, new Date().toISOString());

const GOBLIN = '# Goblin\n\n**AC** 15 · **HP** 7 · **Speed** 30 ft.\n\n### Traits\n\n**Nimble Escape.** The goblin can take the Disengage or Hide action as a bonus action.\n\n### Actions\n\n**Scimitar.** Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 5 (1d6 + 2) slashing damage.\n\n**Shortbow.** Ranged Weapon Attack: +4 to hit, range 80/320 ft., one target. Hit: 5 (1d6 + 2) piercing damage.\n';
const BRUTE = '# Brute\n\n**AC** 13 · **HP** 30 · **Speed** 30 ft.\n\n### Actions\n\n**Club.** Melee Weapon Attack: +5 to hit, reach 5 ft., one target. Hit: 7 (1d8 + 3) bludgeoning damage.\n';
const WOLF = '# Wolf\n\n**AC** 13 · **HP** 11 · **Speed** 40 ft.\n\n### Traits\n\n**Pack Tactics.** The wolf has advantage on an attack roll against a creature if at least one of the wolf\'s allies is within 5 feet of the creature.\n\n### Actions\n\n**Bite.** Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 7 (2d4 + 2) piercing damage.\n';

/** The Owlbear room's character tokens, in squares. */
const owlbear = (tokens: any[]) => ok('PUT', '/api/owlbear/tokens', T.obr, { name: 'Cave', feet: 5, tokens });
const combatant = async (name: string, page: string | null, extra: any = {}) => (await ok('POST', w('/live/combatants'), T.gm, { name, initiative: extra.initiative ?? 10, hp: extra.hp ?? 20, maxHp: extra.maxHp ?? extra.hp ?? 20, ac: extra.ac ?? 12, ...(page ? { statblockPage: page } : {}), ...(extra.accountId ? { accountId: extra.accountId } : {}) })).id;
const reset = async () => {
  run(deps.db, 'DELETE FROM active_log WHERE world_id = ?', W);
  run(deps.db, 'DELETE FROM combatants WHERE world_id = ?', W);
  run(deps.db, 'DELETE FROM board_pushed WHERE world_id = ?', W);
  run(deps.db, 'DELETE FROM board_moves WHERE world_id = ?', W);
  run(deps.db, 'DELETE FROM map_grids WHERE world_id = ?', W);
  run(deps.db, "DELETE FROM map_marks WHERE world_id = ? AND json_extract(data, '$.piece') IS NOT NULL", W);
  run(deps.db, 'UPDATE combat SET active = 0, round = 1, turn = 0 WHERE world_id = ?', W);
  await ok('PATCH', w('/settings'), T.gm, { creatureTurns: 'off', boardMoveTokens: false, battleBoard: '', creatureTurnLines: 8 });
  model.seen.length = 0;
};
const always = (n: number) => () => n;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-battlemap-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fake, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_MODEL_CHAT_URL: 'http://chat.test/v1', ALX_MODEL_CHAT_MODEL: 'fake-chat' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Boardland', gmAccountId: ID.gm })).id;
  for (const [name, ch] of [['jess', 'Jessamine'], ['tom', 'Tomas']]) {
    const inv = await ok('POST', w('/invites'), T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: ch });
    T[name] = j.token; ID[name] = j.account.id;
  }
  ID.goblin = (await ok('PUT', w('/library/pages'), T.gm, { path: 'gm/Goblin', visibility: 'gm', markdown: GOBLIN })).id;
  ID.brute = (await ok('PUT', w('/library/pages'), T.gm, { path: 'gm/Brute', visibility: 'gm', markdown: BRUTE })).id;
  ID.wolf = (await ok('PUT', w('/library/pages'), T.gm, { path: 'gm/Wolf', visibility: 'gm', markdown: WOLF })).id;
  T.obr = (await ok('POST', w('/owlbear/key'), T.gm)).key;
  await ok('GET', w('/active'), T.gm); // the card runner learns the port
});
after(() => { server?.close(); server?.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestBattleMap_Geometry', () => {
  const m = (x: number, y: number, s = 1) => ({ x, y, w: s, h: s });
  assert.equal(feetBetween(m(0.5, 0.5), m(1.5, 0.5), 5, 'five'), 5, 'side by side is 5 ft');
  assert.equal(feetBetween(m(0.5, 0.5), m(1.5, 1.5), 5, 'five'), 5, 'a diagonal neighbour too');
  assert.equal(feetBetween(m(0.5, 0.5), m(4.5, 0.5), 5, 'five'), 20);
  assert.equal(feetBetween(m(0.5, 0.5), m(4.5, 4.5), 5, 'five'), 20, 'every diagonal 5 ft');
  assert.equal(feetBetween(m(0.5, 0.5), m(4.5, 4.5), 5, 'alternate'), 25, '5-10-5');
  // A Large ogre (2x2) next to a Medium hero: 5 ft, measured edge to edge.
  assert.equal(feetBetween(m(1, 1, 2), m(2.5, 0.5), 5, 'five'), 5);
  assert.equal(walk(3, 3, 'euclid'), 4);
  const s = stepToward(m(0.5, 0.5), m(10.5, 0.5), { budget: 30, stopAt: 5, feet: 5, rule: 'five' });
  assert.deepEqual([s.x, s.walked], [6.5, 30], 'moves its full speed toward a far foe');
  const near = stepToward(m(0.5, 0.5), m(3.5, 0.5), { budget: 30, stopAt: 5, feet: 5, rule: 'five' });
  assert.deepEqual([near.x, near.walked], [2.5, 10], 'and stops once next to it');
  const back = stepToward(m(5.5, 5.5), m(6.5, 5.5), { budget: 20, stopAt: 0, feet: 5, rule: 'five', away: true, cols: 20, rows: 20 });
  assert.equal(back.walked, 20);
  assert.ok(back.x < 5.5);
  // Stat blocks: reach, range, a breath weapon's cone, speed (the fastest way it moves).
  assert.deepEqual(parseAction('Shortbow', 'Ranged Weapon Attack: +4 to hit, range 80/320 ft., one target. Hit: 5 (1d6 + 2) piercing damage.').range, [80, 320]);
  assert.equal(parseAction('Glaive', 'Melee Weapon Attack: +5 to hit, reach 10 ft., one target. Hit: 8 (1d10 + 3) slashing damage.').reach, 10);
  assert.deepEqual(parseAction('Fire Breath', 'The dragon exhales fire in a 15-foot cone. Each creature in that area must make a DC 13 Dexterity saving throw, taking 24 (7d6) fire damage on a failed save.').range, [15, 15]);
  assert.equal(speedOf('**Speed** 30 ft., fly 60 ft.'), 60);
  assert.equal(speedOf('', { speed: { walk: 25 } }), 25);
  assert.equal(speedOf('no speed here'), 30);
});

test('TestBattleMap_TokensMatchCombatants', () => {
  const b: Board = { source: 'owlbear', id: 'r', name: 'x', cols: null, rows: null, feet: 5, at: '', canMove: true, tokens: [
    { id: 't1', name: 'Goblin', x: 1, y: 1, w: 1, h: 1, hidden: false, side: null, account: null },
    { id: 't2', name: 'Goblin', x: 2, y: 1, w: 1, h: 1, hidden: false, side: null, account: null },
    { id: 't3', name: 'Jess token', x: 3, y: 1, w: 1, h: 1, hidden: false, side: null, account: 'acc_j' },
    { id: 't4', name: 'Ogre', x: 9, y: 9, w: 2, h: 2, hidden: false, side: null, account: null },
  ] };
  const m = matchTokens(deps.db, W, b, [{ id: 'g2', name: 'Goblin 2' }, { id: 'g1', name: 'Goblin 1' }, { id: 'j', name: 'Jessamine', account_id: 'acc_j' }, { id: 'o', name: 'ogre' }, { id: 'z', name: 'Zombie' }]);
  assert.equal(m.get('j')?.id, 't3', 'a player by their own token');
  assert.equal(m.get('o')?.id, 't4', 'a name, any case');
  assert.equal(m.get('g1')?.id, 't1', 'numbered creatures to same-named tokens, in order');
  assert.equal(m.get('g2')?.id, 't2');
  assert.equal(m.has('z'), false);
});

test('TestBattleMap_CreatureTurnFromRealPositions', async () => {
  await reset();
  // Jessamine (weakest) far off, Tomas two squares away; the goblin in the corner.
  ID.gob = await combatant('Goblin', ID.goblin, { initiative: 20, hp: 7 });
  ID.jessC = await combatant('Jessamine', null, { hp: 5, accountId: ID.jess });
  ID.tomC = await combatant('Tomas', null, { hp: 20, accountId: ID.tom });
  await owlbear([
    { id: 'o-gob', name: 'Goblin', x: 0.5, y: 0.5, w: 1 },
    { id: 'o-jess', name: 'Jessamine', x: 10.5, y: 0.5, w: 1 },
    { id: 'o-tom', name: 'Tomas', x: 2.5, y: 0.5, w: 1 },
  ]);
  const st = await ok('GET', w('/battlemap'), T.gm);
  assert.equal(st.current.key, 'owlbear:room');
  assert.deepEqual(st.placed.map((p: any) => p.name).sort(), ['Goblin', 'Jessamine', 'Tomas']);
  // Aggressive (d100 1): it wants the weakest. Its scimitar cannot reach Jessamine this turn (50 ft, speed 30), its bow can.
  let p = await proposeTurn(deps, W, ID.gob, { rng: always(1), useModel: false });
  assert.equal(p.temper, 'aggressive');
  assert.equal(p.action, 'Shortbow');
  assert.equal(p.target?.name, 'Jessamine');
  assert.equal(p.board?.distance, 50);
  assert.equal(p.board?.moved, 0);
  assert.match(p.movement, /Stays where it is, 50 ft from Jessamine/);
  const text = (await ok('GET', w(`/battlemap/read?combatant=${ID.gob}`), T.gm)).text;
  assert.match(text, /Jessamine.*50 ft from Goblin/);
  assert.match(text, /Tomas.*10 ft from Goblin/);

  // A brute with only a club: Jessamine is out of reach this turn, so it closes on Tomas and moves 5 ft.
  ID.brt = await combatant('Brute', ID.brute, { initiative: 19, hp: 30 });
  await owlbear([
    { id: 'o-brt', name: 'Brute', x: 0.5, y: 0.5, w: 1 },
    { id: 'o-jess', name: 'Jessamine', x: 10.5, y: 0.5, w: 1 },
    { id: 'o-tom', name: 'Tomas', x: 2.5, y: 0.5, w: 1 },
  ]);
  p = await proposeTurn(deps, W, ID.brt, { rng: always(1), useModel: false });
  assert.equal(p.action, 'Club');
  assert.equal(p.target?.name, 'Tomas');
  assert.equal(p.board?.moved, 5, JSON.stringify(p.board));
  assert.deepEqual(p.board?.to, { x: 1.5, y: 0.5 });
  assert.match(p.movement, /Moves 5 ft toward Tomas and attacks/);
  assert.ok(p.dice.length, 'and the club is rolled');

  // Nobody in reach at all: it Dashes toward the closest, no attack.
  await owlbear([
    { id: 'o-brt', name: 'Brute', x: 0.5, y: 0.5, w: 1 },
    { id: 'o-jess', name: 'Jessamine', x: 10.5, y: 0.5, w: 1 },
    { id: 'o-tom', name: 'Tomas', x: 12.5, y: 0.5, w: 1 },
  ]);
  p = await proposeTurn(deps, W, ID.brt, { rng: always(1), useModel: false });
  assert.equal(p.action, 'Dash');
  assert.equal(p.target?.name, 'Jessamine');
  assert.equal(p.dice.length, 0);
  assert.equal(p.board?.moved, 45);
  assert.match(p.movement, /Dashes 45 ft toward Jessamine \(ends next to them\)/);
});

test('TestBattleMap_PackTacticsAndLongRange', async () => {
  await reset();
  ID.wolfC = await combatant('Wolf', ID.wolf, { initiative: 20, hp: 11 });
  ID.gob2 = await combatant('Goblin', ID.goblin, { initiative: 18, hp: 7 });
  ID.jessC = await combatant('Jessamine', null, { hp: 20, accountId: ID.jess });
  // The goblin stands next to Jessamine: the wolf's bite has advantage (two d20s on the card).
  await owlbear([
    { id: 'o-wolf', name: 'Wolf', x: 0.5, y: 0.5 },
    { id: 'o-gob', name: 'Goblin', x: 4.5, y: 1.5 },
    { id: 'o-jess', name: 'Jessamine', x: 4.5, y: 0.5 },
  ]);
  let p = await proposeTurn(deps, W, ID.wolfC, { rng: always(1), useModel: false });
  assert.equal(p.action, 'Bite');
  assert.ok(p.board?.notes.some((n) => /Pack Tactics: Goblin next to Jessamine \(advantage\)/.test(n)), JSON.stringify(p.board?.notes));
  assert.match(p.dice[0], /\(advantage\)/);
  // Hurt and cautious (d100 50), the goblin falls back 30 ft from Jessamine, then shoots from 100 ft: past its bow's
  // 80 ft, so long range, disadvantage.
  run(deps.db, 'UPDATE combatants SET hp = 2, max_hp = 7 WHERE id = ?', ID.gob2);
  await owlbear([
    { id: 'o-gob', name: 'Goblin', x: 10.5, y: 0.5 },
    { id: 'o-jess', name: 'Jessamine', x: 24.5, y: 0.5 },
    { id: 'o-wolf', name: 'Wolf', x: 30.5, y: 9.5 },
  ]);
  p = await proposeTurn(deps, W, ID.gob2, { rng: (n) => (n === 100 ? 50 : 1), useModel: false });
  assert.equal(p.temper, 'cautious');
  assert.equal(p.action, 'Shortbow');
  assert.equal(p.board?.distance, 70);
  assert.match(p.movement, /Falls back 30 ft from Jessamine/);
  assert.deepEqual(p.board?.to, { x: 4.5, y: 0.5 });
  assert.ok(p.board?.notes.some((n) => /100 ft away: long range \(disadvantage\)/.test(n)), JSON.stringify(p.board?.notes));
  assert.match(p.dice[0], /\(disadvantage\)/);
});

test('TestBattleMap_ModelSeesBoardAndLineSetting', async () => {
  await reset();
  ID.brt = await combatant('Brute', ID.brute, { initiative: 20, hp: 30 });
  ID.jessC = await combatant('Jessamine', null, { hp: 5, accountId: ID.jess });
  ID.tomC = await combatant('Tomas', null, { hp: 20, accountId: ID.tom });
  await owlbear([
    { id: 'o-brt', name: 'Brute', x: 0.5, y: 0.5 },
    { id: 'o-jess', name: 'Jessamine', x: 15.5, y: 0.5 },
    { id: 'o-tom', name: 'Tomas', x: 3.5, y: 0.5 },
  ]);
  inSession(true);
  for (let i = 1; i <= 5; i++) line(`ln_b${i}`, `Table line number ${i}.`);
  await ok('PATCH', w('/settings'), T.gm, { creatureTurnLines: 2 });
  // The model wants Jessamine, 75 ft off: its club cannot get there this turn, so the board keeps the brute on Tomas.
  model.creature = '{"action": "Club", "target": "Jessamine", "movement": "lumbers off", "narration": "The brute roars."}';
  try {
    await ok('PUT', w('/live/combat'), T.gm, { active: true });
    const p = await proposeTurn(deps, W, ID.brt, { rng: always(1) });
    assert.equal(p.source, 'model');
    assert.equal(p.target?.name, 'Tomas');
    assert.match(p.movement, /Moves 10 ft toward Tomas/);
    const req = model.seen.find((b) => String(b.messages[0].content).startsWith('You decide one creature'));
    const user = String(req.messages[1].content);
    assert.match(user, /Battle board \(Owlbear Rodeo, 5 ft squares/);
    assert.match(user, /Jessamine: 75 ft away; nothing reaches from here; cannot be reached this turn/);
    assert.match(user, /Tomas: 15 ft away; nothing reaches from here; after moving: Club/);
    assert.match(user, /Table line number 5/);
    assert.match(user, /Table line number 4/);
    assert.doesNotMatch(user, /Table line number 3/, 'only the last 2 lines, as set');
    assert.equal((await ok('GET', w('/active'), T.gm)).turns.lines, 2);
    // 0 lines: none read.
    await ok('PATCH', w('/settings'), T.gm, { creatureTurnLines: 0 });
    model.seen.length = 0;
    await proposeTurn(deps, W, ID.brt, { rng: always(1) });
    assert.doesNotMatch(String(model.seen[0].messages[1].content), /Table line number/);
    assert.equal((await call('PATCH', w('/settings'), T.gm, { creatureTurnLines: 99 })).status, 400);
  } finally { inSession(false); await ok('PUT', w('/live/combat'), T.gm, { active: false }); }
});

test('TestBattleMap_CardMovesTokenAndUndo', async () => {
  await reset();
  ID.brt = await combatant('Brute', ID.brute, { initiative: 20, hp: 30 });
  ID.tomC = await combatant('Tomas', null, { hp: 40, ac: 30, accountId: ID.tom });
  await owlbear([
    { id: 'o-brt', name: 'Brute', x: 0.5, y: 0.5 },
    { id: 'o-tom', name: 'Tomas', x: 3.5, y: 0.5 },
  ]);
  await ok('PATCH', w('/settings'), T.gm, { boardMoveTokens: true, creatureTurns: 'suggest' });
  inSession(true);
  try {
    await ok('PUT', w('/live/combat'), T.gm, { active: true });
    await new Promise((r) => setImmediate(r));
    await turnsIdle(deps, W);
    const card = all<any>(deps.db, "SELECT * FROM active_log WHERE world_id = ? AND trigger = 'turn'", W)[0];
    assert.ok(card, 'a card for the brute');
    const calls = JSON.parse(card.calls);
    assert.deepEqual(calls[0], { tool: 'board_move_token', args: { board: 'owlbear:room', token: 'o-brt', x: 2.5, y: 0.5 } });
    const done = await ok('POST', w(`/active/log/${card.id}/approve`), T.gm);
    assert.equal(done.status, 'done', JSON.stringify(done));
    // The extension gets the move on its next send, and the board shows it at once.
    const r = await owlbear([{ id: 'o-brt', name: 'Brute', x: 0.5, y: 0.5 }, { id: 'o-tom', name: 'Tomas', x: 3.5, y: 0.5 }]);
    assert.deepEqual(r.moves, [{ board: 'room', token: 'o-brt', x: 2.5, y: 0.5 }]);
    // Undo puts it back where it was.
    await ok('POST', w(`/active/log/${card.id}/undo`), T.gm);
    const r2 = await owlbear([{ id: 'o-brt', name: 'Brute', x: 2.5, y: 0.5 }, { id: 'o-tom', name: 'Tomas', x: 3.5, y: 0.5 }]);
    assert.deepEqual(r2.moves.map((m: any) => [m.token, m.x]), [['o-brt', 0.5]]);
  } finally { inSession(false); await ok('PUT', w('/live/combat'), T.gm, { active: false }); }
});

test('TestBattleMap_FoundryScenesAreBoards', async () => {
  await reset();
  // A linked Foundry scene (2000 x 1000 px, 100 px squares = 0.05 of the width) with two tokens, as the bridge leaves it.
  const t = new Date().toISOString();
  run(deps.db, "INSERT INTO foundry_scenes (world_id, scene_id, name, width, height, grid_frac, grid_dist, active, map_id, pic, seen_at, tokens_at) VALUES (?, 'sc1', 'Crypt', 2000, 1000, 0.05, 10, 1, 'world', 'lib:x', ?, ?)", W, t, t);
  for (const [tid, mk, name, x, y] of [['tk1', 'mk_a', 'Goblin', 2.5, 5], ['tk2', 'mk_b', 'Jessamine', 12.5, 5]] as const) {
    run(deps.db, "INSERT INTO map_marks (id, world_id, map_id, author_id, kind, data, visibility, hidden_by_gm, created_at) VALUES (?, ?, 'world', ?, 'pin', ?, 'party', 0, ?)", mk, W, ID.gm, JSON.stringify({ x, y, label: name, token: { scene: 'sc1', id: tid, size: 0.05, disposition: name === 'Goblin' ? -1 : 1, account: name === 'Jessamine' ? ID.jess : null } }), t);
    run(deps.db, 'INSERT INTO foundry_tokens (world_id, scene_id, token_id, mark_id) VALUES (?, ?, ?, ?)', W, 'sc1', tid, mk);
  }
  const b = allBoards(deps, W).find((x) => x.source === 'foundry')!;
  assert.deepEqual([b.cols, b.rows, b.feet], [20, 10, 10], '20 x 10 squares of 10 ft');
  const g = b.tokens.find((x) => x.name === 'Goblin')!;
  assert.deepEqual([g.x, g.y, g.w, g.side], [0.5, 0.5, 1, 'foe']);
  assert.equal(b.tokens.find((x) => x.name === 'Jessamine')?.account, ID.jess);
  // A move through the board goes to Foundry like a drag on the Map page.
  const mv = await ok('POST', w('/battlemap/move'), T.gm, { board: 'foundry:sc1', token: 'tk1', x: 1.5, y: 0.5 });
  assert.deepEqual(mv.from, { x: 0.5, y: 0.5 });
  const row = all<any>(deps.db, "SELECT want_x, want_y FROM foundry_tokens WHERE world_id = ? AND token_id = 'tk1'", W)[0];
  assert.deepEqual([row.want_x, row.want_y], [7.5, 5]);
  // The GM can pin a board; read_board then measures on it.
  await ok('PATCH', w('/settings'), T.gm, { battleBoard: 'foundry:sc1' });
  ID.gob = await combatant('Goblin', ID.goblin, { initiative: 20 });
  ID.jessC = await combatant('Jessamine', null, { accountId: ID.jess });
  const text = (await ok('GET', w('/battlemap/read?combatant=Goblin'), T.gm)).text;
  assert.match(text, /Board: Crypt \(Foundry VTT\), 10 ft squares/);
  assert.match(text, /Jessamine.*10 ft from Goblin/, 'next to each other on 10 ft squares');
  run(deps.db, "DELETE FROM foundry_tokens WHERE world_id = ? AND scene_id = 'sc1'", W);
  run(deps.db, "DELETE FROM foundry_scenes WHERE world_id = ? AND scene_id = 'sc1'", W);
  run(deps.db, "DELETE FROM map_marks WHERE id IN ('mk_a', 'mk_b')");
});

test('TestBattleMap_TableLinkBasesAndScreenLook', async () => {
  await reset();
  assert.deepEqual(sensorToSquares({ cols: 24, rows: 13.5, left: 0, top: 0, feet: 5 }, 2048, 0), { x: 12, y: 0 });
  // Not linked: the companion is refused; players never reach the GM page.
  assert.equal((await call('POST', '/api/tablelink/hello', 'alx_tl_nope', {})).status, 401);
  const key = (await ok('POST', w('/tablelink/key'), T.gm)).key;
  assert.equal((await call('GET', w('/tablelink'), T.jess)).status, 403);
  const h = await ok('POST', '/api/tablelink/hello', key, { version: '1.0.0', sensor: 'ws://sensor (connected)', screen: 'screen 2' });
  assert.equal(h.look, false);
  // The TV shows 20 x 10 squares from the map's top left; base 7 is the brute's mini, base 9 Jessamine's.
  await ok('PATCH', w('/settings'), T.gm, { tablelinkGrid: { cols: 20, rows: 10, left: 0, top: 0, feet: 5 }, tablelinkBases: { 7: 'Brute', 9: 'Jessamine' } });
  await ok('PUT', '/api/tablelink/bases', key, { bases: [{ id: 7, x: 0, y: 0 }, { id: 9, x: 2048, y: 0 }, { id: 'x', x: 1, y: 1 }, { id: 3, x: 99999, y: 0 }] });
  let st = await ok('GET', w('/tablelink'), T.gm);
  assert.equal(st.online, true);
  assert.deepEqual(st.bases.map((b: any) => [b.id, b.name, b.x]), [['7', 'Brute', 0], ['9', 'Jessamine', 10]]);
  const board = await ok('GET', w('/battlemap'), T.gm);
  assert.equal(board.current.key, 'tablelink:table');
  assert.equal(board.current.canMove, false, 'Alexandria cannot move Arkenforge tokens or real minis');
  // A screen look: the companion sends the TV picture, the vision model lists tokens by square.
  await ok('POST', w('/tablelink/look'), T.gm, {});
  assert.equal((await ok('POST', '/api/tablelink/hello', key, {})).look, true);
  forgetVision();
  model.vision = '{"tokens":[{"name":"Tomas","col":3,"row":2,"size":1},{"name":"Brute","col":9,"row":9},{"name":"","col":1,"row":1},{"name":"Ghost","col":99,"row":1}]}';
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(200)]);
  const look = await ok('POST', '/api/tablelink/look', key, png, 'image/png');
  assert.equal(look.tokens, 2);
  const visionReq = model.seen.find((b) => /picture of a tabletop battle map/.test(String(b.messages[0].content)));
  assert.match(String(visionReq.messages[0].content), /20 squares across and 10 down/);
  st = await ok('GET', w('/tablelink'), T.gm);
  assert.equal(st.look.wanted, false);
  const toks = (await ok('GET', w('/battlemap'), T.gm)).current.tokens;
  assert.deepEqual(toks.map((t: any) => [t.name, t.x, t.y]).sort(), [['Brute', 0, 0], ['Jessamine', 10, 0], ['Tomas', 2.5, 1.5]], 'the brute stays where its base says');
  await ok('DELETE', w('/tablelink/key'), T.gm);
  assert.equal((await call('POST', '/api/tablelink/hello', key, {})).status, 401);
});

test('TestBattleMap_FriendlyTokensAreFoes', async () => {
  await reset();
  // A party ally the GM runs without a player account: Foundry calls its token friendly, so the brute fights it.
  ID.brt = await combatant('Brute', ID.brute, { initiative: 20, hp: 30 });
  ID.ally = await combatant('Sir Roderick', null, { hp: 15 });
  ID.gob = await combatant('Goblin', null, { hp: 7 });
  await owlbear([
    { id: 'o-brt', name: 'Brute', x: 0.5, y: 0.5 },
    { id: 'o-ally', name: 'Sir Roderick', x: 1.5, y: 0.5, side: 'friend' },
    { id: 'o-gob', name: 'Goblin', x: 0.5, y: 1.5, side: 'foe' },
  ]);
  const p = await proposeTurn(deps, W, ID.brt, { rng: always(1), useModel: false });
  assert.equal(p.target?.name, 'Sir Roderick');
  assert.equal(p.action, 'Club');
});

test('TestBattleMap_HexGeometry', () => {
  for (const k of ['hex-pointy', 'hex-flat'] as const) {
    const a = hexCenter(k, 0, 0);
    assert.deepEqual(hexAt(k, a.x, a.y), { q: 0, r: 0 }, k);
    // Every neighbour is 5 ft away and next to it; three steps along a row is 15 ft.
    for (const [q, r] of [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]]) {
      const b = hexCenter(k, 2 + q, 2 + r), c = hexCenter(k, 2, 2);
      assert.equal(feetBetween({ ...b, w: 1, h: 1 }, { ...c, w: 1, h: 1 }, 5, k), 5, `${k} ${q},${r}`);
      assert.ok(adjacent({ ...b, w: 1, h: 1 }, { ...c, w: 1, h: 1 }, k));
    }
    const far = hexCenter(k, 3, 0);
    assert.equal(feetBetween({ ...a, w: 1, h: 1 }, { ...far, w: 1, h: 1 }, 5, k), 15);
    assert.ok(!adjacent({ ...a, w: 1, h: 1 }, { ...far, w: 1, h: 1 }, k));
    // Moving toward a creature six hexes away with 20 ft: four steps, ends 10 ft off. Adjacent: stops after 5 steps.
    const six = hexCenter(k, 6, 0);
    const s = stepToward({ ...a, w: 1, h: 1 }, { ...six, w: 1, h: 1 }, { budget: 20, stopAt: 5, feet: 5, rule: k });
    assert.equal(s.walked, 20);
    assert.equal(feetBetween({ ...s, w: 1, h: 1 }, { ...six, w: 1, h: 1 }, 5, k), 10);
    const t = stepToward({ ...a, w: 1, h: 1 }, { ...six, w: 1, h: 1 }, { budget: 60, stopAt: 5, feet: 5, rule: k });
    assert.equal(t.walked, 25);
    // A point off center snaps to its hex.
    const c = snapCell(k, a.x + 0.1, a.y - 0.1);
    assert.deepEqual([Math.round(c.x * 1000), Math.round(c.y * 1000)], [Math.round(a.x * 1000), Math.round(a.y * 1000)]);
  }
  // Squares snap to cell centers; a Large piece sits on a corner.
  assert.deepEqual(snapCell('square', 3.2, 4.9), { x: 3.5, y: 4.5 });
  assert.deepEqual(snapCell('square', 3.2, 4.9, 2), { x: 3, y: 5 });
});

test('TestBattleMap_AlexandriaMapGrid', async () => {
  await reset();
  // No grid yet: the map is no board, and players see none.
  assert.equal((await ok('GET', w('/battlemap/grid?map=arena&pic=none'), T.jess)).kind, 'none');
  assert.equal((await call('PUT', w('/battlemap/grid'), T.jess, { map: 'arena', pic: 'none', kind: 'square' })).status, 403);
  // 20 squares across a 2:1 picture: 10 down.
  const g = await ok('PUT', w('/battlemap/grid'), T.gm, { map: 'arena', pic: 'none', kind: 'square', cols: 20, aspect: 2, feet: 5 });
  assert.equal(g.kind, 'square');
  assert.equal((await ok('GET', w('/battlemap/grid?map=arena&pic=none'), T.jess)).cols, 20);
  // Pieces snap to the middle of a square: 5% across is square 1 (center 1.5 = 7.5%).
  const brute = await ok('POST', w('/battlemap/pieces'), T.gm, { map: 'arena', pic: 'none', x: 1, y: 5, label: 'Brute', side: 'foe' });
  assert.deepEqual([brute.data.x, brute.data.y], [2.5, 5]);
  const tom = await ok('POST', w('/battlemap/pieces'), T.gm, { map: 'arena', pic: 'none', x: 18, y: 5, label: 'Tomas', side: 'friend', account: ID.tom });
  // A player places only their own token, on the party side, and moves only their own.
  const jess = await ok('POST', w('/battlemap/pieces'), T.jess, { map: 'arena', pic: 'none', x: 90, y: 90, label: 'Jessamine', side: 'foe' });
  assert.equal(jess.data.piece.side, 'friend');
  assert.equal(jess.data.piece.account, ID.jess);
  assert.equal((await call('PUT', w(`/battlemap/pieces/${brute.id}`), T.jess, { x: 50, y: 50 })).status, 403);
  await ok('PUT', w(`/battlemap/pieces/${jess.id}`), T.jess, { x: 96, y: 51 });
  // Everyone sees them as map marks.
  const marks = await ok('GET', w('/map/arena/marks'), T.tom);
  assert.equal(marks.filter((m: any) => m.data.piece).length, 3);

  ID.brt = await combatant('Brute', ID.brute, { initiative: 20, hp: 30 });
  ID.tomC = await combatant('Tomas', null, { hp: 40, accountId: ID.tom });
  const st = await ok('GET', w('/battlemap'), T.gm);
  assert.equal(st.current.key, 'alexandria:arena|none');
  assert.equal(st.current.rows, 10);
  // Brute at square 0.5, Tomas at 3.5 (17.5%): two squares between them, 15 ft.
  assert.match((await ok('GET', w(`/battlemap/read?combatant=${ID.brt}`), T.gm)).text, /Tomas.*15 ft from Brute/);
  let p = await proposeTurn(deps, W, ID.brt, { rng: always(1), useModel: false });
  assert.equal(p.target?.name, 'Tomas');
  assert.equal(p.board?.moved, 10);
  // Minerva's move lands on the map: the pin moves to the square's center.
  await ok('POST', w('/battlemap/move'), T.gm, { board: 'alexandria:arena|none', token: brute.id, x: p.board!.to!.x, y: p.board!.to!.y });
  const moved = (await ok('GET', w('/map/arena/marks'), T.gm)).find((m: any) => m.id === brute.id);
  assert.deepEqual([moved.data.x, moved.data.y], [12.5, 5]);
  void tom;

  // The GM switches to hexes: distances count hex steps, the board says hexes.
  await ok('PUT', w('/battlemap/grid'), T.gm, { map: 'arena', pic: 'none', kind: 'hex-pointy' });
  const text = (await ok('GET', w(`/battlemap/read?combatant=${ID.brt}`), T.gm)).text;
  assert.match(text, /5 ft hexes/);
  p = await proposeTurn(deps, W, ID.brt, { rng: always(1), useModel: false });
  assert.equal(p.target?.name, 'Tomas');
  assert.equal(p.board?.distance, 5, JSON.stringify(p.board));
  // A grid kept from players is not drawn for them.
  await ok('PUT', w('/battlemap/grid'), T.gm, { map: 'arena', pic: 'none', players: false });
  assert.equal((await ok('GET', w('/battlemap/grid?map=arena&pic=none'), T.jess)).hidden, true);
  await reset();
});

/** One OSC message (TUIO packs these in a bundle). */
const osc = (address: string, args: (string | number)[], floats: boolean[]) => {
  const str = (v: string) => { const b = Buffer.from(v + '\0'); return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]); };
  const tags = ',' + args.map((a, i) => (typeof a === 'string' ? 's' : floats[i] ? 'f' : 'i')).join('');
  const parts = [str(address), str(tags), ...args.map((a, i) => { if (typeof a === 'string') return str(a); const b = Buffer.alloc(4); if (floats[i]) b.writeFloatBE(a); else b.writeInt32BE(a); return b; })];
  return Buffer.concat(parts);
};
const bundle = (...msgs: Buffer[]) => Buffer.concat([Buffer.from('#bundle\0'), Buffer.alloc(8), ...msgs.flatMap((m) => { const n = Buffer.alloc(4); n.writeInt32BE(m.length); return [n, m]; })]);

test('TestBattleMap_TuioMarkersTouchesAndPictures', async () => {
  await reset();
  // TUIO: a marker (fiducial 4) and two touches from an IR frame; one touch lifts.
  const t = makeTuio();
  t.take(bundle(osc('/tuio/2Dobj', ['set', 11, 4, 0.5, 0.25, 0, 0, 0, 0, 0, 0], [false, false, false, true, true, true, true, true, true, true, true]),
    osc('/tuio/2Dcur', ['alive', 21, 22], [false, false, false]),
    osc('/tuio/2Dcur', ['set', 21, 0.1, 0.1, 0, 0, 0], [false, false, true, true, true, true, true]),
    osc('/tuio/2Dcur', ['set', 22, 0.9, 0.9, 0, 0, 0], [false, false, true, true, true, true, true])));
  assert.equal(oscMessages(osc('/tuio/2Dcur', ['alive'], [false]))[0].address, '/tuio/2Dcur');
  assert.deepEqual(t.flushBases(), [{ id: '4', x: 2048, y: 1024 }]);
  assert.equal(t.flushTouches()!.length, 2);
  t.take(bundle(osc('/tuio/2Dcur', ['alive', 22], [false, false])));
  assert.deepEqual(t.flushTouches(), [{ x: 3686, y: 3686 }]);

  // Touches keep their name while they stay put; new ones take the look's name under them, else "Mini n".
  const g = { cols: 20, rows: 10, left: 0, top: 0, feet: 5 };
  const first = nameTouches(g, [], [{ x: 410, y: 410 }, { x: 3686, y: 3686 }], [{ name: 'Ogre', x: 18.5, y: 9.5, w: 1 }]);
  assert.deepEqual(first.map((x) => x.name), ['Mini 1', 'Ogre']);
  const nudged = nameTouches(g, first, [{ x: 3500, y: 3686 }, { x: 410, y: 410 }], []);
  assert.deepEqual(nudged.map((x) => [x.slot, x.name]), [[2, 'Ogre'], [1, 'Mini 1']]);

  const key = (await ok('POST', w('/tablelink/key'), T.gm)).key;
  await ok('PATCH', w('/settings'), T.gm, { tablelinkGrid: { cols: 20, rows: 10, left: 0, top: 0, feet: 5 }, tablelinkBases: { 4: 'Brute' } });
  await ok('PUT', '/api/tablelink/bases', key, { bases: [{ id: 4, x: 2048, y: 1024 }] });
  const tr = await ok('PUT', '/api/tablelink/touches', key, { touches: [{ x: 410, y: 410 }] });
  assert.deepEqual(tr.touches, [{ slot: 1, name: 'Mini 1' }]);
  let board = (await ok('GET', w('/battlemap'), T.gm)).current;
  assert.deepEqual(board.tokens.map((x: any) => x.name).sort(), ['Brute', 'Mini 1']);

  // A phone photo of a real table: read at an angle, on its own board, with the combatants' names offered.
  ID.brt = await combatant('Brute', ID.brute, { initiative: 20, hp: 30 });
  await combatant('Jessamine', null, { hp: 20, accountId: ID.jess });
  forgetVision();
  model.vision = '{"cols":8,"rows":6,"tokens":[{"name":"Brute","col":2,"row":1,"size":1},{"name":"Jessamine","col":3,"row":1}]}';
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(300)]);
  assert.equal((await call('POST', w('/tablelink/picture?kind=photo'), T.jess, jpg, 'image/jpeg')).status, 403);
  const pic = await ok('POST', w('/tablelink/picture?kind=photo'), T.gm, jpg, 'image/jpeg');
  assert.equal(pic.kind, 'photo');
  assert.deepEqual(pic.tokens.map((x: any) => [x.name, x.col, x.row]), [['Brute', 2, 1], ['Jessamine', 3, 1]]);
  const req = model.seen.find((b) => /photo of a real tabletop battle/.test(String(b.messages[0].content)));
  assert.match(String(req.messages[0].content), /row 1 is the front row/);
  assert.match(String(req.messages[0].content), /Brute/);
  board = (await ok('GET', w('/battlemap'), T.gm));
  assert.equal(board.current.key, 'tablelink:picture', 'the newest board is the picture');
  assert.equal(board.current.name, 'Photo of the table');
  assert.match((await ok('GET', w(`/battlemap/read?combatant=${ID.brt}`), T.gm)).text, /Jessamine.*5 ft from Brute/);
  // A 3D game screenshot reads the same way, named as such.
  model.vision = '{"tokens":[{"name":"Brute","col":1,"row":1},{"name":"Jessamine","col":5,"row":1}]}';
  await ok('POST', w('/tablelink/picture?kind=game'), T.gm, jpg, 'image/jpeg');
  assert.ok(model.seen.some((b) => /screenshot of a 3D game/.test(String(b.messages[0].content))));
  assert.match((await ok('GET', w(`/battlemap/read?combatant=${ID.brt}`), T.gm)).text, /3D game screenshot.*\n.*Jessamine.*20 ft from Brute/s);
  await ok('DELETE', w('/tablelink/key'), T.gm);
  await reset();
});

test('TestBattleMap_PhotoFloorIsFlattened', () => {
  // A mat 8 x 6 squares seen at an angle: wide at the front (bottom of the picture), narrow at the back.
  const f = floorFrom([[100, 900], [900, 900], [700, 300], [300, 300]], 8, 6)!;
  assert.ok(f);
  const near = (p: { x: number; y: number } | null, x: number, y: number) => assert.ok(p && Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6, JSON.stringify(p));
  near(f(100, 900), 0, 0);
  near(f(700, 300), 8, 6);
  near(f(500, 900), 4, 0);
  // Halfway up the picture is more than halfway back: far squares look smaller.
  // the picture's middle row is nearer than half the floor: far squares look smaller
  near(f(500, 600), 4, 2);
  assert.equal(floorFrom([[0, 0], [10, 10], [20, 20], [30, 30]], 8, 6), null, 'points on a line make no floor');
  assert.equal(floorFrom([[100, 900], [900, 900]], 8, 6), null);
});

test('TestBattleMap_CornerMarkersFindTheGrid', () => {
  // A flat "photo": four printed corner markers (ids 0-3) on a 900 x 600 mat, drawn from their SVGs.
  const W = 1000, H = 700, img: Rgba = { width: W, height: H, data: new Uint8Array(W * H * 4).fill(200) };
  const paint = (id: number, cx: number, cy: number, px: number) => {
    const svg = markerSvg(id)!;
    for (const m of svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" fill="(\w+)"/g)) {
      const [x, y, w, h] = m.slice(1, 5).map(Number), v = m[5] === 'white' ? 255 : 0;
      for (let yy = y * px; yy < (y + h) * px; yy++) for (let xx = x * px; xx < (x + w) * px; xx++) {
        const i = ((cy - 5 * px + yy) * W + (cx - 5 * px + xx)) * 4;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      }
    }
  };
  // front-left, front-right, back-right, back-left: the front is the bottom of the picture
  const at: [number, number][] = [[50, 650], [950, 650], [950, 50], [50, 50]];
  at.forEach(([x, y], id) => paint(id, x, y, 8));
  const png = encodePng(img);
  const back = decode(png, 'image/png')!;
  assert.equal(back.width, W);
  const c = cornersFromMarkers(findMarkers(back));
  assert.ok(c, 'all four corner markers found');
  c!.forEach(([x, y], i) => { assert.ok(Math.abs(x - at[i][0]) < 3 && Math.abs(y - at[i][1]) < 3, `corner ${i} at ${x},${y}`); });
  // Three markers are not enough.
  assert.equal(cornersFromMarkers(findMarkers(back).filter((m) => m.id !== 2)), null);
  // The drawn grid changes the picture (lines + numbers) but not its size.
  const drawn = drawGrid(back, c!, 9, 6);
  assert.equal(drawn.data.length, back.data.length);
  assert.ok(drawn.data.some((v, i) => v !== back.data[i]));
  assert.equal(decode(Buffer.from('not a picture'), 'image/webp'), null);
});
