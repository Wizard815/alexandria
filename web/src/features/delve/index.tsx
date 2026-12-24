// Delve (librarian/src/features/delve). The GM runs a dungeon crawl turn by turn: Explore, Search, Rest or Other moves
// the world clock, burns the lights and rolls the encounter die when a check is due (on the run's own random tables).
// Rooms go from unexplored to cleared and may restock; traps are built once (as Blocks or a Tree), sprung, and can join
// initiative. Players see the lights (and light their own), the rooms they found, sprung traps and the party log.
import { useState } from 'react';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Tabs, useAction } from '../../ui/index.tsx';
import { Block, BlockRow, Chip } from '../../ui/blocks.tsx';
import { NodeGraph, type GraphNode } from '../../ui/nodegraph.tsx';
import { askAssistant } from '../agent/prefill.ts';

interface Light { id: string; label: string; kind: string; owner: string | null; turnsLeft: number; lit: boolean }
interface Room { id: string; name: string; state: 'unexplored' | 'explored' | 'cleared' | 'restocked'; notes?: string }
interface Trap { id: string; name: string; roomId: string | null; found: boolean; sprung: boolean; trigger?: string; check?: string; effect: string; initiative?: number | null }
interface Run {
  id: string; name: string; place: string; depth: number; turns: number; minutes: number; status: string; nextCheckIn: number | null;
  lights: Light[]; rooms: Room[]; traps: Trap[]; log: { turn: number; kind: string; text: string; party: boolean; at: string }[];
  turnMinutes?: number; checkEvery?: number; encounterTable?: string; signTable?: string; restockDays?: number;
}
interface Data { lightKinds: Record<string, { label: string; turns: number }>; runs: Run[] }

const STATE_LABEL: Record<Room['state'], string> = { unexplored: 'Unexplored', explored: 'Explored', cleared: 'Cleared', restocked: 'Restocked' };
const clockLabel = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim());

