// The Compendium: one searchable list of every spell, weapon, item, monster
// and rule a world has, from the core rules, each add-on book, the world's
// mods and its own homebrew, with the source of each entry. Read-only here:
// books are switched on and off through /modules/enabled, and spells and
// items are made in the world spell list (/spells) and the item database
// (/shop/items), so each thing still has one home. See docs/COMPENDIUM.md.
import { Router, type Response } from 'express';
import type { Deps } from '../../app.ts';
import type { Feature } from '../types.ts';
import { HttpError, str } from '../../core/util.ts';
import { ctx, isGM, me, settings } from '../../routes/_shared.ts';
import { findMatches } from '../modules/match.ts';
import { playerCard } from '../modules/hide.ts';
import { KINDS, SCHEMA, entries, entry, ownNamesIn, search, setEntryVersion, sources, type Viewer } from './store.ts';

const intQ = (v: unknown, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : d; };
const word = (v: unknown, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  const W = (res: Response) => ctx(res).world.id;
  const V = (res: Response): Viewer => ({ gm: isGM(res), accountId: me(res), settings: settings(res) });

  r.get('/', (req, res) => {
    const kind = word(req.query.kind, 20);
    if (kind && !(KINDS as readonly string[]).includes(kind)) throw new HttpError(400, `kind must be one of ${KINDS.join(', ')}`);
    // Players search the cards they may read, so a monster's AC or CR is not in the answer and can't be searched for.
    const v = V(res);
    const list = entries(d.db, W(res), v);
    const out = search(v.gm ? list : list.map((e) => playerCard(e, v.settings)), {
      q: word(req.query.q, 200), kind, type: word(req.query.type, 30), source: word(req.query.source), sourceType: word(req.query.sourceType, 20),
      text: req.query.text === '1' || req.query.text === 'true', limit: intQ(req.query.limit, 50), offset: intQ(req.query.offset, 0),
    });
    res.json(out);
  });

  r.get('/sources', (_req, res) => res.json({ sources: sources(d.db, W(res), V(res)), kinds: KINDS }));

  r.get('/entry/:id', (req, res) => {
    const e = entry(d.db, W(res), String(req.params.id), V(res));
    if (!e) throw new HttpError(404, 'Not in this world’s Compendium');
    res.json(e);
  });

  /** The GM's say on a version of an entry: 'main' shows it instead of the newest, 'allowed' lists it too, null hides it again. */
  r.put('/entry/:id/version', (req, res) => {
    if (!isGM(res)) throw new HttpError(403, 'Only the GM picks which version the world uses');
    const e = entries(d.db, W(res), V(res), { all: true }).find((x) => x.id === String(req.params.id));
    if (!e) throw new HttpError(404, 'Not in this world’s Compendium');
    const role = req.body?.role ?? null;
    if (role !== null && role !== 'main' && role !== 'allowed') throw new HttpError(400, "role must be 'main', 'allowed' or null");
    setEntryVersion(d.db, W(res), e, role);
    d.hub.emit(W(res), 'spells', {}, () => true);
    res.json(entry(d.db, W(res), e.id, V(res)));
  });

  // Highlights for a transcript or chat line: the modules' terms and library pages, plus the world's own spells and items.
  r.post('/match', (req, res) => {
    const text = str(req.body?.text, 'text', { max: 200_000, optional: true }) ?? '';
    const base = findMatches(d.db, W(res), ctx(res).viewer, text, { spoken: req.body?.spoken === true, list: req.body?.list === true });
    const own = ownNamesIn(d.db, W(res), V(res), text).filter((m) => !base.some((b) => m.start < b.end && m.end > b.start));
    res.json({ matches: [...base, ...own].sort((a, b) => a.start - b.start) });
  });

  return r;
}

const enc = encodeURIComponent;
const qs = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${enc(String(v))}`).join('&');

const feature: Feature = {
  id: 'compendium',
  worldMount: 'compendium',
  worldRoutes: routes,
  schema: SCHEMA,
  mcpTools: [
    {
      name: 'search_compendium',
      description: "Search the world's Compendium: every spell, weapon, armor, item, monster, rule and condition the world has, from the core rules, each add-on book the GM turned on, the world's mods and house rules, and its own homebrew spells and items. Returns each entry's id, name, kind, type (weapon, Level 3 Evocation ...), source and a summary. Use read_compendium_entry with the id for the full text. Players get only what they may see.",
      props: {
        query: { type: 'string', description: 'Words in the name (empty lists A to Z)' },
        kind: { type: 'string', enum: [...KINDS], description: 'Only this kind; weapon and armor are items of that type' },
        source: { type: 'string', description: 'Only one source, by the id a result gave (e.g. dnd-2024, tob, spells:homebrew)' },
        homebrew: { type: 'boolean', description: 'Only what was made in this world' },
        text: { type: 'boolean', description: 'Also match words in the summary, not only the name' },
        limit: { type: 'number', description: 'At most this many (default 10)' },
      },
      call: (a) => ({ method: 'GET', path: `/compendium?${qs({ q: a.query, kind: a.kind, source: a.source, sourceType: a.homebrew ? 'homebrew' : undefined, text: a.text ? 1 : undefined, limit: a.limit ?? 10 })}` }),
    },
    {
      name: 'read_compendium_entry',
      description: 'Read one Compendium entry in full (Markdown text, structured data such as a statblock, its source and attribution) by the id search_compendium returned. One version of each name is in use (the newest book unless the GM picked another); `alternatives` lists the other versions, not in use unless the GM allows them.',
      props: { id: { type: 'string', description: 'Entry id, like dnd-2024:spell-fireball or spell:w:abc' } },
      required: ['id'],
      call: (a) => ({ method: 'GET', path: `/compendium/entry/${enc(String(a.id ?? ''))}` }),
    },
  ],
};
export default feature;
