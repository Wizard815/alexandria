// New spells, for a player: spell picks (a free spell of their choice up to a level cap, or the next open one on
// their tree), importing spells (from the Character module, a pasted list or a handwritten page), removing one,
// and their requests to the Game Master. Server: librarian/src/features/spells/changes.ts.
import { useMemo, useState } from 'react';
import { Empty, ErrorBox, Field, Loading, useAction, useToast } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { hasFeature } from '../registry.ts';
import { levelText, loose } from './shared.tsx';

export interface Gain {
  picks: { on: boolean; spells: Budget; cantrips: Budget; cap: number; from: 'any' | 'tree'; mode: 'learn' | 'study'; headStart: number; approval: 'auto' | 'gm' };
  grants: { id: string; type: 'unlock' | 'study'; cap: number; from: 'any' | 'tree'; note: string; options: Option[] }[];
  studies: { limit: number | null; open: number; how: string; full: boolean };
  edits: 'off' | 'approve' | 'trial' | 'free';
  rights: { freeEdit: boolean; bonusPicks: number; bonusCantrips: number };
  world: { edits: 'off' | 'approve' | 'trial' | 'free' };
  options: Option[];
}
const capText = (n: number) => (n === 0 ? 'cantrips' : `level ${n} spells`);
type Option = { id: string; name: string; level: number; school: string };
interface Budget { total: number; used: number; pending: number; left: number }
export interface ChangeView {
  id: string; accountId: string; kind: 'pick' | 'import' | 'edit'; source: string; status: string; note: string; reason: string; at: string;
  spells: { id: string; name: string; level: number; op: 'add' | 'remove'; done?: boolean }[]; unmatched: string[]; applied?: boolean;
}
interface Preview { matched: { written: string; close: boolean; known: boolean; id: string; name: string; level: number; school: string }[]; unmatched: string[]; edits: string }

export const SOURCE_NAMES: Record<string, string> = { sheet: 'Character module', list: 'Pasted list', paper: 'Handwritten page', manual: 'Edit', pick: 'Spell pick' };
const EVENTS = ['spells-change', 'spells-char', 'spells-study', 'settings'];

export default function GainTab({ known }: { known: { id: string; name: string; level: number }[] }) {
  const { w } = useWorld();
  const gain = useLoad<Gain>(() => w.call('GET', '/spells/gain'), [w], EVENTS);
  const mine = useLoad<{ changes: ChangeView[] }>(() => w.call('GET', '/spells/changes'), [w], EVENTS);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const g = gain.data;
  const reload = async () => { await Promise.all([gain.reload(), mine.reload()]); };
  if (gain.loading && !g) return <Loading />;
  if (!g) return <ErrorBox error={gain.error} />;
  const nothing = !g.picks.on && g.edits === 'off' && g.grants.length === 0;
  return (
    <div className="stack">
      <ErrorBox error={gain.error ?? act.error} />
      {nothing && <Empty>New spells come from studying them on the Spell tree, or from the Game Master.</Empty>}
      {g.studies.limit !== null && <p className="tiny muted" aria-label="Studies at once">Studying {g.studies.open} of {g.studies.limit} spells you can study at once ({g.studies.how}).</p>}
      {g.grants.map((gr) => <GrantCard key={gr.id} gr={gr} act={act} toast={toast} onDone={reload} />)}
      {g.picks.on && <Picks g={g} act={act} toast={toast} onDone={reload} />}
      {g.edits !== 'off' && <Import g={g} act={act} toast={toast} onDone={reload} />}
      {g.edits !== 'off' && known.length > 0 && <Remove g={g} known={known} act={act} toast={toast} onDone={reload} />}
      <Requests list={mine.data?.changes ?? []} act={act} onDone={reload} />
      {toastNode}
    </div>
  );
}

type Act = ReturnType<typeof useAction>;

