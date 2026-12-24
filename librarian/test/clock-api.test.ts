// World clock over HTTP: endpoints, rest presets, undo, events and who may
// see them (REST, live stream, MCP), per-person preferences, source calendars.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { run } from '../src/core/db.ts';
import * as clock from '../src/features/clock/api.ts';

let base = '';
let server: any;
let tmp = '';
let deps: any;
let W = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
const C = () => `/api/worlds/${W}/clock`;

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const rpc = async (key: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  return JSON.stringify(await r.json());
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-clock-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1' } });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', T.admin, { username: 'dungeon', password: 'gm password 123' });
  ID.gm = gm.account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'dungeon', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Clockland', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name });
    T[name] = j.token;
    ID[name] = j.account.id;
  }
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestClock_DefaultsToTheBuiltInCalendar', async () => {
  const c = await ok('GET', C(), T.jess);
  assert.equal(c.date.year, 1492);
  assert.equal(c.date.monthName, 'Frostmoot');
  assert.equal(c.label, '1 Frostmoot 1492 AR · morning');
  assert.equal(c.calendar.months.length, 12);
  assert.equal(c.sources, undefined, 'players are not offered the GM setup lists');
  const d = await ok('GET', C(), T.gm);
  assert.deepEqual(d.builtins.map((b: any) => b.key), ['harptos', 'gregorian']);
  assert.equal(d.longRestMode, 'morning');
  assert.deepEqual(d.sources, [], 'no intake table yet: no sources, no error');
});

test('TestClock_OnlyTheGmMovesTime', async () => {
  for (const [m, u, b] of [['POST', '/advance', { minutes: 5 }], ['POST', '/set', { year: 1500, month: 1, day: 1 }], ['PUT', '/calendar', { builtin: 'gregorian' }], ['GET', '/log']] as const) {
    assert.equal((await call(m, C() + u, T.jess, b)).status, 403, `${m} ${u}`);
  }
  assert.equal((await ok('GET', C(), T.gm)).minutes, 480);
});

test('TestClock_AdvanceSetAndLog', async () => {
  const a = await ok('POST', C() + '/advance', T.gm, { minutes: 90, reason: 'Walked to the ford' });
  assert.equal(a.minutes, 570);
  assert.equal(a.entry.reason, 'Walked to the ford');
  assert.equal(a.entry.accountId, ID.gm);
  assert.equal(a.entry.beforeLabel, '1 Frostmoot 1492 AR · morning');
  assert.equal((await call('POST', C() + '/advance', T.gm, { minutes: 0 })).status, 400);
  assert.equal((await call('POST', C() + '/advance', T.gm, { minutes: 1.5 })).status, 400);
  assert.equal((await call('POST', C() + '/advance', T.gm, { preset: 'nap' })).status, 400);
  const s = await ok('POST', C() + '/set', T.gm, { year: 1492, month: 1, day: 3, hour: 19, reason: 'Skip ahead' });
  assert.equal(s.label, '3 Frostmoot 1492 AR · evening');
  assert.equal(s.date.weekday, 'Third');
  assert.equal((await call('POST', C() + '/set', T.gm, { year: 1492, month: 13, day: 1 })).status, 400);
  assert.equal((await call('POST', C() + '/set', T.gm, { year: 1492, month: 2, day: 31 })).status, 400);
  const log = await ok('GET', C() + '/log', T.gm);
  assert.deepEqual(log.map((e: any) => e.kind), ['set', 'advance']);
  assert.equal(log[0].undoable, true);
  assert.equal(log[1].undoable, false, 'older entries wait for newer ones');
});

test('TestClock_RestPresetsFollowTheLongRestSetting', async () => {
  await ok('POST', C() + '/set', T.gm, { year: 1492, month: 2, day: 10, hour: 21, minute: 30 });
  const short = await ok('POST', C() + '/advance', T.gm, { preset: 'short-rest' });
  assert.equal(short.label, '10 Thawing 1492 AR · night');
  assert.equal(short.date.hour, 22);
  assert.equal(short.entry.reason, 'Short rest');
  const lr = await ok('POST', C() + '/advance', T.gm, { preset: 'long-rest', reason: 'Camp at the ford' });
  assert.deepEqual([lr.date.day, lr.date.hour, lr.date.minute], [11, 7, 0], 'default: to 07:00');
  assert.equal(lr.entry.reason, 'Camp at the ford');
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { longRestMode: '8h' });
  const lr8 = await ok('POST', C() + '/advance', T.gm, { preset: 'long-rest' });
  assert.deepEqual([lr8.date.day, lr8.date.hour], [11, 15]);
  assert.equal((await call('PATCH', `/api/worlds/${W}/settings`, T.gm, { longRestMode: 'fortnight' })).status, 400);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { longRestMode: 'morning' });
  const nd = await ok('POST', C() + '/advance', T.gm, { preset: 'next-day' });
  assert.deepEqual([nd.date.day, nd.date.hour], [12, 7]);
  assert.equal(nd.entry.reason, 'Next day');
});

