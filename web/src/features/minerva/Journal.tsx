// The player's own notebook, kept by the information broker: their journal,
// goals and what they know, and what the whole party knows. Nothing here says
// who else is involved; the GM's side is a different page.
import { useEffect, useMemo, useState, type MouseEvent, type ReactElement } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Empty, ErrorBox, Field, Loading, Markdown, PageHead, Tabs, useAction, useToast } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import './minerva.css';
import { ClueBoard, FindBox, PinButton, type Hit } from '../clueboard/index.tsx';
import { HEATS, type Mine, type View } from './shared.ts';

type Tab = 'journal' | 'goals' | 'know' | 'party' | 'board' | 'add';
const heatTone = (h?: string) => (h === 'on' ? 'gold' : h === 'ongoing' ? 'teal' : h === 'sleeping' ? 'red' : '');
const bodyOf = (v: View) => v.body.replace(/^#\s.*\n+/, '');

/** A tag for a note: [[Title]] for a library page (the leak guard knows wiki links), a Markdown link for a Compendium entry or note. */
export const tagFor = (h: Hit) => (h.kind === 'page' ? `[[${h.title}]]` : h.kind === 'compendium' ? `[${h.title}](compendium?entry=${encodeURIComponent(h.id)})` : `[${h.title}](journal?note=${encodeURIComponent(h.id)})`);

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

/** The lines of a note, to pick which to share. */
const linesOf = (body: string) => body.split('\n').map((l) => /^\s*[-*]\s+(.*)$/.exec(l)?.[1]?.trim() ?? '').filter(Boolean);

/** "Share with the party": tick the lines of a note to let the other players read them (the GM looks it over first). */
function ShareNote({ title, body }: { title: string; body: string }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const lines = linesOf(body);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<boolean[]>(() => lines.map(() => true));
  const chosen = lines.filter((_l, i) => pick[i]);
  const send = () => void act.run(async () => {
    const r = await w.call<{ note: string }>('POST', '/minerva/me/share', { text: `${title}: ${(chosen.length ? chosen : [body.trim()]).join(' · ')}` });
    setOpen(false);
    toast(r.note);
  });
  return (
    <>
      {toastNode}
      <button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="share-note"><i className="fa-solid fa-share-nodes" aria-hidden="true" /> Share with the party</button>
      {open && (
        <div className="card stack tight mn-share" data-testid="share-pick" style={{ flexBasis: '100%' }}>
          {lines.length > 1 && <span className="small muted">Tick what the other players may read.</span>}
          {lines.length > 1 && lines.map((l, i) => (
            <label key={i} className="row small" style={{ gap: 8, alignItems: 'flex-start' }}>
              <input type="checkbox" checked={!!pick[i]} onChange={(e) => setPick((p) => p.map((x, j) => (j === i ? e.target.checked : x)))} /> <span>{l.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a, b) => b ?? a).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')}</span>
            </label>
          ))}
          <ErrorBox error={act.error} />
          <div className="row"><button type="button" className="btn primary small" disabled={act.busy || (lines.length > 1 && !chosen.length)} onClick={send} data-testid="share-send">Share {lines.length > 1 ? `${chosen.length} of ${lines.length}` : 'it'}</button><span className="tiny muted">The GM looks it over first.</span></div>
        </div>
      )}
    </>
  );
}

