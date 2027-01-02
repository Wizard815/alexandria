// The model at work on a recap draft. It works in the background on a draft that is already there, with a time limit
// and a stop button, so a model that is busy, loading or gone never keeps the GM from editing or approving the recap.
import type { Deps } from '../../app.ts';
import { jobConfig } from '../../core/ai.ts';
import { HttpError, now } from '../../core/util.ts';

export type Step = 'summary' | 'date' | 'revise';
interface Work { step: Step; since: string; stop: (() => void) | null }
const working = new Map<string, Work>();

export const writingState = (draftId: string): { step: Step; since: string } | null => {
  const w = working.get(draftId);
  return w ? { step: w.step, since: w.since } : null;
};

/** Stop the model's work on this draft. What is written stays. Returns false when it was not working on it. */
export function stopWriting(draftId: string): boolean {
  const w = working.get(draftId);
  w?.stop?.();
  return !!w;
}

/** Why the model gave nothing. */
export class GaveUp extends Error {
  stopped: boolean;
  constructor(stopped: boolean, message: string) { super(message); this.stopped = stopped; }
}

/** One piece of work at a time per draft: the GM stops the running one first. */
export async function whileWorking(draftId: string, step: Step, fn: () => Promise<void>): Promise<void> {
  if (working.has(draftId)) throw new HttpError(409, 'The model is already working on this recap. Wait for it, or stop it first.');
  working.set(draftId, { step, since: now(), stop: null });
  try { await fn(); } finally { working.delete(draftId); }
}

/** How long one answer may take, waiting in the queue and for the model to load included. */
function limitMs(d: Deps, step: Step): number {
  const set = Number(d.env.ALX_RECAP_TIMEOUT_MS);
  if (Number.isFinite(set) && set > 0) return set;
  // A job the admin gave more time for one answer keeps it.
  const job = Number((jobConfig(d, 'chat')?.options as any)?.timeoutMs) || 0;
  return Math.max(step === 'date' ? 2 * 60_000 : 5 * 60_000, job + 60_000);
}

/** Ask the model within the limit. Ends when the GM stops it or the time is up, even if the call itself never does. */
export async function limited<T>(d: Deps, draftId: string, step: Step, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const w = working.get(draftId);
  if (!w) throw new Error('limited() runs inside whileWorking()');
  w.step = step;
  const ms = limitMs(d, step);
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<never>((_, reject) => {
    const end = (e: GaveUp) => { reject(e); ctl.abort(); };
    w.stop = () => end(new GaveUp(true, 'You stopped the model.'));
    timer = setTimeout(() => end(new GaveUp(false, `The model gave no answer in ${ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`}. It may be busy, or still loading.`)), ms);
  });
  try { return await Promise.race([ask(ctl.signal), over]); } finally { clearTimeout(timer); w.stop = null; }
}
