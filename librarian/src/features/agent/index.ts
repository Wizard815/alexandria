// The GM agent and the player harness on one chat model (PLAN §6).
// Conversations are stored per account; a message is answered in the
// background and delivered by polling (GET /chats/:id) or the 'agent' event.
// Writes the GM agent wants to make wait as pending actions until the GM
// approves them (POST /actions/:id). Combat tools and statblocks live here.
import express, { Router } from 'express';
import type { Feature } from '../types.ts';
import { hasJob, jobConfig, transcribe, speak, ModelUnavailable, withPriority } from '../../core/ai.ts';
import { voicesFor } from '../models/voices.ts';
import { getSquire, squireVoice } from '../playerhelp/quick.ts';
import { buildHint } from '../audio/hint.ts';
import { all, one, run } from '../../core/db.ts';
import { only } from '../../core/events.ts';
import { requireGM } from '../../core/auth.ts';
import { featureSetting } from '../../core/policy.ts';
import { HttpError, int, now, oneOf, str } from '../../core/util.ts';
import { ctx, isGM, me, settings } from '../../routes/_shared.ts';
import { sessionLines, listSessions } from '../audio/api.ts';
import { budgetFor, describeCall, emitAction, harnessTools, historyFor, runAgent, runTool, stopRun, type Caller } from './harness.ts';
import { ALWAYS_ASK } from './auto.ts';
import { altInfo, startAlt } from './alt.ts';
import { fastPlan } from './intent.ts';
import { checkArgs } from './toolargs.ts';
import { think } from '../active/thoughts.ts';
import { speakable } from './speakable.ts';
import { logAgentCall, logAgentCommand } from '../active/log.ts';
import { tryChatCommand } from '../active/commands.ts';
import { addMessage, actionView, chatFolder, chatView, dropIncognito, newChat, ownChat, SCHEMA } from './store.ts';
import { attachPictures, loosePictures, MAX_PICTURE_BYTES, pictureBytes, pictureRoute, savePicture, SCHEMA as PICTURES_SCHEMA } from './pictures.ts';
import { researchNote } from '../templates/web.ts';
import { getTemplate } from '../templates/store.ts';
import { buildStatblock, mod, normalizeStatblock, rollInitiative, saveStatblockPage, statblockFromBody, type Statblock } from './statblock.ts';

const audit = (db: any, worldId: string, accountId: string | null, action: string, detail = '') => run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());
const enc = encodeURIComponent;
const S = (description: string) => ({ type: 'string', description });

/** How long an approval waits for the change to be applied before answering "running" (the card finishes on its own). */
export const APPROVE_WAIT_MS = 1500;

const bearer = (req: any): string => String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();

