// Pictures in the assistant chats against real models on OpenRouter, under a spend cap.
//   PICTURES_REAL=1 NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/pictures-real.ts
// Three runs on the handwriting fixtures (test/fixtures/handwriting, truth.json holds what they say):
//   A. GM chat on a model that sees (Hy4 Flash): the picture goes to it.
//   B. GM chat on a text-only model (gpt-oss-20b): the Oracle (Hy4 Flash) describes it, the chat model answers.
//   C. A player's chat on the text-only model, Oracle as in B.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { forgetSight } from '../src/features/models/sight.ts';

if (process.env.PICTURES_REAL !== '1') { console.log('pictures-real: skipped (set PICTURES_REAL=1; it calls paid models)'); process.exit(0); }
const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '../test/fixtures/handwriting');
const OR = 'https://openrouter.ai/api/v1';
const KEY = process.env.OPENROUTER_KEY || 'sk-or-v1-proxy';
const SEES = process.env.PICTURES_SEES || 'tencent/hy4-flash';
const BLIND = process.env.PICTURES_BLIND || 'openai/gpt-oss-20b';
const CAP = Number(process.env.PICTURES_CAP || 0.3);

const spend = { calls: 0, cost: 0 };
const log: { model: string; images: number }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, init?: any) => {
  if (!String(u).startsWith(OR) || !String(u).includes('/chat/completions')) return realFetch(u, init);
  if (spend.cost >= CAP) throw new Error(`pictures-real: spend cap $${CAP} reached`);
  const b = JSON.parse(init?.body ?? '{}');
  b.usage = { include: true };
  if (b.stream) b.stream_options = { include_usage: true };
  log.push({ model: b.model, images: (b.messages ?? []).flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((p: any) => p?.type === 'image_url').length });
  const r = await realFetch(u, { ...init, body: JSON.stringify(b) });
  spend.calls++;
  r.clone().text().then((t) => {
    for (const m of t.matchAll(/"cost":\s*([0-9.eE-]+)/g)) spend.cost += Number(m[1]);
  }).catch(() => {});
  return r;
}) as typeof fetch;

type Run = { name: string; chat: string; oracle?: string; who: 'gm' | 'player'; pic: string; ask: string; expect: RegExp };
const ONLY = process.env.PICTURES_ONLY;
const ALL_RUNS: Run[] = [
  { name: 'A. GM, chat model sees', chat: SEES, who: 'gm', pic: 'notebook-2', ask: 'What loot did I write down here?', expect: /brass key/i },
  { name: 'B. GM, text-only chat model + Oracle', chat: BLIND, oracle: SEES, who: 'gm', pic: 'notebook-1', ask: 'Who did we meet at the quay?', expect: /Odo\s+Fennick/i },
  { name: 'C. Player, text-only chat model + Oracle', chat: BLIND, oracle: SEES, who: 'player', pic: 'diary', ask: 'What is the password in my diary?', expect: /salt\s+and\s+silver/i },
];

const results: { run: string; route: string; ok: boolean; ms: number; reply: string; calls: string }[] = [];
const RUNS = ALL_RUNS.filter((r) => !ONLY || r.name.startsWith(ONLY));
for (const run of RUNS) {
  forgetSight();
  log.length = 0;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-real-'));
  const env: Record<string, string> = { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', MODEL_BASE_URL: OR, MODEL_API_KEY: KEY, MODEL_NAME: run.chat, ...(run.oracle ? { ALX_MODEL_VISION_URL: OR, ALX_MODEL_VISION_KEY: KEY, ALX_MODEL_VISION_MODEL: run.oracle } : {}) };
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'v'), env });
  const server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ok = async (method: string, url: string, token?: string, body?: unknown, raw?: Buffer) => {
    const r = await realFetch(base + url, { method, headers: { 'Content-Type': raw ? 'image/jpeg' : 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(j)}`);
    return j;
  };
  try {
    const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
    const gmA = await ok('POST', '/api/admin/accounts', admin, { username: 'gm', password: 'gm password 123' });
    const gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gm', password: 'gm password 123' })).token;
    const W = (await ok('POST', '/api/admin/worlds', admin, { name: 'Harbour', gmAccountId: gmA.account.id })).id;
    let token = gm;
    if (run.who === 'player') {
      const inv = await ok('POST', `/api/worlds/${W}/invites`, gm, { role: 'player' });
      token = (await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jessamine' })).token;
    }
    const A = `/api/worlds/${W}/agent`;
    const info = await ok('GET', `${A}/pictures`, token);
    const c = await ok('POST', `${A}/chats`, token, {});
    const pic = await ok('POST', `${A}/chats/${c.id}/pictures`, token, undefined, fs.readFileSync(path.join(FIX, `${run.pic}.jpg`)));
    const t0 = Date.now();
    await ok('POST', `${A}/chats/${c.id}/messages`, token, { text: run.ask, pictures: [pic.id] });
    let done: any = null;
    for (let i = 0; i < 600 && !done; i++) { const s = await ok('GET', `${A}/chats/${c.id}`, token); if (!s.busy) done = s; else await new Promise((r) => setTimeout(r, 200)); }
    const reply = String(done?.messages?.at(-1)?.text ?? '(no reply)');
    results.push({ run: run.name, route: `${info.how} (${info.model})`, ok: run.expect.test(reply), ms: Date.now() - t0, reply: reply.replace(/\s+/g, ' ').slice(0, 300), calls: log.map((l) => `${l.model}${l.images ? ` +${l.images} pic` : ''}`).join(', ') });
  } catch (e: any) {
    results.push({ run: run.name, route: '-', ok: false, ms: 0, reply: `error: ${e.message}`, calls: log.map((l) => l.model).join(', ') });
  } finally { server.close(); server.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); }
}
await new Promise((r) => setTimeout(r, 1500));
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.run}\n  route: ${r.route}, ${(r.ms / 1000).toFixed(1)} s\n  calls: ${r.calls}\n  reply: ${r.reply}`);
console.log(`spend: ${spend.calls} calls, $${spend.cost.toFixed(4)}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
