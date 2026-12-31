// Play-by-post (docs/PLAY_BY_POST.md): slow play between sessions in scenes, in the app and in a linked Discord
// channel. A plugin of the table chat: rolls use the same server dice and house rule roll hooks, posts go through the
// chat's body views (Polyglot), the turn alerts go through notifications, and Discord goes through the chat bridge
// (core/chatbridge.ts) so this part never imports the bot. The house rule mods/play-by-post.alxmod.json turns it on.
//
//   GET    /pbp                    scenes I can see ({ on, threads })
//   POST   /pbp                    GM: a new scene { title, private?, cast?, turnOrder?, nudgeHours?, discordChannel? }
//   GET    /pbp/:id                a scene and its posts (marks it read)
//   PATCH  /pbp/:id                GM: change it (turnIndex, status, ...)
//   POST   /pbp/:id/posts          { body, voice: ic | ooc | note }  ("/roll 2d6+3" rolls)
//   DELETE /pbp/:id/posts/:pid     GM or the author
//   POST   /pbp/:id/pass           the player whose turn it is, or the GM: pass the turn on
//   POST   /pbp/:id/close          GM: { summary }
import { Router, type Response } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM } from '../../core/auth.ts';
import { tx, type DB } from '../../core/db.ts';
import type { Viewer } from '../../core/policy.ts';
import { HttpError } from '../../core/util.ts';
import { addBridgeCommand, addBridgeRoller, bridgePost, bridgeRemove, type BridgeCaller } from '../../core/chatbridge.ts';
import { ctx, names } from '../../routes/_shared.ts';
import { addAlertSource, type Alert } from '../notify/alerts.ts';
import { getMod } from '../mods/store.ts';
import type { Feature } from '../types.ts';
import { gmOnly } from '../../core/events.ts';
import { addPost, advanceTurn, audienceOf, canSee, closeThread, createThread, deletePost, getThread, listThreads, markRead, nudgesDue, postRow, postsFor, SCHEMA, threadByChannel, threadOut, turnOf, updateThread, viewPost, type Thread } from './store.ts';
import { run } from '../../core/db.ts';

const MOD = 'play-by-post';
interface Opts { on: boolean; nudgeHours: number; autoAdvance: boolean; discord: boolean }
export function optsOf(db: DB, worldId: string): Opts {
  try {
    const m = getMod(db, worldId, MOD);
    return { on: m.enabled, nudgeHours: Number(m.options.nudgeHours ?? 24), autoAdvance: m.options.autoAdvance !== false, discord: m.options.discord !== false };
  } catch { return { on: false, nudgeHours: 24, autoAdvance: true, discord: true }; }
}
const mustBeOn = (db: DB, worldId: string) => { const o = optsOf(db, worldId); if (!o.on) throw new HttpError(409, 'Play-by-post is off in this world: the GM turns it on under Mods'); return o; };

// ---- Discord ----

