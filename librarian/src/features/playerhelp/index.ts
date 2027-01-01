// Helpers for a player's assistant (the broker's voice), built only from what
// that player may see: the players' transcript (lines the whole table heard,
// never a GM aside) and the published session log. No model is needed.
//
//   GET /helper/journal-draft   a draft of this player's journal for a session, from the table transcript
//   GET /helper/recap           what happened last session: the published log entries, newest first
//
// Squire, the quick helper (quick.ts), is the one part that uses a model: a small second one, the 'helper' job.
//   GET  /helper/quick          is it on, which model answers, and this player's Squire (name, trait)
//   PUT  /helper/squire         { name?, trait?, voice? } this player names their Squire, gives it a personality trait and a voice
//   GET  /helper/quick/brief    what the small model is given for a task (?task=&q=; the GM: &account=)
//   POST /helper/quick          { task: ask|rules|turn|sheet|suggest|recap, question? } -> an answer or a handoff
//   GET  /helper/notes          the Squire's notebook (notes and pages) for this player (the GM: ?account= id or name; none = per-player counts)
//   GET  /helper/notes/search   ?q= entries by words and meaning (hidden vectors), best first
//   POST /helper/notes          { text, kind?: note|page, title?, folder? } keep a note or add a page (?by=squire from its tools)
//   GET  /helper/recall         ?q= moments of every session the party heard that answer it, each with its History check
//   GET  /helper/recall/moment/:line  one moment's History check (DC, bonus, tried) and its words if no roll is needed
//   POST /helper/recall/exact   { line, d20s } the exact words of a moment on a passing History check (recall.ts)
//   GET  /helper/notes/prep     the Squire's prep for the coming session (null if none; the GM: ?account=)
//   PUT  /helper/notes/:id      { text?, title?, folder? }; DELETE /helper/notes/:id drops one
//                               { task: hp|items|coin|slots|spells|stats } -> a scripted answer from the sheet (no model)
//   GET  /helper/turn           this player's Squire options for their turn now (null when it is not their turn)
//   POST /helper/turn           make them again now (it must be their turn)
//   POST /helper/turn/roll      { option, spend } roll an option's dice (DiceRoll's spend: { count } | { rolls } | { sum, count })
// Turn help (turn.ts) is part of assistant mode: when the tracker reaches their character, the options are sent to
// that player only (event squire-turn). World setting squireTurnHelp (default on; off with the Squire too).
import { Router } from 'express';
import type { Feature } from '../types.ts';
import { all } from '../../core/db.ts';
import { requirePlayerOrGM } from '../../core/auth.ts';
import { gmVoiceUnknown } from '../../core/gmvoice.ts';
import { HttpError } from '../../core/util.ts';
import { ctx, isGM, me, memberIds, settings } from '../../routes/_shared.ts';
import { listSessions, sessionLines } from '../audio/api.ts';
import { featureSetting } from '../../core/policy.ts';
import { NOTES_SCHEMA, addNote, deleteNote, findNotes, getNote, listNotes, sessionCache, startNotebookEmbedding, updateNote } from './notebook.ts';
import { WATCH_SCHEMA, decideNudge, listNudges, setWatch, watchAllowed, watchOn } from './watch.ts';
import { RECALL_SCHEMA, findMoments, momentAt, recallCheck, settleRecall, unpublishedNight } from './recall.ts';
import { buildOffer, offerFor, onPlayerTurn, turnHelpOn } from './turn.ts';
import { currentTurn, watchTurns } from '../active/turnwatch.ts';
import { currentSession } from '../sessionchat/chat.ts';
import { postChat } from '../sessionchat/hooks.ts';
import { parseRoll } from '../sessionchat/dice.ts';
import { ALL_TASKS, QUICK_TASKS, SQUIRE_NAME_MAX, SQUIRE_SCHEMA, SQUIRE_TRAIT_MAX, SQUIRE_VOICE_MAX, askQuick, getSquire, quickBrief, quickStatus, setSquire, type AnyTask, type QuickTask } from './quick.ts';

const taskIn = <T extends string>(list: readonly T[]) => (v: unknown): T => {
  const t = typeof v === 'string' && v ? v : 'ask';
  if (!(list as readonly string[]).includes(t)) throw new HttpError(400, `task must be one of ${list.join(', ')}`);
  return t as T;
};
const taskOf = taskIn<QuickTask>(QUICK_TASKS);
// The lookups (hp, items, coin, slots, spells, stats) are answered by scripts from the sheet, with no model.
const anyTaskOf = taskIn<AnyTask>(ALL_TASKS);
const questionOf = (v: unknown): string => {
  const q = typeof v === 'string' ? v.trim() : '';
  if (q.length > 2000) throw new HttpError(400, 'question must be at most 2000 characters');
  return q;
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s);

