// Time every model feature against real OpenRouter models on a copy of a world: Minerva (a question with tools),
// the session summary, the session log draft, an encounter draft, a template draft, Squire, the broker's router,
// the chat summary. Per feature: wall time, calls, tokens (and how many were thinking), cost.
// Spends real money: capped by --cap (default $0.05). Needs BIBLE_REAL-style proxy env in the cloud box.
//   MODELS_REAL=1 NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/models-real.ts --db <librarian.db> [--think on|off|default] [--only name,name]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

if (process.env.MODELS_REAL !== '1') { console.error('Set MODELS_REAL=1: this spends real OpenRouter money.'); process.exit(2); }
const argv = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const SRC = arg('db', '');
if (!SRC) { console.error('--db <librarian.db> is required'); process.exit(2); }
const OR = 'https://openrouter.ai/api/v1';
const MAIN = arg('model', 'tencent/hy4-flash');
const SMALL = arg('small', 'prism-ml/ternary-bonsai-2-9b');
const CAP = Number(arg('cap', '0.05'));
const THINK = arg('think', 'default');
const ONLY = arg('only', '').split(',').filter(Boolean);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'models-real-'));
const dbFile = path.join(dir, 'librarian.db');
{ const s = new DatabaseSync(SRC); s.exec(`VACUUM INTO '${dbFile.replace(/'/g, "''")}'`); s.close(); }

// ---- every OpenRouter call, put down to the feature running ---------------------------------------------------------
type Call = { feature: string; model: string; ms: number; prompt: number; completion: number; reasoning: number; cost: number; ok: boolean; think: string };
const calls: Call[] = [];
let feature = 'setup';
let total = 0;
const realFetch = globalThis.fetch;
const fetchFn = (async (u: any, init?: any) => {
  const url = String(u);
  if (!url.startsWith(OR)) return realFetch(u, init);
  if (total > CAP) return new Response(JSON.stringify({ error: { message: `test cap of $${CAP} reached` } }), { status: 402, headers: { 'Content-Type': 'application/json' } });
  let body: any = {};
  try { body = JSON.parse(init?.body ?? '{}'); } catch { /* not JSON */ }
  const f = feature;
  const t0 = Date.now();
  const r = await realFetch(u, init);
  const t = await r.clone().text();
  const c: Call = { feature: f, model: String(body.model ?? ''), ms: Date.now() - t0, prompt: 0, completion: 0, reasoning: 0, cost: 0, ok: r.ok, think: body.reasoning?.enabled === false ? 'off' : 'on' };
  const note = (u: any) => { if (!u) return; c.prompt += Number(u.prompt_tokens ?? 0); c.completion += Number(u.completion_tokens ?? 0); c.reasoning += Number(u.completion_tokens_details?.reasoning_tokens ?? 0); c.cost += Number(u.cost ?? 0); };
  try { note(JSON.parse(t).usage); } catch {
    for (const line of t.split('\n')) if (line.startsWith('data:') && line.includes('"usage"')) { try { note(JSON.parse(line.slice(5)).usage); } catch { /* partial */ } }
  }
  if (url.includes('/chat/completions')) calls.push(c);
  if (url.includes('/chat/completions') && process.env.MR_DUMP) fs.writeFileSync(`${process.env.MR_DUMP}-${f}-${calls.length}.json`, JSON.stringify(body, null, 1));
  total += c.cost;
  return r;
}) as typeof fetch;