/** Discord markdown and mentions out of text a person wrote. */
const md = (s: string) => s.replace(/([\\*_`~|>])/g, '\\$1').replace(/@(everyone|here)/g, '@\u200b$1').replace(/<([@#&!])/g, '<\u200b$1');
/** A post as Discord shows it. The body is the one a reader with no languages sees, so Polyglot never leaks there. */
export function discordText(db: DB, p: any, name: string): string | null {
  const v = viewPost(db, p, { accountId: '', role: 'player' });
  if (!v || v.deleted) return null;
  if (v.roll) {
    const r = v.roll as { expr: string; total: number; note: string; terms: { term: string; dice: number[] }[] };
    const dice = r.terms.filter((t) => t.dice.length).map((t) => `${t.term.replace(/^\+/, '')} [${t.dice.join(', ')}]`).join(' ');
    return `🎲 **${md(name)}** rolled \`${r.expr}\`${r.note ? ` ${md(r.note)}` : ''}: **${r.total}**${dice ? `  (${dice})` : ''}`;
  }
  return v.voice === 'ooc' ? `-# (out of character) **${md(name)}**: ${md(v.body)}` : `**${md(name)}**: ${md(v.body)}`;
}

async function mirror(d: Deps, t: Thread, p: any) {
  if (!t.discordChannel || p.via !== 'app' || p.voice === 'note' || !optsOf(d.db, t.worldId).discord) return;
  const text = discordText(d.db, p, names(d.db, t.worldId)[p.author_id] ?? 'Someone');
  if (!text) return;
  const outside = await bridgePost(d, t.worldId, t.discordChannel, text);
  if (outside) run(d.db, 'UPDATE pbp_posts SET outside_id = ? WHERE id = ?', outside, p.id);
}
const turnLine = (d: Deps, t: Thread) => { const a = turnOf(t); return a ? `-# Next: **${md(names(d.db, t.worldId)[a] ?? 'someone')}**` : ''; };

/** A command typed in a Discord channel that a scene is linked to: the scene, checked for this caller. */
function sceneFor(d: Deps, c: BridgeCaller): Thread | null {
  if (!optsOf(d.db, c.worldId).on) return null;
  const t = threadByChannel(d.db, c.worldId, c.channelId);
  if (!t || !canSee(t, { accountId: c.accountId, role: c.role })) return null;
  return t;
}

function postFromDiscord(d: Deps, c: BridgeCaller, t: Thread, body: string, voice: unknown) {
  const o = optsOf(d.db, c.worldId);
  const out = tx(d.db, () => {
    const row = addPost(d.db, t, { authorId: c.accountId, role: c.role, body, voice, via: 'discord' });
    const moved = o.autoAdvance && row.voice === 'ic' && turnOf(t) === c.accountId ? advanceTurn(d.db, t) : t;
    return { row, t: moved };
  });
  changed(d, out.t);
  const text = discordText(d.db, postRow(d.db, out.row.id), c.name) ?? '';
  return { content: [text, out.t !== t ? turnLine(d, out.t) : ''].filter(Boolean).join('\n'), ephemeral: false };
}

addBridgeCommand({
  def: { name: 'post', description: 'Post in the play-by-post scene linked to this channel', options: [
    { type: 3, name: 'text', description: 'What your character says or does', required: true, max_length: 1900 },
    { type: 3, name: 'voice', description: 'In or out of character', choices: [{ name: 'In character', value: 'ic' }, { name: 'Out of character', value: 'ooc' }] },
  ] },
  run: (d, c) => {
    const t = sceneFor(d, c);
    if (!t) return { content: 'No open play-by-post scene you are in is linked to this channel.' };
    return postFromDiscord(d, c, t, String(c.opt('text') ?? ''), c.opt('voice') ?? 'ic');
  },
});
addBridgeRoller((d, c, dice) => {
  const t = sceneFor(d, c);
  return t ? postFromDiscord(d, c, t, `/roll ${dice}`, 'ooc') : null;
});

// ---- live events and alerts ----

/** `note`: a GM note came or went, which the players are not told. `was`: the scene before a change, so whoever just lost sight of it lets go of it. */
function changed(d: Deps, t: Thread, post?: string, o: { note?: boolean; was?: Thread } = {}) {
  const now = audienceOf(t), before = o.was ? audienceOf(o.was) : null;
  d.hub.emit(t.worldId, 'pbp', { thread: t.id, ...(post ? { post } : {}) }, o.note ? gmOnly : (v) => now(v) || !!before?.(v));
}

// "Your turn" in a scene, and a nudge every nudgeHours while it stays your turn (each nudge is a new alert).
addAlertSource((d: Deps, res: Response): Alert[] => {
  const c = ctx(res);
  const w = c.world.id;
  const o = optsOf(d.db, w);
  if (!o.on || c.viewer.role !== 'player') return [];
  const out: Alert[] = [];
  for (const t of listThreads(d.db, w)) {
    if (t.status !== 'open' || turnOf(t) !== c.viewer.accountId || !canSee(t, c.viewer)) continue;
    const every = t.nudgeHours ?? o.nudgeHours;
    const k = nudgesDue(t, every);
    out.push({ id: `pbp:${t.id}:${t.turnSince}:${k}`, kind: 'turn', title: k ? `Still your turn: ${t.title}` : `Your turn: ${t.title}`, body: k ? 'The scene is waiting on your post.' : 'It is your turn to post in the scene.', path: `/w/${c.world.slug}/pbp?scene=${t.id}` });
  }
  return out;
});

// ---- routes ----

const viewer = (res: Response): Viewer => ctx(res).viewer;
const W = (res: Response) => ctx(res).world.id as string;
const seen = (db: DB, res: Response, threadId: string) => {
  const t = getThread(db, W(res), threadId);
  if (!canSee(t, viewer(res))) throw new HttpError(404, 'No such scene');
  return t;
};

const feature: Feature = {
  id: 'playbypost',
  schema: SCHEMA,
  houseRules: [MOD],
  worldMount: 'pbp',
  worldRoutes: (d: Deps) => {
    const r = Router({ mergeParams: true });

    r.get('/', (_req, res) => {
      const o = optsOf(d.db, W(res));
      const v = viewer(res);
      res.json({ on: o.on, nudgeHours: o.nudgeHours, threads: o.on ? listThreads(d.db, W(res)).filter((t) => canSee(t, v)).map((t) => threadOut(d.db, t, v)) : [] });
    });

    r.post('/', requireGM, (req, res) => {
      mustBeOn(d.db, W(res));
      const t = createThread(d.db, W(res), viewer(res).accountId, req.body ?? {});
      changed(d, t);
      res.status(201).json(threadOut(d.db, t, viewer(res)));
    });

    r.get('/:id', (req, res) => {
      mustBeOn(d.db, W(res));
      const t = seen(d.db, res, String(req.params.id));
      const v = viewer(res);
      const out = { thread: threadOut(d.db, t, v), posts: postsFor(d.db, t, v) };
      markRead(d.db, t.id, v.accountId);
      res.json(out);
    });

    r.patch('/:id', requireGM, (req, res) => {
      mustBeOn(d.db, W(res));
      const was = getThread(d.db, W(res), String(req.params.id));
      const t = updateThread(d.db, W(res), String(req.params.id), req.body ?? {});
      changed(d, t, undefined, { was });
      res.json(threadOut(d.db, t, viewer(res)));
    });

    r.post('/:id/posts', (req, res) => {
      const o = mustBeOn(d.db, W(res));
      const v = viewer(res);
      const t = seen(d.db, res, String(req.params.id));
      const b = req.body ?? {};
      const out = tx(d.db, () => {
        const row = addPost(d.db, t, { authorId: v.accountId, role: v.role, body: b.body, voice: b.voice });
        const moved = o.autoAdvance && row.voice === 'ic' && turnOf(t) === v.accountId ? advanceTurn(d.db, t) : t;
        return { row, t: moved };
      });
      changed(d, out.t, out.row.id, { note: out.row.voice === 'note' });
      void mirror(d, out.t, postRow(d.db, out.row.id));
      res.status(201).json({ post: viewPost(d.db, postRow(d.db, out.row.id), v), thread: threadOut(d.db, out.t, v) });
    });

    r.delete('/:id/posts/:pid', (req, res) => {
      mustBeOn(d.db, W(res));
      const t = seen(d.db, res, String(req.params.id));
      const p = deletePost(d.db, t, String(req.params.pid), viewer(res));
      if (p.outside_id && t.discordChannel) void bridgeRemove(d, t.worldId, t.discordChannel, p.outside_id);
      changed(d, t, p.id, { note: p.voice === 'note' });
      res.json({ ok: true });
    });

    r.post('/:id/pass', (req, res) => {
      mustBeOn(d.db, W(res));
      const v = viewer(res);
      const t = seen(d.db, res, String(req.params.id));
      if (!t.turnOrder.length) throw new HttpError(409, 'This scene has no turn order');
      if (v.role !== 'gm' && turnOf(t) !== v.accountId) throw new HttpError(403, 'It is not your turn');
      const n = advanceTurn(d.db, t);
      changed(d, n);
      if (n.discordChannel && optsOf(d.db, n.worldId).discord) void bridgePost(d, n.worldId, n.discordChannel, turnLine(d, n));
      res.json(threadOut(d.db, n, v));
    });

    r.post('/:id/close', requireGM, (req, res) => {
      mustBeOn(d.db, W(res));
      const t = getThread(d.db, W(res), String(req.params.id));
      const n = closeThread(d.db, t, String(req.body?.summary ?? ''));
      changed(d, n);
      if (n.discordChannel && optsOf(d.db, n.worldId).discord) void bridgePost(d, n.worldId, n.discordChannel, `📕 **Scene closed: ${md(n.title)}**${n.summary ? `\n${md(n.summary)}` : ''}`);
      res.json(threadOut(d.db, n, viewer(res)));
    });

    return r;
  },
  mcpTools: [
    {
      name: 'list_pbp_threads', gmOnly: true,
      description: 'Play-by-post scenes in this world: title, open or closed, who is in them, whose turn it is and how many posts are unread.',
      props: {}, call: () => ({ method: 'GET', path: '/pbp' }),
    },
    {
      name: 'read_pbp_thread', gmOnly: true,
      description: 'Read one play-by-post scene and its posts (in character, out of character, rolls, GM notes), oldest first. Use it to sum a scene up or to see what a player last did.',
      props: { thread: { type: 'string', description: 'The scene id from list_pbp_threads' } }, required: ['thread'],
      call: (a) => ({ method: 'GET', path: `/pbp/${encodeURIComponent(String(a.thread))}` }),
    },
    {
      name: 'close_pbp_thread', gmOnly: true, write: true,
      description: 'Close a play-by-post scene with a short summary of what happened (players see the summary). Read the scene first.',
      props: { thread: { type: 'string', description: 'The scene id' }, summary: { type: 'string', description: 'What happened in the scene, in a few sentences, past tense' } }, required: ['thread', 'summary'],
      call: (a) => ({ method: 'POST', path: `/pbp/${encodeURIComponent(String(a.thread))}/close`, body: { summary: a.summary } }),
    },
  ],
};
export default feature;
