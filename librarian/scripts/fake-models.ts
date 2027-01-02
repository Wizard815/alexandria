// A fake OpenAI-compatible models server for demos and tests. Deterministic,
// no dependencies beyond node:http. See docs/MODELS.md.
//
//   node --experimental-strip-types librarian/scripts/fake-models.ts --port 8300
//
// Point any job at http://127.0.0.1:8300/v1 (any key, any model name), or add
// it once in Admin → Models as an Argos provider and press Discover: it answers
// GET /v1/models the way Argos does (status, modalities, capabilities, context),
// plus /v1/audio/voices and /v1/rerank. It also answers Argos's own endpoints, in
// Argos's shapes: GET /api/pool (the pool router's cards and models; with
// `router: 'group'` it answers { enabled: false } like Argos does), GET /api/models/modes, GET /running, and
// POST /api/models/unload/{model} (the model reads "unloaded" until the next request to it).
// In tests: const f = await startFakeModels(0); ... f.baseUrl ... await f.close();
import http from 'node:http';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export interface FakeRequest { method: string; path: string; authorization: string | undefined; body: any }
/** Declared VRAM in GiB per model, as the pool router would plan with it. Realistic for a 64 GB box; null leaves a model undeclared. */
export const FAKE_VRAM: Record<string, number | null> = { 'fake-chat': 24, 'fake-audit': 5, 'fake-whisper': 3.5, 'fake-kokoro': 0.9, 'fake-embed': 1.5, 'fake-rerank': 1.5 };
const FAKE_CARDS = [{ id: '0', cap: 32, models: ['fake-chat'] }, { id: '1', cap: 32, models: ['fake-audit', 'fake-whisper', 'fake-kokoro', 'fake-embed', 'fake-rerank'] }];

export interface FakeModels {
  port: number;
  /** http://127.0.0.1:<port>/v1 */
  baseUrl: string;
  /** Every request seen, newest last (the audio upload is not kept, only its size). */
  requests: FakeRequest[];
  /** Model ids that are loaded right now (unloading and later requests change it). */
  loaded: () => string[];
  close: () => Promise<void>;
}

export const VOICES = ['af_heart', 'af_bella', 'bm_george', 'bf_emma'];

interface FakeModelSpec { id: string; description: string; inMods: string[]; outMods: string[]; tools?: boolean; reranker?: boolean; ctx?: number }
// Shaped like Argos's GET /v1/models: status, architecture, capabilities, context_length.
const SPECS: FakeModelSpec[] = [
  { id: 'fake-chat', description: 'Main chat model with tool calling', inMods: ['text'], outMods: ['text'], tools: true, ctx: 32768 },
  { id: 'fake-audit', description: 'Small auditor model for routing and spoiler checks', inMods: ['text'], outMods: ['text'], ctx: 8192 },
  { id: 'fake-whisper', description: 'Speech to text', inMods: ['audio'], outMods: ['text'] },
  { id: 'fake-kokoro', description: 'Text to speech', inMods: ['text'], outMods: ['audio'] },
  { id: 'fake-embed', description: 'Text embeddings', inMods: ['text'], outMods: ['text'], ctx: 8192 },
  { id: 'fake-rerank', description: 'Reranker for search results', inMods: ['text'], outMods: ['text'], reranker: true, ctx: 8192 },
];

function modelRecord(m: FakeModelSpec, status: string) {
  const caps: Record<string, unknown> = {};
  if (m.tools) caps.function_calling = true;
  if (m.reranker) caps.reranker = true;
  if (m.inMods.includes('image')) caps.vision = true;
  if (m.inMods.includes('audio') && m.outMods.includes('text')) caps.audio_transcriptions = true;
  if (m.inMods.includes('text') && m.outMods.includes('audio')) caps.audio_speech = true;
  return {
    id: m.id, object: 'model', created: 0, owned_by: 'argos', name: m.id, description: m.description,
    status: { value: status },
    architecture: { input_modalities: m.inMods, output_modalities: m.outMods, modality: `${m.inMods.join('+')}->${m.outMods.join('+')}` },
    ...(Object.keys(caps).length ? { capabilities: caps } : {}),
    ...(m.tools ? { supported_parameters: ['tools', 'tool_choice'] } : {}),
    ...(m.ctx ? { context_length: m.ctx, context_window: m.ctx } : {}),
  };
}

