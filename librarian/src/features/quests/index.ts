// Quest Log and Job Board: the party's quests with who gave them, where, the steps (some hidden from players until
// the GM reveals them), the reward and a deadline on the world clock. A quest can sit on a town's job board: the
// players vote to take it or pass, the GM accepts it for the party, and on Done the coin reward goes to the party
// purse. Other addons make quests with createQuest (a rumour turned into a lead, a faction's job).
//
//   GET    /api/worlds/:world/quests                   { quests, board, here } (players: party quests only, no hidden steps)
//   POST   /api/worlds/:world/quests/q                 a new quest (GM)
//   GET    /api/worlds/:world/quests/q/:id             one quest with its log
//   PATCH  /api/worlds/:world/quests/q/:id             any field (GM)
//   DELETE /api/worlds/:world/quests/q/:id             (GM)
//   POST   /api/worlds/:world/quests/q/:id/status      { status, pay?: true, note? } (GM) rumoured|posted|active|done|failed|dropped
//   POST   /api/worlds/:world/quests/q/:id/step        { stepId, done?, hidden? } (GM)
//   POST   /api/worlds/:world/quests/q/:id/vote        { vote: take|pass|'' } (players, posted jobs)
//   POST   /api/worlds/:world/quests/q/:id/note        { text } a player's note on a party quest (theirs to read, GM too)
//
// Live event `quests` (no data) on any change. Party-visible changes become lines in the session draft (addMoments).
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone, gmAnd } from '../../core/events.ts';
import { addAlertSource } from '../../core/alerts.ts';
import { balance, money } from '../../core/coin.ts';
import { HttpError, id as newId, now, parseJson, str } from '../../core/util.ts';
import type { Viewer } from '../../core/policy.ts';
import { ctx } from '../../routes/_shared.ts';
import { getClock } from '../clock/api.ts';
import { offerStoryLinks, storyLink } from '../../core/storylinks.ts';
import { partyWhere } from '../travel/store.ts';
import { addMoments } from '../sessionlog/hooks.ts';

const schema = `
CREATE TABLE IF NOT EXISTS quests_quests (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  giver_id TEXT,
  giver_name TEXT NOT NULL DEFAULT '',
  place_label TEXT NOT NULL DEFAULT '',
  place_page_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  visibility TEXT NOT NULL DEFAULT 'party',
  reward_cp INTEGER NOT NULL DEFAULT 0,
  reward_text TEXT NOT NULL DEFAULT '',
  deadline_min INTEGER,
  steps TEXT NOT NULL DEFAULT '[]',
  gm_notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  paid INTEGER NOT NULL DEFAULT 0,
  giver_faction_id TEXT,
  standing_by INTEGER NOT NULL DEFAULT 1,
  standing_applied TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS quests_quests_world ON quests_quests (world_id, status);
CREATE TABLE IF NOT EXISTS quests_votes (
  quest_id TEXT NOT NULL REFERENCES quests_quests(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  vote TEXT NOT NULL,
  PRIMARY KEY (quest_id, account_id)
);
CREATE TABLE IF NOT EXISTS quests_log (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  quest_id TEXT NOT NULL REFERENCES quests_quests(id) ON DELETE CASCADE,
  account_id TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  party INTEGER NOT NULL DEFAULT 1,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS quests_log_world ON quests_log (world_id, at);
`;

export const STATUSES = ['rumoured', 'posted', 'active', 'done', 'failed', 'dropped'] as const;
export type Status = (typeof STATUSES)[number];
const OPEN: Status[] = ['rumoured', 'posted', 'active'];
const STATUS_WORD: Record<Status, string> = { rumoured: 'heard of', posted: 'posted on the job board', active: 'taken on', done: 'done', failed: 'failed', dropped: 'dropped' };
const MAX_QUESTS = 1000;
const MAX_STEPS = 30;

