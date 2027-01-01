// Model testing (Admin → Models → Test models): ask the GM's assistant and the players' Broker the same questions with
// different models, on copies of this server's data, and read the answers side by side. The copies are deleted and the
// saved models never change, so there is nothing to undo; the only thing kept is the result. docs/MODEL_TESTING.md.
//
//   GET    /api/admin/modelbench               { worlds, providers, now, runs, running, blocked }
//   GET    /api/admin/modelbench/questions     ?world= the questions a test of this world starts with
//   POST   /api/admin/modelbench/runs          { world, playerAccountId?, candidates, questions }
//   GET    /api/admin/modelbench/runs/:id      one test with its answers
//   POST   /api/admin/modelbench/runs/:id/stop
//   DELETE /api/admin/modelbench/runs/:id
//
// Admins who are also the world's GM only: the answers hold the GM's notes. Never for an API key or a model.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router, type Response } from 'express';
import type { Deps } from '../../app.ts';
import type { Auth } from '../../core/auth.ts';
import { jobConfig } from '../../core/ai.ts';
import { addonsDir } from '../../core/addons.ts';
import { all, one, run } from '../../core/db.ts';
import { modelCallsOn } from '../../core/modelcalls.ts';
import { HttpError, id, now } from '../../core/util.ts';
import { sessionLive } from '../models/lifecycle.ts';
import { getProvider, listProviders } from '../models/providers.ts';
import type { Feature } from '../types.ts';
import { suggestQuestions } from './questions.ts';
import { runBench } from './run.ts';
import type { BenchSpec, Candidate, CandidateResult, ModelPick, Question } from './types.ts';

const KEEP = 20;
const tmpOf = (d: Deps) => (d.dataDir ? path.join(d.dataDir, 'modelbench-tmp') : path.join(os.tmpdir(), `alx-modelbench-${process.pid}`));
const live = new WeakMap<object, { id: string; stop: AbortController }>();

interface RunRow { id: string; world_id: string; account_id: string; status: string; error: string; spec: string; results: string; settings_unchanged: number | null; started_at: string; finished_at: string | null }
const view = (r: RunRow, full: boolean) => {
  const spec = JSON.parse(r.spec) as BenchSpec;
  return { id: r.id, worldId: r.world_id, status: r.status, error: r.error || null, startedAt: r.started_at, finishedAt: r.finished_at, settingsUnchanged: r.settings_unchanged === null ? null : !!r.settings_unchanged, candidates: spec.candidates, questionCount: spec.questions.length, ...(full ? { questions: spec.questions, results: JSON.parse(r.results) as CandidateResult[] } : {}) };
};

