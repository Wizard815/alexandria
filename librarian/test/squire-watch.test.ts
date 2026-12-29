// The Squire watching the table for a player (features/playerhelp/watch.ts): the rules that read one line, and the whole
// path through the API: transcript lines from the devices, nudges only to the players who turned it on, approving one
// through the player's own route, and nothing from GM-only lines, GM-only pages or another player's character.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { flushWatch, readLine, type WatchCtx } from '../src/features/playerhelp/watch.ts';

const ctx = (o: Partial<WatchCtx> = {}): WatchCtx => ({
  accountId: 'acc_a', names: ['Aiko Hayashi', 'Aiko'], others: ['Bram'],
  bonus: (row) => ({ initiative: 'Initiative +3 (Dexterity +3)', 'dex save': 'Dexterity save +5 (Dexterity +3, proficiency +2)', stealth: 'Stealth +7' } as Record<string, string>)[row] ?? null,
  hp: { now: 22, max: 30, conditions: [] }, lore: [['Kurosage Takemi', 'Kurosage Takemi', 'pg_k'], ['Kuroi Inn', 'Kuroi Inn', 'pg_i']],
  about: (id) => (id === 'pg_k' ? 'A retired duelist who keeps the river toll.' : ''), notes: (n) => (n === 'Kurosage Takemi' ? ['Owes us a favour'] : []), ...o,
});
const kinds = (text: string, speaker: 'gm' | 'me' | 'other' = 'gm', c = ctx()) => readLine({ text, speaker }, c).map((n) => n.kind);

test('TestSquireWatch_RollCallsGiveThePlayersOwnBonus', () => {
  assert.deepEqual(readLine({ text: 'Okay, everyone roll initiative.', speaker: 'gm' }, ctx())[0].text, 'Initiative +3 (Dexterity +3).');
  assert.match(readLine({ text: 'Aiko, make a Dexterity saving throw.', speaker: 'gm' }, ctx())[0].text, /Dexterity save \+5/);
  assert.match(readLine({ text: 'Give me a stealth check.', speaker: 'gm' }, ctx())[0].text, /Stealth \+7/);
  assert.match(readLine({ text: 'Everyone make a wisdom save.', speaker: 'gm' }, ctx())[0].text, /no number for it on your sheet/);
  assert.deepEqual(kinds('Bram, roll me a stealth check.'), [], "another player's roll");
  assert.deepEqual(kinds('Roll initiative.', 'other'), [], 'only the GM calls for rolls');
  assert.deepEqual(kinds('Do I add my proficiency bonus to stealth checks?'), []);
});

test('TestSquireWatch_HpAndConditionsAreProposalsForTheNamedCharacterOnly', () => {
  const n = readLine({ text: 'The arrow hits Aiko for 7 piercing damage.', speaker: 'gm' }, ctx());
  assert.equal(n.length, 1);
  assert.equal(n[0].text, 'Take 7 damage (HP 22 → 15)?');
  assert.deepEqual(n[0].action, { label: 'Take 7', method: 'POST', path: '/sheet/acc_a/vitals', body: { damage: 7, note: 'From the table (Squire)' } });
  assert.equal(readLine({ text: 'Aiko takes 7 damage.', speaker: 'gm' }, ctx({ hp: { now: 22, max: 30, temp: 3, conditions: [] } }))[0].text, 'Take 7 damage (HP 22 → 18, 3 from temporary HP)?');
  assert.deepEqual(readLine({ text: 'Aiko regains 5 hit points.', speaker: 'gm' }, ctx())[0].action?.body, { heal: 5, note: 'From the table (Squire)' });
  assert.deepEqual(readLine({ text: 'Aiko, you are poisoned.', speaker: 'gm' }, ctx())[0].action?.body, { conditions: ['Poisoned'] });
  assert.deepEqual(kinds('Aiko, you are poisoned.', 'gm', ctx({ hp: { now: 22, max: 30, conditions: ['Poisoned'] } })), [], 'already on the sheet');
  assert.deepEqual(readLine({ text: 'Ugh, I take 4 damage from the fall.', speaker: 'me' }, ctx())[0].action?.body, { damage: 4, note: 'From the table (Squire)' });
  assert.deepEqual(readLine({ text: "I'm down to eighteen hit points.", speaker: 'me' }, ctx())[0].action?.body, { hp: 18, note: 'From the table (Squire)' });
  assert.deepEqual(kinds("I'm at 22 hit points.", 'me'), [], 'already that');
  assert.deepEqual(kinds('Bram takes 9 damage.'), [], 'someone else');
  assert.deepEqual(kinds('The ogre takes 12 damage.'), [], 'nobody named');
  assert.deepEqual(kinds('If Aiko takes 7 damage she drops.'), [], 'a what-if');
  assert.deepEqual(kinds('Aiko takes 7 damage.', 'other'), [], "another player's words");
});