/** One journal entry or note: its text, then pin it up or share it. `focus`: opened from a link (?note=). */
function Entry({ v, focus, kind = 'note' }: { v: View; focus: boolean; kind?: 'note' | 'thread' }) {
  const body = bodyOf(v);
  useEffect(() => { if (focus) document.getElementById(`note-${v.key}`)?.scrollIntoView({ block: 'center' }); }, [focus, v.key]);
  return (
    <article id={`note-${v.key}`} className={`card${focus ? ' mn-focus' : ''}`} data-testid="journal-entry">
      <h2 style={{ margin: 0 }}>{v.title}</h2>
      <NoteText text={body} />
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <PinButton title={v.title} text={body.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a, b) => b ?? a).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*_>`]/g, '').trim()} kind={kind} link={v.rel ? { kind: 'note', id: v.rel } : undefined} />
        <ShareNote title={v.title} body={body} />
      </div>
    </article>
  );
}

/** Goals as a tree: a goal that branches from another sits under it, so quests spider out. */
function GoalTree({ goals, focus, branch }: { goals: View[]; focus: string; branch: (g: View) => void }) {
  const rels = new Set(goals.map((g) => g.rel));
  const kids = (rel: string | undefined) => goals.filter((g) => (rel ? g.parent === rel : !g.parent || !rels.has(g.parent)));
  const one = (g: View, depth: number): ReactElement => (
    <div key={g.key} className="stack tight" style={{ marginLeft: depth ? 22 : 0, borderLeft: depth ? '2px solid var(--line)' : undefined, paddingLeft: depth ? 10 : 0 }}>
      <div id={`note-${g.key}`} className={`list-item${focus === g.rel ? ' mn-focus' : ''}`} style={{ alignItems: 'flex-start' }} data-testid="goal">
        <span className={`chip mn-heat ${heatTone(g.heat)}`}>{g.heat ?? 'ongoing'}</span>
        <span className="stack tight grow">
          <strong style={{ fontWeight: 500 }}>{depth ? <i className="fa-solid fa-code-branch faint" aria-hidden="true" style={{ marginRight: 6 }} /> : null}{g.title}</strong>
          {/[^\s#]/.test(bodyOf(g).replace(/^#+\s.*$/gm, '')) && <NoteText text={bodyOf(g)} />}
          <span className="row" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="btn small" onClick={() => branch(g)} data-testid="goal-branch"><i className="fa-solid fa-code-branch" aria-hidden="true" /> Branch off</button>
            <PinButton title={g.title} text={`My goal, ${g.heat ?? 'ongoing'}.`} kind="thread" link={g.rel ? { kind: 'note', id: g.rel } : undefined} />
            <ShareNote title={`Goal: ${g.title}`} body={bodyOf(g)} />
          </span>
        </span>
      </div>
      {kids(g.rel).map((k) => one(k, depth + 1))}
    </div>
  );
  return <div className="card stack">{kids(undefined).map((g) => one(g, 0))}</div>;
}

export default function Journal() {
  const { w, info } = useWorld();
  const [params, setParams] = useSearchParams();
  const focus = params.get('note') ?? '';
  const [tab, setTabState] = useState<Tab>(() => (focus.includes('/goals/') ? 'goals' : 'journal'));
  const setTab = (t: Tab) => { setTabState(t); if (focus) setParams({}, { replace: true }); };
  const [branchFrom, setBranchFrom] = useState('');
  // A link to a note (?note=) while the journal is already open: go to the tab it is on.
  useEffect(() => { if (focus) setTabState(focus.includes('/goals/') ? 'goals' : 'journal'); }, [focus]);
  const mine = useLoad<Mine | null>(() => w.call<Mine>('GET', '/minerva/me').catch(() => null), [w], ['settings']);
  // The broker is who keeps it for them: their own name and title.
  const broker = useLoad<{ persona?: { name?: string; title?: string } } | null>(() => w.call<any>('GET', '/broker').catch(() => null), [w]);
  const name = broker.data?.persona?.name || 'The Broker';
  const m = mine.data;
  return (
    <div className="page">
      <PageHead title="My journal" lead={`Your notes, goals and what you have worked out. Kept for you by ${name}.`}>
        {/* Handwritten pages are notes too: one tap from the journal. */}
        <Link className="btn" to={`/w/${info.slug}/handwriting`} data-testid="journal-handwriting"><i className="fa-solid fa-pen-nib" aria-hidden="true" /> Handwritten pages</Link>
      </PageHead>
      <ErrorBox error={mine.error} />
      {/* The clue board works with or without anything on file: it is the player's own. */}
      <div className="tabs mn-tabs"><Tabs<Tab> label="Sections" value={tab} onChange={setTab} items={[['journal', 'Journal'], ['goals', 'Goals'], ['know', 'What I know'], ['party', 'The party'], ['board', 'Clue board'], ['add', 'Write']]} /></div>
      {tab === 'board' ? <Boards /> : mine.loading ? <Loading /> : !m ? <Empty>{name} has nothing of yours on file yet.</Empty> : (
        <>
          {tab === 'journal' && (m.journal.length || m.notes.length ? <div className="stack">{[...m.journal].reverse().map((j) => <Entry key={j.key} v={j} focus={focus === j.rel} />)}{m.notes.map((n) => <Entry key={n.key} v={n} focus={focus === n.rel} />)}</div> : <Empty>No journal entries yet. Ask {name} to write something down, or add a line under Write.</Empty>)}
          {tab === 'goals' && (m.goals.length ? <GoalTree goals={m.goals} focus={focus} branch={(g) => { setBranchFrom(g.rel ?? ''); setTab('add'); }} /> : <Empty>No goals yet. What does your character want?</Empty>)}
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
      <ClueBoard key={which} board={which} />
    </div>
  );
}

/** Tag a person, place or thing in a note: tapping a hit puts its link at the end of the text. */
function Tagger({ onTag }: { onTag: (tag: string) => void }) {
  return <FindBox label="Tag a person, place or thing" help="Tap one to put a link to it in your note." placeholder="Search the library and Compendium" notes={false} testid="journal-tag" onPick={(h) => onTag(tagFor(h))} />;
}
const addTag = (cur: string, tag: string) => (cur.trim() ? `${cur.replace(/\s+$/, '')} ${tag}` : tag);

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
        <Field label={`Session ${session}`} help="The GM looks it over before it goes in."><textarea rows={3} value={line} onChange={(e) => setLine(e.target.value)} placeholder="What do you want to remember?" data-testid="journal-text" /></Field>
        <Tagger onTag={(t) => setLine((l) => addTag(l, t))} />
        <button type="submit" className="btn primary" disabled={act.busy || !line.trim()}>Add to my journal</button>
      </form>
      <form className="card" onSubmit={(e) => { e.preventDefault(); if (goal.trim()) void send('/minerva/me/goals', { goal, heat, text: goalText, ...(parent ? { parent } : {}) }, () => { setGoal(''); setGoalText(''); setParent(''); }); }}>
        <h2 style={{ margin: 0 }}>A goal</h2>
        {goals.length > 0 && <Field label="Branches from" help="A goal that grew out of another one sits under it, and the clue board ties them with string."><select value={parent} onChange={(e) => setParent(e.target.value)} data-testid="goal-parent"><option value="">Nothing: a goal of its own</option>{goals.map((g) => <option key={g.key} value={g.rel}>{g.title}</option>)}</select></Field>}
        <Field label="What your character is after"><input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Find my brother" /></Field>
        <Field label="How hot is it"><select value={heat} onChange={(e) => setHeat(e.target.value)}>{HEATS.map((h) => <option key={h} value={h}>{h}</option>)}</select></Field>
        <Field label="A note (optional)"><input value={goalText} onChange={(e) => setGoalText(e.target.value)} /></Field>
        <button type="submit" className="btn primary" disabled={act.busy || !goal.trim()}>Save the goal</button>
      </form>
      <form className="card" onSubmit={(e) => { e.preventDefault(); if (share.trim()) void send('/minerva/me/share', { text: share }, () => setShare('')); }}>
        <h2 style={{ margin: 0 }}>Share with the party</h2>
        <Field label="A line the other players can read" help={`Only this. Everything else here stays yours and ${name}'s.`}><input value={share} onChange={(e) => setShare(e.target.value)} placeholder="My character once served in the harbour guard" /></Field>
        <span className="tiny muted">To share a whole note or goal, use Share with the party on it.</span>
        <button type="submit" className="btn primary" disabled={act.busy || !share.trim()}>Share it</button>
      </form>
    </div>
  );
}
