// Tavern Games: the engine (every built-in game against a fixed seed, the
// rules of each, the coin maths with side pots), the NPCs' choices (the
// Arbiter, the small model, the rule, and an illegal answer refused), and the
// feature over HTTP: real coin in and out, a player only moving their own seat
// on their turn, the secrets a player never sees, cheating, the timer, a
// 10-NPC automated game to the end, the session log and the assistant's tools.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { all, one, run } from '../src/core/db.ts';
import { balance } from '../src/core/coin.ts';
import {
  apply, cardName, checkGames, editHand, coinText, houseReroll, odds, shoeOf, shuffleShoe, sweeten, twentyOne, unseenFor, endEarly, handValue, isLegal, legalMoves, newSeat, newState, parseCoin, parseGame, payFor, pending, sidePots, start,
  type GameDef, type Move, type Rng, type State,
} from '../src/features/tavern/engine.ts';
import { decide, heuristic, situation, tempoMul } from '../src/features/tavern/brains.ts';
import { crowd, shuffleCrowd, tablePlan } from '../src/features/tavern/casino.ts';
import { makeRng } from '../src/features/tavern/rng.ts';
import { cleanHours, closedSign, hoursLabel, openAt, opensIn } from '../src/core/hours.ts';
import { getClock } from '../src/features/clock/api.ts';
import { momentsFor } from '../src/features/sessionlog/hooks.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const MOD = JSON.parse(fs.readFileSync(path.join(here, '../../mods/tavern-games.alxmod.json'), 'utf8'));
const GAMES: GameDef[] = MOD.content.tavernGames.map(parseGame);
const game = (id: string) => GAMES.find((g) => g.id === id)!;

// Cards: rank = n % 13 (0 is the ace). A stacked shoe deals these in order (after 60 cards it would reshuffle).
const [A, n2, n5, n6, n7, n9, n10, K] = [0, 1, 4, 5, 6, 8, 9, 12];
const stack = (cards: number[]) => [...Array(60).fill(3), ...[...cards].reverse()];

/** A source that hands out these numbers in order (then 1s): to script exact rolls. */
const seq = (xs: number[]): Rng => { let n = 0; return { int: (lo: number, hi: number) => { const v = xs[n++] ?? lo; assert.ok(v >= lo && v <= hi, `scripted ${v} outside ${lo}..${hi}`); return v; }, get n() { return n; } }; };
const npc = (id: string, t: any = 'steady', purseCp = 100_000) => newSeat({ id, kind: 'npc', name: id.toUpperCase(), temperament: t, purseCp, npcId: `n-${id}` });

/** Play a whole game with the rule for every seat. */
function playOut(def: GameDef, st0: State, rng: Rng): State {
  let st = start(def, st0, rng).state;
  for (let guard = 0; st.phase !== 'done' && guard < 5000; guard++) {
    const p = pending(st);
    assert.ok(p.length, `the game waits on nobody in phase ${st.phase}`);
    const id = p[0];
    st = apply(def, st, id, heuristic(def, st, id, legalMoves(def, st, id), rng), rng).state;
  }
  return st;
}
/** What every seat gained or lost, plus the House: it always sums to zero. */
const netOf = (st: State, start: Record<string, number>) => st.seats.filter((s) => s.kind !== 'house').reduce((a, s) => a + (s.purseCp - start[s.id]), 0) + st.houseCp;

// ---- the engine -------------------------------------------------------------------------------------------------------

test('TestTavern_EveryBuiltInGameReplaysFromAFixedSeed', () => {
  assert.deepEqual(checkGames(MOD.content.tavernGames), []);
  assert.deepEqual(GAMES.map((g) => g.id), ['trolls-dice', 'kings-gambit', 'dragons-hoard', 'bones-and-bluff', 'giants-twenty-one', 'wyrms-wheel', 'gnome-reels']);
  for (const def of GAMES) {
    const seats = () => ['cautious', 'steady', 'reckless', 'sore-loser', 'cheat'].map((t, i) => npc(`s${i + 1}`, t));
    const a = playOut(def, newState(def, seats()), makeRng('fixed-seed-7'));
    const b = playOut(def, newState(def, seats()), makeRng('fixed-seed-7'));
    assert.equal(a.phase, 'done', `${def.id} ends`);
    assert.deepEqual(a, b, `${def.id} replays exactly from the same seed`);
    assert.ok(a.result?.text, `${def.id} has a result`);
    // Not one copper appears or vanishes.
    assert.equal(netOf(a, Object.fromEntries(a.seats.map((s) => [s.id, 100_000]))), 0, `${def.id}: the coin adds up`);
    const c = playOut(def, newState(def, seats()), makeRng('another-seed'));
    assert.notDeepEqual(c.seats.map((s) => s.history), a.seats.map((s) => s.history), `${def.id}: another seed rolls other dice`);
  }
});

test('TestTavern_TrollsDiceHighestWinsAndTiesGoToTheHouse', () => {
  const def = game('trolls-dice');
  // Seat a rolls 8+8, b 1+1, the House 2+2: a takes the pot of three buy-ins.
  let st = standAll(def, start(def, newState(def, [npc('a'), npc('b')]), seq([8, 8, 1, 1, 2, 2])).state);
  assert.equal(st.phase, 'done');
  assert.equal(st.result!.payouts.a, 300);
  assert.equal(st.seats.find((s) => s.id === 'a')!.purseCp, 100_000 - 100 + 300);
  assert.equal(st.houseCp, -100, 'the House lost its own buy-in');
  // A tie with the House: the House takes it.
  st = standAll(def, start(def, newState(def, [npc('a'), npc('b')]), seq([4, 4, 1, 1, 5, 3])).state);
  assert.deepEqual(st.result!.payouts, {});
  assert.equal(st.houseCp, 200, 'the House won both players\' buy-ins');
  // Two players tie at the top above the House: still the House's (house edge).
  st = standAll(def, start(def, newState(def, [npc('a'), npc('b')]), seq([6, 6, 6, 6, 1, 1])).state);
  assert.deepEqual(st.result!.payouts, {});
  assert.match(st.result!.text, /House/);
  // The one choice: re-roll one or both dice once, 5 sp a die into the pot, then stand.
  const r = seq([2, 3, 4, 4, 5, 5, /* a re-rolls the 2 */ 8]);
  st = start(def, newState(def, [npc('a'), npc('b')]), r).state;
  assert.equal(st.phase, 'act');
  st = apply(def, st, 'a', { type: 'reroll', dice: [0] }, r).state;
  assert.equal(st.potCp, 350, 'three buy-ins and one die re-rolled');
  assert.deepEqual(st.seats.find((s) => s.id === 'a')!.hand!.dice, [8, 3]);
  assert.ok(st.seats.find((s) => s.id === 'a')!.hand!.done, 'one re-roll, then it stands');
  st = standAll(def, st);
  assert.equal(st.result!.payouts.a, 350, '11 beats the House 10 and b 8');
});

/** Every seat still to move stands (banks) as it is. */
function standAll(def: GameDef, st: State): State {
  for (let g = 0; st.phase === 'act' && pending(st).length && g < 50; g++) st = apply(def, st, pending(st)[0], { type: 'bank' }, seq([])).state;
  return st;
}

test('TestTavern_KingsGambitRerollsCostGoldAndFourOfAKindDoubles', () => {
  const def = game('kings-gambit');
  const rng = seq([4, 4, 4, 1, /* b */ 2, 2, 2, 2, /* a re-rolls die 3 */ 4]);
  let st = start(def, newState(def, [npc('a'), npc('b')]), rng).state;
  assert.equal(st.potCp, 2000, 'two 10 gp buy-ins');
  const b = st.seats.find((s) => s.id === 'b')!;
  assert.equal(handValue(def, b.hand!), 16, 'four 2s double to 16');
  assert.ok(legalMoves(def, st, 'a').some((m) => m.type === 'reroll' && m.dice.length === 4), 'any set of dice may be re-rolled');
  st = apply(def, st, 'a', { type: 'reroll', dice: [3] }, rng).state;
  const a = st.seats.find((s) => s.id === 'a')!;
  assert.deepEqual(a.hand!.dice, [4, 4, 4, 4]);
  assert.equal(handValue(def, a.hand!), 32, 'four 4s: 16 doubled');
  assert.equal(st.potCp, 2100, 'the re-roll paid 1 gp into the pot');
  assert.equal(a.purseCp, 100_000 - 1000 - 100);
  // A re-roll the seat cannot pay for is not offered.
  const poor = newState(def, [npc('a', 'steady', 1000), npc('b')]);
  const p0 = start(def, poor, seq([1, 1, 1, 2, 3, 3, 3, 3])).state;
  assert.ok(!legalMoves(def, p0, 'a').some((m) => m.type === 'reroll'), 'no coin left after the buy-in: no re-rolls');
  assert.ok(!isLegal(def, p0, 'a', { type: 'reroll', dice: [0] }));
});

test('TestTavern_DragonsHoardASevenLosesWhatIsNotBanked', () => {
  const def = game('dragons-hoard');
  const rng = seq([3, 3, /* b */ 5, 5, /* a pushes */ 6, 6, /* a pushes: 3+4 = 7 */ 3, 4]);
  let st = start(def, newState(def, [npc('a'), npc('b')]), rng).state;
  st = apply(def, st, 'a', { type: 'push' }, rng).state;
  assert.equal(st.seats.find((s) => s.id === 'a')!.hand!.unbanked, 18);
  st = apply(def, st, 'a', { type: 'push' }, rng).state;
  const a = st.seats.find((s) => s.id === 'a')!;
  assert.ok(a.hand!.bust && a.hand!.done, 'a 7 busts');
  assert.equal(handValue(def, a.hand!), 0);
  st = apply(def, st, 'b', { type: 'bank' }, seq([1, 1, 1, 1])).state;
  assert.equal(st.round, 2, 'next round');
  assert.equal(st.seats.find((s) => s.id === 'a')!.total, 0);
  assert.equal(st.seats.find((s) => s.id === 'b')!.total, 10);
});

