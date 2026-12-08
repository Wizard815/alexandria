// Real-model check of the recap leak judge with Arbiter (a rerank server).
//   ALX_MODEL_RERANK_URL=http://localhost:8091/v1 node --experimental-strip-types scripts/arbiter-leak-real.ts scripts/fixtures/arbiter-leak/*.json
// (llama-server -m bge-reranker-v2-m3-Q8_0.gguf --reranking --port 8091; set ALX_ARBITER_LEAK_MS=600000 on a CPU)
// world.json: { name, pages: [{ path, visibility, markdown }], recap: [[kind, line], ...] } where kind is
// leak or hint (must be flagged) or clean (must not be). The recap is the lines in order, one per line.
// Prints Arbiter's verdict per line, and the full check's (word checks + judge). Exit code 1 when any line is wrong.
// With ALX_MODEL_AUDIT_URL set the audit model is run on its own too, to compare.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { arbiterAudit, fullLeakCheck, modelAudit } from '../src/features/sessionlog/leak.ts';

let wrong = 0;
for (const file of process.argv.slice(2)) {
  const fx = JSON.parse(fs.readFileSync(file, 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-arbreal-'));
  const { app, deps } = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ...process.env, ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_LEAK_JUDGE: 'arbiter' } as any });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const ok = async (m: string, u: string, t?: string, b?: unknown) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b === undefined ? undefined : JSON.stringify(b) }); const j: any = await r.json(); if (r.status >= 300) throw new Error(JSON.stringify(j)); return j; };
  const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = await ok('POST', '/api/admin/accounts', admin, { username: 'gamemaster', password: 'gm password 123' });
  const tok = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
  const W = (await ok('POST', '/api/admin/worlds', admin, { name: fx.name ?? 'Real', gmAccountId: gm.account.id })).id;
  for (const p of fx.pages) await ok('PUT', `/api/worlds/${W}/library/pages`, tok, p);
  const lines: [string, string][] = fx.recap;
  const recap = lines.map((x) => x[1]).join('\n');
  const t1 = performance.now();
  const alone = await arbiterAudit(deps, W, recap);
  const aloneMs = Math.round(performance.now() - t1);
  const full = await fullLeakCheck(deps, W, recap);
  let audit: Set<string> | null = null;
  let auditMs = 0;
  if (process.env.ALX_MODEL_AUDIT_URL) {
    const t2 = performance.now();
    audit = new Set((await modelAudit(deps, W, recap)).overlaps.map((o) => o.text.slice(0, 40)));
    auditMs = Math.round(performance.now() - t2);
  }
  const byArbiter = new Map(alone.overlaps.map((o) => [o.text, o]));
  const byFull = new Set(full.overlaps.map((o) => o.text.slice(0, 40)));
  const tally: Record<string, [number, number]> = {};
  console.log(`\n== ${fx.name} (${file})`);
  for (const [kind, l] of lines) {
    const a = byArbiter.get(l);
    const want = kind !== 'clean';
    const good = !!a === want;
    if (!good) wrong++;
    const t = (tally[kind] ??= [0, 0]); t[1]++; if (a) t[0]++;
    console.log(good ? 'ok  ' : 'BAD ', kind.padEnd(5), a ? `ARBITER ${a.score!.toFixed(2)}` : '-           ', byFull.has(l.slice(0, 40)) ? 'full' : '    ', audit ? (audit.has(l.slice(0, 40)) ? 'AUDIT' : '     ') : '', l.slice(0, 78), a && process.env.ARB_WHY ? `\n        <- ${a.why}` : '');
  }
  console.log(`Arbiter flagged: ${Object.entries(tally).map(([k, [x, n]]) => `${k} ${x}/${n}`).join(', ')} | Arbiter ${aloneMs} ms${audit ? ` | audit model ${auditMs} ms` : ''} | complete ${alone.complete}`);
  server.close(); server.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(wrong ? `\n${wrong} line(s) wrong` : '\nall lines right');
process.exit(wrong ? 1 : 0);
