// Handwriting intake screens, for the Game Master and for players: the queue with its notices and the upload, one
// document's review (each page's picture next to its text, [?] words marked, re-read, versions, who sees it), the
// GM's folders and the activity log, and a block for the GM's Table.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Switch, Tabs, useAction, useToast } from '../../ui/index.tsx';
import { TableCard } from '../../ui/TableCard.tsx';
import { askAssistant } from '../agent/prefill.ts';
import { CSS, LEVEL_LABEL, SHARE_LABEL, STATUS, StatusChip, day, sendFile, when, type DocSummary, type DocView, type Overview, type PageView, type Status } from './shared.tsx';

const EVENTS = ['handwriting'];
const on = (s: any) => s?.handwritingOn === true;

function Off({ gm }: { gm: boolean }) {
  const { info } = useWorld();
  return <Empty>Handwriting intake is off in this world.{gm ? <> Turn it on under <Link to={`/w/${info.slug}/gm/house-rules`}>Mods &amp; rules</Link>.</> : ' The Game Master can turn it on.'}</Empty>;
}

const base = (gm: boolean, slug: string) => (gm ? `/w/${slug}/gm/handwriting` : `/w/${slug}/handwriting`);

// ---- the queue ------------------------------------------------------------------------------------

export function HandwritingPage() {
  const { info, isGM } = useWorld();
  const [tab, setTab] = useState<'notes' | 'players' | 'folders' | 'log'>('notes');
  return (
    <div className="page stack" data-testid="hw-page">
      <style>{CSS}</style>
      <PageHead title="Handwriting" lead={isGM
        ? 'Your handwritten notes, read by Oracle into searchable pages. They stay Game Master only until you show them to players, whole or line by line.'
        : 'Your handwritten notes, read by Oracle into notes only you can see, the Game Master included, until you share them.'} />
      {!on(info.settings) ? <Off gm={isGM} /> : <>
        {isGM && <Tabs label="Handwriting" value={tab} onChange={setTab} items={[['notes', 'My notes'], ['players', 'From players'], ['folders', 'Folders'], ['log', 'Activity']]} />}
        {tab === 'notes' && <Queue mine />}
        {tab === 'players' && <Queue mine={false} />}
        {tab === 'folders' && isGM && <Folders />}
        {tab === 'log' && <ActivityLog />}
        {!isGM && <details className="card"><summary className="small">Activity</summary><ActivityLog /></details>}
      </>}
    </div>
  );
}

function Notices({ o }: { o: Overview }) {
  return <>
    {!o.vision.ready && <p className="hw-notice small" role="status" data-testid="hw-no-vision"><i className="fa-solid fa-eye-slash" aria-hidden="true" /> {o.vision.why} Uploads are kept and wait; you can also type a page in yourself.</p>}
    {o.vision.ready && o.tools.pdf !== 'pdftoppm' && <p className="hw-notice small" role="status">This server cannot draw PDF pages (install poppler-utils for pdftoppm; the Docker image has it). Scanned PDFs and photos still work; other PDF pages wait.</p>}
  </>;
}

