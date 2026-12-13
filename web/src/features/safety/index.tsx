// Session Zero and Safety Tools (librarian/src/features/safety). Each person marks topics fine, veil (off-screen only)
// or line (never) on their own; the table sees one summary that names topics, never people. The GM answers the
// session zero questions and edits the topic list. Anyone can press Pause during a session without being named: every
// screen dims, music and ambience duck, and the GM resumes. After a session a three-tap check-in opens.
import { useState } from 'react';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, PageHead, Switch, Tabs, useAction } from '../../ui/index.tsx';

type Level = 'fine' | 'veil' | 'line' | '';
interface Topic { id: string; label: string; group: string }
interface Summary { topicId: string; label: string; group: string; level: Level }
interface Person { accountId: string; done: boolean; anonymous: boolean; answers: Record<string, Level> | null; note: string }
interface State {
  topics: Topic[];
  mine: { answers: Record<string, Level>; note: string; anonymous: boolean; done: boolean };
  summary: Summary[];
  questions: { q: string; a: string }[];
  state: { paused: boolean; kind: string; at: string | null; live: boolean };
  checkin: { id: string; title: string; at: string; answered: boolean } | null;
  people?: Person[];
  checkinAnswers?: { accountId: string | null; mood: string; note: string; at: string }[];
  checkinWaiting?: number;
}

const LEVEL: Record<Exclude<Level, ''>, { label: string; help: string; cls: string }> = {
  fine: { label: 'Fine', help: 'Can be in the game', cls: 'teal' },
  veil: { label: 'Veil', help: 'Can happen, but off-screen: no details', cls: 'amber' },
  line: { label: 'Line', help: 'Never in the game', cls: 'red' },
};
const MOOD: Record<string, string> = { good: 'Felt good', okay: 'Okay, small things', talk: 'I would like to talk about something' };
const groups = <T extends { group: string }>(xs: T[]) => xs.reduce<Record<string, T[]>>((m, x) => { (m[x.group || 'Other'] ??= []).push(x); return m; }, {});

function LevelPicker({ value, onChange, label }: { value: Level; onChange: (v: Level) => void; label: string }) {
  return (
    <div className="tabs" role="radiogroup" aria-label={label}>
      {(['fine', 'veil', 'line'] as const).map((l) => (
        <button key={l} type="button" role="radio" aria-checked={value === l} title={LEVEL[l].help} className={`btn small${value === l ? ' on' : ''}`} onClick={() => onChange(value === l ? '' : l)}>{LEVEL[l].label}</button>
      ))}
    </div>
  );
}

function SafetyPage() {
  const { w, isGM } = useWorld();
  const st = useLoad<State>(() => w.call('GET', '/safety'), [w], ['safety']);
  const [tab, setTab] = useState<'mine' | 'table' | 'checkin' | 'players'>('mine');
  if (st.error) return <div className="page"><ErrorBox error={st.error} /></div>;
  if (!st.data) return <div className="page"><Loading /></div>;
  const d = st.data;
  const items: [typeof tab, string][] = [['mine', 'My list'], ['table', 'The table'], ['checkin', d.checkin && !d.checkin.answered && !isGM ? 'Check-in •' : 'Check-in']];
  if (isGM) items.push(['players', 'Players']);
  return (
    <div className="page">
      <PageHead title="Safety tools" lead="Lines and veils, session zero, the Pause button and check-ins. What you mark is yours: the table only sees topics, never who chose them." />
      <PauseBar s={d} />
      <Tabs label="Safety tools" value={tab} onChange={setTab} items={items} />
      {tab === 'mine' && <Mine s={d} reload={st.reload} />}
      {tab === 'table' && <TableView s={d} reload={st.reload} />}
      {tab === 'checkin' && <CheckIn s={d} reload={st.reload} />}
      {tab === 'players' && isGM && <Players s={d} />}
    </div>
  );
}

function PauseBar({ s }: { s: State }) {
  const { w } = useWorld();
  const act = useAction();
  return (
    <div className="card row between">
      <span>{s.state.paused ? 'The table is paused.' : 'Need a break or want a scene to stop? Press Pause. Nobody is told who pressed it.'}</span>
      {!s.state.paused && <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', '/safety/pause', { kind: 'pause' }))}><i className="fa-solid fa-pause" /> Pause</button>}
    </div>
  );
}

function Mine({ s, reload }: { s: State; reload: () => Promise<void> }) {
  const { w } = useWorld();
  const act = useAction();
  const [note, setNote] = useState(s.mine.note);
  const save = (body: object) => act.run(async () => { await w.call('PUT', '/safety/mine', body); await reload(); });
  const marked = Object.values(s.mine.answers).filter(Boolean).length;
  return (
    <div className="stack">
      <ErrorBox error={act.error} />
      <p className="muted">Tap a topic only if you want to. Unmarked means no preference. <b>Veil</b>: it may happen off-screen, without details. <b>Line</b>: it never happens in the game.</p>
      {Object.entries(groups(s.topics)).map(([g, ts]) => (
        <div key={g} className="card stack">
          <h3>{g}</h3>
          {ts.map((t) => (
            <div key={t.id} className="row between">
              <span>{t.label}</span>
              <LevelPicker label={t.label} value={s.mine.answers[t.id] ?? ''} onChange={(v) => void save({ answers: { [t.id]: v } })} />
            </div>
          ))}
        </div>
      ))}
      <div className="card stack">
        <Field label="Anything else the GM should know" help="Only the GM reads this (unless you stay anonymous, then nobody does).">
          <textarea className="input" rows={3} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== s.mine.note && void save({ note })} />
        </Field>
        <Switch checked={s.mine.anonymous} onChange={(v) => void save({ anonymous: v })} label="Stay anonymous: my answers count in the table summary, but the GM does not see them as mine" />
        <div className="row between">
          <span className="muted">{marked} topic{marked === 1 ? '' : 's'} marked.</span>
          <button type="button" className={`btn${s.mine.done ? '' : ' primary'}`} disabled={act.busy} onClick={() => void save({ done: !s.mine.done, note })}>{s.mine.done ? 'Done ✓ (change any time)' : 'I am done'}</button>
        </div>
      </div>
    </div>
  );
}

