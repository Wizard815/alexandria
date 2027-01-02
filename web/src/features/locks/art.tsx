// The things hidden on pages, drawn here so no picture has to load: an owl, a mouse, a box, three candles, and a dial
// with its pieces. Pictures only: what they are called, and every button, is in trinkets.tsx.
import type { Shape } from './types.ts';

export const SHAPE_NAMES: Record<Shape, string> = { sun: 'Sun shard', moon: 'Moon shard', flame: 'Ember shard', star: 'Star shard', leaf: 'Leaf shard' };
/** In the order of CANDLES (librarian/src/features/locks/puzzles.ts). They differ in shape, not only in colour. */
export const CANDLE_NAMES = ['Candle in a jar', 'Tall blue candle', 'Short red candle'];

const svg = { 'aria-hidden': true, focusable: false } as const;

export function ShapeArt({ shape, size = 38 }: { shape: Shape; size?: number }) {
  return (
    <svg {...svg} width={size} height={size} viewBox="0 0 40 40">
      {shape === 'sun' && <><path d="M20 2v5M20 33v5M2 20h5M33 20h5M7 7l4 4M29 29l4 4M33 7l-4 4M11 29l-4 4" stroke="#F0B93A" strokeWidth="3.5" strokeLinecap="round" /><circle cx="20" cy="20" r="9.5" fill="#F6CF5C" /><path d="M20 10.500a9.500 9.500 0 0 1 0 19z" fill="#DBA02C" /></>}
      {shape === 'moon' && <><path d="M27 4a17 17 0 1 0 9 24A15 15 0 0 1 27 4z" fill="#C9D8EE" /><circle cx="14" cy="22" r="2.5" fill="#93A7C6" /><circle cx="20" cy="30" r="2" fill="#93A7C6" /></>}
      {shape === 'flame' && <><path d="M21 3c2 8 12 12 11 22a12 12 0 0 1-24 0c0-6 4-8 5-13 3 1 4 4 4 6 4-4 5-9 4-15z" fill="#E8743B" /><path d="M20 19c1 4 6 6 5 11a5.500 5.500 0 0 1-11 0c0-4 5-6 6-11z" fill="#FFD27A" /></>}
      {shape === 'star' && <><path d="M20 3l5 11.500 12.500 1.200-9.500 8.300 2.800 12.300L20 29.800 9.200 36.300 12 24 2.500 15.700 15 14.500z" fill="#B9A3E8" /><path d="M20 3l5 11.500 12.500 1.200-9.500 8.300 2.800 12.300L20 29.800z" fill="#8F77C9" /></>}
      {shape === 'leaf' && <><path d="M34 5C16 4 5 13 7 29c16 3 28-6 27-24z" fill="#7FB069" /><path d="M34 5c1 18-11 27-27 24z" fill="#5E8F4B" /><path d="M5 36c5-11 13-19 22-24" stroke="#3E6531" strokeWidth="2.500" fill="none" strokeLinecap="round" /></>}
    </svg>
  );
}

export function OwlArt({ wink, size = 62 }: { wink?: boolean; size?: number }) {
  return (
    <svg {...svg} width={size} height={size * 74 / 62} viewBox="0 0 62 74">
      <path d="M9 30C7 14 9 6 12 3l9 7h20l9-7c3 3 5 11 3 27v20c0 14-9 21-22 21S9 64 9 50z" fill="#8A6236" /><path d="M31 10h10l9-7c3 3 5 11 3 27v20c0 14-9 21-22 21z" fill="#6F4C28" />
      <path d="M19 40h24v14c0 8-5 12-12 12s-12-4-12-12z" fill="#D6B27C" /><path d="M23 46l4 3 4-3 4 3 4-3M23 54l4 3 4-3 4 3 4-3" stroke="#8A6236" strokeWidth="2" fill="none" />
      <circle cx="21" cy="25" r="10" fill="#F4E3B8" /><circle cx="41" cy="25" r="10" fill="#F4E3B8" /><circle cx="21" cy="25" r="5" fill="#1C1408" />
      {wink ? <path d="M34 26q7 5 14 0" stroke="#1C1408" strokeWidth="3" fill="none" /> : <circle cx="41" cy="25" r="5" fill="#1C1408" />}
      <path d="M27 32l4 7 4-7z" fill="#E3A13A" /><path d="M20 73v-5M26 73v-5M36 73v-5M42 73v-5" stroke="#E3A13A" strokeWidth="3" />
    </svg>
  );
}

export function MouseArt({ size = 62 }: { size?: number }) {
  return (
    <svg {...svg} width={size} height={size * 44 / 62} viewBox="0 0 62 44">
      <path d="M8 34C-2 30 0 14 8 20" stroke="#C98F8A" strokeWidth="3" fill="none" /><path d="M8 40c-2-16 12-24 26-21 10 2 20 9 23 17 1 3-2 5-5 5z" fill="#9A9087" />
      <circle cx="37" cy="17" r="8" fill="#9A9087" /><circle cx="37" cy="17" r="5" fill="#D3A7A0" /><circle cx="47" cy="27" r="2.5" fill="#111" /><circle cx="57" cy="35" r="2.5" fill="#D3A7A0" /><path d="M49 34l8 4-7 3z" fill="#F3D99B" />
    </svg>
  );
}
export const HoleArt = () => <svg {...svg} width="60" height="52" viewBox="0 0 60 52"><path d="M4 52V28a26 26 0 0 1 52 0v24z" fill="#4A3A28" /><path d="M10 52V29a20 20 0 0 1 40 0v23z" fill="#07080B" /></svg>;

