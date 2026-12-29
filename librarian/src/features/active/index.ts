// Active mode (docs/MINERVA.md, docs/AGENTS.md). Everything here is the GM's:
// players never see these routes, the log, the cards or the word Minerva.
//
//   GET  /active                     mode now, settings, presets, waiting cards
//   PUT  /active                     { mode, sessionOnly, wakeWord, cats, listen, askTtlMin, scan }
//   POST /active/command             { text }  /takeover, /takeover-<n>, /takeover-save <n> [name], /auto <cat> on|off|ask
//   GET  /active/log?status=         the command log (both modes), newest first
//   POST /active/log/:id/approve|dismiss|reject|undo|wrong
//   GET/DELETE /active/rules         "don't do this again" rules
//   POST /active/task                { prompt, mode, tools } one task for the assistant (macro Minerva step)
//   GET  /active/thoughts            Minerva's thoughts: the live feed of what she heard, did, asked and let go
//   GET  /active/turn?combatant=     what a creature does this turn (temper by a real d100, dice rolled here); no card
//   POST /active/turn                { combatant? } the same, as a card (default: whose turn it is now)
//   POST /active/log/:id/reroll      a creature-turn card: a fresh temper roll and pick, on a new card
// Turn help (turns.ts, turnwatch.ts) is part of assistant mode: when the tracker reaches a creature, a card proposes
// its turn (world setting creatureTurns: off, suggest, auto). Each player's Squire does the same for their own turn
// (features/playerhelp/turn.ts).
import { Router } from 'express';
import type { Feature } from '../types.ts';
import { requireGM } from '../../core/auth.ts';
import { HttpError, int, str } from '../../core/util.ts';
import { all } from '../../core/db.ts';
import { ctx, me, settings } from '../../routes/_shared.ts';
import { featureSetting } from '../../core/policy.ts';
import { hasJob } from '../../core/ai.ts';
import { gmVoiceUnknown, squiresWatching } from '../../core/gmvoice.ts';
import { listSessions } from '../audio/api.ts';
import { gmOnly } from '../../core/events.ts';
import { CATEGORIES } from './cues.ts';
import { SCHEMA, cleanCats, dropRule, effectiveMode, expireCards, getState, listLog, listRules, saveState, sessionOverride, setSessionMode, type Cats } from './store.ts';
import { approveCard, dismissCard, flushActive, markWrong, statsOf, undoEntry } from './engine.ts';
import { parseCommand, runCommand } from './commands.ts';
import { setPort, gmAuth } from './exec.ts';
import { runTask } from './task.ts';
import { lastHeard, recentThoughts } from './thoughts.ts';
import { onCreatureTurn, postTurn, proposeTurn, rerollCard } from './turns.ts';
import { currentTurn, watchTurns } from './turnwatch.ts';

