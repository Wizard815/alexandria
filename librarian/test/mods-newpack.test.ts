// The mod pack from the 50-idea list: each rule turns on in a real world, every
// record action, counter action, prompt and clock timer runs without a server
// error, and turning it off again works. Catches rules that check but break in play.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { shippedMod } from '../src/features/mods/catalog.ts';

const PACK = ['initiative-pack', 'theatre-of-mind', 'tension-intrusions', 'recurring-villains', 'seventh-stat', 'kids-table', 'war-table',
  'monster-taming', 'heists-scores', 'vows-progress', 'strongholds', 'harvest-craft', 'expedition-kit', 'bonds-backstories', 'mystery-builder',
  'social-event', 'time-skip', 'loot-stash', 'npc-letters', 'progress-trophies', 'chronicle-deeds', 'recap-kit', 'pacing-coach', 'gm-screen',
  'dramatic-moments', 'solo-oracle', 'handout-shop', 'degrees-of-success', 'polyglot', 'encounter-dry-run'];

let server: any; let base = ''; let tmp = ''; let W = '';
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

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-mods-pack-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'gamemaster', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Packholm', gmAccountId: ID.gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' });
  T.jess = j.token; ID.jess = j.account.id;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function sample(f: any): unknown {
  if (f.default !== undefined && f.default !== null) return f.default;
  if (f.type === 'int') return typeof f.min === 'number' ? f.min : 1;
  if (f.type === 'bool') return false;
  if (f.type === 'enum') return f.values?.[0];
  if (f.type === 'ref') return undefined;
  return 'Test';
}

test('Mods: every rule of the new pack is shipped, turns on, runs its actions, prompts and timers, and turns off', async () => {
  const M = `/api/worlds/${W}/mods`;
  for (const id of PACK) {
    const s = shippedMod(id); assert.ok(s, `${id} is shipped`);
    const mod: any = s!.mod;
    const on = await call('PUT', `${M}/${id}/enabled`, T.gm, { on: true });
    assert.ok(on.status < 300, `${id} turns on: ${on.status} ${JSON.stringify(on.body)}`);
    const made: Record<string, string> = {};
    // Two passes, so a ref to a kind made later in the list has a record the second time.
    for (const a of [...(mod.system?.recordActions ?? []), ...(mod.system?.recordActions ?? [])]) {
      const kind = mod.system.records.find((k: any) => k.id === a.record);
      const values: Record<string, unknown> = {};
      for (const k of a.ask ?? []) {
        const f = kind.fields[k]; if (!f) continue;
        const v = f.type === 'ref' ? made[f.ref] : sample(f);
        if (v !== undefined) values[k] = v;
      }
      const body: any = { values, amount: 1, note: 'test' };
      if (a.do !== 'create') { const rid = made[a.record]; if (!rid) continue; body.recordId = rid; }
      if (kind.owned) body.player = ID.jess;
      const token = a.by === 'owner' && kind.owned ? T.jess : T.gm;
      const r = await call('POST', `${M}/${id}/records/${a.id}`, token, body);
      if (r.status >= 300 && process.env.PACK_DEBUG) console.log("4xx", id, a.id, r.status, JSON.stringify(r.body));
      assert.ok(r.status < 500, `${id} ${a.id} -> ${r.status} ${JSON.stringify(r.body)}`);
      if (r.status < 300 && a.do === 'create') {
        const list = await ok('GET', `${M}/${id}/records?kind=${a.record}`, T.gm);
        const recs = list.records?.[a.record] ?? [];
        if (Array.isArray(recs) && recs.length) made[a.record] = recs[recs.length - 1].id;
      }
    }
    for (const a of mod.actions ?? []) {
      const r = await call('POST', `${M}/${id}/act`, a.by === 'owner' || a.by === 'player' ? T.jess : T.gm, { action: a.id, player: ID.jess, resource: a.resource === '*' ? mod.resources[0]?.id : undefined, note: 'test' });
      if (r.status >= 300 && process.env.PACK_DEBUG) console.log("4xx", id, "act", a.id, r.status, JSON.stringify(r.body));
      assert.ok(r.status < 500, `${id} act ${a.id} -> ${r.status} ${JSON.stringify(r.body)}`);
    }
    for (const p of mod.system?.prompts ?? []) {
      const r = await call('POST', `${M}/${id}/prompts/${p.id}`, T.gm, {});
      assert.ok(r.status < 500, `${id} prompt ${p.id} -> ${r.status} ${JSON.stringify(r.body)}`);
    }
    const off = await call('PUT', `${M}/${id}/enabled`, T.gm, { on: false, cascade: true });
    assert.ok(off.status < 300, `${id} turns off: ${off.status} ${JSON.stringify(off.body)}`);
  }
  // Clock steps run every rule's rest and next-day timers with all of them on.
  for (const id of PACK) await call('PUT', `${M}/${id}/enabled`, T.gm, { on: true });
  for (const step of ['next-day', 'long-rest', 'short-rest']) {
    const r = await call('POST', `/api/worlds/${W}/clock/advance`, T.gm, { preset: step });
    assert.ok(r.status < 300, `clock ${step} -> ${r.status} ${JSON.stringify(r.body)}`);
    assert.ok(r.status < 500, `clock ${step} -> ${r.status} ${JSON.stringify(r.body)}`);
  }
});

test('Mods: a secret field stays with the GM (records, log, action replies) and a player view cannot show it', async () => {
  const M = `/api/worlds/${W}/mods`;
  await ok('PUT', `${M}/loot-stash/enabled`, T.gm, { on: true });
  const made = await ok('POST', `${M}/loot-stash/records/add-item`, T.gm, { values: { name: 'Dull ring', looks: 'A plain iron ring' } });
  const set = await ok('POST', `${M}/loot-stash/records/set-truth`, T.gm, { recordId: made.record.id, values: { truth: 'Ring of the Drowned King', days: 3 } });
  assert.equal(set.record.truth, 'Ring of the Drowned King');
  const moved = await ok('POST', `${M}/loot-stash/records/move-item`, T.jess, { recordId: made.record.id, values: { place: 'carried', holder: 'Jessamine' } });
  assert.ok(!JSON.stringify(moved).includes('Drowned King'), 'a player running an action gets the record back without it');
  const gm = await ok('GET', `${M}/loot-stash/records?kind=item`, T.gm);
  assert.ok(gm.records.item.some((r: any) => r.truth === 'Ring of the Drowned King'));
  const pl = await ok('GET', `${M}/loot-stash/records?kind=item`, T.jess);
  const ring = pl.records.item.find((r: any) => r.name === 'Dull ring');
  assert.ok(ring && !('truth' in ring), 'players never get the truth field');
  const log = await ok('GET', `${M}/loot-stash/records-log`, T.jess);
  assert.ok(!JSON.stringify(log).includes('Drowned King'));
  const { checkMod } = await import('../src/features/mods/format.ts');
  const bad = checkMod({ kit: 2, id: 'leaky', name: 'Leaky', records: { clue: { label: 'Clue', fields: { name: 'text', answer: { type: 'text', secret: true } } } },
    views: [{ id: 'p', title: 'Clues', record: 'clue', place: 'player', columns: ['name', 'answer'] }] });
  assert.ok(bad.errors.some((e) => /secret/.test(e)), bad.errors.join('; '));
});
