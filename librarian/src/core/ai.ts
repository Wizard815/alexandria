import { AsyncLocalStorage } from 'node:async_hooks';
// The model jobs (PLAN.md §10). Every feature calls models through
// here, never directly, so the admin can point each job at any
// OpenAI-compatible endpoint (Argos, Ollama, a whisper server, Kokoro, or a
// cloud provider) and tests can fake them with Deps.fetch.
//
//   chat   the one chat model (GM agent and the player harness, broker
//          answers, summaries)
//   audit  the small model: question routing, spoiler checks
//   audio  speech to text  (POST {base}/audio/transcriptions)
//   voice  text to speech  (POST {base}/audio/speech)
//   extra  embeddings      (POST {base}/embeddings)
//   rerank optional: reorders search hits (POST {base}/rerank)
//   listen optional: Bard, the music listener (a CLAP model: POST {base}/clap/audio and {base}/clap/text, see bard/)
//   shield optional: the Prompt Shield, a small classifier that spots prompt injections and jailbreaks
//          (POST {base}/predict, text-embeddings-inference style; features/promptshield also runs it built in)
//
// A job may name a fallback (JobConfig.fallback). When the main provider
// cannot answer (no connection, a timeout, a 5xx, a model that is unloaded
// or not found) the call is retried once on the fallback. A 4xx about the
// request itself never falls back. A local to cloud fallback needs the job's
// explicit allowCloudFallback switch. Every attempt is screened for classified
// text first, so the fallback path is as guarded as the main one.
// A main provider that failed is skipped for a minute (the fallback goes first), and the GM is told when a job
// moves to its fallback, has nothing left that answers, or is back (see "health" below).
//
// Where each job's settings come from: setJobResolver() (the models
// feature stores them, set in Admin → Models). Until one is set, the
// environment is used:
//   ALX_MODEL_<JOB>_URL, ALX_MODEL_<JOB>_MODEL, ALX_MODEL_<JOB>_KEY
//   falling back to MODEL_BASE_URL / LOCAL_LLM_URL and MODEL_API_KEY.
import type { Deps } from '../app.ts';
import { classifiedMatch } from './levels.ts';
import { run, type DB } from './db.ts';
import { MODEL_CALLS_OFF, modelCallsOn, recordCall } from './modelcalls.ts';
import { hasTrail, trail } from './trail.ts';

export type Job = 'chat' | 'audit' | 'audio' | 'voice' | 'extra' | 'rerank' | 'listen' | 'shield' | 'gm' | 'player' | 'bible' | 'helper' | 'vision' | 'alt' | 'pick' | 'night';
/** Jobs that answer in text. */
export type TextJob = 'chat' | 'audit' | 'gm' | 'player' | 'bible' | 'helper' | 'vision' | 'alt' | 'pick' | 'night';
export const JOBS: Job[] = ['chat', 'audit', 'audio', 'voice', 'extra', 'rerank', 'listen', 'shield'];
/**
 * Parts of the chat job that may have a model of their own: the GM's assistant, what players ask, the story bible,
 * the players' quick helper (a small second model, features/playerhelp/quick.ts) and map vision (a model that can
 * see pictures, for reading maps: features/fog/vision.ts). Unset: the chat model (the quick helper: the Players
 * model first; map vision: the GM assistant's model first).
 */
export const CHAT_PARTS: Job[] = ['gm', 'player', 'bible', 'helper', 'vision'];
/**
 * Text jobs that only ever use a model of their own (never the chat model): the GM's ALT model, a second model (often a
 * fast frontier one) the ALT button in Minerva's chats sends a request to. Unset: no ALT button anywhere. And the Tool
 * picker's decision model (features/toolpick): it reads every tool and hands the assistant the few that fit. Unset: off.
 * And the small model for the daily story bible batch when little changed (features/search/schedule.ts). Unset: the
 * story bible's model reads every batch.
 */
export const OWN_ONLY: Job[] = ['alt', 'pick', 'night'];
export const ALL_JOBS: Job[] = [...JOBS, ...CHAT_PARTS, ...OWN_ONLY];
const isPart = (job: Job) => CHAT_PARTS.includes(job);
const isText = (job: Job) => job === 'chat' || job === 'audit' || isPart(job) || OWN_ONLY.includes(job);

/** Where a provider runs: 'local' keeps world text on your machines, 'cloud' sends it to a third party. */
export type Location = 'local' | 'cloud';

export interface JobConfig {
  /** Ends in /v1 (or wherever the OpenAI-style paths start). */
  baseUrl: string;
  apiKey?: string;
  model: string;
  /**
   * Extra JSON fields sent with every request (e.g. a voice name). These keys
   * are read by Alexandria and never sent: see JOB_OPTION_KEYS.
   */
  options?: Record<string, unknown>;
  /** Which saved provider this came from (Admin → Models); unset for the environment. */
  providerId?: string;
  /** Where the provider runs. Unset means: judge from the URL (inferLocation). */
  location?: Location;
  /** Tried once when this one cannot answer (see the top of this file). */
  fallback?: JobConfig;
  /** The admin allowed this job to fall back from a local provider to a cloud one. */
  allowCloudFallback?: boolean;
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|host\.docker\.internal$|[^.]+$|.*\.(local|lan|internal|home\.arpa|ts\.net)$)/i;
/** A guess at where a URL runs: this machine, a private network, or a single-word host (a Docker service) is local; anything else is cloud. */
export function inferLocation(baseUrl: string): Location {
  try { return PRIVATE_HOST.test(new URL(baseUrl).hostname) ? 'local' : 'cloud'; } catch { return 'cloud'; }
}
const locationOf = (c: JobConfig): Location => c.location ?? inferLocation(c.baseUrl);

/**
 * Job options Alexandria reads itself (they are removed from the request body):
 *   maxTokensParam  'max_tokens' | 'max_completion_tokens' | 'auto' (default auto:
 *                   max_completion_tokens for api.openai.com, max_tokens elsewhere)
 *   noTemperature   true when the model rejects `temperature` (OpenAI reasoning models)
 *   jsonMode        'auto' | 'schema' | 'object' | 'off' (how structured output is asked for)
 *   timeoutMs       give up after this long without an answer (default 120000 for chat)
 *   docPrefix       embeddings: put before every library text that is stored (nomic-embed-text: "search_document: ")
 *   queryPrefix     embeddings: put before every search question (nomic-embed-text: "search_query: ")
 *   smallModel      true for a 0.5 to 2B model (story bible: short pieces of a page); unset: guessed from the name
 *   audioCtx        speech to text on whisper.cpp: true sizes whisper's audio window to each chunk (see audioCtxFor), a
 *                   number sends that window; unset sends nothing
 */
export const JOB_OPTION_KEYS = ['maxTokensParam', 'noTemperature', 'jsonMode', 'timeoutMs', 'minOutputTokens', 'reasoningModel', 'refineModel', 'temperatureFallback', 'reasoning', 'contextTokens', 'maxConcurrent', 'docPrefix', 'queryPrefix', 'smallModel', 'audioCtx'] as const;
/**
 * `reasoning: 'on' | 'off'`: whether an OpenRouter model may think before it answers. The audit job (yes/no checks,
 * routing, Active mode) defaults to off: thinking made hy4-flash about three times slower there for no better answer.
 * So does the story bible (facts copied out of a page): on BloodEarth 83% of hy4-flash's output there was thinking.
 * The chat job leaves it to the model unless set, except for requests marked `noThink` (rewriting or summing up
 * text it is given, or filling a fixed JSON shape: the session summary, the session log, template, encounter and spell
 * drafts): there hy4-flash spent 85-90% of its output
 * thinking and the session summary's first try often came back empty, for the same summary without it.
 * A job set to reasoning 'on' thinks for those too.
 */
const THINK_OFF: TextJob[] = ['audit', 'bible', 'night'];
const reasoningFor = (job: TextJob, c: JobConfig, req: ChatRequest): ChatRequest => {
  const o = opt(c, 'reasoning');
  return o === 'off' || ((THINK_OFF.includes(job) || req.noThink) && o !== 'on') ? { ...req, reasoningOff: true } : req;
};
/**
 * Output-token floor per job. A reasoning model spends part of the budget on thinking, so a small max_tokens
 * can leave an empty answer. Chat and audit requests never ask for fewer than this many tokens unless the
 * job says `reasoningModel: false` (no floor) or sets its own `minOutputTokens`.
 */
export const DEFAULT_MIN_OUTPUT_TOKENS = 2000;

/** No model is set for this job, or it could not be reached. Callers fall back. */
export class ModelUnavailable extends Error {
  job: Job;
  /** The HTTP status the server answered with, if it answered. */
  status?: number;
  /** It was reached but took too long. */
  timedOut = false;
  constructor(job: Job, message: string, status?: number) { super(message); this.job = job; this.status = status; }
}

/** Nothing is there to answer (no model set, no connection, calls switched off, a server in front of a model that is down): it says nothing about the request, so trying again later is right. */
export const modelAway = (err: unknown): boolean => err instanceof ModelUnavailable && !err.timedOut && (err.status === undefined ? !(err instanceof ClassifiedRefused) : [502, 503, 504].includes(err.status));

/**
 * The last line of defence: text about to go to a model repeats classified
 * content (a run of eight words the GM copy of a page has and no AI copy has).
 * It is a ModelUnavailable so callers fall back the way they do without a
 * model, but the call is never made and an audit row is written.
 */
/** Model calls are switched off: nothing was sent. Callers fall back the way they do without a model; no fallback model is tried. */
export class ModelCallsOff extends ModelUnavailable {
  constructor(job: Job) { super(job, MODEL_CALLS_OFF, 503); this.name = 'ModelCallsOff'; }
}

/**
 * The Prompt Shield (features/promptshield) stopped this request: what a player typed reads like an attempt to give the
 * assistant new instructions (a prompt injection) or to talk it out of its rules (a jailbreak). Nothing was sent. Like
 * ClassifiedRefused it is a ModelUnavailable, so callers end the way they do without a model, and it never falls back.
 */
export class PromptBlocked extends ModelUnavailable {
  label: string;
  score: number;
  constructor(job: Job, label: string, score: number) {
    super(job, 'The Prompt Shield stopped this message: it reads like an attempt to give the assistant new instructions. Say it another way, or ask your GM.', 422);
    this.name = 'PromptBlocked'; this.label = label; this.score = score;
  }
}

export class ClassifiedRefused extends ModelUnavailable {
  constructor(job: Job) { super(job, 'Refused: this request repeats classified content, which is never sent to any model.'); this.name = 'ClassifiedRefused'; }
}

/**
 * Scan outgoing text for classified content before any request leaves
 * (chat, chatStream, chatJson, embed, speak, transcribe prompts, and the
 * /v1 gateway). The index is kept by the library and rebuilt when pages
 * change; an empty index (no classified content) costs nothing.
 */
/**
 * Would this text make screenOutgoing refuse a request? (The same test: shared word runs with any classified page.)
 * Use it to leave such a text out of what is sent, rather than have the whole request refused.
 */
export function wouldBeRefused(d: Deps, text: string): boolean {
  const lib: any = (d as any).library;
  if (!lib || typeof lib.classifiedGrams !== 'function' || !text) return false;
  const idx = lib.classifiedGrams();
  return !!idx.size && classifiedMatch(text, idx) !== null;
}

