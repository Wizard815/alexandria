// Handwriting intake against a real vision model on OpenRouter (Hy4 Flash by default), under a spend cap.
//   HANDWRITING_REAL=1 NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/handwriting-real.ts [--out <dir>]
// Pages: test/fixtures/handwriting (two notebook pages and a player's diary photo stored sideways with an EXIF turn;
// drawn in OFL handwriting fonts, truth.json holds what they say). Writes report.md and results.json to --out.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { makePdf } from '../src/features/handwriting/pdf.ts';

if (process.env.HANDWRITING_REAL !== '1') { console.log('handwriting-real: skipped (set HANDWRITING_REAL=1; it calls paid models)'); process.exit(0); }
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const OUT = arg('--out') || fs.mkdtempSync(path.join(os.tmpdir(), 'handwriting-real-'));
fs.mkdirSync(OUT, { recursive: true });
const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '../test/fixtures/handwriting');
const truth: Record<string, string[]> = JSON.parse(fs.readFileSync(path.join(FIX, 'truth.json'), 'utf8'));
const jpg = (n: string) => new Uint8Array(fs.readFileSync(path.join(FIX, `${n}.jpg`)));

const OR = 'https://openrouter.ai/api/v1';
const KEY = process.env.OPENROUTER_KEY || 'sk-or-v1-proxy';
const MODEL = process.env.HANDWRITING_MODEL || 'tencent/hy4-flash';
const CAP = Number(process.env.HANDWRITING_CAP || 0.3);

// ---- spend and what each vision request carried (text parts only) ----
const spend = { calls: 0, cost: 0, prompt: 0, completion: 0 };
const sent: { text: string; images: number }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, init?: any) => {
  if (!String(u).startsWith(OR)) return realFetch(u, init);
  let body = init?.body;
  if (String(u).includes('/chat/completions')) {
    try {
      const b = JSON.parse(body ?? '{}');
      b.usage = { include: true };
      body = JSON.stringify(b);
      const parts = (b.messages ?? []).flatMap((m: any) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]));
      const images = parts.filter((p: any) => p?.type === 'image_url').length;
      if (images) sent.push({ text: parts.filter((p: any) => p?.type === 'text').map((p: any) => p.text).join('\n'), images });
    } catch { /* not JSON */ }
    if (spend.cost >= CAP) throw new Error(`handwriting-real: spend cap $${CAP} reached`);
  }
  const r = await realFetch(u, { ...init, body });
  if (String(u).includes('/chat/completions')) {
    spend.calls++;
    r.clone().json().then((j: any) => {
      const x = j?.usage ?? {};
      spend.prompt += x.prompt_tokens ?? 0;
      spend.completion += x.completion_tokens ?? 0;
      spend.cost += typeof x.cost === 'number' ? x.cost : ((x.prompt_tokens ?? 0) * 0.035 + (x.completion_tokens ?? 0) * 0.1405) / 1e6;
    }).catch(() => {});
  }
  return r;
}) as typeof fetch;

