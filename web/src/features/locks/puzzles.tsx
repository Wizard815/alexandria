// The small puzzles on a lock or a find. The browser only has what publicPuzzle() sent: every try is checked by the server.
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { RingsArt } from './art.tsx';
import type { Answer, Door } from './types.ts';

/** In the order of RUNE_NAMES (librarian/src/features/locks/puzzles.ts). */
export const RUNES: [string, string][] = [['Fire', 'fa-fire'], ['Water', 'fa-water'], ['Sun', 'fa-sun'], ['Moon', 'fa-moon'], ['Star', 'fa-star'], ['Leaf', 'fa-leaf'], ['Mountain', 'fa-mountain'], ['Key', 'fa-key'], ['Crown', 'fa-crown']];

export const turn = (text: string, by: number) => text.replace(/[a-z]/gi, (c) => {
  const a = c <= 'Z' ? 65 : 97;
  return String.fromCharCode(((c.charCodeAt(0) - a + by + 260) % 26) + a);
});

type Try = (answer: string | number[]) => Promise<boolean>;

/** A door's or find's puzzle. Calls onSolved with what it gave. */
export function PuzzleBox({ door, onSolved }: { door: Door; onSolved: (a: Extract<Answer, { solved: true }>) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [wrong, setWrong] = useState(0);
  const attempt: Try = async (answer) => {
    const a = await act.run(() => w.call<Answer>('POST', `/locks/things/${door.id}/answer`, { answer }));
    if (a?.solved) { onSolved(a); return true; }
    setWrong((n) => n + 1);
    return false;
  };
  const p = door.puzzle;
  if (!p) return null;
  const props = { attempt, busy: act.busy };
  return (
    <div className="stack" data-testid="puzzle" data-puzzle={p.type}>
      {p.question && <p className="lk-q">{p.question}</p>}
      {door.hint && <p className="small muted" style={{ margin: 0 }}><i className="fa-regular fa-lightbulb" aria-hidden="true" /> {door.hint}</p>}
      <div key={`shake${wrong}`} className={wrong ? 'lk-wrong' : ''}><ErrorBox error={act.error} /></div>
      {p.type === 'word' && <Word {...props} />}
      {p.type === 'letters' && <Letters {...props} letters={p.letters ?? []} />}
      {p.type === 'cipher' && <Cipher {...props} text={p.text ?? ''} />}
      {p.type === 'runes' && <Runes {...props} length={p.length ?? 3} />}
      {p.type === 'rings' && <Rings {...props} start={p.turned ?? [0, 0, 0]} />}
    </div>
  );
}

function Form({ go, children }: { go: () => void; children: ReactNode }) {
  return <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); go(); }}>{children}</form>;
}

function Word({ attempt, busy }: { attempt: Try; busy: boolean }) {
  const [v, setV] = useState('');
  return (
    <Form go={() => { if (v.trim()) void attempt(v); }}>
      <div className="row">
        <input className="input" style={{ flex: 1, minWidth: 0 }} value={v} maxLength={200} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-label="The word" placeholder="Say the word" onChange={(e) => setV(e.target.value)} />
        <button className="btn primary" disabled={busy || !v.trim()}>Try it</button>
      </div>
    </Form>
  );
}

function Letters({ attempt, busy, letters }: { attempt: Try; busy: boolean; letters: string[] }) {
  const [order, setOrder] = useState<number[]>([]);
  const full = order.length === letters.length;
  return (
    <Form go={() => { if (full) void attempt(order.map((i) => letters[i]).join('')); }}>
      <div className="lk-tiles" role="group" aria-label="Your word">
        {letters.map((_, i) => (i < order.length
          ? <button key={i} type="button" className="lk-tile placed" aria-label={`Take back ${letters[order[i]]}`} onClick={() => setOrder((o) => o.filter((_x, j) => j !== i))}>{letters[order[i]]}</button>
          : <span key={i} className="lk-tile" data-empty aria-hidden="true" />))}
      </div>
      <div className="lk-tiles" role="group" aria-label="Letters left">
        {letters.map((l, i) => !order.includes(i) && <button key={i} type="button" className="lk-tile" aria-label={`Letter ${l}`} onClick={() => setOrder((o) => [...o, i])}>{l}</button>)}
      </div>
      <div className="row">
        <button className="btn primary" disabled={busy || !full}>Try it</button>
        <button type="button" className="btn ghost" disabled={!order.length} onClick={() => setOrder([])}>Start over</button>
      </div>
    </Form>
  );
}