test('TestClock_UndoOnlyTheNewestAndItIsLogged', async () => {
  const before = await ok('GET', C(), T.gm);
  const a = (await ok('POST', C() + '/advance', T.gm, { minutes: 600, reason: 'one' })).entry;
  const b = (await ok('POST', C() + '/advance', T.gm, { minutes: 60, reason: 'two' })).entry;
  assert.equal((await call('POST', `${C()}/log/${a.id}/undo`, T.gm)).status, 409, 'older entry is blocked');
  assert.equal((await call('POST', `${C()}/log/${b.id}/undo`, T.jess)).status, 403);
  const u = await ok('POST', `${C()}/log/${b.id}/undo`, T.gm);
  assert.equal(u.minutes, before.minutes + 600);
  assert.equal(u.entry.kind, 'undo');
  assert.equal((await call('POST', `${C()}/log/${b.id}/undo`, T.gm)).status, 409, 'not twice');
  assert.equal((await call('POST', `${C()}/log/${u.entry.id}/undo`, T.gm)).status, 400, 'an undo is not undone');
  const u2 = await ok('POST', `${C()}/log/${a.id}/undo`, T.gm);
  assert.equal(u2.minutes, before.minutes, 'now the older one can go');
  const log = await ok('GET', C() + '/log', T.gm);
  assert.equal(log.filter((e: any) => e.undone).length, 2);
  assert.equal((await call('POST', `${C()}/log/nope/undo`, T.gm)).status, 404);
});

test('TestClock_CalendarChangeKeepsTheDateMovesEventsAndUndoes', async () => {
  await ok('POST', C() + '/set', T.gm, { year: 1492, month: 3, day: 5, hour: 12, minute: 0 });
  const ev = await ok('POST', C() + '/events', T.gm, { title: 'Market day', start: { year: 1492, month: 3, day: 8 }, visibility: 'party' });
  const custom = {
    name: 'Tidal', epochYear: 10, yearSuffix: 'TE',
    months: [{ name: 'Ebb', days: 20 }, { name: 'Flood', days: 20 }, { name: 'Slack', days: 3, intercalary: true }, { name: 'Neap', days: 20 }],
    weekdays: ['One', 'Two', 'Three', 'Four'], moons: [{ name: 'Tide', cycleDays: 12, offsetDays: 3 }],
  };
  assert.equal((await call('PUT', C() + '/calendar', T.gm, { definition: { ...custom, months: [] } })).status, 400);
  assert.equal((await call('PUT', C() + '/calendar', T.gm, { builtin: 'nope' })).status, 400);
  const put = await ok('PUT', C() + '/calendar', T.gm, { definition: custom });
  assert.equal(put.calendar.name, 'Tidal');
  assert.equal(put.calendarSource, 'custom');
  assert.deepEqual([put.date.year, put.date.month, put.date.day, put.date.hour], [1492, 3, 3, 12], 'same date, clamped: month 3 is the 3-day Slack');
  const evs = await ok('GET', C() + '/events?from=0&to=999999999', T.jess);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].start, ev.start + (put.entry.afterMinutes - put.entry.beforeMinutes), 'events keep their distance from now');
  const undone = await ok('POST', `${C()}/log/${put.entry.id}/undo`, T.gm);
  assert.equal(undone.calendar.name, BUILTIN().name);
  assert.deepEqual([undone.date.month, undone.date.day, undone.date.hour], [3, 5, 12]);
  const back = await ok('GET', `${C()}/events/${ev.id}`, T.gm);
  assert.equal(back.start, ev.start, 'events return to where they were');
  await ok('DELETE', `${C()}/events/${ev.id}`, T.gm);
});
const BUILTIN = () => clock.BUILTIN_CALENDARS.harptos;