/** A relevance score from shared words: enough for tests to see a reorder. */
export function fakeRelevance(query: string, doc: string): number {
  const q = new Set(query.toLowerCase().match(/[a-z0-9']+/g) ?? []);
  const w = doc.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  if (!q.size || !w.length) return 0;
  let n = 0;
  for (const x of w) if (q.has(x)) n++;
  return +(n / Math.sqrt(w.length)).toFixed(4);
}

function text(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p: any) => (typeof p === 'string' ? p : p?.text ?? '')).join(' ');
  return '';
}

function firstSentence(s: string): string {
  const t = s.trim();
  const m = t.match(/^[\s\S]*?[.!?](?=\s|$)/);
  return (m ? m[0] : t.split('\n')[0]).trim();
}

function chatReply(body: any): { content: string | null; tool_calls?: any[]; finish: string } {
  const messages: any[] = Array.isArray(body?.messages) ? body.messages : [];
  const last = messages[messages.length - 1];
  const lastUser = [...messages].reverse().find((m) => m?.role === 'user');
  const rawUser = text(lastUser?.content);
  // The agent puts a <context> block in front of the question; the question is what follows it.
  const userText = rawUser.replace(/^<context>[\s\S]*?<\/context>\s*/, '');
  const agentContext = rawUser.match(/^<context>([\s\S]*?)<\/context>/)?.[1] ?? '';

  // Handwriting intake (features/handwriting): a page read "like a vision model would", with a drawing and a word it could not read.
  if (/^You transcribe handwritten notes/.test(text(messages[0]?.content))) {
    const n = Number(/Page (\d+) of/.exec(rawUser)?.[1] ?? 1);
    const pages = [
      'Session 23, the harbour\nMet Odo Fennick at the quay, nervous as ever\nHe says the lighthouse lamp went dark a month ago\n[drawing: a tall tower on a cliff, with an arrow to a cave]\nVelmira pays the clerk to forget three cargoes [?]',
      'Loot\n- 40 gp from the crates\n- a brass key, marked with a gull\nCaptain Brask wants a word tomorrow\nAsk Old Hennet about the blue light under the bay',
      'Things to remember\nThe ferry leaves at dawn\nJessamine owes Tomas 5 sp\nThe password is "salt and [?]"',
    ];
    // A one-page "diary" gets the third page, so the player's notes look like their own.
    return { content: /Page 1 of 1 of "[^"]*diary/i.test(rawUser) ? pages[2] : pages[(n - 1) % pages.length], finish: 'stop' };
  }
  // Pictures in a chat (features/agent/pictures.ts): the Oracle describes a picture for a chat model that cannot see.
  if (/^You describe pictures/.test(text(messages[0]?.content))) {
    return { content: 'A handwritten notebook page titled "Session 23 - the harbour". Lines: "Met Odo Fennick at the quay, nervous"; "Lighthouse lamp went dark a month ago"; "Velmira pays the clerk to forget cargoes"; "Captain Brask wants a word tomorrow".', finish: 'stop' };
  }
  // A tool call when the last message is the user's and it names one of the tools.
  const tools: any[] = Array.isArray(body?.tools) ? body.tools : [];
  // Lines like `FAKE_CALL add_combatant {"name":"Goblin","hp":7}` in the user's message make the fake call those tools with those arguments (a script for demos and tests).
  if (last?.role === 'user' && tools.length) {
    const calls = [...userText.matchAll(/^FAKE_CALL\s+([\w-]+)(?:\s+(\{.*\}))?\s*$/gm)];
    if (calls.length) return { content: null, finish: 'tool_calls', tool_calls: calls.map((c, i) => ({ id: `call_fake_${i + 1}`, type: 'function', function: { name: c[1], arguments: c[2] ?? '{}' } })) };
  }
  if (last?.role === 'user' && tools.length) {
    const hit = tools.map((t) => t?.function?.name as string).filter(Boolean).find((n) => userText.includes(n));
    if (hit) return { content: null, finish: 'tool_calls', tool_calls: [{ id: 'call_fake_1', type: 'function', function: { name: hit, arguments: '{}' } }] };
  }

  if (body?.response_format?.type === 'json_object' || (body?.response_format?.type === 'json_schema' && /story bible/i.test(messages.filter((m) => m?.role === 'system').map((m) => text(m.content)).join('\n')))) {
    const sys = messages.filter((m) => m?.role === 'system').map((m) => text(m.content)).join('\n');
    const m = sys.match(/^FAKE_JSON:\s*(\{.*\})\s*$/m);
    let out = '{}';
    // The story bible: a fact for each sentence of the page, about the first name in it (a [[link]] or a capitalised phrase), else the page title.
    if (!m && /story bible/i.test(sys)) {
      const title = /^Page: (.*)$/m.exec(userText)?.[1]?.trim() ?? 'Page';
      const body = userText.split('\n').slice(1).join('\n').replace(/^>\s?(\[![^\]]*\][^\n]*)?/gm, '').replace(/^#+\s.*$/gm, '').replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1');
      const kindOf = (s: string) => /\b(town|harbour|harbor|lighthouse|bay|coast|ferry|river|hall|cellar|tavern)\b/i.test(s) ? 'place' : /\b(council|guild|faction|order|crew|cult)\b/i.test(s) ? 'faction' : /\b(queen|king|captain|sorcerer|keeper|villain|she|he)\b/i.test(s) ? 'person' : /\b(lantern|sword|ring|crown|amulet)\b/i.test(s) ? 'item' : 'lore';
      const links = [...userText.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((x) => x[1]);
      const facts = body.split(/(?<=[.!?])\s+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter((x) => x.length > 20).slice(0, 8)
        .map((fact) => ({ subject: links.find((n) => fact.includes(n)) ?? title, kind: kindOf(fact), fact }));
      return { content: JSON.stringify({ facts }), finish: 'stop' };
    }
    // What could be shared (features/locks): every note that names a player and is not a warning to the Game Master.
    if (!m && /last check before a secret gets out/.test(sys)) return { content: JSON.stringify({ worst: '', reason: 'They lived it.', stop: /enemy/i.test(userText) }), finish: 'stop' };
    if (!m && /hidden notes that a player may read/.test(sys)) {
      const who = [...userText.matchAll(/^(P\d+): (.+?)(?: \(also called .*\))?$/gm)];
      const items = [...userText.matchAll(/^Item (\d+): (.*)\n"""\n([\s\S]*?)\n"""/gm)].map(([, n, head, words]) => {
        const players = who.filter(([, , name]) => `${head} ${words}`.includes(name)).map(([, id]) => id);
        return { n: Number(n), problem: '', share: players.length > 0 && !/must not|later/i.test(words), players, why: 'It is their own memory, and nothing in it is still to come.' };
      });
      return { content: JSON.stringify({ items }), finish: 'stop' };
    }
    // Sculpting: fill every blank field the request lists, so the whole flow works without a real model.
    if (!m && /fill blank fields of the template/.test(sys)) {
      try {
        const req = JSON.parse(rawUser);
        const name = String(req.filled?.name ?? 'Someone');
        const o: Record<string, unknown> = {};
        for (const f of req.blank ?? []) {
          o[f.key] = f.type === 'statblock' ? { name, size: 'Medium', type: 'humanoid', alignment: 'neutral', cr: 1, xp: 200, ac: 13, hp: 27, hitDice: '5d8+5', speed: { walk: '30 ft.' }, abilities: { str: 10, dex: 14, con: 12, int: 10, wis: 10, cha: 10 }, traits: [], actions: [{ name: 'Shortsword', text: 'Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) piercing damage.' }] }
            : f.type === 'select' ? (f.options?.[0] ?? '') : f.type === 'number' ? 3 : f.type === 'list' ? ['First thing', 'Second thing'] : `${f.label}: a made-up detail for ${name}.`;
        }
        out = JSON.stringify(o);
      } catch { out = '{}'; }
    }
    if (m) { try { out = JSON.stringify(JSON.parse(m[1])); } catch { out = '{}'; } }
    return { content: out, finish: 'stop' };
  }

  const all = messages.map((m) => text(m?.content)).join('\n');
  const ctx = all.match(/Context:\s*([\s\S]*)/);
  const lib = agentContext.match(/^- \[([^\]]+)\] \([^)]*\): (.+)$/m);
  const ctxLine = lib ? `[${lib[1]}] ${lib[2]}` : ctx ? firstSentence(ctx[1]) : '';
  const said = userText.replace(/\s+/g, ' ').trim().slice(0, 80);
  let reply = `You said: "${said}".`;
  if (ctxLine) reply += ` From the context: ${ctxLine}`;
  return { content: reply, finish: 'stop' };
}

