// Turn help, part of assistant mode: Minerva proposes a creature's turn on a card (Approve, Reroll, Dismiss, or auto
// with a log), its temper picked by a real dice roll; each player's Squire offers options on their own turn, sent to
// that player only, each roll through the shared roll prompt. Models are scripted fakes; nothing real is called. A
// model is only asked while combat runs in a live session.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all, run } from '../src/core/db.ts';
import { attacksPerTurn, parseActions, resolve, rollTemper, rulesPick, temperWeights, turnsIdle } from '../src/features/active/turns.ts';
import { scriptedOptions, squireTurnsIdle } from '../src/features/playerhelp/turn.ts';

let base = '', server: any, tmp = '', deps: any, W = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
const realFetch = globalThis.fetch;
/** Every request the fake chat model got, and what it answers: by who is asking. */
const model = { seen: [] as any[], creature: '', squire: '' };
const fake: typeof fetch = async (input: any, init: any = {}) => {
  const u = String(input);
  if (u.startsWith('http://127.0.0.1')) return realFetch(input, init);
  if (u.startsWith('http://chat.test/')) {
    const body = JSON.parse(init.body);
    model.seen.push(body);
    const sys = String(body.messages?.[0]?.content ?? '');
    const content = sys.startsWith('You decide one creature') ? model.creature : /Squire/.test(sys) ? model.squire : 'nothing';
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { cost: 0.0001 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error(`unexpected fetch ${u}`);
};
const call = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await realFetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* text */ }
  return { status: r.status, body: json };
};
const ok = async (method: string, url: string, token?: string, body?: unknown) => { const r = await call(method, url, token, body); assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const w = (p: string) => `/api/worlds/${W}${p}`;
const settle = async () => { await new Promise((r) => setImmediate(r)); await turnsIdle(deps, W); await squireTurnsIdle(deps, W); };
const turnCards = () => all<any>(deps.db, "SELECT * FROM active_log WHERE world_id = ? AND trigger = 'turn' ORDER BY at, rowid", W);
const inSession = (on: boolean) => {
  if (on) run(deps.db, "INSERT OR REPLACE INTO audio_sessions (id, world_id, name, started_at) VALUES ('as_t', ?, 'Session T', ?)", W, new Date().toISOString());
  else run(deps.db, "UPDATE audio_sessions SET stopped_at = ? WHERE id = 'as_t'", new Date().toISOString());
};
const line = (id: string, who: string, text: string, audience: 'players' | 'gm') => run(deps.db, `INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, speaker_label, text, sources, audience, updated_at) VALUES (?, 'as_t', ?, 1000, 2000, ?, ?, ?, '[]', ?, ?)`, id, W, ID.gm, who, text, audience, new Date().toISOString());

// A stat block whose only action is a save: its damage (1d1 + 6) and condition never depend on luck.
const SPITTER = '# Cave Spitter\n\n**AC** 12 · **HP** 15\n\n### Traits\n\n**Pack Tactics.** It has advantage when an ally is near.\n\n### Actions\n\n**Spit.** The target must make a DC 30 Constitution saving throw, taking 7 (1d1 + 6) poison damage on a failed save and becoming poisoned.\n';

const reset = async () => {
  run(deps.db, 'DELETE FROM active_log WHERE world_id = ?', W);
  run(deps.db, 'DELETE FROM combatants WHERE world_id = ?', W);
  run(deps.db, 'UPDATE combat SET active = 0, round = 1, turn = 0 WHERE world_id = ?', W);
  await ok('PATCH', w('/settings'), T.gm, { creatureTurns: 'suggest', squireTurnHelp: true });
  model.seen.length = 0;
};
/** Spitter (15), Jess (10), a hidden Shadow (1), Tom (0). */
const lineUp = async () => {
  ID.spitter = (await ok('POST', w('/live/combatants'), T.gm, { name: 'Cave Spitter', initiative: 15, hp: 15, maxHp: 15, ac: 12, statblockPage: ID.page })).id;
  ID.jessC = (await ok('POST', w('/live/combatants'), T.gm, { name: 'Jessamine', initiative: 10, hp: 20, maxHp: 20, accountId: ID.jess })).id;
  ID.shadow = (await ok('POST', w('/live/combatants'), T.gm, { name: 'Lurking Shadow', initiative: 1, hp: 9, maxHp: 9, hidden: true })).id;
  ID.tomC = (await ok('POST', w('/live/combatants'), T.gm, { name: 'Tomas', initiative: 0, hp: 18, maxHp: 18, accountId: ID.tom })).id;
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-turnhelp-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fake, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_MODEL_CHAT_URL: 'http://chat.test/v1', ALX_MODEL_CHAT_MODEL: 'fake-chat' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' });
  ID.gm = gm.account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Turnland', gmAccountId: ID.gm })).id;
  for (const [name, ch] of [['jess', 'Jessamine'], ['tom', 'Tomas']]) {
    const inv = await ok('POST', w('/invites'), T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: ch });
    T[name] = j.token; ID[name] = j.account.id;
  }
  ID.page = (await ok('PUT', w('/library/pages'), T.gm, { path: 'gm/Cave Spitter', visibility: 'gm', markdown: SPITTER })).id;
  // Jess's own sheet: a rapier attack (+5) and a healing potion.
  run(deps.db, 'INSERT INTO sheets (world_id, account_id, hp, max_hp, temp_hp, conditions, modules, updated_at) VALUES (?, ?, 20, 20, 0, ?, ?, ?)', W, ID.jess, '[]', JSON.stringify([{ id: 'm1', type: 'character', title: 'Character', data: { attacks: [{ name: 'Rapier', hit: 5, damage: '1d8+3 piercing' }] } }]), new Date().toISOString());
  await ok('GET', w('/active'), T.gm); // the first request tells the card runner which port to call
});
after(() => { server?.close(); server?.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestTurnHelp_StatBlockTemperAndDice', () => {
  const goblin = '### Traits\n\n**Nimble Escape.** The goblin can take the Disengage or Hide action as a bonus action.\n\n### Actions\n\n**Scimitar.** Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 5 (1d6 + 2) slashing damage.\n\n**Shortbow.** Ranged Weapon Attack: +4 to hit, range 80/320 ft., one target. Hit: 5 (1d6 + 2) piercing damage.';
  const acts = parseActions(goblin);
  assert.deepEqual(acts.map((a) => [a.name, a.kind, a.toHit, a.damage]), [['Scimitar', 'melee', 4, '1d6 + 2'], ['Shortbow', 'ranged', 4, '1d6 + 2']]);
  // 2024 wording, and a Multiattack.
  const ogre = parseActions('### Actions\n\n**Multiattack.** The ogre makes two Greatclub attacks.\n\n**Greatclub.** *Melee Attack Roll:* +6, reach 5 ft. *Hit:* 13 (2d8 + 4) Bludgeoning damage.');
  assert.equal(ogre.find((a) => a.name === 'Greatclub')?.toHit, 6);
  assert.equal(attacksPerTurn(ogre), 2);
  const spit = parseActions(SPITTER)[0];
  assert.deepEqual([spit.kind, spit.saveDc, spit.saveAbility, spit.damage, spit.condition], ['save', 30, 'constitution', '1d1 + 6', 'poisoned']);
  // The stat block moves the odds; a hurt creature leans cautious. Every temper keeps a chance.
  const wGob = temperWeights(goblin);
  assert.ok(wGob.cunning > temperWeights('').cunning);
  assert.ok(temperWeights('', { hpFrac: 0.2 }).cautious > temperWeights('').cautious);
  assert.ok(Object.values(temperWeights('rampage frenzy', { int: 2 })).every((v) => v >= 5));
  // The d100 decides, not the model: low rolls are the first temper, high ones the last.
  assert.equal(rollTemper(wGob, () => 1).temper, 'aggressive');
  assert.equal(rollTemper(wGob, () => 100).temper, 'wild');
  // Real dice resolve the attack: a 15 + 4 hits AC 14; a natural 1 always misses.
  const foe = { id: 'c1', name: 'Jess', statblock_page: null, hp: 5, max_hp: 20, ac: 14, is_pc: true, hidden: false, effects: [], concentration: null };
  const hit = resolve(acts[0], foe, 1, (n) => (n === 20 ? 15 : 3));
  assert.equal(hit.damage, 5);
  assert.deepEqual(hit.calls, [{ tool: 'damage_combatant', args: { combatant: 'c1', amount: 5 } }]);
  assert.equal(resolve(acts[0], foe, 1, () => 1).calls.length, 0);
  // Aggressive takes the hardest hit at the weakest foe; cautious keeps to range; cunning adds its bonus-action trick.
  const foes = [foe, { ...foe, id: 'c2', name: 'Tom', hp: 18 }];
  assert.equal(rulesPick('aggressive', acts, foes, { hpFrac: 1, text: goblin }, () => 1).target?.id, 'c1');
  assert.equal(rulesPick('cautious', acts, foes, { hpFrac: 1, text: goblin }, () => 1).action?.name, 'Shortbow');
  assert.match(rulesPick('cunning', acts, foes, { hpFrac: 1, text: goblin }, () => 1).movement, /Disengages or Hides/);
});

