// Can the transcript tell that the GM is speaking? A GM's always-on mic is a room mic by default: it hears the whole
// table and names no speaker. Then Active mode and the players' watching Squires skip what the GM says (roll calls,
// damage, coin). Read here with plain SQL, so a build without the transcription or Active mode addon just says no.
import type { DB } from './db.ts';
import { all, one } from './db.ts';
import { parseJson } from './util.ts';

/** True when the GM has a mic set up, every one of them is a room mic, and the room mic does not count as the GM. */
export function gmVoiceUnknown(db: DB, worldId: string): boolean {
  try {
    const mics = all<{ room: number }>(db, "SELECT a.room FROM audio_mics a JOIN members m ON m.world_id = a.world_id AND m.account_id = a.account_id AND m.role = 'gm' WHERE a.world_id = ? AND a.mode != 'off' AND a.aside = 0", worldId);
    if (!mics.length || mics.some((m) => !m.room)) return false;
  } catch { return false; }
  try { return parseJson<any>(one<any>(db, 'SELECT listen FROM active_state WHERE world_id = ?', worldId)?.listen, {})?.room !== true; } catch { return true; }
}

/** How many players' Squires watch the table. */
export function squiresWatching(db: DB, worldId: string): number {
  try { return one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM squire_watch s JOIN members m ON m.world_id = s.world_id AND m.account_id = s.account_id AND m.role = 'player' WHERE s.world_id = ? AND s.on_ = 1", worldId)?.n ?? 0; } catch { return 0; }
}
