// Keyword matching: given text, find the rules terms and library pages it
// mentions, so the app can highlight them and show a card on hover.
//
// - The longest phrase wins, case-insensitively, on whole words only.
// - An index (phrase -> entry) is built per world and per kind of viewer
//   (GM, or everyone else) and reused until a module or a page changes.
// - Players only ever match pages that have a player copy (visibility
//   'party' and a computed player_body). A GM-only page's title or aliases
//   never enter the player index, so they cannot be highlighted or learned.
import { type DB, all, one } from '../../core/db.ts';
import { parseJson } from '../../core/util.ts';
import type { Viewer } from '../../core/policy.ts';
import { moduleVersion, worldModules } from './store.ts';

export interface Match {
  start: number;
  end: number;
  /** The matched text as written. */
  text: string;
  /** The canonical name of the term or page. */
  term: string;
  kind: string;
  source: 'module' | 'library';
  /** Module terms: `moduleId:termId`. Library: the page id. */
  id: string;
}

interface Entry { term: string; kind: string; source: 'module' | 'library'; id: string; /** A common one-word item name: only a capitalised match counts. */ weak?: boolean; /** A one-word rules term that is also plain English: capitalised and not opening a sentence. */ plain?: boolean }
interface Index { key: string; map: Map<string, Entry>; compact: Map<string, Entry>; maxWords: number }

const MAX_WORDS = 6;
const MAX_TEXT = 100_000;
const MAX_MATCHES = 2000;
const STOP = new Set(['the', 'and', 'for', 'you', 'are', 'but', 'not', 'any', 'all', 'one', 'can', 'its', 'has', 'was', 'who', 'how', 'now', 'may', 'use', 'new', 'old', 'out', 'off', 'our', 'his', 'her', 'she', 'him', 'let', 'say', 'too', 'two', 'yes', 'with', 'this', 'that', 'from', 'have', 'they', 'will', 'then', 'than', 'them', 'what', 'when', 'your', 'each', 'into', 'over', 'some', 'such', 'only', 'also', 'more', 'most', 'other', 'there', 'their', 'which', 'would', 'about', 'could', 'after', 'being']);

// Everyday words that are also gear in the rules ("bell", "pouch", "rope"): a plain mention in a sentence is not the item.
// They never light up as one word; the full item name ("Bag of Holding") or a longer alias still does.
const COMMON_ITEM_WORDS = new Set(['bell', 'pouch', 'bag', 'rope', 'torch', 'candle', 'lamp', 'lantern', 'ladder', 'bottle', 'basket', 'bucket', 'barrel', 'blanket', 'book', 'bedroll', 'case', 'chain', 'chest', 'clothes', 'flask', 'jug', 'hammer', 'mirror', 'oil', 'paper', 'parchment', 'pole', 'pot', 'ram', 'robes', 'sack', 'shovel', 'soap', 'spike', 'string', 'tent', 'vial', 'whistle', 'net', 'crowbar', 'lock', 'key', 'ink', 'pen', 'staff', 'shield', 'club', 'dagger', 'sword', 'arrow', 'bolt', 'sling', 'spear', 'rations', 'waterskin', 'tinderbox', 'map', 'scroll', 'wand', 'rod', 'ring', 'cloak', 'boots', 'gloves', 'belt', 'amulet', 'potion', 'bread', 'wine', 'ale']);