export interface Step { id: string; text: string; done: boolean; hidden: boolean }
interface QRow {
  id: string; world_id: string; title: string; summary: string; giver_id: string | null; giver_name: string; place_label: string; place_page_id: string | null;
  status: Status; visibility: string; reward_cp: number; reward_text: string; deadline_min: number | null; steps: string; gm_notes: string; source: string; paid: number; giver_faction_id: string | null; standing_by: number; standing_applied: string | null; created_at: string; updated_at: string;
}
export interface QuestInput {
  title: string; summary?: string; giverId?: string | null; giverName?: string; placeLabel?: string; placePageId?: string | null;
  status?: Status; visibility?: 'gm' | 'party'; rewardCp?: number; rewardText?: string; deadlineMin?: number | null;
  steps?: (string | { text: string; hidden?: boolean; done?: boolean })[]; gmNotes?: string; source?: string;
  giverFactionId?: string | null; standingBy?: number;
}

const clockMin = (db: DB, w: string): number | null => { try { return getClock(db, w).minutes; } catch { return null; } };
const canSee = (v: Viewer, q: QRow) => v.role === 'gm' || q.visibility === 'party';
const stepsOf = (q: QRow) => parseJson<Step[]>(q.steps, []);

function cleanSteps(v: unknown, keep: Step[] = []): Step[] {
  if (!Array.isArray(v)) throw new HttpError(400, 'steps must be a list');
  if (v.length > MAX_STEPS) throw new HttpError(400, `A quest has at most ${MAX_STEPS} steps`);
  const known = new Map(keep.map((s) => [s.id, s]));
  return v.map((x: any, i) => {
    const text = String(typeof x === 'string' ? x : x?.text ?? '').trim().slice(0, 300);
    if (!text) throw new HttpError(400, `Step ${i + 1} is empty`);
    const prev = typeof x === 'object' && x?.id ? known.get(String(x.id)) : undefined;
    return { id: prev?.id ?? newId('qst_'), text, done: typeof x === 'object' && x?.done !== undefined ? !!x.done : prev?.done ?? false, hidden: typeof x === 'object' && x?.hidden !== undefined ? !!x.hidden : prev?.hidden ?? false };
  });
}

const giverName = (db: DB, w: string, q: Pick<QRow, 'giver_id' | 'giver_name'>, v: Viewer) => {
  if (q.giver_id) {
    const p = one<{ name: string; visibility: string }>(db, 'SELECT name, visibility FROM people WHERE id = ? AND world_id = ?', q.giver_id, w);
    if (p && (v.role === 'gm' || p.visibility === 'party')) return p.name;
  }
  return q.giver_name;
};

function questOut(db: DB, q: QRow, v: Viewer, full = false) {
  const gm = v.role === 'gm';
  const nowMin = clockMin(db, q.world_id);
  const votes = all<{ account_id: string; vote: string }>(db, 'SELECT account_id, vote FROM quests_votes WHERE quest_id = ?', q.id);
  return {
    id: q.id, title: q.title, summary: q.summary, giver: giverName(db, q.world_id, q, v), giverId: gm ? q.giver_id : undefined,
    giverFaction: (() => { if (!q.giver_faction_id) return null; const f = one<{ id: string; name: string; visibility: string }>(db, 'SELECT id, name, visibility FROM factions WHERE id = ?', q.giver_faction_id); return f && (gm || f.visibility === 'party') ? { id: f.id, name: f.name } : null; })(),
    ...(gm ? { standingBy: q.standing_by } : {}),
    place: q.place_label, placePageId: q.place_page_id, status: q.status, visibility: q.visibility,
    reward: { cp: q.reward_cp, text: q.reward_text, label: [q.reward_cp ? money(q.reward_cp) : '', q.reward_text].filter(Boolean).join(' + ') }, paid: !!q.paid,
    deadline: q.deadline_min === null ? null : { minutes: q.deadline_min, left: nowMin === null ? null : q.deadline_min - nowMin },
    steps: stepsOf(q).filter((s) => gm || !s.hidden),
    hiddenSteps: gm ? undefined : stepsOf(q).filter((s) => s.hidden).length,
    votes: { take: votes.filter((x) => x.vote === 'take').length, pass: votes.filter((x) => x.vote === 'pass').length, mine: votes.find((x) => x.account_id === v.accountId)?.vote ?? '', who: gm ? votes : undefined },
    updatedAt: q.updated_at,
    ...(gm ? { gmNotes: q.gm_notes, source: q.source } : {}),
    ...(full ? { log: all<any>(db, `SELECT account_id, kind, text, at FROM quests_log WHERE quest_id = ? ${gm ? '' : 'AND (party = 1 OR account_id = ?)'} ORDER BY at, rowid`, ...(gm ? [q.id] : [q.id, v.accountId])).map((l) => ({ accountId: l.account_id, kind: l.kind, text: l.text, at: l.at })) } : {}),
  };
}

