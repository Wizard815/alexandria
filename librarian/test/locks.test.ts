// Locks and Hidden Finds: a locked page reaches nobody it is not open to, in any list, search, link, file or event; PINs
// and answers are checked on the server; finds give their reward once; and a sync or an edit never undoes a lock.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { lkBlocks } from '../src/intake/connectors/legendkeeper.ts';
import { check, cleanPuzzle, publicPuzzle, shiftText } from '../src/features/locks/puzzles.ts';

let base = '';
let server: any;
let db: any;
let deps: any;
let tmp = '';
let W = '';
/** What the fake Minerva answers, and what she was asked. */
let minerva: (items: string) => unknown = () => ({ items: [] });
/** Her second reading of one note: true stops it. */
let stops: (note: string) => unknown = () => false;
const asked: string[] = [];
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
const A = (p = '') => `/api/worlds/${W}${p}`;
const SECRET = 'ZQXSOUL the soul of King Halvar sleeps inside the harp of Brannock';

async function call(method: string, url: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, text };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${r.text}`);
  return r.body;
};
const page = (p: string, body: string, visibility = 'party', title?: string) => ok('PUT', A('/library/pages'), T.gm, { path: p, title, body, visibility });
/** Everything one person can read about pages, as one text. */
async function reads(token: string, pid: string, words: string): Promise<string> {
  const out: string[] = [];
  for (const u of ['/library/pages', `/library/pages/${pid}`, `/library/pages/${pid}/markdown`, `/library/pages/${pid}/related`, `/library/search?q=${words}`, `/search?q=${words}`, '/library/relations', '/locks', '/libshare', `/locks/here?at=page:${pid}`]) out.push((await call('GET', A(u), token)).text);
  out.push((await call('POST', A('/library/pages/bulk'), token, { ids: [pid] })).text);
  return out.join('\n');
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-locks-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_MODEL_CHAT_URL: 'http://fake.test/v1', ALX_MODEL_CHAT_MODEL: 'fake' },
    fetch: (async (u: any, init?: any) => {
      if (!String(u).startsWith('http://fake.test/')) return fetch(u, init);
      const q = JSON.parse(init?.body ?? '{}').messages?.at(-1)?.content ?? '';
      asked.push(q);
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(q.startsWith('The player:') ? { worst: '', reason: '', stop: stops(q) } : minerva(q)) }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch });
  db = made.deps.db;
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Locktown', gmAccountId: ID.gm })).id;
  for (const [u, role] of [['jess', 'player'], ['kit', 'player'], ['visitor', 'guest']]) {
    const inv = await ok('POST', A('/invites'), T.gm, { role });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: u, password: `${u} pass 1234`, characterName: role === 'player' ? u[0].toUpperCase() + u.slice(1) : undefined });
    T[u] = j.token;
    ID[u] = j.account.id;
  }
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('Locks_PrivatePage: a shared page given to one player is read by them and the GM only, then by PIN from a guest account', async () => {
  const pg = await page('People/Brannock harp.md', SECRET, 'party', 'Brannock harp');
  await page('Places/Inn.md', 'They talk about [[Brannock harp]] here.', 'party');
  assert.ok((await reads(T.kit, pg.id, 'Halvar')).includes('ZQXSOUL'), 'shared to begin with');
  // A share of it, and a rule on its folder, made while it was open.
  await ok('PUT', A(`/locks/pages/${pg.id}/owner`), T.gm, { accountId: ID.jess });
  db.prepare("INSERT OR REPLACE INTO libshare_folders (world_id, source_id, path, mode, players, by_id, at) VALUES (?, '', 'People', 'party', '[]', ?, ?)").run(W, ID.gm, new Date().toISOString());
  deps.library.changed(W);

  assert.ok((await reads(T.jess, pg.id, 'Halvar')).includes('ZQXSOUL'), 'its owner reads it');
  assert.ok((await call('GET', A('/library/search?q=Halvar'), T.jess)).body.some((h: any) => h.id === pg.id), 'and finds it in search');
  for (const who of ['kit', 'visitor']) {
    const seen = await reads(T[who], pg.id, 'Halvar');
    assert.ok(!/ZQXSOUL|Halvar sleeps/.test(seen) && !/Brannock harp/i.test(seen), `${who} sees neither its text nor its title`);
    assert.equal((await call('GET', A(`/library/pages/${pg.id}`), T[who])).status, 404);
  }
  const inn = (await ok('GET', A('/library/pages'), T.kit)).find((p: any) => p.title === 'Inn');
  assert.ok(!/Brannock harp/i.test((await call('GET', A(`/library/pages/${inn.id}`), T.kit)).text), 'a link to it on another page is gone too');
  assert.ok(!fs.existsSync(path.join(tmp, 'data', 'worlds', 'locktown', 'party', 'People', 'Brannock harp.md')), 'the players\' folder on disk lost it');

  // And no assistant reads it to them: the tools of their own key.
  await ok('PATCH', A('/settings'), T.gm, { aiPlayers: true });
  const tools = async (who: string) => {
    const { key } = await ok('POST', '/api/keys', T[who], { scope: 'scribe', worldId: W, label: who, access: 'read' });
    const out: string[] = [];
    for (const [name, args] of [['search_library', { query: 'Halvar harp' }], ['read_page', { page: pg.id }]] as const) out.push((await call('POST', '/mcp', key, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { Accept: 'application/json, text/event-stream' })).text);
    return out.join('\n');
  };
  assert.ok((await tools('jess')).includes('ZQXSOUL'), 'the owner\'s assistant reads it');
  assert.ok(!/ZQXSOUL|Halvar sleeps/.test(await tools('kit')), 'another player\'s does not');

  // No PIN yet: no door.
  assert.deepEqual((await ok('GET', A('/locks'), T.visitor)).people, []);
  assert.equal((await call('PUT', A('/locks/pin'), T.jess, { pin: '12' })).status, 400);
  await ok('PUT', A('/locks/pin'), T.jess, { pin: '4417' });
  assert.equal((await ok('GET', A('/locks'), T.visitor)).people[0].name, 'Jess');
  const open = (who: string, pin: string, h = {}) => call('POST', A(`/locks/people/${ID.jess}/open`), T[who], { pin }, h);
  assert.equal((await open('visitor', '4417', { 'x-alexandria-caller': 'model' })).status, 403, 'an assistant cannot enter it');
  const got = await open('visitor', ' 4417 ');
  assert.equal(got.status, 200);
  assert.ok(got.text.includes('ZQXSOUL'));
  assert.ok(!(await reads(T.visitor, pg.id, 'Halvar')).includes('ZQXSOUL'), 'nothing stays on the guest account');
  assert.ok((await ok('GET', A('/locks'), T.jess)).pin.usedAt, 'the owner sees that it was used');
  assert.ok(!JSON.stringify(await ok('GET', A('/locks'), T.gm)).includes('scrypt'), 'nobody is sent the hash');
  for (let i = 0; i < 5; i++) assert.equal((await open('kit', `000${i}`)).status, 403);
  assert.equal((await open('kit', '4417')).status, 429, 'five wrong tries and even the right one waits');
  assert.equal((await open('visitor', '4417')).status, 200, 'that did not lock out the guest');
  await ok('DELETE', A(`/locks/pins/${ID.jess}`), T.gm);
  assert.equal((await open('visitor', '4417')).status, 404);

  // An edit that says "party" leaves it locked; taking it back restores what it was.
  await page('People/Brannock harp.md', `${SECRET} still`, 'party', 'Brannock harp');
  assert.ok(!(await reads(T.kit, pg.id, 'Halvar')).includes('ZQXSOUL'), 'an edit does not undo the lock');
  assert.equal((await call('PUT', A(`/library/pages/${pg.id}/level`), T.gm, { level: 'party' })).status, 409);
  // The owner may still show it to a friend, and that ends when the page moves on.
  await ok('POST', A(`/library/pages/${pg.id}/share`), T.jess, { to: [ID.kit] });
  assert.ok((await reads(T.kit, pg.id, 'Halvar')).includes('ZQXSOUL'));
  await ok('PUT', A(`/locks/pages/${pg.id}/owner`), T.gm, { accountId: ID.kit });
  assert.equal((await call('GET', A(`/library/pages/${pg.id}`), T.jess)).status, 404);
  await ok('PUT', A(`/locks/pages/${pg.id}/owner`), T.gm, { accountId: null });
  db.prepare('DELETE FROM libshare_folders').run();
  deps.library.changed(W);
  assert.ok((await reads(T.visitor, pg.id, 'Halvar')).includes('ZQXSOUL'), 'back to shared');
});

test('Locks_Door: players see the door, never the answer or the page, and the code word opens it for the party', async () => {
  const pg = await page('Vaults/Under the lighthouse.md', 'ZQXVAULT the drowned crown lies here', 'gm', 'Under the lighthouse');
  const made = await ok('POST', A('/locks/things'), T.gm, { kind: 'door', pageId: pg.id, label: 'A sealed letter', hint: 'Ask the lamplighter', puzzle: { type: 'word', question: 'What does the lamplighter fear?', answers: ['The Low Tide', 'ebb'] } });
  assert.equal((await call('POST', A('/locks/things'), T.gm, { kind: 'door', pageId: pg.id, puzzle: { type: 'word', answers: ['x'] } })).status, 409, 'one lock per page');
  const list = await call('GET', A('/locks'), T.kit);
  assert.equal(list.body.doors[0].label, 'A sealed letter');
  assert.ok(!/low tide|ebb|ZQXVAULT|Under the lighthouse/i.test(list.text + await reads(T.kit, pg.id, 'crown')));
  assert.equal((await call('POST', A(`/locks/things/${made.id}/answer`), T.kit, { answer: 'high tide' })).status, 403);
  // A guest with the word reads it, and the party still has to find it.
  const g = await call('POST', A(`/locks/things/${made.id}/answer`), T.visitor, { answer: 'EBB' });
  assert.ok(g.body.guest && g.text.includes('ZQXVAULT'));
  assert.equal((await call('GET', A(`/library/pages/${pg.id}`), T.kit)).status, 404);
  const r = await ok('POST', A(`/locks/things/${made.id}/answer`), T.kit, { answer: 'the low-tide!' });
  assert.equal(r.found.page.id, pg.id);
  for (const who of ['kit', 'jess']) assert.ok((await reads(T[who], pg.id, 'crown')).includes('ZQXVAULT'), `${who} reads it now`);
  assert.equal((await call('GET', A(`/library/pages/${pg.id}`), T.visitor)).status, 404, 'a guest still does not');
  await ok('POST', A(`/locks/things/${made.id}/reset`), T.gm);
  assert.equal((await call('GET', A(`/library/pages/${pg.id}`), T.kit)).status, 404, 'closed again');
  await ok('PATCH', A(`/locks/things/${made.id}`), T.gm, { opens: 'finder' });
  await ok('POST', A(`/locks/things/${made.id}/answer`), T.jess, { answer: 'ebb' });
  assert.equal((await call('GET', A(`/library/pages/${pg.id}`), T.kit)).status, 404, 'only who found it');
  assert.equal((await call('GET', A(`/library/pages/${pg.id}`), T.jess)).status, 200);
  await ok('DELETE', A(`/locks/things/${made.id}`), T.gm);
  assert.equal((await call('GET', A(`/library/pages/${pg.id}`), T.jess)).status, 404, 'the GM page is the GM\'s again');
  for (let i = 0; i < 3; i++) assert.ok((await call('POST', A('/locks/things'), T.kit, { kind: 'door' })).status === 403);
  const cl = await page('Vaults/Never.md', 'nobody', 'classified');
  assert.equal((await call('POST', A('/locks/things'), T.gm, { kind: 'door', pageId: cl.id, puzzle: { type: 'word', answers: ['x'] } })).status, 409);
});

test('Locks_Finds: marks show only where they are, pieces add up, the puzzle comes last and the reward is given once', async () => {
  const inn = await page('Places/Old mill.md', 'A mill.', 'party');
  const made = await ok('POST', A('/locks/things'), T.gm, { kind: 'mark', label: 'The torn map', spots: [`page:${inn.id}`, 'app:inventory'], puzzle: { type: 'runes', question: 'Sun, moon, star', order: [0, 1, 2] }, reward: { text: 'ZQXREWARD dig by the third stone', item: 'Brass key', cp: 250 } });
  const here = async (at: string, t = T.kit) => ok('GET', A(`/locks/here?at=${encodeURIComponent(at)}`), t);
  assert.deepEqual(await here('app:map'), []);
  assert.equal((await call('GET', A('/locks/here?at=app:inventory'), T.visitor)).status, 403);
  const [a] = await here(`page:${inn.id}`);
  assert.equal((await call('POST', A(`/locks/things/${made.id}/answer`), T.kit, { answer: [0, 1, 2] })).status, 404, 'not before it is found');
  const one = await ok('POST', A(`/locks/marks/${a.id}/touch`), T.kit);
  assert.deepEqual([one.solved, one.thing.pieces, one.thing.of, one.thing.puzzle], [false, 1, 2, null]);
  const [b] = await here('app:inventory', T.jess);
  const two = await ok('POST', A(`/locks/marks/${b.id}/touch`), T.jess);
  assert.deepEqual(two.thing.puzzle, { type: 'runes', question: 'Sun, moon, star', length: 3 }, 'the party finds the pieces together');
  assert.ok(!(await call('GET', A('/locks'), T.kit)).text.includes('ZQXREWARD'));
  const [x, y] = await Promise.all([call('POST', A(`/locks/things/${made.id}/answer`), T.kit, { answer: [0, 1, 2] }), call('POST', A(`/locks/things/${made.id}/answer`), T.jess, { answer: [0, 1, 2] })]);
  assert.ok(x.text.includes('ZQXREWARD') && y.text.includes('ZQXREWARD'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM items WHERE world_id = ? AND name = 'Brass key'").get(W).n, 1);
  assert.equal(db.prepare("SELECT SUM(amount_cp) AS n FROM ledger WHERE world_id = ? AND note LIKE 'Found:%'").get(W).n, 250);
  assert.equal((await ok('GET', A('/locks'), T.jess)).finds[0].label, 'The torn map');
});

test('Locks_Trinkets: objects are played on their page, pieces go into a satchel and a dial on another page, and nothing tells what is where', async () => {
  const pg = await page('Places/Guild.md', 'The guild of lamplighters.', 'party');
  const hidden = await page('Places/Cellar.md', 'ZQXCELLAR', 'gm');
  const make = (b: any) => ok('POST', A('/locks/things'), T.gm, { kind: 'mark', ...b });
  const bad = async (b: any) => assert.equal((await call('POST', A('/locks/things'), T.gm, { kind: 'mark', label: 'x', ...b })).status, 400, JSON.stringify(b));
  await bad({ spots: ['app:map'], puzzle: { type: 'dial', shapes: ['sun', 'sun'] } });
  await bad({ spots: ['app:map', 'app:people'], puzzle: { type: 'rings' } });
  await bad({ spots: ['app:map'], puzzle: { type: 'candles', order: [0, 1, 1] } });
  await bad({ spots: ['app:map'], reward: { piece: { of: 'nope', shape: 'sun' } } });
  assert.equal((await call('POST', A('/locks/things'), T.gm, { kind: 'door', pageId: hidden.id, puzzle: { type: 'rings' } })).status, 400);

  const dial = await make({ label: 'ZQXDIAL', spots: [{ at: 'app:people', top: true }], puzzle: { type: 'dial', shapes: ['sun', 'moon', 'flame'] }, reward: { text: 'ZQXDOOR', cp: 500 } });
  await bad({ spots: ['app:map'], reward: { piece: { of: dial.id, shape: 'leaf' } } });
  const owl = await make({ label: 'Owl', look: 'owl', spots: ['app:home'], reward: { text: 'ZQXLORE one lamp more' } });
  const candles = await make({ label: 'ZQXCANDLES', spots: [`page:${pg.id}`], puzzle: { type: 'candles', order: [2, 0, 1] }, reward: { piece: { of: dial.id, shape: 'flame' } } });
  const mouse = await make({ label: 'Mouse', spots: ['app:broker'], puzzle: { type: 'chase', times: 3 }, reward: { piece: { of: dial.id, shape: 'moon' } } });
  const box = await make({ label: 'Box', spots: ['app:messages'], puzzle: { type: 'rings' }, opens: 'finder', reward: { piece: { of: dial.id, shape: 'sun' } } });
  const far = await make({ label: 'Far', look: 'owl', spots: [`page:${hidden.id}`] });

  const here = (at: string, t = T.kit) => ok('GET', A(`/locks/here?at=${encodeURIComponent(at)}`), t);
  const bag = async (t: string) => (await ok('GET', A('/locks'), t)).satchel.map((x: any) => x.shape);
  const touch = (id: string, t = T.kit, h = {}) => call('POST', A(`/locks/marks/${id}/touch`), t, {}, h);
  const place = (piece: string, shape: string, t = T.kit, h = {}) => call('POST', A(`/locks/things/${dial.id}/place`), t, { piece, shape }, h);

  // Nothing found: no list, place or event says what there is, what it gives or what belongs together.
  const all = [(await call('GET', A('/locks'), T.kit)).text, ...await Promise.all(['app:people', 'app:home', `page:${pg.id}`, 'app:broker', 'app:messages'].map(async (at) => JSON.stringify(await here(at))))].join();
  assert.ok(!/ZQX(DIAL|DOOR|LORE|CANDLES)|order|times|reward|"piece":"/.test(all), all);
  assert.deepEqual(Object.keys((await here('app:broker'))[0]).sort(), ['id', 'look']);
  assert.deepEqual(await here(`page:${hidden.id}`), [], 'not on a page they cannot open');
  const farSpot = (await ok('GET', A('/locks'), T.gm)).things.find((t: any) => t.id === far.id).spots[0].id;
  assert.equal((await touch(farSpot)).status, 404);

  // The owl stays, and says it again.
  const o = (await here('app:home'))[0];
  assert.ok((await touch(o.id)).text.includes('ZQXLORE'));
  assert.equal((await here('app:home'))[0].done, true);
  assert.ok((await touch(o.id)).text.includes('ZQXLORE'));

  // Candles: wrong order, right order.
  const c = (await here(`page:${pg.id}`))[0];
  assert.equal(c.thing, candles.id);
  const light = (order: number[], h = {}) => call('POST', A(`/locks/things/${candles.id}/answer`), T.kit, { answer: order }, h);
  assert.equal((await light([2, 0, 1], { 'x-alexandria-caller': 'model' })).status, 403);
  assert.equal((await light([0, 1, 2])).status, 403);
  assert.equal((await light([2, 0, 1])).body.found.piece, 'flame');
  assert.deepEqual(await bag(T.jess), ['flame'], 'found for the party: everyone carries it');

  // The mouse is counted on the server; no answer skips it.
  const m = (await here('app:broker'))[0];
  assert.equal((await touch(m.id)).body.solved, false);
  assert.equal((await call('POST', A(`/locks/things/${mouse.id}/answer`), T.kit, { answer: 3 })).status, 403);
  assert.equal((await touch(m.id)).body.solved, false);
  assert.equal((await touch(m.id)).body.solved, true);
  assert.deepEqual(await here('app:broker'), [], 'caught');

  // The box is only for who opens it.
  const b = (await here('app:messages'))[0];
  const turned = (await touch(b.id)).body.thing.puzzle.turned;
  const open = (n: number[]) => call('POST', A(`/locks/things/${box.id}/answer`), T.kit, { answer: n });
  assert.equal((await open([0, 0, 0])).status, 403);
  assert.equal((await open(turned.map((n: number) => (4 - n) % 4))).status, 200);
  assert.deepEqual([(await bag(T.kit)).sort(), (await bag(T.jess)).sort()], [['flame', 'moon', 'sun'], ['flame', 'moon']]);

  // The dial: only pieces you carry, only where they fit, and it opens once.
  assert.equal((await place(box.id, 'sun', T.jess)).status, 404, 'not her piece');
  assert.equal((await place(owl.id, 'sun')).status, 404, 'not a piece');
  assert.equal((await place(mouse.id, 'sun')).status, 403);
  assert.equal((await place(mouse.id, 'moon', T.kit, { 'x-alexandria-caller': 'model' })).status, 403);
  assert.deepEqual((await place(mouse.id, 'moon', T.jess)).body.thing.placed, ['moon']);
  assert.ok(!(await bag(T.kit)).includes('moon'), 'in the dial: nobody carries it any more');
  assert.equal((await call('POST', A(`/locks/things/${dial.id}/answer`), T.kit, { answer: ['sun', 'moon', 'flame'] })).status, 403);
  await ok('POST', A(`/locks/things/${dial.id}/place`), T.kit, { piece: candles.id, shape: 'flame' });
  assert.ok(!(await call('GET', A('/locks'), T.kit)).text.includes('ZQXDOOR'));
  assert.ok((await place(box.id, 'sun')).text.includes('ZQXDOOR'));
  await place(box.id, 'sun');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE world_id = ? AND note = 'Found: ZQXDIAL'").get(W).n, 1);
  assert.deepEqual([await bag(T.kit), (await here('app:people'))[0].placed], [[], ['sun', 'moon', 'flame']]);

  // Closed again: the pieces are back in the satchel. Without the dial there is nothing to carry.
  await ok('POST', A(`/locks/things/${dial.id}/reset`), T.gm, {});
  assert.deepEqual((await bag(T.kit)).sort(), ['flame', 'moon', 'sun']);
  await ok('PATCH', A(`/locks/things/${owl.id}`), T.gm, { spots: [{ at: 'app:map', top: true }] });
  assert.equal((await here('app:map'))[0].top, true, 'moved');
  await ok('DELETE', A(`/locks/things/${dial.id}`), T.gm);
  assert.deepEqual(await bag(T.kit), []);
});

test('Locks_Puzzles: a player\'s browser never gets the answer', () => {
  const c = cleanPuzzle({ type: 'cipher', text: 'Meet at the old mill', shift: 5 });
  const p = publicPuzzle(c) as any;
  assert.ok(!JSON.stringify(p).includes('mill') && !('shift' in p));
  assert.equal(shiftText(p.text, -5), 'Meet at the old mill');
  assert.ok(check(c, 'meet at the old mill') && !check(c, p.text));
  const l = cleanPuzzle({ type: 'letters', word: 'Lantern' });
  const lp = publicPuzzle(l) as any;
  assert.ok(lp.letters.join('') !== 'lantern' && [...lp.letters].sort().join('') === [...'lantern'].sort().join(''));
  assert.ok(check(l, 'LANTERN') && !check(l, '') && !check({ type: 'runes', question: '', order: [1, 2, 3] }, '1,2,3'));
  assert.ok(check(cleanPuzzle({ type: 'word', answers: ['Café Noir'] }), 'cafe noir'));
  assert.throws(() => cleanPuzzle({ type: 'word', answers: ['!!!'] }));
});

test('Locks_Sync: a page from a source stays locked through a sync, a delete and a comeback, with what is inside it', async () => {
  const sid = 'src_lk';
  db.prepare("INSERT INTO sources (id, world_id, kind, name, config, default_visibility) VALUES (?, ?, 'legendkeeper', 'LK', '{}', 'party')").run(sid, W);
  const entry = (ext: string, title: string, text: string, parent: string | null = null) => ({ externalId: ext, parentExternalId: parent, folder: [], title, aliases: [], tags: [], type: 'page', properties: [], blocks: [], markdown: text, visibility: 'party' });
  const put = (...a: Parameters<typeof entry>) => { const o = deps.library.saveEntry(W, sid, 'LK', entry(...a) as any, null); deps.library.rebuildPlayerCopies(W); return o.id as string; };
  const top = put('a', 'Marlow', 'ZQXSPEAR one');
  const kid = put('a1', 'Marlow spear', 'ZQXSPEAR two', 'a');
  const sees = async (id: string, t = T.kit) => (await call('GET', A(`/library/pages/${id}`), t)).status;
  assert.equal(await sees(kid), 200);
  await ok('PUT', A(`/locks/pages/${top}/owner`), T.gm, { accountId: ID.jess, inside: true });
  put('a', 'Marlow', 'ZQXSPEAR one, changed');
  const late = put('a2', 'Marlow later', 'ZQXSPEAR three', 'a');
  for (const id of [top, kid, late]) { assert.equal(await sees(id), 404); assert.equal(await sees(id, T.jess), 200); }
  deps.library.applyAudience(W, sid);
  assert.equal(await sees(kid), 404, 'sharing the whole source does not open it');
  await ok('DELETE', A(`/library/pages/${kid}`), T.gm);
  const back = put('a1', 'Marlow spear', 'ZQXSPEAR two', 'a');
  assert.notEqual(back, kid);
  assert.equal(await sees(back), 404, 'locked again from its first save');
  assert.equal(await sees(back, T.jess), 200);
  assert.ok(!(await reads(T.kit, back, 'Marlow')).includes('ZQXSPEAR'));
  await ok('PUT', A(`/locks/pages/${top}/owner`), T.gm, { accountId: null });
  for (const id of [top, back, late]) assert.ok([200, 404].includes(await sees(id)));
  assert.equal(await sees(top), 200);
});

test('Locks_Parts: a hidden part of a shared page goes to one player, survives a sync, and is shown to everyone only when that player says so', async () => {
  db.prepare("INSERT OR IGNORE INTO sources (id, world_id, kind, name, config) VALUES ('src_parts', ?, 'legendkeeper', 'Parts', '{}')").run(W);
  assert.equal((lkBlocks([{ kind: 'secret', id: 'aa1', children: [{ kind: 'paragraph', content: [{ kind: 'text', text: 'x' }] }] }])[0] as any).id, 'aa1', 'LegendKeeper\'s own block id is kept');
  const P = (text: string) => ({ kind: 'paragraph', content: [{ text }] });
  const S = (id: string, text: string) => ({ kind: 'secret', id, children: [P(text)] });
  const put = (blocks: any[], properties: any[] = []) => { const r = deps.library.saveEntry(W, 'src_parts', '', { externalId: 'hero', title: 'Ilva', blocks, properties, visibility: 'party' }, null); deps.library.rebuildPlayerCopies(W); return r.id as string; };
  const facts = [{ title: 'Blood', gm: true, rows: [{ key: 'Father', value: [{ text: 'ZQXFACT the tide itself' }] }] }];
  const pid = put([P('A quiet sailor.'), S('aa1', 'GM note (moved off the public page): ZQXMINE you sank the ship'), S('bb2', 'ZQXGM she never learns this'), { kind: 'secret', level: 'classified', children: [P('ZQXCLASS')] }], facts);
  const list = await ok('GET', A(`/locks/parts/${pid}`), T.gm);
  assert.equal(list.parts.length, 3, 'two secrets and the hidden facts, never the classified one');
  assert.ok((await ok('GET', A('/locks/parts'), T.gm)).some((p: any) => p.id === pid && p.parts === 3));
  assert.equal((await call('GET', A(`/locks/parts/${pid}`), T.jess)).status, 403);
  const key = (id: string) => `b:${id}`;
  await ok('PUT', A(`/locks/parts/${pid}`), T.gm, { key: key('aa1'), players: [ID.jess] });
  assert.equal((await call('PUT', A(`/locks/parts/${pid}`), T.gm, { key: key('aa1'), players: [ID.visitor] })).status, 400, 'players only');
  const only = async (when: string) => {
    const j = await reads(T.jess, pid, 'ZQXMINE');
    assert.ok(j.includes('you sank the ship') && !j.includes('moved off'), `${when}: hers, without the GM's label`);
    assert.ok(!/ZQXGM|ZQXCLASS|ZQXFACT/.test(j), `${when}: nothing else hidden`);
    assert.ok((await call('GET', A('/library/search?q=sank ship'), T.jess)).body.some((h: any) => h.id === pid), `${when}: her search finds it`);
    for (const who of ['kit', 'visitor']) assert.ok(!/sank the ship|ZQXGM|ZQXFACT/.test(await reads(T[who], pid, 'ship')), `${when}: not ${who}`);
  };
  await only('given');
  put([S('bb2', 'ZQXGM she never learns this, longer'), P('A quiet sailor, older.'), S('aa1', 'ZQXMINE you sank the ship with all hands')], facts);
  await only('after a sync that moved and changed it');
  await ok('PUT', A('/locks/pin'), T.jess, { pin: 'harbour' });
  const pin = await call('POST', A(`/locks/people/${ID.jess}/open`), T.visitor, { pin: 'harbour' });
  assert.ok(pin.text.includes('sank the ship') && !/quiet sailor|ZQXGM/.test(pin.text), 'her PIN shows just her part');

  // Her choice, nobody else's, and never an assistant's.
  const part = (await ok('GET', A('/locks'), T.jess)).parts[0];
  assert.equal((await call('POST', A('/locks/reveal'), T.kit, { partId: part.id, on: true })).status, 404);
  assert.equal((await call('POST', A('/locks/reveal'), T.jess, { partId: part.id, on: true }, { 'x-alexandria-caller': 'model' })).status, 403);
  await ok('POST', A('/locks/reveal'), T.jess, { partId: part.id, on: true });
  for (const who of ['kit', 'visitor', 'jess']) { const t = (await call('GET', A(`/library/pages/${pid}`), T[who])).text; assert.ok(t.includes('sank the ship') && !t.includes('ZQXGM'), `${who} sees it now`); }
  put([P('A quiet sailor.'), S('aa1', 'ZQXMINE you sank the ship'), S('bb2', 'ZQXGM')], facts);
  assert.ok((await reads(T.kit, pid, 'ship')).includes('sank the ship'), 'a sync keeps it shown');
  await ok('POST', A('/locks/reveal'), T.jess, { partId: part.id, on: false });
  await only('hidden again');

  // The part is gone at its source, and another one is there: nobody gets the wrong one.
  put([P('A quiet sailor.'), S('cc3', 'ZQXGM another secret')], facts);
  assert.ok(!/ZQXGM/.test(await reads(T.jess, pid, 'secret')));
  assert.ok((await ok('GET', A('/locks'), T.gm)).given[0].lost, 'the GM is told');
});

