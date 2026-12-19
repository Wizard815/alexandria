// Quest Log and Job Board (librarian/src/features/quests). Open quests with their steps (some hidden until the GM
// reveals them), jobs on each town's board that players vote to take or pass, quests only heard of, and finished ones.
// The GM builds a quest's steps as Blocks or sees them as a Tree, asks Minerva to draft quests from the last recap,
// moves quests on, and pays the coin reward into the party purse on Done.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Tabs, VisChip, VisibilityPicker, useAction } from '../../ui/index.tsx';
import { Block, BlockRow, Chip } from '../../ui/blocks.tsx';
import { NodeGraph, type GraphNode } from '../../ui/nodegraph.tsx';
import { askAssistant } from '../agent/prefill.ts';

type Status = 'rumoured' | 'posted' | 'active' | 'done' | 'failed' | 'dropped';
interface Step { id: string; text: string; done: boolean; hidden: boolean }
interface Quest {
  id: string; title: string; summary: string; giver: string; giverId?: string | null; giverFaction?: { id: string; name: string } | null; standingBy?: number; place: string; status: Status; visibility: string;
  reward: { cp: number; text: string; label: string }; paid: boolean; deadline: { minutes: number; left: number | null } | null;
  steps: Step[]; hiddenSteps?: number; votes: { take: number; pass: number; mine: string; who?: { account_id: string; vote: string }[] };
  gmNotes?: string; log?: { accountId: string | null; kind: string; text: string; at: string }[];
}
interface Draft { id?: string; title: string; summary: string; giverId: string; giverName: string; place: string; status: Status; visibility: string; gp: string; rewardText: string; deadlineDays: string; steps: { id?: string; text: string; hidden: boolean; done?: boolean }[]; gmNotes: string; factionId: string; standingBy: number }

const STATUS_LABEL: Record<Status, string> = { rumoured: 'Heard of', posted: 'On the job board', active: 'Open', done: 'Done', failed: 'Failed', dropped: 'Dropped' };
const STATUS_TONE: Record<Status, string> = { rumoured: '', posted: 'amber', active: 'teal', done: 'teal', failed: 'red', dropped: '' };
const blank = (): Draft => ({ title: '', summary: '', giverId: '', giverName: '', place: '', status: 'active', visibility: 'party', gp: '', rewardText: '', deadlineDays: '', steps: [{ text: '', hidden: false }], gmNotes: '', factionId: '', standingBy: 1 });
const leftLabel = (m: number) => (m < 0 ? 'overdue' : m < 60 ? `${m} min left` : m < 24 * 60 ? `${Math.round(m / 60)} h left` : `${Math.round(m / (24 * 60))} days left`);

