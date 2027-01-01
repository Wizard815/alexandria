// Four secrecy levels for world content. Every rule about them lives here.
//
//   level        players  broker (may sell it)  any AI / model context  the GM in the app
//   party        yes      yes                   yes                     yes
//   broker       no       yes                   yes                     yes
//   gm           no       no                    yes                     yes
//   classified   no       no                    NO, never               yes (clearly marked)
//
// A page has a level (pages.visibility) and blocks, property groups and
// frontmatter keys inside it can carry a higher one. The most secret level
// wins. Copies of a page are computed when it is written (core/library.ts):
//   player copy   party content only                (player_* columns)
//   broker copy   party + broker content            (broker_* columns)
//   AI copy       everything except classified      (ai_* columns)
//   GM copy       everything                        (the plain columns)
// Anything unknown or unparseable is `gm`: it fails closed.
//
// This file is also the contract other features build on: `Level`,
// `pageLevel`, `copyFor` and the small helpers below.
import type { FM } from './frontmatter.ts';
import type { Block, Inline, PropertyGroup } from '../intake/model.ts';

export type Level = 'party' | 'broker' | 'gm' | 'classified';
export type Audience = 'player' | 'broker' | 'ai' | 'gm';

export const LEVELS: readonly Level[] = ['party', 'broker', 'gm', 'classified'];
export const AUDIENCES: readonly Audience[] = ['player', 'broker', 'ai', 'gm'];
export const RANK: Record<Level, number> = { party: 0, broker: 1, gm: 2, classified: 3 };
/** The highest level rank each audience may read. */
export const AUDIENCE_MAX: Record<Audience, number> = { player: 0, broker: 1, ai: 2, gm: 3 };

/** The request header every model-facing caller sends; the library serves the AI copy when it is there. */
export const CALLER_HEADER = 'x-alexandria-caller';
export const CALLER_MODEL = 'model';

export const maxLevel = (...ls: (Level | null | undefined)[]): Level => ls.reduce<Level>((a, b) => (b && RANK[b] > RANK[a] ? b : a), 'party');
export const canSeeLevel = (level: Level, audience: Audience): boolean => RANK[level] <= AUDIENCE_MAX[audience];
/** True when the level may be shown to the audience (unknown levels never are, except to the GM). */
export const levelOk = (level: unknown, audience: Audience): boolean => (isLevel(level) ? canSeeLevel(level, audience) : audience === 'gm');
export const isLevel = (v: unknown): v is Level => v === 'party' || v === 'broker' || v === 'gm' || v === 'classified';

/** A level from a stored or typed value. Anything unknown is `gm`. */
export function normLevel(v: unknown): Level {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (s === 'party' || s === 'players' || s === 'public' || s === 'shared') return 'party';
  if (s === 'broker') return 'broker';
  if (s === 'classified') return 'classified';
  return 'gm';
}

/**
 * The level a page has for ONE account whose own per-user source key sees it
 * (features/sourcekeys). A source that marks a page private says `gm`; an
 * account whose verified per-user key can read that page may open its player
 * copy. Only the source's own marking is lifted: `markerLevel` (broker and
 * classified tags and levels; secret blocks and GM fact groups are cut from
 * the copy anyway) is never lowered, a source set to `gm` or `party` is not
 * touched, and anything unknown stays as stored. Fails closed.
 */
export function levelForAccountKey(p: { visibility?: unknown; sourceLevel?: unknown; markerLevel?: unknown; audience?: unknown }, keySees: boolean): Level {
  const stored = normLevel(p.visibility);
  if (!keySees || p.audience !== 'auto' || stored !== 'gm') return stored;
  if (p.sourceLevel !== 'gm' || !isLevel(p.markerLevel)) return stored;
  return RANK[p.markerLevel] < RANK[stored] ? p.markerLevel : stored;
}