const log = (db: DB, q: Pick<QRow, 'id' | 'world_id'>, kind: string, text: string, o: { by?: string | null; party?: boolean } = {}) =>
  run(db, 'INSERT INTO quests_log (id, world_id, quest_id, account_id, kind, text, party, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId('qlg_'), q.world_id, q.id, o.by ?? null, kind, text.slice(0, 500), o.party === false ? 0 : 1, now());

/** From another addon (a scene challenge won or lost): tick a step and/or write a line in the quest's log.
 *  Returns false when the quest or step is gone. */
export function questOutcome(d: Pick<Deps, 'db' | 'hub'>, worldId: string, questId: string, o: { stepId?: string; done?: boolean; text: string }): boolean {
  const q = one<QRow>(d.db, 'SELECT * FROM quests_quests WHERE id = ? AND world_id = ?', questId, worldId);
  if (!q) return false;
  const steps = stepsOf(q);
  const s = o.stepId ? steps.find((x) => x.id === o.stepId) : undefined;
  if (o.stepId && !s) return false;
  if (s && o.done !== undefined) {
    s.done = o.done;
    run(d.db, 'UPDATE quests_quests SET steps = ?, updated_at = ? WHERE id = ?', JSON.stringify(steps), now(), q.id);
  }
  log(d.db, q, 'step', o.text, { party: q.visibility === 'party' && !s?.hidden });
  d.hub.emit(worldId, 'quests', {}, everyone);
  return true;
}

/** Make a quest (other addons use this: a rumour followed up, a faction's job). Returns its id. */
const standingByOf = (v: unknown) => {
  if (v === undefined || v === null || v === '') return 1;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > 3) throw new HttpError(400, 'standingBy must be 0 to 3');
  return n;
};

/** A quest finished: standing with whoever gave it moves (+standingBy when done, - when failed or dropped). Once. */
function applyStanding(d: Pick<Deps, 'db' | 'hub'>, q: QRow, status: Status) {
  if (q.standing_applied || q.standing_by <= 0 || !['done', 'failed', 'dropped'].includes(status)) return;
  if (!q.giver_faction_id && !q.giver_id) return;
  const by = status === 'done' ? q.standing_by : -q.standing_by;
  // Players read a shown faction's moves: a quest they can't see is not named there.
  const note = q.visibility === 'party' ? `${status === 'done' ? 'did' : status === 'failed' ? 'failed' : 'dropped'} "${q.title}"` : '';
  try { if (q.giver_faction_id) storyLink(d, q.world_id, 'shiftStanding')(d, q.world_id, q.giver_faction_id, by, note); } catch { /* factions off */ }
  try { if (q.giver_id) storyLink(d, q.world_id, 'shiftPersonStanding')(d, q.world_id, q.giver_id, by, note); } catch { /* factions off */ }
  run(d.db, 'UPDATE quests_quests SET standing_applied = ? WHERE id = ?', status, q.id);
}

