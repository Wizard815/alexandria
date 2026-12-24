// Putting a collection into a world: the preview (what is new, what is already there, what it needs), the install
// that records what it added, and the uninstall that takes out exactly that. Nothing here replaces something the
// world already has: an item with the same name is left alone and listed as "already here".
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { wouldBeRefused } from '../../core/ai.ts';
import { HttpError, id as newId, now } from '../../core/util.ts';
import { VERSION } from '../../version.ts';
import { shippedMod, targetInfo } from '../mods/catalog.ts';
import { MOD_API, toFile, type ModFile } from '../mods/format.ts';
import { satisfies } from '../mods/semver.ts';
import { MAX_OWN, getMod, importMod, listMods, removeMod, roomFor, setEnabled } from '../mods/store.ts';
import { enabledIds as gameModuleIds } from '../modules/store.ts';
import { createTemplate, deleteTemplate, getTemplate, listTemplates, MAX_TEMPLATES } from '../templates/store.ts';
import { templateText, type TemplateInput } from '../templates/spec.ts';
import { getArticle, listArticles, saveArticle, templates as biblioTemplates, trashArticle } from '../biblio/store.ts';
import type { Collection, PageItem } from './format.ts';
import { emptyAdded, type Added } from './store.ts';

const MAX_POIS = 500;
const MAX_ENCOUNTERS = 300;

export interface Line { name: string; status: 'new' | 'exists' | 'builtin'; note?: string }
export interface ModLine extends Line { id: string; /** It will be turned on. */ willEnable: boolean; /** Why it will be added but stay off. */ stayOff: string[] }
export interface Plan {
  collection: { id: string; name: string; version: string; author: string; summary: string; alexandria: string; needs: Collection['needs'] };
  /** Reasons the install cannot go ahead. */
  blockers: string[];
  /** Things worth knowing that do not stop it. */
  warnings: string[];
  /** The version already installed from this collection, if any. */
  installed: string | null;
  parts: { mods: ModLine[]; templates: Line[]; pages: Line[]; people: Line[]; places: Line[]; encounters: Line[] };
  /** Counts of what would be added. */
  adds: { mods: number; templates: number; pages: number; people: number; places: number; encounters: number };
  canInstall: boolean;
}

const lower = (x: string) => x.trim().toLowerCase();

/** The classified-text check every template goes through (templates/index.ts does the same on its own routes). */
const refusedTemplate = (d: Deps, w: string, t: TemplateInput) => templateText(t).some((s) => d.library.containsClassified(w, s) || wouldBeRefused(d, s));

/** Why a rule cannot be turned on in this world: what it needs that is not there. `byId` has the world's rules and the collection's. */
function modBlockers(mod: ModFile, games: string[], onNow: Map<string, boolean>, byId: Map<string, ModFile>): string[] {
  const n: string[] = [];
  if (mod.alexandria && !satisfies(VERSION, mod.alexandria)) n.push(`built for Alexandria ${mod.alexandria}, this server runs ${VERSION}`);
  if (mod.api > MOD_API) n.push(`needs mod API ${mod.api}, this Alexandria offers ${MOD_API}`);
  for (const t of mod.targets.builtFor.map((x) => targetInfo(x, games, onNow))) if (!t.ok) n.push(`built for ${t.label}, which this world does not have`);
  for (const [rid, range] of Object.entries(mod.requires.mods)) {
    const r = byId.get(rid);
    if (!r) n.push(`needs the house rule ${rid}, which is not here`);
    else if (!satisfies(r.version, range)) n.push(`needs ${r.name} ${range}, but ${r.version} is here`);
  }
  return n;
}

