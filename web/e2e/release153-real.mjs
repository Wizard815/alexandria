// 1.5.3 real-model check (Hy4 Flash on OpenRouter): the new model paths in one run on the demo world.
//   Squire recall (moments found with no model, then the quick Squire answers from them), creature turn help with
//   the GM model in a live session, and the session-ending recap the model drafts once the session ends.
// Run from web/ after a build: NODE_USE_ENV_PROXY=1 REL153_REAL=1 node e2e/release153-real.mjs
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root, startScript, tmpDir } from './lib.mjs';

if (process.env.REL153_REAL !== '1') { console.log('release153-real: skipped (set REL153_REAL=1; it calls paid models)'); process.exit(0); }
const OR = 'https://openrouter.ai/api/v1';
const KEY = process.env.OPENROUTER_API_KEY || 'sk-or-proxy';
const CHAT = process.env.REL153_CHAT || 'tencent/hy4-flash';
const PORT = Number(process.env.REL153_PORT || 8953);
const base = `http://127.0.0.1:${PORT}`;
const data = path.join(tmpDir('rel153'), 'data');
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', data, '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http(token, method, p, body) {
  const r = await fetch(base + p, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
}
try {
  const admin = (await http(null, 'POST', '/api/admin-auth/login', { username: 'admin', password: 'library admin 123' })).token;
  const prov = await http(admin, 'POST', '/api/admin/models/providers', { name: 'OpenRouter', kind: 'openai-compatible', baseUrl: OR, apiKey: KEY, location: 'cloud' });
  const pid = prov.provider?.id ?? prov.id;
  await http(admin, 'PUT', '/api/admin/models', { jobs: {
    chat: { providerId: pid, model: CHAT, enabled: true, options: { reasoning: 'off' } },
    audit: { providerId: pid, model: CHAT, enabled: true, options: { reasoning: 'off' } },
    helper: { providerId: pid, model: CHAT, enabled: true, options: { reasoning: 'off', reasoningModel: false, contextTokens: 4096 } },
  } });
  const login = async (u, p) => (await http(null, 'POST', '/api/auth/login', { username: u, password: p })).token;
  const gm = await login('gm', 'game master 123'); const jess = await login('jess', 'player pass 123');
  const worlds = await http(gm, 'GET', '/api/worlds');
  const WID = (Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id;
  const A = `/api/worlds/${WID}`;

  console.log('\n1. Squire recall (#81)');
  const db = new DatabaseSync(path.join(data, 'librarian.db'));
  const at = new Date(Date.now() - 20 * 60_000).toISOString();
  db.prepare("INSERT INTO audio_sessions (id, world_id, name, started_at) VALUES ('ses_rel', ?, 'Session 7', ?)").run(WID, at);
  const lines = ['Sora slides a small paper folded into a crane across the table.', 'I take it and unfold it.', "Inside it says: White Basin Emporium. Ask for Ciridan. Do not mention Mori Shin.", 'Why should we not mention Mori Shin?', 'Sora says: because Mori Shin sold your names to the harbour watch.', 'The room at the Kuroi Inn is ten gold each for the night.'];
  lines.forEach((t, i) => db.prepare("INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, speaker_label, text, sources, audience, updated_at) VALUES (?, 'ses_rel', ?, ?, ?, NULL, ?, ?, '[]', 'players', ?)").run(`ln_rel${i}`, WID, 900_000 + i * 8000, 905_000 + i * 8000, i % 2 ? 'Jess' : 'GM', t, at));
  db.close();
  const rec = await http(jess, 'GET', `${A}/helper/recall?q=${encodeURIComponent('What did the crane note say?')}`);
  check(rec.moments?.length > 0 && rec.moments.some((m) => m.matched || m.id), `recall finds the crane moment (${rec.moments?.length ?? 0} moments, check DC ${rec.moments?.[0]?.check?.dc})`);
  let t = Date.now();
  const q = await http(jess, 'POST', `${A}/helper/quick`, { task: 'ask', question: 'What did the crane note say?' });
  console.log(`     Squire (${Date.now() - t} ms): ${(q.answer ?? JSON.stringify(q)).slice(0, 220).replace(/\n/g, ' ')}`);
  check(/white basin|ciridan|mori shin/i.test(q.answer ?? ''), 'the quick Squire answers from the recalled moment');

  console.log('\n2. Creature turn help with the GM model (#70)');
  await http(gm, 'POST', `${A}/sessionchat/sessions/start`, {}).catch(() => {}); // the demo world may already be in a session
  await http(gm, 'POST', `${A}/live/combatants`, { name: 'Goblin boss', initiative: 18, hp: 21, maxHp: 21 });
  await http(gm, 'POST', `${A}/live/combatants`, { name: 'Jessamine', initiative: 12, hp: 24, maxHp: 24 });
  await http(gm, 'PUT', `${A}/live/combat`, { active: true, round: 1, turn: 0 });
  t = Date.now();
  const turn = await http(gm, 'GET', `${A}/active/turn?combatant=${encodeURIComponent('Goblin boss')}`);
  console.log(`     turn (${Date.now() - t} ms): ${JSON.stringify(turn).slice(0, 400)}`);
  check(turn?.source === 'model', `the GM model wrote the creature turn (source: ${turn?.source})`);
  await http(gm, 'PUT', `${A}/live/combat`, { active: false, round: 1, turn: 0 }).catch(() => {});

  console.log('\n3. Session ending: the model drafts the recap (#76)');
  for (const m of ['The ferry docks at Saltmarsh and the party heads for the Kuroi Inn.', 'Sora hands Jessamine a folded crane note about the White Basin Emporium.', 'A goblin boss ambushes the party in the alley; Jessamine drives it off.']) await http(gm, 'POST', `${A}/sessionchat/chat/table`, { body: m }).catch((e) => console.log(`     chat: ${e.message}`));
  await http(gm, 'POST', `${A}/sessionchat/sessions/end`, {});
  const au = await http(gm, 'GET', `${A}/audio/status`).catch(() => null);
  if (au?.recording && au.session?.id) await http(gm, 'POST', `${A}/audio/sessions/${au.session.id}/stop`, {});
  let st = null; t = Date.now();
  while (Date.now() - t < 120_000) { st = await http(gm, 'GET', `${A}/sessionlog/closing`); if (st.draftId && !st.drafting) break; await sleep(2000); }
  check(st?.ending, `the session is "ending" after Session end (${JSON.stringify(st)})`);
  if (st?.draftId) {
    const dr = await http(gm, 'GET', `${A}/sessionlog/drafts/${st.draftId}`);
    const md = dr.markdown ?? dr.versions?.at?.(-1)?.markdown ?? JSON.stringify(dr);
    console.log(`     draft in ${Date.now() - t} ms, used model: ${dr.used_model ?? dr.usedModel}: ${String(md).slice(0, 300).replace(/\n/g, ' ')}`);
    check(!!(dr.used_model ?? dr.usedModel), 'the model drafted the recap');
    await http(gm, 'POST', `${A}/sessionlog/closing/close`, {});
    const after = await http(gm, 'GET', `${A}/sessionlog/closing`);
    check(!after.ending, 'Approve the recap as is finishes the session');
  } else check(false, 'no recap draft within 2 minutes');

  const spend = await http(admin, 'GET', '/api/admin/models/usage').catch(() => null);
  if (spend) console.log(`\nusage: ${JSON.stringify(spend).slice(0, 300)}`);
} catch (e) { problems.push(`crashed: ${e.stack || e.message}`); }
srv.kill();
console.log(problems.length ? `\nrelease153-real: ${problems.length} problem(s)\n - ${problems.join('\n - ')}` : '\nrelease153-real: ok');
process.exit(problems.length ? 1 : 0);
