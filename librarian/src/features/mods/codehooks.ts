// Hooks written in code (Feature.hooks, mostly code mods, core/codemods.ts): each runs only in worlds where one of the
// feature's house rules is on, so the GM switches a code mod per world under Mods like any rule. A feature that ships
// no house rule runs everywhere (a built-in part). A part from an addon package runs only in worlds that have the addon on.
import type { Deps } from '../../app.ts';
import { addHookRunner, type HookKit, type HookRunner } from '../../core/hooks.ts';
import { one } from '../../core/db.ts';
import type { Feature } from '../types.ts';
import { postChat } from '../sessionchat/hooks.ts';
import { enabledMods } from './store.ts';
import { partOffIn } from '../../core/worldaddons.ts';

export function hookKit(d: Deps): HookKit {
  const gm = (w: string) => one<any>(d.db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'gm' ORDER BY rowid LIMIT 1", w)?.account_id as string | undefined;
  return {
    chat(w, text) { const a = gm(w); if (a && text.trim()) { try { postChat(d, w, 'table', a, 'gm', text.slice(0, 400)); } catch { /* no session running */ } } },
    gmNote(w, text) { if (text.trim()) d.hub.emit(w, 'mods-note', { mod: 'code', text: text.slice(0, 400) }, (v) => v.role === 'gm'); },
  };
}

const ruleIds = (f: Feature): string[] => (f.houseRules ?? []).map((r: any) => (typeof r === 'string' ? r : r?.id)).filter((x): x is string => typeof x === 'string');

export function registerFeatureHooks(d: Deps, features: Feature[]) {
  const kit = hookKit(d);
  for (const f of features) {
    if (!f.hooks) continue;
    let r: HookRunner;
    try { r = f.hooks(d, kit); } catch { continue; }
    const ids = ruleIds(f);
    const on = (w: string) => !partOffIn(d.db, w, f.id) && (!ids.length || (() => { try { return enabledMods(d.db, w).some((m) => ids.includes(m.mod.id)); } catch { return false; } })());
    addHookRunner(d.db, {
      ...(r.roll ? { roll: (w, roll, a) => (on(w) ? r.roll!(w, roll, a) : null) } : {}),
      ...(r.damage ? { damage: (w, ev) => (on(w) ? r.damage!(w, ev) : null) } : {}),
      ...(r.foesHalfDown ? { foesHalfDown: (w) => (on(w) ? r.foesHalfDown!(w) : []) } : {}),
      ...(r.clockPassed ? { clockPassed: (w, a, b) => { if (on(w)) r.clockPassed!(w, a, b); } } : {}),
      ...(r.arrived ? { arrived: (w, t, via) => { if (on(w)) r.arrived!(w, t, via); } } : {}),
      ...(r.townPrices ? { townPrices: (w, t) => (on(w) ? r.townPrices!(w, t) : null) } : {}),
    });
  }
}
