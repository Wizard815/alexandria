// Squire recall: what the party heard at the table, from every recorded session (the players' transcript only, never
// a GM aside). No model is needed to find it.
//
// A question ("what was in the chest we opened?") is cut into ideas, each a word plus the words the table may have
// used for it (chest: strongbox, box, coffer…; cost: gold, price, paid…). A moment is a few lines around one line,
// scored by how many of the ideas it holds, so "Kuroi Inn" said two lines before "ten gold each" still counts. With a
// ranker (the Arbiter, the 'rerank' job) the best moments are put in order by meaning too.
//
// The gist is free: the Squire's full chat gets the moments and tells them in its own words. The EXACT words are a
// History check (Intelligence), when the world asks for one (squireRecallRoll, on by default): the player rolls with the
// shared roll prompt, the server adds their History bonus from the sheet, and on a pass gets the lines word for word.
// A miss locks that moment until the next session. The DC is squireRecallDc (12), plus 3 for an earlier session.
import type { Deps } from '../../app.ts';
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { rerankItems } from '../../core/ai.ts';
import { HttpError, now } from '../../core/util.ts';
import { names } from '../../routes/_shared.ts';
import { bonusOf } from '../sheet/bonuses.ts';

export const RECALL_SCHEMA = `
CREATE TABLE IF NOT EXISTS squire_recall (
  world_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  line_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  until_session TEXT,
  total INTEGER NOT NULL,
  dc INTEGER NOT NULL,
  pass INTEGER NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (world_id, account_id, line_id)
);`;

/** A recall question: what the party heard, said, paid or found. */
export const RECALL_Q = /\b(session|last (time|session|game)|recap|transcript|happened|said|say|says|told|heard|earlier|remember|recall|exact|word for word|quote|history|what (did|was|were)|who (did|was|were)|how much did|when did|where did|why did|we (met|found|fought|saw|decided|paid|bought|opened|took|got))\b/i;

/** Lines either side of the line a moment is centred on. */
export const RECALL_SPAN = 3;
export const RECALL_DC = 12;
/** An earlier session is harder to remember word for word. */
export const RECALL_OLDER = 3;
/** Lines either side that still belong to the same scene (a place or person named a little earlier). */
const SCENE = 10;

/** Words that never make a phrase on their own. */
const BASIC = new Set('the a an and or of to in on at is are was were what who how did do does we us our you your i it its that this for with from about me my'.split(' '));
const STOP = new Set(('the a an and or of to in on at is are was were what who whom whose where when why how does do did about tell me with from for that this there their they his her its it be been can could would should into than then any some more most have has had our your you we i us know want need find out anything thing things again ' +
  'shouldnt dont cant wont didnt remember recall recalled happen happened happens exact exactly words word wording said say says saying told tell quote quoted verbatim roll history check session sessions last time earlier ago night game just please squire someone something like').split(' '));

