// Tool picker, a plugin of AI models: before an assistant answers, a decision model (the 'pick' job) reads every tool
// Alexandria has and names the few the message needs (picker.ts). Off until the 'pick' job has a model.
//
//   GET  /api/admin/toolpick        settings, whether the model is set, picks made since start
//   PUT  /api/admin/toolpick        { on?, mode?: 'narrow'|'add', gm?, player?, helper?, task?, max?, timeoutMs? }
//   POST /api/admin/toolpick/test   { text, harness?: 'gm'|'player'|'helper'|'task' } what it would pick, and how long it took
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { hasJob, setToolPicker } from '../../core/ai.ts';
import { HttpError, oneOf, str } from '../../core/util.ts';
import { SCHEMA, clearPickCache, getSettings, pickTools, setSettings } from './picker.ts';

const stats = { picks: 0, cached: 0, failed: 0, ms: 0 };

setToolPicker(async (d, ask) => {
  const r = await pickTools(d, ask);
  if (!r) { if (getSettings(d).on && hasJob(d, 'pick')) stats.failed++; return null; }
  if (r.cached) stats.cached++; else { stats.picks++; stats.ms += r.ms; }
  return { names: r.names, mode: r.mode };
});

const status = (d: Deps) => ({
  settings: getSettings(d),
  model: hasJob(d, 'pick'),
  sinceStart: { ...stats, avgMs: stats.picks ? Math.round(stats.ms / stats.picks) : null },
});

const feature: Feature = {
  id: 'toolpick',
  schema: SCHEMA,
  adminMount: 'toolpick',
  adminRoutes: (d) => {
    const r = Router();
    r.get('/', (_req, res) => res.json(status(d)));
    r.put('/', (req, res) => { setSettings(d, req.body ?? {}); res.json(status(d)); });
    r.post('/test', async (req, res) => {
      const text = str(req.body?.text, 'text', { max: 2000 });
      const harness = req.body?.harness === undefined ? 'gm' : oneOf(req.body.harness, 'harness', ['gm', 'player', 'helper', 'task'] as const);
      if (!hasJob(d, 'pick')) throw new HttpError(503, 'No Tool picker model is set (Admin → Models → Tool picker)');
      clearPickCache();
      // Loaded here, not at the top: the tool list reads the feature registry, which is still loading this plugin then.
      const { toolsFor } = await import('../../routes/mcpServer.ts');
      const tools = toolsFor(harness === 'gm' || harness === 'task').filter((t) => (harness === 'gm' || harness === 'task' ? !t.playerOnly && !t.name.startsWith('my_') : !t.gmOnly));
      const out = await pickTools(d, { text, harness, tools: tools.map((t) => ({ name: t.name, description: t.description })) }, { force: true });
      if (!out) throw new HttpError(503, 'The Tool picker model did not answer in time');
      res.json({ ...out, toolbox: tools.length });
    });
    return r;
  },
};
export default feature;