export function screenOutgoing(d: Deps, job: Job, texts: Iterable<string | null | undefined>): void {
  const lib: any = (d as any).library;
  if (!lib || typeof lib.classifiedGrams !== 'function') return;
  const idx = lib.classifiedGrams();
  if (!idx.size) return;
  for (const t of texts) {
    if (!t) continue;
    const hit = classifiedMatch(t, idx);
    if (hit === null) continue;
    const [world, page] = String(idx.whereIs?.(hit) ?? '|').split('|');
    try {
      run(d.db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', world || null, null, 'ai.classified_refused', `${job} request refused: repeats classified text of page ${page || '?'}`, new Date().toISOString());
    } catch { /* no audit table (a test stub) */ }
    throw new ClassifiedRefused(job);
  }
}

/** Every string in a JSON value (a response body), in order. */
export const leafStrings = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) leafStrings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) leafStrings(x, out);
  return out;
};

/**
 * The other way out to a model: an answer the librarian gives to a caller that
 * says it is a model (the MCP server, the agent's tools, any client that sends
 * X-Alexandria-Caller: model). True when the answer repeats classified content:
 * the caller gets a refusal instead, and an audit row says so.
 */
export function repeatsClassified(db: DB, library: { classifiedGrams?: () => Set<string> & { whereIs?: (g: string) => string | null } } | undefined, body: unknown, what: string, worldId: string | null): boolean {
  const idx = library?.classifiedGrams?.();
  if (!idx || !idx.size) return false;
  const hit = classifiedMatch(leafStrings(body).join('\n'), idx);
  if (hit === null) return false;
  const page = String(idx.whereIs?.(hit) ?? '|').split('|')[1];
  try {
    run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, null, 'ai.classified_withheld', `${what.slice(0, 120)} withheld from a model: repeats classified text of page ${page || '?'}`, new Date().toISOString());
  } catch { /* no audit table */ }
  return true;
}

const messageTexts = (req: ChatRequest): string[] => req.messages.flatMap((m) => [m.content ?? '', ...(m.tool_calls ?? []).map((t) => t.function.arguments)]);

type Resolver = (d: Deps, job: Job) => JobConfig | null;

function envResolver(d: Deps, job: Job): JobConfig | null {
  const e = d.env;
  const J = job.toUpperCase();
  const own = e[`ALX_MODEL_${J}_URL`];
  // Rerank, listen and shield are optional and not every server has them: only an explicit URL turns them on.
  const base = own || (job === 'rerank' || job === 'listen' || job === 'shield' || isPart(job) || OWN_ONLY.includes(job) ? '' : e.MODEL_BASE_URL || e.OPENAI_BASE_URL || (e.LOCAL_LLM_URL ? `${e.LOCAL_LLM_URL.replace(/\/$/, '')}/v1` : ''));
  const model = e[`ALX_MODEL_${J}_MODEL`] || (isText(job) ? e.MODEL_NAME || '' : '');
  if (!base) return null;
  let options: Record<string, unknown> | undefined;
  try { const o = JSON.parse(e[`ALX_MODEL_${J}_OPTIONS`] || 'null'); if (o && typeof o === 'object' && !Array.isArray(o)) options = o; } catch { /* not JSON: ignored */ }
  return { baseUrl: base.replace(/\/$/, ''), apiKey: e[`ALX_MODEL_${J}_KEY`] || e.MODEL_API_KEY || e.OPENAI_API_KEY || undefined, model: model || 'default', ...(options ? { options } : {}) };
}

let resolver: Resolver = envResolver;
/** The models feature replaces the env resolver with saved settings. Pass null to go back to env only. */
export function setJobResolver(r: Resolver | null) { resolver = r ?? envResolver; }
/** What is set for exactly this job. */
export function ownJobConfig(d: Deps, job: Job): JobConfig | null { return resolver(d, job) ?? (resolver === envResolver ? null : envResolver(d, job)); }
export function jobConfig(d: Deps, job: Job): JobConfig | null { return ownJobConfig(d, job) ?? (job === 'helper' ? ownJobConfig(d, 'player') : null) ?? (job === 'vision' ? ownJobConfig(d, 'gm') : null) ?? (isPart(job) ? ownJobConfig(d, 'chat') : null); }
/** Every job that has settings of its own: the six, and the parts of chat that were given another model. */
export const activeJobs = (d: Deps): Job[] => [...JOBS, ...[...CHAT_PARTS, ...OWN_ONLY].filter((j) => ownJobConfig(d, j))];
export const hasJob = (d: Deps, job: Job) => !!jobConfig(d, job);

const PIN = Symbol.for('alexandria.ai.pin');
/** Deps that use only the job's main provider (or only its fallback): for Test and Warm up in Admin → Models. */
export const pinned = (d: Deps, which: 'primary' | 'fallback'): Deps => ({ ...d, [PIN]: which } as Deps);

/** The providers to try, in order: the main one, then (at most) its fallback if the rules allow it. */
export function chainFor(d: Deps, job: Job): JobConfig[] {
  const c = jobConfig(d, job);
  if (!c) return [];
  const fb = c.fallback;
  const pin = (d as any)[PIN] as 'primary' | 'fallback' | undefined;
  if (pin === 'fallback') return fb ? [fb] : [];
  if (pin === 'primary' || !fb) return [c];
  // Leaving the machine for a cloud provider needs the admin's explicit switch.
  if (locationOf(c) === 'local' && locationOf(fb) === 'cloud' && !c.allowCloudFallback) return [c];
  return [c, { ...fb, fallback: undefined }];
}

const LOADING = /(not loaded|unloaded|no models? (is |are )?loaded|(model|server) is (still )?(loading|starting|warming)|loading model)/i;
/**
 * Whether a failure means "this provider cannot answer right now": no connection,
 * a timeout, a 5xx (a 503 while the model loads), a model that is unloaded or
 * unknown. A 4xx about the request itself, a refused classified request and the
 * caller's own abort never fall back.
 */
export function canFallBack(err: unknown): boolean {
  if (err instanceof ClassifiedRefused || err instanceof PromptBlocked || err instanceof ModelPreempted || err instanceof ModelCallsOff) return false;
  if (!(err instanceof ModelUnavailable)) return false;
  const s = err.status;
  if (s === undefined) return true;
  if (s >= 500) return true;
  if (s === 404 || s === 408) return true;
  return s >= 400 && LOADING.test(err.message);
}

// ---- the queue in front of each model server ------------------------------------
//
// The GM, every player and the background passes (summary, rules checks, Minerva) can all ask at once. A local server
// with one GPU answers a couple of requests at a time per model; the rest wait here instead of piling onto it, and the most
// urgent go first: the live transcript, then the GM and Active mode, then players, then background work. A cloud
// server takes more at once. The job option maxConcurrent sets the limit for that server.
//
// "GM first" (Admin → Models → GPU & queue) makes the GM's turn come at once even when players fill every slot:
//   preempt      a GM call that has to wait stops the newest player or background call on that model. A call that has not
//                written anything yet goes back to the front of its line and runs again after the GM; a player answer that
//                was already being written ends with a note saying it was paused for the GM.
//   reserve      slots per local model that only the GM may use (players and background share the rest; one is always left).
//   holdPlayers  while a GM call runs or waits on any local model, players and background work wait before starting on any
//                local model (the GM's model and the players' small helper usually share one GPU).
const gateStore = new AsyncLocalStorage<{ p: number; onWait?: (ahead: number) => void }>();
/**
 * Run `fn` with this priority for the model calls it makes: 3 live transcript, 2 GM, 1 player (default), 0 background.
 * `onWait` hears when one of its calls has to queue, and how many are ahead (the assistant shows "waiting for the model").
 */
export const withPriority = <T>(p: number, fn: () => Promise<T>, onWait?: (ahead: number) => void): Promise<T> => gateStore.run({ p, onWait }, fn);
/** Who a model call is for (set per request in app.ts): the GM's Models popup lists who is asking which model. */
export interface Asker { worldId: string; accountId: string; role: string }
export interface Asking extends Asker { job: string; model: string; state: 'waiting' | 'answering'; since: number }
const askerStore = new AsyncLocalStorage<Asker>();
const asking = new Map<number, Asking>();
let askSeq = 0;
export const withAsker = <T>(a: Asker, fn: () => T): T => askerStore.run(a, fn);
/** Background work started from someone's request is nobody's question. */
export const withoutAsker = <T>(fn: () => T): T => askerStore.exit(fn);
/** Who the calls made from here are for (undefined: background work, or no signed-in request). */
export const currentAsker = (): Asker | undefined => askerStore.getStore();
/** Tell the trail (core/trail.ts, the session audit log) about a model call, in the world of whoever asked. */
function trailModel(d: Deps, job: string, model: string, status: number, ms: number, error?: string) {
  if (!hasTrail(d.db)) return;
  const who = askerStore.getStore();
  const bad = status === 0 || status >= 400;
  trail(d.db, { worldId: who?.worldId ?? null, kind: 'model', name: `${job} ${bad ? (status || 'no answer') : 'ok'}`, level: bad ? 'error' : 'info', accountId: who?.accountId ?? null, role: who?.role ?? null, status, ms: Math.round(ms), detail: { job, model, ...(error ? { error } : {}) } });
}
/** The model calls running or waiting now for people in this world. */
export const askingIn = (worldId: string): Asking[] => [...asking.values()].filter((a) => a.worldId === worldId);
/** The priority the calls made from here run at. */
export const currentPriority = (): number | undefined => gateStore.getStore()?.p;

/** The GM's priority: this and above may preempt, use reserved slots, and hold players. */
export const GM_PRIORITY = 2;
export interface GmFirst { preempt: boolean; reserve: number; holdPlayers: boolean }
export const GM_FIRST_DEFAULTS: GmFirst = { preempt: true, reserve: 0, holdPlayers: false };
/** A stored or sent GM-first setting, with every field checked (anything odd keeps the default). */
export function normalizeGmFirst(v: unknown, base: GmFirst = GM_FIRST_DEFAULTS): GmFirst {
  const o = v && typeof v === 'object' ? v as Record<string, unknown> : {};
  const r = Number(o.reserve);
  return {
    preempt: typeof o.preempt === 'boolean' ? o.preempt : base.preempt,
    reserve: o.reserve !== undefined && Number.isFinite(r) && r >= 0 ? Math.min(8, Math.round(r)) : base.reserve,
    holdPlayers: typeof o.holdPlayers === 'boolean' ? o.holdPlayers : base.holdPlayers,
  };
}
let gmFirstOf: (d: Deps) => GmFirst = () => GM_FIRST_DEFAULTS;
/** The models feature reads the saved setting; null goes back to the defaults. */
export function setGmFirstResolver(f: ((d: Deps) => GmFirst) | null) { gmFirstOf = f ?? (() => GM_FIRST_DEFAULTS); }

/** The call was stopped part way so the GM could go first (what was written so far is kept by the caller). */
export class ModelPreempted extends ModelUnavailable {
  constructor(job: Job) { super(job, 'Paused so the GM could go first'); this.name = 'ModelPreempted'; }
}

