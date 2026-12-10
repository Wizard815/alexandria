// Counts that addons add to Admin → Gateway's overview (GET /api/admin/gateway/overview). The gateway is part of the
// Base System, so it never imports an addon: an addon that has something waiting for the admin registers it here.
import type { Deps } from '../../app.ts';

type Count = (d: Deps) => number;
const counts = new Map<string, Count>();

/** An addon adds a "waiting" count, e.g. questions waiting on the GM. One per key; the last one wins. */
export function addWaitingCount(key: string, f: Count) { counts.set(key, f); }

/** Every registered count, 0 for one that fails. */
export function waitingCounts(d: Deps): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, f] of counts) { try { out[k] = f(d); } catch { out[k] = 0; } }
  return out;
}