test('Locks_Reveal: a player shows their own page to everyone and hides it again, through edits; a page written here keeps its given part by heading', async () => {
  const pg = await page('People/Her dream.md', 'ZQXDREAM the lighthouse', 'gm', 'Her dream');
  await ok('PUT', A(`/locks/pages/${pg.id}/owner`), T.gm, { accountId: ID.jess });
  assert.equal((await call('POST', A('/locks/reveal'), T.kit, { pageId: pg.id, on: true })).status, 404);
  await ok('POST', A('/locks/reveal'), T.jess, { pageId: pg.id, on: true });
  assert.ok((await reads(T.visitor, pg.id, 'lighthouse')).includes('ZQXDREAM'));
  await page('People/Her dream.md', 'ZQXDREAM the lighthouse, and a bell', 'gm', 'Her dream');
  assert.ok((await reads(T.kit, pg.id, 'bell')).includes('ZQXDREAM'), 'an edit keeps it shown');
  await ok('POST', A('/locks/reveal'), T.jess, { pageId: pg.id, on: false });
  assert.ok(!(await reads(T.kit, pg.id, 'bell')).includes('ZQXDREAM'));
  await ok('POST', A('/locks/reveal'), T.jess, { pageId: pg.id, on: true });
  await ok('PUT', A(`/locks/pages/${pg.id}/owner`), T.gm, { accountId: ID.kit });
  assert.ok(!(await reads(T.visitor, pg.id, 'bell')).includes('ZQXDREAM'), 'a new owner starts hidden');

  const md = (t: string) => `Everyone reads this.\n\n> [!secret] The bargain\n> ${t}\n\n> [!secret]\n> ZQXGM other`;
  const two = await page('People/Two.md', md('ZQXDEAL one year'), 'party', 'Two');
  const p = (await ok('GET', A(`/locks/parts/${two.id}`), T.gm)).parts.find((x: any) => x.label === 'The bargain');
  await ok('PUT', A(`/locks/parts/${two.id}`), T.gm, { key: p.key, players: [ID.kit] });
  await page('People/Two.md', md('ZQXDEAL seven years'), 'party', 'Two');
  const k = await reads(T.kit, two.id, 'bargain');
  assert.ok(k.includes('seven years') && !k.includes('ZQXGM'));
  assert.ok(!(await reads(T.jess, two.id, 'bargain')).includes('ZQXDEAL'));
});

