// The leak guard. Every rule about who may see what lives here, so it can be
// read and tested in one place. Two ideas:
//
// 1. Visibility is checked on the server for every record. Unknown or
//    missing visibility is treated as GM-only (fail closed).
// 2. Player copies of library pages are computed when a page is written,
//    not when it is read. Players are only ever served that copy, and the
//    party search index is built from it, so GM text cannot reach a player
//    through search, lore, relations or an AI answer built on them.
import type { FM, FMValue } from './frontmatter.ts';
import { type Audience, AUDIENCE_MAX, RANK, calloutVariantLevel, headingNamedLevel, headingWords, keyLevel, levelOfWord, maxLevel } from './levels.ts';

export type Role = 'gm' | 'player' | 'guest';
export type Visibility = 'gm' | 'party' | 'me';

export interface Viewer {
  accountId: string;
  role: Role;
  /**
   * Set for a GM whose request comes from a model (header X-Alexandria-Caller:
   * model, or an in-process caller that feeds one): `ai` is served the AI copy,
   * which never has classified content. `broker` is the information broker's
   * copy. Players ignore it. Spoofing it can only show less.
   */
  audience?: 'ai' | 'broker';
}

/** Which copy of a page a viewer is served: players the player copy, a GM the full copy, unless a model (or the broker) is asking for them. */
export function audienceOf(v: Viewer): Audience {
  if (v.role !== 'gm') return 'player';
  return v.audience === 'ai' ? 'ai' : v.audience === 'broker' ? 'broker' : 'gm';
}

export function normVisibility(v: unknown): Visibility {
  if (v === 'party' || v === 'players' || v === 'public' || v === 'shared') return 'party';
  if (v === 'me' || v === 'private') return 'me';
  return 'gm';
}

/**
 * gm    - the GMs of the world, plus the record's owner
 * party - every member of the world
 * me    - only the owner (a player's "only me" notes are hidden from the GM too)
 */
export function canSee(viewer: Viewer, visibility: string, ownerId?: string | null): boolean {
  const v = normVisibility(visibility);
  const isOwner = !!ownerId && ownerId === viewer.accountId;
  if (v === 'me') return isOwner;
  if (v === 'party') return true;
  return isOwner || viewer.role === 'gm';
}

/** Frontmatter an audience may read: keys above its level (secret:, gm_*, broker_*, classified_* ...) are removed, and `visibility` never goes out. */
export function frontmatterFor(fm: FM, audience: Audience): FM {
  if (audience === 'gm') return fm;
  const max = AUDIENCE_MAX[audience];
  const out: FM = {};
  for (const [k, v] of Object.entries(fm)) {
    if (RANK[keyLevel(k)] > max || k === 'visibility') continue;
    out[k] = stripNested(v, max);
  }
  return out;
}

/** Frontmatter with every GM-only key removed (secret:, dm_*, gm_* ...). The player copy. */
export const playerFrontmatter = (fm: FM): FM => frontmatterFor(fm, 'player');

function stripNested(v: FMValue, max: number): FMValue {
  if (Array.isArray(v)) return v.map((x) => stripNested(x, max));
  if (v && typeof v === 'object') {
    const o: { [k: string]: FMValue } = {};
    for (const [k, x] of Object.entries(v)) if (RANK[keyLevel(k)] <= max) o[k] = stripNested(x, max);
    return o;
  }
  return v;
}

const GM_HEADING = /\((dm|gm)( only)?\)|\[(dm|gm)\]|\b(dm|gm) only\b|^(secrets?|dm notes?|gm notes?|dm|gm)$/i;

/**
 * Cut out <!-- name --> ... <!-- /name --> regions, however they are nested. A marker may say more ("gm note", "gm: the
 * lich"): with its own closing marker it opens a region, without one only the comment itself goes. A plain marker that is
 * never closed hides the rest of the page.
 */
