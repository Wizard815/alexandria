// The session cache with a REAL model on OpenRouter (Hy4 Flash by default): Minerva and a player's Squire chat each
// answer a question that needs a deep read, the read is kept in their session cache, and a follow-up in a NEW chat is
// answered from the cache (fewer rounds). Then the GM's Review runs and the Squire prep is written. Prints rounds,
// times, tools and spend (per-response usage.cost).
// Run from web/: NODE_USE_ENV_PROXY=1 CACHE_REAL=1 node e2e/cache-real.mjs   (CACHE_MODEL to change the model)
import fs from 'node:fs';
import path from 'node:path';
import { root, startScript, tmpDir } from './lib.mjs';

if (!process.env.CACHE_REAL) { console.log('cache-real: set CACHE_REAL=1 to run against a real model'); process.exit(0); }
const PORT = Number(process.env.CACHE_REAL_PORT || 8234);
const base = `http://127.0.0.1:${PORT}`;
for (const job of ['GM', 'PLAYER', 'CHAT']) {
  process.env[`ALX_MODEL_${job}_URL`] = 'https://openrouter.ai/api/v1';
  process.env[`ALX_MODEL_${job}_MODEL`] = process.env.CACHE_MODEL || 'tencent/hy4-flash';
  process.env[`ALX_MODEL_${job}_KEY`] = process.env.OPENROUTER_API_KEY || 'sk-or-v1-proxy';
  process.env[`ALX_MODEL_${job}_OPTIONS`] = process.env.CACHE_OPTIONS || '{"provider":{"sort":"throughput"}}';
}
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('cache-real'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
let spent = 0;
const problems = [];
try {
  const gm = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const jess = (await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' })).token;
  const worlds = await api('GET', '/api/worlds', gm);
  const W = (Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id;
  await api('PATCH', `/api/worlds/${W}/settings`, gm, { sheetDdbImport: true });
  await api('POST', `/api/worlds/${W}/sheet/me/import/ddb`, jess, { json: JSON.parse(fs.readFileSync(path.join(root, 'web/e2e/fixtures/ddb-character.json'), 'utf8')) });
  const A = `/api/worlds/${W}`;
  const ask = async (token, mode, q) => {
    const chat = await api('POST', `${A}/agent/chats`, token, mode ? { mode } : {});
    await api('POST', `${A}/agent/chats/${chat.id}/messages`, token, { text: q });
    const t0 = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, 300));
      const c = await api('GET', `${A}/agent/chats/${chat.id}`, token);
      const m = (c.messages ?? []).filter((x) => x.role === 'assistant').pop();
      if (m && m.status !== 'working' && m.timings) {
        const T = m.timings;
        const cost = (T.steps ?? []).reduce((a, s) => a + (s.cost ?? 0), 0);
        spent += cost;
        console.log(`\n=== ${mode || 'gm'}: ${q}\n  ${(T.totalMs / 1000).toFixed(1)} s, ${T.rounds} rounds, tools: ${(T.steps ?? []).map((s) => (s.tools ?? []).join('+') || '-').join(' | ')}, $${cost.toFixed(4)}\n  ${(m.text || '').replace(/\n+/g, ' | ').slice(0, 360)}`);
        return T;
      }
      if (Date.now() - t0 > 180000) throw new Error(`no answer to "${q}"`);
    }
  };
  const shelf = async (token) => (await api('GET', `${A}/cache`, token)).notes;

  // Minerva: a question that needs a page read, then the same subject in a new chat.
  const first = await ask(gm, '', 'Read the Saltmarsh page and tell me who really runs the town and what they hide.');
  console.log(`  GM cache now: ${(await shelf(gm)).map((n) => `${n.title} (${n.by})`).join(', ') || 'empty'}`);
  const again = await ask(gm, '', 'Remind me: who runs Saltmarsh, and what is their secret?');
  if (!(await shelf(gm)).length) problems.push('Minerva kept nothing in her session cache');
  if (again.rounds > first.rounds) problems.push(`Minerva's follow-up took more rounds (${again.rounds}) than the first (${first.rounds})`);

  // The Squire chat: the same for a player (only what the player may see).
  const p1 = await ask(jess, 'helper', 'Look up the Saltmarsh page for me: who runs the town?');
  const jshelf = await shelf(jess);
  console.log(`  Jess's cache now: ${jshelf.map((n) => `${n.title} (${n.by})`).join(', ') || 'empty'}`);
  if (jshelf.some((n) => /vault|treasury|smuggler queen/i.test(n.text))) problems.push("GM-only text reached the player's cache");
  const p2 = await ask(jess, 'helper', 'Who runs Saltmarsh again?');
  if (p2.rounds > p1.rounds) problems.push(`the Squire's follow-up took more rounds (${p2.rounds}) than the first (${p1.rounds})`);

  // Before the next session: the GM's Review (and each player's Squire prep).
  const r = await api('POST', `${A}/cache/review`, gm);
  console.log(`\n=== Review: ${JSON.stringify(r)}`);
  if (!r.prepped) problems.push('no Squire prep was written');
  console.log(`\nspent $${spent.toFixed(4)}`);
  console.log(problems.length ? `\nPROBLEMS:\n- ${problems.join('\n- ')}` : '\nall checks passed');
} finally {
  srv.kill();
}
process.exit(problems.length ? 1 : 0);
