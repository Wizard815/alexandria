// The players' side: locked doors, other players' private pages (behind their PIN), their own pages, and what they found.
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { coins, when } from '../../lib/format.ts';
import { Blocks, Facts, LIB_CSS, type RenderCtx } from '../../pages/library/Blocks.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, useAction } from '../../ui/index.tsx';
import { Chip } from '../../ui/blocks.tsx';
import { PuzzleBox } from './puzzles.tsx';
import type { Answer, Door, Found, PlayerView } from './types.ts';

const useSecrets = () => { const { w } = useWorld(); return useLoad<PlayerView>(() => w.call('GET', '/locks'), [w], ['locks', 'locks-found']); };
const useOpenPage = () => { const nav = useNavigate(); const { info } = useWorld(); return (id: string) => nav(`/w/${info.slug}/library?page=${encodeURIComponent(id)}`); };

/** What a find or an opened door gave. */
export function FoundCard({ f }: { f: Found }) {
  const open = useOpenPage();
  return (
    <div className="card stack tight lk-found" data-testid="found">
      <div className="row between wrap"><b>{f.label}</b><span className="tiny faint">{f.by ? `Found by ${f.by}, ` : ''}{when(f.at)}</span></div>
      {f.text && <p>{f.text}</p>}
      {(f.item || f.cp > 0 || f.page) && (
        <div className="row wrap">
          {f.item && <Chip tone="gold" icon="fa-gem">{f.item}</Chip>}
          {f.cp > 0 && <Chip tone="gold" icon="fa-coins">{coins(f.cp)}</Chip>}
          {f.page && <button type="button" className="btn small primary" onClick={() => open(f.page!.id)}><i className="fa-solid fa-book-open" aria-hidden="true" /> Read “{f.page.title}”</button>}
        </div>
      )}
    </div>
  );
}

/** Pages shown once, here, and gone when this closes: nothing about them is kept in the browser. */
function Reader({ pages, onClose }: { pages: any[]; onClose: () => void }) {
  const { isGM } = useWorld();
  const goTo = useOpenPage();
  const [at, setAt] = useState<string | null>(pages.length === 1 ? pages[0].id : null);
  const pg = pages.find((p) => p.id === at);
  const open = (id: string) => (pages.some((p) => p.id === id) ? setAt(id) : goTo(id));
  const ctx: RenderCtx = { links: pg?.links ?? {}, titles: pg?.linkTitles ?? {}, open, isGM, children: (pg?.children ?? []).filter((c: any) => pages.some((p) => p.id === c.id)) };
  return (
    <div className="stack" data-testid="reader">
      <style>{LIB_CSS}</style>
      <div className="row between">
        {pg && pages.length > 1 ? <button type="button" className="btn small ghost" onClick={() => setAt(null)}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> All pages</button> : <span className="small muted">Open until you close this.</span>}
        <button type="button" className="btn small" onClick={onClose}><i className="fa-solid fa-lock" aria-hidden="true" /> Close and hide</button>
      </div>
      {!pages.length && <Empty>There is nothing to read here yet.</Empty>}
      {!pg && pages.map((p) => <button key={p.id} type="button" className="list-item" onClick={() => setAt(p.id)}><i className="fa-solid fa-file-lines" aria-hidden="true" /> {p.title}</button>)}
      {pg && (
        <article className="lib-page">
          <h2>{pg.title}</h2>
          {pg.properties?.length > 0 && <Facts groups={pg.properties} ctx={ctx} />}
          {pg.blocks?.length ? <Blocks blocks={pg.blocks} ctx={ctx} /> : <p className="muted">This page is empty.</p>}
        </article>
      )}
    </div>
  );
}

function DoorModal({ door, onClose }: { door: Door; onClose: () => void }) {
  const [got, setGot] = useState<Extract<Answer, { solved: true }> | null>(null);
  return (
    <Modal title={door.label} onClose={onClose}>
      <div className="stack">
        {got ? (
          <>
            <p className="lk-q" role="status"><i className="fa-solid fa-lock-open" aria-hidden="true" /> It opens.</p>
            {got.guest ? <>{got.found.text && <p>{got.found.text}</p>}<Reader pages={got.pages ?? []} onClose={onClose} /></> : <FoundCard f={got.found} />}
          </>
        ) : <PuzzleBox door={door} onSolved={setGot} />}
      </div>
    </Modal>
  );
}

