// The things a player finds and plays with on a page (glints, an owl, candles, a mouse, a box, a dial), and the satchel
// that carries pieces from page to page. The server decides every move: the browser knows only what is in front of it.
import { type PointerEvent, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Modal, useAction } from '../../ui/index.tsx';
import { BoxArt, CANDLE_NAMES, CandleArt, DialArt, HoleArt, MouseArt, OwlArt, SHAPE_NAMES, ShapeArt } from './art.tsx';
import { FoundCard } from './player.tsx';
import { PuzzleBox } from './puzzles.tsx';
import type { Answer, HereThing, PlayerView, Shape } from './types.ts';

// ---- What is shared between a dial on the page and the satchel below it ----

interface Hand { held: string | null; got: Answer | null; said: string }
let hand: Hand = { held: null, got: null, said: '' };
const subs = new Set<() => void>();
const setHand = (b: Partial<Hand>) => { hand = { ...hand, ...b }; subs.forEach((f) => f()); };
const useHand = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => hand);

type World = ReturnType<typeof useWorld>['w'];
async function place(w: World, thing: string, shape: string, piece: string) {
  setHand({ held: null, said: '' });
  try {
    const a = await w.call<Answer>('POST', `/locks/things/${thing}/place`, { piece, shape });
    setHand(a.solved ? { got: a } : { said: 'It clicks into place.' });
  } catch (e) { setHand({ said: e instanceof Error ? e.message : 'It does not sit there.' }); }
}

/** Outlines around everything that can be touched, for who has trouble spotting it. Kept on this device. */
const OUTLINE = 'alx-lk-outline';
export const outlineOn = () => { try { return localStorage.getItem(OUTLINE) === '1'; } catch { return false; } };
export function setOutline(on: boolean) {
  try { localStorage.setItem(OUTLINE, on ? '1' : '0'); } catch { /* this visit only */ }
  document.documentElement.toggleAttribute('data-lk-outline', on);
}

// ---- On the page ----

type Touch = (id: string) => Promise<Answer | undefined>;

/** Everything hidden at one place. `part`: the shelf at the top, or what is at the end. `app`: a page of the app, which keeps room at its end for the floating buttons. */
export function Marks({ at, part, app }: { at: string; part: 'top' | 'end'; app?: boolean }) {
  const { w, info } = useWorld();
  const player = info.role === 'player';
  const list = useLoad<HereThing[]>(() => (player ? w.call<HereThing[]>('GET', `/locks/here?at=${encodeURIComponent(at)}`).catch(() => []) : Promise.resolve([])), [w, at, player], ['locks']);
  const act = useAction();
  const [got, setGot] = useState<Answer | null>(null);
  const touch: Touch = async (id) => act.run(() => w.call<Answer>('POST', `/locks/marks/${id}/touch`, {}));
  const open = async (id: string) => { const a = await touch(id); if (a) setGot(a); };
  const mine = (list.data ?? []).filter((m) => !!m.top === (part === 'top'));
  const glints = mine.filter((m) => m.look === 'glint');
  const things = mine.filter((m) => m.look !== 'glint');
  if (!mine.length && !got && !act.error) return null;
  return (
    <>
      {(things.length > 0 || act.error) && (
        <div className={`lk-ledge ${part}${app ? ' app' : ''}`} data-testid={`lk-${part}`}>
          <ErrorBox error={act.error} />
          {things.map((m) => <Trinket key={m.id} m={m} touch={touch} open={open} show={setGot} busy={act.busy} />)}
        </div>
      )}
      {glints.length > 0 && (
        <div className={app && part === 'end' ? 'lk-pageend' : undefined}><div className="stack tight">
          {glints.map((m) => (
            <div key={m.id} className="lk-marks" style={{ paddingLeft: `${[...m.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 52, 7)}%` }}>
              <button type="button" className="lk-mark" aria-label="Something is hidden here" disabled={act.busy} onClick={() => void open(m.id)}><i className="fa-solid fa-star-of-life" aria-hidden="true" /></button>
            </div>
          ))}
        </div></div>
      )}
      {got && <GotModal got={got} onSolved={setGot} onClose={() => setGot(null)} />}
    </>
  );
}

function GotModal({ got, onSolved, onClose }: { got: Answer; onSolved: (a: Answer) => void; onClose: () => void }) {
  return (
    <Modal title={got.solved ? 'You found something' : got.thing.puzzle ? got.thing.label : 'You found a piece'} onClose={onClose}>
      {got.solved ? <FoundCard f={got.found} /> : got.thing.puzzle ? <PuzzleBox door={got.thing} onSolved={onSolved} /> : (
        <div className="stack"><p className="lk-q">{got.thing.label}: {got.thing.pieces} of {got.thing.of} pieces found.</p>{got.thing.hint && <p className="muted">{got.thing.hint}</p>}<p className="small muted">The rest is somewhere else. Your Secrets page keeps count.</p></div>
      )}
    </Modal>
  );
}

