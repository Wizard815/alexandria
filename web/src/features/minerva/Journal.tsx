// The player's own notebook, kept by the information broker: their journal,
// goals and what they know, and what the whole party knows. Nothing here says
// who else is involved; the GM's side is a different page.
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Empty, ErrorBox, Field, Loading, Markdown, PageHead, Tabs, useAction, useToast } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import './minerva.css';
import { NoteText } from './find.tsx';
import { Slot, hasSlot } from '../../ui/Slot.tsx';
import { hasFeature } from '../registry.ts';
export { NoteText };
import { NoteEditor } from './NoteEditor.tsx';
import { HEATS, type Mine, type View } from './shared.ts';

type Tab = 'journal' | 'goals' | 'know' | 'party' | 'board' | 'add';
const heatTone = (h?: string) => (h === 'on' ? 'gold' : h === 'ongoing' ? 'teal' : h === 'sleeping' ? 'red' : '');
const bodyOf = (v: View) => v.body.replace(/^#\s.*\n+/, '');

/** The lines of a note, to pick which to share. */
const linesOf = (body: string) => body.split('\n').map((l) => /^\s*[-*]\s+(.*)$/.exec(l)?.[1]?.trim() ?? '').filter(Boolean);

/** "Share with the party": tick the lines of a note to let the other players read them (the GM looks it over first). */
function ShareNote({ title, body, onClose }: { title: string; body: string; onClose: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const lines = linesOf(body);
  const [pick, setPick] = useState<boolean[]>(() => lines.map(() => true));
  const chosen = lines.filter((_l, i) => pick[i]);
  const send = () => void act.run(async () => {
    const r = await w.call<{ note: string }>('POST', '/minerva/me/share', { text: `${title}: ${(chosen.length ? chosen : [body.trim()]).join(' · ')}` });
    toast(r.note);
    setTimeout(onClose, 900);
  });
  return (
    <>
      {toastNode}
      {(
        <div className="card stack tight mn-share" data-testid="share-pick" style={{ flexBasis: '100%' }}>
          {lines.length > 1 && <span className="small muted">Tick what the other players may read.</span>}
          {lines.length > 1 && lines.map((l, i) => (
            <label key={i} className="row small" style={{ gap: 8, alignItems: 'flex-start' }}>
              <input type="checkbox" checked={!!pick[i]} onChange={(e) => setPick((p) => p.map((x, j) => (j === i ? e.target.checked : x)))} /> <span>{l.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a, b) => b ?? a).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')}</span>
            </label>
          ))}
          <ErrorBox error={act.error} />
          <div className="row"><button type="button" className="btn primary small" disabled={act.busy || (lines.length > 1 && !chosen.length)} onClick={send} data-testid="share-send">Share {lines.length > 1 ? `${chosen.length} of ${lines.length}` : 'it'}</button><button type="button" className="btn small" onClick={onClose}>Cancel</button><span className="tiny muted">The GM looks it over first.</span></div>
        </div>
      )}
    </>
  );
}

/** One journal entry or note: its text, then pin it up or share it. `focus`: opened from a link (?note=). */
/** The text under a page's heading (what Edit changes): the body without its "## Notes" line. */
const sectionText = (body: string) => body.replace(/^\s*##\s+.*\n+/, '').trim();

interface Item { label: string; icon: string; testid: string; run: () => void; danger?: boolean; short?: string }
/** The one or two things done most, kept beside the "⋯" on a wider screen: Edit and Share. On a phone they are in it. */
const OUTSIDE = ['note-edit', 'share-note'];

/**
 * One "⋯" button for everything you can do to a note or goal: the row stays slim. Pin and Share come with every note;
 * `extra` puts its own first (Branch off ...). Edit goes to the GM to look over; Delete is at once.
 */
function NoteActions({ v, kind, pinText, shareTitle, reload, onEdit, extra = [] }: { v: View; kind: 'note' | 'thread'; pinText: string; shareTitle: string; reload: () => void; onEdit?: () => void; extra?: Item[] }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [open, setOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const pin = (board: 'me' | 'party') => void act.run(async () => {
    await w.call('POST', '/clueboard/cards', { board, kind, title: v.title.slice(0, 120), text: pinText.slice(0, 4000), ...(v.rel ? { link: { kind: 'note', id: v.rel } } : {}), x: 40 + Math.round(Math.random() * 600), y: 40 + Math.round(Math.random() * 300) });
    toast(board === 'party' ? 'Pinned to the party board' : 'Pinned to your clue board');
  });
  const del = () => { if (v.rel && window.confirm(`Delete “${v.title}”? This cannot be undone.`)) void act.run(async () => { await w.call('DELETE', `/minerva/me/note?rel=${encodeURIComponent(v.rel!)}`); reload(); }); };
  const items: Item[] = [
    ...extra,
    ...(onEdit && v.rel ? [{ label: 'Edit', icon: 'fa-pen', testid: 'note-edit', run: onEdit }] : []),
    // The clue board is an addon: no pinning in a world that does not have it.
    ...(hasFeature('clueboard') ? [
      { label: 'Pin to my clue board', icon: 'fa-thumbtack', testid: 'pin-mine', run: () => pin('me') },
      { label: 'Pin to the party board', icon: 'fa-thumbtack', testid: 'pin-party', run: () => pin('party') },
    ] : []),
    { label: 'Share with the party', short: 'Share', icon: 'fa-share-nodes', testid: 'share-note', run: () => setSharing(true) },
    ...(v.rel ? [{ label: 'Delete', icon: 'fa-trash', testid: 'note-delete', run: del, danger: true }] : []),
  ];
  return (
    <span className="mn-more" ref={box}>
      {toastNode}
 {items.filter((it) => OUTSIDE.includes(it.testid)).map((it) => (
        <button key={it.testid} type="button" className="btn small mn-out" onClick={it.run} data-testid={it.testid}><i className={`fa-solid ${it.icon}`} aria-hidden="true" /> {it.short ?? it.label}</button>
      ))}
      <button type="button" className="btn small mn-more-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${v.title}`} onClick={() => setOpen((o) => !o)} data-testid="more-menu"><i className="fa-solid fa-ellipsis" aria-hidden="true" /></button>
      {open && (
        <span className="mn-more-list" role="menu">
          {/* On a phone everything is in here (Edit and Share too); on a wider screen those two sit beside the button. */}
          {items.map((it) => (
            <button key={it.testid} type="button" role="menuitem" className={`mn-more-item${it.danger ? ' danger' : ''}${OUTSIDE.includes(it.testid) ? ' mn-phone-only' : ''}`} onClick={() => { setOpen(false); it.run(); }} data-testid={OUTSIDE.includes(it.testid) ? `${it.testid}-m` : it.testid}>
              <i className={`fa-solid ${it.icon}`} aria-hidden="true" /> {it.label}
            </button>
          ))}
        </span>
      )}
      {act.error && <ErrorBox error={act.error} />}
      {sharing && <span className="mn-more-share"><ShareNote title={shareTitle} body={bodyOf(v)} onClose={() => setSharing(false)} /></span>}
    </span>
  );
}

const plainText = (b: string) => b.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a, c) => c ?? a).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*_>`]/g, '').trim();

/** Rewrite a note's text in place. Saving sends it to the GM to look over, like every write. */
function EditNote({ v, done }: { v: View; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [text, setText] = useState(() => sectionText(bodyOf(v)));
  const save = () => void act.run(async () => { const r = await w.call<{ note: string }>('PUT', '/minerva/me/note', { rel: v.rel, text }); toast(r.note); setTimeout(done, 900); });
  return (
    <div className="stack tight" data-testid="note-editing">
      {toastNode}
      <NoteEditor value={text} onChange={setText} rows={6} label={`Edit ${v.title}`} testid="note-edit-text" />
      <ErrorBox error={act.error} />
      <div className="row"><button type="button" className="btn primary small" onClick={save} disabled={act.busy || !text.trim()} data-testid="note-edit-save">Save</button><button type="button" className="btn small" onClick={done}>Cancel</button><span className="tiny muted">The GM looks the change over before it shows.</span></div>
    </div>
  );
}

function Entry({ v, focus, kind = 'note', reload }: { v: View; focus: boolean; kind?: 'note' | 'thread'; reload: () => void }) {
  const body = bodyOf(v);
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (focus) document.getElementById(`note-${v.key}`)?.scrollIntoView({ block: 'center' }); }, [focus, v.key]);
  return (
    <article id={`note-${v.key}`} className={`card${focus ? ' mn-focus' : ''}`} data-testid="journal-entry">
      <div className="row mn-entry-head"><h2 style={{ margin: 0 }} className="grow">{v.title}</h2>{!editing && <span className="mn-entry-acts"><NoteActions v={v} kind={kind} pinText={plainText(body)} shareTitle={v.title} reload={reload} onEdit={() => setEditing(true)} /></span>}</div>
      {editing ? <EditNote v={v} done={() => setEditing(false)} /> : <NoteText text={body} />}
    </article>
  );
}

const RANK: Record<string, number> = { on: 0, ongoing: 1, simmering: 2, sleeping: 3 };
const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return '';
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};
const hasText = (b: string) => /[^\s#]/.test(b.replace(/^#+\s.*$/gm, ''));
type GoalSort = 'heat' | 'recent' | 'name';

/**
 * Goals as a branch list (like a code host's list of branches): one row each with its heat, when it last moved and how
 * many branches grew out of it; a branch sits under the goal it came from, so quests spider out.
 */
const HEAT_LABEL: Record<string, string> = { on: 'on now', ongoing: 'ongoing', simmering: 'simmering', sleeping: 'paused' };

/** A new goal, or a change to one: name, status, by when, what it branches from, a note. Goes to the GM to look over. */
function GoalForm({ goals, goal, parent: startParent = '', done }: { goals: View[]; goal?: View; parent?: string; done: (saved: boolean) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [title, setTitle] = useState(goal?.title ?? '');
  const [heat, setHeat] = useState<string>(goal?.heat ?? 'ongoing');
  const [due, setDue] = useState(goal?.due ?? '');
  const [parent, setParent] = useState(goal ? goal.parent ?? '' : startParent);
  const [text, setText] = useState('');
  const save = () => void act.run(async () => {
    const r = await w.call<{ note: string }>('POST', '/minerva/me/goals', {
      goal: title.trim(), heat, ...(text.trim() ? { text } : {}),
      ...(!goal || (goal.due ?? '') !== due ? { due } : {}),
      ...(!goal ? (parent ? { parent } : {}) : (goal.parent ?? '') !== parent ? { parent } : {}),
    });
    toast(r.note);
    setTimeout(() => done(true), 900);
  });
  return (
    <div className="card stack tight mn-goal-form" data-testid="goal-form">
      {toastNode}
      <h3 style={{ margin: 0 }}>{goal ? `Change “${goal.title}”` : 'A new goal'}</h3>
      {!goal && <Field label="What your character is after"><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Find my brother" maxLength={80} data-testid="goal-title" /></Field>}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <Field label="Status"><select value={heat} onChange={(e) => setHeat(e.target.value)} data-testid="goal-heat">{HEATS.map((h) => <option key={h} value={h}>{HEAT_LABEL[h] ?? h}</option>)}</select></Field>
        <Field label="By when (optional)"><input value={due} onChange={(e) => setDue(e.target.value)} maxLength={40} placeholder="A date, or “before the new moon”" data-testid="goal-due" /></Field>
        {goals.length > 0 && <Field label="Branches from"><select value={parent} onChange={(e) => setParent(e.target.value)} data-testid="goal-parent"><option value="">Nothing: a goal of its own</option>{goals.filter((g) => g.rel !== goal?.rel).map((g) => <option key={g.key} value={g.rel}>{g.title}</option>)}</select></Field>}
      </div>
      <div className="field"><span className="label">{goal ? 'Add a note (optional)' : 'A note (optional)'}</span><NoteEditor value={text} onChange={setText} rows={2} label="Goal note" placeholder="Link people, places and pages with [[" /></div>
      <ErrorBox error={act.error} />
      <div className="row"><button type="button" className="btn primary small" onClick={save} disabled={act.busy || !title.trim()} data-testid="goal-save">Save</button><button type="button" className="btn small" onClick={() => done(false)}>Cancel</button><span className="tiny muted">The GM looks it over first.</span></div>
    </div>
  );
}

function GoalTree({ goals, focus, reload }: { goals: View[]; focus: string; reload: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [form, setForm] = useState<{ goal?: View; parent?: string } | null>(null);
  const [editing, setEditing] = useState('');
  const setStatus = (g: View, heat: string) => void act.run(async () => { const r = await w.call<{ note: string }>('POST', '/minerva/me/goals', { goal: g.title, heat }); toast(r.note); });
  const [sort, setSort] = useState<GoalSort>('heat');
  const [heat, setHeat] = useState('');
  const rels = new Set(goals.map((g) => g.rel));
  const order = (a: View, b: View) => (sort === 'name' ? a.title.localeCompare(b.title)
    : sort === 'recent' ? b.updatedAt.localeCompare(a.updatedAt)
      : (RANK[a.heat ?? 'ongoing'] ?? 9) - (RANK[b.heat ?? 'ongoing'] ?? 9) || b.updatedAt.localeCompare(a.updatedAt));
  const kids = (rel: string | undefined) => goals.filter((g) => (rel ? g.parent === rel : !g.parent || !rels.has(g.parent))).sort(order);
  const all = (rel: string | undefined): number => kids(rel).reduce((n, k) => n + 1 + all(k.rel), 0);
  const counts = HEATS.map((h) => [h, goals.filter((g) => (g.heat ?? 'ongoing') === h).length] as const);
  const one = (g: View, depth: number): ReactElement | null => {
    const n = all(g.rel);
    const sub = kids(g.rel).map((k) => one(k, depth + 1)).filter(Boolean);
    if (heat && (g.heat ?? 'ongoing') !== heat && !sub.length) return null;
    return (
      <div key={g.key} className={`mn-goal${depth ? ' sub' : ''}`}>
        <div id={`note-${g.key}`} className={`mn-goal-row${focus === g.rel ? ' mn-focus' : ''}`} data-testid="goal">
          <i className={`fa-solid ${depth ? 'fa-code-branch' : 'fa-flag'} faint`} aria-hidden="true" />
          <span className="stack tight grow">
            <span className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <strong className="mn-goal-title">{g.title}</strong>
              <select className={`mn-heat-pick ${heatTone(g.heat)}`} value={g.heat ?? 'ongoing'} onChange={(e) => setStatus(g, e.target.value)} aria-label={`Status of ${g.title}`} data-testid="goal-status">{HEATS.map((h) => <option key={h} value={h}>{HEAT_LABEL[h] ?? h}</option>)}</select>
            </span>
            <span className="tiny muted">Updated {ago(g.updatedAt)}{g.due ? ` · by ${g.due}` : ''}{n ? ` · ${n} branch${n === 1 ? '' : 'es'}` : ''}</span>
            {hasText(bodyOf(g)) && editing !== g.rel && <details className="mn-goal-notes"><summary className="small">Notes</summary><NoteText text={bodyOf(g)} /></details>}
            {editing === g.rel && <EditNote v={g} done={() => setEditing('')} />}
            {form?.goal?.rel === g.rel && <GoalForm goals={goals} goal={g} done={(ok) => { setForm(null); if (ok) reload(); }} />}
            {form?.parent === g.rel && !form?.goal && <GoalForm goals={goals} parent={g.rel} done={(ok) => { setForm(null); if (ok) reload(); }} />}
          </span>
          <span className="row mn-goal-acts">
            <NoteActions v={g} kind="thread" pinText={`My goal, ${HEAT_LABEL[g.heat ?? 'ongoing'] ?? g.heat}.`} shareTitle={`Goal: ${g.title}`} reload={reload} onEdit={() => setForm({ goal: g })}
              extra={[
                { label: 'Branch off', icon: 'fa-code-branch', testid: 'goal-branch', run: () => setForm({ parent: g.rel }) },
                ...(hasText(bodyOf(g)) ? [{ label: 'Edit notes', icon: 'fa-pen-to-square', testid: 'goal-edit-notes', run: () => setEditing(g.rel ?? '') }] : []),
              ]} />
          </span>
        </div>
        {sub}
      </div>
    );
  };
  return (
    <div className="card flush mn-goals" data-testid="goal-list">
      {toastNode}
      {act.error && <ErrorBox error={act.error} />}
      <div className="mn-goals-head row">
        <button type="button" className="btn small primary" onClick={() => setForm({})} data-testid="goal-new"><i className="fa-solid fa-plus" aria-hidden="true" /> New goal</button>
        <span className="row" role="group" aria-label="Show" style={{ gap: 4, flexWrap: 'wrap' }}>
          <button type="button" className={`btn small${heat ? '' : ' on'}`} aria-pressed={!heat} onClick={() => setHeat('')}>All {goals.length}</button>
          {counts.filter(([, c]) => c).map(([h, c]) => <button key={h} type="button" className={`btn small${heat === h ? ' on' : ''}`} aria-pressed={heat === h} onClick={() => setHeat(heat === h ? '' : h)}>{h} {c}</button>)}
        </span>
        <label className="row small" style={{ gap: 6, marginLeft: 'auto' }}>Sort <select value={sort} onChange={(e) => setSort(e.target.value as GoalSort)} data-testid="goal-sort" className="input" style={{ width: "auto" }}><option value="heat">Hottest first</option><option value="recent">Recently updated</option><option value="name">A to Z</option></select></label>
      </div>
      {form && !form.goal && !form.parent && <div style={{ padding: 12 }}><GoalForm goals={goals} done={(ok) => { setForm(null); if (ok) reload(); }} /></div>}
      {!goals.length && !form && <p className="small muted" style={{ padding: 12 }}>No goals yet. What does your character want?</p>}
      {kids(undefined).map((g) => one(g, 0))}
    </div>
  );
}

/** Every entry, note and goal whose words match, with the line that matched. */
function Search({ m, q, open }: { m: Mine; q: string; open: (v: View, tab: Tab) => void }) {
  const low = q.trim().toLowerCase();
  const plain = (t: string) => t.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_x, a, b) => b ?? a).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  const groups: [string, Tab, View[]][] = [['Journal', 'journal', [...m.journal].reverse()], ['My notes', 'journal', m.notes], ['Goals', 'goals', m.goals],
    ['What I know', 'know', [m.knowledge, m.bonds].filter((x): x is View => !!x)], ['The party', 'party', [...m.others, ...m.party]]];
  const found = groups.map(([label, tab, list]) => [label, tab, list.map((v) => {
    const body = plain(bodyOf(v));
    const line = body.split('\n').find((l) => l.toLowerCase().includes(low) && !/^#/.test(l.trim()));
    return v.title.toLowerCase().includes(low) || line ? { v, line: (line ?? '').replace(/^\s*[-*]\s+/, '').trim() } : null;
  }).filter((x): x is { v: View; line: string } => !!x)] as const).filter(([, , l]) => l.length);
  if (!found.length) return <Empty>Nothing in your journal says “{q.trim()}”.</Empty>;
  return (
    <div className="card flush" data-testid="journal-results">
      {found.map(([label, tab, list]) => (
        <div key={label}>
          <div className="mn-res-head tiny muted">{label}</div>
          {list.map(({ v, line }) => (
            <button key={v.key} type="button" className="list-item mn-res" onClick={() => open(v, tab)} data-testid="journal-result">
              <span className="stack tight" style={{ textAlign: 'left' }}><strong style={{ fontWeight: 500 }}>{v.title}</strong>{line && <span className="small muted">{line.slice(0, 160)}</span>}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The journal: a list of every session and note down the side (a drop-down on a phone), the entries beside it. */
/** A note with a title and free text. Same title again adds to that note. */
function NewNote({ done }: { done: (saved: boolean) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const save = () => void act.run(async () => { const r = await w.call<{ note: string }>('POST', '/minerva/me/note', { title, text }); toast(r.note); setTitle(''); setText(''); setTimeout(() => done(true), 900); });
  return (
    <form className="card stack tight" onSubmit={(e) => { e.preventDefault(); if (title.trim() && text.trim()) save(); }} data-testid="journal-note-form">
      {toastNode}
      <h2 style={{ margin: 0 }}>A note of your own</h2>
      <Field label="Title"><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="What we know about the Harbour Council" data-testid="note-title" /></Field>
      <div className="field"><span className="label">Note</span><NoteEditor value={text} onChange={setText} rows={6} label="Note" placeholder="Write as much as you like. Paragraphs are fine." testid="note-text" /><span className="tiny muted">Same title again adds to that note. The GM looks it over first.</span></div>
      <ErrorBox error={act.error} />
      <div className="row"><button type="submit" className="btn primary" disabled={act.busy || !title.trim() || !text.trim()}>Save the note</button><button type="button" className="btn" onClick={() => done(false)}>Cancel</button></div>
    </form>
  );
}

function JournalList({ m, focus, name, reload }: { m: Mine; focus: string; name: string; reload: () => void }) {
  const sessions = [...m.journal].reverse();
  const [adding, setAdding] = useState(false);
  const go = (key: string) => document.getElementById(`note-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const add = <button type="button" className="btn primary small mn-jnew" onClick={() => setAdding(true)} data-testid="journal-new-note"><i className="fa-solid fa-plus" aria-hidden="true" /> New note</button>;
  if (!sessions.length && !m.notes.length && !adding) return <div className="stack">{add}<Empty>No journal entries yet. Ask {name} to write something down, or start a note.</Empty></div>;
  return (
    <div className="mn-jgrid">
      <nav className="card mn-jnav" aria-label="Journal pages" data-testid="journal-nav">
        {add}
        {sessions.length > 0 && <div className="tiny muted mn-res-head">Sessions</div>}
        {sessions.map((j) => <button key={j.key} type="button" className="mn-jlink" onClick={() => go(j.key)}>{j.title}</button>)}
        {m.notes.length > 0 && <div className="tiny muted mn-res-head">My notes</div>}
        {m.notes.map((n) => <button key={n.key} type="button" className="mn-jlink" onClick={() => go(n.key)}>{n.title}</button>)}
      </nav>
 <div className="mn-jphone row">{add}<select className="input mn-jselect" aria-label="Go to" value="" onChange={(e) => e.target.value && go(e.target.value)} data-testid="journal-jump">
        <option value="">Go to a session or note…</option>
        {sessions.length > 0 && <optgroup label="Sessions">{sessions.map((j) => <option key={j.key} value={j.key}>{j.title}</option>)}</optgroup>}
        {m.notes.length > 0 && <optgroup label="My notes">{m.notes.map((n) => <option key={n.key} value={n.key}>{n.title}</option>)}</optgroup>}
      </select></div>
      <div className="stack">
        {adding && <NewNote done={(ok) => { setAdding(false); if (ok) reload(); }} />}
        {sessions.map((j) => <Entry key={j.key} v={j} focus={focus === j.rel} reload={reload} />)}
        {m.notes.map((n) => <Entry key={n.key} v={n} focus={focus === n.rel} reload={reload} />)}
      </div>
    </div>
  );
}

