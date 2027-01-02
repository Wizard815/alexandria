// Making a session log draft: from the route (the GM's "Draft a summary") and by itself when a session starts ending.
// The draft is there at once, built from the recorded data; the model's summary replaces it when it comes, and a date
// proposal follows. When the model doesn't answer the GM has the data version, the reason, and a way to ask again.
import type { Deps } from '../../app.ts';
import { one, run, tx } from '../../core/db.ts';
import { gmOnly } from '../../core/events.ts';
import { id, now } from '../../core/util.ts';
import { dateProposal, gather, gmNotes, modelSummary, resolveRange, skeleton, type Gathered } from './api.ts';
import { buildTimeline } from './timeline.ts';
import { limited, whileWorking } from './writing.ts';

const rowOf = (d: Deps, did: string) => one<any>(d.db, 'SELECT * FROM sessionlog_drafts WHERE id = ?', did);
const tell = (d: Deps, worldId: string, draftId: string) => d.hub.emit(worldId, 'sessionlog', { action: 'drafted', draftId }, gmOnly);

/**
 * Keep what the model wrote for a draft that was at version `from`. It becomes the current text, unless the GM changed
 * or signed off the draft meanwhile: then it only joins the versions. Nothing when the draft is gone.
 */
export function keepModelText(d: Deps, did: string, from: number, markdown: string, note: string, by: string | null, replace = false) {
  const row = rowOf(d, did);
  if (!row) return;
  const mine = row.current_version === from && !row.approved_at && !row.entry_id;
  if (mine && replace) {
    run(d.db, 'UPDATE sessionlog_versions SET markdown = ?, note = ? WHERE draft_id = ? AND n = ?', markdown, note, did, from);
    run(d.db, 'UPDATE sessionlog_drafts SET updated_at = ? WHERE id = ?', now(), did);
    return;
  }
  const n = (one<{ n: number }>(d.db, 'SELECT MAX(n) AS n FROM sessionlog_versions WHERE draft_id = ?', did)?.n ?? 0) + 1;
  run(d.db, 'INSERT INTO sessionlog_versions (id, draft_id, n, markdown, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)', id('slv_'), did, n, markdown, mine ? note : `${note} (your text was kept)`, by, now());
  if (mine) run(d.db, 'UPDATE sessionlog_drafts SET current_version = ?, updated_at = ? WHERE id = ?', n, now(), did);
}

/** The model writes the summary and then proposes a date change. Never throws for the model: the draft keeps the reason. */
async function write(d: Deps, worldId: string, did: string, g: Gathered, note: string, first: boolean): Promise<void> {
  const from = rowOf(d, did)?.current_version as number;
  await whileWorking(did, 'summary', async () => {
    run(d.db, 'UPDATE sessionlog_drafts SET model_error = NULL WHERE id = ?', did);
    tell(d, worldId, did);
    try {
      const markdown = await limited(d, did, 'summary', (signal) => modelSummary(d, g, signal));
      keepModelText(d, did, from, markdown, note, null, first);
      run(d.db, 'UPDATE sessionlog_drafts SET used_model = 1 WHERE id = ?', did);
      tell(d, worldId, did);
    } catch (e: any) {
      run(d.db, 'UPDATE sessionlog_drafts SET model_error = ? WHERE id = ?', String(e?.message ?? e).slice(0, 300), did);
      return;
    }
    // The summary is in; a date that doesn't come is only a proposal less.
    const p = await limited(d, did, 'date', (signal) => dateProposal(d, g, signal)).catch(() => null);
    if (p) run(d.db, "UPDATE sessionlog_drafts SET proposal = ?, date_status = 'pending' WHERE id = ? AND date_status IN ('none', 'pending')", JSON.stringify(p), did);
  }).finally(() => tell(d, worldId, did));
}

/** Make the draft now, from the data, and let the model write it. `done` settles when the model is through (or gave up). */
export function startDraft(d: Deps, worldId: string, body: { audioSessionId?: unknown; from?: unknown; to?: unknown }, title: string, by: string | null, note?: string): { id: string; done: Promise<void> } {
  const db = d.db;
  const g = gather(db, worldId, resolveRange(db, worldId, body));
  const did = id('sld_');
  tx(db, () => {
    run(db, `INSERT INTO sessionlog_drafts (id, world_id, title, audio_session_id, from_at, to_at, world_start_minutes, gm_notes, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, did, worldId, title, g.audioSessionIds.length === 1 ? g.audioSessionIds[0] : null, g.from, g.to, g.worldStartMinutes, gmNotes(g), by, now(), now());
    run(db, 'INSERT INTO sessionlog_versions (id, draft_id, n, markdown, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)', id('slv_'), did, 1, skeleton(g), note ?? 'drafted from the data (no model)', by, now());
    run(db, 'UPDATE sessionlog_drafts SET timeline = ? WHERE id = ?', JSON.stringify(buildTimeline(db, worldId, g.from, g.to)), did);
  });
  return { id: did, done: write(d, worldId, did, g, note ?? 'drafted by the model', true) };
}

/** Draft a summary and wait for the model. Returns the draft id. */
export async function createDraft(...args: Parameters<typeof startDraft>): Promise<string> {
  const s = startDraft(...args);
  await s.done;
  return s.id;
}

/** Ask the model again for a draft that is there, as a new version. */
export function writeAgain(d: Deps, row: any): Promise<void> {
  const g = gather(d.db, row.world_id, resolveRange(d.db, row.world_id, { audioSessionId: row.audio_session_id ?? undefined, from: row.from_at, to: row.to_at }));
  return write(d, row.world_id, row.id, g, 'drafted by the model', false);
}