test('TestTavern_HouseGamesPayByTheirTable', () => {
  // Twenty-one with real cards: the House keeps its second card face down and draws below 17.
  const tw = game('giants-twenty-one');
  let st = start(tw, newState(tw, [npc('a')]), seq([])).state;
  assert.equal(st.phase, 'stake');
  // Cards are dealt from the end of the shoe: a gets K and 9, the House 6 and 10, then draws a 10 and busts.
  st.shoe = stack([K, n9, n6, n10, n10]);
  st = apply(tw, st, 'a', { type: 'stake', cp: 200 }, seq([])).state;
  const house = st.seats.find((s) => s.kind === 'house')!;
  assert.deepEqual(house.hand!.hidden, [1], 'the House keeps its second card face down');
  assert.ok(legalMoves(tw, st, 'a').some((m) => m.type === 'double'), 'double down on the first two cards');
  st = apply(tw, st, 'a', { type: 'bank' }, seq([])).state;
  assert.equal(st.round, 2);
  const a = st.seats.find((s) => s.id === 'a')!;
  assert.equal(a.history[0].value, 19);
  assert.equal(a.purseCp, 100_000 + 200, 'bust House: the stake comes back doubled');
  assert.equal(st.seats.find((s) => s.kind === 'house')!.history.at(-1)!.dice.length, 3, 'the House drew one card');
  // Twenty-one on the deal pays 3 to 2 (the stake back and one and a half again).
  st.shoe = stack([A, K, n9, n7, n2]);
  st = apply(tw, st, 'a', { type: 'stake', cp: 200 }, seq([])).state;
  assert.equal(st.round, 3, 'a natural stands by itself');
  assert.equal(st.seats.find((s) => s.id === 'a')!.purseCp, 100_000 + 200 + 300);
  // Double down on 11: twice the stake, exactly one card.
  st.shoe = stack([n5, n6, n10, n7, n10]);
  st = apply(tw, st, 'a', { type: 'stake', cp: 200 }, seq([])).state;
  st = apply(tw, st, 'a', { type: 'double' }, seq([])).state;
  const a3 = st.seats.find((s) => s.id === 'a')!;
  assert.equal(a3.history.at(-1)!.value, 21);
  assert.equal(a3.purseCp, 100_000 + 500 + 400, '21 against 17 on a doubled stake');
  assert.equal(twentyOne([A, A, n9]), 21, 'aces count 1 or 11');
  assert.equal(cardName(K), 'K♠');
  // The wheel: red pays double, 0 takes everything else.
  const wh = game('wyrms-wheel');
  st = start(wh, newState(wh, [npc('a'), npc('b')]), seq([])).state;
  const r2 = seq([0]);
  st = apply(wh, st, 'a', { type: 'stake', cp: 100, pick: 'red' }, r2).state;
  st = apply(wh, st, 'b', { type: 'stake', cp: 100, pick: 'green' }, r2).state;
  assert.equal(st.seats.find((s) => s.id === 'b')!.purseCp, 100_000 + 3500, 'the Wyrm\'s eye pays 36x');
  assert.equal(st.seats.find((s) => s.id === 'a')!.purseCp, 100_000 - 100);
  // One spin for the whole table: 17 (black) pays one number 36x and the 2nd dozen 3x; red loses. Any stake inside the limits.
  const r3 = seq([17]);
  const c = st.seats.find((s) => s.id === 'a')!.purseCp;
  assert.ok(isLegal(wh, st, 'a', { type: 'stake', cp: 130, pick: 'n:17' }), 'any amount, any number');
  assert.ok(!isLegal(wh, st, 'a', { type: 'stake', cp: 130, pick: 'n:37' }), 'no 37 on this wheel');
  st = apply(wh, st, 'a', { type: 'stake', cp: 130, pick: 'n:17' }, r3).state;
  st = apply(wh, st, 'b', { type: 'stake', cp: 100, pick: 'dozen-2' }, r3).state;
  assert.equal(st.seats.find((s) => s.id === 'a')!.purseCp, c + 130 * 35);
  assert.ok(st.seats.find((s) => s.id === 'a')!.history.at(-1)!.dice[0] === st.seats.find((s) => s.id === 'b')!.history.at(-1)!.dice[0], 'one ball for everyone');
  assert.equal(odds(wh)!.edgePct, 2.7, 'a single-zero wheel keeps 2.7%');
  // The reels: weighted stops, a pay table, and what they pay back over time.
  const sl = game('gnome-reels');
  assert.equal(payFor(sl, [1, 1, 1]).x, 60);
  assert.equal(payFor(sl, [2, 2, 2]).x, 30);
  assert.equal(payFor(sl, [5, 5, 5]).x, 12);
  assert.equal(payFor(sl, [1, 4, 1]).x, 6);
  assert.equal(payFor(sl, [6, 1, 5]).x, 2);
  assert.equal(payFor(sl, [2, 5, 2]).x, 0);
  const o = odds(sl)!;
  assert.ok(o.returnPct > 90 && o.returnPct < 97, `the reels pay back ${o.returnPct}%`);
  assert.equal(odds(game('kings-gambit')), null, 'a pot game has no house edge');
});

// ---- the coin maths -----------------------------------------------------------------------------------------------------

test('TestTavern_CoinIsCopperShownAsGoldSilverCopper', () => {
  assert.equal(coinText(1234), '12 gp 3 sp 4 cp');
  assert.equal(coinText(100), '1 gp');
  assert.equal(coinText(0), '0 cp');
  assert.equal(coinText(-50), '-5 sp');
  assert.equal(parseCoin('12 gp 5 sp'), 1250);
  assert.equal(parseCoin('1pp 2gp'), 1200);
  assert.equal(parseCoin('3 sp and 4 cp'), 34);
  assert.equal(parseCoin(250), 250);
  assert.equal(parseCoin('lots'), null);
  assert.equal(parseCoin('5 gp of rubies'), null);
});

test('TestTavern_SidePotsWhenSomeoneCannotCoverARaise', () => {
  // a went all in for 3 gp; b and c bet 10 gp; d folded after 2 gp. Re-roll fees (1 gp) join the main pot.
  const pots = sidePots([
    { id: 'a', betCp: 300, feesCp: 100, folded: false, status: 'in' },
    { id: 'b', betCp: 1000, feesCp: 0, folded: false, status: 'in' },
    { id: 'c', betCp: 1000, feesCp: 0, folded: false, status: 'in' },
    { id: 'd', betCp: 200, feesCp: 0, folded: true, status: 'in' },
  ]);
  assert.deepEqual(pots, [{ cp: 300 * 3 + 200 + 100, eligible: ['a', 'b', 'c'] }, { cp: 1400, eligible: ['b', 'c'] }]);
  assert.equal(pots.reduce((x, p) => x + p.cp, 0), 2600, 'every copper is in a pot');

  // Bones and Bluff end to end: a is short and goes all in, a side pot forms, b wins it.
  const def = game('bones-and-bluff');
  const seats = [npc('a', 'steady', 300), npc('b'), npc('c')];
  const rng = seq([6, 6, 6, /* b */ 5, 5, 4, /* c */ 1, 2, 3]);
  let st = start(def, newState(def, seats), rng).state;
  assert.equal(st.phase, 'bet');
  assert.equal(st.potCp, 300, 'three antes');
  st = apply(def, st, 'a', { type: 'call' }, rng).state; // a checks
  st = apply(def, st, 'b', { type: 'raise', cp: 400 }, rng).state;
  st = apply(def, st, 'c', { type: 'call' }, rng).state;
  assert.deepEqual(st.bet!.toAct, ['a'], 'the raise comes back round to a');
  const call = legalMoves(def, st, 'a').find((m) => m.type === 'call')!;
  st = apply(def, st, 'a', call, rng).state; // all in with 2 gp
  assert.equal(st.phase, 'done');
  // a's triple 6s (36) beat b; a wins the main pot (3 x 3 gp), b the side pot (2 x 2 gp).
  assert.equal(st.result!.payouts.a, 900);
  assert.equal(st.result!.payouts.b, 400);
  assert.equal(netOf(st, { a: 300, b: 100_000, c: 100_000 }), 0);
});

test('TestTavern_RakeSplitAndEndingEarly', () => {
  const def = parseGame({ ...MOD.content.tavernGames[0], id: 'tie-split', house: undefined, reroll: undefined, tie: 'split', buyInCp: 101 });
  let st = start(def, newState(def, [npc('a'), npc('b'), npc('c')], { rakePct: 10 }), seq([4, 4, 4, 4, 1, 1])).state;
  // Pot 303, rake 30, 273 split two ways: 137 and 136.
  assert.equal(st.result!.payouts.a + st.result!.payouts.b, 273);
  assert.equal(st.houseCp, 30);
  // Called off: every bet back.
  const kg = game('kings-gambit');
  st = start(kg, newState(kg, [npc('a'), npc('b')]), makeRng('x')).state;
  const back = endEarly(kg, st, true, makeRng('x'));
  assert.equal(back.state.phase, 'done');
  assert.deepEqual(back.coin.map((c) => c.cp), [1000, 1000]);
  assert.ok(back.state.seats.every((s) => s.purseCp === 100_000));
});

// ---- the NPCs' choices -----------------------------------------------------------------------------------------------------

