// Shared bits of the tavern screens: dice, a seat's face, the turn timer, the log.
import { useEffect, useState } from 'react';
import { coins } from '../../lib/format.ts';
import type { GameDice, Line, Odds, RollRec, Seat } from './types.ts';

export const money = (cp: number | null | undefined) => coins(cp ?? 0);

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];
const SUIT_NAME = ['spades', 'hearts', 'diamonds', 'clubs'];
import { pocket } from './Roulette.tsx';
import { Die3D } from '../../ui/Dice3D.tsx';
export { Wheel, pocket } from './Roulette.tsx';
const SYMBOL: Record<string, string> = { Crown: 'fa-crown', Dragon: 'fa-dragon', Goblet: 'fa-wine-glass', Skull: 'fa-skull', Coin: 'fa-coins', Moon: 'fa-moon' };

export function face(d: GameDice, v: number | null): string {
  if (v === null) return '?';
  if (d.kind === 'cards') return `${RANKS[v % 13]}${SUITS[Math.floor(v / 13) % 4]}`;
  return d.faces?.[v - (d.zero ? 0 : 1)] ?? String(v);
}

/** One die, card, pocket or reel. `onClick` turns it into a toggle (choosing dice to re-roll). `rollKey` changes on
 * every new roll: plain dice drop and tumble in 3D again (the small history dice stay flat). */
export function Die({ dice, v, size = 'md', on, onClick, loaded, rollKey }: { dice: GameDice; v: number | null; size?: 'sm' | 'md' | 'lg'; on?: boolean; onClick?: () => void; loaded?: boolean; rollKey?: string }) {
  const label = face(dice, v);
  if ((!dice.kind || dice.kind === 'dice') && !dice.faces && v !== null && size !== 'sm') {
    return <Die3D sides={dice.sides} v={v} size={size} rollKey={rollKey ?? ''} on={on} onClick={onClick} loaded={loaded} label={`Die showing ${label}${loaded ? ', loaded' : ''}`} />;
  }
  if (dice.kind === 'cards') {
    if (v === null) return <span className={`tv-card ${size} back`} aria-label="A card face down" />;
    const suit = Math.floor(v / 13) % 4;
    return <span className={`tv-card ${size}${suit === 1 || suit === 2 ? ' red' : ''}${loaded ? ' loaded' : ''}`} aria-label={`${RANKS[v % 13]} of ${SUIT_NAME[suit]}`}><b>{RANKS[v % 13]}</b><i>{SUITS[suit]}</i></span>;
  }
  if (dice.kind === 'wheel' && v !== null) return <span className={`tv-pocket ${size} ${pocket(v)}`} aria-label={`The ball on ${v} ${pocket(v)}`}>{v}</span>;
  const icon = dice.kind === 'reels' ? SYMBOL[label] : undefined;
  const cls = `tv-die ${size}${v === null ? ' hidden' : ''}${on ? ' on' : ''}${loaded ? ' loaded' : ''}${label.length > 2 && !icon ? ' word' : ''}${dice.kind === 'reels' ? ' reel' : ''}`;
  const body = icon ? <><i className={`fa-solid ${icon}`} aria-hidden="true" /><small>{label}</small></> : label;
  if (onClick) return <button type="button" className={cls} aria-pressed={!!on} aria-label={`Die showing ${label}${on ? ', picked to re-roll' : ''}`} onClick={onClick}>{body}</button>;
  return <span className={cls} aria-label={v === null ? 'Hidden die' : `${dice.kind === 'reels' ? 'Reel' : 'Die'} showing ${label}`}>{body}</span>;
}

export function DiceRow({ dice, values, size, loaded, rollKey }: { dice: GameDice; values: (number | null)[]; size?: 'sm' | 'md' | 'lg'; loaded?: boolean; rollKey?: string }) {
  return <span className={`tv-dice${dice.kind === 'cards' ? ' cards' : ''}`}>{values.map((v, i) => <Die key={`${i}:${v}`} dice={dice} v={v} size={size} loaded={loaded} rollKey={`${rollKey ?? ''}:${i}:${v}`} />)}</span>;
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
export const PHASE_LABEL: Record<string, string> = { setup: 'Seating', stake: 'Bets on the table', roll: 'Roll your dice', bet: 'Betting', act: 'Playing', done: 'Over' };

/** What each bet or line pays and how often (the server works it out), and what the House keeps. */
export function Paytable({ odds }: { odds: Odds }) {
  return (
    <div className="stack tight">
      <ul className="tv-paytable" aria-label="Pay table">
        <li><span className="tiny muted">Bet or line</span><span className="tiny muted">Pays</span><span className="tiny muted">How often</span></li>
        {odds.lines.map((l) => <li key={l.label}><span>{l.label}</span><b>×{l.x}</b><span>{l.chancePct}%</span></li>)}
      </ul>
      <p className="tv-odds">{odds.note}</p>
    </div>
  );
}

/** Where the ball landed last on a wheel table (everyone shares one spin a round). */
export function lastSpin(t: { seats: { history?: RollRec[]; last?: RollRec | null }[] }): number | null {
  return lastSpinRec(t)?.dice[0] ?? null;
}
/** The record of the last spin (its round tells a new spin from the same number coming up again). */
export function lastSpinRec(t: { seats: { history?: RollRec[]; last?: RollRec | null }[] }): RollRec | null {
  let best: RollRec | null = null;
  for (const s of t.seats) {
    const r = s.history?.[s.history.length - 1] ?? s.last ?? null;
    if (r && r.dice[0] !== null && (!best || r.round > best.round)) best = r;
  }
  return best;
}