test('TestClock_EventsPlayersOnlySeePartyEvents', async () => {
  await ok('POST', C() + '/set', T.gm, { year: 1492, month: 5, day: 1, hour: 8, minute: 0 });
  const secret = await ok('POST', C() + '/events', T.gm, { title: 'Velmira poisons the well', description: 'GM only: the cult strikes', start: { year: 1492, month: 5, day: 2 }, visibility: 'gm', kind: 'deadline' });
  const open = await ok('POST', C() + '/events', T.gm, { title: 'Harvest fair', description: 'Stalls in the square', start: { year: 1492, month: 5, day: 3, hour: 10 }, end: { year: 1492, month: 5, day: 4, hour: 18 }, visibility: 'party', kind: 'holiday' });
  const yearly = await ok('POST', C() + '/events', T.gm, { title: 'Founders Day', start: { year: 1492, month: 5, day: 1 }, visibility: 'party', repeat: 'yearly', kind: 'holiday' });
  assert.equal((await call('POST', C() + '/events', T.gm, { title: 'x', start: 0, visibility: 'everyone' })).status, 400);
  assert.equal((await call('POST', C() + '/events', T.gm, { title: 'x', start: 0, kind: 'party' })).status, 400);
  assert.equal((await call('POST', C() + '/events', T.gm, { title: 'x', start: 100, end: 50 })).status, 400);
  assert.equal((await call('POST', C() + '/events', T.gm, { start: 0 })).status, 400);

  const gmList = await ok('GET', C() + '/events?from=1492-5-1&to=1492-5-30', T.gm);
  assert.deepEqual(gmList.map((e: any) => e.title), ['Founders Day', 'Velmira poisons the well', 'Harvest fair']);
  const pList = await ok('GET', C() + '/events?from=1492-5-1&to=1492-5-30', T.jess);
  assert.deepEqual(pList.map((e: any) => e.title), ['Founders Day', 'Harvest fair']);

  // The repeating event comes back every year.
  const years = await ok('GET', C() + '/events?from=1492-1-1&to=1495-12-30', T.jess);
  assert.deepEqual(years.filter((e: any) => e.title === 'Founders Day').map((e: any) => e.date ?? e.occursLabel.split(' ')[2]), ['1492', '1493', '1494', '1495']);

  // Leak attempts: by id, in upcoming, by patching, and by every route a player can reach.
  assert.equal((await call('GET', `${C()}/events/${secret.id}`, T.jess)).status, 404);
  assert.equal((await call('PATCH', `${C()}/events/${secret.id}`, T.jess, { visibility: 'party' })).status, 404, 'an event a player may not see is not found');
  assert.equal((await call('PATCH', `${C()}/events/${open.id}`, T.jess, { title: 'Mine now' })).status, 403, 'a player never changes the GM\'s event');
  assert.equal((await call('DELETE', `${C()}/events/${open.id}`, T.jess)).status, 403);
  const up = await ok('GET', C() + '/upcoming?days=30', T.jess);
  for (const [who, tok] of [['upcoming', T.jess], ['events', T.tom]] as const) {
    const text = JSON.stringify(who === 'upcoming' ? up : await ok('GET', C() + '/events?from=0&to=99999999', tok));
    for (const leak of ['Velmira', 'poisons', 'cult strikes', secret.id]) assert.ok(!text.includes(leak), `${who} leaked ${leak}`);
  }
  assert.deepEqual(up.today.map((e: any) => e.title), ['Founders Day']);
  assert.deepEqual(up.upcoming.map((e: any) => e.title), ['Harvest fair']);
  const gmUp = await ok('GET', C() + '/upcoming?days=3', T.gm);
  assert.deepEqual(gmUp.upcoming.map((e: any) => e.title), ['Velmira poisons the well', 'Harvest fair']);
  assert.equal((await ok('GET', C() + '/upcoming?days=1', T.gm)).upcoming.length, 1);
  assert.equal((await call('GET', C() + '/upcoming?days=0', T.gm)).status, 400);

  // Editing visibility moves an event in or out of players' view.
  await ok('PATCH', `${C()}/events/${secret.id}`, T.gm, { visibility: 'party', title: 'Well poisoned!' });
  assert.ok((await ok('GET', C() + '/events?from=1492-5-1&to=1492-5-30', T.jess)).some((e: any) => e.title === 'Well poisoned!'));
  await ok('PATCH', `${C()}/events/${secret.id}`, T.gm, { visibility: 'gm' });
  assert.ok(!(await ok('GET', C() + '/events?from=1492-5-1&to=1492-5-30', T.jess)).some((e: any) => e.title === 'Well poisoned!'));
  await ok('DELETE', `${C()}/events/${secret.id}`, T.gm);
  await ok('DELETE', `${C()}/events/${open.id}`, T.gm);
  await ok('DELETE', `${C()}/events/${yearly.id}`, T.gm);
  assert.equal((await call('DELETE', `${C()}/events/${open.id}`, T.gm)).status, 404);
});

