// BetaV1.5 real-model run: the assistant-facing parts that are new in 1.5, with REAL models from OpenRouter (Hy4
// Flash for Minerva and the story event filler, Bonsai 9B for the players' Squire):
//   - model switch: a dead main model fails over to its backup, the GM sees it, and switching back works
//   - Compendium tools (search_compendium, read_compendium_entry) for Minerva and for a player
//   - DownTime random events through the assistant
//   - story events: fill the blanks with the assistant
//   - handwriting tools are reachable (list)
//
// Skipped unless BETA_REAL=1, so CI never calls a paid model. Run from librarian/:
//   BETA_REAL=1 NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/beta15-real.ts [--out <dir>]
// Writes report.md and results.json to --out (default: a temp folder). Exit code 1 when a check fails.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

if (process.env.BETA_REAL !== '1') { console.log('beta15-real: skipped (set BETA_REAL=1; it calls paid models)'); process.exit(0); }
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const OUT = arg('--out') || fs.mkdtempSync(path.join(os.tmpdir(), 'beta15-real-'));
fs.mkdirSync(OUT, { recursive: true });

const OR = 'https://openrouter.ai/api/v1';
const KEY = process.env.OPENROUTER_KEY || 'sk-or-v1-proxy';
const GM_MODEL = process.env.BETA_GM_MODEL || 'tencent/hy4-flash';
const PLAYER_MODEL = process.env.BETA_PLAYER_MODEL || 'prism-ml/ternary-bonsai-2-9b';
const CAP = Number(process.env.BETA_CAP || 1);

const spend = { calls: 0, cost: 0, prompt: 0, completion: 0, models: {} as Record<string, number>, priced: 0 };
const PRICE: Record<string, [number, number]> = { 'tencent/hy4-flash': [0.035, 0.1405], 'prism-ml/ternary-bonsai-2-9b': [0.05, 0.1] };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, init?: any) => {
  if (!String(u).startsWith(OR)) return realFetch(u, init);
  let model = '?';
  let body = init?.body;
  try {
    const b = JSON.parse(body ?? '{}');
    model = b.model ?? '?';
    if (String(u).includes('/chat/completions')) { b.usage = { include: true }; body = JSON.stringify(b); }
  } catch { /* not JSON */ }
  if (spend.cost >= CAP) throw new Error(`beta15-real: spend cap $${CAP} reached`);
  const r = await realFetch(u, { ...init, body });
  spend.calls++;
  spend.models[model] = (spend.models[model] ?? 0) + 1;
  r.clone().json().then((j: any) => {
    const u2 = j?.usage ?? {};
    spend.prompt += u2.prompt_tokens ?? 0;
    spend.completion += u2.completion_tokens ?? 0;
    if (typeof u2.cost === 'number') { spend.cost += u2.cost; spend.priced++; } else {
      const p = PRICE[model] ?? [0.1, 0.4];
      spend.cost += ((u2.prompt_tokens ?? 0) * p[0] + (u2.completion_tokens ?? 0) * p[1]) / 1e6;
    }
  }).catch(() => {});
  return r;
}) as typeof fetch;

