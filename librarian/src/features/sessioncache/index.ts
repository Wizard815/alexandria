// The assistant's session cache (store.ts): a live shelf of notes the assistant preloads on every message, one for the
// GM's assistant and one per player, sealed into a per-session archive when a session ends.
//
//   GET    /cache                    the live shelf (the GM: ?account=<player id> reads a player's, read-only; ?account=gm is the GM's own)
//   GET    /cache/search?q=          notes of every session on the shelf, by words and meaning (archives included)
//   GET    /cache/sessions           the archives: one row per past session (?account= as above)
//   GET    /cache/sessions/:id       the notes kept that session
//   POST   /cache                    { title, text, source?, keep? } add or update a note on your own shelf (?by=agent from the tools)
//   PUT    /cache/:id                { title?, text?, keep? }
//   DELETE /cache/:id
//   POST   /cache/review             GM, before a session: read the library pages the notes came from (every shelf of the
//                                    world) and bring changed notes up to date (the only model call this feature makes),
//                                    then write each player's Squire prep for the coming session (prep.ts, no model)
//   GET    /cache/status             GM: notes per shelf, stale ones, the last seal and review
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import type { Feature } from '../types.ts';
import { all, one, run } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { chat, hasJob } from '../../core/ai.ts';
import { featureSetting } from '../../core/policy.ts';
import { HttpError, now } from '../../core/util.ts';
import { ctx, isGM, me, memberIds, settings } from '../../routes/_shared.ts';
import { worldInSession } from '../bible/when.ts';
import { prepPlayers } from './prep.ts';
import {
  CACHE_SCHEMA, GM_SHELF, LIVE, archiveNotes, archives, dropCache, editCache, embedCacheWaiting, getCache, hashOf, keepNote, liveShelf, searchCache, sealSession,
} from './store.ts';

/** Whose shelf a request reads: a player their own; the GM their own ('gm') or a player's (read-only). */
function shelfOf(d: Deps, req: any, res: any, write: boolean): string {
  if (!isGM(res)) return me(res);
  const a = typeof req.query.account === 'string' && req.query.account ? req.query.account : GM_SHELF;
  if (a === GM_SHELF) return GM_SHELF;
  if (write) throw new HttpError(403, "A player's session cache is theirs: the GM reads it but does not change it");
  if (!memberIds(d.db, ctx(res).world.id, ['player', 'guest']).includes(a)) throw new HttpError(404, 'No such player');
  return a;
}

const on = (res: any) => featureSetting<boolean>(settings(res), 'sessionCache') !== false;
const META = `CREATE TABLE IF NOT EXISTS session_cache_meta (world_id TEXT PRIMARY KEY, sealed_at TEXT, sealed_what TEXT, reviewed_at TEXT, reviewed_what TEXT);`;

/** The session that just ended: the newest stopped recording, or the newest ended table-chat session. */
function endedSession(d: Deps, w: string): { id: string; name: string } | null {
  const rec = (() => { try { return one<any>(d.db, 'SELECT id, name, stopped_at AS at FROM audio_sessions WHERE world_id = ? AND stopped_at IS NOT NULL ORDER BY stopped_at DESC LIMIT 1', w); } catch { return null; } })();
  const chatS = (() => { try { return one<any>(d.db, 'SELECT id, ended_at AS at FROM sessionchat_sessions WHERE world_id = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 1', w); } catch { return null; } })();
  const best = [rec, chatS].filter(Boolean).sort((a: any, b: any) => String(b.at).localeCompare(String(a.at)))[0] as any;
  return best ? { id: best.id, name: best.name || `Session of ${String(best.at).slice(0, 10)}` } : null;
}

/**
 * The last step after a session: seal the live shelves into that session's archive (no model), then, once the
 * after-session batch (embeddings, story bible) is done, embed the cache notes so the next session starts with them ready.
 */
export function sealAfterSession(d: Deps, w: string): { shelves: number; archived: number; dropped: number } | null {
  if (worldInSession(d.db, w)) return null;
  const s = endedSession(d, w);
  if (!s) return null;
  const r = sealSession(d.db, w, s);
  if (r.archived) run(d.db, `INSERT INTO session_cache_meta (world_id, sealed_at, sealed_what) VALUES (?, ?, ?) ON CONFLICT (world_id) DO UPDATE SET sealed_at = excluded.sealed_at, sealed_what = excluded.sealed_what`,
    w, now(), `${s.name}: ${r.archived} notes on ${r.shelves} shelves kept, ${r.dropped} unused ones left the live shelf`);
  void prepPlayers(d, w, prepKey(s.id)).catch((e) => console.error('session cache: player prep failed', e?.message ?? e));
  void afterBatch(d, w);
  return r;
}

async function afterBatch(d: Deps, w: string) {
  // Wait (at most two hours) for the world's bulk build to finish: the cache is the final thing done.
  try {
    const { bulkRunning } = await import('../search/bulkbuild.ts');
    for (let i = 0; i < 720 && bulkRunning(d, w); i++) await new Promise((r) => setTimeout(r, Number(d.env.ALX_CACHE_WAIT_MS ?? 10_000)));
  } catch { /* no search feature */ }
  await embedCacheWaiting(d, w);
}

