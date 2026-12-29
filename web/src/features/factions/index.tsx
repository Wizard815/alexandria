// Living Factions (librarian/src/features/factions). The GM's threat list: each faction's goal, progress clock,
// tier, home town and the party's standing, ticked by hand or moved by faction turns (by hand, or every week or day
// on the world clock). Players see the factions the GM showed them, their standing, and a goal once they know it.
import { useState } from 'react';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Switch, Tabs, VisChip, VisibilityPicker, useAction } from '../../ui/index.tsx';
import { Chip } from '../../ui/blocks.tsx';
import { askAssistant } from '../agent/prefill.ts';

interface Faction { id: string; name: string; about: string; town: string; tier: number; standing: number; standingLabel: string; status: string; visibility: string; goal: string; goalKnown: boolean; clock: number | null; clockSize: number | null; mode?: 'threat' | 'turns'; notes?: string }
interface Person { id: string; name: string; standing: number; standingLabel: string; note?: string; hidden?: boolean }
interface Data { cadence: 'off' | 'weekly' | 'daily'; factions: (Faction & { members?: string[] })[]; people?: Person[] }

function Clock({ filled, size, label }: { filled: number; size: number; label: string }) {
  return (
    <div className="row" role="meter" aria-label={label} aria-valuenow={filled} aria-valuemin={0} aria-valuemax={size} style={{ gap: 3 }}>
      {Array.from({ length: size }, (_, i) => <span key={i} style={{ width: 14, height: 14, borderRadius: 3, border: '1px solid var(--line, #555)', background: i < filled ? 'var(--danger, #c33)' : 'transparent' }} />)}
      <span className="small muted">{filled}/{size}</span>
    </div>
  );
}