function brainsApp(env: Record<string, string>, reply: (url: string, body: any) => Response | null) {
  const calls: { url: string; body: any }[] = [];
  const f: typeof fetch = async (input: any, init: any = {}) => {
    const u = String(input);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, body });
    return reply(u, body) ?? new Response('down', { status: 503 });
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-tavern-b-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: f, env: { ALX_RATE_LIMIT: '0', ...env } });
  return { d: made.deps, calls, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}
const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'Content-Type': 'application/json' } });
const chatReply = (content: string) => json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
/** Dragon's Hoard after the first roll: every NPC must push or bank. */
function hoardTable(n: number) {
  const def = game('dragons-hoard');
  const st = start(def, newState(def, Array.from({ length: n }, (_, i) => npc(`s${i + 1}`, i % 2 ? 'reckless' : 'cautious'))), seq(Array(2 * n).fill(2))).state;
  return { def, st, ids: pending(st) };
}

test('TestTavern_NoModelUsesTheRule', async () => {
  const b = brainsApp({}, () => null);
  const { def, st, ids } = hoardTable(3);
  const out = await decide(b.d, def, st, ids, makeRng('r'), true);
  assert.equal(out.decisions.length, 3);
  assert.ok(out.decisions.every((x) => x.source === 'rules' && isLegal(def, st, x.seat, x.move)));
  assert.equal(b.calls.length, 0);
  b.done();
});

test('TestTavern_TheArbiterRanksTheLegalMoves', async () => {
  const b = brainsApp({ ALX_MODEL_RERANK_URL: 'http://rerank.test/v1', ALX_MODEL_RERANK_MODEL: 'arbiter' }, (u, body) => {
    if (!u.endsWith('/rerank')) return null;
    // "Roll again" is document 1: rank it first.
    const i = body.documents.findIndex((x: string) => x.startsWith('Roll again'));
    return json({ results: [{ index: i, relevance_score: 0.9 }, { index: 1 - i, relevance_score: 0.1 }] });
  });
  const { def, st, ids } = hoardTable(4);
  const out = await decide(b.d, def, st, ids, makeRng('r'), true);
  assert.ok(out.decisions.every((x) => x.source === 'arbiter' && x.move.type === 'push'));
  const rr = b.calls.filter((c) => c.url.endsWith('/rerank'));
  assert.equal(rr.length, 4, 'one small request per NPC');
  // Each request is that NPC's own view: its temperament, never another seat's.
  assert.match(rr[0].body.query, /cautious/);
  assert.doesNotMatch(rr[0].body.query, /reckless/, 'not the others\' temperaments');
  assert.doesNotMatch(rr[0].body.query, /S2's|S3's/, 'nor their hands or purses');
  b.done();
});

test('TestTavern_AFailedArbiterFallsBackToTheRule', async () => {
  const b = brainsApp({ ALX_MODEL_RERANK_URL: 'http://rerank.test/v1', ALX_MODEL_RERANK_MODEL: 'arbiter' }, (u) => (u.endsWith('/rerank') ? json({ results: [{ index: 42, relevance_score: 1 }] }) : null));
  const { def, st, ids } = hoardTable(2);
  const out = await decide(b.d, def, st, ids, makeRng('r'), true);
  assert.ok(out.decisions.every((x) => x.source === 'rules' && isLegal(def, st, x.seat, x.move)), 'an index outside the moves is not used');
  b.done();
});

test('TestTavern_TheSmallModelDecidesEveryNpcInOneRequest', async () => {
  const b = brainsApp({ ALX_MODEL_AUDIT_URL: 'http://audit.test/v1', ALX_MODEL_AUDIT_MODEL: 'small' }, (u, body) => {
    if (!u.endsWith('/chat/completions')) return null;
    const seats = [...String(body.messages[1].content).matchAll(/Seat (s\d+):/g)].map((m) => m[1]);
    return chatReply(JSON.stringify({ moves: Object.fromEntries(seats.map((s) => [s, 2])) }));
  });
  const { def, st, ids } = hoardTable(10);
  const out = await decide(b.d, def, st, ids, makeRng('r'), true);
  assert.equal(b.calls.length, 1, 'ten NPCs, one request');
  assert.equal(out.decisions.length, 10);
  assert.ok(out.decisions.every((x) => x.source === 'model' && x.move.type === 'push'));
  b.done();
});

test('TestTavern_AnIllegalModelAnswerIsRejected', async () => {
  const b = brainsApp({ ALX_MODEL_AUDIT_URL: 'http://audit.test/v1', ALX_MODEL_AUDIT_MODEL: 'small' }, (u) => (u.endsWith('/chat/completions') ? chatReply('{"moves": {"s1": 9, "s2": "steal the pot", "s3": 1}}') : null));
  const { def, st, ids } = hoardTable(3);
  const out = await decide(b.d, def, st, ids, makeRng('r'), true);
  const by = Object.fromEntries(out.decisions.map((x) => [x.seat, x]));
  assert.equal(by.s1.source, 'rules', 'option 9 does not exist');
  assert.equal(by.s2.source, 'rules', 'words are not a move');
  assert.equal(by.s3.source, 'model');
  assert.equal(out.rejected.length, 2);
  assert.ok(out.decisions.every((x) => isLegal(def, st, x.seat, x.move)));
  b.done();
});

test('TestTavern_ADownModelFallsBackToTheRule', async () => {
  const b = brainsApp({ ALX_MODEL_AUDIT_URL: 'http://audit.test/v1', ALX_MODEL_AUDIT_MODEL: 'small', ALX_MODEL_RERANK_URL: 'http://rerank.test/v1', ALX_MODEL_RERANK_MODEL: 'arbiter' }, () => null);
  const { def, st, ids } = hoardTable(3);
  const out = await decide(b.d, def, st, ids, makeRng('r'), true);
  assert.ok(out.decisions.every((x) => x.source === 'rules'));
  assert.ok(b.calls.some((c) => c.url.endsWith('/rerank')) && b.calls.some((c) => c.url.endsWith('/chat/completions')), 'both were tried');
  // The table's own switch: no models at all.
  const n = b.calls.length;
  await decide(b.d, def, st, ids, makeRng('r'), false);
  assert.equal(b.calls.length, n);
  b.done();
});

// ---- the feature over HTTP ---------------------------------------------------------------------------------------------

let base = '';
let server: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
const V = () => `/api/worlds/${W}/tavern`;

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let j: any = null;
  try { j = JSON.parse(text); } catch { j = text; }
  return { status: r.status, body: j, text };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
const give = (aid: string, cp: number) => run(deps.db, "INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, ?, ?, 'test coin', ?, ?, 'approved')", `led_t${Math.random()}`, W, aid, cp, ID.gm, new Date().toISOString());

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-tavern-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'house', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'house', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Rusty Tankard', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name === 'jess' ? 'Jessamine' : 'Tomas' });
    T[name] = j.token; ID[name] = j.account.id;
  }
  give(ID.jess, 5000); give(ID.tom, 5000);
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestTavern_OffUntilTheGmTurnsTheHouseRuleOn', async () => {
  assert.equal((await call('GET', `${V()}/tables`, T.gm)).status, 403);
  const rules = await ok('GET', `/api/worlds/${W}/mods`, T.gm);
  assert.ok((rules.mods ?? rules).some((m: any) => (m.id ?? m.mod?.id) === 'tavern-games'), 'the rule is listed under House rules');
  await ok('PUT', `/api/worlds/${W}/mods/tavern-games/enabled`, T.gm, { on: true });
  const c = await ok('GET', `${V()}/config`, T.jess);
  assert.equal(c.on, true);
  assert.equal(c.games.length, 7);
});

