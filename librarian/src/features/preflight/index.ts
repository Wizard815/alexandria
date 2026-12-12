// Pre-flight: the Game Master gets everything ready for a session without starting it. Models are loaded and tested,
// the library is read, the table is checked, and the GM's pages switch to session mode. The table chat, the recording
// and the players' "In session" sign wait for the real Start session.
//
// GET  /api/worlds/:world/preflight              GM: the last pre-flight of this world (or run: null)
// POST /api/worlds/:world/preflight              GM: run it; 202 with the list, then 'preflight' events
//      body { redo: 'failed' }                    only the steps that did not pass last time (fail, warn, or cut short);
//                                                 the ones that passed keep their result and are not run again
//      body { step: 'models', line?: key }        just this step (its refresh button), or one line of it (one model)
// POST /api/worlds/:world/preflight/stand-down   GM: stop, and let the models go if nothing else needs them
//
// The models stay held (game night, models/lifecycle.ts, marked by: 'preflight') for ALX_PREFLIGHT_HOURS (3) or until
// the real session starts, which then holds them itself. Steps: steps.ts; built-ins: builtins.ts.
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import type { Feature } from '../types.ts';
import { requireGM, type Auth } from '../../core/auth.ts';
import { gmOnly } from '../../core/events.ts';
import { ctx } from '../../routes/_shared.ts';
import { HttpError } from '../../core/util.ts';
import { lifecycleTick, manualBy, sessionLive, setManual } from '../models/lifecycle.ts';
import { holdHours, registerBuiltIns } from './builtins.ts';
import { preflightSteps, type StepView } from './steps.ts';

registerBuiltIns();
export { registerPreflightStep, type PreflightStep, type StepView } from './steps.ts';

export interface PreflightRun {
  id: number; startedAt: string; finishedAt: string | null; by: string | null;
  steps: StepView[];
  /** Every step finished and none failed: the GM's pages may stay in session mode. */
  ready: boolean; done: boolean; stopped: boolean;
  /** When the models are let go if no session starts (null once one has). */
  holdUntil: string | null;
}

const runs = new Map<string, PreflightRun>();
let seq = 0;

const view = (d: Deps, r: PreflightRun | undefined) => {
  const live = sessionLive(d);
  return { run: r ?? null, sessionRunning: live.reasons.includes('chat') || live.reasons.includes('recording'), modelsHeld: manualBy(d) === 'preflight' };
};
const tell = (d: Deps, worldId: string) => d.hub.emit(worldId, 'preflight', view(d, runs.get(worldId)), gmOnly);

/** Which steps a redo runs again: 'failed' = whatever did not pass; a step id = that one. */
export type Redo = { redo?: 'failed'; step?: string; line?: string };
const PASSED = new Set(['ok', 'skip']);

/** Run the steps at once; each reports as it goes. Resolves when all are done (tests wait on it). */
export async function runPreflight(d: Deps, worldId: string, by: string | null = null, opts: Redo = {}): Promise<PreflightRun> {
  handOverOnStart(d);
  const steps = preflightSteps(d, worldId);
  const last = runs.get(worldId);
  const before = last && !last.stopped ? new Map(last.steps.map((s) => [s.id, s])) : new Map<string, StepView>();
  if (opts.step && !steps.some((s) => s.id === opts.step)) throw new HttpError(400, `No pre-flight step "${String(opts.step).slice(0, 30)}"`);
  // A step is kept as it was when this is a redo and it is not one to redo.
  const redo = (id: string) => {
    if (opts.step) return id === opts.step || !before.has(id);
    if (opts.redo === 'failed') { const b = before.get(id); return !b || !PASSED.has(b.state); }
    return true;
  };
  const r: PreflightRun = {
    id: ++seq, startedAt: new Date().toISOString(), finishedAt: null, by,
    steps: steps.map((s) => (redo(s.id) ? { id: s.id, label: s.label, state: 'wait' as const, ...(before.get(s.id)?.lines ? { lines: before.get(s.id)!.lines } : {}) } : before.get(s.id)!)),
    ready: false, done: false, stopped: false,
    holdUntil: view(d, undefined).sessionRunning ? null : new Date(Date.now() + holdHours(d) * 3_600_000).toISOString(),
  };
  runs.set(worldId, r);
  tell(d, worldId);
  const stale = () => runs.get(worldId) !== r || r.stopped;
  const finished = new Map<string, Promise<void>>();
  const one = async (i: number): Promise<void> => {
    const s = steps[i];
    if (!redo(s.id)) return;
    const set = (patch: Partial<StepView>) => { if (stale()) return; r.steps[i] = { ...r.steps[i], ...patch }; tell(d, worldId); };
    await Promise.all((s.after ?? []).map((id) => finished.get(id)));
    if (stale()) return;
    set({ state: 'run' });
    try {
      // A step's own refresh button checks the whole step; a redo of what failed, or one line, keeps the lines that passed.
      const prev = opts.redo === 'failed' || (opts.step === s.id && opts.line) ? before.get(s.id) : undefined;
      const out = await s.run({ d, worldId, stale, update: set, prev, line: opts.step === s.id ? opts.line : undefined });
      set({ progress: undefined, ...out });
    } catch (e: any) {
      set({ state: 'fail', note: String(e?.message ?? e).slice(0, 200) });
    }
  };
  // Sorted by order, so a step's "after" is already in the map when it starts.
  steps.forEach((s, i) => finished.set(s.id, one(i)));
  await Promise.all(finished.values());
  if (!stale()) {
    r.done = true;
    r.finishedAt = new Date().toISOString();
    r.ready = !r.steps.some((s) => s.state === 'fail');
    tell(d, worldId);
  }
  return r;
}