test('TestClock_LiveEventsAreFilteredForPlayers', async () => {
  const stream = async (token: string) => {
    const ctl = new AbortController();
    const r = await fetch(`${base}/api/worlds/${W}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    const reader = r.body!.getReader();
    const s = { got: '', stop: async () => { ctl.abort(); await pump; } };
    const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; s.got += new TextDecoder().decode(value); } } catch { /* aborted */ } })();
    return s;
  };
  const p = await stream(T.tom);
  const d = await stream(T.gm);
  await new Promise((r) => setTimeout(r, 50));
  await ok('POST', C() + '/advance', T.gm, { minutes: 30, reason: 'secret reason: smuggler camp' });
  const hid = await ok('POST', C() + '/events', T.gm, { title: 'Hidden ambush', start: 100000, visibility: 'gm' });
  const shown = await ok('POST', C() + '/events', T.gm, { title: 'Open feast', start: 100000, visibility: 'party' });
  await ok('PATCH', `${C()}/events/${hid.id}`, T.gm, { title: 'Hidden ambush 2' });
  await ok('PATCH', `${C()}/events/${shown.id}`, T.gm, { visibility: 'gm' });
  await ok('DELETE', `${C()}/events/${shown.id}`, T.gm);
  await ok('DELETE', `${C()}/events/${hid.id}`, T.gm);
  await new Promise((r) => setTimeout(r, 150));
  await p.stop();
  await d.stop();
  assert.ok(p.got.includes('event: clock'), 'players hear the date change');
  assert.ok(p.got.includes('Open feast'), 'players hear about party events');
  assert.ok(p.got.includes('"action":"deleted"'), 'and when one is pulled back');
  for (const leak of ['Hidden', 'ambush', 'smuggler', 'secret reason']) assert.ok(!p.got.includes(leak), `player stream leaked ${leak}`);
  assert.ok(d.got.includes('Hidden ambush 2') && d.got.includes('Open feast'), 'the GM hears everything');
  assert.ok(!d.got.includes('smuggler'), 'reasons are only in the log, never on the stream');
});

test('TestClock_UpcomingRangeIsPerPerson', async () => {
  assert.equal((await ok('GET', C() + '/prefs', T.jess)).upcomingDays, 7);
  await ok('PUT', C() + '/prefs', T.jess, { upcomingDays: 30 });
  await ok('PUT', C() + '/prefs', T.gm, { upcomingDays: 3 });
  assert.equal((await ok('GET', C() + '/prefs', T.jess)).upcomingDays, 30);
  assert.equal((await ok('GET', C() + '/prefs', T.tom)).upcomingDays, 7);
  assert.equal((await ok('GET', C() + '/upcoming', T.jess)).days, 30);
  assert.equal((await ok('GET', C() + '/upcoming', T.gm)).days, 3);
  assert.equal((await call('PUT', C() + '/prefs', T.jess, { upcomingDays: 5 })).status, 400);
});

test('TestClock_McpToolsAndReadKeys', async () => {
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { aiPlayers: true });
  const rk = (await ok('POST', '/api/keys', T.jess, { scope: 'scribe', label: 'ai', worldId: W })).key;
  const dk = (await ok('POST', '/api/keys', T.gm, { scope: 'scribe', label: 'gm ai', worldId: W, access: 'write' })).key;
  const dr = (await ok('POST', '/api/keys', T.gm, { scope: 'scribe', label: 'gm read', worldId: W, access: 'read' })).key;
  await ok('POST', C() + '/events', T.gm, { title: 'Quiet plot', start: { year: 1492, month: 5, day: 2 }, visibility: 'gm' });
  await ok('POST', C() + '/events', T.gm, { title: 'Parade', start: { year: 1492, month: 5, day: 2 }, visibility: 'party' });

  assert.ok((await rpc(rk, 'get_world_date')).includes('Bloomtide'));
  const pEvents = await rpc(rk, 'list_world_events', { days: 30 });
  assert.ok(pEvents.includes('Parade') && !pEvents.includes('Quiet plot'), 'a player key sees only party events');
  assert.ok((await rpc(dr, 'list_world_events', { days: 30 })).includes('Quiet plot'), 'a GM read key sees GM events');
  assert.ok((await rpc(dr, 'list_world_events', { from: '1492-5-1', to: '1492-5-30' })).includes('Parade'));

  // Read keys cannot write: the tools are not listed, not callable, and the API says no.
  for (const key of [rk, dr]) {
    assert.ok(/Unknown tool/.test(await rpc(key, 'advance_world_time', { minutes: 10 })));
    assert.ok(/Unknown tool/.test(await rpc(key, 'add_world_event', { title: 'x', start: { year: 1492, month: 1, day: 1 } })));
    assert.equal((await call('POST', C() + '/advance', key, { minutes: 10 })).status, 403);
    assert.equal((await call('POST', C() + '/events', key, { title: 'x', start: 0 })).status, 403);
    assert.equal((await call('PUT', C() + '/prefs', key, { upcomingDays: 3 })).status, 403);
  }
  const before = (await ok('GET', C(), T.gm)).minutes;
  const res = await rpc(dk, 'advance_world_time', { preset: 'short-rest', reason: 'via MCP' });
  assert.ok(res.includes('via MCP'));
  assert.equal((await ok('GET', C(), T.gm)).minutes, before + 60);
  assert.ok((await rpc(dk, 'add_world_event', { title: 'MCP feast', start: { year: 1492, month: 6, day: 1 }, visibility: 'party', kind: 'holiday' })).includes('MCP feast'));
  assert.ok((await ok('GET', C() + '/events?from=1492-6-1&to=1492-6-2', T.tom)).some((e: any) => e.title === 'MCP feast'));
});

test('TestClock_SourceCalendarsAndTheTypedModule', async () => {
  // Stands in for the intake feature's table (the test creates it; the clock never does).
  deps.db.exec('CREATE TABLE IF NOT EXISTS intake_calendars (world_id TEXT, source_id TEXT, external_id TEXT, name TEXT, definition TEXT, visibility TEXT, current TEXT)');
  const def = { name: 'Imported', epochYear: 500, yearSuffix: 'IC', months: [{ name: 'Sol', days: 25 }, { name: 'Luna', days: 25 }], weekdays: ['A', 'B', 'C'] };
  run(deps.db, 'INSERT INTO intake_calendars VALUES (?,?,?,?,?,?,?)', W, 'src1', 'cal9', 'Imported', JSON.stringify(def), 'party', JSON.stringify({ year: 512, month: 2, day: 7 }));
  run(deps.db, 'INSERT INTO intake_calendars VALUES (?,?,?,?,?,?,?)', W, 'src1', 'bad', 'Broken', '{not json', 'gm', null);
  const d = await ok('GET', C(), T.gm);
  assert.deepEqual(d.sources.map((s: any) => [s.externalId, s.usable]), [['bad', false], ['cal9', true]], 'sorted by name: Broken, Imported');
  assert.equal((await ok('GET', C(), T.jess)).sources, undefined, 'players are never shown source lists');
  assert.equal((await call('PUT', C() + '/calendar', T.gm, { source: { sourceId: 'src1', externalId: 'bad' } })).status, 400);
  assert.equal((await call('PUT', C() + '/calendar', T.gm, { source: { sourceId: 'src1', externalId: 'zzz' } })).status, 404);
  const put = await ok('PUT', C() + '/calendar', T.gm, { source: { sourceId: 'src1', externalId: 'cal9' }, applyCurrent: true });
  assert.equal(put.calendarSource, 'source:src1:cal9');
  assert.deepEqual([put.date.year, put.date.monthName, put.date.day], [512, 'Luna', 7], "the source's own current date is applied");

  // What the broker will call.
  const now = clock.getClock(deps.db, W);
  assert.equal(clock.addMinutesForWait(deps.db, W, 2, 'hours'), now.minutes + 120);
  assert.equal(clock.addMinutesForWait(deps.db, W, 1, 'days'), now.minutes + 1440);
  assert.equal(clock.addMinutesForWait(deps.db, W, 30), now.minutes + 30);
  const e = clock.advance(deps.db, null, W, 15, 'module call', ID.gm);
  assert.equal(e.afterMinutes, now.minutes + 15);
  assert.equal(clock.formatDate(clock.getCalendar(deps.db, W).definition, 0), '1 Sol 500 IC · night');
  assert.throws(() => clock.setDate(deps.db, null, W, { year: 1, month: 9, day: 1 }, '', null), /months 1 to 2/);
});

test('TestClock_SomedayIsGmOnly', async () => {
  const made = await ok('POST', `${C()}/someday`, T.gm, { title: 'The tax collector comes back' });
  assert.match(made.id, /^sdy_/);
  assert.equal((await call('POST', `${C()}/someday`, T.gm, { title: '  ' })).status, 400);
  const list = await ok('GET', `${C()}/someday`, T.gm);
  assert.ok(list.some((s: any) => s.title === 'The tax collector comes back'));
  assert.equal((await call('GET', `${C()}/someday`, T.jess)).status, 403);
  assert.equal((await call('POST', `${C()}/someday`, T.jess, { title: 'x' })).status, 403);
  await ok('DELETE', `${C()}/someday/${made.id}`, T.gm);
  assert.equal((await call('DELETE', `${C()}/someday/${made.id}`, T.gm)).status, 404);
  assert.ok(!(await ok('GET', `${C()}/someday`, T.gm)).some((s: any) => s.id === made.id));
});

test('TestClock_EventAfterAmountFromNow', async () => {
  const now = await ok('GET', C(), T.gm);
  const ev = await ok('POST', `${C()}/events`, T.gm, { title: 'Tax collector', after: { amount: 3, unit: 'months' } });
  const len = now.calendar.months.length;
  const idx = now.date.month - 1 + 3;
  assert.equal(ev.startDate.month, (idx % len) + 1);
  assert.equal(ev.startDate.year, now.date.year + Math.floor(idx / len));
  assert.equal(ev.startDate.hour, now.date.hour);
  const wk = await ok('POST', `${C()}/events`, T.gm, { title: 'Fair', after: { amount: 2, unit: 'weeks' } });
  assert.equal(wk.start, now.minutes + 14 * 1440);
  assert.equal((await call('POST', `${C()}/events`, T.gm, { title: 'x', after: { amount: 1, unit: 'years' } })).status, 400);
  assert.equal((await call('POST', `${C()}/events`, T.jess, { title: 'x', after: { amount: 1, unit: 'days' }, visibility: 'gm' })).status, 400, 'players never make GM-only events');
});

test('TestClock_ClockIsPerWorldAndRemovedWithIt', async () => {
  const w2 = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Other', gmAccountId: ID.gm })).id;
  const c2 = await ok('GET', `/api/worlds/${w2}/clock`, T.gm);
  assert.equal(c2.minutes, 480, 'a new world starts fresh');
  assert.equal(c2.calendar.name, clock.BUILTIN_CALENDARS.harptos.name);
  assert.equal((await call('GET', `/api/worlds/${w2}/clock`, T.jess)).status, 404, 'not a member of that world');
});

test('TestClock_PlayerEventsPrivateSharedAndParty', async () => {
  await ok('PUT', C() + '/calendar', T.gm, { builtin: 'harptos' });
  await ok('POST', C() + '/set', T.gm, { year: 1492, month: 7, day: 1, hour: 8, minute: 0 });
  const range = C() + '/events?from=1492-7-1&to=1492-7-30';
  const titles = async (tok: string) => (await ok('GET', range, tok)).map((e: any) => e.title).sort();
  // Private by default: only its maker sees it, the GM included.
  const diary = await ok('POST', C() + '/events', T.jess, { title: 'Meet the fence', description: 'Bring the ruby', start: { year: 1492, month: 7, day: 4 } });
  assert.equal(diary.visibility, 'private');
  assert.equal(diary.mine, true);
  assert.equal(diary.canEdit, true);
  assert.deepEqual(await titles(T.jess), ['Meet the fence']);
  assert.deepEqual(await titles(T.tom), []);
  assert.deepEqual(await titles(T.gm), [], 'a player\'s private event is theirs alone until they share it');
  assert.equal((await call('GET', `${C()}/events/${diary.id}`, T.gm)).status, 404);
  assert.equal((await call('DELETE', `${C()}/events/${diary.id}`, T.gm)).status, 404);
  // Shared with Tom, then with the GM too.
  await ok('PATCH', `${C()}/events/${diary.id}`, T.jess, { sharedWith: [ID.tom] });
  assert.deepEqual(await titles(T.tom), ['Meet the fence']);
  assert.deepEqual(await titles(T.gm), []);
  const seenByTom = await ok('GET', `${C()}/events/${diary.id}`, T.tom);
  assert.deepEqual([seenByTom.mine, seenByTom.canEdit, seenByTom.canDelete, seenByTom.createdByName], [false, false, false, 'jess']);
  assert.equal((await call('PATCH', `${C()}/events/${diary.id}`, T.tom, { title: 'Skip it' })).status, 403, 'shared is not editable by others');
  assert.equal((await call('DELETE', `${C()}/events/${diary.id}`, T.tom)).status, 403);
  await ok('PATCH', `${C()}/events/${diary.id}`, T.jess, { sharedWith: [ID.tom, 'gm'] });
  const gmSees = await ok('GET', `${C()}/events/${diary.id}`, T.gm);
  assert.deepEqual([gmSees.canEdit, gmSees.canDelete], [false, true], 'the GM may remove a player\'s event but not rewrite it');
  assert.equal((await call('PATCH', `${C()}/events/${diary.id}`, T.gm, { title: 'GM edit' })).status, 403);
  // Bad shares and roles.
  assert.equal((await call('PATCH', `${C()}/events/${diary.id}`, T.jess, { sharedWith: ['acc_nobody'] })).status, 400);
  assert.equal((await call('POST', C() + '/events', T.jess, { title: 'x', start: 0, visibility: 'party', sharedWith: [ID.tom] })).status, 400);
  assert.equal((await call('POST', C() + '/events', T.jess, { title: 'x', start: 0, visibility: 'gm' })).status, 400);
  assert.equal((await call('PATCH', `${C()}/events/${diary.id}`, T.jess, { visibility: 'gm' })).status, 400);
  // To the party: everyone sees it; sharing is cleared.
  const toParty = await ok('PATCH', `${C()}/events/${diary.id}`, T.jess, { visibility: 'party' });
  assert.deepEqual(toParty.sharedWith, []);
  assert.deepEqual(await titles(T.gm), ['Meet the fence']);
  // The GM's secret event for one player only.
  const hint = await ok('POST', C() + '/events', T.gm, { title: 'Dream of the tower', start: { year: 1492, month: 7, day: 9 }, visibility: 'private', sharedWith: [ID.tom] });
  assert.deepEqual(await titles(T.tom), ['Dream of the tower', 'Meet the fence']);
  assert.deepEqual(await titles(T.jess), ['Meet the fence']);
  assert.ok((await titles(T.gm)).includes('Dream of the tower'));
  // The month view and upcoming follow the same rules.
  const mj = await ok('GET', C() + '/month?year=1492&month=7', T.jess);
  assert.ok(!JSON.stringify(mj).includes('Dream of the tower'));
  assert.ok(JSON.stringify(await ok('GET', C() + '/upcoming?days=30', T.tom)).includes('Dream of the tower'));
  // Clean up: the GM removes the player's party event, its maker the rest.
  await ok('DELETE', `${C()}/events/${diary.id}`, T.gm);
  await ok('DELETE', `${C()}/events/${hint.id}`, T.gm);
  // Guests read but never write.
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'guest' });
  const g = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'visitor', password: 'guest pass 123' });
  assert.equal((await call('POST', C() + '/events', g.token, { title: 'x', start: 0 })).status, 403);
  await ok('GET', C() + '/month', g.token);
});

test('TestClock_LivePrivateEventsReachOnlyWhoMaySee', async () => {
  const stream = async (token: string) => {
    const ctl = new AbortController();
    const r = await fetch(`${base}/api/worlds/${W}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    const reader = r.body!.getReader();
    const s = { got: '', stop: async () => { ctl.abort(); await pump; } };
    const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; s.got += new TextDecoder().decode(value); } } catch { /* aborted */ } })();
    return s;
  };
  const [j, t, d] = [await stream(T.jess), await stream(T.tom), await stream(T.gm)];
  await new Promise((r) => setTimeout(r, 50));
  const ev = await ok('POST', C() + '/events', T.jess, { title: 'Secret birthday plan', start: 200000 });
  await ok('PATCH', `${C()}/events/${ev.id}`, T.jess, { sharedWith: [ID.tom] });
  await ok('PATCH', `${C()}/events/${ev.id}`, T.jess, { sharedWith: [] });
  await ok('DELETE', `${C()}/events/${ev.id}`, T.jess);
  await new Promise((r) => setTimeout(r, 150));
  await Promise.all([j.stop(), t.stop(), d.stop()]);
  assert.ok(j.got.includes('Secret birthday plan'));
  assert.ok(t.got.includes('Secret birthday plan'), 'Tom hears it once it is shared with him');
  assert.ok(t.got.includes('"action":"deleted"'), 'and loses it when it is not');
  assert.ok(!d.got.includes('Secret birthday plan'), 'never shared with the GM');
});