/** A preempted call goes back in line at most this many times; after that it is left to finish. */
const MAX_PREEMPTS = 3;
const PREEMPT = Symbol('preempted for the GM');
interface Slot { p: number; seq: number; at: number; ctl: AbortController; preemptible: boolean; stopping: boolean; gm: boolean }
interface Waiter { p: number; seq: number; started: boolean; go: (s: Slot) => void }
/** GM calls running or waiting on local models (holdPlayers waits for this to be 0). */
let gmBusyLocal = 0;
const both = (a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined => (a && b ? AbortSignal.any([a, b]) : a ?? b);

class Gate {
  running = new Set<Slot>();
  queue: Waiter[] = [];
  seq = 0;
  max: number;
  local: boolean;
  /** The model's name, for the Models popup. */
  name = '';
  policy: GmFirst = GM_FIRST_DEFAULTS;
  /** Calls stopped for the GM since the server started (for the admin). */
  preempted = 0;
  /** When real work (not a Test or a Warm up) last started or finished here, ms epoch: game night unloads after it. */
  lastUsed = 0;
  constructor(max: number, local: boolean) { this.max = max; this.local = local; }
  get active() { return this.running.size; }
  /** Slots kept for the GM on this model (local only; one is always left for everyone else). */
  get reserve() { return this.local ? Math.max(0, Math.min(this.policy.reserve, this.max - 1)) : 0; }
  private fits(p: number): boolean {
    if (this.running.size >= this.max) return false;
    if (p >= GM_PRIORITY) return true;
    if (this.running.size >= this.max - this.reserve) return false;
    return !(this.local && this.policy.holdPlayers && gmBusyLocal > 0);
  }
  /** Start waiting calls, most urgent first, while they fit. (Fitting only gets harder down the line, so the head decides.) */
  pump() {
    while (this.queue.length && this.fits(this.queue[0].p)) {
      const w = this.queue.shift()!;
      w.started = true;
      w.go(this.open(w.p, w.seq));
    }
  }
  private open(p: number, seq: number): Slot {
    const s: Slot = { p, seq, at: performance.now(), ctl: new AbortController(), preemptible: false, stopping: false, gm: p >= GM_PRIORITY && this.local };
    this.running.add(s);
    return s;
  }
  private leave(s: Slot) {
    this.running.delete(s);
    if (s.gm && --gmBusyLocal === 0) pumpAll();
    this.pump();
  }
  /** A GM call is waiting: stop one player or background call for each GM call that has no slot coming yet. */
  private preemptFor() {
    if (!this.policy.preempt) return;
    const gmWaiting = this.queue.filter((w) => w.p >= GM_PRIORITY).length;
    const stopping = [...this.running].filter((s) => s.stopping).length;
    if (gmWaiting <= stopping) return;
    // The least urgent first, then the one that started last (it has done the least work).
    const victim = [...this.running].filter((s) => s.preemptible && !s.stopping).sort((a, b) => a.p - b.p || b.at - a.at)[0];
    if (!victim) return;
    victim.stopping = true;
    this.preempted++;
    victim.ctl.abort(PREEMPT);
  }
  /** A slot now when one is free and nobody more urgent waits (no await: the call starts in this same tick), else a promise of one. */
  private enter(p: number, seq: number, signal?: AbortSignal, onWait?: (ahead: number) => void): Slot | Promise<Slot> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    if (p >= GM_PRIORITY && this.local) gmBusyLocal++;
    if (!this.queue.some((w) => w.p >= p) && this.fits(p)) return this.open(p, seq);
    const unbusy = () => { if (p >= GM_PRIORITY && this.local && --gmBusyLocal === 0) pumpAll(); };
    return new Promise<Slot>((resolve, reject) => {
      const w: Waiter = { p, seq, started: false, go: resolve };
      this.queue.push(w);
      this.queue.sort((a, b) => b.p - a.p || a.seq - b.seq);
      this.pump();
      if (w.started) return;
      try { onWait?.(Math.max(1, this.queue.indexOf(w) + this.running.size)); } catch { /* a listener's problem is not the call's */ }
      if (p >= GM_PRIORITY) this.preemptFor();
      signal?.addEventListener('abort', () => {
        const i = this.queue.indexOf(w);
        if (i < 0) return;
        this.queue.splice(i, 1);
        unbusy();
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    });
  }
  /**
   * Run `fn` when a slot is free. `fn` gets a signal that fires when the GM takes its slot. `canRestart` says whether
   * the call may run again from the start after that (a streamed answer that already showed text may not).
   */
  async run<T>(job: Job, p: number, fn: (signal: AbortSignal) => Promise<T>, o: { signal?: AbortSignal; onWait?: (ahead: number) => void; canRestart?: () => boolean } = {}): Promise<T> {
    const seq = this.seq++;
    const who = askerStore.getStore();
    const tag = who ? ++askSeq : 0;
    if (who) asking.set(tag, { ...who, job, model: this.name, state: 'waiting', since: Date.now() });
    try {
      for (let stops = 0; ; stops++) {
        const e = this.enter(p, seq, o.signal, o.onWait);
        const s = e instanceof Promise ? await e : e;
        s.preemptible = p < GM_PRIORITY && stops < MAX_PREEMPTS;
        const a = asking.get(tag);
        if (a) a.state = 'answering';
        try {
          return await fn(s.ctl.signal);
        } catch (err) {
          if (!s.stopping || o.signal?.aborted) throw err;
          if (o.canRestart && !o.canRestart()) throw new ModelPreempted(job);
          // Not started yet: back in line, at the front of its own priority (same seq), behind the GM.
          if (a) a.state = 'waiting';
        } finally { this.leave(s); }
      }
    } finally { if (tag) asking.delete(tag); }
  }
}
const gates = new Map<string, Gate>();
const pumpAll = () => { for (const g of gates.values()) g.pump(); };
export function gateFor(c: JobConfig): Gate {
  const n = Number(c.options?.maxConcurrent);
  const local = locationOf(c) === 'local';
  const max = Number.isFinite(n) && n >= 1 ? Math.min(64, Math.round(n)) : local ? 2 : 8;
  // Per model on a server: Argos and LM Studio load each model on its own, so two models answer side by side.
  const key = `${c.baseUrl.replace(/\/+$/, '')}|${c.model}`;
  let g = gates.get(key);
  if (!g) gates.set(key, (g = new Gate(max, local)));
  g.max = max;
  g.local = local;
  g.name = c.model;
  return g;
}
/** Is a model on a server doing real work: calls running or waiting, and when it last did any (ms epoch, 0 = never). */
export function modelActivity(baseUrl: string, model: string): { running: number; waiting: number; lastUsed: number } {
  const g = gates.get(`${baseUrl.replace(/\/+$/, '')}|${model}`);
  return g ? { running: g.active, waiting: g.queue.length, lastUsed: g.lastUsed } : { running: 0, waiting: 0, lastUsed: 0 };
}
/** Requests running and waiting per model (for the admin and tests). */
export const gateStats = () => [...gates.entries()].map(([k, g]) => ({
  server: k.split('|')[0], model: k.split('|').slice(1).join('|'), max: g.max, running: g.active, waiting: g.queue.length,
  local: g.local, reserve: g.reserve, gmRunning: [...g.running].filter((s) => s.p >= GM_PRIORITY).length,
  gmWaiting: g.queue.filter((w) => w.p >= GM_PRIORITY).length, preempted: g.preempted,
}));
const JOB_PRIORITY: Partial<Record<Job, number>> = { audio: 3, voice: 2 };

/**
 * Run `fn` against the job's chain, through the queue of each provider's model. `fn` gets the caller's signal joined
 * with the queue's own (which fires when the GM takes the slot). `mayRetry` says whether the call may still start over
 * (on the fallback, or after the GM went first).
 */
async function viaChain<T>(d: Deps, job: Job, screen: () => void, fn: (c: JobConfig, signal: AbortSignal | undefined) => Promise<T>, o: { mayRetry?: () => boolean; signal?: AbortSignal } = {}): Promise<T> {
  const mayRetry = o.mayRetry ?? (() => true);
  const planned = chainFor(d, job);
  if (!planned.length) throw new ModelUnavailable(job, `No model is set for "${job}" (Admin → Models)`);
  if (!modelCallsOn(d.db)) throw new ModelCallsOff(job);
  // Test and Warm up (a pinned provider) say nothing about health: they are the admin or the GM checking by hand.
  const watched = !(d as any)[PIN];
  // A main provider that just failed is skipped for a while (it is tried again after the fallback, and on its own after
  // the cool-down), so a server that went away mid-session costs one timeout, not one per request.
  const chain = watched && planned.length > 1 && isResting(planned[0]) ? [planned[1], planned[0]] : planned;
  for (let i = 0; ; i++) {
    screen();
    const c = chain[i];
    const st = gateStore.getStore();
    const g = gateFor(c);
    g.policy = gmFirstOf(d);
    if (watched) g.lastUsed = Date.now();
    try {
      const out = await g.run(job, st?.p ?? JOB_PRIORITY[job] ?? 1, (gs) => fn(c, both(o.signal, gs)), { signal: o.signal, onWait: st?.onWait, canRestart: mayRetry });
      if (watched) noteAnswered(d, job, c, planned);
      return out;
    } catch (err) {
      if (watched && canFallBack(err) && !o.signal?.aborted) noteFailed(d, job, c, planned, chain[i + 1], err);
      if (i + 1 >= chain.length || !canFallBack(err) || !mayRetry()) throw err;
    } finally {
      if (watched) g.lastUsed = Date.now();
    }
  }
}

// ---- health: a job that moved to its fallback, or that nothing answers --------------------------------------------
//
// The GM hears about it (models feature: an event to every world's GM and a notice band on GM pages), so a model that
// went down mid-session is a one-tap switch instead of a silent "the assistant is not answering".

export interface JobHealth {
  job: Job;
  /** 'fallback': the main model failed and the fallback answers. 'down': nothing set for the job answered. */
  state: 'fallback' | 'down';
  since: string;
  /** The model that failed (the main one). */
  model: string;
  /** The model answering instead, when state is 'fallback'. */
  using?: string;
  /** The saved providers they are on (Admin → Models), when they are saved ones. */
  providerId?: string;
  usingProviderId?: string;
  error: string;
}
const health = new Map<Job, JobHealth>();
/** When each main provider (url|model) last failed. */
const resting = new Map<string, number>();
const restKey = (c: JobConfig) => `${c.baseUrl}|${c.model}`;
const isResting = (c: JobConfig) => { const at = resting.get(restKey(c)); return at !== undefined && at + restMs > Date.now(); };
let restMs = 60_000;
type HealthListener = (d: Deps, change: { job: Job; state: 'ok' | 'fallback' | 'down'; health?: JobHealth; model?: string }) => void;
let healthListener: HealthListener | null = null;

/** Jobs that are on their fallback or not answering right now. */
export const jobHealth = (): JobHealth[] => [...health.values()];
/** Who hears when a job moves to its fallback, goes down, or is back (the models feature tells the GMs). */
export function setHealthListener(f: HealthListener | null) { healthListener = f; }
/** How long a failed main provider is skipped before it is tried first again (ms). */
export function setRestMs(ms: number) { restMs = Math.max(0, ms); }
/** Forget what failed: the GM picked another model for this job (or every job, for tests). */
export function clearJobHealth(d: Deps | null, job?: Job) {
  for (const j of job ? [job] : [...health.keys()]) {
    const was = health.get(j);
    if (!health.delete(j)) continue;
    if (d) { try { healthListener?.(d, { job: j, state: 'ok', model: was?.model }); } catch { /* a listener never breaks a call */ } }
  }
  if (!job) resting.clear();
}
const tell = (d: Deps, h: JobHealth | { job: Job; state: 'ok'; model?: string }) => {
  try { healthListener?.(d, h.state === 'ok' ? h : { job: h.job, state: h.state, health: h }); } catch { /* a listener never breaks a call */ }
};
const errText = (err: unknown) => String((err as any)?.message ?? err).slice(0, 200);

function noteFailed(d: Deps, job: Job, c: JobConfig, planned: JobConfig[], next: JobConfig | undefined, err: unknown) {
  resting.set(restKey(c), Date.now());
  const main = planned[0];
  const cur = health.get(job);
  if (next) {
    // The main one failed and the fallback is next: say so once (the fallback answering keeps it that way).
    if (c === main && cur?.state !== 'fallback') {
      const h: JobHealth = { job, state: 'fallback', since: new Date().toISOString(), model: main.model, using: next.model, providerId: main.providerId, usingProviderId: next.providerId, error: errText(err) };
      health.set(job, h); tell(d, h);
    }
    return;
  }
  // Nothing left to try.
  if (cur?.state !== 'down') {
    const h: JobHealth = { job, state: 'down', since: new Date().toISOString(), model: main.model, providerId: main.providerId, error: errText(err) };
    health.set(job, h); tell(d, h);
  }
}

function noteAnswered(d: Deps, job: Job, c: JobConfig, planned: JobConfig[]) {
  const cur = health.get(job);
  if (c === planned[0]) {
    resting.delete(restKey(c));
    if (cur) { health.delete(job); tell(d, { job, state: 'ok', model: c.model }); }
    return;
  }
  // The fallback answered: a job that was 'down' (or new to this) is on its fallback.
  if (cur?.state !== 'fallback') {
    const h: JobHealth = { job, state: 'fallback', since: cur?.since ?? new Date().toISOString(), model: planned[0].model, using: c.model, providerId: planned[0].providerId, usingProviderId: c.providerId, error: cur?.error ?? 'The main model did not answer.' };
    health.set(job, h); tell(d, h);
  }
}

// ---- transport -------------------------------------------------------------

const DEFAULT_CHAT_TIMEOUT_MS = 120_000;
const DEFAULT_OTHER_TIMEOUT_MS = 300_000;
const MAX_429_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 15_000;

const isOpenAI = (c: JobConfig) => /^https?:\/\/api\.openai\.com(\/|$)/i.test(c.baseUrl);
const opt = (c: JobConfig, k: (typeof JOB_OPTION_KEYS)[number]) => c.options?.[k];
const isOpenRouter = (c: JobConfig) => /^https?:\/\/([^/]*\.)?openrouter\.ai(\/|$)/i.test(c.baseUrl);

/** The max output tokens to send: what the caller asked for, at least the job's floor. Nothing when the caller set no limit. */
export function tokenBudget(c: JobConfig, req: Pick<ChatRequest, 'maxTokens' | 'noFloor'>): number | undefined {
  if (!req.maxTokens) return undefined;
  if (req.noFloor) return req.maxTokens;
  const o = opt(c, 'minOutputTokens');
  const floor = typeof o === 'number' && o >= 0 ? o : opt(c, 'reasoningModel') === false ? 0 : DEFAULT_MIN_OUTPUT_TOKENS;
  return Math.max(req.maxTokens, floor);
}

/** The output budget a job will really use for a request that wants `want` tokens (the job's floor applies). */
export function jobBudget(d: Deps, job: TextJob, want: number): number {
  const c = jobConfig(d, job);
  return (c ? tokenBudget(c, { maxTokens: want }) : undefined) ?? want;
}

/** The answer was cut off by the token limit before any text came: the model spent the budget thinking. */
const emptyForLength = (r: ChatResult) => r.finishReason === 'length' && !r.content.trim() && !r.toolCalls.length;
/** The same request with twice the budget and, where the provider allows it, no thinking. */
const widerRequest = (c: JobConfig, req: ChatRequest): ChatRequest => ({ ...req, maxTokens: Math.min((tokenBudget(c, { maxTokens: req.maxTokens ?? DEFAULT_MIN_OUTPUT_TOKENS, noFloor: req.noFloor }) ?? DEFAULT_MIN_OUTPUT_TOKENS) * 2, 32_000), reasoningOff: true });
const timeoutFor = (job: Job, c: JobConfig): number => {
  const t = Number(opt(c, 'timeoutMs'));
  return Number.isFinite(t) && t > 0 ? t : isText(job) ? DEFAULT_CHAT_TIMEOUT_MS : DEFAULT_OTHER_TIMEOUT_MS;
};
/** The job's options as request fields: everything except the keys Alexandria reads itself. */
const bodyOptions = (c: JobConfig): Record<string, unknown> => {
  const o: Record<string, unknown> = { ...c.options };
  for (const k of JOB_OPTION_KEYS) delete o[k];
  return o;
};

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

/** An abort signal that also fires after `ms` without activity. touch() restarts the clock. */
class Guard {
  controller = new AbortController();
  timedOut = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private off: (() => void) | undefined;
  private ms: number;
  constructor(ms: number, caller?: AbortSignal) {
    this.ms = ms;
    if (caller) {
      if (caller.aborted) this.controller.abort();
      else { const f = () => this.controller.abort(); caller.addEventListener('abort', f, { once: true }); this.off = () => caller.removeEventListener('abort', f); }
    }
    this.touch();
  }
  get signal() { return this.controller.signal; }
  touch() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timedOut = true; this.controller.abort(); }, this.ms);
  }
  clear() { clearTimeout(this.timer); this.off?.(); }
}