function routes(d: import('../../app.ts').Deps) {
  const r = Router({ mergeParams: true });
  const W = (res: any): string => ctx(res).world.id;
  r.use((req, _res, next) => { setPort(d, req.socket.localPort); next(); });
  r.use(requireGM);

  const myMics = (w: string, acc: string) => {
    try { return all<any>(d.db, "SELECT id, label, mode, room FROM audio_mics WHERE world_id = ? AND account_id = ? AND mode != 'off' ORDER BY created_at", w, acc).map((m) => ({ id: m.id, label: m.label, mode: m.mode, room: !!m.room })); } catch { return []; }
  };
  const view = (res: any) => {
    const w = W(res);
    const s = getState(d, w);
    const sess = listSessions(d.db, w)[0];
    const recording = !!sess?.active;
    const override = recording ? sessionOverride(d, w, sess.id) : null;
    expireCards(d, w);
    return {
      mode: s.mode, effective: effectiveMode(d, w, recording ? sess.id : null), recording, sessionId: recording ? sess.id : null, sessionOverride: override,
      wakeWord: s.wakeWord, cats: s.cats, presets: s.presets, takeoverOn: !!s.prev, listen: s.listen, askTtlMin: s.askTtlMin, scan: s.scan,
      categories: CATEGORIES, model: { audit: hasJob(d, 'audit'), chat: hasJob(d, 'chat') },
      cards: listLog(d, w, { status: 'pending', limit: 50 }),
      // The GM's own mics: a room mic names no speaker, so Active mode and the wake word cannot tell it is the GM (the page warns).
      gmMics: myMics(w, me(res)),
      // Players' watching Squires miss the GM the same way, in either mode.
      gmUnknown: gmVoiceUnknown(d.db, w), squires: squiresWatching(d.db, w),
      // Turn help, both assistants: Minerva for the creatures, each player's Squire for their own turn.
      turns: { creatures: featureSetting<string>(settings(res), 'creatureTurns') ?? 'suggest', lines: featureSetting<number>(settings(res), 'creatureTurnLines') ?? 8, moveTokens: featureSetting<boolean>(settings(res), 'boardMoveTokens') === true, squire: featureSetting<boolean>(settings(res), 'squireTurnHelp') !== false && featureSetting<boolean>(settings(res), 'quickHelper') !== false, model: { gm: hasJob(d, 'gm'), helper: hasJob(d, 'helper') } },
    };
  };

  r.get('/', (_req, res) => res.json(view(res)));
  r.put('/', (req, res) => {
    const w = W(res);
    const b = req.body ?? {};
    const patch: any = {};
    if (b.mode !== undefined) {
      if (b.mode !== 'active' && b.mode !== 'assistant') throw new HttpError(400, 'mode must be active or assistant');
      const sess = listSessions(d.db, w)[0];
      if (b.sessionOnly === true) {
        if (!sess?.active) throw new HttpError(409, 'No recording is running, so there is no session to switch');
        setSessionMode(d, w, sess.id, b.mode);
      } else { patch.mode = b.mode; if (sess?.active) setSessionMode(d, w, sess.id, null); }
    }
    if (b.wakeWord !== undefined) { const ww = str(b.wakeWord, 'wakeWord', { max: 30 }).trim(); if (!/^[\p{L}][\p{L}\p{N} '-]{1,29}$/u.test(ww)) throw new HttpError(400, 'The wake word needs 2 to 30 letters'); patch.wakeWord = ww; }
    if (b.cats !== undefined) { if (!b.cats || typeof b.cats !== 'object') throw new HttpError(400, 'cats must be an object'); const cur = getState(d, w).cats; patch.cats = cleanCats(b.cats, cur) as Cats; patch.prev = null; }
    if (b.listen !== undefined) { if (!b.listen || typeof b.listen !== 'object') throw new HttpError(400, 'listen must be an object'); patch.listen = { gm: b.listen.gm !== false, players: b.listen.players !== false, room: b.listen.room === true }; }
    if (b.askTtlMin !== undefined) patch.askTtlMin = int(b.askTtlMin, 'askTtlMin', { min: 1, max: 240 });
    if (b.scan !== undefined) patch.scan = b.scan === true;
    saveState(d, w, patch);
    d.hub.emit(w, 'active', { kind: 'mode' }, gmOnly);
    res.json(view(res));
  });
  r.post('/command', (req, res) => {
    const text = str(req.body?.text, 'text', { max: 200 }).trim();
    const c = parseCommand(text);
    if (!c) throw new HttpError(400, 'Not a command I know. Try /takeover, /takeover-1, /takeover-save 4 Name, /auto music on');
    const message = runCommand(d, W(res), c);
    d.hub.emit(W(res), 'active', { kind: 'mode' }, gmOnly);
    res.json({ message, ...view(res) });
  });

  r.get('/log', (req, res) => {
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    res.json({ log: listLog(d, W(res), { status, limit: int(req.query.limit, 'limit', { min: 1, max: 500, optional: true }) ?? 100 }), stats: { ...statsOf(d), rulesMs: undefined, modelMs: undefined } });
  });
  const wrap = (fn: (id: string) => Promise<unknown> | unknown) => async (req: any, res: any) => {
    try { res.json(await fn(String(req.params.id))); } catch (e: any) { if (e?.status) throw new HttpError(e.status, e.message); throw e; }
  };
  r.post('/log/:id/approve', (req, res, next) => wrap((id) => approveCard(d, W(res), id))(req, res).catch(next));
  r.post('/log/:id/dismiss', (req, res, next) => wrap((id) => dismissCard(d, W(res), id))(req, res).catch(next));
  r.post('/log/:id/reject', (req, res, next) => wrap((id) => dismissCard(d, W(res), id, true))(req, res).catch(next));
  r.post('/log/:id/undo', (req, res, next) => wrap((id) => undoEntry(d, W(res), id))(req, res).catch(next));
  r.post('/log/:id/wrong', (req, res, next) => wrap((id) => markWrong(d, W(res), id))(req, res).catch(next));
  r.post('/log/:id/reroll', (req, res, next) => wrap((id) => rerollCard(d, W(res), id))(req, res).catch(next));
  r.get('/rules', (_req, res) => res.json({ rules: listRules(d, W(res)) }));
  r.delete('/rules', (req, res) => { dropRule(d, W(res), str(req.body?.key ?? req.query.key, 'key', { max: 200 })); res.json({ ok: true }); });
  r.get('/thoughts', (req, res) => {
    const w = W(res);
    const sess = listSessions(d.db, w)[0];
    const auto = featureSetting<boolean>(settings(res), 'agentAuto') === true;
    res.json({ thoughts: recentThoughts(d, w, int(req.query.limit, 'limit', { min: 1, max: 500, optional: true }) ?? 120), heard: lastHeard(d, w), recording: !!sess?.active, mode: effectiveMode(d, w, sess?.active ? sess.id : null), auto });
  });
  r.post('/flush', async (_req, res) => { await flushActive(d, W(res)); res.json({ ok: true }); });

  // A creature's turn on request ("what does the goblin do?"): by id or name, else whoever's turn it is now.
  const creature = (res: any, raw: unknown): string => {
    const w = W(res);
    const name = typeof raw === 'string' ? raw.trim() : '';
    const list = all<any>(d.db, 'SELECT id, name, is_pc FROM combatants WHERE world_id = ?', w);
    if (!name) {
      const t = currentTurn(d.db, w);
      if (!t) throw new HttpError(409, 'Combat is not running: name a creature');
      return t.current.id;
    }
    const byId = list.find((x) => x.id === name);
    if (byId) return byId.id;
    const n = name.toLowerCase().replace(/^the\s+/, '');
    const hits = list.filter((x) => x.name.toLowerCase() === n || x.name.toLowerCase().startsWith(n));
    // "the goblin" with three goblins: the one whose turn it is, else the first one standing.
    const now = currentTurn(d.db, w)?.current.id;
    const pick = hits.find((x) => x.id === now) ?? hits[0] ?? list.find((x) => x.name.toLowerCase().includes(n));
    if (!pick) throw new HttpError(404, `No combatant called ${name}`);
    return pick.id;
  };
  const turnOut = (e: any) => { if (e?.status) throw new HttpError(e.status, e.message); throw e; };
  r.get('/turn', async (req, res) => { res.json(await proposeTurn(d, W(res), creature(res, req.query.combatant)).catch(turnOut)); });
  r.post('/turn', async (req, res) => {
    const p = await proposeTurn(d, W(res), creature(res, req.body?.combatant)).catch(turnOut);
    res.json({ proposal: p, card: await postTurn(d, W(res), p) });
  });

  r.post('/task', async (req, res) => {
    if (!hasJob(d, 'chat')) throw new HttpError(503, 'No chat model is set (Admin → Models), so Minerva cannot do that.');
    const prompt = str(req.body?.prompt, 'prompt', { max: 2000 }).trim();
    if (!prompt) throw new HttpError(400, 'prompt is required');
    const mode = req.body?.mode === 'propose' ? 'propose' : 'do';
    const tools = Array.isArray(req.body?.tools) ? req.body.tools.map(String).slice(0, 60) : undefined;
    const auth = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
    void gmAuth;
    const out = await runTask(d, { worldId: W(res), accountId: me(res), token: auth, port: req.socket.localPort ?? 0 }, { prompt, mode, allow: tools, title: str(req.body?.title, 'title', { max: 80, optional: true }) || undefined });
    res.json(out);
  });
  return r;
}

const feature: Feature = {
  id: 'active', schema: SCHEMA, worldMount: 'active', worldRoutes: routes,
  settings: {
    // Minerva's creature turns: off, suggest (a card with Approve, Reroll, Dismiss) or auto (applied and logged, with an undo).
    creatureTurns: { type: 'enum', default: 'suggest', values: ['off', 'suggest', 'auto'] },
    // How many of the last transcript lines a creature turn reads (0: none). More lines: more context, a slower, costlier call.
    creatureTurnLines: { type: 'int', default: 8, min: 0, max: 40 },
  },
  // A server listener, not a timer, so it also runs in tests: a model is only asked while combat runs in a live session.
  appRoutes: (_app, d) => { watchTurns(d, (w, t) => onCreatureTurn(d, w, t)); },
  mcpTools: [
    { name: 'creature_turn', gmOnly: true, description: "GM: what a creature does on its turn (\"what does the goblin do?\"): its action, target and movement from its stat block, in a temper (aggressive, cautious, cunning or wild) picked by a real d100. When the fight is on a battle board (a Foundry, Roll20, Owlbear or Table Link map), the target and movement come from real distances, reach and range (board: feet walked, end square, advantage notes). Attack and damage dice are already rolled; `calls` lists the tracker changes that would apply it (damage_combatant, set_conditions, and board_move_token when the GM lets cards move tokens); propose those if the GM agrees. Leave combatant out for whoever's turn it is now.", props: { combatant: { type: 'string', description: 'Combatant id or name (optional: the creature whose turn it is)' } }, call: (a) => ({ method: 'GET', path: `/active/turn${a.combatant ? `?combatant=${encodeURIComponent(String(a.combatant))}` : ''}` }) },
  ],
};
export default feature;