/** The Squire's prep row for the session after this one (one row per session in its store). */
const prepKey = (endedId: string | undefined) => `after:${endedId ?? 'start'}`;

const excerpt = (body: string, max = 700) => body.replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * GM, before a session: every live note that came from a library page is checked against that page as its shelf's
 * owner sees it now. An automatic copy is refreshed from the page; a note the assistant or a person wrote is rewritten
 * by the chat model to match (at most `max` of those; the rest are marked so the assistant knows). A page that is gone
 * or no longer visible marks the note.
 */
export async function reviewCache(d: Deps, w: string, opts: { max?: number; shelf?: string } = {}): Promise<{ checked: number; current: number; refreshed: number; rewritten: number; stale: number; prepped: number }> {
  const out = { checked: 0, current: 0, refreshed: 0, rewritten: 0, stale: 0, prepped: 0 };
  const max = opts.max ?? 20;
  // `shelf`: one player reviewing their own Squire cache (only their notes and their prep). Without it, every shelf.
  const notes = opts.shelf
    ? all<any>(d.db, `SELECT * FROM session_cache WHERE world_id = ? AND session_id = ? AND account_id = ? AND source LIKE 'page:%'`, w, LIVE, opts.shelf)
    : all<any>(d.db, `SELECT * FROM session_cache WHERE world_id = ? AND session_id = ? AND source LIKE 'page:%'`, w, LIVE);
  for (const n of notes) {
    out.checked++;
    const pageId = n.source.slice(5);
    const viewer: any = n.account_id === GM_SHELF ? { accountId: GM_SHELF, role: 'gm', audience: 'ai' } : { accountId: n.account_id, role: 'player' };
    let body = '';
    try { body = String((d.library.get(w, pageId, viewer) as any)?.body ?? ''); } catch { body = ''; }
    if (!body) { run(d.db, 'UPDATE session_cache SET stale = 1 WHERE id = ?', n.id); out.stale++; continue; }
    const h = hashOf(body);
    if (h === n.source_hash) { out.current++; if (n.stale) run(d.db, 'UPDATE session_cache SET stale = 0 WHERE id = ?', n.id); continue; }
    if (n.by === 'auto') {
      run(d.db, 'UPDATE session_cache SET text = ?, source_hash = ?, stale = 0, updated_at = ? WHERE id = ?', excerpt(body), h, now(), n.id);
      out.refreshed++;
      continue;
    }
    if (out.rewritten >= max || !hasJob(d, 'chat')) { run(d.db, 'UPDATE session_cache SET stale = 1 WHERE id = ?', n.id); out.stale++; continue; }
    try {
      const r = await chat(d, 'chat', {
        noThink: true, temperature: 0.2, maxTokens: 500,
        messages: [
          { role: 'system', content: 'You keep short notes for a tabletop game assistant. Rewrite the note so it matches the page as it is now: keep what is still true, fix what changed, add only what the note was about. Same length or shorter, plain text, no preamble.' },
          { role: 'user', content: `Note "${n.title}":\n${n.text}\n\nThe page it came from, now:\n${body.slice(0, 6000)}` },
        ],
      });
      const text = (r.content ?? '').trim();
      if (!text) throw new Error('empty');
      run(d.db, 'UPDATE session_cache SET text = ?, source_hash = ?, stale = 0, updated_at = ? WHERE id = ?', text.slice(0, 1200), h, now(), n.id);
      out.rewritten++;
    } catch { run(d.db, 'UPDATE session_cache SET stale = 1 WHERE id = ?', n.id); out.stale++; }
  }
  // Each player's Squire prep for the coming session, written again with what changed since the last session.
  try { out.prepped = await prepPlayers(d, w, prepKey(endedSession(d, w)?.id), opts.shelf); } catch (e: any) { console.error('session cache: player prep failed', e?.message ?? e); }
  if (opts.shelf) { await embedCacheWaiting(d, w); return out; }
  run(d.db, `INSERT INTO session_cache_meta (world_id, reviewed_at, reviewed_what) VALUES (?, ?, ?) ON CONFLICT (world_id) DO UPDATE SET reviewed_at = excluded.reviewed_at, reviewed_what = excluded.reviewed_what`,
    w, now(), `${out.checked} notes checked: ${out.current} current, ${out.refreshed} refreshed, ${out.rewritten} rewritten, ${out.stale} marked changed; ${out.prepped} Squire preps written`);
  await embedCacheWaiting(d, w);
  return out;
}

