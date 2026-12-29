// Rumour Mill and Broadsheet (librarian/src/features/rumours). The GM keeps what is being said in each town and
// whether it is true; players keep the rumours they heard (asking around, or a downtime day) and read the
// broadsheet. After a session the mill suggests which rumours die out, spread or grow, and the GM approves.
// A rumour with a DC is overheard on arrival: players whose passive Perception meets it hear it when the party gets
// to its town, and see a note (OverheardNotice).
import { useEffect, useState } from 'react';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Markdown, Modal, PageHead, Tabs, useAction } from '../../ui/index.tsx';
import { Chip } from '../../ui/blocks.tsx';
import { askAssistant } from '../agent/prefill.ts';

type Truth = 'true' | 'partial' | 'false';
interface Rumour { id: string; text: string; town: string; source: string; status: string; about: { id: string; name: string } | null; truth?: Truth; truthNote?: string; heard?: string[]; questId?: string | null; dc?: number | null }
interface List { here: string; towns: string[]; rumours: Rumour[]; waiting?: number }
interface MillItem { id: string; rumourId: string; text: string; from: string; roll: number; change: 'dies' | 'spreads' | 'grows'; town: string }
interface Sheet { id: string; number: number; title: string; body: string; status: 'draft' | 'published'; publishedAt: string | null }

const TRUTH: Record<Truth, [string, 'teal' | 'gold' | 'red']> = { true: ['True', 'teal'], partial: ['Half true', 'gold'], false: ['False', 'red'] };
const CHANGE: Record<MillItem['change'], string> = { dies: 'dies out', spreads: 'spreads to', grows: 'grows in the telling' };

function RumoursPage() {
  const { w, isGM } = useWorld();
  const list = useLoad<List>(() => w.call('GET', '/rumours'), [w], ['rumours']);
  const [tab, setTab] = useState<'rumours' | 'mill' | 'sheet'>('rumours');
  const [editing, setEditing] = useState<Partial<Rumour> | null>(null);
  const [said, setSaid] = useState<string>('');
  const act = useAction();
  if (list.error) return <div className="page"><ErrorBox error={list.error} /></div>;
  if (!list.data) return <div className="page"><Loading /></div>;
  const d = list.data;
  const items: [typeof tab, string][] = isGM ? [['rumours', 'Rumours'], ['mill', `The mill${d.waiting ? ` (${d.waiting})` : ''}`], ['sheet', 'Broadsheet']] : [['rumours', 'What I heard'], ['sheet', 'Broadsheet']];
  return (
    <div className="page">
      <PageHead title="Rumours" lead={isGM ? 'What people are saying in each town, and whether it is true (only you see that).' : 'What you have heard. Not all of it is true.'}>
        {isGM && tab === 'rumours' && (
          <>
            <button type="button" className="btn primary" onClick={() => setEditing({ text: '', truth: 'true', town: d.here, source: '', dc: 12 })}>New rumour</button>
            {d.here && <button type="button" className="btn" disabled={act.busy} title="Players whose passive Perception meets a rumour's DC hear it now" onClick={() => void act.run(async () => { const out = await w.call<{ town: string; heard: { who: string; text: string }[] }>('POST', '/rumours/overhear', {}); setSaid(out.heard.length ? `Overheard in ${out.town}: ${out.heard.map((h) => `${h.who} heard “${h.text}”`).join('; ')}` : `Nobody overheard anything new in ${out.town}.`); })}>Overhear in {d.here}</button>}
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', '/rumours/seed', { count: 3 }))}>Roll 3 drafts</button>
            <button type="button" className="btn ghost" onClick={() => askAssistant(`Write three rumours going round ${d.here || 'the town the party is in'} (make_rumour, status draft): one true, one half true, one false, one aimed at a player character.`)}>Ask Minerva</button>
          </>
        )}
        {!isGM && tab === 'rumours' && (
          <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run(async () => { const out = await w.call<{ heard: Rumour | null; town: string }>('POST', '/rumours/gather', {}); setSaid(out.heard ? `You hear: “${out.heard.text}”` : `Nobody in ${out.town || 'town'} has anything new.`); })}>Ask around{d.here ? ` in ${d.here}` : ''}</button>
        )}
      </PageHead>
      <ErrorBox error={act.error} />
      {said && <div className="notice" role="status">{said}</div>}
      <Tabs label="Rumours" value={tab} onChange={setTab} items={items} />
      {tab === 'rumours' && (d.rumours.length
        ? Object.entries(d.rumours.reduce<Record<string, Rumour[]>>((m, r) => { (m[r.town || 'Anywhere'] ??= []).push(r); return m; }, {}))
          .sort(([a], [b]) => (a === d.here ? -1 : b === d.here ? 1 : a.localeCompare(b)))
          .map(([town, rs]) => (
            <div key={town} className="stack">
              <h3>{town}{town === d.here ? ' (the party is here)' : ''}</h3>
              {rs.map((r) => <RumourCard key={r.id} r={r} onEdit={() => setEditing(r)} />)}
            </div>
          ))
        : <Empty>{isGM ? 'No rumours yet.' : 'You have not heard anything yet. Ask around, or spend a downtime day gathering rumours.'}</Empty>)}
      {tab === 'mill' && isGM && <Mill />}
      {tab === 'sheet' && <Sheets />}
      {editing && <Editor r={editing} towns={d.towns} onClose={() => setEditing(null)} />}
    </div>
  );
}

