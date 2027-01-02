// Admin → Models: providers (where models live) and the model jobs (core/ai.ts)
// that pick a provider and a model, with an optional fallback.
//
// Saved settings win; a job with nothing saved (or switched off) falls back to
// the environment (ALX_MODEL_<JOB>_URL ...). API keys are write-only.
//
//   GET    /api/admin/models                      { jobs, providers }
//   PUT    /api/admin/models                      { jobs: { chat: { providerId, model, options, enabled, gameNight, fallback } } } (keepWarm: old name for gameNight)
//   GET    /api/admin/models/status               loaded / unloaded per job and provider (asks the servers)
//   POST   /api/admin/models/providers            add a provider
//   PUT    /api/admin/models/providers/:id        change one (apiKey "••••" or missing keeps the key)
//   DELETE /api/admin/models/providers/:id
//   POST   /api/admin/models/discover             list a provider's models and suggest a model per job
//   GET    /api/admin/models/providers/:id/voices preset voices (Argos GET /v1/audio/voices)
//   POST   /api/admin/models/voices               the Voice job's voices ({ providerId, model } before saving), voices.ts
//   POST   /api/admin/models/voice-test           { providerId, model, voice, text }: the test phrase as audio
//   POST   /api/admin/models/:job/test            ?which=fallback tests the fallback
//   POST   /api/admin/models/:job/warm            a tiny request so the model is loaded
//   GET    /api/admin/models/lifecycle            game night: phase, why it is live, held models, per provider backend (probed once, cached), per job policy
//   PUT    /api/admin/models/lifecycle            { graceMinutes, policies: { chat: 'hold' | 'ondemand' } }
//   POST   /api/admin/models/game-night/start     the GM's "Start game night" (also what the Start test button does)
//   POST   /api/admin/models/game-night/end       { now: true } skips the grace period
//   POST   /api/admin/models/providers/:id/detect probe the backend type again (PUT a provider with { backend } to override)
//   POST   /api/admin/models/unload-all           "Release models now": each job model on a backend that can unload
//   GET    /api/admin/models/vram                 per Argos provider: GET /api/pool + /running, the job-model budget, the config snippets
//   GET    /api/admin/models/queue                running and waiting per model, and the GM-first setting
//   PUT    /api/admin/models/gm-first             { preempt, reserve, holdPlayers }: how hard the GM's requests go first (core/ai.ts)
//   GET    /api/worlds/:world/models/ready        GM only: which local jobs are ready (for the table page card)
//   GET|PUT /api/admin/models/gm-access           how far a GM may change models from the table; the GM's own routes: gmswitch.ts
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts'; // type only: a runtime import would deadlock the registry's top-level await
import { all, one, run, type DB } from '../../core/db.ts';
import { ctx, names } from '../../routes/_shared.ts';
import { requireGM, type Auth } from '../../core/auth.ts';
import { HttpError, now } from '../../core/util.ts';
import { ALL_JOBS, CHAT_PARTS, clearJobHealth, hasJob, JOBS, activeJobs, ownJobConfig, chat, chainFor, speakWith, gateStats, askingIn, embed, normalizeGmFirst, setGmFirstResolver, GM_FIRST_DEFAULTS, type GmFirst, jobConfig, inferLocation, pinned, rerank, setJobResolver, speak, transcribe, ModelUnavailable, type Job, type JobConfig, type Location } from '../../core/ai.ts';
import { argosWebUrl, discover, fetchVoices, listModels, type ModelStatus } from './argos.ts';
import { forgetVoices, voicesFor } from './voices.ts';
import { testJob } from './probe.ts';
import { accessFor, attachHealthNotices, gmAccessAdminRoutes, gmSwitchRoutes, reindexAll, tellChanged } from './gmswitch.ts';
import { startBulkIfBacklog } from '../search/bulkbuild.ts';
import { argosSnippets, budgetFor, readArgos } from './pool.ts';
import { attachSessionEvents, getLifecycleSettings, getPolicy, lifecycleTick, lifecycleView, localJobs, releaseNow, setLifecycleSettings, setManual, setPolicy, startLifecycle, targetsFor, unloadEverything, warmSnapshot, POLICY_DEFAULTS, POLICIES, sessionLive, type Policy } from './lifecycle.ts';
import { BACKENDS, backendOf, cachedBackend, describeBackend, isHosted, providerSettings, setProviderSettings } from './backends.ts';
import { KINDS, MASK, createProvider, getProvider, guessKind, listProviders, metaGet, metaSet, migrateJobsToProviders, normalizeBase, type Kind, type ProviderRow } from './providers.ts';

export { MASK };
export { argosWebUrl, discover, suggestJobs, normalizeModel } from './argos.ts';

interface Row {
  job: string; base_url: string; model: string; api_key: string; options: string; enabled: number; updated_at: string;
  provider_id: string; fallback_provider_id: string; fallback_model: string; fallback_options: string; allow_cloud_fallback: number; keep_warm: number;
}