/** Pull the uploaded file and the other form fields out of a multipart body. */
function multipart(buf: Buffer, contentType: string): { file: Buffer | null; fields: Record<string, string> } {
  const b = contentType.match(/boundary=("?)([^";]+)\1/);
  const out = { file: null as Buffer | null, fields: {} as Record<string, string> };
  if (!b) return out;
  const delim = Buffer.from('--' + b[2]);
  let pos = buf.indexOf(delim);
  while (pos >= 0) {
    const next = buf.indexOf(delim, pos + delim.length);
    if (next < 0) break;
    const part = buf.subarray(pos + delim.length + 2, next - 2); // drop the CRLF after the boundary and before the next
    const hEnd = part.indexOf('\r\n\r\n');
    if (hEnd > 0) {
      const head = part.subarray(0, hEnd).toString('latin1');
      const data = part.subarray(hEnd + 4);
      const name = head.match(/name="([^"]*)"/)?.[1] ?? '';
      if (/filename=/.test(head)) { if (name === 'file') out.file = data; } else out.fields[name] = data.toString('utf8');
    }
    pos = next;
  }
  return out;
}

function transcript(file: Buffer | null) {
  // The marker may follow a real audio header (the librarian checks for one).
  const at = file ? file.indexOf('FAKE:', 0, 'latin1') : -1;
  // A real audio file carries its words in its title and ends them with `;;END` (the bytes after it are audio).
  const raw = file && at >= 0 ? file.subarray(at + 5).toString('utf8').replace(/\u0000/g, '').split(';;END')[0].trim() : '';
  const tokens = raw ? raw.split(/\s+/) : [];
  if (!tokens.length) {
    return { text: '(inaudible)', language: 'en', duration: 1, segments: [{ id: 0, start: 0, end: 1, text: '(inaudible)', avg_logprob: -1.5, no_speech_prob: 0.8, words: [{ word: '(inaudible)', start: 0, end: 1, probability: 0.2 }] }] };
  }
  const STEP = 0.4;
  const words = tokens.map((t, i) => {
    const m = t.match(/^(.*)\|p=([0-9.]+)$/);
    const word = m ? m[1] : t;
    return { word, start: +(i * STEP).toFixed(2), end: +((i + 1) * STEP).toFixed(2), probability: m ? Math.min(1, Math.max(0, Number(m[2]) || 0)) : 0.95 };
  });
  // A segment ends after a word that ends in . ! or ?
  const segments: any[] = [];
  let cur: typeof words = [];
  const flush = () => {
    if (!cur.length) return;
    const p = cur.reduce((s, w) => s + w.probability, 0) / cur.length;
    segments.push({ id: segments.length, start: cur[0].start, end: cur[cur.length - 1].end, text: ' ' + cur.map((w) => w.word).join(' '), avg_logprob: +Math.log(Math.max(p, 0.01)).toFixed(3), no_speech_prob: 0.01, words: cur });
    cur = [];
  };
  for (const w of words) { cur.push(w); if (/[.!?]$/.test(w.word)) flush(); }
  flush();
  return { text: words.map((w) => w.word).join(' '), language: 'en', duration: +(words.length * STEP).toFixed(2), segments, words };
}