function QuestsPage() {
  const { w, isGM } = useWorld();
  const list = useLoad<{ quests: Quest[]; here: string; boards: string[] }>(() => w.call('GET', '/quests'), [w], ['quests']);
  const [tab, setTab] = useState<'open' | 'board' | 'heard' | 'finished'>('open');
  const [editing, setEditing] = useState<Draft | null>(null);
  if (list.error) return <div className="page"><ErrorBox error={list.error} /></div>;
  if (!list.data) return <div className="page"><Loading /></div>;
  const qs = list.data.quests;
  const pick: Record<typeof tab, Status[]> = { open: ['active'], board: ['posted'], heard: ['rumoured'], finished: ['done', 'failed', 'dropped'] };
  const shown = qs.filter((q) => pick[tab].includes(q.status));
  const count = (k: typeof tab) => qs.filter((q) => pick[k].includes(q.status)).length;
  const edit = async (id: string) => {
    const q = await w.call<Quest>('GET', `/quests/q/${id}`);
    setEditing({ id: q.id, title: q.title, summary: q.summary, giverId: q.giverId ?? '', giverName: q.giverId ? '' : q.giver, place: q.place, status: q.status, visibility: q.visibility, gp: q.reward.cp ? String(q.reward.cp / 100) : '', rewardText: q.reward.text, deadlineDays: '', steps: q.steps.map((s) => ({ ...s })), gmNotes: q.gmNotes ?? '', factionId: q.giverFaction?.id ?? '', standingBy: q.standingBy ?? 1 });
  };
  return (
    <div className="page">
      <PageHead title="Quests" lead={isGM ? 'The party’s quests, the job boards in each town, and leads they have only heard of.' : 'What the party is working on, the jobs on offer, and what you have heard of.'}>
        {isGM && (
          <>
            <button type="button" className="btn primary" onClick={() => setEditing(blank())}>New quest</button>
            <button type="button" className="btn ghost" onClick={() => askAssistant('Read the last session recap and draft the quests and leads it opened (make_quest, status rumoured or active, with steps). Ask me before you add more than three.')}>Draft from the last recap</button>
          </>
        )}
      </PageHead>
      {list.data.here && <p className="muted"><i className="fa-solid fa-location-dot" /> The party is at <b>{list.data.here}</b>.</p>}
      <Tabs label="Quests" value={tab} onChange={setTab} items={[['open', `Open (${count('open')})`], ['board', `Job board (${count('board')})`], ['heard', `Heard of (${count('heard')})`], ['finished', `Finished (${count('finished')})`]]} />
      {!shown.length && <Empty>{tab === 'board' ? 'No jobs posted.' : tab === 'heard' ? 'No leads yet.' : tab === 'finished' ? 'Nothing finished yet.' : 'No open quests.'}</Empty>}
      {tab === 'board'
        ? Object.entries(shown.reduce<Record<string, Quest[]>>((m, q) => { (m[q.place || 'Anywhere'] ??= []).push(q); return m; }, {}))
          .sort(([a], [b]) => (a === list.data!.here ? -1 : b === list.data!.here ? 1 : a.localeCompare(b)))
          .map(([place, jobs]) => (
            <div key={place} className="stack">
              <h3>{place}{place === list.data!.here ? ' (here)' : ''}</h3>
              {jobs.map((q) => <QuestCard key={q.id} q={q} onEdit={() => void edit(q.id)} />)}
            </div>
          ))
        : shown.map((q) => <QuestCard key={q.id} q={q} onEdit={() => void edit(q.id)} />)}
      {editing && <Editor draft={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function QuestCard({ q, onEdit }: { q: Quest; onEdit: () => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<Quest | null>(null);
  const [note, setNote] = useState('');
  const call = (path: string, body: object) => act.run(async () => { const out = await w.call<Quest>('POST', `/quests/q/${q.id}${path}`, body); if (open) setFull(out); });
  const toggle = async () => { if (!open) setFull(await w.call<Quest>('GET', `/quests/q/${q.id}`)); setOpen(!open); };
  return (
    <div className="card stack" data-testid="quest-card">
      <div className="row between wrap">
        <div><strong>{q.title}</strong> <span className={`chip ${STATUS_TONE[q.status]}`}>{STATUS_LABEL[q.status]}</span> {isGM && <VisChip v={q.visibility} />}</div>
        <div className="row">
          {q.deadline?.left !== null && q.deadline && OPEN(q.status) && <Chip tone={q.deadline.left < 24 * 60 ? 'red' : 'muted'} icon="fa-hourglass-half">{leftLabel(q.deadline.left)}</Chip>}
          {q.reward.label && <Chip icon="fa-coins">{q.reward.label}{q.paid ? ' (paid)' : ''}</Chip>}
        </div>
      </div>
      {(q.giver || q.place) && <span className="muted">{q.giver && <>From <b>{q.giver}</b></>}{q.giver && q.place ? ' · ' : ''}{q.place && <>at {q.place}</>}</span>}
      {q.giverFaction && <span className="small muted"><i className="fa-solid fa-chess-rook" /> For {q.giverFaction.name}</span>}
      {q.summary && <p>{q.summary}</p>}
      {!!q.steps.length && (
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {q.steps.map((s) => (
            <li key={s.id} className="row">
              {isGM
                ? <input type="checkbox" aria-label={`Done: ${s.text}`} checked={s.done} onChange={(e) => void call('/step', { stepId: s.id, done: e.target.checked })} />
                : <i className={`fa-regular ${s.done ? 'fa-square-check' : 'fa-square'}`} aria-label={s.done ? 'done' : 'not done'} />}
              <span style={{ textDecoration: s.done ? 'line-through' : undefined, opacity: s.hidden ? 0.6 : 1 }}>{s.text}</span>
              {isGM && <button type="button" className="btn ghost small" aria-label={s.hidden ? `Show to players: ${s.text}` : `Hide from players: ${s.text}`} title={s.hidden ? 'Hidden from players: tap to reveal' : 'Players see this'} onClick={() => void call('/step', { stepId: s.id, hidden: !s.hidden })}><i className={`fa-solid ${s.hidden ? 'fa-eye-slash' : 'fa-eye'}`} /></button>}
              {isGM && !s.done && <StepChallenge questId={q.id} stepId={s.id} text={s.text} />}
            </li>
          ))}
        </ul>
      )}
      {!isGM && !!q.hiddenSteps && <span className="muted">There is more to this than you know yet.</span>}
      {q.status === 'posted' && (
        <div className="row wrap">
          <span className="muted">{q.votes.take} want to take it, {q.votes.pass} would pass.</span>
          {!isGM && (['take', 'pass'] as const).map((v) => (
            <button key={v} type="button" className={`btn small${q.votes.mine === v ? ' on' : ''}`} disabled={act.busy} onClick={() => void call('/vote', { vote: q.votes.mine === v ? '' : v })}>{v === 'take' ? 'Take it' : 'Pass'}</button>
          ))}
        </div>
      )}
      <ErrorBox error={act.error} />
      <div className="row wrap">
        {isGM && q.status === 'posted' && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void call('/status', { status: 'active' })}>Take it for the party</button>}
        {isGM && q.status === 'rumoured' && <button type="button" className="btn small" disabled={act.busy} onClick={() => void call('/status', { status: 'active' })}>The party takes it on</button>}
        {isGM && q.status === 'active' && (
          <>
            <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void call('/status', { status: 'done', pay: true })}>Done{q.reward.cp && !q.paid ? ' and pay the reward' : ''}</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void call('/status', { status: 'failed' })}>Failed</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void call('/status', { status: 'dropped' })}>Dropped</button>
          </>
        )}
        {isGM && !OPEN(q.status) && <button type="button" className="btn small" disabled={act.busy} onClick={() => void call('/status', { status: 'active' })}>Open it again</button>}
        {isGM && <button type="button" className="btn small ghost" onClick={onEdit}>Edit</button>}
        <button type="button" className="btn small ghost" aria-expanded={open} onClick={() => void toggle()}>{open ? 'Hide the log' : 'Log and notes'}</button>
      </div>
      {open && full && (
        <div className="stack">
          {full.log?.map((l, i) => <div key={i} className="muted"><span>{new Date(l.at).toLocaleDateString()}</span> · {l.kind === 'note' ? <i>{l.text}</i> : l.text}</div>)}
          {isGM && full.gmNotes && <p><b>GM notes:</b> {full.gmNotes}</p>}
          <div className="row">
            <input className="input grow" style={{ width: 'auto', flex: '1 1 200px' }} aria-label="Add a note" value={note} maxLength={500} placeholder={isGM ? 'A note' : 'A note (you and the GM see it)'} onChange={(e) => setNote(e.target.value)} />
            <button type="button" className="btn small" disabled={act.busy || !note.trim()} onClick={() => void act.run(async () => { setFull(await w.call<Quest>('POST', `/quests/q/${q.id}/note`, { text: note })); setNote(''); })}>Add</button>
          </div>
        </div>
      )}
    </div>
  );
}
const OPEN = (s: Status) => s === 'active' || s === 'posted' || s === 'rumoured';

function Editor({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const { w } = useWorld();
  const people = useLoad<{ id: string; name: string }[]>(() => w.call('GET', '/people'), [w], ['person']);
  const factions = useLoad<{ factions: { id: string; name: string }[] } | null>(() => w.call<{ factions: { id: string; name: string }[] }>('GET', '/factions').catch(() => null), [w], ['factions']);
  const [d, setD] = useState(draft);
  const [view, setView] = useState<'blocks' | 'tree'>('tree');
  const act = useAction();
  const setStep = (i: number, p: Partial<Draft['steps'][number]>) => setD({ ...d, steps: d.steps.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const steps = d.steps;
  const [sel, setSel] = useState<string | null>(null);
  const insertAfter = (i: number) => { const next = [...d.steps]; next.splice(i + 1, 0, { text: '', hidden: false }); setD({ ...d, steps: next }); setSel(`s${i + 1}`); };
  const nodes: GraphNode[] = [
    { id: 'q', title: d.title || 'This quest', body: [d.giverId ? people.data?.find((p) => p.id === d.giverId)?.name : d.giverName, d.place].filter(Boolean).join(' · ') || undefined, tone: 'gold', icon: 'fa-scroll', ports: [{ key: 'first', label: 'First step', to: steps.length ? 's0' : null }] },
    ...steps.map((s, i) => ({ id: `s${i}`, title: `Step ${i + 1}`, body: s.text.slice(0, 60) || '(new step)', tone: (s.hidden ? 'red' : 'teal') as GraphNode['tone'], icon: s.hidden ? 'fa-eye-slash' : 'fa-shoe-prints', ports: [{ key: 'next', label: i === steps.length - 1 ? 'Reward' : 'Then', to: i === steps.length - 1 ? 'r' : `s${i + 1}` }] })),
    { id: 'r', title: 'Reward', body: [d.gp ? `${d.gp} gp` : '', d.rewardText].filter(Boolean).join(' + ') || 'None set', tone: 'gold', icon: 'fa-coins', ports: [] },
  ];
  const stepBlock = (s: Draft['steps'][number], i: number) => (
    <Block key={i} edit tone={s.hidden ? 'red' : 'teal'} icon={s.hidden ? 'fa-eye-slash' : 'fa-shoe-prints'} onRemove={() => setD({ ...d, steps: d.steps.filter((_, j) => j !== i) })} removeLabel={`Remove step ${i + 1}`}>
      <BlockRow>
        <input className="input grow" aria-label={`Step ${i + 1}`} placeholder="What the party has to do" value={s.text} maxLength={300} onChange={(e) => setStep(i, { text: e.target.value })} style={{ flex: 1 }} />
        <label className="row"><input type="checkbox" checked={s.hidden} onChange={(e) => setStep(i, { hidden: e.target.checked })} /> Hidden</label>
      </BlockRow>
    </Block>
  );
  const save = () => act.run(async () => {
    const body: any = {
      title: d.title, summary: d.summary, giverId: d.giverId || null, giverName: d.giverId ? '' : d.giverName, placeLabel: d.place, visibility: d.visibility,
      rewardCp: Math.round(Number(d.gp || 0) * 100), rewardText: d.rewardText, steps: steps.filter((s) => s.text.trim()).map((s) => ({ id: s.id, text: s.text, hidden: s.hidden, done: s.done })), gmNotes: d.gmNotes, giverFactionId: d.factionId || null, standingBy: d.standingBy,
      ...(d.deadlineDays !== '' ? { deadlineDays: Number(d.deadlineDays) } : {}),
    };
    if (d.id) await w.call('PATCH', `/quests/q/${d.id}`, body);
    else await w.call('POST', '/quests/q', { ...body, status: d.status });
    onClose();
  });
  const remove = () => act.run(async () => { if (d.id) await w.call('DELETE', `/quests/q/${d.id}`); onClose(); });
  return (
    <Modal title={d.id ? 'Edit quest' : 'New quest'} onClose={onClose}>
      <div className="stack">
        <Field label="Title"><input className="input" value={d.title} maxLength={120} onChange={(e) => setD({ ...d, title: e.target.value })} /></Field>
        <Field label="What it is about"><textarea className="input" rows={2} maxLength={2000} value={d.summary} onChange={(e) => setD({ ...d, summary: e.target.value })} /></Field>
        <div className="row wrap">
          <Field label="Given by">
            <select className="input" value={d.giverId} onChange={(e) => setD({ ...d, giverId: e.target.value })}>
              <option value="">(someone not in People)</option>
              {people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          {!d.giverId && <Field label="Their name"><input className="input" value={d.giverName} maxLength={80} onChange={(e) => setD({ ...d, giverName: e.target.value })} /></Field>}
          {factions.data && (
            <Field label="For a faction">
              <select className="input" value={d.factionId} onChange={(e) => setD({ ...d, factionId: e.target.value })}>
                <option value="">(none)</option>
                {factions.data.factions.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </Field>
          )}
          {(d.giverId || d.factionId) && (
            <Field label="Standing when it ends" help="Done raises it, failed or dropped lowers it">
              <select className="input" value={d.standingBy} onChange={(e) => setD({ ...d, standingBy: Number(e.target.value) })}>
                <option value={0}>No change</option><option value={1}>±1</option><option value={2}>±2</option><option value={3}>±3</option>
              </select>
            </Field>
          )}
          <Field label="Place" help="A town has a job board for its posted jobs"><input className="input" value={d.place} maxLength={120} onChange={(e) => setD({ ...d, place: e.target.value })} /></Field>
        </div>
        <div className="row wrap">
          {!d.id && <Field label="Starts as"><select className="input" value={d.status} onChange={(e) => setD({ ...d, status: e.target.value as Status })}>{(['active', 'posted', 'rumoured'] as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></Field>}
          <Field label="Reward (gp)"><input className="input" type="number" min={0} step="0.01" value={d.gp} onChange={(e) => setD({ ...d, gp: e.target.value })} /></Field>
          <Field label="Other reward"><input className="input" value={d.rewardText} maxLength={300} placeholder="a favour, a map…" onChange={(e) => setD({ ...d, rewardText: e.target.value })} /></Field>
          <Field label="Deadline" help={d.id ? 'Days from now; empty keeps it' : 'Days from now on the world clock'}><input className="input" type="number" min={0} step="0.5" value={d.deadlineDays} onChange={(e) => setD({ ...d, deadlineDays: e.target.value })} /></Field>
        </div>
        <Field label="Who can see it"><VisibilityPicker value={d.visibility} onChange={(v) => setD({ ...d, visibility: v })} /></Field>
        <Tabs value={view} onChange={setView} label="Steps view" items={[['tree', 'Tree'], ['blocks', 'Blocks']]} />
        {view === 'blocks' ? (
          <div className="stack">
            {d.steps.map((s, i) => stepBlock(s, i))}
            <button type="button" className="btn ghost small" onClick={() => setD({ ...d, steps: [...d.steps, { text: '', hidden: false }] })}>+ Step</button>
          </div>
        ) : (
          <div className="stack">
            <p className="small muted" style={{ margin: 0 }}>Tap a step to change it; drag from "Then" or "First step" to add a step there.</p>
            <NodeGraph nodes={nodes} start="q" selected={sel} onOpen={setSel} onNew={(node) => insertAfter(node === 'q' ? -1 : Number(node.slice(1)))} label={`The steps of ${d.title || 'this quest'}`} testid="quest-tree" />
            {sel?.startsWith('s') && d.steps[Number(sel.slice(1))] && stepBlock(d.steps[Number(sel.slice(1))], Number(sel.slice(1)))}
            {sel === 'r' && <span className="small muted">Set the reward above.</span>}
            <button type="button" className="btn ghost small" style={{ alignSelf: 'flex-start' }} onClick={() => insertAfter(d.steps.length - 1)}>+ Step</button>
          </div>
        )}
        <Field label="GM notes" help="Only you see these"><textarea className="input" rows={2} maxLength={4000} value={d.gmNotes} onChange={(e) => setD({ ...d, gmNotes: e.target.value })} /></Field>
        <ErrorBox error={act.error} />
        <div className="row between">
          <div className="row">
            <button type="button" className="btn primary" disabled={act.busy || !d.title.trim()} onClick={() => void save()}>Save</button>
            <button type="button" className="btn ghost" onClick={() => askAssistant(`Help me with the quest "${d.title}": suggest steps, a twist and a fitting reward (make_quest to add one). `)}>Ask Minerva</button>
          </div>
          {d.id && <button type="button" className="btn danger" disabled={act.busy} onClick={() => void remove()}>Delete</button>}
        </div>
      </div>
    </Modal>
  );
}

/** On the player's home page: open party quests at a glance. */
function QuestsHome() {
  const { w } = useWorld();
  const list = useLoad<{ quests: Quest[] }>(() => w.call('GET', '/quests'), [w], ['quests']);
  const open = list.data?.quests.filter((q) => q.status === 'active') ?? [];
  if (!open.length) return null;
  return (
    <div className="card stack">
      <h3><i className="fa-solid fa-scroll" /> Open quests</h3>
      {open.slice(0, 4).map((q) => <div key={q.id} className="row between"><span>{q.title}</span>{q.deadline?.left != null && <span className="muted">{leftLabel(q.deadline.left)}</span>}</div>)}
    </div>
  );
}

const feature: WebFeature = {
  id: 'quests',
  gmRoutes: [{ path: 'quests', element: <QuestsPage /> }],
  playerRoutes: [{ path: 'quests', element: <QuestsPage /> }],
  gmNav: [{ to: 'quests' }],
  playerNav: [{ to: 'quests', label: 'Quests', icon: 'fa-scroll' }],
  playerHome: [QuestsHome],
};

export default feature;

/** GM: run a quest step as a scene challenge (winning it ticks the step). Opens Scene challenges to pick a template. */
function StepChallenge({ questId, stepId, text }: { questId: string; stepId: string; text: string }) {
  const nav = useNavigate();
  return (
    <button type="button" className="btn ghost small" title="Run this step as a scene challenge: winning it ticks the step" aria-label={`Run as a challenge: ${text}`}
      onClick={() => nav(`../challenges?quest=${encodeURIComponent(questId)}&step=${encodeURIComponent(stepId)}&title=${encodeURIComponent(text.slice(0, 80))}`, { relative: 'path' })}>
      <i className="fa-solid fa-flag-checkered" />
    </button>
  );
}