function cutRegions(s: string, names: string): string {
  const same = (n: string) => (n === 'dm' ? 'gm' : n.replace(/^secrets$/, 'secret'));
  const marks = [...s.matchAll(new RegExp(`<!--\\s*(/?)\\s*(${names})(?![a-z0-9])((?:(?!-->)[\\s\\S])*)-->`, 'gi'))]
    .map((m) => ({ at: m.index!, end: m.index! + m[0].length, close: !!m[1], name: same(m[2].toLowerCase()), plain: /^[\s_-]*((only|notes?)\b)?\s*:?\s*$/i.test(m[3]) }));
  let out = '';
  let from = 0;
  const open: string[] = [];
  marks.forEach((m, i) => {
    if (m.close) {
      if (!open.length) { out += s.slice(from, m.at); from = m.end; return; }
      // Closing an outer region closes what was left open inside it; a close that names another level ends the newest one.
      const k = open.lastIndexOf(m.name);
      open.length = k >= 0 ? k : open.length - 1;
      if (!open.length) from = m.end;
      return;
    }
    if (!open.length) out += s.slice(from, m.at);
    if (m.plain || marks.slice(i + 1).some((x) => x.close && x.name === m.name)) open.push(m.name);
    else if (!open.length) from = m.end;
  });
  return open.length ? out : out + s.slice(from);
}