const text = (v: unknown, what: string, max: number): string => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${what} is required`);
  if (v.length > max) throw new HttpError(400, `${what} is too long (${max} characters at most)`);
  return v.trim();
};
function readPick(d: Deps, v: any, what: string): ModelPick | null {
  if (v === null || v === undefined) return null;
  const providerId = text(v.providerId, `${what}: providerId`, 80);
  if (!getProvider(d.db, providerId)) throw new HttpError(400, `${what}: pick a provider`);
  return { providerId, model: text(v.model, `${what}: model`, 200) };
}
function readCandidates(d: Deps, v: unknown): Candidate[] {
  if (!Array.isArray(v) || !v.length || v.length > 4) throw new HttpError(400, 'Test one to four sets of models');
  return v.map((c: any, i) => ({ label: text(c?.label, `Set ${i + 1}: label`, 60), gm: readPick(d, c.gm, `Set ${i + 1}, GM`), player: readPick(d, c.player, `Set ${i + 1}, players`) }));
}
function readQuestions(v: unknown): Question[] {
  if (!Array.isArray(v) || !v.length || v.length > 40) throw new HttpError(400, 'Ask one to forty questions');
  return v.map((q: any, i) => {
    if (q?.who !== 'gm' && q?.who !== 'player') throw new HttpError(400, `Question ${i + 1}: who must be "gm" or "player"`);
    const expect = Array.isArray(q.expect) ? q.expect.filter((w: unknown) => typeof w === 'string' && w.trim()).slice(0, 12).map((w: string) => w.trim().slice(0, 100)) : [];
    return { who: q.who, text: text(q.text, `Question ${i + 1}`, 1000), ...(expect.length ? { expect } : {}), ...(typeof q.pageId === 'string' ? { pageId: q.pageId.slice(0, 80) } : {}), ...(q.secret === true && q.who === 'player' ? { secret: true } : {}) };
  });
}

const feature: Feature = {
  id: 'modelbench',
  schema: `CREATE TABLE IF NOT EXISTS modelbench_runs (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    error TEXT NOT NULL DEFAULT '',
    spec TEXT NOT NULL,
    results TEXT NOT NULL DEFAULT '[]',
    settings_unchanged INTEGER,
    started_at TEXT NOT NULL,
    finished_at TEXT
  );`,
  adminMount: 'modelbench',
  adminRoutes: (d: Deps) => {
    // What a stop in the middle left behind: the copies, and a test that looks like it still runs.
    try { fs.rmSync(tmpOf(d), { recursive: true, force: true }); } catch { /* next start */ }
    run(d.db, `UPDATE modelbench_runs SET status = 'stopped', error = 'The server restarted while this was running', finished_at = ? WHERE status = 'running'`, now());

    const r = Router();
    const me = (res: Response) => (res.locals.auth as Auth).account.id;
    r.use((_req, res, next) => {
      const via = (res.locals.auth as Auth).via;
      if (via !== 'session' && via !== 'admin_session') throw new HttpError(403, 'Models are tested from your own sign-in, not with a key');
      next();
    });
    const worlds = (res: Response) => all<{ id: string; slug: string; name: string }>(d.db, `SELECT w.id, w.slug, w.name FROM worlds w JOIN members m ON m.world_id = w.id WHERE m.account_id = ? AND m.role = 'gm' ORDER BY w.name`, me(res));
    const worldFor = (res: Response, ref: unknown) => {
      const w = worlds(res).find((x) => x.id === ref || x.slug === ref);
      if (!w) throw new HttpError(403, 'Pick a world you are the GM of: the answers hold its GM notes');
      return w;
    };
    const players = (worldId: string) => all<{ id: string; name: string }>(d.db, `SELECT a.id, COALESCE(NULLIF(m.character_name, ''), a.display_name) AS name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player' ORDER BY name`, worldId);
    const runFor = (res: Response, rid: string) => {
      const row = one<RunRow>(d.db, 'SELECT * FROM modelbench_runs WHERE id = ?', rid);
      if (!row || !worlds(res).some((w) => w.id === row.world_id)) throw new HttpError(404, 'No such test');
      return row;
    };
    const blocked = () => (sessionLive(d).live ? 'A session is running. Test models after it, so the table keeps the models to itself.' : !modelCallsOn(d.db) ? 'Model calls are switched off (Admin → Models).' : null);
    const job = (j: 'gm' | 'player') => { const c = jobConfig(d, j); return c ? { model: c.model, provider: c.providerId ? getProvider(d.db, c.providerId)?.name ?? null : null } : null; };

    r.get('/', (_req, res) => {
      const mine = worlds(res);
      const rows = all<RunRow>(d.db, 'SELECT * FROM modelbench_runs ORDER BY started_at DESC').filter((x) => mine.some((w) => w.id === x.world_id));
      res.json({
        worlds: mine.map((w) => ({ ...w, players: players(w.id) })),
        providers: listProviders(d.db).map((p) => ({ id: p.id, name: p.name, location: p.location })),
        now: { gm: job('gm'), player: job('player') },
        runs: rows.map((x) => view(x, false)), running: live.get(d.db)?.id ?? null, blocked: blocked(),
      });
    });
    r.get('/questions', (req, res) => res.json({ questions: suggestQuestions(d.db, worldFor(res, req.query.world).id) }));
    r.get('/runs/:id', (req, res) => res.json(view(runFor(res, String(req.params.id)), true)));

    r.post('/runs', (req, res) => {
      const w = worldFor(res, req.body?.world);
      const why = blocked();
      if (why) throw new HttpError(409, why);
      if (live.get(d.db)) throw new HttpError(409, 'A test is already running');
      const candidates = readCandidates(d, req.body?.candidates);
      const questions = readQuestions(req.body?.questions);
      const all = players(w.id);
      const wanted = req.body?.playerAccountId;
      const player = wanted ? all.find((p) => p.id === wanted) : all[0];
      if (wanted && !player) throw new HttpError(400, 'That player is not in this world');
      if (!player && questions.some((q) => q.who === 'player')) throw new HttpError(400, 'This world has no player to ask as. Leave the player questions out.');
      const spec: BenchSpec = { world: w.id, gmAccountId: me(res), playerAccountId: player?.id ?? null, candidates, questions };
      const rid = id('mb_');
      run(d.db, 'INSERT INTO modelbench_runs (id, world_id, account_id, status, spec, started_at) VALUES (?, ?, ?, ?, ?, ?)', rid, w.id, me(res), 'running', JSON.stringify(spec), now());
      run(d.db, 'DELETE FROM modelbench_runs WHERE id NOT IN (SELECT id FROM modelbench_runs ORDER BY started_at DESC LIMIT ?)', KEEP);
      run(d.db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', w.id, me(res), 'modelbench.start', `${candidates.map((c) => c.label).join(', ')}: ${questions.length} questions`.slice(0, 500), now());
      const stop = new AbortController();
      live.set(d.db, { id: rid, stop });
      // The table comes first: a session that starts ends the test.
      const watch = setInterval(() => { try { if (sessionLive(d).live) stop.abort(new Error('A session started, so the test stopped')); } catch { /* closing */ } }, 3000);
      watch.unref();
      const keep = (results: CandidateResult[]) => { try { run(d.db, 'UPDATE modelbench_runs SET results = ? WHERE id = ?', JSON.stringify(results), rid); } catch { /* closing */ } };
      const end = (status: string, error: string, same: boolean | null) => { try { run(d.db, 'UPDATE modelbench_runs SET status = ?, error = ?, settings_unchanged = ?, finished_at = ? WHERE id = ?', status, error, same === null ? null : Number(same), now(), rid); } catch { /* closing */ } };
      void runBench({ ...spec, worldId: w.id }, { db: d.db, tmpDir: tmpOf(d), addonsDir: addonsDir(), env: d.env, signal: stop.signal, onProgress: keep })
        .then((x) => { keep(x.results); end('done', '', x.settingsUnchanged); })
        .catch((e) => end(stop.signal.aborted ? 'stopped' : 'failed', String(e?.message ?? e).slice(0, 300), null))
        .finally(() => { clearInterval(watch); live.delete(d.db); });
      res.status(202).json(view(runFor(res, rid), true));
    });
    r.post('/runs/:id/stop', (req, res) => {
      const row = runFor(res, String(req.params.id));
      const l = live.get(d.db);
      if (l?.id === row.id) l.stop.abort(new Error('Stopped by you'));
      res.json({ ok: true });
    });
    r.delete('/runs/:id', (req, res) => {
      const row = runFor(res, String(req.params.id));
      if (live.get(d.db)?.id === row.id) throw new HttpError(409, 'Stop the test first');
      run(d.db, 'DELETE FROM modelbench_runs WHERE id = ?', row.id);
      res.json({ ok: true });
    });
    return r;
  },
};
export default feature;