export default function Journal() {
  const { w, info } = useWorld();
  const [params, setParams] = useSearchParams();
  const focus = params.get('note') ?? '';
  const tabOf = (rel: string): Tab => (rel.includes('/goals/') ? 'goals' : /\/(knowledge|bonds)\.md$/.test(rel) ? 'know' : 'journal');
  const [tab, setTabState] = useState<Tab>(() => tabOf(focus));
  const [q, setQ] = useState('');
  const setTab = (t: Tab) => { setTabState(t); if (focus) setParams({}, { replace: true }); };
  const [branchFrom, setBranchFrom] = useState('');
  // A link to a note (?note=) while the journal is already open: go to the tab it is on.
  useEffect(() => { if (focus) setTabState(tabOf(focus)); }, [focus]);
  const mine = useLoad<Mine | null>(() => w.call<Mine>('GET', '/minerva/me').catch(() => null), [w], ['settings']);
  // The broker is who keeps it for them: their own name and title.
  const broker = useLoad<{ persona?: { name?: string; title?: string } } | null>(() => w.call<any>('GET', '/broker').catch(() => null), [w]);
  const name = broker.data?.persona?.name || 'The Broker';
  const m = mine.data;
  return (
    <div className="page">
      <PageHead title="My journal" lead={`Your notes, goals and what you have worked out. Kept for you by ${name}.`}>
        {/* Handwritten pages are notes too: one tap from the journal. */}
        {hasFeature('handwriting') && <Link className="btn" to={`/w/${info.slug}/handwriting`} data-testid="journal-handwriting"><i className="fa-solid fa-pen-nib" aria-hidden="true" /> Handwritten pages</Link>}
      </PageHead>
      <ErrorBox error={mine.error} />
      {/* The clue board works with or without anything on file: it is the player's own. */}
      <div className="tabs mn-tabs"><Tabs<Tab> label="Sections" value={tab} onChange={setTab} items={[['journal', 'Journal'], ['goals', 'Goals'], ['know', 'What I know'], ['party', 'The party'], ...(hasSlot('journalBoard') ? [['board', 'Clue board'] as [Tab, string]] : []), ['add', 'Write']]} /></div>
      {tab !== 'board' && tab !== 'add' && m && <input type="search" className="input mn-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search my journal, notes and goals" aria-label="Search my journal" data-testid="journal-search" />}
      {tab === 'board' ? <Boards /> : m && q.trim().length >= 2 && tab !== 'add' ? <Search m={m} q={q} open={(v, t) => { setQ(''); if (v.rel) setParams({ note: v.rel }); else setTab(t); }} /> : mine.loading ? <Loading /> : !m ? <Empty>{name} has nothing of yours on file yet.</Empty> : (
        <>
          {tab === 'journal' && <JournalList m={m} focus={focus} name={name} reload={() => void mine.reload()} />}
          {tab === 'goals' && <GoalTree goals={m.goals} focus={focus} reload={() => void mine.reload()} />}
          {tab === 'know' && (
            <div className="stack">
              {m.knowledge ? <article className="card"><NoteText text={bodyOf(m.knowledge)} /></article> : <Empty>Nothing yet.</Empty>}
              {m.bonds && /\n\s*[-*]\s/.test(m.bonds.body) && <article className="card"><h2 style={{ margin: 0 }}>Who and what you care about</h2><Markdown text={bodyOf(m.bonds)} /></article>}
            </div>
          )}
          {tab === 'party' && (
            <div className="stack">
              {m.others.map((o) => <article key={o.key} className="card"><h2 style={{ margin: 0 }}>{o.title} lets you know</h2><NoteText text={bodyOf(o)} /></article>)}
              {m.shared && /\n\s*[-*]\s/.test(m.shared.body) && <article className="card" data-testid="my-shared"><h2 style={{ margin: 0 }}>What you have shared</h2><NoteText text={bodyOf(m.shared)} /></article>}
              {m.party.map((p) => <article key={p.key} className="card"><h2 style={{ margin: 0 }}>{p.title}</h2><NoteText text={bodyOf(p)} /></article>)}
              {!m.others.length && !m.party.length && <Empty>Nothing the whole table knows has been written down yet.</Empty>}
            </div>
          )}
          {tab === 'add' && <Write session={m.session} name={name} goals={m.goals} parent={branchFrom} done={() => { setBranchFrom(''); void mine.reload(); }} />}
        </>
      )}
    </div>
  );
}

