// The trail: what the server did, for a feature that keeps a record of it (features/auditlog, the session audit log).
//
// Core code says what happened (a request answered, an error, a model call, a GM action) with trail(db, entry); a
// listener added with addTrailSink(db, fn) hears it. Listeners are per database, like core/hooks.ts, so two apps in one
// process (tests) never hear each other. With no listener, trail() costs a map lookup. A listener never breaks the
// caller: one that throws is skipped.
import type { DB } from './db.ts';

export type TrailLevel = 'info' | 'warn' | 'error';

export interface TrailEntry {
  /** The world it happened in; null for the server as a whole (a start, a crash). */
  worldId: string | null;
  /** request, error, model, action, client, note, event, server */
  kind: string;
  /** A short name: "POST /sheet/hp", "chat 502", "event combat". */
  name: string;
  level?: TrailLevel;
  accountId?: string | null;
  role?: string | null;
  status?: number | null;
  ms?: number | null;
  /** Anything else worth keeping (cut and cleaned by the listener). */
  detail?: unknown;
}

export type TrailSink = (e: TrailEntry) => void;

const sinks = new WeakMap<DB, Set<TrailSink>>();

export function addTrailSink(db: DB, fn: TrailSink): () => void {
  let s = sinks.get(db);
  if (!s) sinks.set(db, (s = new Set()));
  s.add(fn);
  return () => { s!.delete(fn); };
}

export function trail(db: DB, e: TrailEntry): void {
  const s = sinks.get(db);
  if (!s?.size) return;
  for (const fn of s) { try { fn(e); } catch { /* a listener never breaks the caller */ } }
}

export const hasTrail = (db: DB): boolean => !!sinks.get(db)?.size;
