// Collections and Adventure packs (docs/COLLECTIONS.md): one file that carries a named, versioned set of house rules,
// templates and guides, and for an adventure pack also library pages, people, travel places and encounters. The GM
// previews it (what is new, what is already here, what it needs), installs it into the world (never replacing
// anything), and can uninstall it again. Everything is GM only; mods are free to share, so nothing here locks.
//
//   GET    /collections                 installed collections, and the ones that come with Alexandria
//   POST   /collections/preview         { collection } or { shipped: id }: what would be added, what is here, what it needs
//   POST   /collections/install         { collection | shipped, turnOn? (default true) }
//   DELETE /collections/:id             uninstall: take out exactly what it added
//   GET    /collections/choices         what this world could put in a collection
//   POST   /collections/export          { name, version, author, summary, mods, templates, pages, places, encounters } → the file
import { Router, type Response } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM } from '../../core/auth.ts';
import { one, run } from '../../core/db.ts';
import { DEFAULT_SETTINGS, settingsFor } from '../../core/policy.ts';
import { HttpError, now, parseJson } from '../../core/util.ts';
import { ctx, me } from '../../routes/_shared.ts';
import type { Feature } from '../types.ts';
import { checkCollection, partCounts, type Collection } from './format.ts';
import { applyInstall, planInstall, undoInstall } from './install.ts';
import { choices, exportCollection } from './export.ts';
import { shippedCollection, shippedCollections } from './shipped.ts';
import { SCHEMA, deleteInstalled, getInstalled, listInstalled, saveInstalled } from './store.ts';

const audit = (db: any, worldId: string, accountId: string | null, action: string, detail = '') => run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());
const W = (res: Response) => ctx(res).world.id as string;

const brief = (c: Collection) => ({ id: c.id, name: c.name, version: c.version, author: c.author, summary: c.summary, alexandria: c.alexandria, needs: c.needs, counts: partCounts(c) });

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  r.use(requireGM);
  const changed = (w: string, settings: boolean) => {
    d.hub.emit(w, 'mods', {}, () => true);
    if (settings) { const row = one<any>(d.db, 'SELECT settings FROM worlds WHERE id = ?', w); const s = { ...DEFAULT_SETTINGS, ...parseJson(row?.settings, {}) }; d.hub.emitPer(w, 'settings', (v) => settingsFor(s, v.role)); }
  };
  /** The collection a request names: a file the GM sent, or one that comes with Alexandria. */
  const source = (body: any): Collection => {
    if (typeof body?.shipped === 'string') {
      const c = shippedCollection(body.shipped);
      if (!c) throw new HttpError(404, `No collection ${body.shipped.slice(0, 60)} comes with this Alexandria`);
      return c;
    }
    const { collection, errors } = checkCollection(body?.collection);
    if (!collection) throw new HttpError(400, `This collection has problems: ${errors.join('; ')}`);
    return collection;
  };

  r.get('/', (_req, res) => {
    const s = shippedCollections();
    res.json({ installed: listInstalled(d.db, W(res)), shipped: s.list.map(brief), problems: s.problems });
  });

  r.post('/preview', (req, res) => {
    const c = source(req.body);
    res.json(planInstall(d, W(res), c, getInstalled(d.db, W(res), c.id)?.version ?? null));
  });

  r.post('/install', (req, res) => {
    const w = W(res);
    const c = source(req.body);
    const plan = planInstall(d, w, c, getInstalled(d.db, w, c.id)?.version ?? null);
    if (!plan.canInstall) throw new HttpError(409, `${c.name} cannot be installed: ${plan.blockers.join('; ')}`);
    const out = applyInstall(d, w, c, plan, me(res), { turnOn: req.body?.turnOn !== false });
    saveInstalled(d.db, w, { id: c.id, name: c.name, version: c.version, author: c.author, summary: c.summary, installedAt: now(), installedBy: me(res), added: out.added });
    const a = out.added;
    audit(d.db, w, me(res), 'collections.install', `${c.id} ${c.version}: ${a.mods.length} rules, ${a.templates.length} templates, ${a.pages.length} pages, ${a.places.length} places, ${a.encounters.length} encounters`);
    changed(w, out.settingsChanged);
    res.status(201).json({ id: c.id, name: c.name, version: c.version, added: out.added, skipped: out.skipped, turnedOff: out.turnedOff, warnings: plan.warnings });
  });

  r.get('/choices', (_req, res) => { res.json(choices(d, W(res))); });

  r.post('/export', (req, res) => {
    const b = req.body ?? {};
    const file = exportCollection(d, W(res), b, b);
    audit(d.db, W(res), me(res), 'collections.export', String(file.id));
    res.setHeader('Content-Disposition', `attachment; filename="${String(file.id)}.alxcollection.json"`);
    res.json(file);
  });

  r.delete('/:id', (req, res) => {
    const w = W(res);
    const row = getInstalled(d.db, w, String(req.params.id));
    if (!row) throw new HttpError(404, 'That collection is not installed in this world');
    const out = undoInstall(d, w, row.added, me(res));
    deleteInstalled(d.db, w, row.id);
    audit(d.db, w, me(res), 'collections.uninstall', `${row.id} ${row.version}${out.kept.length ? ` (kept ${out.kept.length})` : ''}`);
    changed(w, out.settingsChanged);
    res.json({ id: row.id, name: row.name, ...out });
  });

  return r;
}

const feature: Feature = {
  id: 'collections',
  schema: SCHEMA,
  worldMount: 'collections',
  worldRoutes: routes,
  mcpTools: [],
};
export default feature;