/** My own clue board, or the party's (everyone at the table can add to that one). */
function Boards() {
  const [which, setWhich] = useState<'me' | 'party'>('me');
  return (
    <div className="stack" data-testid="journal-clueboard">
      <Tabs<'me' | 'party'> label="Board" value={which} onChange={setWhich} items={[['me', 'My board'], ['party', 'Party board']]} />
      <Slot name="journalBoard" key={which} board={which} />
    </div>
  );
}

function Write({ session, name, goals, parent: startParent, done }: { session: number; name: string; goals: View[]; parent: string; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [line, setLine] = useState('');
  const [goal, setGoal] = useState('');
  const [heat, setHeat] = useState<string>('ongoing');
  const [goalText, setGoalText] = useState('');
  const [share, setShare] = useState('');
  const [parent, setParent] = useState(startParent);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteText, setNoteText] = useState('');
  const send = (path: string, body: unknown, reset: () => void) => act.run(async () => {
    const r = await w.call<{ note: string }>('POST', path, body);
    toast(r.note);
    reset(); done();
  });
  return (
    <div className="mn-write">
      {toastNode}
      <ErrorBox error={act.error} />
      <form className="card" onSubmit={(e) => { e.preventDefault(); if (line.trim()) void send('/minerva/me/journal', { text: line }, () => setLine('')); }}>
        <h2 style={{ margin: 0 }}>Write in your journal</h2>
        <div className="field"><span className="label">Session {session}</span><NoteEditor value={line} onChange={setLine} label={`Session ${session}`} placeholder="What do you want to remember?" testid="journal-text" /><span className="tiny muted">A line in this session's page. The GM looks it over before it goes in.</span></div>
        <button type="submit" className="btn primary" disabled={act.busy || !line.trim()}>Add to my journal</button>
      </form>
      <form className="card" onSubmit={(e) => { e.preventDefault(); if (noteTitle.trim() && noteText.trim()) void send('/minerva/me/note', { title: noteTitle, text: noteText }, () => { setNoteTitle(''); setNoteText(''); }); }} data-testid="journal-note-form">
        <h2 style={{ margin: 0 }}>A note of your own</h2>
        <Field label="Title"><input value={noteTitle} onChange={(e) => setNoteTitle(e.target.value)} maxLength={80} placeholder="What we know about the Harbour Council" data-testid="note-title" /></Field>
        <div className="field"><span className="label">Note</span><NoteEditor value={noteText} onChange={setNoteText} rows={6} label="Note" placeholder="Write as much as you like. Paragraphs are fine." testid="note-text" /><span className="tiny muted">Same title again adds to that note.</span></div>
        <button type="submit" className="btn primary" disabled={act.busy || !noteTitle.trim() || !noteText.trim()}>Save the note</button>
      </form>
      <form className="card" onSubmit={(e) => { e.preventDefault(); if (goal.trim()) void send('/minerva/me/goals', { goal, heat, text: goalText, ...(parent ? { parent } : {}) }, () => { setGoal(''); setGoalText(''); setParent(''); }); }}>
        <h2 style={{ margin: 0 }}>A goal</h2>
        {goals.length > 0 && <Field label="Branches from" help="A goal that grew out of another one sits under it, and the clue board ties them with string."><select value={parent} onChange={(e) => setParent(e.target.value)} data-testid="goal-parent"><option value="">Nothing: a goal of its own</option>{goals.map((g) => <option key={g.key} value={g.rel}>{g.title}</option>)}</select></Field>}
        <Field label="What your character is after"><input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Find my brother" /></Field>
        <Field label="How hot is it"><select value={heat} onChange={(e) => setHeat(e.target.value)}>{HEATS.map((h) => <option key={h} value={h}>{h}</option>)}</select></Field>
        <div className="field"><span className="label">A note (optional)</span><NoteEditor value={goalText} onChange={setGoalText} rows={2} label="A note (optional)" placeholder="Link people, places and pages with [[" /></div>
        <button type="submit" className="btn primary" disabled={act.busy || !goal.trim()}>Save the goal</button>
      </form>
      <form className="card" onSubmit={(e) => { e.preventDefault(); if (share.trim()) void send('/minerva/me/share', { text: share }, () => setShare('')); }}>
        <h2 style={{ margin: 0 }}>Share with the party</h2>
        <div className="field"><span className="label">A line the other players can read</span><NoteEditor value={share} onChange={setShare} single label="A line the other players can read" placeholder="My character once served in the harbour guard" /><span className="tiny muted">Only this. Everything else here stays yours and {name}'s.</span></div>
        <span className="tiny muted">To share a whole note or goal, use Share with the party on it.</span>
        <button type="submit" className="btn primary" disabled={act.busy || !share.trim()}>Share it</button>
      </form>
    </div>
  );
}