/** The lines that open and close each code fence (a fence ends at the same mark, at least as long). One that never ends is not a fence here, so it can't hide a GM heading after it. */
function fencedLines(lines: string[]): boolean[] {
  const inside = lines.map(() => false);
  for (let i = 0; i < lines.length; i++) {
    const o = /^\s*(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (!o || (o[1][0] === '`' && o[2].includes('`'))) continue;
    const shut = new RegExp(`^\\s*\\${o[1][0]}{${o[1].length},}\\s*$`);
    const end = lines.findIndex((l, j) => j > i && shut.test(l));
    if (end < 0) continue;
    for (let j = i; j <= end; j++) inside[j] = true;
    i = end;
  }
  return inside;
}

/**
 * Remove the parts of a Markdown body an audience may not read (the player
 * copy unless told otherwise):
 * - Obsidian comments %% ... %% (GM level)
 * - <!-- dm --> ... <!-- /dm --> (also gm, secret), <!-- broker --> ... <!-- /broker -->
 *   and <!-- classified --> ... <!-- /classified -->
 * - callouts that start with > [!secret], > [!dm], > [!gm], > [!broker] or
 *   > [!classified], and callouts or toggles titled Broker or Classified
 * - any heading marked (GM), [GM], "GM only", or titled Secrets / GM notes /
 *   Broker / Classified, together with everything under it until the next
 *   heading of the same or a higher level
 * Regions may be nested. A marker that is never closed (a comment's %% too)
 * hides the rest of the page rather than leaking it. Parts at a level the audience may read are kept (the markers
 * of a region are dropped). The GM audience gets the text unchanged.
 */
export function redactMarkdown(body: string, audience: Audience = 'player'): string {
  if (audience === 'gm') return body;
  const max = AUDIENCE_MAX[audience];
  // Classified regions go first, and only a matching close ends one: no model or other reader ever sees them.
  let s = cutRegions(body, 'classified');
  if (max >= RANK.gm) {
    s = s.replace(/<!--\s*\/?\s*(dm|gm|secret)\s*-->/gi, '');
  } else {
    s = cutRegions(s, 'dm|gm|secrets?');
  }
  if (max >= RANK.broker) {
    s = s.replace(/<!--\s*\/?\s*broker\s*-->/gi, '');
  } else {
    s = cutRegions(s, 'broker');
  }
  // Obsidian comments are GM level: kept (unwrapped) for an audience that may read the GM level. After the regions, so a stray
  // %% can't swallow the marker that opens one; an unclosed comment runs to the end, as in Obsidian.
  s = max >= RANK.gm ? s.replace(/%%/g, '') : s.replace(/%%[\s\S]*?(?:%%|$)/g, '');

  const out: string[] = [];
  const lines = s.split(/\r?\n/);
  let skipLevel = 0;
  let inHiddenCallout = false;
  let lazy = false;
  const fenced = fencedLines(lines);
  const secretTitle = (raw: string) => { const t = headingWords(raw); return RANK[maxLevel(headingNamedLevel(t), GM_HEADING.test(t) ? 'gm' : null)] > max; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = fenced[i];
    const h = !fence ? /^ {0,3}(#{1,6})\s+(.*)$/.exec(line) : null;
    if (skipLevel) {
      if (h && h[1].length <= skipLevel) skipLevel = 0;
      else continue;
    }
    if (h && secretTitle(h[2])) {
      skipLevel = h[1].length;
      continue;
    }
    // A heading underlined with === or ---. Only starts a hidden part: the same dashes are a plain divider to most people, so they never end one.
    const under = !fence && !h && line.trim() && !/^\s*[>|]/.test(line) ? /^ {0,3}(=+|-+)\s*$/.exec(lines[i + 1] ?? '') : null;
    if (under && secretTitle(line)) {
      skipLevel = under[1][0] === '=' ? 1 : 2;
      continue;
    }
    if (inHiddenCallout) {
      if (/^\s*>/.test(line)) { lazy = /^[\s>]*[^\s>]/.test(line); continue; }
      // Markdown draws an unquoted line right under a callout's text inside the callout.
      if (lazy && line.trim() && !h && !fence && !/^\s*([-*+]\s|\d+[.)]\s|(\*\s*){3,}$|(-\s*){3,}$|(_\s*){3,}$)/.test(line)) continue;
      inHiddenCallout = false;
    }
    // A callout opener, however deeply quoted: > [!broker], > > [!classified], > [!expand] Broker
    const c = /^\s*(?:>\s*)+\[!([^\]]+)\][+-]?[ \t]*(.*)$/.exec(line);
    if (c && RANK[maxLevel(calloutVariantLevel(c[1]), levelOfWord(c[2]))] > max) {
      inHiddenCallout = true;
      lazy = true;
      continue;
    }
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/**
 * Replace wiki links to GM-only pages so players don't learn those pages'
 * names (`also` finds them by another name, an alias or a path): [[Hidden Cult]] -> (hidden), [[Hidden Cult|the cult]] -> the cult.
 */
export function scrubHiddenLinks(text: string, hidden: Set<string>, also?: (target: string) => boolean): string {
  if (!hidden.size && !also) return text;
  return text.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (m, target: string, label?: string) => {
    if (!hidden.has(target.trim().toLowerCase()) && !also?.(target.trim())) return m;
    return label && label.trim().toLowerCase() !== target.trim().toLowerCase() ? label : '(hidden)';
  });
}

export function scrubHiddenValues<T>(v: T, hidden: Set<string>, also?: (target: string) => boolean): T {
  if (typeof v === 'string') return scrubHiddenLinks(v, hidden, also) as T;
  if (Array.isArray(v)) return v.map((x) => scrubHiddenValues(x, hidden, also)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubHiddenValues(x, hidden, also)])) as T;
  return v;
}

/**
 * Phrases that suggest GM-only text written as plain prose ("The secret:",
 * "GM note:") rather than in a secret block. The leak guard cannot know such
 * text is secret, so shared pages containing it are listed for the GM.
 */