export function planInstall(d: Deps, w: string, c: Collection, installedVersion: string | null): Plan {
  const blockers: string[] = []; const warnings: string[] = [];
  const mine = c.parts;
  if (installedVersion) blockers.push(`${c.name} ${installedVersion} is already installed: uninstall it first to install this one`);
  if (!satisfies(VERSION, c.alexandria)) blockers.push(`It is built for Alexandria ${c.alexandria}; this server runs ${VERSION}`);

  // What the world has: its rules (shipped ones included), templates, pages, places and encounters.
  const have = listMods(d.db, w);
  const haveById = new Map(have.map((m) => [m.mod.id, m]));
  let games: string[] = [];
  try { games = gameModuleIds(d.db, w); } catch { /* none */ }
  const byId = new Map<string, ModFile>([...have.map((m) => [m.mod.id, m.mod] as const), ...mine.mods.map((m) => [m.id, m] as const)]);
  // A rule of the collection that is already here counts with the world's copy.
  for (const m of have) byId.set(m.mod.id, m.mod);
  const onNow = new Map<string, boolean>([...have.map((m) => [m.mod.id, m.enabled] as const), ...mine.mods.map((m) => [m.id, true] as const)]);

  for (const [rid, range] of Object.entries(c.needs.mods)) {
    const r = byId.get(rid);
    if (!r) blockers.push(`It needs the house rule ${rid}${range !== '*' ? ` ${range}` : ''}, which this world does not have`);
    else if (!satisfies(r.version, range)) blockers.push(`It needs ${r.name} ${range}, but this world has ${r.version}`);
  }
  for (const a of c.needs.addons) {
    const t = targetInfo(a, games);
    if (!t.ok || t.kind === 'mod') blockers.push(`It needs ${t.label === a ? `"${a}"` : `${t.label} (${a})`}, which this Alexandria does not have${t.kind === 'pending' ? ' yet' : ''}`);
  }

  // House rules.
  const fresh = mine.mods.filter((m) => !haveById.has(m.id));
  if (fresh.length > roomFor(d.db, w)) blockers.push(`A world holds at most ${MAX_OWN} imported house rules: this adds ${fresh.length} and there is room for ${Math.max(0, roomFor(d.db, w))}`);
  const mods: ModLine[] = mine.mods.map((m) => {
    const cur = haveById.get(m.id);
    const status: Line['status'] = !cur ? 'new' : cur.source === 'shipped' ? 'builtin' : 'exists';
    const stayOff = cur ? cur.needs : modBlockers(m, games, onNow, byId);
    const note = status === 'exists' ? `this world already has ${cur!.mod.name} ${cur!.mod.version}; it is kept as it is${cur!.mod.version !== m.version ? ` (the file has ${m.version})` : ''}`
      : status === 'builtin' ? 'comes with Alexandria; it is only turned on' : undefined;
    return { id: m.id, name: m.name, status, note, willEnable: !(cur?.enabled) && !stayOff.length, stayOff };
  });
  for (const m of mods) if (m.stayOff.length) warnings.push(`${m.name} will be added but stay off: ${m.stayOff.join('; ')}`);
  // Turning one on turns off others in its group or in conflict with it.
  const goingOn = mine.mods.filter((m) => mods.find((x) => x.id === m.id)?.willEnable);
  for (const m of goingOn) for (const o of have.filter((x) => x.enabled && x.mod.id !== m.id && !mine.mods.some((y) => y.id === x.mod.id))) {
    if ((m.group && o.mod.group === m.group) || m.conflicts.includes(o.mod.id) || o.mod.conflicts.includes(m.id)) warnings.push(`Turning on ${m.name} turns off ${o.mod.name}`);
  }
  for (const m of goingOn) for (const rid of Object.keys(m.requires.mods)) {
    const r = haveById.get(rid);
    if (r && !r.enabled && !mine.mods.some((y) => y.id === rid)) warnings.push(`${m.name} builds on ${r.mod.name}, which will be turned on too`);
  }

  // Templates.
  const haveT = listTemplates(d.db, w);
  const tpl: Line[] = mine.templates.map((t) => {
    const cur = haveT.find((h) => h.kind === t.kind && lower(h.name) === lower(t.name));
    if (cur) return { name: `${t.name} (${t.kind})`, status: 'exists' as const, note: 'this world already has one by that name; it is kept as it is' };
    if (refusedTemplate(d, w, t)) blockers.push(`The ${t.kind} template "${t.name}" repeats classified text of this world, which never goes to the assistant`);
    return { name: `${t.name} (${t.kind})`, status: 'new' as const };
  });
  if (haveT.length + tpl.filter((t) => t.status === 'new').length > MAX_TEMPLATES) blockers.push(`That would make more than ${MAX_TEMPLATES} templates`);

  // Pages and people (Biblio articles).
  const articles = listArticles(d, w);
  const names = new Set(articles.flatMap((a) => [a.title, ...a.aliases]).map(lower));
  const known = new Set(biblioTemplates(d, w).map((t) => t.id));
  const pageLines = (items: PageItem[]): Line[] => items.map((p) => {
    if ([p.title, ...p.aliases].some((n) => names.has(lower(n)))) return { name: p.title, status: 'exists' as const, note: 'this world has a page by that name; it is kept as it is' };
    if (!known.has(p.template)) blockers.push(`"${p.title}" uses the library template "${p.template}", which this world does not have`);
    return { name: p.title, status: 'new' as const, note: p.level === 'party' ? 'the party can read it' : 'GM only' };
  });
  const pages = pageLines(mine.pages); const people = pageLines(mine.people);

  // Places.
  const havePoi = all<any>(d.db, 'SELECT name, map_id FROM travel_pois WHERE world_id = ?', w);
  const places: Line[] = mine.places.map((p) => havePoi.some((h) => lower(h.name) === lower(p.name) && h.map_id === p.mapId)
    ? { name: p.name, status: 'exists' as const, note: 'this world has a place by that name on that map; it is kept as it is' }
    : { name: p.name, status: 'new' as const, note: p.hidden ? 'hidden until the party finds it' : undefined });
  if (havePoi.length + places.filter((p) => p.status === 'new').length > MAX_POIS) blockers.push(`A world holds at most ${MAX_POIS} places`);
  if (places.some((p) => p.status === 'new')) warnings.push('Places are put on the map by their position (percent across and down); check them against your map');

  // Encounters and quick events.
  const haveEnc = all<any>(d.db, 'SELECT name, kind FROM encounter_templates WHERE world_id = ?', w);
  const encounters: Line[] = mine.encounters.map((e) => haveEnc.some((h) => lower(h.name) === lower(e.name) && h.kind === e.kind)
    ? { name: e.name, status: 'exists' as const, note: 'this world has one by that name; it is kept as it is' }
    : { name: e.name, status: 'new' as const, note: e.kind === 'event' ? 'quick event' : undefined });
  if (haveEnc.length + encounters.filter((e) => e.status === 'new').length > MAX_ENCOUNTERS) blockers.push(`A world keeps at most ${MAX_ENCOUNTERS} encounters`);

  const n = (l: Line[]) => l.filter((x) => x.status === 'new').length;
  return {
    collection: { id: c.id, name: c.name, version: c.version, author: c.author, summary: c.summary, alexandria: c.alexandria, needs: c.needs },
    blockers: [...new Set(blockers)], warnings: [...new Set(warnings)], installed: installedVersion,
    parts: { mods, templates: tpl, pages, people, places, encounters },
    adds: { mods: n(mods), templates: n(tpl), pages: n(pages), people: n(people), places: n(places), encounters: n(encounters) },
    canInstall: !blockers.length,
  };
}