function RumourCard({ r, onEdit }: { r: Rumour; onEdit: () => void }) {
  const { w, isGM, members } = useWorld();
  const act = useAction();
  const [to, setTo] = useState('party');
  return (
    <div className="card stack" data-testid="rumour-card">
      <div className="row between wrap">
        <span>“{r.text}”</span>
        <div className="row">
          {isGM && r.truth && <Chip tone={TRUTH[r.truth][1]}>{TRUTH[r.truth][0]}</Chip>}
          {isGM && r.dc != null && <Chip tone="muted" icon="fa-ear-listen">Overheard DC {r.dc}</Chip>}
          {r.status !== 'circulating' && <Chip>{r.status === 'draft' ? 'Draft' : r.status === 'spent' ? 'Died out' : 'Debunked'}</Chip>}
        </div>
      </div>
      <span className="muted small">{r.source ? `From ${r.source}` : ''}{r.source && r.about ? ' · ' : ''}{r.about ? `About ${r.about.name}` : ''}</span>
      {isGM && r.truthNote && <span className="small"><b>Really:</b> {r.truthNote}</span>}
      {isGM && (
        <div className="row wrap">
          <select className="input" style={{ width: 'auto' }} aria-label="Tell" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="party">The whole party</option>
            {members.filter((m) => m.role !== 'gm').map((m) => <option key={m.id} value={m.id}>{m.character_name || m.display_name}</option>)}
          </select>
          <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/rumours/r/${r.id}/tell`, { to }))}>Let them hear it</button>
          {!r.questId && <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/rumours/r/${r.id}/quest`, {}))}>Make it a lead</button>}
          {r.questId && <Chip tone="teal" icon="fa-scroll">In the quest log</Chip>}
          <span className="small muted">{r.heard?.includes('party') ? 'The party heard it' : r.heard?.length ? `${r.heard.length} heard it` : 'Nobody heard it yet'}</span>
          <button type="button" className="btn small ghost" onClick={onEdit}>Edit</button>
        </div>
      )}
      <ErrorBox error={act.error} />
    </div>
  );
}