const feature: Feature = {
  id: 'playerhelp',
  schema: SQUIRE_SCHEMA + NOTES_SCHEMA + WATCH_SCHEMA + RECALL_SCHEMA,
  migrate(db) {
    // Each player's Squire reads aloud in a voice they pick (agent/index.ts /speak).
    const cols = (db.prepare('PRAGMA table_info(squire_prefs)').all() as any[]).map((c) => c.name);
    if (cols.length && !cols.includes('voice')) db.exec(`ALTER TABLE squire_prefs ADD COLUMN voice TEXT NOT NULL DEFAULT ''`);
  },
  settings: {
    // Squire, the players' quick helper (a small second model). Off: players only have the Squire chat and the broker.
    quickHelper: { type: 'boolean', default: true },
    // Players may let their Squire watch the table (playerhelp/watch.ts).
    squireWatch: { type: 'boolean', default: true },
    // Recall (recall.ts): the gist of what the party heard is free; the exact words are a History check unless this is off.
    squireRecallRoll: { type: 'boolean', default: true },
    squireRecallDc: { type: 'int', default: 12, min: 1, max: 40 },
    // On a player character's turn, their Squire offers 2-3 options from their sheet (turn.ts). Needs quickHelper on.
    squireTurnHelp: { type: 'boolean', default: true },
  },
  // A server listener, not a timer, so it also runs in tests; a model is only asked while combat runs in a live session.
  appRoutes: (_app, d) => { watchTurns(d, (w, t) => onPlayerTurn(d, w, t)); },
  worldMount: 'helper',
  // After a session ends, the notebook's hidden vectors catch up in one batch (no model calls all day).
  start: (d) => startNotebookEmbedding(d),
  worldRoutes: (d) => {
    const r = Router({ mergeParams: true });
    r.use(requirePlayerOrGM);

    r.get('/journal-draft', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'This helper is for players');
      const w = ctx(res).world.id;
      const sessions = listSessions(d.db, w);
      const s = (typeof req.query.session === 'string' && sessions.find((x) => x.id === req.query.session)) || sessions[0];
      if (!s) return res.json({ session: null, markdown: '', note: 'No session has been recorded yet.' });
      // Only lines the whole table heard.
      const lines = sessionLines(d.db, w, s.id, { includeGm: false });
      const mine = lines.filter((l) => l.speakerId === me(res)).map((l) => clip(l.text.replace(/\s+/g, ' ').trim(), 200)).filter((t) => t.split(' ').length >= 4);
      const others = lines.filter((l) => l.speakerId !== me(res)).map((l) => ({ who: l.speaker, text: clip(l.text.replace(/\s+/g, ' ').trim(), 200) })).filter((x) => x.text.split(' ').length >= 8).sort((a, b) => b.text.length - a.text.length).slice(0, 8);
      const md = [
        `# ${s.name}: my journal (draft)`,
        '', '## What I said and did', ...(mine.length ? mine.slice(0, 15).map((t) => `- ${t}`) : ['- (nothing of mine was recorded)']),
        '', '## What the table heard', ...(others.length ? others.map((x) => `- ${x.who}: ${x.text}`) : ['- (nothing recorded)']),
        '', '_Drafted from the table transcript. Edit it, then save it to your journal._',
      ].join('\n');
      res.json({ session: { id: s.id, name: s.name }, markdown: md, lines: lines.length });
    });

    r.get('/recap', (_req, res) => {
      const w = ctx(res).world.id;
      const rows = all<any>(d.db, 'SELECT number, title, summary, session_at FROM sessionlog_entries WHERE world_id = ? AND unpublished_at IS NULL ORDER BY number DESC LIMIT 3', w);
      res.json({ entries: rows.map((x) => ({ number: x.number, title: x.title, summary: x.summary, at: x.session_at })), unpublished: unpublishedNight(d.db, w) });
    });

    // The Squire watching the table for this player: their switch, and what it noticed (the last 20 minutes, not decided yet).
    r.get('/watch', (_req, res) => {
      if (isGM(res)) throw new HttpError(403, 'The Squire is for players');
      const w = ctx(res).world.id;
      const on = watchOn(d, w, me(res));
      // Every GM mic is a room mic: the Squire hears names, but not that the GM called a roll or gave damage or coin.
      res.json({ allowed: watchAllowed(d, w), on, nudges: listNudges(d, w, me(res)), ...(on && gmVoiceUnknown(d.db, w) ? { gmUnknown: true } : {}) });
    });
    r.put('/watch', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'The Squire is for players');
      const w = ctx(res).world.id;
      if (typeof req.body?.on !== 'boolean') throw new HttpError(400, 'on must be true or false');
      if (req.body.on && !watchAllowed(d, w)) throw new HttpError(403, 'The GM has turned this off');
      setWatch(d, w, me(res), req.body.on);
      res.json({ allowed: true, on: req.body.on, nudges: listNudges(d, w, me(res)) });
    });
    r.post('/watch/:id', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'The Squire is for players');
      const st = req.body?.status;
      if (st !== 'done' && st !== 'dismissed') throw new HttpError(400, 'status must be done or dismissed');
      if (!decideNudge(d, ctx(res).world.id, me(res), String(req.params.id), st)) throw new HttpError(404, 'Nothing to decide there');
      res.json({ ok: true });
    });

    const quickOn = (res: any) => featureSetting<boolean>(settings(res), 'quickHelper') !== false;
    // Recall: moments of every session the party heard that answer a question (players' lines only). A player gets the
    // History check for each (DC, their bonus); the words come with it only when the world asks no roll or they passed
    // before. The Squire's own tool call (the model) gets the words, to tell them in its own words.
    r.get('/recall', async (req, res) => {
      const w = ctx(res).world.id;
      const q = questionOf(req.query.q);
      if (!q) throw new HttpError(400, 'Ask about something the party heard (q)');
      const model = req.get('X-Alexandria-Caller') === 'model';
      const moments = await findMoments(d, w, q, { max: Math.min(Math.max(Number(req.query.limit) || 3, 1), 6) });
      res.json({ moments: moments.map((m) => {
        const check = isGM(res) ? null : recallCheck(d.db, w, me(res), m, settings(res));
        const words = isGM(res) || model || !check?.roll || check?.remembered;
        return { id: m.id, sessionId: m.sessionId, session: m.session, at: m.at, current: m.current, speakers: m.speakers, matched: m.matched, ...(check ? { check: { roll: check.roll, dc: check.dc, bonus: check.bonus, known: check.known, adv: check.adv, locked: check.locked, remembered: check.remembered, tried: check.tried } } : {}), ...(words ? { lines: m.lines.map((l) => ({ speaker: l.speaker, text: l.text })) } : {}) };
      }) });
    });
    // One moment's History check (and its words when no roll is needed, or they passed before).
    r.get('/recall/moment/:line', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'Recall is a player\'s own History check');
      const w = ctx(res).world.id;
      const m = momentAt(d.db, w, String(req.params.line));
      if (!m) throw new HttpError(404, 'That moment is not in the players\' transcript');
      const check = recallCheck(d.db, w, me(res), m, settings(res));
      res.json({ moment: { id: m.id, session: m.session, at: m.at, current: m.current, speakers: m.speakers }, check: { roll: check.roll, dc: check.dc, bonus: check.bonus, known: check.known, adv: check.adv, locked: check.locked, remembered: check.remembered, tried: check.tried }, ...(!check.roll || check.remembered ? { lines: m.lines.map((l) => ({ speaker: l.speaker, text: l.text })) } : {}) });
    });
    // The exact words of one moment: { line, d20s } settles the History check (the server adds the sheet's bonus).
    r.post('/recall/exact', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'Recall is a player\'s own History check');
      const line = typeof req.body?.line === 'string' ? req.body.line.slice(0, 80) : '';
      if (!line) throw new HttpError(400, 'line is required (a moment id)');
      const d20s = Array.isArray(req.body?.d20s) ? req.body.d20s.map(Number) : req.body?.d20 !== undefined ? [Number(req.body.d20)] : [];
      res.json(settleRecall(d.db, ctx(res).world.id, me(res), line, d20s, settings(res)));
    });

    r.get('/quick', (_req, res) => {
      const st = quickStatus(d);
      res.json({ on: quickOn(res), ...st, squire: isGM(res) ? null : getSquire(d.db, ctx(res).world.id, me(res)) });
    });

    r.put('/squire', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'Each player names their own Squire');
      const b = req.body ?? {};
      for (const [k, max] of [['name', SQUIRE_NAME_MAX], ['trait', SQUIRE_TRAIT_MAX], ['voice', SQUIRE_VOICE_MAX]] as const) {
        if (b[k] !== undefined && typeof b[k] !== 'string') throw new HttpError(400, `${k} must be text`);
        if (typeof b[k] === 'string' && b[k].trim().length > max) throw new HttpError(400, `${k} must be at most ${max} characters`);
      }
      res.json(setSquire(d.db, ctx(res).world.id, me(res), { name: b.name, trait: b.trait, voice: b.voice }));
    });

    // The Squire's notebook: the player's own, private to them and the GM, no approval.
    // The GM (and Minerva) read any player's notebook, named by account id, character or display name.
    const notesOf = (req: any, res: any): string => {
      if (!isGM(res)) return me(res);
      const w = ctx(res).world.id;
      const raw = typeof req.query.account === 'string' ? req.query.account.trim() : '';
      if (memberIds(d.db, w, ['player']).includes(raw)) return raw;
      const n = raw.toLowerCase();
      const hits = n ? all<any>(d.db, "SELECT m.account_id, m.character_name, a.display_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player'", w)
        .filter((m) => [m.character_name, m.display_name].some((x) => typeof x === 'string' && x.trim().toLowerCase() === n)) : [];
      if (hits.length !== 1) throw new HttpError(400, 'Pick a player (account id or character name)');
      return hits[0].account_id;
    };
    const playersOf = (w: string) => all<any>(d.db, "SELECT m.account_id, COALESCE(NULLIF(m.character_name, ''), a.display_name) AS name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player'", w);
    r.get('/notes', (req, res) => {
      const w = ctx(res).world.id;
      // GM with no player named: who keeps a notebook, and how much is in it.
      if (isGM(res) && !req.query.account) {
        return void res.json(playersOf(w).map((p) => {
          const l = listNotes(d.db, w, p.account_id);
          return { accountId: p.account_id, player: p.name, notes: l.filter((x: any) => x.kind === 'note').length, pages: l.filter((x: any) => x.kind === 'page').length };
        }));
      }
      res.json(listNotes(d.db, w, notesOf(req, res)));
    });
    r.get('/notes/search', async (req, res) => {
      const w = ctx(res).world.id, q = String(req.query.q ?? '').slice(0, 500);
      // GM with no player named: every player's notebook, each hit says whose it is.
      if (isGM(res) && !req.query.account) {
        const hits = (await Promise.all(playersOf(w).map(async (p) => (await findNotes(d, w, p.account_id, q, 5)).map((x: any) => ({ ...x, accountId: p.account_id, player: p.name }))))).flat();
        return void res.json(hits.slice(0, 12));
      }
      res.json(await findNotes(d, w, notesOf(req, res), q, 10));
    });
    // The Squire's prep for the coming session (written at session end and by the GM's Review), read only.
    r.get('/notes/prep', (req, res) => {
      const p = sessionCache(d.db, ctx(res).world.id, notesOf(req, res));
      res.json(p ? { text: p.text, session: p.session_id, updatedAt: p.updated_at } : null);
    });
    r.get('/notes/:id', (req, res) => { res.json(getNote(d.db, ctx(res).world.id, notesOf(req, res), String(req.params.id))); });
    r.post('/notes', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'Each player keeps their own Squire notes');
      res.status(201).json(addNote(d, ctx(res).world.id, me(res), req.body ?? {}, req.query.by === 'squire' ? 'squire' : 'player'));
    });
    r.put('/notes/:id', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'Each player keeps their own Squire notes');
      res.json(updateNote(d, ctx(res).world.id, me(res), String(req.params.id), req.body ?? {}));
    });
    r.delete('/notes/:id', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'Each player keeps their own Squire notes');
      deleteNote(d.db, ctx(res).world.id, me(res), String(req.params.id));
      res.json({ ok: true });
    });

    r.get('/quick/brief', async (req, res) => {
      const c = ctx(res);
      let aid = me(res);
      if (isGM(res)) {
        aid = typeof req.query.account === 'string' ? req.query.account : '';
        if (!memberIds(d.db, c.world.id, ['player']).includes(aid)) throw new HttpError(400, 'Pick a player (account)');
      }
      const task = taskOf(req.query.task);
      const b = await quickBrief(d, c.world.id, aid, settings(res), task, questionOf(req.query.q));
      res.json({ task, chars: b.chars, sections: b.sections, lore: b.lore });
    });

    // Your-turn help: the player's own options, only while it is their turn.
    r.get('/turn', (_req, res) => {
      const c = ctx(res);
      const on = turnHelpOn(settings(res));
      res.json({ on, offer: !on || isGM(res) ? null : offerFor(d, c.world.id, me(res)) });
    });
    r.post('/turn', async (_req, res) => {
      if (isGM(res)) throw new HttpError(403, 'The Squire is for players');
      if (!turnHelpOn(settings(res))) throw new HttpError(403, 'The GM has turned turn help off');
      const c = ctx(res);
      const t = currentTurn(d.db, c.world.id);
      if (!t || t.current.account_id !== me(res)) throw new HttpError(409, 'It is not your turn');
      res.json(await buildOffer(d, c.world.id, me(res), t));
    });
    r.post('/turn/roll', (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'The Squire is for players');
      const c = ctx(res);
      const offer = offerFor(d, c.world.id, me(res));
      if (!offer) throw new HttpError(409, 'It is not your turn');
      const i = Number(req.body?.option);
      const roll = Number.isInteger(i) ? offer.options[i]?.roll : undefined;
      if (!roll) throw new HttpError(400, 'That option has no roll');
      const sp = req.body?.spend ?? {};
      const bonus = sp.bonus === undefined || sp.bonus === null || sp.bonus === '' ? roll.bonus ?? 0 : Math.max(-30, Math.min(30, Math.trunc(Number(sp.bonus)) || 0));
      const sign = (n: number) => (n >= 0 ? `+${n}` : String(n));
      const label = `${roll.label} (${offer.squire}'s turn help)`.slice(0, 80);
      const session = currentSession(d.db, c.world.id);
      let faces: number[];
      let total: number;
      let posted = false;
      if (Array.isArray(sp.rolls) && sp.rolls.length) {
        // Rolled at the table: the faces they tapped.
        faces = sp.rolls.slice(0, roll.count).map((x: unknown) => Math.trunc(Number(x)));
        if (faces.some((f) => !(f >= 1 && f <= roll.die))) throw new HttpError(400, `Each die is 1 to ${roll.die}`);
        total = faces.reduce((a, b) => a + b, 0) + bonus;
      } else if (sp.sum !== undefined) {
        const sum = Math.trunc(Number(sp.sum));
        if (!(sum >= roll.count && sum <= roll.count * roll.die)) throw new HttpError(400, 'That total is not possible');
        faces = []; total = sum + bonus;
      } else {
        // Rolled here, like /roll in the table chat, so the GM sees it when a session is open.
        const expr = `${roll.count}d${roll.die}${bonus ? sign(bonus) : ''}`;
        if (session) {
          const row = postChat(d, c.world.id, 'table', me(res), c.viewer.role, `/roll ${expr} ${label}`);
          const r = JSON.parse(String(row.roll));
          return void res.json({ total: r.total, faces: r.terms.flatMap((t: any) => t.dice ?? []), bonus, label: roll.label, posted: true, natural: roll.die === 20 && roll.count === 1 ? r.terms[0]?.dice?.[0] ?? null : null });
        }
        const r = parseRoll(`/roll ${expr}`);
        faces = r.terms.flatMap((t) => t.dice ?? []); total = r.total;
      }
      if (session && faces.length) { postChat(d, c.world.id, 'table', me(res), c.viewer.role, `${label}: rolled ${faces.join(' + ')} at the table${bonus ? ` ${sign(bonus)}` : ''} = ${total}`); posted = true; }
      res.json({ total, faces, bonus, label: roll.label, posted, natural: roll.die === 20 && faces.length === 1 ? faces[0] : null });
    });

    r.post('/quick', async (req, res) => {
      if (isGM(res)) throw new HttpError(403, 'The Squire is for players');
      if (!quickOn(res)) throw new HttpError(403, 'The GM has turned the Squire off');
      const c = ctx(res);
      try {
        res.json(await askQuick(d, { worldId: c.world.id, worldName: c.world.name, accountId: me(res), settings: settings(res), task: anyTaskOf(req.body?.task), question: questionOf(req.body?.question) }));
      } catch (e: any) {
        if (e?.status === 429) throw new HttpError(429, e.message);
        throw e;
      }
    });
    return r;
  },
  mcpTools: [
    { name: 'my_journal_draft', playerOnly: true, description: "Draft this player's journal for a session from the table transcript (what they said, what the table heard). Show it to them; to keep it, save it with my_memory_log.", props: { session: { type: 'string', description: 'Audio session id (default: the latest)' } }, call: (a) => ({ method: 'GET', path: `/helper/journal-draft${a.session ? `?session=${encodeURIComponent(String(a.session))}` : ''}` }) },
    { name: 'squire_remember', playerOnly: true, selfAction: true, description: "Keep something in this player's Squire notebook (private to them and the GM, no approval): what they asked you to remember or will need later, like a debt, a plan, a reminder or how they like answers. A short fact is a note (just text). Longer material they want kept together (a plan, a list, notes on a person) is a page: give a title and, if it fits, a folder like People or Plans; a page with the same title is updated.", props: { text: { type: 'string', description: 'The note (at most 300 characters) or the page in Markdown' }, title: { type: 'string', description: 'Only for a page' }, folder: { type: 'string', description: 'Only for a page, e.g. Plans or People/Saltmarsh' } }, required: ['text'], call: (a) => ({ method: 'POST', path: '/helper/notes?by=squire', body: { text: a.text, ...(a.title ? { kind: 'page', title: a.title, folder: a.folder } : {}) } }) },
    { name: 'squire_search', playerOnly: true, description: "Search this player's Squire notebook (their notes and pages) by words and meaning. The context block already has the best few; use this for more, or squire_read for a whole page.", props: { q: { type: 'string', description: 'What to look for' } }, required: ['q'], call: (a) => ({ method: 'GET', path: `/helper/notes/search?q=${encodeURIComponent(String(a.q))}` }) },
    { name: 'squire_read', playerOnly: true, description: "Read one whole entry of this player's Squire notebook (a page or a note) by its id (sqn_...).", props: { id: { type: 'string', description: 'Entry id (sqn_...)' } }, required: ['id'], call: (a) => ({ method: 'GET', path: `/helper/notes/${encodeURIComponent(String(a.id))}` }) },
    { name: 'squire_forget', playerOnly: true, selfAction: true, description: "Drop a note from this player's Squire notebook when they say it is done or wrong (the note id is in the context block).", props: { id: { type: 'string', description: 'Note id (sqn_...)' } }, required: ['id'], call: (a) => ({ method: 'DELETE', path: `/helper/notes/${encodeURIComponent(String(a.id))}` }) },
    { name: 'player_notebook', gmOnly: true, description: "GM only, read only: the players' Squire notebooks (what each player asked their Squire to keep: plans, debts, people, reminders). With q, search by words and meaning, in one player's notebook or (player left out) every player's. Without q, list one player's notes and pages (no player: who has a notebook and how much is in it); read a whole entry with id; prep:true shows what their Squire prepared for the next session. Use it to prep the session or to see what a player is planning; never quote it to other players.", props: { player: { type: 'string', description: "A player's character name, display name or account id (leave out with q to search everyone)" }, q: { type: 'string', description: 'What to look for' }, id: { type: 'string', description: 'One entry id (sqn_...) to read in full; needs player' }, prep: { type: 'boolean', description: "true: what this player's Squire has prepared for the coming session (needs player)" } }, call: (a) => { const acc = a.player ? `account=${encodeURIComponent(String(a.player))}` : ''; if (a.prep) return { method: 'GET', path: `/helper/notes/prep?${acc}` }; if (a.id) return { method: 'GET', path: `/helper/notes/${encodeURIComponent(String(a.id))}?${acc}` }; if (a.q) return { method: 'GET', path: `/helper/notes/search?q=${encodeURIComponent(String(a.q))}${acc ? `&${acc}` : ''}` }; return { method: 'GET', path: `/helper/notes?${acc}` }; } },
    { name: 'recall_moments', playerOnly: true, description: 'What the party heard at the table about something, from every recorded session (not only tonight): the moments (session, time, who spoke, the lines) that match the words. Use it for "what did X say", "how much did we pay", "what was in the chest", when the context block has no moment for it. Tell it in your own words with the session and time.', props: { q: { type: 'string', description: 'The question, or the words to look for' } }, required: ['q'], call: (a) => ({ method: 'GET', path: `/helper/recall?q=${encodeURIComponent(String(a.q))}` }) },
    { name: 'my_recap', playerOnly: true, description: 'What happened in the last sessions, from the published session log (party-level only). unpublished: a newer session whose recap the GM has not published, with the running notes the table may read. Use it for "what happened last time" and "catch me up".', props: {}, call: () => ({ method: 'GET', path: '/helper/recap' }) },
  ],
};
export default feature;