/** A spell list with a search box and a level filter, each with one button. */
function OptionList({ options, cap, label, button, onPick, busy, empty }: { options: Option[]; cap: number; label: string; button: string; onPick: (s: Option) => void; busy: boolean; empty: string }) {
  const [q, setQ] = useState('');
  const [lvl, setLvl] = useState<string>('');
  const list = useMemo(() => options.filter((s) => (!q || loose(s.name).includes(loose(q))) && (lvl === '' || s.level === Number(lvl))).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name)), [options, q, lvl]);
  return (
    <>
      <div className="row" style={{ gap: 8 }}>
        <input className="input" aria-label={`Find a spell: ${label}`} placeholder="Find a spell" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
        <select className="input" style={{ width: 'auto' }} aria-label={`Spell level: ${label}`} value={lvl} onChange={(e) => setLvl(e.target.value)}>
          <option value="">Any level</option>
          {Array.from({ length: cap + 1 }, (_, i) => <option key={i} value={i}>{levelText(i)}</option>)}
        </select>
      </div>
      {list.length === 0 ? <p className="muted">{options.length ? 'No spell matches.' : empty}</p> : (
        <ul className="spl-picks" aria-label={label}>
          {list.slice(0, 60).map((s) => (
            <li key={s.id} className="row between">
              <span>{s.name} <span className="tiny muted">{levelText(s.level)} · {s.school}</span></span>
              <button type="button" className="btn small" disabled={busy} onClick={() => onPick(s)} aria-label={`${button} ${s.name}`}>{button}</button>
            </li>
          ))}
          {list.length > 60 && <li className="tiny muted">…and {list.length - 60} more: narrow the search.</li>}
        </ul>
      )}
    </>
  );
}

/** A free spell the Game Master bestowed: learn instantly (known at once) or start learning (the study starts now). */
function GrantCard({ gr, act, toast, onDone }: { gr: Gain['grants'][number]; act: Act; toast: (t: string) => void; onDone: () => Promise<void> }) {
  const { w } = useWorld();
  const [open, setOpen] = useState(false);
  const cast = gr.type === 'unlock';
  const pick = (s: Option) => act.run(async () => {
    await w.call('POST', '/spells/picks', { spellId: s.id, grantId: gr.id });
    toast(cast ? `You learned ${s.name}` : `You have the recipe for ${s.name}: master it to cast it`);
    await onDone();
  });
  return (
    <section className="card stack spl-grant" aria-label={cast ? 'Spell to learn instantly' : 'Spell to start learning'}>
      <div className="row between">
        <span className="stack tight">
          <strong>{cast ? 'A spell to learn instantly' : 'A spell to start learning'}</strong>
          <span className="tiny muted">From the Game Master{gr.note ? `: “${gr.note}”` : ''}. {cast ? 'You learn the spell you choose right away: no study, no check. It is in your spells, ready to use.' : 'Choose a spell and you get its recipe, how to cast it, and start studying it now: no requirements, no materials to buy. You can cast it once you master it (finish the study days and pass the final check).'} Up to {capText(gr.cap)}{gr.from === 'tree' ? ', from what is open on your spell tree' : ''}.</span>
        </span>
        <span className={`chip ${cast ? 'gold' : 'teal'}`}>{cast ? 'Learn instantly' : 'Start learning'}</span>
      </div>
      {open ? <OptionList options={gr.options} cap={gr.cap} label={cast ? 'Spells you can learn instantly' : 'Spells you can start learning'} button={cast ? 'Learn' : 'Start'} onPick={(s) => void pick(s)} busy={act.busy} empty={gr.from === 'tree' ? 'Nothing is open on your tree yet.' : 'Nothing to choose.'} />
        : <div className="row end"><button type="button" className="btn primary" onClick={() => setOpen(true)}>Choose a spell</button></div>}
    </section>
  );
}