const SECRET_HINT = /\b(dm|gm)[ -]?(only|notes?|brief)\b|\bthe secret\b|\bsecret(ly)?:|\bplayers? (don't|do not|must not) know\b|\bhidden from (the )?players?\b/i;

export function secretHints(body: string): string[] {
  const out: string[] = [];
  body.split('\n').forEach((line, i) => {
    if (SECRET_HINT.test(line)) out.push(`line ${i + 1}`);
  });
  return out;
}

/** Player copy of a page, or null when the page is not shared with the party. */
export function playerCopy(visibility: string, fm: FM, body: string): { fm: FM; body: string } | null {
  return copyOfMarkdown(visibility, 'player', fm, body);
}

/**
 * The Markdown copy of a page for an audience, or null when the page's level
 * is above what the audience may read (a classified page has no AI copy, a gm
 * page no broker or player copy). Only `party` pages are shared with players.
 */
export function copyOfMarkdown(level: string, audience: Audience, fm: FM, body: string): { fm: FM; body: string } | null {
  if (!levelAllows(level, audience)) return null;
  return { fm: frontmatterFor(fm, audience), body: redactMarkdown(body, audience) };
}

/** May this audience read a page of this level? Unknown levels count as gm. */
export function levelAllows(level: string, audience: Audience): boolean {
  const l = level === 'party' || level === 'broker' || level === 'classified' ? level : 'gm';
  return RANK[l] <= AUDIENCE_MAX[audience];
}

export interface WorldSettings {
  trackWeight: boolean;
  /** 'gsc', 'all', 'gold', or a list like 'pp,gp,sp,cp' (core/money.ts coinList). */
  coins: string;
  partyPurse: boolean;
  gmEditsInventory: boolean;
  monsterHealth: 'none' | 'words' | 'bar' | 'exact';
  initiativeVisible: boolean;
  mapPins: boolean;
  mapDraw: boolean;
  mapStops: boolean;
  whiteboardWipe: 'gm' | 'all';
  messageDays: number | null;
  captions: boolean;
  rules: string;
  requestDefault: 'gm' | 'party';
  quickEventTimer: number | null;
  themeEffects: boolean;
  calendar: 'builtin' | 'off';
  /** Players' coin and item changes wait for the GM. */
  playerChangesNeedApproval: boolean;
  /** The GM must give a reason when changing someone else's items. */
  gmChangeReason: boolean;
  brokerEnabled: boolean;
  /** Who pays the information broker: the asker, or the party pouch. */
  brokerPayer: 'self' | 'party';
  /** Players may choose to pay the broker from the party pouch. */
  brokerPartyPay: boolean;
  /** Players may give each other coin and items (and move party things) without asking the GM. */
  playerTransfers: boolean;
}

export const DEFAULT_SETTINGS: WorldSettings = {
  trackWeight: false,
  coins: 'gsc',
  partyPurse: true,
  gmEditsInventory: true,
  monsterHealth: 'words',
  initiativeVisible: true,
  mapPins: true,
  mapDraw: true,
  mapStops: true,
  whiteboardWipe: 'gm',
  messageDays: 14,
  captions: true,
  rules: 'dnd55',
  requestDefault: 'gm',
  quickEventTimer: 20,
  themeEffects: true,
  calendar: 'builtin',
  playerChangesNeedApproval: true,
  gmChangeReason: true,
  brokerEnabled: true,
  brokerPayer: 'self',
  brokerPartyPay: true,
  playerTransfers: true,
};

// Settings added by features (src/features/*), with their validation.
import type { SettingSpec } from '../features/types.ts';
import { cleanCoins } from './money.ts';
const FEATURE_SPECS: Record<string, SettingSpec> = {};

/** Settings that moved from an addon to the Base System: an older package of the addon still declares them. */
const MOVED = new Set(['shopWorldPricePct']);

/** Called by the feature registry at load: adds a feature's settings and their defaults. */
export function registerSettings(featureId: string, specs: Record<string, SettingSpec>) {
  for (const [k, spec] of Object.entries(specs)) {
    if (MOVED.has(k) && k in FEATURE_SPECS) continue;
    if (k in DEFAULT_SETTINGS || k in FEATURE_SPECS) throw new Error(`Feature ${featureId}: setting ${k} already exists`);
    FEATURE_SPECS[k] = spec;
    (DEFAULT_SETTINGS as any)[k] = spec.default;
  }
}

/** A feature's setting from a world's settings (they are not in the WorldSettings type). */
export function featureSetting<T = unknown>(s: WorldSettings, key: string): T {
  const v = (s as any)[key];
  return (v === undefined ? FEATURE_SPECS[key]?.default : v) as T;
}

function checkFeatureSetting(k: string, spec: SettingSpec, v: unknown) {
  switch (spec.type) {
    case 'boolean': if (typeof v !== 'boolean') throw new Error(`${k} must be true or false`); return;
    case 'enum': if (typeof v !== 'string' || !spec.values.includes(v)) throw new Error(`${k} must be one of ${spec.values.join(', ')}`); return;
    case 'int':
      if (v === null && spec.nullable) return;
      if (!Number.isInteger(v) || (spec.min !== undefined && (v as number) < spec.min) || (spec.max !== undefined && (v as number) > spec.max)) throw new Error(`${k} must be a whole number${spec.min !== undefined ? ` from ${spec.min}` : ''}${spec.max !== undefined ? ` to ${spec.max}` : ''}`);
      return;
    case 'string': if (typeof v !== 'string' || v.length > (spec.max ?? 200)) throw new Error(`${k} must be text up to ${spec.max ?? 200} characters`); return;
    case 'json':
      if (JSON.stringify(v ?? null).length > 20_000) throw new Error(`${k} is too large`);
      spec.validate?.(v);
  }
}

/** Settings only the GM reads: where the WorldLore folder lives and what the GM's agent may do without asking. */
const GM_ONLY_SETTINGS = ['worldLore', 'agentAutoApprove', 'agentAuto', 'agentName', 'encounterRewardCapCp'] as const;
/** The settings as a viewer may read them (a player, a guest or a model asking as one gets no GM-only key). */
export function settingsFor<T extends object>(s: T, role: string): Partial<T> {
  if (role === 'gm') return s;
  const out: Record<string, unknown> = { ...(s as Record<string, unknown>) };
  for (const k of GM_ONLY_SETTINGS) delete out[k];
  return out as Partial<T>;
}

/** Merge a settings patch, keeping only known keys with the right type. */
export function mergeSettings(cur: WorldSettings, patch: Record<string, unknown>): WorldSettings {
  const out: any = { ...cur };
  const enums: Record<string, readonly string[]> = {
    monsterHealth: ['none', 'words', 'bar', 'exact'],
    whiteboardWipe: ['gm', 'all'],
    requestDefault: ['gm', 'party'],
    calendar: ['builtin', 'off'],
    brokerPayer: ['self', 'party'],
  };
  for (const [k, v] of Object.entries(patch)) {
    if (FEATURE_SPECS[k]) { checkFeatureSetting(k, FEATURE_SPECS[k], v); out[k] = v; continue; }
    if (!(k in DEFAULT_SETTINGS)) throw new Error(`Unknown setting: ${k}`);
    if (k === 'coins') { out[k] = cleanCoins(v); continue; }
    const d = (DEFAULT_SETTINGS as any)[k];
    if (enums[k]) {
      if (typeof v !== 'string' || !enums[k].includes(v)) throw new Error(`${k} must be one of ${enums[k].join(', ')}`);
    } else if (k === 'messageDays' || k === 'quickEventTimer') {
      if (v !== null && !(Number.isInteger(v) && (v as number) > 0 && (v as number) <= 3650)) throw new Error(`${k} must be a positive whole number or null`);
    } else if (typeof d === 'boolean' && typeof v !== 'boolean') throw new Error(`${k} must be true or false`);
    else if (typeof d === 'string' && (typeof v !== 'string' || v.length > 40)) throw new Error(`${k} must be short text`);
    out[k] = v;
  }
  return out;
}

/** What players see of a monster's health, per the world setting. */
export function healthForPlayers(hp: number | null, max: number | null, mode: WorldSettings['monsterHealth']): string | null {
  if (mode === 'none' || hp === null || max === null || max <= 0) return null;
  if (mode === 'exact') return `${hp}/${max}`;
  const pct = Math.max(0, Math.min(1, hp / max));
  if (mode === 'bar') return String(Math.round(pct * 100));
  if (hp <= 0) return 'Down';
  if (pct <= 0.25) return 'Near death';
  if (pct <= 0.5) return 'Bloodied';
  if (pct < 1) return 'Hurt';
  return 'Unhurt';
}