test('TestTurnHelp_CreatureCardApproveRerollDismiss', async () => {
  await reset();
  inSession(true);
  try {
  await lineUp();
  await ok('PUT', w('/live/combat'), T.gm, { active: true });
  await settle();
  let cards = turnCards();
  assert.equal(cards.length, 1, 'the spitter\'s turn has a card');
  const c = cards[0];
  assert.equal(c.status, 'pending');
  assert.equal(c.tool, 'creature_turn');
  assert.equal(c.source, 'rules', 'the fake model answers nothing usable: the rules pick');
  const p = JSON.parse(c.args);
  assert.ok(['aggressive', 'cautious', 'cunning', 'wild'].includes(p.temper));
  assert.ok(p.temperRoll >= 1 && p.temperRoll <= 100);
  assert.equal(p.action, 'Spit');
  assert.ok([ID.jessC, ID.tomC].includes(p.target.id), 'it goes for a player character, never its hidden ally');
  assert.equal(p.needsSave, true);
  assert.match(c.summary, /^Cave Spitter \((aggressive|cautious|cunning|wild)\): Spit on (Jessamine|Tomas), if the save fails\./);
  // Players never see the card or the routes.
  assert.equal((await call('GET', w('/active/turn'), T.jess)).status, 403);
  assert.equal((await call('POST', w(`/active/log/${c.id}/reroll`), T.jess)).status, 403);
  // Reroll: a new card for the same turn, the old one gone.
  const again = await ok('POST', w(`/active/log/${c.id}/reroll`), T.gm);
  assert.equal(again.status, 'pending');
  cards = turnCards();
  assert.equal(cards.find((x) => x.id === c.id).status, 'dismissed');
  // Approve: the failed save is applied to the tracker (7 poison and Poisoned), with an undo.
  const done = await ok('POST', w(`/active/log/${again.id}/approve`), T.gm);
  assert.equal(done.status, 'done');
  const tid = (done.args as any).target.id;
  const hit = (await ok('GET', w('/live/combat'), T.gm)).combatants.find((x: any) => x.id === tid);
  assert.equal(hit.hp, tid === ID.jessC ? 13 : 11);
  assert.ok(hit.effects.some((e: any) => e.name === 'Poisoned'));
  assert.equal(done.reversible, true);
  // Asking again on the same turn makes no second card by itself; a repeat emit of the same turn changes nothing.
  await ok('PATCH', w(`/live/combatants/${ID.spitter}`), T.gm, { damage: 1 });
  await settle();
  assert.equal(turnCards().filter((x) => x.status === 'pending').length, 0);
  // Next turn: the old cards for past turns expire; Jess is a player, so no creature card.
  await ok('POST', w('/live/combat/next'), T.gm);
  await settle();
  assert.equal(turnCards().filter((x) => x.status === 'pending').length, 0);
  // The hidden Shadow is the GM's creature too: a card, still never shown to players.
  await ok('POST', w('/live/combat/next'), T.gm);
  await settle();
  const sh = turnCards().filter((x) => x.status === 'pending');
  assert.equal(sh.length, 1);
  assert.equal(JSON.parse(sh[0].args).combatant.id, ID.shadow);
  await ok('POST', w(`/active/log/${sh[0].id}/dismiss`), T.gm);
  } finally { inSession(false); }
});

