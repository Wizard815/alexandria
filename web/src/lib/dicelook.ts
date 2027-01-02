// How this device draws dice: in 3D, as plain numbers (for a slow phone), or no dice tray at all (only the result in
// words, as every roll shows anyway). Kept on the device. A device that says it has very little memory starts plain.
import { useSyncExternalStore } from 'react';

export type DiceLook = '3d' | 'plain' | 'off';
const KEY = 'alx.dice';
const subs = new Set<() => void>();
const weak = () => typeof navigator !== 'undefined' && Number((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 2;
const read = (): DiceLook => {
  try { const v = localStorage.getItem(KEY); if (v === '3d' || v === 'plain' || v === 'off') return v; } catch { /* private mode */ }
  return weak() ? 'plain' : '3d';
};
let now: DiceLook | null = null;
export const diceLook = (): DiceLook => (now ??= read());
export function setDiceLook(v: DiceLook) {
  now = v;
  try { localStorage.setItem(KEY, v); } catch { /* this visit only */ }
  subs.forEach((f) => f());
}
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useDiceLook = () => useSyncExternalStore(sub, diceLook, diceLook);

/** Nothing should move: the device asks for reduced motion, or an addon says so with data-still on <html>. */
export const noMotion = () => typeof window !== 'undefined' && (!!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || !!document.documentElement.dataset.still);