function Picks({ g, act, toast, onDone }: { g: Gain; act: Act; toast: (t: string) => void; onDone: () => Promise<void> }) {
  const { w } = useWorld();
  const p = g.picks;
  const pick = (s: Option) => act.run(async () => {
    const out: ChangeView = await w.call('POST', '/spells/picks', { spellId: s.id });
    toast(out.status === 'pending' ? `Asked the Game Master for ${s.name}` : p.mode === 'study' ? `Started studying ${s.name} with a head start` : `You learned ${s.name}`);
    await onDone();
  });
  const left = (b: Budget, one: string) => `${b.left} ${one}${b.left === 1 ? '' : 's'} left${b.pending ? ` (${b.pending} waiting)` : ''}`;
  return (
    <section className="card stack" aria-label="Spell picks">
      <div className="row between">
        <h3>Spell picks by level</h3>
        <span className="row" style={{ gap: 6 }}>
          <span className="chip gold">{left(p.spells, 'spell pick')}</span>
          <span className="chip">{left(p.cantrips, 'cantrip pick')}</span>
        </span>
      </div>
      <p className="tiny muted">
        {p.from === 'tree' ? 'Pick any spell that is open on your spell tree' : 'Pick any spell'} up to {capText(p.cap)}.
        {' '}{p.mode === 'study' ? `A pick starts a study that is already ${Math.round(p.headStart * 100)}% done; finish it the usual way.` : 'A pick is learned at once.'}
        {p.approval === 'gm' ? ' The Game Master approves each pick.' : ''}
        {' '}You get more as you level up.
      </p>
      {p.spells.left + p.cantrips.left === 0 ? <p className="muted">No picks left for now.</p>
        : <OptionList options={g.options} cap={p.cap} label="Spells you can pick" button={p.approval === 'gm' ? 'Ask for' : 'Pick'} onPick={(s) => void pick(s)} busy={act.busy} empty={p.from === 'tree' ? 'Nothing is open on your tree yet.' : 'Nothing to pick.'} />}
    </section>
  );
}

