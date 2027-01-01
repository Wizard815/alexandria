// Play-by-post storage and rules: scenes (threads), their posts, a turn order and who has read what.
// Who may see a scene: the GM always; players when the scene is open to the party, or when they are in its cast.
// A private scene (a whisper, a split party) is seen only by the GM and its cast. GM notes in a scene are the GM's.
import { all, one, run, type DB } from '../../core/db.ts';
import type { Role, Viewer } from '../../core/policy.ts';
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import { rollHooks } from '../../core/hooks.ts';
import { isRoll, parseRoll } from '../sessionchat/dice.ts';
import { viewBody } from '../sessionchat/views.ts';

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS pbp_threads (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    private INTEGER NOT NULL DEFAULT 0,
    cast_ids TEXT NOT NULL DEFAULT '[]',
    turn_order TEXT NOT NULL DEFAULT '[]',
    turn_index INTEGER NOT NULL DEFAULT 0,
    turn_since TEXT,
    nudge_hours INTEGER,
    discord_channel TEXT,
    summary TEXT NOT NULL DEFAULT '',
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS pbp_threads_world ON pbp_threads(world_id, status);
  CREATE TABLE IF NOT EXISTS pbp_posts (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES pbp_threads(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL,
    voice TEXT NOT NULL DEFAULT 'ic',
    body TEXT NOT NULL,
    roll TEXT,
    via TEXT NOT NULL DEFAULT 'app',
    outside_id TEXT,
    at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS pbp_posts_thread ON pbp_posts(thread_id, at);
  CREATE TABLE IF NOT EXISTS pbp_reads (
    thread_id TEXT NOT NULL REFERENCES pbp_threads(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    last_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, account_id)
  );
`;

export const MAX_POST = 4000;
export type Voice = 'ic' | 'ooc' | 'note';
export const VOICES: readonly Voice[] = ['ic', 'ooc', 'note'];

export interface Thread {
  id: string; worldId: string; title: string; status: 'open' | 'closed'; private: boolean; cast: string[];
  turnOrder: string[]; turnIndex: number; turnSince: string | null; nudgeHours: number | null; discordChannel: string | null;
  summary: string; createdBy: string | null; createdAt: string; updatedAt: string; closedAt: string | null;
}

const toThread = (r: any): Thread => ({
  id: r.id, worldId: r.world_id, title: r.title, status: r.status === 'closed' ? 'closed' : 'open', private: !!r.private,
  cast: parseJson(r.cast_ids, []), turnOrder: parseJson(r.turn_order, []), turnIndex: Number(r.turn_index) || 0, turnSince: r.turn_since ?? null,
  nudgeHours: r.nudge_hours === null || r.nudge_hours === undefined ? null : Number(r.nudge_hours), discordChannel: r.discord_channel || null,
  summary: r.summary ?? '', createdBy: r.created_by ?? null, createdAt: r.created_at, updatedAt: r.updated_at, closedAt: r.closed_at ?? null,
});

export function getThread(db: DB, worldId: string, threadId: string): Thread {
  const r = one<any>(db, 'SELECT * FROM pbp_threads WHERE world_id = ? AND id = ?', worldId, threadId);
  if (!r) throw new HttpError(404, 'No such scene');
  return toThread(r);
}
export const listThreads = (db: DB, worldId: string): Thread[] => all<any>(db, 'SELECT * FROM pbp_threads WHERE world_id = ? ORDER BY status, updated_at DESC', worldId).map(toThread);
export const threadByChannel = (db: DB, worldId: string, channel: string): Thread | null => {
  const r = one<any>(db, "SELECT * FROM pbp_threads WHERE world_id = ? AND discord_channel = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 1", worldId, channel);
  return r ? toThread(r) : null;
};

/** Every player of the world. */
const players = (db: DB, worldId: string) => all<any>(db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'", worldId).map((m) => m.account_id as string);

/** The GM sees every scene; players see party scenes and the private ones they are cast in. Guests see party scenes. */
export function canSee(t: Thread, v: Viewer): boolean {
  if (v.role === 'gm') return true;
  return !t.private || t.cast.includes(v.accountId);
}
/** Who may post: the GM; in a scene with a cast, its cast; otherwise any player. Closed scenes take no posts. */
export function canPost(t: Thread, v: Viewer): boolean {
  if (t.status !== 'open') return false;
  if (v.role === 'gm') return true;
  if (v.role !== 'player') return false;
  return t.cast.length ? t.cast.includes(v.accountId) : true;
}
/** Whose turn it is, or null when the scene has no turn order. */
export const turnOf = (t: Thread): string | null => (t.turnOrder.length ? t.turnOrder[t.turnIndex % t.turnOrder.length] : null);

/** Who should hear about a scene (live events): the GM and everyone who can see it. */
export const audienceOf = (t: Thread) => (v: Viewer) => canSee(t, v);

function ids(db: DB, worldId: string, v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new HttpError(400, `${field} must be a list of players`);
  const ok = new Set(players(db, worldId));
  const out = [...new Set(v.map(String))];
  for (const a of out) if (!ok.has(a)) throw new HttpError(400, `${field}: ${a.slice(0, 40)} is not a player in this world`);
  return out.slice(0, 30);
}
const channelId = (v: unknown): string | null => {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (!/^\d{15,22}$/.test(s)) throw new HttpError(400, 'The Discord channel must be a channel id (Developer Mode → right-click → Copy ID)');
  return s;
};
const title = (v: unknown) => { const s = String(v ?? '').trim(); if (!s) throw new HttpError(400, 'Give the scene a title'); return s.slice(0, 120); };
const hours = (v: unknown) => (v === undefined || v === null || v === '' ? null : Math.max(0, Math.min(336, Math.round(Number(v)) || 0)));

export interface ThreadInput { title?: unknown; private?: unknown; cast?: unknown; turnOrder?: unknown; nudgeHours?: unknown; discordChannel?: unknown }

export function createThread(db: DB, worldId: string, by: string, b: ThreadInput): Thread {
  const cast = ids(db, worldId, b.cast, 'cast');
  const order = ids(db, worldId, b.turnOrder, 'turnOrder');
  if (cast.length) for (const a of order) if (!cast.includes(a)) throw new HttpError(400, 'Everyone in the turn order must be in the scene');
  const priv = b.private === true;
  if (priv && !cast.length) throw new HttpError(400, 'A private scene needs its cast: who is in it');
  const t = now();
  const row = { id: id('pbp_'), title: title(b.title) };
  run(db, `INSERT INTO pbp_threads (id, world_id, title, private, cast_ids, turn_order, turn_index, turn_since, nudge_hours, discord_channel, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`, row.id, worldId, row.title, priv ? 1 : 0, JSON.stringify(cast), JSON.stringify(order), order.length ? t : null, hours(b.nudgeHours), channelId(b.discordChannel), by, t, t);
  return getThread(db, worldId, row.id);
}

export function updateThread(db: DB, worldId: string, threadId: string, b: ThreadInput & { turnIndex?: unknown; status?: unknown }): Thread {
  const cur = getThread(db, worldId, threadId);
  const next = { ...cur };
  if (b.title !== undefined) next.title = title(b.title);
  if (b.cast !== undefined) next.cast = ids(db, worldId, b.cast, 'cast');
  if (b.private !== undefined) next.private = b.private === true;
  if (b.turnOrder !== undefined) { next.turnOrder = ids(db, worldId, b.turnOrder, 'turnOrder'); next.turnIndex = 0; next.turnSince = next.turnOrder.length ? now() : null; }
  if (b.turnIndex !== undefined && next.turnOrder.length) { next.turnIndex = Math.max(0, Math.round(Number(b.turnIndex)) || 0) % next.turnOrder.length; next.turnSince = now(); }
  if (b.nudgeHours !== undefined) next.nudgeHours = hours(b.nudgeHours);
  if (b.discordChannel !== undefined) next.discordChannel = channelId(b.discordChannel);
  if (b.status !== undefined) {
    if (b.status !== 'open' && b.status !== 'closed') throw new HttpError(400, 'status must be open or closed');
    next.status = b.status; next.closedAt = b.status === 'closed' ? (cur.closedAt ?? now()) : null;
  }
  if (next.private && !next.cast.length) throw new HttpError(400, 'A private scene needs its cast: who is in it');
  if (next.cast.length) for (const a of next.turnOrder) if (!next.cast.includes(a)) throw new HttpError(400, 'Everyone in the turn order must be in the scene');
  run(db, `UPDATE pbp_threads SET title = ?, status = ?, private = ?, cast_ids = ?, turn_order = ?, turn_index = ?, turn_since = ?, nudge_hours = ?, discord_channel = ?, closed_at = ?, updated_at = ? WHERE id = ?`,
    next.title, next.status, next.private ? 1 : 0, JSON.stringify(next.cast), JSON.stringify(next.turnOrder), next.turnIndex, next.turnSince, next.nudgeHours, next.discordChannel, next.closedAt, now(), threadId);
  return getThread(db, worldId, threadId);
}

/** Pass the turn to the next in the order. */
export function advanceTurn(db: DB, t: Thread): Thread {
  if (!t.turnOrder.length) return t;
  run(db, 'UPDATE pbp_threads SET turn_index = ?, turn_since = ?, updated_at = ? WHERE id = ?', (t.turnIndex + 1) % t.turnOrder.length, now(), now(), t.id);
  return getThread(db, t.worldId, t.id);
}

export function closeThread(db: DB, t: Thread, summary: string): Thread {
  run(db, "UPDATE pbp_threads SET status = 'closed', summary = ?, closed_at = ?, updated_at = ? WHERE id = ?", summary.trim().slice(0, 4000), now(), now(), t.id);
  return getThread(db, t.worldId, t.id);
}

export interface NewPost { authorId: string; role: Role; body: string; voice?: unknown; via?: 'app' | 'discord' }

/** Add a post. "/roll …" is rolled on the server (house rule roll hooks add their bonuses). Players cannot write GM notes. */
export function addPost(db: DB, t: Thread, n: NewPost) {
  if (!canPost(t, { accountId: n.authorId, role: n.role })) throw new HttpError(t.status !== 'open' ? 409 : 403, t.status !== 'open' ? 'This scene is closed' : 'You are not in this scene');
  const body = String(n.body ?? '').trim();
  if (!body) throw new HttpError(400, 'Write something first');
  if (body.length > MAX_POST) throw new HttpError(400, `Posts can be up to ${MAX_POST} characters`);
  let voice: Voice = VOICES.includes(n.voice as Voice) ? (n.voice as Voice) : 'ic';
  if (voice === 'note' && n.role !== 'gm') throw new HttpError(403, 'Only the GM writes notes');
  let roll: string | null = null;
  if (isRoll(body)) {
    // The bonuses roll hooks add count (flanking, degrees of success); their chat lines belong to the table chat, not here.
    roll = JSON.stringify(rollHooks(db, t.worldId, parseRoll(body), { accountId: n.authorId, role: n.role }).roll);
  }
  const row = { id: id('pbpp_'), thread_id: t.id, world_id: t.worldId, author_id: n.authorId, voice, body, roll, via: n.via ?? 'app', outside_id: null as string | null, at: now(), edited_at: null, deleted_at: null };
  run(db, 'INSERT INTO pbp_posts (id, thread_id, world_id, author_id, voice, body, roll, via, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', row.id, t.id, t.worldId, row.author_id, voice, body, roll, row.via, row.at);
  if (voice !== 'note') run(db, 'UPDATE pbp_threads SET updated_at = ? WHERE id = ?', row.at, t.id);
  markRead(db, t.id, n.authorId);
  return row;
}

export const postRow = (db: DB, postId: string) => one<any>(db, 'SELECT * FROM pbp_posts WHERE id = ?', postId);

export function deletePost(db: DB, t: Thread, postId: string, v: Viewer) {
  const p = one<any>(db, 'SELECT * FROM pbp_posts WHERE id = ? AND thread_id = ? AND deleted_at IS NULL', postId, t.id);
  if (!p || (p.voice === 'note' && v.role !== 'gm')) throw new HttpError(404, 'No such post');
  if (v.role !== 'gm' && p.author_id !== v.accountId) throw new HttpError(403, 'Only the GM or the author can take a post down');
  run(db, 'UPDATE pbp_posts SET deleted_at = ? WHERE id = ?', now(), postId);
  return p;
}

export function markRead(db: DB, threadId: string, accountId: string) {
  run(db, 'INSERT INTO pbp_reads (thread_id, account_id, last_at) VALUES (?, ?, ?) ON CONFLICT (thread_id, account_id) DO UPDATE SET last_at = excluded.last_at', threadId, accountId, now());
}

/** A post as this reader sees it: GM notes only to the GM, Polyglot's garbling for languages they do not speak. */
export function viewPost(db: DB, p: any, v: Viewer) {
  if (p.voice === 'note' && v.role !== 'gm') return null;
  const deleted = !!p.deleted_at;
  const body = deleted ? '' : viewBody(db, p.world_id, { id: p.id, authorId: p.author_id, channel: 'pbp', kind: p.roll ? 'roll' : 'text', body: p.body }, v);
  return { id: p.id, authorId: p.author_id, voice: p.voice as Voice, body, roll: deleted ? null : parseJson(p.roll, null), via: p.via, at: p.at, deleted };
}

export function postsFor(db: DB, t: Thread, v: Viewer, limit = 300) {
  return all<any>(db, 'SELECT * FROM (SELECT p.*, p.rowid AS seq FROM pbp_posts p WHERE thread_id = ? ORDER BY at DESC, seq DESC LIMIT ?) ORDER BY at, seq', t.id, limit).map((p) => viewPost(db, p, v)).filter(Boolean);
}

export function unread(db: DB, t: Thread, v: Viewer): number {
  const rd = one<any>(db, 'SELECT last_at FROM pbp_reads WHERE thread_id = ? AND account_id = ?', t.id, v.accountId);
  const notes = v.role === 'gm' ? '' : " AND voice <> 'note'";
  return one<any>(db, `SELECT COUNT(*) AS n FROM pbp_posts WHERE thread_id = ? AND author_id <> ? AND deleted_at IS NULL AND at > ?${notes}`, t.id, v.accountId, rd?.last_at ?? '')!.n;
}

/** How many nudge periods have passed since the turn came round (0 before the first nudge is due). */
export function nudgesDue(t: Thread, hoursEach: number, at = Date.now()): number {
  if (!t.turnSince || hoursEach <= 0 || t.status !== 'open' || !turnOf(t)) return 0;
  return Math.max(0, Math.floor((at - Date.parse(t.turnSince)) / (hoursEach * 3_600_000)));
}

export function threadOut(db: DB, t: Thread, v: Viewer) {
  const gm = v.role === 'gm';
  const turn = turnOf(t);
  return {
    id: t.id, title: t.title, status: t.status, private: t.private, cast: t.cast, turnOrder: t.turnOrder, turnIndex: t.turnIndex, turn, myTurn: turn === v.accountId,
    turnSince: t.turnSince, summary: t.summary, createdAt: t.createdAt, updatedAt: t.updatedAt, closedAt: t.closedAt, unread: unread(db, t, v),
    canPost: canPost(t, v), discordLinked: !!t.discordChannel,
    ...(gm ? { nudgeHours: t.nudgeHours, discordChannel: t.discordChannel } : {}),
  };
}