const tooSlow = (job: Job, message: string) => Object.assign(new ModelUnavailable(job, message), { timedOut: true });

/** What the server said, in a few words (OpenAI-style { error: { message } } or plain text). */
function serverMessage(text: string): string {
  try {
    const j = JSON.parse(text);
    const m = j?.error?.message ?? j?.error ?? j?.message ?? j?.detail;
    if (typeof m === 'string') return m.slice(0, 300);
    if (m) return JSON.stringify(m).slice(0, 300);
  } catch { /* plain text */ }
  return text.trim().slice(0, 300);
}

function failure(job: Job, c: JobConfig, status: number, text: string, retryAfterMs?: number): ModelUnavailable {
  const said = serverMessage(text);
  const tail = said ? `: ${said}` : '';
  if (status === 401 || status === 403) return new ModelUnavailable(job, `The ${job} model rejected the API key (${status}). Check the key in Admin → Models${tail}`, status);
  if (status === 404) return new ModelUnavailable(job, `The ${job} model "${c.model}" was not found at ${c.baseUrl} (404). Check the model name and base URL in Admin → Models${tail}`, status);
  if (status === 429) {
    const quota = /insufficient_quota|exceeded your current quota/i.test(text);
    return new ModelUnavailable(job, quota ? `The ${job} model's account is out of quota (429)${tail}` : `The ${job} model is rate limited (429)${retryAfterMs ? `, retry after ${Math.ceil(retryAfterMs / 1000)}s` : ''}. Try again shortly${tail}`, status);
  }
  return new ModelUnavailable(job, `The ${job} model returned ${status}${tail}`, status);
}

function retryAfter(r: globalThis.Response, attempt: number): number {
  const h = r.headers.get('retry-after');
  if (h) {
    const secs = Number(h);
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
    const at = Date.parse(h);
    if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  }
  return 1000 * 2 ** attempt;
}

/**
 * What Argos's scheduler hears about a call to a local server (other servers ignore it; cloud ones are told nothing):
 * X-Argos-App names Alexandria, so Argos shows its usage and applies its rules to it alone; background work (priority 0)
 * asks for "low", so Argos never unloads another app's model for it; the GM and the live transcript (GM_PRIORITY and up)
 * ask for "high", which Argos only honours when Alexandria's key has scheduler access "control".
 */
export function argosHeaders(c: JobConfig, p: number | undefined = currentPriority()): Record<string, string> {
  if (locationOf(c) !== 'local') return {};
  const h: Record<string, string> = { 'X-Argos-App': 'Alexandria' };
  if (p === 0) h['X-Argos-Priority'] = 'low';
  else if (p !== undefined && p >= GM_PRIORITY) h['X-Argos-Priority'] = 'high';
  return h;
}

interface Sent { r: globalThis.Response; guard: Guard; attempts: number; ttfbMs: number }

/**
 * POST once (retrying a 429 after Retry-After). Any other answer, ok or not,
 * is returned for the caller to look at. The guard's clock keeps running: the
 * caller clears it when the body is done (streams touch() it per chunk).
 */
async function send(d: Deps, job: Job, c: JobConfig, path: string, body: unknown, signal?: AbortSignal): Promise<Sent> {
  if (!modelCallsOn(d.db)) throw new ModelCallsOff(job);
  const headers: Record<string, string> = {};
  const bytes = body instanceof Uint8Array;
  if (bytes) headers['Content-Type'] = 'application/octet-stream';
  else if (!(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  if (c.apiKey) { if (isElevenLabs(c.baseUrl)) headers['xi-api-key'] = c.apiKey; else headers.Authorization = `Bearer ${c.apiKey}`; }
  Object.assign(headers, argosHeaders(c));
  const payload = body instanceof FormData || bytes ? body as FormData | Uint8Array : JSON.stringify(body);
  const ms = timeoutFor(job, c);
  for (let n = 0; ; n++) {
    const guard = new Guard(ms, signal);
    const t0 = performance.now();
    let r: globalThis.Response;
    try {
      r = await d.fetch(c.baseUrl + path, { method: 'POST', headers, body: payload, signal: guard.signal });
    } catch (err: any) {
      guard.clear();
      recordCall(d.db, { job, model: c.model, status: 0, ms: performance.now() - t0 });
      trailModel(d, job, c.model, 0, performance.now() - t0, guard.timedOut ? 'timed out' : String(err?.message ?? err).slice(0, 200));
      if (guard.timedOut) throw tooSlow(job, `The ${job} model did not answer within ${Math.round(ms / 1000)}s (raise timeoutMs in the job's options if it is just slow)`);
      if (err?.name === 'AbortError') throw err;
      throw new ModelUnavailable(job, `The ${job} model did not answer: ${String(err?.message ?? err).slice(0, 160)}`);
    }
    // OpenRouter's 502 "Provider returned error" is the provider behind it failing once: one more try usually works.
    // (Other servers fall back to the job's fallback model at once, which is quicker.)
    if (isOpenRouter(c) && [502, 504].includes(r.status) && n < 1) {
      await r.text().catch(() => '');
      guard.clear();
      await sleep(800, signal);
      continue;
    }
    if (r.status === 429 && n < MAX_429_RETRIES) {
      const wait = Math.min(retryAfter(r, n), MAX_RETRY_WAIT_MS);
      const text = await r.text().catch(() => '');
      guard.clear();
      if (/insufficient_quota|exceeded your current quota/i.test(text)) throw failure(job, c, 429, text);
      await sleep(wait, signal);
      continue;
    }
    recordCall(d.db, { job, model: c.model, status: r.status, ms: performance.now() - t0 });
    trailModel(d, job, c.model, r.status, performance.now() - t0);
    return { r, guard, attempts: n + 1, ttfbMs: performance.now() - t0 };
  }
}

/**
 * The whole body of an answer, under the guard: headers that came say nothing about the rest, so a body that stalls
 * times out, and the caller's abort still stops it. Without this a stalled answer kept its place in the queue for good.
 */
async function readBody(s: Sent, job: Job, c: JobConfig, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (!s.r.body) { s.guard.clear(); return new Uint8Array(0); }
  const gone = new Promise<never>((_, rej) => { const f = () => rej(new DOMException('Aborted', 'AbortError')); if (s.guard.signal.aborted) f(); else s.guard.signal.addEventListener('abort', f, { once: true }); });
  gone.catch(() => {});
  const reader = s.r.body.getReader();
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), gone]);
      if (done) break;
      s.guard.touch();
      parts.push(value);
    }
  } catch (err: any) {
    if (s.guard.timedOut) throw tooSlow(job, `The ${job} model stopped sending for ${Math.round(timeoutFor(job, c) / 1000)}s (raise timeoutMs in the job's options if it is just slow)`);
    if (err?.name === 'AbortError' || signal?.aborted) throw err?.name === 'AbortError' ? err : new DOMException('Aborted', 'AbortError');
    throw new ModelUnavailable(job, `The ${job} model's answer broke off: ${String(err?.message ?? err).slice(0, 160)}`);
  } finally {
    s.guard.clear();
    reader.cancel().catch(() => { /* already closed */ });
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function post(d: Deps, job: Job, c: JobConfig, path: string, body: unknown, signal?: AbortSignal): Promise<globalThis.Response> {
  const s = await send(d, job, c, path, body, signal);
  if (!s.r.ok) {
    const t = await readBody(s, job, c, signal).then((b) => new TextDecoder().decode(b), () => '');
    throw failure(job, c, s.r.status, t, s.r.status === 429 ? retryAfter(s.r, MAX_429_RETRIES) : undefined);
  }
  return new Response(await readBody(s, job, c, signal), { headers: s.r.headers });
}

// ---- chat ------------------------------------------------------------------

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  /** Pictures sent with a user message, as data: URLs (only to a model that can see them; see features/fog/vision.ts). */
  images?: string[];
  /**
   * The words a person typed, when this user message wraps them in context Alexandria built (library matches, a brief).
   * Never sent: the Prompt Shield reads only these, so its own wrapping is never mistaken for an injection.
   */
  said?: string;
}
export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export interface ChatTool { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }
export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ChatTool[];
  /** 'auto' (default), 'none', 'required', or force one function by name. */
  toolChoice?: 'auto' | 'none' | 'required' | { name: string };
  /** Let the model call several tools in one turn (sent only with tools). */
  parallelToolCalls?: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Ask for a JSON object back (response_format json_object). */
  json?: boolean;
  /** Ask for JSON matching a schema (response_format json_schema); falls back to json_object, then to a prompt-only instruction. */
  jsonSchema?: { name: string; schema: Record<string, unknown>; strict?: boolean };
  /** Ask the provider not to think first, where it can be told to (OpenRouter `reasoning: {enabled: false}`). Set by the retry after an empty answer cut off by the budget. */
  reasoningOff?: boolean;
  /** A task that needs no thinking (summing up or rewriting given text): asked not to think unless the job's reasoning option is 'on'. */
  noThink?: boolean;
  /** Send maxTokens as given, below the job's floor (the readiness probe's tiny request). */
  noFloor?: boolean;
}
export interface ChatTimings {
  /** Whole call, retries included. */
  totalMs: number;
  /** Until the server's response headers arrived. */
  firstByteMs: number;
  /** Until the first content token (streaming only). */
  firstTokenMs?: number;
  /** Requests sent: 1 normally, more after a 429 or an adaptation retry. */
  attempts: number;
  /** How structured output was asked for: 'schema', 'object', 'prompt' (instruction only) or 'none'. */
  jsonMode: 'schema' | 'object' | 'prompt' | 'none';
}
export interface ChatResult { content: string; toolCalls: ToolCall[]; finishReason: string | null; usage?: unknown; timings?: ChatTimings }

