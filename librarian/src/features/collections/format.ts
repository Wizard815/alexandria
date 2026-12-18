// The collection file (.alxcollection.json): one file that carries a named, versioned set of house rules (mods),
// templates (guides, macros ...) and, for an adventure pack, content: library pages, people, travel places and
// encounters or quick events. This file only reads and writes the format; install.ts puts it into a world. Rules
// and templates are checked by the same code that checks a house rules package and a templates package, so a
// collection can never carry something those two would refuse. See docs/COLLECTIONS.md.
import { KIT_VERSION as MOD_KIT, PACKAGE_TYPE as MODS_TYPE, toFile, unpack, type ModFile } from '../mods/format.ts';
import { parseRange, parseVer } from '../mods/semver.ts';
import { PACKAGE_TYPE as TEMPLATES_TYPE, readPackage } from '../templates/share.ts';
import type { TemplateInput } from '../templates/spec.ts';
import { cleanPlaces, KINDS as ENCOUNTER_KINDS, parseScript, type EncounterKind, type Place } from '../encounters/script.ts';
import { POI_KINDS } from '../travel/store.ts';

export const COLLECTION_TYPE = 'alexandria-collection';
/** The version of this file format. A file with a higher number needs a newer Alexandria. */
export const COLLECTION_KIT = 1;
export const MAX_COLLECTION_JSON = 2_000_000;
export const LIMITS = { mods: 25, templates: 100, pages: 200, people: 200, places: 100, encounters: 50 } as const;

export interface PageItem {
  title: string; template: string; summary: string; tags: string[]; aliases: string[]; fields: Record<string, string>;
  /** Who can read it once installed: the GM only (default) or the party. Never classified. */
  level: 'gm' | 'party'; body: string; icon: string | null;
  /** The title of another page in this file it sits under. */
  parent: string | null;
}
export interface PlaceItem {
  name: string; mapId: string; x: number; y: number; radius: number; kind: string; note: string; gmNote: string; effect: string; extraDays: number; place: string; hidden: boolean;
}
export interface EncounterItem { kind: EncounterKind; name: string; npcName: string; npcBlurb: string; places: Place[]; script: unknown }

export interface Needs { /** Other house rules this collection needs but does not carry: id → version range. */ mods: Record<string, string>; /** Parts or addons of Alexandria (or game modules) that must be there: ids. */ addons: string[] }

export interface Collection {
  type: typeof COLLECTION_TYPE; kit: number; id: string; name: string; version: string; author: string; summary: string; exported: string;
  /** The Alexandria versions it is built for, a range like ">=1.5"; '*' for any. */
  alexandria: string; needs: Needs;
  parts: { mods: ModFile[]; templates: TemplateInput[]; pages: PageItem[]; people: PageItem[]; places: PlaceItem[]; encounters: EncounterItem[] };
}

export interface Checked { collection: Collection | null; errors: string[] }

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, max) : '');
const list = (v: unknown, n: number, max: number): string[] => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string').map((x: string) => s(x, max)).filter(Boolean))].slice(0, n) : []);
const num = (v: unknown, lo: number, hi: number, dflt: number) => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? dflt : Math.max(lo, Math.min(hi, n)); };
const ID = /^[a-z0-9][a-z0-9-]{1,48}$/;

function page(raw: unknown, at: string, dflt: string, errors: string[]): PageItem | null {
  if (!isObj(raw)) { errors.push(`${at}: not an object`); return null; }
  const title = s(raw.title, 200).replace(/\s+/g, ' ');
  if (!title) { errors.push(`${at}: it needs a title`); return null; }
  const fields: Record<string, string> = {};
  if (isObj(raw.fields)) for (const [k, v] of Object.entries(raw.fields).slice(0, 40)) if (typeof v === 'string' || typeof v === 'number') fields[s(k, 60)] = s(String(v), 2000);
  const body = typeof raw.body === 'string' ? raw.body.slice(0, 100_000) : '';
  return {
    title, template: s(raw.template, 60) || dflt, summary: s(raw.summary, 500), tags: list(raw.tags, 50, 60), aliases: list(raw.aliases, 30, 120), fields,
    level: raw.level === 'party' ? 'party' : 'gm', body, icon: typeof raw.icon === 'string' && /^fa-[a-z0-9-]{1,40}$/.test(raw.icon) ? raw.icon : null,
    parent: s(raw.parent, 200) || null,
  };
}