test('TestTurnHelp_CreatureSettingOffAndAuto', async () => {
  await reset();
  inSession(true);
  try {
  await ok('PATCH', w('/settings'), T.gm, { creatureTurns: 'off' });
  await lineUp();
  await ok('PUT', w('/live/combat'), T.gm, { active: true });
  await settle();
  assert.equal(turnCards().length, 0, 'off: nothing');
  await reset();
  await ok('PATCH', w('/settings'), T.gm, { creatureTurns: 'auto' });
  // A creature with no stat block: auto logs its turn without a card.
  await ok('POST', w('/live/combatants'), T.gm, { name: 'Mystery Beast', initiative: 20, hp: 10, maxHp: 10 });
  await lineUp();
  await ok('PUT', w('/live/combat'), T.gm, { active: true });
  await settle();
  const rows = turnCards();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'done', 'auto: applied and logged, no card');
  // An effect that waits on a save is never applied by itself, even on auto.
  await ok('POST', w('/live/combat/next'), T.gm);
  await settle();
  const spit = turnCards().find((x) => JSON.parse(x.args).combatant.id === ID.spitter);
  assert.equal(spit?.status, 'pending');
  const v = await ok('GET', w('/active'), T.gm);
  assert.equal(v.turns.creatures, 'auto');
  assert.equal(v.turns.squire, true);
  } finally { inSession(false); }
});

