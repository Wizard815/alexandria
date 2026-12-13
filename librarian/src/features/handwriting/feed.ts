// Handwritten pages as an extra source for the session log's summary draft (features/sessionlog). Only what the
// players may read goes in: the player copy of a GM's saved page (the lines the GM made player-visible), and the
// pages a player shared with the party. A player's own notes, or notes only sent to the GM, never do.
import type { DB } from '../../core/db.ts';
import { all } from '../../core/db.ts';

const MAX = 6000;

/** Player-safe handwritten notes for a time range: by their linked session, else the date they were written. */
export function handwrittenForLog(db: DB, worldId: string, from: string, to: string): string[] {
  let rows: any[] = [];
  try {
    rows = all<any>(db, `SELECT d.title, d.doc_date, s.starts_at, s.ends_at, p.player_body FROM handwriting_docs d
      JOIN pages p ON p.id = d.page_id AND p.world_id = d.world_id
      LEFT JOIN cal_sessions s ON s.id = d.session_id
      WHERE d.world_id = ? AND d.feeds_log = 1 AND d.saved_at IS NOT NULL AND p.visibility = 'party' AND p.player_body IS NOT NULL
        AND (d.gm = 1 OR d.share = 'party')`, worldId);
  } catch { return []; }
  const out: string[] = [];
  let size = 0;
  for (const r of rows) {
    // The linked session overlaps the range, or (no session) the notes were written in it.
    const inRange = r.starts_at ? String(r.starts_at) <= to && String(r.ends_at ?? r.starts_at) >= from : !!r.doc_date && r.doc_date >= from && r.doc_date <= to;
    if (!inRange) continue;
    const body = String(r.player_body).trim();
    if (!body) continue;
    const t = `${r.title}:\n${body}`.slice(0, 3000);
    if (size + t.length > MAX) break;
    out.push(t);
    size += t.length;
  }
  return out;
}
