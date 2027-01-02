// The battle simulator's map: the field with its tokens (walls drawn and tokens placed by tapping), and one fight
// played back step by step on it.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Battle, Ev, Film, Unit } from './types.ts';

const S = 20;
interface Spot { x: number; y: number; hp: number }
const letters = (u: Unit) => { const n = /(\d+)$/.exec(u.name)?.[1]; return n ? `${u.name[0]}${n}` : u.name.replace(/^(the|a) /i, '').slice(0, 2); };
const mid = (u: Unit, s: { x: number; y: number }): [number, number] => [(s.x + (u.size ?? 1) / 2) * S, (s.y + (u.size ?? 1) / 2) * S];

function Ground({ field }: { field: Battle['field'] }) {
  const { cols, rows } = field;
  const grid = useMemo(() => { let d = ''; for (let x = 0; x <= cols; x++) d += `M${x * S} 0V${rows * S}`; for (let y = 0; y <= rows; y++) d += `M0 ${y * S}H${cols * S}`; return d; }, [cols, rows]);
  return <>
    <path d={grid} stroke="#232b3a" fill="none" />
    {field.walls?.map((w) => { const [x, y] = w.split(',').map(Number); return <rect key={w} x={x * S} y={y * S} width={S} height={S} fill="#6b6253" />; })}
  </>;
}

function Token({ u, s, field, picked }: { u: Unit; s: Spot; field: Battle['field']; picked?: boolean }) {
  const size = (u.size ?? 1) * S, c = size / 2, r = c - 2, f = Math.max(0, Math.min(0.9999, s.hp / u.hp)), a = 2 * Math.PI * f - Math.PI / 2;
  // The name stays inside the map: nudged in at the sides, and above the token on the last row.
  const name = u.name.length > 16 ? `${u.name.slice(0, 15)}…` : u.name, half = name.length * 2.4 + 2;
  const nx = Math.max(half - s.x * S, Math.min((field.cols - s.x) * S - half, c)), ny = s.y * S + size + 10 > field.rows * S ? -3 : size + 8;
  return (
    <g className="tok" style={{ transform: `translate(${s.x * S}px, ${s.y * S}px)`, opacity: s.hp <= 0 ? 0.35 : 1 }}>
      <circle cx={c} cy={c} r={r} fill={u.side === 'party' ? 'var(--pc)' : 'var(--foe)'} stroke={picked ? 'var(--accent)' : '#10151d'} strokeWidth={picked ? 3 : 1} />
      {f > 0 && <path d={`M${c} ${c - r}A${r} ${r} 0 ${f > 0.5 ? 1 : 0} 1 ${c + r * Math.cos(a)} ${c + r * Math.sin(a)}`} fill="none" strokeWidth="3" stroke={f > 0.5 ? '#7be0b5' : f > 0.25 ? '#ffd166' : '#ff7a5c'} />}
      <text x={c} y={c + 4} textAnchor="middle" fontWeight="700" style={{ fontSize: size > S ? 13 : 9 }}>{letters(u)}</text>
      <text className="name" x={nx} y={ny} textAnchor="middle">{name}</text>
    </g>
  );
}

/** Where a unit starts when nobody placed it: the same spread the server uses. */
export function startOf(b: Battle, u: Unit): [number, number] {
  if (u.at) return u.at;
  const same = b.units.filter((x) => x.side === u.side), k = same.indexOf(u), size = u.size ?? 1;
  return [Math.min(b.field.cols - size, Math.round(b.field.cols * (u.side === 'party' ? 0.15 : 0.7) - 0.5)), Math.min(b.field.rows - size, Math.floor(((k + 1) * b.field.rows) / (same.length + 1)))];
}

