// How fast Minerva (the GM's assistant, GM_SPEED=1) or the player's table helper (the Squire's full chat) answers with a REAL model on OpenRouter (Hy4 Flash by
// default): each question is asked in a fresh helper chat and the reply's timings are printed round by round (model
// time, first byte, tokens in/out/thinking, which tools it called and how long they took), with the spend from each
// response's usage.cost.
// Run from web/: NODE_USE_ENV_PROXY=1 HELPER_SPEED=1 node e2e/helper-speed.mjs
//   HELPER_MODEL (default tencent/hy4-flash), HELPER_ONLY=<regex> to pick questions, HELPER_REPEAT=<n> runs each n times.
import fs from 'node:fs';
import path from 'node:path';
import { root, startScript, tmpDir } from './lib.mjs';

const AS_GM = !!process.env.GM_SPEED;
if (!process.env.HELPER_SPEED && !AS_GM) { console.log('helper-speed: set HELPER_SPEED=1 to run against a real model'); process.exit(0); }
const PORT = Number(process.env.HELPER_SPEED_PORT || 8233);
const base = `http://127.0.0.1:${PORT}`;
for (const job of ['PLAYER', 'HELPER', 'GM', 'CHAT']) {
  process.env[`ALX_MODEL_${job}_URL`] = 'https://openrouter.ai/api/v1';
  process.env[`ALX_MODEL_${job}_MODEL`] = job === 'HELPER' ? process.env.SQUIRE_MODEL || 'prism-ml/ternary-bonsai-2-9b' : process.env.HELPER_MODEL || 'tencent/hy4-flash';
  process.env[`ALX_MODEL_${job}_KEY`] = process.env.OPENROUTER_API_KEY || 'sk-or-v1-proxy';
  process.env[`ALX_MODEL_${job}_OPTIONS`] = process.env.HELPER_OPTIONS || (job === 'GM' ? '{"contextTokens":32768}' : '{"contextTokens":8192}');
}
if (process.env.EMBED_SPEED) {
  process.env.ALX_MODEL_EXTRA_URL = 'https://openrouter.ai/api/v1';
  process.env.ALX_MODEL_EXTRA_MODEL = process.env.EMBED_MODEL || 'baai/bge-base-en-v1.5';
  process.env.ALX_MODEL_EXTRA_KEY = process.env.OPENROUTER_API_KEY || 'sk-or-v1-proxy';
}
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('helper-speed'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
const GM_QUESTIONS = [
  'What do we know about the lighthouse keeper, and what is he hiding?',
  'Who runs Saltreach and what do they want from the party?',
  'What happened last session and what threads are still open?',
  'Give me a quick encounter idea at the docks tonight using people the party has met.',
  'How does grappling work, and can the rogue escape with Cunning Action?',
];
const QUESTIONS = AS_GM ? GM_QUESTIONS : [
  'How much HP do I have, and should I take a short rest before the next fight?',
  'What does the Grappled condition do?',
  'What do we know about the lighthouse keeper?',
  'What happened last session?',
  'What is in the party pouch and what could we buy with it?',
];
let spent = 0;
const rows = [];
try {
  const gm = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const jess = (await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' })).token;
  const worlds = await api('GET', '/api/worlds', jess);
  const W = (Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id;
  await api('PATCH', `/api/worlds/${W}/settings`, gm, { sheetDdbImport: true });
  await api('POST', `/api/worlds/${W}/sheet/me/import/ddb`, jess, { json: JSON.parse(fs.readFileSync(path.join(root, 'web/e2e/fixtures/ddb-character.json'), 'utf8')) });
  const only = process.env.HELPER_ONLY ? new RegExp(process.env.HELPER_ONLY, 'i') : null;
  const repeat = Number(process.env.HELPER_REPEAT || 1);
  for (const q of QUESTIONS.filter((x) => !only || only.test(x))) for (let k = 0; k < repeat; k++) {
    const who = AS_GM ? gm : jess;
    const chat = await api('POST', `/api/worlds/${W}/agent/chats`, who, AS_GM ? { title: 'speed' } : { mode: 'helper', title: 'speed' });
    const t0 = Date.now();
    await api('POST', `/api/worlds/${W}/agent/chats/${chat.id}/messages`, who, { text: q });
    let m;
    for (;;) {
      await new Promise((r) => setTimeout(r, 300));
      const c = await api('GET', `/api/worlds/${W}/agent/chats/${chat.id}`, who);
      m = (c.messages ?? []).filter((x) => x.role === 'assistant').pop();
      if (m && m.status !== 'pending' && m.status !== 'streaming' && m.timings) break;
      if (Date.now() - t0 > 300000) throw new Error(`no answer to "${q}" in 3 minutes`);
    }
    const T = m.timings;
    const cost = (T.steps ?? []).reduce((a, s) => a + (s.cost ?? 0), 0);
    spent += cost;
    rows.push({ q, total: T.totalMs, rounds: T.rounds, tools: T.toolCalls, cost });
    console.log(`\n=== ${q}\n  total ${(T.totalMs / 1000).toFixed(1)} s, first text ${T.firstTokenMs ? (T.firstTokenMs / 1000).toFixed(1) : '-'} s, prep ${T.prepMs} ms, model ${(T.modelMs / 1000).toFixed(1)} s, tools ${T.toolMs} ms (${T.toolCalls}), rounds ${T.rounds}, tools offered ${T.toolsOffered}, $${cost.toFixed(4)}`);
    for (const [i, s] of (T.steps ?? []).entries()) console.log(`  round ${i + 1}: ${(s.ms / 1000).toFixed(1)} s (first byte ${s.firstByteMs ?? '-'} ms, first text ${s.firstTextMs ?? '-'} ms), in ${s.inTok ?? '?'} tok, out ${s.outTok ?? '?'} (thinking ${s.thinkTok ?? '?'})${s.tools?.length ? `, tools ${s.tools.join(', ')} ${s.toolMs} ms, ${s.toolChars} chars back` : ''}`);
    console.log(`  answer: ${(m.content || m.text || '').replace(/\n+/g, ' | ').slice(0, Number(process.env.ANSWER_CHARS || 400))}`);
  }
  console.log(`\n=== summary\n${rows.map((r) => `  ${(r.total / 1000).toFixed(1).padStart(5)} s  ${r.rounds} rounds  ${r.tools} tools  $${r.cost.toFixed(4)}  ${r.q}`).join('\n')}\n  spent $${spent.toFixed(4)}`);
} finally {
  srv.kill();
}
