// 3D dice for the tavern: each die drops onto the table, tumbles and lands on the face that was rolled. A d6 is a real
// cube with pips; other dice are thick shapes of their kind (a d4 triangle, a d8 diamond, a d10 kite, a d12 pentagon,
// a d20 hexagon) with the number on top. Pure CSS 3D, no library. Reduced motion: they just appear.
import type { CSSProperties } from 'react';

type Size = 'sm' | 'md' | 'lg';
const PX: Record<Size, number> = { sm: 26, md: 40, lg: 58 };

/** Pips on a d6 face, as positions on a 3 x 3 grid. */
const PIPS: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
/** The cube's faces: which value sits where, and the turn that brings it to the front. */
const FACES: { v: number; at: string; turn: [number, number] }[] = [
  { v: 1, at: 'rotateY(0deg)', turn: [0, 0] },
  { v: 6, at: 'rotateY(180deg)', turn: [0, 180] },
  { v: 3, at: 'rotateY(90deg)', turn: [0, -90] },
  { v: 4, at: 'rotateY(-90deg)', turn: [0, 90] },
  { v: 2, at: 'rotateX(90deg)', turn: [-90, 0] },
  { v: 5, at: 'rotateX(-90deg)', turn: [90, 0] },
];
const SHAPE: Record<number, string> = {
  4: 'polygon(50% 4%, 97% 92%, 3% 92%)',
  8: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)',
  10: 'polygon(50% 0, 98% 42%, 50% 100%, 2% 42%)',
  12: 'polygon(50% 0, 98% 36%, 80% 96%, 20% 96%, 2% 36%)',
  20: 'polygon(25% 3%, 75% 3%, 100% 50%, 75% 97%, 25% 97%, 0 50%)',
};

/** A small stable wobble per die so a row of dice does not land in step. */
const wobble = (seed: string) => { let h = 7; for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) % 997; return h; };

export function Die3D({ sides, v, size = 'md', rollKey = '', on, onClick, loaded, label }: { sides: number; v: number; size?: Size; rollKey?: string; on?: boolean; onClick?: () => void; loaded?: boolean; label: string }) {
  const px = PX[size];
  const w = wobble(`${rollKey}:${v}`);
  const delay = (w % 5) * 45;
  const spinX = 540 + (w % 3) * 180, spinY = 360 + (w % 4) * 90;
  const cube = sides === 6 && v >= 1 && v <= 6;
  const turn = cube ? FACES.find((f) => f.v === v)!.turn : [0, 0];
  const style = { '--px': `${px}px`, '--half': `${px / 2}px`, '--rx': `${turn[0]}deg`, '--ry': `${turn[1]}deg`, '--sx': `${spinX}deg`, '--sy': `${spinY}deg`, '--delay': `${delay}ms` } as CSSProperties;
  const body = cube ? (
    <span className="tv3-cube">
      {FACES.map((f) => (
        <span key={f.v} className="tv3-face" style={{ transform: `${f.at} translateZ(var(--half))` }}>
          {Array.from({ length: 9 }, (_, i) => <i key={i} className={PIPS[f.v].includes(i) ? 'pip' : ''} />)}
        </span>
      ))}
    </span>
  ) : (
    <span className="tv3-cube poly">
      {/* Slices give the shape its thickness; the top one carries the number. */}
      {[-3, -2, -1, 0, 1, 2, 3].map((z) => <span key={z} className={`tv3-slice${z === 3 ? ' top' : ''}`} style={{ clipPath: SHAPE[sides] ?? SHAPE[20], transform: `translateZ(${z * px * 0.045}px)` }}>{z === 3 ? <b>{v}</b> : null}</span>)}
    </span>
  );
  const cls = `tv3 ${size}${on ? ' on' : ''}${loaded ? ' loaded' : ''}${cube ? '' : ` d${sides}`}`;
  if (onClick) return <button key={rollKey} type="button" className={cls} style={style} aria-pressed={!!on} aria-label={`${label}${on ? ', picked to re-roll' : ''}`} onClick={onClick}>{body}</button>;
  return <span key={rollKey} className={cls} style={style} role="img" aria-label={label}>{body}</span>;
}
