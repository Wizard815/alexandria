// Clue boards: notes as a detective's cork board. Drag cards anywhere, tap one pin and then another to tie red string
// between them, tap a string's knot to cut it. A thread needs no arc: it branches by string.
// The GM has their own board (Prep → Clue board), and reads each player's; every player has their own board and the
// party's shared one, on My journal (ClueBoard, exported for it). See librarian/src/features/clueboard.
import { useEffect, useRef, useState, type FormEvent, type PointerEvent as RPointerEvent } from 'react';
import { Link } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Field, Loading, PageHead, Tabs, useAction, useToast } from '../../ui/index.tsx';

type Kind = 'note' | 'thread' | 'clue' | 'person' | 'place' | 'session';
/**
 * What a card is about: a library page (Biblio articles too), a Compendium entry, a journal note or goal (`note`, a vault
 * path; `page` is its library id, for the GM) or a map mark (`map` says which map). Hidden when this viewer cannot read it.
 */
export type LinkKind = 'page' | 'compendium' | 'note' | 'mark';
export type CardLink = { kind: LinkKind; id: string; title: string; page?: string; map?: string } | { kind: LinkKind; hidden: true } | null;
const LINK_ICON: Record<LinkKind, string> = { page: 'fa-book', compendium: 'fa-book-atlas', note: 'fa-feather', mark: 'fa-map-location-dot' };
const LINK_OPEN: Record<LinkKind, string> = { page: 'Open the page', compendium: 'Open in the Compendium', note: 'Open the note', mark: 'Show on the map' };
interface Card { id: string; kind: Kind; title: string; text: string; ref: string | null; link: CardLink; x: number; y: number }

/** Where a link opens, for the GM or a player. */
export function useLinkHref() {
  const { info, isGM } = useWorld();
  const base = `/w/${info.slug}${isGM ? '/gm' : ''}`;
  const q = encodeURIComponent;
  return (l: { kind: string; id: string; page?: string; map?: string }) => (
    l.kind === 'page' ? `${base}/library?page=${q(l.id)}`
      : l.kind === 'note' ? (isGM && l.page ? `${base}/library?page=${q(l.page)}` : `${base}/journal?note=${q(l.id)}`)
        : l.kind === 'mark' ? `${base}/map?map=${q(l.map ?? '')}&mark=${q(l.id)}`
          : `${base}/compendium?entry=${q(l.id)}`);
}
interface Str { id: string; a: string; b: string; label: string }
interface Board { cards: Card[]; strings: Str[]; board: { w: number; h: number }; canWrite: boolean; which: 'gm' | 'party' | 'player' }

const KIND: Record<Kind, { label: string; icon: string }> = {
  note: { label: 'Note', icon: 'fa-note-sticky' },
  thread: { label: 'Thread', icon: 'fa-route' },
  clue: { label: 'Clue', icon: 'fa-magnifying-glass' },
  person: { label: 'Person', icon: 'fa-user' },
  place: { label: 'Place', icon: 'fa-location-dot' },
  session: { label: 'Session', icon: 'fa-calendar-day' },
};
const CARD_W = 200;
/** Where a card's pin sits, in board units. */
const pin = (c: Card) => ({ x: c.x + CARD_W / 2, y: c.y + 10 });
/** A string sags a little, like real string. */
const sag = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2 + Math.min(80, Math.hypot(b.x - a.x, b.y - a.y) / 6);
  return { d: `M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`, knot: { x: (a.x + 2 * mx + b.x) / 4, y: (a.y + 2 * my + b.y) / 4 } };
};

/** The GM's page: their own board, the party's, and each player's (to read). */
function ClueBoardPage() {
  const { members } = useWorld();
  const players = members.filter((m) => m.role === 'player');
  const [which, setWhich] = useState('gm');
  return (
    <div className="page wide cb-page">
      <PageHead title="Clue board" lead="Session notes on a cork board. Drag cards anywhere. Tap a card’s pin, then another’s, to tie red string between them; tap a knot to cut it. A thread needs no arc: let it branch." />
      <Tabs label="Board" value={which} onChange={setWhich} items={[['gm', 'My board'], ['party', 'Party board'], ...players.map((p) => [p.id, `${p.character_name || p.display_name}’s`] as [string, string])]} />
      <ClueBoard key={which} board={which} />
    </div>
  );
}

