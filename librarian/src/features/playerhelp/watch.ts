// The Squire watches the table (player Active mode): plain rules, no model. While a session records, each line of the
// transcript is read once for every player who turned it on, and their own Squire nudges them:
//
//   roll    the GM calls for initiative, a save or a check: their bonus for it, from their own sheet
//   hp      the GM says their character takes damage, is healed or gets a condition (or they say "I take 7 damage"):
//           a change to their sheet they approve with one press
//   coin    the GM gives their character (or "each" of the party) coin: an entry in their purse to approve
//   lore    a name they may read in the library is said (a person, a place): one line from the page, and their own
//           notebook notes that name it. Once per name per session.
//
// Nudges reach only that player (event `squire-nudge`). Approving runs the change through the player's own routes
// (the sheet, the purse), so every rule there still holds; the server only proposes. Nothing here reads a GM-only line,
// a GM-only page or classified text, and nothing is sent to a model.
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { only } from '../../core/events.ts';
import { featureSetting } from '../../core/policy.ts';
import { id as newId, now, parseJson } from '../../core/util.ts';
import { onTranscriptLine } from '../audio/hooks.ts';
import { bonusSheet, explain, rowFor } from '../sheet/bonuses.ts';
import { vitalsOf } from '../sheet/vitals.ts';
import { listNotes } from './notebook.ts';

export const WATCH_SCHEMA = `
CREATE TABLE IF NOT EXISTS squire_watch (
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  on_ INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id)
);
CREATE TABLE IF NOT EXISTS squire_nudges (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  session_id TEXT,
  line_id TEXT,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  action TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'done', 'dismissed')),
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS squire_nudges_player ON squire_nudges (world_id, account_id, created_at);
`;

export type NudgeKind = 'roll' | 'hp' | 'coin' | 'lore';
/** A change the player approves: the client sends it to their own route (POST, a path under the world). */
export interface NudgeAction { label: string; method: 'POST'; path: string; body: Record<string, unknown> }
export interface Nudge { kind: NudgeKind; key: string; text: string; action?: NudgeAction }

/** How long a nudge stays on the player's list. */
export const NUDGE_TTL_MS = 20 * 60_000;
/** At most one lore nudge per player in this window (rolls, HP and coin always come). */
export const LORE_EVERY_MS = 30_000;
const SETTLE_MS = 1_500;

// ---- reading one line (pure: tests call this) ------------------------------------------------------------------

export interface WatchLine { text: string; speaker: 'gm' | 'me' | 'other' }
export interface WatchCtx {
  accountId: string;
  /** The character's name and the short forms the table uses ("Aiko Hayashi" → also "Aiko"). */
  names: string[];
  /** Other player characters' names: a line naming only them is not for this player. */
  others: string[];
  /** The roll bonus for a sheet row ("initiative", "dex save", "stealth"), or null when the sheet does not have it. */
  bonus: (row: string) => string | null;
  hp: { now: number | null; max: number | null; temp?: number; conditions: string[] };
  /** Library names this player may read: [name, title, page id]. */
  lore: [string, string, string][];
  /** One line about a page (its player copy). */
  about: (pageId: string) => string;
  /** The player's own notebook notes that name it. */
  notes: (name: string) => string[];
}

const SKILLS = ['acrobatics', 'animal handling', 'arcana', 'athletics', 'deception', 'history', 'insight', 'intimidation', 'investigation', 'medicine', 'nature', 'perception', 'performance', 'persuasion', 'religion', 'sleight of hand', 'stealth', 'survival'];
const ABIL: Record<string, string> = { strength: 'str', str: 'str', dexterity: 'dex', dex: 'dex', constitution: 'con', con: 'con', intelligence: 'int', int: 'int', wisdom: 'wis', wis: 'wis', charisma: 'cha', cha: 'cha' };
const CONDITIONS = ['blinded', 'charmed', 'deafened', 'frightened', 'grappled', 'incapacitated', 'invisible', 'paralyzed', 'petrified', 'poisoned', 'prone', 'restrained', 'stunned', 'unconscious'];
const COIN_CP: Record<string, number> = { cp: 1, copper: 1, sp: 10, silver: 10, ep: 50, electrum: 50, gp: 100, gold: 100, pp: 1000, platinum: 1000 };
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100 };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const has = (low: string, name: string) => new RegExp(`(^|[^a-z0-9])${esc(name.toLowerCase())}($|[^a-z0-9])`).test(low);
const num = (s: string | undefined): number | null => { if (!s) return null; const n = Number(s); if (Number.isFinite(n)) return n; return NUMBER_WORDS[s.toLowerCase()] ?? null; };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const NUM = `(\\d{1,5}|${Object.keys(NUMBER_WORDS).sort((x, y) => y.length - x.length).join('|')})`;
/** "What if", "would", a question: a plan or a rule, not something that happened. */
const HYPOTHETICAL = /\?|\b(if|would|could|might|maybe|should|unless|when you|cost|costs|price|sells?|for sale|buy)\b/;

