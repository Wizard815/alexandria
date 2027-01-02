// Hidden parts of a page given to one player (features/locks gives them; the library applies them here).
//
// A page every player reads can hold secret blocks (`> [!secret]`, a LegendKeeper secret) and hidden facts, which only the GM
// gets. The GM can give one of them to a player: that player's copy of the page then starts with it, and nobody else's does.
// The player can reveal it: then it is in the players' copy, for every player and guest, until it is hidden again.
//
// A part is found again after a sync or an edit by its source's own block id, else by its exact content, else (only where there
// are no ids) by its heading. When none fits, nobody is shown anything and the GM is told to choose again: fail closed.
import { createHash } from 'node:crypto';
import { type DB, all, run } from './db.ts';
import { blockLevel, groupLevel, headingLevel, maxLevel, normLevel, type Level } from './levels.ts';
import { type Block, type Inline, type PropertyGroup, blocksText } from '../intake/model.ts';
import { GM_HEADING, type IsHidden, blocksFor } from '../intake/player.ts';

export const PARTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS page_parts (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  block_id TEXT,
  print TEXT NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  revealed INTEGER NOT NULL DEFAULT 0,
  source_id TEXT,
  external_id TEXT,
  by_id TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS page_parts_page ON page_parts (page_id);
CREATE INDEX IF NOT EXISTS page_parts_world ON page_parts (world_id, account_id);
`;

export interface Part { key: string; blockId: string | null; print: string; heading: string; label: string; text: string; blocks: Block[]; /** It says itself that it is a note for the GM. */ gmNote: boolean; /** A box of facts: each block is one fact. */ facts: boolean }
export interface PartRow { id: string; page_id: string; account_id: string; block_id: string | null; print: string; heading: string; label: string; revealed: number }

const words = (c: Inline[] | undefined) => (c ?? []).map((x) => x.text ?? x.mention?.text ?? x.mention?.name ?? '').join('').trim();
const parse = <T,>(s: unknown, or: T): T => { try { return JSON.parse(String(s ?? '')) ?? or; } catch { return or; } };
const bare = (v: unknown): unknown => (Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'id').map(([k, x]) => [k, bare(x)])) : v);
const printOf = (v: unknown) => createHash('sha1').update(JSON.stringify(bare(v))).digest('hex');

/** "GM note (moved off the page): ..." labels a part for the GM; its player reads what follows. */
const LABEL = /^\s*gm note(?:\s*\([^)]*\))?\s*[:.–—-]?\s*/i;
function unlabel(blocks: Block[]): Block[] {
  const [first, ...rest] = blocks;
  if (first?.kind !== 'paragraph' && first?.kind !== 'heading') return blocks;
  let cut = LABEL.exec((first.content ?? []).map((x) => x.text ?? '').join(''))?.[0].length ?? 0;
  if (!cut) return blocks;
  const content: Inline[] = [];
  for (const x of first.content) {
    const n = Math.min(cut, x.text?.length ?? 0);
    cut -= n;
    if (x.mention || (x.text ?? '').length > n) content.push(n ? { ...x, text: x.text!.slice(n) } : x);
  }
  return content.length ? [{ ...first, content }, ...rest] : rest;
}

const opens = (b: Block | undefined) => (b?.kind === 'paragraph' || b?.kind === 'heading' ? words(b.content) : '');
/** A label on its first line, or any heading inside it, calls it the GM's own. */
const isGmNote = (raw: Block[]): boolean => {
  const heads = (list: Block[]): boolean => list.some((b) => (b.kind === 'heading' && GM_HEADING.test(words(b.content).replace(/:$/, ''))) || ('children' in b && Array.isArray(b.children) && heads(b.children as Block[])));
  return LABEL.test(opens(raw[0])) || GM_HEADING.test(opens(raw[0]).replace(/:$/, '')) || heads(raw);
};

/** Every hidden part of a page that can be given to a player: GM-level secret blocks and hidden facts. Never broker or classified ones. */
export function hiddenParts(pg: { visibility?: unknown; blocks?: unknown; properties?: unknown }): Part[] {
  const lvl = normLevel(pg.visibility as string);
  if (lvl === 'classified' || lvl === 'broker') return [];
  const out: Part[] = [];
  const add = (blockId: string | null, heading: string, raw: Block[], isFacts = false) => {
    const blocks = unlabel(raw);
    const text = blocksText(blocks).replace(/\s+/g, ' ').trim();
    const print = printOf(raw);
    const key = blockId ? `b:${blockId}` : `p:${print}`;
    if (!blocks.length || out.some((p) => p.key === key)) return;
    out.push({ key, blockId, print, heading, label: (heading || text || 'A picture').slice(0, 80), text: text.slice(0, 400), blocks, gmNote: GM_HEADING.test(heading) || isGmNote(raw), facts: isFacts });
  };
  const facts = (groups: PropertyGroup[]) => {
    for (const g of Array.isArray(groups) ? groups : []) {
      if (groupLevel(g) !== 'gm' || !g.rows?.length) continue;
      add(null, g.title ?? '', g.rows.map((r) => ({ kind: 'paragraph', content: [...(r.key ? [{ text: `${r.key}: `, bold: true } as Inline] : []), ...(r.value ?? [])] })), true);
    }
  };
  const walk = (list: Block[], above: Level | null) => {
    const sections: { depth: number; level: Level }[] = [];
    for (const b of Array.isArray(list) ? list : []) {
      if (b.kind === 'heading') {
        while (sections.length && sections[sections.length - 1].depth >= b.level) sections.pop();
        const l = headingLevel(b, GM_HEADING);
        if (l !== 'party') sections.push({ depth: b.level, level: l });
      }
      const around = maxLevel(above, ...sections.map((s) => s.level));
      const own = blockLevel(b);
      if (around === 'classified' || around === 'broker' || own === 'classified' || own === 'broker') continue;
      if (b.kind === 'secret') {
        const first = b.children?.[0];
        add(typeof b.id === 'string' && b.id ? b.id : null, first?.kind === 'heading' ? words(first.content) : '', b.children ?? []);
      }
      if (b.kind === 'infobox') facts(b.groups);
      if ('children' in b && Array.isArray(b.children)) walk(b.children, maxLevel(around, own));
    }
  };
  walk(parse<Block[]>(pg.blocks, []), null);
  facts(parse<PropertyGroup[]>(pg.properties, []));
  return out;
}

/** The part a row stands for, as the page is now; null when it can't be told for sure. */
export function partOf(row: PartRow, parts: Part[]): Part | null {
  const byId = row.block_id ? parts.find((p) => p.blockId === row.block_id) : undefined;
  if (byId) return byId;
  const same = parts.find((p) => p.print === row.print);
  if (same) return same;
  // Ids would have found it: a part with the same heading is then another part.
  const h = row.heading.trim().toLowerCase();
  if (!h || GM_HEADING.test(row.heading.trim())) return null;
  const named = parts.filter((p) => p.heading.trim().toLowerCase() === h);
  return named.length === 1 && !(row.block_id && named[0].blockId) ? named[0] : null;
}

export function partRows(db: DB, pageId: string, accountId?: string): PartRow[] {
  try { return all<PartRow>(db, `SELECT * FROM page_parts WHERE page_id = ? ${accountId ? 'AND account_id = ?' : ''} ORDER BY at, id`, pageId, ...(accountId ? [accountId] : [])); } catch { return []; }
}

/** After a page is saved: remember what its given parts look like now, so the next change finds them too. */
export function settleParts(db: DB, pageId: string, pg: { visibility?: unknown; blocks: unknown; properties?: unknown }): void {
  const rows = partRows(db, pageId);
  if (!rows.length) return;
  const parts = hiddenParts({ ...pg, visibility: 'gm' });
  for (const r of rows) {
    const p = partOf(r, parts);
    if (p && (p.blockId !== r.block_id || p.print !== r.print || p.heading !== r.heading || p.label !== r.label)) run(db, 'UPDATE page_parts SET block_id = ?, print = ?, heading = ?, label = ? WHERE id = ?', p.blockId, p.print, p.heading, p.label, r.id);
  }
}

/** A source's page that was deleted and came back under a new id keeps the parts given from it. */
export function relinkParts(db: DB, sourceId: string, externalId: string, pageId: string): void {
  try { run(db, 'UPDATE page_parts SET page_id = ? WHERE source_id = ? AND external_id = ? AND page_id <> ?', pageId, sourceId, externalId, pageId); } catch { /* not installed */ }
}

/** One part's words, as the player it is given to would read them. */
export function partText(p: Part, hidden: IsHidden): string {
  const b = shown(p, '', 'yours', hidden);
  return b && 'children' in b && Array.isArray(b.children) ? blocksText(b.children).trim() : '';
}

/** What a player reads of one part: everything in it but deeper secrets, and links to hidden pages lose their names. */
function shown(p: Part, title: string, variant: string, hidden: IsHidden): Block | null {
  const [first, ...rest] = p.blocks;
  // A first heading like "Secret" would hide the rest from any player: it is only the part's name here.
  const blocks = first?.kind === 'heading' ? [{ kind: 'paragraph', content: first.content.map((c) => ({ ...c, bold: true })) } as Block, ...rest] : p.blocks;
  // "Lineage: (hidden)" tells them there is something to hide: a fact that leads to a hidden page is left out.
  const children = blocksFor(blocks, 'player', hidden).filter((b) => !(p.facts && b.kind === 'paragraph' && b.content.some((x) => x.text === '(hidden)')));
  return children.length ? { kind: 'callout', variant, title: [{ text: title }], children } : null;
}

/** The parts of a page its players got to see: revealed to everyone, or this account's own. */
export function partBlocks(db: DB, pg: { id: string; visibility?: unknown; blocks?: unknown; properties?: unknown }, who: { revealed: true } | { accountId: string }, hidden: IsHidden): Block[] {
  const rows = partRows(db, pg.id, 'accountId' in who ? who.accountId : undefined).filter((r) => 'accountId' in who || r.revealed);
  if (!rows.length) return [];
  if ('accountId' in who) {
    try { if (!all(db, "SELECT 1 FROM members m JOIN pages p ON p.world_id = m.world_id WHERE p.id = ? AND m.account_id = ? AND m.role = 'player'", pg.id, who.accountId).length) return []; } catch { return []; }
  }
  const parts = hiddenParts(pg);
  const open = new Set('accountId' in who ? partRows(db, pg.id).filter((r) => r.revealed).map((r) => partOf(r, parts)?.key) : []);
  const done = new Set<string>();
  const out: Block[] = [];
  for (const r of rows) {
    const p = partOf(r, parts);
    if (!p || done.has(p.key) || open.has(p.key)) continue;
    done.add(p.key);
    const b = 'accountId' in who ? shown(p, 'Only you can see this', 'yours', hidden) : shown(p, 'Revealed', 'revealed', hidden);
    if (b) out.push(b);
  }
  return out;
}

/** The picture addresses in some blocks. */
export function picturesIn(blocks: Block[]): Set<string> {
  const out = new Set<string>();
  const walk = (l: Block[]) => { for (const b of l) { if (b.kind === 'image') out.add(b.url); if ('children' in b && Array.isArray(b.children)) walk(b.children); } };
  walk(blocks);
  return out;
}
