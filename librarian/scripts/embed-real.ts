// Real embeddings timing on a big world: a LegendKeeper export (.lk, 700 to 1000 pages) served as a fake LegendKeeper
// API, read by the real crawl, embedded by a REAL embeddings model on OpenRouter. Measures:
//
//   fresh     a fresh world sync (crawl + embeddings), then the same world embedded again at several batch sizes
//   minor     1 page edited in LegendKeeper, then a sync
//   standard  25 pages edited, then a sync
//   major     250 pages edited and 60 new ones, then a sync
//   session   a session ends: the recap and a few notes land in the library through the API, no sync; the background
//             tick picks them up
//   first     a world synced with no embeddings model, then the first model is set (Admin > Models)
//   export    a new world from the .lk file itself (upload on the source): the GM has every page at once, then every page is
//             read through the API for its permissions, with no blocks call for documents the export already has
//
// Skipped unless EMBED_REAL=1 (it calls a paid model; a whole run is about $0.02 with bge-base). From librarian/:
//   EMBED_REAL=1 NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/embed-real.ts --lk world.lk[.gz] [--out dir]
// Flags: --model baai/bge-base-en-v1.5  --cap 0.2 (stop when the reported spend passes this many dollars)
//        --batches 32,64,128,256  --parallel 8
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';

