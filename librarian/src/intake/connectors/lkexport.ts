// A LegendKeeper export (.lk, Project settings > Export) for a LegendKeeper source.
//
// The export holds every page's text, so a world of 900 pages is in the library
// in seconds instead of the half hour the API takes (about two calls a page at
// 160 a minute). It says nothing about who may read a page (permissions live in
// the API only), so:
//
//   - every page from the export is stored GM-only at depth `summary`: the GM,
//     Minerva, search and the story bible have it at once, players do not;
//   - the background reader still reads every page through the API ("fetch
//     everything" is turned on), which applies hidden flags and permissions
//     and makes the page `full`; only then can a player see it;
//   - that read skips the blocks call for a document whose text the export
//     already has (same document, same updatedAt): one call a resource
//     instead of one plus one a document.
//
// The export is ProseMirror; it is turned into the API's block shape here and
// then goes through the same lkBlocks as an API read. Anything not known
// becomes `unsupported`, which the leak guard drops.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { ConnectorContext } from '../connector.ts';
import type { Entry } from '../model.ts';
import { lkBlocks, lkGroups, lkIdentity, lkImageBlocks, lkPageDocs, lkPositions, lkType, lkUrl, lkWithoutTemplates } from './legendkeeper.ts';

/** Largest export accepted (bytes, as uploaded). */
export const LK_EXPORT_MAX = 200 * 1024 * 1024;

export interface LkExport { exportedAt: string | null; resources: any[] }

/** The uploaded file (gzip or plain JSON) as an export, or an Error saying what is wrong with it. */
export function parseLkExport(buf: Buffer): LkExport {
  let text: string;
  try { text = (buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf, { maxOutputLength: 1024 * 1024 * 1024 }) : buf).toString('utf8'); } catch { throw new Error('The file could not be unpacked. Upload the .lk file LegendKeeper made.'); }
  let j: any;
  try { j = JSON.parse(text); } catch { throw new Error('This is not a LegendKeeper export (.lk): it is not JSON.'); }
  if (!j || typeof j !== 'object' || !Array.isArray(j.resources) || (j.version !== undefined && Number(j.version) !== 1)) throw new Error('This is not a LegendKeeper export (.lk) this version knows: no resources list, or a newer export version.');
  return { exportedAt: typeof j.exportedAt === 'string' ? j.exportedAt : null, resources: j.resources.filter((r: any) => r && typeof r === 'object' && r.id && Array.isArray(r.documents)) };
}

// ---- ProseMirror to the API's blocks ----------------------------------------------------------------------------------

const MARK: Record<string, string> = { strong: 'bold', em: 'italic', code: 'code', strike: 'strike', underline: 'underline' };
function runsOf(list: any[] = []): any[] {
  return (Array.isArray(list) ? list : []).flatMap((n: any): any[] => {
    if (n?.type === 'text') {
      const o: any = { text: String(n.text ?? '') };
      for (const m of Array.isArray(n.marks) ? n.marks : []) {
        if (MARK[m?.type]) o[MARK[m.type]] = true;
        else if (m?.type === 'link' && typeof m.attrs?.href === 'string') o.link = m.attrs.href;
      }
      return [o];
    }
    if (n?.type === 'mention' && n.attrs?.id) return [{ mention: { resourceId: String(n.attrs.id), ...(n.attrs.documentId ? { documentId: String(n.attrs.documentId) } : {}), ...(n.attrs.text ? { text: String(n.attrs.text) } : {}) } }];
    if (n?.type === 'hardBreak') return [{ break: true }];
    // Emoji, icons and the like carry no text worth keeping.
    return [];
  });
}

/** An export property (sidebar, infobox row) in the API's PropertyBlock shape. The export has no hidden flag on properties: they stay GM-only. */
function propOf(p: any): any | null {
  switch (p?.type) {
    case 'KEY_VALUE': return { kind: 'keyValue', title: p.title, rows: (Array.isArray(p.data?.rows) ? p.data.rows : []).map((r: any) => ({ key: String(r?.key ?? ''), content: runsOf((r?.value?.content ?? []).flatMap((b: any) => b?.content ?? [])) })) };
    case 'IMAGE': return typeof p.data?.url === 'string' && /^https?:/i.test(p.data.url) ? { kind: 'image', title: p.title, url: p.data.url } : null;
    default: return null;
  }
}
export const lkExportProps = (props: any[] = []): any[] => (Array.isArray(props) ? props : []).map(propOf).filter(Boolean);

