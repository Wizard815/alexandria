// Search what a note or clue card can point at (library pages, Compendium entries, the searcher's own notes), and the
// text a note gets for a link. Shared by the clue board, the journal and the note editor.
import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { Field, Markdown } from '../../ui/index.tsx';

export type LinkKind = 'page' | 'compendium' | 'note' | 'mark';

/**
 * The text a note gets for a link: [[Title]] for a library page (the leak guard knows wiki links; `label` shows other
 * words: [[Title|label]]), a Markdown link for a Compendium entry or a note.
 */
export const tagFor = (h: { kind: LinkKind; id: string; title: string }, label?: string) => {
  const shown = (label ?? '').trim();
  if (h.kind === 'page') return shown && shown.toLowerCase() !== h.title.toLowerCase() ? `[[${h.title}|${shown}]]` : `[[${h.title}]]`;
  const to = h.kind === 'compendium' ? `compendium?entry=${encodeURIComponent(h.id)}` : `journal?note=${encodeURIComponent(h.id)}`;
  return `[${(shown || h.title).replace(/[\[\]]/g, '')}](${to})`;
};

export interface Hit { kind: LinkKind; id: string; title: string; sub: string }

/**
 * Search what a note or card can point at: library pages, Compendium entries and (with `notes`) the searcher's own
 * journal entries and goals (a player) or Minerva's notes (the GM). Each only as this viewer may read it.
 */
export function useFind(q: string, notes = true): Hit[] {
  const { w, isGM } = useWorld();
  const [hits, setHits] = useState<Hit[]>([]);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setHits([]); return; }
    let live = true;
    const low = t.toLowerCase();
    const mine = !notes ? Promise.resolve([] as Hit[])
      : isGM
        ? w.call<{ pages: { rel: string; title: string; type?: string }[] }>('GET', '/minerva/pages?prefix=').then((r) => r.pages.filter((p) => p.title.toLowerCase().includes(low)).slice(0, 5).map((p) => ({ kind: 'note' as const, id: p.rel, title: p.title, sub: `Minerva · ${p.type ?? 'note'}` }))).catch(() => [])
        : w.call<{ journal: any[]; goals: any[]; notes: any[] }>('GET', '/minerva/me').then((m) => [...m.goals.map((g) => [g, 'My goal'] as const), ...m.journal.map((j) => [j, 'My journal'] as const), ...m.notes.map((n) => [n, 'My notes'] as const)]
          .filter(([v]) => v.rel && `${v.title} ${v.body}`.toLowerCase().includes(low)).slice(0, 5).map(([v, sub]) => ({ kind: 'note' as const, id: String(v.rel), title: String(v.title), sub }))).catch(() => []);
    const timer = setTimeout(() => {
      void Promise.all([
        w.call<any[]>('GET', `/library/search?q=${encodeURIComponent(t)}`).catch(() => []),
        w.call<{ entries: any[] }>('GET', `/compendium?q=${encodeURIComponent(t)}&limit=6`).catch(() => ({ entries: [] })),
        mine,
      ]).then(([pages, comp, own]) => {
        if (!live) return;
        setHits([
          ...own,
          ...(Array.isArray(pages) ? pages : []).filter((p: any) => !String(p.path ?? '').startsWith('Minerva/')).slice(0, 6).map((p: any) => ({ kind: 'page' as const, id: String(p.id), title: String(p.title), sub: 'Library' })),
          ...(comp.entries ?? []).slice(0, 6).map((e: any) => ({ kind: 'compendium' as const, id: String(e.id), title: String(e.name), sub: `Compendium · ${e.kind}` })),
        ]);
      });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q, w, isGM, notes]);
  return hits;
}

/** A search box with a short list of hits under it; tapping one hands it over. */
export function FindBox({ label, help, placeholder, notes = true, onPick, testid = 'cb-link-search' }: { label: string; help?: string; placeholder: string; notes?: boolean; onPick: (h: Hit) => void; testid?: string }) {
  const [q, setQ] = useState('');
  const hits = useFind(q, notes);
  return (
    <div className="cb-picker">
      <style>{FIND_CSS}</style>
      <Field label={label} help={help}><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} data-testid={testid} /></Field>
      {hits.length > 0 && (
        <ul className="cb-hits" role="listbox" aria-label={label}>
          {hits.map((h) => (
            <li key={`${h.kind}:${h.id}`}><button type="button" className="cb-hit" onClick={() => { onPick(h); setQ(''); }} data-testid="cb-hit">
              <strong>{h.title}</strong> <span className="tiny muted">{h.sub}</span>
            </button></li>
          ))}
        </ul>
      )}
    </div>
  );
}


export const FIND_CSS = `
.cb-hits { list-style: none; margin: 4px 0 0; padding: 0; border: 1px solid var(--line); border-radius: 8px; max-height: 240px; overflow: auto; }
.cb-hit { display: block; width: 100%; text-align: left; padding: 8px 10px; border: 0; border-bottom: 1px solid var(--line); background: none; color: inherit; font: inherit; cursor: pointer; }
.cb-hit:hover, .cb-hit:focus { background: var(--panel-2); }
`;

/** Note text: wiki links open the library page of that name, other links stay in the app (no page reload). */
export function NoteText({ text }: { text: string }) {
  const { info, isGM } = useWorld();
  const nav = useNavigate();
  const base = `/w/${info.slug}${isGM ? '/gm' : ''}`;
  const linkTo = useMemo(() => (t: string) => `${base}/library?title=${encodeURIComponent(t)}`, [base]);
  const click = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a || e.metaKey || e.ctrlKey) return;
    const u = new URL(a.href, window.location.href);
    if (u.origin !== window.location.origin) return;
    e.preventDefault();
    nav(u.pathname + u.search);
  };
  return <div onClick={click}><Markdown text={text} linkTo={linkTo} /></div>;
}