// Rules terms that are also everyday English ("fire", "cold", "light", "charm", "help"): said in passing they are not the
// spell or condition. A single word like these only lights up when it
// is capitalised in the middle of a sentence. The full name ("Fire Bolt", "Cure Wounds") always matches.
const COMMON_RULE_WORDS = new Set(['fire', 'cold', 'shield', 'light', 'darkness', 'charm', 'sleep', 'bless', 'curse', 'command', 'heal', 'healing', 'blind', 'blinded', 'deaf', 'prone', 'grapple', 'grappled', 'help', 'hide', 'search', 'ready', 'dodge', 'dash', 'attack', 'cast', 'move', 'rest', 'stable', 'fear', 'sleep', 'shatter', 'sanctuary', 'guidance', 'resistance', 'thunder', 'lightning', 'poison', 'poisoned', 'acid', 'force', 'radiant', 'necrotic', 'psychic', 'bane', 'blur', 'web', 'fly', 'haste', 'slow', 'silence', 'stinking', 'invisible', 'invisibility', 'detect', 'identify', 'message', 'mage', 'protection', 'smite', 'spare', 'true', 'vicious', 'flame', 'frost', 'ray', 'bolt', 'burst', 'wall', 'cloud', 'storm', 'wind', 'earth', 'water', 'stone', 'ice', 'sun', 'moon', 'star', 'shadow', 'spirit', 'beast', 'plant', 'animal', 'friends', 'enlarge', 'reduce', 'jump', 'knock', 'levitate', 'darkvision', 'advantage', 'disadvantage', 'surprised', 'frightened', 'charmed', 'restrained', 'stunned', 'incapacitated', 'paralyzed', 'petrified', 'exhaustion', 'concentration', 'reaction', 'bonus', 'action', 'actions']);

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’]*/gu;
const norm = (s: string) => s.toLowerCase().replace(/’/g, "'");

interface Tok { start: number; end: number; w: string }

function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(WORD)) {
    let w = norm(m[0]).replace(/^'+|'+$/g, '');
    let len = m[0].length;
    // "Velmira's" is the word Velmira; the 's stays outside the highlight.
    if (w.endsWith("'s") && w.length > 3) { w = w.slice(0, -2); len -= 2; }
    if (w) out.push({ start: m.index!, end: m.index! + len, w });
  }
  return out;
}

const keyOf = (phrase: string): { key: string; words: number } | null => {
  const t = tokens(phrase);
  if (!t.length || t.length > MAX_WORDS) return null;
  const key = t.map((x) => x.w).join(' ');
  if (key.length < 3 || /^[\d\s]+$/.test(key)) return null;
  if (t.length === 1 && STOP.has(key)) return null;
  return { key, words: t.length };
};