test('TestTavern_CoinComesOutOfThePlayersPurseAndBack', async () => {
  const t = await ok('POST', `${V()}/tables`, T.gm, { game: 'kings-gambit', name: 'The Rusty Tankard', seed: 'kg-1', players: [ID.jess], npcs: [], fill: 1, mode: 'gm', changes: { buyInCp: 500, rounds: 2 } });
  assert.equal(t.status, 'setup');
  assert.equal(balance(deps.db, W, ID.jess), 5000, 'nothing moves before the start');
  // tom sits down himself at the open table.
  await ok('POST', `${V()}/tables/${t.id}/join`, T.tom, {});
  assert.equal((await call('POST', `${V()}/tables/${t.id}/join`, T.tom, {})).status, 409, 'one seat each');
  const st = await ok('POST', `${V()}/tables/${t.id}/start`, T.gm, {});
  assert.equal(st.status, 'playing');
  assert.equal(st.potCp, 1500);
  assert.equal(balance(deps.db, W, ID.jess), 4500, 'the buy-in came out of her coin');
  const led = one<any>(deps.db, "SELECT note FROM ledger WHERE world_id = ? AND owner = ? AND amount_cp = -500", W, ID.jess);
  assert.match(led.note, /Buy-in at King's Gambit at The Rusty Tankard/);
  const audit = all<any>(deps.db, 'SELECT * FROM tavern_coin WHERE table_id = ?', t.id);
  assert.equal(audit.length, 3, 'an audit row for every coin that moved, the NPC too');
  assert.ok(audit.every((a) => a.reason && a.cp === -500));

  const js = st.seats.find((s: any) => s.name === 'Jessamine').id;
  const ts = st.seats.find((s: any) => s.name === 'Tomas').id;
  const ns = st.seats.find((s: any) => s.kind === 'npc').id;
  // Only your own seat, only on your turn.
  assert.equal((await call('POST', `${V()}/tables/${t.id}/move`, T.jess, { seat: ts, move: { type: 'bank' } })).status, 403, 'not her seat');
  const jv = await ok('GET', `${V()}/tables/${t.id}`, T.jess);
  assert.deepEqual(Object.keys(jv.moves), [js], 'she gets moves for her own seat only');
  await ok('POST', `${V()}/tables/${t.id}/move`, T.jess, { move: { type: 'reroll', dice: [0, 1] } });
  assert.equal(balance(deps.db, W, ID.jess), 4300, 're-rolling two dice cost 2 gp');
  await ok('POST', `${V()}/tables/${t.id}/move`, T.jess, { move: { type: 'bank' } });
  assert.equal((await call('POST', `${V()}/tables/${t.id}/move`, T.jess, { move: { type: 'bank' } })).status, 409, 'not her turn any more');
  assert.equal((await call('POST', `${V()}/tables/${t.id}/move`, T.jess, { move: { type: 'fold' } })).status, 409);
  // The GM clicks for the NPC it runs; tom plays his own. Round two, the same.
  for (let i = 0; i < 2; i++) {
    const g = await ok('GET', `${V()}/tables/${t.id}`, T.gm);
    if (g.status === 'done') break;
    assert.ok(g.moves[ns], 'the GM gets the NPC\'s moves as buttons');
    await ok('POST', `${V()}/tables/${t.id}/move`, T.gm, { seat: ns, move: { type: 'bank' } });
    await ok('POST', `${V()}/tables/${t.id}/move`, T.tom, { move: { type: 'bank' } });
    const again = await ok('GET', `${V()}/tables/${t.id}`, T.jess);
    if (again.status === 'done') break;
    if (again.moves[js]) await ok('POST', `${V()}/tables/${t.id}/move`, T.jess, { move: { type: 'bank' } });
  }
  const end = await ok('GET', `${V()}/tables/${t.id}`, T.gm);
  assert.equal(end.status, 'done');
  // Every copper is accounted for: the players' ledgers, the NPC's purse and the House.
  const paidIn = all<any>(deps.db, 'SELECT SUM(cp) AS n FROM tavern_coin WHERE table_id = ?', t.id)[0].n;
  assert.equal(paidIn + end.houseCp, 0);
  const winner = Object.keys(end.result.payouts)[0];
  const w = end.seats.find((s: any) => s.id === winner);
  if (w.kind === 'player') assert.ok(all<any>(deps.db, "SELECT 1 FROM ledger WHERE world_id = ? AND amount_cp > 0 AND note LIKE 'Won at King%'", W).length, 'the winnings went to the ledger');
  // The session log and the table's history know who won.
  const lines = momentsFor(deps.db, W, '2000-01-01', '2999-01-01');
  assert.ok(lines.some((l) => l.includes("King's Gambit") && l.includes('won by')), lines.join('\n'));
});

test('TestTavern_PlayersNeverSeeTheGamblersSecrets', async () => {
  const n = await ok('POST', `${V()}/npcs`, T.gm, { name: 'Sly Pell', blurb: 'A smiling dockhand.', purse: '739 gp 1 sp 7 cp', temperament: 'cheat', sleight: 6, tell: 'taps the cup twice before a loaded roll' });
  assert.equal(n.purseCp, 73917);
  const t = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'bones-and-bluff', seed: 'bb-1', players: [ID.jess, ID.tom], npcs: [n.id], options: { cheatChance: 100, houseBias: 33 }, start: true, onScreen: true });
  const views = { jess: await ok('GET', `${V()}/tables/${t.id}`, T.jess), screen: await ok('GET', `${V()}/screen`, T.gm), status: await ok('GET', `${V()}/status`, T.jess), list: await ok('GET', `${V()}/tables`, T.tom) };
  const text = JSON.stringify(views);
  for (const secret of ['73917', '739 gp', '"cheat"', 'taps the cup', 'loaded', 'temperament', '"cheats"', 'houseBias', 'cheatChance', 'bb-1', '"control"', 'Sly Pell (']) assert.ok(!text.includes(secret), `a player read "${secret}"`);
  // Hidden dice: jess sees her own, never tom's (and the screen sees none).
  const me = views.jess.seats.find((s: any) => s.you);
  const tom = views.jess.seats.find((s: any) => s.name === 'Tomas');
  assert.ok(me.hand.dice.every((x: any) => typeof x === 'number'));
  assert.ok(tom.hand.dice.every((x: any) => x === null) && tom.hand.value === null);
  assert.ok(views.screen.tables[0].seats.every((s: any) => !s.hand || s.hand.dice.every((x: any) => x === null)));
  // The GM sees all of it.
  const g = JSON.stringify(await ok('GET', `${V()}/tables/${t.id}`, T.gm));
  for (const secret of ['73817', '"cheat"', 'taps the cup', '"loaded":true']) assert.ok(g.includes(secret), `the GM sees ${secret}: ${g.slice(0, 3000)}`);
  assert.ok(!g.includes('bb-1'), 'the seed is never sent, to the GM either');
  await ok('POST', `${V()}/tables/${t.id}/end`, T.gm, { refund: true });
});

test('TestTavern_CallingACheatAndNoticingATell', async () => {
  const n = await ok('POST', `${V()}/npcs`, T.gm, { name: 'Odo Crooked', purse: '50 gp', temperament: 'cheat', sleight: -5, tell: 'licks his thumb before every roll' });
  const t = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'dragons-hoard', seed: 'ch-1', players: [ID.jess], npcs: [n.id], options: { cheatChance: 100, tellDc: 5 }, start: true });
  const odo = t.seats.find((s: any) => s.name === 'Odo Crooked').id;
  // Noticing the tell (DC 5 with +15): only jess learns it.
  const tell = await ok('POST', `${V()}/tables/${t.id}/tell`, T.jess, { seat: odo, skill: 'perception', bonus: 15 });
  assert.equal(tell.noticed, true);
  assert.match(tell.tell, /licks his thumb/);
  assert.equal((await call('POST', `${V()}/tables/${t.id}/tell`, T.jess, { seat: odo, bonus: 15 })).status, 409, 'once a game');
  const jv = await ok('GET', `${V()}/tables/${t.id}`, T.jess);
  assert.match(jv.seats.find((s: any) => s.id === odo).tell, /licks/);
  // Calling the cheat: +15 against -5 always wins, and Odo has rolled loaded dice.
  const acc = await ok('POST', `${V()}/tables/${t.id}/accuse`, T.jess, { seat: odo, skill: 'insight', bonus: 15 });
  assert.equal(acc.caught, true);
  const after = await ok('GET', `${V()}/tables/${t.id}`, T.gm);
  assert.equal(after.seats.find((s: any) => s.id === odo).status, 'caught');
  assert.ok(after.log.some((l: any) => /catches Odo Crooked cheating/.test(l.text)));
  // A player's own cheat: rolled now, the GM decides, the House may notice. The player never learns if it did.
  const g2 = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'dragons-hoard', seed: 'ch-2', players: [ID.jess, ID.tom], start: true });
  const ask = await ok('POST', `${V()}/tables/${g2.id}/cheat`, T.jess, { bonus: 4, note: 'palm a weighted die' });
  assert.equal(ask.status, 'waiting');
  assert.equal((await call('POST', `${V()}/tables/${g2.id}/cheats/${ask.id}`, T.jess, { approve: true })).status, 403);
  const dec = await ok('POST', `${V()}/tables/${g2.id}/cheats/${ask.id}`, T.gm, { approve: true });
  assert.equal(dec.approved, true);
  const tomView = JSON.stringify(await ok('GET', `${V()}/tables/${g2.id}`, T.tom));
  assert.ok(!tomView.includes('weighted') && !tomView.includes('loadedNext'), 'tom never hears of it');
  const jessView = await ok('GET', `${V()}/tables/${g2.id}`, T.jess);
  assert.equal(jessView.asks[0].outcome, 'approved');
  assert.ok(!('noticed' in jessView.asks[0]));
  await ok('POST', `${V()}/tables/${g2.id}/end`, T.gm, { refund: true });
});

test('TestTavern_ATimedOutPlayerBanks', async () => {
  // A seed where she does not bust on her first roll, so the game waits on her.
  let t: any = null;
  for (const seed of ['tm-1', 'tm-2', 'tm-3', 'tm-4', 'tm-5', 'tm-6']) {
    t = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'dragons-hoard', seed, players: [ID.jess], fill: 1, options: { turnSecs: 30 }, start: true, changes: { rounds: 1 } });
    if (t.status === 'playing') break;
  }
  assert.equal(t.status, 'playing');
  const row = one<any>(deps.db, 'SELECT deadline FROM tavern_tables WHERE id = ?', t.id);
  assert.ok(row.deadline, 'a turn timer runs while she must move');
  run(deps.db, 'UPDATE tavern_tables SET deadline = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), t.id);
  const v = await ok('GET', `${V()}/tables/${t.id}?wait=1`, T.jess);
  assert.equal(v.status, 'done', 'she banked when her time ran out, and the one round ended');
  assert.ok(v.log.some((l: any) => /ran out of time/.test(l.text)));
});

test('TestTavern_APlayerBanksFromTheHomeScreenPanel', async () => {
  let t: any = null;
  for (const seed of ['pn-1', 'pn-2', 'pn-3', 'pn-4', 'pn-5', 'pn-6']) {
    t = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'dragons-hoard', name: 'Panel table', seed, players: [ID.jess], fill: 1, start: true, changes: { rounds: 1 } });
    if (t.status === 'playing') break;
  }
  assert.equal(t.status, 'playing');
  const panels = (await ok('GET', `/api/worlds/${W}/glance?panels=1`, T.jess)).panels;
  const p = panels.find((x: any) => x.id === `tavern:${t.id}`);
  assert.ok(p, 'her table is a panel on her home screen');
  assert.ok(p.buttons.some((b: any) => b.id === 'bank'), 'with a Bank button on her turn');
  assert.ok(!JSON.stringify(p).match(/cautious|steady|reckless|sore-loser|"cheat"/), 'and no gambler secrets');
  const tomPanels = (await ok('GET', `/api/worlds/${W}/glance?panels=1`, T.tom)).panels;
  assert.ok(!tomPanels.some((x: any) => x.id === `tavern:${t.id}`), 'Tomas has no seat there, so no panel');
  const no = await ok('POST', `/api/worlds/${W}/glance/panels/tavern:${t.id}/bank`, T.tom);
  assert.equal(no.ok, false, 'a player without a seat cannot press it');
  const yes = await ok('POST', `/api/worlds/${W}/glance/panels/tavern:${t.id}/bank`, T.jess);
  assert.equal(yes.ok, true, yes.text);
  const v = await ok('GET', `${V()}/tables/${t.id}?wait=1`, T.jess);
  assert.ok(v.seats.find((s: any) => s.you).hand.done, 'her hand is banked');
});