function PinModal({ person, onClose }: { person: { id: string; name: string }; onClose: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [pin, setPin] = useState('');
  const [pages, setPages] = useState<any[] | null>(null);
  const go = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { const r = await w.call<{ pages: any[] }>('POST', `/locks/people/${person.id}/open`, { pin }); setPages(r.pages); setPin(''); }); };
  return (
    <Modal title={`${person.name}'s private pages`} onClose={onClose}>
      {pages ? <Reader pages={pages} onClose={onClose} /> : (
        <form className="stack" onSubmit={go}>
          <p className="muted" style={{ margin: 0 }}>Enter {person.name}'s PIN or password to read them here.</p>
          <ErrorBox error={act.error} />
          <div className="row">
            <input className="input" type="password" style={{ flex: 1, minWidth: 0 }} autoFocus autoComplete="off" value={pin} maxLength={100} aria-label="PIN or password" onChange={(e) => setPin(e.target.value)} />
            <button className="btn primary" disabled={act.busy || !pin.trim()}>Open</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

const pieces = (d: Door) => (d.of && d.of > 1 ? `${d.pieces} of ${d.of} pieces found` : '');

export function SecretsPage() {
  const list = useSecrets();
  const guest = useWorld().info.role === 'guest';
  const openPage = useOpenPage();
  const [door, setDoor] = useState<Door | null>(null);
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  if (list.error) return <div className="page"><ErrorBox error={list.error} /></div>;
  if (!list.data) return <div className="page"><Loading /></div>;
  const d = list.data;
  return (
    <div className="page">
      <PageHead title="Secrets" lead={guest ? 'Pages that are locked. With the right word or PIN you can read them here.' : 'Locked pages, your own private pages, and what you have found. Some things are hidden on the other pages of the app: keep your eyes open.'} />
      {d.working.length > 0 && <Section title="Not solved yet">{d.working.map((t) => (
        <div key={t.id} className="card lk-row"><div><b>{t.label}</b><div className="small muted">{t.puzzle ? 'You found it. Now solve it.' : pieces(t)}</div>{!t.puzzle && t.hint && <div className="small muted">{t.hint}</div>}</div>
          {t.puzzle && <button type="button" className="btn primary" onClick={() => setDoor(t)}>Solve it</button>}</div>
      ))}</Section>}
      {!guest && <Section title="Only for me">
        <div className="card stack">
          <p className="small muted" style={{ margin: 0 }}>{d.mine.length + d.parts.length ? 'Only you and the Game Master can read these, until you show one to everyone.' : 'When the Game Master gives you something only you may read, it is listed here.'}</p>
          {d.mine.map((p) => <MyNote key={p.id} title={p.title} revealed={p.revealed} body={{ pageId: p.id }} onOpen={() => openPage(p.id)} />)}
          {d.parts.map((p) => <MyNote key={p.id} title={p.label === p.title ? p.title : `${p.title}: ${p.label}`} revealed={p.revealed} body={{ partId: p.id }} onOpen={() => openPage(p.pageId)} />)}
        </div>
        <div className="card stack"><MyPin pin={d.pin} /></div>
      </Section>}
      <Section title="Locked doors">
        {d.doors.map((t) => (
          <div key={t.id} className="card lk-row" data-testid="door"><div><b><i className="fa-solid fa-lock" aria-hidden="true" /> {t.label}</b>{t.hint && <div className="small muted">{t.hint}</div>}</div>
            <button type="button" className="btn primary" onClick={() => setDoor(t)}>Try to open</button></div>
        ))}
        {d.people.map((p) => (
          <div key={p.id} className="card lk-row"><div><b><i className="fa-solid fa-user-lock" aria-hidden="true" /> {p.name}'s private pages</b><div className="small muted">Opens with {p.name}'s PIN or password.</div></div>
            <button type="button" className="btn" onClick={() => setPerson(p)}>Enter PIN</button></div>
        ))}
        {!d.doors.length && !d.people.length && <Empty>Nothing is locked right now.</Empty>}
      </Section>
      {!guest && <Section title="Found">{d.finds.length ? d.finds.map((f) => <FoundCard key={f.id} f={f} />) : <Empty>Nothing yet. Read pages and look around the app.</Empty>}</Section>}
      {door && <DoorModal key={door.id} door={door} onClose={() => setDoor(null)} />}
      {person && <PinModal key={person.id} person={person} onClose={() => setPerson(null)} />}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="stack" aria-label={title} style={{ marginBottom: 20 }}><h2 style={{ margin: 0 }}>{title}</h2>{children}</section>;
}

/** Something only this player reads: open it, show it to every player and guest, or hide it again. */
function MyNote({ title, revealed, body, onOpen }: { title: string; revealed: boolean; body: { pageId: string } | { partId: string }; onOpen: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const set = (on: boolean) => { if (!on || window.confirm(`Show “${title}” to every player and guest?`)) void act.run(() => w.call('POST', '/locks/reveal', { ...body, on })); };
  return (
    <div className="stack tight" data-testid="my-note">
      <div className="lk-row">
        <button type="button" className="lk-open" onClick={onOpen}><i className={`fa-solid ${revealed ? 'fa-eye' : 'fa-user-lock'}`} aria-hidden="true" /> {title}</button>
        <div className="row">{revealed && <Chip tone="teal">Everyone sees it</Chip>}<button type="button" className="btn small" disabled={act.busy} onClick={() => set(!revealed)}>{revealed ? 'Hide it again' : 'Show to everyone'}</button></div>
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}

function MyPin({ pin }: { pin: PlayerView['pin'] }) {
  const { w } = useWorld();
  const act = useAction();
  const [v, setV] = useState('');
  const [said, setSaid] = useState('');
  const save = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { await w.call('PUT', '/locks/pin', { pin: v }); setV(''); setSaid('Saved.'); }); };
  return (
    <form className="stack" onSubmit={save}>
      <Field label={pin ? 'Change my PIN or password' : 'Set a PIN or password'} help="To read your pages when you are not signed in as yourself, such as on a guest account. At least 4 characters. Don't use the password you sign in with.">
        <input type="password" autoComplete="new-password" value={v} maxLength={100} onChange={(e) => { setV(e.target.value); setSaid(''); }} />
      </Field>
      <ErrorBox error={act.error} />
      <div className="row wrap">
        <button className="btn primary" disabled={act.busy || v.trim().length < 4}>Save</button>
        {pin && <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', '/locks/pin'); setSaid('Your PIN is gone. Your pages open only when you are signed in.'); })}>Remove PIN</button>}
        <span className="small muted" role="status">{said || (pin?.usedAt ? `Last used by ${pin.usedBy}, ${when(pin.usedAt)}` : pin ? 'Not used yet.' : 'No PIN set: your pages open only when you are signed in.')}</span>
      </div>
    </form>
  );
}

/** In the library's side list: what is there but locked. */
export function LibrarySide() {
  const list = useSecrets();
  const [door, setDoor] = useState<Door | null>(null);
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const d = list.data;
  if (!door && !person && !d?.doors.length && !d?.people.length) return null;
  return (
    <div className="lk-side" role="group" aria-label="Locked pages" data-testid="lk-side">
      {d?.doors.map((t) => <button key={t.id} type="button" onClick={() => setDoor(t)}><i className="fa-solid fa-lock" aria-hidden="true" /> {t.label}</button>)}
      {d?.people.map((p) => <button key={p.id} type="button" onClick={() => setPerson(p)}><i className="fa-solid fa-user-lock" aria-hidden="true" /> {p.name}'s private pages</button>)}
      {door && <DoorModal key={door.id} door={door} onClose={() => setDoor(null)} />}
      {person && <PinModal key={person.id} person={person} onClose={() => setPerson(null)} />}
    </div>
  );
}

/** The marks hidden at one place, each a small glint somewhere along the bottom of the page. */
function Marks({ at }: { at: string }) {
  const { w, isGM } = useWorld();
  const list = useLoad<{ id: string }[]>(() => (isGM ? Promise.resolve([]) : w.call<{ id: string }[]>('GET', `/locks/here?at=${encodeURIComponent(at)}`).catch(() => [])), [w, at, isGM], ['locks']);
  const act = useAction();
  const [got, setGot] = useState<Answer | null>(null);
  const marks = list.data ?? [];
  if (!marks.length && !got && !act.error) return null;
  return (
    <div className="stack tight">
      <ErrorBox error={act.error} />
      {marks.map((m) => (
        <div key={m.id} className="lk-marks" style={{ paddingLeft: `${[...m.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 52, 7)}%` }}>
          <button type="button" className="lk-mark" aria-label="Something is hidden here" disabled={act.busy} onClick={() => void act.run(async () => setGot(await w.call<Answer>('POST', `/locks/marks/${m.id}/touch`, {})))}><i className="fa-solid fa-star-of-life" aria-hidden="true" /></button>
        </div>
      ))}
      {got && (
        <Modal title={got.solved ? 'You found something' : got.thing.puzzle ? got.thing.label : 'You found a piece'} onClose={() => setGot(null)}>
          {got.solved ? <FoundCard f={got.found} /> : got.thing.puzzle ? <PuzzleBox door={got.thing} onSolved={setGot} /> : (
            <div className="stack"><p className="lk-q">{got.thing.label}: {pieces(got.thing)}.</p>{got.thing.hint && <p className="muted">{got.thing.hint}</p>}<p className="small muted">The rest is somewhere else. Your Secrets page keeps count.</p></div>
          )}
        </Modal>
      )}
    </div>
  );
}
export const PageEnd = ({ pageId }: { pageId: string }) => <Marks key={pageId} at={`page:${pageId}`} />;
export const PlayerPageEnd = ({ page }: { page: string }) => <div className="lk-pageend"><Marks key={page} at={`app:${page || 'home'}`} /></div>;

/** Someone else found something for the party (or the GM opened it): everyone it is for hears of it. */
export function FoundNotice() {
  const { on, me } = useWorld();
  const [got, setGot] = useState<{ label: string; by: string } | null>(null);
  useEffect(() => on(['locks-found'], (e) => { const d = e.data as { label: string; by: string; byId: string }; if (d.byId !== me) setGot(d); }), [on, me]);
  useEffect(() => { if (!got) return; const t = setTimeout(() => setGot(null), 12_000); return () => clearTimeout(t); }, [got]);
  if (!got) return null;
  return (
    <div className="card row between lk-toast" role="status" data-testid="locks-found">
      <span className="small"><i className="fa-solid fa-key" aria-hidden="true" /> {got.by ? <><b>{got.by}</b> found</> : 'Opened'}: <b>{got.label}</b></span>
      <button type="button" className="btn small ghost" aria-label="Close" onClick={() => setGot(null)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
    </div>
  );
}