function TableView({ s, reload }: { s: State; reload: () => Promise<void> }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [qs, setQs] = useState(s.questions);
  const [newTopic, setNewTopic] = useState('');
  const lines = s.summary.filter((x) => x.level === 'line');
  const veils = s.summary.filter((x) => x.level === 'veil');
  return (
    <div className="stack">
      <ErrorBox error={act.error} />
      <div className="card stack">
        <h3>Lines (never in the game)</h3>
        {lines.length ? <div className="row wrap">{lines.map((x) => <span key={x.topicId} className="chip red">{x.label}</span>)}</div> : <Empty>No lines yet.</Empty>}
        <h3>Veils (off-screen only)</h3>
        {veils.length ? <div className="row wrap">{veils.map((x) => <span key={x.topicId} className="chip amber">{x.label}</span>)}</div> : <Empty>No veils yet.</Empty>}
        <p className="muted">Minerva and every Squire keep these in mind in everything they write.</p>
      </div>
      <div className="card stack">
        <h3>Session zero</h3>
        {isGM ? (
          <>
            {qs.map((q, i) => (
              <div key={i} className="stack">
                <div className="row">
                  <input className="input" aria-label={`Question ${i + 1}`} value={q.q} maxLength={200} onChange={(e) => setQs(qs.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)))} style={{ flex: 1 }} />
                  <button type="button" className="btn small" aria-label={`Remove question ${i + 1}`} onClick={() => setQs(qs.filter((_, j) => j !== i))}><i className="fa-solid fa-xmark" /></button>
                </div>
                <textarea className="input" aria-label={`Answer ${i + 1}`} rows={2} value={q.a} maxLength={1000} placeholder="Your answer for the table" onChange={(e) => setQs(qs.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)))} />
              </div>
            ))}
            <div className="row">
              <button type="button" className="btn small" onClick={() => setQs([...qs, { q: '', a: '' }])}>Add a question</button>
              <button type="button" className="btn primary small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('PUT', '/safety/questions', { questions: qs.filter((x) => x.q.trim()) }); await reload(); })}>Save answers</button>
            </div>
          </>
        ) : s.questions.filter((q) => q.a).length ? (
          s.questions.filter((q) => q.a).map((q, i) => <div key={i}><b>{q.q}</b><p>{q.a}</p></div>)
        ) : <Empty>The GM has not answered the session zero questions yet.</Empty>}
      </div>
      {isGM && (
        <div className="card stack">
          <h3>Topics on the list</h3>
          {s.topics.map((t) => (
            <div key={t.id} className="row between">
              <span>{t.label} <span className="muted">· {t.group}</span></span>
              <button type="button" className="btn small" aria-label={`Remove ${t.label}`} disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `/safety/topics/${t.id}`); await reload(); })}><i className="fa-solid fa-trash" /></button>
            </div>
          ))}
          <div className="row">
            <input className="input grow" style={{ width: 'auto', flex: '1 1 200px' }} aria-label="New topic" value={newTopic} maxLength={80} placeholder="Add a topic, e.g. Clowns" onChange={(e) => setNewTopic(e.target.value)} />
            <button type="button" className="btn small" disabled={act.busy || !newTopic.trim()} onClick={() => void act.run(async () => { await w.call('POST', '/safety/topics', { label: newTopic }); setNewTopic(''); await reload(); })}>Add</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/safety/starters', {}); await reload(); })}>Put back the starter topics</button>
          </div>
        </div>
      )}
    </div>
  );
}

