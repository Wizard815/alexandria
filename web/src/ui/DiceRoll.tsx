// The one way the app asks a player for a roll. "Roll" rolls here; "I rolled at the table…" opens the die's faces to
// tap, one tap per die. With `max` above 1 the player picks how many dice (a stepper for rolling here; taps add up for
// table rolls, then "Use"), and for a big pool (more than `sumAbove` dice) they can type the total of the dice instead.
// The caller does the rolling (or the server does): onRoll gets { count } to roll here, { rolls } with the faces
// tapped, or { sum, count } with a typed total of the dice. With `editBonus` the player can change the bonus first, and
// every spend carries it as `bonus`. Used by: hit dice on a short rest (features/sheet/RestPrompt.tsx), quick-time
// checks (pages/player/QuickPrompt.tsx), encounter checks (features/encounters/PlayerEncounter.tsx), downtime events
// (features/downtime/Player.tsx), initiative on the phone (features/initiative/parts.tsx) and the weave's checks.
// Also the Squire's your-turn options (features/agent/TurnHelp.tsx).
// The bonus a check starts from comes from the sheet's Skills and bonuses (features/sheet/bonuses.tsx useSheetBonus).
// New props stay optional, so every caller keeps working.
import { useEffect, useRef, useState, type ReactNode } from 'react';

export type DiceSpend = ({ count: number } | { rolls: number[] } | { sum: number; count: number }) & { bonus?: number };

/** The total of a single-die check: the face tapped (or null when it is rolled here) plus the bonus. */
export const checkTotal = (s: DiceSpend): number | null => ('rolls' in s ? s.rolls[0] + (s.bonus ?? 0) : null);
/** A natural 20 or 1 on a tapped d20. */
export const naturalOf = (s: DiceSpend): 'high' | 'low' | null => ('rolls' in s && s.rolls.length === 1 ? (s.rolls[0] === 20 ? 'high' : s.rolls[0] === 1 ? 'low' : null) : null);