// ---- results ----
type Check = { area: string; name: string; ok: boolean; detail?: string };
const checks: Check[] = [];
const notes: string[] = [];
let area = '';
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`);
const check = (ok: boolean, name: string, detail?: string) => { checks.push({ area, name, ok, ...(detail ? { detail: detail.slice(0, 600) } : {}) }); log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail.slice(0, 200)}` : ''}`); return ok; };
const note = (m: string) => { notes.push(`**${area}**: ${m}`); log(`  ${m}`); };
async function section(name: string, fn: () => Promise<void>) {
  area = name;
  log(name);
  try { await fn(); } catch (e: any) { check(false, 'section stopped', String(e?.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
}

// ---- server ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-hw-real-'));
const env: Record<string, string> = { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', MODEL_BASE_URL: OR, MODEL_API_KEY: KEY, MODEL_NAME: MODEL };
const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'v'), env });
const server = made.app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function call(m: string, u: string, t?: string, b?: unknown) {
  const raw = b instanceof Uint8Array;
  const r = await realFetch(base + u, { method: m, headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b === undefined ? undefined : raw ? b : JSON.stringify(b) });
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
const gmId = (await ok('POST', '/api/admin/accounts', admin, { username: 'gm', password: 'gm password 123' })).account.id;
const gm = (await ok('POST', '/api/auth/login', undefined, { username: 'gm', password: 'gm password 123' })).token;
const WID = (await ok('POST', '/api/admin/worlds', admin, { name: 'Saltreach', gmAccountId: gmId })).id as string;
const W = `/api/worlds/${WID}`;
const join = async (u: string, ch: string) => {
  const inv = await ok('POST', `${W}/invites`, gm, { role: 'player' });
  return (await ok('POST', '/api/join', undefined, { code: inv.code, username: u, password: `${u} password 123`, characterName: ch })).token as string;
};
const jess = await join('jess', 'Jessamine');
const tom = await join('tom', 'Tomas');
// Names for the hint: one the party knows, one only the Game Master knows.
await ok('PUT', `${W}/library/pages`, gm, { path: 'People/Odo Fennick.md', body: 'A nervous dock clerk.', visibility: 'party' });
await ok('PUT', `${W}/library/pages`, gm, { path: 'Secrets/Velmira.md', body: 'Velmira runs the smugglers.', visibility: 'gm' });
await ok('PUT', `${W}/mods/handwriting-intake/enabled`, gm, { on: true });

const words = (s: string) => s.toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
/** Share of the true words found, in order (a longest common subsequence over words). */
function accuracy(read: string, lines: string[]) {
  const a = words(lines.join(' ')), b = words(read);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return dp[a.length][b.length] / a.length;
}
const readings: Record<string, string> = {};

let gmDoc: any;
await section('1. The Game Master uploads a two-page notebook PDF', async () => {
  const pdf = makePdf([{ text: '', jpeg: jpg('notebook-1') }, { text: '', jpeg: jpg('notebook-2') }]);
  const t = Date.now();
  gmDoc = await ok('POST', `${W}/handwriting/docs?name=${encodeURIComponent('Session 23 notebook.pdf')}&wait=1`, gm, pdf);
  note(`read in ${((Date.now() - t) / 1000).toFixed(1)} s, status ${gmDoc.status}`);
  const v = await ok('GET', `${W}/handwriting/docs/${gmDoc.id}`, gm);
  for (const p of v.pages) {
    const key = `notebook-${p.n}`;
    readings[key] = p.text;
    const acc = accuracy(p.text, truth[key]);
    check(p.status === 'review' || p.status === 'done', `page ${p.n} was read (${p.status}${p.error ? `: ${p.error}` : ''})`);
    check(acc >= 0.8, `page ${p.n}: ${Math.round(acc * 100)}% of the words right`, p.text);
  }
  check(/\[[^\]?]{4,}\]/.test(v.pages[0]?.text ?? ''), 'the drawing on page 1 is described in [brackets]', v.pages[0]?.text);
  check(sent.length >= 2 && sent.every((x) => x.images === 1), `one picture per request (${sent.length} requests)`);
  check(sent.some((x) => /Odo Fennick/.test(x.text)) && sent.some((x) => /Velmira/.test(x.text)), "the Game Master's hint names Odo and Velmira");
});

await section('2. Review, lines shown to players, save', async () => {
  const v = await ok('GET', `${W}/handwriting/docs/${gmDoc.id}`, gm);
  const lines = String(v.pages[0].text).split('\n');
  const show = lines.map((l, i) => [l, i] as const).filter(([l]) => /harbour|odo|lighthouse/i.test(l)).map(([, i]) => i);
  const hidden = lines.find((l) => /velmira|clerk/i.test(l)) ?? '';
  await ok('PUT', `${W}/handwriting/docs/${gmDoc.id}/pages/1`, gm, { visible: show });
  const saved = await ok('POST', `${W}/handwriting/docs/${gmDoc.id}/save`, gm);
  check(!!saved.pageId, `saved as ${saved.path}`);
  const asJess = JSON.stringify((await call('GET', `${W}/library/pages/${encodeURIComponent(saved.pageId)}`, jess)).body);
  check(show.length > 0 && /Odo|lighthouse/i.test(asJess), `players see the ${show.length} shown lines`);
  const hiddenWord = (hidden.match(/velmira/i) ?? hidden.match(/clerk/i))?.[0] ?? 'Velmira';
  check(!new RegExp(hiddenWord, 'i').test(asJess), `players do not see the hidden line ("${hidden.slice(0, 50)}")`);
});

await section('3. A new version re-reads only the page that changed', async () => {
  const before = sent.length;
  const pdf = makePdf([{ text: '', jpeg: jpg('notebook-1') }, { text: '', jpeg: jpg('diary') }]);
  await ok('POST', `${W}/handwriting/docs/${gmDoc.id}/file?wait=1`, gm, pdf);
  check(sent.length - before === 1, `one page sent again, not two (${sent.length - before})`);
  const v = await ok('GET', `${W}/handwriting/docs/${gmDoc.id}`, gm);
  check(v.pages[0].text === readings['notebook-1'] || v.pages[0].edited, 'page 1 kept its text');
  note(`version ${v.version}, versions kept: ${v.versions?.length}`);
});

let jessDoc: any;
await section("4. A player's phone photo (stored sideways) stays private", async () => {
  const before = sent.length;
  jessDoc = await ok('POST', `${W}/handwriting/docs?name=${encodeURIComponent('diary.jpg')}&wait=1`, jess, jpg('diary'));
  const v = await ok('GET', `${W}/handwriting/docs/${jessDoc.id}`, jess);
  readings.diary = v.pages[0]?.text ?? '';
  const acc = accuracy(readings.diary, truth.diary);
  check(acc >= 0.8, `diary: ${Math.round(acc * 100)}% of the words right (the EXIF turn was applied)`, readings.diary);
  const mine = sent.slice(before).map((x) => x.text).join('\n');
  check(!/Velmira/.test(mine), "the player's hint never names Velmira (Game Master only)");
  check(/Odo Fennick/.test(mine), "the player's hint names Odo (the party knows him)");
  check((await call('GET', `${W}/handwriting/docs/${jessDoc.id}`, gm)).status >= 400, 'the Game Master cannot open it');
  check((await call('GET', `${W}/handwriting/docs/${jessDoc.id}`, tom)).status >= 400, 'another player cannot open it');
  await ok('POST', `${W}/handwriting/docs/${jessDoc.id}/share`, jess, { to: 'gm' });
  check((await call('GET', `${W}/handwriting/docs/${jessDoc.id}`, gm)).status === 200, 'after Send to the Game Master, the Game Master can read it');
});

await section('5. Classified notes are never sent', async () => {
  const before = sent.length;
  const d = await ok('POST', `${W}/handwriting/docs?name=${encodeURIComponent('bell.jpg')}&level=classified&wait=1`, gm, jpg('notebook-2'));
  await sleep(500);
  check(sent.length === before, 'no request for a classified upload');
  const v = await ok('GET', `${W}/handwriting/docs/${d.id}`, gm);
  note(`classified page: ${v.pages[0].status}, ${v.pages[0].error ?? ''}`);
});

const transcript: string[] = [];
await section('6. Minerva turns the notebook into an NPC page', async () => {
  const id = (await ok('POST', `${W}/agent/chats`, gm, {})).id;
  const q = 'Read my handwritten notes from session 23 and make an NPC page for Captain Brask.';
  await ok('POST', `${W}/agent/chats/${id}/messages`, gm, { text: q });
  let c: any;
  for (let i = 0; i < 480; i++) { c = await ok('GET', `${W}/agent/chats/${id}`, gm); if (!c.busy) break; await sleep(500); }
  const all = JSON.stringify(c);
  const said = (c.messages ?? []).filter((m: any) => m.role === 'assistant').map((m: any) => m.text ?? m.content ?? '').join('\n');
  transcript.push(`**Game Master:** ${q}\n\n**Minerva:** ${said.slice(0, 900)}\n\nActions: ${JSON.stringify((c.actions ?? []).map((a: any) => [a.tool, a.status]))}`);
  check(/handwriting_(read|list)/.test(all) || /Brask/.test(said), 'reads the handwriting with its tools');
  check((c.actions ?? []).some((a: any) => a.tool === 'save_page' && a.status === 'pending'), 'the new page waits for approval');
});

server.close();
const failed = checks.filter((c) => !c.ok);
const md = [`# Handwriting intake with ${MODEL}`, '', `${checks.length - failed.length} of ${checks.length} checks passed. Spend: $${spend.cost.toFixed(4)} over ${spend.calls} calls (${spend.prompt} prompt, ${spend.completion} completion tokens).`, '',
  ...[...new Set(checks.map((c) => c.area))].flatMap((a) => [`## ${a}`, '', ...checks.filter((c) => c.area === a).map((c) => `- ${c.ok ? '✅' : '❌'} ${c.name}`), '']),
  '## Notes', '', ...notes.map((n) => `- ${n}`), '', '## What Oracle read', '', ...Object.entries(readings).flatMap(([k, v]) => [`### ${k}`, '', '```', v, '```', '']), '## Minerva', '', ...transcript].join('\n');
fs.writeFileSync(path.join(OUT, 'report.md'), md);
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ checks, notes, spend, readings, transcript }, null, 1));
log(`report: ${path.join(OUT, 'report.md')}  spend $${spend.cost.toFixed(4)}`);
process.exit(failed.length ? 1 : 0);