// What each server turned out to accept, learned from 400s and remembered per job and model.
type JsonMode = 'schema' | 'object' | 'off';
interface Learned { json?: JsonMode; tokens?: 'max_tokens' | 'max_completion_tokens'; noTemp?: boolean; noStreamOptions?: boolean; noParallel?: boolean; noReasoning?: boolean }
const learned = new Map<string, Learned>();
const learnKey = (job: Job, c: JobConfig) => `${job}|${c.baseUrl}|${c.model}`;
const learnedFor = (job: Job, c: JobConfig): Learned => { const k = learnKey(job, c); let l = learned.get(k); if (!l) learned.set(k, (l = {})); return l; };
/** What this process has learned about a job's server (for the admin and tests). */
export function learnedModes(d: Deps, job: Job): Learned | null { const c = jobConfig(d, job); return c ? { ...learnedFor(job, c) } : null; }
/** Forget what was learned (tests; or after the admin changes a job). */
export function forgetLearned() { learned.clear(); }

const JSON_RANK: Record<JsonMode, number> = { off: 0, object: 1, schema: 2 };

function jsonModeFor(c: JobConfig, req: ChatRequest, l: Learned): JsonMode | null {
  if (!req.json && !req.jsonSchema) return null;
  let m: JsonMode = req.jsonSchema ? 'schema' : 'object';
  const o = opt(c, 'jsonMode');
  const cap: JsonMode | null = o === 'off' ? 'off' : o === 'object' ? 'object' : o === 'schema' ? 'schema' : null;
  if (cap && JSON_RANK[cap] < JSON_RANK[m]) m = cap;
  if (l.json && JSON_RANK[l.json] < JSON_RANK[m]) m = l.json;
  return m;
}

const JSON_HINT = 'Reply with a single valid JSON object and nothing else: no prose and no code fences.';

function buildBody(job: Job, c: JobConfig, req: ChatRequest, stream: boolean, l: Learned): { body: Record<string, unknown>; json: ChatTimings['jsonMode'] } {
  const jm = jsonModeFor(c, req, l);
  let messages = req.messages;
  const body: Record<string, unknown> = { ...bodyOptions(c), model: c.model, stream };
  if (jm === 'off') {
    const i = messages.findIndex((m) => m.role === 'system');
    messages = i >= 0 ? messages.map((m, j) => (j === i ? { ...m, content: `${m.content ?? ''}\n\n${JSON_HINT}` } : m)) : [{ role: 'system', content: JSON_HINT }, ...messages];
  }
  // A message with pictures goes as OpenAI-style content parts.
  body.messages = messages.map(({ images, said: _said, ...m }) => (images?.length ? { ...m, content: [{ type: 'text', text: m.content ?? '' }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] } : m));
  const noTemp = opt(c, 'noTemperature') === true || l.noTemp;
  if (!noTemp) body.temperature = req.temperature ?? (job === 'audit' ? 0 : 0.4);
  const budget = tokenBudget(c, req);
  if (budget) {
    const o = opt(c, 'maxTokensParam');
    const param = o === 'max_tokens' || o === 'max_completion_tokens' ? o : l.tokens ?? (isOpenAI(c) ? 'max_completion_tokens' : 'max_tokens');
    body[param] = budget;
  }
  if (req.tools?.length) {
    body.tools = req.tools;
    if (req.toolChoice) body.tool_choice = typeof req.toolChoice === 'string' ? req.toolChoice : { type: 'function', function: { name: req.toolChoice.name } };
    if (req.parallelToolCalls !== undefined && !l.noParallel) body.parallel_tool_calls = req.parallelToolCalls;
  }
  if (jm === 'schema' && req.jsonSchema) body.response_format = { type: 'json_schema', json_schema: { name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: req.jsonSchema.strict ?? false } };
  else if (jm === 'object' || jm === 'schema') body.response_format = { type: 'json_object' };
  // OpenRouter's field; another server gets it only when the job option asks for it (a refusal is remembered).
  if (req.reasoningOff && (isOpenRouter(c) || opt(c, 'reasoning') === 'off') && !l.noReasoning) body.reasoning = { enabled: false };
  if (stream && !l.noStreamOptions) body.stream_options = { include_usage: true };
  return { body, json: jm === null ? 'none' : jm === 'off' ? 'prompt' : jm };
}

/** After a 400: change what we send so the same request can work. false if there is nothing to change. */
function learnFrom400(text: string, body: Record<string, unknown>, c: JobConfig, l: Learned): boolean {
  const t = text.toLowerCase();
  const mentions = (re: RegExp) => re.test(t);
  if (mentions(/stream_options|include_usage/) && body.stream_options) { l.noStreamOptions = true; return true; }
  if (mentions(/parallel_tool_calls/) && body.parallel_tool_calls !== undefined) { l.noParallel = true; return true; }
  if (mentions(/max_completion_tokens|max_tokens/) && (body.max_tokens !== undefined || body.max_completion_tokens !== undefined)) {
    const cur = body.max_tokens !== undefined ? 'max_tokens' : 'max_completion_tokens';
    const o = opt(c, 'maxTokensParam');
    if (o === 'max_tokens' || o === 'max_completion_tokens') return false;
    l.tokens = cur === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';
    return true;
  }
  if (mentions(/reasoning/) && body.reasoning !== undefined) { l.noReasoning = true; return true; }
  if (mentions(/temperature/) && body.temperature !== undefined) { l.noTemp = true; return true; }
  // llama-server, Ollama, LM Studio and vLLM word a bad response_format differently, or say nothing useful.
  const rf: any = body.response_format;
  if (rf) { l.json = rf.type === 'json_schema' ? 'object' : 'off'; return true; }
  return false;
}

/** Send a chat request, adapting to what the server accepts. */
async function chatSend(d: Deps, job: TextJob, c: JobConfig, req: ChatRequest, stream: boolean, signal?: AbortSignal): Promise<Sent & { jsonMode: ChatTimings['jsonMode'] }> {
  const known = learnedFor(job, c);
  // Changes learned from a 400 only stick once a retry works (a 400 can be about something else).
  const l: Learned = { ...known };
  let attempts = 0;
  for (let n = 0; n < 6; n++) {
    const { body, json } = buildBody(job, c, req, stream, l);
    const s = await send(d, job, c, '/chat/completions', body, signal);
    attempts += s.attempts;
    if (s.r.ok) { Object.assign(known, l); return { ...s, attempts, jsonMode: json }; }
    const text = await s.r.text().catch(() => '');
    s.guard.clear();
    if (s.r.status === 400 && learnFrom400(text, body, c, l)) continue;
    throw failure(job, c, s.r.status, text, s.r.status === 429 ? retryAfter(s.r, MAX_429_RETRIES) : undefined);
  }
  throw new ModelUnavailable(job, `The ${job} model kept rejecting the request (400)`, 400);
}

const callId = (i: number) => `call_${Date.now().toString(36)}${i}${Math.random().toString(36).slice(2, 6)}`;

/** Tool calls as the OpenAI API shapes them: an id, and arguments as a string (llama-server and Ollama sometimes differ). */
function normalizeToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  const out: ToolCall[] = [];
  raw.forEach((t: any, i) => {
    const name = t?.function?.name;
    if (typeof name !== 'string' || !name) return;
    const a = t.function.arguments;
    out.push({ id: typeof t.id === 'string' && t.id ? t.id : callId(i), type: 'function', function: { name, arguments: typeof a === 'string' ? a || '{}' : a && typeof a === 'object' ? JSON.stringify(a) : '{}' } });
  });
  return out;
}

// ---- the prompt guard: a seam for the Prompt Shield plugin ---------------------------------------------------------
//
// One guard (features/promptshield) may look at every chat request before it is queued. It returns the request to send
// (maybe with a tool result or a pasted page replaced by a note) or throws PromptBlocked. Without one, nothing changes.
export type PromptGuard = (d: Deps, job: TextJob, req: ChatRequest) => Promise<ChatRequest>;
let promptGuard: PromptGuard | null = null;
export function setPromptGuard(g: PromptGuard | null) { promptGuard = g; }