function place(raw: unknown, at: string, errors: string[]): PlaceItem | null {
  if (!isObj(raw)) { errors.push(`${at}: not an object`); return null; }
  const name = s(raw.name, 120);
  if (!name) { errors.push(`${at}: it needs a name`); return null; }
  const x = Number(raw.x), y = Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 100 || y < 0 || y > 100) { errors.push(`${at} (${name}): x and y are percentages from 0 to 100 on the map`); return null; }
  const mapId = s(raw.mapId, 60) || 'world';
  if (!/^[\w:.-]{1,60}$/.test(mapId)) { errors.push(`${at} (${name}): mapId has odd characters`); return null; }
  const kind = typeof raw.kind === 'string' && (POI_KINDS as readonly string[]).includes(raw.kind) ? raw.kind : 'landmark';
  const p = cleanPlaces([raw.place])[0] ?? '';
  return { name, mapId, x, y, radius: num(raw.radius, 0.5, 50, 4), kind, note: s(raw.note, 1000), gmNote: s(raw.gmNote, 2000), effect: s(raw.effect, 500), extraDays: num(raw.extraDays, 0, 30, 0), place: p, hidden: raw.hidden !== false };
}

function encounter(raw: unknown, at: string, errors: string[]): EncounterItem | null {
  if (!isObj(raw)) { errors.push(`${at}: not an object`); return null; }
  const name = s(raw.name, 120);
  if (!name) { errors.push(`${at}: it needs a name`); return null; }
  const kind: EncounterKind = (ENCOUNTER_KINDS as readonly string[]).includes(raw.kind as string) ? raw.kind as EncounterKind : 'npc';
  try {
    return { kind, name, npcName: s(raw.npcName, 80) || (kind === 'event' ? name.slice(0, 80) : ''), npcBlurb: s(raw.npcBlurb, 300), places: cleanPlaces(raw.places), script: parseScript(raw.script) };
  } catch (e: any) { errors.push(`${at} (${name}): ${e?.message ?? e}`); return null; }
}