export interface InstallResult { added: Added; skipped: number; turnedOff: string[]; settingsChanged: boolean }

/** Install what the plan says is new. If a step fails, what was done so far is taken out again and the error goes on. */
export function applyInstall(d: Deps, w: string, c: Collection, plan: Plan, by: string | null, opts: { turnOn: boolean }): InstallResult {
  if (!plan.canInstall) throw new HttpError(409, plan.blockers.join('; '));
  const added = emptyAdded();
  const out: InstallResult = { added, skipped: 0, turnedOff: [], settingsChanged: false };
  const isNew = (lines: Line[], name: string) => lines.find((l) => l.name === name)?.status === 'new';
  try {
    // House rules: save the new ones (off), then turn on what can go on.
    for (const m of c.parts.mods) {
      const line = plan.parts.mods.find((x) => x.id === m.id)!;
      if (line.status === 'new') { importMod(d.db, w, toFile(m), by); added.mods.push(m.id); } else out.skipped++;
    }
    if (opts.turnOn) {
      for (const line of plan.parts.mods) {
        if (!line.willEnable || getMod(d.db, w, line.id).enabled) continue;
        const r = setEnabled(d.db, w, line.id, true, by);
        out.settingsChanged ||= r.settingsChanged;
        for (const x of [line.id, ...r.turnedOn]) if (!added.enabled.includes(x)) added.enabled.push(x);
        for (const x of r.turnedOff) if (!out.turnedOff.includes(x)) out.turnedOff.push(x);
      }
    }
    // Templates.
    for (const t of c.parts.templates) {
      if (!isNew(plan.parts.templates, `${t.name} (${t.kind})`)) { out.skipped++; continue; }
      const made = createTemplate(d.db, w, t, by);
      added.templates.push({ id: made.id, name: made.name, version: made.version });
    }
    // Pages and people: parents before children, so a page can sit under another one of the file.
    const byTitle = new Map<string, string>();
    const items: { p: PageItem; line: Line }[] = [
      ...c.parts.pages.map((p, i) => ({ p, line: plan.parts.pages[i] })), ...c.parts.people.map((p, i) => ({ p, line: plan.parts.people[i] })),
    ];
    for (const a of listArticles(d, w)) byTitle.set(lower(a.title), a.id);
    const left = items.filter((x) => x.line.status === 'new');
    out.skipped += items.length - left.length;
    for (let guard = 0; left.length && guard <= items.length + 1; guard++) {
      for (let i = 0; i < left.length; i++) {
        const { p } = left[i];
        const parentNew = p.parent && left.some((x, j) => j !== i && lower(x.p.title) === lower(p.parent!));
        if (parentNew) continue;
        const made = saveArticle(d, w, null, {
          title: p.title, template: p.template, summary: p.summary, tags: p.tags, aliases: p.aliases, fields: p.fields, level: p.level, body: p.body,
          ...(p.icon ? { icon: p.icon } : {}), parentId: p.parent ? byTitle.get(lower(p.parent)) ?? null : null, note: `From the collection ${c.name} ${c.version}`,
        }, { by, reader: 'gm' }, { batch: true });
        byTitle.set(lower(p.title), made.id);
        added.pages.push({ id: made.id, title: made.title, rev: made.rev });
        left.splice(i--, 1);
      }
    }
    if (added.pages.length) d.library.rebuildPlayerCopies(w);
    // Places.
    for (const [i, p] of c.parts.places.entries()) {
      if (plan.parts.places[i].status !== 'new') { out.skipped++; continue; }
      const pid = newId('poi_'); const at = now();
      run(d.db, 'INSERT INTO travel_pois (id, world_id, map_id, x, y, radius, name, kind, note, gm_note, effect, extra_days, place, template_id, page_id, hidden, made_by, created_at, updated_at, trig) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)',
        pid, w, p.mapId, p.x, p.y, p.radius, p.name, p.kind, p.note, p.gmNote, p.effect, p.extraDays, p.place, p.hidden ? 1 : 0, 'gm', at, at, '');
      added.places.push({ id: pid, name: p.name, updatedAt: at });
    }
    // Encounters and quick events (never wandering on their own: the GM decides that).
    for (const [i, e] of c.parts.encounters.entries()) {
      if (plan.parts.encounters[i].status !== 'new') { out.skipped++; continue; }
      const eid = newId('tpl_'); const at = now();
      run(d.db, 'INSERT INTO encounter_templates (id, world_id, name, npc_name, npc_blurb, script, wander, kind, places, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)',
        eid, w, e.name, e.npcName, e.npcBlurb, JSON.stringify(e.script), e.kind, JSON.stringify(e.places), at, at);
      added.encounters.push({ id: eid, name: e.name, updatedAt: at });
    }
  } catch (err) {
    try { undoInstall(d, w, added, by); } catch { /* best effort: the original error is the one to show */ }
    throw err;
  }
  return out;
}