function Cipher({ attempt, busy, text }: { attempt: Try; busy: boolean; text: string }) {
  const [by, setBy] = useState(0);
  const step = (n: number) => setBy((b) => (b + n + 26) % 26);
  return (
    <Form go={() => void attempt(turn(text, by))}>
      <p className="lk-cipher" aria-live="polite" data-testid="cipher-text">{turn(text, by)}</p>
      <div className="lk-wheel">
        <button type="button" className="btn" aria-label="Turn back" onClick={() => step(-1)}><i className="fa-solid fa-rotate-left" aria-hidden="true" /></button>
        <input type="range" min={0} max={25} value={by} aria-label="Turn the wheel" onChange={(e) => setBy(Number(e.target.value))} />
        <button type="button" className="btn" aria-label="Turn on" onClick={() => step(1)}><i className="fa-solid fa-rotate-right" aria-hidden="true" /></button>
      </div>
      <div className="row"><button className="btn primary" disabled={busy || by === 0}>This is what it says</button><span className="small muted">Turn the wheel until the words make sense.</span></div>
    </Form>
  );
}

function Runes({ attempt, busy, length }: { attempt: Try; busy: boolean; length: number }) {
  const [order, setOrder] = useState<number[]>([]);
  const sending = useRef(false);
  const press = async (n: number) => {
    if (sending.current) return;
    const next = [...order, n];
    setOrder(next);
    if (next.length < length) return;
    sending.current = true;
    if (!(await attempt(next))) setOrder([]);
    sending.current = false;
  };
  return (
    <div className="stack">
      <div className="lk-dots" role="status" aria-label={`${order.length} of ${length} pressed`}>
        {Array.from({ length }, (_, i) => <span key={i} className={i < order.length ? 'on' : ''}>{i < order.length && <i className={`fa-solid ${RUNES[order[i]][1]}`} aria-hidden="true" />}</span>)}
        {order.length > 0 && <button type="button" className="btn small ghost" onClick={() => setOrder([])}>Start over</button>}
      </div>
      <RunePlate disabled={busy} lit={order} onPress={(n) => void press(n)} />
    </div>
  );
}

function Rings({ attempt, busy, start }: { attempt: Try; busy: boolean; start: number[] }) {
  const [by, setBy] = useState([0, 0, 0]);
  const at = by.map((n, i) => n + start[i]);
  const turnOne = (i: number) => {
    const next = by.map((n, j) => (i === j ? n + 1 : n));
    setBy(next);
    if (next.every((n, j) => (n + start[j]) % 4 === 0)) void attempt(next);
  };
  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>Turn the rings until one gold line runs from the rim to the middle.</p>
      <RingsArt turned={at} />
      <div className="row wrap" style={{ justifyContent: 'center' }}>
        {['Outer ring', 'Middle ring', 'Inner ring'].map((name, i) => <button key={name} type="button" className="btn" disabled={busy} aria-label={`Turn the ${name.toLowerCase()}. Its line points ${['up', 'right', 'down', 'left'][at[i] % 4]}`} onClick={() => turnOne(i)}><i className="fa-solid fa-rotate-right" aria-hidden="true" /> {name.split(' ')[0]}</button>)}
      </div>
    </div>
  );
}

export function RunePlate({ onPress, lit = [], disabled }: { onPress: (n: number) => void; lit?: number[]; disabled?: boolean }) {
  return (
    <div className="lk-runes" role="group" aria-label="Runes">
      {RUNES.map(([name, icon], i) => <button key={name} type="button" className={`lk-rune${lit.includes(i) ? ' lit' : ''}`} disabled={disabled} onClick={() => onPress(i)}><i className={`fa-solid ${icon}`} aria-hidden="true" />{name}</button>)}
    </div>
  );
}