/** Check a collection file (an object or its JSON text). `collection` is null when anything is wrong; errors say where. */
export function checkCollection(input: unknown): Checked {
  let o: unknown = input;
  if (typeof input === 'string') {
    if (input.length > MAX_COLLECTION_JSON) return { collection: null, errors: [`The file is larger than ${MAX_COLLECTION_JSON / 1_000_000} MB`] };
    try { o = JSON.parse(input); } catch (e: any) { return { collection: null, errors: [`The file is not valid JSON: ${e.message}`] }; }
  }
  if (!isObj(o)) return { collection: null, errors: ['That is not a collection file'] };
  if (o.type === MODS_TYPE) return { collection: null, errors: ['That is a house rules file: add it under Mods → Make or add one'] };
  if (o.type === TEMPLATES_TYPE) return { collection: null, errors: ['That is a templates file: add it on the Templates page'] };
  if (o.type !== COLLECTION_TYPE) return { collection: null, errors: [`A collection file has "type": "${COLLECTION_TYPE}"`] };
  try { if (JSON.stringify(o).length > MAX_COLLECTION_JSON) return { collection: null, errors: [`The file is larger than ${MAX_COLLECTION_JSON / 1_000_000} MB`] }; } catch { return { collection: null, errors: ['The file is not valid JSON'] }; }
  const errors: string[] = [];
  if (typeof o.kit !== 'number' || !Number.isInteger(o.kit) || o.kit < 1) errors.push('"kit" is the format version, a whole number (1)');
  else if (o.kit > COLLECTION_KIT) errors.push(`This collection needs a newer Alexandria (collection kit ${o.kit}; this one reads ${COLLECTION_KIT})`);
  const id = s(o.id, 60);
  if (!ID.test(id)) errors.push('"id" is lowercase letters, digits and dashes, 2 to 49 characters');
  const name = s(o.name, 80);
  if (!name) errors.push('A collection needs a "name"');
  const version = s(o.version, 40);
  if (!parseVer(version)) errors.push('"version" is a version like 1.0.0');
  const alexandria = s(o.alexandria, 80) || '*';
  if (!parseRange(alexandria)) errors.push(`"alexandria" is a version range like ">=1.5" (got "${alexandria}")`);
  const needs: Needs = { mods: {}, addons: [] };
  if (o.needs !== undefined) {
    if (!isObj(o.needs)) errors.push('"needs" is an object: { "mods": { "id": ">=1" }, "addons": ["clock"] }');
    else {
      if (isObj(o.needs.mods)) for (const [k, v] of Object.entries(o.needs.mods).slice(0, 50)) {
        if (!ID.test(k)) errors.push(`needs.mods: "${s(k, 40)}" is not a house rule id`);
        else if (typeof v !== 'string' || !parseRange(v)) errors.push(`needs.mods.${k}: "${s(v, 40)}" is not a version range`);
        else needs.mods[k] = v;
      } else if (o.needs.mods !== undefined) errors.push('needs.mods is an object of id → version range');
      if (o.needs.addons !== undefined && !Array.isArray(o.needs.addons)) errors.push('needs.addons is a list of ids');
      else needs.addons = list(o.needs.addons, 50, 60);
    }
  }
  const p = isObj(o.parts) ? o.parts : null;
  if (!p) errors.push('A collection holds its content in "parts": { "mods": [...], "templates": [...], "pages": [...] ... }');
  for (const k of Object.keys(p ?? {})) if (!(k in LIMITS)) errors.push(`parts.${k} is not something a collection can hold (${Object.keys(LIMITS).join(', ')})`);
  const arr = (k: keyof typeof LIMITS): unknown[] => {
    const v = p?.[k];
    if (v === undefined) return [];
    if (!Array.isArray(v)) { errors.push(`parts.${k} is a list`); return []; }
    if (v.length > LIMITS[k]) { errors.push(`parts.${k} holds at most ${LIMITS[k]}`); return []; }
    return v;
  };

  // Rules and templates go through the checkers the two package formats already use.
  let mods: ModFile[] = [];
  const rawMods = arr('mods');
  if (rawMods.length) {
    const u = unpack({ type: MODS_TYPE, kit: MOD_KIT, mods: rawMods });
    if (u.errors.length) errors.push(...u.errors.map((e) => `parts.${e}`));
    else mods = u.mods;
  }
  let templates: TemplateInput[] = [];
  const rawTemplates = arr('templates');
  if (rawTemplates.length) {
    try { templates = readPackage({ type: TEMPLATES_TYPE, templates: rawTemplates }); } catch (e: any) { errors.push(`parts.templates: ${e?.message ?? e}`); }
  }

  const named = (items: (PageItem | PlaceItem | EncounterItem)[], key: string, label: (x: any) => string) => {
    const seen = new Set<string>();
    for (const x of items) { const k = label(x).toLowerCase(); if (seen.has(k)) errors.push(`parts.${key}: "${label(x)}" is in the file twice`); seen.add(k); }
  };
  const pick = <T>(k: keyof typeof LIMITS, f: (raw: unknown, at: string) => T | null): T[] => arr(k).map((r, i) => f(r, `parts.${k}[${i}]`)).filter((x): x is T => !!x);
  const pages = pick('pages', (r, at) => page(r, at, 'page', errors));
  const people = pick('people', (r, at) => page(r, at, 'character', errors));
  const places = pick('places', (r, at) => place(r, at, errors));
  const encounters = pick('encounters', (r, at) => encounter(r, at, errors));
  named([...pages, ...people], 'pages and people', (x: PageItem) => x.title);
  named(places, 'places', (x: PlaceItem) => `${x.mapId}:${x.name}`);
  named(encounters, 'encounters', (x: EncounterItem) => `${x.kind}:${x.name}`);
  const titles = new Set([...pages, ...people].map((x) => x.title.toLowerCase()));
  for (const x of [...pages, ...people]) if (x.parent && !titles.has(x.parent.toLowerCase())) errors.push(`"${x.title}" sits under "${x.parent}", which is not in the file`);
  for (const x of [...pages, ...people]) { // a loop of parents would never install
    const seen = new Set<string>(); let cur: PageItem | undefined = x;
    while (cur?.parent) { if (seen.has(cur.title)) { errors.push(`"${x.title}" is under itself`); break; } seen.add(cur.title); cur = [...pages, ...people].find((y) => y.title.toLowerCase() === cur!.parent!.toLowerCase()); }
  }
  const total = mods.length + templates.length + pages.length + people.length + places.length + encounters.length;
  if (!errors.length && !total) errors.push('The collection holds nothing: add something under "parts"');
  if (errors.length) return { collection: null, errors: errors.slice(0, 40) };
  return {
    collection: {
      type: COLLECTION_TYPE, kit: COLLECTION_KIT, id, name, version, author: s(o.author, 80), summary: s(o.summary, 400), exported: s(o.exported, 40), alexandria, needs,
      parts: { mods, templates, pages, people, places, encounters },
    },
    errors: [],
  };
}

/** A checked collection as the file that is shared. */
export function toCollectionFile(c: Collection): Record<string, unknown> {
  return { ...c, parts: { ...c.parts, mods: c.parts.mods.map(toFile) } };
}

export const partCounts = (c: Collection) => ({ mods: c.parts.mods.length, templates: c.parts.templates.length, pages: c.parts.pages.length, people: c.parts.people.length, places: c.parts.places.length, encounters: c.parts.encounters.length });
