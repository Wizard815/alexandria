// Scene challenges: a chase, an infiltration, a heist or a debate run as points toward a goal instead of a fight.
// Each check scores (crit +2, success +1, fail 0, crit fail -1); an opposition pool can grow every round (the quarry
// pulls ahead) or on failures (the alarm); thresholds unlock text along the way; trying the same skill again gets
// harder. Players see a bar on their screen and roll their check in the usual roll prompt; the GM runs it from a band
// on every GM page. Light cues (start, point, setback, threshold, won, lost) and the GM's chosen sound effects follow.
//
//   GET    /api/worlds/:world/challenges                  { templates, challenges } (players: shown ones, no DCs or notes)
//   POST   /api/worlds/:world/challenges/c                { template?, title?, size?, ...setup } (GM)
//   PATCH  /api/worlds/:world/challenges/c/:id            setup, title, visibility, sounds, notes, links (GM; not while running for setup)
//   links: { questId?, stepId?, factionId?, clues?: party|gm } on create or patch: won ticks the quest step (lost logs it),
//   the faction's standing moves +1/-1, and each threshold with text is pinned on that clue board. Applied once.
//   DELETE /api/worlds/:world/challenges/c/:id            (GM)
//   POST   /api/worlds/:world/challenges/c/:id/start      (GM)
//   POST   /api/worlds/:world/challenges/c/:id/check      { skill, total?, crit?: high|low, modifier?, outcome?, for? } players (their own) or GM
//   POST   /api/worlds/:world/challenges/c/:id/round      next round (GM)
//   POST   /api/worlds/:world/challenges/c/:id/adjust     { points?, opp? } (GM)
//   POST   /api/worlds/:world/challenges/c/:id/undo       take back the last log line (GM)
//   POST   /api/worlds/:world/challenges/c/:id/end        { result?: won|lost|ended } (GM)
//
// Live event `challenge` { id, cue } with cue start|point|setback|threshold|won|lost|change.
import { Router } from 'express';
import { randomInt } from 'node:crypto';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone, gmAnd } from '../../core/events.ts';
import { HttpError, id as newId, now, parseJson, str } from '../../core/util.ts';
import type { Viewer } from '../../core/policy.ts';
import { ctx } from '../../routes/_shared.ts';
import { addLightHook, lightCue } from '../lights/hooks.ts';
import { postChat } from '../sessionchat/hooks.ts';
import { addMoments } from '../sessionlog/hooks.ts';
import { storyLink } from '../../core/storylinks.ts';
import { pinCard } from '../clueboard/index.ts';
import { OPP_RULES, OUTCOMES, SIZES, TEMPLATES, dcFor, outcomeOf, scoreOf, tally, type Entry, type Outcome, type Setup } from './engine.ts';

const schema = `
CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT 'custom',
  setup TEXT NOT NULL,
  log TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ready',
  result TEXT,
  visibility TEXT NOT NULL DEFAULT 'party',
  sounds TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS challenges_world ON challenges (world_id, status);
`;

const CUES = ['start', 'point', 'setback', 'threshold', 'won', 'lost'] as const;
type Cue = (typeof CUES)[number];
const CUE_LABEL: Record<Cue, [string, string]> = {
  start: ['A challenge starts', '#ffaa00'], point: ['A challenge check scores', '#33dd66'], setback: ['A challenge setback (no points, or the opposition gains)', '#ff3322'],
  threshold: ['A challenge threshold is reached', '#66ccff'], won: ['A challenge is won', '#ffd700'], lost: ['A challenge is lost', '#8800aa'],
};
for (const c of CUES) addLightHook({ key: `challenge-${c}`, label: CUE_LABEL[c][0], from: 'Scene challenges', color: CUE_LABEL[c][1] });

interface CRow { id: string; world_id: string; title: string; template: string; setup: string; log: string; status: string; result: string | null; visibility: string; sounds: string; notes: string; links: string; created_at: string; started_at: string | null; ended_at: string | null }

/** What a challenge is tied to: a quest step (won ticks it), a faction (won +1 standing, lost -1) and a clue board
 *  (each threshold with text is pinned there as a clue). `applied` keeps a result from being applied twice. */