function CheckIn({ s, reload }: { s: State; reload: () => Promise<void> }) {
  const { w, isGM, nameOf } = useWorld();
  const act = useAction();
  const [mood, setMood] = useState('good');
  const [note, setNote] = useState('');
  const [anon, setAnon] = useState(false);
  if (isGM) {
    return (
      <div className="stack">
        <ErrorBox error={act.error} />
        {!s.checkin ? (
          <div className="card stack">
            <p>A check-in opens by itself when a session closes. You can also open one now.</p>
            <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/safety/checkin', {}); await reload(); })}>Open a check-in</button>
          </div>
        ) : (
          <div className="card stack">
            <div className="row between"><h3>{s.checkin.title}</h3><button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', '/safety/checkin'); await reload(); })}>Close it</button></div>
            <p className="muted">{s.checkinWaiting ?? 0} player{s.checkinWaiting === 1 ? '' : 's'} still to answer.</p>
            {(s.checkinAnswers ?? []).length ? s.checkinAnswers!.map((a, i) => (
              <div key={i} className="row between">
                <span><b>{a.accountId ? nameOf(a.accountId) : 'Anonymous'}</b>: {MOOD[a.mood] ?? a.mood}{a.note ? ` · “${a.note}”` : ''}</span>
              </div>
            )) : <Empty>No answers yet.</Empty>}
          </div>
        )}
      </div>
    );
  }
  if (!s.checkin) return <Empty>No check-in is open. One opens after each session.</Empty>;
  if (s.checkin.answered) return <Empty>Thanks, you answered “{s.checkin.title}”.</Empty>;
  return (
    <div className="card stack">
      <ErrorBox error={act.error} />
      <h3>{s.checkin.title}</h3>
      <div className="tabs" role="radiogroup" aria-label="How did it feel">
        {Object.entries(MOOD).map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={mood === k} className={`btn${mood === k ? ' on' : ''}`} onClick={() => setMood(k)}>{label}</button>)}
      </div>
      <textarea className="input" aria-label="Anything to add" rows={3} maxLength={1000} placeholder="Anything to add (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <Switch checked={anon} onChange={setAnon} label="Send without my name" />
      <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/safety/checkin/answer', { mood, note, anonymous: anon }); await reload(); })}>Send</button>
    </div>
  );
}

function Players({ s }: { s: State }) {
  const { nameOf } = useWorld();
  const people = s.people ?? [];
  const label = new Map(s.topics.map((t) => [t.id, t.label]));
  if (!people.length) return <Empty>No players in this world yet.</Empty>;
  return (
    <div className="stack">
      <p className="muted">{people.filter((p) => p.done).length} of {people.length} players are done. A player who joins later sees the list on this page.</p>
      {people.map((p) => (
        <div key={p.accountId} className="card stack">
          <div className="row between"><b>{nameOf(p.accountId)}</b><span className={`chip ${p.done ? 'teal' : ''}`}>{p.done ? 'Done' : 'Not yet'}</span></div>
          {p.anonymous ? <span className="muted">Anonymous: their answers count in the table summary only.</span> : (
            <>
              <div className="row wrap">
                {Object.entries(p.answers ?? {}).filter(([, l]) => l && l !== 'fine').map(([tid, l]) => <span key={tid} className={`chip ${LEVEL[l as 'veil' | 'line'].cls}`}>{LEVEL[l as 'veil' | 'line'].label}: {label.get(tid) ?? '?'}</span>)}
              </div>
              {p.note && <p>“{p.note}”</p>}
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/** On every page: while the table is paused, a dim cover for everyone (the GM resumes); during a session, a small Pause button. */
function PauseOverlay() {
  const { w, isGM } = useWorld();
  const st = useLoad<State>(() => w.call('GET', '/safety'), [w], ['safety', 'chat-session']);
  const act = useAction();
  const s = st.data?.state;
  if (!s) return null;
  if (s.paused) {
    return (
      <div role="alertdialog" aria-label="The table is paused" style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(5, 8, 20, 0.82)', display: 'grid', placeItems: 'center', color: '#fff', textAlign: 'center', padding: 24 }}>
        <div className="stack" style={{ maxWidth: 420 }}>
          <i className="fa-solid fa-shield-heart" style={{ fontSize: 48 }} />
          <h2>{s.kind === 'skip' ? 'Someone asked to skip this part' : 'The table is paused'}</h2>
          <p>Take a breath. Nobody needs to explain why. {isGM ? 'Check in with the table, change course if you need to, then go on.' : 'The GM will go on when everyone is ready.'}</p>
          <ErrorBox error={act.error} />
          {isGM && <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', '/safety/resume', {}))}>Go on</button>}
        </div>
      </div>
    );
  }
  if (!s.live) return null;
  return (
    <button type="button" className="btn small" title="Pause the table (nobody is told who pressed it)" aria-label="Pause the table"
      style={{ position: 'fixed', left: 12, bottom: 'calc(12px + env(safe-area-inset-bottom))', zIndex: 800, opacity: 0.75 }}
      disabled={act.busy} onClick={() => void act.run(() => w.call('POST', '/safety/pause', { kind: 'pause' }))}>
      <i className="fa-solid fa-shield-heart" /> Pause
    </button>
  );
}

const feature: WebFeature = {
  id: 'safety',
  gmRoutes: [{ path: 'safety', element: <SafetyPage /> }],
  playerRoutes: [{ path: 'safety', element: <SafetyPage /> }],
  gmNav: [{ to: 'safety' }],
  playerNav: [{ to: 'safety', label: 'Safety tools', icon: 'fa-shield-heart' }],
  overlay: PauseOverlay,
};

export default feature;