const { createApp } = await import('../src/app.ts');
const { all, one, run } = await import('../src/core/db.ts');
const made = createApp({ dbFile, dataDir: dir, noScheduler: true, fetch: fetchFn, env: { ALX_RATE_LIMIT: '0', ALX_BIBLE: 'off', ALX_SEARCH: 'off' } });
const d: any = made.deps;
const server = made.app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const call = async (method: string, p: string, token: string | null, body?: unknown) => {
  const r = await realFetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  if (r.status >= 300) throw new Error(`${method} ${p} -> ${r.status} ${t.slice(0, 300)}`);
  try { return JSON.parse(t); } catch { return t; }
};
const T = (await call('POST', '/api/auth/login', null, { username: 'wizard', password: 'correct horse battery' })).token as string;
const job = (model: string, think = true) => ({ baseUrl: OR, apiKey: 'sk-or-v1-proxy', model, enabled: true, ...(THINK !== 'default' && think ? { options: { reasoning: THINK } } : {}) });
await call('PUT', '/api/admin/models', T, { jobs: { chat: job(MAIN), audit: job(MAIN, false), player: job(SMALL), helper: job(SMALL, false) } });

const W = String(one<any>(d.db, 'SELECT world_id FROM pages GROUP BY world_id ORDER BY count(*) DESC LIMIT 1').world_id);
const world = one<any>(d.db, 'SELECT * FROM worlds WHERE id = ?', W);
const gm = String(one<any>(d.db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'gm' LIMIT 1", W)?.account_id ?? '');
const player = String(one<any>(d.db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player' LIMIT 1", W)?.account_id ?? gm);
const titles = all<any>(d.db, "SELECT title FROM pages WHERE world_id = ? AND visibility = 'party' ORDER BY length(body) DESC LIMIT 6", W).map((r) => String(r.title));

// A short played session that names real pages of the world.
const SID = 'mr_session';
const said = [
  ['Game Master', `You arrive at the gates of ${titles[0]}. Rain hammers the stones and a guard waves you over.`],
  ['Mara', 'I walk up and ask the guard who runs this place now.'],
  ['Game Master', `"That would be the steward. He answers to ${titles[1]}," the guard says, eyeing your swords.`],
  ['Tobin', 'Can I roll insight on him? That is a 17.'],
  ['Game Master', 'He is nervous. Someone paid him to watch for strangers.'],
  ['Mara', 'I slip him five gold and ask who paid him.'],
  ['Game Master', `He pockets the coin and mutters a name: a cloaked woman asking about ${titles[2]}.`],
  ['Tobin', 'We should find her before she finds us. Where would she stay?'],
  ['Game Master', 'The guard points to an inn by the river called the Drowned Lantern.'],
  ['Mara', 'Pizza is here by the way, someone grab the door.'],
  ['Game Master', 'At the inn, three thugs block the stairs. Roll initiative.'],
  ['Tobin', 'I cast shield of faith on Mara and move up.'],
  ['Mara', 'I attack the first thug, 19 to hit, 11 slashing damage.'],
  ['Game Master', 'He drops. The other two flee out the back. Upstairs a door is locked.'],
  ['Tobin', 'I pick the lock. 15.'],
  ['Game Master', `Inside: an empty room, a torn map of ${titles[3]} and a letter sealed with a red sigil.`],
  ['Mara', 'I take the map and the letter. We read it later, we promised the steward we would come back tonight.'],
];
run(d.db, 'INSERT INTO audio_sessions (id, world_id, name, started_at, started_by, stopped_at) VALUES (?, ?, ?, ?, ?, NULL)', SID, W, 'Real-model test', new Date(Date.now() - 3600_000).toISOString(), gm || null);
said.forEach(([who, text], i) => run(d.db, 'INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, speaker_label, text, words, sources, audience, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  `mr_l${i}`, SID, W, i * 6000, i * 6000 + 5000, who === 'Game Master' ? gm || null : null, who, text, '[]', '[]', 'players', new Date(Date.now() - 3600_000 + i * 6000).toISOString()));

const out: Record<string, { ms: number; result: string }> = {};
const step = async (name: string, fn: () => Promise<unknown>) => {
  if (ONLY.length && !ONLY.includes(name)) return;
  feature = name;
  const t0 = Date.now();
  let result = '';
  try { const r = await fn(); result = typeof r === 'string' ? r : String(JSON.stringify(r)); } catch (e: any) { result = `ERROR ${e?.message ?? e}`; }
  out[name] = { ms: Date.now() - t0, result: result.replace(/\s+/g, ' ').slice(0, Number(arg('clip', '400'))) };
  console.log(`${name}: ${out[name].ms} ms`);
};

const sum = await import('../src/features/audio/summary.ts');
const slog = await import('../src/features/sessionlog/api.ts');
const enc = await import('../src/features/encounters/draft.ts');
const tpl = await import('../src/features/templates/draft.ts');
const quick = await import('../src/features/playerhelp/quick.ts');
const routing = await import('../src/features/broker2/routing.ts');

await step('minerva', async () => {
  const chat = await call('POST', `/api/worlds/${W}/agent/chats`, T, {});
  await call('POST', `/api/worlds/${W}/agent/chats/${chat.id}/messages`, T, { text: `What do we know about ${titles[1]}, and how is it tied to ${titles[0]}?` });
  for (let i = 0; i < 1800; i++) {
    const v = await call('GET', `/api/worlds/${W}/agent/chats/${chat.id}`, T);
    const last = v.messages?.at(-1);
    if (last?.role === 'assistant' && last.status && last.status !== 'working' && last.status !== 'pending') return last.content ?? last.text ?? JSON.stringify(last).slice(0, 600);
    await new Promise((r) => setTimeout(r, 100));
  }
  return 'timed out';
});
await step('session-summary', async () => { const r = await sum.updateSummary(d, W, SID, 'party', { force: true }); return { ...r, text: one<any>(d.db, "SELECT text FROM audio_summaries WHERE session_id = ? AND audience = 'party'", SID)?.text }; });
await step('session-log', async () => {
  const range = slog.resolveRange(d.db, W, { audioSessionId: SID });
  const g = slog.gather(d.db, W, range);
  const markdown = await slog.modelSummary(d, g).catch(() => '');
  return { markdown: markdown || slog.skeleton(g), proposal: await slog.dateProposal(d, g), usedModel: !!markdown };
});
await step('encounter', async () => enc.draftEncounter(d, `a nervous river smuggler near ${titles[0]} who knows about the red sigil`, world.name));
await step('template', async () => tpl.draftTemplate(d, 'generator' as any, 'a tavern generator: name, owner, a rumour, a house drink and a hook'));
await step('squire', async () => quick.askQuick(d, { worldId: W, worldName: world.name, accountId: player, settings: JSON.parse(world.settings || '{}'), task: 'ask', question: `Who is ${titles[1]}?` }));
await step('broker-route', async () => routing.routeQuestion(d, W, `How much would a map of ${titles[3]} cost?`, ['maps', 'rumours'], ['map', 'letter']));

server.close();
const byF = new Map<string, Call[]>();
for (const c of calls) byF.set(c.feature, [...(byF.get(c.feature) ?? []), c]);
console.log(`\nthink=${THINK} main=${MAIN} small=${SMALL}`);
console.log('feature           wall ms  calls  prompt  out(think)      cost');
for (const [f, o] of Object.entries(out)) {
  const cs = byF.get(f) ?? [];
  const s = (k: keyof Call) => cs.reduce((n, c) => n + Number(c[k]), 0);
  console.log(`${f.padEnd(16)} ${String(o.ms).padStart(8)} ${String(cs.length).padStart(6)} ${String(s('prompt')).padStart(7)} ${`${s('completion')}(${s('reasoning')})`.padStart(11)} ${s('cost').toFixed(5).padStart(9)}`);
}
console.log(`total $${total.toFixed(5)}`);
fs.writeFileSync(arg('out', path.join(dir, 'models-real.json')), JSON.stringify({ think: THINK, out, calls }, null, 2));
for (const [f, o] of Object.entries(out)) console.log(`\n[${f}] ${o.result}`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