const tagName = (t: unknown) => String(t ?? '').trim().replace(/^#/, '').trim().toLowerCase();

/** The level named by tags: `classified` beats `broker`. */
export function tagLevel(tags: unknown): Level {
  const list = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(/[,\s]+/) : [];
  let out: Level = 'party';
  for (const t of list) {
    const n = tagName(t);
    if (n === 'classified') return 'classified';
    if (n === 'broker') out = 'broker';
  }
  return out;
}

export interface PageLevelInput {
  /** The page's own visibility (party, broker, gm, classified; anything else is gm). Missing means gm. */
  visibility?: unknown;
  tags?: unknown;
  frontmatter?: FM | Record<string, unknown> | null;
  /** A level a source worked out for the page (for example from a private tag). */
  level?: Level | null;
}

/** The level of a page: its visibility, raised by tags (`broker`, `classified`) and frontmatter tags. The most secret wins. */
export function pageLevel(p: PageLevelInput): Level {
  const fm = (p.frontmatter ?? {}) as Record<string, unknown>;
  return maxLevel(normLevel(p.visibility), tagLevel(p.tags), tagLevel(fm.tags ?? fm.tag), p.level ?? null);
}

// ---- words that name a level ---------------------------------------------------

const WORD = /^(broker|classified)\b/i;
/** "Broker:", "CLASSIFIED -" or a title that starts with the level word. */
export function levelOfWord(text: string): Level | null {
  const m = WORD.exec(String(text ?? '').trim());
  return m ? (m[1].toLowerCase() as Level) : null;
}

const NAMED_HEADING = /^(broker|classified)( notes?| only| info(rmation)?)?$|\((broker|classified)( only)?\)|\[(broker|classified)\]|\b(broker|classified) only\b|^(broker|classified)\s*[—–:-]/i;
const NAMED_HEADING_WORD = /(broker|classified)/i;
/** A heading's words without what Markdown or a hurried GM adds: bold marks, closing #s, a trailing colon. */
export const headingWords = (text: unknown): string => String(text ?? '').trim().replace(/\s+#+$/, '').replace(/[*_`~]+/g, (m) => (m === '_' ? m : '')).replace(/\s*:\s*$/, '').trim();

/** The level a heading names ("Broker", "Classified notes", "(classified)"), or null. */
export function headingNamedLevel(text: string): Level | null {
  const t = headingWords(text);
  if (!NAMED_HEADING.test(t)) return null;
  const m = NAMED_HEADING_WORD.exec(t);
  return m ? (m[1].toLowerCase() as Level) : null;
}

const GM_CALLOUTS = new Set(['secret', 'dm', 'gm', 'gm-only', 'dm-only', 'private']);
export function calloutVariantLevel(variant: string): Level {
  // "secret|wide" (an Obsidian size), "gm_only", "gm note" and "secrets" mean what they say.
  const v = String(variant ?? '').split('|')[0].trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/-notes?$/, '').replace(/^secrets$/, 'secret');
  if (/^classified([-_ ]only)?$/.test(v)) return 'classified';
  if (/^broker([-_ ]only)?$/.test(v)) return 'broker';
  if (GM_CALLOUTS.has(v)) return 'gm';
  return 'party';
}

const inlineText = (c: Inline[] | undefined) => (c ?? []).map((x) => x.text ?? x.mention?.text ?? x.mention?.name ?? '').join('');

/** A group's level: an explicit one, `gm: true`, or a title like "Broker" or "Classified". */
export function groupLevel(g: PropertyGroup): Level {
  const t = g.title?.trim() ?? '';
  const named = levelOfWord(t);
  const gmTitle = /^(secret|secrets|dm|dm[ _-].*|gm|gm[ _-].*|private|hidden)$/i.test(t);
  return maxLevel(g.level && isLevel(g.level) ? g.level : null, (g.gm || (g as any).dm) ? 'gm' : null, gmTitle ? 'gm' : null, named);
}

/** A property row or frontmatter key's level: `broker_price` is broker, `classified_x` classified, `gm_notes` gm. */
export function keyLevel(key: string): Level {
  const k = String(key ?? '').trim();
  if (/^classified([ _-].*)?$/i.test(k)) return 'classified';
  if (/^broker([ _-].*)?$/i.test(k)) return 'broker';
  if (/^(secret|secrets|dm|dm[ _-].*|gm|gm[ _-].*|private|hidden)$/i.test(k)) return 'gm';
  return 'party';
}

/** The level a block carries on its own (not counting a heading section it sits in or its children). */
export function blockLevel(b: Block): Level {
  switch (b.kind) {
    case 'secret': return isLevel((b as any).level) ? (b as any).level : 'gm';
    case 'unsupported': return 'gm';
    case 'callout': return maxLevel(calloutVariantLevel(b.variant), levelOfWord(inlineText(b.title)));
    case 'toggle': return levelOfWord(inlineText(b.title)) ?? 'party';
    default: return 'party';
  }
}

/** The level a heading starts a section at: Broker / Classified, or the older GM headings. */
export function headingLevel(b: Block, gmHeading: RegExp): Level {
  if (b.kind !== 'heading') return 'party';
  const t = headingWords(inlineText(b.content));
  return maxLevel(headingNamedLevel(t), gmHeading.test(t) ? 'gm' : null);
}

// ---- reading a stored copy -----------------------------------------------------

/** A page as stored (the `pages` columns). Any subset works; missing columns are treated as "no copy". */
export interface PageRow {
  visibility?: string | null;
  origin?: string | null;
  frontmatter?: string | null;
  body?: string | null;
  blocks?: string | null;
  properties?: string | null;
  player_frontmatter?: string | null;
  player_body?: string | null;
  player_blocks?: string | null;
  player_properties?: string | null;
  broker_frontmatter?: string | null;
  broker_body?: string | null;
  broker_blocks?: string | null;
  broker_properties?: string | null;
  ai_frontmatter?: string | null;
  ai_body?: string | null;
  ai_blocks?: string | null;
  ai_properties?: string | null;
}

export interface PageCopy {
  audience: Audience;
  blocks: Block[];
  markdown: string;
  properties: PropertyGroup[];
  frontmatter: FM;
}

const parse = <T,>(s: string | null | undefined, fallback: T): T => {
  if (s === null || s === undefined || s === '') return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};

/** The column prefix of each audience's copy ('' is the GM copy). */
const PREFIX: Record<Audience, string> = { player: 'player_', broker: 'broker_', ai: 'ai_', gm: '' };

/**
 * The stored copy of a page for one audience: blocks, markdown, sidebar
 * properties and frontmatter. Null when the audience has no copy (a page
 * above its level has none). The GM copy is always there. Never computes
 * anything: copies are built when a page is saved.
 */
export function copyFor(page: PageRow, audience: Audience): PageCopy | null {
  const p = PREFIX[audience];
  const row = page as Record<string, string | null | undefined>;
  const body = row[`${p}body`];
  if (audience !== 'gm' && (body === null || body === undefined)) return null;
  return {
    audience,
    blocks: parse<Block[]>(row[`${p}blocks`], []),
    markdown: body ?? '',
    properties: parse<PropertyGroup[]>(row[`${p}properties`], []),
    frontmatter: parse<FM>(row[`${p}frontmatter`], {}),
  };
}

// ---- text checks ---------------------------------------------------------------

/** The page text (blocks, properties, frontmatter, body) a stored row has for the GM but not in its AI copy: what no model may see. */
export function classifiedOnly(page: PageRow): boolean {
  return normLevel(page.visibility) === 'classified';
}

/**
 * A last check for text about to go to a model: true when no run of eight
 * words in it appears in `classifiedGrams` (see classifiedGrams in
 * core/library.ts). Fails closed on a missing set.
 */
export function isModelSafe(text: string, classifiedGrams: Set<string> | null | undefined, n = 8): boolean {
  if (!classifiedGrams) return false;
  return classifiedMatch(text, classifiedGrams, n) === null;
}

/** Web addresses are left out: a bare URL in the GM copy and the same URL rendered as a Markdown link in the AI copy must not look like different text. */
const URLS = /\bhttps?:\/\/[^\s)\]*<>]+/gi;
// Links are left out too. "(hidden)" is the placeholder for a link the reader may not follow, or one whose page was not known yet
// when the GM copy was written; the AI copy has the page's name there ([[Sapporo]]). Neither holds a secret (a page name is a
// few words, a run here is eight), but counted as words they made the GM copy differ from the AI copy, so a player copy with the
// same run ("Hokkaido: (hidden), (hidden), ...") looked like it repeated classified text and was never embedded.
const LINKS = /\[\[[^\]\n]*\]\]|\(hidden\)/gi;
const tokens = (text: string): string[] => String(text ?? '').replace(URLS, ' ').replace(LINKS, ' ').toLowerCase().replace(/[’]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [];

/** The first run of `n` words in `text` that `classifiedGrams` has, or null. */
export function classifiedMatch(text: string, classifiedGrams: Set<string>, n = 8): string | null {
  if (!classifiedGrams.size) return null;
  const w = tokens(text);
  for (let i = 0; i + n <= w.length; i++) {
    const g = w.slice(i, i + n).join(' ');
    if (classifiedGrams.has(g)) return g;
  }
  return null;
}

export const levelWords = (text: string, n = 8): Set<string> => {
  const w = tokens(text);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
};
