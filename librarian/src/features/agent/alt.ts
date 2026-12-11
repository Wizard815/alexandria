// The ALT button: one request from the GM's chat (the assistant panel, its pop-out window, the phone's Ask tab or the
// quick chat) sent to the GM's ALT model instead of Minerva. The ALT model is a second model the admin or GM sets on
// its own (Admin → Models, GM → Setup → Models), often a fast frontier model, for when the local model is slow and the
// GM wants text now: a shop, a description, a list of names. It gets the request, the chat so far and the same context
// block Minerva would get for that message (GM notes included), has no tools and changes nothing. The question and the
// answer stay in the chat, marked, so Minerva can use the answer next ("add that shop to the library").
import type { Deps } from '../../app.ts';
import { chatStream, jobConfig, inferLocation, withPriority, ModelUnavailable, ClassifiedRefused, type ChatMessage } from '../../core/ai.ts';
import { only } from '../../core/events.ts';
import { agentName } from '../minerva/store.ts';
import { CAVEMAN } from '../playerhelp/quick.ts';
import { Live, buildContext, historyFor, trackRun, type Caller, type MessageContext } from './harness.ts';
import { addMessage, clearPartial, finishMessage } from './store.ts';
import { summarizeLater } from './summary.ts';

/** How many earlier messages of the chat go with an ALT request, and how much of each. */
export const ALT_HISTORY = 12;
const ALT_MESSAGE_CHARS = 2500;
const ALT_CONTEXT_CHARS = 14_000;
/** Put after the request: models keep the terse voice best when reminded right before they answer (see playerhelp/quick.ts). */
export const ALT_VOICE_LINE = 'Answer terse, caveman style, fewest words.';

/** The ALT model as the GM's screens show it, or null when none is set (then no ALT button is shown). */
export function altInfo(d: Deps): { model: string; location: 'local' | 'cloud' } | null {
  // Only a model of its own: the ALT job never falls back to the chat model.
  const c = jobConfig(d, 'alt');
  if (!c) return null;
  return { model: c.model, location: c.location ?? inferLocation(c.baseUrl) };
}

export function altSystemPrompt(worldName: string, minerva: string): string {
  return [
    `You are the ALT model: a second, quick helper for the Game Master of the tabletop role-playing campaign "${worldName}". The GM's main assistant is ${minerva}; the GM sent this one request to you instead.`,
    'You have no tools and cannot change anything in the world. Write what the GM asks for: descriptions, shops and their stock, NPCs, names, lists, rules answers, read-aloud text, ideas.',
    'The message starts with a context block (library matches, the page on screen, the campaign status, the date). Facts about this world come only from it and the chat: never contradict them. For creative requests invent freely and make it fit the world; for questions of fact say what is not known instead of guessing.',
    'Use 5e rules unless the context says otherwise. Answer in Markdown.',
    'Use the fewest words that answer: "three names" gets a three-item bullet list of names, nothing else. Lists over paragraphs. The context is background: never repeat or summarise it unless asked.',
    `${CAVEMAN} When the GM asks for text to read or show to players (a description, read-aloud text, a letter, a sign), write that piece in plain, vivid prose, still short.`,
  ].join('\n');
}

/** Earlier messages for the ALT model: text only, the tool-call tags Minerva's history carries taken off, each cut short. */
export function altHistory(messages: ChatMessage[]): ChatMessage[] {
  return messages.slice(-ALT_HISTORY).map((m) => {
    const text = String(m.content ?? '').replace(/\n\[(tool calls this turn|no write tool calls this turn)[^\]\n]*\]$/, '');
    return { role: m.role, content: text.length > ALT_MESSAGE_CHARS ? `${text.slice(0, ALT_MESSAGE_CHARS)} …` : text };
  });
}

export interface AltInput { chatId: string; text: string; context: MessageContext; withContext: boolean }

/**
 * Store the request and an empty reply, and write the reply in the background (streamed to the GM's screens like
 * Minerva's). Returns at once; the Stop button ends it. Throws 503-style ModelUnavailable when no ALT model is set.
 */
export function startAlt(d: Deps, c: Caller, input: AltInput): { replyId: string } {
  const alt = altInfo(d);
  if (!alt) throw new ModelUnavailable('alt', 'No ALT model is set (Admin → Models, or GM → Setup → Models)');
  const { messages: history } = historyFor(d, input.chatId, ALT_HISTORY);
  addMessage(d.db, input.chatId, 'user', input.text, { alt: alt.model, context: { page: input.context.page || undefined, selection: input.context.selection || undefined } });
  const reply = addMessage(d.db, input.chatId, 'assistant', '', { status: 'working', alt: alt.model });
  void withPriority(2, () => runAlt(d, c, { ...input, replyId: reply.id, history }));
  return { replyId: reply.id };
}

async function runAlt(d: Deps, c: Caller, input: AltInput & { replyId: string; history: ChatMessage[] }): Promise<void> {
  const tell = () => d.hub.emit(c.worldId, 'agent', { kind: 'message', chatId: input.chatId }, only(c.accountId));
  const live = new Live(d, c, input.chatId, input.replyId);
  const ac = new AbortController();
  const untrack = trackRun(input.chatId, ac);
  try {
    let ctx = '';
    if (input.withContext) {
      live.status('Gathering context');
      ctx = (await buildContext(d, c, { text: input.text, context: input.context })).text;
      if (ctx.length > ALT_CONTEXT_CHARS) ctx = `${ctx.slice(0, ALT_CONTEXT_CHARS)} …`;
    }
    live.status('Asking the ALT model');
    const minerva = (() => { try { return agentName(d, c.worldId) || 'Minerva'; } catch { return 'Minerva'; } })();
    const messages: ChatMessage[] = [
      { role: 'system', content: altSystemPrompt(c.worldName, minerva) },
      ...altHistory(input.history),
      { role: 'user', content: `${ctx ? `<context>\n${ctx}\n</context>\n\n` : ''}${input.text}\n\n(${ALT_VOICE_LINE})` },
    ];
    const r = await chatStream(d, 'alt', { messages }, (t) => live.push(t), ac.signal);
    live.flush();
    const text = (r.content || live.text).trim();
    finishMessage(d.db, input.replyId, text || '_The ALT model sent an empty answer._', text ? 'done' : 'error');
  } catch (err: any) {
    live.flush();
    const shown = live.text.trim();
    if (err?.name === 'AbortError') finishMessage(d.db, input.replyId, shown ? `${shown}\n\n_Stopped._` : '_Stopped._', 'done');
    else if (err instanceof ClassifiedRefused) finishMessage(d.db, input.replyId, `Not sent to the ALT model: ${err.message}`, 'error');
    else if (err instanceof ModelUnavailable) finishMessage(d.db, input.replyId, `The ALT model is not available: ${err.message}`, 'error');
    else { console.error('agent: ALT request failed', err); finishMessage(d.db, input.replyId, 'The ALT request hit an error. Try again.', 'error'); }
  } finally {
    untrack();
    clearPartial(input.replyId);
  }
  tell();
  summarizeLater(d, input.chatId);
}
