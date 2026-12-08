// Shared bits of the tavern screens: dice, a seat's face, the turn timer, the log.
import { useEffect, useState } from 'react';
import { coins } from '../../lib/format.ts';
import type { GameDice, Line, Odds, RollRec, Seat } from './types.ts';

export const money = (cp: number | null | undefined) => coins(cp ?? 0);

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];
const SUIT_NAME = ['spades', 'hearts', 'diamonds', 'clubs'];
const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
/** The colour of a pocket on the wheel. */
export const pocket = (n: number) => (n === 0 ? 'green' : REDS.has(n) ? 'red' : 'black');
const SYMBOL: Record<string, string> = { Crown: 'fa-crown', Dragon: 'fa-dragon', Goblet: 'fa-wine-glass', Skull: 'fa-skull', Coin: 'fa-coins', Moon: 'fa-moon' };

export function face(d: GameDice, v: number | null): string {
  if (v === null) return '?';
  if (d.kind === 'cards') return `${RANKS[v % 13]}${SUITS[Math.floor(v / 13) % 4]}`;
  return d.faces?.[v - (d.zero ? 0 : 1)] ?? String(v);
}

/** One die, card, pocket or reel. `onClick` turns it into a toggle (choosing dice to re-roll). */
export function Die({ dice, v, size = 'md', on, onClick, loaded }: { dice: GameDice; v: number | null; size?: 'sm' | 'md' | 'lg'; on?: boolean; onClick?: () => void; loaded?: boolean }) {
  const label = face(dice, v);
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

export function DiceRow({ dice, values, size, loaded }: { dice: GameDice; values: (number | null)[]; size?: 'sm' | 'md' | 'lg'; loaded?: boolean }) {
  return <span className={`tv-dice${dice.kind === 'cards' ? ' cards' : ''}`}>{values.map((v, i) => <Die key={i} dice={dice} v={v} size={size} loaded={loaded} />)}</span>;
}

/** The wheel drawn in its true pocket order, the ball on the last spin. */
export function Wheel({ order, ball, size = 180 }: { order: number[]; ball: number | null; size?: number }) {
  const r = size / 2, n = order.length, inner = r * 0.62;
  const at = (i: number, rad: number) => { const a = ((i + 0.5) / n) * Math.PI * 2 - Math.PI / 2; return [r + rad * Math.cos(a), r + rad * Math.sin(a)]; };
  const wedge = (i: number) => {
    const a0 = (i / n) * Math.PI * 2 - Math.PI / 2, a1 = ((i + 1) / n) * Math.PI * 2 - Math.PI / 2;
    const p = (a: number, rad: number) => `${r + rad * Math.cos(a)} ${r + rad * Math.sin(a)}`;
    return `M ${p(a0, inner)} L ${p(a0, r - 1)} A ${r - 1} ${r - 1} 0 0 1 ${p(a1, r - 1)} L ${p(a1, inner)} A ${inner} ${inner} 0 0 0 ${p(a0, inner)} Z`;
  };
  const bi = ball === null ? -1 : order.indexOf(ball);
  return (
    <svg className="tv-wheel" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={ball === null ? 'The wheel, not spun yet' : `The wheel: the ball is on ${ball} ${pocket(ball)}`}>
      {order.map((x, i) => <path key={x} d={wedge(i)} className={`tv-wedge ${pocket(x)}${i === bi ? ' hit' : ''}`} />)}
      {order.map((x, i) => { const [tx, ty] = at(i, (r + inner) / 2); return <text key={`t${x}`} x={tx} y={ty} className="tv-wedge-n" fontSize={size / 22} textAnchor="middle" dominantBaseline="central">{x}</text>; })}
      {bi >= 0 && (() => { const [bx, by] = at(bi, inner - size * 0.05); return <circle cx={bx} cy={by} r={size * 0.03} className="tv-ball" />; })()}
      <text x={r} y={r} textAnchor="middle" dominantBaseline="central" className="tv-wheel-hub" fontSize={size / 7}>{ball ?? ''}</text>
    </svg>
  );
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
  let best: RollRec | null = null;
  for (const s of t.seats) {
    const r = s.history?.[s.history.length - 1] ?? s.last ?? null;
    if (r && r.dice[0] !== null && (!best || r.round > best.round)) best = r;
  }
  return best ? best.dice[0] : null;
}
