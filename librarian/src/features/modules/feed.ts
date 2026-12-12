// After a module import, put its content where the game uses it, in the
// same step: spells into the Codex (so the spell list, study and the spell
// tree have them) and items into the shop's item database (so shops can
// stock them). Monsters and conditions need nothing: the encounter builder,
// initiative and rules cards read every enabled module directly.
//
// Game modules are part of the Base System, so they never import an addon:
// the Spells and Shop addons register a feeder here (addFeeder).
import type { Deps } from '../../app.ts';
import { moduleDoc } from './store.ts';

export interface Feed { spells?: boolean; items?: boolean; replace?: boolean }
export interface FeedResult {
  spells?: { added: number; replaced: number; skipped: number };
  items?: { added: number; updated: number; skipped: number };
  warnings: string[];
}

/** An addon that takes one kind of a module's terms into its own store. */
export interface Feeder {
  /** The Feed flag that asks for it, and the FeedResult key it fills. */
  key: 'spells' | 'items';
  /** The term kind it takes. */
  kind: string;
  run(d: Deps, worldId: string, moduleId: string, opts: { replace: boolean; by: string }): { counts: any; warnings?: string[] };
}
const feeders = new Map<string, Feeder>();
export function addFeeder(f: Feeder) { feeders.set(f.key, f); }

export function readFeed(v: unknown): Feed | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as any;
  const out: Feed = { spells: f.spells === true, items: f.items === true, replace: f.replace === true };
  return out.spells || out.items ? out : null;
}

export function feedModule(d: Deps, worldId: string, moduleId: string, feed: Feed, by: string): FeedResult {
  const m = moduleDoc(d.db, worldId, moduleId);
  const out: FeedResult = { warnings: [] };
  if (!m) return out;
  const has = (k: string) => m.doc.terms.some((t) => t.kind === k);
  for (const key of ['spells', 'items'] as const) {
    const f = feeders.get(key);
    if (!feed[key] || !f || !has(f.kind)) continue;
    const r = f.run(d, worldId, moduleId, { replace: feed.replace === true, by });
    out[key] = r.counts;
    out.warnings.push(...(r.warnings ?? []));
  }
  return out;
}