/** The field before the fight: tap a square for a wall, or a token and then its new square. */
export function FieldEditor({ battle, onChange }: { battle: Battle; onChange: (b: Battle) => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const { cols, rows, walls = [] } = battle.field;
  const spots = battle.units.map((u) => { const [x, y] = startOf(battle, u); return { u, x, y }; });
  const tap = (x: number, y: number) => {
    const here = spots.find((s) => x >= s.x && y >= s.y && x < s.x + (s.u.size ?? 1) && y < s.y + (s.u.size ?? 1));
    if (here) return setPicked(here.u.id === picked ? null : here.u.id);
    if (picked) { onChange({ ...battle, units: battle.units.map((u) => (u.id === picked ? { ...u, at: [Math.min(x, cols - (u.size ?? 1)), Math.min(y, rows - (u.size ?? 1))] } : u)) }); return setPicked(null); }
    const k = `${x},${y}`;
    onChange({ ...battle, field: { ...battle.field, walls: walls.includes(k) ? walls.filter((w) => w !== k) : [...walls, k] } });
  };
  const size = (k: 'cols' | 'rows', v: number) => { const field = { ...battle.field, [k]: Math.max(6, Math.min(60, v || 6)) }; onChange({ ...battle, field: { ...field, walls: walls.filter((w) => { const [x, y] = w.split(',').map(Number); return x < field.cols && y < field.rows; }) }, units: battle.units.map((u) => (u.at ? { ...u, at: [Math.min(u.at[0], field.cols - (u.size ?? 1)), Math.min(u.at[1], field.rows - (u.size ?? 1))] } : u)) }); };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <p className="muted small" style={{ margin: 0 }}>{picked ? `Tap the square where ${battle.units.find((u) => u.id === picked)?.name ?? 'it'} starts.` : 'Tap a square to add or remove a wall. Tap a token, then a square, to move it. Each square is 5 feet.'}</p>
      <svg className="board edit" data-testid="arena-field" viewBox={`0 0 ${cols * S} ${rows * S}`} role="img" aria-label="The battlefield" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(), k = Math.min(r.width / (cols * S), r.height / (rows * S)); const x = Math.floor((e.clientX - r.left - (r.width - cols * S * k) / 2) / k / S), y = Math.floor((e.clientY - r.top - (r.height - rows * S * k) / 2) / k / S); if (x >= 0 && y >= 0 && x < cols && y < rows) tap(x, y); }}>
        <Ground field={battle.field} />
        {spots.map(({ u, x, y }) => <Token key={u.id} u={u} field={battle.field} s={{ x, y, hp: u.hp }} picked={u.id === picked} />)}
      </svg>
      <div className="row arena-form" style={{ gap: 10 }}>
        <label>Squares across<input className="input" type="number" min={6} max={60} value={cols} onChange={(e) => size('cols', Number(e.target.value))} /></label>
        <label>Squares down<input className="input" type="number" min={6} max={60} value={rows} onChange={(e) => size('rows', Number(e.target.value))} /></label>
        {walls.length > 0 && <button className="btn small ghost" onClick={() => onChange({ ...battle, field: { cols, rows } })}>Clear the walls</button>}
      </div>
    </div>
  );
}

const WAIT: Record<string, number> = { round: 700, move: 520, hit: 650, pulse: 800, info: 350, arrive: 120 };

