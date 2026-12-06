// Quick events (recall, notice, saving throw, timed choice, party vote,
// reaction...). The GM sends one, the chosen players get a prompt with a
// timer, answer, and the GM resolves it. Players never see the DC or the
// success/fail text until it is resolved, and then only their own outcome.
import { Router } from 'express';
import { randomInt } from 'node:crypto';
import type { Deps } from '../app.ts';
import { audit } from '../app.ts';
import { one, all, run } from '../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../core/auth.ts';
import { gmAnd } from '../core/events.ts';
import type { Viewer } from '../core/policy.ts';
import { HttpError, id, int, now, oneOf, parseJson, str } from '../core/util.ts';
import { ctx, isGM, me, memberIds, settings } from './_shared.ts';
import { answerQuick, audienceOf, CHECKS, viewOf } from '../core/quickAnswer.ts';
export { answerQuick, isCheck } from '../core/quickAnswer.ts';

const KINDS = ['recall', 'notice', 'save', 'read', 'group', 'contest', 'choice', 'vote', 'reaction', 'twist', 'passive'] as const;

/**
 * A player's passive score for a skill (Perception, Insight, Investigation...): the Stats module's "Passive <skill>"
 * entry, else the imported character's passive number. Null when the sheet has neither.
 */
export function passiveOf(db: Deps['db'], worldId: string, accountId: string, skill: string): number | null {
  const mods = parseJson<any[]>(one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId)?.modules, []);
  if (!Array.isArray(mods)) return null;
  const want = `passive ${skill}`.toLowerCase().replace(/\s+/g, ' ').trim();
  const row = mods.find((m) => m?.type === 'stats')?.data?.entries?.find((e: any) => String(e?.label ?? '').toLowerCase().replace(/\s+/g, ' ').trim() === want);
  const n = row ? parseInt(String(row.value ?? '').replace(/[^\d-]/g, ''), 10) : NaN;
  if (Number.isInteger(n)) return n;
  const c = mods.find((m) => m?.type === 'character')?.data;
  const v = c?.[`passive${skill.charAt(0).toUpperCase()}${skill.slice(1).toLowerCase()}`];
  return Number.isInteger(v) ? v : null;
}

