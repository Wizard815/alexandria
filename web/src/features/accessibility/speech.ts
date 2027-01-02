// Reading aloud with the voice the browser or phone already has (speechSynthesis): no model, nothing leaves the device.
import { prefsNow } from './look.ts';

export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

/** Sentences joined into pieces of up to `max` letters: some browsers go silent in the middle of a long one. */
export function pieces(text: string, max = 220): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    let cur = '';
    for (let s of line.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…:;])\s+/)) {
      while (s.length > max) { const cut = s.lastIndexOf(' ', max); const at = cut > 40 ? cut : max; if (cur) { out.push(cur); cur = ''; } out.push(s.slice(0, at).trim()); s = s.slice(at).trim(); }
      if (cur && cur.length + s.length + 1 > max) { out.push(cur); cur = s; } else cur = cur ? `${cur} ${s}` : s;
    }
    if (cur) out.push(cur);
  }
  return out.filter((x) => /[\p{L}\p{N}]/u.test(x));
}

let run = 0;
const subs = new Set<(on: boolean) => void>();
let speaking = false;
const set = (on: boolean) => { if (on !== speaking) { speaking = on; subs.forEach((f) => f(on)); } };
export const onSpeaking = (f: (on: boolean) => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function stop() { run++; if (canSpeak()) window.speechSynthesis.cancel(); set(false); }

/** Say this. `add` waits for what is being read (a roll while a page is read); otherwise it replaces it. */
export function say(text: string, add = false) {
  if (!canSpeak()) return;
  const list = pieces(text);
  if (!list.length) return;
  if (!add) stop();
  const mine = run;
  set(true);
  list.forEach((t) => {
    const u = new SpeechSynthesisUtterance(t);
    u.rate = prefsNow().rate;
    u.lang = document.documentElement.lang || navigator.language;
    u.onend = u.onerror = () => { if (mine === run && !window.speechSynthesis.pending) set(false); };
    window.speechSynthesis.speak(u);
  });
}

/** What to read: the selected text, else an open dialog, else the page. Only what is on screen for this person. */
export function pageText(): string {
  const picked = String(window.getSelection() ?? '').trim();
  if (picked) return picked;
  const box = [...document.querySelectorAll<HTMLElement>('.modal[role=dialog]')].pop() ?? document.querySelector<HTMLElement>('main');
  return box?.innerText ?? '';
}
