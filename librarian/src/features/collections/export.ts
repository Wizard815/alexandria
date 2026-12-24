// Building a collection file from what the GM picked in their world. Library pages leave out where they came from
// (ids, other sources); a page only keeps its place in the tree when the page it sits under is in the file too.
import type { Deps } from '../../app.ts';
import { all } from '../../core/db.ts';
import { HttpError } from '../../core/util.ts';
import { VERSION } from '../../version.ts';
import { targetInfo } from '../mods/catalog.ts';
import { getMod, listMods } from '../mods/store.ts';
import { toFile } from '../mods/format.ts';
import { parseVer } from '../mods/semver.ts';
import { enabledIds as gameModuleIds } from '../modules/store.ts';
import { getTemplate, listTemplates } from '../templates/store.ts';
import { portable } from '../templates/share.ts';
import { getArticle, listArticles } from '../biblio/store.ts';
import { cleanPlaces, parseScript, type EncounterKind } from '../encounters/script.ts';
import { checkCollection, COLLECTION_KIT, COLLECTION_TYPE, LIMITS, toCollectionFile, type PageItem } from './format.ts';

export interface Pick { mods?: string[]; templates?: string[]; pages?: string[]; places?: string[]; encounters?: string[] }
export interface ExportInfo { id?: string; name?: string; version?: string; author?: string; summary?: string; alexandria?: string }

/** What this world could put in a collection: for the GM's pickers. */
export function choices(d: Deps, w: string) {
  return {
    mods: listMods(d.db, w).map((m) => ({ id: m.mod.id, name: m.mod.name, version: m.mod.version, source: m.source, enabled: m.enabled })),
    templates: listTemplates(d.db, w).map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
    pages: listArticles(d, w).map((a) => ({ id: a.id, title: a.title, template: a.template, parentId: a.parentId, level: a.level })),
    places: all<any>(d.db, 'SELECT id, name, map_id FROM travel_pois WHERE world_id = ? ORDER BY name', w).map((p) => ({ id: p.id, name: p.name, mapId: p.map_id })),
    encounters: all<any>(d.db, 'SELECT id, name, kind FROM encounter_templates WHERE world_id = ? ORDER BY name COLLATE NOCASE', w).map((e) => ({ id: e.id, name: e.name, kind: e.kind })),
  };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const ids = (v: unknown, max: number): string[] => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string'))].slice(0, max) : []);

export function exportCollection(d: Deps, w: string, pick: Pick, info: ExportInfo): Record<string, unknown> {
  const name = (info.name ?? '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, 'Give the collection a name');
  const v = parseVer(VERSION);
  const modsIn = ids(pick.mods, LIMITS.mods).map((m) => getMod(d.db, w, m).mod);
  const templates = ids(pick.templates, LIMITS.templates).map((t) => { const x = getTemplate(d.db, w, t); if (!x) throw new HttpError(404, `No template ${t.slice(0, 40)}`); return portable(x); });
  const articles = ids(pick.pages, LIMITS.pages + LIMITS.people).map((a) => getArticle(d, w, a));
  const inFile = new Map(articles.map((a) => [a.id, a.title]));
  const item = (a: (typeof articles)[number]): PageItem => ({
    title: a.title, template: a.template, summary: a.summary, tags: a.tags, aliases: a.aliases, fields: a.fields, level: a.level === 'party' ? 'party' : 'gm',
    body: a.body, icon: a.icon, parent: a.parentId ? inFile.get(a.parentId) ?? null : null,
  });
  const people = articles.filter((a) => a.template === 'character').map(item);
  const pages = articles.filter((a) => a.template !== 'character').map(item);
  const places = ids(pick.places, LIMITS.places).map((p) => {
    const r = all<any>(d.db, 'SELECT * FROM travel_pois WHERE world_id = ? AND id = ?', w, p)[0];
    if (!r) throw new HttpError(404, `No place ${p.slice(0, 40)}`);
    return { name: r.name, mapId: r.map_id, x: r.x, y: r.y, radius: r.radius, kind: r.kind, note: r.note, gmNote: r.gm_note, effect: r.effect, extraDays: r.extra_days, place: r.place, hidden: !!r.hidden };
  });
  const encounters = ids(pick.encounters, LIMITS.encounters).map((e) => {
    const r = all<any>(d.db, 'SELECT * FROM encounter_templates WHERE world_id = ? AND id = ?', w, e)[0];
    if (!r) throw new HttpError(404, `No encounter ${e.slice(0, 40)}`);
    return { kind: (r.kind === 'event' ? 'event' : 'npc') as EncounterKind, name: r.name, npcName: r.npc_name, npcBlurb: r.npc_blurb, places: cleanPlaces(JSON.parse(r.places || '[]')), script: parseScript(JSON.parse(r.script)) };
  });
  // What it needs that it does not carry: rules its rules build on, and parts of Alexandria they are built for.
  let games: string[] = [];
  try { games = gameModuleIds(d.db, w); } catch { /* none */ }
  const have = new Set(modsIn.map((m) => m.id));
  const needsMods: Record<string, string> = {};
  const needsAddons = new Set<string>();
  for (const m of modsIn) {
    for (const [rid, range] of Object.entries(m.requires.mods)) if (!have.has(rid)) needsMods[rid] = range;
    for (const t of m.targets.builtFor) { const i = targetInfo(t, games); if (i.kind === 'addon' || i.kind === 'feature' || i.kind === 'game') needsAddons.add(t); }
  }
  const file = {
    type: COLLECTION_TYPE, kit: COLLECTION_KIT, id: (info.id ?? '').trim() || slug(name) || 'collection', name, version: (info.version ?? '').trim() || '1.0.0',
    author: (info.author ?? '').trim().slice(0, 80), summary: (info.summary ?? '').trim().slice(0, 400), exported: new Date().toISOString(),
    alexandria: (info.alexandria ?? '').trim() || (v ? `>=${v[0]}.${v[1]}` : '*'), needs: { mods: needsMods, addons: [...needsAddons] },
    parts: { mods: modsIn, templates, pages, people, places, encounters },
  };
  // Run it through the checker, so what is handed out is a file that installs.
  const checked = checkCollection({ ...file, parts: { ...file.parts, mods: modsIn.map(toFile) } });
  if (!checked.collection) throw new HttpError(400, `This collection has problems: ${checked.errors.join('; ')}`);
  return toCollectionFile(checked.collection);
}
