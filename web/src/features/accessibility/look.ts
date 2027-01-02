// Puts a person's choices on the page: attributes on <html> that a11y.css reads, and a small <style> with the colours of
// the chosen palette. Nothing is added while everything is off, so the app looks exactly as it does without this addon.
// A copy is kept on the device, so a page opens in the right look before the server answers.
import { tokensFor, type Colours, type Contrast } from './palettes.ts';

export interface Prefs {
  font: 'off' | 'hyperlegible' | 'dyslexic' | 'system'; spacing: 'off' | 'some' | 'lots';
  contrast: Contrast; colours: Colours; marks: boolean; still: boolean; outlines: boolean; targets: boolean;
  hand: 'off' | 'left' | 'right'; announce: 'off' | 'reader' | 'speak'; readAloud: boolean; captions: boolean; rate: number;
}
export const DEFAULTS: Prefs = {
  font: 'off', spacing: 'off', contrast: 'off', colours: 'off', hand: 'off', announce: 'off',
  marks: false, still: false, outlines: false, targets: false, readAloud: false, captions: false, rate: 1,
};

const KEY = 'alx.a11y';
const STYLE = 'alx-a11y-colours';
const ATTRS = { font: 'a11yFont', spacing: 'a11ySpacing', contrast: 'a11yContrast', colours: 'a11yColours', hand: 'a11yHand', marks: 'a11yMarks', outlines: 'a11yOutlines', targets: 'a11yTargets', still: 'still' } as const;

let current: Prefs = { ...DEFAULTS };
const subs = new Set<() => void>();
export const prefsNow = () => current;
export const onPrefs = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function setLook(p: Prefs, keep = true) {
  current = { ...DEFAULTS, ...p };
  const root = document.documentElement;
  for (const [k, attr] of Object.entries(ATTRS)) {
    const v = current[k as keyof typeof ATTRS];
    if (v && v !== 'off') root.dataset[attr] = v === true ? 'on' : String(v); else delete root.dataset[attr];
  }
  const t = tokensFor(current.contrast, current.colours);
  let el = document.getElementById(STYLE);
  if (!t) el?.remove();
  else {
    if (!el) { el = document.createElement('style'); el.id = STYLE; document.head.appendChild(el); }
    el.textContent = `html .t-fantasy { ${Object.entries(t).map(([k, v]) => `--${k}: ${v};`).join(' ')} }`;
  }
  if (keep) try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* private mode: this visit only */ }
  subs.forEach((f) => f());
}

/** The copy on this device, before the server answers. */
export function startLook() {
  try { const p = JSON.parse(localStorage.getItem(KEY) ?? 'null'); if (p && typeof p === 'object') setLook(p, false); } catch { /* nothing kept */ }
}