function Editor({ r, towns, onClose }: { r: Partial<Rumour>; towns: string[]; onClose: () => void }) {
  const { w, members } = useWorld();
  const act = useAction();
  const [d, setD] = useState({ text: r.text ?? '', truth: (r.truth ?? 'true') as Truth, truthNote: r.truthNote ?? '', town: r.town ?? '', source: r.source ?? '', about: r.about?.id ?? '', status: r.status ?? 'circulating', dc: r.dc == null ? '' : String(r.dc) });
  const save = () => act.run(async () => {
    const body = { ...d, about: d.about || null, dc: d.dc.trim() ? Number(d.dc) : null };
    if (r.id) await w.call('PATCH', `/rumours/r/${r.id}`, body);
    else await w.call('POST', '/rumours/r', body);
    onClose();
  });
  return (
    <Modal title={r.id ? 'Edit rumour' : 'New rumour'} onClose={onClose}>
      <div className="stack">
        <Field label="What people say"><textarea className="input" rows={2} maxLength={600} value={d.text} onChange={(e) => setD({ ...d, text: e.target.value })} /></Field>
        <Field label="Is it true?">
          <div className="tabs" role="radiogroup" aria-label="Is it true">
            {(Object.keys(TRUTH) as Truth[]).map((t) => <button key={t} type="button" role="radio" aria-checked={d.truth === t} className={`btn small${d.truth === t ? ' on' : ''}`} onClick={() => setD({ ...d, truth: t })}>{TRUTH[t][0]}</button>)}
          </div>
        </Field>
        <Field label="What is really going on" help="Only you see this"><textarea className="input" rows={2} maxLength={1000} value={d.truthNote} onChange={(e) => setD({ ...d, truthNote: e.target.value })} /></Field>
        <div className="row wrap">
          <Field label="Town"><input className="input" list="rumour-towns" value={d.town} maxLength={120} onChange={(e) => setD({ ...d, town: e.target.value })} /><datalist id="rumour-towns">{towns.map((t) => <option key={t} value={t} />)}</datalist></Field>
          <Field label="Who spreads it"><input className="input" value={d.source} maxLength={120} placeholder="a dockhand, the innkeeper…" onChange={(e) => setD({ ...d, source: e.target.value })} /></Field>
        </div>
        <div className="row wrap">
          <Field label="Aimed at" help="A hook for one character: they hear it first">
            <select className="input" value={d.about} onChange={(e) => setD({ ...d, about: e.target.value })}>
              <option value="">(nobody)</option>
              {members.filter((m) => m.role !== 'gm').map((m) => <option key={m.id} value={m.id}>{m.character_name || m.display_name}</option>)}
            </select>
          </Field>
          <Field label="Overheard on arrival, DC" help="Players whose passive Perception meets this hear it when the party arrives in the town. Blank: only by asking around.">
            <input className="input" type="number" min={1} max={30} style={{ width: 90 }} value={d.dc} placeholder="(no)" onChange={(e) => setD({ ...d, dc: e.target.value })} data-testid="rumour-dc" />
          </Field>
          <Field label="State">
            <select className="input" value={d.status} onChange={(e) => setD({ ...d, status: e.target.value })}>
              <option value="draft">Draft (nobody can hear it yet)</option><option value="circulating">Going round</option><option value="spent">Died out</option><option value="debunked">Debunked</option>
            </select>
          </Field>
        </div>
        <ErrorBox error={act.error} />
        <div className="row between">
          <button type="button" className="btn primary" disabled={act.busy || !d.text.trim()} onClick={() => void save()}>Save</button>
          {r.id && <button type="button" className="btn danger" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `/rumours/r/${r.id}`); onClose(); })}>Delete</button>}
        </div>
      </div>
    </Modal>
  );
}