function Queue({ mine }: { mine: boolean }) {
  const { w, info, isGM, nameOf } = useWorld();
  const o = useLoad<Overview>(() => w.call('GET', '/handwriting'), [w], EVENTS);
  const [filter, setFilter] = useState<Status | 'all'>('all');
  const [q, setQ] = useState('');
  const hits = useLoad<any[]>(() => (q.trim().length >= 2 ? w.call('GET', '/handwriting/search', undefined, { q: q.trim() }) : Promise.resolve([])), [w, q], EVENTS);
  if (o.error) return <ErrorBox error={o.error} />;
  if (!o.data) return <Loading />;
  const docs = o.data.docs.filter((x) => (isGM ? (mine ? x.gm : !x.gm) : true));
  const counts = docs.reduce<Record<string, number>>((m, x) => { m[x.status] = (m[x.status] ?? 0) + 1; return m; }, {});
  const shown = docs.filter((x) => filter === 'all' || x.status === filter);
  const to = base(isGM, info.slug);
  return (
    <div className="stack">
      <Notices o={o.data} />
      {(mine || !isGM) && o.data.canUpload && <Upload o={o.data} onDone={() => void o.reload()} />}
      <section className="card stack">
        <div className="card-head">
          <h2>{isGM && !mine ? 'Notes players sent you' : 'Queue'}</h2>
          <input className="input" type="search" placeholder="Search the text" aria-label="Search handwriting" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 240 }} />
        </div>
        {q.trim().length >= 2 && (
          <div className="stack tight" data-testid="hw-search">
            {(hits.data ?? []).filter((h) => docs.some((x) => x.id === h.docId)).map((h, i) => (
              <Link key={i} to={`${to}/${h.docId}#page-${h.page}`} className="small">{h.title}, page {h.page}: <span className="muted">…{h.snippet}…</span></Link>
            ))}
            {hits.data && !hits.data.length && <span className="small muted">Nothing found.</span>}
          </div>
        )}
        <div className="hw-filters" role="group" aria-label="Show">
          <button type="button" className="btn small" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All {docs.length}</button>
          {(Object.keys(STATUS) as Status[]).filter((s) => counts[s]).map((s) => (
            <button key={s} type="button" className="btn small" aria-pressed={filter === s} onClick={() => setFilter(s)}>{STATUS[s].label} {counts[s]}</button>
          ))}
        </div>
        {!shown.length ? <Empty>{isGM && !mine ? 'No player has sent you notes yet.' : 'Nothing here yet. Upload a PDF or a photo of a page.'}</Empty> : (
          <div className="hw-list">
            {shown.map((x) => <Row key={x.id} x={x} to={`${to}/${x.id}`} who={!x.gm && isGM ? nameOf(x.owner) : null} />)}
          </div>
        )}
      </section>
    </div>
  );
}

function Row({ x, to, who }: { x: DocSummary; to: string; who: string | null }) {
  return (
    <Link to={to} className={`hw-row${x.enabled ? '' : ' off'}`} data-testid="hw-row">
      <span className="hw-thumb">{x.cover ? <img src={x.cover} alt="" loading="lazy" /> : <i className={`fa-solid ${x.kind === 'pdf' ? 'fa-file-pdf' : 'fa-image'}`} aria-hidden="true" />}</span>
      <span className="stack tight" style={{ minWidth: 0 }}>
        <strong>{x.title}</strong>
        <span className="hw-meta small muted">
          <span>{x.pages} {x.pages === 1 ? 'page' : 'pages'}</span>
          {x.version > 1 && <span>version {x.version}</span>}
          {x.session && <span><i className="fa-solid fa-calendar-day" aria-hidden="true" /> {x.session.title}{x.sessionHow === 'guessed' ? ' (guessed)' : ''}</span>}
          {who && <span><i className="fa-solid fa-user" aria-hidden="true" /> {who}</span>}
          {x.origin !== 'upload' && <span><i className="fa-solid fa-folder" aria-hidden="true" /> {x.sourcePath ?? x.fileName}</span>}
          {x.gm && x.level && x.level !== 'gm' && <span className="chip teal">{x.level === 'party' ? 'Players see it' : 'Classified'}</span>}
          {!x.gm && x.share && x.share !== 'me' && <span className="chip teal">{SHARE_LABEL[x.share]}</span>}
          {!x.enabled && <span className="chip">Off</span>}
        </span>
        {x.error && (x.status === 'failed' || x.status === 'waiting') && <span className="small muted">{x.error}</span>}
      </span>
      <span className="hw-meta" style={{ justifyContent: 'flex-end' }}>
        {x.unsure > 0 && <span className="chip red" title="Words Oracle could not read">{x.unsure} [?]</span>}
        <StatusChip s={x.status} />
      </span>
    </Link>
  );
}