export function createQuest(d: Pick<Deps, 'db' | 'hub'>, worldId: string, b: QuestInput, by: string | null = null): string {
  const { db } = d;
  if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM quests_quests WHERE world_id = ?', worldId)!.n >= MAX_QUESTS) throw new HttpError(409, `A world holds at most ${MAX_QUESTS} quests`);
  const title = String(b.title ?? '').trim().slice(0, 120);
  if (!title) throw new HttpError(400, 'title is required');
  const status = b.status ?? 'active';
  if (!(STATUSES as readonly string[]).includes(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}`);
  const vis = b.visibility ?? 'party';
  if (vis !== 'gm' && vis !== 'party') throw new HttpError(400, 'visibility must be gm or party');
  if (b.giverId && !one(db, 'SELECT 1 FROM people WHERE id = ? AND world_id = ?', b.giverId, worldId)) throw new HttpError(400, 'giverId must be one of this world\'s people');
  if (b.giverFactionId && !one(db, 'SELECT 1 FROM factions WHERE id = ? AND world_id = ?', b.giverFactionId, worldId)) throw new HttpError(400, 'giverFactionId must be one of this world\'s factions');
  const reward = Math.max(0, Math.round(Number(b.rewardCp ?? 0)) || 0);
  const qid = newId('qst_');
  run(db, `INSERT INTO quests_quests (id, world_id, title, summary, giver_id, giver_name, place_label, place_page_id, status, visibility, reward_cp, reward_text, deadline_min, steps, gm_notes, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    qid, worldId, title, String(b.summary ?? '').slice(0, 2000), b.giverId ?? null, String(b.giverName ?? '').slice(0, 80), String(b.placeLabel ?? '').slice(0, 120), b.placePageId ?? null,
    status, vis, reward, String(b.rewardText ?? '').slice(0, 300), b.deadlineMin ?? null, JSON.stringify(cleanSteps(b.steps ?? [])), String(b.gmNotes ?? '').slice(0, 4000), String(b.source ?? '').slice(0, 120), now(), now());
  if (b.giverFactionId || b.standingBy !== undefined) run(db, 'UPDATE quests_quests SET giver_faction_id = ?, standing_by = ? WHERE id = ?', b.giverFactionId ?? null, standingByOf(b.standingBy), qid);
  log(db, { id: qid, world_id: worldId }, 'status', `${title}: ${STATUS_WORD[status]}`, { by, party: vis === 'party' });
  d.hub.emit(worldId, 'quests', {}, everyone);
  return qid;
}

/** Open quests by place, for other addons (shops, travel arrivals): titles the party can see. */
export function openQuestsAt(db: DB, worldId: string, place: string): { id: string; title: string; status: Status }[] {
  return all<any>(db, `SELECT id, title, status FROM quests_quests WHERE world_id = ? AND visibility = 'party' AND status IN ('posted', 'active') AND place_label = ? COLLATE NOCASE ORDER BY updated_at DESC`, worldId, place.trim());
}

// The session draft gets the party's quest news (taken on, done, failed...).
addMoments((db, worldId, from, to) => all<{ text: string }>(db, 'SELECT text FROM quests_log WHERE world_id = ? AND party = 1 AND kind = \'status\' AND at >= ? AND at <= ? ORDER BY at', worldId, from, to).map((x) => `Quest ${x.text}.`));

// Glance: a party quest due within a day; for the GM, a posted job most of the party voted to take.
addAlertSource((d, w, slug, accountId, isGM) => {
  const out: any[] = [];
  const nowMin = clockMin(d.db, w);
  if (nowMin !== null) {
    for (const q of all<QRow>(d.db, `SELECT * FROM quests_quests WHERE world_id = ? AND status = 'active' AND deadline_min IS NOT NULL AND deadline_min >= ? AND deadline_min <= ? ${isGM ? '' : "AND visibility = 'party'"}`, w, nowMin, nowMin + 24 * 60)) {
      out.push({ id: `quest-due-${q.id}-${q.deadline_min}`, kind: 'night', title: `Due soon: ${q.title}`, body: 'Less than a day left on the world clock.', path: `/w/${slug}/${isGM ? 'gm/' : ''}quests` });
    }
  }
  if (isGM) {
    const players = one<{ n: number }>(d.db, "SELECT COUNT(*) AS n FROM members WHERE world_id = ? AND role = 'player'", w)!.n;
    for (const q of all<QRow>(d.db, "SELECT * FROM quests_quests WHERE world_id = ? AND status = 'posted'", w)) {
      const take = one<{ n: number }>(d.db, "SELECT COUNT(*) AS n FROM quests_votes WHERE quest_id = ? AND vote = 'take'", q.id)!.n;
      if (players && take * 2 > players) out.push({ id: `quest-vote-${q.id}`, kind: 'request', title: `The party wants a job: ${q.title}`, body: `${take} of ${players} players voted to take it.`, path: `/w/${slug}/gm/quests` });
    }
  }
  return out;
});

offerStoryLinks('quests', { createQuest, questOutcome });

const feature: Feature = {
  id: 'quests',
  schema,
  worldMount: 'quests',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    const W = (res: any) => ctx(res).world.id;
    const V = (res: any) => ctx(res).viewer;
    const changed = (w: string) => d.hub.emit(w, 'quests', {}, everyone);
    const row = (res: any, qid: string) => {
      const q = one<QRow>(db, 'SELECT * FROM quests_quests WHERE id = ? AND world_id = ?', qid, W(res));
      if (!q || !canSee(V(res), q)) throw new HttpError(404, 'No such quest');
      return q;
    };
    const input = (res: any, b: any): QuestInput => ({
      title: b.title, summary: b.summary === undefined ? undefined : str(b.summary, 'summary', { max: 2000, optional: true }),
      giverId: b.giverId || null, giverName: b.giverName, placeLabel: b.placeLabel ?? b.place, placePageId: b.placePageId || null,
      status: b.status, visibility: b.visibility, rewardCp: b.rewardCp, rewardText: b.rewardText,
      deadlineMin: deadlineOf(res, b) ?? null, steps: b.steps, gmNotes: b.gmNotes, source: b.source,
      giverFactionId: b.giverFactionId || null, standingBy: b.standingBy,
    });
    /** deadlineMin (world minutes) or deadlineDays (from now on the world clock); null clears it. */
    const deadlineOf = (res: any, b: any): number | null | undefined => {
      if (b.deadlineDays !== undefined && b.deadlineDays !== null && b.deadlineDays !== '') {
        const n = Number(b.deadlineDays);
        if (!Number.isFinite(n) || n < 0 || n > 3650) throw new HttpError(400, 'deadlineDays must be a number of days from 0 to 3650');
        const at = clockMin(db, W(res));
        if (at === null) throw new HttpError(409, 'The world clock is not set up');
        return at + Math.round(n * 24 * 60);
      }
      if (b.deadlineMin === undefined) return undefined;
      if (b.deadlineMin === null || b.deadlineMin === '') return null;
      const n = Math.round(Number(b.deadlineMin));
      if (!Number.isFinite(n)) throw new HttpError(400, 'deadlineMin must be a number');
      return n;
    };
    const here = (w: string) => { try { return partyWhere(db, w).placeLabel || ''; } catch { return ''; } };

    r.get('/', requirePlayerOrGM, (_req, res) => {
      const w = W(res);
      const v = V(res);
      const qs = all<QRow>(db, 'SELECT * FROM quests_quests WHERE world_id = ? ORDER BY CASE status WHEN \'active\' THEN 0 WHEN \'posted\' THEN 1 WHEN \'rumoured\' THEN 2 ELSE 3 END, updated_at DESC', w).filter((q) => canSee(v, q));
      const at = here(w);
      res.json({ statuses: STATUSES, here: at, clock: clockMin(db, w), quests: qs.map((q) => questOut(db, q, v)), boards: [...new Set(qs.filter((q) => q.status === 'posted').map((q) => q.place_label || ''))] });
    });

    r.post('/q', requireGM, (req, res) => {
      const b = req.body ?? {};
      const qid = createQuest(d, W(res), input(res, b), V(res).accountId);
      res.status(201).json(questOut(db, one<QRow>(db, 'SELECT * FROM quests_quests WHERE id = ?', qid)!, V(res), true));
    });

    r.get('/q/:id', requirePlayerOrGM, (req, res) => res.json(questOut(db, row(res, String(req.params.id)), V(res), true)));

    r.patch('/q/:id', requireGM, (req, res) => {
      const w = W(res);
      const q = row(res, String(req.params.id));
      const b = req.body ?? {};
      const t = b.title === undefined ? q.title : String(b.title).trim().slice(0, 120);
      if (!t) throw new HttpError(400, 'title cannot be empty');
      if (b.visibility !== undefined && b.visibility !== 'gm' && b.visibility !== 'party') throw new HttpError(400, 'visibility must be gm or party');
      if (b.giverId && !one(db, 'SELECT 1 FROM people WHERE id = ? AND world_id = ?', b.giverId, w)) throw new HttpError(400, 'giverId must be one of this world\'s people');
      const dl = deadlineOf(res, b);
      if (b.giverFactionId && !one(db, 'SELECT 1 FROM factions WHERE id = ? AND world_id = ?', b.giverFactionId, w)) throw new HttpError(400, 'giverFactionId must be one of this world\'s factions');
      if (b.giverFactionId !== undefined || b.standingBy !== undefined) run(db, 'UPDATE quests_quests SET giver_faction_id = ?, standing_by = ? WHERE id = ?',
        b.giverFactionId === undefined ? q.giver_faction_id : b.giverFactionId || null, b.standingBy === undefined ? q.standing_by : standingByOf(b.standingBy), q.id);
      run(db, `UPDATE quests_quests SET title = ?, summary = ?, giver_id = ?, giver_name = ?, place_label = ?, place_page_id = ?, visibility = ?, reward_cp = ?, reward_text = ?, deadline_min = ?, steps = ?, gm_notes = ?, updated_at = ? WHERE id = ?`,
        t, b.summary === undefined ? q.summary : String(b.summary).slice(0, 2000),
        b.giverId === undefined ? q.giver_id : b.giverId || null, b.giverName === undefined ? q.giver_name : String(b.giverName).slice(0, 80),
        (b.placeLabel ?? b.place) === undefined ? q.place_label : String(b.placeLabel ?? b.place).slice(0, 120), b.placePageId === undefined ? q.place_page_id : b.placePageId || null,
        b.visibility ?? q.visibility, b.rewardCp === undefined ? q.reward_cp : Math.max(0, Math.round(Number(b.rewardCp)) || 0), b.rewardText === undefined ? q.reward_text : String(b.rewardText).slice(0, 300),
        dl === undefined ? q.deadline_min : dl, b.steps === undefined ? q.steps : JSON.stringify(cleanSteps(b.steps, stepsOf(q))), b.gmNotes === undefined ? q.gm_notes : String(b.gmNotes).slice(0, 4000), now(), q.id);
      changed(w);
      res.json(questOut(db, one<QRow>(db, 'SELECT * FROM quests_quests WHERE id = ?', q.id)!, V(res), true));
    });

    r.delete('/q/:id', requireGM, (req, res) => {
      const q = row(res, String(req.params.id));
      run(db, 'DELETE FROM quests_quests WHERE id = ?', q.id);
      changed(W(res));
      res.json({ ok: true });
    });

    r.post('/q/:id/status', requireGM, (req, res) => {
      const w = W(res);
      const q = row(res, String(req.params.id));
      const status = String(req.body?.status ?? '') as Status;
      if (!(STATUSES as readonly string[]).includes(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}`);
      let paid = '';
      tx(db, () => {
        run(db, 'UPDATE quests_quests SET status = ?, updated_at = ? WHERE id = ?', status, now(), q.id);
        if (status === 'active') run(db, 'DELETE FROM quests_votes WHERE quest_id = ?', q.id);
        if (status === 'done' && req.body?.pay && q.reward_cp > 0 && !q.paid) {
          run(db, `INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, 'party', ?, ?, ?, ?, 'approved')`, newId('led_'), w, q.reward_cp, `Quest reward: ${q.title}`.slice(0, 200), V(res).accountId, now());
          run(db, 'UPDATE quests_quests SET paid = 1 WHERE id = ?', q.id);
          paid = money(q.reward_cp);
        }
        const note = str(req.body?.note, 'note', { max: 300, optional: true });
        log(db, q, 'status', `${q.title}: ${STATUS_WORD[status]}${paid ? ` (${paid} to the party purse)` : ''}${note ? `. ${note}` : ''}`, { by: V(res).accountId, party: q.visibility === 'party' });
      });
      if (paid) d.hub.emit(w, 'coin', { owner: 'party', balance: balance(db, w, 'party') }, everyone);
      applyStanding(d, one<QRow>(db, 'SELECT * FROM quests_quests WHERE id = ?', q.id)!, status);
      changed(w);
      res.json(questOut(db, one<QRow>(db, 'SELECT * FROM quests_quests WHERE id = ?', q.id)!, V(res), true));
    });

    r.post('/q/:id/step', requireGM, (req, res) => {
      const q = row(res, String(req.params.id));
      const steps = stepsOf(q);
      const s = steps.find((x) => x.id === String(req.body?.stepId ?? ''));
      if (!s) throw new HttpError(404, 'No such step');
      const wasHidden = s.hidden;
      if (req.body?.done !== undefined) s.done = !!req.body.done;
      if (req.body?.hidden !== undefined) s.hidden = !!req.body.hidden;
      run(db, 'UPDATE quests_quests SET steps = ?, updated_at = ? WHERE id = ?', JSON.stringify(steps), now(), q.id);
      const party = q.visibility === 'party' && !s.hidden;
      if (req.body?.done !== undefined) log(db, q, 'step', `${s.done ? 'Done' : 'Not done'}: ${s.text}`, { by: V(res).accountId, party });
      else if (wasHidden && !s.hidden) log(db, q, 'step', `New step: ${s.text}`, { by: V(res).accountId, party });
      changed(W(res));
      res.json(questOut(db, one<QRow>(db, 'SELECT * FROM quests_quests WHERE id = ?', q.id)!, V(res), true));
    });

    r.post('/q/:id/vote', requirePlayerOrGM, (req, res) => {
      const v = V(res);
      const q = row(res, String(req.params.id));
      if (q.status !== 'posted') throw new HttpError(409, 'Only a job on the board takes votes');
      const vote = String(req.body?.vote ?? '');
      if (!['take', 'pass', ''].includes(vote)) throw new HttpError(400, 'vote must be take, pass or empty');
      if (!vote) run(db, 'DELETE FROM quests_votes WHERE quest_id = ? AND account_id = ?', q.id, v.accountId);
      else run(db, 'INSERT INTO quests_votes (quest_id, account_id, vote) VALUES (?, ?, ?) ON CONFLICT (quest_id, account_id) DO UPDATE SET vote = excluded.vote', q.id, v.accountId, vote);
      changed(W(res));
      res.json(questOut(db, q, v));
    });

    r.post('/q/:id/note', requirePlayerOrGM, (req, res) => {
      const v = V(res);
      const q = row(res, String(req.params.id));
      const text = str(req.body?.text, 'text', { max: 500 }).trim();
      if (!text) throw new HttpError(400, 'text is required');
      // A player's note is theirs and the GM's (party: false keeps it out of the session draft and other players' view).
      log(db, q, 'note', text, { by: v.accountId, party: false });
      d.hub.emit(W(res), 'quests', {}, gmAnd(v.accountId));
      res.json(questOut(db, q, v, true));
    });

    return r;
  },
  mcpTools: [
    { name: 'list_quests', description: 'The quest log: open and finished quests (title, giver, place, status, steps, reward, deadline in world minutes and how much is left) and jobs on the job board with the party\'s votes. Players see party quests only, without hidden steps.', props: {}, call: () => ({ method: 'GET', path: '/quests' }) },
    { name: 'make_quest', write: true, gmOnly: true, description: 'GM: add a quest to the log. status: rumoured (heard of), posted (on a job board at placeLabel), active (taken on). steps: short strings or {text, hidden}. rewardCp is coin in copper (100 = 1 gp). deadlineDays counts from now on the world clock. visibility gm keeps it from the players.', props: { title: { type: 'string' }, summary: { type: 'string' }, giverName: { type: 'string' }, placeLabel: { type: 'string' }, status: { type: 'string', enum: [...STATUSES] }, visibility: { type: 'string', enum: ['gm', 'party'] }, rewardCp: { type: 'integer' }, rewardText: { type: 'string' }, deadlineDays: { type: 'number' }, steps: { type: 'array', items: { type: 'string' } } }, required: ['title'], call: (a) => ({ method: 'POST', path: '/quests/q', body: a }) },
    { name: 'set_quest_status', write: true, gmOnly: true, description: 'GM: move a quest on (by quest id): active, done, failed, dropped, posted or rumoured. pay true on done pays the coin reward into the party purse.', props: { questId: { type: 'string' }, status: { type: 'string', enum: [...STATUSES] }, pay: { type: 'boolean' }, note: { type: 'string' } }, required: ['questId', 'status'], call: (a) => ({ method: 'POST', path: `/quests/q/${encodeURIComponent(a.questId)}/status`, body: { status: a.status, pay: a.pay, note: a.note } }) },
  ],
};

export default feature;