/** A 0.3 s, 440 Hz tone as a 16-bit mono WAV. */
export function toneWav(seconds = 0.3, rate = 22050, hz = 440): Buffer {
  const n = Math.floor(rate * seconds);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 8000), 44 + i * 2);
  return b;
}

const STOP = new Set('the and for with that this from have has had was were are but not you your they them their there then than into over under about after before when what which who whom will would could should can may might must been being its his her she him our out all any one two too very also just only some such more most other each both few many much own same than these those while where here how why did does done get got let make made say said see seen use used'.split(' '));

/**
 * 64 floats for a text, a bag of words: each word (lower case, 3+ letters, no filler words) adds or subtracts
 * a hashed amount on a few of the 64 dimensions, then the vector is made unit length. The same text always gives
 * the same vector, and texts that share distinctive words come out close, so the demo shows sensible connections.
 */
export function fakeEmbedding(s: string): number[] {
  const v = new Array<number>(64).fill(0);
  const words = (String(s).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP.has(w));
  for (const w of words) {
    // A light stem so "captains" and "captain", "darkened" and "darken" meet.
    const stem = w.replace(/(ing|ed|es|s)$/, '');
    const h = createHash('sha256').update(stem.length >= 3 ? stem : w).digest();
    for (let k = 0; k < 3; k++) v[h[k * 2] % 64] += h[k * 2 + 1] & 1 ? 1 : -1;
  }
  const norm = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
  // No usable words (a symbol, a number): fall back to a hash of the text so the vector is still stable and unit length.
  if (!norm) {
    const bytes: number[] = [];
    for (let i = 0; bytes.length < 64; i++) bytes.push(...createHash('sha256').update(`${i}:${s}`).digest());
    const u = bytes.slice(0, 64).map((x) => x / 127.5 - 1);
    const n = Math.sqrt(u.reduce((a, x) => a + x * x, 0)) || 1;
    return u.map((x) => +(x / n).toFixed(6));
  }
  return v.map((x) => +(x / norm).toFixed(6));
}

