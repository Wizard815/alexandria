// The pre-flight's own steps: models, reading the library, and quick table checks. See steps.ts.
//
// Each calls the code that already owns the job, so the pre-flight never does it a second way:
//   models   game night (models/lifecycle.ts) holds every "Keep loaded" model, then one tiny test per model in use
//   reading  the bulk build (search/bulkbuild.ts) embeds and reads into the story bible what is waiting
//   cache    the session cache (features/sessioncache, when this build has it): reviewCache() checks every cache note
//            against its page, writes each player's Squire prep and embeds what waits
//   table    no model: a fight left running, last session's recap still a draft, who is checked in
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Deps } from '../../app.ts';
import { featureSetting } from '../../core/policy.ts';
import { all, one } from '../../core/db.ts';
import { gmVoiceUnknown, squiresWatching } from '../../core/gmvoice.ts';
import { presenceCutoff } from '../../core/presence.ts';
import { chainFor, hasJob, pinned, type Job } from '../../core/ai.ts';
import { getPolicy, lifecycleTick, lifecycleView, manualBy, sessionLive, setManual, targetsFor, watchWorld } from '../models/lifecycle.ts';
import { testJob } from '../models/probe.ts';
import { embeddingCoverage } from '../search/embeddings.ts';
import { bibleCoverage } from '../bible/assemble.ts';
import { bibleRuns } from '../bible/when.ts';
import { bulkRunning, startBulkBuild } from '../search/bulkbuild.ts';
import { registerPreflightStep, type StepCtx, type StepLine, type StepState } from './steps.ts';