/** Words the table may have used for the same idea. A question word in a group stands for the whole group. */
const GROUPS: string[][] = [
  ['cost', 'costs', 'price', 'paid', 'pay', 'pays', 'charge', 'charged', 'fee', 'gold', 'silver', 'copper', 'coin', 'coins', 'gp', 'sp', 'cp', 'much'],
  ['chest', 'strongbox', 'box', 'coffer', 'trunk', 'lockbox', 'crate'],
  ['note', 'letter', 'paper', 'message', 'scroll', 'written', 'writing', 'folded', 'scrap', 'envelope'],
  ['room', 'rooms', 'lodging', 'lodgings', 'bed', 'beds'],
  ['open', 'opened', 'unlock', 'unlocked', 'lock', 'clicks', 'inside', 'contains', 'contained', 'held'],
  ['met', 'meet', 'saw', 'see', 'seen', 'spoke', 'talked', 'encountered'],
  ['ask', 'asked', 'seek', 'find', 'contact'],
  ['kill', 'killed', 'dead', 'died', 'slain', 'murdered', 'body', 'corpse'],
  ['loot', 'looted', 'took', 'take', 'found', 'treasure', 'reward'],
  ['map', 'maps', 'route', 'directions'],
  ['name', 'named', 'called'],
];
const stem = (w: string) => (w.length > 4 ? w.replace(/(ings?|ed|es|s)$/, '') : w);
const wordsOf = (t: string) => String(t).toLowerCase().replace(/[’']/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The ideas of a question: each a set of stems that count as a hit for it. */
export interface Idea { word: string; forms: Set<string>; /** A name ("Kuroi Inn"): every word of it must be said. */ all?: boolean }
export function ideasOf(question: string): Idea[] {
  const out: Idea[] = [];
  const seen = new Set<string>();
  const raw = String(question).replace(/[’']/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const ws = raw.map((w) => w.toLowerCase());
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    // A name of two or more capitalised words is one idea, not one per word.
    const cap = (k: number) => k > 0 && /^\p{Lu}/u.test(raw[k]) && !BASIC.has(ws[k]);
    if (cap(i) && cap(i + 1)) {
      let j = i;
      while (cap(j + 1)) j++;
      const name = ws.slice(i, j + 1);
      i = j;
      if (seen.has(name.join(' '))) continue;
      seen.add(name.join(' '));
      out.push({ word: raw.slice(i - name.length + 1, i + 1).join(' '), forms: new Set(name.map(stem)), all: true });
      continue;
    }
    // "how much" is a price question; on its own "much" means nothing.
    if (w === 'much' && ws[i - 1] !== 'how') continue;
    if (w !== 'much' && (STOP.has(w) || (w.length < 3 && !/^\d+$/.test(w)))) continue;
    const g = GROUPS.find((x) => x.includes(w) || x.map(stem).includes(stem(w)));
    const key = g ? g[0] : stem(w);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ word: w, forms: new Set((g ?? [w]).map(stem)) });
  }
  return out;
}
const said = (x: Idea, st: Set<string>) => (x.all ? [...x.forms].every((f) => st.has(f)) : [...x.forms].some((f) => st.has(f)));

export interface RecallLine { id: string; speaker: string; text: string; startMs: number }
export interface RecallMoment {
  /** The line the moment is centred on (its id names the moment). */
  id: string;
  sessionId: string;
  session: string;
  /** "m:ss" into the recording. */
  at: string;
  startMs: number;
  /** The session this player is in now (or the newest one). */
  current: boolean;
  speakers: string[];
  /** The ideas of the question this moment holds. */
  matched: string[];
  score: number;
  lines: RecallLine[];
}

const clipText = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

/** Every session's players' lines, oldest session first, each in time order. */
function playerLines(db: DB, worldId: string) {
  const nm = names(db, worldId);
  const sessions = all<any>(db, 'SELECT id, name, started_at, stopped_at FROM audio_sessions WHERE world_id = ? ORDER BY started_at', worldId);
  const rows = all<any>(db, "SELECT id, session_id, start_ms, speaker_account, speaker_label, text FROM audio_lines WHERE world_id = ? AND audience = 'players' ORDER BY session_id, start_ms, id", worldId);
  const by = new Map<string, RecallLine[]>();
  for (const r of rows) {
    const list = by.get(r.session_id) ?? [];
    list.push({ id: r.id, speaker: r.speaker_account ? nm[r.speaker_account] ?? 'Someone' : r.speaker_label || 'Someone', text: String(r.text ?? '').replace(/\s+/g, ' ').trim(), startMs: Number(r.start_ms) || 0 });
    by.set(r.session_id, list);
  }
  return { sessions, by };
}

/** Moments of the players' transcript that answer a question, best first. */
export async function findMoments(d: Deps, worldId: string, question: string, opts: { max?: number; span?: number; ideas?: number } = {}): Promise<RecallMoment[]> {
  const ideas = ideasOf(question);
  if (!ideas.length) return [];
  const span = opts.span ?? RECALL_SPAN;
  const { sessions, by } = playerLines(d.db, worldId);
  const newest = sessions[sessions.length - 1]?.id;
  // A moment needs most of what was asked: two ideas of three, one of one.
  const need = Math.min(opts.ideas ?? Math.max(1, Math.ceil(ideas.length * 0.5)), ideas.length);
  const cands: RecallMoment[] = [];
  const qw = wordsOf(question);
  const bigrams = qw.slice(1).map((w, k) => [qw[k], w]).filter(([a, b]) => !BASIC.has(a) && !BASIC.has(b) && (STOP.has(a) || STOP.has(b))).map(([a, b]) => `${a} ${b}`);
  // Rare ideas weigh more: "rooms" said twice in a night tells more than "gold" said fifty times.
  const hitsBy = new Map<string, boolean[][]>();
  const df = ideas.map(() => 0);
  let total = 0;
  for (const s of sessions) {
    const hs = (by.get(s.id) ?? []).map((l) => { const st = new Set(wordsOf(`${l.speaker} ${l.text}`).map(stem)); return ideas.map((x) => said(x, st)); });
    hs.forEach((h) => h.forEach((v, k) => { if (v) df[k]++; }));
    total += hs.length;
    hitsBy.set(s.id, hs);
  }
  const weight = df.map((n) => Math.log(1 + total / (1 + n)));
  const sum = (on: boolean[]) => on.reduce((t, v, k) => t + (v ? weight[k] : 0), 0);
  const top = Math.max(...weight, 1);
  for (const s of sessions) {
    const lines = by.get(s.id) ?? [];
    const hitsOf = hitsBy.get(s.id) ?? [];
    const flat = lines.map((l) => ` ${wordsOf(l.text).join(' ')} `);
    for (let i = 0; i < lines.length; i++) {
      if (!hitsOf[i].some(Boolean)) continue;
      const lo = Math.max(0, i - span);
      const hi = Math.min(lines.length - 1, i + span);
      // The scene around it: a place named a few lines before the price still counts ("Kuroi Inn" … "ten gold each").
      const slo = Math.max(0, i - SCENE);
      const shi = Math.min(lines.length - 1, i + SCENE);
      const near = ideas.map((_, k) => { for (let j = lo; j <= hi; j++) if (hitsOf[j][k]) return true; return false; });
      const scene = ideas.map((_, k) => { if (near[k]) return true; for (let j = slo; j <= shi; j++) if (hitsOf[j][k]) return true; return false; });
      const n = scene.filter(Boolean).length;
      if (n < need) continue;
      // Ideas found in the centre line itself count a little more, so the moment centres on the line that says it;
      // a phrase the ideas leave out ("last words") counts when said as asked.
      const pairs = bigrams.filter((b) => flat[i].includes(` ${b} `)).length;
      const score = (sum(near) + (sum(scene) - sum(near)) * 0.4 + sum(hitsOf[i]) * 0.15 + pairs * 0.5 * top) / top + (s.id === newest ? 0.05 : 0);
      const win = lines.slice(lo, hi + 1);
      cands.push({ id: lines[i].id, sessionId: s.id, session: s.name, at: clock(lines[i].startMs), startMs: lines[i].startMs, current: s.id === newest, speakers: [...new Set(win.map((l) => l.speaker))], matched: ideas.filter((_, k) => scene[k]).map((x) => x.word), score: Math.round(score * 100) / 100, lines: win });
    }
  }
  cands.sort((a, b) => b.score - a.score || (a.current === b.current ? b.startMs - a.startMs : a.current ? -1 : 1));
  // One moment per stretch of talk: drop any that overlaps a better one.
  const picked: RecallMoment[] = [];
  for (const c of cands) {
    if (picked.some((p) => p.sessionId === c.sessionId && p.lines.some((l) => c.lines.some((x) => x.id === l.id)))) continue;
    picked.push(c);
    if (picked.length >= 8) break;
  }
  // The Arbiter (a ranker, if the world has one) puts the best by meaning first; without one the word score stands.
  const ranked = await rerankItems(d, question, picked, (m) => m.lines.map((l) => `${l.speaker}: ${l.text}`).join('\n'), { budgetMs: 1500 });
  return ranked.slice(0, opts.max ?? 3);
}

/** The context block for the Squire's full chat: the moments, to be told in the Squire's own words. */
export function momentsText(moments: RecallMoment[], rollForWords: boolean, maxChars = 6000): string {
  if (!moments.length) return '';
  const head = rollForWords
    ? 'What the party heard about this, from the table transcript (players\' lines only). Tell it in your own words, short; do not quote more than a few words. If they want the exact words, tell them to tap "Exact words" under your answer and roll History.'
    : 'What the party heard about this, from the table transcript (players\' lines only). Answer from it; quote a line when they ask for the exact words.';
  return clipText(`${head}\n${moments.map((m) => `- "${m.session}" at ${m.at}${m.current ? ' (this session)' : ''}:\n${m.lines.map((l) => `  ${l.speaker}: ${l.text}`).join('\n')}`).join('\n')}`, maxChars);
}

/** The moment a line id names, rebuilt from the transcript (players' lines only). */
export function momentAt(db: DB, worldId: string, lineId: string, span = RECALL_SPAN): RecallMoment | null {
  const row = one<any>(db, "SELECT session_id FROM audio_lines WHERE world_id = ? AND id = ? AND audience = 'players'", worldId, lineId);
  if (!row) return null;
  const { sessions, by } = playerLines(db, worldId);
  const s = sessions.find((x) => x.id === row.session_id);
  const lines = by.get(row.session_id) ?? [];
  const i = lines.findIndex((l) => l.id === lineId);
  if (!s || i < 0) return null;
  const win = lines.slice(Math.max(0, i - span), Math.min(lines.length, i + span + 1));
  const newest = sessions[sessions.length - 1]?.id;
  return { id: lineId, sessionId: s.id, session: s.name, at: clock(lines[i].startMs), startMs: lines[i].startMs, current: s.id === newest, speakers: [...new Set(win.map((l) => l.speaker))], matched: [], score: 0, lines: win };
}

const newestSession = (db: DB, worldId: string): string | null => one<any>(db, 'SELECT id FROM audio_sessions WHERE world_id = ? ORDER BY started_at DESC LIMIT 1', worldId)?.id ?? null;

export interface RecallRules { roll: boolean; dc: number }
export function recallRules(settings: any): RecallRules {
  const s = settings ?? {};
  const dc = Number(s.squireRecallDc);
  return { roll: s.squireRecallRoll !== false, dc: Number.isFinite(dc) && dc >= 1 && dc <= 40 ? Math.round(dc) : RECALL_DC };
}

/** What the History check for a moment would be: the DC and this player's bonus (from their sheet), and any earlier try. */
export function recallCheck(db: DB, worldId: string, accountId: string, m: RecallMoment, settings: any) {
  const rules = recallRules(settings);
  const dc = rules.dc + (m.current ? 0 : RECALL_OLDER);
  const b = (() => { try { return bonusOf(db, worldId, accountId, 'history', settings); } catch { return null; } })();
  const tried = one<any>(db, 'SELECT total, dc, pass, until_session FROM squire_recall WHERE world_id = ? AND account_id = ? AND line_id = ?', worldId, accountId, m.id);
  const now_ = newestSession(db, worldId);
  // A miss holds until a newer session starts; a pass stays remembered.
  const locked = !!tried && !tried.pass && tried.until_session === now_;
  return { roll: rules.roll, dc, bonus: b?.total ?? 0, adv: b?.roll ?? null, known: b?.total !== null && b?.total !== undefined, tried: tried ? { total: tried.total, dc: tried.dc, pass: !!tried.pass } : null, locked, remembered: !!tried?.pass };
}

/** Settle a History check for a moment's exact words. d20s are the faces rolled (two with advantage or disadvantage). */
export function settleRecall(db: DB, worldId: string, accountId: string, lineId: string, d20s: number[], settings: any) {
  const m = momentAt(db, worldId, lineId);
  if (!m) throw new HttpError(404, 'That moment is not in the players\' transcript');
  const chk = recallCheck(db, worldId, accountId, m, settings);
  const words = { moment: { id: m.id, session: m.session, at: m.at, current: m.current }, lines: m.lines.map((l) => ({ speaker: l.speaker, text: l.text })) };
  if (!chk.roll || chk.remembered) return { pass: true, free: !chk.roll, again: chk.remembered, dc: chk.dc, ...words };
  if (chk.locked) throw new HttpError(409, 'You already tried to remember that exactly this session. It comes back to you next session, or ask your GM.');
  const faces = d20s.filter((n) => Number.isInteger(n) && n >= 1 && n <= 20).slice(0, 2);
  if (!faces.length) throw new HttpError(400, 'Send the d20 you rolled (1 to 20)');
  const die = faces.length === 2 ? (chk.adv === 'dis' ? Math.min(...faces) : Math.max(...faces)) : faces[0];
  const total = chk.adv === 'fail' ? -99 : die + chk.bonus;
  const pass = chk.adv !== 'fail' && total >= chk.dc;
  run(db, `INSERT INTO squire_recall (world_id, account_id, line_id, session_id, until_session, total, dc, pass, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (world_id, account_id, line_id) DO UPDATE SET total = excluded.total, dc = excluded.dc, pass = excluded.pass, until_session = excluded.until_session, at = excluded.at`,
  worldId, accountId, m.id, m.sessionId, newestSession(db, worldId), Math.max(total, -99), chk.dc, pass ? 1 : 0, now());
  const roll = { d20: die, faces, bonus: chk.bonus, total: chk.adv === 'fail' ? null : total, dc: chk.dc };
  if (pass) return { pass: true, roll, ...words };
  // A miss: who spoke and when, not the words.
  return { pass: false, roll, moment: words.moment, speakers: m.speakers, hint: 'It is on the tip of your tongue, but the exact words slip away.' };
}

export interface LastNight { name: string; at: string; /** The players' running notes of it ('' when none were kept). */ notes: string }

/**
 * The newest recorded session that ended, while no published recap covers it: what "what happened last time?" can still be
 * answered from. The notes are the players' running summary, built only from lines every player could read; they are
 * left out when the GM has since kept one of those lines back.
 */
export function unpublishedNight(db: DB, worldId: string): LastNight | null {
  try {
    const s = one<any>(db, "SELECT id, name, started_at, stopped_at FROM audio_sessions s WHERE world_id = ? AND stopped_at IS NOT NULL AND EXISTS (SELECT 1 FROM audio_lines l WHERE l.session_id = s.id AND l.audience = 'players') ORDER BY started_at DESC LIMIT 1", worldId);
    if (!s) return null;
    const out = one(db, `SELECT 1 FROM sessionlog_entries e LEFT JOIN sessionlog_drafts dr ON dr.id = e.draft_id WHERE e.world_id = ? AND e.unpublished_at IS NULL
      AND CASE WHEN dr.id IS NULL THEN e.published_at >= ? ELSE dr.from_at <= ? AND dr.to_at >= ? END`, worldId, s.started_at, s.stopped_at, s.started_at);
    if (out) return null;
    const sum = one<any>(db, "SELECT text, updated_at FROM audio_summaries WHERE session_id = ? AND audience = 'party'", s.id);
    const held = sum && one(db, "SELECT 1 FROM audio_lines WHERE session_id = ? AND audience_override = 'gm' AND updated_at > ?", s.id, sum.updated_at);
    return { name: s.name, at: s.stopped_at, notes: sum && !held ? String(sum.text ?? '').trim() : '' };
  } catch { return null; }
}
/** That session, told to a model: the recap is not out, and what it may say instead. */
export const unpublishedText = (x: LastNight): string => `The last session, "${x.name}" (${x.at.slice(0, 10)}), has no published recap yet: the Game Master still has to publish it. Say so.${x.notes ? ` Until then, the running notes of what the table heard (not checked by the Game Master):\n${x.notes}` : ''}`;