function Upload({ o, onDone }: { o: Overview; onDone: () => void }) {
  const { w, info, isGM } = useWorld();
  const nav = useNavigate();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [title, setTitle] = useState('');
  const [session, setSession] = useState('');
  const [over, setOver] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const send = (list: File[]) => act.run(async () => {
    if (!list.length) return;
    const pdfs = list.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    const photos = list.filter((f) => !pdfs.includes(f));
    const big = list.find((f) => f.size > o.max);
    if (big) throw new Error(`${big.name} is over ${Math.round(o.max / 1048576)} MB`);
    const q = { ...(title.trim() ? { title: title.trim() } : {}), ...(session ? { session } : {}) };
    let last: DocSummary | null = null;
    for (const f of pdfs) last = await sendFile<DocSummary>(w, '/handwriting/docs', f, q);
    // Several photos are one document, a page each, in the order picked.
    if (photos.length) {
      last = await sendFile<DocSummary>(w, '/handwriting/docs', photos[0], q);
      for (const f of photos.slice(1)) await sendFile(w, `/handwriting/docs/${last!.id}/file`, f);
    }
    setTitle('');
    if (files.current) files.current.value = '';
    if (camera.current) camera.current.value = '';
    onDone();
    toast(o.vision.ready ? 'Uploaded. Oracle is reading it.' : 'Uploaded. It waits for a vision model.');
    if (last && list.length === 1 + Math.max(0, photos.length - 1) && pdfs.length + (photos.length ? 1 : 0) === 1) nav(`${base(isGM, info.slug)}/${last.id}`);
  });
  return (
    <section className={`card stack hw-drop${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); void send([...e.dataTransfer.files]); }} data-testid="hw-upload">
      <strong><i className="fa-solid fa-file-arrow-up" aria-hidden="true" /> Read in handwriting</strong>
      <span className="small muted">A PDF (a reMarkable export or a scan) or photos of the pages. Several photos at once become one document, a page each.</span>
      <div className="row wrap" style={{ gap: 8, justifyContent: 'center' }}>
        <input className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" aria-label="Title" style={{ maxWidth: 220 }} />
        {o.sessions.length > 0 && (
          <select className="input" value={session} onChange={(e) => setSession(e.target.value)} aria-label="Session" style={{ maxWidth: 220 }}>
            <option value="">Session: guess from the date</option>
            {o.sessions.map((s) => <option key={s.id} value={s.id}>{s.title} ({day(s.startsAt)})</option>)}
          </select>
        )}
      </div>
      <div className="row wrap" style={{ gap: 8, justifyContent: 'center' }}>
        <input ref={files} type="file" hidden multiple accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,image/gif" onChange={(e) => void send([...(e.target.files ?? [])])} data-testid="hw-file" />
        <input ref={camera} type="file" hidden accept="image/*" capture="environment" onChange={(e) => void send([...(e.target.files ?? [])])} />
        <button type="button" className="btn primary" disabled={act.busy} onClick={() => files.current?.click()}><i className="fa-solid fa-upload" aria-hidden="true" /> {act.busy ? 'Uploading…' : 'Pick files'}</button>
        <button type="button" className="btn" disabled={act.busy} onClick={() => camera.current?.click()}><i className="fa-solid fa-camera" aria-hidden="true" /> Take a photo</button>
      </div>
      <span className="tiny muted">Or drop files here. Up to {Math.round(o.max / 1048576)} MB each.</span>
      <ErrorBox error={act.error} />
      {toastNode}
    </section>
  );
}

// ---- one document ---------------------------------------------------------------------------------

export function HandwritingDoc() {
  const { id = '' } = useParams();
  const { w, info, isGM } = useWorld();
  const nav = useNavigate();
  const [version, setVersion] = useState<number | null>(null);
  const d = useLoad<DocView>(() => w.call('GET', `/handwriting/docs/${encodeURIComponent(id)}`, undefined, version ? { version: String(version) } : undefined), [w, id, version], EVENTS);
  const sessions = useLoad<Overview>(() => w.call('GET', '/handwriting'), [w]);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const newVersion = useRef<HTMLInputElement>(null);
  if (!on(info.settings)) return <div className="page"><Off gm={isGM} /></div>;
  if (d.error) return <div className="page stack"><style>{CSS}</style><Link to={base(isGM, info.slug)}>← Handwriting</Link><ErrorBox error={d.error} /></div>;
  if (!d.data) return <div className="page"><Loading /></div>;
  const x = d.data;
  const edit = x.canEdit;
  const patch = (b: Record<string, unknown>, msg?: string) => act.run(async () => { await w.call('PATCH', `/handwriting/docs/${x.id}`, b); await d.reload(); if (msg) toast(msg); });
  const save = () => act.run(async () => { const r = await w.call<any>('POST', `/handwriting/docs/${x.id}/save`, {}); await d.reload(); toast(r.path ? `Saved as ${r.path}` : 'Saved to your notes'); });
  const retry = () => act.run(async () => { await w.call('POST', `/handwriting/docs/${x.id}/retry`, {}); await d.reload(); toast('Sent to be read again'); });
  const share = (to: string) => act.run(async () => { await w.call('POST', `/handwriting/docs/${x.id}/share`, { to }); await d.reload(); toast(SHARE_LABEL[to]); });
  const remove = () => act.run(async () => {
    if (!confirm(x.gm ? 'Delete these notes? A library page made from them stays in the library.' : 'Delete these notes? A page you shared with the party goes too.')) return;
    await w.call('DELETE', `/handwriting/docs/${x.id}`);
    nav(base(isGM, info.slug));
  });
  const upload = (f: File | undefined, page?: number) => act.run(async () => {
    if (!f) return;
    const r = await sendFile<any>(w, `/handwriting/docs/${x.id}/file`, f, page ? { page: String(page) } : {});
    if (newVersion.current) newVersion.current.value = '';
    setVersion(null);
    await d.reload();
    toast(r.changed?.length ? `Version ${r.version}: page${r.changed.length > 1 ? 's' : ''} ${r.changed.join(', ')} to read` : 'Nothing changed');
  });
  const ask = (what: string) => askAssistant(`Read my handwritten notes "${x.title}" (handwriting_read with id ${x.id}) and turn them into ${what}. Write it with save_page so I can check it first.`);
  const waitingOrFailed = x.counts.failed + x.counts.waiting > 0;
  return (
    <div className="page stack" data-testid="hw-doc">
      <style>{CSS}</style>
      <Link to={base(isGM, info.slug)} className="small">← Handwriting</Link>
      <PageHead title={x.title} lead={<>{x.fileName}{x.date ? ` · written ${day(x.date)}` : ''}{x.ownerName ? ` · from ${x.ownerName}` : ''}</>} />
      <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <StatusChip s={x.status} />
        {x.unsure > 0 && <span className="chip red">{x.unsure} {x.unsure === 1 ? 'word' : 'words'} to check</span>}
        {x.savedAt && <span className="small muted">Saved {when(x.savedAt)}{x.savedVersion !== x.version ? ` (version ${x.savedVersion})` : ''}</span>}
        {x.pageId && <Link className="small" to={`/w/${info.slug}${isGM ? '/gm' : ''}/library?page=${encodeURIComponent(x.pageId)}`}>Open the library page</Link>}
        <span className="grow" />
        {x.versions.length > 1 && (
          <select className="input" value={x.viewing} onChange={(e) => setVersion(Number(e.target.value) === x.version ? null : Number(e.target.value))} aria-label="Version" style={{ maxWidth: 200 }}>
            {x.versions.map((v) => <option key={v.n} value={v.n}>Version {v.n}{v.n === x.version ? ' (current)' : ''} · {day(v.at)}</option>)}
          </select>
        )}
      </div>
      {x.viewing !== x.version && <p className="hw-notice small">You are looking at version {x.viewing}, read only. <button type="button" className="btn small ghost" onClick={() => setVersion(null)}>Back to the current one</button></p>}
      {edit && (
        <section className="card stack">
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn primary" disabled={act.busy} onClick={() => void save()} data-testid="hw-save"><i className="fa-solid fa-floppy-disk" aria-hidden="true" /> {x.savedAt ? 'Save again' : 'Save'}</button>
            {waitingOrFailed && <button type="button" className="btn" disabled={act.busy} onClick={() => void retry()}><i className="fa-solid fa-rotate" aria-hidden="true" /> Retry {x.counts.failed + x.counts.waiting}</button>}
            <input ref={newVersion} type="file" hidden accept={x.kind === 'pdf' ? 'application/pdf,.pdf' : 'image/*'} onChange={(e) => void upload(e.target.files?.[0])} />
            <button type="button" className="btn" disabled={act.busy} onClick={() => newVersion.current?.click()}><i className="fa-solid fa-file-circle-plus" aria-hidden="true" /> {x.kind === 'pdf' ? 'New version' : 'Add a page'}</button>
            {x.gm && <>
              <button type="button" className="btn ghost" onClick={() => ask('an NPC page')}><i className="fa-solid fa-user-plus" aria-hidden="true" /> Make an NPC page</button>
              <button type="button" className="btn ghost" onClick={() => ask('a quest page')}><i className="fa-solid fa-scroll" aria-hidden="true" /> Make a quest</button>
            </>}
            <span className="grow" />
            <button type="button" className="btn ghost danger" disabled={act.busy} onClick={() => void remove()}><i className="fa-solid fa-trash" aria-hidden="true" /> Delete</button>
          </div>
          <div className="row wrap" style={{ gap: 12, alignItems: 'end' }}>
            <Field label="Title"><input className="input" defaultValue={x.title} maxLength={200} onBlur={(e) => e.target.value.trim() && e.target.value !== x.title && void patch({ title: e.target.value.trim() })} /></Field>
            <Field label="Session" help={x.sessionHow === 'guessed' ? 'Guessed from the date it was written' : undefined}>
              <select className="input" value={x.session?.id ?? ''} onChange={(e) => void patch({ sessionId: e.target.value || null })}>
                <option value="">No session</option>
                {(sessions.data?.sessions ?? []).map((s) => <option key={s.id} value={s.id}>{s.title} ({day(s.startsAt)})</option>)}
              </select>
            </Field>
            {x.gm ? (
              <Field label="Who sees it" help={x.level === 'gm' ? 'Or tick single lines below: players then see the title and those lines.' : undefined}>
                <select className="input" value={x.level} onChange={(e) => void patch({ level: e.target.value }, LEVEL_LABEL[e.target.value])} data-testid="hw-level">
                  {Object.entries(LEVEL_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
            ) : (
              <Field label="Who sees it" help="Only you, the Game Master included, until you share.">
                <select className="input" value={x.share} onChange={(e) => void share(e.target.value)} data-testid="hw-share">
                  {Object.entries(SHARE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
            )}
            <label className="row small" style={{ gap: 6 }}><Switch checked={x.enabled} onChange={(v) => void patch({ enabled: v }, v ? 'On' : 'Off: it is not read until switched on')} label="Read this document" /> Read it</label>
            {(x.gm || x.share === 'party') && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={x.feedsLog} onChange={(e) => void patch({ feedsLog: e.target.checked })} /> Use in the session recap (players' part only)</label>}
          </div>
          <Field label="Note for Oracle" help="Read with every page: what it is, names it may meet. Never put secrets here.">
            <input className="input" defaultValue={x.note ?? ''} maxLength={500} placeholder="e.g. Session 12 notes, the party is in Gullhaven" onBlur={(e) => e.target.value !== (x.note ?? '') && void patch({ note: e.target.value })} />
          </Field>
          <ErrorBox error={act.error} />
        </section>
      )}
      {x.pages.map((p) => <PageCard key={`${x.viewing}-${p.n}`} doc={x} p={p} edit={edit} onChanged={() => void d.reload()} onReplace={x.kind === 'photos' && edit ? (f) => void upload(f, p.n) : undefined} />)}
      <details className="card">
        <summary className="small">Versions and activity</summary>
        <div className="stack tight small">
          {x.versions.map((v) => <span key={v.n}>Version {v.n}, {when(v.at)}: {v.note}{v.changed.length ? ` (read: ${v.changed.join(', ')})` : ''}</span>)}
          {x.log.map((l, i) => <span key={i} className={l.level === 'error' ? 'danger-text' : 'muted'}>{when(l.at)} · {l.message}</span>)}
        </div>
      </details>
      {toastNode}
    </div>
  );
}

/** The text with [?] words and [drawings] marked. */
function Marked({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /(\S*\[\?\])|(\[[^\]\n]{2,}\])/g;
  let at = 0, m: RegExpExecArray | null, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push(m[1] ? <mark key={k++} className="hw-unsure" title="Oracle could not read this word">{m[1]}</mark> : <span key={k++} className="hw-draw">{m[2]}</span>);
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

function PageCard({ doc, p, edit, onChanged, onReplace }: { doc: DocView; p: PageView; edit: boolean; onChanged: () => void; onReplace?: (f: File) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [mode, setMode] = useState<'lines' | 'edit'>('lines');
  const [text, setText] = useState(p.text);
  const [zoom, setZoom] = useState(false);
  const replace = useRef<HTMLInputElement>(null);
  const lines = useMemo(() => p.text.split('\n'), [p.text]);
  const shown = new Set(p.visible);
  const gmLines = doc.gm && doc.level === 'gm' && edit;
  const put = (b: Record<string, unknown>) => act.run(async () => { await w.call('PUT', `/handwriting/docs/${doc.id}/pages/${p.n}`, b); onChanged(); });
  const reread = (turn = 0) => act.run(async () => { await w.call('POST', `/handwriting/docs/${doc.id}/pages/${p.n}/reread`, { turn }); onChanged(); });
  const toggle = (i: number) => put({ visible: shown.has(i) ? [...shown].filter((x) => x !== i) : [...shown, i] });
  const dirty = text !== p.text;
  return (
    <section className="card stack" id={`page-${p.n}`} data-testid="hw-page-card">
      <div className="card-head">
        <h2>Page {p.n}</h2>
        <span className="row wrap" style={{ gap: 6 }}>
          {p.unsure > 0 && <span className="chip red">{p.unsure} [?]</span>}
          {p.edited && <span className="chip">Fixed by hand</span>}
          <StatusChip s={p.status} />
        </span>
      </div>
      {p.error && <p className={`hw-notice small${p.status === 'failed' ? ' red' : ''}`}>{p.error}</p>}
      <div className="hw-page">
        <div className="hw-pic">
          {p.url ? <img src={p.url} alt={`Page ${p.n} as written`} loading="lazy" onClick={() => setZoom(true)} /> : <div className="none small">The picture of this page is made when it is read.</div>}
          {edit && (
            <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
              <button type="button" className="btn small" disabled={act.busy || doc.level === 'classified'} onClick={() => void reread()} title="Send this page to Oracle again (your fixes are replaced)"><i className="fa-solid fa-rotate" aria-hidden="true" /> Re-read</button>
              <button type="button" className="btn small" disabled={act.busy || doc.level === 'classified'} onClick={() => void reread(90)} title="Turn the page a quarter clockwise and read it again"><i className="fa-solid fa-rotate-right" aria-hidden="true" /> Turn and re-read</button>
              {onReplace && <>
                <input ref={replace} type="file" hidden accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) onReplace(f); }} />
                <button type="button" className="btn small" disabled={act.busy} onClick={() => replace.current?.click()}><i className="fa-solid fa-camera" aria-hidden="true" /> Take again</button>
              </>}
            </div>
          )}
        </div>
        <div className="stack tight">
          {edit && <Tabs label={`Page ${p.n}`} value={mode} onChange={(m) => { setText(p.text); setMode(m); }} items={[['lines', gmLines ? 'Lines and who sees them' : 'Read'], ['edit', 'Fix the text']]} />}
          {mode === 'lines' || !edit ? (
            !p.text.trim() ? <span className="small muted">{p.status === 'pending' || p.status === 'reading' ? 'Being read…' : 'Nothing read yet. Fix the text to type it in.'}</span> : (
              <div className="hw-lines" data-testid="hw-lines">
                {gmLines && <span className="tiny muted">Tick a line to let players read it. Unticked lines stay Game Master only.</span>}
                {lines.map((l, i) => (
                  <div key={i} className={`hw-line${shown.has(i) ? ' shown' : ''}`}>
                    {gmLines ? <input type="checkbox" checked={shown.has(i)} disabled={act.busy} onChange={() => void toggle(i)} aria-label={`Players see line ${i + 1}`} /> : <span />}
                    <span className="t"><Marked text={l} /></span>
                  </div>
                ))}
                {gmLines && lines.length > 1 && (
                  <span className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void put({ visible: 'all' })}>Players see the whole page</button>
                    <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void put({ visible: 'none' })}>None</button>
                  </span>
                )}
              </div>
            )
          ) : (
            <>
              <textarea className="input hw-text" value={text} onChange={(e) => setText(e.target.value)} aria-label={`Text of page ${p.n}`} data-testid="hw-text" />
              <span className="row" style={{ gap: 6 }}>
                <button type="button" className="btn small primary" disabled={act.busy || !dirty} onClick={() => void put({ text }).then(() => setMode('lines'))}>Keep this text</button>
                <button type="button" className="btn small ghost" disabled={!dirty} onClick={() => setText(p.text)}>Undo</button>
                {p.read && p.edited && <button type="button" className="btn small ghost" onClick={() => setText(p.read ?? '')}>Oracle's reading</button>}
              </span>
            </>
          )}
          {p.model && <span className="tiny muted">Read by {p.model}{p.readAt ? `, ${when(p.readAt)}` : ''}</span>}
          <ErrorBox error={act.error} />
        </div>
      </div>
      {zoom && p.url && <Modal title={`Page ${p.n}`} onClose={() => setZoom(false)}><div className="hw-zoom"><img src={p.url} alt={`Page ${p.n} as written`} /></div></Modal>}
    </section>
  );
}

// ---- folders (GM) ---------------------------------------------------------------------------------

function Folders() {
  const { w } = useWorld();
  const s = useLoad<any>(() => w.call('GET', '/handwriting/sources'), [w], EVENTS);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [lib, setLib] = useState('');
  const [sub, setSub] = useState('');
  if (s.error) return <ErrorBox error={s.error} />;
  if (!s.data) return <Loading />;
  const add = (b: Record<string, unknown>) => act.run(async () => { await w.call('POST', '/handwriting/sources', b); setSub(''); await s.reload(); toast('Folder added'); });
  const scan = (id: string) => act.run(async () => { const r = await w.call<any>('POST', `/handwriting/sources/${id}/scan`, {}); await s.reload(); toast(r.error ? r.error : `${r.found} files: ${r.added} new, ${r.updated} changed`); });
  return (
    <section className="card stack" data-testid="hw-folders">
      <h2>Folders</h2>
      <p className="small muted">New files in these folders are read in by themselves (every 5 minutes), and a file that changes is a new version: only its changed pages are read again. Each folder, and each document, has its own switch.</p>
      {!s.data.sources.length && <Empty>No folders yet.</Empty>}
      {s.data.sources.map((x: any) => (
        <div key={x.id} className="row wrap between" style={{ gap: 8, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
          <span className="stack tight">
            <strong><i className={`fa-solid ${x.kind === 'watch' ? 'fa-inbox' : 'fa-folder-tree'}`} aria-hidden="true" /> {x.name}{x.folder ? ` / ${x.folder}` : ''}</strong>
            {x.path && <code className="tiny">{x.path}</code>}
            <span className="tiny muted">{x.docs} documents · {x.files} files{x.lastScanAt ? ` · looked ${when(x.lastScanAt)}` : ''}</span>
            {x.lastError && <span className="tiny danger-text">{x.lastError}</span>}
          </span>
          <span className="row" style={{ gap: 6 }}>
            <Switch checked={x.enabled} onChange={(v) => void act.run(async () => { await w.call('PATCH', `/handwriting/sources/${x.id}`, { enabled: v }); await s.reload(); })} label={`Read ${x.name}`} />
            <button type="button" className="btn small" disabled={act.busy || !x.enabled} onClick={() => void scan(x.id)}>Look now</button>
            <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `/handwriting/sources/${x.id}`); await s.reload(); })} title="Stop looking in this folder (its documents stay)">Remove</button>
          </span>
        </div>
      ))}
      <div className="stack tight" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
        <strong className="small">Add a folder</strong>
        {s.data.folderSources.length ? (
          <div className="row wrap" style={{ gap: 8 }}>
            <select className="input" value={lib} onChange={(e) => setLib(e.target.value)} aria-label="Library source" style={{ maxWidth: 240 }}>
              <option value="">A library source…</option>
              {s.data.folderSources.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            <input className="input" value={sub} onChange={(e) => setSub(e.target.value)} placeholder="Subfolder, e.g. reMarkable" aria-label="Subfolder" style={{ maxWidth: 220 }} />
            <button type="button" className="btn small" disabled={!lib || act.busy} onClick={() => void add({ kind: 'library', sourceId: lib, folder: sub })}>Add</button>
          </div>
        ) : <span className="small muted">A Markdown or Obsidian folder source in the library (a vault where Scrybble puts reMarkable exports) can be added here.</span>}
        {!s.data.hasWatch && <button type="button" className="btn small" style={{ alignSelf: 'start' }} disabled={act.busy} onClick={() => void add({ kind: 'watch' })}><i className="fa-solid fa-inbox" aria-hidden="true" /> Add the watched folder</button>}
      </div>
      <ErrorBox error={act.error} />
      {toastNode}
    </section>
  );
}

function ActivityLog() {
  const { w } = useWorld();
  const l = useLoad<{ at: string; level: string; message: string; docId: string | null }[]>(() => w.call('GET', '/handwriting/log'), [w], EVENTS);
  if (l.error) return <ErrorBox error={l.error} />;
  if (!l.data) return <Loading />;
  if (!l.data.length) return <Empty>Nothing has happened yet.</Empty>;
  return (
    <section className="card stack tight small" data-testid="hw-log">
      {l.data.map((x, i) => <span key={i} className={x.level === 'error' ? 'danger-text' : ''}><span className="muted">{when(x.at)}</span> · {x.message}</span>)}
    </section>
  );
}

// ---- the GM's Table -------------------------------------------------------------------------------

export function HandwritingTable() {
  const { w, info } = useWorld();
  const o = useLoad<Overview | null>(() => (on(info.settings) ? w.call('GET', '/handwriting') : Promise.resolve(null)), [w, on(info.settings)], EVENTS);
  if (!on(info.settings)) return null;
  const q = o.data?.queue;
  const review = q?.review ?? 0, failed = q?.failed ?? 0, waiting = q?.waiting ?? 0, busy = (q?.pending ?? 0) + (q?.reading ?? 0);
  const quiet = !review && !failed && !waiting && !busy ? 'Nothing to check' : undefined;
  return (
    <TableCard id="handwriting" title="Handwriting" icon="fa-pen-nib" link={['handwriting', 'Open']} quiet={quiet} tone={failed ? 'red' : review ? 'gold' : undefined} badge={review || undefined}>
      <div className="stack tight small">
        {review > 0 && <span>{review} to review</span>}
        {busy > 0 && <span className="muted">{busy} being read</span>}
        {waiting > 0 && <span className="muted">{waiting} waiting{o.data && !o.data.vision.ready ? ' for a vision model' : ''}</span>}
        {failed > 0 && <span className="danger-text">{failed} failed</span>}
      </div>
    </TableCard>
  );
}