// The Tool picker plugin (features/toolpick): a decision model that reads the whole toolbox and names the few tools a
// message needs. Null = not installed, off for this chat, or it could not answer: the usual tool selection stands.
export interface ToolPick { names: string[]; mode: 'narrow' | 'add' }
export type ToolPicker = (d: Deps, ask: { text: string; harness: 'gm' | 'player' | 'helper' | 'task'; earlier?: string; tools: { name: string; description: string }[] }) => Promise<ToolPick | null>;
let toolPicker: ToolPicker | null = null;
export function setToolPicker(f: ToolPicker | null) { toolPicker = f; }
export const toolPickerNow = () => toolPicker;
const guarded = (d: Deps, job: TextJob, req: ChatRequest): Promise<ChatRequest> | ChatRequest => (promptGuard && !(d as any)[PIN] ? promptGuard(d, job, req) : req);

/**
 * A direct look by the Prompt Shield at one text, for features that decide what to do themselves (the Broker holds a
 * flagged question for the GM instead of refusing it). Null when no shield is installed or it could not answer.
 */
export interface ShieldVerdict { label: string; attack: number; flagged: boolean; cut: number }
export type ShieldCheck = (d: Deps, text: string, kind: 'player' | 'world' | 'broker', o?: { log?: boolean; job?: string }) => Promise<ShieldVerdict | null>;
let shieldChecker: ShieldCheck | null = null;
export function setShieldCheck(f: ShieldCheck | null) { shieldChecker = f; }
/** `log`: record a flagged text as held for the GM (the GM's own tries leave it out). */
export const shieldCheck = (d: Deps, text: string, kind: 'player' | 'world' | 'broker' = 'player', o: { log?: boolean; job?: string } = {}): Promise<ShieldVerdict | null> => (shieldChecker ? shieldChecker(d, text, kind, o).catch(() => null) : Promise.resolve(null));
/** Model calls made inside `fn` are not stopped for what the player typed: the caller already looked and decided. */
const shieldHandledStore = new AsyncLocalStorage<boolean>();
export const withShieldHandled = <T>(fn: () => T): T => shieldHandledStore.run(true, fn);
export const shieldHandled = () => !!shieldHandledStore.getStore();

export async function chat(d: Deps, job: TextJob, req0: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
  const req = await guarded(d, job, req0);
  return viaChain(d, job, () => screenOutgoing(d, job, messageTexts(req)), (c, sig) => chatOne(d, job, c, req, sig), { signal });
}

async function chatOne(d: Deps, job: TextJob, c: JobConfig, req0: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
  const req = reasoningFor(job, c, req0);
  const r = await chatOnce(d, job, c, req, signal);
  // A reasoning model that used the whole budget thinking: once more with twice the budget (and no thinking where that can be asked).
  return emptyForLength(r) ? chatOnce(d, job, c, widerRequest(c, req), signal) : r;
}

async function chatOnce(d: Deps, job: TextJob, c: JobConfig, req: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
  const t0 = performance.now();
  const s = await chatSend(d, job, c, req, false, signal);
  const text = new TextDecoder().decode(await readBody(s, job, c, signal));
  let j: any;
  try { j = JSON.parse(text); } catch { j = null; }
  const m = j?.choices?.[0]?.message;
  if (!m) throw new ModelUnavailable(job, `The ${job} model sent no message`);
  const toolCalls = normalizeToolCalls(m.tool_calls);
  const totalMs = performance.now() - t0;
  return {
    content: typeof m.content === 'string' ? m.content : '', toolCalls,
    finishReason: toolCalls.length && j.choices[0].finish_reason !== 'tool_calls' ? 'tool_calls' : j.choices[0].finish_reason ?? null,
    usage: j.usage, timings: { totalMs, firstByteMs: s.ttfbMs, attempts: s.attempts, jsonMode: s.jsonMode },
  };
}

// ---- chat: streaming ---------------------------------------------------------

interface PartialCall { id: string; name: string; args: string }

/**
 * Builds a ChatResult from OpenAI-style streaming chunks. Feed it the text
 * as it arrives; it understands `data:` lines, [DONE], content deltas, tool
 * call deltas (by index, with llama-server's missing ids and indexes), usage
 * chunks and in-stream errors.
 */
export class ChunkAssembler {
  content = '';
  finishReason: string | null = null;
  usage: unknown;
  done = false;
  private calls: PartialCall[] = [];
  private buf = '';
  private fullMessage = false;
  /** This server gives every call index 0. */
  private zeroOnly = false;
  private onDelta?: (text: string) => void;
  private job: Job;
  constructor(onDelta?: (text: string) => void, job: Job = 'chat') { this.onDelta = onDelta; this.job = job; }

  feed(text: string) {
    this.buf += text;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      this.line(line);
    }
  }
  end() { if (this.buf.trim()) this.line(this.buf.replace(/\r$/, '')); this.buf = ''; }

  private line(line: string) {
    if (!line.startsWith('data:')) return; // comments (": ping"), "event:", "id:" and blank lines
    const data = line.slice(5).trim();
    if (!data) return;
    if (data === '[DONE]') { this.done = true; return; }
    let j: any;
    try { j = JSON.parse(data); } catch { return; }
    if (j?.error) throw new ModelUnavailable(this.job, `The ${this.job} model failed mid-answer: ${serverMessage(JSON.stringify(j))}`);
    if (j?.usage) this.usage = j.usage;
    const ch = j?.choices?.[0];
    if (!ch) return;
    const delta = ch.delta ?? {};
    if (typeof delta.content === 'string' && delta.content) { this.content += delta.content; this.onDelta?.(delta.content); }
    else if (typeof ch.text === 'string' && ch.text && !ch.delta) { this.content += ch.text; this.onDelta?.(ch.text); }
    const tcs = delta.tool_calls;
    if (Array.isArray(tcs)) for (const t of tcs) this.toolDelta(t);
    // A server that ends the stream with a whole message instead of deltas.
    if (!ch.delta && ch.message && !this.content && !this.calls.length) {
      const m = ch.message;
      if (typeof m.content === 'string' && m.content) { this.content = m.content; this.onDelta?.(m.content); }
      for (const t of normalizeToolCalls(m.tool_calls)) this.calls.push({ id: t.id, name: t.function.name, args: t.function.arguments });
      this.fullMessage = true;
    }
    if (ch.finish_reason) this.finishReason = ch.finish_reason;
  }

  private toolDelta(t: any) {
    if (!t || typeof t !== 'object') return;
    let idx: number;
    if (Number.isInteger(t.index) && t.index >= 0 && t.index < 256) idx = t.index;
    else if (t.id && (!this.calls.length || this.calls[this.calls.length - 1].id !== t.id)) idx = this.calls.length;
    else idx = Math.max(0, this.calls.length - 1);
    // Ollama and some gateways send every parallel call with index 0: a new id with a name, once the call there is whole, is
    // the next call (and nameless pieces that follow belong to it).
    if (t.index === 0 && this.calls.length) {
      const same = t.id ? this.calls.findIndex((c) => c.id === t.id) : -1;
      const last = this.calls[this.calls.length - 1];
      const whole = () => { if (!last.args.trim()) return true; try { JSON.parse(last.args); return true; } catch { return false; } };
      if (t.id && t.function?.name && last.id && same < 0 && whole()) { this.zeroOnly = true; idx = this.calls.length; }
      else if (this.zeroOnly) idx = same >= 0 ? same : this.calls.length - 1;
    }
    // Indexes may skip or start at 1; keep them in order of arrival.
    while (this.calls.length <= idx) this.calls.push({ id: '', name: '', args: '' });
    const e = this.calls[idx];
    if (typeof t.id === 'string' && t.id && !e.id) e.id = t.id;
    const f = t.function ?? {};
    if (typeof f.name === 'string' && f.name) { if (!e.name) e.name = f.name; else if (e.name !== f.name) e.name += f.name; }
    if (typeof f.arguments === 'string') e.args += f.arguments;
    else if (f.arguments && typeof f.arguments === 'object') e.args += JSON.stringify(f.arguments);
  }

  toolCalls(): ToolCall[] {
    return this.calls.filter((c) => c.name).map((c, i) => ({ id: c.id || callId(i), type: 'function' as const, function: { name: c.name, arguments: c.args.trim() || '{}' } }));
  }
  get assembledWhole() { return this.fullMessage; }
}

/**
 * Like chat(), but streams: onDelta gets each piece of content as it
 * arrives, and the returned ChatResult is the same one chat() would give.
 * Tool calls arrive in pieces and are assembled before returning. Pass a
 * signal to stop early (it throws AbortError; keep what onDelta gave you).
 */
export async function chatStream(d: Deps, job: TextJob, req0: ChatRequest, onDelta: (text: string) => void, signal?: AbortSignal): Promise<ChatResult> {
  const req = await guarded(d, job, req0);
  // Once text has reached the caller the answer cannot be started again somewhere else.
  let started = false;
  return viaChain(d, job, () => screenOutgoing(d, job, messageTexts(req)), (c, sig) => chatStreamOne(d, job, c, req, (t) => { started = true; onDelta(t); }, sig), { mayRetry: () => !started, signal });
}

async function chatStreamOne(d: Deps, job: TextJob, c: JobConfig, req0: ChatRequest, onDelta: (text: string) => void, signal?: AbortSignal): Promise<ChatResult> {
  const req = reasoningFor(job, c, req0);
  const r = await chatStreamOnce(d, job, c, req, onDelta, signal);
  // Nothing was streamed (the budget went on thinking): try again wider.
  return emptyForLength(r) ? chatStreamOnce(d, job, c, widerRequest(c, req), onDelta, signal) : r;
}

async function chatStreamOnce(d: Deps, job: TextJob, c: JobConfig, req: ChatRequest, onDelta: (text: string) => void, signal?: AbortSignal): Promise<ChatResult> {
  const t0 = performance.now();
  const s = await chatSend(d, job, c, req, true, signal);
  let firstTokenMs: number | undefined;
  const asm = new ChunkAssembler((t) => { if (firstTokenMs === undefined) firstTokenMs = performance.now() - t0; onDelta(t); }, job);
  const timings = (): ChatTimings => ({ totalMs: performance.now() - t0, firstByteMs: s.ttfbMs, firstTokenMs, attempts: s.attempts, jsonMode: s.jsonMode });
  try {
    const type = s.r.headers.get('content-type') ?? '';
    if (!s.r.body || (/json/i.test(type) && !/event-stream/i.test(type))) {
      // A server that ignored stream: true and answered with one JSON message.
      const j: any = await s.r.json().catch(() => null);
      const m = j?.choices?.[0]?.message;
      if (!m) throw new ModelUnavailable(job, `The ${job} model sent no message`);
      const toolCalls = normalizeToolCalls(m.tool_calls);
      const text = typeof m.content === 'string' ? m.content : '';
      if (text) { firstTokenMs = performance.now() - t0; onDelta(text); }
      return { content: text, toolCalls, finishReason: toolCalls.length ? 'tool_calls' : j.choices[0].finish_reason ?? null, usage: j.usage, timings: timings() };
    }
    const reader = s.r.body.getReader();
    const dec = new TextDecoder();
    // A stalled body must not outlive the guard (a timeout or the caller's abort), whatever fetch does with its signal.
    const gone = new Promise<never>((_, rej) => { if (s.guard.signal.aborted) rej(new DOMException('Aborted', 'AbortError')); else s.guard.signal.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true }); });
    gone.catch(() => {});
    try {
      for (;;) {
        const { value, done } = await Promise.race([reader.read(), gone]);
        if (done) break;
        s.guard.touch();
        asm.feed(dec.decode(value, { stream: true }));
        if (asm.done) break;
      }
    } catch (err: any) {
      if (s.guard.timedOut) throw tooSlow(job, `The ${job} model stopped sending for ${Math.round(timeoutFor(job, c) / 1000)}s (raise timeoutMs in the job's options if it is just slow)`);
      if (err?.name === 'AbortError' || signal?.aborted) throw err?.name === 'AbortError' ? err : new DOMException('Aborted', 'AbortError');
      if (err instanceof ModelUnavailable) throw err;
      throw new ModelUnavailable(job, `The ${job} model's stream broke: ${String(err?.message ?? err).slice(0, 160)}`);
    } finally {
      reader.cancel().catch(() => { /* already closed */ });
    }
    asm.feed(dec.decode());
    asm.end();
  } finally {
    s.guard.clear();
  }
  const toolCalls = asm.toolCalls();
  if (!asm.content && !toolCalls.length && asm.finishReason === null) throw new ModelUnavailable(job, `The ${job} model sent no message`);
  return { content: asm.content, toolCalls, finishReason: toolCalls.length ? 'tool_calls' : asm.finishReason, usage: asm.usage, timings: timings() };
}