function Trinket({ m, touch, open, show, busy }: { m: HereThing; touch: Touch; open: (id: string) => Promise<void>; show: (a: Answer) => void; busy: boolean }) {
  if (m.look === 'candles') return <Candles m={m} open={open} show={show} />;
  if (m.look === 'mouse') return <Mouse m={m} touch={touch} show={show} />;
  if (m.look === 'dial') return <DialBoard m={m} touch={touch} open={open} />;
  return (
    <button type="button" className="lk-thing" aria-label={m.look === 'owl' ? 'A wooden owl' : 'A small box'} disabled={busy} onClick={() => void open(m.id)}>
      {m.look === 'owl' ? <OwlArt wink={m.done} /> : <BoxArt />}
    </button>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="lk-note">{children}</p>;

/** Three candles to light in order. Which order is right, only the server knows: it hears of it when all three burn. */
function Candles({ m, open, show }: { m: HereThing; open: (id: string) => Promise<void>; show: (a: Answer) => void }) {
  const { w } = useWorld();
  const [lit, setLit] = useState<number[]>([]);
  const [said, setSaid] = useState('');
  const sending = useRef(false);
  const light = async (n: number) => {
    if (m.done) return void open(m.id);
    if (sending.current || lit.includes(n)) return;
    const next = [...lit, n];
    setLit(next);
    setSaid('');
    if (next.length < CANDLE_NAMES.length) return;
    sending.current = true;
    try { show(await w.call<Answer>('POST', `/locks/things/${m.thing}/answer`, { answer: next })); } catch (e) { setLit([]); setSaid(e instanceof Error ? e.message : 'They all go out again.'); }
    sending.current = false;
  };
  return (
    <div className="lk-candles-box">
      {m.note && <Note>{m.note}</Note>}
      <div className={`lk-candles${said ? ' lk-wrong' : ''}`} role="group" aria-label="Three candles">
        {[2, 1, 0].map((n) => { const on = m.done || lit.includes(n); return <button key={n} type="button" className="lk-thing" aria-pressed={on} aria-label={CANDLE_NAMES[n]} onClick={() => void light(n)}><CandleArt n={n} lit={on} /></button>; })}
      </div>
      <span className="small muted" role="status">{said}</span>
    </div>
  );
}

/** A mouse that gets away a few times. Every catch is counted on the server. */
function Mouse({ m, touch, show }: { m: HereThing; touch: Touch; show: (a: Answer) => void }) {
  const [n, setN] = useState(0);
  const sending = useRef(false);
  const grab = async () => {
    if (sending.current) return;
    sending.current = true;
    const a = await touch(m.id);
    sending.current = false;
    if (a?.solved) show(a); else if (a) setN((x) => x + 1);
  };
  return (
    <div className="lk-run">
      <HoleArt />
      <button type="button" className="lk-thing lk-mouse" style={{ left: [66, 184, 118][n % 3] }} aria-label="A mouse with something shiny" onClick={() => void grab()}><MouseArt /></button>
      <span className="sr-only" role="status">{n > 0 && `It gets away. You nearly had it ${n === 1 ? 'once' : `${n} times`}.`}</span>
    </div>
  );
}

function DialBoard({ m, touch, open }: { m: HereThing; touch: Touch; open: (id: string) => Promise<void> }) {
  const { w } = useWorld();
  const { held } = useHand();
  const [said, setSaid] = useState('');
  const shapes = m.shapes ?? [];
  const placed = m.placed ?? [];
  const press = async (shape: Shape) => {
    if (m.done) return void open(m.id);
    if (placed.includes(shape)) return;
    if (held) { setSaid(''); return void place(w, m.thing!, shape, held); }
    setSaid('Something belongs here.');
    await touch(m.id);
  };
  return (
    <div className="lk-dial-box">
      {m.note && <Note>{m.note}</Note>}
      <div className={`lk-dial${m.done ? ' done' : ''}`} role="group" aria-label={`A dial, ${placed.length} of ${shapes.length} pieces in place`}>
        <DialArt />
        {shapes.map((s, i) => {
          const a = (i / shapes.length) * 2 * Math.PI - Math.PI / 2;
          const full = placed.includes(s);
          return <button key={s} type="button" className={`lk-socket${full ? ' full' : ''}`} data-lk-thing={full ? undefined : m.thing} data-lk-shape={full ? undefined : s} style={{ left: `${50 + 27 * Math.cos(a)}%`, top: `${50 + 27 * Math.sin(a)}%` }} aria-label={full ? `${SHAPE_NAMES[s]}, in place` : `An empty hollow shaped like a ${s}`} onClick={() => void press(s)}><ShapeArt shape={s} /></button>;
        })}
      </div>
      <span className="small muted" role="status">{said}</span>
    </div>
  );
}

export const PageTop = ({ pageId }: { pageId: string }) => <Marks key={pageId} at={`page:${pageId}`} part="top" />;
export const PageEnd = ({ pageId }: { pageId: string }) => <Marks key={pageId} at={`page:${pageId}`} part="end" />;
export const PlayerPageTop = ({ page }: { page: string }) => <Marks key={page} at={`app:${page || 'home'}`} part="top" app />;
export const PlayerPageEnd = ({ page }: { page: string }) => <Marks key={page} at={`app:${page || 'home'}`} part="end" app />;

// ---- The satchel ----

/** The pieces a player carries, on every page. Drag one into its hollow, or press it and then press the hollow. */
export function Satchel() {
  const { w, info } = useWorld();
  const player = info.role === 'player';
  const list = useLoad<PlayerView['satchel']>(() => (player ? w.call<PlayerView>('GET', '/locks').then((v) => v.satchel ?? []).catch(() => []) : Promise.resolve([])), [w, player], ['locks', 'locks-found']);
  const { held, got, said } = useHand();
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const from = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  useEffect(() => { if (outlineOn()) setOutline(true); return () => setHand({ held: null, got: null, said: '' }); }, [w]);
  useEffect(() => { if (!said) return; const t = setTimeout(() => setHand({ said: '' }), 5000); return () => clearTimeout(t); }, [said]);
  const bag = list.data ?? [];
  const down = (e: PointerEvent, id: string) => { if (e.button > 0) return; dragged.current = false; from.current = { id, x: e.clientX, y: e.clientY, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); };
  const move = (e: PointerEvent) => {
    const f = from.current;
    if (!f) return;
    if (!f.moved && Math.hypot(e.clientX - f.x, e.clientY - f.y) < 8) return;
    f.moved = true;
    setDrag({ id: f.id, x: e.clientX, y: e.clientY });
    // Near an edge the page moves along, so a dial further up or down can be reached.
    if (e.clientY < 110) window.scrollBy(0, -12); else if (e.clientY > innerHeight - 130 && e.clientY < f.y - 60) window.scrollBy(0, 12);
  };
  const up = (e: PointerEvent, drop: boolean) => {
    const f = from.current;
    from.current = null;
    setDrag(null);
    if (!f?.moved) return;
    dragged.current = true; // the click that follows is not a press
    if (!drop) return;
    // The piece is drawn a little above the finger, so that spot counts too.
    const at = [0, 22].map((dy) => document.elementFromPoint(e.clientX, e.clientY - dy)?.closest<HTMLElement>('[data-lk-thing]')).find(Boolean);
    if (at) void place(w, at.dataset.lkThing!, at.dataset.lkShape!, f.id);
  };
  const shapeOf = (id: string) => bag.find((x) => x.id === id)?.shape;
  return (
    <>
      {(bag.length > 0 || said) && (
        <div className="lk-satchel" role="group" aria-label="Your satchel" data-testid="satchel">
          {bag.length > 0 && <div className="lk-bag">
            <i className="fa-solid fa-suitcase" aria-hidden="true" title="Your satchel" />
            {bag.map((x) => (
              <button key={x.id} type="button" className="lk-piece" aria-pressed={held === x.id} aria-label={SHAPE_NAMES[x.shape]} title={SHAPE_NAMES[x.shape]} style={drag?.id === x.id ? { opacity: 0.3 } : undefined}
                onPointerDown={(e) => down(e, x.id)} onPointerMove={move} onPointerUp={(e) => up(e, true)} onPointerCancel={(e) => up(e, false)}
                onClick={(e) => { if (e.detail === 0 || !dragged.current) setHand({ held: held === x.id ? null : x.id, said: '' }); }}><ShapeArt shape={x.shape} /></button>
            ))}
          </div>}
          <span className={said || held ? 'lk-said' : 'sr-only'} role="status">{said || (held ? 'Now press where it goes.' : '')}</span>
        </div>
      )}
      {drag && shapeOf(drag.id) && <div className="lk-drag" style={{ left: drag.x, top: drag.y }} aria-hidden="true"><ShapeArt shape={shapeOf(drag.id)!} size={56} /></div>}
      {got && <GotModal got={got} onSolved={(a) => setHand({ got: a })} onClose={() => setHand({ got: null })} />}
    </>
  );
}