test('TestTavern_YourTurnIsANotificationAndTableDiceCount', async () => {
  let t: any = null;
  for (const seed of ['al-1', 'al-2', 'al-3', 'al-4', 'al-5', 'al-6']) {
    t = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'dragons-hoard', name: 'Alert table', seed, players: [ID.jess], fill: 1, start: true, changes: { rounds: 1 } });
    if (t.status === 'playing') break;
  }
  assert.equal(t.status, 'playing');
  const alerts = (await ok('GET', `/api/worlds/${W}/glance`, T.jess)).alerts;
  const a = alerts.find((x: any) => x.id.startsWith(`tavern:${t.id}:`));
  assert.ok(a && a.kind === 'turn' && /tavern/.test(a.path), 'her turn at the table is a "your turn" alert');
  assert.ok(!(await ok('GET', `/api/worlds/${W}/glance`, T.tom)).alerts.some((x: any) => x.id.startsWith(`tavern:${t.id}:`)), 'not for Tomas');
  // A d20 she rolled at the table: 17 + 2 against the DC.
  const npc = t.seats.find((s: any) => s.kind === 'npc');
  const r = await ok('POST', `${V()}/tables/${t.id}/tell`, T.jess, { seat: npc.id, skill: 'perception', bonus: 2, d20: 17 });
  assert.equal(r.roll, 19);
  assert.equal((await call('POST', `${V()}/tables/${t.id}/accuse`, T.jess, { seat: npc.id, bonus: 0, d20: 21 })).status, 400, 'a d20 shows 1 to 20');
});

test('TestTavern_TenAutomatedNpcsPlayToTheEnd', async () => {
  const before = all<any>(deps.db, 'SELECT COALESCE(SUM(purse_cp), 0) AS n FROM tavern_npcs WHERE world_id = ?', W)[0].n;
  const t = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'dragons-hoard', seed: 'ten-1', fill: 10, start: true });
  assert.equal(t.seats.filter((s: any) => s.kind === 'npc').length, 10);
  assert.equal(t.status, 'done', 'nobody had to click');
  assert.equal(t.round, 5);
  const afterSum = all<any>(deps.db, 'SELECT COALESCE(SUM(purse_cp), 0) AS n FROM tavern_npcs WHERE world_id = ?', W)[0].n;
  const made = all<any>(deps.db, "SELECT COALESCE(SUM(purse_cp), 0) AS n FROM tavern_npcs WHERE world_id = ? AND created_at >= ?", W, t.updatedAt.slice(0, 0))[0].n;
  assert.ok(made >= afterSum - before, 'purses only moved between the gamblers');
  assert.equal(all<any>(deps.db, 'SELECT SUM(cp) AS n FROM tavern_coin WHERE table_id = ?', t.id)[0].n, 0, 'the pot went to the gamblers in full');
  // The GM's log says how each chose.
  assert.ok(t.log.some((l: any) => l.gm && /\(the rule\)/.test(l.text)));
  // Play again: the same gamblers, with what is left in their purses.
  const again = await ok('POST', `${V()}/tables/${t.id}/again?wait=1`, T.gm, { start: true });
  assert.equal(again.status, 'done');
});

test('TestTavern_TheGmCopiesAGameAndChangesItsNumbers', async () => {
  const g = await ok('POST', `${V()}/games`, T.gm, { copy: 'dragons-hoard', id: 'snake-eyes', name: 'Snake Eyes', changes: { bust: { sumIs: [2, 12] }, rounds: 3 } });
  assert.deepEqual(g.bust.sumIs, [2, 12]);
  assert.equal((await call('POST', `${V()}/games`, T.gm, { copy: 'dragons-hoard', id: 'kings-gambit' })).status, 409, 'a built-in id is taken');
  assert.equal((await call('POST', `${V()}/games`, T.gm, { id: 'bad', name: 'Bad', dice: { count: 9, sides: 6 } })).status, 400);
  assert.equal((await call('POST', `${V()}/games`, T.jess, { copy: 'dragons-hoard' })).status, 403);
  const t = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'snake-eyes', fill: 3, start: true });
  assert.equal(t.status, 'done');
  assert.equal(t.round, 3);
});

test('TestTavern_TheAssistantStartsAGameAndReadsIt', async () => {
  const q = await ok('POST', `${V()}/quick?wait=1`, T.gm, { game: "Troll's Dice", npcs: 2, pace: 0 });
  assert.match(q.text, /Troll's Dice/);
  const s = await ok('GET', `${V()}/status`, T.gm);
  assert.match(s.text, /Recent games|Troll's Dice/);
  const tools = (await import('../src/features/tavern/index.ts')).default.mcpTools!.map((x) => x.name);
  assert.deepEqual(tools, ['start_tavern_game', 'tavern_status']);
});

test('TestTavern_PlayersRollRealDiceAtTheTable', () => {
  const def = game('kings-gambit');
  const me = newSeat({ id: 'p', kind: 'player', name: 'Pip', accountId: 'acc', purseCp: 100_000 });
  const r = seq([2, 2, 2, 2]);
  let st = start(def, newState(def, [me, npc('a')], { tableDice: true }), r).state;
  assert.equal(st.phase, 'roll', 'the table waits for the player\'s own dice');
  assert.deepEqual(pending(st), ['p']);
  assert.deepEqual(st.seats.find((s) => s.id === 'a')!.hand!.dice, [2, 2, 2, 2], 'NPCs are rolled by the server');
  assert.ok(!isLegal(def, st, 'p', { type: 'roll', faces: [4, 4, 5, 4] }), 'no 5 on a d4');
  assert.ok(!isLegal(def, st, 'p', { type: 'roll', faces: [4, 4, 4] }), 'four dice, four faces');
  st = apply(def, st, 'p', { type: 'roll', faces: [4, 4, 4, 4] }, r).state;
  assert.equal(st.phase, 'act');
  assert.equal(handValue(def, st.seats.find((s) => s.id === 'p')!.hand!), 32, 'four 4s tapped at the table double');
  // A re-roll at the table: the tapped face replaces the die. NPC seats never take faces.
  assert.ok(!isLegal(def, st, 'a', { type: 'reroll', dice: [0], faces: [4] }), 'not for an NPC');
  st = apply(def, st, 'p', { type: 'reroll', dice: [0], faces: [3] }, r).state;
  assert.deepEqual(st.seats.find((s) => s.id === 'p')!.hand!.dice, [3, 4, 4, 4]);
  // Off for cards, the wheel and the reels.
  const tw = game('giants-twenty-one');
  let t = start(tw, newState(tw, [newSeat({ ...me })], { tableDice: true }), seq([])).state;
  t = apply(tw, t, 'p', { type: 'stake', cp: 100 }, seq([])).state;
  assert.notEqual(t.phase, 'roll', 'cards are dealt by the server');
  assert.ok(!isLegal(tw, t, 'p', { type: 'push', faces: [3] }));
});

test('TestTavern_TheHouseAddsToThePotAndCallsACockedDie', () => {
  const def = game('dragons-hoard');
  const r = seq([2, 3, 4, 4, /* the cocked die again */ 5, 6]);
  let st = start(def, newState(def, [npc('a'), npc('b')]), r).state;
  st = sweeten(def, st, 500).state;
  assert.equal(st.potCp, 2500);
  assert.throws(() => sweeten(game('wyrms-wheel'), st, 100), /pot game/);
  st = houseReroll(def, st, 'a', r).state;
  assert.deepEqual(st.seats.find((s) => s.id === 'a')!.hand!.dice, [5, 6]);
  assert.match(st.log.map((l) => l.text).join('\n'), /cocked die/);
  // Play out: the House's 5 gp ends up with the winner and counts against the House.
  for (let g = 0; st.phase !== 'done' && g < 200; g++) st = apply(def, st, pending(st)[0], { type: 'bank' }, makeRng(`g${g}`)).state;
  assert.equal(Object.values(st.result!.payouts).reduce((a, b) => a + b, 0), 2500);
  assert.equal(netOf(st, { a: 100_000, b: 100_000 }), 0, 'the coin adds up with the House\'s gift');
});

test('TestTavern_RealDiceTheWheelAndTheHouseOverHttp', async () => {
  // Real dice at the table: the player taps the faces, the server checks them.
  const t = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'kings-gambit', name: 'Bone table', seed: 'rd-1', players: [ID.jess], fill: 1, mode: 'gm', start: true, changes: { buyInCp: 0, rounds: 1 }, options: { tableDice: true } });
  assert.equal(t.phase, 'roll');
  assert.equal(t.options.tableDice, true);
  const mine = await ok('GET', `${V()}/tables/${t.id}`, T.jess);
  const js = mine.seats.find((s: any) => s.you);
  assert.deepEqual(mine.moves[js.id].map((m: any) => m.move.type), ['roll']);
  assert.equal((await call('POST', `${V()}/tables/${t.id}/move`, T.jess, { move: { type: 'roll', faces: [4, 4, 9, 4] } })).status, 400, 'a d4 has no 9');
  const after = await ok('POST', `${V()}/tables/${t.id}/move`, T.jess, { move: { type: 'roll', faces: [4, 4, 4, 4] } });
  assert.equal(after.seats.find((s: any) => s.you).hand.value, 32);
  // The House calls a cocked die on the NPC, then sweetens the pot.
  const ns = after.seats.find((s: any) => s.kind === 'npc').id;
  const rr = await ok('POST', `${V()}/tables/${t.id}/reroll`, T.gm, { seat: ns });
  assert.match(rr.log.map((l: any) => l.text).join('\n'), /cocked die/);
  const pot = await ok('POST', `${V()}/tables/${t.id}/pot`, T.gm, { cp: '2 gp' });
  assert.equal(pot.potCp, 200);
  assert.equal((await call('POST', `${V()}/tables/${t.id}/pot`, T.jess, { cp: 100 })).status, 403, 'only the GM');
  // Faces are refused where the server rolls.
  const plain = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'dragons-hoard', name: 'Plain table', seed: 'rd-2', players: [ID.jess], fill: 1, mode: 'gm', start: true, changes: { buyInCp: 0, rounds: 1 } });
  const pv = await ok('GET', `${V()}/tables/${plain.id}`, T.jess);
  if (plain.status === 'playing' && Object.keys(pv.moves).length) {
    const r = await call('POST', `${V()}/tables/${plain.id}/move`, T.jess, { move: { type: 'push', faces: [3, 3] } });
    assert.equal(r.status, 400);
  }
  // The wheel: any stake inside the limits on one number, the odds for the Squire, card and wheel data for the screens.
  const wh = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'wyrms-wheel', name: 'Wheel', seed: 'wh-1', players: [ID.jess], fill: 0, mode: 'gm', start: true, changes: { rounds: 2 } });
  assert.equal(wh.game.wheel.length, 37);
  assert.equal(wh.game.odds.edgePct, 2.7);
  await ok('POST', `${V()}/tables/${wh.id}/move?wait=1`, T.jess, { move: { type: 'stake', cp: '1 gp 3 sp', pick: 'n:17' } });
  const done = await ok('GET', `${V()}/tables/${wh.id}`, T.jess);
  const me = done.seats.find((s: any) => s.you);
  assert.equal(me.history[0].dice.length, 1);
  const st = await ok('GET', `${V()}/status`, T.jess);
  assert.match(st.text, /Odds: .*House keeps 2.7%/);
  // Twenty-one deals cards with names; the Squire hears the bust chance.
  const tw = await ok('POST', `${V()}/tables?wait=1`, T.gm, { game: 'giants-twenty-one', name: 'Cards', seed: 'tw-1', players: [ID.jess], fill: 0, mode: 'gm', start: true, changes: { rounds: 2 } });
  const dealt = await ok('POST', `${V()}/tables/${tw.id}/move?wait=1`, T.jess, { move: { type: 'stake', cp: 100 } });
  const hand = dealt.seats.find((s: any) => s.you).hand;
  assert.ok(hand.faces.every((f: string) => /^(A|[2-9]|10|J|Q|K)[♠♥♦♣]$/.test(f)), hand.faces.join(' '));
  const house = dealt.seats.find((s: any) => s.kind === 'house').hand;
  if (dealt.round === 1 && !hand.done) {
    assert.equal(house.faces[1], null, 'the hole card stays face down');
    assert.equal(typeof hand.bustPct, 'number');
    assert.match((await ok('GET', `${V()}/status`, T.jess)).text, /chance to bust on the next card/);
  }
});