function DelvePage() {
  const { w, isGM } = useWorld();
  const data = useLoad<Data>(() => w.call('GET', '/delve'), [w], ['delve']);
  const [making, setMaking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  if (data.error) return <div className="page"><ErrorBox error={data.error} /></div>;
  if (!data.data) return <div className="page"><Loading /></div>;
  const runs = data.data.runs;
  const current = runs.find((r) => r.id === open) ?? runs.find((r) => r.status === 'running') ?? null;
  return (
    <div className="page">
      <PageHead title="Delve" lead={isGM ? 'Run a dungeon turn by turn: ten minutes a turn, an encounter check every few turns, lights that burn down.' : 'The delve the party is in: lights, rooms and what happened.'}>
        {isGM && <button type="button" className="btn primary" onClick={() => setMaking(true)}>New delve</button>}
      </PageHead>
      {isGM && runs.length > 1 && (
        <div className="row wrap">{runs.map((r) => <button key={r.id} type="button" className={`btn small${current?.id === r.id ? ' on' : ''}`} onClick={() => setOpen(r.id)}>{r.name}{r.status !== 'running' ? ' (over)' : ''}</button>)}</div>
      )}
      {!current ? <Empty>{isGM ? 'No delve yet.' : 'The party is not in a delve.'}</Empty> : <RunView r={current} kinds={data.data.lightKinds} />}
      {making && <NewDelve onClose={() => setMaking(false)} />}
    </div>
  );
}

function RunView({ r, kinds }: { r: Run; kinds: Data['lightKinds'] }) {
  const { w, isGM, me } = useWorld();
  const act = useAction();
  const [note, setNote] = useState('');
  const [rolls, setRolls] = useState<{ turn: number; face: number; result: string; text: string }[] | null>(null);
  const [room, setRoom] = useState('');
  const [trapEdit, setTrapEdit] = useState(false);
  const turn = (action: string) => act.run(async () => { const out = await w.call<{ rolls: any[] }>('POST', `/delve/d/${r.id}/turn`, { action, note }); setRolls(out.rolls); setNote(''); });
  const running = r.status === 'running';
  return (
    <div className="stack">
      <div className="card stack">
        <div className="row between wrap">
          <div><b>{r.name}</b>{r.place && <span className="muted"> · {r.place}</span>} <Chip>Level {r.depth}</Chip></div>
          <span className="muted">{r.turns} turns · {clockLabel(r.minutes)}{isGM && r.nextCheckIn ? ` · next check in ${r.nextCheckIn}` : ''}</span>
        </div>
        {isGM && running && (
          <>
            <div className="row wrap">
              <button type="button" className="btn primary" disabled={act.busy} onClick={() => void turn('explore')}>Explore</button>
              <button type="button" className="btn" disabled={act.busy} onClick={() => void turn('search')}>Search</button>
              <button type="button" className="btn" disabled={act.busy} onClick={() => void turn('rest')}>Rest (6 turns)</button>
              <button type="button" className="btn" disabled={act.busy} onClick={() => void turn('other')}>Other</button>
              <input className="input grow" style={{ width: 'auto', flex: '1 1 200px' }} aria-label="What the party does" value={note} maxLength={300} placeholder="What the party does (optional)" onChange={(e) => setNote(e.target.value)} />
            </div>
            <div className="row wrap">
              <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(() => w.call('PATCH', `/delve/d/${r.id}`, { depth: r.depth + 1 }))}>Go down a level</button>
              {r.depth > 1 && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(() => w.call('PATCH', `/delve/d/${r.id}`, { depth: r.depth - 1 }))}>Go up</button>}
              <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/delve/d/${r.id}/end`, {}))}>Leave the delve</button>
              <span className="small muted">Encounters: {r.encounterTable} · Signs: {r.signTable} · Check every {r.checkEvery} turns</span>
            </div>
          </>
        )}
        {rolls && !!rolls.length && (
          <div className="stack" role="status">
            {rolls.map((x, i) => <span key={i} className={x.result === 'encounter' ? '' : 'muted small'}>Turn {x.turn}: rolled {x.face}{x.result === 'nothing' ? ', nothing' : `, ${x.result}: ${x.text}`}</span>)}
          </div>
        )}
        <ErrorBox error={act.error} />
      </div>

      <div className="card stack">
        <h3>Lights</h3>
        {!r.lights.length && <span className="muted">No light. It is dark.</span>}
        {r.lights.map((l) => (
          <div key={l.id} className="row between">
            <span><i className={`fa-solid ${l.lit ? 'fa-fire' : 'fa-fire-flame-simple'}`} style={{ opacity: l.lit ? 1 : 0.3 }} /> {l.label}</span>
            <div className="row">
              <span className={`small ${l.turnsLeft <= 1 && kinds[l.kind]?.turns ? 'danger' : 'muted'}`}>{kinds[l.kind]?.turns === 0 ? 'never goes out' : `${l.turnsLeft} turn${l.turnsLeft === 1 ? '' : 's'} left`}</span>
              {(isGM || l.owner === me) && running && <button type="button" className="btn small" disabled={act.busy || (!l.lit && l.turnsLeft <= 0 && kinds[l.kind]?.turns !== 0)} onClick={() => void act.run(() => w.call('PATCH', `/delve/d/${r.id}/lights/${l.id}`, { lit: !l.lit }))}>{l.lit ? 'Put out' : 'Light'}</button>}
            </div>
          </div>
        ))}
        {running && <div className="row wrap">{Object.entries(kinds).filter(([k]) => isGM || k !== 'everburning').map(([k, v]) => <button key={k} type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/delve/d/${r.id}/lights`, { kind: k }))}>+ {v.label}</button>)}</div>}
      </div>

      <div className="card stack">
        <h3>Rooms</h3>
        {!r.rooms.length && <span className="muted">{isGM ? 'Add the rooms as the party finds them, or all at once.' : 'None found yet.'}</span>}
        {r.rooms.map((rm) => (
          <div key={rm.id} className="row between wrap">
            <span>{rm.name} <Chip tone={rm.state === 'cleared' ? 'teal' : rm.state === 'restocked' ? 'red' : 'muted'}>{STATE_LABEL[rm.state]}</Chip>{isGM && rm.notes ? <span className="small muted"> · {rm.notes}</span> : ''}</span>
            {isGM && (
              <div className="row">
                <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/delve/d/${r.id}/rooms/${rm.id}/enter`, {}))}>Enter</button>
                <select className="input" style={{ width: 'auto' }} aria-label={`${rm.name}: state`} value={rm.state} onChange={(e) => void act.run(() => w.call('PATCH', `/delve/d/${r.id}/rooms/${rm.id}`, { state: e.target.value }))}>{Object.entries(STATE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              </div>
            )}
          </div>
        ))}
        {isGM && (
          <div className="row">
            <input className="input grow" style={{ width: 'auto', flex: '1 1 200px' }} aria-label="New room" value={room} maxLength={80} placeholder="Room name" onChange={(e) => setRoom(e.target.value)} />
            <button type="button" className="btn small" disabled={act.busy || !room.trim()} onClick={() => void act.run(async () => { await w.call('POST', `/delve/d/${r.id}/rooms`, { name: room }); setRoom(''); })}>Add room</button>
          </div>
        )}
      </div>

      <div className="card stack">
        <div className="row between"><h3>Traps</h3>{isGM && <button type="button" className="btn small" onClick={() => setTrapEdit(true)}>New trap</button>}</div>
        {!r.traps.length && <span className="muted">{isGM ? 'No traps.' : 'None found.'}</span>}
        {r.traps.map((t) => (
          <div key={t.id} className="row between wrap">
            <span><b>{t.name}</b>{t.sprung ? <Chip tone="red">Sprung</Chip> : t.found ? <Chip tone="teal">Found</Chip> : null} <span className="small muted">{[t.trigger, t.check, t.effect].filter(Boolean).join(' · ')}</span></span>
            {isGM && (
              <div className="row">
                {!t.found && <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('PATCH', `/delve/d/${r.id}/traps/${t.id}`, { found: true }))}>Found</button>}
                <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/delve/d/${r.id}/traps/${t.id}/spring`, {}))}>Spring</button>
                {t.initiative != null && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', '/live/combatants', { name: t.name, initiative: t.initiative }))}>Add to initiative ({t.initiative})</button>}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="card stack">
        <h3>What happened</h3>
        {[...r.log].reverse().slice(0, 30).map((l, i) => <div key={i} className={`small ${l.party ? '' : 'muted'}`}>Turn {l.turn}: {l.text}{isGM && !l.party ? ' (GM only)' : ''}</div>)}
      </div>
      {trapEdit && <TrapEditor run={r} onClose={() => setTrapEdit(false)} />}
    </div>
  );
}

function TrapEditor({ run, onClose }: { run: Run; onClose: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [view, setView] = useState<'blocks' | 'tree'>('tree');
  const [t, setT] = useState({ name: '', trigger: '', check: '', effect: '', initiative: '', roomId: '' });
  const [sel, setSel] = useState<string | null>('trig');
  const nodes: GraphNode[] = [
    { id: 'trig', title: t.name || 'Trap', body: t.trigger || 'What sets it off', tone: 'gold', icon: 'fa-hand-pointer', ports: [{ key: 'then', label: 'Then', to: 'check' }] },
    { id: 'check', title: 'Check', body: t.check || 'A save or check, e.g. DEX save DC 13', tone: 'teal', icon: 'fa-dice-d20', ports: [{ key: 'fail', label: 'On a fail', to: 'eff' }, ...(t.initiative ? [{ key: 'init', label: `Acts on ${t.initiative}`, to: 'init' }] : [])] },
    { id: 'eff', title: 'Effect', body: t.effect || 'What it does', tone: 'red', icon: 'fa-burst', ports: [] },
    ...(t.initiative ? [{ id: 'init', title: 'In initiative', body: `Every round on ${t.initiative}`, tone: 'purple' as GraphNode['tone'], icon: 'fa-hourglass', ports: [] }] : []),
  ];
  const parts = {
    trig: <Block tone="gold" icon="fa-hand-pointer"><BlockRow><span>When</span><input className="input blk-grow" aria-label="Trigger" value={t.trigger} maxLength={300} placeholder="someone steps on the third flagstone" onChange={(e) => setT({ ...t, trigger: e.target.value })} style={{ flex: 1 }} /></BlockRow></Block>,
    check: <Block tone="teal" icon="fa-dice-d20"><BlockRow><span>Check</span><input className="input blk-grow" aria-label="Check" value={t.check} maxLength={120} placeholder="DEX save DC 13" onChange={(e) => setT({ ...t, check: e.target.value })} style={{ flex: 1 }} /></BlockRow></Block>,
    eff: <Block tone="red" icon="fa-burst"><BlockRow><span>On a fail</span><input className="input blk-grow" aria-label="Effect" value={t.effect} maxLength={500} placeholder="2d10 slashing, half on a success" onChange={(e) => setT({ ...t, effect: e.target.value })} style={{ flex: 1 }} /></BlockRow></Block>,
    init: <Block tone="purple" icon="fa-hourglass"><BlockRow><span>Acts in initiative on</span><input className="input blk-grow" aria-label="Initiative" type="number" min={-10} max={40} value={t.initiative} placeholder="(no)" onChange={(e) => setT({ ...t, initiative: e.target.value })} style={{ width: 80 }} /></BlockRow></Block>,
  };
  const save = () => act.run(async () => { await w.call('POST', `/delve/d/${run.id}/traps`, { ...t, initiative: t.initiative === '' ? null : Number(t.initiative), roomId: t.roomId || null }); onClose(); });
  return (
    <Modal title="New trap" onClose={onClose}>
      <div className="stack">
        <Field label="Name"><input className="input" value={t.name} maxLength={80} onChange={(e) => setT({ ...t, name: e.target.value })} /></Field>
        <Tabs value={view} onChange={setView} label="Trap view" items={[['tree', 'Tree'], ['blocks', 'Blocks']]} />
        {view === 'blocks' ? (
          <div className="stack">
            {parts.trig}
            {parts.check}
            {parts.eff}
            {parts.init}
          </div>
        ) : (
          <div className="stack">
            <NodeGraph nodes={nodes} start="trig" selected={sel ?? undefined} onOpen={setSel} label={`How ${t.name || 'the trap'} works`} testid="trap-tree" />
            {sel && parts[sel as keyof typeof parts]}
            {!t.initiative && sel !== 'init' && <button type="button" className="btn ghost small" onClick={() => setSel('init')}>+ Acts in initiative</button>}
          </div>
        )}
        <Field label="In room"><select className="input" value={t.roomId} onChange={(e) => setT({ ...t, roomId: e.target.value })}><option value="">(anywhere)</option>{run.rooms.map((rm) => <option key={rm.id} value={rm.id}>{rm.name}</option>)}</select></Field>
        <ErrorBox error={act.error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={act.busy || !t.name.trim()} onClick={() => void save()}>Save</button>
          <button type="button" className="btn ghost" onClick={() => askAssistant(`Design a fair trap for ${run.name} level ${run.depth}: what sets it off, the clue that gives it away, the save and DC, the damage for the party's level, and whether it acts in initiative.`)}>Ask Minerva</button>
        </div>
      </div>
    </Modal>
  );
}

function NewDelve({ onClose }: { onClose: () => void }) {
  const { w } = useWorld();
  const tables = useLoad<{ tables: { name: string }[] }>(() => w.call('GET', '/tables'), [w], ['tables']);
  const act = useAction();
  const [d, setD] = useState({ name: '', place: '', checkEvery: 2, encounterTable: 'Delve encounters', signTable: 'Dungeon dressing', restockDays: 7 });
  const names = tables.data?.tables.map((t) => t.name) ?? [];
  return (
    <Modal title="New delve" onClose={onClose}>
      <div className="stack">
        <Field label="Name"><input className="input" value={d.name} maxLength={80} placeholder="The Sunken Crypt" onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
        <Field label="Where"><input className="input" value={d.place} maxLength={120} onChange={(e) => setD({ ...d, place: e.target.value })} /></Field>
        <div className="row wrap">
          <Field label="Encounter check every" help="turns (0: never)"><input className="input" type="number" min={0} max={12} value={d.checkEvery} onChange={(e) => setD({ ...d, checkEvery: Number(e.target.value) })} style={{ width: 70 }} /></Field>
          <Field label="Restock after" help="days"><input className="input" type="number" min={0} max={365} value={d.restockDays} onChange={(e) => setD({ ...d, restockDays: Number(e.target.value) })} style={{ width: 70 }} /></Field>
        </div>
        <div className="row wrap">
          <Field label="Encounter table" help="A 1 on the encounter die rolls here (made for you if missing)"><input className="input" list="delve-tables" value={d.encounterTable} onChange={(e) => setD({ ...d, encounterTable: e.target.value })} /></Field>
          <Field label="Sign table" help="A 2 rolls here"><input className="input" list="delve-tables" value={d.signTable} onChange={(e) => setD({ ...d, signTable: e.target.value })} /></Field>
          <datalist id="delve-tables">{names.map((n) => <option key={n} value={n} />)}</datalist>
        </div>
        <ErrorBox error={act.error} />
        <button type="button" className="btn primary" disabled={act.busy || !d.name.trim()} onClick={() => void act.run(async () => { await w.call('POST', '/delve/d', d); onClose(); })}>Enter the delve</button>
      </div>
    </Modal>
  );
}

const feature: WebFeature = {
  id: 'delve',
  gmRoutes: [{ path: 'delve', element: <DelvePage /> }],
  playerRoutes: [{ path: 'delve', element: <DelvePage /> }],
  gmNav: [{ to: 'delve' }],
  playerNav: [{ to: 'delve', label: 'Delve', icon: 'fa-dungeon' }],
};

export default feature;
