// Tavern games against a REAL model (OpenRouter), over the API, no browser. The GM's assistant (Hy4 Flash) starts a
// game with start_tavern_game through an approval card and reads it back with tavern_status; then a table of four
// gamblers plays Dragon's Hoard to the end with Hy4 Flash choosing their moves (the audit job), every answer checked
// against the legal moves. Skipped unless TAVERN_REAL=1 (it spends a few cents). Run from web/:
//   NODE_USE_ENV_PROXY=1 TAVERN_REAL=1 node e2e/tavern-real.mjs
import path from 'node:path';
import { root, startScript, tmpDir } from './lib.mjs';

if (process.env.TAVERN_REAL !== '1') { console.log('tavern-real: skipped (set TAVERN_REAL=1; it calls a paid model)'); process.exit(0); }
const OR = 'https://openrouter.ai/api/v1';
const KEY = process.env.TAVERN_KEY || 'sk-or-proxy';
const CHAT = process.env.TAVERN_CHAT || 'tencent/hy4-flash';
const usage = async () => { try { return (await (await fetch(`${OR}/key`, { headers: { Authorization: `Bearer ${KEY}` } })).json())?.data?.usage ?? null; } catch { return null; } };
const spend0 = await usage();
const PORT = Number(process.env.TAVERN_REAL_PORT || 8232);
const base = `http://127.0.0.1:${PORT}`;
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('tavern-real'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); console.log(`  ${ok ? 'ok ' : 'BAD'} ${msg}`); };
const j = async (m, p, tok, b) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, x: await r.json().catch(() => null) }; };
try {
  const admin = (await j('POST', '/api/admin-auth/login', null, { username: 'admin', password: 'library admin 123' })).x.token;
  const prov = (await j('POST', '/api/admin/models/providers', admin, { name: 'OpenRouter', kind: 'openai-compatible', baseUrl: OR, apiKey: KEY, location: 'cloud' })).x;
  const pid = prov.provider?.id ?? prov.id;
  // Only chat and audit: no rerank model, so the gamblers go straight to the model, then the rules.
  await j('PUT', '/api/admin/models', admin, { jobs: {
    chat: { providerId: pid, model: CHAT, enabled: true, options: { reasoning: 'off', maxConcurrent: 2 } },
    audit: { providerId: pid, model: CHAT, enabled: true, options: { reasoning: 'off' } },
    rerank: { enabled: false }, helper: { enabled: false }, player: { enabled: false },
  } });
  const gm = (await j('POST', '/api/auth/login', null, { username: 'gm', password: 'game master 123' })).x.token;
  const WID = (await j('GET', '/api/worlds', gm)).x[0].id;
  const P = `/api/worlds/${WID}`;

  // ---- the GM's assistant ----
  const chat = (await j('POST', `${P}/agent/chats`, gm, {})).x;
  const ask = async (text) => {
    await j('POST', `${P}/agent/chats/${chat.id}/messages`, gm, { text });
    let c;
    for (let i = 0; i < 800; i++) { c = (await j('GET', `${P}/agent/chats/${chat.id}`, gm)).x; if (!c.busy) break; await new Promise((r) => setTimeout(r, 150)); }
    return c;
  };
  const before = (await j('GET', `${P}/tavern/tables?all=1`, gm)).x.tables.length;
  let c = await ask('Start a game of King\'s Gambit at the Rusty Tankard with Jessamine and three gamblers.');
  const tools = [];
  for (const a of (c.actions ?? []).filter((x) => x.status === 'pending')) { tools.push(a.tool); await j('POST', `${P}/agent/actions/${a.id}`, gm, { decision: 'approve' }); }
  const after = (await j('GET', `${P}/tavern/tables?all=1`, gm)).x.tables;
  const made = after.find((t) => /rusty tankard/i.test(t.name)) ?? (after.length > before ? after[0] : null);
  check(tools.includes('start_tavern_game') && !!made && made.game.id === 'kings-gambit' && made.seats.some((s) => s.name === 'Jessamine'), `GM: start King's Gambit -> ${tools.join(', ') || 'no card'}${made ? ` · ${made.name}: ${made.seats.map((s) => s.name).join(', ')}` : ''}`);
  c = await ask('Who is winning at the tavern right now?');
  const said = c.messages?.at(-1)?.text ?? '';
  check(/Rusty Tankard|King's Gambit|pot/i.test(said), `GM: who is winning -> ${said.slice(0, 160)}`);

  // ---- tables of gamblers playing with the model: dice, real cards (hit, stand, double down) and the wheel ----
  for (const [game, changes] of [['dragons-hoard', { rounds: 3, buyInCp: 100 }], ['giants-twenty-one', { rounds: 2 }], ['wyrms-wheel', { rounds: 2 }]]) {
    const t0 = (await j('POST', `${P}/tavern/tables?wait=1`, gm, { game, name: `Model table ${game}`, fill: 4, start: true, pace: 0, useModels: true, changes })).x;
    let t = t0;
    for (let i = 0; i < 60 && t.status !== 'done'; i++) { await new Promise((r) => setTimeout(r, 1000)); t = (await j('GET', `${P}/tavern/tables/${t0.id}?wait=1`, gm)).x; }
    check(t.status === 'done' && !!t.result, `${game}: the model table finished: ${t.result?.text ?? t.status}`);
    const all = (await j('GET', `${P}/tavern/tables/${t0.id}`, gm)).x.log;
    const byModel = all.filter((l) => / chose ".*" \(the small model\)/.test(l.text)).length;
    const byRules = all.filter((l) => / chose ".*" \(the rule\)/.test(l.text)).length;
    const rejected = all.filter((l) => /not a legal move/.test(l.text)).length;
    check(byModel > 0, `${game}: moves chosen by the model: ${byModel}, by the rules: ${byRules}, answers rejected: ${rejected}`);
    console.log(`  ${game}:`, all.filter((l) => l.gm && / chose /.test(l.text)).slice(0, 4).map((l) => l.text).join(' | '));
  }
} catch (e) {
  problems.push(`crashed: ${e.stack ?? e}`);
} finally {
  srv.kill();
}
const spend1 = await usage();
if (spend0 !== null && spend1 !== null) console.log(`  spent about $${(spend1 - spend0).toFixed(4)}`);
if (problems.length) { console.log('PROBLEMS:\n' + problems.map((p) => ' - ' + p).join('\n')); process.exit(1); }
console.log('tavern-real: ok');