test('TestClock_MonthViewAndMoons', async () => {
  await ok('PUT', C() + '/calendar', T.gm, { builtin: 'harptos' });
  await ok('POST', C() + '/set', T.gm, { year: 1492, month: 1, day: 5, hour: 10, minute: 0 });
  const m = await ok('GET', C() + '/month', T.jess);
  assert.deepEqual([m.year, m.month, m.monthName, m.days.length, m.firstWeekday], [1492, 1, 'Frostmoot', 30, 0]);
  assert.deepEqual(m.days.filter((x: any) => x.today).map((x: any) => x.day), [5]);
  assert.equal(m.days[3].past, true);
  assert.deepEqual(m.prev, { year: 1491, month: 12 });
  assert.deepEqual(m.next, { year: 1492, month: 2 });
  // The Pale Moon: a 30-day cycle starting new on day 1, so full in the middle of the month.
  assert.equal(m.days[0].moons[0].phase, 'new moon');
  assert.equal(m.days[15].moons[0].phase, 'full moon');
  assert.equal((await call('GET', C() + '/month?year=1492&month=13', T.jess)).status, 400);
  assert.equal((await call('GET', C() + '/month?year=x', T.jess)).status, 400);
  const moons = await ok('GET', C() + '/moons', T.tom);
  assert.equal(moons.now[0].name, 'The Pale Moon');
  assert.deepEqual(moons.next.map((p: any) => p.phase), ['first quarter', 'full moon', 'last quarter', 'new moon']);
  assert.equal(moons.next[1].label, '16 Frostmoot 1492 AR · night');
  assert.equal((await call('GET', C() + '/moons?count=99', T.tom)).status, 400);
});

