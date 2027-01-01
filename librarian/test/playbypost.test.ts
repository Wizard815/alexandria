// Play-by-post: scenes, who sees and posts in them, server rolls, GM notes, the turn order with alerts and nudges,
// Polyglot in posts, closing with a summary, and the Discord side (posts mirrored out, /post and /roll in a linked
// channel coming in) against the stand-in Discord.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { run } from '../src/core/db.ts';
import { managerOf } from '../src/features/discord/bot.ts';
import { alertsFor } from '../src/features/notify/index.ts';
import { nudgesDue, getThread } from '../src/features/playbypost/store.ts';
import { APP_ID, FakeDiscord, GOOD_TOKEN, GUILD } from './discord-fake.ts';

const SCENE_CH = '600000000000000005';
const JESS = { id: '500000000000000001', username: 'jess_d' };
const TOM = { id: '500000000000000002', username: 'tommy' };

let base = ''; let server: any; let tmp = ''; let deps: any; let W = '';
const fake = new FakeDiscord();
const T: Record<string, string> = {}; const ID: Record<string, string> = {};

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const w = (p: string) => `/api/worlds/${W}${p}`;
const until = async (what: string, fn: () => unknown, ms = 3000) => {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 15)); }
};
const answerTo = (i: { id: string; token: string }) => until(`the reply to ${i.id}`, () => fake.calls.find((c) => c.path === `/interactions/${i.id}/${i.token}/callback`)?.body.data);
const world = () => ({ id: W, slug: 'saltmarsh', name: 'Saltmarsh', settings: '{}' });

before(async () => {
  await fake.listen();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-pbp-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_DISCORD_API: fake.base } });
  deps = made.deps;
  server = made.app.listen(0); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  managerOf(deps).start();
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Saltmarsh', gmAccountId: ID.gm })).id;
  for (const [name, ch] of [['jess', 'Brindle'], ['tom', 'Oskar'], ['ana', 'Vesna']]) {
    const inv = await ok('POST', w('/invites'), T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: ch });
    T[name] = j.token; ID[name] = j.account.id;
  }
});
after(async () => {
  managerOf(deps)?.stop(); server?.close(); server?.closeAllConnections?.(); fake.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }
});

let scene = '';

test('TestPlayByPost_OffUntilTheGMTurnsItOn', async () => {
  const g = await ok('GET', w('/pbp'), T.jess);
  assert.equal(g.on, false);
  assert.equal((await call('POST', w('/pbp'), T.gm, { title: 'Dockside' })).status, 409);
  await ok('PUT', w('/mods/play-by-post/enabled'), T.gm, { on: true });
  assert.equal((await ok('GET', w('/pbp'), T.jess)).on, true);
});

test('TestPlayByPost_ScenesPostsRollsAndGMNotes', async () => {
  assert.equal((await call('POST', w('/pbp'), T.jess, { title: 'Mine' })).status, 403, 'players do not open scenes');
  assert.equal((await call('POST', w('/pbp'), T.gm, { title: 'X', turnOrder: ['acc_nobody'] })).status, 400);
  const t = await ok('POST', w('/pbp'), T.gm, { title: 'The night market', turnOrder: [ID.jess, ID.tom] });
  scene = t.id;
  assert.equal(t.turn, ID.jess);
  // A turn alert for Jess only.
  const jessAlerts = alertsFor(deps, ID.jess, world(), 'player').filter((a) => a.id.startsWith('pbp:'));
  assert.equal(jessAlerts.length, 1);
  assert.match(jessAlerts[0].title, /Your turn: The night market/);
  assert.equal(alertsFor(deps, ID.tom, world(), 'player').filter((a) => a.id.startsWith('pbp:')).length, 0);

  assert.equal((await call('POST', w(`/pbp/${scene}/posts`), T.jess, { body: 'Notes', voice: 'note' })).status, 403, 'players write no GM notes');
  const p = await ok('POST', w(`/pbp/${scene}/posts`), T.jess, { body: 'Brindle haggles over a jade fox.', voice: 'ic' });
  assert.equal(p.thread.turn, ID.tom, 'an in-character post passes the turn');
  const r = await ok('POST', w(`/pbp/${scene}/posts`), T.tom, { body: '/roll d20+3 insight', voice: 'ooc' });
  assert.equal(typeof r.post.roll.total, 'number');
  assert.equal(r.thread.turn, ID.tom, 'an out-of-character roll keeps the turn');
  await ok('POST', w(`/pbp/${scene}/posts`), T.gm, { body: 'The merchant is a spy for the harbour master.', voice: 'note' });
  const asJess = await ok('GET', w(`/pbp/${scene}`), T.jess);
  assert.equal(asJess.posts.length, 2);
  assert.ok(!JSON.stringify(asJess).includes('spy'), 'GM notes stay with the GM');
  const asGm = await ok('GET', w(`/pbp/${scene}`), T.gm);
  assert.equal(asGm.posts.length, 3);
  // Unread counts.
  const list = await ok('GET', w('/pbp'), T.ana);
  assert.equal(list.threads.find((x: any) => x.id === scene).unread, 2);
  await ok('GET', w(`/pbp/${scene}`), T.ana);
  assert.equal((await ok('GET', w('/pbp'), T.ana)).threads.find((x: any) => x.id === scene).unread, 0);
  // Passing: only the player whose turn it is, or the GM.
  assert.equal((await call('POST', w(`/pbp/${scene}/pass`), T.jess)).status, 403);
  assert.equal((await ok('POST', w(`/pbp/${scene}/pass`), T.tom)).turn, ID.jess);
  // Taking a post down: the author or the GM.
  const mine = asJess.posts[0];
  assert.equal((await call('DELETE', w(`/pbp/${scene}/posts/${mine.id}`), T.tom)).status, 403);
  await ok('DELETE', w(`/pbp/${scene}/posts/${mine.id}`), T.jess);
  assert.equal((await ok('GET', w(`/pbp/${scene}`), T.tom)).posts[0].deleted, true);
});

