// What a long rest gives back on the player sheet, when the world's house rules say so (settings restRefillHp and
// restRefillHitDice, switched by rules such as full-hit-dice; mods/switches.ts). Both default to "none": the GM (or
// the player) sets HP and hit dice by hand, as before. Pure: no database.

export type HpRefill = 'none' | 'all';
export type HitDiceRefill = 'none' | 'half' | 'all';

const HIT_DICE = /^hit dice\b/i;

/**
 * Hit dice back on a long rest. Hit dice live on the sheet's Counters module as "Hit dice (d8)" entries (the D&D
 * Beyond import makes them, a player may add their own). Half gives back half the total, at least one, as 5e does.
 */
export function refillHitDice<T extends { label?: unknown; value?: unknown; max?: unknown }>(entries: T[], mode: HitDiceRefill): { entries: T[]; changed: boolean } {
  if (mode === 'none') return { entries, changed: false };
  let changed = false;
  const out = entries.map((e) => {
    if (!HIT_DICE.test(String(e.label ?? '')) || typeof e.max !== 'number' || e.max <= 0) return e;
    const cur = typeof e.value === 'number' ? e.value : 0;
    const next = mode === 'all' ? e.max : Math.min(e.max, cur + Math.max(1, Math.floor(e.max / 2)));
    if (next === cur) return e;
    changed = true;
    return { ...e, value: next };
  });
  return { entries: out, changed };
}