function routes(d: import('../../app.ts').Deps) {
  const r = Router();
  const W = (res: any): string => ctx(res).world.id;

  /** Who is asking, and with which token the tools will run. */
  const caller = (req: any, res: any): Caller => {
    const gm = isGM(res);
    if (!gm && (ctx(res).viewer.role !== 'player' || featureSetting<boolean>(settings(res), 'agentPlayerChat') === false)) throw new HttpError(403, 'The player assistant is not available to you in this world');
    return { worldId: W(res), worldName: ctx(res).world.name, accountId: me(res), viewer: ctx(res).viewer, harness: gm ? 'gm' : 'player', token: bearer(req), port: req.socket.localPort, settings: settings(res) };
  };
  const needModel = () => { if (!hasJob(d, 'chat')) throw new HttpError(503, 'No chat model is set (Admin → Models), so the assistant cannot answer.'); };

  r.get('/status', (_req, res) => {
    const s = settings(res);
    res.json({ model: hasJob(d, 'chat'), stream: true, harness: isGM(res) ? 'gm' : 'player', voice: { listen: hasJob(d, 'audio'), speak: hasJob(d, 'voice'), players: featureSetting<boolean>(s, 'agentPlayerVoice') !== false }, playerChat: featureSetting<boolean>(s, 'agentPlayerChat') !== false, autoApprove: isGM(res) ? featureSetting<string[]>(s, 'agentAutoApprove') ?? [] : [], auto: isGM(res) && featureSetting<boolean>(s, 'agentAuto') === true, alwaysAsk: isGM(res) ? ALWAYS_ASK : [], alt: isGM(res) ? altInfo(d) : null });
  });

  // ---- chats ----
  r.get('/chats', (req, res) => {
    caller(req, res);
    // Only the chats of the role asking: a GM who was once a player (or the reverse) is not shown the other role's chats.
    // And only the chats of the voice asked for: the broker's ('') or the Squire's (?mode=helper).
    // Template chats are kept apart: no ?template lists the main chats, ?template=only every template chat,
    // ?template=<id> the chats started from one template.
    const mode = req.query.mode === 'helper' ? 'helper' : '';
    const t = typeof req.query.template === 'string' ? req.query.template.slice(0, 80) : '';
    const [tWhere, tArgs] = t === 'only' ? ["template <> ''", []] : t ? ['template = ?', [t]] : ["template = ''", []];
    // Incognito chats are never listed; one left open too long (its screen closed) is cleared away here.
    dropIncognito(d.db, W(res), me(res), caller(req, res).harness);
    const rows = all<any>(d.db, `SELECT id, harness, title, folder, template, created_at, updated_at FROM agent_chats WHERE world_id = ? AND account_id = ? AND harness = ? AND mode = ? AND incognito = 0 AND ${tWhere} ORDER BY updated_at DESC LIMIT 500`, W(res), me(res), caller(req, res).harness, mode, ...tArgs);
    res.json({ chats: rows.map((c) => ({ id: c.id, harness: c.harness, title: c.title, folder: c.folder, template: c.template, createdAt: c.created_at, updatedAt: c.updated_at })) });
  });
  r.post('/chats', (req, res) => {
    const c = caller(req, res);
    const chat = newChat(d.db, c.worldId, c.accountId, c.harness, str(req.body?.title, 'title', { max: 120, optional: true }), {
      folder: req.body?.folder === undefined ? '' : chatFolder(req.body.folder),
      template: str(req.body?.template, 'template', { max: 80, optional: true }).trim(),
      // The GM's quick chat (a small popup beside the assistant) is an incognito chat of its own kind.
      incognito: req.body?.incognito === true || (req.body?.quick === true && c.harness === 'gm'),
    });
    const quick = req.body?.quick === true && c.harness === 'gm';
    if (quick) run(d.db, "UPDATE agent_chats SET mode = 'quick' WHERE id = ?", chat.id);
    // An incognito chat is not saved: it is never listed, and starting another one ends the last (only one quick chat at a time too).
    if (req.body?.incognito === true || quick) dropIncognito(d.db, c.worldId, c.accountId, c.harness, { all: true, keep: chat.id, quick });
    if (req.body?.mode === 'helper' && c.harness === 'player') {
      if (featureSetting<boolean>(settings(res), 'agentPlayerHelper') === false) throw new HttpError(403, 'The GM has turned the Squire chat off');
      run(d.db, "UPDATE agent_chats SET mode = 'helper' WHERE id = ?", chat.id);
    }
    res.status(201).json(chatView(d.db, chat.id));
  });
  // Rename a folder of chats (and every folder inside it), or move it under another one. Folders exist only as the
  // paths chats carry, so this moves the chats.
  r.post('/chats/folders/rename', (req, res) => {
    const c = caller(req, res);
    const from = chatFolder(req.body?.from);
    const to = chatFolder(req.body?.to);
    if (!from) throw new HttpError(400, 'from is required');
    if (to === from || to.startsWith(`${from}/`)) throw new HttpError(400, 'A folder cannot be moved into itself');
    // Only the list the folder was seen in: the broker's or the helper's chats (a player keeps two lists).
    const mode = req.body?.mode === 'helper' ? 'helper' : '';
    const rows = all<{ id: string; folder: string }>(d.db, "SELECT id, folder FROM agent_chats WHERE world_id = ? AND account_id = ? AND harness = ? AND mode = ? AND template = '' AND (folder = ? OR substr(folder, 1, ?) = ?)", c.worldId, c.accountId, c.harness, mode, from, from.length + 1, `${from}/`);
    for (const r0 of rows) run(d.db, 'UPDATE agent_chats SET folder = ? WHERE id = ?', chatFolder(to + r0.folder.slice(from.length)), r0.id);
    res.json({ moved: rows.length });
  });
  r.get('/chats/:id', (req, res) => {
    caller(req, res);
    const c = ownChat(d.db, W(res), me(res), String(req.params.id));
    if (!c) throw new HttpError(404, 'Chat not found');
    res.json(chatView(d.db, c.id));
  });
  r.patch('/chats/:id', (req, res) => {
    caller(req, res);
    const c = ownChat(d.db, W(res), me(res), String(req.params.id));
    if (!c) throw new HttpError(404, 'Chat not found');
    // Renaming or moving is not new activity, so the chat keeps its place in the list.
    if (req.body?.title === undefined && req.body?.folder === undefined) throw new HttpError(400, 'title or folder is required');
    if (req.body?.title !== undefined) {
      const title = str(req.body.title, 'title', { max: 120 }).trim();
      if (!title) throw new HttpError(400, 'title is required');
      run(d.db, 'UPDATE agent_chats SET title = ? WHERE id = ?', title, c.id);
    }
    if (req.body?.folder !== undefined) run(d.db, 'UPDATE agent_chats SET folder = ? WHERE id = ?', chatFolder(req.body.folder), c.id);
    res.json(chatView(d.db, c.id));
  });
  r.delete('/chats/:id', (req, res) => {
    const c = ownChat(d.db, W(res), me(res), String(req.params.id));
    if (!c) throw new HttpError(404, 'Chat not found');
    // Leaving an incognito chat mid-reply deletes it too: the reply is stopped first.
    stopRun(c.id);
    run(d.db, 'DELETE FROM agent_chats WHERE id = ?', c.id);
    res.json({ ok: true });
  });

  // Talk to the assistant: a short recording from the chat's mic button, turned into text by the world's own speech
  // model (the audio job), never a browser or cloud dictation service. The text goes back to the box to send.
  // Players too (their own chats; the world setting agentPlayerVoice turns it off). The hint holds party-visible names only.
  r.post('/dictate', express.raw({ type: ['audio/*', 'video/webm', 'application/octet-stream'], limit: 8 * 1024 * 1024 }), async (req, res) => {
    const c = ctx(res);
    if (caller(req, res).harness === 'player' && featureSetting<boolean>(settings(res), 'agentPlayerVoice') === false) throw new HttpError(403, 'The GM has turned voice off in player chats');
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) throw new HttpError(400, 'Send the recording as the request body');
    if (!hasJob(d, 'audio')) throw new HttpError(503, 'No speech model is set (Admin, Models: the audio job)');
    try {
      const t = await transcribe(d, req.body, String(req.headers['content-type'] ?? 'audio/webm'), { prompt: buildHint(d.db, c.world.id) });
      res.json({ text: (t.text ?? t.segments.map((s) => s.text).join(' ')).replace(/\s+/g, ' ').trim() });
    } catch (e) {
      if (e instanceof ModelUnavailable) throw new HttpError(503, 'The speech model is not available right now');
      throw e;
    }
  });

  // Read a reply aloud on the GM's own device: the text goes to the world's own text-to-speech model (the voice job) and the
  // audio comes back to the caller only. It is never played to the table; the GM-only text of a reply stays on the GM's device.
  // A player reads only a reply from their own chat ({messageId}), never text of their choosing; their Squire's chat
  // speaks in the voice they picked for it. { test: true, voice? } reads a fixed line ("Hello, I am <Squire>...") so a
  // player can hear a voice before picking it. The GM may name a voice for one request ({ text, voice }).
  r.post('/speak', async (req, res) => {
    const who = caller(req, res);
    let raw: string;
    let voice = '';
    if (who.harness === 'gm') {
      raw = str(req.body?.text, 'text', { max: 20000 });
      voice = squireVoice(req.body?.voice);
    } else {
      if (featureSetting<boolean>(settings(res), 'agentPlayerVoice') === false) throw new HttpError(403, 'The GM has turned voice off in player chats');
      const sq = getSquire(d.db, W(res), me(res));
      if (req.body?.test === true) {
        raw = `Hello, I am ${sq.name}, your Squire. Ready when you are.`;
        voice = req.body?.voice === undefined ? sq.voice : squireVoice(req.body.voice);
      } else {
        const mid = str(req.body?.messageId, 'messageId', { max: 80 });
        const m = one<{ content: string; mode: string }>(d.db, `SELECT m.content, c.mode FROM agent_messages m JOIN agent_chats c ON c.id = m.chat_id WHERE m.id = ? AND m.role = 'assistant' AND m.status = 'done' AND m.blocked = 0 AND c.world_id = ? AND c.account_id = ? AND c.harness = 'player'`, mid, W(res), me(res));
        if (!m) throw new HttpError(404, 'Reply not found');
        raw = m.content.slice(0, 20000);
        if (m.mode === 'helper') voice = sq.voice;
      }
    }
    const text = speakable(raw);
    if (!text) throw new HttpError(400, 'There is nothing to read aloud');
    if (!hasJob(d, 'voice')) throw new HttpError(503, 'No voice model is set (Admin, Models: the voice job)');
    try {
      const out = await speak(d, text, { format: 'mp3', ...(voice ? { voice } : {}) });
      res.setHeader('Cache-Control', 'no-store');
      res.type(out.mime).send(Buffer.from(out.audio));
    } catch (e) {
      if (e instanceof ModelUnavailable) throw new HttpError(503, 'The voice model is not available right now');
      throw e;
    }
  });

  // The voices the world's voice model offers (models/voices.ts), for a player's Squire voice and the GM. Any member.
  r.get('/voices', async (req, res) => {
    const who = caller(req, res);
    if (who.harness === 'player' && featureSetting<boolean>(settings(res), 'agentPlayerVoice') === false) return res.json({ voices: [], from: 'none', current: '', note: 'The GM has turned voice off in player chats' });
    const list = await voicesFor(d, jobConfig(d, 'voice'));
    res.json({ ...list, ...(who.harness === 'player' ? { squire: getSquire(d.db, W(res), me(res)).voice } : {}) });
  });

  // A picture for the next message in this chat (the raw bytes as the body). Only the chat's owner can add or fetch one.
  r.post('/chats/:id/pictures', express.raw({ type: () => true, limit: MAX_PICTURE_BYTES }), (req, res) => {
    const who = caller(req, res);
    const chat = ownChat(d.db, W(res), me(res), String(req.params.id));
    if (!chat) throw new HttpError(404, 'Chat not found');
    if (chat.harness !== who.harness) throw new HttpError(403, 'This chat belongs to another role');
    if (who.harness === 'player' && featureSetting<boolean>(settings(res), 'agentPlayerPictures') === false) throw new HttpError(403, 'The GM has turned pictures off in player chats');
    res.status(201).json(savePicture(d, chat.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)));
  });
  r.get('/chats/:id/pictures/:pic', (req, res) => {
    caller(req, res);
    const chat = ownChat(d.db, W(res), me(res), String(req.params.id));
    const p = chat ? pictureBytes(d, chat.id, String(req.params.pic)) : null;
    if (!p) throw new HttpError(404, 'Picture not found');
    res.setHeader('Content-Type', p.mime);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(p.data));
  });
  // Whether pictures can go in this chat now, and which model will see them (the attach button shows this).
  r.get('/pictures', async (req, res) => {
    const who = caller(req, res);
    if (who.harness === 'player' && featureSetting<boolean>(settings(res), 'agentPlayerPictures') === false) return res.json({ ok: false, why: 'The GM has turned pictures off in player chats' });
    try { const route = await pictureRoute(d, who.harness); res.json({ ok: true, how: route.how, model: route.model, sure: route.sure }); }
    catch (e) { if (e instanceof HttpError) return res.json({ ok: false, why: e.message }); throw e; }
  });

  r.post('/chats/:id/messages', async (req, res) => {
    const who = caller(req, res);
    const chat = ownChat(d.db, W(res), me(res), String(req.params.id));
    if (!chat) throw new HttpError(404, 'Chat not found');
    if (chat.harness !== who.harness) throw new HttpError(403, 'This chat belongs to another role');
    // A player's helper chat (checked before anything is stored: a refused message leaves nothing behind).
    const mode = (one<any>(d.db, 'SELECT mode FROM agent_chats WHERE id = ?', chat.id)?.mode ?? '') === 'helper' && who.harness === 'player' ? 'helper' as const : undefined;
    if (mode === 'helper' && featureSetting<boolean>(settings(res), 'agentPlayerHelper') === false) throw new HttpError(403, 'The GM has turned the Squire chat off');
    // Pictures uploaded to this chat first (POST /chats/:id/pictures); a message may be only pictures.
    const picIds = loosePictures(d, chat.id, req.body?.pictures);
    if (picIds.length && who.harness === 'player' && featureSetting<boolean>(settings(res), 'agentPlayerPictures') === false) throw new HttpError(403, 'The GM has turned pictures off in player chats');
    const typed = str(req.body?.text, 'text', { max: 8000, optional: picIds.length > 0 }).trim();
    if (!typed && !picIds.length) throw new HttpError(400, 'text is required');
    const text = typed || (picIds.length === 1 ? 'What is in this picture?' : 'What is in these pictures?');
    const page = str(req.body?.page, 'page', { max: 300, optional: true });
    const selection = str(req.body?.selection, 'selection', { max: 3000, optional: true });
    // Which model sees the pictures, checked before anything is stored (a refused message leaves nothing behind).
    const picRoute = picIds.length ? await pictureRoute(d, who.harness) : null;
    // /takeover, /auto music on and the like: Active mode's own commands, no model needed.
    const cmdReply = who.harness === 'gm' && !picIds.length ? tryChatCommand(d, W(res), text) : null;
    if (cmdReply !== null) {
      addMessage(d.db, chat.id, 'user', text, {});
      if (!chat.title) run(d.db, 'UPDATE agent_chats SET title = ? WHERE id = ?', text.slice(0, 60), chat.id);
      addMessage(d.db, chat.id, 'assistant', cmdReply, { status: 'done' });
      logAgentCommand(d, W(res), text, cmdReply);
      return res.status(202).json(chatView(d.db, chat.id));
    }
    // Dice, the date, "next turn" and the like are answered by a rule, so they work with no model at all.
    const fast = picIds.length ? null : fastPlan(text, who.harness === 'gm');
    if (!fast) needModel();
    if (one(d.db, `SELECT 1 FROM agent_messages WHERE chat_id = ? AND status = 'working' AND created_at > ?`, chat.id, new Date(Date.now() - 10 * 60_000).toISOString())) throw new HttpError(409, 'The assistant is still answering the last message');
    const { messages: history, summary } = historyFor(d, chat.id, budgetFor(d).history);
    const asked = addMessage(d.db, chat.id, 'user', text, { context: { page: page || undefined, selection: selection || undefined } });
    attachPictures(d, asked.id, picIds);
    if (!chat.title) run(d.db, 'UPDATE agent_chats SET title = ? WHERE id = ?', (typed || 'Picture').slice(0, 60), chat.id);
    const reply = addMessage(d.db, chat.id, 'assistant', '', { status: 'working' });
    // The GM's questions go before players' when the model server is busy (core/ai.ts, the queue).
    void withPriority(
      who.harness === 'gm' ? 2 : 1,
      () => runAgent(d, { ...who, mode }, { chatId: chat.id, replyId: reply.id, text, context: { page: page || undefined, selection: selection || undefined }, history, summary, fast, ...(picRoute ? { pictures: { ids: picIds, route: picRoute } } : {}) }),
      // Queued behind other requests to the same model: the asker sees "Waiting for the model (N ahead)".
      (ahead) => d.hub.emit(who.worldId, 'agent', { chatId: chat.id, messageId: reply.id, kind: 'queue', ahead, text: `Waiting for the model (${ahead} ahead)` }, only(who.accountId)),
    );
    res.status(202).json(chatView(d.db, chat.id));
  });

  // The ALT button (GM): this one request goes to the ALT model instead of the assistant (alt.ts). Same body as a message,
  // plus `context: false` to send the request and the chat without the context block.
  r.post('/chats/:id/alt', requireGM, (req, res) => {
    const who = caller(req, res);
    const chat = ownChat(d.db, W(res), me(res), String(req.params.id));
    if (!chat) throw new HttpError(404, 'Chat not found');
    if (chat.harness !== 'gm') throw new HttpError(403, 'The ALT model is for the GM\'s chats');
    if (!altInfo(d)) throw new HttpError(503, 'No ALT model is set (Admin → Models, or GM → Setup → Models).');
    const text = str(req.body?.text, 'text', { max: 8000 }).trim();
    if (!text) throw new HttpError(400, 'text is required');
    const page = str(req.body?.page, 'page', { max: 300, optional: true });
    const selection = str(req.body?.selection, 'selection', { max: 3000, optional: true });
    if (one(d.db, `SELECT 1 FROM agent_messages WHERE chat_id = ? AND status = 'working' AND created_at > ?`, chat.id, new Date(Date.now() - 10 * 60_000).toISOString())) throw new HttpError(409, 'The assistant is still answering the last message');
    if (!chat.title) run(d.db, 'UPDATE agent_chats SET title = ? WHERE id = ?', text.slice(0, 60), chat.id);
    startAlt(d, who, { chatId: chat.id, text, context: { page: page || undefined, selection: selection || undefined }, withContext: req.body?.context !== false });
    res.status(202).json(chatView(d.db, chat.id));
  });

  /** The Stop button: end the answer being written; what was shown so far is kept. */
  r.post('/chats/:id/stop', (req, res) => {
    caller(req, res);
    const chat = ownChat(d.db, W(res), me(res), String(req.params.id));
    if (!chat) throw new HttpError(404, 'Chat not found');
    const stopped = stopRun(chat.id);
    // No run is alive for it (the server restarted since): the unfinished reply is closed here so the input is not locked for ten minutes.
    if (!stopped) run(d.db, `UPDATE agent_messages SET status = 'done', content = CASE WHEN content = '' THEN '_Stopped._' ELSE content END WHERE chat_id = ? AND status = 'working'`, chat.id);
    res.json({ stopped });
  });

  // ---- pending actions (GM) ----
  r.get('/actions', requireGM, (req, res) => {
    const st = typeof req.query.status === 'string' ? req.query.status : 'pending';
    const rows = all<any>(d.db, 'SELECT * FROM agent_actions WHERE world_id = ? AND status = ? ORDER BY created_at DESC LIMIT 100', W(res), st);
    res.json({ actions: rows.map(actionView) });
  });

  // Change a card before approving it: the GM fixes an amount, a name or a target instead of rejecting and asking again.
  // The new arguments are checked against the tool's schema like the model's are; the card's words follow the change.
  r.patch('/actions/:id', requireGM, async (req, res) => {
    const worldId = W(res);
    const a = one<any>(d.db, 'SELECT * FROM agent_actions WHERE id = ? AND world_id = ?', String(req.params.id), worldId);
    if (!a) throw new HttpError(404, 'Action not found');
    if (a.status !== 'pending') throw new HttpError(409, `That action is already ${a.status}`);
    const raw = req.body?.args;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'args must be an object');
    if (JSON.stringify(raw).length > 20_000) throw new HttpError(400, 'args is too large');
    const tool = (await harnessTools('gm', { db: d.db, worldId, accountId: null })).find((t) => t.name === a.tool && t.write);
    if (!tool) throw new HttpError(409, 'That tool is no longer available');
    const chk = checkArgs(tool, raw);
    if (chk.problems.length) throw new HttpError(400, chk.problems.join('; '));
    for (const k of tool.required ?? []) if (chk.args[k] === undefined) throw new HttpError(400, `${k} is required`);
    const summary = describeCall(tool.name, chk.args);
    if (!run(d.db, `UPDATE agent_actions SET args = ?, call = ?, summary = ? WHERE id = ? AND status = 'pending'`, JSON.stringify(chk.args), JSON.stringify(tool.call(chk.args)), summary, a.id)) throw new HttpError(409, 'That action was already decided');
    audit(d.db, worldId, me(res), 'agent.edit', `${a.tool} ${a.args} -> ${JSON.stringify(chk.args)}`.slice(0, 500));
    // The Active page's log row for this proposal says what will now run.
    run(d.db, "UPDATE active_log SET summary = ?, args = ?, calls = ? WHERE world_id = ? AND rule_key = ? AND status = 'pending'", summary.slice(0, 400), JSON.stringify(chk.args).slice(0, 4000), JSON.stringify([{ tool: a.tool, args: chk.args }]).slice(0, 8000), worldId, `agent:${a.id}`);
    emitAction(d, worldId, a.account_id, a.id);
    res.json(actionView(one(d.db, 'SELECT * FROM agent_actions WHERE id = ?', a.id)));
  });

  r.post('/actions/:id', requireGM, async (req, res) => {
    const decision = oneOf(req.body?.decision, 'decision', ['approve', 'reject'] as const);
    const worldId = W(res);
    const accountId = me(res);
    const a = one<any>(d.db, 'SELECT * FROM agent_actions WHERE id = ? AND world_id = ?', String(req.params.id), worldId);
    if (!a) throw new HttpError(404, 'Action not found');
    // Claim it first, so two clicks (or two GMs) never run it twice.
    if (!run(d.db, `UPDATE agent_actions SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'`, decision === 'reject' ? 'rejected' : 'running', now(), accountId, a.id)) throw new HttpError(409, 'That action was already decided');
    const note = (text: string) => { addMessage(d.db, a.chat_id, 'assistant', text); d.hub.emit(worldId, 'agent', { kind: 'message', chatId: a.chat_id }, only(a.account_id)); };
    const view = () => actionView(one(d.db, 'SELECT * FROM agent_actions WHERE id = ?', a.id));
    // Every screen (the other chat windows, the phone's Queue) hears about the decision at once, before any work starts.
    emitAction(d, worldId, a.account_id, a.id);
    if (decision === 'reject') {
      audit(d.db, worldId, accountId, 'agent.reject', `${a.tool} ${a.args}`);
      logAgentCall(d, worldId, { tool: a.tool, args: JSON.parse(a.args), summary: a.summary, ok: false, result: 'rejected by the GM', via: 'rejected', actionId: a.id, rejected: true });
      note(`Rejected: ${a.summary}.`);
      think(d, worldId, { source: 'assistant', kind: 'skip', actionId: a.id, chatId: a.chat_id, text: `You rejected: ${a.summary}.` });
      return res.json(view());
    }
    const token = bearer(req);
    const port = req.socket.localPort ?? 0;
    // An approved web search feeds the draft it was for: the results go in the chat and the assistant carries on from them.
    const who = a.tool === 'web_research' && a.account_id === accountId ? caller(req, res) : null;
    const carryOn = async () => {
      if (!who || !hasJob(d, 'chat')) return;
      const chat = ownChat(d.db, worldId, accountId, a.chat_id);
      if (!chat) return;
      // Approved while the reply that proposed it is still being written: carry on once that reply is done (two minutes at most).
      const busy = () => !!one(d.db, `SELECT 1 FROM agent_messages WHERE chat_id = ? AND status = 'working' AND created_at > ?`, chat.id, new Date(Date.now() - 10 * 60_000).toISOString());
      for (let i = 0; i < 240 && busy(); i++) await new Promise((r) => setTimeout(r, 500));
      if (busy()) return;
      const gid = String(JSON.parse(a.args)?.guide ?? '');
      const g = gid ? getTemplate(d.db, worldId, gid) : null;
      const text = g ? `Continue with the web research results above, using guide ${g.name}.` : 'Continue with the web research results above.';
      const { messages: history, summary } = historyFor(d, chat.id, budgetFor(d).history);
      addMessage(d.db, chat.id, 'user', text, {});
      const reply = addMessage(d.db, chat.id, 'assistant', '', { status: 'working' });
      d.hub.emit(worldId, 'agent', { kind: 'message', chatId: chat.id }, only(accountId));
      void withPriority(2, () => runAgent(d, who, { chatId: chat.id, replyId: reply.id, text, context: {}, history, summary, fast: null }));
    };
    // The work never blocks the answer for long: a tool that needs a model (a statblock, a generator) can wait behind other model
    // work, so after a moment the GM gets "running" and the card finishes by itself when the event arrives. The GM's approval jumps
    // the model queue (priority 3) so it is not held behind chat turns.
    const work = withPriority(3, async () => {
      const tool = (await harnessTools('gm', { db: d.db, worldId, accountId: null })).find((t) => t.name === a.tool && t.write);
      let ok = false;
      let out = '';
      if (!tool) out = 'That tool is no longer available.';
      else {
        try {
          const t = await runTool(d, { worldId, token, port }, tool, JSON.parse(a.args));
          ok = t.ok;
          out = t.text;
        } catch (e: any) { out = `The call failed: ${String(e?.message ?? e).slice(0, 200)}`; }
      }
      run(d.db, 'UPDATE agent_actions SET status = ?, result = ? WHERE id = ?', ok ? 'done' : 'failed', out.slice(0, 8000), a.id);
      logAgentCall(d, worldId, { tool: a.tool, args: JSON.parse(a.args), summary: a.summary, ok, result: out, via: 'approved', actionId: a.id });
      audit(d.db, worldId, accountId, 'agent.action', `${a.tool} ${a.args} -> ${ok ? 'done' : 'failed'}`);
      note(ok ? (a.tool === 'web_research' ? researchNote(out) : `Done: ${a.summary}.`) : `That did not work: ${a.summary}. ${out.slice(0, 200)}`);
      think(d, worldId, { source: 'assistant', kind: ok ? 'do' : 'error', actionId: a.id, chatId: a.chat_id, text: ok ? `Approved and done: ${a.summary}.` : `Approved, but it did not work: ${a.summary}. ${out.slice(0, 160)}` });
      emitAction(d, worldId, a.account_id, a.id);
      if (ok && a.tool === 'web_research') void carryOn().catch((e) => console.error('agent: carrying on after web research failed', e));
      return ok;
    }).catch((e) => { console.error('agent: approved action failed', e); return false; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const first = await Promise.race([work, new Promise<'later'>((r) => { timer = setTimeout(() => r('later'), APPROVE_WAIT_MS); })]);
    clearTimeout(timer);
    if (first === 'later') return res.status(202).json(view());
    res.status(first ? 200 : 502).json(view());
  });

  r.get('/leaks', requireGM, (_req, res) => {
    res.json({ leaks: all<any>(d.db, 'SELECT id, account_id, chat_id, matched, at FROM agent_leaks WHERE world_id = ? ORDER BY at DESC LIMIT 50', W(res)).map((l) => ({ id: l.id, accountId: l.account_id, chatId: l.chat_id, matched: l.matched, at: l.at })) });
  });

  // ---- transcript lookup (the search_transcript tool) ----
  r.get('/transcript', (req, res) => {
    const sessions = listSessions(d.db, W(res));
    const sid = typeof req.query.session === 'string' && req.query.session ? req.query.session : sessions[0]?.id;
    const s = sessions.find((x) => x.id === sid);
    if (!s) return res.json({ session: null, lines: [] });
    const q = typeof req.query.q === 'string' ? req.query.q.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [] : [];
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 200);
    // GMs also get the GM-only lines; a player only ever gets the players' transcript.
    let lines = sessionLines(d.db, W(res), s.id, { includeGm: isGM(res) });
    if (q.length) lines = lines.filter((l) => q.every((w) => `${l.speaker} ${l.text}`.toLowerCase().includes(w)));
    res.json({ session: { id: s.id, name: s.name }, lines: lines.slice(-limit) });
  });

  // ---- statblocks (GM) ----
  r.post('/statblock', requireGM, async (req, res) => {
    const b = req.body ?? {};
    const given = ['prompt', 'pageId', 'moduleTermId'].filter((k) => typeof b[k] === 'string' && b[k].trim());
    if (given.length !== 1) throw new HttpError(400, 'Send exactly one of prompt, pageId or moduleTermId');
    const src = given[0] === 'prompt' ? { prompt: str(b.prompt, 'prompt', { max: 2000 }).trim() } : given[0] === 'pageId' ? { pageId: str(b.pageId, 'pageId', { max: 300 }) } : { moduleTermId: str(b.moduleTermId, 'moduleTermId', { max: 300 }) };
    const built = await buildStatblock(d, W(res), ctx(res).viewer, src);
    const page = saveStatblockPage(d, W(res), me(res), built.statblock, built.source);
    audit(d.db, W(res), me(res), 'agent.statblock', `${built.statblock.name} from ${built.source.kind} ${built.source.ref}`);
    const out: any = { statblock: built.statblock, page: { id: page.id, path: page.path, title: page.title }, source: built.source };
    if (b.addToCombat) out.combatant = await addToCombat(req, res, built.statblock, page.id, b);
    res.status(201).json(out);
  });

  /** "Add to combat" for a saved statblock page. */
  r.post('/statblock/:pageId/combat', requireGM, async (req, res) => {
    const pg: any = d.library.get(W(res), String(req.params.pageId), ctx(res).viewer);
    const sb = statblockFromBody(String(pg.body ?? ''));
    if (!sb) throw new HttpError(422, 'That page has no statblock data from the agent');
    res.status(201).json({ combatant: await addToCombat(req, res, sb, pg.id, req.body ?? {}) });
  });

  async function addToCombat(req: any, res: any, sb: Statblock, pageId: string, b: any) {
    const initiative = b.initiative !== undefined && b.initiative !== null ? int(b.initiative, 'initiative', { min: -20, max: 60 })! : Math.max(-20, Math.min(60, rollInitiative(sb)));
    const tool = (await harnessTools('gm')).find((t) => t.name === 'add_combatant')!;
    const t = await runTool(d, { worldId: W(res), token: bearer(req), port: req.socket.localPort }, tool, { name: typeof b.name === 'string' && b.name ? b.name : sb.name, initiative, hp: sb.hp, maxHp: sb.hp, ac: sb.ac, hidden: !!b.hidden, statblockPage: pageId });
    if (!t.ok) throw new HttpError(t.status >= 400 && t.status < 600 ? t.status : 502, `Could not add to combat: ${t.text.slice(0, 200)}`);
    return { ...JSON.parse(t.text), initiative, hp: sb.hp, ac: sb.ac };
  }

  return r;
}

