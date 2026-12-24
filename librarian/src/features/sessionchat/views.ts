// Body views: addons may change how a chat message's text reads for one reader (Polyglot shows a message in a
// language the reader does not speak as garbled words). The stored body never changes; each reader gets their own
// view through viewMessage. A view returns the new text, or null to leave it.
import type { DB } from '../../core/db.ts';
import type { Viewer } from '../../core/policy.ts';

export interface ViewedMessage { id: string; authorId: string; channel: string; kind: string; body: string }
export type BodyView = (db: DB, worldId: string, m: ViewedMessage, v: Viewer) => string | null;

const views: BodyView[] = [];
export function addBodyView(fn: BodyView) { if (!views.includes(fn)) views.push(fn); }

/** The body as this reader sees it, after every addon's view. A view that throws is skipped. */
export function viewBody(db: DB, worldId: string, m: ViewedMessage, v: Viewer): string {
  let body = m.body;
  for (const fn of views) {
    try { const out = fn(db, worldId, { ...m, body }, v); if (typeof out === 'string') body = out; } catch { /* a broken view never hides a message */ }
  }
  return body;
}