if (process.env.EMBED_REAL !== '1') { console.log('embed-real: skipped (set EMBED_REAL=1; it calls a paid model)'); process.exit(0); }
const arg = (k: string, d = '') => { const i = process.argv.indexOf(`--${k}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = arg('out') || fs.mkdtempSync(path.join(os.tmpdir(), 'embed-real-'));
fs.mkdirSync(OUT, { recursive: true });
const LK_FILE = arg('lk');
if (!LK_FILE) { console.error('--lk <export.lk> is required'); process.exit(2); }
const OR = 'https://openrouter.ai/api/v1';
const MODEL = arg('model', 'baai/bge-base-en-v1.5');
const CAP = Number(arg('cap', '0.2'));
const BATCHES = arg('batches', '32,64,128,256').split(',').map(Number).filter((n) => n > 0);
const PARALLEL = arg('parallel', '8');
const ONLY = arg('only', '');
const runs = (s: string) => !ONLY || ONLY.split(',').includes(s);

// ---- the LegendKeeper export as a fake API ----------------------------------------------------------------------
const raw = fs.readFileSync(LK_FILE);
const exp = JSON.parse((raw[0] === 0x1f ? zlib.gunzipSync(raw) : raw).toString('utf8'));
type Res = any;
const resources: Res[] = exp.resources.map((r: Res) => ({ ...r, updatedAt: r.documents.map((d: any) => d.updatedAt).sort().pop() ?? '2026-11-01T00:00:00Z' }));
const LK_BASE = 'https://www.legendkeeper.com/api/v3/projects/embedreal';

// ProseMirror (the export) to the API's block shape (what intake/connectors/legendkeeper.ts reads).
const marks = (n: any) => Object.fromEntries((n.marks ?? []).map((m: any) => [m.type === 'strong' ? 'bold' : m.type === 'em' ? 'italic' : m.type, m.type === 'link' ? m.attrs?.href : true]));
function runsOf(list: any[] = []): any[] {
  return list.flatMap((n: any) => {
    if (n.type === 'text') return [{ text: n.text, ...marks(n) }];
    if (n.type === 'mention') return [{ mention: { resourceId: n.attrs?.id, ...(n.attrs?.documentId ? { documentId: n.attrs.documentId } : {}), ...(n.attrs?.text ? { text: n.attrs.text } : {}) } }];
    if (n.type === 'hardBreak') return [{ break: true }];
    return runsOf(n.content);
  });
}
function blocksOf(list: any[] = []): any[] {
  return list.flatMap((n: any): any[] => {
    const kids = () => blocksOf(n.content);
    switch (n.type) {
      case 'paragraph': return [{ kind: 'paragraph', content: runsOf(n.content) }];
      case 'heading': return [{ kind: 'heading', level: n.attrs?.level ?? 2, content: runsOf(n.content) }];
      case 'bulletList': case 'orderedList': case 'listItem': case 'table': case 'tableRow': case 'tableHeader': case 'tableCell': case 'blockquote': case 'taskList':
        return [{ kind: n.type, children: kids() }];
      case 'taskItem': return [{ kind: 'taskItem', content: runsOf(n.content), checked: !!n.attrs?.checked }];
      case 'rule': return [{ kind: 'divider' }];
      case 'codeBlock': return [{ kind: 'codeBlock', text: runsOf(n.content).map((x) => x.text ?? '').join('') }];
      case 'bodiedExtension': return n.attrs?.extensionKey === 'block-secret' ? [{ kind: 'secret', children: kids() }] : kids();
      case 'panel': return [{ kind: 'callout', tone: n.attrs?.panelType ?? 'note', children: kids() }];
      case 'infoboxPm': return [{ kind: 'infobox', rows: (n.content ?? []).map((r: any) => r.attrs?.value).filter(Boolean) }];
      default: return kids();
    }
  });
}
const docsOf = (r: Res) => r.documents.filter((d: any) => d.type === 'page');
let edits = 0;
/** Edit `n` resources (a sentence added to the first page) and add `fresh` new ones; returns their names. */
function changeWorld(n: number, fresh = 0): string[] {
  edits++;
  const at = new Date(Date.now() + edits * 1000).toISOString();
  const pages = resources.filter((r) => docsOf(r).length && docsOf(r)[0].content);
  const step = Math.max(1, Math.floor(pages.length / Math.max(1, n)));
  const names: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = pages[(i * step + edits * 7) % pages.length];
    const d = docsOf(r)[0];
    d.content = { ...d.content, content: [...(d.content.content ?? []), { type: 'paragraph', content: [{ type: 'text', text: `Update ${edits}: after the last session, ${r.name} changed hands and the harbour watch doubled its patrols at night.` }] }] };
    d.updatedAt = at; r.updatedAt = at; names.push(r.name);
  }
  for (let i = 0; i < fresh; i++) {
    const id = `new${edits}x${i}`;
    resources.push({ id, name: `New place ${edits}-${i}`, parentId: resources[i % 20].id, aliases: [], tags: [], isHidden: false, properties: [], pos: 'z', updatedAt: at,
      documents: [{ id: `d${id}`, name: 'Main', type: 'page', isHidden: false, pos: 'a', updatedAt: at, content: { type: 'doc', content: Array.from({ length: 6 }, (_, k) => ({ type: 'paragraph', content: [{ type: 'text', text: `New place ${edits}-${i} paragraph ${k}: a market town on the river road where salt, rope and rumours are traded, watched by a garrison that answers to nobody local.` }] })) } }] });
    names.push(`New place ${edits}-${i}`);
  }
  return names;
}
const item = (r: Res) => ({ id: r.id, name: r.name, parentId: r.parentId ?? null, tags: r.tags ?? [], aliases: r.aliases ?? [], rank: String(r.pos ?? 'a'), isHidden: !!r.isHidden, updatedAt: r.updatedAt, documents: r.documents.map((d: any) => ({ id: d.id, name: d.name, type: d.type })), hasChildren: false });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
function lk(u: URL): Response {
  const p = u.pathname.slice(new URL(LK_BASE).pathname.length);
  if (p === '/resources') {
    const start = Number(u.searchParams.get('cursor') ?? 0);
    const slice = resources.slice(start, start + 100);
    const more = start + 100 < resources.length;
    return json({ data: slice.map(item), hasMore: more, nextCursor: more ? String(start + 100) : null });
  }
  if (p === '/calendars' || /\/features$/.test(p)) return json({ data: [] });
  let m = /^\/resources\/([^/]+)\/docs\/([^/]+)\/blocks$/.exec(p);
  if (m) {
    const d = resources.find((r) => r.id === m![1])?.documents.find((x: any) => x.id === m![2]);
    return d ? json({ blocks: blocksOf(d.content?.content ?? []) }) : json({ code: 'NOT_FOUND' }, 404);
  }
  m = /^\/resources\/([^/]+)$/.exec(p);
  if (m) {
    const r = resources.find((q) => q.id === m![1]);
    if (!r) return json({ code: 'NOT_FOUND' }, 404);
    return json({ ...item(r), permissions: { MEMBER: 5, ADMIN: 3, OWNER: 3 }, ancestors: [], properties: [], documents: r.documents.map((d: any) => ({ id: d.id, name: d.name, type: d.type, isHidden: !!d.isHidden, rank: String(d.pos ?? 'a'), updatedAt: d.updatedAt })) });
  }
  return json({ code: 'NOT_FOUND' }, 404);
}

// ---- spend and request log -------------------------------------------------------------------------------------
const spend = { calls: 0, inputs: 0, tokens: 0, cost: 0, maxInFlight: 0, lk: 0 };
const sizes: number[] = [];
let inFlight = 0;
const realFetch = globalThis.fetch;
const fetchFn = (async (u: any, init?: any) => {
  const url = String(u);
  if (url.startsWith(LK_BASE)) { spend.lk++; return lk(new URL(url)); }
  if (!url.startsWith(OR)) return realFetch(u, init);
  if (spend.cost > CAP) return json({ error: { message: `test cap of $${CAP} reached` } }, 402);
  let n = 0;
  try { n = JSON.parse(init?.body ?? '{}').input?.length ?? 0; } catch { /* not JSON */ }
  inFlight++; spend.maxInFlight = Math.max(spend.maxInFlight, inFlight);
  try {
    const r = await realFetch(u, init);
    const j: any = await r.clone().json().catch(() => ({}));
    spend.calls++; spend.inputs += n; sizes.push(n);
    spend.tokens += Number(j?.usage?.prompt_tokens ?? j?.usage?.total_tokens ?? 0);
    spend.cost += Number(j?.usage?.cost ?? 0);
    return r;
  } finally { inFlight--; }
}) as typeof fetch;

// ---- the server ---------------------------------------------------------------------------------------------------
const { createApp } = await import('../src/app.ts');
const { embeddingCoverage } = await import('../src/features/search/embeddings.ts');
const env: Record<string, string> = {
  ALX_RATE_LIMIT: '0', ALX_CRAWL_RATE: '0', ALX_ADMIN_TABLE_LOGIN: '1', ALX_SEARCH_EMBED_MS: '5000',
  ALX_EMBED_PARALLEL: PARALLEL,
};
const dataDir = path.join(OUT, 'data');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const made = createApp({ dbFile: path.join(dataDir, 'librarian.db'), dataDir, fetch: fetchFn, env });
const deps: any = made.deps;
const server = made.app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = async (method: string, p: string, token: string | null, body?: unknown) => {
  const r = await realFetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let j: any = t; try { j = JSON.parse(t); } catch { /* text */ }
  if (r.status >= 300) throw new Error(`${method} ${p} -> ${r.status} ${t.slice(0, 300)}`);
  return j;
};
const setup = await call('POST', '/api/setup', null, { username: 'wizard', password: 'correct horse battery' });
const T = setup.token as string;
const setModel = async (batch?: number) => {
  if (batch) deps.env.ALX_EMBED_BATCH = String(batch);
  await call('PUT', '/api/admin/models', T, { jobs: { extra: { baseUrl: OR, apiKey: 'sk-or-v1-proxy', model: MODEL, enabled: true } } });
};

async function newWorld(name: string) {
  const w = await call('POST', '/api/admin/worlds', T, { name, gmAccountId: setup.account.id });
  const src = await call('POST', `/api/admin/worlds/${w.id}/sources`, T, { kind: 'legendkeeper-api', name: 'BloodEarth', config: { apiUrl: LK_BASE, apiKey: 'lk_embedreal_key_1234567890' }, defaultVisibility: 'party' });
  sourceOf.set(w.id, src.id);
  return w.id as string;
}
const sourceOf = new Map<string, string>();
const tiers = async (w: string) => (await call('GET', `/api/admin/connections/tiers/world/${w}`, T))[0];
/** "Fetch everything" at the most LegendKeeper allows (160 calls a minute), then wait until every page is read. */
async function readAll(w: string, maxMs = 30 * 60_000) {
  await call('PATCH', `/api/admin/connections/tiers/${sourceOf.get(w)}`, T, { fetchAll: true, budget: Number(arg('lkbudget', '160')) });
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < maxMs) {
    const t = await tiers(w);
    const line = JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), read: t?.read ?? t?.counts?.full, pages: t?.pages ?? t?.counts?.total, waiting: t?.waiting, embedPending: pending(w).pending, embedReqs: spend.calls });
    if (line !== last && (Date.now() - t0) % 30_000 < 1000) { console.log(line); last = line; }
    if (t?.waitingAll === 0) return Date.now() - t0;
    await sleep(1000);
  }
  throw new Error('pages not all read');
}
const pending = (w: string) => embeddingCoverage(deps, w).progress;
async function crawl(w: string, full = false) {
  const s = await call('POST', `/api/admin/worlds/${w}/crawl`, T, full ? { full: true } : {});
  for (;;) { const c = await call('GET', `/api/admin/crawls/${s.id}`, T); if (c.status !== 'running') return c; await sleep(250); }
}
async function untilEmbedded(w: string, maxMs = 15 * 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) { const p = pending(w); if (p.eligible > 0 && p.pending === 0 && !deps.jobs.running('index-build', w)) return Date.now() - t0; await sleep(200); }
  throw new Error(`not embedded after ${maxMs} ms: ${JSON.stringify(pending(w))}`);
}
const results: any[] = [];
/** Request sizes as "inputs x count", e.g. { "1": 30, "64": 12 }. */
const hist = (xs: number[]) => xs.reduce((m: Record<string, number>, n) => { m[n] = (m[n] ?? 0) + 1; return m; }, {});
const measure = async (label: string, fn: () => Promise<unknown>, extra: Record<string, unknown> = {}) => {
  const s0 = { ...spend }; spend.maxInFlight = 0;
  const t0 = Date.now();
  const z0 = sizes.length;
  const out = await fn();
  const row = { label, seconds: Math.round((Date.now() - t0) / 100) / 10, requests: spend.calls - s0.calls, inputs: spend.inputs - s0.inputs, tokens: spend.tokens - s0.tokens, cost: Math.round((spend.cost - s0.cost) * 1e6) / 1e6, maxInFlight: spend.maxInFlight, ...extra, ...(out && typeof out === 'object' ? out : {}), requestSizes: hist(sizes.slice(z0)) };
  results.push(row);
  console.log(JSON.stringify(row));
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ model: MODEL, results, spend }, null, 2));
  return row;
};

try {
  await setModel(64);
  const w = await newWorld('BloodEarth');
  let fresh0 = 0;
  const t0fresh = () => fresh0;
  if (runs('fresh')) {
    fresh0 = Date.now();
    await measure('fresh world sync (crawl + embeddings), batch 64', async () => {
      const lk0 = spend.lk;
      const c = await crawl(w, true);
      const crawlS = Math.round((Date.now() - t0fresh()) / 100) / 10;
      const readMs = await readAll(w);
      const t = Date.now();
      await untilEmbedded(w);
      const p = pending(w);
      return { crawlStatus: c.status, crawlS, readAllS: Math.round(readMs / 100) / 10, embeddedAfterReadS: Math.round((Date.now() - t) / 100) / 10, lkCalls: spend.lk - lk0, copies: p.eligible, pages: embeddingCoverage(deps, w).pages.eligible, chunks: embeddingCoverage(deps, w).chunks };
    });
    for (const b of BATCHES) {
      deps.env.ALX_EMBED_BATCH = String(b);
      await measure(`re-embed whole world, batch ${b}`, async () => {
        await call('POST', `/api/admin/embeddings/${w}/reembed`, T);
        await untilEmbedded(w);
        return { chunks: embeddingCoverage(deps, w).chunks };
      }, { batch: b });
    }
    deps.env.ALX_EMBED_BATCH = '64';
  }
  const update = async (label: string, n: number, fresh = 0) => measure(label, async () => {
    const names = changeWorld(n, fresh);
    const lk0 = spend.lk;
    const c = await crawl(w);
    const readMs = await readAll(w);
    await untilEmbedded(w);
    return { crawlStatus: c.status, readS: Math.round(readMs / 100) / 10, lkCalls: spend.lk - lk0, changed: n, added: fresh, edited: names.length };
  });
  if (runs('minor')) await update('minor update: 1 page edited, sync', 1);
  if (runs('standard')) await update('standard update: 25 pages edited, sync', 25);
  if (runs('major')) await update('major update: 250 pages edited + 60 new, sync', 250, 60);
  if (runs('session')) {
    // What an approved session hand-off writes: the recap page, the campaign status, and three people the party met.
    await measure('session ends: recap + status + 3 notes saved, background tick embeds them', async () => {
      const put = (p: string, md: string) => call('PUT', `/api/worlds/${w}/library/pages`, T, { path: p, visibility: 'party', markdown: md });
      const lorem = (s: string) => Array.from({ length: 8 }, (_, i) => `${s} ${i + 1}: the party crossed the salt flats, bargained with the ferryman, and left the harbour before the watch changed.`).join('\n\n');
      await put('Sessions/Session 12 recap', `# Session 12 recap\n\n${lorem('Scene')}`);
      await put('Minerva/Campaign status', `# Campaign status\n\n${lorem('Thread')}`);
      for (const n of ['Ferryman Oda', 'Watch captain Ren', 'Salt merchant Ivo']) await put(`People/${n}`, `# ${n}\n\n${lorem(n)}`);
      return { tickEveryS: Number(env.ALX_SEARCH_EMBED_MS) / 1000, waitedS: Math.round((await untilEmbedded(w)) / 100) / 10 };
    });
  }
  if (runs('export')) {
    const w3 = await newWorld('BloodEarth (from the export)');
    const sid = sourceOf.get(w3)!;
    await call('PATCH', `/api/admin/connections/tiers/${sid}`, T, { budget: Number(arg('lkbudget', '160')) });
    let gmAt = 0;
    await measure('world from its .lk export: upload, GM has every page', async () => {
      const lk0 = spend.lk;
      const r = await realFetch(`${base}/api/admin/connections/tiers/${sid}/lk-export`, { method: 'POST', headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/octet-stream' }, body: raw });
      const j: any = await r.json();
      if (!r.ok) throw new Error(`upload -> ${r.status} ${JSON.stringify(j)}`);
      gmAt = Date.now();
      const gmPages = Number(deps.db.prepare("SELECT count(*) AS n FROM pages WHERE world_id = ? AND depth <> 'index'").get(w3).n);
      const partyPages = Number(deps.db.prepare("SELECT count(*) AS n FROM pages WHERE world_id = ? AND visibility = 'party'").get(w3).n);
      return { pages: j.pages, gmPages, partyPages, lkCalls: spend.lk - lk0 };
    });
    await measure('world from its .lk export: every page checked through the API (players get them)', async () => {
      const lk0 = spend.lk;
      const readMs = await readAll(w3);
      await untilEmbedded(w3);
      const partyPages = Number(deps.db.prepare("SELECT count(*) AS n FROM pages WHERE world_id = ? AND visibility = 'party'").get(w3).n);
      return { readAllS: Math.round(readMs / 100) / 10, sinceUploadS: Math.round((Date.now() - gmAt) / 100) / 10, lkCalls: spend.lk - lk0, partyPages };
    });
  }
  if (runs('first')) {
    await call('PUT', '/api/admin/models', T, { jobs: { extra: { enabled: false } } });
    const w2 = await newWorld('BloodEarth (no model yet)');
    await crawl(w2, true);
    await readAll(w2);
    await measure('first embeddings model set on a synced world', async () => {
      await setModel(64);
      await untilEmbedded(w2);
      return { copies: pending(w2).eligible, chunks: embeddingCoverage(deps, w2).chunks, bulkJob: deps.jobs.list().some((j: any) => j.kind === 'index-build' && j.worldId === w2) };
    });
    // The same whole world again at each batch size, a second time, to see how much the timings vary.
    for (const b of BATCHES) {
      deps.env.ALX_EMBED_BATCH = String(b);
      await measure(`re-embed whole world again, batch ${b}`, async () => {
        await call('POST', `/api/admin/embeddings/${w2}/reembed`, T);
        await untilEmbedded(w2);
        return { chunks: embeddingCoverage(deps, w2).chunks };
      }, { batch: b });
    }
  }
} catch (e: any) {
  console.error('embed-real failed:', e?.message ?? e);
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ model: MODEL, results, spend }, null, 2));
  console.log(`spend: ${spend.calls} requests, ${spend.inputs} inputs, ${spend.tokens} tokens, $${spend.cost.toFixed(5)}. Results: ${OUT}/results.json`);
  server.close();
  process.exit();
}
