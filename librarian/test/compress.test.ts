// Compressed replies (core/compress.ts) and the client's shared GETs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createApp } from '../src/app.ts';
import { compressReplies } from '../src/core/compress.ts';
import { AlexandriaClient } from '../../packages/client/src/AlexandriaClient.ts';

interface Raw { status: number; headers: http.IncomingHttpHeaders; body: Buffer }
/** A request whose reply is left as it came (fetch would unpack it). */
const raw = (url: string, headers: Record<string, string> = {}, method = 'GET') => new Promise<Raw>((ok, no) => {
  http.request(url, { method, headers }, (r) => { const b: Buffer[] = []; r.on('data', (c) => b.push(c)); r.on('end', () => ok({ status: r.statusCode!, headers: r.headers, body: Buffer.concat(b) })); }).on('error', no).end();
});
const listen = async (app: any) => { const s = app.listen(0); await new Promise((r) => s.once('listening', r)); return { s, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` }; };

test('TestCompress_Replies', async () => {
  const app = express();
  app.use(compressReplies());
  const big = { rows: Array.from({ length: 3000 }, (_, i) => ({ i, name: `row ${i}` })) };
  const mid = { text: 'seven harbours '.repeat(200) };
  app.get('/big', (_q, r) => { r.json(big); });
  app.get('/mid', (_q, r) => { r.json(mid); });
  app.get('/small', (_q, r) => { r.json({ ok: true }); });
  app.get('/sound', (_q, r) => { r.type('audio/mpeg').send(Buffer.alloc(9000, 1)); });
  app.get('/events', (_q, r) => { r.setHeader('Content-Type', 'text/event-stream'); r.write(`data: ${'x'.repeat(3000)}\n\n`); r.end(); });
  const { s, base } = await listen(app);
  const gz = { 'Accept-Encoding': 'gzip, br' };
  try {
    for (const [p, want] of [['/big', big], ['/mid', mid]] as const) {
      const a = await raw(base + p, gz);
      assert.equal(a.headers['content-encoding'], 'gzip', p);
      assert.equal(Number(a.headers['content-length']), a.body.length);
      assert.match(String(a.headers.vary), /Accept-Encoding/);
      assert.deepEqual(JSON.parse(zlib.gunzipSync(a.body).toString()), want);
      assert.equal((await raw(base + p, { ...gz, 'If-None-Match': a.headers.etag! })).status, 304, 'an unchanged reply is a 304');
      const b = await raw(base + p);
      assert.equal(b.headers['content-encoding'], undefined, 'not for a browser that does not ask');
      assert.deepEqual(JSON.parse(b.body.toString()), want);
      assert.equal((await raw(base + p, { 'Accept-Encoding': 'gzip;q=0' })).headers['content-encoding'], undefined);
    }
    for (const p of ['/small', '/sound', '/events']) assert.equal((await raw(base + p, gz)).headers['content-encoding'], undefined, p);
    assert.equal((await raw(base + '/big', gz, 'HEAD')).body.length, 0);
    process.env.ALX_COMPRESS = 'off';
    assert.equal((await raw(base + '/big', gz)).headers['content-encoding'], undefined);
  } finally { delete process.env.ALX_COMPRESS; s.close(); }
});

test('TestCompress_WebFilesAndCaching', async () => {
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-web-'));
  const js = 'export const harbour = "salt";\n'.repeat(400);
  fs.mkdirSync(path.join(web, 'assets')); fs.mkdirSync(path.join(web, 'share'));
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><div id="root"></div>');
  fs.writeFileSync(path.join(web, 'assets/main-abc.js'), js);
  fs.writeFileSync(path.join(web, 'share/ui.js'), js);
  fs.writeFileSync(path.join(web, 'sw.js'), js);
  fs.writeFileSync(path.join(path.dirname(web), 'alx-outside.js'), js);
  const { app } = createApp({ env: {}, noScheduler: true, webDir: web });
  const { s, base } = await listen(app);
  try {
    const a = await raw(base + '/assets/main-abc.js', { 'Accept-Encoding': 'gzip, br' });
    assert.equal(a.headers['content-encoding'], 'br');
    assert.equal(zlib.brotliDecompressSync(a.body).toString(), js);
    assert.match(String(a.headers['content-type']), /javascript/);
    assert.match(String(a.headers['cache-control']), /immutable/);
    assert.equal(a.headers['x-content-type-options'], 'nosniff');
    assert.equal((await raw(base + '/assets/main-abc.js', { 'Accept-Encoding': 'br', 'If-None-Match': a.headers.etag! })).status, 304);
    const part = await raw(base + '/assets/main-abc.js', { 'Accept-Encoding': 'br', Range: 'bytes=0-9' });
    assert.equal(part.status, 206); assert.equal(part.body.toString(), js.slice(0, 10));
    const plain = await raw(base + '/assets/main-abc.js');
    assert.equal(plain.body.toString(), js); assert.match(String(plain.headers['cache-control']), /immutable/);
    // What keeps its name between builds is checked again: an app update must show.
    assert.equal((await raw(base + '/share/ui.js', { 'Accept-Encoding': 'br' })).headers['cache-control'], 'no-cache');
    assert.doesNotMatch(String((await raw(base + '/sw.js', { 'Accept-Encoding': 'br' })).headers['cache-control']), /immutable/);
    assert.equal((await raw(base + '/w/any')).headers['cache-control'], 'no-cache');
    for (const p of ['/..%2falx-outside.js', '/%2e%2e/alx-outside.js', '/assets/..%2f..%2falx-outside.js']) assert.notEqual(String((await raw(base + p, { 'Accept-Encoding': 'br' })).headers['content-encoding']), 'br', p);
    // Nothing is fetched from outside: no font or style host in the page's policy.
    assert.doesNotMatch(String((await raw(base + '/')).headers['content-security-policy']), /googleapis|gstatic/);
  } finally { s.close(); fs.rmSync(web, { recursive: true, force: true }); fs.rmSync(path.join(path.dirname(web), 'alx-outside.js'), { force: true }); }
});

test('TestClient_SharesAGetOnItsWay', async () => {
  let n = 0;
  const slow = (async (_u: string, o: any) => { const at = ++n; await new Promise((r) => setTimeout(r, 20)); return new Response(JSON.stringify({ at, method: o.method }), { status: 200 }); }) as unknown as typeof fetch;
  const c = new AlexandriaClient({ baseUrl: 'http://x', fetch: slow });
  const [a, b] = await Promise.all([c.request('GET', '/api/me'), c.request('GET', '/api/me')]);
  assert.equal(n, 1); assert.deepEqual(a, b); assert.notEqual(a, b, 'each gets its own copy');
  assert.equal((await c.request('GET', '/api/me')).at, 2, 'a finished one is not kept');
  // A write or a live event in between: the next ask reads the new state.
  const old = c.request('GET', '/api/me'); const write = c.request('POST', '/api/x', {}); const fresh = c.request('GET', '/api/me');
  assert.notEqual((await old).at, (await fresh).at); await write;
  const before = c.request('GET', '/api/me'); c.changed(); const after = c.request('GET', '/api/me');
  assert.notEqual((await before).at, (await after).at);
  const one = c.request('GET', '/api/me'); c.token = 'someone else'; const two = c.request('GET', '/api/me');
  assert.notEqual((await one).at, (await two).at, 'never across accounts');
});
