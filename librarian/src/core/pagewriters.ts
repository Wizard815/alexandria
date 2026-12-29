// Library pages that belong to an addon. Some pages are the published copy of something an addon keeps itself (a
// Biblio article is the first): changing such a page has to go through that addon, so it keeps its own history,
// fields and place. The Base System asks here before it writes a page (an accepted request, for now) and writes the
// library page itself when no addon claims it. An addon registers a writer when its code loads; a writer counts only
// while its part is in use and on in that world (core/liveparts.ts, core/worldaddons.ts).
import type { Deps } from '../app.ts';
import type { Viewer } from './policy.ts';
import { isPartOn } from './liveparts.ts';
import { partOffIn } from './worldaddons.ts';

/** What was written, in the shape a page save returns (id, path, title, visibility) plus anything the addon adds. */
export interface PageWritten { id: string | null; path: string; title: string; visibility: string; [k: string]: unknown }
export interface PageWriteInput { mode: 'append' | 'replace'; text: string; note: string; by: string; viewer: Viewer }
export interface PageWriter {
  /** The part that registers it. */
  part: string;
  /** Writes the page when this addon owns it; null when it does not. */
  write(d: Deps, worldId: string, pageId: string, input: PageWriteInput): PageWritten | null;
}

const writers = new Map<string, PageWriter>();
export function addPageWriter(w: PageWriter) { writers.set(w.part, w); }

/** Writes a page through the addon that owns it; null when no addon in use here claims it (write the page itself). */
export function writeOwnedPage(d: Deps, worldId: string, pageId: string, input: PageWriteInput): PageWritten | null {
  for (const w of writers.values()) {
    if (!isPartOn(w.part) || partOffIn(d.db, worldId, w.part)) continue;
    const out = w.write(d, worldId, pageId, input);
    if (out) return out;
  }
  return null;
}
