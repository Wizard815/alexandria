// The Compendium: one list of everything a world has, merged from where each
// kind of thing lives, with the source of every entry:
//
// - the game modules the world turned on, in order: the core rules (built-in
//   SRD 5.2 / 5.1), each add-on book (the server's content library, Open5e
//   books) and each import. Each is its own source, on or off per world.
// - rule text from the world's mods (house rules and mini-mods), which the
//   mods feature adds to the glossary.
// - the world spell list's own spells (homebrew and imports), the same rows
//   the Codex and the MANA spell tree read. Spells copied in from a module
//   that is already listed are not shown twice.
// - the item database's custom items (not the copies of module items).
//
// What a viewer gets: the GM sees everything. A player sees module and mod
// entries (monster cards without the hidden numbers, as on the Rules page),
// the world's own spells the GM made public or the player knows, and no
// custom items (the item database is the GM's).
import type { DB } from '../../core/db.ts';
import { all } from '../../core/db.ts';
import { featureSetting, type WorldSettings } from '../../core/policy.ts';
import { clip } from '../modules/format.ts';
import { playerCard } from '../modules/hide.ts';
import { available, moduleDoc, worldModules, type MergedTerm } from '../modules/store.ts';
import { fromTerm, itemOut, type ItemRow } from '../shop/items.ts';
import { catalog, knownIds, type WorldSpell } from '../spells/store.ts';
import { nameKey, spellLine } from '../spells/format.ts';

/** core: the base rules; book: an add-on from the content library; import: the GM's own import; mod: a world mod's rule text; homebrew: made in this world. */
export type SourceType = 'core' | 'book' | 'import' | 'mod' | 'homebrew';
/** What the filters offer: the module kinds plus weapons and armor (items by type). */
export const KINDS = ['spell', 'weapon', 'armor', 'item', 'monster', 'rule', 'condition', 'action', 'class', 'other'] as const;

export interface Entry {
  /** Module terms keep their module ref (`dnd-2024:spell-fireball`); world spells are `spell:<id>`, items `item:<id>`. */
  id: string;
  name: string;
  /** The module kind: spell, item, monster, rule, condition, action, class or other. */
  kind: string;
  /** A finer type: weapon, armor, potion ... for items; "Level 3 Evocation" for spells. */
  type: string;
  summary: string;
  aliases: string[];
  source: string;
  sourceName: string;
  sourceType: SourceType;
  /** World spells: whether players can read it (GM view only). */
  public?: boolean;
  /** Where to change it: the world spell list or the item database (GM). */
  editable?: 'spell' | 'item';
}

export interface Source { id: string; name: string; type: SourceType; on: boolean; count: number; counts: Record<string, number>; edition?: string; attribution?: string }

export interface Viewer { gm: boolean; accountId: string; settings: WorldSettings }

const itemType = (t: string) => (t === 'weapon' || t === 'ammunition' ? 'weapon' : t === 'armor' || t === 'shield' ? 'armor' : t);
const spellType = (level: number, school: string) => `${level === 0 ? 'Cantrip' : `Level ${level}`}${school ? ` ${school}` : ''}`;

