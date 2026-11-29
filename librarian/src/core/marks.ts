// Map marks as one viewer may see them, with the page each pin, note, icon or stop opens (a Biblio article or any library
// page). Shared by the Map routes and Biblio's "On the map" list, so both apply the same rules: the mark's own visibility,
// the GM hiding it, the fog, and the linked page only when this viewer may open it.
import type { Deps } from '../app.ts';
import type { Viewer } from './policy.ts';
import { all, one } from './db.ts';
import { canSee } from './policy.ts';
import { fogLayers, markUnderFog } from './fog.ts';
import { HttpError } from './util.ts';

export interface MarkPage { id: string; title: string; articleId: string | null }

/** Pages this viewer may open, from the ids given: id -> title and Biblio article. */
export function openablePages(d: Deps, worldId: string, viewer: Viewer, ids: string[]): Map<string, MarkPage> {
  const out = new Map<string, MarkPage>();
  const want = [...new Set(ids.filter(Boolean))];
  if (!want.length) return out;
  for (const p of d.library.getMany(worldId, want, viewer) as any[]) out.set(p.id, { id: p.id, title: p.title, articleId: null });
  try {
    const q = [...out.keys()];
    if (q.length) for (const r of all<any>(d.db, `SELECT id, page_id FROM biblio_articles WHERE world_id = ? AND deleted_at IS NULL AND page_id IN (${q.map(() => '?').join(',')})`, worldId, ...q)) {
      const m = out.get(r.page_id);
      if (m) m.articleId = r.id;
    }
  } catch { /* no Biblio tables */ }
  return out;
}

/**
 * The page a new or changed mark should open: `pageId` (a library page) or `articleId` (a Biblio article). undefined: not given,
 * null: take the link off. The one placing it must be able to open the page, so a player cannot point a pin at a GM page.
 */
export function markLink(d: Deps, worldId: string, viewer: Viewer, b: any): string | null | undefined {
  if (b?.pageId === undefined && b?.articleId === undefined) return undefined;
  if (!b.pageId && !b.articleId) return null;
  let pid: string | null = b.pageId ? String(b.pageId).slice(0, 60) : null;
  if (!pid) {
    try { pid = one<any>(d.db, 'SELECT page_id FROM biblio_articles WHERE world_id = ? AND id = ? AND deleted_at IS NULL', worldId, String(b.articleId).slice(0, 60))?.page_id ?? null; } catch { pid = null; }
  }
  if (!pid || !openablePages(d, worldId, viewer, [pid]).has(pid)) throw new HttpError(404, 'Page not found');
  return pid;
}

/** Marks of one map (or of every map, with `opts.pageId` set: the marks that open that page) as this viewer may see them. */
export function visibleMarks(d: Deps, worldId: string, viewer: Viewer, mapId: string | null, opts: { pageId?: string } = {}) {
  const rows = mapId
    ? all<any>(d.db, 'SELECT * FROM map_marks WHERE world_id = ? AND map_id = ? ORDER BY created_at', worldId, mapId)
    : all<any>(d.db, `SELECT * FROM map_marks WHERE world_id = ? AND json_extract(data, '$.pageId') = ? ORDER BY created_at`, worldId, opts.pageId ?? '');
  const fogs = new Map<string, ReturnType<typeof fogLayers>>();
  // Fog is enforced here, not on the page: a mark under fog is never sent to anyone but the GM (and not to the GM's
  // ?view=players table screen either), so a client that ignored the fog would still find nothing under it.
  const fogOf = (m: string) => { if (!fogs.has(m)) fogs.set(m, viewer.role === 'gm' ? [] : fogLayers(d.db, worldId, m)); return fogs.get(m)!; };
  const seen = rows
    .filter((m) => canSee(viewer, m.visibility, m.author_id) && (viewer.role === 'gm' || !m.hidden_by_gm || m.author_id === viewer.accountId))
    .map((m) => ({ ...m, data: JSON.parse(m.data), hidden_by_gm: !!m.hidden_by_gm }))
    .filter((m) => !markUnderFog(fogOf(m.map_id), m));
  const pages = openablePages(d, worldId, viewer, seen.map((m) => m.data?.pageId).filter(Boolean));
  for (const m of seen) {
    if (!m.data?.pageId) continue;
    const p = pages.get(m.data.pageId);
    if (p) m.data.page = p;
    else delete m.data.pageId;
  }
  return opts.pageId && !mapId ? seen.filter((m) => m.data?.pageId === opts.pageId) : seen;
}