test('TestPlayByPost_PrivateScenesAndCast', async () => {
  assert.equal((await call('POST', w('/pbp'), T.gm, { title: 'Whisper', private: true })).status, 400, 'a private scene needs a cast');
  const t = await ok('POST', w('/pbp'), T.gm, { title: 'A word with the queen', private: true, cast: [ID.ana] });
  assert.equal((await ok('GET', w('/pbp'), T.jess)).threads.some((x: any) => x.id === t.id), false);
  assert.equal((await call('GET', w(`/pbp/${t.id}`), T.jess)).status, 404);
  assert.equal((await call('POST', w(`/pbp/${t.id}/posts`), T.jess, { body: 'hi' })).status, 404);
  await ok('POST', w(`/pbp/${t.id}/posts`), T.ana, { body: 'Vesna bows low.' });
  const open = await ok('POST', w('/pbp'), T.gm, { title: 'Just two', cast: [ID.jess, ID.tom] });
  assert.equal((await call('POST', w(`/pbp/${open.id}/posts`), T.ana, { body: 'me too' })).status, 403, 'outside the cast you read but do not post');
});

test('TestPlayByPost_NudgesComeEveryNHours', async () => {
  const t = getThread(deps.db, W, scene);
  assert.equal(nudgesDue(t, 24, Date.parse(t.turnSince!) + 23 * 3_600_000), 0);
  assert.equal(nudgesDue(t, 24, Date.parse(t.turnSince!) + 49 * 3_600_000), 2);
  assert.equal(nudgesDue(t, 0, Date.now() + 1e9), 0, '0 hours never nudges');
  run(deps.db, 'UPDATE pbp_threads SET turn_since = ? WHERE id = ?', new Date(Date.now() - 30 * 3_600_000).toISOString(), scene);
  const a = alertsFor(deps, ID.jess, world(), 'player').find((x) => x.id.startsWith(`pbp:${scene}`))!;
  assert.match(a.title, /Still your turn/);
  assert.match(a.id, /:1$/);
});

test('TestPlayByPost_PolyglotGarblesPostsForNonSpeakers', async () => {
  await ok('PUT', w('/mods/polyglot/enabled'), T.gm, { on: true });
  await ok('POST', w(`/pbp/${scene}/posts`), T.jess, { body: '[Elvish] The fox is cursed, do not buy it', voice: 'ooc' });
  const asTom = await ok('GET', w(`/pbp/${scene}`), T.tom);
  const last = asTom.posts.at(-1);
  assert.match(last.body, /^\[Elvish\] /);
  assert.ok(!last.body.includes('cursed'), 'Tom does not speak Elvish');
  const asGm = await ok('GET', w(`/pbp/${scene}`), T.gm);
  assert.ok(asGm.posts.at(-1).body.includes('cursed'));
  await ok('PUT', w('/mods/polyglot/enabled'), T.gm, { on: false });
});

