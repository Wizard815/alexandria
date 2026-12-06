// How players gain spells without the GM handing out each one, and how they
// bring spells in from elsewhere (docs/SPELLS.md, "Players gain and import
// spells"):
//
//   - spell picks: a number of free picks per level (and cantrips apart), up to
//     a level cap, from any spell or only the next open spell on the tree; a
//     pick is learned at once or starts a study with a head start (world setting);
//   - imports: spell names from the Character module (the 5e sheet import), a
//     pasted list (any other sheet) or a handwritten page Oracle read, matched
//     to the world's spells;
//   - player changes: off, sent to the GM to approve, or free; the GM can let
//     one player edit freely (spells_rights).
//
// This file is the pure part (settings, the pick budget, reading names from
// text) plus the two tables; the routes are in changes.ts.
import { type DB, all, one, run } from '../../core/db.ts';
import { now } from '../../core/util.ts';
import { nameKey } from './format.ts';

export const GAIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS spells_rights (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  free_edit INTEGER NOT NULL DEFAULT 0,
  bonus_picks INTEGER NOT NULL DEFAULT 0,
  bonus_cantrips INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id)
);
CREATE TABLE IF NOT EXISTS spells_changes (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  spells TEXT NOT NULL DEFAULT '[]',
  unmatched TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  applied INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT
);
CREATE INDEX IF NOT EXISTS spells_changes_world ON spells_changes(world_id, status);
CREATE TABLE IF NOT EXISTS spells_grants (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  cap INTEGER,
  pick_from TEXT NOT NULL DEFAULT 'any',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  spell_id TEXT,
  by_id TEXT,
  created_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS spells_grants_who ON spells_grants(world_id, account_id, status);
`;

// ---- free spells the GM bestows ---------------------------------------------------------------------------

/**
 * A free spell the GM gives one player, to spend on a spell of their choice: 'unlock' (learn instantly: learned
 * at once) or 'study' (start learning: the study starts at once, no gates, no materials). Optionally up to a
 * level (`cap`, else what they can cast) and only from their tree.
 */
export interface Grant { id: string; accountId: string; type: 'unlock' | 'study'; cap: number | null; from: 'any' | 'tree'; note: string; status: 'open' | 'used' | 'revoked'; spellId: string | null; createdAt: string; usedAt: string | null }
export const GRANT_TYPES = ['unlock', 'study'] as const;
export const grantOut = (r: any): Grant => ({ id: r.id, accountId: r.account_id, type: r.type, cap: r.cap ?? null, from: r.pick_from === 'tree' ? 'tree' : 'any', note: r.note ?? '', status: r.status, spellId: r.spell_id ?? null, createdAt: r.created_at, usedAt: r.used_at ?? null });

// ---- how many spells a character studies at once ----------------------------------------------------------

/** Studies open at once: proficiency + INT modifier (the default), + spellcasting modifier, a fixed number, or no limit. */
export interface StudyLimit { mode: 'off' | 'int' | 'casting' | 'fixed'; fixed: number }
export const DEFAULT_STUDY_LIMIT: StudyLimit = { mode: 'int', fixed: 2 };
export function checkStudyLimit(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('spellStudyLimit must be an object');
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== 'mode' && k !== 'fixed') throw new Error(`spellStudyLimit: unknown key ${k.slice(0, 30)}`);
  if (o.mode !== undefined && !['off', 'int', 'casting', 'fixed'].includes(String(o.mode))) throw new Error("spellStudyLimit.mode must be 'off', 'int', 'casting' or 'fixed'");
  if (o.fixed !== undefined && !intIn(o.fixed, 1, 20)) throw new Error('spellStudyLimit.fixed must be 1 to 20');
}
/** The limit for a character, at least 1; null when there is none. */
export function studyLimitFor(l: StudyLimit, prof: number, intScore: number | null, castScore: number | null): number | null {
  const mod = (x: number | null) => (x === null ? 0 : Math.floor((x - 10) / 2));
  if (l.mode === 'off') return null;
  if (l.mode === 'fixed') return Math.max(1, l.fixed);
  return Math.max(1, prof + mod(l.mode === 'int' ? intScore : castScore));
}
export const STUDY_LIMIT_TEXT: Record<StudyLimit['mode'], string> = { off: 'no limit', int: 'proficiency bonus + Intelligence modifier', casting: 'proficiency bonus + spellcasting modifier', fixed: 'set by the GM' };

// ---- settings --------------------------------------------------------------------------------------------

export interface Picks {
  on: boolean;
  /** Picks at level 1 (leveled spells). */
  first: number;
  /** More picks for each level after the first. */
  perLevel: number;
  /** Cantrip picks, all told. */
  cantrips: number;
  /** The highest spell level a pick may be: what they can cast, or a fixed level. */
  cap: 'castable' | number;
  /** Any spell up to the cap, or only the spells open on their tree (the grey "learn" ones and their studies). */
  from: 'any' | 'tree';
  /** A pick is learned at once, or starts a study already partly done (needs the spell rules). */
  mode: 'learn' | 'study';
  /** The part of the study a pick has done already (mode 'study'). */
  headStart: number;
  /** Picks go straight in, or wait for the GM. */
  approval: 'auto' | 'gm';
}
export const DEFAULT_PICKS: Picks = { on: false, first: 2, perLevel: 1, cantrips: 2, cap: 'castable', from: 'any', mode: 'learn', headStart: 0.5, approval: 'auto' };

export function resolvePicks(v: unknown): Picks {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Partial<Picks>) : {};
  return { ...DEFAULT_PICKS, ...o };
}

const intIn = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
export function checkPicks(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('spellPicks must be an object');
  const o = v as Record<string, unknown>;
  const known = new Set(Object.keys(DEFAULT_PICKS));
  for (const k of Object.keys(o)) if (!known.has(k)) throw new Error(`spellPicks: unknown key ${k.slice(0, 30)}`);
  if (o.on !== undefined && typeof o.on !== 'boolean') throw new Error('spellPicks.on must be true or false');
  for (const k of ['first', 'perLevel', 'cantrips'] as const) if (o[k] !== undefined && !intIn(o[k], 0, 50)) throw new Error(`spellPicks.${k} must be 0 to 50`);
  if (o.cap !== undefined && o.cap !== 'castable' && !intIn(o.cap, 0, 9)) throw new Error("spellPicks.cap must be 'castable' or a level 0 to 9");
  if (o.from !== undefined && o.from !== 'any' && o.from !== 'tree') throw new Error("spellPicks.from must be 'any' or 'tree'");
  if (o.mode !== undefined && o.mode !== 'learn' && o.mode !== 'study') throw new Error("spellPicks.mode must be 'learn' or 'study'");
  if (o.headStart !== undefined && !(typeof o.headStart === 'number' && o.headStart >= 0 && o.headStart <= 1)) throw new Error('spellPicks.headStart must be 0 to 1');
  if (o.approval !== undefined && o.approval !== 'auto' && o.approval !== 'gm') throw new Error("spellPicks.approval must be 'auto' or 'gm'");
}

/** Players' imports and edits: not allowed, wait for the GM, work at once while the GM reviews (a denial takes them back), or free. */
export type EditMode = 'off' | 'approve' | 'trial' | 'free';
export const EDIT_MODES: readonly EditMode[] = ['off', 'approve', 'trial', 'free'];

// ---- per-player rights ------------------------------------------------------------------------------------

export interface Rights { freeEdit: boolean; bonusPicks: number; bonusCantrips: number }
export function rightsOf(db: DB, worldId: string, accountId: string): Rights {
  const r = one<any>(db, 'SELECT * FROM spells_rights WHERE world_id = ? AND account_id = ?', worldId, accountId);
  return { freeEdit: !!r?.free_edit, bonusPicks: r?.bonus_picks ?? 0, bonusCantrips: r?.bonus_cantrips ?? 0 };
}
export function saveRights(db: DB, worldId: string, accountId: string, patch: Partial<Rights>) {
  const cur = { ...rightsOf(db, worldId, accountId), ...patch };
  run(db, `INSERT INTO spells_rights (world_id, account_id, free_edit, bonus_picks, bonus_cantrips, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (world_id, account_id) DO UPDATE SET free_edit = excluded.free_edit, bonus_picks = excluded.bonus_picks, bonus_cantrips = excluded.bonus_cantrips, updated_at = excluded.updated_at`,
  worldId, accountId, cur.freeEdit ? 1 : 0, cur.bonusPicks, cur.bonusCantrips, now());
  return cur;
}

/** What a player's changes do in this world: the world setting, or free when the GM lets this player edit freely. */
export const editModeFor = (world: EditMode, r: Rights): EditMode => (r.freeEdit ? 'free' : world);

// ---- the pick budget --------------------------------------------------------------------------------------

export interface Budget { total: number; used: number; pending: number; left: number }
/** Picks a character has by their level: `first` at level 1, `perLevel` more each level after; cantrips apart. Plus the GM's bonus. */
export function pickBudget(p: Picks, level: number | null, r: Rights, used: { spells: number; cantrips: number }, pending: { spells: number; cantrips: number }): { spells: Budget; cantrips: Budget } {
  const lv = Math.max(1, Math.min(20, level ?? 1));
  const mk = (total: number, u: number, pe: number): Budget => ({ total, used: u, pending: pe, left: Math.max(0, total - u - pe) });
  return {
    spells: mk(p.first + p.perLevel * (lv - 1) + r.bonusPicks, used.spells, pending.spells),
    cantrips: mk(p.cantrips + r.bonusCantrips, used.cantrips, pending.cantrips),
  };
}

/** The highest spell level a pick may be. `castable` is what they can cast, or for a world without a table, a full caster's (half the level, rounded up). */
export function pickCap(p: Picks, castable: number | null, level: number | null): number {
  if (p.cap !== 'castable') return p.cap;
  if (castable !== null) return castable;
  return Math.max(1, Math.min(9, Math.ceil((level ?? 1) / 2)));
}

// ---- reading spell names from text ------------------------------------------------------------------------

const NOISE = /^(cantrips?|spells?( known| prepared| list)?|spellbook|prepared|known|always prepared|(\d+(st|nd|rd|th)|level \d+)( level)?( spells?)?|spell ?slots?.*|slots?.*|level|name|school|ritual|concentration|page|notes?)$/i;

/** The spell names in a piece of text: a list, a sheet copied out, a transcribed page. Headings, checkboxes, levels and page numbers go. */
export function namesIn(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const lines = String(text ?? '').slice(0, 50_000).split(/\r?\n/);
  for (let line of lines) {
    // "1st level: Magic Missile, Shield" and "Cantrips — Light" keep what follows the heading.
    line = line.replace(/^\s*[^:]{0,30}:\s*/, (m) => ((/[a-z]{3}/i.test(m) || /\d/.test(m)) && m.trim().split(/\s+/).length <= 4 ? '' : m));
    for (let piece of line.split(/[,;|•·]+|\s{3,}|\t+/)) {
      piece = piece
        .replace(/\[\?\]/g, '')                       // Oracle's "not sure" marks
        .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' ') // (R), (C), (3rd), [x], {PHB}
        .replace(/^[\s\-*+>○●◯□■☐☑☒✓✔✗oO0-9.)#]+(?=[A-Za-z])/, '') // bullets, checkboxes, numbers
        .replace(/\b(PHB|XGE|TCE|SRD|p\.?)\s*\d*\s*$/i, '')
        .replace(/\s+(lvl|level)\s*\d$/i, '')
        .replace(/[^A-Za-z'’\-/ ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (piece.length < 3 || piece.length > 60 || NOISE.test(piece)) continue;
      const k = piece.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(piece);
      if (out.length >= 400) return out;
    }
  }
  return out;
}

function distance(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > cap) return cap + 1;
    prev = cur;
  }
  return prev[b.length];
}

export interface Named { id: string; name: string; level: number; school?: string }
export interface Match<T extends Named> { written: string; spell: T; close: boolean }

/**
 * Matches written names to spells: the exact name first (case, accents and apostrophes aside), then a name with
 * the owner dropped ("Tasha's Hideous Laughter" is Hideous Laughter in the SRD), then a close spelling
 * (handwriting and typos: one letter off in a short name, two or three in a long one) when only one spell is that close.
 */
export function matchNames<T extends Named>(names: string[], spells: T[]): { matched: Match<T>[]; unmatched: string[] } {
  const byKey = new Map<string, T>();
  for (const s of spells) if (!byKey.has(nameKey(s.name))) byKey.set(nameKey(s.name), s);
  const keys = [...byKey.keys()];
  const matched: Match<T>[] = [];
  const unmatched: string[] = [];
  const got = new Set<string>();
  for (const w of names) {
    const k = nameKey(w);
    if (!k) continue;
    let hit = byKey.get(k) ?? null;
    let close = false;
    if (!hit) {
      const owner = w.match(/^[A-Za-z]+['’]s\s+(.+)$/);
      if (owner) hit = byKey.get(nameKey(owner[1])) ?? null;
    }
    if (!hit) {
      const cap = k.length <= 6 ? 1 : k.length <= 12 ? 2 : 3;
      let best = cap + 1;
      let bestKey = '';
      let tie = false;
      for (const x of keys) {
        const dd = distance(k, x, cap);
        if (dd < best) { best = dd; bestKey = x; tie = false; } else if (dd === best && dd <= cap) tie = true;
      }
      if (best <= cap && !tie) { hit = byKey.get(bestKey)!; close = true; }
    }
    if (!hit) { unmatched.push(w); continue; }
    if (got.has(hit.id)) continue;
    got.add(hit.id);
    matched.push({ written: w, spell: hit, close });
  }
  return { matched, unmatched };
}

/** Adds columns that came after the first spells_changes table. */
export function migrateGain(db: DB) {
  const cols = all<any>(db, 'PRAGMA table_info(spells_changes)').map((c) => c.name);
  if (cols.length && !cols.includes('applied')) db.exec('ALTER TABLE spells_changes ADD COLUMN applied INTEGER NOT NULL DEFAULT 0');
}
