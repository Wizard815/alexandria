// Accessibility kit: the colour palettes are measured (WCAG contrast, and how far good and bad look apart to people who
// mix up colours), choices are private and checked, and extra time reaches the server's own timers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { setPartInUse } from '../src/core/liveparts.ts';
import { timeFactor } from '../src/core/extratime.ts';
import { apart, BASE, HIGH, ratio, resolved, STATE, type Colours, type Contrast } from '../../web/src/features/accessibility/palettes.ts';
import { pieces } from '../../web/src/features/accessibility/speech.ts';

let base = '';
let server: any;
let d: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
const W: Record<string, string> = {};
const A = (p = '', w = 'a') => `/api/worlds/${W[w]}/accessibility${p}`;
async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-a11y-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  d = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W.a = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Ayeworld', gmAccountId: ID.gm })).id;
  W.b = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Beeworld', gmAccountId: ID.gm })).id;
  for (const n of ['jess', 'kit']) {
    const inv = await ok('POST', `/api/worlds/${W.a}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: n, password: 'player pass 123', characterName: n });
    T[n] = j.token; ID[n] = j.account.id;
  }
  const inv = await ok('POST', `/api/worlds/${W.b}/invites`, T.gm, { role: 'player' });
  T.zed = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'zed', password: 'player pass 123', characterName: 'zed' })).token;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestAccessibility_PalettesAreReadable: AAA text in high contrast, AA with colour-blind colours', () => {
  const css = fs.readFileSync(new URL('../../web/src/theme.css', import.meta.url), 'utf8');
  const theme = /\.t-fantasy \{([^}]*)\}/.exec(css)![1];
  for (const [k, v] of Object.entries(BASE)) assert.match(theme, new RegExp(`--${k}: ${v};`, 'i'), `BASE.${k} is the theme's own colour`);
  const back = ['bg', 'panel', 'panel-2', 'side', 'input'];
  for (const c of ['dark', 'light'] as const) for (const col of ['off', 'redgreen', 'blueyellow'] as Colours[]) {
    const t = resolved(c, col);
    for (const f of ['text', 'muted', 'faint', 'accent', 'accent-strong', 'danger-text', 'ok-text', 'teal']) for (const b of back) assert.ok(ratio(t[f], t[b]) >= 7, `${c}/${col}: ${f} on ${b} is ${ratio(t[f], t[b]).toFixed(1)}`);
    for (const [f, b] of [['on-accent', 'accent'], ['danger-text', 'danger-bg'], ['ok-text', 'ok-bg'], ['accent-strong', 'accent-bg'], ['teal', 'teal-bg']]) assert.ok(ratio(t[f], t[b]) >= 7, `${c}/${col}: ${f} on ${b} is ${ratio(t[f], t[b]).toFixed(1)}`);
    for (const f of ['line', 'line-strong', 'danger', 'ok']) for (const b of ['bg', 'panel']) assert.ok(ratio(t[f], t[b]) >= 3, `${c}/${col}: ${f} line on ${b}`);
  }
  for (const col of ['redgreen', 'blueyellow'] as const) {
    const t = resolved('off', col);
    for (const f of ['accent', 'accent-strong', 'danger-text', 'ok-text', 'teal'].filter((x) => t[x])) for (const b of back) assert.ok(ratio(t[f], t[b]) >= 4.5, `${col}: ${f} on ${b} is ${ratio(t[f], t[b]).toFixed(1)}`);
    for (const [f, b] of [['on-accent', 'accent'], ['danger-text', 'danger-bg'], ['ok-text', 'ok-bg']]) assert.ok(ratio(t[f], t[b]) >= 4.5, `${col}: ${f} on ${b}`);
  }
  assert.ok(HIGH.dark.text && STATE.redgreen.off.ok);
});

test('TestAccessibility_GoodAndBadLookApart: to people who mix up red and green, or blue and yellow', () => {
  for (const c of ['off', 'dark', 'light'] as Contrast[]) {
    for (const sight of ['protan', 'deutan'] as const) {
      const t = resolved(c, 'redgreen');
      for (const [a, b] of [['ok', 'danger'], ['ok-text', 'danger-text']]) assert.ok(apart(t[a], t[b], sight) >= 20, `${c} ${sight}: ${a} and ${b} are ${apart(t[a], t[b], sight).toFixed(0)} apart`);
    }
    const t = resolved(c, 'blueyellow');
    for (const [a, b] of [['ok', 'danger'], ['ok-text', 'danger-text']]) assert.ok(apart(t[a], t[b], 'tritan') >= 20, `${c} tritan: ${a} and ${b} are ${apart(t[a], t[b], 'tritan').toFixed(0)} apart`);
  }
});

test('TestAccessibility_SpeechPieces: long text is split at sentences, nothing is lost, symbols alone are not read', () => {
  const long = `${'The ferry leaves at dawn. '.repeat(30)}${'x'.repeat(500)}\n\n✕\nEnd`;
  const out = pieces(long);
  assert.ok(out.every((x) => x.length <= 220));
  assert.equal(out.join('').replace(/\s/g, ''), long.replace(/[\s✕]/g, ''));
  assert.deepEqual(pieces(' \n ✕ '), []);
});

