// Atlas import (docs/ATLAS_IMPORT.md): fantasy maps from Azgaar's Fantasy Map Generator (its JSON export or .map file)
// and Watabou's city and village generator (JSON) become travel places (points of interest), travel routes with
// distances and terrain, regions, and shop places for towns with a market. A plugin of travel; the house rule
// mods/atlas-import.alxmod.json turns it on. Only the generators' output is read, none of their code is used.
//
//   GET  /atlas                   what earlier imports made, and the regions
//   POST /atlas/preview           GM: what a file would make and what it would skip (changes nothing)
//   POST /atlas/import            GM: makes it; a name already in the world is skipped, so a second import adds nothing
//
// The body is the file as text (Content-Type: text/plain, up to 64 MB), with the options in the query string; or a small
// JSON body { file: "<text>" | data: {...}, options: {...} }.
import express, { Router, type Request, type Response } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM } from '../../core/auth.ts';
import { all, one } from '../../core/db.ts';
import { HttpError } from '../../core/util.ts';
import { ctx, me, settings } from '../../routes/_shared.ts';
import { getMod } from '../mods/store.ts';
import { travelSettings } from '../travel/store.ts';
import type { Feature } from '../types.ts';
import { AtlasError, parseAtlas, type Atlas } from './parse.ts';
import { applyImport, DEFAULTS, planImport, SCHEMA, type Options } from './store.ts';

const MOD = 'atlas-import';
export const isOn = (d: Deps, w: string) => { try { return getMod(d.db, w, MOD).enabled; } catch { return false; } };

const flag = (v: unknown, dflt: boolean) => (v === undefined || v === null || v === '' ? dflt : !(v === false || v === 0 || /^(0|false|no|off)$/i.test(String(v))));
function optionsOf(src: Record<string, any>): Options {
  const mapId = String(src.mapId ?? DEFAULTS.mapId).trim() || DEFAULTS.mapId;
  if (!/^[\w:.-]{1,60}$/.test(mapId)) throw new HttpError(400, 'mapId has odd characters');
  const min = Number(src.minPopulation ?? 0);
  if (!Number.isFinite(min) || min < 0 || min > 10_000_000) throw new HttpError(400, 'minPopulation must be a number from 0 to 10000000');
  return {
    mapId, reveal: flag(src.reveal, DEFAULTS.reveal), routeVisibility: src.routeVisibility === 'party' ? 'party' : 'gm',
    places: flag(src.places, true), routes: flag(src.routes, true), regions: flag(src.regions, true), shops: flag(src.shops, true),
    minPopulation: min, seaRoutes: flag(src.seaRoutes, true),
  };
}

function routes(d: Deps) {
  const { db } = d;
  const r = Router();
  const W = (res: Response) => ctx(res).world.id;
  const unitOf = (res: Response) => travelSettings(settings(res) as unknown as Record<string, unknown>).unit;
  const mustBeOn = (res: Response) => { if (!isOn(d, W(res))) throw new HttpError(409, 'Atlas import is off in this world: the GM turns it on under Mods'); };

  /** The file and options from either body shape. */
  function input(req: Request, res: Response): { atlas: Atlas; o: Options } {
    const b: any = req.body;
    const query = req.query as Record<string, any>;
    const unit = travelSettings(settings(res) as unknown as Record<string, unknown>).unit;
    const fileName = typeof query.filename === 'string' ? query.filename.slice(0, 200) : typeof b?.filename === 'string' ? b.filename.slice(0, 200) : undefined;
    let src: string | object;
    let opts: Record<string, any> = query;
    if (typeof b === 'string') src = b;
    else if (b && typeof b === 'object' && typeof b.file === 'string') { src = b.file; opts = { ...query, ...(b.options ?? {}) }; }
    else if (b && typeof b === 'object' && b.data && typeof b.data === 'object') { src = b.data; opts = { ...query, ...(b.options ?? {}) }; }
    else throw new HttpError(400, 'Send the map file as the body (text/plain), or JSON with "file" (the text) or "data" (the parsed JSON)');
    if (typeof src === 'string' && !src.trim()) throw new HttpError(400, 'The file is empty');
    try { return { atlas: parseAtlas(src, { unit, fileName }), o: optionsOf(opts) }; }
    catch (e) { if (e instanceof AtlasError) throw new HttpError(400, e.message); throw e; }
  }
  const body = express.text({ type: '*/*', limit: '64mb' });
  const summary = (p: ReturnType<typeof planImport>, a: Atlas, unit: string) => ({
    map: p.map, source: p.source, unit: p.unit, scale: p.scale, mapId: p.mapId,
    found: { places: a.places.length, routes: a.routes.length, regions: a.regions.length, shops: a.places.filter((x) => x.market).length },
    places: { new: p.places.make.map((x) => ({ name: x.name, size: x.size, population: x.population, region: x.region, market: x.market })), skipped: p.places.skip, leftOut: p.places.over },
    routes: { new: p.routes.make.map((x) => ({ name: x.name, group: x.group, distance: x.dist, legs: x.legs.length, terrains: [...new Set(x.legs.map((l) => l.terrain))] })), skipped: p.routes.skip },
    regions: { new: p.regions.make.map((x) => ({ kind: x.kind, name: x.name, places: x.places })), skipped: p.regions.skip },
    shops: { new: p.shops.make.map((x) => x.name), skipped: p.shops.skip },
    distanceUnit: unit,
    warnings: p.warnings,
  });

  r.get('/', requireGM, (_req, res) => {
    const w = W(res);
    res.json({
      on: isOn(d, w),
      imports: all<any>(db, 'SELECT id, map_name AS map, source, map_id AS mapId, made, at FROM atlas_imports WHERE world_id = ? ORDER BY at DESC LIMIT 50', w).map((i) => ({ ...i, made: JSON.parse(i.made) })),
      regions: all<any>(db, 'SELECT id, kind, name, form, capital, parent, places, population, map_name AS map FROM atlas_regions WHERE world_id = ? ORDER BY kind DESC, name COLLATE NOCASE', w),
      shopsInstalled: !!one(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'shop_towns'"),
    });
  });
  r.post('/preview', requireGM, body, (req, res) => {
    mustBeOn(res);
    const { atlas, o } = input(req, res);
    res.json(summary(planImport(db, W(res), atlas, o), atlas, unitOf(res)));
  });
  r.post('/import', requireGM, body, (req, res) => {
    mustBeOn(res);
    const w = W(res);
    const { atlas, o } = input(req, res);
    const plan = planImport(db, w, atlas, o);
    const made = applyImport(db, w, atlas, plan, o, me(res));
    const out = summary(plan, atlas, unitOf(res));
    d.hub.emit(w, 'travel', { what: 'atlas' }, () => true);
    d.hub.emit(w, 'atlas', {}, (v) => v.role === 'gm');
    if (made.shops) d.hub.emit(w, 'shop-towns', {}, (v) => v.role === 'gm');
    res.status(201).json({ made, ...out });
  });
  return r;
}

const feature: Feature = {
  id: 'atlas',
  schema: SCHEMA,
  worldMount: 'atlas',
  worldRoutes: routes,
  houseRules: ['atlas-import'],
};
export default feature;
