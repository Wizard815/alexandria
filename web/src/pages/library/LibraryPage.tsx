// The Library, for the GM and for players. A file browser for thousands of
// pages, a page view that keeps the layout of the app a page came from
// (LegendKeeper infoboxes, callouts, secrets, mentions), and offline copies.
// Players only ever receive the player copy from the server, so what they
// save offline is that copy too.
import '@fortawesome/fontawesome-free/css/all.min.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { zipSync, strToU8 } from 'fflate';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';
import SculptPicker from '../../features/sculpt/SculptPicker.tsx';
import { PageHead, ErrorBox, Empty, Loading, VisChip, Tabs, useToast, useAction } from '../../ui/index.tsx';
import * as off from '../../lib/offline.ts';
import { useNet } from '../../lib/net.ts';
import { Blocks, Facts, Icon, LIB_CSS, type RenderCtx } from './Blocks.tsx';
import { Tree, TREE_CSS, type PageRow } from './Tree.tsx';
import { mergeCopies } from './treeModel.ts';
import { safeImageUrl, sourceLink } from './links.ts';
import { Editor, SecretHint } from './Editor.tsx';
import { ClassifiedFrame, LEVELS, LEVEL_LABEL, LevelChip, levelOf } from './Levels.tsx';
import { AskModal } from './AskModal.tsx';
import { Connections } from '../../features/bible/Connections.tsx';
import { DepthBadge } from '../../features/connections/Tiers.tsx';
import { StatusBanner, WaitingForSite } from '../../features/connections/StatusBanner.tsx';
import { ShareButton } from '../../features/sourcekeys/ShareButton.tsx';
import { Slot } from '../../ui/Slot.tsx';
import { escapeHtml, safeMarks, snippetOf } from '../../features/search/marks.ts';
import '../../features/search/search.css';
import { FILES_CSS, FilesTab, PageFiles } from '../../features/libfiles/Files.tsx';
import { AudBadge, FromGM, SHARE_CSS, SharedPanel, ShareControl, ShareDialog, useSharing, type Overview, type Target } from '../../features/libshare/Share.tsx';
import type { Node } from './treeModel.ts';

type Side = 'pages' | 'files' | 'shared' | 'saved' | 'lint';
type Sort = 'tree' | 'recent' | 'title';