test('Locks_Suggest: Minerva suggests what one player could read; only the GM sees it, and nothing is shared until approved', async () => {
  const diary = await page('Notes/Jess diary.md', 'ZQXDIARY Jess burned the mill.\n\n> [!secret]\n> ZQXDEEPER the mill was a trap', 'gm', 'Jess diary');
  const plan = await page('Notes/Kit plan.md', 'ZQXPLAN Kit dies in act three.', 'gm', 'Kit plan');
  const broker = await page('Notes/Jess price.md', 'ZQXBROKER Jess is worth a crown', 'broker', 'Jess price');
  const open = await page('People/Mill.md', 'A burned mill.\n\n> [!secret]\n> ZQXPART Kit still has the key', 'party', 'Mill');
  await page('Notes/Tides.md', 'ZQXTIDES nobody in particular', 'gm', 'Tides');
  // Answers by title, so the order does not matter. It also names a player who is not there.
  minerva = (q) => ({ items: [...q.matchAll(/Item (\d+): .*?"(.*?)"/g)].map((m) => ({ n: Number(m[1]), share: m[2] === 'Jess diary' || m[2] === 'Mill', players: m[2] === 'Mill' ? [pOf(q, 'Kit'), 'P9'] : [pOf(q, 'Jess')], why: 'ZQXWHY they did it' })) });
  const pOf = (q: string, name: string) => new RegExp(`(P\\d+): ${name}`).exec(q)![1];
  const settle = async () => { for (let i = 0; i < 100; i++) { const s = await ok('GET', A('/locks/suggest'), T.gm); if (!s.busy) return s; await new Promise((r) => setTimeout(r, 20)); } throw new Error('still busy'); };
  const look = async () => { const a = await ok('POST', A('/locks/suggest/look'), T.gm); return { ...a, ...(await settle()) }; };
  for (const who of ['jess', 'kit', 'visitor']) for (const [m, u] of [['GET', '/locks/suggest'], ['GET', '/locks/suggest/candidates'], ['POST', '/locks/suggest/look']]) assert.equal((await call(m, A(u), T[who], m === 'POST' ? {} : undefined)).status, 403, `${who} ${u}`);

  const events: any[] = [];
  const stop = deps.hub.tap((_w: string, type: string, _data: unknown, aud: any) => events.push({ type, toPlayer: aud?.({ role: 'player', accountId: ID.jess }) }));
  let s = await look();
  stop();
  assert.ok(events.some((e) => e.type === 'locks') && events.every((e) => !e.toPlayer), 'players do not even hear that something was suggested');
  const all = asked.join('\n');
  assert.ok(/ZQXDIARY/.test(all) && /ZQXPLAN/.test(all) && /ZQXPART/.test(all));
  assert.ok(!/ZQXDEEPER|ZQXBROKER|ZQXTIDES/.test(all), 'never what is hidden deeper, a broker page, or what names nobody');
  const of = (title: string) => s.cards.find((c: any) => c.title === title);
  assert.deepEqual([of('Jess diary').players, of('Jess diary').part, of('Mill').players, of('Mill').part], [[ID.jess], false, [ID.kit], true]);
  assert.equal(of('Kit plan'), undefined, 'what she says no to is no card');
  assert.ok(!/ZQXDEEPER/.test(JSON.stringify(s)), 'the GM reads the same words the player would');
  for (const who of ['jess', 'kit', 'visitor']) for (const pg of [diary, plan, open, broker]) assert.ok(!/ZQX(DIARY|PLAN|PART|WHY|BROKER)/.test(await reads(T[who], pg.id, 'mill')), `${who} sees nothing of it`);

  const n = asked.length;
  assert.equal((await look()).reading, 0);
  assert.equal(asked.length, n, 'nothing is read twice');
  const yes = (c: any, players: string[], token = T.gm, h = {}) => call('POST', A(`/locks/suggest/${c.id}/approve`), token, { players }, h);
  assert.equal((await yes(of('Jess diary'), [ID.jess], T.jess)).status, 403, 'a player cannot approve');
  assert.equal((await yes(of('Jess diary'), [ID.jess], T.gm, { 'x-alexandria-caller': 'model' })).status, 403, 'nor can an assistant');
  assert.equal((await yes(of('Jess diary'), [])).status, 400);
  assert.equal((await yes(of('Jess diary'), [ID.visitor])).status, 400);

  // The text changes after she read it: approving shares nothing.
  const card = of('Jess diary');
  await page('Notes/Jess diary.md', 'ZQXDIARY Jess burned the mill. ZQXNEW and Kit never knew.', 'gm', 'Jess diary');
  assert.ok([404, 409].includes((await yes(card, [ID.jess])).status));
  assert.ok(!/ZQX(DIARY|NEW)/.test(await reads(T.jess, diary.id, 'mill')));
  s = await look();
  assert.equal((await yes(of('Jess diary'), [ID.jess])).status, 200);
  assert.ok(/ZQXDIARY/.test(await reads(T.jess, diary.id, 'mill')));
  assert.ok(!/ZQX(DIARY|NEW)/.test(await reads(T.kit, diary.id, 'mill')));

  // Denied: not suggested again, to her own tool either, until it changes.
  await ok('POST', A(`/locks/suggest/${of('Mill').id}/deny`), T.gm);
  s = await look();
  assert.equal(of('Mill'), undefined);
  assert.ok(!/ZQXPART/.test((await call('GET', A('/locks/suggest/candidates'), T.gm)).text));
  await page('People/Mill.md', 'A burned mill.\n\n> [!secret]\n> ZQXPART Kit still has the iron key', 'party', 'Mill');
  s = await look();
  assert.equal((await yes(of('Mill'), [ID.kit])).status, 200);
  assert.ok(/ZQXPART/.test(await reads(T.kit, open.id, 'key')));
  assert.ok(!/ZQXPART/.test(await reads(T.jess, open.id, 'key')));
  assert.deepEqual((await settle()).cards, []);

  // An answer that makes no sense makes no card, and the GM hears that.
  await page('Notes/Jess dream.md', 'ZQXDREAM Jess dreams of salt', 'gm', 'Jess dream');
  minerva = () => 'no';
  s = await look();
  assert.deepEqual(s.cards, []);
  assert.match(s.problem, /could not be read/);
});