export function BoxArt({ size = 78 }: { size?: number }) {
  return (
    <svg {...svg} width={size} height={size * 62 / 78} viewBox="0 0 78 62">
      <path d="M4 20L16 6h46l12 14z" fill="#8F6A3A" /><path d="M4 20h70v42H4z" fill="#6D4C27" /><path d="M39 20h35v42H39z" fill="#593D1F" /><path d="M4 30h70M4 52h70" stroke="#C89F55" strokeWidth="3" />
      <circle cx="39" cy="41" r="12" fill="#C89F55" /><circle cx="39" cy="41" r="8" fill="#6D4C27" /><circle cx="39" cy="41" r="4" fill="#F3D99B" />
    </svg>
  );
}

const Flame = ({ y }: { y: number }) => <g transform={`translate(0 ${y})`}><ellipse cx="23" cy="14" rx="15" ry="14" fill="#FFBF4D" opacity=".25" /><path d="M23 3c5 7 6 9 6 13a6 6 0 0 1-12 0c0-4 3-7 6-13z" fill="#FFC65A" /></g>;
export function CandleArt({ n, lit }: { n: number; lit?: boolean }) {
  if (n === 0) return <svg {...svg} width="46" height="72" viewBox="0 0 46 72">{lit && <Flame y={20} />}<path d="M23 44v-6" stroke="#222" strokeWidth="2" /><path d="M15 44h16v25H15z" fill="#EFE6D0" /><path d="M8 32h30v36q0 4-4 4H12q-4 0-4-4z" fill="#A9D3DC" opacity=".3" /><path d="M8 32h30" stroke="#CFE9EE" strokeWidth="3" /></svg>;
  if (n === 1) return <svg {...svg} width="46" height="84" viewBox="0 0 46 84">{lit && <Flame y={0} />}<path d="M23 26v-6" stroke="#777" strokeWidth="2" /><path d="M17 26h12v52H17z" fill="#3D6EA8" /><path d="M23 26h6v52h-6z" fill="#2D5483" /><path d="M10 78h26v6H10z" fill="#A98643" /></svg>;
  return <svg {...svg} width="46" height="62" viewBox="0 0 46 62">{lit && <Flame y={14} />}<path d="M23 38v-6" stroke="#777" strokeWidth="2" /><path d="M9 38h28v24H9z" fill="#B3402F" /><path d="M23 38h14v24H23z" fill="#8D2F22" /><path d="M9 38h28v4c-5 7-7-1-11 4s-8-3-17 1z" fill="#D15A46" /></svg>;
}

/** The dial's face. The hollows are buttons on top of it (DialBoard in trinkets.tsx). */
export const DialArt = ({ size }: { size?: number }) => (
  <svg {...svg} width={size ?? '100%'} height={size ?? '100%'} viewBox="0 0 236 236">
    <circle cx="118" cy="118" r="116" fill="#5B4320" /><circle cx="118" cy="118" r="108" fill="#A98643" /><path d="M118 10a108 108 0 0 1 0 216z" fill="#94743A" /><circle cx="118" cy="118" r="94" fill="#1A2233" />
    {Array.from({ length: 24 }, (_, i) => <path key={i} d={`M118 13v${i % 6 ? 6 : 10}`} stroke="#4A3517" strokeWidth="2.5" transform={`rotate(${i * 15} 118 118)`} />)}
    <g fill="#DFE7F5"><circle cx="72" cy="88" r="1.5" /><circle cx="160" cy="80" r="2" /><circle cx="118" cy="190" r="2" /><circle cx="96" cy="66" r="1.5" /><circle cx="178" cy="120" r="1.5" /></g>
    <g className="lk-needle"><path d="M118 82l9 36-9 36-9-36z" fill="#F3D99B" /><path d="M118 82l9 36-9 36z" fill="#C89F55" /><circle cx="118" cy="118" r="6" fill="#5B4320" /></g>
  </svg>
);

/** A box lid of three rings, each turned by a number of quarters. */
export const RingsArt = ({ turned }: { turned: number[] }) => (
  <svg {...svg} className="lk-rings" viewBox="0 0 260 260">
    {([[108, 38, '#6D4C27'], [70, 38, '#8F6A3A'], [36, 30, '#593D1F']] as const).map(([r, w, c], i) => (
      <g key={r} style={{ transform: `rotate(${turned[i] * 90}deg)` }}>
        <circle cx="130" cy="130" r={r} fill="none" stroke={c} strokeWidth={w} /><path d={`M130 ${130 - r - w / 2}v${w}`} stroke="#FFD27A" strokeWidth="9" />
        <circle cx={130 + r} cy="130" r="4" fill="#C89F55" /><circle cx={130 - r} cy="130" r="4" fill="#C89F55" />
      </g>
    ))}
    <path d="M130 0v6" stroke="#FFD27A" strokeWidth="9" /><circle cx="130" cy="130" r="19" fill="#FFD27A" />
  </svg>
);