function build(key: string, add: (put: (phrase: string, e: Entry, opts?: { weak?: boolean }) => void) => void): Index {
  const map = new Map<string, Entry>();
  // The same names with the spaces taken out ("counterspell", "mistystep"): a speech model writes "counter spell".
  const compact = new Map<string, Entry>();
  let maxWords = 1;
  add((phrase, e) => {
    const k = keyOf(phrase);
    if (!k || map.has(k.key)) return;
    map.set(k.key, e);
    if (k.words > maxWords) maxWords = k.words;
    const c = k.key.replace(/[\s'’-]+/g, '');
    if (c.length >= 7 && !compact.has(c) && !e.weak && !e.plain) compact.set(c, e);
  });
  return { key, map, compact, maxWords };
}

const indexes = new WeakMap<DB, Map<string, Index>>();

/** Cheap fingerprint of a world's pages: changes on save, delete, and when player copies are rebuilt. */
function librarySig(db: DB, worldId: string): string {
  const r = one<any>(db, "SELECT count(*) AS n, max(updated_at) AS u, sum(player_body IS NOT NULL) AS p, sum(visibility = 'party') AS v, sum(visibility = 'classified') AS c, sum(length(title) + length(aliases)) AS l FROM pages WHERE world_id = ?", worldId);
  return `${r?.n ?? 0}|${r?.u ?? ''}|${r?.p ?? 0}|${r?.v ?? 0}|${r?.c ?? 0}|${r?.l ?? 0}`;
}

function indexFor(db: DB, worldId: string, viewer: Viewer): Index {
  const gm = viewer.role === 'gm';
  const model = gm && viewer.audience !== undefined;
  const mods = worldModules(db, worldId);
  const key = `${gm ? (model ? 'ai' : 'gm') : 'pl'}|${moduleVersion(db, worldId)}|${mods.version}|${librarySig(db, worldId)}`;
  const slot = `${worldId}|${gm ? (model ? 'ai' : 'gm') : 'pl'}`;
  const cache = indexes.get(db) ?? new Map<string, Index>();
  indexes.set(db, cache);
  const hit = cache.get(slot);
  if (hit && hit.key === key) return hit;
  const idx = build(key, (put) => {
    // The world's own pages come first: a campaign page beats a generic rule of the same name.
    const rows = gm
      ? all<any>(db, `SELECT id, title, kind, aliases FROM pages WHERE world_id = ? AND visibility IN ('gm', 'party', 'broker'${model ? '' : ", 'classified'"})`, worldId)
      : all<any>(db, "SELECT id, title, kind, aliases FROM pages WHERE world_id = ? AND visibility = 'party' AND player_body IS NOT NULL", worldId);
    for (const p of rows) {
      const e: Entry = { term: p.title, kind: p.kind || 'page', source: 'library', id: p.id };
      put(p.title, e);
      for (const a of parseJson<unknown[]>(p.aliases, [])) if (typeof a === 'string') put(a, e);
    }
    for (const t of mods.terms) {
      const one = tokens(t.term).length === 1;
      const e: Entry = { term: t.term, kind: t.kind, source: 'module', id: t.ref, ...(t.kind === 'item' && one ? { weak: true } : {}), ...(t.kind !== 'item' && one && COMMON_RULE_WORDS.has(keyOf(t.term)?.key ?? '') ? { plain: true } : {}) };
      // Plain verbs like "Dash" or "Help" would light up every sentence: those actions match by their longer aliases ("Dash action").
      const common = t.kind === 'action' && tokens(t.term).length === 1;
      if (!common) put(t.term, e);
      for (const a of t.aliases) put(a, e);
    }
  });
  cache.set(slot, idx);
  return idx;
}

/**
 * `spoken`: the text is a transcript. Conditions then match in lower case too ("he is grappled"): said at the table
 * they almost always mean the condition, and a speech model rarely capitalises them.
 */
/** `list`: the text is a list of names (the sheet's Character module), so a common one-word name (Dagger) counts too. */
export function findMatches(db: DB, worldId: string, viewer: Viewer, text: string, opts: { spoken?: boolean; list?: boolean } = {}): Match[] {
  const idx = indexFor(db, worldId, viewer);
  const t = tokens(text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text);
  const out: Match[] = [];
  for (let i = 0; i < t.length && out.length < MAX_MATCHES;) {
    let found = false;
    for (let n = Math.min(idx.maxWords, t.length - i); n >= 1; n--) {
      // Words must be separated by spaces or hyphens only, not punctuation.
      let ok = true;
      for (let j = i; j < i + n - 1; j++) if (!/^[\s\-–—]+$/.test(text.slice(t[j].end, t[j + 1].start))) { ok = false; break; }
      if (!ok) continue;
      const key = t.slice(i, i + n).map((x) => x.w).join(' ');
      const e = idx.map.get(key);
      if (e && e.weak && n === 1 && !opts.list && (COMMON_ITEM_WORDS.has(key) || !/^\p{Lu}/u.test(text.slice(t[i].start, t[i].end)))) continue;
      if (e && e.plain && n === 1 && !opts.list && !(opts.spoken && e.kind === 'condition')) {
        const first = text.slice(t[i].start, t[i].end);
        const before = text.slice(0, t[i].start).replace(/[\s"'“‘(\[]+$/, '');
        if (!/^\p{Lu}/u.test(first) || before === '' || /[.!?…:]$/.test(before)) continue;
      }
      if (e) {
        const start = t[i].start, end = t[i + n - 1].end;
        out.push({ start, end, text: text.slice(start, end), term: e.term, kind: e.kind, source: e.source, id: e.id });
        i += n;
        found = true;
        break;
      }
    }
    // Nothing by the words as written: the words run together ("counter spell" is Counterspell).
    if (!found) for (let n = Math.min(3, t.length - i); n >= 2; n--) {
      let ok = true;
      for (let j = i; j < i + n - 1; j++) if (!/^[\s\-–—]+$/.test(text.slice(t[j].end, t[j + 1].start))) { ok = false; break; }
      if (!ok) continue;
      const e = idx.compact.get(t.slice(i, i + n).map((x) => x.w.replace(/['’]/g, '')).join(''));
      if (!e) continue;
      const start = t[i].start, end = t[i + n - 1].end;
      out.push({ start, end, text: text.slice(start, end), term: e.term, kind: e.kind, source: e.source, id: e.id });
      i += n;
      found = true;
      break;
    }
    if (!found) i++;
  }
  return out;
}