test('TestTurnHelp_CreatureModelInLiveSession', async () => {
  await reset();
  await lineUp();
  inSession(true);
  line('ln_tp1', 'GM', 'The spitter hisses at Jessamine from the cave mouth.', 'players');
  model.creature = '{"action": "spit", "target": "Jessamine", "movement": "lurches out of the dark", "narration": "It rears back and spits a gob of green venom."}';
  try {
    await ok('PUT', w('/live/combat'), T.gm, { active: true });
    await settle();
    const c = turnCards()[0];
    assert.equal(c.source, 'model');
    const p = JSON.parse(c.args);
    assert.equal(p.action, 'Spit');
    assert.equal(p.movement, 'lurches out of the dark');
    assert.equal(c.cue, 'It rears back and spits a gob of green venom.');
    const req = model.seen.find((b) => String(b.messages[0].content).startsWith('You decide one creature'));
    assert.ok(req, 'one model call');
    assert.equal(model.seen.filter((b) => String(b.messages[0].content).startsWith('You decide one creature')).length, 1);
    assert.equal(req.tools, undefined, 'no tools');
    assert.match(req.messages[0].content, new RegExp(p.temper), 'the dice-picked temper is in the prompt');
    assert.match(req.messages[1].content, /hisses at Jessamine/);
    // A target the model made up, or an action not on the stat block, is never used.
    model.creature = '{"action": "Dragon Breath", "target": "Somebody Else", "movement": "x", "narration": "y"}';
    const p2 = await ok('GET', w('/active/turn?combatant=spitter'), T.gm);
    assert.equal(p2.action, 'Spit');
    assert.ok([ID.jessC, ID.tomC].includes(p2.target.id));
    // The GM's tool: "what does the spitter do?" by name; an unknown name is a 404.
    assert.equal((await call('GET', w('/active/turn?combatant=dragon'), T.gm)).status, 404);
    const posted = await ok('POST', w('/active/turn'), T.gm, {});
    assert.equal(posted.card.status, 'pending');
    assert.equal(posted.proposal.combatant.id, ID.spitter);
  } finally { inSession(false); }
});