/** Made-up web results for a query (example.org only): what the fake search engines answer. */
export function fakeWebResults(q: string): { title: string; url: string; content: string }[] {
  const slug = q.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'search';
  return [
    { title: `${q}: an overview`, url: `https://example.org/wiki/${slug}`, content: `A made-up overview of ${q}: a harbour, narrow lanes and an old shrine on the hill.` },
    { title: `The history of ${q}`, url: `https://example.org/history/${slug}`, content: `A made-up history of ${q}: a trading port since the old days, known for its festival.` },
  ];
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

export function startFakeModels(port = 8300, host = '127.0.0.1', opts: { tokenDelayMs?: number; /** Require this Bearer key (401 otherwise), like Argos with apiKeys set. */ apiKey?: string; /** Model ids reported as unloaded. */ unloaded?: string[]; /** Which Argos router GET /api/pool reports (default pool). */ router?: 'pool' | 'group'; /** Override FAKE_VRAM (null = undeclared). */ vram?: Record<string, number | null>; /** Milliseconds every model request takes (for parallelism tests). */ delayMs?: number } = {}): Promise<FakeModels> {
  const requests: FakeRequest[] = [];
  const unloaded = new Set(opts.unloaded ?? []);
  const pinnedOff = new Set(opts.unloaded ?? []); // reported unloaded for good; only a model unloaded through the API comes back on a request
  const vram = { ...FAKE_VRAM, ...(opts.vram ?? {}) };
  const specIds = new Set(SPECS.map((m) => m.id));
  const server = http.createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0].replace(/\/+$/, '');
    const send = (status: number, body: unknown, type = 'application/json') => {
      const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': data.length });
      res.end(data);
    };
    try {
      const raw = await readBody(req);
      const ct = String(req.headers['content-type'] ?? '');
      let body: any = null;
      let up: ReturnType<typeof multipart> | null = null;
      if (ct.includes('multipart/form-data')) up = multipart(raw, ct);
      else if (raw.length) { try { body = JSON.parse(raw.toString('utf8')); } catch { body = null; } }
      requests.push({ method: req.method ?? 'GET', path, authorization: req.headers.authorization, body: up ? { ...up.fields, fileBytes: up.file?.length ?? 0 } : body });

      if (opts.apiKey && req.headers.authorization !== `Bearer ${opts.apiKey}`) return send(401, { error: { message: 'invalid or missing API key' } });
      if (req.method === 'GET' && path === '/v1/models') {
        return send(200, { object: 'list', data: SPECS.map((m) => modelRecord(m, unloaded.has(m.id) ? 'unloaded' : 'loaded')) });
      }
      if (req.method === 'GET' && path === '/api/pool') {
        if (opts.router === 'group') return send(200, { router: 'group', enabled: false });
        const loadedIds = SPECS.map((m) => m.id).filter((id) => !unloaded.has(id));
        const sizeOf = (id: string) => vram[id] ?? 0;
        const cards = FAKE_CARDS.map((c) => {
          const here = c.models.filter((id) => loadedIds.includes(id));
          const used = +here.reduce((a, id) => a + sizeOf(id), 0).toFixed(2);
          return { id: c.id, cap_gib: c.cap, used_gib: used, free_gib: +(c.cap - used).toFixed(2), models: here };
        });
        const models = SPECS.map((m) => {
          const on = loadedIds.includes(m.id);
          const card = FAKE_CARDS.find((c) => c.models.includes(m.id));
          return { id: m.id, state: on ? 'ready' : 'stopped', size_gib: sizeOf(m.id), size_known: sizeOf(m.id) > 0, cards: on && card ? [card.id] : [], in_flight: 0, persistent: m.id === 'fake-whisper', protected: false, ...(on ? { load_seconds: 4.2 } : {}) };
        });
        return send(200, { router: 'pool', enabled: true, placement: true, budget_gib: 64, protect_seconds: 600, cards, models, queue: [], swaps: [] });
      }
      if (req.method === 'GET' && path === '/api/models/modes') return send(200, { ok: true, modes: {}, valid: ['standard'], enabled: false }); // how Argos is told apart
      if (req.method === 'GET' && path === '/running') {
        const running = SPECS.filter((m) => !unloaded.has(m.id)).map((m) => ({ model: m.id, state: 'ready', cmd: `fake-server --model ${m.id}`, proxy: '', ttl: 0, name: m.id, description: m.description }));
        return send(200, { running });
      }
      if (req.method === 'POST' && path.startsWith('/api/models/unload/')) {
        const id = decodeURIComponent(path.slice('/api/models/unload/'.length));
        if (!specIds.has(id)) return send(404, 'model not found', 'text/plain');
        unloaded.add(id);
        return send(200, 'OK', 'text/plain');
      }
      // A request to a model loads it again, as Argos does.
      if (req.method === 'POST' && typeof body?.model === 'string' && specIds.has(body.model) && !pinnedOff.has(body.model)) unloaded.delete(body.model);
      else if (req.method === 'POST' && up?.fields.model && specIds.has(up.fields.model) && !pinnedOff.has(up.fields.model)) unloaded.delete(up.fields.model);
      if (opts.delayMs && req.method === 'POST' && path.startsWith('/v1/')) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (req.method === 'GET' && path === '/v1/audio/voices') {
        return send(200, { voices: VOICES });
      }
      if (req.method === 'POST' && path === '/v1/rerank') {
        const docs: unknown[] = Array.isArray(body?.documents) ? body.documents : [];
        // Raw logits like llama.cpp's /rerank (a cross-encoder): a shared word or two is far below a match.
        const scored = docs.map((x, index) => ({ index, relevance_score: +(8 * fakeRelevance(String(body?.query ?? ''), typeof x === 'string' ? x : String((x as any)?.text ?? '')) - 6).toFixed(4) }));
        scored.sort((a, b) => b.relevance_score - a.relevance_score || a.index - b.index);
        return send(200, { model: body?.model ?? 'fake-rerank', results: scored.slice(0, Number(body?.top_n) > 0 ? Number(body.top_n) : scored.length), usage: { total_tokens: 1 } });
      }
      // A SearXNG instance's JSON search (GET /search?q=...&format=json), for web research: two made-up results on example.org.
      if (req.method === 'GET' && (path === '/search' || path === '/v1/search')) {
        const q = new URL(req.url ?? '/', 'http://fake').searchParams.get('q') ?? '';
        return send(200, { query: q, results: fakeWebResults(q).map((x) => ({ title: x.title, url: x.url, content: x.content, engine: 'fake' })) });
      }
      // OpenRouter's web plugin (plugins: [{id: 'web'}]): a short answer with url_citation annotations.
      if (req.method === 'POST' && path === '/v1/chat/completions' && Array.isArray(body?.plugins) && body.plugins.some((p: any) => p?.id === 'web')) {
        const q = text(body.messages?.[body.messages.length - 1]?.content);
        const hits = fakeWebResults(q);
        return send(200, { id: 'chatcmpl-fake-web', object: 'chat.completion', model: body.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: `What the web says about ${q}.`, annotations: hits.map((x) => ({ type: 'url_citation', url_citation: { url: x.url, title: x.title, content: x.content } })) } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } });
      }
      if (req.method === 'POST' && path === '/v1/chat/completions') {
        const r = chatReply(body);
        const message: any = { role: 'assistant', content: r.content };
        if (r.tool_calls) message.tool_calls = r.tool_calls;
        const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
        if (body?.stream) {
          // OpenAI-shaped chunks: a role chunk, content a few words at a time, tool calls as an
          // id and name first and the arguments in pieces, a finish chunk, a usage chunk when asked, [DONE].
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          const model = body.model ?? 'fake-chat';
          const send1 = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', created: 0, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
          const delay = opts.tokenDelayMs ?? (Number(process.env.FAKE_TOKEN_DELAY_MS) || 0);
          const pause = () => (delay ? new Promise((r) => setTimeout(r, delay)) : Promise.resolve());
          send1({ role: 'assistant', content: r.tool_calls ? null : '' });
          if (r.tool_calls) {
            for (const [index, t] of r.tool_calls.entries()) {
              const args: string = t.function.arguments ?? '';
              const cut = Math.ceil(args.length / 2);
              send1({ tool_calls: [{ index, id: t.id, type: 'function', function: { name: t.function.name, arguments: '' } }] });
              await pause();
              for (const part of [args.slice(0, cut), args.slice(cut)]) if (part) { send1({ tool_calls: [{ index, function: { arguments: part } }] }); await pause(); }
            }
          } else {
            for (const w of (r.content ?? '').match(/\S+\s*/g) ?? []) { send1({ content: w }); await pause(); }
          }
          send1({}, r.finish);
          if (body.stream_options?.include_usage) res.write(`data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', created: 0, model, choices: [], usage })}\n\n`);
          return res.end('data: [DONE]\n\n');
        }
        return send(200, { id: 'chatcmpl-fake', object: 'chat.completion', created: 0, model: body?.model ?? 'fake-chat', choices: [{ index: 0, message, finish_reason: r.finish }], usage });
      }
      if (req.method === 'POST' && path === '/v1/audio/transcriptions') {
        return send(200, transcript(up?.file ?? null));
      }
      if (req.method === 'POST' && path === '/v1/audio/speech') {
        return send(200, toneWav(), 'audio/wav');
      }
      if (req.method === 'POST' && path === '/v1/embeddings') {
        const input = Array.isArray(body?.input) ? body.input : [body?.input ?? ''];
        return send(200, { object: 'list', model: body?.model ?? 'fake-embed', data: input.map((s: unknown, index: number) => ({ object: 'embedding', index, embedding: fakeEmbedding(String(s)) })), usage: { prompt_tokens: 1, total_tokens: 1 } });
      }
      send(404, { error: { message: `fake-models: no route ${req.method} ${path}` } });
    } catch (err: any) {
      send(500, { error: { message: String(err?.message ?? err) } });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const p = (server.address() as { port: number }).port;
      resolve({
        port: p,
        baseUrl: `http://${host}:${p}/v1`,
        requests,
        loaded: () => SPECS.map((m) => m.id).filter((id) => !unloaded.has(id)),
        close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
      });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--port');
  const port = i >= 0 ? Number(process.argv[i + 1]) : 8300;
  const f = await startFakeModels(port, process.env.HOST || '127.0.0.1', { tokenDelayMs: Number(process.env.FAKE_TOKEN_DELAY_MS) || 0, apiKey: process.env.FAKE_API_KEY || undefined });
  console.log(`fake models listening on ${f.baseUrl}`);
}
