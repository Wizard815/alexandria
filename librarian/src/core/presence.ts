// Who is checked in on /live. A check-in is a row that has to stay fresh:
// the PUT sets it, and every open event stream of that person in that world
// refreshes it on its keep-alive ping. A closed tab stops pinging, so its row
// goes stale and is dropped instead of staying behind as a phantom session.
import { all, run, type DB } from './db.ts';
import type { EventHub } from './events.ts';

/** How long a check-in lasts without a new PUT or an open event stream. */
export const PRESENCE_TTL_MS = Number(process.env.ALX_PRESENCE_TTL_MS) > 0 ? Number(process.env.ALX_PRESENCE_TTL_MS) : 3 * 60_000;

export const presenceCutoff = (nowMs = Date.now()) => new Date(nowMs - PRESENCE_TTL_MS).toISOString();

/** Refresh a check-in that already exists (never creates one). */
export function touchPresence(db: DB, worldId: string, accountId: string) {
  if (!accountId) return;
  run(db, 'UPDATE presence SET at = ? WHERE world_id = ? AND account_id = ?', new Date().toISOString(), worldId, accountId);
}

/** Drop stale check-ins in a world. Returns the account ids removed; tells live viewers when a hub is given. */
export function prunePresence(db: DB, worldId: string, hub?: EventHub): string[] {
  const cutoff = presenceCutoff();
  const gone = all<{ account_id: string }>(db, 'SELECT account_id FROM presence WHERE world_id = ? AND at < ?', worldId, cutoff).map((r) => r.account_id);
  if (!gone.length) return gone;
  run(db, 'DELETE FROM presence WHERE world_id = ? AND at < ?', worldId, cutoff);
  if (hub) for (const accountId of gone) hub.emit(worldId, 'presence', { accountId, location: null }, () => true);
  return gone;
}

/** Keep check-ins fresh while their person has an event stream open. Call once per hub. */
export function keepPresenceAlive(db: DB, hub: EventHub) {
  return hub.onBeat((worldId, accountId) => { try { touchPresence(db, worldId, accountId); } catch { /* a ping never fails */ } });
}
