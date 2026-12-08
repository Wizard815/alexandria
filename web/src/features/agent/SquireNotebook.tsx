// The Squire's notebook: each player's own small wiki, laid out like the library. Notes (short facts) and pages (titled,
// in folders) on the left, the open one on the right. The player and their Squire write it (no approval); the GM reads
// any player's. Behind it sit hidden vectors (machine data, never shown) that let the Squire find entries by meaning.
// Server: librarian/src/features/playerhelp/notebook.ts.
import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ErrorBox, Loading, Markdown, PageHead, useAction } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';
import { usePlayers } from '../../pages/gm/shared.tsx';
import { SHELL_CSS } from '../../pages/library/LibraryPage.tsx';

const NB_CSS = `.nb-folder > summary { cursor: pointer; padding: 6px 4px; font-weight: 600; list-style: none; display: flex; gap: 8px; align-items: center; } .nb-folder > summary::-webkit-details-marker { display: none; } .nb-folder > .list-item { margin-left: 10px; } .lib-back { display: none; } @media (max-width: 760px) { .lib-back { display: inline-flex; } }`;

interface Entry { id: string; kind: 'note' | 'page'; title: string; folder: string; text: string; by: 'player' | 'squire'; created_at: string; updated_at: string }
type Sort = 'recent' | 'title';

export default function SquireNotebook() {
  const { info } = useWorld();
  const gm = info.role === 'gm';
  const players = usePlayers();
  const [account, setAccount] = useState('');
  const who = gm ? account || players[0]?.id || '' : 'me';
  return (
    <div className="page wide">
      <PageHead title="Squire notebook" lead={gm
        ? 'Each player’s own notes and pages, kept by them and their Squire. You can read them; only the player changes them.'
        : 'What your Squire remembers for you: short notes and your own pages. Only you and the GM can read them.'} />
      {gm && (
        <label className="field" style={{ maxWidth: 320 }}><span className="label">Player</span>
          <select value={who} onChange={(e) => setAccount(e.target.value)} data-testid="nb-player">
            {players.map((p) => <option key={p.id} value={p.id}>{p.character_name || p.display_name}</option>)}
          </select>
        </label>
      )}
      {who ? <Book key={who} account={who} readOnly={gm} /> : <Empty>No players yet.</Empty>}
    </div>
  );
}