test('TestAccessibility_ChoicesArePrivateAndChecked', async () => {
  const r = await ok('PUT', A('/mine'), T.jess, { font: 'dyslexic', still: true, rate: 1.2 });
  assert.equal(r.prefs.font, 'dyslexic');
  assert.equal((await ok('PUT', A('/mine'), T.jess, { contrast: 'dark' })).prefs.font, 'dyslexic', 'the rest stays');
  for (const bad of [{ font: 'comic' }, { still: 'yes' }, { rate: 99 }, { nope: 1 }, { __proto__x: true }, { constructor: 'off' }, []]) assert.equal((await call('PUT', A('/mine'), T.jess, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await ok('GET', A(), T.kit)).prefs.font, 'off');
  const gm = await ok('GET', A(), T.gm);
  assert.ok(!JSON.stringify(gm).includes('dyslexic'), 'the GM does not see what a player picked');
  assert.equal((await ok('GET', A(), T.kit)).players, undefined, 'a player gets no list of players');
  assert.equal((await call('GET', A(), T.zed)).status >= 400, true, 'someone outside the world gets nothing');
  assert.equal((await call('GET', A())).status, 401);
  assert.equal((await ok('GET', A('', 'b'), T.gm)).players.length, 1, 'only this world\'s players');
});

test('TestAccessibility_ExtraTime: asked by the player, allowed by the GM, kept by the server', async () => {
  const quick = (body: object = {}) => ok('POST', `/api/worlds/${W.a}/quick-events`, T.gm, { kind: 'choice', title: 'Duck', prompt: 'A beam falls', options: ['Left', 'Right'], timerS: 10, ...body });
  const mine = async (tok: string, id: string) => (await ok('GET', `/api/worlds/${W.a}/quick-events`, tok)).find((e: any) => e.id === id);
  assert.equal((await call('PUT', A(`/time/${ID.jess}`), T.jess, { factor: 3 })).status, 403, 'a player cannot allow it');
  let r = await ok('POST', A('/time'), T.jess, { factor: 2 });
  assert.deepEqual(r.time, { factor: 1, asked: 2 });
  assert.equal(timeFactor(d.db, W.a, ID.jess), 1, 'asking changes nothing yet');
  assert.ok((await ok('GET', `/api/worlds/${W.a}/glance`, T.gm)).alerts.some((a: any) => a.id.startsWith('a11y-time:')), 'the GM is told');
  assert.ok(!(await ok('GET', `/api/worlds/${W.a}/glance`, T.kit)).alerts.some((a: any) => a.id.startsWith('a11y-time:')), 'other players are not');
  for (const bad of [5, 0.5, '2', null]) assert.equal((await call('PUT', A(`/time/${ID.jess}`), T.gm, { factor: bad })).status, 400);
  assert.equal((await call('PUT', A(`/time/${ID.jess}`, 'b'), T.gm, { factor: 2 })).status, 404, 'not a player of that world');
  r = await ok('PUT', A(`/time/${ID.jess}`), T.gm, { factor: 2 });
  assert.deepEqual(r.players.find((p: any) => p.accountId === ID.jess), { accountId: ID.jess, factor: 2, asked: null });

  const ev = await quick();
  const [j, k] = [await mine(T.jess, ev.id), await mine(T.kit, ev.id)];
  assert.equal(j.timer_s, 20);
  assert.equal(k.timer_s, 10);
  assert.equal(Date.parse(j.closes_at) - Date.parse(k.closes_at), 10_000);
  assert.equal(ev.closes_at, j.closes_at, 'the GM counts down to the last player');
  // 15 seconds later: too late for Kit, in time for Jess. At 25 seconds it is over for Jess too.
  const back = (s: number, id: string) => d.db.prepare('UPDATE quick_events SET closes_at = ? WHERE id = ?').run(new Date(Date.now() + (10 - s) * 1000).toISOString(), id);
  back(15, ev.id);
  assert.equal((await call('POST', `/api/worlds/${W.a}/quick-events/${ev.id}/respond`, T.kit, { choice: 0 })).status, 409);
  await ok('POST', `/api/worlds/${W.a}/quick-events/${ev.id}/respond`, T.jess, { choice: 1 });
  const late = await quick();
  back(25, late.id);
  assert.equal((await call('POST', `/api/worlds/${W.a}/quick-events/${late.id}/respond`, T.jess, { choice: 1 })).status, 409);
  assert.equal((await mine(T.jess, (await quick({ timerS: null })).id)).closes_at, null, 'no timer stays no timer');

  // With the addon not running, everyone gets the plain timer.
  const feature = (await import('../src/features/accessibility/index.ts')).default;
  setPartInUse('accessibility', null);
  assert.equal(timeFactor(d.db, W.a, ID.jess), 1);
  setPartInUse('accessibility', feature);
  assert.equal(timeFactor(d.db, W.a, ID.jess), 2);
  r = await ok('POST', A('/time'), T.jess, { factor: 1 });
  assert.deepEqual(r.time, { factor: 1, asked: null }, 'less needs nobody\'s yes');
});

test('TestAccessibility_ExtraTimeInEncounters: a timed step waits longer', async () => {
  const w = `/api/worlds/${W.a}`;
  await ok('PUT', A(`/time/${ID.jess}`), T.gm, { factor: 3 });
  const script = { start: 'a', nodes: [{ id: 'a', text: 'The floor gives way!', options: [{ label: 'Jump', next: null, effects: [] }, { label: 'Fall', next: null, effects: [] }], game: null, timer: { secs: 10, fallback: 1 } }] };
  const sent = await ok('POST', `${w}/encounters`, T.gm, { accountIds: [ID.jess], npcName: 'The floor', script, kind: 'event' });
  const id = sent.id ?? sent.encounter?.id ?? sent[0]?.id;
  const seen = await ok('GET', `${w}/encounters/${id}`, T.jess);
  assert.equal((seen.encounter ?? seen).timer.secs, 30);
});