const USES: Record<Job, string> = {
  chat: 'Minerva, player Ask, The Broker’s answers, summaries',
  audit: 'Question routing and spoiler checks (small model)',
  audio: 'Speech to text',
  voice: 'Text to speech',
  extra: 'Historian: embeddings for search and matching',
  listen: 'Bard (optional): the music listener. A CLAP model (the bard/ service) hears the music library so the music tagger can tag it by its sound. Model: music-speech (default) or general (also knows sound effects)',
  shield: 'Prompt Shield (optional): a small classifier (CPU is enough) that spots prompt injections and jailbreaks in what players type and in world text or tool results before an assistant reads them. A text-classification server with a /predict route (Hugging Face text-embeddings-inference). Not set: the Prompt Shield plugin can run its model on this server itself',
  rerank: 'Arbiter (optional): ranks the top search results and lists such as downtime activities (stays out of the way when slow), and checks session recaps for GM secrets (the audit model does it when Arbiter is not set)',
  gm: 'Minerva, the GM’s assistant. Not set: the Chat model',
  player: 'What players ask: The Broker and their Squire chat. Not set: the Chat model',
  bible: 'Reading pages for the story bible. Not set: the Chat model',
  night: 'The daily story bible batch when few pages changed (world setting modelsBigAt, 40 pages by default): a small model, so the big one is not loaded for a small edit. Not set: the Story bible model reads every batch',
  helper: 'Squire, the players’ quick helper: a small model (4B or less) for rules, turn options and sheet summaries. Not set: The Broker (players) model',
  vision: 'Oracle, map vision: a model that can see pictures reads a map (where the rooms are) so the assistant uncovers fog in the right place. Not set: Minerva’s model (the GM assistant), if it can see pictures',
  alt: 'ALT: a second model the GM sends one request to with the ALT button in Minerva’s chats and the quick chat (often a fast frontier model). It gets the message, the chat so far and Minerva’s context for it (GM notes included) and has no tools. Not set: no ALT button',
  pick: 'Tool picker (optional): a decision model that reads every tool before an assistant answers and names the one to four the message needs (the Tool picker plugin). Gemma 4 26B-A4B picked right 29 of 30 in the house test; Mistral Nemo 12B 27 of 30. Not set: tools are chosen by words and meaning as before',
};

