// What other features may add to a session's draft without reaching into the
// session log: short lines about what happened at the table in the session's
// time range (a tavern game won, say). Each line must be safe for players to
// read: drafts are written for them.
import type { DB } from '../../core/db.ts';

export type MomentSource = (db: DB, worldId: string, from: string, to: string) => string[];
const sources: MomentSource[] = [];
/** A feature registers one source when it loads. */
export function addMoments(fn: MomentSource) { sources.push(fn); }
/** Every registered source's lines for the range; a source that throws is skipped. */
export function momentsFor(db: DB, worldId: string, from: string, to: string): string[] {
  const out: string[] = [];
  for (const s of sources) { try { out.push(...s(db, worldId, from, to)); } catch (e) { console.error('sessionlog: a moments source failed', e); } }
  return out.slice(0, 40);
}
