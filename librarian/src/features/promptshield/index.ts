// Prompt Shield, a plugin of AI models: a small classifier (Muse-Prompt-Shield-1.5-25M by default) reads what players
// type, and world text or tool results, before an assistant does, and stops prompt injections and jailbreaks
// (guard.ts says what it reads and what it does). It runs two ways: over an API like any other model (the 'shield'
// job: Argos, or text-embeddings-inference on a CPU), or inside this gateway on its own CPU (runner.ts).
//
// The Broker asks it first (routes/broker.ts): a flagged question is never sold automatically. It goes to the GM, and
// the Arbiter's read of which lines it was after says what it would cost.
//
//   GET  /api/admin/promptshield            settings, where it runs, the built-in model's files, counts for 7 days
//   PUT  /api/admin/promptshield            { on?, runner?, players?: {on, cut}, world?: {on, cut}, gm?, failMode?, maxWindows? }
//   POST /api/admin/promptshield/download   { accept: true }  fetch the built-in model (CC BY-NC 4.0: the admin accepts)
//   POST /api/admin/promptshield/test       { text, runner? } scores, label and time (the prompt tester)
//   POST /api/admin/promptshield/unload     unload the built-in model now
//   GET  /api/worlds/:w/promptshield/events GM only: what the shield stopped in this world, with what was read
//   POST /api/worlds/:w/promptshield/test   GM only: { text } the shield's verdict on a text
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all } from '../../core/db.ts';
import { requireGM } from '../../core/auth.ts';
import { hasJob, setPromptGuard, setShieldCheck, ModelUnavailable } from '../../core/ai.ts';
import { HttpError, oneOf, str } from '../../core/util.ts';
import { ctx } from '../../routes/_shared.ts';
import { builtIn, filesPresent, shieldDir, shieldRepo, SHIELD_LICENSE } from './runner.ts';
import { SCHEMA, activeRunner, checkOne, clearShieldCache, getSettings, guardRequest, scoreTexts, setSettings } from './guard.ts';

setPromptGuard(guardRequest);
setShieldCheck(checkOne);

const since = (days: number) => new Date(Date.now() - days * 864e5).toISOString();

function status(d: Deps) {
  const s = getSettings(d.db);
  const counts = (() => {
    try { return all<{ kind: string; action: string; n: number }>(d.db, 'SELECT kind, action, COUNT(*) AS n FROM promptshield_events WHERE at >= ? GROUP BY kind, action', since(7)); } catch { return []; }
  })();
  return {
    settings: s,
    active: activeRunner(d, s),
    api: { set: hasJob(d, 'shield') },
    builtin: {
      repo: shieldRepo(d), dir: shieldDir(d), files: filesPresent(d), loaded: builtIn.loaded, loadMs: builtIn.loadMs,
      labels: builtIn.labels, lastError: builtIn.lastError, download: builtIn.download, license: SHIELD_LICENSE,
    },
    last7Days: counts,
  };
}

async function test(d: Deps, text: string, runner?: 'api' | 'builtin') {
  const t0 = performance.now();
  try {
    const [sc] = await scoreTexts(d, [text], runner ? { runner } : {});
    const s = getSettings(d.db);
    return { ...sc, ms: Math.round(performance.now() - t0), runner: runner ?? activeRunner(d, s), wouldStopPlayer: sc.attack >= s.players.cut, wouldLeaveOutWorld: sc.attack >= s.world.cut };
  } catch (e) {
    if (e instanceof ModelUnavailable || e instanceof Error) throw new HttpError(503, e.message);
    throw e;
  }
}

const feature: Feature = {
  id: 'promptshield',
  schema: SCHEMA,
  adminMount: 'promptshield',
  adminRoutes: (d) => {
    const r = Router();
    r.get('/', (_req, res) => res.json(status(d)));
    r.put('/', (req, res) => { setSettings(d.db, req.body ?? {}); clearShieldCache(); res.json(status(d)); });
    r.post('/download', (req, res) => {
      if (req.body?.accept !== true) throw new HttpError(400, `Accept the model's licence first (${SHIELD_LICENSE.name}: non-commercial use only, ${SHIELD_LICENSE.url})`);
      if (!shieldDir(d)) throw new HttpError(409, 'This server has no data folder to keep the model in (set ALX_DATA_DIR or ALX_SHIELD_DIR)');
      void builtIn.fetchFiles(d).then(() => clearShieldCache()).catch(() => { /* kept in download.error */ });
      res.status(202).json(status(d));
    });
    r.post('/test', async (req, res) => {
      const runner = req.body?.runner === undefined ? undefined : oneOf(req.body.runner, 'runner', ['api', 'builtin'] as const);
      res.json(await test(d, str(req.body?.text, 'text', { max: 20_000 }), runner));
    });
    r.post('/unload', (_req, res) => { builtIn.stop(); res.json(status(d)); });
    return r;
  },
  worldMount: 'promptshield',
  worldRoutes: (d) => {
    const r = Router();
    r.get('/events', requireGM, (_req, res) => {
      const w = ctx(res).world.id;
      const rows = all<any>(d.db, `SELECT e.id, e.job, e.kind, e.action, e.label, e.score, e.excerpt, e.at, e.account_id, a.display_name AS who
        FROM promptshield_events e LEFT JOIN accounts a ON a.id = e.account_id WHERE e.world_id = ? ORDER BY e.id DESC LIMIT 100`, w);
      res.json({ active: activeRunner(d), events: rows });
    });
    r.post('/test', requireGM, async (req, res) => res.json(await test(d, str(req.body?.text, 'text', { max: 4000 }))));
    return r;
  },
};

export default feature;
