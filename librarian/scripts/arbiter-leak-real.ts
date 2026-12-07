// Real-model check of the recap leak judge with Arbiter (a rerank server).
//   ALX_MODEL_RERANK_URL=http://localhost:8091/v1 node --experimental-strip-types scripts/arbiter-leak-real.ts cases.json
// cases.json: { gm: [secret, ...], leak: [line, ...], hint: [...], clean: [...] }. Each secret becomes a GM page;
// the recap is every line. Prints which lines Arbiter flagged, with scores, and how long it took.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { arbiterAudit, fullLeakCheck, modelAudit } from '../src/features/sessionlog/leak.ts';

const cases = JSON.parse(fs.readFileSync(process.argv[2]!, 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-arbreal-'));
const { app, deps } = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ...process.env, ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_LEAK_JUDGE: 'arbiter' } as any });
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const ok = async (m: string, u: string, t?: string, b?: unknown) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b === undefined ? undefined : JSON.stringify(b) }); const j: any = await r.json(); if (r.status >= 300) throw new Error(JSON.stringify(j)); return j; };
const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
const gm = await ok('POST', '/api/admin/accounts', admin, { username: 'gamemaster', password: 'gm password 123' });
const tok = (await ok('POST', '/api/auth/login', undefined, { username: 'gamemaster', password: 'gm password 123' })).token;
const W = (await ok('POST', '/api/admin/worlds', admin, { name: 'Real', gmAccountId: gm.account.id })).id;
const filler = 'The weather in the region is mild in spring. Traders pass through on the north road twice a month.';
for (const [i, s] of (cases.gm as string[]).entries()) await ok('PUT', `/api/worlds/${W}/library/pages`, tok, { path: `gm/Secret ${i + 1}`, visibility: 'gm', markdown: `# Secret ${i + 1}\n\n${filler} ${s}\n` });
// What the players already know: the clean lines, so names and places are theirs, as in a real world.
await ok('PUT', `/api/worlds/${W}/library/pages`, tok, { path: 'Known so far', visibility: 'party', markdown: `# Known so far\n\n${(cases.clean ?? []).join(' ')}\n` });
const lines: [string, string][] = [];
for (const kind of ['leak', 'hint', 'clean']) for (const l of cases[kind] ?? []) lines.push([kind, l]);
const t0 = performance.now();
const r = await fullLeakCheck(deps, W, lines.map((x) => x[1]).join('\n'));
const ms = Math.round(performance.now() - t0);
// Arbiter on its own too: in the full check a line the word checks already flagged is shown once.
const t1 = performance.now();
const alone = await arbiterAudit(deps, W, lines.map((x) => x[1]).join('\n'));
const aloneMs = Math.round(performance.now() - t1);
// And the audit model on its own, when one is set (ALX_MODEL_AUDIT_URL), to compare.
let auditMs = 0;
let audit: Map<string, string> | null = null;
if (process.env.ALX_MODEL_AUDIT_URL) {
  const t2 = performance.now();
  const m = await modelAudit(deps, W, lines.map((x) => x[1]).join('\n'));
  auditMs = Math.round(performance.now() - t2);
  audit = new Map(m.overlaps.map((o) => [o.text.slice(0, 40), o.why ?? '']));
}
const flagged = new Map(alone.overlaps.map((o) => [o.text, o.score]));
const other = new Set(r.overlaps.filter((o) => o.kind !== 'arbiter').map((o) => o.text.slice(0, 40)));
const tally: Record<string, [number, number]> = {};
for (const [kind, l] of lines) {
  const s = flagged.get(l);
  const t = (tally[kind] ??= [0, 0]); t[1]++; if (s !== undefined) t[0]++;
  console.log(kind.padEnd(5), s !== undefined ? `ARBITER ${s.toFixed(3)}` : '-            ', other.has(l.slice(0, 40)) ? 'words' : '     ', audit ? (audit.has(l.slice(0, 40)) ? 'AUDIT' : '     ') : '', l.slice(0, 80));
  if (audit?.has(l.slice(0, 40))) (tally[`audit ${kind}`] ??= [0, 0])[0]++;
}
console.log('judges', r.judges.join(','), '| full check ms', ms, '| Arbiter alone ms', aloneMs, ...(audit ? ['| audit model alone ms', auditMs] : []), '| flagged by Arbiter', Object.entries(tally).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(', '));
server.close(); server.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true });