export default function quickRoutes(d: Deps) {
  const r = Router({ mergeParams: true });
  const { db } = d;
  const audienceIds = (ev: any, worldId: string): string[] => audienceOf(d, ev, worldId);
  const view = (ev: any, v: Viewer, worldId: string) => viewOf(d, ev, v, worldId);
  const push = (ev: any, worldId: string) => d.hub.emitPer(worldId, 'quick-event', (v) => view(ev, v, worldId));
  const load = (res: any, eid: string) => {
    const ev = one<any>(db, 'SELECT * FROM quick_events WHERE id = ? AND world_id = ?', eid, ctx(res).world.id);
    if (!ev) throw new HttpError(404, 'Event not found');
    return ev;
  };

  r.get('/', (_req, res) => {
    const c = ctx(res);
    const rows = all<any>(db, 'SELECT * FROM quick_events WHERE world_id = ? ORDER BY created_at DESC LIMIT 50', c.world.id);
    res.json(rows.map((ev) => view(ev, c.viewer, c.world.id)).filter(Boolean));
  });

  r.post('/', requireGM, (req, res) => {
    const c = ctx(res);
    const b = req.body ?? {};
    const kind = oneOf(b.kind, 'kind', KINDS);
    let audience: string[] | 'party' = 'party';
    if (Array.isArray(b.audience)) {
      const players = new Set(memberIds(db, c.world.id, ['player']));
      if (!b.audience.length || b.audience.some((x: unknown) => typeof x !== 'string' || !players.has(x))) throw new HttpError(400, 'audience must be players in this world');
      audience = b.audience;
    }
    // A passive check: no roll. Only the players whose passive score meets the DC get it (what they notice); the GM
    // sees everyone's score. It is settled when sent.
    if (kind === 'passive') {
      const skill = str(b.skill, 'skill', { max: 40, optional: true }) || 'Perception';
      const dc = int(b.dc, 'dc', { min: 1, max: 40 });
      const checked = audience === 'party' ? memberIds(db, c.world.id, ['player']) : audience;
      const scores = checked.map((a) => ({ a, score: passiveOf(db, c.world.id, a, skill) }));
      const ev = {
        id: id('qe_'), world_id: c.world.id, kind, title: str(b.title, 'title', { max: 120 }), prompt: str(b.prompt, 'prompt', { max: 2000 }),
        audience: JSON.stringify(scores.filter((x) => x.score !== null && x.score >= dc!).map((x) => x.a)), options: '[]', skill, dc,
        success_text: str(b.successText, 'successText', { max: 4000, optional: true }) || null, fail_text: null, public_votes: 0, timer_s: null,
        status: 'resolved', created_at: now(), closes_at: null,
      };
      run(db, `INSERT INTO quick_events (id, world_id, kind, title, prompt, audience, options, skill, dc, success_text, fail_text, public_votes, timer_s, status, created_at, closes_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ev.id, ev.world_id, ev.kind, ev.title, ev.prompt, ev.audience, ev.options, ev.skill, ev.dc, ev.success_text, ev.fail_text, ev.public_votes, ev.timer_s, ev.status, ev.created_at, ev.closes_at);
      for (const x of scores) {
        run(db, 'INSERT INTO quick_responses (event_id, account_id, choice, roll, total, at, result) VALUES (?, ?, NULL, NULL, ?, ?, ?)',
          ev.id, x.a, x.score, now(), x.score === null ? null : x.score >= dc! ? 'success' : 'fail');
      }
      audit(db, c.world.id, me(res), 'quick.create', `passive ${skill} DC ${dc}: ${scores.filter((x) => x.score !== null && x.score >= dc!).length} of ${scores.length} notice`);
      push(ev, c.world.id);
      return res.status(201).json(view(ev, c.viewer, c.world.id));
    }
    const options = Array.isArray(b.options) ? b.options.slice(0, 8).map((o: unknown, i: number) => str(o, `options[${i}]`, { max: 120 })) : [];
    if ((kind === 'choice' || kind === 'vote') && options.length < 2) throw new HttpError(400, 'Choices and votes need at least two options');
    const timer = b.timerS === null ? null : int(b.timerS, 'timerS', { min: 3, max: 600, optional: true }) ?? settings(res).quickEventTimer;
    const ev = {
      id: id('qe_'), world_id: c.world.id, kind, title: str(b.title, 'title', { max: 120 }), prompt: str(b.prompt, 'prompt', { max: 2000 }),
      audience: JSON.stringify(audience), options: JSON.stringify(options), skill: str(b.skill, 'skill', { max: 40, optional: true }) || null,
      dc: int(b.dc, 'dc', { min: 1, max: 40, optional: true }), success_text: str(b.successText, 'successText', { max: 4000, optional: true }) || null,
      fail_text: str(b.failText, 'failText', { max: 4000, optional: true }) || null, public_votes: b.publicVotes ? 1 : 0, timer_s: timer,
      status: 'open', created_at: now(), closes_at: timer ? new Date(Date.now() + timer * 1000).toISOString() : null,
    };
    run(db, `INSERT INTO quick_events (id, world_id, kind, title, prompt, audience, options, skill, dc, success_text, fail_text, public_votes, timer_s, status, created_at, closes_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ev.id, ev.world_id, ev.kind, ev.title, ev.prompt, ev.audience, ev.options, ev.skill, ev.dc, ev.success_text, ev.fail_text, ev.public_votes, ev.timer_s, ev.status, ev.created_at, ev.closes_at);
    audit(db, c.world.id, me(res), 'quick.create', `${kind} ${ev.title}`);
    push(ev, c.world.id);
    res.status(201).json(view(ev, c.viewer, c.world.id));
  });

  // A player answers. { choice } for choices/votes/reactions, { roll?, modifier? }
  // for checks: send the roll from real dice, or leave it out and the
  // librarian rolls a d20.
  r.post('/:eid/respond', requirePlayerOrGM, (req, res) => {
    const c = ctx(res);
    const ev = answerQuick(d, c.world.id, me(res), String(req.params.eid), req.body);
    res.json(view(ev, c.viewer, c.world.id));
  });

  // GM resolves. Results default to total >= DC for checks, first answer for
  // reactions, and the top option for votes. { results: { accountId: 'success'|'fail' } } overrides.
  r.post('/:eid/resolve', requireGM, (req, res) => {
    const c = ctx(res);
    const ev = load(res, String(req.params.eid));
    if (ev.status !== 'open') throw new HttpError(409, 'Already closed');
    const responses = all<any>(db, 'SELECT * FROM quick_responses WHERE event_id = ? ORDER BY at', ev.id);
    const over = req.body?.results && typeof req.body.results === 'object' ? req.body.results : {};
    responses.forEach((x, i) => {
      let result: string | null = null;
      if (over[x.account_id] === 'success' || over[x.account_id] === 'fail') result = over[x.account_id];
      else if (ev.dc && x.total !== null) result = x.total >= ev.dc ? 'success' : 'fail';
      else if (ev.kind === 'reaction') result = i === 0 && (x.choice === null || x.choice === 0) ? 'success' : 'fail';
      else if (x.choice !== null) result = 'success';
      run(db, 'UPDATE quick_responses SET result = ? WHERE event_id = ? AND account_id = ?', result, ev.id, x.account_id);
    });
    run(db, `UPDATE quick_events SET status = 'resolved' WHERE id = ?`, ev.id);
    const done = { ...ev, status: 'resolved' };
    audit(db, c.world.id, me(res), 'quick.resolve', ev.id);
    push(done, c.world.id);
    res.json(view(done, c.viewer, c.world.id));
  });

  r.post('/:eid/cancel', requireGM, (req, res) => {
    const c = ctx(res);
    const ev = load(res, String(req.params.eid));
    run(db, `UPDATE quick_events SET status = 'cancelled' WHERE id = ?`, ev.id);
    d.hub.emit(c.world.id, 'quick-event-cancelled', { id: ev.id }, gmAnd(...audienceIds(ev, c.world.id)));
    res.json({ ok: true, gm: isGM(res) });
  });

  return r;
}