// Module entries, built once per merged term list (it changes identity whenever a module, its order or a mod changes).
const moduleCache = new WeakMap<MergedTerm[], Entry[]>();
function moduleEntries(db: DB, worldId: string): Entry[] {
  const w = worldModules(db, worldId);
  const hit = moduleCache.get(w.terms);
  if (hit) return hit;
  const info = new Map(w.enabled.map((m) => [m.id, m]));
  const out = w.terms.map((t): Entry => {
    const m = info.get(t.moduleId);
    const sourceType: SourceType = t.moduleId.startsWith('house-') ? 'mod' : m?.builtin ? 'core' : m?.server ? 'book' : 'import';
    const data: any = t.data && typeof t.data === 'object' ? t.data : {};
    let type = '';
    if (t.kind === 'item') { try { type = itemType(fromTerm(t).type); } catch { type = 'item'; } }
    else if (t.kind === 'spell' && Number.isInteger(data.level)) type = spellType(data.level, String(data.school ?? ''));
    else if (t.kind === 'monster' && data.type) type = String(data.type).slice(0, 40);
    // Feats, backgrounds and species are "other" terms: Open5e books mark them in their data, the SRD files open a feat
    // with "*origin feat*" and keep species traits (Darkvision, Lucky) as plain "other" terms.
    else if (t.kind === 'other') type = data.feat || /^\*[\w -]*\bfeat\*/i.test(String(t.text ?? '')) ? 'feat' : data.background ? 'background' : data.species ? 'species' : 'trait';
    else if (t.kind === 'class') type = data.class ? 'class feature' : 'class';
    return { id: t.ref, name: t.term, kind: t.kind, type, summary: t.summary, aliases: t.aliases, source: t.moduleId, sourceName: t.moduleName.replace(/^House rule: /, ''), sourceType };
  });
  moduleCache.set(w.terms, out);
  return out;
}

const spellSource = (s: WorldSpell) => `spells:${nameKey(s.source) || 'homebrew'}`;

function spellEntries(db: DB, worldId: string, v: Viewer, moduleSpells: Set<string>): Entry[] {
  const pub = featureSetting<boolean>(v.settings, 'spellsPublicSrd') === true;
  const known = v.gm ? new Set<string>() : knownIds(db, worldId, v.accountId);
  return catalog(db, worldId, pub)
    .filter((s) => !s.builtin)
    // A copy of a spell from a module the world shows anyway (fed into the Codex) is the same spell.
    .filter((s) => !(s.kind === 'import' && moduleSpells.has(nameKey(s.name))))
    .filter((s) => v.gm || s.public || known.has(s.id))
    .map((s): Entry => ({
      id: `spell:${s.id}`, name: s.name, kind: 'spell', type: spellType(s.level, s.school), summary: clip(spellLine(s) + (s.text ? `. ${s.text.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ')}` : ''), 300),
      aliases: [], source: spellSource(s), sourceName: s.source || 'Homebrew', sourceType: s.kind === 'import' ? 'import' : 'homebrew',
      ...(v.gm ? { public: s.public, editable: 'spell' as const } : {}),
    }));
}

function itemRows(db: DB, worldId: string): ItemRow[] {
  const modules = new Set(available(db, worldId).map((m) => m.id));
  return all<ItemRow>(db, 'SELECT * FROM shop_items WHERE world_id = ? ORDER BY name COLLATE NOCASE', worldId).filter((r) => !modules.has(r.source));
}

function itemEntries(db: DB, worldId: string, v: Viewer): Entry[] {
  if (!v.gm) return [];
  return itemRows(db, worldId).map((r): Entry => ({
    id: `item:${r.id}`, name: r.name, kind: 'item', type: itemType(r.type), summary: clip([r.properties, r.description].filter(Boolean).join('. ').replace(/\s+/g, ' '), 300),
    aliases: [], source: `items:${r.source}`, sourceName: r.source_label || 'Custom', sourceType: r.source === 'custom' ? 'homebrew' : 'import', editable: 'item',
  }));
}

/** Every entry this viewer may see: module entries first (in the world's order), then the world's own spells and items. */
export function entries(db: DB, worldId: string, v: Viewer): Entry[] {
  const mods = moduleEntries(db, worldId);
  const moduleSpells = new Set(mods.filter((e) => e.kind === 'spell').map((e) => nameKey(e.name)));
  const own = [...spellEntries(db, worldId, v, moduleSpells), ...itemEntries(db, worldId, v)];
  return [...mods, ...own];
}

/** `type` may list several types with commas (species,trait). */
export interface Query { q?: string; kind?: string; type?: string; source?: string; sourceType?: string; text?: boolean; limit?: number; offset?: number }

const matchesKind = (e: Entry, kind?: string) => {
  if (!kind) return true;
  if (kind === 'weapon' || kind === 'armor') return e.kind === 'item' && e.type === kind;
  if (kind === 'rule') return e.kind === 'rule' || e.kind === 'action';
  return e.kind === kind;
};

