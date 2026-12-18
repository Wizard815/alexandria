// Admin → Parts: every part of this server (built-in features and approved code mods) with its version, the addon it
// belongs to and what it needs (core/parts.ts, docs/PARTS.md). Read only: this is step 1 of turning features into
// addons, so the needs are visible and checked before anything can be switched off.
import { Router } from 'express';
import { HttpError } from '../../core/util.ts';
import { closureOf, dependentsOf } from '../../core/parts.ts';
import { VERSION } from '../../version.ts';
import type { Feature } from '../types.ts';

const feature: Feature = {
  id: 'parts',
  adminMount: 'parts',
  adminRoutes: () => {
    const r = Router();
    r.get('/', async (_req, res) => {
      const reg = await import('../registry.ts');
      const PARTS = reg.PARTS();
      const PARTS_CHECK = reg.partsCheck();
      const addons = new Map<string, { id: string; name: string; kind: string; parts: string[] }>();
      for (const p of PARTS) {
        const a = addons.get(p.addon) ?? { id: p.addon, name: p.addonName, kind: p.kind, parts: [] };
        a.parts.push(p.id);
        if (p.kind === 'base') a.kind = 'base';
        addons.set(p.addon, a);
      }
      res.json({ alexandria: VERSION, parts: PARTS, addons: [...addons.values()], check: PARTS_CHECK });
    });
    r.get('/:id', async (req, res) => {
      const PARTS = (await import('../registry.ts')).PARTS();
      const p = PARTS.find((x) => x.id === String(req.params.id));
      if (!p) throw new HttpError(404, 'No part with that id');
      res.json({ ...p, pullsIn: closureOf(PARTS, p.id).filter((x) => x !== p.id), neededBy: dependentsOf(PARTS, p.id) });
    });
    return r;
  },
};
export default feature;
