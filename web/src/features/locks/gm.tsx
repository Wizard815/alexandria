// The GM's side: lock a page, hide something to find, give a page to a player, and sell a clue through the Broker.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { coins, parseCoins, when } from '../../lib/format.ts';
import { availableLinks } from '../../lib/playerNav.ts';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Tabs, useAction } from '../../ui/index.tsx';
import { Chip } from '../../ui/blocks.tsx';
import { MoreMenu } from '../../ui/MoreMenu.tsx';
import { CANDLE_NAMES, CandleArt, DialArt, MouseArt, OwlArt, BoxArt, SHAPE_NAMES, ShapeArt } from './art.tsx';
import { RUNES, RunePlate } from './puzzles.tsx';
import type { FullPuzzle, GmView, Look, NotesName, PageParts, PuzzleType, Shape, Suggestion, Suggestions, Thing } from './types.ts';

interface PageRef { id: string; title: string; visibility?: string; kind?: string }
const PUZZLES: Record<PuzzleType, [string, string]> = {
  none: ['Nothing to solve', 'Finding it is enough.'],
  word: ['Code word or riddle', 'Players type a word, a pass phrase or the answer to a riddle.'],
  letters: ['Shuffled letters', 'Players put the letters of a word back in order.'],
  cipher: ['Cipher wheel', 'Every letter of a message is moved along the alphabet. Players turn a wheel until it reads right.'],
  runes: ['Runes', 'Players press symbols in the right order. Put the order in a page, a picture or a rhyme.'],
  candles: ['Three candles', 'Players light them in the right order.'],
  rings: ['A box with rings', 'Players turn three rings until the line on them runs straight.'],
  chase: ['A mouse to catch', 'It gets away a few times first.'],
  dial: ['A dial with empty hollows', 'Players find its pieces on other pages, carry them here and put them in.'],
};
const SHAPES = Object.keys(SHAPE_NAMES) as Shape[];
/** What something hidden is, in one choice: how it looks, or the game it is. */
type What = 'glint' | 'owl' | 'box' | 'candles' | 'chase' | 'rings' | 'dial';
const WHATS: Record<What, [string, string]> = {
  glint: ['A small glint', 'Faint, for players who look closely.'], owl: ['A wooden owl', 'Good for a line of lore. It stays, and says it again.'], box: ['A small box', 'With a riddle or runes to open it, if you like.'],
  candles: PUZZLES.candles, chase: PUZZLES.chase, rings: PUZZLES.rings, dial: PUZZLES.dial,
};
const ON_PAGE: PuzzleType[] = ['candles', 'chase', 'rings', 'dial'];
const whatOf = (t?: Thing): What => (!t ? 'glint' : ON_PAGE.includes(t.puzzle.type) ? t.puzzle.type as What : t.look === 'owl' || t.look === 'box' ? t.look : 'glint');
const blank = (k: What): FullPuzzle => (k === 'candles' ? { type: k, order: [] } : k === 'chase' ? { type: k, times: 3 } : k === 'dial' ? { type: k, shapes: ['sun', 'moon', 'flame'] } : k === 'rings' ? { type: k } : { type: 'none' });
const LookArt = ({ look }: { look: Look }) => <span className="lk-look" aria-hidden="true">{look === 'owl' ? <OwlArt size={34} /> : look === 'mouse' ? <MouseArt size={44} /> : look === 'box' ? <BoxArt size={44} /> : look === 'candles' ? <CandleArt n={1} lit /> : look === 'dial' ? <DialArt size={42} /> : null}</span>;
const usePlayers = () => useWorld().members.filter((m) => m.role === 'player');
/** Pages of the app something can be hidden on, by the name players know. */
function usePlaces() {
  const { info } = useWorld();
  return useMemo(() => availableLinks(info.settings).filter((l) => l.to !== 'secrets').map((l) => ({ at: `app:${l.to || 'home'}`, label: l.label })), [info.settings]);
}

/** Find a library page by its title. */
function PagePick({ label, help, value, onPick }: { label: string; help?: string; value: PageRef | null; onPick: (p: PageRef | null) => void }) {
  const { w } = useWorld();
  const pages = useLoad<PageRef[]>(() => w.call('GET', '/library/pages'), [w]);
  const [q, setQ] = useState('');
  const hits = q.trim() ? (pages.data ?? []).filter((p) => p.title.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 30) : [];
  if (value) return <div className="field"><span className="label">{label}</span><div className="row"><Chip icon="fa-file-lines">{value.title}</Chip><button type="button" className="btn small ghost" onClick={() => onPick(null)}>Choose another</button></div></div>;
  return (
    <div className="stack tight">
      <Field label={label} help={help}><input type="search" value={q} placeholder="Type part of its title" onChange={(e) => setQ(e.target.value)} /></Field>
      {q.trim() && <ul className="lk-pick">{hits.map((p) => <li key={p.id}><button type="button" className="btn small ghost" onClick={() => { onPick(p); setQ(''); }}>{p.title}</button></li>)}{pages.data && !hits.length && <li className="small muted">No page has that in its title.</li>}</ul>}
    </div>
  );
}

function PuzzleFields({ value, onChange, allowNone }: { value: FullPuzzle; onChange: (p: FullPuzzle) => void; allowNone: boolean }) {
  const set = (b: Partial<FullPuzzle>) => onChange({ ...value, ...b });
  const order = value.order ?? [];
  return (
    <>
      <Field label="How it opens" help={PUZZLES[value.type][1]}>
        <select value={value.type} onChange={(e) => set({ type: e.target.value as PuzzleType })}>{(Object.keys(PUZZLES) as PuzzleType[]).filter((k) => !ON_PAGE.includes(k) && (allowNone || k !== 'none')).map((k) => <option key={k} value={k}>{PUZZLES[k][0]}</option>)}</select>
      </Field>
      {value.type === 'word' && <Field label="What opens it" help="One per line when several answers are right. Capitals, spaces and punctuation don't matter."><textarea rows={2} value={(value.answers ?? []).join('\n')} onChange={(e) => set({ answers: e.target.value.split('\n') })} /></Field>}
      {value.type === 'letters' && <Field label="The word" help="3 to 24 letters."><input value={value.word ?? ''} maxLength={40} onChange={(e) => set({ word: e.target.value })} /></Field>}
      {value.type === 'cipher' && <Field label="The message" help="Players see it scrambled. Use words in A to Z."><textarea rows={2} maxLength={300} value={value.text ?? ''} onChange={(e) => set({ text: e.target.value })} /></Field>}
      {value.type === 'runes' && (
        <div className="stack tight"><b className="small">The right order (3 to 8)</b>
          <div className="row wrap">{order.length ? order.map((n, i) => <Chip key={i} tone="gold" icon={RUNES[n][1]}>{RUNES[n][0]}</Chip>) : <span className="small muted">Press the runes in order.</span>}{order.length > 0 && <button type="button" className="btn small ghost" onClick={() => set({ order: [] })}>Start over</button>}</div>
          <RunePlate disabled={order.length >= 8} onPress={(n) => set({ order: [...order, n] })} />
        </div>
      )}
      {value.type !== 'none' && <Field label="Riddle or question (optional)" help="Players read this above the puzzle."><textarea rows={2} maxLength={600} value={value.question ?? ''} onChange={(e) => set({ question: e.target.value })} /></Field>}
    </>
  );
}