function Mill() {
  const { w } = useWorld();
  const mill = useLoad<MillItem[]>(() => w.call('GET', '/rumours/mill'), [w], ['rumours']);
  const act = useAction();
  return (
    <div className="stack">
      <p className="muted">After each session the mill rolls 2d6 for every rumour going round: 2 to 5 it dies out, 9 to 11 it spreads to another town, 12 it grows. Nothing changes until you approve it.</p>
      <ErrorBox error={act.error || mill.error} />
      <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} disabled={act.busy} onClick={() => void act.run(() => w.call('POST', '/rumours/mill', {}))}>Turn the mill now</button>
      {!mill.data ? <Loading /> : !mill.data.length ? <Empty>Nothing waiting.</Empty> : mill.data.map((m) => (
        <div key={m.id} className="card row between wrap">
          <span>“{m.text}” <b>{CHANGE[m.change]}{m.change === 'spreads' ? ` ${m.town}` : ''}</b> <span className="muted small">(rolled {m.roll}{m.from ? `, now in ${m.from}` : ''})</span></span>
          <div className="row">
            <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/rumours/mill/${m.id}`, { approve: true }))}>Yes</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/rumours/mill/${m.id}`, { approve: false }))}>No</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Sheets() {
  const { w, isGM } = useWorld();
  const sheets = useLoad<Sheet[]>(() => w.call('GET', '/rumours/sheets'), [w], ['rumours']);
  const [edit, setEdit] = useState<Sheet | null>(null);
  const [leak, setLeak] = useState('');
  const act = useAction();
  const publish = (s: Sheet, force = false) => act.run(async () => {
    try { await w.call('POST', `/rumours/sheets/${s.id}/publish`, { force }); setLeak(''); }
    catch (e: any) { if (/GM-only/.test(e.message ?? '')) setLeak(s.id); else throw e; }
  });
  if (!sheets.data) return <Loading />;
  return (
    <div className="stack">
      <ErrorBox error={act.error || sheets.error} />
      {isGM && <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} disabled={act.busy} onClick={() => void act.run(async () => setEdit(await w.call<Sheet>('POST', '/rumours/sheets', {})))}>New issue from the news</button>}
      {!sheets.data.length && <Empty>{isGM ? 'No issues yet.' : 'No broadsheet yet.'}</Empty>}
      {sheets.data.map((s) => (
        <div key={s.id} className="card stack">
          <div className="row between wrap"><h3>{s.title}</h3>{isGM && <Chip tone={s.status === 'published' ? 'teal' : 'muted'}>{s.status === 'published' ? 'Published' : 'Draft'}</Chip>}</div>
          <Markdown text={s.body} />
          {isGM && (
            <div className="row wrap">
              <button type="button" className="btn small ghost" onClick={() => setEdit(s)}>Edit</button>
              {s.status === 'draft' && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void publish(s)}>Publish to the party</button>}
              {leak === s.id && <span className="notice warn" role="status">This repeats words from your GM-only notes. Change it, or <button type="button" className="btn small danger" onClick={() => void publish(s, true)}>publish anyway</button></span>}
              <button type="button" className="btn small ghost" aria-label={`Delete ${s.title}`} disabled={act.busy} onClick={() => void act.run(() => w.call('DELETE', `/rumours/sheets/${s.id}`))}><i className="fa-solid fa-trash" /></button>
            </div>
          )}
        </div>
      ))}
      {edit && (
        <Modal title={`Edit ${edit.title}`} onClose={() => setEdit(null)}>
          <div className="stack">
            <Field label="Title"><input className="input" value={edit.title} maxLength={120} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
            <Field label="Text" help="Markdown: ## for a heading, - for a list"><textarea className="input" rows={14} maxLength={20000} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></Field>
            <div className="row">
              <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('PATCH', `/rumours/sheets/${edit.id}`, { title: edit.title, body: edit.body }); setEdit(null); })}>Save</button>
              <button type="button" className="btn ghost" onClick={() => askAssistant(`Rewrite this broadsheet in the voice of a town crier, keep every fact and add nothing secret:\n\n${edit.body}`)}>Ask Minerva</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** A player overheard rumours as the party arrived: a note until they close it (the rumours are on their page too). */
function OverheardNotice() {
  const { on, isGM } = useWorld();
  const [got, setGot] = useState<{ town: string; rumours: { id: string; text: string }[] } | null>(null);
  useEffect(() => (isGM ? undefined : on(['rumour-overheard'], (e) => setGot(e.data as { town: string; rumours: { id: string; text: string }[] }))), [on, isGM]);
  if (!got) return null;
  return (
    <div className="card stack tight" role="status" data-testid="rumour-overheard" style={{ position: 'fixed', top: 64, left: '50%', transform: 'translateX(-50%)', zIndex: 60, maxWidth: 420, padding: '10px 14px', borderLeft: '3px solid var(--accent)' }}>
      <div className="row between"><b className="small"><i className="fa-solid fa-ear-listen" aria-hidden="true" /> Overheard in {got.town}</b>
        <button type="button" className="btn small ghost" aria-label="Close" onClick={() => setGot(null)}><i className="fa-solid fa-xmark" /></button></div>
      {got.rumours.map((r) => <span key={r.id} className="small">“{r.text}”</span>)}
      <span className="tiny muted">Not all of it is true. It is on your Rumours page.</span>
    </div>
  );
}

const feature: WebFeature = {
  id: 'rumours',
  overlay: OverheardNotice,
  gmRoutes: [{ path: 'rumours', element: <RumoursPage /> }],
  playerRoutes: [{ path: 'rumours', element: <RumoursPage /> }],
  gmNav: [{ to: 'rumours' }],
  playerNav: [{ to: 'rumours', label: 'Rumours', icon: 'fa-comments' }],
};

export default feature;
