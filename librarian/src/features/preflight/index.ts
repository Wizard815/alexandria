// Pre-flight: the Game Master gets everything ready for a session without starting it. Models are loaded and tested,
// the library is read, the table is checked, and the GM's pages switch to session mode. The table chat, the recording
// and the players' "In session" sign wait for the real Start session.
//
// GET  /api/worlds/:world/preflight              GM: the last pre-flight of this world (or run: null)
// POST /api/worlds/:world/preflight              GM: run it (again); 202 with the list, then 'preflight' events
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

/** Run every step at once; each reports as it goes. Resolves when all are done (tests wait on it). */
export async function runPreflight(d: Deps, worldId: string, by: string | null = null): Promise<PreflightRun> {
  handOverOnStart(d);
  const steps = preflightSteps(d, worldId);
  const r: PreflightRun = {
    id: ++seq, startedAt: new Date().toISOString(), finishedAt: null, by,
    steps: steps.map((s) => ({ id: s.id, label: s.label, state: 'wait' })),
    ready: false, done: false, stopped: false,
    holdUntil: view(d, undefined).sessionRunning ? null : new Date(Date.now() + holdHours(d) * 3_600_000).toISOString(),
  };
  runs.set(worldId, r);
  tell(d, worldId);
  const stale = () => runs.get(worldId) !== r || r.stopped;
  const finished = new Map<string, Promise<void>>();
  const one = async (i: number): Promise<void> => {
    const s = steps[i];
    const set = (patch: Partial<StepView>) => { if (stale()) return; r.steps[i] = { ...r.steps[i], ...patch }; tell(d, worldId); };
    await Promise.all((s.after ?? []).map((id) => finished.get(id)));
    if (stale()) return;
    set({ state: 'run' });
    try {
      const out = await s.run({ d, worldId, stale, update: set });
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
    r.post('/', requireGM, (_req, res) => {
      const w = ctx(res).world.id;
      const p = runPreflight(d, w, (res.locals.auth as Auth).account.id);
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