test('TestClock_PlayerCalendarToolsAndNewMcpTools', async () => {
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { aiPlayers: true });
  const mcp = await import('../src/routes/mcpServer.ts');
  const all = mcp.allTools();
  const t = (n: string) => all.find((x: any) => x.name === n) as any;
  for (const n of ['my_add_calendar_event', 'my_update_calendar_event', 'my_remove_calendar_event']) {
    assert.ok(t(n).playerOnly && t(n).selfAction && !t(n).write, `${n} is the player's own action for the in-app helper`);
  }
  assert.ok(t('update_world_event').write && t('remove_world_event').write);
  // Over MCP, a player's key never gets the self actions; a GM's write key gets update/remove.
  const rk = (await ok('POST', '/api/keys', T.jess, { scope: 'scribe', label: 'ai2', worldId: W })).key;
  const dk = (await ok('POST', '/api/keys', T.gm, { scope: 'scribe', label: 'gm ai2', worldId: W, access: 'write' })).key;
  assert.ok(/Unknown tool/.test(await rpc(rk, 'my_add_calendar_event', { title: 'x' })));
  assert.ok((await rpc(rk, 'next_moon_phases')).includes('The Pale Moon'));
  assert.ok((await rpc(rk, 'world_calendar_month', { year: 1492, month: 2 })).includes('Thawing'));
  const made = JSON.parse(JSON.parse(await rpc(dk, 'add_world_event', { title: 'Eclipse vigil', start: { year: 1492, month: 2, day: 3 }, visibility: 'private', sharedWith: [ID.jess], kind: 'quest' })).result.content[0].text);
  assert.ok(JSON.stringify(await ok('GET', C() + '/events?from=1492-2-1&to=1492-2-30', T.jess)).includes('Eclipse vigil'));
  assert.ok(!JSON.stringify(await ok('GET', C() + '/events?from=1492-2-1&to=1492-2-30', T.tom)).includes('Eclipse vigil'));
  assert.ok((await rpc(dk, 'update_world_event', { id: made.id, title: 'Eclipse vigil (moved)' })).includes('moved'));
  await rpc(dk, 'remove_world_event', { id: made.id });
  assert.equal((await call('GET', `${C()}/events/${made.id}`, T.gm)).status, 404);
  // The helper's calls run with the player's own session: the same route rules apply.
  const call0 = t('my_add_calendar_event').call({ title: 'Study night', start: { year: 1492, month: 2, day: 5 } });
  assert.deepEqual([call0.method, call0.path, call0.body.visibility], ['POST', '/clock/events', 'private']);
  const mine = await ok(call0.method, `/api/worlds/${W}${call0.path}`, T.jess, call0.body);
  const upd = t('my_update_calendar_event').call({ id: mine.id, visibility: 'party' });
  await ok(upd.method, `/api/worlds/${W}${upd.path}`, T.jess, upd.body);
  assert.equal((await call(upd.method, `/api/worlds/${W}${upd.path}`, T.tom, upd.body)).status, 403);
  const rm = t('my_remove_calendar_event').call({ id: mine.id });
  await ok(rm.method, `/api/worlds/${W}${rm.path}`, T.jess);
});