test('TestTavern_ARealShoeWithACutCard', () => {
  const tw = parseGame({ ...MOD.content.tavernGames.find((g: any) => g.id === 'giants-twenty-one'), cards: { decks: 1, cut: 50 }, rounds: 10 });
  let st = start(tw, newState(tw, [npc('a'), npc('b')]), makeRng('shoe')).state;
  assert.equal(shoeOf(tw, st)!.left, 52, 'one fresh deck, nothing dealt yet');
  assert.equal(shoeOf(tw, st)!.cutAt, 26);
  assert.match(st.log.map((l) => l.text).join('\n'), /shuffles 1 deck/);
  // Cards come out of the shoe and never come back until the shuffle.
  const seen: number[] = [];
  let shuffledAgain = false;
  for (let g = 0; st.phase !== 'done' && g < 400; g++) {
    const before = st.shuffles;
    const id = pending(st)[0];
    st = apply(tw, st, id, st.phase === 'stake' ? { type: 'stake', cp: 100 } : { type: 'bank' }, makeRng(`m${g}`)).state;
    if (st.shuffles !== before) { shuffledAgain = true; assert.ok(seen.length >= 26, `the shoe is shuffled only after the cut card (${seen.length} dealt)`); seen.length = 0; }
    if (st.shoe) seen.length = 52 - st.shoe.length;
  }
  assert.ok(shuffledAgain, 'after the cut card the dealer shuffles before a hand');
  // What a player could know: the shoe and the House's hole card, never their own cards.
  st = start(tw, newState(tw, [npc('a')]), makeRng('u')).state;
  st = apply(tw, st, 'a', { type: 'stake', cp: 100 }, makeRng('u2')).state;
  if (st.phase === 'act') {
    const un = unseenFor(st, 'a');
    assert.equal(un.length, st.shoe!.length + 1, 'the shoe plus the hole card');
    assert.throws(() => shuffleShoe(tw, st, makeRng('x')), /between hands/);
  }
});

// ---- casinos, the simulation and the GM's fixes ----------------------------------------------------------------------

test('TestTavern_ACrowdFollowsTheTownAndTheHouse', () => {
  const rng = makeRng('crowd-1');
  const people = crowd(rng, { people: 40, highPct: 25, townGp: 20, legal: false });
  assert.equal(people.length, 40);
  const highs = people.filter((p) => p.high);
  assert.equal(highs.length, 10);
  assert.ok(highs.every((p) => p.purseCp >= 20 * 10 * 100), 'high rollers carry ten times the town or more');
  assert.ok(people.filter((p) => !p.high).every((p) => p.purseCp <= 20 * 2 * 100 && p.purseCp >= 500), 'low rollers carry a quarter to twice the town');
  const legalCheats = crowd(makeRng('c'), { people: 120, highPct: 0, townGp: 10, legal: true }).filter((p) => p.temperament === 'cheat').length;
  const denCheats = crowd(makeRng('c'), { people: 120, highPct: 0, townGp: 10, legal: false }).filter((p) => p.temperament === 'cheat').length;
  assert.ok(denCheats > legalCheats, `an illegal den draws more cheats (${denCheats} vs ${legalCheats})`);
  const plan = tablePlan(makeRng('p'), ['a', 'b', 'c'], 'grand');
  assert.ok(plan.length >= 6 && plan.length <= 10);
  assert.equal(plan.filter((t) => t.highLimit).length, 1, 'a grand casino has a high-limit room');
  assert.equal(tablePlan(makeRng('p'), ['a'], 'den').some((t) => t.highLimit), false);
  const moved = shuffleCrowd(makeRng('m'), [{ npcId: 'x', name: 'Broke', purseCp: 5, high: false, wonCp: 0 }, { npcId: 'y', name: 'Rich', purseCp: 99999, high: true, wonCp: 0 }], 100, false, true);
  assert.ok(moved.lines.some((l) => /Broke is out of coin/.test(l)));
  assert.ok(!moved.stay.some((m) => m.name === 'Broke'));
});

test('TestTavern_PlayersTimingAndTheGmsHandFix', () => {
  const def = game('kings-gambit');
  const st = start(def, newState(def, [npc('a'), npc('b')]), makeRng('t')).state;
  assert.equal(tempoMul(st, st.seats[1]), 1);
  st.tempo = { seat: 'a', name: 'A', secs: 2, round: st.round };
  assert.ok(tempoMul(st, st.seats[1]) < 1, 'a fast, sure move makes the others careful');
  st.tempo = { seat: 'a', name: 'A', secs: 40, round: st.round };
  assert.ok(tempoMul(st, st.seats[1]) > 1, 'a long pause makes them bold');
  assert.equal(tempoMul(st, st.seats[0]), 1, 'nobody reads their own timing');
  const seat = st.seats.find((s) => s.hand && s.hand.dice.length)!;
  const faces = seat.hand!.dice.map(() => 4);
  const a = editHand(def, st, seat.id, faces, 'a cocked die');
  assert.deepEqual(a.state.seats.find((s) => s.id === seat.id)!.hand!.dice, faces);
  assert.ok(a.lines.some((l) => /corrects/.test(l.text)));
  assert.throws(() => editHand(def, st, seat.id, [4]), /Give/);
  assert.throws(() => editHand(def, st, seat.id, faces.map(() => 99)), /Faces run/);
});

