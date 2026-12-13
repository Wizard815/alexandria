// Notes every assistant keeps in mind, whatever the message: addons add a source here (Safety tools gives the table's
// lines and veils), and the GM's assistant and each Squire read them with the house rules. Kept free of feature
// imports, like core/panels.ts. A source that throws is skipped; an empty string adds nothing.
import type { DB } from './db.ts';

/** gm: the GM's own assistant (true) or a player's helper (false). */
export type AssistantNote = (db: DB, worldId: string, gm: boolean) => string;
const sources: AssistantNote[] = [];
export function addAssistantNote(fn: AssistantNote): void { if (!sources.includes(fn)) sources.push(fn); }
export function assistantNotes(db: DB, worldId: string, gm: boolean, max = 1500): string {
  const out: string[] = [];
  for (const s of sources) { try { const t = s(db, worldId, gm)?.trim(); if (t) out.push(t); } catch { /* one broken source */ } }
  const text = out.join('\n\n');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