export interface UndoResult { removed: { mods: string[]; templates: string[]; pages: string[]; places: string[]; encounters: string[] }; turnedOff: string[]; kept: string[]; settingsChanged: boolean }

/** Take out what an install added. What the GM has changed since stays, and is listed in `kept`. */
export function undoInstall(d: Deps, w: string, added: Added, by: string | null): UndoResult {
  const out: UndoResult = { removed: { mods: [], templates: [], pages: [], places: [], encounters: [] }, turnedOff: [], kept: [], settingsChanged: false };
  // Rules: off first (the settings it changed come back), then the saved ones go.
  for (const mid of [...added.enabled].reverse()) {
    try {
      if (!getMod(d.db, w, mid).enabled) continue;
      const r = setEnabled(d.db, w, mid, false, by, { cascade: true });
      out.settingsChanged ||= r.settingsChanged;
      for (const x of [mid, ...r.turnedOff]) if (!out.turnedOff.includes(x)) out.turnedOff.push(x);
    } catch { out.kept.push(`house rule ${mid} could not be turned off`); }
  }
  for (const mid of added.mods) {
    try { removeMod(d.db, w, mid, by); out.removed.mods.push(mid); } catch (e: any) { if (e?.status !== 404) out.kept.push(`house rule ${mid}: ${e?.message ?? 'not removed'}`); }
  }
  for (const t of added.templates) {
    const cur = getTemplate(d.db, w, t.id);
    if (!cur) continue;
    if (cur.version !== t.version) { out.kept.push(`template ${t.name}: changed since it was added`); continue; }
    deleteTemplate(d.db, w, t.id); out.removed.templates.push(t.name);
  }
  // Pages: newest first, so a page goes before the one it sits under; a page someone added below one of ours, or one
  // that was edited, stays.
  const ours = new Set(added.pages.map((p) => p.id));
  const stays = new Set<string>();
  for (const p of [...added.pages].reverse()) {
    let cur; try { cur = getArticle(d, w, p.id); } catch { continue; }
    if (cur.rev !== p.rev) { out.kept.push(`page ${p.title}: edited since it was added`); stays.add(cur.id); continue; }
    const kids = listArticles(d, w).filter((a) => a.parentId === cur.id && (!ours.has(a.id) || stays.has(a.id)));
    if (kids.length) { out.kept.push(`page ${p.title}: has pages of yours under it`); stays.add(cur.id); continue; }
    trashArticle(d, w, cur.id); out.removed.pages.push(p.title);
  }
  if (out.removed.pages.length) d.library.rebuildPlayerCopies(w);
  for (const p of added.places) {
    const cur = one<any>(d.db, 'SELECT updated_at FROM travel_pois WHERE id = ? AND world_id = ?', p.id, w);
    if (!cur) continue;
    if (cur.updated_at !== p.updatedAt) { out.kept.push(`place ${p.name}: changed since it was added`); continue; }
    run(d.db, 'DELETE FROM travel_triggers WHERE poi_id = ?', p.id);
    run(d.db, 'DELETE FROM travel_pois WHERE id = ? AND world_id = ?', p.id, w); out.removed.places.push(p.name);
  }
  for (const e of added.encounters) {
    const cur = one<any>(d.db, 'SELECT updated_at FROM encounter_templates WHERE id = ? AND world_id = ?', e.id, w);
    if (!cur) continue;
    if (cur.updated_at !== e.updatedAt) { out.kept.push(`encounter ${e.name}: changed since it was added`); continue; }
    run(d.db, 'DELETE FROM encounter_templates WHERE id = ? AND world_id = ?', e.id, w);
    run(d.db, 'DELETE FROM encounter_favs WHERE world_id = ? AND template_id = ?', w, e.id);
    out.removed.encounters.push(e.name);
  }
  return out;
}
