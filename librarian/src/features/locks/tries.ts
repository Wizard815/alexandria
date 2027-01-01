// Wrong tries in a window of time, kept in memory: once there are too many, the next ones wait until the oldest is old enough.
import { HttpError } from '../../core/util.ts';

export class Tries {
  private at = new Map<string, number[]>();
  private max: number;
  private windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }
  private recent(key: string): number[] { return (this.at.get(key) ?? []).filter((t) => Date.now() - t < this.windowMs); }
  check(key: string) {
    const l = this.recent(key);
    if (l.length < this.max) return;
    const min = Math.ceil((this.windowMs - (Date.now() - l[0])) / 60_000);
    throw new HttpError(429, `Too many tries. Wait ${min <= 1 ? 'a minute' : `${min} minutes`} and try again.`);
  }
  fail(key: string) {
    if (this.at.size > 5000) for (const k of this.at.keys()) if (!this.recent(k).length) this.at.delete(k);
    this.at.set(key, [...this.recent(key), Date.now()]);
  }
  clear(key: string) { this.at.delete(key); }
}
