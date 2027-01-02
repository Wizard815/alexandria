// The battle simulator's graphs: outcome bars for each version, and the win rate over a range of one number.
import { useState } from 'react';
import type { Odds, Sweep } from './types.ts';

const PARTS = [['win', 'Party wins'], ['left', 'No winner'], ['lose', 'Party wiped out']] as const;
export const Legend = () => <div className="legend">{PARTS.map(([k, t]) => <span key={k}><i style={{ ['--c' as any]: `var(--${k})` }} />{t}</span>)}</div>;

export function Outcome({ o }: { o: Pick<Odds, 'win' | 'lose' | 'left' | 'unfinished'> }) {
  const v = { win: o.win, left: o.left + o.unfinished, lose: o.lose };
  return (
    <div className="track" role="img" aria-label={PARTS.map(([k, t]) => `${t} ${Math.round(v[k])}%`).join(', ')}>
      {PARTS.map(([k, t]) => v[k] > 0 && <i key={k} className={k} title={`${t} ${v[k]}%`} style={{ ['--c' as any]: `var(--${k})`, width: `${v[k]}%` }}>{v[k] >= 9 ? `${Math.round(v[k])}%` : ''}</i>)}
    </div>
  );
}

/** The value whose win rate is nearest the goal. */
export const nearest = (s: Sweep, goal: number) => s.points.filter((p) => p.runs || p.win).reduce((b, p) => (Math.abs(p.win - goal) < Math.abs(b.win - goal) ? p : b), s.points[0]);

const W = 640, H = 260, L = 44, R = 16, T = 18, B = 42;
export function RangeChart({ s, goal }: { s: Sweep; goal: number }) {
  const [at, setAt] = useState<number | null>(null);
  const lo = s.points[0].value, hi = s.points.at(-1)!.value;
  const x = (v: number) => L + ((v - lo) / Math.max(1, hi - lo)) * (W - L - R), y = (p: number) => T + (1 - p / 100) * (H - T - B);
  const best = nearest(s, goal), on = at === null ? null : s.points[at];
  const every = Math.ceil(s.points.length / 8);
  return (
    <figure style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`How often the party wins as ${s.label.toLowerCase()} goes from ${lo} to ${hi}`} onPointerLeave={() => setAt(null)}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W; setAt(s.points.reduce((b, p, i) => (Math.abs(x(p.value) - px) < Math.abs(x(s.points[b].value) - px) ? i : b), 0)); }}>
        {[0, 25, 50, 75, 100].map((p) => <g key={p}><path d={`M${L} ${y(p)}H${W - R}`} stroke="var(--line)" /><text x={L - 7} y={y(p) + 4} textAnchor="end">{p}%</text></g>)}
        <path d={`M${L} ${y(goal)}H${W - R}`} stroke="var(--accent)" strokeDasharray="5 4" /><text x={W - R} y={y(goal) - 5} textAnchor="end" style={{ paintOrder: 'stroke', stroke: 'var(--panel)', strokeWidth: 5 }}>{`Goal ${goal}%`}</text>
        {s.now >= lo && s.now <= hi && <g><path d={`M${x(s.now)} ${T}V${H - B}`} stroke="var(--muted)" strokeDasharray="2 3" /><text x={x(s.now)} y={T - 5} textAnchor="middle">now {s.now}</text></g>}
        {on && <path d={`M${x(on.value)} ${T}V${H - B}`} stroke="var(--text)" />}
        <path d={s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.value)} ${y(p.win)}`).join('')} fill="none" stroke="var(--win)" strokeWidth="2" />
        {s.points.map((p, i) => <g key={p.value}><circle cx={x(p.value)} cy={y(p.win)} r={p === best ? 7 : 5} fill={p === best ? 'var(--accent)' : 'var(--win)'} stroke="var(--panel)" strokeWidth="2" />{i % every === 0 && <text x={x(p.value)} y={H - B + 17} textAnchor="middle">{p.value}</text>}</g>)}
        <text x={(L + W - R) / 2} y={H - 6} textAnchor="middle">{s.label}</text>
      </svg>
      <figcaption className="small" aria-live="polite">{on ? <><b>{s.label} {on.value}:</b> party wins {on.win}%, wiped out {on.lose}%, {on.avgDown} downed on average, {on.rounds} rounds.</> : <>{Math.abs(best.win - goal) > 10 ? 'Nothing in this range gets near your goal. The closest is' : 'Closest to your goal:'} <b>{s.label.toLowerCase()} {best.value}</b>, where the party wins {best.win}%.</>}</figcaption>
      <details className="small"><summary>As a table</summary>
        <div className="scroll"><table className="table"><thead><tr><th>{s.label}</th><th>Party wins</th><th>Wiped out</th><th>Downed</th><th>Rounds</th></tr></thead>
          <tbody>{s.points.map((p) => <tr key={p.value}><td>{p.value}</td><td>{p.win}%</td><td>{p.lose}%</td><td>{p.avgDown}</td><td>{p.rounds}</td></tr>)}</tbody></table></div>
      </details>
    </figure>
  );
}