/** Stop a pre-flight and let go of the models it holds (the lifecycle's grace period still applies). */
export async function standDown(d: Deps, worldId: string): Promise<void> {
  const r = runs.get(worldId);
  if (r) { r.stopped = true; r.done = true; r.ready = false; r.finishedAt ??= new Date().toISOString(); }
  if (manualBy(d) === 'preflight') { setManual(d, false); await lifecycleTick(d).catch(() => {}); }
  tell(d, worldId);
}

// The real session takes the models over: once the table chat or a recording is live, the pre-flight's own hold ends, so
// the models are released after that session like after any other (not 3 hours later).
const watching = new WeakSet<object>();
function handOverOnStart(d: Deps) {
  if (watching.has(d.hub)) return;
  watching.add(d.hub);
  d.hub.tap((worldId, type) => {
    if (type !== 'chat-session' && type !== 'recording') return;
    const live = sessionLive(d);
    if (manualBy(d) !== 'preflight' || !(live.reasons.includes('chat') || live.reasons.includes('recording'))) return;
    setManual(d, false);
    const r = runs.get(worldId);
    if (r) r.holdUntil = null;
    tell(d, worldId);
  });
}

const feature: Feature = {
  id: 'preflight',
  worldMount: 'preflight',
  worldRoutes: (d: Deps) => {
    const r = Router();
    r.get('/', requireGM, (_req, res) => { res.json(view(d, runs.get(ctx(res).world.id))); });
    r.post('/', requireGM, (req, res) => {
      const w = ctx(res).world.id;
      const b = req.body ?? {};
      const opts: Redo = { ...(b.redo === 'failed' ? { redo: 'failed' as const } : {}), ...(typeof b.step === 'string' && b.step ? { step: b.step } : {}), ...(typeof b.line === 'string' && b.line ? { line: b.line.slice(0, 300) } : {}) };
      if (opts.step && !preflightSteps(d, w).some((s) => s.id === opts.step)) throw new HttpError(400, `No pre-flight step "${opts.step.slice(0, 30)}"`);
      const p = runPreflight(d, w, (res.locals.auth as Auth).account.id, opts);
      p.catch(() => {});
      res.status(202).json(view(d, runs.get(w)));
    });
    r.post('/stand-down', requireGM, async (_req, res) => {
      const w = ctx(res).world.id;
      await standDown(d, w);
      res.json(view(d, runs.get(w)));
    });
    return r;
  },
  mcpTools: [
    {
      name: 'preflight_run',
      description: 'Get the table ready for tonight without starting the session: load and test every model, read what changed in the library, check for a fight left running or an unpublished recap. The Game Master starts the session afterwards. Returns the list as it starts; call preflight_status for the results.',
      write: true, gmOnly: true, props: {},
      call: () => ({ method: 'POST', path: '/preflight' }),
    },
    {
      name: 'preflight_status',
      description: 'The last pre-flight check of this world: each step (models, library reading, table checks) with ok, warn or fail and what to fix.',
      gmOnly: true, props: {},
      call: () => ({ method: 'GET', path: '/preflight' }),
    },
  ],
};

export default feature;
