// A seedable random number source for the tables. Each draw hashes the seed
// with a counter, so a table keeps only { seed, n } and a fixed seed replays a
// whole game (the tests do). The seed never leaves the server.
import type { Rng } from './engine.ts';

/** 32-bit FNV-1a of a string, then one mulberry32 step: a number in [0, 1). */
function unit(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  let t = (h + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function makeRng(seed: string, start = 0): Rng {
  let n = start;
  return {
    int(lo: number, hi: number) { const u = unit(`${seed}:${n++}`); return lo + Math.floor(u * (hi - lo + 1)); },
    get n() { return n; },
  };
}
