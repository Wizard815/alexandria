// The Wyrm's Wheel drawn like a real roulette: a wheel with a wooden rim, gold frets, the pockets in their true order,
// a turret in the middle and a ball that spins round to the pocket it lands in; and a felt betting table (the 0 on top,
// three columns of numbers, dozens, the even-money bets down the side, "2 to 1" under each column) where a chip sits
// on the bet picked. A wheel game that is not the standard 0 to 36 gets plain buttons instead (the caller decides).
import { useEffect, useRef, useState } from 'react';
import { coins } from '../../lib/format.ts';

const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
/** The colour of a pocket on the wheel. */
export const pocket = (n: number) => (n === 0 ? 'green' : REDS.has(n) ? 'red' : 'black');

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The wheel. When `ball` changes the wheel turns one way and the ball the other, and both come to rest with the
 * ball in its pocket at the top. `spinKey` (the round) spins it again when the same number comes up twice.
 */
export function Wheel({ order, ball, size = 220, spinKey }: { order: number[]; ball: number | null; size?: number; spinKey?: string | number }) {
  const n = order.length;
  const c = size / 2;
  const R = { rim: c - 1, track: c * 0.9, outer: c * 0.8, num: c * 0.72, inner: c * 0.62, cone: c * 0.42 };
  const step = 360 / n;
  const idx = ball === null ? -1 : order.indexOf(ball);
  // The wheel's turn: the landed pocket comes to the top. The ball: a few turns the other way, ending at the top.
  const [turn, setTurn] = useState(() => (idx >= 0 ? -idx * step : 0));
  const [ballTurn, setBallTurn] = useState(0);
  const [moving, setMoving] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (idx < 0) return;
    if (first.current || reduced()) { first.current = false; setTurn(-idx * step); setBallTurn(0); return; }
    setMoving(true);
    setTurn((t) => { const base = Math.floor(t / 360) * 360 - 3 * 360; return base - idx * step; });
    setBallTurn((b) => Math.ceil(b / 360) * 360 + 4 * 360);
    const done = setTimeout(() => setMoving(false), 4200);
    return () => clearTimeout(done);
  }, [idx, spinKey, step]);
  const wedge = (r0: number, r1: number) => {
    const a = ((step / 2) * Math.PI) / 180;
    const p = (r: number, s: number) => `${c + r * Math.sin(s * a)} ${c - r * Math.cos(s * a)}`;
    return `M ${p(r0, -1)} L ${p(r1, -1)} A ${r1} ${r1} 0 0 1 ${p(r1, 1)} L ${p(r0, 1)} A ${r0} ${r0} 0 0 0 ${p(r0, -1)} Z`;
  };
  const label = ball === null ? 'The wheel, not spun yet' : moving ? 'The wheel is spinning' : `The wheel: the ball is in ${ball} ${pocket(ball)}`;
  return (
    <svg className={`tv-wheel${moving ? ' moving' : ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} data-testid="tavern-wheel">
      <defs>
        <radialGradient id="tvw-wood" cx="50%" cy="45%" r="55%"><stop offset="80%" stopColor="#6b3a1c" /><stop offset="92%" stopColor="#8a4d26" /><stop offset="100%" stopColor="#3d200e" /></radialGradient>
        <radialGradient id="tvw-cone" cx="45%" cy="40%" r="60%"><stop offset="0%" stopColor="#a86a35" /><stop offset="100%" stopColor="#4a2711" /></radialGradient>
        <radialGradient id="tvw-ball" cx="35%" cy="35%" r="65%"><stop offset="0%" stopColor="#ffffff" /><stop offset="100%" stopColor="#b9b9b9" /></radialGradient>
      </defs>
      <circle cx={c} cy={c} r={R.rim} fill="url(#tvw-wood)" />
      <circle cx={c} cy={c} r={R.track} fill="#2a160a" stroke="#c9a24a" strokeWidth={size / 160} />
      <g className="tv-wheel-turn" style={{ transform: `rotate(${turn}deg)`, transformOrigin: `${c}px ${c}px` }}>
        {order.map((x, i) => (
          <g key={x} transform={`rotate(${i * step} ${c} ${c})`}>
            <path d={wedge(R.inner, R.outer)} className={`tv-wedge ${pocket(x)}${!moving && i === idx ? ' hit' : ''}`} />
            <text x={c} y={c - R.num} className="tv-wedge-n" fontSize={size / 19} textAnchor="middle" dominantBaseline="central">{x}</text>
          </g>
        ))}
        <circle cx={c} cy={c} r={R.inner} fill="none" stroke="#c9a24a" strokeWidth={size / 110} />
        <circle cx={c} cy={c} r={R.cone} fill="url(#tvw-cone)" stroke="#c9a24a" strokeWidth={size / 200} />
        {/* The turret: a gold cross with knobs. */}
        <g stroke="#e3c46b" strokeWidth={size / 45} strokeLinecap="round">
          <line x1={c - R.cone * 0.7} y1={c} x2={c + R.cone * 0.7} y2={c} />
          <line x1={c} y1={c - R.cone * 0.7} x2={c} y2={c + R.cone * 0.7} />
        </g>
        {[0, 90, 180, 270].map((a) => <circle key={a} cx={c + R.cone * 0.72 * Math.sin((a * Math.PI) / 180)} cy={c - R.cone * 0.72 * Math.cos((a * Math.PI) / 180)} r={size / 40} fill="#e3c46b" />)}
        <circle cx={c} cy={c} r={size / 22} fill="#e3c46b" />
      </g>
      {ball !== null && (
        <g className="tv-wheel-ball" style={{ transform: `rotate(${ballTurn}deg)`, transformOrigin: `${c}px ${c}px` }}>
          <circle cx={c} cy={c - (R.outer + R.inner) / 2} r={size * 0.028} fill="url(#tvw-ball)" stroke="#777" strokeWidth={0.6} />
        </g>
      )}
      {/* A small marker at the top shows where the result is read. */}
      <path d={`M ${c - size * 0.025} ${size * 0.005} L ${c + size * 0.025} ${size * 0.005} L ${c} ${size * 0.045} Z`} fill="#e3c46b" />
    </svg>
  );
}

interface Pick { id: string; label: string; faces: number[]; x: number }

/** Is this the standard 0 to 36 wheel with the usual bets (so the felt table fits)? */
export const standardWheel = (wheel: number[] | null | undefined) => !!wheel && wheel.length === 37;

/**
 * The felt: tap a number or a bet and a chip goes on it. Phones get the table standing up (0 on top, three columns,
 * dozens and even-money bets down the left); wide screens get it lying down like a real table.
 */
export function RouletteTable({ picks, numberX, pickId, setPick, chipCp }: { picks: Pick[]; numberX: number | null | undefined; pickId: string; setPick: (id: string) => void; chipCp: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= 560));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const has = (id: string) => picks.find((p) => p.id === id);
  const numId = (k: number) => (k === 0 && has('green') ? 'green' : numberX ? `n:${k}` : '');
  // Grid cells: [id, label, column, row, column span, row span, class].
  type Cell = [string, string, number, number, number, number, string];
  const cells: Cell[] = [];
  const add = (id: string, label: string, x: number, y: number, w: number, h: number, cls: string) => { if (id && (id.startsWith('n:') || has(id))) cells.push([id, label, x, y, w, h, cls]); };
  if (wide) {
    // Lying down: the 0 on the left, numbers in 12 columns of 3 (3 on top), "2 to 1" on the right, dozens and the
    // even-money bets underneath.
    add(numId(0), '0', 1, 1, 1, 3, 'green zero');
    for (let k = 1; k <= 36; k++) add(numId(k), String(k), Math.ceil(k / 3) + 1, 3 - ((k - 1) % 3), 1, 1, pocket(k));
    ['column-3', 'column-2', 'column-1'].forEach((id, i) => add(id, '2 to 1', 14, i + 1, 1, 1, 'out'));
    ['dozen-1', 'dozen-2', 'dozen-3'].forEach((id, i) => add(id, ['1st 12', '2nd 12', '3rd 12'][i], 2 + i * 4, 4, 4, 1, 'out'));
    [['low', '1 to 18'], ['even', 'Even'], ['red', ''], ['black', ''], ['odd', 'Odd'], ['high', '19 to 36']].forEach(([id, l], i) => add(id, l, 2 + i * 2, 5, 2, 1, `out ${id === 'red' || id === 'black' ? `diamond ${id}` : ''}`));
  } else {
    // Standing up: the 0 on top, numbers in 12 rows of 3, "2 to 1" at the bottom, dozens and even-money bets on the left.
    add(numId(0), '0', 3, 1, 3, 1, 'green zero');
    for (let k = 1; k <= 36; k++) add(numId(k), String(k), 3 + ((k - 1) % 3), Math.ceil(k / 3) + 1, 1, 1, pocket(k));
    ['column-1', 'column-2', 'column-3'].forEach((id, i) => add(id, '2 to 1', 3 + i, 14, 1, 1, 'out'));
    ['dozen-1', 'dozen-2', 'dozen-3'].forEach((id, i) => add(id, ['1st 12', '2nd 12', '3rd 12'][i], 2, 2 + i * 4, 1, 4, 'out side'));
    [['low', '1 to 18'], ['even', 'Even'], ['red', ''], ['black', ''], ['odd', 'Odd'], ['high', '19 to 36']].forEach(([id, l], i) => add(id, l, 1, 2 + i * 2, 1, 2, `out side ${id === 'red' || id === 'black' ? `diamond ${id}` : ''}`));
  }
  const nameOf = (id: string) => (id === 'green' ? '0' : id.startsWith('n:') ? id.slice(2) : has(id)?.label ?? id);
  const xOf = (id: string) => (id.startsWith('n:') ? numberX ?? 0 : has(id)?.x ?? 0);
  return (
    <div ref={box} className="tv-felt-wrap">
      <div className={`tv-felt ${wide ? 'wide' : 'tall'}`} role="radiogroup" aria-label="The betting table" data-testid="tavern-felt">
        {cells.map(([id, label, x, y, w, h, cls]) => (
          <button key={id} type="button" role="radio" aria-checked={pickId === id} aria-label={`${nameOf(id)}, pays ${xOf(id)} times`} className={`tv-felt-cell ${cls}`} style={{ gridColumn: `${x} / span ${w}`, gridRow: `${y} / span ${h}` }} onClick={() => setPick(id)} data-testid={id.startsWith('n:') || id === 'green' ? `tavern-number-${id === 'green' ? 0 : id.slice(2)}` : `tavern-pick-${id}`}>
            <span className="tv-felt-label">{label}</span>
            {pickId === id && <span className="tv-chip" aria-hidden="true">{coins(chipCp).replace(/ /g, ' ')}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