/** Export (ProseMirror) nodes as API blocks. */
export function pmToApiBlocks(list: any[] = []): any[] {
  return (Array.isArray(list) ? list : []).flatMap((n: any): any[] => {
    const kids = () => pmToApiBlocks(n.content);
    switch (n?.type) {
      case 'doc': return kids();
      case 'paragraph': return [{ kind: 'paragraph', content: runsOf(n.content) }];
      case 'heading': return [{ kind: 'heading', level: n.attrs?.level ?? 2, content: runsOf(n.content) }];
      case 'bulletList': case 'orderedList': case 'listItem': case 'table': case 'tableRow': case 'tableHeader': case 'tableCell': case 'taskList': case 'blockquote':
        return [{ kind: n.type, children: kids(), ...(n.type === 'orderedList' && n.attrs?.order ? { start: n.attrs.order } : {}) }];
      case 'taskItem': return [{ kind: 'taskItem', content: runsOf((n.content ?? []).flatMap((x: any) => (x?.type === 'paragraph' ? x.content ?? [] : [x]))), checked: n.attrs?.state === 'DONE' || n.attrs?.checked === true }];
      case 'rule': return [{ kind: 'divider' }];
      case 'codeBlock': return [{ kind: 'codeBlock', language: n.attrs?.language ?? undefined, text: runsOf(n.content).map((x) => x.text ?? '').join('') }];
      case 'panel': return [{ kind: 'callout', tone: n.attrs?.panelType ?? 'note', children: kids() }];
      case 'bodiedExtension': return n.attrs?.extensionKey === 'block-secret' ? [{ kind: 'secret', children: kids() }] : [{ kind: `export:${n.attrs?.extensionKey ?? 'extension'}` }];
      case 'extension': {
        const p = n.attrs?.parameters ?? {};
        if (n.attrs?.extensionKey === 'block-resource-collection') return [{ kind: 'resourceCollection', title: p.blockTitle, isTitleHidden: p.isTitleHidden !== false, filter: p.filter }];
        return [{ kind: `export:${n.attrs?.extensionKey ?? 'extension'}` }];
      }
      case 'infoboxPm': {
        const rows = (n.content ?? []).map((r: any) => propOf(r?.attrs?.value)).filter(Boolean);
        return [{ kind: 'infobox', rows, layout: n.attrs?.layout === 'wrap-right' ? 'wrapRight' : n.attrs?.layout, width: n.attrs?.parameters?.blockWidth }];
      }
      // Anything else is not known: lkBlocks makes it `unsupported`, and the leak guard drops it.
      default: return [{ kind: `export:${n?.type ?? 'unknown'}` }];
    }
  });
}

/** A document of the export as Alexandria blocks (the same path as an API read). */
export const lkExportBlocks = (content: any) => lkBlocks(pmToApiBlocks(content?.type === 'doc' ? content.content : Array.isArray(content) ? content : []));

// ---- kept on disk, per source ------------------------------------------------------------------------------------------

const fileOf = (dataDir: string, sourceId: string) => path.join(dataDir, 'lk-exports', `${sourceId.replace(/[^\w-]/g, '_')}.json.gz`);

/** Keep the export for a source (gzip). It holds GM-only text: it sits with the database, never served. */
export function saveLkExport(dataDir: string, sourceId: string, exp: LkExport) {
  const f = fileOf(dataDir, sourceId);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(exp)));
  fs.renameSync(tmp, f);
  memo.delete(f);
}
export function dropLkExport(dataDir: string, sourceId: string) { const f = fileOf(dataDir, sourceId); try { fs.rmSync(f); } catch { /* none */ } memo.delete(f); }

/** When the source's export was made (null: none uploaded). */
export function lkExportInfo(dataDir: string | null, sourceId: string): { exportedAt: string | null; documents: number } | null {
  const docs = dataDir ? docsOf(dataDir, sourceId) : null;
  return docs ? { exportedAt: docs.exportedAt, documents: docs.byId.size } : null;
}