function Book({ account, readOnly }: { account: string; readOnly: boolean }) {
  const { w, info } = useWorld();
  const q_ = account === 'me' ? '' : `?account=${encodeURIComponent(account)}`;
  const list = useLoad<Entry[]>(() => w.call('GET', `/helper/notes${q_}`), [w, account]);
  const prep = useLoad<{ text: string; updatedAt: string } | null>(() => w.call('GET', `/helper/notes/prep${q_}`), [w, account]);
  const act = useAction();
  const [sel, setSel] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [editing, setEditing] = useState<Entry | 'note' | 'page' | null>(null);
  const rows = list.data ?? [];
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const f = t ? rows.filter((e) => `${e.title} ${e.folder} ${e.text}`.toLowerCase().includes(t)) : rows;
    return sort === 'title' ? [...f].sort((a, b) => (a.title || a.text).localeCompare(b.title || b.text)) : f;
  }, [rows, q, sort]);
  const notes = shown.filter((e) => e.kind === 'note');
  const folders = useMemo(() => {
    const m = new Map<string, Entry[]>();
    for (const e of shown.filter((x) => x.kind === 'page')) m.set(e.folder, [...(m.get(e.folder) ?? []), e]);
    return [...m.entries()].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  }, [shown]);
  const open = rows.find((e) => e.id === sel) ?? null;
  const remove = (e: Entry) => act.run(async () => { await w.call('DELETE', `/helper/notes/${e.id}`); setSel(null); await list.reload(); });

  const item = (e: Entry) => (
    <button key={e.id} type="button" className={`list-item${sel === e.id ? ' active' : ''}`} aria-current={sel === e.id || undefined} onClick={() => { setSel(e.id); setEditing(null); }} data-testid="nb-item">
      <i className={`fa-${e.kind === 'page' ? 'regular fa-file-lines' : 'solid fa-note-sticky'} lib-ico`} aria-hidden="true" />
      <span className="stack tight grow" style={{ minWidth: 0 }}>
        <strong className="lib-ellipsis">{e.kind === 'page' ? e.title : e.text}</strong>
        <span className="tiny faint lib-ellipsis">{e.by === 'squire' ? 'Squire · ' : ''}{when(e.updated_at)}</span>
      </span>
    </button>
  );

  return (
    <div className={`lib-shell${open || editing ? ' has-page' : ''}`}>
      <style>{SHELL_CSS + NB_CSS}</style>
      <aside className="lib-side card stack tight">
        {!readOnly && (
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn small primary" onClick={() => { setEditing('note'); setSel(null); }} data-testid="nb-new-note"><i className="fa-solid fa-plus" aria-hidden="true" /> Note</button>
            <button type="button" className="btn small" onClick={() => { setEditing('page'); setSel(null); }} data-testid="nb-new-page"><i className="fa-solid fa-plus" aria-hidden="true" /> Page</button>
          </div>
        )}
        <label className="field"><span className="sr-only">Search the notebook</span><input type="search" placeholder="Search notes and pages…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <select className="input" aria-label="Order" value={sort} onChange={(e) => setSort(e.target.value as Sort)}><option value="recent">Recent</option><option value="title">A–Z</option></select>
        {prep.data?.text && (
          <button type="button" className={`list-item${sel === 'prep' ? ' active' : ''}`} onClick={() => { setSel('prep'); setEditing(null); }} data-testid="nb-prep">
            <i className="fa-solid fa-scroll lib-ico" aria-hidden="true" />
            <span className="stack tight grow" style={{ minWidth: 0 }}><strong>Prepared for this session</strong><span className="tiny faint">Squire · {when(prep.data.updatedAt)}</span></span>
          </button>
        )}
        {list.loading && !rows.length ? <Loading what="notes" /> : !rows.length ? (
          <span className="small muted">Nothing yet. {readOnly ? '' : 'Tell your Squire “remember that…”, or add a note.'}</span>
        ) : (
          <div className="stack tight" data-testid="nb-tree">
            {notes.length > 0 && (
              <details open className="nb-folder"><summary><i className="fa-solid fa-note-sticky" aria-hidden="true" /> Notes ({notes.length})</summary>{notes.map(item)}</details>
            )}
            {folders.map(([folder, pages]) => (
              <details key={folder || '-'} open className="nb-folder"><summary><i className="fa-regular fa-folder-open" aria-hidden="true" /> {folder || 'Pages'} ({pages.length})</summary>{pages.map(item)}</details>
            ))}
          </div>
        )}
        <span className="tiny faint"><i className="fa-solid fa-microchip" aria-hidden="true" /> Your Squire also keeps a hidden search index of these, so it can find them by meaning.</span>
      </aside>
      <section className="lib-main card stack" data-testid="nb-pane">
        <button type="button" className="btn small ghost lib-back" onClick={() => { setSel(null); setEditing(null); }}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> Notebook</button>
        <ErrorBox error={act.error} />
        {editing ? (
          <Editor entry={typeof editing === 'string' ? null : editing} kind={typeof editing === 'string' ? editing : editing.kind}
            onDone={async (id) => { setEditing(null); await list.reload(); if (id) setSel(id); }} />
        ) : sel === 'prep' && prep.data?.text ? (
          <article className="stack tight" data-testid="nb-prep-page">
            <h2 style={{ margin: 0 }}>Prepared for this session</h2>
            <span className="tiny faint">Written by the Squire when the last session ended, refreshed before the next · {when(prep.data.updatedAt)} · read only</span>
            <p className="read" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{prep.data.text}</p>
          </article>
        ) : open ? (
          <article className="stack tight">
            <div className="row between" style={{ alignItems: 'flex-start' }}>
              <div className="stack tight">
                {open.kind === 'page' && <span className="tiny faint">{open.folder ? `${open.folder} / ` : ''}page</span>}
                <h2 style={{ margin: 0 }}>{open.kind === 'page' ? open.title : 'Note'}</h2>
                <span className="tiny faint">{open.by === 'squire' ? 'Kept by your Squire' : 'Written by the player'} · {when(open.updated_at)}</span>
              </div>
              {!readOnly && (
                <span className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn small" onClick={() => setEditing(open)} data-testid="nb-edit">Edit</button>
                  <button type="button" className="btn small danger" disabled={act.busy} onClick={() => void remove(open)} aria-label="Delete">Delete</button>
                </span>
              )}
            </div>
            {open.kind === 'page' ? <Markdown text={open.text} /> : <p className="read" style={{ margin: 0 }}>{open.text}</p>}
          </article>
        ) : (
          <Empty>Pick a note or page on the left.{!readOnly && <> Or ask your Squire on the <Link to={`/w/${info.slug}/assistant`}>Assistant</Link> page: “remember that…”.</>}</Empty>
        )}
      </section>
    </div>
  );
}

function Editor({ entry, kind, onDone }: { entry: Entry | null; kind: 'note' | 'page'; onDone: (id?: string) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [title, setTitle] = useState(entry?.title ?? '');
  const [folder, setFolder] = useState(entry?.folder ?? '');
  const [text, setText] = useState(entry?.text ?? '');
  const save = (e: FormEvent) => { e.preventDefault(); void act.run(async () => {
    const body = kind === 'page' ? { kind, title, folder, text } : { kind, text };
    const out = entry ? await w.call<Entry>('PUT', `/helper/notes/${entry.id}`, body) : await w.call<Entry>('POST', '/helper/notes', body);
    onDone(out.id);
  }); };
  return (
    <form className="stack tight" onSubmit={save} data-testid="nb-editor">
      <h2 style={{ margin: 0 }}>{entry ? 'Edit' : 'New'} {kind}</h2>
      {kind === 'page' && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <input className="input grow" required maxLength={120} placeholder="Title" aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <input className="input" style={{ width: 180 }} maxLength={80} placeholder="Folder (e.g. Plans)" aria-label="Folder" value={folder} onChange={(e) => setFolder(e.target.value)} />
        </div>
      )}
      <textarea className="input" required rows={kind === 'page' ? 14 : 3} maxLength={kind === 'page' ? 20000 : 300} aria-label={kind === 'page' ? 'Page text (Markdown)' : 'Note'}
        placeholder={kind === 'page' ? 'Markdown: plans, lists, people…' : 'I owe Marrow 5 gold.'} value={text} onChange={(e) => setText(e.target.value)} />
      <ErrorBox error={act.error} />
      <div className="row" style={{ gap: 6 }}>
        <button type="submit" className="btn primary small" disabled={act.busy} data-testid="nb-save">Save</button>
        <button type="button" className="btn small ghost" onClick={() => onDone()}>Cancel</button>
      </div>
    </form>
  );
}