function FactionsPage() {
  const { w, isGM } = useWorld();
  const data = useLoad<Data>(() => w.call('GET', '/factions'), [w], ['factions', 'clock']);
  const [editing, setEditing] = useState<Partial<Faction> | null>(null);
  const [moves, setMoves] = useState<{ faction: string; roll: number | null; text: string }[] | null>(null);
  const [tab, setTab] = useState<'factions' | 'people'>('factions');
  const act = useAction();
  if (data.error) return <div className="page"><ErrorBox error={data.error} /></div>;
  if (!data.data) return <div className="page"><Loading /></div>;
  const d = data.data;
  return (
    <div className="page">
      <PageHead title="Factions" lead={isGM ? 'The groups that move the world while the party is busy. Tick their clocks by hand, or let faction turns move them.' : 'The groups you know of, and where you stand with them.'}>
        {isGM && (
          <>
            <button type="button" className="btn primary" onClick={() => setEditing({ name: '', tier: 2, clockSize: 6, mode: 'threat', visibility: 'gm' })}>New faction</button>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run(async () => setMoves((await w.call<{ moves: any[] }>('POST', '/factions/turn', {})).moves))}>Run a faction turn</button>
            <select className="input" style={{ width: 'auto' }} aria-label="Faction turns on the world clock" value={d.cadence} onChange={(e) => void act.run(() => w.call('PUT', '/factions/settings', { cadence: e.target.value }))}>
              <option value="off">Turns: by hand only</option><option value="weekly">Turns: every week</option><option value="daily">Turns: every day</option>
            </select>
            <button type="button" className="btn ghost" onClick={() => askAssistant('Suggest three factions for this world (name, goal, home town, tier 1-5, clock size) that would clash with what the party is doing: ')}>Ask Minerva</button>
          </>
        )}
      </PageHead>
      <ErrorBox error={act.error} />
      {moves && (
        <div className="card stack" role="status">
          <div className="row between"><b>Faction turn</b><button type="button" className="btn small ghost" onClick={() => setMoves(null)}>Close</button></div>
          {moves.length ? moves.map((m, i) => <div key={i}><b>{m.faction}</b>{m.roll != null ? ` (rolled ${m.roll})` : ''}: {m.text}</div>) : <span className="muted">No faction is run by turns. Set a faction to “Faction turns”.</span>}
        </div>
      )}
      <Tabs label="Show" value={tab} onChange={setTab} items={[['factions', `Factions (${d.factions.length})`], ['people', `People (${(d.people ?? []).filter((p) => isGM || p.standing !== 0).length})`]]} />
      {tab === 'factions' && !d.factions.length && <Empty>{isGM ? 'No factions yet.' : 'You do not know of any factions yet.'}</Empty>}
      {tab === 'factions' && d.factions.map((f) => <FactionCard key={f.id} f={f} onEdit={() => setEditing(f)} />)}
      {tab === 'people' && <PeopleStanding people={d.people ?? []} />}
      {editing && <Editor f={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function FactionCard({ f, onEdit }: { f: Faction & { members?: string[] }; onEdit: () => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [moves, setMoves] = useState<{ kind: string; text: string; at: string; roll?: number | null }[] | null>(null);
  const post = (path: string, body: object) => act.run(() => w.call('POST', `/factions/f/${f.id}${path}`, body));
  return (
    <div className="card stack" data-testid="faction-card" style={{ opacity: f.status === 'active' ? 1 : 0.7 }}>
      <div className="row between wrap">
        <div><b>{f.name}</b> <span className="muted small">Tier {f.tier}{f.town ? ` · ${f.town}` : ''}</span> {f.status !== 'active' && <Chip tone={f.status === 'done' ? 'red' : 'muted'}>{f.status === 'done' ? 'Goal reached' : 'Broken'}</Chip>} {isGM && <VisChip v={f.visibility} />}</div>
        <Chip tone={f.standing > 0 ? 'teal' : f.standing < 0 ? 'red' : 'muted'}>{f.standingLabel}</Chip>
      </div>
      {f.about && <p>{f.about}</p>}
      {f.goal && <span><b>Goal:</b> {f.goal}{isGM && !f.goalKnown ? <span className="muted small"> (the party does not know)</span> : ''}</span>}
      {!!f.members?.length && <span className="small"><i className="fa-solid fa-users" /> <b>Members:</b> {f.members.join(', ')}</span>}
      {f.clock !== null && f.clockSize !== null && <Clock filled={f.clock} size={f.clockSize} label={`${f.name}: progress`} />}
      {isGM && (
        <div className="row wrap">
          <button type="button" className="btn small" disabled={act.busy} onClick={() => void post('/tick', { by: 1 })}>+1</button>
          <button type="button" className="btn small" disabled={act.busy} onClick={() => void post('/tick', { by: -1 })}>−1</button>
          <span className="small muted">Standing</span>
          <button type="button" className="btn small" aria-label="Standing better" disabled={act.busy} onClick={() => void post('/standing', { by: 1 })}><i className="fa-solid fa-arrow-up" /></button>
          <button type="button" className="btn small" aria-label="Standing worse" disabled={act.busy} onClick={() => void post('/standing', { by: -1 })}><i className="fa-solid fa-arrow-down" /></button>
          <Chip>{f.mode === 'turns' ? 'Faction turns' : 'Threat list'}</Chip>
          <button type="button" className="btn small ghost" onClick={onEdit}>Edit</button>
        </div>
      )}
      {isGM && f.notes && <span className="small"><b>Notes:</b> {f.notes}</span>}
      <ErrorBox error={act.error} />
      <button type="button" className="btn small ghost" style={{ alignSelf: 'flex-start' }} onClick={() => void (moves ? setMoves(null) : w.call<any>('GET', `/factions/f/${f.id}/moves`).then(setMoves))}>{moves ? 'Hide what they did' : 'What they did'}</button>
      {moves && (moves.length ? moves.map((m, i) => <div key={i} className="small muted">{new Date(m.at).toLocaleDateString()} · {m.text}{m.roll != null ? ` (rolled ${m.roll})` : ''}</div>) : <span className="small muted">Nothing yet.</span>)}
    </div>
  );
}

/** How each person sees the party (-3 hostile to +3 allied). Players see the people they know who feel some way about them. */
function PeopleStanding({ people }: { people: Person[] }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [q, setQ] = useState('');
  const shown = people.filter((p) => (isGM || p.standing !== 0) && (!q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())));
  const move = (p: Person, by: number) => act.run(() => w.call('POST', `/factions/people/${p.id}/standing`, { by }));
  const hide = (p: Person) => act.run(() => w.call('POST', `/factions/people/${p.id}/standing`, { by: 0, hidden: !p.hidden }));
  return (
    <div className="card stack">
      <p className="small muted" style={{ margin: 0 }}>{isGM ? 'How each person sees the party. Finishing a quest they gave moves it too. The eye hides one person\'s standing from the players. Members of a faction come from Relations (member_of on their page).' : 'People who feel some way about the party.'}</p>
      {people.length > 8 && <input className="input" type="search" placeholder="Find a person" aria-label="Find a person" value={q} onChange={(e) => setQ(e.target.value)} />}
      {!shown.length && <Empty>{isGM ? 'No people yet. Add them on the People page.' : 'Nobody has strong feelings about you yet.'}</Empty>}
      {shown.map((p) => (
        <div key={p.id} className="row between wrap" data-testid="person-standing">
          <span><b>{p.name}</b>{isGM && p.note ? <span className="small muted"> · last: {p.note}</span> : null}</span>
          <span className="row">
            <Chip tone={p.standing > 0 ? 'teal' : p.standing < 0 ? 'red' : 'muted'}>{p.standingLabel}</Chip>
            {isGM && p.hidden && <Chip tone="muted">Hidden from players</Chip>}
            {isGM && <>
              <button type="button" className={`btn small${p.hidden ? '' : ' ghost'}`} aria-pressed={!!p.hidden} aria-label={`${p.name}: ${p.hidden ? 'show standing to players' : 'hide standing from players'}`} title={p.hidden ? 'Players can\'t see this. Tap to show it.' : 'Hide from players'} disabled={act.busy} onClick={() => void hide(p)}><i className={`fa-solid ${p.hidden ? 'fa-eye-slash' : 'fa-eye'}`} /></button>
              <button type="button" className="btn small" aria-label={`${p.name}: standing better`} disabled={act.busy || p.standing >= 3} onClick={() => void move(p, 1)}><i className="fa-solid fa-arrow-up" /></button>
              <button type="button" className="btn small" aria-label={`${p.name}: standing worse`} disabled={act.busy || p.standing <= -3} onClick={() => void move(p, -1)}><i className="fa-solid fa-arrow-down" /></button>
            </>}
          </span>
        </div>
      ))}
      <ErrorBox error={act.error} />
    </div>
  );
}

function Editor({ f, onClose }: { f: Partial<Faction>; onClose: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [d, setD] = useState({ name: f.name ?? '', about: f.about ?? '', goal: f.goal ?? '', goalKnown: !!f.goalKnown, town: f.town ?? '', tier: f.tier ?? 2, clockSize: f.clockSize ?? 6, mode: f.mode ?? 'threat', visibility: f.visibility ?? 'gm', notes: f.notes ?? '', status: f.status ?? 'active' });
  const save = () => act.run(async () => {
    if (f.id) await w.call('PATCH', `/factions/f/${f.id}`, d);
    else await w.call('POST', '/factions/f', d);
    onClose();
  });
  return (
    <Modal title={f.id ? `Edit ${f.name}` : 'New faction'} onClose={onClose}>
      <div className="stack">
        <Field label="Name"><input className="input" value={d.name} maxLength={80} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
        <Field label="Who they are"><textarea className="input" rows={2} maxLength={1000} value={d.about} onChange={(e) => setD({ ...d, about: e.target.value })} /></Field>
        <Field label="Their goal"><input className="input" value={d.goal} maxLength={300} placeholder="Take the harbour, wake the old god…" onChange={(e) => setD({ ...d, goal: e.target.value })} /></Field>
        <div className="row wrap">
          <Field label="Home town" help="Their rumours and jobs show up here"><input className="input" value={d.town} maxLength={120} onChange={(e) => setD({ ...d, town: e.target.value })} /></Field>
          <Field label="Tier" help="1 a gang, 5 an empire"><select className="input" value={d.tier} onChange={(e) => setD({ ...d, tier: Number(e.target.value) })}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>
          <Field label="Clock" help="Steps to their goal"><select className="input" value={d.clockSize} onChange={(e) => setD({ ...d, clockSize: Number(e.target.value) })}>{[4, 6, 8, 10, 12].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>
        </div>
        <Field label="How they move">
          <div className="tabs" role="radiogroup" aria-label="How they move">
            <button type="button" role="radio" aria-checked={d.mode === 'threat'} className={`btn small${d.mode === 'threat' ? ' on' : ''}`} onClick={() => setD({ ...d, mode: 'threat' })}>Threat list (you tick it)</button>
            <button type="button" role="radio" aria-checked={d.mode === 'turns'} className={`btn small${d.mode === 'turns' ? ' on' : ''}`} onClick={() => setD({ ...d, mode: 'turns' })}>Faction turns (the dice move it)</button>
          </div>
        </Field>
        <Field label="Does the party know of them?"><VisibilityPicker value={d.visibility} onChange={(v) => setD({ ...d, visibility: v })} labels={{ gm: 'Not yet', party: 'Yes' }} /></Field>
        <Switch checked={d.goalKnown} onChange={(v) => setD({ ...d, goalKnown: v })} label="The party knows their goal (they see the clock too)" />
        {f.id && (
          <Field label="State"><select className="input" value={d.status} onChange={(e) => setD({ ...d, status: e.target.value })}><option value="active">Active</option><option value="done">Goal reached</option><option value="broken">Broken</option></select></Field>
        )}
        <Field label="GM notes"><textarea className="input" rows={2} maxLength={4000} value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} /></Field>
        <ErrorBox error={act.error} />
        <div className="row between">
          <button type="button" className="btn primary" disabled={act.busy || !d.name.trim()} onClick={() => void save()}>Save</button>
          {f.id && <button type="button" className="btn danger" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `/factions/f/${f.id}`); onClose(); })}>Delete</button>}
        </div>
      </div>
    </Modal>
  );
}

const feature: WebFeature = {
  id: 'factions',
  gmRoutes: [{ path: 'factions', element: <FactionsPage /> }],
  playerRoutes: [{ path: 'factions', element: <FactionsPage /> }],
  gmNav: [{ to: 'factions' }],
  playerNav: [{ to: 'factions', label: 'Factions', icon: 'fa-chess-rook' }],
};

export default feature;