export interface Links { questId?: string; stepId?: string; factionId?: string; clues?: 'party' | 'gm'; applied?: string }
const linksOf = (c: Pick<CRow, 'links'>) => parseJson<Links>(c.links || '{}', {});
const setupOf = (c: CRow) => parseJson<Setup>(c.setup, TEMPLATES.custom);
const logOf = (c: CRow) => parseJson<Entry[]>(c.log, []);
const shownToAll = (c: CRow) => c.visibility === 'party' && c.status !== 'ready';
const canSee = (v: Viewer, c: CRow) => v.role === 'gm' || shownToAll(c);

function cleanSetup(b: any, base: Setup): Setup {
  const int = (v: unknown, f: string, min: number, max: number, dflt: number) => {
    if (v === undefined) return dflt;
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${f} must be a whole number from ${min} to ${max}`);
    return n;
  };
  const oppRule = b.oppRule === undefined ? base.oppRule : String(b.oppRule);
  if (!(OPP_RULES as readonly string[]).includes(oppRule)) throw new HttpError(400, `oppRule must be one of ${OPP_RULES.join(', ')}`);
  const sizeGoal = b.size !== undefined ? SIZES[String(b.size)] : undefined;
  if (b.size !== undefined && !sizeGoal) throw new HttpError(400, `size must be one of ${Object.keys(SIZES).join(', ')}`);
  const skills = b.skills === undefined ? base.skills : (() => {
    if (!Array.isArray(b.skills) || b.skills.length > 20) throw new HttpError(400, 'skills must be a list of up to 20');
    return b.skills.map((k: any, i: number) => {
      const name = String(k?.name ?? '').trim().slice(0, 40);
      if (!name) throw new HttpError(400, `Skill ${i + 1} has no name`);
      return { name, dc: int(k?.dc, `skills[${i}].dc`, 1, 40, 15) };
    });
  })();
  const goal = int(b.goal, 'goal', 1, 100, sizeGoal ?? base.goal);
  const thresholds = b.thresholds === undefined ? base.thresholds.filter((t) => t.at < goal || t.at === goal) : (() => {
    if (!Array.isArray(b.thresholds) || b.thresholds.length > 12) throw new HttpError(400, 'thresholds must be a list of up to 12');
    return b.thresholds.map((t: any, i: number) => ({ at: int(t?.at, `thresholds[${i}].at`, 1, 100, 1), text: String(t?.text ?? '').trim().slice(0, 300) })).sort((a: any, b2: any) => a.at - b2.at);
  })();
  return {
    goal, oppRule: oppRule as Setup['oppRule'], oppGoal: int(b.oppGoal, 'oppGoal', 0, 100, base.oppGoal), oppPerRound: int(b.oppPerRound, 'oppPerRound', 0, 20, base.oppPerRound),
    rounds: int(b.rounds, 'rounds', 0, 50, base.rounds), repeatStep: int(b.repeatStep, 'repeatStep', 0, 10, base.repeatStep), skills, thresholds,
  };
}

function challengeOut(c: CRow, v: Viewer, names: (id: string | null | undefined) => string) {
  const gm = v.role === 'gm';
  const s = setupOf(c);
  const log = logOf(c);
  const t = tally(s, log);
  return {
    id: c.id, title: c.title, template: c.template, status: c.status, result: c.result, visibility: c.visibility, ...(gm ? { links: (({ applied: _a, ...l }) => l)(linksOf(c)) } : {}),
    goal: s.goal, oppRule: s.oppRule, oppGoal: s.oppGoal, oppPerRound: s.oppPerRound, rounds: s.rounds, repeatStep: s.repeatStep,
    points: t.points, opp: t.opp, round: t.round,
    // Players see the skills (with how often each was tried) and the thresholds reached; the DCs and what is ahead stay the GM's.
    skills: s.skills.map((k) => ({ name: k.name, tries: t.uses[k.name.toLowerCase()] ?? 0, ...(gm ? { dc: k.dc, dcNow: dcFor(s, t.uses, k.name) } : {}) })),
    thresholds: s.thresholds.map((th) => ({ at: th.at, reached: t.reached.includes(th.at), text: gm || t.reached.includes(th.at) ? th.text : '' })),
    log: log.slice(-30).map((e) => ({ kind: e.kind, by: e.by ? names(e.by) : '', skill: e.skill ?? '', outcome: e.outcome ?? null, points: e.points ?? 0, opp: e.opp ?? 0, at: e.at, ...(gm ? { dc: e.dc, total: e.total } : {}) })),
    startedAt: c.started_at, endedAt: c.ended_at,
    ...(gm ? { sounds: parseJson<Record<string, string>>(c.sounds, {}), notes: c.notes } : {}),
  };
}

// The session draft: challenges that ended in the session, as the party saw them.
addMoments((db, worldId, from, to) => all<CRow>(db, "SELECT * FROM challenges WHERE world_id = ? AND visibility = 'party' AND ended_at >= ? AND ended_at <= ? ORDER BY ended_at", worldId, from, to)
  .map((c) => { const t = tally(setupOf(c), logOf(c)); return `${c.title}: ${c.result === 'won' ? 'won' : c.result === 'lost' ? 'lost' : 'ended'} with ${t.points} of ${setupOf(c).goal} points.`; }));

const feature: Feature = {
  id: 'challenges',
  schema,
  worldMount: 'challenges',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    const W = (res: any) => ctx(res).world.id;
    const V = (res: any) => ctx(res).viewer;
    const nameOf = (w: string) => (aid: string | null | undefined) => {
      if (!aid) return '';
      const m = one<{ character_name: string | null; display_name: string | null }>(db, 'SELECT m.character_name, a.display_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.account_id = ?', w, aid);
      return m?.character_name || m?.display_name || 'Someone';
    };
    const row = (res: any, cid: string) => {
      const c = one<CRow>(db, 'SELECT * FROM challenges WHERE id = ? AND world_id = ?', cid, W(res));
      if (!c || !canSee(V(res), c)) throw new HttpError(404, 'No such challenge');
      return c;
    };
    const fresh = (cid: string) => one<CRow>(db, 'SELECT * FROM challenges WHERE id = ?', cid)!;
    /** Check a links body: the quest, step and faction must be in this world. */
    const cleanLinks = (w: string, v: unknown, cur: Links): Links => {
      if (v === null) return {};
      if (typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'links must be an object');
      const b = v as Record<string, unknown>;
      const out: Links = { ...cur };
      const idOf = (x: unknown) => (x === null || x === undefined || x === '' ? undefined : String(x).slice(0, 60));
      if ('questId' in b || 'stepId' in b) {
        out.questId = idOf(b.questId ?? cur.questId);
        out.stepId = out.questId ? idOf('stepId' in b ? b.stepId : cur.stepId) : undefined;
        if (out.questId) {
          const q = one<{ steps: string }>(db, 'SELECT steps FROM quests_quests WHERE id = ? AND world_id = ?', out.questId, w);
          if (!q) throw new HttpError(400, 'No such quest');
          if (out.stepId && !parseJson<{ id: string }[]>(q.steps, []).some((x) => x.id === out.stepId)) throw new HttpError(400, 'No such step on that quest');
        }
      }
      if ('factionId' in b) {
        out.factionId = idOf(b.factionId);
        if (out.factionId && !one(db, 'SELECT 1 FROM factions WHERE id = ? AND world_id = ?', out.factionId, w)) throw new HttpError(400, 'No such faction');
      }
      if ('clues' in b) {
        if (b.clues && b.clues !== 'party' && b.clues !== 'gm') throw new HttpError(400, 'clues must be party, gm or empty');
        out.clues = (b.clues || undefined) as Links['clues'];
      }
      for (const k of Object.keys(out) as (keyof Links)[]) if (out[k] === undefined) delete out[k];
      return out;
    };
    /** Players may read this challenge's title (the board, the quest log and the faction's moves are theirs too). */
    const shown = (c: CRow) => c.visibility === 'party';
    /** A threshold reached: pin its text on the linked clue board. */
    const pinThreshold = (w: string, c: CRow, th: { at: number; text: string }) => {
      const l = linksOf(c);
      if (!l.clues || !th.text) return;
      try { pinCard(d, w, l.clues, { kind: 'clue', title: th.text.slice(0, 120), text: shown(c) || l.clues === 'gm' ? `From the scene challenge "${c.title}" (${th.at} points).` : '', ref: `challenge:${c.id}:${th.at}` }); } catch { /* no clue board */ }
    };
    /** A result: tick the quest step (won) or log the setback (lost), and move the faction's standing. Once per challenge. */
    const applyResult = (w: string, c: CRow, result: string) => {
      const l = linksOf(c);
      if (l.applied || (result !== 'won' && result !== 'lost')) return;
      const won = result === 'won';
      const named = shown(c) ? `the scene challenge "${c.title}"` : 'a scene challenge';
      try {
        if (l.questId) storyLink(d, w, 'questOutcome')(d, w, l.questId, { stepId: l.stepId, done: l.stepId && won ? true : undefined, text: `${won ? 'Won' : 'Lost'} ${named}.` });
      } catch { /* quests off */ }
      try { if (l.factionId) storyLink(d, w, 'shiftStanding')(d, w, l.factionId, won ? 1 : -1, shown(c) ? `${won ? 'won' : 'lost'} "${c.title}"` : ''); } catch { /* factions off */ }
      run(db, 'UPDATE challenges SET links = ? WHERE id = ?', JSON.stringify({ ...l, applied: result }), c.id);
    };
    const say = (w: string, c: CRow, text: string) => {
      if (c.visibility !== 'party') return;
      const gm = one<{ account_id: string }>(db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'gm' LIMIT 1", w);
      if (!gm) return;
      try { postChat(d, w, 'table', gm.account_id, 'gm', text); } catch { /* no session open: the bar still shows it */ }
    };
    const tell = (w: string, c: CRow, cue: Cue | 'change') => {
      d.hub.emit(w, 'challenge', { id: c.id, cue }, shownToAll(c) ? everyone : gmAnd());
      if (cue !== 'change') lightCue(d, w, `challenge-${cue}`);
    };
    /** Save a new log, finish the challenge when the tally says so, and send the right cue. */
    const commit = (w: string, c: CRow, log: Entry[], gained: 'point' | 'setback' | null) => {
      const s = setupOf(c);
      const before = tally(s, logOf(c));
      const after = tally(s, log);
      const result = after.result;
      run(db, 'UPDATE challenges SET log = ?, status = ?, result = ?, ended_at = ? WHERE id = ?', JSON.stringify(log), result ? 'ended' : c.status, result ?? c.result, result ? now() : c.ended_at, c.id);
      const next = fresh(c.id);
      const newly = s.thresholds.filter((th) => after.reached.includes(th.at) && !before.reached.includes(th.at));
      for (const th of newly) { say(w, next, `🎯 ${c.title}: ${th.text || `${th.at} points`}`); pinThreshold(w, next, th); }
      if (result) applyResult(w, next, result);
      if (result) say(w, next, result === 'won' ? `🏆 ${c.title}: done! (${after.points} of ${s.goal})` : `💀 ${c.title}: it slips away (${after.points} of ${s.goal}).`);
      tell(w, next, result ? (result === 'won' ? 'won' : 'lost') : newly.length ? 'threshold' : gained ?? 'change');
      return next;
    };

    r.get('/', requirePlayerOrGM, (_req, res) => {
      const w = W(res);
      const v = V(res);
      const cs = all<CRow>(db, "SELECT * FROM challenges WHERE world_id = ? ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'ready' THEN 1 ELSE 2 END, created_at DESC LIMIT 100", w).filter((c) => canSee(v, c));
      res.json({
        templates: v.role === 'gm' ? Object.entries(TEMPLATES).map(([k, t]) => ({ key: k, title: t.title, about: t.about, goal: t.goal })) : [],
        sizes: SIZES, cues: CUES,
        challenges: cs.map((c) => challengeOut(c, v, nameOf(w))),
      });
    });

    r.post('/c', requireGM, (req, res) => {
      const w = W(res);
      const b = req.body ?? {};
      const key = String(b.template ?? 'custom');
      const tpl = TEMPLATES[key];
      if (!tpl) throw new HttpError(400, `template must be one of ${Object.keys(TEMPLATES).join(', ')}`);
      const setup = cleanSetup(b, tpl);
      const title = (str(b.title, 'title', { max: 80, optional: true }) || tpl.title).trim();
      const vis = b.visibility === 'gm' ? 'gm' : 'party';
      if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM challenges WHERE world_id = ?', w)!.n >= 500) throw new HttpError(409, 'A world holds at most 500 challenges');
      const cid = newId('chl_');
      const links = b.links === undefined ? {} : cleanLinks(w, b.links, {});
      run(db, 'INSERT INTO challenges (id, world_id, title, template, setup, visibility, notes, links, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', cid, w, title, key, JSON.stringify(setup), vis, str(b.notes, 'notes', { max: 2000, optional: true }), JSON.stringify(links), now());
      const c = fresh(cid);
      tell(w, c, 'change');
      if (b.start) { run(db, "UPDATE challenges SET status = 'running', started_at = ? WHERE id = ?", now(), cid); const s = fresh(cid); tell(w, s, 'start'); say(w, s, `⚡ ${title}: ${setup.goal} points to win.`); }
      res.status(201).json(challengeOut(fresh(cid), V(res), nameOf(w)));
    });

    r.patch('/c/:id', requireGM, (req, res) => {
      const w = W(res);
      const c = row(res, String(req.params.id));
      const b = req.body ?? {};
      const setupKeys = ['goal', 'size', 'oppRule', 'oppGoal', 'oppPerRound', 'rounds', 'repeatStep', 'skills', 'thresholds'];
      const touchesSetup = setupKeys.some((k) => b[k] !== undefined);
      if (touchesSetup && c.status === 'ended') throw new HttpError(409, 'This challenge is over');
      const setup = touchesSetup ? cleanSetup(b, setupOf(c)) : setupOf(c);
      let sounds = parseJson<Record<string, string>>(c.sounds, {});
      if (b.sounds !== undefined) {
        if (typeof b.sounds !== 'object' || b.sounds === null) throw new HttpError(400, 'sounds must map cues to sound effect names');
        sounds = {};
        for (const [k, v] of Object.entries(b.sounds)) { if (!(CUES as readonly string[]).includes(k)) throw new HttpError(400, `${k} is not a challenge cue`); if (v) sounds[k] = String(v).slice(0, 80); }
      }
      if (b.links !== undefined) run(db, 'UPDATE challenges SET links = ? WHERE id = ?', JSON.stringify({ ...cleanLinks(w, b.links, linksOf(c)), ...(linksOf(c).applied ? { applied: linksOf(c).applied } : {}) }), c.id);
      run(db, 'UPDATE challenges SET title = ?, setup = ?, visibility = ?, sounds = ?, notes = ? WHERE id = ?',
        b.title === undefined ? c.title : str(b.title, 'title', { max: 80 }).trim() || c.title, JSON.stringify(setup), b.visibility === undefined ? c.visibility : b.visibility === 'gm' ? 'gm' : 'party',
        JSON.stringify(sounds), b.notes === undefined ? c.notes : str(b.notes, 'notes', { max: 2000, optional: true }), c.id);
      const next = fresh(c.id);
      // Hidden from the players just now: their screens hear it once more, and let go of it.
      if (shownToAll(c) && !shownToAll(next)) d.hub.emit(w, 'challenge', { id: c.id, cue: 'change' }, everyone);
      else tell(w, next, 'change');
      res.json(challengeOut(next, V(res), nameOf(w)));
    });

    r.delete('/c/:id', requireGM, (req, res) => {
      const c = row(res, String(req.params.id));
      run(db, 'DELETE FROM challenges WHERE id = ?', c.id);
      d.hub.emit(W(res), 'challenge', { id: c.id, cue: 'change' }, shownToAll(c) ? everyone : gmAnd());
      res.json({ ok: true });
    });

    r.post('/c/:id/start', requireGM, (req, res) => {
      const w = W(res);
      const c = row(res, String(req.params.id));
      if (c.status !== 'ready') throw new HttpError(409, c.status === 'running' ? 'It is already running' : 'This challenge is over');
      run(db, "UPDATE challenges SET status = 'running', started_at = ? WHERE id = ?", now(), c.id);
      const s = fresh(c.id);
      tell(w, s, 'start');
      say(w, s, `⚡ ${c.title}: ${setupOf(c).goal} points to win.`);
      res.json(challengeOut(s, V(res), nameOf(w)));
    });

    r.post('/c/:id/check', requirePlayerOrGM, (req, res) => {
      const w = W(res);
      const v = V(res);
      const c = row(res, String(req.params.id));
      if (c.status !== 'running') throw new HttpError(409, 'This challenge is not running');
      const b = req.body ?? {};
      const s = setupOf(c);
      const t = tally(s, logOf(c));
      const skill = str(b.skill, 'skill', { max: 40 }).trim();
      if (!skill) throw new HttpError(400, 'skill is required');
      if (v.role !== 'gm' && s.skills.length && !s.skills.some((k) => k.name.toLowerCase() === skill.toLowerCase())) throw new HttpError(400, `Pick one of the skills: ${s.skills.map((k) => k.name).join(', ')}`);
      let by = v.accountId;
      if (v.role === 'gm' && b.for) {
        if (!one(db, 'SELECT 1 FROM members WHERE world_id = ? AND account_id = ?', w, String(b.for))) throw new HttpError(400, 'for must be a member of this world');
        by = String(b.for);
      }
      const dc = dcFor(s, t.uses, skill);
      let outcome: Outcome;
      let total: number | null = null;
      let d20: number | null = null; // the face, when it was rolled here
      if (b.outcome !== undefined) {
        if (v.role !== 'gm') throw new HttpError(403, 'Only the GM sets an outcome without a roll');
        if (!(OUTCOMES as readonly string[]).includes(String(b.outcome))) throw new HttpError(400, `outcome must be one of ${OUTCOMES.join(', ')}`);
        outcome = b.outcome as Outcome;
      } else {
        let nat: 'high' | 'low' | null = b.crit === 'high' || b.crit === 'low' ? b.crit : null;
        if (b.total !== undefined && b.total !== null) {
          total = Math.round(Number(b.total));
          if (!Number.isFinite(total) || total < -20 || total > 80) throw new HttpError(400, 'total must be a number');
        } else {
          const mod = Math.round(Number(b.modifier ?? 0)) || 0;
          const face = randomInt(1, 21);
          d20 = face;
          nat = face === 20 ? 'high' : face === 1 ? 'low' : null;
          total = face + Math.max(-10, Math.min(20, mod));
        }
        outcome = outcomeOf(total, dc, nat);
      }
      const sc = scoreOf(s, outcome);
      const entry: Entry = { kind: 'check', by, skill, dc, total, outcome, points: sc.points, opp: sc.opp, at: now() };
      const next = commit(w, c, [...logOf(c), entry], sc.points > 0 ? 'point' : 'setback');
      res.json({ outcome, points: sc.points, opp: sc.opp, total, ...(d20 !== null ? { d20 } : {}), challenge: challengeOut(next, v, nameOf(w)) });
    });

    r.post('/c/:id/round', requireGM, (req, res) => {
      const w = W(res);
      const c = row(res, String(req.params.id));
      if (c.status !== 'running') throw new HttpError(409, 'This challenge is not running');
      const s = setupOf(c);
      const next = commit(w, c, [...logOf(c), { kind: 'round', at: now() }], s.oppRule === 'perRound' && s.oppPerRound > 0 ? 'setback' : null);
      res.json(challengeOut(next, V(res), nameOf(w)));
    });

    r.post('/c/:id/adjust', requireGM, (req, res) => {
      const w = W(res);
      const c = row(res, String(req.params.id));
      if (c.status !== 'running') throw new HttpError(409, 'This challenge is not running');
      const points = Math.round(Number(req.body?.points ?? 0)) || 0;
      const opp = Math.round(Number(req.body?.opp ?? 0)) || 0;
      if (!points && !opp) throw new HttpError(400, 'points or opp is required');
      if (Math.abs(points) > 50 || Math.abs(opp) > 50) throw new HttpError(400, 'points and opp must be from -50 to 50');
      const next = commit(w, c, [...logOf(c), { kind: 'adjust', by: V(res).accountId, points, opp, at: now() }], points > 0 ? 'point' : 'setback');
      res.json(challengeOut(next, V(res), nameOf(w)));
    });

    r.post('/c/:id/undo', requireGM, (req, res) => {
      const w = W(res);
      const c = row(res, String(req.params.id));
      const log = logOf(c);
      if (!log.length) throw new HttpError(409, 'Nothing to take back');
      // Taking back the line that finished it opens the challenge again.
      run(db, "UPDATE challenges SET log = ?, status = 'running', result = NULL, ended_at = NULL WHERE id = ?", JSON.stringify(log.slice(0, -1)), c.id);
      tell(w, fresh(c.id), 'change');
      res.json(challengeOut(fresh(c.id), V(res), nameOf(w)));
    });

    r.post('/c/:id/end', requireGM, (req, res) => {
      const w = W(res);
      const c = row(res, String(req.params.id));
      if (c.status === 'ended') throw new HttpError(409, 'This challenge is over');
      const result = ['won', 'lost'].includes(String(req.body?.result)) ? String(req.body.result) : 'ended';
      run(db, "UPDATE challenges SET status = 'ended', result = ?, ended_at = ? WHERE id = ?", result, now(), c.id);
      const next = fresh(c.id);
      if (result !== 'ended') { say(w, next, result === 'won' ? `🏆 ${c.title}: done!` : `💀 ${c.title}: it slips away.`); applyResult(w, next, result); }
      tell(w, next, result === 'won' ? 'won' : result === 'lost' ? 'lost' : 'change');
      res.json(challengeOut(next, V(res), nameOf(w)));
    });

    return r;
  },
  mcpTools: [
    { name: 'list_challenges', description: 'Scene challenges (chases, infiltrations, heists, debates, research): points toward the goal, the opposition, the round, the skills to use and the thresholds reached. Players see shown challenges only, without DCs.', props: {}, call: () => ({ method: 'GET', path: '/challenges' }) },
    { name: 'start_challenge', write: true, gmOnly: true, description: 'GM: set up a scene challenge from a template (chase, montage, infiltration, research, influence, heist, custom) and start it. size quick|standard|long|epic sets the goal; skills [{name, dc}] and thresholds [{at, text}] replace the template\'s. questId+stepId: winning ticks that quest step; factionId: won +1 standing, lost -1; clues party|gm pins each threshold\'s text on that clue board.', props: { questId: { type: 'string' }, stepId: { type: 'string' }, factionId: { type: 'string' }, clues: { type: 'string', enum: ['party', 'gm'] }, template: { type: 'string', enum: Object.keys(TEMPLATES) }, title: { type: 'string' }, size: { type: 'string', enum: Object.keys(SIZES) }, skills: { type: 'array', items: { type: 'object' } }, thresholds: { type: 'array', items: { type: 'object' } } }, required: ['template'], call: ({ questId, stepId, factionId, clues, ...a }) => ({ method: 'POST', path: '/challenges/c', body: { ...a, start: true, ...(questId || factionId || clues ? { links: { questId, stepId, factionId, clues } } : {}) } }) },
    { name: 'score_challenge', write: true, gmOnly: true, description: 'GM: score a check in a running challenge by id: skill and either the roll total (the DC is applied) or an outcome (crit, success, fail, critfail). for is the player\'s account id.', props: { challengeId: { type: 'string' }, skill: { type: 'string' }, total: { type: 'integer' }, outcome: { type: 'string', enum: [...OUTCOMES] }, for: { type: 'string' } }, required: ['challengeId', 'skill'], call: (a) => ({ method: 'POST', path: `/challenges/c/${encodeURIComponent(a.challengeId)}/check`, body: { skill: a.skill, total: a.total, outcome: a.outcome, for: a.for } }) },
  ],
};

export default feature;