test('TestTurnHelp_SquireOffersOnlyToThatPlayer', async () => {
  await reset();
  await lineUp();
  await ok('PUT', w('/live/combat'), T.gm, { active: true });
  await ok('POST', w('/live/combat/next'), T.gm); // Jess
  await settle();
  // No session in play: nothing is offered by itself; she asks for it.
  assert.equal((await ok('GET', w('/helper/turn'), T.jess)).offer, null);
  await ok('POST', w('/helper/turn'), T.jess);
  const mine = await ok('GET', w('/helper/turn'), T.jess);
  assert.equal(mine.on, true);
  assert.ok(mine.offer, 'Jess has options for her turn');
  assert.equal(mine.offer.scripted, true, 'no live session: scripted, no model');
  assert.equal(model.seen.length, 0);
  assert.ok(mine.offer.options.length >= 2 && mine.offer.options.length <= 3);
  const atk = mine.offer.options.findIndex((o: any) => o.roll?.kind === 'attack');
  assert.ok(atk >= 0, 'an attack from her own sheet');
  assert.match(mine.offer.options[atk].text, /Rapier/);
  assert.equal(mine.offer.options[atk].roll.bonus, 5);
  assert.doesNotMatch(JSON.stringify(mine.offer), /Lurking Shadow/, 'a hidden foe is never named');
  // Only Jess: not Tom, not the GM.
  assert.equal((await ok('GET', w('/helper/turn'), T.tom)).offer, null);
  assert.equal((await ok('GET', w('/helper/turn'), T.gm)).offer, null);
  assert.equal((await call('POST', w('/helper/turn'), T.tom)).status, 409);
  // The roll: faces tapped at the table plus her bonus; or rolled here.
  const r = await ok('POST', w('/helper/turn/roll'), T.jess, { option: atk, spend: { rolls: [15] } });
  assert.equal(r.total, 20);
  const here = await ok('POST', w('/helper/turn/roll'), T.jess, { option: atk, spend: { count: 1 } });
  assert.ok(here.total >= 6 && here.total <= 25);
  assert.equal((await call('POST', w('/helper/turn/roll'), T.jess, { option: atk, spend: { rolls: [21] } })).status, 400);
  assert.equal((await call('POST', w('/helper/turn/roll'), T.tom, { option: 0, spend: { count: 1 } })).status, 409);
  // Off: no offer.
  await ok('PATCH', w('/settings'), T.gm, { squireTurnHelp: false });
  assert.equal((await ok('GET', w('/helper/turn'), T.jess)).on, false);
  assert.equal((await call('POST', w('/helper/turn'), T.jess)).status, 403);
});

test('TestTurnHelp_SquireModelSeesOnlyWhatPlayersSee', async () => {
  await reset();
  await ok('PUT', w('/helper/squire'), T.jess, { name: 'Pip', trait: 'a nervous halfling who loves pies' });
  await lineUp();
  inSession(true);
  line('ln_tq1', 'GM', 'The spitter is wounded and backs toward the tunnel.', 'players');
  line('ln_tq2', 'GM', 'GMSECRET_ASIDE the shadow will betray the spitter', 'gm');
  model.squire = 'Pip says:\n- Stab the Cave Spitter with your Rapier.\n- Drink nothing yet, you are fine.\n- Help Tomas flank it.';
  try {
    await ok('PUT', w('/live/combat'), T.gm, { active: true });
    await ok('POST', w('/live/combat/next'), T.gm);
    await settle();
    const offer = (await ok('GET', w('/helper/turn'), T.jess)).offer;
    assert.equal(offer.scripted, false);
    assert.equal(offer.squire, 'Pip');
    assert.equal(offer.options.length, 3);
    assert.equal(offer.options[0].roll?.label, 'Rapier attack', 'the roll comes from her sheet, not the model');
    const req = model.seen.find((b) => /Squire/.test(String(b.messages[0].content)));
    assert.ok(req);
    const all = JSON.stringify(req);
    assert.match(all, /Pip/);
    assert.match(all, /nervous halfling/);
    assert.match(all, /backs toward the tunnel/);
    assert.doesNotMatch(all, /GMSECRET_ASIDE/, 'never a GM aside');
    assert.doesNotMatch(all, /Lurking Shadow/, 'never a hidden foe');
    assert.doesNotMatch(all, /Pack Tactics|DC 30/, 'never the GM\'s stat block');
  } finally { inSession(false); }
});

test('TestTurnHelp_SquireScriptedWhenDown', () => {
  const kit: any = { name: 'Jess', hp: 0, maxHp: 20, conditions: [], dying: true, attacks: [], spells: [], canCast: null, potion: null };
  const o = scriptedOptions(kit, []);
  assert.equal(o[0].roll?.label, 'death save');
  const k2: any = { ...kit, hp: 6, dying: false, conditions: ['Prone'], attacks: [{ name: 'Rapier', hit: 5, damage: '1d8+3' }], potion: 'Potion of Healing' };
  const o2 = scriptedOptions(k2, [{ name: 'Goblin', health: null }]);
  assert.ok(o2.some((x) => x.roll?.kind === 'heal'), 'low on HP: the potion');
  assert.ok(o2.some((x) => /Stand up first/.test(x.text) && x.roll?.kind === 'attack'));
  assert.ok(o2.length <= 3);
});
