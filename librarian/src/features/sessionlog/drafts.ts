// Making a session log draft: from the route (the GM's "Draft a summary") and by itself when a session starts ending.
import type { Deps } from '../../app.ts';
import { run, tx } from '../../core/db.ts';
import { id, now } from '../../core/util.ts';
import { draftSummary, gather, gmNotes, resolveRange } from './api.ts';
import { buildTimeline } from './timeline.ts';

/** Draft a summary (the model, or the data when no model answers) and keep it as version 1. Returns the draft id. */
export async function createDraft(d: Deps, worldId: string, body: { audioSessionId?: unknown; from?: unknown; to?: unknown }, title: string, by: string | null, note?: string): Promise<string> {
  const db = d.db;
  const range = resolveRange(db, worldId, body);
  const g = gather(db, worldId, range);
  const out = await draftSummary(d, g);
  const did = id('sld_');
  tx(db, () => {
    run(db, `INSERT INTO sessionlog_drafts (id, world_id, title, audio_session_id, from_at, to_at, world_start_minutes, gm_notes, used_model, proposal, date_status, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, did, worldId, title, g.audioSessionIds.length === 1 ? g.audioSessionIds[0] : null, g.from, g.to, g.worldStartMinutes, gmNotes(g), out.usedModel ? 1 : 0,
      out.proposal ? JSON.stringify(out.proposal) : null, out.proposal ? 'pending' : 'none', by, now(), now());
    run(db, 'INSERT INTO sessionlog_versions (id, draft_id, n, markdown, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)', id('slv_'), did, 1, out.markdown, note ?? (out.usedModel ? 'drafted by the model' : 'drafted from the data (no model)'), by, now());
    run(db, 'UPDATE sessionlog_drafts SET timeline = ? WHERE id = ?', JSON.stringify(buildTimeline(db, worldId, g.from, g.to)), did);
  });
  return did;
}