/** By name: exact, alias, prefix, contains; with `text`, also words in the summary. No words: A to Z. */
export function search(list: Entry[], q: Query): { total: number; entries: Entry[]; counts: Record<string, number> } {
  const types = q.type ? new Set(q.type.split(',').map((x) => x.trim()).filter(Boolean)) : null;
  const scoped = list.filter((e) => (!q.source || e.source === q.source) && (!q.sourceType || e.sourceType === q.sourceType) && (!types || types.has(e.type)));
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 500);
  const offset = Math.max(q.offset ?? 0, 0);
  const needle = (q.q ?? '').trim().toLowerCase();
  let found: Entry[];
  if (!needle) found = [...scoped].sort((a, b) => a.name.localeCompare(b.name));
  else {
    const scored: { e: Entry; s: number; i: number }[] = [];
    scoped.forEach((e, i) => {
      const n = e.name.toLowerCase();
      const al = e.aliases.map((a) => a.toLowerCase());
      let s = 0;
      if (n === needle) s = 100;
      else if (al.includes(needle)) s = 90;
      else if (n.startsWith(needle)) s = 70;
      else if (al.some((a) => a.startsWith(needle))) s = 60;
      else if (n.includes(needle)) s = 40;
      else if (al.some((a) => a.includes(needle))) s = 30;
      else if (q.text && (e.summary.toLowerCase().includes(needle) || e.type.toLowerCase().includes(needle))) s = 10;
      // The world's own (homebrew) entries rank a little above a book's entry of the same score: the GM made them for this table.
      if (s) scored.push({ e, s: s + (e.sourceType === 'homebrew' ? 0.5 : 0) - n.length / 1000, i });
    });
    scored.sort((a, b) => b.s - a.s || a.i - b.i);
    found = scored.map((x) => x.e);
  }
  // Counts per kind for the filter chips: what each kind would give for these words and this source.
  const counts: Record<string, number> = {};
  for (const e of found) for (const k of KINDS) if (matchesKind(e, k)) counts[k] = (counts[k] ?? 0) + 1;
  const pool = found.filter((e) => matchesKind(e, q.kind));
  return { total: pool.length, entries: pool.slice(offset, offset + limit), counts };
}

/** The sources this viewer sees entries from, plus (GM) every module the world could turn on, with on/off and order. */
export function sources(db: DB, worldId: string, v: Viewer): Source[] {
  const list = entries(db, worldId, v);
  const by = new Map<string, Source>();
  const w = worldModules(db, worldId);
  const on = new Set(w.enabled.map((m) => m.id));
  // Modules in the world's order, then the ones that are off (GM only: players see what the world uses).
  const mods = [...w.enabled, ...(v.gm ? available(db, worldId).filter((m) => !on.has(m.id)) : [])];
  for (const m of mods) by.set(m.id, { id: m.id, name: m.name, type: m.builtin ? 'core' : m.server ? 'book' : 'import', on: on.has(m.id), count: 0, counts: {}, ...(m.edition ? { edition: m.edition } : {}), ...(m.attribution ? { attribution: m.attribution } : {}) });
  for (const e of list) {
    let s = by.get(e.source);
    if (!s) { s = { id: e.source, name: e.sourceName, type: e.sourceType, on: true, count: 0, counts: {} }; by.set(e.source, s); }
    s.count++;
    s.counts[e.kind] = (s.counts[e.kind] ?? 0) + 1;
  }
  // An off module's size, from its own list (it has no entries in the merged one).
  for (const m of mods) {
    if (on.has(m.id)) continue;
    const s = by.get(m.id)!;
    s.count = m.terms;
    s.counts = m.counts ?? {};
    if (!m.counts) for (const t of moduleDoc(db, worldId, m.id)?.doc.terms ?? []) s.counts[t.kind] = (s.counts[t.kind] ?? 0) + 1;
  }
  return [...by.values()];
}