/** One fight, step by step. */
export function Replay({ battle, film }: { battle: Battle; film: Film }) {
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const list = useRef<HTMLOListElement>(null);
  const log = film.log, last = log.length - 1;
  const by = useMemo(() => new Map(battle.units.map((u) => [u.id, u])), [battle]);
  /** Where everyone stands and how hurt they are after each step. */
  const states = useMemo(() => { let now: Record<string, Spot> = {}; return log.map((e) => { if (e.path || e.hp) { now = { ...now }; if (e.path && by.has(e.who)) { const [x, y] = e.path.at(-1)!; now[e.who] = { ...(now[e.who] ?? { hp: by.get(e.who)!.hp }), x, y }; } for (const k in e.hp) if (now[k]) now[k] = { ...now[k], hp: e.hp[k] }; } return now; }); }, [log, by]);
  useEffect(() => { const first = log.findIndex((e) => e.kind === 'round'); setAt(Math.max(0, first)); setPlaying(false); }, [film, log]);
  useEffect(() => {
    if (!playing) return;
    if (at >= last) { setPlaying(false); return; }
    const t = setTimeout(() => setAt(at + 1), (WAIT[log[at].kind] ?? 520) / speed);
    return () => clearTimeout(t);
  }, [playing, at, last, log, speed]);
  useEffect(() => { const ol = list.current, li = ol?.children[at] as HTMLElement | undefined; if (ol && li) ol.scrollTop = li.offsetTop - ol.offsetTop - ol.clientHeight / 2; }, [at]);
  const safe = Math.min(at, last), e: Ev = log[safe], s = states[safe];
  const go = (n: number) => { setPlaying(false); setAt(Math.max(0, Math.min(last, n))); };
  const w = by.get(e.who), ws = s[e.who], t = e.to ? by.get(e.to) : undefined, ts = e.to ? s[e.to] : undefined;
  const word = e.kind === 'hit' ? `-${e.amount ?? 0}` : e.kind === 'miss' ? 'miss' : e.kind === 'stopped' ? 'stopped' : e.kind === 'heal' || e.kind === 'up' ? `+${e.amount ?? ''}` : '';
  return (
    <div className="stack" style={{ gap: 8 }} data-testid="arena-replay">
      <div className="film">
        <svg className="board" viewBox={`0 0 ${battle.field.cols * S} ${battle.field.rows * S}`} role="img" aria-label={`Round ${e.round}: ${e.text}`}>
          <Ground field={battle.field} />
          {w && e.kind === 'pulse' && ws && <circle cx={mid(w, ws)[0]} cy={mid(w, ws)[1]} r={((e.amount ?? 0) / 5 + (w.size ?? 1) / 2) * S} fill="var(--foe)" fillOpacity=".2" stroke="var(--foe)" />}
          {w && e.kind === 'move' && e.path && <path d={`M${e.path.map(([x, y]) => mid(w, { x, y }).join(' ')).join('L')}`} fill="none" stroke="#f3eefb" strokeOpacity=".5" strokeWidth="2" strokeDasharray="3 4" />}
          {battle.units.map((u) => s[u.id] && !(u.side === 'foe' && s[u.id].hp <= 0) && <Token key={u.id} u={u} field={battle.field} s={s[u.id]} />)}
          {w && ws && t && ts && t !== w && <path d={`M${mid(w, ws).join(' ')}L${mid(t, ts).join(' ')}`} stroke={e.kind === 'hit' ? '#ffd166' : e.kind === 'stopped' ? '#ff7a5c' : '#b9aecb'} strokeWidth="2" strokeDasharray={e.kind === 'hit' ? undefined : '4 4'} />}
          {t && ts && word && <text x={mid(t, ts)[0]} y={mid(t, ts)[1] - ((t.size ?? 1) * S) / 2 - 4} textAnchor="middle" style={{ fontSize: 15, fontWeight: 700, paintOrder: 'stroke', stroke: '#0f131b', strokeWidth: 4 }}>{word}</text>}
        </svg>
        <ol ref={list} aria-label="What happens">{log.map((x, i) => <li key={i} className={`${x.kind === 'round' ? 'r' : ''} ${i === safe ? 'now' : ''}`}><button type="button" onClick={() => go(i)}>{x.text}</button></li>)}</ol>
      </div>
      <input type="range" aria-label="Step" min={0} max={last} value={safe} onChange={(x) => go(Number(x.target.value))} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary small" onClick={() => { if (!playing && safe >= last) setAt(0); setPlaying(!playing); }}><i className={`fa-solid ${playing ? 'fa-pause' : 'fa-play'}`} /> {playing ? 'Pause' : 'Play'}</button>
        <button className="btn small" aria-label="Step back" onClick={() => go(safe - 1)}><i className="fa-solid fa-backward-step" /></button>
        <button className="btn small" aria-label="Step forward" onClick={() => go(safe + 1)}><i className="fa-solid fa-forward-step" /></button>
        <label className="small row" style={{ gap: 6 }}>Speed <select className="input" value={speed} onChange={(x) => setSpeed(Number(x.target.value))}><option value={0.5}>Slow</option><option value={1}>Normal</option><option value={2.5}>Fast</option><option value={6}>Very fast</option></select></label>
        <span className="small" aria-live="polite">{e.kind === 'round' ? e.text : `Round ${e.round}: ${e.text}`}</span>
      </div>
    </div>
  );
}