function routes(d: Deps) {
  const r = Router();
  r.use(requirePlayerOrGM);
  r.use((_req, res, next) => { if (!on(res)) throw new HttpError(403, 'The GM has turned the session cache off'); next(); });
  r.get('/', (req, res) => { res.json({ account: shelfOf(d, req, res, false), notes: liveShelf(d.db, ctx(res).world.id, shelfOf(d, req, res, false)) }); });
  r.get('/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 300) : '';
    res.json({ query: q, notes: await searchCache(d, ctx(res).world.id, shelfOf(d, req, res, false), q) });
  });
  r.get('/sessions', (req, res) => { res.json({ sessions: archives(d.db, ctx(res).world.id, shelfOf(d, req, res, false)) }); });
  r.get('/sessions/:id', (req, res) => { res.json({ notes: archiveNotes(d.db, ctx(res).world.id, shelfOf(d, req, res, false), String(req.params.id)) }); });
  r.get('/status', requireGM, (_req, res) => {
    const w = ctx(res).world.id;
    const shelves = all<any>(d.db, 'SELECT account_id AS account, COUNT(*) AS notes, SUM(stale) AS stale, SUM(keep) AS kept FROM session_cache WHERE world_id = ? AND session_id = ? GROUP BY account_id', w, LIVE);
    const meta = one<any>(d.db, 'SELECT * FROM session_cache_meta WHERE world_id = ?', w);
    res.json({ shelves, sealed: meta?.sealed_at ? { at: meta.sealed_at, what: meta.sealed_what } : null, reviewed: meta?.reviewed_at ? { at: meta.reviewed_at, what: meta.reviewed_what } : null, inSession: worldInSession(d.db, w) });
  });
  r.get('/:id', (req, res) => { res.json(getCache(d.db, ctx(res).world.id, shelfOf(d, req, res, false), String(req.params.id))); });
  r.post('/', (req, res) => {
    const b = req.body ?? {};
    const by = req.query.by === 'agent' ? 'agent' : isGM(res) ? 'gm' : 'player';
    res.status(201).json(keepNote(d.db, ctx(res).world.id, shelfOf(d, req, res, true), { title: b.title, text: b.text, source: b.source, keep: b.keep === true, by }));
  });
  r.put('/:id', (req, res) => { res.json(editCache(d.db, ctx(res).world.id, shelfOf(d, req, res, true), String(req.params.id), req.body ?? {}, isGM(res) ? 'gm' : 'player')); });
  r.delete('/:id', (req, res) => { dropCache(d.db, ctx(res).world.id, shelfOf(d, req, res, true), String(req.params.id)); res.json({ ok: true }); });
  // GM: every shelf (Minerva + each Squire) and every prep. Player: their own Squire cache and prep, at most 5 rewrites.
  r.post('/review', async (_req, res) => {
    const w = ctx(res).world.id;
    res.json(isGM(res) ? await reviewCache(d, w) : await reviewCache(d, w, { shelf: me(res), max: 5 }));
  });
  return r;
}

const feature: Feature = {
  id: 'sessioncache',
  schema: CACHE_SCHEMA + META,
  settings: { sessionCache: { type: 'boolean', default: true } },
  worldMount: 'cache',
  worldRoutes: routes,
  // After a session (recording stopped, table chat ended): seal the shelves, then embed them after the batch.
  start: (d: Deps) => {
    const off = d.hub.tap((w: string, type: string, data: any) => {
      if ((type === 'recording' && data?.on === false) || type === 'session-end') { try { sealAfterSession(d, w); } catch (e: any) { console.error('session cache: seal failed', e?.message ?? e); } }
    });
    return typeof off === 'function' ? off : () => {};
  },
  mcpTools: [
    { name: 'cache_keep', selfAction: true, description: 'Keep a short note in your session cache (it comes with every message this session and is ready next session): facts you dug out of the library, rules or tools that you will need again, in your own words with where they came from. A note with the same title is updated. keep: true for something that matters beyond tonight. No approval needed; it changes nothing in the world.', props: { title: { type: 'string', description: 'What the note is about, e.g. "Old Hennet" or "Grapple rules"' }, text: { type: 'string', description: 'The note, at most 1200 characters' }, source: { type: 'string', description: 'Where it came from, e.g. page:pg_123 or term:dnd-2024:condition-grappled' }, keep: { type: 'boolean', description: 'Carry it into every session' } }, required: ['title', 'text'], call: (a) => ({ method: 'POST', path: '/cache?by=agent', body: { title: a.title, text: a.text, source: a.source, keep: a.keep === true } }) },
    { name: 'cache_lookup', description: 'Search your session cache, past sessions included (the live notes are already in the context block): notes you kept on earlier nights, by words and meaning.', props: { q: { type: 'string', description: 'What to look for' } }, required: ['q'], call: (a) => ({ method: 'GET', path: `/cache/search?q=${encodeURIComponent(String(a.q ?? ''))}` }) },
    { name: 'cache_drop', selfAction: true, description: 'Drop a note from your session cache when it is wrong or no longer needed (its id, scn_..., is in the context block).', props: { id: { type: 'string', description: 'Note id (scn_...)' } }, required: ['id'], call: (a) => ({ method: 'DELETE', path: `/cache/${encodeURIComponent(String(a.id))}` }) },
  ],
};
export default feature;
