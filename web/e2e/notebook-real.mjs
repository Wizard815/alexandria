// The Squire notebook with a REAL model (OpenRouter): Jess tells her Squire's full chat to remember a debt and a plan,
// the Squire saves them itself (squire_remember, no approval), then a NEW chat and the dock's quick answer both use them.
// Last, Minerva (the GM's chat) reads the players' notebooks with player_notebook (read only) to prep the GM.
// Run from web/ with NOTEBOOK_REAL=1 (NODE_USE_ENV_PROXY=1 behind a proxy). Models: PLAYER (full chat) tencent/hy4-flash,
// HELPER (quick answers) prism-ml/ternary-bonsai-2-9b. A few tenths of a cent a run.
import path from 'node:path';
import { root, startScript, tmpDir } from './lib.mjs';

if (!process.env.NOTEBOOK_REAL) { console.log('notebook-real: set NOTEBOOK_REAL=1 to run with real models'); process.exit(0); }
const PORT = Number(process.env.NOTEBOOK_REAL_PORT || 19857);
const base = `http://127.0.0.1:${PORT}`;
const KEY = process.env.OPENROUTER_API_KEY || 'sk-or-v1-proxy';
for (const [job, model] of [['HELPER', process.env.SQUIRE_MODEL || 'prism-ml/ternary-bonsai-2-9b'], ['PLAYER', process.env.CHAT_MODEL || 'tencent/hy4-flash'], ['GM', process.env.CHAT_MODEL || 'tencent/hy4-flash'], ['CHAT', process.env.CHAT_MODEL || 'tencent/hy4-flash']]) {
  process.env[`ALX_MODEL_${job}_URL`] = 'https://openrouter.ai/api/v1';
  process.env[`ALX_MODEL_${job}_MODEL`] = model;
  process.env[`ALX_MODEL_${job}_KEY`] = KEY;
  process.env[`ALX_MODEL_${job}_OPTIONS`] = '{"contextTokens":8192,"reasoningModel":false}';
}
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('notebook-real-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
try {
  const jess = (await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' })).token;
  const worlds = await api('GET', '/api/worlds', jess);
  const A = `/api/worlds/${(Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id}`;
  const say = async (chat, text, who = jess) => {
    const t0 = Date.now();
    await api('POST', `${A}/agent/chats/${chat}/messages`, who, { text });
    for (let i = 0; i < 600; i++) {
      const c = await api('GET', `${A}/agent/chats/${chat}`, who);
      if (!c.busy) { const m = c.messages.filter((x) => x.role === 'assistant').at(-1); console.log(`\n> ${text}\n${m?.content ?? m?.text ?? JSON.stringify(m).slice(0, 400)}\n(${((Date.now() - t0) / 1000).toFixed(1)} s)`); return m; }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('no answer');
  };
  const c1 = (await api('POST', `${A}/agent/chats`, jess, { mode: 'helper' })).id;
  await say(c1, 'Remember that I owe Marrow 5 gold from the dice game at the Gull.');
  await say(c1, 'Also keep our heist plan as a page in Plans: go in through the lighthouse cellar at low tide, bring the rope of climbing, Tomas keeps watch.');
  const notes = await api('GET', `${A}/helper/notes`, jess);
  console.log(`\nnotebook now: ${notes.map((n) => `${n.kind}${n.title ? ` "${n.title}"` : ''}: ${n.text.slice(0, 80)} [by ${n.by}]`).join(' | ')}`);
  check(notes.some((n) => /marrow/i.test(n.text) && /5/.test(n.text)), 'the debt was not kept');
  check(notes.some((n) => n.kind === 'page' && /cellar|tide/i.test(n.text)), 'the plan was not kept as a page');
  check(notes.every((n) => n.by === 'squire'), 'notes not marked as kept by the Squire');
  const c2 = (await api('POST', `${A}/agent/chats`, jess, { mode: 'helper' })).id;
  const a2 = await say(c2, 'How much do I owe Marrow, and what was our plan for the lighthouse?');
  const t2 = String(a2?.content ?? a2?.text ?? '');
  check(/5/.test(t2) && /(cellar|tide)/i.test(t2), `a new chat did not use the notebook: ${t2.slice(0, 300)}`);
  const q = await api('POST', `${A}/helper/quick`, jess, { task: 'ask', question: 'how much gold do I owe Marrow?' });
  console.log(`\n> (dock) how much gold do I owe Marrow?\n${q.answer || JSON.stringify(q.handoff)}`);
  check(/5/.test(q.answer ?? ''), `the dock's quick answer did not use the notebook: ${JSON.stringify(q).slice(0, 300)}`);
  // Session prep: the GM's Review (also run when a session ends) writes each player's prep from what they may see,
  // including their notebook. The player sees it, the Squire reads it first, the GM reads it too.
  const gm0 = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const rv = await api('POST', `${A}/cache/review`, gm0, {});
  console.log(`\nreview: prepped ${rv.prepped}`);
  check(rv.prepped >= 1, 'the review prepped no player');
  const prep = await api('GET', `${A}/helper/notes/prep`, jess);
  console.log(`\njess's prep:\n${prep?.text}`);
  check(/marrow/i.test(prep?.text ?? '') && /heist|cellar/i.test(prep?.text ?? ''), 'the prep does not carry the notebook');
  const jessId = (await api('GET', `${A}/sheet/me`, jess)).accountId;
  check((await api('GET', `${A}/helper/notes/prep?account=${jessId}`, gm0))?.text === prep?.text, 'the GM does not see the same prep');
  const t0 = Date.now();
  const q2 = await api('POST', `${A}/helper/quick`, jess, { task: 'ask', question: 'what should I take care of tonight?' });
  console.log(`\n> (dock) what should I take care of tonight?\n${q2.answer || JSON.stringify(q2.handoff)}\n(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  check(/marrow|heist|cellar|lighthouse/i.test(q2.answer ?? ''), `the dock did not use the prep: ${JSON.stringify(q2).slice(0, 300)}`);
  const c3 = (await api('POST', `${A}/agent/chats`, jess, { mode: 'helper' })).id;
  const a4 = await say(c3, 'Catch me up before tonight: what happened last time and what is still open for me?');
  check(/marrow|heist|cellar|lighthouse/i.test(String(a4?.text ?? '')), 'the full chat did not use the prep');
  const g2 = (await api('POST', `${A}/agent/chats`, gm0, {})).id;
  const a5 = await say(g2, "What has Jessamine's Squire prepared for her for tonight's session?", gm0);
  check(/marrow|heist|cellar|lighthouse/i.test(String(a5?.text ?? '')), 'Minerva did not read the player prep');
  // Minerva for the GM: what are the players planning? She reads the notebooks, never writes them.
  const gm = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const before = (await api('GET', `${A}/helper/notes`, jess)).length;
  const g = (await api('POST', `${A}/agent/chats`, gm, {})).id;
  const a3 = await say(g, "Help me prep tonight's session: check the players' Squire notebooks. What is Jessamine planning, and does she owe anyone money?", gm);
  const t3 = String(a3?.content ?? a3?.text ?? '');
  // Marrow and the Gull exist only in Jess's notebook (not in the demo world), so naming them means she read it.
  check(/(cellar|tide|lighthouse)/i.test(t3) && /marrow/i.test(t3) && /5/.test(t3), `Minerva did not report the plan and the debt from the notebook: ${t3.slice(0, 300)}`);
  check((await api('GET', `${A}/helper/notes`, jess)).length === before, 'the GM chat changed the notebook');
} catch (e) {
  problems.push(String(e?.stack ?? e));
} finally { srv.kill(); }
if (problems.length) { console.error(problems.map((p) => `  ✗ ${p}`).join('\n')); process.exit(1); }
console.log('\nnotebook-real: ok');