function Import({ g, act, toast, onDone }: { g: Gain; act: Act; toast: (t: string) => void; onDone: () => Promise<void> }) {
  const { w, info } = useWorld();
  const hwOn = (info.settings as any)?.handwritingOn === true && hasFeature('handwriting');
  const [source, setSource] = useState<'browse' | 'sheet' | 'list' | 'paper'>('browse');
  const [find, setFind] = useState('');
  const [text, setText] = useState('');
  const [docId, setDocId] = useState('');
  const [pv, setPv] = useState<Preview | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const names = useLoad<{ spells: { id: string; name: string; level: number; school: string; known: boolean }[] }>(() => (source === 'list' || source === 'browse' ? w.call('GET', '/spells/changes/names') : Promise.resolve({ spells: [] })), [w, source], ['spells-char']);
  const [typed, setTyped] = useState('');
  const addName = (v: string) => {
    const hit = (names.data?.spells ?? []).find((s) => loose(s.name) === loose(v));
    if (!hit) return false;
    setText((t) => (t.split(/\n/).some((l) => l.trim().toLowerCase() === hit.name.toLowerCase()) ? t : `${t.trim() ? `${t.replace(/\s+$/, '')}\n` : ''}${hit.name}`));
    setTyped('');
    return true;
  };
  const docs = useLoad<any[]>(() => (hwOn && source === 'paper' ? w.call('GET', '/handwriting/docs') : Promise.resolve([])), [w, hwOn, source], ['handwriting']);
  const look = () => act.run(async () => {
    const out: Preview = await w.call('POST', '/spells/changes/preview', { source, text, docId });
    setPv(out);
    setSkip(new Set(out.matched.filter((m) => m.known).map((m) => m.id)));
  });
  const fresh = (pv?.matched ?? []).filter((m) => !m.known && !skip.has(m.id));
  const send = () => act.run(async () => {
    const out: ChangeView = await w.call('POST', '/spells/changes', { kind: 'import', source, add: fresh.map((m) => m.id), unmatched: pv?.unmatched ?? [] });
    toast(out.status === 'approved' ? `Added ${fresh.length} spell${fresh.length === 1 ? '' : 's'}` : out.applied ? `Added ${fresh.length}: the Game Master will review them` : 'Sent to the Game Master');
    setPv(null); setText('');
    await onDone();
  });
  return (
    <section className="card stack" aria-label="Import spells">
      <h3>Import spells</h3>
      <p className="tiny muted">Bring in the spells you already have: from another sheet, an app, or paper. {g.edits === 'free' ? 'They go straight into your Codex.' : g.edits === 'trial' ? 'You can use them right away; the Game Master reviews them and can take them back.' : 'The Game Master approves them first.'}</p>
      <div className="row" style={{ gap: 6 }} role="radiogroup" aria-label="Import from">
        {([['browse', 'Browse all spells'], ['list', 'Type or paste'], ['sheet', 'My Character module'], ...(hwOn ? [['paper', 'A handwritten page']] : [])] as [typeof source, string][]).map(([k, t]) => (
          <button key={k} type="button" role="radio" aria-checked={source === k} className={`btn small${source === k ? ' primary' : ' ghost'}`} onClick={() => { setSource(k); setPv(null); setFind(''); }}>{t}</button>
        ))}
      </div>
      {source === 'browse' && <Browse spells={names.data?.spells ?? []} g={g} act={act} toast={toast} onDone={onDone} />}
      {source === 'list' && (() => {
        const hits = typed.trim() ? (names.data?.spells ?? []).filter((s) => !s.known && loose(s.name).includes(loose(typed))).slice(0, 8) : [];
        return (
          <div className="stack tight">
            <input className="input" aria-label="Add a spell by name" placeholder="Search this world's spells: fire, cure, misty…" value={typed} onChange={(e) => setTyped(e.target.value)} />
            {typed.trim() && (hits.length === 0 ? <span className="tiny muted">No spell matches.</span> : (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} role="listbox" aria-label="Spells to add">
                {hits.map((x) => <button key={x.id} type="button" role="option" aria-selected={false} className="btn small ghost" onClick={() => addName(x.name)}>{x.name} <span className="tiny muted">{levelText(x.level)}</span></button>)}
              </div>
            ))}
            <span className="tiny muted">Search, then tap a spell to put it on the list below. Capitals, spaces and apostrophes don't matter.</span>
          </div>
        );
      })()}
      {source === 'list' && (
        <Field label="Spell names" help="One per line or separated by commas. Copy the spell list from any sheet or app: headings, levels and checkboxes are ignored.">
          <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Cantrips: Fire Bolt, Light\n1st level: Shield, Magic Missile'} />
        </Field>
      )}
      {source === 'sheet' && <p className="tiny">Reads the spells listed on your Character module (filled by the 5e character import on your sheet).</p>}
      {source === 'paper' && (
        <Field label="Handwritten page" help="Photograph your paper sheet on the Handwriting page first; once Oracle has read it, pick it here.">
          <select value={docId} onChange={(e) => setDocId(e.target.value)}>
            <option value="">Choose a page</option>
            {(docs.data ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.title} ({d.status})</option>)}
          </select>
        </Field>
      )}
      {source !== 'browse' && <div className="row end"><button type="button" className="btn" disabled={act.busy || (source === 'list' && !text.trim()) || (source === 'paper' && !docId)} onClick={() => void look()}>Find spells</button></div>}
      {pv && (
        <div className="stack" aria-label="Spells found">
          {pv.matched.some((m) => !m.known) && (
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="btn small ghost" onClick={() => setSkip(new Set(pv.matched.filter((m) => m.known).map((m) => m.id)))}>Select all</button>
              <button type="button" className="btn small ghost" onClick={() => setSkip(new Set(pv.matched.map((m) => m.id)))}>Select none</button>
            </div>
          )}
          {pv.matched.length > 10 && <input className="input" aria-label="Filter the spells found" placeholder={`Filter ${pv.matched.length} spells`} value={find} onChange={(e) => setFind(e.target.value)} />}
          {pv.matched.length === 0 ? <p className="muted">No spells found in that.</p> : (
            <ul className="spl-picks">
              {pv.matched.filter((m) => !find || m.name.toLowerCase().includes(find.toLowerCase())).map((m) => (
                <li key={m.id} className="row between">
                  <label className="row" style={{ gap: 6 }}>
                    <input type="checkbox" disabled={m.known} checked={!m.known && !skip.has(m.id)} onChange={(e) => { const n = new Set(skip); if (e.target.checked) n.delete(m.id); else n.add(m.id); setSkip(n); }} aria-label={`Import ${m.name}`} />
                    <span>{m.name} <span className="tiny muted">{levelText(m.level)}</span></span>
                  </label>
                  <span className="tiny muted">{m.known ? 'already known' : m.close ? `read as “${m.written}”` : ''}</span>
                </li>
              ))}
            </ul>
          )}
          {pv.unmatched.length > 0 && <p className="tiny">Not in this world's spells: {pv.unmatched.join(', ')}. {g.edits === 'free' ? '' : 'The Game Master sees these and can add them as homebrew.'}</p>}
          <div className="row end"><button type="button" className="btn primary" disabled={act.busy || (fresh.length === 0 && pv.unmatched.length === 0)} onClick={() => void send()}>{g.edits === 'free' || g.edits === 'trial' ? `Add ${fresh.length} spell${fresh.length === 1 ? '' : 's'}` : `Send ${fresh.length} spell${fresh.length === 1 ? '' : 's'} to the Game Master`}</button></div>
        </div>
      )}
    </section>
  );
}