/** The games played on the page. */
function GameFields({ value, onChange }: { value: FullPuzzle; onChange: (p: FullPuzzle) => void }) {
  const set = (b: Partial<FullPuzzle>) => onChange({ ...value, ...b });
  const order = value.order ?? [];
  const shapes = value.shapes ?? [];
  return (
    <>
      {value.type === 'candles' && (
        <div className="stack tight"><b className="small">The right order</b>
          <div className="row wrap">{order.length ? order.map((n) => <Chip key={n} tone="gold">{CANDLE_NAMES[n]}</Chip>) : <span className="small muted">Press the candles in order.</span>}{order.length > 0 && <button type="button" className="btn small ghost" onClick={() => set({ order: [] })}>Start over</button>}</div>
          <div className="lk-candles" role="group" aria-label="Candles">{[2, 1, 0].map((n) => <button key={n} type="button" className="lk-thing" aria-label={CANDLE_NAMES[n]} aria-pressed={order.includes(n)} disabled={order.includes(n)} onClick={() => set({ order: [...order, n] })}><CandleArt n={n} lit={order.includes(n)} /></button>)}</div>
        </div>
      )}
      {value.type === 'chase' && <Field label="How often it must be caught"><select value={value.times ?? 3} onChange={(e) => set({ times: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>}
      {value.type === 'dial' && (
        <div className="stack tight"><b className="small">The pieces it takes (2 to 5)</b>
          <div className="row wrap" role="group" aria-label="The pieces it takes">{SHAPES.map((x) => <button key={x} type="button" className={`btn small${shapes.includes(x) ? ' on' : ''}`} aria-pressed={shapes.includes(x)} onClick={() => set({ shapes: SHAPES.filter((y) => (y === x ? !shapes.includes(x) : shapes.includes(y))) })}><ShapeArt shape={x} size={22} /> {SHAPE_NAMES[x]}</button>)}</div>
          <span className="small muted">Then hide something else for each piece, and choose the piece under “What they get”.</span>
        </div>
      )}
      {(value.type === 'candles' || value.type === 'dial') && <Field label={value.type === 'candles' ? 'Clue beside them (optional)' : 'Words beside it (optional)'} help={value.type === 'candles' ? 'Or leave it empty and put the clue in the page itself.' : undefined}><textarea rows={2} maxLength={600} value={value.question ?? ''} onChange={(e) => set({ question: e.target.value })} /></Field>}
    </>
  );
}

/** Make or change a locked page (door) or a hidden find (mark). */
function ThingModal({ kind, thing, page, things = [], onClose, onSaved }: { kind: 'door' | 'mark'; thing?: Thing; things?: Thing[]; page?: PageRef; onClose: () => void; onSaved?: () => void }) {
  const { w } = useWorld();
  const places = usePlaces();
  const act = useAction();
  const door = kind === 'door';
  const named = (p?: PageRef | null) => (p ? (p.visibility === 'party' ? p.title : 'A locked page') : '');
  const [pg, setPg] = useState<PageRef | null>(page ?? null);
  const [label, setLabel] = useState(thing?.label ?? named(page));
  const [hint, setHint] = useState(thing?.hint ?? '');
  const [puzzle, setPuzzle] = useState<FullPuzzle>(thing?.puzzle ?? { type: door ? 'word' : 'none' });
  const [what, setWhat] = useState<What>(whatOf(thing));
  const game = ON_PAGE.includes(what as PuzzleType);
  const dials = things.filter((t) => t.puzzle.type === 'dial' && t.id !== thing?.id);
  const [piece, setPiece] = useState(thing?.reward.piece ? `${thing.reward.piece.of}|${thing.reward.piece.shape}` : '');
  const givenBy = (of: string, shape: Shape) => things.find((t) => t.id !== thing?.id && t.reward.piece?.of === of && t.reward.piece.shape === shape);
  const [finder, setFinder] = useState(thing?.opens === 'finder');
  const [inside, setInside] = useState(true);
  const [spots, setSpots] = useState<{ at: string; label: string; top?: boolean }[]>(thing?.spots.map((s) => ({ at: s.at, top: !!s.top, label: s.title ?? places.find((p) => p.at === s.at)?.label ?? s.at.slice(4) })) ?? []);
  const [text, setText] = useState(thing?.reward.text ?? '');
  const [item, setItem] = useState(thing?.reward.item ?? '');
  const [qty, setQty] = useState(String(thing?.reward.qty ?? 1));
  const [money, setMoney] = useState(thing?.reward.cp ? coins(thing.reward.cp) : '');
  const addSpot = (s: { at: string; label: string }) => setSpots((l) => (l.some((x) => x.at === s.at) ? l : game ? [{ ...s, top: l[0]?.top }] : [...l, s]));
  const choose = (k: What) => { setWhat(k); if (ON_PAGE.includes(k as PuzzleType)) { setPuzzle(thing?.puzzle.type === k ? thing.puzzle : blank(k)); setSpots((l) => l.slice(0, 1)); } else if (game) setPuzzle({ type: 'none' }); if (!label.trim() || Object.values(WHATS).some((x) => x[0] === label)) setLabel(k === 'glint' ? '' : WHATS[k][0]); };
  const unready = !door && (!spots.length || (puzzle.type === 'candles' && (puzzle.order ?? []).length < 3) || (puzzle.type === 'dial' && (puzzle.shapes ?? []).length < 2));
  const save = () => act.run(async () => {
    const cp = money.trim() ? parseCoins(money) : 0;
    if (cp === null || cp < 0) throw new Error('Write the coins like "12 gp 5 sp"');
    const body = { label, hint, puzzle, opens: finder ? 'finder' : 'party', reward: { text, item, qty: Number(qty) || 1, cp, ...(piece && what !== 'dial' ? { piece: { of: piece.split('|')[0], shape: piece.split('|')[1] } } : {}) }, ...(door ? {} : { look: what, spots: spots.map((s) => ({ at: s.at, top: !!s.top })) }) };
    if (thing) await w.call('PATCH', `/locks/things/${thing.id}`, body);
    else await w.call('POST', '/locks/things', { ...body, kind, ...(pg ? { pageId: pg.id, inside } : {}) });
    onSaved?.();
    onClose();
  });
  return (
    <Modal title={thing ? `Change “${thing.label}”` : door ? 'Lock a page' : 'Hide something to find'} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {door && !thing && <PagePick label="The page to lock" value={pg} onPick={(p) => { setPg(p); setLabel(named(p)); }} />}
        {!door && <Field label="What it is" help={WHATS[what][1]}><select value={what} onChange={(e) => choose(e.target.value as What)}>{(Object.keys(WHATS) as What[]).map((k) => <option key={k} value={k}>{WHATS[k][0]}</option>)}</select></Field>}
        <Field label={door ? 'Name on the door' : 'What it is called'} help={door ? 'Players see this in the library and on their Secrets page. Nothing else of the page reaches them until it opens.' : 'Players see this once they find it.'}><input value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} /></Field>
        {!door && (
          <div className="stack tight">
            <b className="small">Where it is hidden</b>
            <span className="small muted">{game ? 'One page: this is played right there.' : 'With more than one place, players must find every piece.'}</span>
            {spots.map((s) => (
              <div key={s.at} className="row wrap lk-spot">
                <span className="grow"><i className={`fa-solid ${s.at.startsWith('page:') ? 'fa-file-lines' : 'fa-window-maximize'}`} aria-hidden="true" /> {s.label}</span>
                <select className="input" aria-label={`Where on ${s.label}`} value={s.top ? 'top' : 'end'} onChange={(e) => setSpots((l) => l.map((x) => (x.at === s.at ? { ...x, top: e.target.value === 'top' } : x)))}><option value="end">At the end of the page</option><option value="top">On a shelf at the top</option></select>
                <button type="button" className="icon-btn" aria-label={`Take away ${s.label}`} onClick={() => setSpots((l) => l.filter((x) => x.at !== s.at))}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
              </div>
            ))}
            <select className="input" aria-label="Hide it on a page of the app" value="" onChange={(e) => { const p = places.find((x) => x.at === e.target.value); if (p) addSpot(p); }}><option value="">A page of the app…</option>{places.map((p) => <option key={p.at} value={p.at}>{p.label}</option>)}</select>
            <PagePick label="Or a library page" value={null} onPick={(p) => { if (p) addSpot({ at: `page:${p.id}`, label: p.title }); }} />
          </div>
        )}
        {game ? <GameFields value={puzzle} onChange={setPuzzle} /> : <PuzzleFields value={puzzle} onChange={setPuzzle} allowNone={!door} />}
        <Field label="Hint (optional)" help="Players can read this from the start. To sell a hint instead, leave this empty and use “Sell through the Broker” later."><input value={hint} maxLength={600} onChange={(e) => setHint(e.target.value)} /></Field>
        <details open={!door || !!(text || item || money)}>
          <summary>{door ? 'Also give a reward (optional)' : 'What they get'}</summary>
          <div className="stack" style={{ marginTop: 10 }}>
            <Field label="Text they read"><textarea rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <div className="row wrap">
              <Field label="Item"><input value={item} maxLength={120} onChange={(e) => setItem(e.target.value)} /></Field>
              <Field label="How many"><input inputMode="numeric" style={{ width: 80 }} value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, '').slice(0, 4))} /></Field>
              <Field label="Coins"><input style={{ width: 130 }} placeholder="12 gp 5 sp" value={money} onChange={(e) => setMoney(e.target.value)} /></Field>
            </div>
            {!door && what !== 'dial' && dials.length > 0 && (
              <Field label="A piece for a dial" help="It goes into their satchel, and they carry it to the dial.">
                <select value={piece} onChange={(e) => setPiece(e.target.value)}><option value="">No piece</option>
                  {dials.flatMap((t) => (t.puzzle.shapes ?? []).map((x) => { const by = givenBy(t.id, x); return <option key={`${t.id}|${x}`} value={`${t.id}|${x}`}>{SHAPE_NAMES[x]} for “{t.label}”{by ? ` (also from “${by.label}”)` : ''}</option>; }))}
                </select>
              </Field>
            )}
            {!door && !thing && <PagePick label="A page it opens (optional)" help="That page is locked until this is found." value={pg} onPick={setPg} />}
          </div>
        </details>
        <Field label="Who it is for"><select value={finder ? 'finder' : 'party'} onChange={(e) => setFinder(e.target.value === 'finder')}><option value="party">The whole party, once anyone solves it</option><option value="finder">Only the player who solves it</option></select></Field>
        {pg && !thing && <label className="lk-check"><input type="checkbox" checked={inside} onChange={(e) => setInside(e.target.checked)} /><span>Also lock the pages inside it</span></label>}
        <ErrorBox error={act.error} />
        <div className="row"><button className="btn primary" disabled={act.busy || (door && !thing && !pg) || unready}>{thing ? 'Save' : door ? 'Lock it' : 'Hide it'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

/** A puzzle across pages in one go: a dial, something on other pages for each of its three pieces, and an owl. Each is an ordinary find afterwards. */
function SetModal({ onClose, onDone }: { onClose: () => void; onDone: (s: string) => void }) {
  const { w } = useWorld();
  const places = usePlaces();
  const act = useAction();
  const first = (...ids: string[]) => ids.map((x) => `app:${x}`).find((x) => places.some((p) => p.at === x)) ?? places[0]?.at ?? '';
  const [at, setAt] = useState<Record<string, string>>({ dial: first('people', 'map'), candles: first('library'), chase: first('tavern', 'broker', 'messages'), rings: first('inventory'), owl: first('home') });
  const [text, setText] = useState('');
  const [lore, setLore] = useState('');
  const [pg, setPg] = useState<PageRef | null>(null);
  const rows: [string, string][] = [['dial', 'The star dial'], ['candles', 'Three candles (ember shard)'], ['chase', 'A mouse to catch (moon shard)'], ['rings', 'A box with rings (sun shard)'], ['owl', 'A wooden owl (your line of lore)']];
  const save = () => act.run(async () => {
    const made: string[] = [];
    const make = async (b: object) => { const { id } = await w.call<{ id: string }>('POST', '/locks/things', { kind: 'mark', ...b }); made.push(id); return id; };
    try {
      const of = await make({ label: 'The star dial', spots: [{ at: at.dial, top: true }], puzzle: { type: 'dial', shapes: ['sun', 'moon', 'flame'] }, reward: { text }, ...(pg ? { pageId: pg.id, inside: true } : {}) });
      await make({ label: 'Three candles', spots: [{ at: at.candles, top: true }], puzzle: { type: 'candles', order: [0, 1, 2], question: 'First the one that wears the glass,\nthen the tallest in its class,\nred comes last, or none will pass.' }, reward: { piece: { of, shape: 'flame' } } });
      await make({ label: 'A thieving mouse', spots: [{ at: at.chase }], puzzle: { type: 'chase', times: 3 }, reward: { piece: { of, shape: 'moon' } } });
      await make({ label: 'The ringed box', spots: [{ at: at.rings }], puzzle: { type: 'rings' }, reward: { piece: { of, shape: 'sun' } } });
      if (lore.trim()) await make({ label: 'The wooden owl', look: 'owl', spots: [{ at: at.owl, top: true }], opens: 'finder', reward: { text: lore } });
    } catch (e) {
      // All of it or none: what was made is taken away again.
      for (const id of made.reverse()) await w.call('DELETE', `/locks/things/${id}`).catch(() => {});
      throw e;
    }
    onDone('Hidden. Players can find it now.');
    onClose();
  });
  return (
    <Modal title="Hide a puzzle across pages" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="muted" style={{ margin: 0 }}>Players find three shards on different pages and carry them to a star dial. You can change or move each part afterwards.</p>
        {rows.map(([k, name]) => <Field key={k} label={name}><select value={at[k]} onChange={(e) => setAt((x) => ({ ...x, [k]: e.target.value }))}>{places.map((p) => <option key={p.at} value={p.at}>{p.label}</option>)}</select></Field>)}
        <Field label="What the owl says" help="Leave it empty for no owl."><textarea rows={2} maxLength={4000} value={lore} onChange={(e) => setLore(e.target.value)} /></Field>
        <Field label="What players read when the dial opens"><textarea rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <PagePick label="A page it opens (optional)" help="That page, and what is inside it, is locked until then." value={pg} onPick={setPg} />
        <ErrorBox error={act.error} />
        <div className="row"><button className="btn primary" disabled={act.busy || (!text.trim() && !pg)}>Hide it all</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

/** A clue or the answer itself, as an ordinary Broker offer. */
function SellModal({ thing, onClose, onDone }: { thing: Thing; onClose: () => void; onDone: (s: string) => void }) {
  const { w } = useWorld();
  const players = usePlayers();
  const act = useAction();
  const [what, setWhat] = useState<'hint' | 'answer'>('hint');
  const [title, setTitle] = useState(`Word about “${thing.label}”`);
  const [info, setInfo] = useState(thing.hint);
  const [price, setPrice] = useState('25 gp');
  const [to, setTo] = useState('party');
  const choose = (k: 'hint' | 'answer') => { setWhat(k); setInfo(k === 'hint' ? thing.hint : `What you need for “${thing.label}” is: ${thing.answer}`); };
  return (
    <Modal title="Sell through the Broker" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(async () => {
        const priceCp = parseCoins(price);
        if (priceCp === null || priceCp < 0) throw new Error('Write the price like "25 gp"');
        await w.call('POST', '/broker/offers', { title, teaser: what === 'hint' ? 'The Broker knows something that may help.' : 'The Broker knows exactly how to get in.', info, priceCp, targets: to === 'party' ? 'party' : [to], fallbackHours: 24 * 90 });
        onDone('The Broker is offering it now.');
        onClose();
      }); }}>
        <Tabs label="What to sell" value={what} onChange={choose} items={thing.answer ? [['hint', 'A hint'], ['answer', 'The answer']] : [['hint', 'A hint']]} />
        <Field label="What players see on the offer"><input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="What they get when they pay"><textarea rows={3} maxLength={4000} value={info} onChange={(e) => setInfo(e.target.value)} /></Field>
        <div className="row wrap">
          <Field label="Price"><input style={{ width: 130 }} value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          <Field label="Offer it to"><select value={to} onChange={(e) => setTo(e.target.value)}><option value="party">The whole party</option>{players.map((p) => <option key={p.id} value={p.id}>{p.character_name || p.display_name}</option>)}</select></Field>
        </div>
        <ErrorBox error={act.error} />
        <div className="row"><button className="btn primary" disabled={act.busy || !title.trim() || !info.trim()}>Offer it</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function OpenForModal({ thing, onClose }: { thing: Thing; onClose: () => void }) {
  const { w } = useWorld();
  const players = usePlayers();
  const act = useAction();
  const open = (to: string) => void act.run(async () => { await w.call('POST', `/locks/things/${thing.id}/open`, { to }); onClose(); });
  return (
    <Modal title={`Open “${thing.label}”`} onClose={onClose}>
      <div className="stack"><p className="muted" style={{ margin: 0 }}>They get the page and the reward without solving it.</p><ErrorBox error={act.error} />
        <button type="button" className="btn primary" disabled={act.busy} onClick={() => open('party')}>The whole party</button>
        {players.map((p) => <button key={p.id} type="button" className="btn" disabled={act.busy} onClick={() => open(p.id)}>{p.character_name || p.display_name}</button>)}
      </div>
    </Modal>
  );
}

function ThingRow({ t, things, onEdit, onSell, onOpen }: { t: Thing; things: Thing[]; onEdit: () => void; onSell: () => void; onOpen: () => void }) {
  const { w, info } = useWorld();
  const places = usePlaces();
  const act = useAction();
  const door = t.kind === 'door';
  const unseen = t.spots.filter((s) => !s.seen);
  const solved = t.progress.filter((p) => p.solvedAt);
  const gives = [t.reward.item && `${t.reward.qty > 1 ? `${t.reward.qty} × ` : ''}${t.reward.item}`, t.reward.cp && coins(t.reward.cp), t.reward.text && 'a text', t.reward.piece && `${SHAPE_NAMES[t.reward.piece.shape].toLowerCase()} for “${things.find((x) => x.id === t.reward.piece!.of)?.label ?? 'a dial that is gone'}”`].filter(Boolean).join(', ');
  return (
    <div className="card stack tight" data-testid="lock-row">
      <div className="lk-row">
        <div className="stack tight">
          <b className="lk-name">{door || t.look === 'glint' ? <i className={`fa-solid ${door ? 'fa-lock' : 'fa-star-of-life'}`} aria-hidden="true" /> : <LookArt look={t.look} />} {t.label}</b>
          {t.page && <span className="small muted">{door ? 'Page' : 'Opens the page'}: {t.page.title ?? 'deleted'}{t.pages > 1 ? ` and ${t.pages - 1} inside it` : ''}</span>}
          {!door && <span className="small muted">Hidden on: {t.spots.map((s) => s.title ?? places.find((p) => p.at === s.at)?.label ?? s.at.slice(4)).join(', ')}</span>}
          {t.puzzle.type === 'dial' && <span className="row wrap">{(t.puzzle.shapes ?? []).map((x) => { const by = things.filter((y) => y.reward.piece?.of === t.id && y.reward.piece.shape === x); return <Chip key={x} tone={by.length ? undefined : 'red'}>{SHAPE_NAMES[x]}: {by.length ? by.map((y) => `“${y.label}”`).join(', ') : 'nothing gives it yet'}</Chip>; })}</span>}
          <span className="small">{PUZZLES[t.puzzle.type][0]}{t.answer && <>: <span className="lk-answer">{t.answer}</span></>}</span>
          {gives && <span className="small muted">Gives: {gives}</span>}
        </div>
        <MoreMenu label={t.label} items={[
          { label: 'Change', icon: 'fa-pen', run: onEdit, outside: true },
          { label: 'Sell through the Broker', short: 'Sell a clue', icon: 'fa-scale-balanced', run: onSell, outside: true, hidden: info.settings?.brokerEnabled === false || (!t.answer && !t.hint) },
          { label: 'Open it for…', icon: 'fa-lock-open', run: onOpen },
          { label: 'Close it again for everyone', icon: 'fa-rotate-left', hidden: !t.progress.length, run: () => { if (window.confirm(`Close “${t.label}” again? Players have to solve it once more. Rewards they got stay theirs, and it gives the reward again.`)) void act.run(() => w.call('POST', `/locks/things/${t.id}/reset`, {})); } },
          { label: t.active ? 'Put it away for now' : 'Bring it back', icon: t.active ? 'fa-eye-slash' : 'fa-eye', run: () => void act.run(() => w.call('PATCH', `/locks/things/${t.id}`, { active: !t.active })) },
          { label: door ? 'Take the lock off' : 'Delete', icon: 'fa-trash', danger: true, run: () => { if (window.confirm(t.page ? `Remove “${t.label}”? The page “${t.page.title ?? ''}” goes back to who could read it before it was locked.` : `Delete “${t.label}”?${t.puzzle.type === 'dial' ? ' Its pieces go from every satchel.' : ''}`)) void act.run(() => w.call('DELETE', `/locks/things/${t.id}`)); } },
        ]} />
      </div>
      <div className="row wrap">
        {!t.active && <Chip icon="fa-eye-slash">Put away: players don't see it</Chip>}
        <Chip icon={t.opens === 'party' ? 'fa-users' : 'fa-user'}>{t.opens === 'party' ? 'For the party' : 'For who finds it'}</Chip>
        {solved.map((p) => <Chip key={p.who} tone="teal" icon="fa-check" title={when(p.solvedAt)}>{p.who === 'party' ? (p.by ? `Opened by ${p.by}` : 'Opened by you') : `${p.name} has it`}</Chip>)}
        {t.progress.filter((p) => !p.solvedAt && p.found > 0).map((p) => <Chip key={p.who} tone="gold">{p.name}: {t.spots.length > 1 ? `${p.found} of ${t.spots.length} pieces` : 'found, not finished'}</Chip>)}
        {unseen.length > 0 && <Chip tone="red" icon="fa-triangle-exclamation" title="A mark on a page players can't open can't be found">{unseen.length === 1 ? 'One place is' : `${unseen.length} places are`} on a page not all players can open</Chip>}
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}

/** Whose private page is it. */
function OwnerModal({ page, owner, onClose, onSaved }: { page?: PageRef; owner?: string; onClose: () => void; onSaved?: () => void }) {
  const { w } = useWorld();
  const players = usePlayers();
  const act = useAction();
  const [pg, setPg] = useState<PageRef | null>(page ?? null);
  const [to, setTo] = useState(owner ?? players[0]?.id ?? '');
  const [inside, setInside] = useState(true);
  return (
    <Modal title="Give a page to a player" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await w.call('PUT', `/locks/pages/${encodeURIComponent(pg!.id)}/owner`, { accountId: to, inside }); onSaved?.(); onClose(); }); }}>
        <p className="muted" style={{ margin: 0 }}>Only that player and you can read it. They read the players' version: anything marked GM only inside the page stays hidden from them.</p>
        <PagePick label="The page" value={pg} onPick={setPg} />
        <Field label="Whose page is it"><select value={to} onChange={(e) => setTo(e.target.value)}>{players.map((p) => <option key={p.id} value={p.id}>{p.character_name || p.display_name}</option>)}</select></Field>
        {!owner && <label className="lk-check"><input type="checkbox" checked={inside} onChange={(e) => setInside(e.target.checked)} /><span>Also the pages inside it</span></label>}
        <ErrorBox error={act.error} />
        <div className="row"><button className="btn primary" disabled={act.busy || !pg || !to}>Give it</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

/** The hidden parts of a page (LegendKeeper secrets, secret blocks, hidden facts), each with who may read it. */
function PartsModal({ page, onClose }: { page?: PageRef; onClose: () => void }) {
  const { w, nameOf } = useWorld();
  const players = usePlayers();
  const act = useAction();
  const [pg, setPg] = useState<PageRef | null>(page ?? null);
  const all = useLoad<{ id: string; title: string; parts: number; given: number }[]>(() => (page ? Promise.resolve([]) : w.call('GET', '/locks/parts')), [w, page], ['locks']);
  const one = useLoad<PageParts | null>(() => (pg ? w.call('GET', `/locks/parts/${encodeURIComponent(pg.id)}`) : Promise.resolve(null)), [w, pg?.id], ['locks']);
  const [q, setQ] = useState('');
  const d = one.data?.page.id === pg?.id ? one.data : null;
  const toggle = (key: string, now: string[], id: string) => void act.run(async () => { await w.call('PUT', `/locks/parts/${encodeURIComponent(pg!.id)}`, { key, players: now.includes(id) ? now.filter((x) => x !== id) : [...now, id] }); });
  const rows = (all.data ?? []).filter((p) => p.title.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Modal title={pg ? `Hidden parts of “${pg.title}”` : 'Give a hidden part to a player'} onClose={onClose}>
      <div className="stack">
        <ErrorBox error={act.error ?? one.error ?? all.error} />
        {!pg && (
          <>
            <p className="muted" style={{ margin: 0 }}>Pages with hidden parts: LegendKeeper secrets, secret blocks and hidden facts.</p>
            <input className="input" type="search" aria-label="Find a page" placeholder="Find a page" value={q} onChange={(e) => setQ(e.target.value)} />
            {!all.data ? <Loading /> : rows.length ? <ul className="lk-pick" style={{ maxHeight: 360 }}>{rows.map((p) => <li key={p.id}><button type="button" className="list-item" onClick={() => setPg(p)}>{p.title}<span className="tiny faint" style={{ marginLeft: 'auto' }}>{p.parts} hidden{p.given ? `, ${p.given} given` : ''}</span></button></li>)}</ul> : <Empty>No page has a hidden part.</Empty>}
          </>
        )}
        {pg && !d && !one.error && <Loading />}
        {pg && d && (
          <>
            {!page && <div><button type="button" className="btn small ghost" onClick={() => setPg(null)}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> All pages</button></div>}
            <p className="muted" style={{ margin: 0 }}>Press a name to let that player read a part. Nobody else sees it, and it stays that way when the page syncs again.</p>
            {d.closedTo.length > 0 && <div className="notice small">{d.closedTo.length === players.length ? 'Players can’t open this page, so what you give here shows once they can. You can also give the whole page to a player.' : `${d.closedTo.map((a) => nameOf(a)).join(', ')} can’t open this page yet.`}</div>}
            {d.parts.map((p) => (
              <div key={p.key} className="card stack tight" data-testid="part">
                <div className="lk-part">{p.text || 'A picture'}</div>
                {p.revealed && <Chip tone="teal" icon="fa-eye">Its player showed it to everyone</Chip>}
                <div className="row wrap" role="group" aria-label="Who may read it">{players.map((m) => <button key={m.id} type="button" className={`btn small${p.players.includes(m.id) ? ' on' : ''}`} aria-pressed={p.players.includes(m.id)} disabled={act.busy} onClick={() => toggle(p.key, p.players, m.id)}>{p.players.includes(m.id) && <i className="fa-solid fa-check" aria-hidden="true" />} {m.character_name || m.display_name}</button>)}</div>
              </div>
            ))}
            {!d.parts.length && <Empty>This page has no hidden parts.</Empty>}
            {d.lost.map((l) => <div key={l.id} className="notice small row between"><span>“{l.label}” was given to {l.name}, but it changed too much to be sure which part it is, so nobody sees it. Give it again above.</span><button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('DELETE', `/locks/parts/given/${l.id}`))}>OK</button></div>)}
          </>
        )}
      </div>
    </Modal>
  );
}

/** One thing Minerva suggests to share: the words that player would read, who gets it, and yes or no. */
function SuggestionCard({ s }: { s: Suggestion }) {
  const { w, info } = useWorld();
  const nav = useNavigate();
  const players = usePlayers().filter((p) => s.may.includes(p.id));
  const act = useAction();
  const [to, setTo] = useState(s.players);
  const [whole, setWhole] = useState(false);
  const pick = (id: string) => setTo((now) => (!s.part ? [id] : now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  const names = players.filter((p) => to.includes(p.id)).map((p) => p.character_name || p.display_name).join(' and ');
  return (
    <div className="card stack tight" data-testid="suggestion">
      <div><button type="button" className="lk-open" onClick={() => nav(`/w/${info.slug}/gm/library?page=${encodeURIComponent(s.pageId)}`)}><i className={`fa-solid ${s.part ? 'fa-eye-low-vision' : 'fa-file-lines'}`} aria-hidden="true" /> <b>{s.title}</b></button> <span className="small muted">{s.part ? 'a hidden part' : 'the whole page'}</span></div>
      {s.why && <p className="muted" style={{ margin: 0 }}>{s.why}</p>}
      <div className={`lk-part lk-quote${whole ? ' whole' : ''}`}>{s.text}</div>
      {(s.text.length > 220 || s.text.split('\n').length > 4) && <div><button type="button" className="btn small ghost" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? 'Show less' : 'Read all of it'}</button></div>}
      <div className="row wrap" role="group" aria-label="Who gets it">{players.map((m) => <button key={m.id} type="button" className={`btn small${to.includes(m.id) ? ' on' : ''}`} aria-pressed={to.includes(m.id)} disabled={act.busy} onClick={() => pick(m.id)}>{to.includes(m.id) && <i className="fa-solid fa-check" aria-hidden="true" />} {m.character_name || m.display_name}</button>)}</div>
      <ErrorBox error={act.error} />
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={act.busy || !names} onClick={() => void act.run(() => w.call('POST', `/locks/suggest/${s.id}/approve`, { players: to }))}>{names ? `Share with ${names}` : 'Choose a player'}</button>
        <button type="button" className="btn" disabled={act.busy} aria-label={`Keep ${s.title} hidden`} onClick={() => void act.run(() => w.call('POST', `/locks/suggest/${s.id}/deny`))}>Keep it hidden</button>
      </div>
    </div>
  );
}

/** What a player is called in the GM's notes: without it, notes about "Ilva" are not found for a sheet that says "Capt. Salt". */
function NamesRow({ p, busy }: { p: NotesName; busy: boolean }) {
  const { w } = useWorld();
  const act = useAction();
  const saved = p.also.join(', ');
  const [text, setText] = useState(saved);
  return (
    <form className="stack tight" onSubmit={(e) => { e.preventDefault(); void act.run(() => w.call('PUT', `/locks/suggest/names/${p.id}`, { names: text.split(',').map((x) => x.trim()).filter(Boolean) })); }}>
      <label className="field"><span>{p.name}{!p.page && <span className="small muted"> · no page has this name yet</span>}</span>
        <span className="row" style={{ flexWrap: 'nowrap' }}><input style={{ flex: 1, minWidth: 0 }} value={text} placeholder="Other names, with commas between" onChange={(e) => setText(e.target.value)} aria-label={`Other names for ${p.name}`} /><button type="submit" className="btn small" disabled={act.busy || busy || text.trim() === saved}>Save</button></span>
      </label>
      <ErrorBox error={act.error} />
    </form>
  );
}

/** Minerva looks through what is hidden and suggests what one player could read. Only the GM sees any of this. */
function SuggestBox() {
  const { w } = useWorld();
  const list = useLoad<Suggestions>(() => w.call('GET', '/locks/suggest'), [w], ['locks']);
  const act = useAction();
  const [said, setSaid] = useState('');
  const d = list.data;
  if (!d) return <ErrorBox error={list.error} />;
  const ask = () => void act.run(async () => {
    setSaid('');
    const a = await w.call<{ busy: boolean; reading: number; left: number; kept?: number }>('POST', '/locks/suggest/look');
    const kept = a.kept ? ` She leaves ${a.kept} alone that ${a.kept === 1 ? 'reads' : 'read'} like your own notes.` : '';
    setSaid(!a.busy ? `Nothing new to read. Minerva has looked at every hidden page and part that seems to belong to a player.${kept}` : `${a.left ? `Reading ${a.reading} of ${a.reading + a.left}. Ask again afterwards for the rest.` : ''}${kept}`.trim());
  });
  return (
    <section className="stack" aria-label="What could be shared" data-testid="suggest">
      <div className="card lk-row">
        <div><b><i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" /> What could be shared?</b><br /><span className="small muted">{d.ready ? 'Minerva reads hidden pages and parts that seem to belong to one player, and suggests only what their character already knows. Nothing is shared until you say so.' : 'Minerva needs a chat model first (Admin → Models).'}</span></div>
        <button type="button" className="btn" disabled={act.busy || d.busy || !d.ready} onClick={ask}>{d.busy ? 'Reading…' : d.cards.length ? 'Look for more' : 'Ask Minerva'}</button>
      </div>
      <ErrorBox error={act.error} />
      {d.problem && !d.busy && <div className="notice small" role="status">{d.problem}</div>}
      {said && !d.problem && <div className="notice small" role="status">{said}</div>}
      {d.people.length > 0 && (
        <details className="card" data-testid="notes-names">
          <summary>Names in your notes{d.people.some((p) => !p.page) && <span className="small muted"> · some players have no page under their name</span>}</summary>
          <div className="stack" style={{ marginTop: 10 }}>
            <p className="small muted" style={{ margin: 0 }}>Minerva finds a player’s pages by name. If your notes call them something else, add it here.</p>
            {d.people.map((p) => <NamesRow key={`${p.id}${p.also.join()}`} p={p} busy={d.busy} />)}
          </div>
        </details>
      )}
      {d.cards.map((s) => <SuggestionCard key={`${s.id}${s.players.join()}`} s={s} />)}
    </section>
  );
}

const sure = (title: string) => window.confirm(`Take back “${title}”? It goes back to who could read it before it was given.`);

export function LocksPage() {
  const { w, info } = useWorld();
  const nav = useNavigate();
  const list = useLoad<GmView>(() => w.call('GET', '/locks'), [w], ['locks', 'locks-found']);
  const [tab, setTab] = useState<'door' | 'mark' | 'owned'>('owned');
  const [making, setMaking] = useState<{ kind: 'door' | 'mark'; thing?: Thing } | null>(null);
  const [selling, setSelling] = useState<Thing | null>(null);
  const [opening, setOpening] = useState<Thing | null>(null);
  const [giving, setGiving] = useState<'page' | 'part' | null>(null);
  const [said, setSaid] = useState('');
  const [set, setSet] = useState(false);
  const act = useAction();
  if (list.error) return <div className="page"><ErrorBox error={list.error} /></div>;
  if (!list.data) return <div className="page"><Loading /></div>;
  const d = list.data;
  const rows = d.things.filter((t) => t.kind === tab);
  const owners = [...new Set([...d.owned.map((o) => o.ownerId), ...d.given.map((g) => g.accountId)])];
  return (
    <div className="page">
      <PageHead title="Locks & finds" lead="Give players what only they may read, lock a page behind a code word, and hide things for players to find.">
        {tab === 'door' && <button type="button" className="btn primary" onClick={() => setMaking({ kind: 'door' })}>Lock a page</button>}
        {tab === 'mark' && <button type="button" className="btn primary" onClick={() => setMaking({ kind: 'mark' })}>Hide something</button>}
        {tab === 'mark' && <button type="button" className="btn" onClick={() => setSet(true)}>Puzzle across pages</button>}
        {tab === 'owned' && <button type="button" className="btn primary" onClick={() => setGiving('part')}>Give a hidden part</button>}
        {tab === 'owned' && <button type="button" className="btn" onClick={() => setGiving('page')}>Give a whole page</button>}
      </PageHead>
      {said && <div className="notice" role="status">{said}</div>}
      <ErrorBox error={act.error} />
      <Tabs label="Locks and finds" value={tab} onChange={(t) => { setTab(t); setSaid(''); }} items={[['owned', 'For one player'], ['door', 'Locked pages'], ['mark', 'Hidden finds']]} />
      <div className="stack" style={{ marginTop: 12 }}>
        {tab !== 'owned' && (rows.length ? rows.map((t) => <ThingRow key={t.id} t={t} things={d.things} onEdit={() => setMaking({ kind: t.kind, thing: t })} onSell={() => setSelling(t)} onOpen={() => setOpening(t)} />)
          : <Empty>{tab === 'door' ? 'No locked pages yet. Players see that a locked page is there, and the right code word opens it.' : 'Nothing hidden yet. Put something on a library page or a page of the app, from a faint glint to a box with rings, and choose what players get for it. “Puzzle across pages” sets up a whole one.'}</Empty>)}
        {tab === 'owned' && <SuggestBox />}
        {tab === 'owned' && (owners.length ? owners.map((id) => {
          const mine = d.owned.filter((o) => o.ownerId === id);
          const parts = d.given.filter((g) => g.accountId === id);
          const name = mine[0]?.owner ?? parts[0].name;
          return (
            <div key={id} className="card stack tight">
              <div className="row between wrap"><b><i className="fa-solid fa-user-lock" aria-hidden="true" /> {name}</b>
                {d.pins.includes(id) ? <span className="row"><Chip tone="teal" icon="fa-key">Has a PIN</Chip><button type="button" className="btn small" disabled={act.busy} onClick={() => { if (window.confirm(`Clear ${name}'s PIN? They can set a new one on their Secrets page.`)) void act.run(() => w.call('DELETE', `/locks/pins/${id}`)); }}>Clear PIN</button></span> : <span className="small muted">No PIN yet. They set it on their Secrets page.</span>}
              </div>
              {mine.map((o) => (
                <div key={o.pageId} className="row between">
                  <button type="button" className="btn small ghost" onClick={() => nav(`/w/${info.slug}/gm/library?page=${encodeURIComponent(o.pageId)}`)}><i className="fa-solid fa-file-lines" aria-hidden="true" /> {o.title ?? 'A deleted page'}</button>{o.revealed && <Chip tone="teal" icon="fa-eye">Shown to everyone</Chip>}
                  <button type="button" className="btn small" disabled={act.busy} aria-label={`Take back ${o.title ?? 'the page'}`} onClick={() => { if (sure(o.title ?? 'this page')) void act.run(() => w.call('PUT', `/locks/pages/${encodeURIComponent(o.pageId)}/owner`, { accountId: null })); }}>Take back</button>
                </div>
              ))}
              {parts.map((g) => (
                <div key={g.id} className="row between">
                  <button type="button" className="btn small ghost" style={{ minWidth: 0, whiteSpace: 'normal', textAlign: 'left' }} onClick={() => nav(`/w/${info.slug}/gm/library?page=${encodeURIComponent(g.pageId)}`)}><i className="fa-solid fa-eye-low-vision" aria-hidden="true" /> {g.title ?? 'A deleted page'}: {g.label}</button>
                  {g.lost ? <Chip tone="red" icon="fa-triangle-exclamation">Changed: give it again</Chip> : g.revealed ? <Chip tone="teal" icon="fa-eye">Shown to everyone</Chip> : !g.open && <Chip tone="red" icon="fa-triangle-exclamation">They can’t open this page</Chip>}
                  <button type="button" className="btn small" disabled={act.busy} aria-label={`Take back ${g.label}`} onClick={() => void act.run(() => w.call('DELETE', `/locks/parts/given/${g.id}`))}>Take back</button>
                </div>
              ))}
            </div>
          );
        }) : <Empty>No player has anything of their own yet. Give a player a hidden part of a page, such as a LegendKeeper secret, or a whole page.</Empty>)}
      </div>
      {making && <ThingModal key={making.thing?.id ?? making.kind} kind={making.kind} thing={making.thing} things={d.things} onClose={() => setMaking(null)} />}
      {set && <SetModal onClose={() => setSet(false)} onDone={setSaid} />}
      {selling && <SellModal thing={selling} onClose={() => setSelling(null)} onDone={setSaid} />}
      {opening && <OpenForModal thing={opening} onClose={() => setOpening(null)} />}
      {giving === 'page' && <OwnerModal onClose={() => setGiving(null)} />}
      {giving === 'part' && <PartsModal onClose={() => setGiving(null)} />}
    </div>
  );
}

interface LockInfo { revealed: boolean; parts: number; owner: { id: string; name: string } | null; thing: { id: string; kind: 'door' | 'mark'; label: string; answer: string } | null }
/** On a library page: lock it, or see what locks it. */
export function PageLockButton({ page, toast }: { page: PageRef; toast: (s: string) => void }) {
  const { w, isGM, info } = useWorld();
  const nav = useNavigate();
  const lock = useLoad<LockInfo>(() => (isGM ? w.call('GET', `/locks/pages/${encodeURIComponent(page.id)}`) : Promise.resolve({ owner: null, thing: null, revealed: false, parts: 0 })), [w, page.id, isGM], ['locks']);
  const [dialog, setDialog] = useState<'door' | 'owner' | 'parts' | null>(null);
  const act = useAction();
  if (!isGM || !lock.data) return null;
  const { owner, thing, parts, revealed } = lock.data;
  return (
    <>
      {owner && <Chip tone="gold" icon="fa-user-lock">{revealed ? `${owner.name} shows this to everyone` : `Only ${owner.name} and you`}</Chip>}
      {thing && <Chip tone="gold" icon="fa-lock">Locked{thing.answer ? `: ${thing.answer}` : ''}</Chip>}
      <MoreMenu label={`locks on ${page.title}`} testid="page-lock" items={[
        { label: 'Who sees the hidden parts', short: 'Hidden parts', icon: 'fa-eye-low-vision', outside: true, hidden: !parts, run: () => setDialog('parts') },
        { label: 'Lock with a code', short: 'Lock', icon: 'fa-lock', outside: true, hidden: !!owner || !!thing, run: () => setDialog('door') },
        { label: 'Give to a player', icon: 'fa-user-lock', hidden: !!thing || !!owner, run: () => setDialog('owner') },
        { label: 'Give to another player', icon: 'fa-user-lock', hidden: !owner, run: () => setDialog('owner') },
        { label: 'Take it back', icon: 'fa-rotate-left', hidden: !owner, run: () => { if (sure(page.title)) void act.run(async () => { await w.call('PUT', `/locks/pages/${encodeURIComponent(page.id)}/owner`, { accountId: null }); toast('Taken back'); }); } },
        { label: 'Locks & finds', icon: 'fa-key', run: () => nav(`/w/${info.slug}/gm/secrets`) },
      ]} />
      <ErrorBox error={act.error} />
      {dialog === 'door' && <ThingModal kind="door" page={page} onClose={() => setDialog(null)} onSaved={() => toast('Locked')} />}
      {dialog === 'parts' && <PartsModal page={page} onClose={() => setDialog(null)} />}
      {dialog === 'owner' && <OwnerModal page={page} owner={owner?.id} onClose={() => setDialog(null)} onSaved={() => toast('Given')} />}
    </>
  );
}
