// Tables the agent owns: conversations, their messages, pending actions and
// the log of replies the leak check blocked.
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import { alwaysAsk } from './auto.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_chats (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  harness TEXT NOT NULL CHECK (harness IN ('gm', 'player')),
  title TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  summary_upto INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS agent_chats_owner ON agent_chats (world_id, account_id, updated_at);
CREATE TABLE IF NOT EXISTS agent_messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'working', 'error')),
  citations TEXT NOT NULL DEFAULT '[]',
  context TEXT,
  blocked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  timings TEXT,
  guides TEXT
);
CREATE INDEX IF NOT EXISTS agent_messages_chat ON agent_messages (chat_id, created_at);
CREATE TABLE IF NOT EXISTS agent_actions (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL DEFAULT '{}',
  summary TEXT NOT NULL,
  call TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'rejected')),
  result TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  auto INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS agent_actions_world ON agent_actions (world_id, status, created_at);
CREATE TABLE IF NOT EXISTS agent_leaks (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  chat_id TEXT,
  matched TEXT NOT NULL,
  at TEXT NOT NULL
);
`;

export interface Citation { kind: 'page' | 'transcript' | 'term' | 'compendium' | 'web'; id: string; title: string; path?: string; snippet?: string; sessionId?: string; /** A moment the Squire recalled from (playerhelp/recall.ts): the exact words are a History check. */ recall?: boolean }

/**
 * A chat's folder as stored: a path of up to 6 names split by "/", each trimmed and at most 60 characters, '' for the
 * top level. Anything that is not a string is refused.
 */
export const chatFolder = (v: unknown): string => {
  if (v === null || v === '') return '';
  if (typeof v !== 'string') throw new HttpError(400, 'folder must be text');
  const parts = v.split('/').map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (parts.length > 6) throw new HttpError(400, 'Folders go at most 6 deep');
  if (parts.some((p) => p.length > 60)) throw new HttpError(400, 'A folder name is at most 60 characters');
  return parts.join('/');
};

export const newChat = (db: DB, worldId: string, accountId: string, harness: 'gm' | 'player', title = '', o: { folder?: string; template?: string; incognito?: boolean } = {}) => {
  const c = { id: id('chat_'), world_id: worldId, account_id: accountId, harness, title: title.slice(0, 120), folder: o.folder ?? '', template: (o.template ?? '').slice(0, 80), incognito: o.incognito ? 1 : 0, created_at: now(), updated_at: now() };
  run(db, 'INSERT INTO agent_chats (id, world_id, account_id, harness, title, folder, template, incognito, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', c.id, c.world_id, c.account_id, c.harness, c.title, c.folder, c.template, c.incognito, c.created_at, c.updated_at);
  return c;
};

export const ownChat = (db: DB, worldId: string, accountId: string, chatId: string) =>
  one<{ id: string; world_id: string; account_id: string; harness: 'gm' | 'player'; title: string; created_at: string; updated_at: string }>(db, 'SELECT * FROM agent_chats WHERE id = ? AND world_id = ? AND account_id = ?', chatId, worldId, accountId);

/** `alt`: a message sent to (user) or written by (assistant) the GM's ALT model: the model's name. */
export const addMessage = (db: DB, chatId: string, role: 'user' | 'assistant', content: string, extra: { status?: 'done' | 'working' | 'error'; citations?: Citation[]; context?: unknown; blocked?: boolean; alt?: string } = {}) => {
  const m = { id: id('msg_'), chat_id: chatId, role, content, status: extra.status ?? 'done', created_at: now() };
  run(db, 'INSERT INTO agent_messages (id, chat_id, role, content, status, citations, context, blocked, created_at, alt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', m.id, m.chat_id, m.role, m.content, m.status, JSON.stringify(extra.citations ?? []), extra.context === undefined ? null : JSON.stringify(extra.context), extra.blocked ? 1 : 0, m.created_at, extra.alt ?? null);
  run(db, 'UPDATE agent_chats SET updated_at = ? WHERE id = ?', m.created_at, chatId);
  return m;
};

/** Where the time of one reply went, in milliseconds (see docs/MODELS.md, "Reading the timings"). */
export interface Timings {
  totalMs: number;
  /** From the message arriving to the first text leaving for the screen. */
  firstTokenMs?: number;
  /** Time inside model calls (streaming included). */
  modelMs: number;
  /** Wall time running tools (parallel calls overlap). */
  toolMs: number;
  /** Library search and context gathering before the first model call. */
  prepMs: number;
  /** Everything that was neither the model nor a tool: totalMs - modelMs - toolMs. */
  gatewayMs: number;
  rounds: number;
  toolCalls: number;
  snippets: number;
  toolsOffered: number;
  /** Answered by a rule, with no model. */
  fast?: boolean;
  /** Time the player leak gate spent checking sentences. */
  gateMs?: number;
  /** The GM harness only: the titles of the library matches the first message was given, best first. */
  hits?: string[];
  /** Each model round: its time, first byte, tokens (in, out, of which thinking) and the tools it called with their time. */
  steps?: Step[];
}
export interface Step { ms: number; firstByteMs?: number; firstTextMs?: number; inTok?: number; outTok?: number; thinkTok?: number; cost?: number; tools?: string[]; toolMs?: number; toolChars?: number }

export const finishMessage = (db: DB, msgId: string, content: string, status: 'done' | 'error', citations: Citation[] = [], blocked = false, timings?: Timings) => {
  partials.delete(msgId);
  run(db, 'UPDATE agent_messages SET content = ?, status = ?, citations = ?, blocked = ?, timings = ? WHERE id = ?', content, status, JSON.stringify(citations), blocked ? 1 : 0, timings ? JSON.stringify(timings) : null, msgId);
};

/** The reply so far, for a message still being answered (what the screen would show right now). */
const partials = new Map<string, string>();
export const setPartial = (msgId: string, text: string) => { partials.set(msgId, text); };
export const clearPartial = (msgId: string) => { partials.delete(msgId); };

export const messageView = (m: any) => ({
  id: m.id, role: m.role, text: m.status === 'working' ? partials.get(m.id) ?? m.content : m.content, status: m.status, citations: parseJson<Citation[]>(m.citations, []), at: m.created_at,
  timings: m.timings ? parseJson<Timings | null>(m.timings, null) : null,
  guides: m.guides ? parseJson<unknown[]>(m.guides, []) : [],
  ...(m.alt ? { alt: String(m.alt) } : {}),
});

/** The guides a reply follows ("Using guide: Towns") and what each step did, shown above the reply. */
export const setGuideNotes = (db: DB, msgId: string, notes: unknown[]) => { run(db, 'UPDATE agent_messages SET guides = ? WHERE id = ?', JSON.stringify(notes), msgId); };

/** A chat with its messages and the actions waiting on the GM. */
export function chatView(db: DB, chatId: string) {
  const c = one<any>(db, 'SELECT * FROM agent_chats WHERE id = ?', chatId)!;
  // A run that died with the server never finishes: show it as failed.
  const stale = new Date(Date.now() - 10 * 60_000).toISOString();
  run(db, `UPDATE agent_messages SET status = 'error', content = 'The agent was interrupted. Ask again.' WHERE chat_id = ? AND status = 'working' AND created_at < ?`, chatId, stale);
  // Pictures sent with a message (pictures.ts): ids only, the screen fetches each from /chats/:id/pictures/:pic.
  const pics = new Map<string, string[]>();
  for (const p of all<{ id: string; message_id: string }>(db, 'SELECT id, message_id FROM agent_pictures WHERE chat_id = ? AND message_id IS NOT NULL ORDER BY created_at, rowid', chatId)) pics.set(p.message_id, [...(pics.get(p.message_id) ?? []), p.id]);
  const msgs = all<any>(db, 'SELECT * FROM agent_messages WHERE chat_id = ? ORDER BY created_at, rowid', chatId).map((m) => ({ ...messageView(m), ...(pics.has(m.id) ? { pictures: pics.get(m.id) } : {}) }));
  const actions = all<any>(db, 'SELECT * FROM agent_actions WHERE chat_id = ? ORDER BY created_at, rowid', chatId).map(actionView);
  return { id: c.id, harness: c.harness, title: c.title, incognito: !!c.incognito, ...(c.mode === 'quick' ? { quick: true } : {}), createdAt: c.created_at, updatedAt: c.updated_at, messages: msgs, actions, busy: msgs.some((m) => m.status === 'working') };
}

export const actionView = (a: any) => ({
  id: a.id, chatId: a.chat_id, tool: a.tool, args: parseJson(a.args, {}), summary: a.summary, call: parseJson(a.call, {}),
  status: a.status, result: a.result ? String(a.result).slice(0, 2000) : null, auto: !!a.auto, alwaysAsk: alwaysAsk(a.tool), createdAt: a.created_at, decidedAt: a.decided_at,
});


/** An incognito chat nobody has written to for this long is deleted (its screen was closed without leaving it). */
export const INCOGNITO_IDLE_MS = 6 * 60 * 60_000;

/**
 * Delete this account's incognito chats: the ones idle too long, or (`all`) every one but `keep`. A chat whose reply is
 * still being written is left until it finishes.
 */
export function dropIncognito(db: DB, worldId: string, accountId: string, harness: string, o: { all?: boolean; keep?: string; quick?: boolean } = {}): number {
  const idle = new Date(Date.now() - INCOGNITO_IDLE_MS).toISOString();
  // `all` ends only the chats of the same kind: a new quick chat ends the last quick chat, a new incognito chat the last
  // incognito one, so the two never close each other.
  const rows = all<{ id: string }>(db, `SELECT c.id FROM agent_chats c WHERE c.world_id = ? AND c.account_id = ? AND c.harness = ? AND c.incognito = 1 AND c.id <> ?
    AND (c.updated_at < ? OR (? = 1 AND (c.mode = 'quick') = ?))
    AND NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.chat_id = c.id AND m.status = 'working')`, worldId, accountId, harness, o.keep ?? '', idle, o.all ? 1 : 0, o.quick ? 1 : 0);
  for (const r of rows) run(db, 'DELETE FROM agent_chats WHERE id = ?', r.id);
  return rows.length;
}