export function DiceRoll({ die, max = 1, label, busy = false, disabled = false, bonus, editBonus = false, bonusLabel, sumAbove = 4, hint, extra, tableOnly = false, advantage = null, fixed = false, onRoll, testid = `roll-d${die}` }: {
  die: number;
  /** Most dice this roll may use (1 for a single check). */
  max?: number;
  /** Shown on the Roll button, e.g. "Arcana". Defaults to the dice ("Roll 2d6"). */
  label?: string;
  busy?: boolean;
  disabled?: boolean;
  /** Added to each die, shown next to the picked numbers (e.g. CON +2, or the Arcana bonus). */
  bonus?: number;
  /** Let the player change the bonus before rolling. With `bonus` too, the box starts at it (from the sheet) and
   *  notes when it was changed; every spend carries the bonus used, for the caller to log. */
  editBonus?: boolean;
  /** The bonus box's label, e.g. "Stealth bonus". */
  bonusLabel?: string;
  /** Above this many dice, the table picker also takes a typed total. */
  sumAbove?: number;
  /** The line over the faces; defaults to "What did the d20 show?". */
  hint?: string;
  /** Only the table roll: no Roll button, the faces show at once (a story beat where the player rolls real dice). */
  tableOnly?: boolean;
  /** More buttons on the same row (e.g. Pass). */
  extra?: ReactNode;
  /** The sheet says this roll has advantage or disadvantage (or fails): shown as a reminder, the player rolls the dice. */
  advantage?: 'adv' | 'dis' | 'fail' | null;
  /** Exactly `max` dice (a game's hand): no count stepper, and the faces go once every die is tapped. */
  fixed?: boolean;
  onRoll: (s: DiceSpend) => void;
  testid?: string;
}) {
  const [count, setCount] = useState(1);
  const [picking, setPicking] = useState(tableOnly);
  const [picked, setPicked] = useState<number[]>([]);
  const [b, setB] = useState(bonus === undefined ? '' : String(bonus));
  // The sheet's bonus can arrive after the prompt opens (Skills and bonuses loads on its own): fill the box with it,
  // unless the player already typed their own.
  const typed = useRef(false);
  useEffect(() => { if (!typed.current && bonus !== undefined) setB(String(bonus)); }, [bonus]);
  const [sum, setSum] = useState('');
  const n = fixed ? Math.max(1, max) : Math.max(1, Math.min(count, max));
  const off = busy || disabled || max < 1;
  const bonusNow = editBonus ? (b === '' || b === '-' ? 0 : Number(b)) : bonus;
  const sign = (x: number) => (x >= 0 ? `+ ${x}` : `− ${Math.abs(x)}`);
  const send = (s: DiceSpend) => { setPicked([]); setPicking(tableOnly); setCount(1); setSum(''); onRoll(bonusNow === undefined ? s : { ...s, bonus: bonusNow }); };
  const tap = (f: number) => {
    const next = [...picked, f];
    // One die: the tap is the roll. Several: they add up until "Use" (or until every die is picked).
    if (max <= 1 || next.length >= max) send({ rolls: next });
    else setPicked(next);
  };
  const sumOk = sum !== '' && Number(sum) >= n && Number(sum) <= n * die;
  return (
    <div className="stack tight" data-testid={testid}>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {editBonus && (
          <label className="small row" style={{ gap: 4, alignItems: 'center' }}>{bonusLabel ?? 'Bonus'}
            <input className="input" inputMode="numeric" style={{ width: 56 }} value={b} placeholder="0" disabled={off}
              onChange={(e) => { typed.current = true; setB(e.target.value.replace(/[^\d-]/g, '').replace(/(?!^)-/g, '').slice(0, 3)); }} data-testid={`${testid}-bonus`} />
            {/* Prefilled from the sheet and changed: say so, so the player sees it (the server logs the bonus used). */}
            {bonus !== undefined && bonusNow !== bonus && <span className="tiny muted" data-testid={`${testid}-bonus-changed`}>sheet says {sign(bonus)}</span>}
          </label>
        )}
        {max > 1 && !fixed && (
          <span className="row" role="group" aria-label={`How many d${die}`} style={{ gap: 2 }}>
            <button type="button" className="btn small" style={{ minWidth: 36 }} disabled={off || n <= 1} onClick={() => setCount(n - 1)} aria-label="One fewer">−</button>
            <span className="small" style={{ minWidth: 22, textAlign: 'center' }} data-testid={`${testid}-count`}>{n}</span>
            <button type="button" className="btn small" style={{ minWidth: 36 }} disabled={off || n >= max} onClick={() => setCount(n + 1)} aria-label="One more">+</button>
          </span>
        )}
        {!tableOnly && <button type="button" className="btn small primary" disabled={off} onClick={() => send({ count: n })} data-testid={`${testid}-here`}>
          <i className={`fa-solid ${die === 20 ? 'fa-dice-d20' : 'fa-dice'}`} aria-hidden="true" /> {label ? `Roll ${label}` : `Roll ${n > 1 ? n : ''}d${die}`}
        </button>}
        {!tableOnly && <button type="button" className={`btn small${picking ? ' on' : ''}`} aria-expanded={picking} disabled={off} onClick={() => { setPicking((p) => !p); setPicked([]); }} data-testid={`${testid}-table`}>I rolled at the table…</button>}
        {extra}
      </div>
      {advantage && <span className={`tiny ${advantage === 'adv' ? 'ok' : 'muted'}`} data-testid={`${testid}-adv`}>
        {advantage === 'adv' ? 'Your sheet gives advantage: roll two d20 and use the higher.' : advantage === 'dis' ? 'Your sheet gives disadvantage: roll two d20 and use the lower.' : 'Your sheet says this fails on its own (a condition). Ask your GM.'}
      </span>}
      {picking && (
        <div className="stack tight">
          <span className="tiny muted">{hint ?? (max > 1 ? `Tap each d${die} you rolled (up to ${max}).` : `What did the d${die} show?`)}{bonusNow ? ` Your bonus (${sign(bonusNow)}) is added.` : ''}</span>
          <div className="row" role="group" aria-label={`What your d${die} showed`} style={{ gap: 4, flexWrap: 'wrap' }}>
            {Array.from({ length: die }, (_, i) => i + 1).map((f) => (
              <button key={f} type="button" className="btn small" style={{ minWidth: 40 }} disabled={busy} onClick={() => tap(f)} data-testid={`${testid}-face-${f}`}>{f}</button>
            ))}
          </div>
          {picked.length > 0 && (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="small" data-testid={`${testid}-picked`}>{picked.join(', ')}{bonusNow ? ` (${sign(bonusNow)} each)` : ''}</span>
              {!fixed && <button type="button" className="btn small primary" disabled={busy} onClick={() => send({ rolls: picked })} data-testid={`${testid}-use`}>Use {picked.length} {picked.length === 1 ? 'die' : 'dice'}</button>}
              <button type="button" className="btn small ghost" disabled={busy} onClick={() => setPicked([])}>Clear</button>
            </div>
          )}
          {max > sumAbove && (
            <form className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }} onSubmit={(e) => { e.preventDefault(); if (sumOk) send({ sum: Number(sum), count: n }); }}>
              <span className="tiny muted">Lots of dice? Set how many above, then type their total:</span>
              <input className="input" inputMode="numeric" style={{ width: 64 }} value={sum} placeholder={`${n}–${n * die}`} aria-label={`Total of ${n}d${die}`} onChange={(e) => setSum(e.target.value.replace(/\D/g, '').slice(0, 4))} data-testid={`${testid}-sum`} />
              <button type="submit" className="btn small" disabled={busy || !sumOk} data-testid={`${testid}-sum-use`}>Use {n}d{die} = {sum || '?'}</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
