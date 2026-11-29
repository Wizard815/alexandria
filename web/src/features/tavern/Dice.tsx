// Shared bits of the tavern screens: dice, a seat's face, the turn timer, the log.
import { useEffect, useState } from 'react';
import { coins } from '../../lib/format.ts';
import type { GameDice, Line, RollRec, Seat } from './types.ts';

export const money = (cp: number | null | undefined) => coins(cp ?? 0);

export function face(d: GameDice, v: number | null): string {
  if (v === null) return '?';
  return d.faces?.[v - (d.zero ? 0 : 1)] ?? String(v);
}

/** One die. `pick` turns it into a toggle (choosing dice to re-roll). */
export function Die({ dice, v, size = 'md', on, onClick, loaded }: { dice: GameDice; v: number | null; size?: 'sm' | 'md' | 'lg'; on?: boolean; onClick?: () => void; loaded?: boolean }) {
  const label = face(dice, v);
  const cls = `tv-die ${size}${v === null ? ' hidden' : ''}${on ? ' on' : ''}${loaded ? ' loaded' : ''}${label.length > 2 ? ' word' : ''}`;
  if (onClick) return <button type="button" className={cls} aria-pressed={!!on} aria-label={`Die showing ${label}${on ? ', picked to re-roll' : ''}`} onClick={onClick}>{label}</button>;
  return <span className={cls} aria-label={v === null ? 'Hidden die' : `Die showing ${label}`}>{label}</span>;
}

export function DiceRow({ dice, values, size, loaded }: { dice: GameDice; values: (number | null)[]; size?: 'sm' | 'md' | 'lg'; loaded?: boolean }) {
  return <span className="tv-dice">{values.map((v, i) => <Die key={i} dice={dice} v={v} size={size} loaded={loaded} />)}</span>;
}

export function Avatar({ seat }: { seat: Pick<Seat, 'name' | 'portrait' | 'kind'> }) {
  if (seat.portrait) return <img className="tv-avatar" src={seat.portrait} alt="" referrerPolicy="no-referrer" />;
  return <span className={`tv-avatar${seat.kind === 'house' ? ' house' : ''}`} aria-hidden="true">{seat.kind === 'house' ? <i className="fa-solid fa-building-columns" /> : seat.name.slice(0, 1)}</span>;
}

/** Seconds left on a turn, counting down live. */
export function useLeft(deadline: string | null): number | null {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!deadline) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [deadline]);
  return deadline ? Math.max(0, Math.ceil((Date.parse(deadline) - now) / 1000)) : null;
}

export function Timer({ deadline, total }: { deadline: string | null; total: number }) {
  const left = useLeft(deadline);
  if (left === null || !total) return null;
  const pct = Math.max(0, Math.min(100, (left / total) * 100));
  return (
    <div className={`tv-timer${left <= 10 ? ' urgent' : ''}`} role="timer" aria-label={`${left} seconds left on this turn`}>
      <span className="tv-timer-bar" style={{ width: `${pct}%` }} />
      <span className="tv-timer-text">{left}s</span>
    </div>
  );
}

export function rollText(r: RollRec) {
  return r.kind === 'reroll' ? 'Re-roll' : r.kind === 'push' ? 'Push' : r.kind === 'house' ? 'House' : 'Roll';
}

export function History({ dice, history }: { dice: GameDice; history: RollRec[] }) {
  if (!history.length) return <p className="small muted">No rolls yet.</p>;
  return (
    <ol className="tv-history" aria-label="Roll history">
      {[...history].reverse().map((r, i) => (
        <li key={i} className={r.bust ? 'bust' : ''}>
          <span className="tiny muted">R{r.round} · {rollText(r)}</span>
          <DiceRow dice={dice} values={r.dice} size="sm" loaded={r.loaded} />
          <span className="small">{r.value === null ? '' : `= ${r.value}`}{r.bust ? ' · bust' : ''}{r.loaded ? ' · loaded' : ''}</span>
        </li>
      ))}
    </ol>
  );
}

export function Log({ lines, max = 30 }: { lines: Line[]; max?: number }) {
  if (!lines.length) return null;
  return (
    <ol className="tv-log" aria-label="Table log">
      {lines.slice(-max).reverse().map((l, i) => <li key={i} className={l.gm ? 'gm' : ''}>{l.gm && <span className="chip teal tiny">GM</span>} <span className="tiny faint">R{l.round}</span> {l.text}</li>)}
    </ol>
  );
}

export const STATUS_LABEL: Record<string, string> = { setup: 'Seating', playing: 'Playing', paused: 'Paused', done: 'Over' };
export const PHASE_LABEL: Record<string, string> = { setup: 'Seating', stake: 'Bets on the table', bet: 'Betting', act: 'Rolling', done: 'Over' };