/** One board. `board`: 'gm', 'party', 'me' or (for the GM) a player's account id. */
export function ClueBoard({ board }: { board: string }) {
  const { w } = useWorld();
  const data = useLoad<Board>(() => w.call('GET', `/clueboard?board=${encodeURIComponent(board)}`), [w, board], ['clueboard']);
  const act = useAction();
  const href = useLinkHref();
  const [cards, setCards] = useState<Card[]>([]);
  const [tying, setTying] = useState<string | null>(null);
  const [open, setOpen] = useState<Card | 'new' | null>(null);
  const [note, setNote] = useState('');
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);
  useEffect(() => { if (data.data && !drag.current) setCards(data.data.cards); }, [data.data]);

  if (data.error && !data.data) return <ErrorBox error={data.error} />;
  if (!data.data) return <Loading what="the board" />;
  const size = data.data.board;
  const canWrite = data.data.canWrite;
  const strings = data.data.strings;
  const byId = new Map(cards.map((c) => [c.id, c]));

  const at = (e: { clientX: number; clientY: number }) => {
    const r = wrap.current!.getBoundingClientRect();
    return { x: e.clientX - r.left + wrap.current!.scrollLeft, y: e.clientY - r.top + wrap.current!.scrollTop };
  };
  const down = (e: RPointerEvent, c: Card) => {
    if (!canWrite || (e.target as HTMLElement).closest('button')) return;
    const p = at(e);
    drag.current = { id: c.id, dx: p.x - c.x, dy: p.y - c.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: RPointerEvent) => {
    const g = drag.current;
    if (!g) return;
    const p = at(e);
    const x = Math.max(0, Math.min(size.w - CARD_W, Math.round(p.x - g.dx)));
    const y = Math.max(0, Math.min(size.h - 60, Math.round(p.y - g.dy)));
    g.moved = true;
    setCards((cs) => cs.map((c) => (c.id === g.id ? { ...c, x, y } : c)));
  };
  const up = (c: Card) => {
    const g = drag.current;
    drag.current = null;
    if (!g) return;
    if (!g.moved) { setOpen(c); return; }
    const now = cards.find((k) => k.id === c.id);
    if (now) void act.run(() => w.call('PATCH', `/clueboard/cards/${c.id}`, { x: now.x, y: now.y }));
  };
  const tapPin = (c: Card) => {
    if (!canWrite) return;
    if (!tying) { setTying(c.id); setNote(`Now tap the pin on the card to tie “${c.title}” to.`); return; }
    if (tying === c.id) { setTying(null); setNote(''); return; }
    const a = tying;
    setTying(null); setNote('');
    void act.run(async () => { await w.call('POST', '/clueboard/strings', { a, b: c.id }); await data.reload(); });
  };
  const cut = (s: Str) => {
    if (!canWrite || !window.confirm('Cut this string?')) return;
    void act.run(async () => { await w.call('DELETE', `/clueboard/strings/${s.id}`); await data.reload(); });
  };
  const pinThreads = () => void act.run(async () => {
    const r = await w.call<{ added: number }>('POST', '/clueboard/pin-threads', { board });
    const mineOnly = data.data?.which !== 'gm';
    setNote(r.added ? `Pinned up ${r.added} ${mineOnly ? (r.added === 1 ? 'goal' : 'goals') : r.added === 1 ? 'thread' : 'threads'}.` : mineOnly ? 'Every goal of yours is already on the board.' : 'Every open thread is already on the board.');
    await data.reload();
  });
  /** A new card lands in the middle of what is on screen. */
  const spot = () => {
    const el = wrap.current;
    if (!el) return { x: 40, y: 40 };
    return { x: Math.max(0, Math.min(size.w - CARD_W, Math.round(el.scrollLeft + el.clientWidth / 2 - CARD_W / 2))), y: Math.max(0, Math.round(el.scrollTop + el.clientHeight / 3)) };
  };

  return (
    <div className="cb-one">
      <style>{CSS}</style>
      <div className="row cb-tools">
        {canWrite ? <>
          <button type="button" className="primary" onClick={() => setOpen('new')} data-testid="cb-add"><i className="fa-solid fa-plus" aria-hidden="true" /> Add a card</button>
          {data.data.which !== 'party' && <button type="button" onClick={pinThreads} disabled={act.busy} data-testid="cb-pin-threads"><i className="fa-solid fa-thumbtack" aria-hidden="true" /> {data.data.which === 'gm' ? 'Pin up open threads' : 'Pin up my goals'}</button>}
        </> : <span className="small muted" data-testid="cb-readonly">Their own board: you can look, not change it.</span>}
        {data.data.which === 'party' && <span className="small muted">Everyone at the table can add to this one.</span>}
        {tying && <button type="button" onClick={() => { setTying(null); setNote(''); }}>Stop tying</button>}
        {note && <span className="small muted" role="status">{note}</span>}
      </div>
      <ErrorBox error={act.error} />
      <div className="cb-wrap" ref={wrap} data-testid="cb-board">
        <div className="cb-board" style={{ width: size.w, height: size.h }}>
          {cards.map((c) => (
            <article key={c.id} className={`cb-card k-${c.kind}${tying === c.id ? ' tying' : ''}${canWrite ? '' : ' ro'}`} style={{ left: c.x, top: c.y, width: CARD_W }}
              data-testid={`cb-card-${c.id}`} onPointerDown={(e) => down(e, c)} onPointerMove={move} onPointerUp={() => up(c)}>
              <button type="button" className="cb-pin" aria-label={tying ? `Tie string to ${c.title}` : `Tie string from ${c.title}`} onClick={() => tapPin(c)} data-testid="cb-pin" />
              <div className="cb-kind"><i className={`fa-solid ${KIND[c.kind].icon}`} aria-hidden="true" /> {KIND[c.kind].label}</div>
              <strong className="cb-title">{c.title}</strong>
              {c.text && <p className="cb-text">{c.text}</p>}
              {c.link && ('hidden' in c.link
                ? <span className="cb-link hidden" data-testid="cb-link"><i className="fa-solid fa-lock" aria-hidden="true" /> A linked page you can’t see</span>
                : <Link className="cb-link" to={href(c.link)} data-testid="cb-link" onPointerDown={(e) => e.stopPropagation()}><i className={`fa-solid ${LINK_ICON[c.link.kind] ?? 'fa-link'}`} aria-hidden="true" /> {c.link.title === c.title || c.link.kind === 'mark' ? (LINK_OPEN[c.link.kind] ?? 'Open') : c.link.title}</Link>)}
            </article>
          ))}
          <svg className="cb-strings" width={size.w} height={size.h} aria-hidden="false">
            {strings.map((s) => {
              const a = byId.get(s.a), b = byId.get(s.b);
              if (!a || !b) return null;
              const { d, knot } = sag(pin(a), pin(b));
              return (
                <g key={s.id} data-testid="cb-string">
                  <path d={d} className="cb-string" />
                  <circle cx={knot.x} cy={knot.y} r={7} className="cb-knot" role="button" tabIndex={0} aria-label={`Cut the string between ${a.title} and ${b.title}`}
                    onClick={() => cut(s)} onKeyDown={(e) => { if (e.key === 'Enter') cut(s); }}><title>{s.label ? `${s.label}: tap to cut` : 'Tap to cut'}</title></circle>
                  {s.label && <text x={knot.x + 10} y={knot.y + 4} className="cb-label">{s.label}</text>}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
      {!cards.length && <p className="small muted cb-empty">{canWrite ? 'Nothing pinned up yet. Add a card for a clue, a person or a hunch.' : 'Nothing pinned up yet.'}</p>}
      {open && canWrite && <CardForm key={open === 'new' ? 'new' : open.id} board={board} card={open === 'new' ? null : open} spot={spot} onDone={() => { setOpen(null); void data.reload(); }} />}
    </div>
  );
}

function CardForm({ board, card, spot, onDone }: { board: string; card: Card | null; spot: () => { x: number; y: number }; onDone: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [kind, setKind] = useState<Kind>(card?.kind ?? 'note');
  const [title, setTitle] = useState(card?.title ?? '');
  const [text, setText] = useState(card?.text ?? '');
  const [link, setLink] = useState<CardLink>(card?.link ?? null);
  const linkBody = link && !('hidden' in link) ? { kind: link.kind, id: link.id } : null;
  const save = (e: FormEvent) => { e.preventDefault(); void act.run(async () => {
    // A hidden link (the GM's, on the party board) is kept as it is: leave it out so the server keeps it.
    const keep = link && 'hidden' in link ? {} : { link: linkBody };
    if (card) await w.call('PATCH', `/clueboard/cards/${card.id}`, { kind, title: title.trim(), text, ...keep });
    else await w.call('POST', '/clueboard/cards', { board, kind, title: title.trim(), text, ...spot(), ...(linkBody ? { link: linkBody } : {}) });
    onDone();
  }); };
  /** My card, put up on the party board too (a copy: the two move and change on their own). */
  const copy = () => { if (card) void act.run(async () => { await w.call('POST', '/clueboard/cards', { board: 'party', kind, title: title.trim(), text, x: card.x, y: card.y, ...(linkBody ? { link: linkBody } : {}) }); setCopied(true); }); };
  const [copied, setCopied] = useState(false);
  const remove = () => { if (card && window.confirm(`Take “${card.title}” off the board? Its strings go too.`)) void act.run(async () => { await w.call('DELETE', `/clueboard/cards/${card.id}`); onDone(); }); };
  return (
    <form className="card stack cb-form" onSubmit={save} data-testid="cb-form">
      <h3>{card ? 'Edit card' : 'Add a card'}</h3>
      <div className="cb-form-row">
        <Field label="Kind"><select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{(Object.keys(KIND) as Kind[]).map((k) => <option key={k} value={k}>{KIND[k].label}</option>)}</select></Field>
        <Field label="Title"><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required /></Field>
      </div>
      <Field label="Note"><textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} /></Field>
      <LinkPicker value={link} onChange={(l) => { setLink(l); if (l && !('hidden' in l) && !title.trim()) setTitle(l.title); }} />
      <ErrorBox error={act.error} />
      <div className="row">
        <button type="submit" className="primary" disabled={act.busy || !title.trim()}>{card ? 'Save' : 'Pin it up'}</button>
        <button type="button" onClick={onDone}>Cancel</button>
        {card && board !== 'party' && <button type="button" onClick={copy} disabled={act.busy || copied} data-testid="cb-share">{copied ? 'On the party board' : <><i className="fa-solid fa-share-nodes" aria-hidden="true" /> Share to the party board</>}</button>}
        {card && <button type="button" className="danger" onClick={remove} disabled={act.busy}>Take it down</button>}
      </div>
    </form>
  );
}

export interface Hit { kind: LinkKind; id: string; title: string; sub: string }

/**
 * Search what a note or card can point at: library pages, Compendium entries and (with `notes`) the searcher's own
 * journal entries and goals (a player) or Minerva's notes (the GM). Each only as this viewer may read it.
 */
export function useFind(q: string, notes = true): Hit[] {
  const { w, isGM } = useWorld();
  const [hits, setHits] = useState<Hit[]>([]);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setHits([]); return; }
    let live = true;
    const low = t.toLowerCase();
    const mine = !notes ? Promise.resolve([] as Hit[])
      : isGM
        ? w.call<{ pages: { rel: string; title: string; type?: string }[] }>('GET', '/minerva/pages?prefix=').then((r) => r.pages.filter((p) => p.title.toLowerCase().includes(low)).slice(0, 5).map((p) => ({ kind: 'note' as const, id: p.rel, title: p.title, sub: `Minerva · ${p.type ?? 'note'}` }))).catch(() => [])
        : w.call<{ journal: any[]; goals: any[]; notes: any[] }>('GET', '/minerva/me').then((m) => [...m.goals.map((g) => [g, 'My goal'] as const), ...m.journal.map((j) => [j, 'My journal'] as const), ...m.notes.map((n) => [n, 'My notes'] as const)]
          .filter(([v]) => v.rel && `${v.title} ${v.body}`.toLowerCase().includes(low)).slice(0, 5).map(([v, sub]) => ({ kind: 'note' as const, id: String(v.rel), title: String(v.title), sub }))).catch(() => []);
    const timer = setTimeout(() => {
      void Promise.all([
        w.call<any[]>('GET', `/library/search?q=${encodeURIComponent(t)}`).catch(() => []),
        w.call<{ entries: any[] }>('GET', `/compendium?q=${encodeURIComponent(t)}&limit=6`).catch(() => ({ entries: [] })),
        mine,
      ]).then(([pages, comp, own]) => {
        if (!live) return;
        setHits([
          ...own,
          ...(Array.isArray(pages) ? pages : []).filter((p: any) => !String(p.path ?? '').startsWith('Minerva/')).slice(0, 6).map((p: any) => ({ kind: 'page' as const, id: String(p.id), title: String(p.title), sub: 'Library' })),
          ...(comp.entries ?? []).slice(0, 6).map((e: any) => ({ kind: 'compendium' as const, id: String(e.id), title: String(e.name), sub: `Compendium · ${e.kind}` })),
        ]);
      });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q, w, isGM, notes]);
  return hits;
}

/** A search box with a short list of hits under it; tapping one hands it over. */
export function FindBox({ label, help, placeholder, notes = true, onPick, testid = 'cb-link-search' }: { label: string; help?: string; placeholder: string; notes?: boolean; onPick: (h: Hit) => void; testid?: string }) {
  const [q, setQ] = useState('');
  const hits = useFind(q, notes);
  return (
    <div className="cb-picker">
      <style>{FIND_CSS}</style>
      <Field label={label} help={help}><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} data-testid={testid} /></Field>
      {hits.length > 0 && (
        <ul className="cb-hits" role="listbox" aria-label={label}>
          {hits.map((h) => (
            <li key={`${h.kind}:${h.id}`}><button type="button" className="cb-hit" onClick={() => { onPick(h); setQ(''); }} data-testid="cb-hit">
              <strong>{h.title}</strong> <span className="tiny muted">{h.sub}</span>
            </button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Find a page, Compendium entry or note to tie a card to. */
function LinkPicker({ value, onChange }: { value: CardLink; onChange: (l: CardLink) => void }) {
  if (value) {
    return (
      <div className="cb-linked row">
        <span className="small"><i className="fa-solid fa-link" aria-hidden="true" /> Linked: {'hidden' in value ? 'a page you can’t see' : value.title}</span>
        {!('hidden' in value) && <button type="button" className="btn small" onClick={() => onChange(null)} data-testid="cb-unlink">Remove link</button>}
      </div>
    );
  }
  return <FindBox label="Link to a page" help="A library page, Biblio article, Compendium entry or one of your notes. Map pins: use Pin to clue board on the map." placeholder="Search the library, Compendium and your notes" onPick={(h) => onChange({ kind: h.kind, id: h.id, title: h.title })} />;
}

/**
 * "Pin to clue board" for a library page or Compendium entry: drops a linked card on your own board or the party's.
 * The GM's own board is "My board" for the GM; for a player it is theirs.
 */
export function PinButton({ link, title, text = '', kind = 'clue' }: { link?: { kind: LinkKind; id: string }; title: string; text?: string; kind?: Kind }) {
  const { w, isGM, info } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [open, setOpen] = useState(false);
  if (info.role === 'guest') return null;
  const pin = (board: string) => void act.run(async () => {
    await w.call('POST', '/clueboard/cards', { board, kind, title: title.slice(0, 120), text: text.slice(0, 4000), ...(link ? { link } : {}), x: 40 + Math.round(Math.random() * 600), y: 40 + Math.round(Math.random() * 300) });
    setOpen(false);
    toast(board === 'party' ? 'Pinned to the party board' : 'Pinned to your clue board');
  });
  return (
    <span className="cb-pinbtn">
      <style>{'.cb-pinbtn{display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap}.cb-pinmenu{display:inline-flex;gap:6px}'}</style>
      <button type="button" className="btn small" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="pin-to-board"><i className="fa-solid fa-thumbtack" aria-hidden="true" /> Pin to clue board</button>
      {open && (
        <span className="cb-pinmenu" role="group" aria-label="Which board">
          <button type="button" className="btn small" disabled={act.busy} onClick={() => pin(isGM ? 'gm' : 'me')} data-testid="pin-mine">My board</button>
          <button type="button" className="btn small" disabled={act.busy} onClick={() => pin('party')} data-testid="pin-party">Party board</button>
        </span>
      )}
      {act.error && <ErrorBox error={act.error} />}
      {toastNode}
    </span>
  );
}

const CSS = `
.cb-tools { gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; }
.cb-wrap { position: relative; overflow: auto; height: min(72vh, 900px); border-radius: 10px; border: 10px solid #5b3a22; box-shadow: inset 0 0 30px rgba(0,0,0,.45); background: #b88a5a; touch-action: pan-x pan-y; }
.cb-board { position: relative; background-color: #c49a6c;
  background-image: radial-gradient(rgba(90,55,25,.25) 1px, transparent 1.5px), radial-gradient(rgba(255,235,200,.18) 1px, transparent 1.5px);
  background-size: 7px 7px, 11px 11px; background-position: 0 0, 3px 5px; }
.cb-card { position: absolute; padding: 22px 12px 12px; color: #2b2116; background: #fbf6ec; box-shadow: 0 3px 8px rgba(0,0,0,.35); cursor: grab; user-select: none; touch-action: none; border-radius: 2px; }
.cb-card:active { cursor: grabbing; }
.cb-card.ro { cursor: default; }
.cb-one { margin-top: 10px; }
.cb-empty { margin: 6px 0 0; }
.cb-card:nth-child(3n) { transform: rotate(-1.5deg); } .cb-card:nth-child(3n+1) { transform: rotate(1.2deg); }
.cb-card.k-clue { background: #fbe9a6; } .cb-card.k-thread { background: #f6e7cf; } .cb-card.k-person { background: #fff; border: 8px solid #fff; border-bottom-width: 22px; padding-top: 14px; }
.cb-card.k-place { background: #e3edf2; } .cb-card.k-session { background: #eadfcd; }
.cb-card.tying { outline: 3px solid #c0262d; }
.cb-pin { position: absolute; top: 4px; left: 50%; width: 16px; height: 16px; margin-left: -8px; border-radius: 50%; border: 0; padding: 0; background: radial-gradient(circle at 35% 35%, #ff7a7a, #c0262d 60%, #7a1015); box-shadow: 0 2px 3px rgba(0,0,0,.4); cursor: crosshair; min-height: 0; }
.cb-pin::after { content: ''; position: absolute; inset: -12px; }
.cb-kind { font-size: .72rem; text-transform: uppercase; letter-spacing: .06em; opacity: .65; }
.cb-link { display: inline-flex; gap: 5px; align-items: center; margin-top: 6px; font-size: .82rem; color: #7a1f12; text-decoration: underline; }
.cb-link.hidden { color: #6b5a48; text-decoration: none; font-style: italic; }
.cb-linked { gap: 10px; align-items: center; flex-wrap: wrap; }
.cb-pinbtn { display: inline-flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.cb-pinmenu { display: inline-flex; gap: 6px; }
.cb-title { display: block; margin: 2px 0 4px; font-size: 1rem; line-height: 1.25; }
.cb-text { margin: 0; font-size: .86rem; white-space: pre-wrap; max-height: 9em; overflow: hidden; }
.cb-strings { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
.cb-string { fill: none; stroke: #a4161a; stroke-width: 2.5; filter: drop-shadow(0 2px 1px rgba(0,0,0,.3)); }
.cb-knot { fill: #a4161a; pointer-events: all; cursor: pointer; opacity: .85; }
.cb-knot:hover, .cb-knot:focus { fill: #ff4d4d; outline: none; }
.cb-label { font-size: 13px; fill: #2b2116; paint-order: stroke; stroke: #f3e4c8; stroke-width: 3px; }
.cb-form { margin-top: 12px; max-width: 640px; }
.cb-form-row { display: grid; grid-template-columns: minmax(120px, 160px) 1fr; gap: 10px; }
@media (max-width: 600px) { .cb-form-row { grid-template-columns: 1fr; } .cb-wrap { height: 64vh; } }
`;

const feature: WebFeature = {
  id: 'clueboard',
  gmRoutes: [{ path: 'clueboard', element: <ClueBoardPage /> }],
  gmNav: [{ to: 'clueboard' }],
};
export default feature;

const FIND_CSS = `
.cb-hits { list-style: none; margin: 4px 0 0; padding: 0; border: 1px solid var(--line); border-radius: 8px; max-height: 240px; overflow: auto; }
.cb-hit { display: block; width: 100%; text-align: left; padding: 8px 10px; border: 0; border-bottom: 1px solid var(--line); background: none; color: inherit; font: inherit; cursor: pointer; }
.cb-hit:hover, .cb-hit:focus { background: var(--panel-2); }
`;