test('TestPlayByPost_DiscordMirrorsPostsAndTakesPostAndRoll', async () => {
  await ok('PUT', w('/discord'), T.gm, { token: GOOD_TOKEN, guildId: GUILD });
  const reg: any = await until('commands registered', () => fake.find('PUT', new RegExp(`/applications/${APP_ID}/guilds/${GUILD}/commands`))[0]);
  assert.ok(reg.body.some((c: any) => c.name === 'post'), 'the /post command is registered with the bot');
  for (const [k, u] of [['jess', JESS], ['tom', TOM]] as const) {
    const code = await ok('POST', w('/discord/me/code'), T[k]);
    await answerTo(fake.interaction(u, 'link', { code: code.code }));
  }
  const t = await ok('POST', w('/pbp'), T.gm, { title: 'On the road', turnOrder: [ID.jess, ID.tom], discordChannel: SCENE_CH });
  // App -> Discord.
  const from = fake.calls.length;
  await ok('POST', w(`/pbp/${t.id}/posts`), T.jess, { body: 'Brindle keeps watch by the fire.' });
  const out: any = await until('the mirrored post', () => fake.find('POST', new RegExp(`/channels/${SCENE_CH}/messages`), from)[0]);
  assert.match(out.body.content, /\*\*Brindle\*\*: Brindle keeps watch by the fire\./);
  await ok('POST', w(`/pbp/${t.id}/posts`), T.gm, { body: 'Wolves circle the camp.', voice: 'note' });
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!fake.find('POST', new RegExp(`/channels/${SCENE_CH}/messages`), from).some((c) => /Wolves/.test(c.body.content)), 'GM notes never go to Discord');
  // Discord -> app: /post as the linked player whose turn it is.
  const a: any = await answerTo(fake.interaction(TOM, 'post', { text: 'Oskar hums an old song.' }, SCENE_CH));
  assert.match(a.content, /\*\*Oskar\*\*: Oskar hums an old song\./);
  assert.match(a.content, /Next: \*\*Brindle\*\*/);
  // /roll in a scene channel lands in the scene, not the table chat.
  const roll: any = await answerTo(fake.interaction(JESS, 'roll', { dice: 'd20+2 perception' }, SCENE_CH));
  assert.match(roll.content, /rolled `d20\+2` perception/);
  const posts = (await ok('GET', w(`/pbp/${t.id}`), T.gm)).posts;
  assert.equal(posts.filter((p: any) => p.via === 'discord').length, 2);
  assert.ok(posts.some((p: any) => p.roll && p.via === 'discord'));
  // Elsewhere /roll stays the bot's own; /post outside a scene channel says so.
  const no: any = await answerTo(fake.interaction(JESS, 'post', { text: 'hello' }, '600000000000000009'));
  assert.match(no.content, /No open play-by-post scene/);
  // Closing posts the summary in the channel.
  const c0 = fake.calls.length;
  const closed = await ok('POST', w(`/pbp/${t.id}/close`), T.gm, { summary: 'The night passed quietly.' });
  assert.equal(closed.status, 'closed');
  const sum: any = await until('the summary', () => fake.find('POST', new RegExp(`/channels/${SCENE_CH}/messages`), c0)[0]);
  assert.match(sum.body.content, /Scene closed: On the road/);
  assert.equal((await call('POST', w(`/pbp/${t.id}/posts`), T.jess, { body: 'late' })).status, 409);
});

test('TestPlayByPost_PlayersAreNotToldOfAGmNote: no event, no new time, no "not yours"; a scene made private leaves the others\' screens', async () => {
  const t = await ok('POST', w('/pbp'), T.gm, { title: 'The quiet hour' });
  const heard: { data: any; tom: boolean }[] = [];
  const off = deps.hub.tap((_w: string, type: string, data: any, aud: any) => { if (type === 'pbp') heard.push({ data, tom: aud({ accountId: ID.tom, role: 'player' }) }); });
  try {
    const before = (await ok('GET', w(`/pbp/${t.id}`), T.tom)).thread.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    const n = await ok('POST', w(`/pbp/${t.id}/posts`), T.gm, { body: 'They are being watched.', voice: 'note' });
    assert.equal((await ok('GET', w(`/pbp/${t.id}`), T.tom)).thread.updatedAt, before);
    assert.equal((await call('DELETE', w(`/pbp/${t.id}/posts/${n.post.id}`), T.tom)).status, 404);
    await ok('DELETE', w(`/pbp/${t.id}/posts/${n.post.id}`), T.gm);
    assert.deepEqual(heard.map((h) => h.tom), [false, false]);
    heard.length = 0;
    await ok('PATCH', w(`/pbp/${t.id}`), T.gm, { private: true, cast: [ID.jess] });
    assert.equal((await call('GET', w(`/pbp/${t.id}`), T.tom)).status, 404);
    assert.deepEqual(heard.map((h) => h.tom), [true], 'Tom\'s screen reloads and drops the scene');
  } finally { off(); }
});