const COMBAT_NOTE = 'Combat ids come from get_combat.';
const COND_ITEM = { anyOf: [{ type: 'string' }, { type: 'object', properties: { name: { type: 'string' }, rounds: { type: 'integer' }, untilEndOf: { type: 'string' }, untilStartOf: { type: 'string' } }, required: ['name'] }] };
const feature: Feature = {
  id: 'agent',
  schema: SCHEMA + PICTURES_SCHEMA,
  migrate(db) {
    // An action approved just before the server stopped never finished: say so instead of showing it as running forever.
    try { db.prepare(`UPDATE agent_actions SET status = 'failed', result = ? WHERE status = 'running'`).run(JSON.stringify({ error: 'The server restarted before this finished. Check whether it happened, then ask again.' })); } catch { /* table not made yet */ }
    // The combat tracker keeps each creature's armor class and the statblock page it came from (GM view only).
    const cols = (db.prepare('PRAGMA table_info(combatants)').all() as any[]).map((c) => c.name);
    if (!cols.includes('ac')) db.exec('ALTER TABLE combatants ADD COLUMN ac INTEGER');
    if (!cols.includes('statblock_page')) db.exec('ALTER TABLE combatants ADD COLUMN statblock_page TEXT');
    // Replies keep their timings; a chat keeps a running summary of its older messages.
    const mcols = (db.prepare('PRAGMA table_info(agent_messages)').all() as any[]).map((c) => c.name);
    if (!mcols.includes('timings')) db.exec('ALTER TABLE agent_messages ADD COLUMN timings TEXT');
    // The guides a reply followed (features/templates).
    if (!mcols.includes('guides')) db.exec('ALTER TABLE agent_messages ADD COLUMN guides TEXT');
    // A message to or from the GM's ALT model (alt.ts): the model's name.
    if (!mcols.includes('alt')) db.exec('ALTER TABLE agent_messages ADD COLUMN alt TEXT');
    const ccols = (db.prepare('PRAGMA table_info(agent_chats)').all() as any[]).map((c) => c.name);
    if (!ccols.includes('summary')) db.exec(`ALTER TABLE agent_chats ADD COLUMN summary TEXT NOT NULL DEFAULT ''`);
    if (!ccols.includes('summary_upto')) db.exec('ALTER TABLE agent_chats ADD COLUMN summary_upto INTEGER NOT NULL DEFAULT 0');
    // A player's chat is with the broker ('') or with their Squire ('helper').
    if (!ccols.includes('mode')) db.exec(`ALTER TABLE agent_chats ADD COLUMN mode TEXT NOT NULL DEFAULT ''`);
    // Chats sit in folders (a path like "Bloodearth/Session 3", '' = top level) and template chats are kept apart.
    if (!ccols.includes('folder')) db.exec(`ALTER TABLE agent_chats ADD COLUMN folder TEXT NOT NULL DEFAULT ''`);
    if (!ccols.includes('template')) db.exec(`ALTER TABLE agent_chats ADD COLUMN template TEXT NOT NULL DEFAULT ''`);
    // Incognito chats: never listed, deleted when the user leaves them (or after INCOGNITO_IDLE_MS without a word).
    if (!ccols.includes('incognito')) db.exec('ALTER TABLE agent_chats ADD COLUMN incognito INTEGER NOT NULL DEFAULT 0');
  },
  settings: {
    agentAutoApprove: {
      type: 'json', default: [],
      validate: (v) => { if (!Array.isArray(v) || v.length > 60 || v.some((x) => typeof x !== 'string' || x.length > 60)) throw new Error('agentAutoApprove must be a list of tool names'); },
    },
    // Auto mode: the GM's assistant applies its changes without a card, except the tools that always ask (auto.ts).
    agentAuto: { type: 'boolean', default: false },
    agentPlayerChat: { type: 'boolean', default: true },
    // A player's own out-of-character helper (their character, items, rules, what the party learned), beside the broker.
    agentPlayerHelper: { type: 'boolean', default: true },
    // Players may send pictures in their chats (their Squire and the table helper). The GM's chat always can.
    agentPlayerPictures: { type: 'boolean', default: true },
    // Players may talk to their chats (the mic, the world's speech model) and have replies read aloud (the voice model).
    agentPlayerVoice: { type: 'boolean', default: true },
    combatRemoveDefeated: { type: 'boolean', default: false },
  },
  worldMount: 'agent',
  worldRoutes: routes,
  mcpTools: [
    { name: 'get_combat', description: `Combat now: whether it is active, the round, whose turn it is, and each creature's initiative, HP and conditions, as you may see them. ${COMBAT_NOTE}`, props: {}, call: () => ({ method: 'GET', path: '/live/combat' }) },
    {
      name: 'add_combatant', write: true,
      description: 'GM: add a creature or a player character to the combat tracker in initiative order. For a player character give accountId (from list_members) and the initiative that player rolled. Give hp (and ac) or a statblock object (from make_statblock); without an initiative one is rolled (d20 plus Dexterity) when a statblock is given or the creature is in the rules module (the result says what was rolled).',
      props: {
        name: S('Name, e.g. Goblin Boss'), initiative: { type: 'integer', description: 'Initiative total; leave it out unless someone said it, and it is rolled' }, hp: { type: 'integer' }, maxHp: { type: 'integer' }, ac: { type: 'integer', description: 'Armor class' },
        hidden: { type: 'boolean', description: 'Hide from players' }, effects: { type: 'array', items: COND_ITEM },
        accountId: S("A player's account id, for a player character"), tempHp: { type: 'integer', description: 'Temporary HP' }, concentration: S('Spell being concentrated on'), deathSaves: { type: 'object', description: 'Death saves {successes, failures, stable, dead}' }, statblockPage: S('Library page id of the saved statblock'), statblock: { type: 'object', description: 'A statblock with hp, ac and abilities' },
      },
      required: ['name'],
      call: (a) => {
        const sb = a.statblock && typeof a.statblock === 'object' ? a.statblock : null;
        const hp = a.hp ?? sb?.hp;
        const dex = sb?.abilities?.dex;
        // Models fill in 0 when nobody said an initiative: for a creature that means "roll it".
        const given = a.initiative === 0 && !a.accountId ? undefined : a.initiative;
        const initiative = given ?? (typeof dex === 'number' ? Math.max(-20, Math.min(60, 1 + Math.floor(Math.random() * 20) + mod(dex))) : undefined);
        return { method: 'POST', path: '/live/combatants', body: { name: a.name, initiative, hp, maxHp: a.maxHp ?? hp, ac: a.ac ?? sb?.ac, hidden: a.hidden, effects: a.effects, statblockPage: a.statblockPage, accountId: a.accountId, tempHp: a.tempHp, concentration: a.concentration, deathSaves: a.deathSaves } };
      },
    },
    { name: 'damage_combatant', write: true, description: `GM: deal damage to a combatant. Temporary HP absorb it first. The result tells you when a concentration save is due (Constitution, DC half the damage, at least 10), and when a player character drops to 0 HP or takes a death save failure; tell the GM. Set crit for a critical hit (two death save failures at 0 HP). ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), amount: { type: 'integer', description: 'Damage, 0 or more' }, crit: { type: 'boolean', description: 'A critical hit' } }, required: ['combatant', 'amount'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { damage: a.amount, crit: a.crit } }) },
    { name: 'heal_combatant', write: true, description: `GM: heal a combatant (not above its max HP; temporary HP are untouched). A player character healed above 0 HP stops making death saves. ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), amount: { type: 'integer', description: 'Healing, 0 or more' } }, required: ['combatant', 'amount'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { heal: a.amount } }) },
    { name: 'set_conditions', write: true, description: `GM: replace a combatant's conditions (e.g. Prone, Poisoned). Send the full list; an empty list clears them. A condition may be a name or an object with a duration: rounds (counts down each new round), or untilEndOf / untilStartOf (a combatant id or name: ends at the end / start of that creature's next turn). A bare name keeps the timer the condition already has. next_turn removes expired ones and reports them. ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), conditions: { type: 'array', items: COND_ITEM } }, required: ['combatant', 'conditions'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { effects: a.conditions } }) },
    { name: 'give_temp_hp', write: true, description: `GM: give a combatant temporary HP. They never stack: the higher of the old and new amount is kept. ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), amount: { type: 'integer', description: 'Temporary HP granted' } }, required: ['combatant', 'amount'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { tempHp: a.amount } }) },
    { name: 'set_concentration', write: true, description: `GM: mark a combatant as concentrating on a spell (replacing any earlier one), or leave spell empty when it stops or loses concentration. Damage then asks for a Constitution save. ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), spell: S('Spell name; empty to end concentration') }, required: ['combatant'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { concentration: a.spell ? String(a.spell) : null } }) },
    { name: 'concentration_save', write: true, description: `GM: settle the Constitution save a combatant owes to keep concentrating. Give result pass or fail, or the total rolled to compare with the DC. A fail ends the concentration. ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), result: { type: 'string', enum: ['pass', 'fail'] }, roll: { type: 'integer', description: 'Save total, instead of result' } }, required: ['combatant'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { concentrationSave: a.result ? { result: a.result } : { roll: a.roll } } }) },
    { name: 'death_save', write: true, description: `GM: record a death saving throw a player character at 0 HP rolled. Not for taking damage: "drops to 0" or a hit is damage_combatant (it handles 0 HP itself). Give roll (the d20: 20 brings them back at 1 HP, 1 is two failures, 10 or more a success) or result success or failure. Three successes: stable. Three failures: dead. ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), roll: { type: 'integer', description: 'The d20 rolled, 1 to 20' }, result: { type: 'string', enum: ['success', 'failure'] } }, required: ['combatant'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { deathSave: typeof a.roll === 'number' ? { roll: a.roll } : { result: a.result } } }) },
    { name: 'set_combatant_state', write: true, description: `GM: put exact values on a combatant to correct a mistake or undo one: hp, tempHp (set exactly, no stacking rule), concentration (spell name or empty), deathSaves ({successes, failures, stable, dead} or null) and conditions. Leave out what should not change. ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), hp: { type: 'integer' }, tempHp: { type: 'integer' }, concentration: { description: 'Spell name, {spell, dc} with a save due, or null' }, deathSaves: { type: 'object', description: 'Or null to clear' }, conditions: { type: 'array', items: COND_ITEM } }, required: ['combatant'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { hp: a.hp, setTempHp: a.tempHp, concentration: a.concentration, deathSaves: a.deathSaves, effects: a.conditions } }) },
    { name: 'remove_combatant', write: true, description: `GM: take a creature out of the combat tracker (e.g. when it dies, is killed or flees). ${COMBAT_NOTE}`, props: { combatant: S('Combatant id') }, required: ['combatant'], call: (a) => ({ method: 'DELETE', path: `/live/combatants/${enc(a.combatant)}` }) },
    { name: 'set_initiative', write: true, description: `GM: set the initiative of a creature already in the tracker. Give value (the total), or leave it out to roll d20 plus bonus. ${COMBAT_NOTE}`, props: { combatant: S('Combatant id'), value: { type: 'integer', description: 'Initiative total' }, bonus: { type: 'integer', description: 'Added to the d20 when rolling' } }, required: ['combatant'], call: (a) => ({ method: 'PATCH', path: `/live/combatants/${enc(a.combatant)}`, body: { initiative: typeof a.value === 'number' ? a.value : Math.max(-20, Math.min(60, 1 + Math.floor(Math.random() * 20) + (typeof a.bonus === 'number' ? a.bonus : 0))) } }) },
    { name: 'set_combat', write: true, description: 'GM: start combat (active true) or end the fight (active false), or set the round or whose turn it is (0 is the first in the order). Use it for "end combat" / "the fight is over".', props: { active: { type: 'boolean' }, round: { type: 'integer' }, turn: { type: 'integer' } }, call: (a) => ({ method: 'PUT', path: '/live/combat', body: { active: a.active, round: a.round, turn: a.turn } }) },
    { name: 'next_turn', write: true, description: 'GM: end the current turn and move to the next combatant (starts combat if it is not active). Conditions whose time is up are removed and listed in `ended`; deathSaveDue names a player character at 0 HP whose turn it now is. Tell the GM about both.', props: {}, call: () => ({ method: 'POST', path: '/live/combat/next' }) },
    {
      name: 'search_transcript',
      description: "Lines of the live session transcript (the latest session unless one is given), optionally only those containing all the words in q. A GM also gets GM-only lines; a player gets only the players' transcript. Cite lines by speaker and text.",
      props: { query: S('Words that must all appear (optional)'), session: S('Session id (default: the latest)'), limit: { type: 'integer' } },
      call: (a) => ({ method: 'GET', path: `/agent/transcript?q=${enc(a.query ?? '')}&session=${enc(a.session ?? '')}&limit=${enc(String(a.limit ?? 30))}` }),
    },
    {
      name: 'make_statblock', write: true,
      description: 'GM: build a statblock (stats for a monster or NPC, by challenge rating) and save it as a GM-only page in the Statblocks folder. Give one of: moduleTermId (copy a game-module monster, e.g. dnd-2024:monster-goblin-warrior), pageId (a library page about the creature) or prompt (describe it). addToCombat puts it in initiative with its HP and AC.',
      props: { prompt: S('What the creature is'), pageId: S('Library page id'), moduleTermId: S('Module term id'), addToCombat: { type: 'boolean' }, initiative: { type: 'integer' }, name: S('Name in combat, if different') },
      call: (a) => ({ method: 'POST', path: '/agent/statblock', body: { prompt: a.prompt, pageId: a.pageId, moduleTermId: a.moduleTermId, addToCombat: a.addToCombat, initiative: a.initiative, name: a.name } }),
    },
  ],
};
void describeCall; void normalizeStatblock;
export default feature;
