// "Make a delve from a page" (the Lantern Deep code mod, code-mods/delve-game/alexandria/draft.mjs): the GM picks a world
// page about a dungeon, the GM's model drafts a delve from it (and the pages it links to and the sessions that mention
// it), the GM edits the draft here and saves it. The page itself is only read.
import { useEffect, useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { ErrorBox, Field, Loading, Modal, useAction } from '../../ui/index.tsx';
import { CONTENT_LABEL, DOOR_LABEL, Sprite } from './gameSetup.tsx';

const MOD = '/codemods/delve-game';

interface DRoom { name: string; notes: string; from: string; kind: string; state: 'unexplored' | 'cleared'; loot: string[]; lock?: number; door?: string; links?: string[]; content?: string; foes?: string; role?: string }
interface DTrap { name: string; room: string; trigger: string; check: string; effect: string }
interface DFoe { name: string; words: string; hp: number; ac: number; hit: number; damage: string; look: number; note?: string }
export interface Draft { name: string; place: string; cleared: boolean; rooms: DRoom[]; encounters: string[]; signs: string[]; traps: DTrap[]; foes: DFoe[] }
interface PageLite { id: string; title: string; path: string }

const KINDS = ['room', 'hall', 'stairs', 'shrine', 'treasure', 'lair', 'exit', 'water', 'secret'];

export function FromPage({ base, onClose, onSaved, refresh }: { base: string; onClose: () => void; onSaved: (runId: string) => void; refresh?: { runId: string; pageId: string; title: string } }) {
  const { w } = useWorld();
  const act = useAction();
  const [q, setQ] = useState('');
  const [pages, setPages] = useState<PageLite[] | null>(null);
  const [page, setPage] = useState<PageLite | null>(refresh ? { id: refresh.pageId, title: refresh.title, path: '' } : null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sources, setSources] = useState<{ id: string; title: string; role: string }[]>([]);

  useEffect(() => {
    if (refresh) return;
    const t = setTimeout(() => {
      w.call<{ pages: PageLite[] }>('GET', `${MOD}/pages${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`).then((x) => setPages(x.pages)).catch(() => setPages([]));
    }, 250);
    return () => clearTimeout(t);
  }, [w, q, refresh]);

  const ask = (p: PageLite) => act.run(async () => {
    setPage(p);
    const out = await w.call<{ draft: Draft; sources: typeof sources }>('POST', `${MOD}/draft`, { pageId: p.id, ...(refresh ? { runId: refresh.runId } : {}) });
    setDraft(out.draft);
    setSources(out.sources);
  });
  useEffect(() => { if (refresh && !draft && !act.busy) void ask(page!); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => act.run(async () => {
    const out = await w.call<{ runId: string }>('POST', `${MOD}/draft/save`, { draft, pageId: page?.id, ...(refresh ? { runId: refresh.runId } : {}) });
    onSaved(out.runId);
  });

  return (
    <Modal title={refresh ? `Refresh from ${refresh.title}` : 'Make a delve from a page'} onClose={onClose}>
      <div className="stack">
        {!page && (
          <>
            <p className="small muted">Pick the page about the dungeon. The assistant reads it, the pages it links to and the sessions that mention it, and drafts rooms, encounters, traps, loot and foes for you to check. The page is not changed.</p>
            <input className="input" aria-label="Find a page" placeholder="Find a page (or pick one below)" value={q} onChange={(e) => setQ(e.target.value)} />
            {!pages ? <Loading /> : (
              <div className="stack" style={{ maxHeight: 340, overflow: 'auto' }}>
                {pages.map((p) => <button key={p.id} type="button" className="btn ghost" style={{ justifyContent: 'flex-start', textAlign: 'left' }} onClick={() => void ask(p)}><b>{p.title}</b>&nbsp;<span className="small muted">{p.path}</span></button>)}
                {!pages.length && <span className="muted small">No pages found.</span>}
              </div>
            )}
          </>
        )}
        {page && !draft && act.busy && <div className="stack"><Loading /><span className="small muted">Reading {page.title} and drafting… this can take a minute.</span></div>}
        <ErrorBox error={act.error} />
        {page && !draft && !act.busy && act.error && <div className="row"><button type="button" className="btn" onClick={() => void ask(page)}>Try again</button>{!refresh && <button type="button" className="btn ghost" onClick={() => setPage(null)}>Pick another page</button>}</div>}
        {draft && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <span className="small muted">Read: {sources.map((s) => `${s.title} (${s.role})`).join(', ')}. Room notes that start with "Guess:" are the assistant's own ideas.</span>
            <DraftEditor base={base} draft={draft} setDraft={setDraft} />
            <div className="row">
              <button type="submit" className="btn primary" disabled={act.busy}>{refresh ? 'Save changes' : 'Make the delve'}</button>
              <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}

/** The draft's fields (rooms, doors, contents, encounters, signs, traps, foes): shared by "from a page" and "from a template". */
export function DraftEditor({ base, draft, setDraft }: { base: string; draft: Draft; setDraft: (d: Draft) => void }) {
  const setRoom = (i: number, v: Partial<DRoom>) => setDraft({ ...draft, rooms: draft.rooms.map((r, k) => (k === i ? { ...r, ...v } : r)) });
  const setFoe = (i: number, v: Partial<DFoe>) => setDraft({ ...draft, foes: draft.foes.map((r, k) => (k === i ? { ...r, ...v } : r)) });
  const setTrap = (i: number, v: Partial<DTrap>) => setDraft({ ...draft, traps: draft.traps.map((r, k) => (k === i ? { ...r, ...v } : r)) });
  return (
    <>
      <div className="row wrap">
        <Field label="Name"><input className="input" required maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="Where"><input className="input" maxLength={120} value={draft.place} onChange={(e) => setDraft({ ...draft, place: e.target.value })} /></Field>
        <label className="row small"><input type="checkbox" checked={draft.cleared} onChange={(e) => setDraft({ ...draft, cleared: e.target.checked })} /> Already cleared</label>
      </div>
      <h3>Rooms</h3>
      {draft.rooms.map((r, i) => (
        <div key={i} className="card stack" style={{ padding: 8 }}>
          <div className="row wrap">
            <input className="input" aria-label="Room name" maxLength={80} value={r.name} onChange={(e) => setRoom(i, { name: e.target.value })} style={{ flex: '1 1 160px' }} />
            <select className="input" aria-label="Opens off" value={r.from} onChange={(e) => setRoom(i, { from: e.target.value })}>
              <option value="">entrance / anywhere</option>
              {draft.rooms.slice(0, i).map((x) => <option key={x.name} value={x.name}>off {x.name}</option>)}
            </select>
            <select className="input" aria-label="Kind" value={r.kind} onChange={(e) => setRoom(i, { kind: e.target.value })}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select>
            {i > 0 && <select className="input" aria-label="Door in" value={r.door ?? (r.lock ? 'locked' : 'open')} onChange={(e) => setRoom(i, { door: e.target.value, ...(['locked', 'stuck', 'secret'].includes(e.target.value) && !r.lock ? { lock: 12 } : {}), ...(['open', 'door'].includes(e.target.value) ? { lock: 0 } : {}) })}>{Object.entries(DOOR_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}
            {['locked', 'stuck', 'secret'].includes(r.door ?? (r.lock ? 'locked' : 'open')) && <label className="row small" title="To pick or break the door, or to find a secret one">DC <input className="input" type="number" min={0} max={30} style={{ width: 60 }} value={r.lock ?? 0} onChange={(e) => setRoom(i, { lock: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })} /></label>}
            <select className="input" aria-label="Holds" value={r.content ?? 'empty'} onChange={(e) => setRoom(i, { content: e.target.value })}>{Object.entries(CONTENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <label className="row small"><input type="checkbox" checked={r.state === 'cleared'} onChange={(e) => setRoom(i, { state: e.target.checked ? 'cleared' : 'unexplored' })} /> Cleared</label>
            <button type="button" className="btn small ghost" onClick={() => setDraft({ ...draft, rooms: draft.rooms.filter((_, k) => k !== i) })}>Remove</button>
          </div>
          {r.role && <span className="small muted">{r.role}{r.links?.length ? `, also joins ${r.links.join(', ')}` : ''}</span>}
          <input className="input" aria-label="Foes here" placeholder="Foes here, like 3 goblins (start a fight when the party walks in)" maxLength={200} value={r.foes ?? ''} onChange={(e) => setRoom(i, { foes: e.target.value })} />
          <textarea className="input" aria-label="Notes for the GM" rows={2} maxLength={1000} value={r.notes} onChange={(e) => setRoom(i, { notes: e.target.value })} />
          <input className="input" aria-label="Loot" placeholder="Loot, separated by commas" value={r.loot.join(', ')} onChange={(e) => setRoom(i, { loot: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
        </div>
      ))}
      <button type="button" className="btn small" onClick={() => setDraft({ ...draft, rooms: [...draft.rooms, { name: `Room ${draft.rooms.length + 1}`, notes: '', from: '', kind: 'room', state: 'unexplored', loot: [], door: 'door', content: 'empty', foes: '' }] })}>Add a room</button>
      <Field label="Wandering encounters (one per line)"><textarea className="input" rows={4} value={draft.encounters.join('\n')} onChange={(e) => setDraft({ ...draft, encounters: e.target.value.split('\n') })} /></Field>
      <Field label="Signs that something is near (one per line)"><textarea className="input" rows={3} value={draft.signs.join('\n')} onChange={(e) => setDraft({ ...draft, signs: e.target.value.split('\n') })} /></Field>
      <h3>Traps</h3>
      {draft.traps.map((t, i) => (
        <div key={i} className="row wrap">
          <input className="input" aria-label="Trap" value={t.name} onChange={(e) => setTrap(i, { name: e.target.value })} />
          <select className="input" aria-label="In room" value={t.room} onChange={(e) => setTrap(i, { room: e.target.value })}><option value="">no room</option>{draft.rooms.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}</select>
          <input className="input" aria-label="Check" value={t.check} onChange={(e) => setTrap(i, { check: e.target.value })} />
          <input className="input" aria-label="Effect" value={t.effect} onChange={(e) => setTrap(i, { effect: e.target.value })} />
          <button type="button" className="btn small ghost" onClick={() => setDraft({ ...draft, traps: draft.traps.filter((_, k) => k !== i) })}>Remove</button>
        </div>
      ))}
      {!draft.traps.length && <span className="small muted">None.</span>}
      <h3>Foes</h3>
      {draft.foes.map((f, i) => (
        <div key={i} className="stack">
          <div className="row wrap" style={{ alignItems: 'center' }}>
            <Sprite base={base} sheet="foes" i={f.look} />
            <input className="input" aria-label="Foe" value={f.name} onChange={(e) => setFoe(i, { name: e.target.value })} style={{ flex: '1 1 140px' }} />
            <label className="row small">HP <input className="input" type="number" style={{ width: 70 }} value={f.hp} onChange={(e) => setFoe(i, { hp: Number(e.target.value) })} /></label>
            <label className="row small">AC <input className="input" type="number" style={{ width: 60 }} value={f.ac} onChange={(e) => setFoe(i, { ac: Number(e.target.value) })} /></label>
            <label className="row small">+hit <input className="input" type="number" style={{ width: 60 }} value={f.hit} onChange={(e) => setFoe(i, { hit: Number(e.target.value) })} /></label>
            <label className="row small">Damage <input className="input" style={{ width: 90 }} value={f.damage} onChange={(e) => setFoe(i, { damage: e.target.value })} /></label>
            <select className="input" aria-label="Look" value={f.look < 20 ? f.look : 0} onChange={(e) => setFoe(i, { look: Number(e.target.value) })}>{Array.from({ length: 20 }, (_, k) => <option key={k} value={k}>Look {k + 1}</option>)}</select>
            <button type="button" className="btn small ghost" onClick={() => setDraft({ ...draft, foes: draft.foes.filter((_, k) => k !== i) })}>Remove</button>
          </div>
          {f.note && <span className="small muted">{f.note}</span>}
        </div>
      ))}
    </>
  );
}