/** A JSON answer from a chat job, or null if the model is missing or its reply isn't JSON. Never throws for a model problem. */
export async function chatJson<T = any>(d: Deps, job: TextJob, messages: ChatMessage[], signal?: AbortSignal, opts: { schema?: ChatRequest['jsonSchema']; maxTokens?: number; noThink?: boolean; throwUnavailable?: boolean } = {}): Promise<T | null> {
  try {
    const r = await chat(d, job, { messages, json: true, jsonSchema: opts.schema, maxTokens: opts.maxTokens, temperature: 0, noThink: opts.noThink }, signal);
    const t = r.content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
    const s = t.indexOf('{');
    const e = t.lastIndexOf('}');
    return s >= 0 && e > s ? JSON.parse(t.slice(s, e + 1)) : null;
  } catch (err) {
    if (err instanceof SyntaxError || (err instanceof ModelUnavailable && !opts.throwUnavailable)) return null;
    throw err;
  }
}

// ---- audio: speech to text -------------------------------------------------

export interface TranscriptWord { word: string; start: number; end: number; probability?: number }
export interface TranscriptSegment { start: number; end: number; text: string; avgLogprob?: number; noSpeechProb?: number; compressionRatio?: number; words?: TranscriptWord[] }
export interface Transcript { text: string; language?: string; segments: TranscriptSegment[] }

/**
 * Speech to text. Asks for verbose_json (segments with their log probability, no-speech probability and compression
 * ratio, which the audio engine uses to drop hallucinations). `temperature` is left out unless set, so the server's own
 * fallback schedule runs (a fixed 0 makes some servers loop on noise); a list is sent only to a job that says
 * `temperatureFallback: true`. `model` overrides the job's model (the post-session refine pass).
 */
export async function transcribe(d: Deps, audio: Uint8Array, mime: string, opts: TranscribeOpts = {}, signal?: AbortSignal): Promise<Transcript> {
  return viaChain(d, 'audio', () => screenOutgoing(d, 'audio', [opts.prompt]), (c, sig) => transcribeOne(d, c, audio, mime, opts, sig), { signal });
}

export interface TranscribeOpts { prompt?: string; language?: string; filename?: string; temperature?: number | number[]; model?: string; durationMs?: number }

/**
 * whisper.cpp's `audio_ctx` for a clip: Whisper always encodes a 30 s window (1500 positions, 50 a second), so an
 * 8 s chunk spends most of the encoder on padding. A window just bigger than the clip (one second spare, rounded up
 * to 64) does the same work on about a third of it. `audioCtx: true` sizes it per clip (only when the clip length is
 * known), a number is sent as it is, anything else sends nothing (the server's default: the whole 30 s).
 */