test('TestClock_MigrationWidensOldEventTables', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE worlds (id TEXT PRIMARY KEY);
    CREATE TABLE clock_events (id TEXT PRIMARY KEY, world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      start_minutes INTEGER NOT NULL, end_minutes INTEGER, visibility TEXT NOT NULL DEFAULT 'gm' CHECK (visibility IN ('gm', 'party')), repeat_rule TEXT,
      kind TEXT NOT NULL DEFAULT 'custom', created_by TEXT, created_at TEXT NOT NULL);
    INSERT INTO worlds VALUES ('w1');
    INSERT INTO clock_events (id, world_id, title, start_minutes, visibility, created_at) VALUES ('evt_old', 'w1', 'Old feast', 5, 'party', 'x');`);
  const feature = (await import('../src/features/clock/index.ts')).default;
  feature.migrate!(db as any);
  feature.migrate!(db as any);
  const row: any = db.prepare('SELECT * FROM clock_events').get();
  assert.deepEqual([row.title, row.visibility, row.shared_with], ['Old feast', 'party', '[]']);
  db.prepare("INSERT INTO clock_events (id, world_id, title, start_minutes, visibility, created_at) VALUES ('evt_new', 'w1', 'Mine', 5, 'private', 'x')").run();
});

test('TestClock_TagsSearchAndDayRanges', async () => {
  await ok('PUT', C() + '/calendar', T.gm, { builtin: 'harptos' });
  await ok('POST', C() + '/set', T.gm, { year: 1492, month: 8, day: 1, hour: 8, minute: 0 });
  const cult = await ok('POST', C() + '/events', T.gm, { title: 'Cult gathers', description: 'Under the old mill', start: { year: 1492, month: 8, day: 3, hour: 22 }, visibility: 'gm', tags: ['Cult', '#mill', 'cult'] });
  assert.deepEqual(cult.tags, ['cult', 'mill'], 'lower-cased, # dropped, no repeats');
  const fair = await ok('POST', C() + '/events', T.gm, { title: 'Mill fair', start: { year: 1492, month: 8, day: 5 }, visibility: 'party', tags: 'mill, fair', kind: 'holiday' });
  assert.deepEqual(fair.tags, ['mill', 'fair']);
  const mine = await ok('POST', C() + '/events', T.jess, { title: 'Spy on the mill', start: { year: 1492, month: 8, day: 3 }, tags: ['mill', 'cult'] });
  assert.equal((await call('POST', C() + '/events', T.gm, { title: 'x', start: 0, tags: Array.from({ length: 13 }, (_, i) => `t${i}`) })).status, 400);
  assert.equal((await call('POST', C() + '/events', T.gm, { title: 'x', start: 0, tags: [5] })).status, 400);
  // Search sees only what each person may.
  const titles = (r: any) => r.events.map((e: any) => e.title).sort();
  assert.deepEqual(titles(await ok('GET', C() + '/search?tag=mill', T.gm)), ['Cult gathers', 'Mill fair']);
  assert.deepEqual(titles(await ok('GET', C() + '/search?tag=mill', T.jess)), ['Mill fair', 'Spy on the mill']);
  assert.deepEqual(titles(await ok('GET', C() + '/search?tag=mill', T.tom)), ['Mill fair']);
  assert.deepEqual(titles(await ok('GET', C() + '/search?q=old mill', T.gm)), ['Cult gathers'], 'words match details too');
  assert.deepEqual(titles(await ok('GET', C() + '/search?q=cult', T.tom)), []);
  assert.deepEqual(titles(await ok('GET', C() + '/search?kind=holiday&q=mill', T.tom)), ['Mill fair']);
  assert.equal((await call('GET', C() + '/search', T.tom)).status, 400);
  assert.deepEqual((await ok('GET', C() + '/tags', T.tom)), [{ tag: 'fair', count: 1 }, { tag: 'mill', count: 1 }]);
  assert.deepEqual((await ok('GET', C() + '/tags', T.jess)).map((t: any) => t.tag), ['mill', 'cult', 'fair']);
  // A week, a day, a year.
  const wk = await ok('GET', C() + '/days?from=1492-8-1&days=10', T.tom);
  assert.equal(wk.days.length, 10);
  assert.deepEqual([wk.days[0].day, wk.days[0].monthName, wk.days[0].weekdayIndex, wk.days[0].today], [1, 'Harvest', 0, true]);
  assert.deepEqual(wk.events.map((e: any) => e.title), ['Mill fair']);
  const day = await ok('GET', C() + '/days?from=1492-8-3&days=1', T.jess);
  assert.deepEqual(day.events.map((e: any) => e.title), ['Spy on the mill']);
  const yr = await ok('GET', C() + '/days?year=1493', T.tom);
  assert.equal(yr.days.length, 360);
  assert.deepEqual([yr.days[0].year, yr.days[359].month, yr.days[359].day], [1493, 12, 30]);
  assert.equal((await call('GET', C() + '/days?days=900', T.tom)).status, 400);
  assert.equal((await ok('GET', C() + '/days', T.tom)).days.length, 7, 'default: a week from today');
  // Editing tags.
  const upd = await ok('PATCH', `${C()}/events/${fair.id}`, T.gm, { tags: [] });
  assert.deepEqual(upd.tags, []);
  for (const e of [cult, fair]) await ok('DELETE', `${C()}/events/${e.id}`, T.gm);
  await ok('DELETE', `${C()}/events/${mine.id}`, T.jess);
});
