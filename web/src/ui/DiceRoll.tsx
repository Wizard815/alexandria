// One way to roll everywhere: "Roll" rolls here, "I rolled at the table…" opens the die's faces to tap, one tap per
// die. With `max` above 1 the player picks how many dice (a stepper for rolling here; taps add up for table rolls,
// then "Use"). The caller does the rolling (or the server does): onRoll gets { count } to roll here, or { rolls }
// with the numbers tapped. Used by the short-rest hit dice card (features/sheet/RestPrompt.tsx); a d20 check works too.
import { useState } from 'react';

export type DiceSpend = { count: number } | { rolls: number[] };

export function DiceRoll({ die, max = 1, label, busy = false, disabled = false, bonus, onRoll, testid = `roll-d${die}` }: {
  die: number;
  /** Most dice this roll may use (1 for a single check). */
  max?: number;
  /** Shown on the Roll button, e.g. "Arcana". Defaults to the dice ("Roll 2d6"). */
  label?: string;
  busy?: boolean;
  disabled?: boolean;
  /** Added to each die, shown next to the picked numbers (e.g. CON +2, or the Arcana bonus). */
  bonus?: number;
  onRoll: (s: DiceSpend) => void;
  testid?: string;
}) {
  const [count, setCount] = useState(1);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const n = Math.max(1, Math.min(count, max));
  const off = busy || disabled || max < 1;
  const sign = (b: number) => (b >= 0 ? `+ ${b}` : `− ${Math.abs(b)}`);
  const send = (s: DiceSpend) => { setPicked([]); setPicking(false); setCount(1); onRoll(s); };
  const tap = (f: number) => {
    const next = [...picked, f];
    // One die: the tap is the roll. Several: they add up until "Use" (or until every die is picked).
    if (max <= 1 || next.length >= max) send({ rolls: next });
    else setPicked(next);
  };
  return (
    <div className="stack tight" data-testid={testid}>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {max > 1 && (
          <span className="row" role="group" aria-label={`How many d${die}`} style={{ gap: 2 }}>
            <button type="button" className="btn small" style={{ minWidth: 36 }} disabled={off || n <= 1} onClick={() => setCount(n - 1)} aria-label="One fewer">−</button>
            <span className="small" style={{ minWidth: 22, textAlign: 'center' }} data-testid={`${testid}-count`}>{n}</span>
            <button type="button" className="btn small" style={{ minWidth: 36 }} disabled={off || n >= max} onClick={() => setCount(n + 1)} aria-label="One more">+</button>
          </span>
        )}
        <button type="button" className="btn small primary" disabled={off} onClick={() => send({ count: n })} data-testid={`${testid}-here`}>
          <i className="fa-solid fa-dice" aria-hidden="true" /> {label ? `Roll ${label}` : `Roll ${n > 1 ? n : ''}d${die}`}
        </button>
        <button type="button" className={`btn small${picking ? ' on' : ''}`} aria-expanded={picking} disabled={off} onClick={() => { setPicking((p) => !p); setPicked([]); }} data-testid={`${testid}-table`}>I rolled at the table…</button>
      </div>
      {picking && (
        <div className="stack tight">
          <span className="tiny muted">{max > 1 ? `Tap each d${die} you rolled (up to ${max}).` : `What did the d${die} show?`}</span>
          <div className="row" role="group" aria-label={`What your d${die} showed`} style={{ gap: 4, flexWrap: 'wrap' }}>
            {Array.from({ length: die }, (_, i) => i + 1).map((f) => (
              <button key={f} type="button" className="btn small" style={{ minWidth: 40 }} disabled={busy} onClick={() => tap(f)} data-testid={`${testid}-face-${f}`}>{f}</button>
            ))}
          </div>
          {picked.length > 0 && (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="small" data-testid={`${testid}-picked`}>{picked.join(', ')}{bonus ? ` (${sign(bonus)} each)` : ''}</span>
              <button type="button" className="btn small primary" disabled={busy} onClick={() => send({ rolls: picked })} data-testid={`${testid}-use`}>Use {picked.length} {picked.length === 1 ? 'die' : 'dice'}</button>
              <button type="button" className="btn small ghost" disabled={busy} onClick={() => setPicked([])}>Clear</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