export function audioCtxFor(setting: unknown, durationMs?: number): number | null {
  if (typeof setting === 'number' && Number.isFinite(setting) && setting >= 0) return Math.min(1500, Math.round(setting));
  if (setting !== true || !durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  const n = Math.ceil(((durationMs / 1000) + 1) * 50 / 64) * 64;
  return n >= 1500 ? null : Math.max(256, n);
}

/**
 * whisper.cpp's server gives tokens, not words: a word's later pieces come without the leading space (" Thess", "aly").
 * When a segment's words carry leading spaces, a piece without one is joined to the word before (its end and the lower
 * of the two probabilities). OpenAI-style words carry no spaces at all and are left as they are.
 */
export function joinPieces<W extends { word: string; start: number; end: number; probability?: number }>(ws: W[]): W[] {
  if (!ws.some((w) => /^\s/.test(w.word))) return ws;
  const out: W[] = [];
  for (const w of ws) {
    const last = out[out.length - 1];
    if (last && w.word && !/^\s/.test(w.word) && /[\p{L}\p{N}'-]/u.test(w.word[0])) {
      out[out.length - 1] = { ...last, word: last.word + w.word, end: Math.max(last.end, w.end), probability: last.probability === undefined || w.probability === undefined ? last.probability ?? w.probability : Math.min(last.probability, w.probability) };
    } else out.push({ ...w });
  }
  return out;
}

async function transcribeOne(d: Deps, c: JobConfig, audio: Uint8Array, mime: string, opts: TranscribeOpts, signal?: AbortSignal): Promise<Transcript> {
  const fd = new FormData();
  fd.append('file', new Blob([audio], { type: mime }), opts.filename ?? `chunk.${mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : 'webm'}`);
  fd.append('model', opts.model || c.model);
  fd.append('response_format', 'verbose_json');
  fd.append('timestamp_granularities[]', 'word');
  fd.append('timestamp_granularities[]', 'segment');
  if (opts.prompt) fd.append('prompt', opts.prompt.slice(0, 900));
  if (opts.language) fd.append('language', opts.language);
  const actx = audioCtxFor(opt(c, 'audioCtx'), opts.durationMs);
  if (actx !== null) fd.append('audio_ctx', String(actx));
  if (typeof opts.temperature === 'number') fd.append('temperature', String(opts.temperature));
  else if (Array.isArray(opts.temperature) && opt(c, 'temperatureFallback') === true) fd.append('temperature', opts.temperature.join(','));
  const r = await post(d, 'audio', c, '/audio/transcriptions', fd, signal);
  const j: any = await r.json().catch(() => ({}));
  const segs: TranscriptSegment[] = (Array.isArray(j.segments) ? j.segments : []).map((s: any) => ({
    start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text ?? '').trim(),
    avgLogprob: typeof s.avg_logprob === 'number' ? s.avg_logprob : undefined,
    noSpeechProb: typeof s.no_speech_prob === 'number' ? s.no_speech_prob : undefined,
    compressionRatio: typeof s.compression_ratio === 'number' ? s.compression_ratio : undefined,
    words: Array.isArray(s.words) ? joinPieces(s.words.map((w: any) => ({ word: String(w.word ?? ''), start: Number(w.start) || 0, end: Number(w.end) || 0, probability: typeof w.probability === 'number' ? w.probability : undefined }))) : undefined,
  }));
  // Some servers put words at the top level only.
  if (Array.isArray(j.words) && segs.length && !segs.some((s) => s.words)) {
    for (const s of segs) s.words = j.words.filter((w: any) => w.start >= s.start && w.end <= s.end + 0.01).map((w: any) => ({ word: String(w.word), start: Number(w.start), end: Number(w.end), probability: w.probability }));
  }
  if (!segs.length && j.text) segs.push({ start: 0, end: Number(j.duration) || 0, text: String(j.text).trim() });
  return { text: String(j.text ?? segs.map((s) => s.text).join(' ')).trim(), language: j.language, segments: segs };
}

// ---- voice: text to speech -------------------------------------------------

export async function speak(d: Deps, text: string, opts: { voice?: string; speed?: number; format?: 'mp3' | 'wav' | 'opus' } = {}, signal?: AbortSignal): Promise<{ audio: Uint8Array; mime: string }> {
  return viaChain(d, 'voice', () => screenOutgoing(d, 'voice', [text]), (c, sig) => speakOne(d, c, text, opts, sig), { signal });
}

/** ElevenLabs speaks its own API (not OpenAI's /audio/speech): an xi-api-key header and the voice id in the path. */
export const isElevenLabs = (baseUrl: string) => /(^|\/\/|\.)elevenlabs\.io(\/|:|$)/i.test(baseUrl);

/**
 * The voice when nothing picked one: the job option `voice`, else a voice the provider has. Kokoro (and Argos) know
 * af_heart; OpenAI's models (direct or through OpenRouter) know marin; ElevenLabs needs a voice id picked in Models.
 */
export function defaultVoice(c: JobConfig): string {
  const v = typeof c.options?.voice === 'string' ? c.options.voice.trim() : '';
  if (v) return v;
  if (isElevenLabs(c.baseUrl)) return '';
  if (/(^|\/)(gpt-[\w.-]*tts|tts-1)/i.test(c.model)) return 'marin';
  // OpenRouter's other speech models each have their own voices (voices.ts lists them): leave it to the provider.
  if (/(^|\/\/|\.)openrouter\.ai(\/|:|$)/i.test(c.baseUrl)) return '';
  return 'af_heart';
}

/** Speak with one given model, outside the job's chain (the Models page tries a voice before it is saved). */
export const speakWith = (d: Deps, c: JobConfig, text: string, opts: { voice?: string; speed?: number; format?: 'mp3' | 'wav' | 'opus' } = {}, signal?: AbortSignal) => speakOne(d, c, text, opts, signal);

async function speakOne(d: Deps, c: JobConfig, text: string, opts: { voice?: string; speed?: number; format?: 'mp3' | 'wav' | 'opus' }, signal?: AbortSignal): Promise<{ audio: Uint8Array; mime: string }> {
  const format = opts.format ?? 'mp3';
  const voice = opts.voice || defaultVoice(c);
  if (isElevenLabs(c.baseUrl)) {
    if (!voice) throw new ModelUnavailable('voice', 'Pick a voice for ElevenLabs in Models (Voice: Default voice)');
    const r = await post(d, 'voice', c, `/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, { text: text.slice(0, 4000), model_id: c.model && c.model !== 'default' ? c.model : 'eleven_multilingual_v2', ...(opts.speed && opts.speed !== 1 ? { voice_settings: { speed: opts.speed } } : {}) }, signal);
    return { audio: new Uint8Array(await r.arrayBuffer()), mime: 'audio/mpeg' };
  }
  const ask = (fmt: string) => post(d, 'voice', c, '/audio/speech', { ...bodyOptions(c), model: c.model, input: text.slice(0, 4000), ...(voice ? { voice } : {}), speed: opts.speed ?? 1, response_format: fmt }, signal);
  let r: Response;
  let sent: string = format;
  try { r = await ask(format); }
  catch (e: any) {
    // Some providers (seen on OpenRouter) take only certain formats and say which: ask again in one the browser plays.
    const m = /response_format[^.]*not supported[^]*?Supported:\s*([\w ,]+)/i.exec(String(e?.message ?? ''));
    if (!m) throw e;
    const ok = m[1].toLowerCase().split(/[\s,]+/).filter(Boolean);
    const next = ['mp3', 'wav', 'opus', 'aac', 'flac', 'pcm'].find((f) => f !== format && ok.includes(f));
    if (!next) throw e;
    sent = next;
    r = await ask(next);
  }
  const buf = new Uint8Array(await r.arrayBuffer());
  // Raw PCM (OpenAI's convention: 24 kHz, 16-bit, mono) gets a WAV header so a browser can play it.
  if (sent === 'pcm') return { audio: pcmToWav(buf, 24000), mime: 'audio/wav' };
  const mime = r.headers.get('content-type');
  return { audio: buf, mime: mime && !/octet-stream/i.test(mime) ? mime : (sent === 'mp3' ? 'audio/mpeg' : sent === 'wav' ? 'audio/wav' : sent === 'aac' ? 'audio/aac' : sent === 'flac' ? 'audio/flac' : 'audio/ogg') };
}

/** A WAV file around raw 16-bit little-endian mono PCM. */
export function pcmToWav(pcm: Uint8Array, rate: number): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const tag = (o: number, t: string) => { for (let i = 0; i < 4; i++) out[o + i] = t.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

// ---- extra: embeddings -----------------------------------------------------

/** What a text is to the embeddings model: a stored library text, a search question, or neither (no prefix). */
export type EmbedRole = 'document' | 'query';
/** The prefix a model's options ask for in front of texts of this role ('' for none). */
export function embedPrefix(c: JobConfig | null | undefined, role?: EmbedRole): string {
  const v = role === 'document' ? c?.options?.docPrefix : role === 'query' ? c?.options?.queryPrefix : undefined;
  return typeof v === 'string' ? v.slice(0, 100) : '';
}

/**
 * Search questions repeat within a session (the same names come up again and again), and a query embedding is
 * nearly all of a semantic search's time (300-1,200 ms on a cloud model). So query vectors are kept per model, in
 * memory, for an hour (ALX_QUERY_EMBED_CACHE entries, default 2000; 0 turns it off). The same question asked twice
 * at once makes one request. Stored library texts ('document') are never cached here.
 */
const QUERY_TTL_MS = 3_600_000;
const queryVecs = new Map<string, { at: number; v: Promise<number[]> }>();
export const clearQueryEmbedCache = () => queryVecs.clear();
const queryCap = (d: Deps) => { const n = Number(d.env.ALX_QUERY_EMBED_CACHE ?? 2000); return Number.isFinite(n) ? Math.max(0, Math.min(100_000, n)) : 2000; };

export async function embed(d: Deps, texts: string[], signal?: AbortSignal, role?: EmbedRole): Promise<number[][]> {
  return viaChain(d, 'extra', () => screenOutgoing(d, 'extra', texts), async (c, sig) => {
    // The prefix is per model (a fallback model may want none), so it is added here, after the guard read the plain texts.
    const pre = embedPrefix(c, role);
    const send = async (input: string[]) => {
      const r = await post(d, 'extra', c, '/embeddings', { model: c.model, input: pre ? input.map((t) => pre + t) : input }, sig);
      const j: any = await r.json().catch(() => ({}));
      return (j.data ?? []).map((x: any) => x.embedding as number[]) as number[][];
    };
    const cap = role === 'query' ? queryCap(d) : 0;
    if (!cap || texts.length > 8) return send(texts);
    const now = Date.now();
    const keyOf = (t: string) => `${c.baseUrl}|${c.model}|${pre}|${t.trim().toLowerCase().replace(/\s+/g, ' ')}`;
    const keys = texts.map(keyOf);
    const todo = [...new Set(keys.filter((k) => { const e = queryVecs.get(k); return !e || now - e.at > QUERY_TTL_MS; }))];
    if (todo.length) {
      const idx = new Map(keys.map((k, i) => [k, i]));
      const batch = send(todo.map((k) => texts[idx.get(k)!]));
      todo.forEach((k, i) => {
        const v = batch.then((all) => { if (!all[i]?.length) throw new Error('no vector'); return all[i]; });
        v.catch(() => { if (queryVecs.get(k)?.v === v) queryVecs.delete(k); });
        queryVecs.delete(k);
        queryVecs.set(k, { at: now, v });
      });
      while (queryVecs.size > cap) queryVecs.delete(queryVecs.keys().next().value!);
    }
    try {
      return await Promise.all(keys.map((k) => { const e = queryVecs.get(k)!; queryVecs.delete(k); queryVecs.set(k, e); return e.v; }));
    } catch (e: any) {
      if (e?.message === 'no vector') return texts.map(() => []);
      // The request was another caller's, who gave up (or made way for the GM): this caller did not, so it asks itself.
      if (e?.name === 'AbortError' && !sig?.aborted) return send(texts);
      throw e;
    }
  }, { signal });
}

// ---- listen: Bard, the music listener ----------------------------------------
// A CLAP model (bard/): audio clips and short texts land in one space, so a clip can be scored against tag words.
// Clips are raw float32 PCM, mono, 48 kHz, all the same length; the model is the job's model name (a short name such
// as "music-speech" or "general", or the full id), so one Bard serves both.

export const LISTEN_RATE = 48_000;

const vectorsOf = (j: any, want: number, job: Job): number[][] => {
  const e = j?.embeddings;
  if (!Array.isArray(e) || e.length !== want || e.some((v: unknown) => !Array.isArray(v) || !v.length || (v as unknown[]).some((x) => typeof x !== 'number'))) throw new ModelUnavailable(job, 'Bard sent no vectors');
  return e as number[][];
};

/** One vector per clip. */
export async function listenAudio(d: Deps, clips: Float32Array[], signal?: AbortSignal): Promise<{ vectors: number[][]; model: string }> {
  if (!clips.length) return { vectors: [], model: jobConfig(d, 'listen')?.model ?? '' };
  const len = clips[0].length;
  if (clips.some((c) => c.length !== len)) throw new Error('listenAudio: every clip must be the same length');
  const all = new Float32Array(len * clips.length);
  clips.forEach((c, i) => all.set(c, i * len));
  // Little-endian float32 on the wire (every platform Node runs on stores Float32Array little-endian).
  const body = new Uint8Array(all.buffer);
  return viaChain(d, 'listen', () => {}, async (c, sig) => {
    const q = new URLSearchParams({ clips: String(clips.length), ...(c.model && c.model !== 'default' ? { model: c.model } : {}) });
    const r = await post(d, 'listen', c, `/clap/audio?${q}`, body, sig);
    const j: any = await r.json().catch(() => ({}));
    return { vectors: vectorsOf(j, clips.length, 'listen'), model: typeof j.model === 'string' && j.model ? j.model : c.model };
  }, { signal });
}

/** One vector per text (tag words such as "tense orchestral battle music"). */
export async function listenText(d: Deps, texts: string[], signal?: AbortSignal): Promise<{ vectors: number[][]; model: string }> {
  if (!texts.length) return { vectors: [], model: jobConfig(d, 'listen')?.model ?? '' };
  return viaChain(d, 'listen', () => screenOutgoing(d, 'listen', texts), async (c, sig) => {
    const r = await post(d, 'listen', c, '/clap/text', { texts, ...(c.model && c.model !== 'default' ? { model: c.model } : {}) }, sig);
    const j: any = await r.json().catch(() => ({}));
    return { vectors: vectorsOf(j, texts.length, 'listen'), model: typeof j.model === 'string' && j.model ? j.model : c.model };
  }, { signal });
}

// ---- rerank: put the best documents first ----------------------------------

export interface RerankHit { index: number; score: number }

/**
 * Score documents against a query (POST {base}/rerank, the Cohere/Jina/Argos
 * shape). Returns the best `topN` as { index into documents, score }, best
 * first. Documents go through the classified screen like any outgoing text,
 * on the fallback too. Callers set a deadline with `signal`.
 */
export async function rerank(d: Deps, query: string, documents: string[], opts: { topN?: number } = {}, signal?: AbortSignal): Promise<RerankHit[]> {
  const topN = Math.max(1, Math.min(opts.topN ?? documents.length, documents.length));
  return viaChain(d, 'rerank', () => screenOutgoing(d, 'rerank', [query, ...documents]), async (c, sig) => {
    const r = await post(d, 'rerank', c, '/rerank', { model: c.model, query, documents, top_n: topN }, sig);
    const j: any = await r.json().catch(() => ({}));
    const list: any[] = Array.isArray(j.results) ? j.results : Array.isArray(j.data) ? j.data : [];
    const out: RerankHit[] = [];
    for (const x of list) {
      const index = Number(x?.index);
      const score = Number(x?.relevance_score ?? x?.score);
      if (Number.isInteger(index) && index >= 0 && index < documents.length && Number.isFinite(score)) out.push({ index, score });
    }
    if (!out.length) throw new ModelUnavailable('rerank', 'The rerank model sent no results');
    return out.sort((a, b) => b.score - a.score).slice(0, topN);
  }, { signal });
}

/**
 * Reorder `items` (a search's top hits) with the rerank job, within `budgetMs`.
 * Anything that goes wrong (no rerank job, too slow, an error, a refused
 * classified document) leaves the order as it was. `textOf` must read the same
 * viewer's copy of the item the search itself used. Items the reranker did not
 * return keep their relative order after the ones it did.
 */
export async function rerankItems<T>(d: Deps, query: string, items: T[], textOf: (item: T) => string, opts: { budgetMs?: number; top?: number } = {}): Promise<T[]> {
  if (items.length < 2 || !hasJob(d, 'rerank') || !query.trim()) return items;
  const top = Math.min(opts.top ?? 20, items.length);
  const head = items.slice(0, top);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.budgetMs ?? 300);
  try {
    const hits = await rerank(d, query.slice(0, 500), head.map((x) => textOf(x).slice(0, 1500)), { topN: top }, ctl.signal);
    const seen = new Set<number>();
    const first = hits.filter((h) => !seen.has(h.index) && seen.add(h.index)).map((h) => head[h.index]);
    return [...first, ...head.filter((_, i) => !seen.has(i)), ...items.slice(top)];
  } catch { return items; } finally { clearTimeout(timer); }
}

// ---- shield: the Prompt Shield over an API -----------------------------------------------------------------------
//
// A sequence classifier served the way Hugging Face's text-embeddings-inference serves one (POST {base}/predict with
// { inputs: [...] }; one list of { label, score } per input). Argos, or any server with the same route, works too. The
// base URL is the server's root; a trailing /v1 is dropped (the route is not an OpenAI one).
export type ShieldLabels = Record<string, number>;
export async function shieldPredict(d: Deps, inputs: string[], signal?: AbortSignal): Promise<ShieldLabels[]> {
  if (!inputs.length) return [];
  return viaChain(d, 'shield', () => screenOutgoing(d, 'shield', inputs), async (c0, sig) => {
    const c = { ...c0, baseUrl: c0.baseUrl.replace(/\/v1\/?$/, '') };
    // Each input in a list of its own: a bare list of two strings is read as a sentence PAIR by text-embeddings-inference.
    // At most 32 a request (its default max_client_batch_size).
    const lists: any[] = [];
    for (let i = 0; i < inputs.length; i += 32) {
      const part = inputs.slice(i, i + 32);
      const r = await post(d, 'shield', c, '/predict', { inputs: part.map((t) => [t]), truncate: true, raw_scores: false }, sig);
      const j: any = await r.json().catch(() => null);
      // A batch comes back as a list of lists (one input may come back flat).
      lists.push(...(Array.isArray(j) ? (part.length === 1 && j.length && !Array.isArray(j[0]) ? [j] : j) : []));
    }
    const out = lists.map((l) => Object.fromEntries((Array.isArray(l) ? l : []).filter((x) => x && typeof x.label === 'string' && Number.isFinite(Number(x.score))).map((x) => [String(x.label).toUpperCase(), Number(x.score)])));
    if (out.length !== inputs.length || out.some((o) => !Object.keys(o).length)) throw new ModelUnavailable('shield', 'The shield model sent no labels (is it a text-classification model on a /predict route?)');
    return out;
  }, { signal });
}