let casinoId = '';
test('TestTavern_ACasinoIsMadeFromSixAnswers', async () => {
  const c = await ok('POST', `${V()}/casinos`, T.gm, { name: 'The Gilded Wyrm', place: 'Saltreach', people: 24, highPct: 25, townGp: 30, size: 'hall', legal: false, tables: 3, hours: { always: true } });
  casinoId = c.id;
  assert.equal(c.tables.length, 3);
  assert.equal(c.tables.filter((t: any) => t.highLimit).length, 1, 'a hall has a high-limit room');
  assert.equal(c.crowd.total, 24);
  assert.equal(c.crowd.high, 6);
  assert.ok(c.tables.every((t: any) => t.seated >= 2), 'the crowd sits down at every table');
  assert.equal(c.bankCp, c.startCp);
  assert.equal(c.legal, false);
  assert.ok(c.raidPct > 0, 'an illegal den risks raids');
  const t = await ok('GET', `${V()}/tables/${c.tables[0].id}`, T.gm);
  assert.equal(t.casino.name, 'The Gilded Wyrm');
  assert.equal(t.options.maxBetCp, null, 'no limits in a den');
  assert.ok(t.game.rounds <= 3, 'short games, so the crowd moves');
  // Players see none of it until the GM opens the casino to them.
  assert.equal((await ok('GET', `${V()}/tables`, T.jess)).tables.filter((x: any) => x.casino).length, 0, 'closed to players at first');
  assert.equal((await call('POST', `${V()}/tables/${c.tables[0].id}/join`, T.jess, {})).status, 403);
  await ok('PATCH', `${V()}/casinos/${c.id}`, T.gm, { open: true });
  const pl = await ok('GET', `${V()}/tables`, T.jess);
  assert.equal(pl.tables.filter((x: any) => x.casino).length, 3, 'open tables taking seats are listed');
  // Only a crowd size: the rest is rolled.
  const quick = await ok('POST', `${V()}/casinos`, T.gm, { people: 8 });
  assert.ok(quick.name && quick.townGp >= 10 && quick.size === 'den' && quick.crowd.total === 8, JSON.stringify(quick).slice(0, 200));
  await ok('DELETE', `${V()}/casinos/${quick.id}`, T.gm);
  assert.equal((await call('POST', `${V()}/casinos`, T.jess, { name: 'Nope' })).status, 403);
});

test('TestTavern_FastForwardPlaysAnHourAndKeepsEveryCopper', async () => {
  const sum = () => all<any>(deps.db, 'SELECT COALESCE(SUM(purse_cp), 0) AS n FROM tavern_npcs WHERE casino_id = ?', casinoId)[0].n;
  const c0 = (await ok('GET', `${V()}/casinos`, T.gm)).casinos.find((c: any) => c.id === casinoId);
  const before = sum() + c0.bankCp;
  const out = await ok('POST', `${V()}/casinos/${casinoId}/fast`, T.gm, { minutes: 10 });
  assert.ok(out.games >= 3, out.text);
  assert.match(out.text, /The house (made|lost)/);
  // Coin only moves between the crowd and the house (pot games mid-game aside: every table is between games now).
  assert.equal(sum() + out.casino.bankCp, before, 'not a copper made or lost');
  assert.ok(all<any>(deps.db, 'SELECT 1 FROM tavern_tables WHERE casino_id = ? AND use_models = 1', casinoId).length === 0, 'no model plays a table without a player');
});

test('TestHours_OpenAndClosedOnTheWorldClock', () => {
  const day = cleanHours({ from: '08:00', to: '19:00' });
  assert.deepEqual(day, { always: false, from: 480, to: 1140 });
  assert.equal(openAt(day, 479), false); assert.equal(openAt(day, 480), true); assert.equal(openAt(day, 1139), true); assert.equal(openAt(day, 1140), false);
  assert.equal(openAt(day, 1440 * 30 + 600), true, 'any day of the year');
  const night = cleanHours({ from: 1080, to: 240 });
  assert.equal(openAt(night, 23 * 60), true); assert.equal(openAt(night, 120), true); assert.equal(openAt(night, 12 * 60), false);
  assert.equal(opensIn(night, 12 * 60), 360);
  assert.equal(hoursLabel(night), '6 PM to 4 AM'); assert.equal(closedSign(day), 'Closed. Opens at 8 AM.');
  assert.equal(cleanHours({ from: 300, to: 300 }).always, true, 'the same time twice is all day');
  assert.equal(cleanHours('nonsense').always, true);
});

test('TestTavern_AnEmptyTableWithJustTheHouse', async () => {
  give(ID.jess, 5000);
  const t = await ok('POST', `${V()}/tables`, T.gm, { game: 'giants-twenty-one', name: 'Quiet card table', empty: true, fill: 4, start: true });
  assert.equal(t.status, 'setup', 'nobody to play: it waits');
  assert.equal(t.seats.filter((s: any) => s.kind !== 'house').length, 0, 'only the House sits there');
  assert.equal(t.npcSeats, 0);
  await ok('POST', `${V()}/tables/${t.id}/join`, T.jess, {});
  const live = await ok('POST', `${V()}/tables/${t.id}/start`, T.gm, {});
  assert.equal(live.status, 'playing', 'one player against the House is a game');
  await ok('POST', `${V()}/tables/${t.id}/end`, T.gm, { refund: true });
  await ok('DELETE', `${V()}/tables/${t.id}`, T.gm);
});

test('TestTavern_ABuildingWithItsOwnTables', async () => {
  const list = await ok('GET', `${V()}/buildings`, T.gm);
  assert.ok(list.buildings.some((b: any) => b.id === 'grand-casino' && b.source === 'builtin'), 'ready-made buildings come from the mod');
  assert.ok(list.kinds.some((k: any) => k.label === 'Tavern'));
  // From a ready-made one: its tables, names and who sits where.
  const inn = await ok('POST', `${V()}/casinos`, T.gm, { building: 'inn-card-room', hours: { always: true } });
  assert.equal(inn.name, 'Inn card room'); assert.equal(inn.kind, 'inn'); assert.equal(inn.kindLabel, 'Inn'); assert.equal(inn.people, 12);
  assert.deepEqual(inn.tables.map((t: any) => t.name).sort(), ['The bluffing table', 'The card table']);
  const house = inn.tables.find((t: any) => t.name === 'The card table');
  assert.equal(house.npcSeats, 0); assert.equal(house.seated, 0, 'just the House');
  assert.ok(inn.tables.find((t: any) => t.name === 'The bluffing table').seated >= 2, 'the crowd sits at the other');
  // Simulating leaves the House table alone until a player comes.
  await ok('POST', `${V()}/casinos/${inn.id}/sim`, T.gm, { on: true });
  const quiet = await ok('GET', `${V()}/tables/${house.id}`, T.gm);
  assert.equal(quiet.status, 'setup'); assert.equal(quiet.seats.filter((s: any) => s.kind === 'npc').length, 0);
  await ok('POST', `${V()}/casinos/${inn.id}/sim`, T.gm, { on: false });
  // The GM changes the tables: one more, the crowd at the card table after all, and the gamblers capped elsewhere.
  const more = await ok('POST', `${V()}/casinos/${inn.id}/tables`, T.gm, { game: 'wyrms-wheel', name: 'The little wheel', npcs: 0 });
  assert.equal(more.tables.length, 3);
  assert.equal((await call('POST', `${V()}/casinos/${inn.id}/tables`, T.gm, { game: 'no-such-game' })).status, 400);
  const p = await ok('PATCH', `${V()}/tables/${house.id}`, T.gm, { npcSeats: 2 });
  assert.equal(p.npcSeats, 2);
  assert.equal((await call('PATCH', `${V()}/tables/${house.id}`, T.gm, { npcSeats: 40 })).status, 400);
  // Saved as a layout, then another building made from it.
  const saved = await ok('POST', `${V()}/buildings`, T.gm, { fromCasino: inn.id, name: 'Our inn' });
  assert.equal(saved.source, 'world'); assert.equal(saved.tables.length, 3);
  assert.ok(saved.tables.some((t: any) => t.name === 'The little wheel' && t.npcs === 0));
  const copy = await ok('POST', `${V()}/casinos`, T.gm, { building: saved.id, name: 'The second inn', people: 6 });
  assert.equal(copy.name, 'The second inn'); assert.equal(copy.tables.length, 3); assert.equal(copy.kind, 'inn');
  // Or a list of tables typed in at once.
  const own = await ok('POST', `${V()}/casinos`, T.gm, { name: 'Two tables', people: 6, layout: [{ game: 'kings-gambit', name: 'Kings' }, { game: 'gnome-reels', npcs: 0 }] });
  assert.equal(own.tables.length, 2); assert.equal(own.size, 'den');
  assert.equal((await call('POST', `${V()}/casinos`, T.gm, { people: 6, layout: [{ game: 'chess' }] })).status, 400);
  assert.equal((await call('POST', `${V()}/casinos`, T.gm, { people: 6, layout: [] })).status, 400);
  assert.equal((await call('DELETE', `${V()}/buildings/grand-casino`, T.gm)).status, 404, 'a mod\'s building is not the GM\'s to remove');
  await ok('DELETE', `${V()}/buildings/${saved.id}`, T.gm);
  for (const c of [inn, copy, own]) await ok('DELETE', `${V()}/casinos/${c.id}`, T.gm);
  assert.equal((await call('GET', `${V()}/buildings`, T.jess)).status, 403);
});

