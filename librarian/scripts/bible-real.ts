// Real story bible timing: a copy of a synced world (the librarian.db that scripts/embed-real.ts leaves behind) read
// into the story bible by a REAL chat model on OpenRouter, the way the bulk build does it (Admin "Read all now").
// Measures wall time, chat calls, tokens, spend, facts, and how many page copies needed no model call.
//
// Skipped unless BIBLE_REAL=1 (it calls a paid model). From librarian/:
//   BIBLE_REAL=1 NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/bible-real.ts --db <dir>/data/librarian.db
// Flags: --model tencent/hy4-flash  --cap 0.05 (stop when the reported spend passes this many dollars)
//        --every 6 (keep one page in this many, 0 = the whole world)  --parallel 8  --out dir
//        --embed baai/bge-base-en-v1.5 (the facts' embeddings model, '' for none)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

if (process.env.BIBLE_REAL !== '1') { console.log('bible-real: skipped (set BIBLE_REAL=1; it calls a paid model)'); process.exit(0); }
const arg = (k: string, d = '') => { const i = process.argv.indexOf(`--${k}`); return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : d; };
const SRC = arg('db');
if (!SRC) { console.error('--db <librarian.db> is required'); process.exit(2); }
const OUT = arg('out') || fs.mkdtempSync(path.join(os.tmpdir(), 'bible-real-'));
const OR = 'https://openrouter.ai/api/v1';
const MODEL = arg('model', 'tencent/hy4-flash');
const EMBED = arg('embed', 'baai/bge-base-en-v1.5');
const CAP = Number(arg('cap', '0.05'));
const EVERY = Number(arg('every', '6'));
const PARALLEL = arg('parallel', '8');

// ---- a copy of the world, cut to one page in EVERY ------------------------------------------------------------------
const dataDir = path.join(OUT, 'data');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const dbFile = path.join(dataDir, 'librarian.db');
{
  const src = new DatabaseSync(SRC);
  src.exec(`VACUUM INTO '${dbFile.replace(/'/g, "''")}'`);
  src.close();
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA foreign_keys = OFF');
  if (EVERY > 1) {
    const ids = (db.prepare('SELECT id FROM pages ORDER BY id').all() as any[]).map((r) => String(r.id));
    const drop = ids.filter((_, i) => i % EVERY !== 0);
    for (let i = 0; i < drop.length; i += 400) {
      const part = drop.slice(i, i + 400);
      db.prepare(`DELETE FROM pages WHERE id IN (${part.map(() => '?').join(',')})`).run(...part);
    }
  }
  db.exec('DELETE FROM bible_facts; DELETE FROM bible_state');
  db.close();
}

// ---- spend and request log ------------------------------------------------------------------------------------------
const spend = { chat: 0, embed: 0, promptTokens: 0, completionTokens: 0, reasoningTokens: 0, cost: 0, maxInFlight: 0, failed: 0 };
const lat: number[] = [];
const inChars: number[] = [];
let inFlight = 0;
const pendingUsage: Promise<void>[] = [];
const realFetch = globalThis.fetch;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
function noteUsage(u: any) {
  if (!u) return;
  spend.promptTokens += Number(u.prompt_tokens ?? 0);
  spend.completionTokens += Number(u.completion_tokens ?? 0);
  spend.reasoningTokens += Number(u.completion_tokens_details?.reasoning_tokens ?? 0);
  spend.cost += Number(u.cost ?? 0);
}
const fetchFn = (async (u: any, init?: any) => {
  const url = String(u);
  if (!url.startsWith(OR)) return realFetch(u, init);
  if (spend.cost > CAP) return json({ error: { message: `test cap of $${CAP} reached` } }, 402);
  const chat = url.includes('/chat/completions');
  let body: any = {};
  try { body = JSON.parse(init?.body ?? '{}'); } catch { /* not JSON */ }
  if (chat) inChars.push((body.messages ?? []).reduce((n: number, m: any) => n + String(m.content ?? '').length, 0));
  inFlight++; spend.maxInFlight = Math.max(spend.maxInFlight, inFlight);
  const t0 = Date.now();
  try {
    const r = await realFetch(u, init);
    if (chat) spend.chat++; else spend.embed++;
    if (!r.ok) spend.failed++;
    const c = r.clone();
    pendingUsage.push(c.text().then((t) => {
      if (chat) lat.push(Date.now() - t0);
      try { noteUsage(JSON.parse(t).usage); return; } catch { /* a stream */ }
      for (const line of t.split('\n')) {
        if (!line.startsWith('data:') || !line.includes('"usage"')) continue;
        try { const j = JSON.parse(line.slice(5)); if (j.usage) noteUsage(j.usage); } catch { /* partial */ }
      }
    }).catch(() => {}));
    return r;
  } finally { inFlight--; }
}) as typeof fetch;