const saved = (d: Deps, job: Job) => one<Row>(d.db, 'SELECT * FROM models_jobs WHERE job = ?', job);
const audit = (d: Deps, accountId: string | null, action: string, detail: string) =>
  run(d.db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (NULL, ?, ?, ?, ?)', accountId, action, detail, now());
const auditIn = (d: Deps, worldId: string | null, accountId: string | null, action: string, detail: string) =>
  run(d.db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail, now());
const who = (res: any) => (res.locals.auth as Auth).account.id;

function parseOptions(s: string): Record<string, unknown> {
  try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

function cfgOf(p: ProviderRow, model: string, options: Record<string, unknown>): JobConfig {
  return {
    baseUrl: p.base_url.replace(/\/$/, ''), apiKey: p.api_key || undefined, model: model || 'default',
    options: Object.keys(options).length ? options : undefined, providerId: p.id, location: p.location,
  };
}

function fromSaved(d: Deps, job: Job): JobConfig | null {
  const r = saved(d, job);
  if (!r || !r.enabled) return null;
  if (r.provider_id) {
    const p = getProvider(d.db, r.provider_id);
    if (!p) return null;
    const c = cfgOf(p, r.model, parseOptions(r.options));
    const fp = getProvider(d.db, r.fallback_provider_id);
    if (fp) { c.fallback = cfgOf(fp, r.fallback_model || r.model, parseOptions(r.fallback_options)); c.allowCloudFallback = !!r.allow_cloud_fallback; }
    return c;
  }
  if (!r.base_url) return null;
  const opts = parseOptions(r.options);
  return { baseUrl: r.base_url.replace(/\/$/, ''), apiKey: r.api_key || undefined, model: r.model || 'default', options: Object.keys(opts).length ? opts : undefined };
}

// Set when the feature loads. A null answer makes jobConfig() use the environment.
setJobResolver((d, job) => fromSaved(d, job));
/** How hard the GM's requests go first (core/ai.ts, the queue), saved in Admin → Models → GPU & queue. */
export function getGmFirst(db: DB): GmFirst {
  try { return normalizeGmFirst(JSON.parse(metaGet(db, 'gm_first') ?? 'null')); } catch { return GM_FIRST_DEFAULTS; }
}
// Read on every model call: one small row, and a change takes effect for the next request.
setGmFirstResolver((d) => (d.db ? getGmFirst(d.db) : GM_FIRST_DEFAULTS));

const usedBy = (d: Deps, pid: string): Job[] =>
  all<Row>(d.db, 'SELECT job, provider_id, fallback_provider_id FROM models_jobs WHERE provider_id = ? OR fallback_provider_id = ?', pid, pid).map((r) => r.job as Job);

function providerView(d: Deps, p: ProviderRow) {
  return {
    id: p.id, name: p.name, kind: p.kind, baseUrl: p.base_url, apiKey: p.api_key ? MASK : '', location: p.location,
    ...(p.kind === 'argos' ? { webUrl: argosWebUrl(p.base_url) } : {}),
    usedBy: usedBy(d, p.id),
    addedBy: p.added_by ? (one<{ display_name: string }>(d.db, 'SELECT display_name FROM accounts WHERE id = ?', p.added_by)?.display_name ?? 'a GM') : null,
    backend: { ...describeBackend(cachedBackend(d, p.id, p.base_url)?.backend ?? (p.location === 'cloud' || p.kind === 'openai' ? 'hosted' : 'generic'), providerSettings(d, p.id)), detected: cachedBackend(d, p.id, p.base_url)?.backend ?? null, override: providerSettings(d, p.id).backend, ttl: providerSettings(d, p.id).ttl, pingMinutes: providerSettings(d, p.id).pingMinutes },
  };
}

/** The model last saved for this job on a local and on a cloud provider, so switching back is one click. */
function lastChoices(d: Deps, job: Job): Record<Location, { providerId: string; model: string } | null> {
  const get = (loc: Location) => {
    try {
      const j = JSON.parse(metaGet(d.db, `last:${job}:${loc}`) ?? 'null');
      const p = j?.providerId ? getProvider(d.db, String(j.providerId)) : undefined;
      return p && p.location === loc ? { providerId: p.id, model: String(j.model ?? '') } : null;
    } catch { return null; }
  };
  return { local: get('local'), cloud: get('cloud') };
}

function view(d: Deps, job: Job) {
  const r = saved(d, job);
  const effective = jobConfig(d, job);
  const p = r ? getProvider(d.db, r.provider_id) : undefined;
  const source = r && r.enabled && (p || r.base_url) ? 'saved' : CHAT_PARTS.includes(job) && !ownJobConfig(d, job) ? 'chat' : effective ? 'env' : 'none';
  const fp = r ? getProvider(d.db, r.fallback_provider_id) : undefined;
  const chain = chainFor(d, job);
  // A cloud fallback behind a local provider stays unused until the admin allows text to leave this server.
  const blocked = !!(effective?.fallback && chain.length < 2);
  const key = p ? p.api_key : r?.api_key;
  return {
    job,
    uses: USES[job],
    providerId: p?.id ?? '',
    baseUrl: p?.base_url ?? r?.base_url ?? '',
    model: r?.model ?? '',
    apiKey: key ? MASK : '',
    options: r ? parseOptions(r.options) : {},
    enabled: r ? !!r.enabled : true,
    gameNight: getPolicy(d.db, job),
    fallback: fp ? { providerId: fp.id, model: r!.fallback_model, options: parseOptions(r!.fallback_options), allowCloud: !!r!.allow_cloud_fallback, location: fp.location } : null,
    location: (p?.location ?? (effective ? effective.location ?? inferLocation(effective.baseUrl) : null)) as Location | null,
    lastChoice: lastChoices(d, job),
    fallbackBlocked: blocked,
    source,
    effective: effective ? { baseUrl: effective.baseUrl, model: effective.model, hasKey: !!effective.apiKey, provider: p?.name ?? null, location: effective.location ?? inferLocation(effective.baseUrl), hasFallback: chain.length > 1 } : null,
  };
}

function parseOpts(v: unknown): string {
  if (v === undefined || v === null || v === '') return '{}';
  let o: unknown = v;
  if (typeof v === 'string') { try { o = JSON.parse(v); } catch { throw new HttpError(400, 'Extra options must be valid JSON'); } }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new HttpError(400, 'Extra options must be a JSON object');
  return JSON.stringify(o);
}

const parseKind = (v: unknown): Kind => {
  if (!(KINDS as readonly string[]).includes(String(v))) throw new HttpError(400, `kind must be one of: ${KINDS.join(', ')}`);
  return v as Kind;
};
const parseLocation = (v: unknown): Location => {
  if (v !== 'local' && v !== 'cloud') throw new HttpError(400, 'location must be "local" or "cloud"');
  return v;
};

// ---- status: is the model loaded? ---------------------------------------------

type Seen = ModelStatus | 'missing' | 'unreachable' | 'embedding';

/** A job that writes text (the Game Master assistant, yes/no checks, the story bible...): an embeddings model there answers with garbage. */
const TEXT_JOBS: Job[] = ['chat', 'audit', ...CHAT_PARTS];
/** Names embeddings models go by (qwen3-embedding, nomic-embed-text, bge-m3, e5, gte...). */
export const looksLikeEmbedding = (model: string) => /embed|(^|[/_-])(bge|e5|gte)([-_.]|$)/i.test(String(model ?? ''));

async function statusOf(d: Deps) {
  const rows = all<Row>(d.db, 'SELECT * FROM models_jobs WHERE enabled = 1 AND provider_id <> ?', '');
  const ids = new Set<string>();
  for (const r of rows) { ids.add(r.provider_id); if (r.fallback_provider_id) ids.add(r.fallback_provider_id); }
  const providers: Record<string, { ok: boolean; error?: string; models: { id: string; status: ModelStatus }[] }> = {};
  await Promise.all([...ids].map(async (pid) => {
    const p = getProvider(d.db, pid);
    if (!p) return;
    try { providers[pid] = { ok: true, models: (await listModels(d, { baseUrl: p.base_url, apiKey: p.api_key || undefined })).map((m) => ({ id: m.id, status: m.status })) }; }
    catch (err: any) { providers[pid] = { ok: false, error: String(err?.message ?? err).slice(0, 200), models: [] }; }
  }));
  const seen = (pid: string, model: string, job?: Job): Seen => {
    if (job && TEXT_JOBS.includes(job) && looksLikeEmbedding(model)) return 'embedding';
    const s = providers[pid];
    if (!s) return 'unreachable';
    if (!s.ok) return 'unreachable';
    return s.models.find((m) => m.id === model)?.status ?? 'missing';
  };
  const jobs: Record<string, { primary?: Seen; fallback?: Seen }> = {};
  for (const r of rows) {
    jobs[r.job] = { primary: seen(r.provider_id, r.model, r.job as Job) };
    if (r.fallback_provider_id) jobs[r.job].fallback = seen(r.fallback_provider_id, r.fallback_model || r.model, r.job as Job);
  }
  return { providers, jobs };
}

/** The voice job's voices, from whatever provider runs it (voices.ts); [] when it lists none. */
export async function listVoiceNames(d: Deps): Promise<string[]> {
  return (await voicesFor(d, jobConfig(d, 'voice'))).voices.map((v) => v.id);
}

// ---- saving job settings (Admin → Models, and the GM's switcher) ----------------------------------------------

// Body: { chat: { providerId, model, options, enabled, gameNight: 'hold' | 'ondemand' | 'always', fallback: { providerId, model, options, allowCloud } | null } }.
// The old shape { baseUrl, apiKey } still works: it finds or makes a provider for that URL.
// Only the jobs and fields sent change. apiKey "••••" or missing keeps the saved key; "" clears it.
export function applyJobs(d: Deps, jobsBody: unknown, accountId: string | null, worldId: string | null = null, opts: { confirmReindex?: boolean } = {}): Job[] {
  forgetVoices(); // a new voice model or provider lists its own voices
  const body = jobsBody as any;
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Send { jobs: { chat: {...} } }');
  // The Historian: a new embeddings model means every stored vector no longer matches. Nothing changes until someone says
  // yes (confirmReindex); then every world is embedded again and the story bible keeps its facts (reindexAll).
  const embedBefore = ownJobConfig(d, 'extra')?.model ?? null;
  const want = (Array.isArray(body) ? body.find((b: any) => b?.job === 'extra') : body.extra) as any;
  const embedAfter = want && typeof want === 'object' && want.model !== undefined && want.enabled !== false ? String(want.model).trim() : null;
  const embedChanges = !!embedBefore && !!embedAfter && embedAfter !== embedBefore;
  if (embedChanges && !opts.confirmReindex) {
    throw new HttpError(409, `The search index and the story bible's vectors were made with ${embedBefore}. Vectors from ${embedAfter} do not match them, so every world is embedded again (the story bible keeps its facts; only their vectors are made again).`, 'reindex');
  }
  const entries: [string, any][] = Array.isArray(body) ? body.map((b: any) => [String(b?.job), b]) : Object.entries(body);
  const plan: { job: Job; row: Row; setKeyOn?: { id: string; key: string }; cloudOn?: boolean; policy?: Policy }[] = [];
  for (const [name, b] of entries) {
    if (!(ALL_JOBS as string[]).includes(name)) throw new HttpError(400, `Unknown job "${name.slice(0, 20)}"`);
    const job = name as Job;
    if (!b || typeof b !== 'object') throw new HttpError(400, `Settings for ${job} must be an object`);
    const cur = saved(d, job);
    const row: Row = cur ? { ...cur } : { job, base_url: '', model: '', api_key: '', options: '{}', enabled: 1, updated_at: '', provider_id: '', fallback_provider_id: '', fallback_model: '', fallback_options: '{}', allow_cloud_fallback: 0, keep_warm: 0 };
    const step: (typeof plan)[number] = { job, row };

    if (b.providerId !== undefined) {
      const pid = String(b.providerId);
      if (pid && !getProvider(d.db, pid)) throw new HttpError(400, `No provider "${pid.slice(0, 30)}"`);
      row.provider_id = pid;
      row.base_url = ''; row.api_key = '';
    }
    if (b.baseUrl !== undefined) {
      const raw = String(b.baseUrl ?? '').trim();
      if (!raw) { row.provider_id = ''; row.base_url = ''; row.api_key = ''; }
      else {
        const guess = guessKind(raw.replace(/\/+$/, ''));
        const base = normalizeBase(guess, raw);
        const here = getProvider(d.db, row.provider_id);
        const key = b.apiKey !== undefined && b.apiKey !== MASK ? String(b.apiKey).trim().slice(0, 500) : undefined;
        let p: ProviderRow | undefined;
        if (here && here.base_url === base && (key === undefined || key === here.api_key)) p = here;
        else p = listProviders(d.db).find((x) => x.base_url === base && x.api_key === (key ?? ''));
        if (!p) p = createProvider(d.db, { kind: guess, baseUrl: base, apiKey: key ?? '' });
        row.provider_id = p.id; row.base_url = ''; row.api_key = '';
      }
    } else if (b.apiKey !== undefined && b.apiKey !== MASK) {
      // A key on a job: it belongs to the provider. A provider shared with other jobs is split first, so this job alone changes.
      const here = getProvider(d.db, row.provider_id);
      if (here) {
        const key = String(b.apiKey).trim().slice(0, 500);
        const others = usedBy(d, here.id).filter((j) => j !== job).length;
        if (others) { const copy = createProvider(d.db, { kind: here.kind, baseUrl: here.base_url, apiKey: key, name: `${here.name} (key)`, location: here.location }); row.provider_id = copy.id; }
        else step.setKeyOn = { id: here.id, key };
      } else row.api_key = String(b.apiKey).trim().slice(0, 500);
    }
    if (b.model !== undefined) {
      row.model = String(b.model).trim().slice(0, 200);
      if (TEXT_JOBS.includes(job) && looksLikeEmbedding(row.model)) throw new HttpError(400, `${row.model} is an embeddings model: it can't write text. Pick a chat model for ${job}, and use it for search (Historian) instead.`);
    }
    if (b.options !== undefined) row.options = parseOpts(b.options);
    if (b.enabled !== undefined) row.enabled = b.enabled ? 1 : 0;
    if (b.gameNight !== undefined) {
      if (!POLICIES.includes(b.gameNight)) throw new HttpError(400, 'gameNight must be "hold", "ondemand" or "always"');
      step.policy = b.gameNight;
    } else if (b.keepWarm !== undefined) step.policy = b.keepWarm ? 'hold' : 'ondemand'; // the old per-job switch
    if (b.fallback !== undefined) {
      const f = b.fallback;
      if (f === null || f === '' || f.providerId === '' ) { row.fallback_provider_id = ''; row.fallback_model = ''; row.fallback_options = '{}'; row.allow_cloud_fallback = 0; }
      else {
        if (typeof f !== 'object') throw new HttpError(400, 'fallback must be an object or null');
        if (f.providerId !== undefined) {
          const fid = String(f.providerId);
          if (!getProvider(d.db, fid)) throw new HttpError(400, `No provider "${fid.slice(0, 30)}"`);
          row.fallback_provider_id = fid;
        }
        if (!row.fallback_provider_id) throw new HttpError(400, 'A fallback needs a providerId');
        if (f.model !== undefined) row.fallback_model = String(f.model).trim().slice(0, 200);
        if (f.options !== undefined) row.fallback_options = parseOpts(f.options);
        if (f.allowCloud !== undefined) {
          const was = !!row.allow_cloud_fallback;
          row.allow_cloud_fallback = f.allowCloud === true ? 1 : 0;
          step.cloudOn = !was && f.allowCloud === true;
        }
      }
    }
    if (row.fallback_provider_id && !row.provider_id) throw new HttpError(400, 'Pick a main provider before a fallback');
    row.updated_at = now();
    plan.push(step);
  }
  for (const { job, row, setKeyOn, cloudOn, policy } of plan) {
    if (policy) setPolicy(d.db, job, policy);
    if (setKeyOn) run(d.db, 'UPDATE models_providers SET api_key = ?, updated_at = ? WHERE id = ?', setKeyOn.key, now(), setKeyOn.id);
    run(d.db, `INSERT INTO models_jobs (job, base_url, model, api_key, options, enabled, updated_at, provider_id, fallback_provider_id, fallback_model, fallback_options, allow_cloud_fallback, keep_warm) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(job) DO UPDATE SET base_url=excluded.base_url, model=excluded.model, api_key=excluded.api_key, options=excluded.options, enabled=excluded.enabled, updated_at=excluded.updated_at,
        provider_id=excluded.provider_id, fallback_provider_id=excluded.fallback_provider_id, fallback_model=excluded.fallback_model, fallback_options=excluded.fallback_options, allow_cloud_fallback=excluded.allow_cloud_fallback, keep_warm=excluded.keep_warm`,
      job, row.base_url, row.model, row.api_key, row.options, row.enabled, row.updated_at, row.provider_id, row.fallback_provider_id, row.fallback_model, row.fallback_options, row.allow_cloud_fallback, row.keep_warm);
    const mp = getProvider(d.db, row.provider_id);
    if (mp && row.model) metaSet(d.db, `last:${job}:${mp.location}`, JSON.stringify({ providerId: mp.id, model: row.model }));
    auditIn(d, worldId, accountId, 'models.update', job);
    if (cloudOn) auditIn(d, worldId, accountId, 'models.cloud_fallback_allowed', `${job}: world text may leave this server when the local provider fails`);
  }
  // A new model for a job (or for the one it follows) starts with a clean slate: the GM's notice goes away.
  const touched = new Set<Job>(plan.map((p) => p.job));
  if (touched.has('chat')) for (const j of CHAT_PARTS) touched.add(j);
  if (touched.has('player')) touched.add('helper');
  for (const j of touched) clearJobHealth(d, j);
  // The GM's switcher shows the same settings: it loads them again.
  tellChanged(d);
  if (embedChanges) { reindexAll(d); auditIn(d, worldId, accountId, 'models.reindex', `embeddings ${embedBefore} -> ${embedAfter}: every world embedded again`); }
  // The first embeddings model ever set: every world is waiting for it, so each one is read in one bulk build now, not a few pages a tick.
  else if (!embedBefore && embedAfter && hasJob(d, 'extra')) for (const w of d.db.prepare('SELECT id FROM worlds').all() as { id: string }[]) startBulkIfBacklog(d, w.id);
  return plan.map((p) => p.job);
}

// ---- the feature ------------------------------------------------------------------

const feature: Feature = {
  id: 'models',
  schema: `CREATE TABLE IF NOT EXISTS models_jobs (
    job TEXT PRIMARY KEY,
    base_url TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    api_key TEXT NOT NULL DEFAULT '',
    options TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS models_providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT 'local',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS models_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  migrate(db) {
    const cols = new Set((db.prepare('PRAGMA table_info(models_jobs)').all() as any[]).map((c) => c.name));
    const add = (name: string, def: string) => { if (!cols.has(name)) db.exec(`ALTER TABLE models_jobs ADD COLUMN ${name} ${def}`); };
    add('provider_id', "TEXT NOT NULL DEFAULT ''");
    add('fallback_provider_id', "TEXT NOT NULL DEFAULT ''");
    add('fallback_model', "TEXT NOT NULL DEFAULT ''");
    add('fallback_options', "TEXT NOT NULL DEFAULT '{}'");
    add('allow_cloud_fallback', 'INTEGER NOT NULL DEFAULT 0');
    add('keep_warm', 'INTEGER NOT NULL DEFAULT 0');
    // Providers a GM brought (GM → Setup → Models): the GM may always use their own, whatever the admin allows of the rest.
    const pcols = new Set((db.prepare('PRAGMA table_info(models_providers)').all() as any[]).map((c) => c.name));
    if (!pcols.has('added_by')) db.exec("ALTER TABLE models_providers ADD COLUMN added_by TEXT NOT NULL DEFAULT ''");
    migrateJobsToProviders(db);
  },
  // Listening for session start and end is the only thing this does (no routes).
  appRoutes: (_app, d) => { attachSessionEvents(d); attachHealthNotices(d); },
  // The table page card: which local jobs are ready. GM only; job names and states, nothing from the world.
  worldMount: 'models',
  worldRoutes: (d) => {
    const r = Router();
    r.get('/ready', requireGM, (_req, res) => {
      const v = lifecycleView(d);
      res.json({ enabled: v.live || v.phase !== 'off', phase: v.phase, jobs: warmSnapshot(d) });
    });
    // The GM's model glance (the Pre-flight / Models popup): which models are loaded, what is using them now, and the
    // background work of this world. Model names and job names only: no server addresses, keys or other worlds' work.
    r.get('/glance', requireGM, (_req, res) => {
      const v = lifecycleView(d);
      const busy = gateStats().filter((g) => g.running + g.waiting > 0).map((g) => ({ model: g.model, running: g.running, waiting: g.waiting, local: g.local }));
      const world = ctx(res).world.id;
      const nm = names(d.db, world);
      const work = (d.jobs?.list() ?? []).filter((j) => j.worldId === world && j.status === 'running').map((j) => ({ title: j.title, kind: j.kind, progress: j.progress, startedAt: j.startedAt }));
      res.json({
        phase: v.phase, live: v.live, reasons: v.reasons, waitingFor: v.waitingFor, graceUntil: v.graceUntil,
        jobs: warmSnapshot(d), policies: v.policies,
        loaded: [...v.holds.map((h) => ({ model: h.model, jobs: h.jobs, state: h.state, held: true })), ...v.visits.map((x) => ({ model: x.model, jobs: x.jobs, state: 'ready', held: false }))],
        busy, work,
        canLoad: accessFor(d, res) !== 'off',
        // Who is asking which model right now (people of this world only; background work is not listed here).
        asking: askingIn(world).map((x) => ({ name: nm[x.accountId] ?? (x.role === 'gm' ? 'GM' : 'Someone'), role: x.role, job: x.job, model: x.model, state: x.state, seconds: Math.round((Date.now() - x.since) / 1000) })),
      });
    });
    // The GM's model switcher and the health notice (gmswitch.ts).
    gmSwitchRoutes(d, r, { apply: applyJobs, audit: auditIn }, requireGM);
    return r;
  },
  adminMount: 'models',
  adminRoutes: (d) => {
    const r = Router();
    const all6 = () => ({ jobs: ALL_JOBS.map((j) => view(d, j)), providers: listProviders(d.db).map((p) => providerView(d, p)) });
    r.get('/', (_req, res) => res.json(all6()));

    r.get('/status', async (_req, res) => res.json(await statusOf(d)));
    // The queue in front of each model right now: how many requests run and how many wait (core/ai.ts).
    r.get('/queue', (_req, res) => res.json({ models: gateStats(), gmFirst: getGmFirst(d.db) }));
    // How far a world's GM may change models from the table (gmswitch.ts).
    gmAccessAdminRoutes(d, r, (acc, level) => audit(d, acc, 'models.gm_access', level), who);
    r.put('/gm-first', (req, res) => {
      const b = req.body ?? {};
      if (b.preempt !== undefined && typeof b.preempt !== 'boolean') throw new HttpError(400, 'preempt must be true or false');
      if (b.holdPlayers !== undefined && typeof b.holdPlayers !== 'boolean') throw new HttpError(400, 'holdPlayers must be true or false');
      if (b.reserve !== undefined && !(Number.isInteger(b.reserve) && b.reserve >= 0 && b.reserve <= 8)) throw new HttpError(400, 'reserve must be a whole number from 0 to 8');
      const next = normalizeGmFirst(b, getGmFirst(d.db));
      metaSet(d.db, 'gm_first', JSON.stringify(next));
      audit(d, who(res), 'models.gm_first', JSON.stringify(next));
      res.json({ models: gateStats(), gmFirst: next });
    });

    // ---- providers
    r.post('/providers', (req, res) => {
      const b = req.body ?? {};
      const kind = parseKind(b.kind ?? 'openai-compatible');
      const baseUrl = normalizeBase(kind, b.baseUrl ?? b.address);
      const p = createProvider(d.db, { name: b.name, kind, baseUrl, apiKey: b.apiKey && b.apiKey !== MASK ? String(b.apiKey) : '', location: b.location === undefined ? undefined : parseLocation(b.location) });
      audit(d, who(res), 'models.provider.create', `${p.name} (${p.kind}, ${p.location})`);
      tellChanged(d);
      res.status(201).json({ provider: providerView(d, p), ...all6() });
    });

    r.put('/providers/:id', (req, res) => {
      const cur = getProvider(d.db, String(req.params.id));
      if (!cur) throw new HttpError(404, 'No such provider');
      const b = req.body ?? {};
      const kind = b.kind !== undefined ? parseKind(b.kind) : cur.kind;
      const next: ProviderRow = { ...cur, kind, updated_at: now() };
      if (b.name !== undefined) next.name = String(b.name).trim().slice(0, 80) || cur.name;
      if (b.baseUrl !== undefined || b.kind !== undefined) next.base_url = normalizeBase(kind, b.baseUrl ?? cur.base_url);
      if (b.apiKey !== undefined && b.apiKey !== MASK) next.api_key = String(b.apiKey).trim().slice(0, 500);
      if (b.location !== undefined) next.location = parseLocation(b.location);
      run(d.db, 'UPDATE models_providers SET name=?, kind=?, base_url=?, api_key=?, location=?, updated_at=? WHERE id=?', next.name, next.kind, next.base_url, next.api_key, next.location, next.updated_at, next.id);
      if (b.backend !== undefined || b.ttl !== undefined || b.pingMinutes !== undefined) setProviderSettings(d, next.id, b);
      tellChanged(d);
      audit(d, who(res), 'models.provider.update', `${next.name}${b.apiKey !== undefined && b.apiKey !== MASK ? ' (key changed)' : ''}`);
      res.json({ provider: providerView(d, next), ...all6() });
    });

    r.delete('/providers/:id', (req, res) => {
      const cur = getProvider(d.db, String(req.params.id));
      if (!cur) throw new HttpError(404, 'No such provider');
      const used = usedBy(d, cur.id);
      if (used.length) throw new HttpError(409, `${cur.name} is used by ${used.join(', ')}. Point those jobs somewhere else first.`);
      run(d.db, 'DELETE FROM models_providers WHERE id = ?', cur.id);
      audit(d, who(res), 'models.provider.delete', cur.name);
      tellChanged(d);
      res.json(all6());
    });

    r.get('/providers/:id/voices', async (req, res) => {
      const p = getProvider(d.db, String(req.params.id));
      if (!p) throw new HttpError(404, 'No such provider');
      try { res.json({ voices: await fetchVoices(d, { baseUrl: p.base_url, apiKey: p.api_key || undefined }, typeof req.query.model === 'string' ? req.query.model : undefined) }); }
      catch (err: any) { res.json({ voices: [], error: String(err?.message ?? err).slice(0, 200) }); }
    });

    // Discover: { providerId } for a saved provider, or { baseUrl, apiKey?, kind? } for one not saved yet (the Argos preset).
    r.post('/discover', async (req, res) => {
      const b = req.body ?? {};
      let baseUrl: string;
      let apiKey: string | undefined;
      let kind: Kind;
      if (b.providerId) {
        const p = getProvider(d.db, String(b.providerId));
        if (!p) throw new HttpError(404, 'No such provider');
        baseUrl = p.base_url; apiKey = p.api_key || undefined; kind = p.kind;
        if (b.apiKey !== undefined && b.apiKey !== MASK) apiKey = String(b.apiKey).trim() || undefined;
      } else {
        kind = b.kind === undefined ? 'argos' : parseKind(b.kind);
        baseUrl = normalizeBase(kind, b.baseUrl ?? b.address);
        apiKey = b.apiKey && b.apiKey !== MASK ? String(b.apiKey).trim() : undefined;
      }
      try {
        const found = await discover(d, { baseUrl, apiKey });
        res.json({ ok: true, baseUrl, ...(kind === 'argos' ? { webUrl: argosWebUrl(baseUrl) } : {}), ...found });
      } catch (err: any) {
        res.json({ ok: false, baseUrl, error: String(err?.message ?? err).slice(0, 300), models: [], voices: [] });
      }
    });

    // ---- jobs (applyJobs above)
    r.put('/', (req, res) => {
      applyJobs(d, req.body?.jobs, who(res), null, { confirmReindex: req.body?.confirmReindex === true });
      res.json(all6());
    });

    // ---- session mode, load/unload all, the VRAM view
    const providerLife = async (p: ProviderRow, force = false) => {
      const jobs = targetsFor(d).filter((t) => t.providerId === p.id);
      const t = jobs[0] ?? { key: '', providerId: p.id, provider: p.name, baseUrl: p.base_url, apiKey: p.api_key || undefined, location: p.location, kind: p.kind, model: '', jobs: [] };
      const b = await backendOf(d, t, force);
      const set = providerSettings(d, p.id);
      return { id: p.id, ...b, override: set.backend, ttl: set.ttl, pingMinutes: set.pingMinutes, hosted: isHosted(t), ...describeBackend(b.backend, set), probedAt: cachedBackend(d, p.id, p.base_url)?.at ?? null };
    };
    const lifeView = async () => {
      const providers = await Promise.all(listProviders(d.db).map((p) => providerLife(p)));
      return { ...lifecycleView(d), settings: getLifecycleSettings(d.db), providers, defaults: POLICY_DEFAULTS, backends: BACKENDS };
    };
    r.get('/lifecycle', async (_req, res) => res.json(await lifeView()));
    r.put('/lifecycle', async (req, res) => {
      const b = req.body ?? {};
      for (const k of ['graceMinutes', 'idleMinutes', 'maxWaitMinutes', 'outsideIdleMinutes']) if (b[k] !== undefined && !(Number.isFinite(Number(b[k])) && Number(b[k]) >= 0)) throw new HttpError(400, `${k} must be a number of minutes, 0 or more`);
      for (const [j, p] of Object.entries(b.policies ?? {})) {
        if (!(ALL_JOBS as string[]).includes(j)) throw new HttpError(400, `Unknown job "${j.slice(0, 20)}"`);
        if (!POLICIES.includes(p as Policy)) throw new HttpError(400, 'A policy is "hold", "ondemand" or "always"');
        setPolicy(d.db, j as Job, p as Policy);
      }
      const next = setLifecycleSettings(d.db, b);
      audit(d, who(res), 'models.game_night_settings', JSON.stringify({ ...next, policies: b.policies ?? {} }));
      if (b.policies) tellChanged(d); // GM pages show the choice; the lifecycle timer acts on it within a tick
      res.json(await lifeView());
    });
    r.post('/game-night/start', async (_req, res) => {
      setManual(d, true);
      audit(d, who(res), 'models.game_night_start', 'manual');
      const p = lifecycleTick(d);
      p.catch(() => {});
      res.status(202).json(await lifeView());
    });
    r.post('/game-night/end', async (req, res) => {
      setManual(d, false);
      audit(d, who(res), 'models.game_night_end', req.body?.now ? 'now' : 'after the grace period');
      if (req.body?.now) await releaseNow(d); else await lifecycleTick(d);
      res.json(await lifeView());
    });
    r.post('/providers/:id/detect', async (req, res) => {
      const p = getProvider(d.db, String(req.params.id));
      if (!p) throw new HttpError(404, 'No such provider');
      res.json(await providerLife(p, true));
    });
    r.post('/unload-all', async (_req, res) => {
      const results = await unloadEverything(d);
      audit(d, who(res), 'models.unload_all', results.map((x) => `${x.model}:${x.ok ? 'ok' : 'failed'}`).join(', ').slice(0, 400));
      res.json({ results, ...(await lifeView()) });
    });
    r.get('/vram', async (_req, res) => {
      const byProvider = new Map<string, { job: string; model: string }[]>();
      for (const j of activeJobs(d)) {
        const c = jobConfig(d, j);
        const p = c?.providerId ? getProvider(d.db, c.providerId) : undefined;
        if (!c || !p || p.kind !== 'argos') continue;
        byProvider.set(p.id, [...(byProvider.get(p.id) ?? []), { job: j, model: c.model }]);
      }
      const providers = await Promise.all(listProviders(d.db).filter((p) => p.kind === 'argos').map(async (p) => {
        const jobModels = byProvider.get(p.id) ?? [];
        const seen = await readArgos(d, { baseUrl: p.base_url, apiKey: p.api_key || undefined });
        const budget = seen.pool?.enabled ? budgetFor(seen.pool, jobModels) : null;
        const declared: Record<string, number> = {};
        for (const m of seen.pool?.models ?? []) if (m.sizeKnown) declared[m.id] = m.sizeGiB;
        const names = jobModels.map((j) => j.model);
        const running = seen.running.map((m) => ({ ...m, usedByJobs: jobModels.filter((j) => j.model.toLowerCase() === m.model.toLowerCase()).map((j) => j.job) }));
        return {
          id: p.id, name: p.name, location: p.location, ok: seen.ok, error: seen.error, pool: seen.pool, running, budget, jobModels,
          router: seen.pool?.router ?? 'group',
          config: argosSnippets(names, declared),
        };
      }));
      res.json({ providers });
    });

    const jobParam = (req: any): Job => {
      const job = String(req.params.job) as Job;
      if (!ALL_JOBS.includes(job)) throw new HttpError(404, 'No such job');
      return job;
    };
    const pin = (req: any): 'primary' | 'fallback' => (req.query.which === 'fallback' ? 'fallback' : 'primary');

    // Voices for the Voice job's dropdown: { providerId, model } as picked on the page (not saved yet), else the saved job.
    const voiceConfig = (b: any): JobConfig | null => {
      if (b?.providerId) {
        const p = getProvider(d.db, String(b.providerId));
        if (!p) throw new HttpError(404, 'No such provider');
        let options: Record<string, unknown> | undefined;
        if (typeof b.options === 'string' && b.options.trim()) { try { const o = JSON.parse(b.options); if (o && typeof o === 'object' && !Array.isArray(o)) options = o; } catch { /* typed JSON not finished */ } }
        return { baseUrl: p.base_url.replace(/\/$/, ''), apiKey: p.api_key || undefined, model: String(b.model ?? '').trim().slice(0, 200) || 'default', ...(options ? { options } : {}) };
      }
      return jobConfig(d, 'voice');
    };
    r.post('/voices', async (req, res) => { res.json(await voicesFor(d, voiceConfig(req.body))); });
    // Hear a voice: a test phrase (typed on the page, 300 characters at most) in the picked voice, before saving.
    r.post('/voice-test', async (req, res) => {
      const c = voiceConfig(req.body);
      if (!c) throw new HttpError(409, 'Pick a provider and a model for Voice first');
      const text = String(req.body?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'Greetings, travellers. The tavern door creaks open.';
      const voice = typeof req.body?.voice === 'string' ? req.body.voice.trim().slice(0, 100) : '';
      try {
        const out = await speakWith(d, c, text, { voice: voice || undefined, format: 'mp3' });
        res.setHeader('Cache-Control', 'no-store');
        res.type(out.mime).send(Buffer.from(out.audio));
      } catch (e: any) {
        throw new HttpError(502, `The voice model did not answer: ${String(e?.message ?? e).slice(0, 200)}`);
      }
    });

    r.post('/:job/test', async (req, res) => {
      const job = jobParam(req);
      const which = pin(req);
      const dd = pinned(d, which);
      if (!chainFor(dd, job).length) return res.json({ ok: false, job, ms: 0, error: which === 'fallback' ? `No fallback is set for "${job}".` : `No model is set for "${job}". Fill in a URL and save, or switch it on.` });
      res.json(await testJob(dd, job));
    });

    // Warm up: the same tiny request, so an unloaded model starts loading. Sent to the main provider only.
    r.post('/:job/warm', async (req, res) => {
      const job = jobParam(req);
      const which = pin(req);
      const dd = pinned(d, which);
      if (!chainFor(dd, job).length) return res.json({ ok: false, job, ms: 0, error: `No model is set for "${job}".` });
      res.json(await testJob(dd, job, 120_000));
    });
    return r;
  },

  // Game night: holds the models while a session is live, releases them after (lifecycle.ts). Idle: no requests.
  start: (d: Deps) => startLifecycle(d),
};
export default feature;