const SCHOOLS_ORDER = (xs: string[]) => [...new Set(xs)].sort((a, b) => (a === 'Others' ? 1 : b === 'Others' ? -1 : a.localeCompare(b)));

/** Every spell this player may import, searchable by name and filtered by level and school, ticked and sent in one go. */
function Browse({ spells, g, act, toast, onDone }: { spells: { id: string; name: string; level: number; school: string; known: boolean }[]; g: Gain; act: Act; toast: (t: string) => void; onDone: () => Promise<void> }) {
  const { w } = useWorld();
  const [q, setQ] = useState('');
  const [lvl, setLvl] = useState('');
  const [school, setSchool] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(80);
  const list = useMemo(() => spells.filter((s) => (!q || loose(s.name).includes(loose(q))) && (lvl === '' || s.level === Number(lvl)) && (!school || s.school === school))
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name)), [spells, q, lvl, school]);
  const open = list.filter((s) => !s.known);
  const send = () => act.run(async () => {
    const out: ChangeView = await w.call('POST', '/spells/changes', { kind: 'import', source: 'manual', add: [...picked] });
    toast(out.status === 'approved' ? `Added ${picked.size} spell${picked.size === 1 ? '' : 's'}` : out.applied ? `Added ${picked.size}: the Game Master will review them` : 'Sent to the Game Master');
    setPicked(new Set());
    await onDone();
  });
  const toggle = (id: string, on: boolean) => { const n = new Set(picked); if (on) n.add(id); else n.delete(id); setPicked(n); };
  return (
    <div className="stack" aria-label="Browse all spells">
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <input className="input" aria-label="Search spells" placeholder={`Search ${spells.length} spells`} value={q} onChange={(e) => { setQ(e.target.value); setLimit(80); }} style={{ flex: '1 1 160px' }} />
        <select className="input" style={{ width: 'auto' }} aria-label="Level" value={lvl} onChange={(e) => setLvl(e.target.value)}><option value="">Any level</option>{Array.from({ length: 10 }, (_, i) => <option key={i} value={i}>{levelText(i)}</option>)}</select>
        <select className="input" style={{ width: 'auto' }} aria-label="School" value={school} onChange={(e) => setSchool(e.target.value)}><option value="">Any school</option>{SCHOOLS_ORDER(spells.map((s) => s.school)).map((x) => <option key={x} value={x}>{x}</option>)}</select>
      </div>
      <div className="row between">
        <span className="tiny muted">{list.length} spell{list.length === 1 ? '' : 's'}{picked.size ? ` · ${picked.size} ticked` : ''}</span>
        <span className="row" style={{ gap: 6 }}>
          <button type="button" className="btn small ghost" disabled={!open.length} onClick={() => setPicked(new Set([...picked, ...open.map((s) => s.id)]))}>Tick all shown</button>
          <button type="button" className="btn small ghost" disabled={!picked.size} onClick={() => setPicked(new Set())}>Clear</button>
        </span>
      </div>
      {list.length === 0 ? <p className="muted">No spell matches.</p> : (
        <ul className="spl-picks" aria-label="Spells to import">
          {list.slice(0, limit).map((s) => (
            <li key={s.id} className="row between">
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" disabled={s.known} checked={s.known || picked.has(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} aria-label={`Import ${s.name}`} />
                <span>{s.name} <span className="tiny muted">{levelText(s.level)} · {s.school}</span></span>
              </label>
              {s.known && <span className="tiny muted">known</span>}
            </li>
          ))}
          {list.length > limit && <li><button type="button" className="btn small ghost" onClick={() => setLimit(limit + 200)}>Show {Math.min(200, list.length - limit)} more</button></li>}
        </ul>
      )}
      <div className="row end"><button type="button" className="btn primary" disabled={act.busy || !picked.size} onClick={() => void send()}>{g.edits === 'free' || g.edits === 'trial' ? `Add ${picked.size} spell${picked.size === 1 ? '' : 's'}` : `Send ${picked.size} spell${picked.size === 1 ? '' : 's'} to the Game Master`}</button></div>
    </div>
  );
}