const memo = new Map<string, { mtime: number; exportedAt: string | null; byId: Map<string, { updatedAt: string; content: any }> }>();
function docsOf(dataDir: string, sourceId: string) {
  const f = fileOf(dataDir, sourceId);
  let st: fs.Stats;
  try { st = fs.statSync(f); } catch { memo.delete(f); return null; }
  const hit = memo.get(f);
  if (hit && hit.mtime === st.mtimeMs) return hit;
  try {
    const exp = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8')) as LkExport;
    const byId = new Map<string, { updatedAt: string; content: any }>();
    for (const r of exp.resources ?? []) for (const d of r.documents ?? []) if (d?.id && d.type === 'page' && typeof d.updatedAt === 'string') byId.set(String(d.id), { updatedAt: d.updatedAt, content: d.content });
    const out = { mtime: st.mtimeMs, exportedAt: exp.exportedAt ?? null, byId };
    memo.clear(); // one export in memory at a time is plenty
    memo.set(f, out);
    return out;
  } catch { return null; }
}

/**
 * The text of a document from the source's export, when the export has this very version of it (the API's updatedAt for the
 * document is the export's). Null otherwise: the caller reads it from the API.
 */
export function lkExportDoc(ctx: Pick<ConnectorContext, 'dataDir' | 'sourceId'>, docId: string, updatedAt: unknown): any[] | null {
  if (!ctx.dataDir || typeof updatedAt !== 'string' || !updatedAt) return null;
  const hit = docsOf(ctx.dataDir, ctx.sourceId)?.byId.get(docId);
  return hit && hit.updatedAt === updatedAt ? pmToApiBlocks(hit.content?.type === 'doc' ? hit.content.content : []) : null;
}

/**
 * Every page of the export as an entry: GM-only, depth `summary` (the background reader still reads it through the API, which
 * says who may see it). Timelines and maps' pins need the API; a map page here is its title only.
 */
export function* lkExportEntries(exp: LkExport, cfg: Record<string, any>): Iterable<Entry> {
  const all = lkWithoutTemplates(exp.resources.map((r) => ({ ...r, rank: typeof r.pos === 'string' ? r.pos : r.rank, parentId: r.parentId ?? null })));
  const byId = new Map(all.map((r) => [String(r.id), r]));
  const positions = lkPositions(all);
  const chain = (rid: string): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (let p = byId.get(rid)?.parentId; p && byId.has(String(p)) && !seen.has(String(p)) && out.length < 64; p = byId.get(String(p))?.parentId) { seen.add(String(p)); out.unshift(String(byId.get(String(p)).name ?? '')); }
    return out;
  };
  for (const r of all) {
    // In the export's own order, as the API lists them (the first is the page, the others its tabs).
    const pages = lkPageDocs(r);
    const props = lkExportProps(r.properties);
    for (const d of pages) {
      const idn = lkIdentity(r, pages, d);
      let blocks = d.type === 'page' ? lkExportBlocks(d.content) : [];
      if (idn.first && props.length) blocks = [...lkImageBlocks(props), ...blocks];
      const updatedAt = typeof d.updatedAt === 'string' ? d.updatedAt : null;
      yield {
        externalId: idn.externalId, parentExternalId: idn.parentExternalId, folder: chain(String(r.id)), title: idn.title,
        aliases: (r.aliases ?? []).map(String), tags: (r.tags ?? []).map(String), type: lkType(r, d),
        icon: r.iconGlyph ? { glyph: String(r.iconGlyph), color: r.iconColor ? String(r.iconColor) : undefined } : null,
        properties: idn.first ? lkGroups(props) : [],
        blocks,
        position: positions.has(String(r.id)) ? positions.get(String(r.id))! + (idn.first ? 0 : 0.5) : null,
        url: lkUrl(cfg, String(r.id), String(d.id)),
        // Who may read it is only in the API: GM-only until the background reader has read it there.
        visibility: 'gm', restricted: true,
        updatedAt, sourceUpdatedAt: null, depth: 'summary',
      } as Entry;
    }
  }
}