/** Is this line about this player's character? Named, or (for the GM) "everyone"/"each of you", and not only someone else. */
function aimedAt(low: string, c: WatchCtx, everyoneOk: boolean): 'named' | 'all' | null {
  if (c.names.some((n) => has(low, n))) return 'named';
  if (c.others.some((n) => has(low, n))) return null;
  return everyoneOk ? 'all' : null;
}

export function readLine(line: WatchLine, c: WatchCtx): Nudge[] {
  const low = line.text.toLowerCase().replace(/[’]/g, "'");
  const out: Nudge[] = [];
  const sheet = `/sheet/${c.accountId}/vitals`;

  // A roll the GM calls for: the player's number for it.
  if (line.speaker === 'gm' && !/\?$/.test(low.trim())) {
    let row: string | null = null;
    let label = '';
    if (/\b(roll|rolls|rolling|roll for|give me|everyone,?|let's have)\b[^.]*\binitiative\b|\binitiative,? (everyone|please|folks|all)\b/.test(low)) { row = 'initiative'; label = 'Initiative'; }
    let m = /\b(strength|dexterity|constitution|intelligence|wisdom|charisma|str|dex|con|int|wis|cha)\s+(sav(e|es|ing throws?))\b/.exec(low);
    if (!row && m && /\b(make|roll|give me|everyone|all of you|need)\b/.test(low)) { row = `${ABIL[m[1]]} save`; label = `${cap(m[1].length <= 3 ? m[1].toUpperCase() : m[1])} save`; }
    if (!row) {
      const sk = SKILLS.find((s) => has(low, s));
      if (sk && /\b(roll|make|give me|check|everyone|let's see|let me see)\b/.test(low) && !/\b(proficien|expertise|bonus to)\b/.test(low)) { row = sk; label = cap(sk); }
    }
    if (row && aimedAt(low, c, true)) {
      const b = c.bonus(row);
      out.push({ kind: 'roll', key: `roll:${row}`, text: b ? `${b}.` : `${label}: no number for it on your sheet yet.` });
    }
  }

  // Damage, healing and conditions: the GM naming the character, or the player about themselves.
  const mine = line.speaker === 'me' && /\bi\b|\bi'm\b|\bme\b/.test(low);
  const forMe = line.speaker === 'gm' ? aimedAt(low, c, false) === 'named' : mine;
  if (forMe && !HYPOTHETICAL.test(low)) {
    const hp = c.hp.now;
    // Temporary HP takes the damage first, as the sheet does when they approve it.
    const show = (n: number, sign: -1 | 1) => {
      if (hp === null) return '';
      const soak = sign < 0 ? Math.min(c.hp.temp ?? 0, n) : 0;
      return ` (HP ${hp} → ${Math.max(sign < 0 ? -999 : 0, Math.min(c.hp.max ?? 99999, hp + sign * (n - soak)))}${soak ? `, ${soak} from temporary HP` : ''})`;
    };
    let m = new RegExp(`\\b(?:takes?|taking|took|suffers?|for|deals?|that's|thats|is)\\s+${NUM}\\s+(?:points?\\s+of\\s+)?(?:[a-z]+\\s+)?damage\\b`).exec(low);
    if (m) { const n = num(m[1]); if (n && n < 1000) out.push({ kind: 'hp', key: `dmg:${n}`, text: `Take ${n} damage${show(n, -1)}?`, action: { label: `Take ${n}`, method: 'POST', path: sheet, body: { damage: n, note: 'From the table (Squire)' } } }); }
    m = new RegExp(`\\b(?:heals?|healed|regains?|regained|recovers?|gets? back|gain)\\s+(?:for\\s+)?${NUM}\\s*(?:hit points|hp|health)?\\b`).exec(low);
    if (m && /\b(heal|regain|recover|hit points|hp|health|back)/.test(m[0])) { const n = num(m[1]); if (n && n < 1000) out.push({ kind: 'hp', key: `heal:${n}`, text: `Heal ${n}${show(n, 1)}?`, action: { label: `Heal ${n}`, method: 'POST', path: sheet, body: { heal: n, note: 'From the table (Squire)' } } }); }
    m = new RegExp(`\\b(?:i'm|i am|im)\\s+(?:down to|at|now at|on|back (?:up )?to)\\s+${NUM}\\s*(?:hit points|hp|health)\\b`).exec(low);
    if (m && line.speaker === 'me') { const n = num(m[1]); if (n !== null && n < 1000 && n !== hp) out.push({ kind: 'hp', key: `hp:${n}`, text: `Set your HP to ${n}${hp === null ? '' : ` (now ${hp})`}?`, action: { label: `HP ${n}`, method: 'POST', path: sheet, body: { hp: n, note: 'From the table (Squire)' } } }); }
    for (const cond of CONDITIONS) {
      if (!new RegExp(`\\b(is|are|you're|i'm|becomes?|knocked|falls?|fall|goes|now)\\b[^.]{0,20}\\b${cond}\\b`).test(low)) continue;
      if (c.hp.conditions.some((x) => x.toLowerCase() === cond)) continue;
      const name = cap(cond);
      out.push({ kind: 'hp', key: `cond:${cond}`, text: `${name}?`, action: { label: `Add ${name}`, method: 'POST', path: sheet, body: { conditions: [...c.hp.conditions, name] } } });
    }
  }

  // Coin the player says they take ("I take the twelve silver").
  if (line.speaker === 'me' && !HYPOTHETICAL.test(low) && /\bi(?:'ll)?\s+(?:take|grab|pocket|keep|get|loot|scoop up)\b/.test(low)) {
    const m = new RegExp(`${NUM}\\s+(cp|copper|sp|silver|ep|electrum|gp|gold|pp|platinum)(?:\\s+pieces?)?\\b`).exec(low);
    const n = m ? num(m[1]) : null;
    if (m && n && n <= 1_000_000) out.push({ kind: 'coin', key: `coin:${n * COIN_CP[m[2]]}`, text: `Add ${n} ${m[2]} to your purse?`, action: { label: `Add ${n} ${m[2]}`, method: 'POST', path: '/live/ledger', body: { owner: 'me', amountCp: n * COIN_CP[m[2]], note: 'From the table (Squire)' } } });
  }

  // Coin the GM gives: named, or "each".
  if (line.speaker === 'gm' && !HYPOTHETICAL.test(low)) {
    const m = new RegExp(`${NUM}\\s+(cp|copper|sp|silver|ep|electrum|gp|gold|pp|platinum)(?:\\s+pieces?)?\\b`).exec(low);
    const each = /\b(each|apiece|a piece|per person|everyone gets)\b/.test(low);
    const gain = /\b(find|finds|found|get|gets|got|receive|receives|earn|earns|reward|rewarded|pays|paid|hands?|gives?|gave|loot|split|is yours)\b/.test(low);
    const who = aimedAt(low, c, each) ?? null;
    if (m && gain && who) {
      const n = num(m[1]);
      if (n && n <= 1_000_000) {
        const cp = n * COIN_CP[m[2]];
        const what = `${n} ${m[2]}`;
        out.push({ kind: 'coin', key: `coin:${cp}`, text: `Add ${what} to your purse?`, action: { label: `Add ${what}`, method: 'POST', path: '/live/ledger', body: { owner: 'me', amountCp: cp, note: 'From the table (Squire)' } } });
      }
    }
  }

  // A name from the library: one line about it, and the player's own notes on it. One per line.
  for (const [name, title, pageId] of c.lore) {
    if (!has(low, name)) continue;
    const about = c.about(pageId);
    const notes = c.notes(name);
    if (!about && !notes.length) continue;
    out.push({ kind: 'lore', key: `lore:${pageId}`, text: [`**[[${pageId}|${title}]]**${about ? `: ${about}` : ''}`, ...notes.slice(0, 2).map((t) => `Your note: ${t}`)].join('\n') });
    break;
  }
  return out;
}

// ---- the engine --------------------------------------------------------------------------------------------------

export const watchOn = (d: Deps, w: string, a: string) => !!one<{ on_: number }>(d.db, 'SELECT on_ FROM squire_watch WHERE world_id = ? AND account_id = ?', w, a)?.on_;
export function setWatch(d: Deps, w: string, a: string, on: boolean) {
  run(d.db, 'INSERT INTO squire_watch (world_id, account_id, on_, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (world_id, account_id) DO UPDATE SET on_ = excluded.on_, updated_at = excluded.updated_at', w, a, on ? 1 : 0, now());
}
export const watchAllowed = (d: Deps, w: string) => {
  const s = parseJson<any>(one<any>(d.db, 'SELECT settings FROM worlds WHERE id = ?', w)?.settings, {});
  return featureSetting<boolean>(s, 'quickHelper') !== false && featureSetting<boolean>(s, 'squireWatch') !== false;
};

export interface NudgeRow { id: string; kind: NudgeKind; text: string; action: NudgeAction | null; status: string; created_at: string }
export function listNudges(d: Deps, w: string, a: string, limit = 30): NudgeRow[] {
  const since = new Date(Date.now() - NUDGE_TTL_MS).toISOString();
  return all<any>(d.db, "SELECT id, kind, text, action, status, created_at FROM squire_nudges WHERE world_id = ? AND account_id = ? AND status = 'new' AND created_at >= ? ORDER BY created_at DESC LIMIT ?", w, a, since, limit)
    .map((r) => ({ ...r, action: parseJson(r.action, null) }));
}
export function decideNudge(d: Deps, w: string, a: string, nid: string, status: 'done' | 'dismissed'): boolean {
  return run(d.db, "UPDATE squire_nudges SET status = ?, decided_at = ? WHERE id = ? AND world_id = ? AND account_id = ? AND status = 'new'", status, now(), nid, w, a) > 0;
}

interface Cache { at: number; lore: [string, string, string][]; about: Map<string, string> }
const caches = new WeakMap<Deps, Map<string, Cache>>();
const pending = new WeakMap<Deps, Map<string, ReturnType<typeof setTimeout>>>();
const lastLore = new Map<string, number>();
const GENERIC = /^(session|sessions|map|maps|notes?|read me|overview|house rules|rules|timeline|index|home|the|healing|exhaustion)\b/i;

/** Names a player may read, longest first (so "Kuroi Inn" wins over "Kuroi"), kept 10 minutes. */
function cacheFor(d: Deps, w: string, a: string): Cache {
  let m = caches.get(d);
  if (!m) { m = new Map(); caches.set(d, m); }
  const k = `${w}|${a}`;
  const hit = m.get(k);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  let pages: any[] = [];
  try { pages = d.library.list(w, { accountId: a, role: 'player' }) as any[]; } catch { pages = []; }
  const lore: [string, string, string][] = [];
  for (const p of pages) {
    const title = String(p.title ?? '').split(' · ')[0].trim();
    if (title.length < 4 || GENERIC.test(title) || /^\d/.test(title)) continue;
    lore.push([title, String(p.title), p.id]);
  }
  lore.sort((x, y) => y[0].length - x[0].length);
  const c = { at: Date.now(), lore, about: new Map<string, string>() };
  m.set(k, c);
  return c;
}

function aboutPage(d: Deps, w: string, a: string, cache: Cache, pageId: string): string {
  if (cache.about.has(pageId)) return cache.about.get(pageId)!;
  let text = '';
  try {
    const p: any = d.library.get(w, pageId, { accountId: a, role: 'player' });
    const body = String(p?.body ?? '').replace(/^---[\s\S]*?---/, '').replace(/^#{1,6} .*$/gm, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#>*_`|]/g, ' ').replace(/\s+/g, ' ').trim();
    const first = body.split(/(?<=[.!?])\s/).find((s) => s.length >= 25) ?? body;
    text = first.length > 180 ? `${first.slice(0, 179).trim()}…` : first;
    if (d.library.containsClassified?.(w, text)) text = '';
  } catch { text = ''; }
  cache.about.set(pageId, text);
  return text;
}

function ctxFor(d: Deps, w: string, a: string): WatchCtx {
  const party = all<any>(d.db, "SELECT a.id, a.display_name, m.character_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player'", w);
  const namesOf = (r: any) => { const full = String(r.character_name || r.display_name || '').trim(); const first = full.split(/\s+/)[0]; return [...new Set([full, first].filter((x) => x.length >= 3))]; };
  const me = party.find((r) => r.id === a);
  let sheet: ReturnType<typeof bonusSheet> | null = null;
  try { sheet = bonusSheet(d.db, w, a); } catch { sheet = null; }
  let v: any = null;
  try { v = vitalsOf(d.db, w, a); } catch { v = null; }
  const cache = cacheFor(d, w, a);
  let notes: { title: string; text: string }[] = [];
  try { notes = listNotes(d.db, w, a).filter((n) => n.kind === 'note' || n.kind === 'page').map((n) => ({ title: n.title, text: n.text })); } catch { notes = []; }
  return {
    accountId: a,
    names: me ? namesOf(me) : [],
    others: party.filter((r) => r.id !== a).flatMap(namesOf),
    bonus: (row) => { const r = rowFor(row); const l = r && sheet?.lines.find((x) => x.key === r.key); return l && l.total !== null ? explain(l) : null; },
    hp: { now: v?.hp ?? null, max: v?.maxHp ?? null, temp: v?.tempHp ?? 0, conditions: Array.isArray(v?.conditions) ? v.conditions : [] },
    lore: cache.lore,
    about: (pid) => aboutPage(d, w, a, cache, pid),
    notes: (name) => notes.filter((n) => has(`${n.title} ${n.text}`.toLowerCase(), name)).map((n) => { const t = (n.title ? `${n.title}: ` : '') + n.text.replace(/\s+/g, ' '); return t.length > 160 ? `${t.slice(0, 159)}…` : t; }),
  };
}

function handle(d: Deps, worldId: string, lineId: string) {
  const l = one<any>(d.db, 'SELECT * FROM audio_lines WHERE id = ?', lineId);
  if (!l || l.audience === 'gm') return;
  const sess = one<any>(d.db, 'SELECT id, stopped_at FROM audio_sessions WHERE id = ?', l.session_id);
  if (!sess || sess.stopped_at) return;
  if (!watchAllowed(d, worldId)) return;
  const watchers = all<{ account_id: string }>(d.db, "SELECT w.account_id FROM squire_watch w JOIN members m ON m.world_id = w.world_id AND m.account_id = w.account_id AND m.role = 'player' WHERE w.world_id = ? AND w.on_ = 1", worldId).map((r) => r.account_id);
  if (!watchers.length) return;
  if (d.library.containsClassified?.(worldId, l.text)) return;
  const role = l.speaker_account ? one<{ role: string }>(d.db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', worldId, l.speaker_account)?.role : null;
  // A room mic names no speaker: the GM's voice only if the GM told Active mode so.
  let roomIsGm = false;
  if (!l.speaker_account) { try { roomIsGm = !!parseJson<any>(one<any>(d.db, 'SELECT listen FROM active_state WHERE world_id = ?', worldId)?.listen, {})?.room; } catch { roomIsGm = false; } }
  for (const a of watchers) {
    const speaker: WatchLine['speaker'] = l.speaker_account === a ? 'me' : role === 'gm' || (!l.speaker_account && roomIsGm) ? 'gm' : 'other';
    let found: Nudge[] = [];
    try { found = readLine({ text: l.text, speaker }, ctxFor(d, worldId, a)); } catch (e) { console.error('squire watch: line failed', e); continue; }
    for (const n of found) {
      // Once per line and kind; a name once per session; lore at most every 30 s.
      if (one(d.db, 'SELECT 1 FROM squire_nudges WHERE world_id = ? AND account_id = ? AND key = ? AND (line_id = ? OR (? AND session_id = ?))', worldId, a, n.key, lineId, n.kind === 'lore' ? 1 : 0, l.session_id)) continue;
      const lk = `${worldId}|${a}`;
      if (n.kind === 'lore') { if (Date.now() - (lastLore.get(lk) ?? 0) < LORE_EVERY_MS) continue; lastLore.set(lk, Date.now()); }
      const nid = newId('sqn_');
      run(d.db, 'INSERT INTO squire_nudges (id, world_id, account_id, session_id, line_id, kind, key, text, action, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', nid, worldId, a, l.session_id, lineId, n.kind, n.key, n.text, n.action ? JSON.stringify(n.action) : null, now());
      d.hub.emit(worldId, 'squire-nudge', { id: nid, kind: n.kind }, only(a));
    }
  }
}

/** A line that settles (its last revision 1.5 s ago) is read once. */
onTranscriptLine((d, worldId, lineId, removed) => {
  if (removed) return;
  let m = pending.get(d);
  if (!m) { m = new Map(); pending.set(d, m); }
  clearTimeout(m.get(lineId));
  const t = setTimeout(() => { m!.delete(lineId); try { handle(d, worldId, lineId); } catch (e) { console.error('squire watch: failed', e); } }, SETTLE_MS);
  t.unref?.();
  m.set(lineId, t);
});

/** Tests: read the queued lines now. */
export function flushWatch(d: Deps) {
  const m = pending.get(d);
  if (!m) return;
  for (const [lineId, t] of m) { clearTimeout(t); const l = one<any>(d.db, 'SELECT world_id FROM audio_lines WHERE id = ?', lineId); if (l) handle(d, l.world_id, lineId); }
  m.clear();
  lastLore.clear();
}