test('TestSquireWatch_CoinTheGmGivesButNotPrices', () => {
  assert.deepEqual(readLine({ text: 'You each find 30 gold in the chest.', speaker: 'gm' }, ctx())[0].action?.body, { owner: 'me', amountCp: 3000, note: 'From the table (Squire)' });
  assert.deepEqual(readLine({ text: 'Kurosage hands Aiko five silver.', speaker: 'gm' }, ctx()).find((x) => x.kind === 'coin')?.action?.body.amountCp, 50);
  assert.deepEqual(kinds('The healing potion costs 50 gold.'), []);
  assert.deepEqual(kinds('You find 30 gold in the chest.'), [], 'not said to be each, nor named');
  assert.deepEqual(kinds('Bram gets 10 gold.'), []);
  assert.deepEqual(readLine({ text: 'I take the spell component pouch and the twelve silver.', speaker: 'me' }, ctx())[0].action?.body.amountCp, 120);
  assert.deepEqual(kinds('Bram takes the twelve silver.', 'other'), []);
});

test('TestSquireWatch_NamesFromTheLibraryWithTheirOwnNotes', () => {
  const n = readLine({ text: 'Kurosage Takemi waves you over.', speaker: 'other' }, ctx());
  assert.equal(n[0].kind, 'lore');
  assert.equal(n[0].text, '**[[pg_k|Kurosage Takemi]]**: A retired duelist who keeps the river toll.\nYour note: Owes us a favour');
  assert.deepEqual(kinds('We head back to the Kuroi Inn.'), [], 'nothing to say about it');
});

// ---- through the API -----------------------------------------------------------------------------------------------

let base = '';
let server: any;
let tmp = '';
let deps: any;
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
const MIC: Record<string, string> = {};
let W = '';
let sid = '';
let seq = 0;