/** The names the Game Master sees for each AI role (web features/models/roles.ts). */
export const ROLE_NAMES: Record<Job, string> = {
  gm: 'Minerva', chat: 'Chat', player: 'The Broker', helper: 'Squire', audit: 'Rules check', bible: 'Story bible',
  extra: 'Historian (search)', rerank: 'Arbiter', audio: 'Transcription', voice: 'Voice', vision: 'Oracle', alt: 'ALT',
  listen: 'Bard (music listener)', shield: 'Prompt Shield', pick: 'Tool picker', night: 'Quiet night',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const envNum = (d: Deps, name: string, dflt: number) => { const n = Number(d.env[name]); return Number.isFinite(n) && n >= 0 ? n : dflt; };
/** How long the pre-flight keeps the models loaded when nobody starts the session. */
export const holdHours = (d: Deps) => envNum(d, 'ALX_PREFLIGHT_HOURS', 3);
const pollMs = (d: Deps) => envNum(d, 'ALX_PREFLIGHT_POLL_MS', 1500);
const worst = (states: (StepState | undefined)[]): StepState => (states.includes('fail') ? 'fail' : states.includes('warn') ? 'warn' : 'ok');

// ---- models ------------------------------------------------------------------------------------------------

async function models(c: StepCtx) {
  const { d } = c;
  const targets = targetsFor(d);
  if (!targets.length) return { state: 'fail' as const, note: 'No model is set for any AI role.', link: 'models' };
  watchWorld(d, c.worldId);
  // A real session already holds the models, and the admin's own "Start game night" is left as it is.
  const live = sessionLive(d);
  if (!live.live || manualBy(d) === 'preflight') setManual(d, true, { by: 'preflight', hours: holdHours(d) });
  await lifecycleTick(d);
  const waitUntil = Date.now() + envNum(d, 'ALX_PREFLIGHT_LOAD_MS', 5 * 60_000);
  for (;;) {
    const v = lifecycleView(d);
    const loading = v.holds.filter((h) => h.state === 'loading' || h.state === 'lost').length;
    c.update({ state: 'run', note: v.progress.total ? `Loading models: ${v.progress.ready} of ${v.progress.total} ready.` : 'Checking the models.', progress: v.progress.total ? v.progress.ready / v.progress.total : undefined });
    if (!loading || Date.now() > waitUntil || c.stale()) break;
    await sleep(pollMs(d));
    await lifecycleTick(d);
  }
  if (c.stale()) return { state: 'skip' as const, note: 'Stopped.' };
  const holds = new Map(lifecycleView(d).holds.map((h) => [h.key, h]));
  // One tiny request per model in use ("Reply with the single word: ready"), all at once. A local model that loads on
  // first use is not loaded just for the test: on a single GPU that would push out the ones held for the session.
  // A redo checks again only the models that were not ok last time (or the one line the GM refreshed); the rest keep their line.
  const was = new Map((c.prev?.lines ?? []).filter((l) => l.key).map((l) => [l.key!, l]));
  const again = (key: string) => (c.line ? key === c.line : !c.prev || was.get(key)?.state !== 'ok');
  const lines: StepLine[] = await Promise.all(targets.map(async (t): Promise<StepLine> => ({ ...(again(t.key) || !was.has(t.key) ? await check(t) : was.get(t.key)!), key: t.key })));
  async function check(t: (typeof targets)[number]): Promise<StepLine> {
    const name = t.jobs.map((j) => ROLE_NAMES[j] ?? j).join(', ');
    const h = holds.get(t.key);
    if (h?.state === 'failed') return { text: `${name}: ${t.model} did not load${h.error ? ` (${h.error.slice(0, 120)})` : ''}`, state: 'fail', link: 'models' };
    if (h && h.state !== 'ready') return { text: `${name}: ${t.model} is still loading`, state: 'warn' };
    const ondemand = t.location === 'local' && !h && t.jobs.every((j) => getPolicy(d.db, j) === 'ondemand');
    if (ondemand) return { text: `${name}: ${t.model} loads when first used`, state: 'ok' };
    const job = t.jobs[0];
    const main = await testJob(pinned(d, 'primary'), job, 45_000).catch((e: any) => ({ ok: false, ms: 0, error: String(e?.message ?? e) }));
    if (main.ok) return { text: `${name}: ${t.model} answered in ${(main.ms / 1000).toFixed(1)} s`, state: 'ok' };
    const hasBackup = chainFor(pinned(d, 'fallback'), job).length > 0;
    const backup = hasBackup ? await testJob(pinned(d, 'fallback'), job, 45_000).catch(() => ({ ok: false })) : null;
    const why = String((main as any).error ?? 'no answer').slice(0, 120);
    return backup?.ok
      ? { text: `${name}: ${t.model} is down (${why}); the backup answers`, state: 'warn', link: 'models' }
      : { text: `${name}: ${t.model} is down (${why})${hasBackup ? ', and so is the backup' : ''}`, state: 'fail', link: 'models' };
  }
  const state = worst(lines.map((l) => l.state));
  const bad = lines.filter((l) => l.state !== 'ok').length;
  return { state, lines, link: state === 'ok' ? undefined : 'models', note: state === 'ok' ? `${targets.length} model${targets.length === 1 ? '' : 's'} ready.` : `${bad} of ${targets.length} need a look.` };
}

// ---- reading the library ---------------------------------------------------------------------------------------

function waiting(d: Deps, worldId: string, bible: boolean) {
  const e = hasJob(d, 'extra') ? embeddingCoverage(d, worldId).pages.pending : 0;
  const b = bible ? bibleCoverage(d, worldId).pages.pending : 0;
  return { e, b };
}

async function reading(c: StepCtx) {
  const { d, worldId } = c;
  const emb = hasJob(d, 'extra');
  const bible = hasJob(d, 'bible') && bibleRuns(d.db, worldId) !== 'off';
  if (!emb && !bible) return { state: 'skip' as const, note: 'No search or story bible model is set, so there is nothing to read.' };
  const first = waiting(d, worldId, bible);
  const total = first.e + first.b;
  if (!total && !bulkRunning(d, worldId)) return { state: 'ok' as const, note: 'Every page is read and searchable.' };
  startBulkBuild(d, worldId, { embeddings: first.e > 0, bible: first.b > 0 });
  const said = (w: { e: number; b: number }) => [w.e ? `${w.e} page${w.e === 1 ? '' : 's'} to index` : '', w.b ? `${w.b} for the story bible` : ''].filter(Boolean).join(', ');
  let now = first;
  while (bulkRunning(d, worldId) && !c.stale()) {
    c.update({ state: 'run', note: `Reading what changed since last time: ${said(now) || 'finishing'}.`, progress: total ? Math.max(0, 1 - (now.e + now.b) / total) : undefined });
    await sleep(pollMs(d) * 3);
    now = waiting(d, worldId, bible);
  }
  if (c.stale()) return { state: 'skip' as const, note: 'Stopped.' };
  now = waiting(d, worldId, bible);
  return now.e + now.b
    ? { state: 'warn' as const, note: `Still waiting: ${said(now)}. It goes on during the session.`, link: 'bible' }
    : { state: 'ok' as const, note: `Read ${total} new or changed page${total === 1 ? '' : 's'}.` };
}

// ---- the session cache ------------------------------------------------------------------------------------------
// Its own feature (features/sessioncache). Looked up at run time so the pre-flight works on builds without it.

const cacheModule = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sessioncache', 'index.ts');
const hasCache = () => fs.existsSync(cacheModule);
const cacheOn = (d: Deps, worldId: string) => {
  const row = one<{ settings: string }>(d.db, 'SELECT settings FROM worlds WHERE id = ?', worldId);
  try { return featureSetting<boolean>(JSON.parse(row?.settings || '{}'), 'sessionCache') !== false; } catch { return true; }
};

async function cache(c: StepCtx) {
  if (!cacheOn(c.d, c.worldId)) return { state: 'skip' as const, note: 'The session cache is off for this world.' };
  const mod: any = await import(pathToFileURL(cacheModule).href);
  if (typeof mod.reviewCache !== 'function') return { state: 'skip' as const, note: 'This build has no session cache review.' };
  c.update({ state: 'run', note: 'Checking the cache against the library and preparing each player’s Squire.' });
  const r = await mod.reviewCache(c.d, c.worldId);
  const n = (k: string) => Number(r?.[k] ?? 0);
  const lines: StepLine[] = [
    { text: `${n('checked')} notes checked: ${n('current')} current, ${n('refreshed') + n('rewritten')} brought up to date.`, state: 'ok' },
    ...(n('stale') ? [{ text: `${n('stale')} note${n('stale') === 1 ? '' : 's'} point at pages that are gone.`, state: 'warn' as const }] : []),
    { text: `Squire prep written for ${n('prepped')} player${n('prepped') === 1 ? '' : 's'}.`, state: 'ok' },
  ];
  return { state: worst(lines.map((l) => l.state)), lines, note: 'Session cache ready.' };
}

// ---- the table ------------------------------------------------------------------------------------------------

async function table(c: StepCtx) {
  const { d, worldId } = c;
  const lines: StepLine[] = [];
  const q = <T>(sql: string, ...a: unknown[]): T | undefined => { try { return one<T>(d.db, sql, ...a); } catch { return undefined; } };
  const fight = q<{ round: number }>('SELECT round FROM combat WHERE world_id = ? AND active = 1', worldId);
  if (fight) lines.push({ text: `A fight from last time is still running (round ${fight.round}).`, state: 'warn', link: 'combat' });
  const draft = q<{ title: string }>('SELECT title FROM sessionlog_drafts WHERE world_id = ? AND entry_id IS NULL ORDER BY created_at DESC LIMIT 1', worldId);
  if (draft) lines.push({ text: `Last session’s recap is still a draft: publish it so the players can read it.`, state: 'warn', link: 'sessionlog' });
  const players = all<{ account_id: string }>(d.db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'", worldId).map((r) => r.account_id);
  let here = 0;
  try { here = players.length ? Number(one<{ n: number }>(d.db, `SELECT count(*) AS n FROM presence WHERE world_id = ? AND at >= ? AND account_id IN (${players.map(() => '?').join(',')})`, worldId, presenceCutoff(), ...players)?.n ?? 0) : 0; } catch { /* no presence */ }
  lines.push({ text: players.length ? `${here} of ${players.length} player${players.length === 1 ? '' : 's'} checked in.` : 'No players in this world yet.', state: 'ok' });
  const squires = squiresWatching(d.db, worldId);
  const activeMode = q<{ mode: string }>('SELECT mode FROM active_state WHERE world_id = ?', worldId)?.mode === 'active';
  if ((squires || activeMode) && gmVoiceUnknown(d.db, worldId)) {
    const who = [activeMode ? 'Active mode' : '', squires ? (squires === 1 ? 'A player’s Squire' : `${squires} players’ Squires`) : ''].filter(Boolean).join(' and ');
    lines.push({ text: `${who} cannot tell when you speak: your mic is set to hear the whole table. Say it is your own mic.`, state: 'warn', link: 'active' });
  }
  const state = worst(lines.map((l) => l.state));
  return { state, lines, note: state === 'ok' ? 'The table is clear.' : 'Worth a look before you start.' };
}

let done = false;
/** Called once by the feature's index.ts. */
export function registerBuiltIns(): void {
  if (done) return;
  done = true;
  registerPreflightStep({ id: 'models', label: 'Models loaded and answering', order: 10, run: models });
  registerPreflightStep({ id: 'reading', label: 'Library read (search and story bible)', order: 30, after: ['models'], run: reading });
  registerPreflightStep({ id: 'cache', label: 'Session cache and Squire prep', order: 40, after: ['models'], when: hasCache, run: cache });
  registerPreflightStep({ id: 'table', label: 'Table checks', order: 50, run: table });
}