/** One entry in full: Markdown text, structured data, attribution. Null when this viewer may not read it. */
export function entry(db: DB, worldId: string, id: string, v: Viewer): (Entry & { text: string; data: unknown; attribution: string }) | null {
  const e = entries(db, worldId, v).find((x) => x.id === id);
  if (!e) return null;
  if (id.startsWith('spell:')) {
    const s = catalog(db, worldId).find((x) => x.id === id.slice(6))!;
    const facts = [`*${spellType(s.level, s.school)}${s.ritual ? ' (ritual)' : ''}*`, `**Casting time:** ${s.castingTime || '—'}`, `**Range:** ${s.range || '—'}`, `**Components:** ${[s.components.v && 'V', s.components.s && 'S', s.components.m && `M${s.material ? ` (${s.material})` : ''}`].filter(Boolean).join(', ') || '—'}`, `**Duration:** ${s.concentration ? 'Concentration, ' : ''}${s.duration || '—'}`, s.classes.length ? `**Classes:** ${s.classes.join(', ')}` : ''].filter(Boolean).join('  \n');
    return { ...e, text: `${facts}\n\n${s.text}`, data: { level: s.level, school: s.school, classes: s.classes, spellId: s.id, ...(v.gm ? { gmNotes: s.gmNotes } : {}) }, attribution: s.attribution };
  }
  if (id.startsWith('item:')) {
    const r = itemRows(db, worldId).find((x) => x.id === id.slice(5))!;
    const o = itemOut(r);
    const facts = [`*${[o.type, o.rarity !== 'mundane' ? o.rarity : '', o.attunement ? 'requires attunement' : ''].filter(Boolean).join(', ')}*`, o.costCp !== null ? `**Cost:** ${o.costCp % 100 === 0 ? `${o.costCp / 100} gp` : `${o.costCp} cp`}` : '', o.weight !== null ? `**Weight:** ${o.weight} lb.` : '', o.properties ? `**Properties:** ${o.properties}` : ''].filter(Boolean).join('  \n');
    return { ...e, text: `${facts}\n\n${o.description}`, data: { itemId: o.id, gmNotes: o.gmNotes, tags: o.tags }, attribution: o.attribution };
  }
  const t = worldModules(db, worldId).byRef.get(id)!;
  const m = worldModules(db, worldId).enabled.find((x) => x.id === t.moduleId);
  const full = { ...e, text: t.text, data: t.data ?? null, attribution: m?.attribution ?? '' };
  return v.gm ? full : playerCard(full, v.settings);
}

/** Entries named in a text (whole words, case aside), for highlights: only the world's own spells and items, since module terms are matched by the modules feature. */
export function ownNamesIn(db: DB, worldId: string, v: Viewer, text: string): { start: number; end: number; text: string; term: string; kind: string; source: 'compendium'; id: string }[] {
  const own = entries(db, worldId, v).filter((e) => e.id.startsWith('spell:') || e.id.startsWith('item:')).filter((e) => e.name.length >= 3);
  if (!own.length || !text) return [];
  const out: ReturnType<typeof ownNamesIn> = [];
  const lower = text.toLowerCase();
  const taken: [number, number][] = [];
  for (const e of [...own].sort((a, b) => b.name.length - a.name.length)) {
    const n = e.name.toLowerCase();
    let at = 0;
    while ((at = lower.indexOf(n, at)) >= 0) {
      const end = at + n.length;
      const before = at === 0 ? '' : lower[at - 1];
      const after = end >= lower.length ? '' : lower[end];
      const word = (c: string) => /[\p{L}\p{N}]/u.test(c);
      if (!word(before) && !word(after) && !taken.some(([a, b]) => at < b && end > a)) {
        out.push({ start: at, end, text: text.slice(at, end), term: e.name, kind: e.kind, source: 'compendium', id: e.id });
        taken.push([at, end]);
      }
      at = end;
      if (out.length > 200) return out;
    }
  }
  return out;
}
