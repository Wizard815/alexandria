// Pictures in the assistant chats (the GM's Minerva and a player's chats). A picture is uploaded on its own
// (POST /agent/chats/:id/pictures), then named by id in the message that carries it.
//
// Which model sees it:
// - The chat's own model, when the provider says it takes images (models/sight.ts): the picture goes with the
//   message as an image part.
// - Otherwise the Oracle (the 'vision' job; unset: the GM assistant's model) looks first and writes what it sees;
//   that description goes to the chat model as text, so a chat model that is blind still answers about it.
// - A provider that does not describe its models is tried (the chat model first) and the answer says so.
// - No model that can see: the message is refused before anything is stored, with what to set in Models.
//
// Pictures belong to their chat (deleted with it, incognito included) and only the chat's owner can fetch them, so a
// player's picture stays in that player's chat. The Oracle is only shown the picture, never the world.
import type { Deps } from '../../app.ts';
import { chat, jobConfig, ownJobConfig, ModelUnavailable, type ChatMessage, type JobConfig } from '../../core/ai.ts';
import { all, one, run } from '../../core/db.ts';
import { HttpError, id, now } from '../../core/util.ts';
import { sightOf, type Sight } from '../models/sight.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_pictures (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  message_id TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_pictures_chat ON agent_pictures (chat_id, message_id);
`;

/** One picture's largest size (the chat shrinks a photo to about 1600 px before sending, so this is rarely near). */
export const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
/** Pictures one message may carry. */
export const MAX_PER_MESSAGE = 4;
/** A picture uploaded but never sent is dropped after this long. */
const LOOSE_MS = 24 * 60 * 60_000;

export interface Picture { id: string; mime: string; size: number }

/** What the bytes are, from their first bytes (never the header or the name). */
export function pictureMime(b: Buffer): string | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  return null;
}

/** Keep an uploaded picture for a chat. The bytes decide what it is, not the header. */
export function savePicture(d: Deps, chatId: string, bytes: Buffer): Picture {
  if (!bytes?.length) throw new HttpError(400, 'Send the picture as the request body');
  if (bytes.length > MAX_PICTURE_BYTES) throw new HttpError(413, 'That picture is over 8 MB; send a smaller copy');
  const mime = pictureMime(bytes);
  if (!mime) throw new HttpError(415, 'Only PNG, JPEG, WebP or GIF pictures can go in a chat');
  run(d.db, 'DELETE FROM agent_pictures WHERE message_id IS NULL AND created_at < ?', new Date(Date.now() - LOOSE_MS).toISOString());
  const p = { id: id('pic_'), mime, size: bytes.length };
  run(d.db, 'INSERT INTO agent_pictures (id, chat_id, message_id, mime, size, data, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?)', p.id, chatId, p.mime, p.size, bytes, now());
  return p;
}

/** The pictures a new message names: each must be this chat's and not sent yet. */
export function loosePictures(d: Deps, chatId: string, ids: unknown): string[] {
  if (ids === undefined || ids === null) return [];
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw new HttpError(400, 'pictures must be a list of picture ids');
  const list = [...new Set(ids as string[])];
  if (list.length > MAX_PER_MESSAGE) throw new HttpError(400, `A message can carry up to ${MAX_PER_MESSAGE} pictures`);
  for (const p of list) if (!one(d.db, 'SELECT 1 FROM agent_pictures WHERE id = ? AND chat_id = ? AND message_id IS NULL', p, chatId)) throw new HttpError(400, 'A picture was not found (upload it to this chat first)');
  return list;
}

export const attachPictures = (d: Deps, messageId: string, ids: string[]) => { for (const p of ids) run(d.db, 'UPDATE agent_pictures SET message_id = ? WHERE id = ?', messageId, p); };

export const pictureBytes = (d: Deps, chatId: string, picId: string) => one<{ mime: string; data: Buffer }>(d.db, 'SELECT mime, data FROM agent_pictures WHERE id = ? AND chat_id = ?', picId, chatId);

// ---- which model sees it -----------------------------------------------------------

export type Route = { how: 'direct'; model: string; sure: boolean } | { how: 'oracle'; model: string; sure: boolean };

const chatJob = (harness: 'gm' | 'player'): 'gm' | 'player' => (harness === 'gm' ? 'gm' : 'player');
const same = (a: JobConfig | null, b: JobConfig | null) => !!a && !!b && a.baseUrl === b.baseUrl && a.model === b.model;

/** Where a chat's pictures go, or a 409 saying what to attach. */
export async function pictureRoute(d: Deps, harness: 'gm' | 'player'): Promise<Route> {
  const c = jobConfig(d, chatJob(harness));
  const o = jobConfig(d, 'vision');
  const cs: Sight = c ? await sightOf(d, c) : 'no';
  if (c && cs === 'yes') return { how: 'direct', model: c.model, sure: true };
  const os: Sight = o && !same(o, c) ? await sightOf(d, o) : 'no';
  if (o && os === 'yes') return { how: 'oracle', model: o.model, sure: true };
  // Neither is known: an Oracle set on its own (not the GM model it falls back to) was attached to see, so it goes first.
  const ownOracle = !!ownJobConfig(d, 'vision');
  if (o && os === 'unknown' && ownOracle) return { how: 'oracle', model: o.model, sure: false };
  if (c && cs === 'unknown') return { how: 'direct', model: c.model, sure: false };
  if (o && os === 'unknown') return { how: 'oracle', model: o.model, sure: false };
  throw new HttpError(409, `${c ? `The chat model (${c.model}) cannot see pictures` : 'No chat model is set'}${o && !same(o, c) ? `, and neither can the Oracle (${o.model})` : ', and no Oracle (vision) model is set'}. Attach a model that can see pictures to Oracle (Vision) in Models, for example Hy4 Flash, Gemma 3 or Qwen VL.`);
}

/** What the chat model is handed for this message's pictures: the pictures themselves, or the Oracle's words. */
export interface Prepared { images: string[]; note: string; route: Route }

const DESCRIBE = [
  'You describe pictures for a tabletop role-playing game (TTRPG) chat assistant that cannot see them.',
  'Describe what is in the picture plainly and completely: what it shows, any people or creatures, any map (rooms, doors, paths, labels), any writing (copy it word for word), and any game material such as a character sheet, stat block, card or dice (copy the numbers).',
  'Only describe what you see. Do not guess at names or story that are not written in the picture. No preamble.',
  'If the person asked something about the picture, answer that in one last line starting "About the question:".',
].join('\n');

const dataUrl = (p: { mime: string; data: Buffer }) => `data:${p.mime};base64,${Buffer.from(p.data).toString('base64')}`;

export async function preparePictures(d: Deps, chatId: string, ids: string[], question: string, route: Route, signal?: AbortSignal): Promise<Prepared> {
  const pics = ids.map((p) => one<{ id: string; mime: string; data: Buffer; description: string | null }>(d.db, 'SELECT id, mime, data, description FROM agent_pictures WHERE id = ? AND chat_id = ?', p, chatId)).filter((p) => !!p);
  const n = pics.length;
  if (route.how === 'direct') {
    return { images: pics.map(dataUrl), note: `[${n === 1 ? 'A picture is' : `${n} pictures are`} attached to this message.]`, route };
  }
  const lines: string[] = [];
  for (const [i, p] of pics.entries()) {
    let text = p.description ?? '';
    if (!text) {
      try {
        const r = await chat(d, 'vision', {
          messages: [{ role: 'system', content: DESCRIBE }, { role: 'user', content: question ? `The person asks: ${question.slice(0, 600)}` : 'Describe this picture.', images: [dataUrl(p)] }],
          maxTokens: 900, temperature: 0.2,
        }, signal);
        text = r.content.trim().slice(0, 3000);
      } catch (e) {
        if (signal?.aborted) throw e;
        text = '';
        console.error('agent: the Oracle could not describe a picture', e instanceof ModelUnavailable ? e.message : e);
      }
      if (text) run(d.db, 'UPDATE agent_pictures SET description = ? WHERE id = ?', text, p.id);
    }
    lines.push(`Picture ${i + 1}: ${text || '(the Oracle could not read this picture; say so)'}`);
  }
  return { images: [], note: `[The person sent ${n === 1 ? 'a picture' : `${n} pictures`}. You cannot see ${n === 1 ? 'it' : 'them'}; the Oracle (${route.model}) looked and wrote this. Answer from it as if you had seen it yourself; mention the Oracle only when what it wrote is unclear or missing.]\n${lines.join('\n')}`, route };
}

/** How an earlier message's pictures read in the history: the Oracle's words when there are some (pictures are not sent again). */
export function historyNote(d: Deps, messageId: string): string {
  const rows = all<{ description: string | null }>(d.db, 'SELECT description FROM agent_pictures WHERE message_id = ? ORDER BY created_at, rowid', messageId);
  if (!rows.length) return '';
  const said = rows.map((r, i) => (r.description ? `Picture ${i + 1} (from the Oracle): ${r.description.slice(0, 600)}` : '')).filter(Boolean);
  return `\n[${rows.length === 1 ? 'A picture was' : `${rows.length} pictures were`} sent with this message${said.length ? '' : '; it is not shown again'}.]${said.length ? `\n${said.join('\n')}` : ''}`;
}

/** The user message with its pictures, for the chat model. */
export const withPictures = (m: ChatMessage, p: Prepared | null): ChatMessage => (p ? { ...m, content: `${m.content ?? ''}\n\n${p.note}`, ...(p.images.length ? { images: p.images } : {}) } : m);
