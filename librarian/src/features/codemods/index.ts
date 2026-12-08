// Admin → Code mods: the server admin sees every code mod folder and approves or withdraws each one
// (core/codemods.ts). An approval is for the files as they are; Alexandria loads approved mods when it starts.
import { Router } from 'express';
import { HttpError } from '../../core/util.ts';
import { codeModsDir, readApprovals, scanCodeMods, writeApprovals } from '../../core/codemods.ts';
import type { Feature } from '../types.ts';

const view = (m: ReturnType<typeof scanCodeMods>[number]) => ({
  id: m.id, name: m.manifest?.name ?? m.id, version: m.manifest?.version ?? null, author: m.manifest?.author ?? '', summary: m.manifest?.summary ?? '',
  approved: m.approved, changed: m.changed, loaded: m.loaded, error: m.error,
  // Approved now but not running yet (or the other way round): a restart applies it.
  restart: m.approved !== m.loaded,
});

const feature: Feature = {
  id: 'codemods',
  adminMount: 'code-mods',
  adminRoutes: () => {
    const r = Router();
    r.get('/', (_req, res) => { res.json({ folder: codeModsDir(), mods: scanCodeMods().map(view) }); });
    r.put('/:id', (req, res) => {
      const m = scanCodeMods().find((x) => x.id === String(req.params.id));
      if (!m) throw new HttpError(404, 'No code mod with that id in the code mods folder');
      const a = readApprovals();
      if (req.body?.approved === true) {
        if (!m.manifest) throw new HttpError(400, m.error ?? 'This folder is not a code mod');
        a[m.id] = m.hash;
      } else delete a[m.id];
      writeApprovals(a);
      res.json(view(scanCodeMods().find((x) => x.id === m.id)!));
    });
    return r;
  },
};
export default feature;
