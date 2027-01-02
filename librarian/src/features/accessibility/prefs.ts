// What a person can choose, and the check of it. Everything starts off, so the app looks as it always did until
// someone picks something for themselves.
import { HttpError } from '../../core/util.ts';

const CHOICES = {
  font: ['off', 'hyperlegible', 'dyslexic', 'system'],
  spacing: ['off', 'some', 'lots'],
  contrast: ['off', 'dark', 'light'],
  colours: ['off', 'redgreen', 'blueyellow'],
  hand: ['off', 'left', 'right'],
  announce: ['off', 'reader', 'speak'],
} as const;
const SWITCHES = ['marks', 'still', 'outlines', 'targets', 'readAloud', 'captions'] as const;

export type Prefs = { [K in keyof typeof CHOICES]: (typeof CHOICES)[K][number] } & Record<(typeof SWITCHES)[number], boolean> & { rate: number };
export const DEFAULTS: Prefs = {
  font: 'off', spacing: 'off', contrast: 'off', colours: 'off', hand: 'off', announce: 'off',
  marks: false, still: false, outlines: false, targets: false, readAloud: false, captions: false, rate: 1,
};

/** Stored or sent choices on top of `from`. With `strict`, a choice that is not on the list is refused; without, it is skipped. */
export function applyPrefs(from: Prefs, body: unknown, strict: boolean): Prefs {
  if (!body || typeof body !== 'object' || Array.isArray(body)) { if (strict) throw new HttpError(400, 'Send the choices to change'); return { ...from }; }
  const out: any = { ...from };
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    const good = Object.hasOwn(CHOICES, k) ? (CHOICES as any)[k].includes(v)
      : (SWITCHES as readonly string[]).includes(k) ? typeof v === 'boolean'
      : k === 'rate' ? typeof v === 'number' && v >= 0.5 && v <= 2 : false;
    if (good) out[k] = v;
    else if (strict) throw new HttpError(400, `${k.slice(0, 40)} cannot be set to that`);
  }
  return out;
}