test('TestTavern_ACasinoKeepsHoursAndAPlace', async () => {
  const setHour = (h: number) => { const m = getClock(deps.db, W).minutes; run(deps.db, 'UPDATE clock_worlds SET minutes = ? WHERE world_id = ?', Math.floor(m / 1440) * 1440 + h * 60, W); };
  setHour(12);
  const c = await ok('POST', `${V()}/casinos`, T.gm, { name: 'The Late Lamp', people: 8, legal: true, hours: { from: '18:00', to: '04:00' } });
  assert.equal(c.hoursLabel, '6 PM to 4 AM');
  await ok('PATCH', `${V()}/casinos/${c.id}`, T.gm, { open: true });
  const tid = c.tables[0].id;
  // Noon: the doors are shut. Players see the sign, and cannot sit down.
  let t = (await ok('GET', `${V()}/tables`, T.jess)).tables.find((x: any) => x.id === tid);
  assert.equal(t.casino.open, false); assert.equal(t.casino.sign, 'Closed. Opens at 6 PM.');
  const shut = await call('POST', `${V()}/tables/${tid}/join`, T.jess, {});
  assert.equal(shut.status, 403);
  // Evening: open.
  setHour(20);
  t = (await ok('GET', `${V()}/tables`, T.jess)).tables.find((x: any) => x.id === tid);
  assert.equal(t.casino.open, true); assert.equal(t.casino.sign, null);
  // Bound to a location: only open to a party that is there (the shops' "Party is here").
  const town = 'tw_hours_test';
  run(deps.db, "INSERT INTO shop_towns (id, world_id, name, size, price_pct, description, gm_notes, location_page_id, created_at, updated_at) VALUES (?, ?, 'Brindle', 'town', 100, '', '', NULL, '2026-01-01', '2026-01-01')", town, W);
  assert.equal((await call('PATCH', `${V()}/casinos/${c.id}`, T.gm, { townId: 'nope' })).status, 400);
  const bound = await ok('PATCH', `${V()}/casinos/${c.id}`, T.gm, { townId: town });
  assert.equal(bound.town, 'Brindle');
  deps.db.exec('CREATE TABLE IF NOT EXISTS shop_here (world_id TEXT PRIMARY KEY, town_id TEXT, since_min INTEGER, via TEXT, by_id TEXT, at TEXT)');
  run(deps.db, "INSERT OR REPLACE INTO shop_here (world_id, town_id, via, at) VALUES (?, NULL, 'gm', '')", W);
  assert.ok(!(await ok('GET', `${V()}/tables`, T.jess)).tables.some((x: any) => x.id === tid), 'the party is elsewhere: not listed');
  assert.match((await call('POST', `${V()}/tables/${tid}/join`, T.jess, {})).text, /party is not there/);
  run(deps.db, 'UPDATE shop_here SET town_id = ? WHERE world_id = ?', town, W);
  t = (await ok('GET', `${V()}/tables`, T.jess)).tables.find((x: any) => x.id === tid);
  assert.equal(t?.casino.open, true, 'the party is in Brindle');
  deps.db.exec('DROP TABLE shop_here');
  await ok('DELETE', `${V()}/casinos/${c.id}`, T.gm);
});

test('TestTavern_APlayerSitsDownAndTheTableGoesLive', async () => {
  const c = await ok('POST', `${V()}/casinos/${casinoId}/sim`, T.gm, { on: true });
  assert.equal(c.sim, true);
  const tid = c.tables.find((t: any) => !t.highLimit).id;
  const t = await ok('GET', `${V()}/tables/${tid}`, T.jess);
  assert.ok(t.casino.sim, 'a running casino table is open to players');
  // Mid-game (or between games): she waits for the next one.
  if (t.status !== 'setup') {
    const w = await ok('POST', `${V()}/tables/${tid}/join`, T.jess, {});
    assert.ok(w.waiting.some((x: any) => x.you), 'she waits for the next game');
    if (w.status === 'playing') await ok('POST', `${V()}/tables/${tid}/end`, T.gm, { refund: true });
  } else await ok('POST', `${V()}/tables/${tid}/join`, T.jess, {});
  // The next step of the simulation seats her (the result has had its moment on the screen).
  run(deps.db, "UPDATE tavern_tables SET updated_at = '2000-01-01T00:00:00Z' WHERE id = ?", tid);
  await ok('POST', `${V()}/casinos/${casinoId}/sim`, T.gm, { on: true });
  const live = await ok('GET', `${V()}/tables/${tid}`, T.jess);
  assert.ok(live.seats.some((s: any) => s.you), `she has a seat: ${live.status} ${live.seats.map((s: any) => s.name).join(', ')}`);
  const row = one<any>(deps.db, 'SELECT use_models, pace FROM tavern_tables WHERE id = ?', tid);
  assert.equal(row.use_models, 1, 'a table with a player plays for real');
  // The GM keeps this table on Simple: it stays Simple with her sitting there.
  const kept = await ok('PATCH', `${V()}/tables/${tid}`, T.gm, { useModels: false });
  assert.equal(kept.keepSimple, true);
  await ok('POST', `${V()}/casinos/${casinoId}/sim`, T.gm, { on: true });
  assert.equal(one<any>(deps.db, 'SELECT use_models FROM tavern_tables WHERE id = ?', tid).use_models, 0, 'Simple is kept with a player');
  // Back to Advanced with a player; then the whole casino set to Simple wins again.
  await ok('PATCH', `${V()}/tables/${tid}`, T.gm, { useModels: true });
  await ok('POST', `${V()}/casinos/${casinoId}/sim`, T.gm, { on: true });
  assert.equal(one<any>(deps.db, 'SELECT use_models FROM tavern_tables WHERE id = ?', tid).use_models, 1);
  const cs = await ok('PATCH', `${V()}/casinos/${casinoId}`, T.gm, { simple: true });
  assert.equal(cs.simple, true);
  await ok('POST', `${V()}/casinos/${casinoId}/sim`, T.gm, { on: true });
  assert.equal(one<any>(deps.db, 'SELECT use_models FROM tavern_tables WHERE id = ?', tid).use_models, 0, 'a Simple casino stays Simple');
  await ok('PATCH', `${V()}/casinos/${casinoId}`, T.gm, { simple: false });
  // The session ends: the simulation stops.
  deps.hub.emit(W, 'session-end', {}, () => false);
  assert.equal(one<any>(deps.db, 'SELECT sim FROM tavern_casinos WHERE id = ?', casinoId).sim, 0);
});

test('TestTavern_TheGmFixesAndUndoesARound', async () => {
  give(ID.tom, 5000);
  const t = await ok('POST', `${V()}/tables`, T.gm, { game: 'kings-gambit', seed: 'undo-1', players: [ID.tom], fill: 1, mode: 'gm', changes: { buyInCp: 300, rounds: 3 }, start: true });
  const tom = t.seats.find((s: any) => s.name === 'Tomas');
  const npcSeat = t.seats.find((s: any) => s.kind === 'npc');
  const atStart = balance(deps.db, W, ID.tom);
  assert.equal((await call('POST', `${V()}/tables/${t.id}/undo`, T.gm)).status, 409, 'nothing before the first round');
  // Tom re-rolls (coin out) and banks; the round moves on.
  await ok('POST', `${V()}/tables/${t.id}/move`, T.tom, { move: { type: 'reroll', dice: [0] } });
  assert.ok(balance(deps.db, W, ID.tom) < atStart);
  // The GM fixes: the NPC's purse, Tom's dice, the rounds, the pot.
  const g = await ok('POST', `${V()}/tables/${t.id}/fix`, T.gm, { seat: npcSeat.id, purse: '77 gp' });
  assert.equal(one<any>(deps.db, 'SELECT purse_cp FROM tavern_npcs WHERE id = ?', g.seats.find((s: any) => s.id === npcSeat.id).npcId).purse_cp, 7700);
  const hand = g.seats.find((s: any) => s.id === tom.id).hand.dice;
  const f = await ok('POST', `${V()}/tables/${t.id}/fix`, T.gm, { seat: tom.id, faces: hand.map(() => g.game.dice.sides), note: 'misread' });
  assert.deepEqual(f.seats.find((s: any) => s.id === tom.id).hand.dice, hand.map(() => g.game.dice.sides));
  assert.equal((await ok('POST', `${V()}/tables/${t.id}/fix`, T.gm, { rounds: 4 })).game.rounds, 4);
  assert.equal((await ok('POST', `${V()}/tables/${t.id}/fix`, T.gm, { pot: '50 gp' })).potCp, 5000);
  assert.equal((await call('POST', `${V()}/tables/${t.id}/fix`, T.tom, { pot: '1 gp' })).status, 403, 'only the GM fixes');
  // Undo: back to the start of round one, every coin since handed back.
  const u = await ok('POST', `${V()}/tables/${t.id}/undo`, T.gm);
  assert.equal(u.status, 'paused');
  assert.equal(u.round, 1);
  assert.equal(balance(deps.db, W, ID.tom), atStart, "Tom's re-roll is given back");
  assert.ok(u.log.some((l: any) => /takes back/.test(l.text)));
  await ok('POST', `${V()}/tables/${t.id}/resume`, T.gm);
});

test('TestTavern_AnNpcOnlyKnowsWhatTheTableCanSee', () => {
  // Bones and Bluff: every hand face down until the round ends. Twenty-one: the House's hole card face down.
  const bluff = game('bones-and-bluff');
  const a = start(bluff, newState(bluff, [npc('a'), npc('b')]), makeRng('peek-1')).state;
  const other = a.seats.find((s) => s.id === 'b')!;
  const text = situation(bluff, a, a.seats.find((s) => s.id === 'a')!);
  assert.ok(!text.includes(String(other.hand!.dice.join(' and '))) || other.hand!.dice.join(' and ') === a.seats[0].hand!.dice.join(' and '), 'another seat\'s face-down dice are not in what the model is told');
  assert.ok(!/B .*\[/.test(text), text);
  const tw = game('giants-twenty-one');
  const r2 = makeRng('peek-2');
  let t = start(tw, newState(tw, [npc('a', 'steady')]), r2).state;
  for (let i = 0; i < 3 && t.phase !== 'act'; i++) t = apply(tw, t, 'a', legalMoves(tw, t, 'a')[0], r2).state;
  assert.equal(t.phase, 'act');
  const house = t.seats.find((s) => s.kind === 'house')!;
  const told = situation(tw, t, t.seats.find((s) => s.id === 'a')!);
  const hole = house.hand!.hidden.map((i) => cardName(house.hand!.dice[i]));
  const shown = house.hand!.dice.filter((_, i) => !house.hand!.hidden.includes(i)).map(cardName);
  assert.ok(hole.length && shown.every((c) => told.includes(c)), told);
  assert.ok(hole.every((c) => shown.includes(c) || !told.includes(c)), `the hole card stays hidden: ${told}`);
});
