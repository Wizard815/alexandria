// The dice tray: after a roll made in the app, the dice drop in and land on what was really rolled, then the sum shows
// and the tray goes away by itself. The result always comes first from whoever rolled (mostly the server) and this only
// shows it: showDice() never picks a number. Real dice tapped in at the table get no tray, the player just saw them.
// It covers nothing for the finger (no pointer events) and is hidden from screen readers, as each roll already says its
// result in words where it was made. Mounted once in each layout.
import { useEffect, useState } from 'react';
import { noMotion, diceLook, useDiceLook } from '../lib/dicelook.ts';
import { Die3D } from './Dice3D.tsx';

export interface ShownDice { sides: number; faces: number[] }
export interface Throw { dice: ShownDice[]; /** Added to the dice, shown in the sum. */ bonus?: number; /** What the roll came to, when it is not simply the dice plus the bonus. */ total?: number | null; label?: string }

/** How many dice are drawn; the rest are counted in words. */
const MOST = 12;
const LAND_MS = 1250, STAY_MS = 2200;

let current: (Throw & { key: number }) | null = null;
let n = 0;
const subs = new Set<() => void>();

/** Show dice landing on these faces. Does nothing for an empty or odd roll, or when this device has the tray off. */
export function showDice(t: Throw) {
  const dice = t.dice.map((d) => ({ sides: d.sides, faces: d.faces.filter((f) => Number.isInteger(f) && f >= 1 && f <= d.sides) })).filter((d) => d.sides >= 2 && d.faces.length);
  if (!dice.length || diceLook() === 'off') return;
  current = { ...t, dice, key: ++n };
  subs.forEach((f) => f());
}
/** One d20 the app rolled, when the answer holds it (an answer without it shows nothing). */
export const showD20 = (face: number | null | undefined, bonus?: number | null, label?: string) => { if (typeof face === 'number') showDice({ dice: [{ sides: 20, faces: [face] }], bonus: bonus ?? 0, label }); };

export function DiceTray() {
  const [t, setT] = useState(current);
  const [down, setDown] = useState(0); // the throw that has landed
  const look = useDiceLook();
  useEffect(() => { const f = () => setT(current); subs.add(f); return () => { subs.delete(f); }; }, []);
  useEffect(() => {
    if (!t) return;
    const wait = diceLook() === '3d' && !noMotion() ? LAND_MS : 0;
    const a = setTimeout(() => setDown(t.key), wait);
    const b = setTimeout(() => { if (current?.key === t.key) current = null; setT((x) => (x?.key === t.key ? null : x)); }, wait + STAY_MS);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [t]);
  if (!t || look === 'off') return null;
  const landed = down === t.key;
  const all = t.dice.flatMap((d) => d.faces.map((v) => ({ sides: d.sides, v })));
  const shown = all.slice(0, MOST);
  const sum = all.reduce((a, d) => a + d.v, 0);
  const total = t.total ?? sum + (t.bonus ?? 0);
  const plus = t.bonus ? ` ${t.bonus > 0 ? '+' : '−'} ${Math.abs(t.bonus)}` : '';
  return (
    <div className={`dice-tray${landed ? ' landed' : ''}`} aria-hidden="true" data-testid="dice-tray" key={t.key}>
      <div className="dice-tray-dice">
        {shown.map((d, i) => <Die3D key={i} sides={d.sides} v={d.v} size={shown.length > 5 ? 'md' : 'lg'} rollKey={`tray:${t.key}:${i}`} label="" />)}
        {all.length > MOST && <span className="small">and {all.length - MOST} more</span>}
      </div>
      <span className="dice-tray-sum">{t.label ? `${t.label}: ` : ''}{plus && t.total === undefined ? `${sum}${plus} = ` : ''}<b>{total}</b></span>
    </div>
  );
}