test('Locks_SuggestStrict: old copies, GM notes, other characters and what a character does not know are never suggested', async () => {
  const P = (text: string) => ({ kind: 'paragraph', content: [{ text }] });
  const H = (text: string) => ({ kind: 'heading', level: 3, content: [{ text }] });
  const S = (id: string, ...children: any[]) => ({ kind: 'secret', id, children });
  const source = (id: string, audience = 'auto') => db.prepare("INSERT INTO sources (id, world_id, kind, name, config, audience) VALUES (?, ?, 'legendkeeper', ?, '{}', ?)").run(id, W, id, audience);
  const put = (sid: string, ext: string, title: string, blocks: any[], visibility = 'gm') => { const x = deps.library.saveEntry(W, sid, sid, { externalId: ext, title, blocks, properties: [], visibility } as any, null); return x.id as string; };
  // A copy whose source was removed, a source closed to everyone, and a page that is only listed.
  for (const [sid, aud] of [['src_gone', 'auto'], ['src_shut', 'gm'], ['src_live', 'auto']]) source(sid, aud);
  put('src_gone', 'g1', 'Jess letters', [P('ZQXGONE Jess wrote to her brother every winter')]);
  put('src_gone', 'g2', 'Jess', [P('A sailor.'), S('g2s', P('ZQXGONE Jess kept the ring of her mother'))], 'party');
  db.prepare("DELETE FROM sources WHERE id = 'src_gone'").run();
  put('src_shut', 's1', 'Jess songs', [P('ZQXSHUT Jess sings the tide songs at night')]);
  const listed = put('src_live', 'l1', 'Jess papers', [P('ZQXLISTED a line that came with the list of pages')]);
  db.prepare("UPDATE pages SET depth = 'index' WHERE id = ?").run(listed);
  put('src_live', 'l2', 'Jess empty', [P('Jess')]);
  // Her own page: one good part, and every way a part says that it is not hers.
  put('src_live', 'j1', 'Jess', [P('A sailor.'),
    S('ok1', P('ZQXGOOD Jess stole the silver compass and still carries it')),
    S('no1', H('DM — The compass'), P('ZQXNOTE Jess took it from the wrong house')),
    S('no2', H('DM ONLY — Her line'), P('ZQXNOTE Jess is the last of them, and was told so')),
    S('no3', P('GM note (moved off the public page): ZQXNOTE Jess is watched by the harbour')),
    S('no4', P('ZQXNOTE Jess likes the sea.'), H('GM notes'), P('The compass points at the wreck.')),
    S('no5', P("ZQXNOTE Jess has the compass. She doesn't fully understand what it points at.")),
    S('no6', P('ZQXNOTE The compass calls Jess. What it wants is TBD.'))], 'party');
  // A box of hidden facts: the one that leads to a hidden page is left out, in the suggestion and in what the player gets.
  put('src_live', 'f0', 'The Salt Throne', [P('ZQXTHRONE')]);
  const to = (ref: string, name: string) => ({ mention: { ref, name } });
  const box = deps.library.saveEntry(W, 'src_live', 'src_live', { externalId: 'f1', title: 'Jess family', blocks: [P('A family.'), S('hint', { kind: 'paragraph', content: [{ text: 'ZQXHINT Jess was born to ' }, to('f0', 'The Salt Throne')] })], properties: [{ title: 'Blood', gm: true, rows: [
    { key: 'Home', value: [{ text: 'ZQXHOME a house by the pier' }] }, { key: 'Lineage', value: [to('f0', 'The Salt Throne')] }, { key: 'Allies', value: [{ text: 'her aunt, ' }, to('f0', 'The Salt Throne')] }] }], visibility: 'party' } as any, null).id as string;
  // Another character, who has no account: Kit's page speaks of them and theirs names Kit.
  await page('Characters/Kit.md', 'Kit sails with Nils and keeps the [[Brass lamp]].', 'party', 'Kit');
  await page('Characters/Nils.md', 'ZQXNILS Nils owes Kit a life and hides it', 'gm', 'Nils');
  await page('Notes/Nils at sea.md', 'ZQXSEEN Nils once saw Kit and Jess at the pier', 'gm', 'Nils at sea');
  await page('Things/Brass lamp.md', 'ZQXLAMP Kit found the lamp and lights it each night', 'gm', 'Brass lamp');
  await page('Notes/Kit and the well.md', 'ZQXWELL Kit fell into the well as a child', 'gm', 'Kit and the well');
  await page('Notes/Kit and the crown.md', 'ZQXCROWN Kit sold the crown to a stranger', 'gm', 'Kit and the crown');
  deps.library.rebuildPlayerCopies(W);

  asked.length = 0;
  const pOf = (q: string, name: string) => new RegExp(`(P\\d+): ${name}`).exec(q)![1];
  const items = (q: string) => [...q.matchAll(/Item (\d+): .*?"(.*?)".*\n"""\n([\s\S]*?)\n"""/g)].map(([, n, title, text]) => ({ n: Number(n), title, text }));
  // She says yes to everything, gives the well to the wrong player, and only the second reading stops the crown.
  minerva = (q) => ({ items: items(q).map((x) => ({ n: x.n, problem: '', share: true, players: [pOf(q, /GOOD|WELL|HOME/.test(x.text) ? 'Jess' : 'Kit')], why: 'theirs' })) });
  stops = (note) => /ZQXCROWN/.test(note);
  const settle = async () => { for (let i = 0; i < 200; i++) { const s = await ok('GET', A('/locks/suggest'), T.gm); if (!s.busy) return s; await new Promise((r) => setTimeout(r, 20)); } throw new Error('still busy'); };
  const look = async () => { const a = await ok('POST', A('/locks/suggest/look'), T.gm); return { ...a, ...(await settle()) }; };
  let s = await look();
  const read = asked.join('\n');
  assert.ok(/ZQXGOOD/.test(read) && /ZQXLAMP/.test(read) && /ZQXWELL/.test(read) && /ZQXCROWN/.test(read));
  for (const no of ['GONE', 'SHUT', 'LISTED', 'NOTE', 'NILS', 'SEEN']) assert.ok(!read.includes(`ZQX${no}`), `${no} is never even read`);
  assert.ok(s.kept >= 6, 'the GM hears how many were left alone');
  const who = (w: string) => s.cards.find((c: any) => c.text.includes(w))?.players;
  assert.deepEqual([who('ZQXGOOD'), who('ZQXLAMP'), who('ZQXWELL'), who('ZQXCROWN')], [[ID.jess], [ID.kit], undefined, undefined]);
  assert.ok(!/ZQXHINT|\(hidden\)|Lineage|Allies|Salt Throne/.test(read), 'a link to a hidden page is not even hinted at');
  const facts = s.cards.find((c: any) => c.text.includes('ZQXHOME'));
  assert.deepEqual([facts.players, facts.text], [[ID.jess], 'Home: ZQXHOME a house by the pier']);
  await ok('POST', A(`/locks/suggest/${facts.id}/approve`), T.gm, { players: [ID.jess] });
  const hers = (await call('GET', A(`/library/pages/${box}`), T.jess)).text;
  assert.ok(hers.includes('ZQXHOME') && !/Lineage|Allies|Salt Throne|\(hidden\)/.test(hers), 'nor in what she reads once it is hers');
  const chat = await call('GET', A('/locks/suggest/candidates'), T.gm);
  assert.ok(chat.text.includes('ZQXGOOD') && !/ZQX(CROWN|WELL|NOTE|GONE|SHUT|NILS)/.test(chat.text), 'her chat gets only what passed');

  // Closing the source afterwards takes its cards away at once.
  db.prepare("UPDATE sources SET audience = 'gm' WHERE id = 'src_live'").run();
  const card = s.cards.find((c: any) => c.text.includes('ZQXGOOD'));
  s = await settle();
  assert.equal(who('ZQXGOOD'), undefined);
  assert.equal((await call('POST', A(`/locks/suggest/${card.id}/approve`), T.gm, { players: [ID.jess] })).status, 409);

  // What was suggested under older, looser rules is no card until it is read again; what was denied stays denied.
  db.prepare('UPDATE locks_suggest SET rules = 1').run();
  assert.deepEqual((await settle()).cards, []);
  s = await look();
  assert.deepEqual(who('ZQXLAMP'), [ID.kit]);
  await ok('POST', A(`/locks/suggest/${s.cards.find((c: any) => c.text.includes('ZQXLAMP')).id}/deny`), T.gm);
  db.prepare('UPDATE locks_suggest SET rules = 1').run();
  s = await look();
  assert.equal(who('ZQXLAMP'), undefined);

  // The notes call Jess something else.
  await page('Notes/The Heron.md', 'ZQXHERON the Heron burned her own ship and told nobody', 'gm', 'The Heron');
  assert.equal((await look()).reading, 0);
  assert.equal((await call('PUT', A(`/locks/suggest/names/${ID.jess}`), T.jess, { names: ['Heron'] })).status, 403);
  assert.equal((await call('PUT', A(`/locks/suggest/names/${ID.visitor}`), T.gm, { names: ['Heron'] })).status, 404);
  assert.deepEqual((await ok('PUT', A(`/locks/suggest/names/${ID.jess}`), T.gm, { names: ['Heron', ' heron ', 'x'] })).names, ['Heron']);
  minerva = (q) => ({ items: items(q).map((x) => ({ n: x.n, problem: '', share: /HERON/.test(x.text), players: [pOf(q, 'Jess \\(also called Heron\\)')], why: 'hers' })) });
  s = await look();
  assert.deepEqual(who('ZQXHERON'), [ID.jess]);
  assert.deepEqual(s.people.find((p: any) => p.id === ID.jess).also, ['Heron']);
  for (const t of ['jess', 'kit', 'visitor']) assert.ok(!/heron/i.test(await reads(T[t], listed, 'ship')), 'and no player hears of it');
});