/** `embedded`: inside the gateway admin (own heading, read-only except for files). */
export default function LibraryPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { w, info, isGM, me, readOnly } = useWorld();
  const [params, setParams] = useSearchParams();
  const pages = useLoad<PageRow[]>(() => w.pages(), [w], ['page']);
  const lint = useLoad<any[]>(() => (isGM ? w.call('GET', '/library/lint') : Promise.resolve([])), [w, isGM], ['page']);
  const [saved, setSaved] = useState<off.SavedPage[]>([]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<any[] | null>(null);
  const [tag, setTag] = useState('');
  const [kind, setKind] = useState(() => params.get('kind') ?? '');
  const [every, setEvery] = useState(() => { try { return localStorage.getItem('alx.lib.every') === '1'; } catch { return false; } });
  const [vis, setVis] = useState<'all' | 'party' | 'broker' | 'gm' | 'classified'>('all');
  const [savedOnly, setSavedOnly] = useState(false);
  const [sharedOnly, setSharedOnly] = useState(false);
  const [sort, setSort] = useState<Sort>('tree');
  const [side, setSide] = useState<Side>('pages');
  const [busy, setBusy] = useState<string | null>(null);
  const { toast, toastNode } = useToast();
  const sharing = useSharing();
  const so = sharing.data;
  const [shareTarget, setShareTarget] = useState<Target | null>(null);
  const shareNode = useCallback((n: Node) => setShareTarget(n.page ? { kind: 'page', id: n.page.id, title: n.page.title } : { kind: 'folder', title: n.hint ? `${n.label} (${n.hint})` : n.label, sourceId: n.folder!.sourceId, path: n.folder!.path }), []);
  const badgeOf = useCallback((n: Node) => {
    if (n.page) return <AudBadge level={n.page.visibility} entry={so?.pages[n.page.id]} o={so} />;
    const r = n.folder && so?.folders.find((f) => f.sourceId === n.folder!.sourceId && f.path === n.folder!.path);
    return r ? <AudBadge level="party" entry={{ mode: r.mode, to: r.to, via: ['folder'] }} o={so} kind="folder" /> : null;
  }, [so]);
  const world = info.id;

  const refreshSaved = useCallback(() => off.listSaved(world, me).then(setSaved), [world, me]);
  useEffect(() => { void refreshSaved(); }, [refreshSaved]);
  const savedIds = useMemo(() => new Set(saved.map((s) => s.pageId)), [saved]);

  // With the server out of reach, browse what was saved.
  const offline = !!pages.error && !pages.data;
  // Text search runs on the server; offline, the box filters saved titles only.
  const netOnline = useNet().online;
  const rows: PageRow[] = useMemo(() => {
    if (pages.data) return pages.data;
    if (!offline) return [];
    return saved.map((s) => ({ id: s.pageId, path: s.page.path ?? s.title, title: s.title, kind: s.page.kind ?? 'page', tags: s.page.tags ?? [], folder: s.folder, icon: s.page.icon ?? null, parentId: null, position: s.page.position ?? null, source: s.source, updated_at: s.page.updated_at ?? s.savedAt, visibility: s.page.visibility }));
  }, [pages.data, offline, saved]);

  // ?title=Name (from a wiki link) opens that page, or offers to make it.
  const titleParam = params.get('title');
  useEffect(() => {
    if (!titleParam || !pages.data) return;
    const t = titleParam.toLowerCase();
    // Pages that share a name: the newest wins (the source is always the latest).
    const hit = pages.data.filter((p) => p.title.toLowerCase() === t).sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))[0];
    setParams(hit ? { page: hit.id } : isGM ? { new: titleParam } : {}, { replace: true });
  }, [titleParam, pages.data, setParams, isGM]);

  useEffect(() => {
    if (!q.trim() || offline || !netOnline) { setHits(null); return; }
    const t = setTimeout(() => { w.search(q).then(setHits).catch(() => setHits([])); }, 250);
    return () => clearTimeout(t);
  }, [q, w, offline, netOnline]);

  const tags = useMemo(() => [...new Set(rows.flatMap((r) => r.tags ?? []))].sort((a, b) => a.localeCompare(b)), [rows]);
  const kinds = useMemo(() => [...new Set(rows.map((r) => r.kind).filter(Boolean))].sort(), [rows]);
  const needle = q.trim().toLowerCase();
  const matching = useMemo(() => rows.filter((r) =>
    (!tag || r.tags?.includes(tag)) && (!kind || r.kind === kind) && (!savedOnly || savedIds.has(r.id)) && (!sharedOnly || r.sharedWithMe) &&
    (vis === 'all' || levelOf(r.visibility) === vis) &&
    (!needle || r.title.toLowerCase().includes(needle) || r.path.toLowerCase().includes(needle))), [rows, tag, kind, savedOnly, sharedOnly, savedIds, vis, needle]);
  const merged = useMemo(() => mergeCopies(matching), [matching]);
  const whole = useMemo(() => mergeCopies(rows), [rows]);
  const list = every ? matching : merged.rows;
  const extra = rows.length - whole.rows.length;
  const toggleEvery = (v: boolean) => { setEvery(v); try { localStorage.setItem('alx.lib.every', v ? '1' : '0'); } catch { /* this page only */ } };
  // Text matches: one row per page too (the first, best-ranked copy).
  const shownHits = useMemo(() => {
    if (!hits || every) return hits;
    const seen = new Set<string>();
    return hits.filter((h) => { const k = whole.repOf.get(h.id) ?? h.id; return !seen.has(k) && !!seen.add(k); });
  }, [hits, every, whole]);
  const flat = useMemo(() => (sort === 'tree' && !needle ? null : [...list].sort((a, b) => (sort === 'recent' ? b.updated_at.localeCompare(a.updated_at) : a.title.localeCompare(b.title, undefined, { numeric: true })))), [list, sort, needle]);

  const selected = params.get('page');
  const creating = isGM && !readOnly ? params.get('new') : null;
  const open = useCallback((id: string) => setParams({ page: id }), [setParams]);
  const shownAs = selected && !every ? merged.repOf.get(selected) ?? selected : selected;
  const filtered = !!(tag || kind || savedOnly || sharedOnly || vis !== 'all');

  /** Fetch pages by id (100 at a time) and save them for offline. */
  const saveMany = async (ids: string[], label: string) => {
    if (!ids.length) return;
    setBusy(`Saving ${label}…`);
    let n = 0;
    try {
      for (let i = 0; i < ids.length; i += 100) {
        const got = await w.call<any[]>('POST', '/library/pages/bulk', { ids: ids.slice(i, i + 100) });
        for (const p of got) if (await off.savePage(world, me, p)) n++;
        setBusy(`Saving ${label}… ${Math.min(i + 100, ids.length)} / ${ids.length}`);
      }
      toast(n ? `Saved ${n} page${n === 1 ? '' : 's'} for offline` : 'Offline storage is blocked in this browser');
    } catch (e: any) {
      toast(`Could not save: ${e.message}`);
    } finally {
      setBusy(null);
      void refreshSaved();
    }
  };

  const updateSaved = async () => {
    const ids = saved.map((s) => s.pageId);
    await saveMany(ids, 'saved pages');
    // Pages gone or no longer visible to you are removed from this device too.
    try {
      const now = new Set((await w.pages()).map((p: any) => p.id));
      for (const s of saved) if (!now.has(s.pageId)) await off.removeSaved(world, me, s.pageId);
    } catch { /* offline: keep them */ }
    void refreshSaved();
  };

  const zipSaved = () => {
    const files: Record<string, Uint8Array> = {};
    for (const s of saved) {
      let name = [...(s.source ? [s.source] : []), ...s.folder, off.fileName(s.title)].map((x) => x.replace(/[\\/:*?"<>|]+/g, ' ').trim() || '_').join('/');
      while (files[name]) name = name.replace(/\.md$/, ' (2).md');
      files[name] = strToU8(off.pageMarkdown(s.page, s.savedAt));
    }
    off.download(`${info.name} library.zip`, zipSync(files) as BlobPart, 'application/zip');
  };

  const sideItems: [Side, string][] = [['pages', `Pages (${every ? rows.length : whole.rows.length})`], ['files', 'Files'], ...(readOnly ? [] : [['saved', `Saved (${saved.length})`] as [Side, string]])];
  if (isGM && !readOnly) sideItems.splice(2, 0, ['shared', `Shared${so?.shared.length ? ` (${so.shared.length})` : ''}`]);
  if (isGM) sideItems.push(['lint', `Leak check${lint.data?.length ? ` (${lint.data.length})` : ''}`]);

  return (
    <div className={embedded ? "lib-embedded" : "page wide"}>
      <style>{LIB_CSS + TREE_CSS + SHELL_CSS + FILES_CSS + SHARE_CSS}</style>
      {!embedded && <PageHead title="Library" lead={isGM ? `Every page in ${info.name}; players get the player copy.` : `What your party knows about ${info.name}. Save pages to read them offline.`}>
        {!readOnly && <Link className="btn" to="../codex" relative="path"><i className="fa-solid fa-book-journal-whills" aria-hidden="true" /> Codex</Link>}
        {isGM && !readOnly && <button type="button" className="btn primary" disabled={!netOnline} title={netOnline ? undefined : 'Offline: this needs the server'} onClick={() => setParams({ new: '' })}><i className="fa-solid fa-plus" aria-hidden="true" /> New page</button>}
      </PageHead>}
      {offline && <div className="lib-offline" role="status"><i className="fa-solid fa-plug-circle-xmark" aria-hidden="true" /> The library can't be reached. Showing pages saved on this device.</div>}
      {!offline && <ErrorBox error={pages.error} />}
      {busy && <div className="note small" role="status">{busy}</div>}
      {isGM && !embedded && !readOnly && <StatusBanner />}
      <div className={`lib-shell${selected || creating !== null ? ' has-page' : ''}`}>
        <aside className="lib-side card">
          <Tabs label="Library side panel" value={side} onChange={setSide} items={sideItems} />
          {side === 'pages' && (
            <>
              <label className="field"><span className="sr-only">Search the library</span><input type="search" placeholder={offline || !netOnline ? 'Filter saved titles…' : 'Search titles and text…'} value={q} onChange={(e) => setQ(e.target.value)} /></label>
              <details className="lib-filter-box" open={filtered || undefined}>
              <summary>Filter &amp; sort{filtered ? ' (on)' : ''}</summary>
              <div className="lib-filters">
                <select aria-label="Tag" value={tag} onChange={(e) => setTag(e.target.value)}><option value="">All tags</option>{tags.map((t) => <option key={t} value={t}>{t}</option>)}</select>
                {kinds.length > 1 && <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All kinds</option>{kinds.map((k) => <option key={k} value={k}>{k}</option>)}</select>}
                {isGM && <select aria-label="Who can read" value={vis} onChange={(e) => setVis(e.target.value as any)}><option value="all">All levels</option><option value="party">Shared with the party</option><option value="broker">Broker</option><option value="gm">GM only</option><option value="classified">Classified</option></select>}
                <select aria-label="Order" value={sort} onChange={(e) => setSort(e.target.value as Sort)}><option value="tree">Source order</option><option value="recent">Recent</option><option value="title">A–Z</option></select>
                <label className="lib-check"><input type="checkbox" checked={savedOnly} onChange={(e) => setSavedOnly(e.target.checked)} /> Saved for offline</label>
                {rows.some((r) => r.sharedWithMe) && <label className="lib-check"><input type="checkbox" checked={sharedOnly} onChange={(e) => setSharedOnly(e.target.checked)} /> Shared with me</label>}
                {filtered && <button type="button" className="btn small" onClick={() => { setTag(''); setKind(''); setVis('all'); setSavedOnly(false); setSharedOnly(false); }}>Clear</button>}
                {extra > 0 && <label className="lib-check"><input type="checkbox" checked={every} onChange={(e) => toggleEvery(e.target.checked)} /> Show every copy ({extra} more)</label>}
              </div>
              </details>
              {pages.loading && !rows.length && <Loading what="pages" />}
              {shownHits && (
                <div className="lib-hits" aria-label="Text matches">
                  <div className="tiny faint">Text matches ({shownHits.length})</div>
                  {shownHits.length ? shownHits.slice(0, 50).map((h) => (
                    <button key={h.id} type="button" className={`list-item${selected === h.id ? ' active' : ''}`} aria-current={(selected === h.id) || undefined} onClick={() => open(h.id)}>
                      <span className="stack tight grow" style={{ minWidth: 0 }}><strong className="sx-snip" dangerouslySetInnerHTML={{ __html: h.titleHtml !== undefined ? safeMarks(h.titleHtml) : escapeHtml(h.title) }} /><span className="tiny muted sx-snip" dangerouslySetInnerHTML={{ __html: snippetOf(h) }} /></span>
                    </button>
                  )) : <span className="small muted">No text matches.</span>}
                  {list.length > 0 && <div className="tiny faint" style={{ marginTop: 6 }}>Titles</div>}
                </div>
              )}
              {!isGM && !offline && <FromGM onOpen={open} compact autoSeen />}
              {!isGM && !offline && <Slot name="librarySide" onOpen={open} />}
              {hits && !list.length ? null : flat ? <FlatList rows={flat} selected={shownAs} onOpen={open} saved={savedIds} so={isGM ? so : null} />
                : <Tree rows={list} selected={shownAs} onOpen={open} saved={savedIds} onSaveFolder={offline ? undefined : (ids, label) => void saveMany(ids, `“${label}”`)} badge={isGM && !readOnly ? badgeOf : undefined} onShare={isGM && !readOnly && netOnline ? shareNode : undefined} />}
            </>
          )}
          {side === 'files' && <FilesTab onOpen={open} />}
          {side === 'shared' && isGM && <SharedPanel onOpen={open} />}
          {side === 'saved' && <SavedPanel saved={saved} offline={offline} onOpen={open} onUpdate={() => void updateSaved()} onZip={zipSaved}
            onRemove={async (id) => { await off.removeSaved(world, me, id); void refreshSaved(); }} />}
          {side === 'lint' && isGM && <LintPanel rows={lint.data} error={lint.error} onOpen={open} />}
        </aside>
        <section className="lib-main">
          {(selected || creating !== null) && <button type="button" className="btn small lib-back" onClick={() => setParams({})}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> All pages</button>}
          {creating !== null ? (
            <Editor key={`new:${creating}`} initial={{ path: creating, title: creating, body: '', visibility: 'gm', frontmatter: {} }} isNew
              onSaved={(p) => { toast(`Saved ${p.title}`); setParams({ page: p.id }); }} onCancel={() => setParams({})} />
          ) : selected ? (
            <PageView key={selected} id={selected} rows={rows} copies={whole.rows.find((r) => r.id === whole.repOf.get(selected))?.copies ?? []} savedAt={saved.find((s) => s.pageId === selected)?.savedAt ?? null} onOpen={open}
              onSavedChange={refreshSaved} toast={toast} onDeleted={() => { toast('Page deleted'); setParams({}); }} />
          ) : (
            <div className="card"><Empty>{rows.length ? 'Pick a page on the left.' : offline ? 'Nothing is saved on this device yet.' : isGM ? 'No pages yet. Make one, or add a source in Library admin.' : 'Your GM hasn\'t shared any pages yet.'}</Empty>{isGM && <SecretHint />}</div>
          )}
        </section>
      </div>
      {shareTarget && <ShareDialog target={shareTarget} onClose={() => setShareTarget(null)} onDone={toast} />}
      {toastNode}
    </div>
  );
}

function FlatList({ rows, selected, onOpen, saved, so }: { rows: PageRow[]; selected: string | null; onOpen: (id: string) => void; saved: Set<string>; so?: Overview | null }) {
  const [n, setN] = useState(200);
  if (!rows.length) return <p className="muted small" style={{ padding: 12 }}>No pages match.</p>;
  return (
    <div className="lib-flat">
      {rows.slice(0, n).map((r) => (
        <button key={r.id} type="button" className={`list-item${selected === r.id ? ' active' : ''}`} aria-current={(selected === r.id) || undefined} onClick={() => onOpen(r.id)}>
          {r.icon?.glyph ? <Icon icon={r.icon} size={14} /> : <i className="fa-regular fa-file-lines lib-ico" aria-hidden="true" />}
          <span className="stack tight grow" style={{ minWidth: 0 }}><strong className="lib-ellipsis">{r.title}</strong><span className="tiny faint lib-ellipsis">{[r.source, ...(r.folder ?? [])].filter(Boolean).join(' / ') || r.path} · {when(r.updated_at)}</span></span>
          {so ? <AudBadge level={r.visibility} entry={so.pages[r.id]} o={so} /> : r.visibility && r.visibility !== 'party' && <LevelChip level={r.visibility} />}
          {saved.has(r.id) && <i className="fa-solid fa-download lib-saved-ico" title="Saved for offline" />}
        </button>
      ))}
      {rows.length > n && <button type="button" className="btn small" style={{ margin: 8 }} onClick={() => setN(n + 500)}>Show more ({rows.length - n} left)</button>}
    </div>
  );
}

function SavedPanel({ saved, offline, onOpen, onRemove, onUpdate, onZip }: { saved: off.SavedPage[]; offline: boolean; onOpen: (id: string) => void; onRemove: (id: string) => void; onUpdate: () => void; onZip: () => void }) {
  const total = saved.reduce((n, s) => n + s.size, 0);
  return (
    <div className="stack">
      <p className="small muted">Pages kept on this device, to read without a connection. Save one from its page, or a whole folder with <i className="fa-solid fa-download" aria-label="the download button" /> in the tree.</p>
      {saved.length > 0 && (
        <div className="row wrap">
          <span className="small faint">{saved.length} page{saved.length === 1 ? '' : 's'} · {off.formatSize(total)}</span>
          <span className="grow" />
          {!offline && <button type="button" className="btn small" onClick={onUpdate}><i className="fa-solid fa-rotate" aria-hidden="true" /> Update saved pages</button>}
          <button type="button" className="btn small" onClick={onZip}><i className="fa-solid fa-file-zipper" aria-hidden="true" /> Download saved pages</button>
        </div>
      )}
      {saved.length ? (
        <div className="lib-flat">
          {saved.map((s) => (
            <div key={s.key} className="list-item">
              <button type="button" className="lib-link-btn grow" onClick={() => onOpen(s.pageId)}>
                <strong className="lib-ellipsis">{s.title}</strong>
                <span className="tiny faint">{off.formatSize(s.size)} · saved {when(s.savedAt)}</span>
              </button>
              <button type="button" className="btn small" aria-label={`Remove ${s.title} from this device`} title="Remove from this device" onClick={() => onRemove(s.pageId)}><i className="fa-solid fa-trash" aria-hidden="true" /></button>
            </div>
          ))}
        </div>
      ) : <Empty>Nothing saved yet.</Empty>}
    </div>
  );
}

function LintPanel({ rows, error, onOpen }: { rows: any[] | null; error: string | null; onOpen: (id: string) => void }) {
  return (
    <div className="stack">
      <p className="small muted">Shared pages that still read like GM notes ("The secret:", "GM note:", "GM only"). The leak guard can't tell plain prose is secret: hide the page or move the text into a secret block.</p>
      <ErrorBox error={error} />
      {rows === null ? <Loading /> : rows.length ? (
        <div className="lib-flat">
          {rows.map((r) => (
            <button key={r.id} type="button" className="list-item" onClick={() => onOpen(r.id)}>
              <span className="stack tight grow"><strong>{r.title}</strong><span className="tiny muted">{r.hints.join(', ')}</span></span>
              <span className="chip red">Check</span>
            </button>
          ))}
        </div>
      ) : <div className="ok-box small">Nothing flagged. Shared pages don't read like GM notes.</div>}
      <SecretHint />
    </div>
  );
}

function PageView({ id, rows, copies, savedAt, onOpen, onSavedChange, toast, onDeleted }: {
  id: string; rows: PageRow[]; copies: NonNullable<PageRow['copies']>; savedAt: string | null; onOpen: (id: string) => void; onSavedChange: () => Promise<void> | void; toast: (m: string) => void; onDeleted: () => void;
}) {
  const { w, info, isGM, me, readOnly } = useWorld();
  const netOnline = useNet().online;
  const [pg, setPg] = useState<any>(null);
  const [offlineAt, setOfflineAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [ask, setAsk] = useState<'edit' | 'question' | null>(null);
  const act = useAction();
  const inSource = useLoad<{ editable: boolean; source: string | null }>(() => (isGM && !readOnly ? w.call('GET', `/worldlore/editable/${encodeURIComponent(id)}`).catch(() => ({ editable: false, source: null })) : Promise.resolve({ editable: false, source: null })), [w, id, isGM, readOnly]);

  const load = useCallback(async () => {
    try {
      const p = await w.page(id);
      setPg(p); setOfflineAt(null); setError(null);
    } catch (e: any) {
      const s = await off.getSaved(info.id, me, id);
      if (s) { setPg(s.page); setOfflineAt(s.savedAt); setError(null); }
      else setError(e.status === 404 ? 'This page is gone, or not shared with you.' : e.message);
    }
  }, [w, id, info.id, me]);
  useEffect(() => { void load(); }, [load]);
  const { on } = useWorld();
  useEffect(() => on(['page'], (e: any) => { if (!e.data?.id || e.data.id === id) void load(); }), [on, id, load]);

  // Keep a saved copy current when it is opened online.
  useEffect(() => {
    if (pg && !offlineAt && savedAt && pg.updated_at && pg.updated_at > savedAt) void off.savePage(info.id, me, pg).then(() => onSavedChange());
  }, [pg, offlineAt, savedAt, info.id, me, onSavedChange]);

  const ctx: RenderCtx = useMemo(() => ({ links: pg?.links ?? {}, titles: pg?.linkTitles ?? {}, open: onOpen, isGM, children: pg?.children ?? [] }), [pg, onOpen, isGM]);
  if (error) return <div className="card"><ErrorBox error={error} /></div>;
  if (!pg) return <div className="card"><Loading what="page" /><WaitingForSite /></div>;
  if (editing) return <Editor key={`edit:${pg.id}`} initial={pg} source={pg.source && inSource.data?.editable ? inSource.data.source ?? pg.source : undefined} onSaved={(p) => { setEditing(false); toast(`Saved ${p.title}`); if (p.id !== id) onOpen(p.id); else void load(); }} onCancel={() => setEditing(false)} />;

  const editable = isGM && !pg.source && !readOnly;
  // A page from a source, inside the WorldLore workspace: Edit saves to the source's API.
  const sourceEditable = isGM && !!pg.source && !readOnly && !!inSource.data?.editable;
  const toggleSave = async () => {
    if (savedAt) { await off.removeSaved(info.id, me, id); toast('Removed from this device'); }
    else toast((await off.savePage(info.id, me, pg)) ? 'Saved for offline' : 'Offline storage is blocked in this browser');
    await onSavedChange();
  };
  const del = () => act.run(async () => {
    if (!window.confirm(`Delete “${pg.title}”? This can't be undone.`)) return;
    await w.deletePage(id);
    onDeleted();
  });
  const setLevel = (level: string) => act.run(async () => {
    await w.call('PUT', `/library/pages/${encodeURIComponent(id)}/level`, { level });
    toast(`Level: ${LEVEL_LABEL[levelOf(level)]}`);
    await load();
  });
  // The librarian sends the link to a player only when the GM allowed it for this source.
  const src = sourceLink(pg);
  const crumbs = [pg.source, ...(pg.folder ?? [])].filter(Boolean);
  const parent = rows.find((r) => r.id === rows.find((x) => x.id === id)?.parentId);
  const facts: any[] = pg.properties ?? [];
  // A body that opens with the page title would show it twice.
  const first = pg.blocks?.[0];
  const blocks = first?.kind === 'heading' && (first.content ?? []).map((c: any) => c.text ?? '').join('').trim().toLowerCase() === String(pg.title).toLowerCase() ? pg.blocks.slice(1) : pg.blocks ?? [];

  // The page's other pictures (the first one is the banner): each a signed address for this viewer, shown as small links to the full picture.
  const gallery = (Array.isArray(pg.pictures) ? pg.pictures : [])
    .filter((p: any) => p && !p.primary && safeImageUrl(p.url))
    .map((p: any) => ({ id: String(p.id), url: safeImageUrl(p.url)!, name: String(p.name ?? '').slice(0, 120), map: p.map === true }))
    .slice(0, 24) as { id: string; url: string; name: string; map: boolean }[];

  return (
    <article className="card lib-view">
      {offlineAt && <div className="lib-offline small" role="status"><i className="fa-solid fa-cloud-arrow-down" aria-hidden="true" /> Offline copy from {when(offlineAt)}.</div>}
      {safeImageUrl(pg.banner) && <div className="lib-banner" style={{ backgroundImage: `url("${safeImageUrl(pg.banner)}")` }} role="img" aria-label="" />}
      {gallery.length > 0 && (
        <ul className="lib-gallery" aria-label="More pictures of this page">
          {gallery.map((p) => (
            <li key={p.id}>
              <a href={p.url} target="_blank" rel="noopener noreferrer" title={`${p.map ? 'Map: ' : ''}${p.name} (opens the picture)`}>
                <img src={p.url} alt={p.name ? `${p.map ? 'Map: ' : ''}${p.name}` : p.map ? 'Map' : 'Picture'} loading="lazy" />
              </a>
              {p.name && <span className="tiny muted">{p.map ? 'Map: ' : ''}{p.name}</span>}
            </li>
          ))}
        </ul>
      )}
      <header className="lib-head">
        {crumbs.length > 0 && <div className="tiny faint lib-crumbs">{crumbs.join(' / ')}{parent && <> / <button type="button" className="lib-link-btn inline" onClick={() => onOpen(parent.id)}>{parent.title}</button></>}</div>}
        <h1 className="lib-title">{pg.icon?.glyph && <Icon icon={pg.icon} size={26} />}<span>{pg.title}</span></h1>
        {pg.aliases?.length > 0 && <div className="small muted">Also called {pg.aliases.join(', ')}</div>}
        <div className="row wrap lib-meta">
          {isGM && pg.visibility && <PageAud id={pg.id} level={pg.visibility} />}
          {isGM && !readOnly && pg.source && <DepthBadge pageId={pg.id} />}
          {editable && !offlineAt && <select aria-label="Level" value={levelOf(pg.visibility)} onChange={(e) => void setLevel(e.target.value)} disabled={act.busy}>{LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}</select>}
          {pg.tags?.map((t: string) => <span key={t} className="chip"><i className="fa-solid fa-tag" aria-hidden="true" /> {t}</span>)}
          {pg.updated_at && <span className="tiny faint">Updated {when(pg.updated_at)}</span>}
        </div>
        <div className="row wrap lib-actions">
          {!offlineAt && !readOnly && (isGM ? <ShareControl target={{ kind: 'page', id: pg.id, title: pg.title }} onDone={toast} primary /> : <ShareButton pageId={pg.id} />)}
          {!offlineAt && !readOnly && <Slot name="pinButton" link={{ kind: 'page', id: pg.id }} title={pg.title} />}
          {!offlineAt && !readOnly && <Slot name="pageTools" page={pg} toast={toast} />}
          {!readOnly && <button type="button" className={`btn small${savedAt ? ' on' : ''}`} onClick={() => void toggleSave()} disabled={!!offlineAt} aria-pressed={!!savedAt}>
            <i className={`fa-solid ${savedAt ? 'fa-circle-check' : 'fa-download'}`} aria-hidden="true" /> {savedAt ? 'Saved for offline' : 'Save for offline'}
          </button>}
          <button type="button" className="btn small" onClick={() => off.download(off.fileName(pg.title), off.pageMarkdown(pg, offlineAt ?? undefined), 'text/markdown')}><i className="fa-solid fa-file-arrow-down" aria-hidden="true" /> Download .md</button>
          {src && <a className="btn small" href={src.href} {...(src.custom ? {} : { target: '_blank' })} rel="noopener noreferrer"><i className="fa-solid fa-arrow-up-right-from-square" aria-hidden="true" /> {src.label}</a>}
          {isGM && !offlineAt && !readOnly && <SculptPicker pageId={pg.id} />}
          {(editable || sourceEditable) && !offlineAt && <button type="button" className="btn small" disabled={!netOnline} title={netOnline ? undefined : 'Offline: this needs the server'} onClick={() => setEditing(true)}><i className="fa-solid fa-pen" aria-hidden="true" /> Edit</button>}
          {isGM && !offlineAt && !readOnly && <MoreMenu><button type="button" role="menuitem" className="lib-menu-danger" onClick={() => void del()} disabled={act.busy}><i className="fa-solid fa-trash" aria-hidden="true" /> Delete this page…</button></MoreMenu>}
          {!isGM && !offlineAt && !readOnly && <>
            <button type="button" className="btn small" disabled={!netOnline} title={netOnline ? undefined : 'Offline: this needs the server'} onClick={() => setAsk('edit')}><i className="fa-solid fa-pen-to-square" aria-hidden="true" /> Suggest an edit</button>
            <button type="button" className="btn small" disabled={!netOnline} title={netOnline ? undefined : 'Offline: this needs the server'} onClick={() => setAsk('question')}><i className="fa-solid fa-circle-question" aria-hidden="true" /> Ask about this page</button>
          </>}
        </div>
        {copies.length > 1 && <div className="row wrap lib-copies" role="group" aria-label="Copies of this page"><span className="tiny faint">Copies:</span>
          {copies.map((c) => <button key={c.id} type="button" className={`chip${c.id === id ? ' gold' : ''}`} aria-current={c.id === id || undefined} onClick={() => onOpen(c.id)}>{c.source ?? 'Imported'}{isGM && (c.visibility === 'party' ? ' · players see' : ' · GM')}</button>)}
        </div>}
        {pg.source && <p className="tiny faint lib-source" style={{ margin: '6px 0 0' }}>From {pg.source}{pg.synced_at ? <>, last synced {when(pg.synced_at)}</> : null}.{isGM && ' Edit it there. Delete removes it here until the next sync brings it back.'}</p>}
        <ErrorBox error={act.error} />
      </header>
      {isGM && levelOf(pg.visibility) === 'classified' && <ClassifiedFrame />}
      <div className={`lib-body${facts.length ? ' with-facts' : ''}`}>
        <div className="lib-page">
          {!offlineAt && !isGM && <Slot name="pageTop" pageId={pg.id} />}
          {blocks.length ? <Blocks blocks={blocks} ctx={ctx} /> : <p className="muted">This page is empty.</p>}
          {!offlineAt && !isGM && <Slot name="pageEnd" pageId={pg.id} />}
          {!offlineAt && <PageFiles pageId={pg.id} />}
          {!offlineAt && <Connections pageId={pg.id} onOpen={onOpen} />}
          {pg.children?.length > 0 && !hasCollection(pg.blocks) && (
            <section className="lib-collection" aria-label="Pages inside">
              <h3 className="lib-h lib-h3">Inside {pg.title}</h3>
              <ul>{pg.children.map((c: any) => <li key={c.id}><button type="button" className="lib-link-btn inline" onClick={() => onOpen(c.id)}>{c.icon?.glyph && <Icon icon={c.icon} size={13} />} {c.title}</button></li>)}</ul>
            </section>
          )}
        </div>
        {facts.length > 0 && <aside className="lib-side-facts" aria-label="Facts"><Facts groups={facts} ctx={ctx} /></aside>}
      </div>
      {ask && <AskModal kind={ask} page={{ id: pg.id, title: pg.title }} onClose={() => setAsk(null)} onSent={() => { setAsk(null); toast('Sent to your GM'); }} />}
    </article>
  );
}

function PageAud({ id, level }: { id: string; level: string }) {
  const so = useSharing().data;
  return <><LevelChip level={level} all />{so?.pages[id] && <AudBadge level={level} entry={so.pages[id]} o={so} />}</>;
}

/** A small menu for actions that should not sit beside the everyday ones. Closes when something in it is chosen or the page is clicked. */
function MoreMenu({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest('.lib-more')) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('click', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <span className="lib-more">
      <button type="button" className="btn small ghost" aria-haspopup="menu" aria-expanded={open} aria-label="More actions" onClick={() => setOpen((o) => !o)}><i className="fa-solid fa-ellipsis" aria-hidden="true" /> More</button>
      {open && <span className="lib-menu" role="menu" onClick={() => setOpen(false)}>{children}</span>}
    </span>
  );
}

const hasCollection = (bs: any[] = []): boolean => bs.some((b) => b.kind === 'collection' || hasCollection(b.children));

export const SHELL_CSS = `
.lib-shell { display: grid; grid-template-columns: minmax(260px, 340px) minmax(0, 1fr); gap: 16px; align-items: start; }
.lib-side { min-width: 0; position: sticky; top: 12px; display: flex; flex-direction: column; gap: 10px; }
.lib-main { min-width: 0; }
.lib-back { display: none; margin-bottom: 10px; }
.lib-filters { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.lib-filters select { width: auto; max-width: 100%; padding: 4px 8px; font-size: 13px; }
.lib-filter-box > summary { cursor: pointer; font-size: 13px; color: var(--muted); padding: 2px 0 6px; }
.lib-copies { gap: 6px; margin-top: 8px; } .lib-copies button.chip { background: none; cursor: pointer; font: inherit; font-size: 12px; }
.lib-check { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; color: var(--muted); }
.lib-hits { display: flex; flex-direction: column; max-height: 34vh; overflow-y: auto; border-bottom: 1px solid var(--line); padding-bottom: 6px; }
.lib-flat { display: flex; flex-direction: column; max-height: min(70vh, calc(100vh - 260px)); overflow-y: auto; margin: 0 -8px; }
.lib-flat .list-item { gap: 8px; }
.lib-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.lib-link-btn { border: 0; background: none; padding: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; display: flex; flex-direction: column; min-width: 0; }
.lib-link-btn.inline { display: inline; color: var(--accent-strong); text-decoration: underline dotted; text-underline-offset: 3px; }
.lib-offline { padding: 8px 12px; border-radius: 8px; background: var(--panel-2); border: 1px solid var(--teal); color: var(--teal); margin-bottom: 12px; }
.lib-view { padding: 0; overflow: hidden; }
.lib-view > .lib-offline { margin: 12px 18px 0; }
.lib-banner { height: 180px; background-size: cover; background-position: center; border-bottom: 1px solid var(--line); }
.lib-gallery { display: flex; flex-wrap: wrap; gap: 10px; margin: 0; padding: 10px 22px 0; list-style: none; }
.lib-gallery li { display: flex; flex-direction: column; gap: 2px; max-width: 120px; }
.lib-gallery img { display: block; width: 120px; height: 80px; object-fit: cover; border-radius: 6px; border: 1px solid var(--line); background: var(--panel-2); }
.lib-gallery a:focus-visible img, .lib-gallery a:hover img { border-color: var(--accent); }
.lib-gallery span { overflow-wrap: anywhere; }
.lib-head { padding: 16px 22px 8px; }
.lib-title { display: flex; align-items: center; gap: 12px; margin: 4px 0; font-family: var(--font-head); font-size: 30px; line-height: 1.15; overflow-wrap: anywhere; }
.lib-meta, .lib-actions { gap: 6px; margin-top: 8px; }
.lib-body { padding: 8px 22px 22px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 22px; }
.lib-body.with-facts { grid-template-columns: minmax(0, 1fr) minmax(200px, 280px); }
.lib-side-facts { display: flex; flex-direction: column; gap: 12px; }
@media (max-width: 1100px) { .lib-body.with-facts { grid-template-columns: minmax(0, 1fr); } .lib-side-facts { order: -1; } }
.lib-more { position: relative; display: inline-flex; }
.lib-menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 40; min-width: 190px; display: flex; flex-direction: column; padding: 4px; border-radius: 8px; border: 1px solid var(--line-strong); background: var(--panel); box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45); }
.lib-menu button { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 12px; border: 0; border-radius: 6px; background: none; color: var(--text); font: inherit; font-size: 14px; text-align: left; cursor: pointer; }
.lib-menu button:hover:not(:disabled) { background: var(--panel-2); }
.lib-menu .lib-menu-danger { color: var(--danger-text); }
.lib-flat { padding-bottom: var(--dock-reserve, 0px); }
@media (max-width: 760px) {
  .lib-shell { grid-template-columns: minmax(0, 1fr); }
  /* Touch targets: rows, tabs and filters are at least 40 to 44 px tall. */
  .lib-flat .list-item, .lib-hits .list-item { min-height: 44px; }
  .lib-filters select, .lib-filters .btn, .lib-check { min-height: 40px; }
  .lib-check input { width: 20px; height: 20px; }
  .lib-side .tabs .btn { min-height: 40px; }
  .lib-actions .btn { min-height: 40px; }
  .lib-back { min-height: 40px; }
  .lib-side { position: static; }
  .lib-shell.has-page .lib-side { display: none; }
  .lib-shell:not(.has-page) .lib-main { display: none; }
  .lib-back { display: inline-flex; }
  .lib-head { padding: 12px 14px 6px; }
  .lib-body { padding: 6px 14px 16px; }
  .lib-title { font-size: 24px; }
  .lib-banner { height: 120px; }
}
`;