function Remove({ g, known, act, toast, onDone }: { g: Gain; known: { id: string; name: string; level: number }[]; act: Act; toast: (t: string) => void; onDone: () => Promise<void> }) {
  const { w } = useWorld();
  const [sid, setSid] = useState('');
  const go = () => act.run(async () => {
    const out: ChangeView = await w.call('POST', '/spells/changes', { kind: 'edit', remove: [sid] });
    toast(out.status === 'approved' || out.applied ? 'Removed' : 'Sent to the Game Master');
    setSid('');
    await onDone();
  });
  return (
    <section className="card stack" aria-label="Remove a spell">
      <h3>Remove a spell</h3>
      <div className="row" style={{ gap: 8 }}>
        <select className="input" aria-label="Spell to remove" value={sid} onChange={(e) => setSid(e.target.value)} style={{ flex: 1 }}>
          <option value="">Choose a spell you know</option>
          {known.map((s) => <option key={s.id} value={s.id}>{s.name} ({levelText(s.level)})</option>)}
        </select>
        <button type="button" className="btn small" disabled={act.busy || !sid} onClick={() => void go()}>{g.edits === 'free' || g.edits === 'trial' ? 'Remove' : 'Ask to remove'}</button>
      </div>
    </section>
  );
}

function Requests({ list, act, onDone }: { list: ChangeView[]; act: Act; onDone: () => Promise<void> }) {
  const { w } = useWorld();
  const shown = list.filter((x) => x.kind !== 'pick' || x.status !== 'approved').slice(0, 20);
  if (!shown.length) return null;
  return (
    <section className="card stack" aria-label="My spell requests">
      <h3>My requests</h3>
      {shown.map((x) => (
        <div key={x.id} className="row between">
          <span className="stack tight">
            <span>{SOURCE_NAMES[x.source] ?? x.source}: {x.spells.map((s) => `${s.op === 'remove' ? 'remove ' : ''}${s.name}${x.status === 'approved' && s.done === false ? ' (not added)' : ''}`).join(', ') || 'no spells'}</span>
            <span className="tiny muted">{x.status === 'pending' ? (x.applied ? 'In use; the Game Master is reviewing it' : 'Waiting for the Game Master') : x.status === 'rejected' && x.applied ? 'denied and taken back' : x.status}{x.reason ? `: ${x.reason}` : ''}</span>
          </span>
          {x.status === 'pending' && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/spells/changes/${x.id}/cancel`); await onDone(); })}>{x.applied ? 'Undo' : 'Take back'}</button>}
        </div>
      ))}
    </section>
  );
}