async function call(method: string, url: string, token?: string, body?: unknown, raw?: Buffer) {
  const r = await fetch(base + url, { method, headers: { ...(raw ? { 'Content-Type': 'audio/webm' } : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => { const r = await call(method, url, token, body); assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const A = (p: string) => `/api/worlds/${W}${p}`;
/** One line spoken on `who`'s mic, as their device transcribed it. */
async function say(who: string, text: string) {
  const start = seq * 6000;
  const i = seq++;
  const up = await call('POST', A(`/audio/sessions/${sid}/chunks?mic=${MIC[who]}&seq=${i}&start=${start}&end=${start + 5000}&level=0.5&wait=1`), T[who], undefined, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x78]));
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const words = text.split(' ');
  const r = await call('POST', A(`/audio/sessions/${sid}/chunks/${i}/text?mic=${MIC[who]}`), T[who], { segments: [{ start: 0, end: words.length * 0.3, text, words: words.map((w, k) => ({ word: ' ' + w, start: k * 0.3, end: k * 0.3 + 0.25, probability: 0.95 })) }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  flushWatch(deps);
}
const nudges = async (who: string) => (await ok('GET', A('/helper/watch'), T[who])).nudges as any[];

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-watch-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_AUDIO_MERGE_MS: '0', ALX_AUDIO_REFINE_DELAY_MS: '3600000', ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Watchland', gmAccountId: ID.gm })).id;
  await ok('PATCH', A('/settings'), T.gm, { speechToText: 'device' });
  for (const [name, char] of [['aiko', 'Aiko Hayashi'], ['bram', 'Bram']]) {
    const inv = await ok('POST', A('/invites'), T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: char });
    T[name] = j.token; ID[name] = j.account.id;
    await ok('POST', A('/audio/consent'), T[name], { agree: true });
    MIC[name] = (await ok('POST', A('/audio/mics'), T[name], { deviceId: `dev-${name}`, label: `${char} phone`, mode: 'always' })).id;
  }
  MIC.gm = (await ok('POST', A('/audio/mics'), T.gm, { deviceId: 'dev-gm', label: 'GM headset', mode: 'always', room: false })).id;
  await ok('PUT', A('/library/pages'), T.gm, { path: 'people/Kurosage Takemi', visibility: 'party', markdown: '# Kurosage Takemi\nA retired duelist who keeps the river toll at Fuji.\n' });
  await ok('PUT', A('/library/pages'), T.gm, { path: 'gm/Ashen Pact', visibility: 'gm', markdown: '# Ashen Pact\nThe secret society behind the toll.\n' });
  await ok('POST', A(`/sheet/${ID.aiko}/vitals`), T.aiko, { maxHp: 30, hp: 22 });
  sid = (await ok('POST', A('/audio/sessions'), T.gm, { name: 'Watch test' })).id;
});
after(() => { server?.close(); server?.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestSquireWatch_OnlyForPlayersWhoTurnItOnAndOnlyWhatTheyMayRead', async () => {
  assert.deepEqual(await ok('GET', A('/helper/watch'), T.aiko), { allowed: true, on: false, nudges: [] });
  assert.equal((await call('GET', A('/helper/watch'), T.gm)).status, 403);
  assert.equal((await call('PUT', A('/helper/watch'), T.aiko, { on: 'yes' })).status, 400);
  await ok('PUT', A('/helper/watch'), T.aiko, { on: true });
  await say('gm', 'The arrow hits Aiko for 7 piercing damage.');
  await say('gm', 'Kurosage Takemi steps out of the rain.');
  await say('gm', 'The Ashen Pact watches from the dark.');
  const mine = await nudges('aiko');
  assert.deepEqual(mine.map((n) => n.kind).sort(), ['hp', 'lore']);
  assert.match(mine.find((n) => n.kind === 'lore').text, /Kurosage Takemi\]\]\*\*: A retired duelist/);
  assert.ok(!mine.some((n) => /Ashen/.test(n.text)), 'a GM-only page is never named');
  assert.deepEqual(await nudges('bram'), [], 'Bram did not turn it on');
  // Approving runs the player's own route, then marks it done.
  const hp = mine.find((n) => n.kind === 'hp');
  assert.equal(hp.text, 'Take 7 damage (HP 22 → 15)?');
  const v = await ok(hp.action.method, A(hp.action.path), T.aiko, hp.action.body);
  assert.equal(v.hp, 15);
  await ok('POST', A(`/helper/watch/${hp.id}`), T.aiko, { status: 'done' });
  assert.equal((await call('POST', A(`/helper/watch/${hp.id}`), T.aiko, { status: 'done' })).status, 404, 'once');
  assert.equal((await call('POST', A(`/helper/watch/${mine[0].id}`), T.bram, { status: 'dismissed' })).status, 404, "not someone else's");
  // The same name again this session: not again.
  await say('gm', 'Kurosage Takemi bows.');
  assert.equal((await nudges('aiko')).filter((n) => n.kind === 'lore').length, 1);
});

test('TestSquireWatch_GmOffSwitchStopsIt', async () => {
  await ok('PATCH', A('/settings'), T.gm, { squireWatch: false });
  assert.equal((await ok('GET', A('/helper/watch'), T.aiko)).allowed, false);
  const before = (await nudges('aiko')).length;
  await say('gm', 'Everyone roll initiative.');
  assert.equal((await nudges('aiko')).length, before);
  assert.equal((await call('PUT', A('/helper/watch'), T.aiko, { on: true })).status, 403);
  await ok('PATCH', A('/settings'), T.gm, { squireWatch: true });
  await say('gm', 'Okay, everyone roll initiative now.');
  assert.ok((await nudges('aiko')).some((n) => n.kind === 'roll'));
});

test('TestSquireWatch_SaysWhenTheGmsMicNamesNoSpeaker', async () => {
  const view = () => ok('GET', A('/helper/watch'), T.aiko);
  const gm = () => ok('GET', A('/active'), T.gm);
  assert.equal((await view()).gmUnknown, undefined, 'the GM has their own mic');
  await ok('PATCH', A(`/audio/mics/${MIC.gm}`), T.gm, { room: true });
  assert.equal((await view()).gmUnknown, true);
  assert.deepEqual([(await gm()).gmUnknown, (await gm()).squires], [true, 1]);
  // Either fix clears it: the room mic counts as the GM, or the mic is the GM's own.
  await ok('PUT', A('/active'), T.gm, { listen: { gm: true, players: true, room: true } });
  assert.equal((await view()).gmUnknown, undefined);
  await ok('PUT', A('/active'), T.gm, { listen: { gm: true, players: true, room: false } });
  assert.equal((await view()).gmUnknown, true);
  await ok('PATCH', A(`/audio/mics/${MIC.gm}`), T.gm, { room: false });
  assert.equal((await view()).gmUnknown, undefined);
});