type Check = { area: string; name: string; ok: boolean; detail?: string };
const checks: Check[] = [];
const notes: string[] = [];
const transcript: string[] = [];
let area = '';
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`);
const check = (ok: boolean, name: string, detail?: string) => { checks.push({ area, name, ok, ...(detail ? { detail: detail.slice(0, 400) } : {}) }); log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `: ${detail.slice(0, 200)}` : ''}`); return ok; };
const note = (m: string) => { notes.push(`**${area}**: ${m}`); log(`  ${m}`); };
async function section(name: string, fn: () => Promise<void>) {
  area = name;
  log(name);
  try { await fn(); } catch (e: any) { check(false, 'section stopped', String(e?.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-beta15-real-'));
const env: Record<string, string> = {
  ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0',
  MODEL_BASE_URL: OR, MODEL_API_KEY: KEY, MODEL_NAME: GM_MODEL,
  ALX_MODEL_PLAYER_URL: OR, ALX_MODEL_PLAYER_KEY: KEY, ALX_MODEL_PLAYER_MODEL: PLAYER_MODEL,
  ALX_MODEL_HELPER_URL: OR, ALX_MODEL_HELPER_KEY: KEY, ALX_MODEL_HELPER_MODEL: PLAYER_MODEL,
};
const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'v'), env });
const server = made.app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Res = { status: number; body: any; text: string };
async function call(m: string, u: string, t?: string, b?: unknown): Promise<Res> {
  const r = await realFetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b === undefined ? undefined : JSON.stringify(b) });
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body, text };
}
async function ok(m: string, u: string, t?: string, b?: unknown) {
  const r = await call(m, u, t, b);
  if (r.status >= 400) throw new Error(`${m} ${u} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
const gmId = (await ok('POST', '/api/admin/accounts', admin, { username: 'gm', password: 'gm password 123' })).account.id as string;
const gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gm', password: 'gm password 123' })).token as string;
const WID = (await ok('POST', '/api/admin/worlds', admin, { name: 'Saltreach', gmAccountId: gmId })).id as string;
const W = `/api/worlds/${WID}`;
const join = async (u: string, ch: string) => {
  const inv = await ok('POST', `${W}/invites`, gm, { role: 'player' });
  return (await ok('POST', '/api/join', undefined, { code: inv.code, username: u, password: `${u} password 123`, characterName: ch })).token as string;
};
const jess = await join('jess', 'Jess');

async function ask(token: string, text: string) {
  const id = (await ok('POST', `${W}/agent/chats`, token, {})).id;
  await ok('POST', `${W}/agent/chats/${id}/messages`, token, { text });
  for (let i = 0; i < 480; i++) {
    const c = await ok('GET', `${W}/agent/chats/${id}`, token);
    if (!c.busy) return c;
    await sleep(500);
  }
  throw new Error('the assistant took too long');
}
const said = (c: any) => c.messages.filter((m: any) => m.role === 'assistant').map((m: any) => m.text ?? m.content ?? '').join('\n');
// Chats keep no tool names, only what each answer cited and how many tool calls it took.
const last = (c: any) => [...(c.messages ?? [])].reverse().find((m: any) => m.role === 'assistant') ?? {};
const calls = (c: any) => Number(last(c).timings?.toolCalls ?? 0);
const cited = (c: any) => [...new Set(((last(c).citations ?? []) as any[]).map((x) => String(x.kind)))];
const tools = (c: any) => [...cited(c), ...(calls(c) ? [`${calls(c)} tool calls`] : [])];
async function q(who: string, token: string, text: string) {
  const c = await ask(token, text);
  const s = said(c);
  fs.writeFileSync(path.join(OUT, `chat-${transcript.length + 1}.json`), JSON.stringify(c, null, 1));
  transcript.push(`**${who}:** ${text}\n\n**${who === 'GM' ? 'Minerva' : 'Squire'}** (tools: ${tools(c).join(', ') || 'none'}): ${s.slice(0, 900)}`);
  log(`  Q: ${text.slice(0, 60)} -> ${s.slice(0, 120).replace(/\n/g, ' ')}`);
  return { c, s };
}

await section('1. Model switch: a dead main model fails over to its backup', async () => {
  await ok('PUT', '/api/admin/models/gm-access', admin, { level: 'setup' });
  const orP = (await ok('POST', '/api/admin/models/providers', admin, { name: 'OpenRouter', kind: 'openai-compatible', baseUrl: OR, apiKey: KEY, location: 'cloud' })).provider;
  const dead = (await ok('POST', '/api/admin/models/providers', admin, { name: 'Dead box', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1', location: 'local' })).provider;
  const v = await ok('PUT', `${W}/models/switch`, gm, { job: 'gm', providerId: dead.id, model: GM_MODEL, fallback: { providerId: orP.id, model: GM_MODEL, allowCloud: true } });
  const role = (v.roles ?? v.jobs ?? []).find((r: any) => r.job === 'gm');
  check(role?.fallback?.model === GM_MODEL, 'the GM sets a dead main model with an OpenRouter backup', JSON.stringify(role ?? v).slice(0, 300));
  const t = await ok('POST', `${W}/models/switch/test`, gm, { job: 'gm', which: 'fallback' });
  check(t.ok === true, `testing the backup answers (${t.ms ?? '?'} ms)`, JSON.stringify(t));
  const { s } = await q('GM', gm, 'In one sentence, what is a good name for a harbour tavern?');
  check(s.trim().length > 5, 'Minerva still answers while the main model is down', s.slice(0, 200));
  const h = await ok('GET', `${W}/models/health`, gm);
  note(`health after the failover: ${JSON.stringify(h).slice(0, 300)}`);
  check(/fallback|backup|down|fail/i.test(JSON.stringify(h)), 'the health view says the GM role is on its backup', JSON.stringify(h).slice(0, 300));
  const back = await ok('PUT', `${W}/models/switch`, gm, { job: 'gm', providerId: orP.id, model: GM_MODEL, fallback: null });
  const r2 = (back.roles ?? back.jobs ?? []).find((r: any) => r.job === 'gm');
  check(r2?.model === GM_MODEL || JSON.stringify(r2 ?? {}).includes(orP.id), 'switching back to the working provider sticks', JSON.stringify(r2 ?? back).slice(0, 300));
});

await section('2. Compendium through the assistants', async () => {
  const f = await ok('GET', `${W}/compendium?q=fireball&kind=spell`, gm);
  check((f.entries ?? []).length > 0, 'the Compendium finds Fireball without a model');
  const a = await q('GM', gm, 'Look up Fireball in the Compendium: what level is it, what damage does it do, and what is its range?');
  check(a.s.includes('8d6') && /150/.test(a.s), 'Minerva gives 8d6 and 150 feet', a.s.slice(0, 300));
  check(cited(a.c).includes('compendium'), 'Minerva cites the Compendium entry', tools(a.c).join(','));
  const b = await q('GM', gm, 'From the Compendium, compare a longsword and a greatsword: damage, properties and cost.');
  check(/1d8/.test(b.s) && /2d6/.test(b.s), 'Minerva gives 1d8 and 2d6', b.s.slice(0, 300));
  const p = await q('Jess', jess, 'What does the Shield spell do? Check the compendium.');
  check(/\+5|5 to (your )?AC|AC/i.test(p.s), 'the Squire explains Shield (+5 AC)', p.s.slice(0, 300));
  check(cited(p.c).includes('compendium'), 'the Squire cites the Compendium too', tools(p.c).join(','));
});

await section('3. DownTime random events through the assistant', async () => {
  await ok('PUT', `${W}/mods/downtime/enabled`, gm, { on: true });
  const acts = await ok('GET', `${W}/downtime/activities`, gm);
  const list = acts.activities ?? acts;
  check(Array.isArray(list) && list.length > 0, `DownTime lists activities (${Array.isArray(list) ? list.length : '?'})`);
  const a = await q('GM', gm, 'DownTime: what random events can happen while someone is carousing? Give me three, short.');
  check(calls(a.c) > 0 && /drink|brawl|contest|gambl|wake|debt|rival/i.test(a.s), 'Minerva looked the events up with a tool (not made up)', `${tools(a.c).join(',')} ${a.s.slice(0, 160)}`);
  check(a.s.trim().length > 40, 'and answered with events', a.s.slice(0, 200));
});

await section('4. Story events: fill the blanks with the assistant', async () => {
  const all = await ok('GET', `${W}/encounters/templates/all?kind=event`, gm);
  const st = (all.starters ?? []).find((s: any) => s.kind === 'event') ?? (all.starters ?? [])[0];
  check(!!st, `an event starter to start from (${st?.name ?? 'none'})`);
  if (!st) return;
  const script = JSON.parse(JSON.stringify(st.script));
  let blanked = 0;
  const blank = (o: any) => { if (!o || typeof o !== 'object') return; for (const k of Object.keys(o)) { if (['text', 'line', 'say', 'prompt', 'body', 'label'].includes(k) && typeof o[k] === 'string' && o[k]) { o[k] = ''; blanked++; } else blank(o[k]); } };
  blank(script.nodes);
  const r = await ok('POST', `${W}/encounters/templates/fill`, gm, { script, name: st.name, kind: 'event', hint: 'A storm at the harbour; keep it short.' });
  note(`blanked ${blanked} fields; filler said: ${r.note ?? ''}`);
  check(r.usedModel === true && r.filled > 0, `the model filled ${r.filled} blanks`, JSON.stringify(r).slice(0, 300));
});

await section('5. Handwriting tools are reachable', async () => {
  await ok('PUT', `${W}/mods/handwriting-intake/enabled`, gm, { on: true });
  const a = await q('GM', gm, 'List the handwritten notes that have been read in so far.');
  check(calls(a.c) > 0 && /no (handwritten )?notes|none|nothing/i.test(a.s), 'Minerva lists them (none yet)', `${tools(a.c).join(',')} ${a.s.slice(0, 160)}`);
});

server.close();
server.closeAllConnections?.();
await sleep(500);
const failed = checks.filter((c) => !c.ok);
const areas = [...new Set(checks.map((c) => c.area))];
const md = [
  '# BetaV1.5 real-model run', '',
  `${checks.length - failed.length} of ${checks.length} checks passed. Models: ${GM_MODEL} (Minerva, filler), ${PLAYER_MODEL} (Squire).`,
  `OpenRouter: ${spend.calls} calls (${Object.entries(spend.models).map(([m, n]) => `${m} ${n}`).join(', ') || 'none'}), ${spend.prompt} prompt + ${spend.completion} completion tokens, $${spend.cost.toFixed(4)}${spend.priced < spend.calls ? ` (${spend.calls - spend.priced} calls priced from list prices)` : ''}.`, '',
  ...areas.flatMap((a) => [`## ${a}`, '', ...checks.filter((c) => c.area === a).map((c) => `- ${c.ok ? '✅' : '❌'} ${c.name}${c.detail && !c.ok ? `  \n  \`${c.detail.replace(/`/g, "'")}\`` : ''}`), '']),
  '## Notes', '', ...notes.map((n) => `- ${n}`), '',
  '## What the assistants said', '', ...transcript.map((t) => `${t}\n`),
].join('\n');
fs.writeFileSync(path.join(OUT, 'report.md'), md);
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ checks, notes, spend, transcript }, null, 1));
console.log(`\nbeta15-real: ${checks.length - failed.length}/${checks.length} ok, $${spend.cost.toFixed(4)} spent. Report: ${path.join(OUT, 'report.md')}`);
for (const f of failed) console.log(`  ❌ [${f.area}] ${f.name}${f.detail ? `: ${f.detail.slice(0, 200)}` : ''}`);
process.exit(failed.length ? 1 : 0);