// ---- the app on the copy ------------------------------------------------------------------------------------------
const { createApp } = await import('../src/app.ts');
const { syncBible } = await import('../src/features/bible/extract.ts');
const { bibleCoverage } = await import('../src/features/bible/assemble.ts');
const env: Record<string, string> = { ALX_RATE_LIMIT: '0', ALX_BIBLE: 'off', ALX_SEARCH: 'off', ALX_BIBLE_PARALLEL: PARALLEL };
const made = createApp({ dbFile, dataDir, fetch: fetchFn, env });
const deps: any = made.deps;
const server = made.app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const call = async (method: string, p: string, token: string | null, body?: unknown) => {
  const r = await realFetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let j: any = t; try { j = JSON.parse(t); } catch { /* text */ }
  if (r.status >= 300) throw new Error(`${method} ${p} -> ${r.status} ${t.slice(0, 300)}`);
  return j;
};
const T = (await call('POST', '/api/auth/login', null, { username: 'wizard', password: 'correct horse battery' })).token as string;
const jobs: any = { bible: { baseUrl: OR, apiKey: 'sk-or-v1-proxy', model: MODEL, enabled: true } };
jobs.extra = EMBED ? { baseUrl: OR, apiKey: 'sk-or-v1-proxy', model: EMBED, enabled: true } : { enabled: false };
await call('PUT', '/api/admin/models', T, { jobs });

const worldId = String((deps.db.prepare('SELECT world_id FROM pages GROUP BY world_id ORDER BY count(*) DESC LIMIT 1').get() as any).world_id);
const pages = Number((deps.db.prepare('SELECT count(*) AS n FROM pages WHERE world_id = ?').get(worldId) as any).n);
const chars = Number((deps.db.prepare("SELECT sum(length(ai_body)) AS n FROM pages WHERE world_id = ? AND visibility <> 'classified'").get(worldId) as any).n);
const before = bibleCoverage(deps, worldId);
const waiting = Object.values(before.scopes).reduce((n: number, s: any) => n + s.pending, 0);
console.log(JSON.stringify({ model: MODEL, pages, chars, waiting, parallel: PARALLEL }));

const t0 = Date.now();
let last = 0;
const r = await syncBible(deps, { worldId, maxPages: 1_000_000, onPage: (x) => { if (Date.now() - last > 15_000) { last = Date.now(); console.log(JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), ...x, chat: spend.chat, cost: +spend.cost.toFixed(4) })); } } });
const ms = Date.now() - t0;
await Promise.all(pendingUsage);
lat.sort((a, b) => a - b);
const q = (p: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))];
const facts = Number((deps.db.prepare('SELECT count(*) AS n FROM bible_facts WHERE world_id = ?').get(worldId) as any).n);
const bySc = deps.db.prepare('SELECT scope, count(*) AS n FROM bible_facts WHERE world_id = ? GROUP BY scope').all(worldId);
const out = {
  model: MODEL, pages, chars, waiting, seconds: +(ms / 1000).toFixed(1), result: r, facts, factsByScope: Object.fromEntries(bySc.map((x: any) => [x.scope, x.n])),
  chatCalls: spend.chat, embedCalls: spend.embed, failed: spend.failed, maxInFlight: spend.maxInFlight,
  promptTokens: spend.promptTokens, completionTokens: spend.completionTokens, reasoningTokens: spend.reasoningTokens, cost: +spend.cost.toFixed(5),
  latencyMs: { p50: q(0.5), p90: q(0.9), max: lat.at(-1) }, inputChars: { p50: inChars.sort((a, b) => a - b)[Math.floor(inChars.length / 2)], total: inChars.reduce((a, b) => a + b, 0) },
  perWholeWorld: { factor: +(875 / pages).toFixed(2) },
};
console.log(JSON.stringify(out, null, 1));
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(out, null, 1));
// A sample of what the model wrote, for a look at quality.
const sample = deps.db.prepare("SELECT p.title, f.scope, f.subject, f.kind, f.fact FROM bible_facts f JOIN pages p ON p.id = f.page_id WHERE f.world_id = ? ORDER BY p.title, f.scope, f.idx").all(worldId);
fs.writeFileSync(path.join(OUT, 'facts.tsv'), sample.map((x: any) => [x.title, x.scope, x.subject, x.kind, x.fact].join('\t')).join('\n'));
server.close();
process.exit(0);
