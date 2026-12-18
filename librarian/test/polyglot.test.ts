// Polyglot (features/polyglot + mods/polyglot): a chat message marked [Language] reads garbled to players who do not
// speak it, partly to those who speak it a little, and as written to speakers, the author and the GM.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { garble, garbleWord, languageOf } from '../src/features/polyglot/index.ts';

let base = '';
let server: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';

async function ok(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-polyglot-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Babelmoor', gmAccountId: ID.gm })).id;
  for (const name of ['tom', 'jess', 'ana', 'bo']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name[0].toUpperCase() + name.slice(1) });
    T[name] = j.token;
    ID[name] = j.account.id;
  }
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestPolyglot_GarblesWordsTheSameWayKeepingShape', () => {
  assert.deepEqual(languageOf('[Elvish] Meet us'), { language: 'Elvish', rest: 'Meet us', mark: '[Elvish] ' });
  assert.equal(languageOf('no mark here'), null);
  const g = garbleWord('Meet', 'Elvish');
  assert.equal(g.length, 4);
  assert.match(g[0], /[A-Z]/);
  assert.notEqual(g, 'Meet');
  assert.equal(garbleWord('meet', 'Elvish'), g.toLowerCase(), 'the same word garbles the same way');
  assert.notEqual(garbleWord('meet', 'Dwarvish'), garbleWord('meet', 'Elvish'), 'each language its own way');
  assert.equal(garble('Hi @Jess, see [[page:p1|Map]].', 'Elvish', 'none').includes('@Jess,'), true, 'names and links stay');
  const some = garble('the old oak by the river at dusk tonight', 'Elvish', 'a little', 50).split(' ');
  const words = 'the old oak by the river at dusk tonight'.split(' ');
  const kept = some.filter((w, i) => w === words[i]).length;
  assert.ok(kept > 0 && kept < words.length, `a little catches some words (${kept})`);
});

test('TestPolyglot_EachReaderSeesTheirOwnView', async () => {
  const M = `/api/worlds/${W}/mods`;
  const CH = `/api/worlds/${W}/sessionchat`;
  await ok('PUT', `${M}/polyglot/enabled`, T.gm, { on: true });
  await ok('POST', `${M}/polyglot/records/learn`, T.jess, { values: { name: 'Elvish', level: 'fluent' } });
  await ok('POST', `${M}/polyglot/records/learn`, T.gm, { player: ID.bo, values: { name: 'elvish', level: 'a little' } });
  await ok('POST', `${CH}/sessions/start`, T.gm, { title: 'Babel night' });
  const said = '[Elvish] Meet us at the old oak when the moon is high';
  await ok('POST', `${CH}/chat/table`, T.tom, { body: said });
  await ok('POST', `${CH}/chat/table`, T.tom, { body: '[Common] Hello all' });
  const last = async (who: string, n = 2) => (await ok('GET', `${CH}/chat/table`, T[who])).messages.at(-n).body as string;
  assert.equal(await last('tom'), said, 'the author reads it');
  assert.equal(await last('gm'), said, 'the GM reads it');
  assert.equal(await last('jess'), said, 'a speaker reads it');
  const ana = await last('ana');
  assert.ok(ana.startsWith('[Elvish] ') && ana !== said && ana.length === said.length, `garbled: ${ana}`);
  const bo = await last('bo');
  assert.ok(bo !== said && bo !== ana, `a little: ${bo}`);
  assert.equal(await last('ana', 1), '[Common] Hello all', 'everyone speaks Common');
  await ok('PUT', `${M}/polyglot/enabled`, T.gm, { on: false });
  assert.equal(await last('ana'), said, 'off: everyone reads it');
});
