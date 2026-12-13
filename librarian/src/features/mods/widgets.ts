// Mods in the phone's home-screen widget: each mod that is on and has a `widgets` part gives a panel (core/panels.ts).
// A player sees their own counters and records and gets the buttons; the GM sees every player's counters and no
// buttons (a widget press acts for the person holding the phone, and widget buttons are player actions).
//
// Panel ids are "mod:<mod id>:<widget id>"; buttons are "roll:<roll id>" or "act:<action id>". A press arrives with a
// widget key, so it is checked again here: the mod is on, the panel and button are in it, the presser is a player of
// this world and the action is theirs to take.
import { one } from '../../core/db.ts';
import { addPanelPress, addPanelSource, type Panel, type PanelLine, type PressResult } from '../../core/panels.ts';
import { names } from '../../routes/_shared.ts';
import { postChat } from '../sessionchat/hooks.ts';
import { listRecords } from './recstore.ts';
import { act, count, enabledMods, getModRaw, maxOf, playerIds, type Installed } from './store.ts';
import { rollLine, sheetAttacks } from './index.ts';
import type { Widget } from './format.ts';

const roleOf = (d: any, worldId: string, accountId: string): string | null =>
  one<{ role: string }>(d.db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', worldId, accountId)?.role ?? null;

function lines(d: any, worldId: string, m: Installed, wd: Widget, accountId: string, gm: boolean): PanelLine[] {
  const out: PanelLine[] = [];
  const nm = gm ? names(d.db, worldId) : {};
  const who = gm ? playerIds(d.db, worldId) : [accountId];
  for (const s of wd.show) {
    if ('resource' in s) {
      const r = m.mod.resources.find((x) => x.id === s.resource);
      if (!r) continue;
      const max = maxOf(r, m.options);
      for (const aid of who) {
        const v = count(d.db, worldId, m, aid, r);
        out.push({ label: gm ? `${nm[aid] || 'Player'}: ${s.label}` : s.label, value: max === null ? String(v) : `${v} / ${max}`, now: v, ...(max === null ? {} : { max }) });
      }
    } else if ('records' in s) {
      const k = m.mod.system.records.find((x) => x.id === s.records);
      if (!k) continue;
      const n = k.owned && !gm ? listRecords(d.db, worldId, m, k.id, { player: accountId }).length : listRecords(d.db, worldId, m, k.id).length;
      out.push({ label: s.label, value: String(n), now: n });
    }
  }
  return out.slice(0, 12);
}

function buttons(m: Installed, wd: Widget, gm: boolean) {
  if (gm) return [];
  const out: { id: string; label: string }[] = [];
  for (const s of wd.show) {
    if ('roll' in s) { const r = m.mod.rolls.find((x) => x.id === s.roll); if (r) out.push({ id: `roll:${r.id}`, label: r.label }); }
    if ('action' in s) { const a = m.mod.actions.find((x) => x.id === s.action); if (a) out.push({ id: `act:${a.id}`, label: a.label }); }
  }
  return out.slice(0, 2);
}

/** A mod's panels: its own widgets part, plus one for each roll button placed on the phone. */
const widgetsOf = (m: Installed): Widget[] => [
  ...m.mod.widgets,
  ...m.mod.rolls.filter((r) => r.places.includes('phone')).map((r) => ({ id: `roll-${r.id}`, title: m.mod.name.slice(0, 30), place: 'own' as const, show: [{ roll: r.id }] })),
];

/** Every mod panel this viewer gets. Never throws. */
export function modPanels(d: any, worldId: string, accountId: string, isGM: boolean): Panel[] {
  const out: Panel[] = [];
  let mods: Installed[] = [];
  try { mods = enabledMods(d.db, worldId).filter((m) => widgetsOf(m).length); } catch { return []; }
  for (const m of mods) {
    for (const wd of widgetsOf(m)) {
      try { out.push({ id: `mod:${m.mod.id}:${wd.id}`, title: wd.title, place: wd.place, lines: lines(d, worldId, m, wd, accountId, isGM), buttons: buttons(m, wd, isGM) }); } catch { /* one broken panel */ }
    }
  }
  return out;
}

/** Press a mod panel's button, for the account holding the phone. */
export function modPanelPress(d: any, worldId: string, accountId: string, panelId: string, buttonId: string): PressResult {
  try {
    const [, modId, widgetId] = panelId.split(':');
    if (roleOf(d, worldId, accountId) !== 'player') return { ok: false, text: 'Only a player of this world can press that' };
    const m = getModRaw(d.db, worldId, String(modId));
    if (!m.enabled) return { ok: false, text: `${m.mod.name} is off` };
    const wd = widgetsOf(m).find((x) => x.id === widgetId);
    if (!wd || !buttons(m, wd, false).some((b) => b.id === buttonId)) return { ok: false, text: 'That button is not on this panel' };
    const [kind, ref] = [buttonId.slice(0, buttonId.indexOf(':')), buttonId.slice(buttonId.indexOf(':') + 1)];
    if (kind === 'roll') {
      const roll = m.mod.rolls.find((x) => x.id === ref)!;
      // No typing on a widget: an attack takes the first weapon on the Character module, else a plain d20.
      const pick = roll.kind === 'attack' && sheetAttacks(d.db, worldId, accountId).length ? { attack: 0 } : {};
      const line = rollLine(d.db, worldId, m, roll, accountId, pick);
      const posted = postChat(d, worldId, 'table', accountId, 'player', line.body);
      const total = (() => { try { return JSON.parse(posted.roll ?? 'null')?.total ?? null; } catch { return null; } })();
      return { ok: true, text: `${line.note}: ${total ?? line.expr}` };
    }
    const out = act(d.db, worldId, m, ref, { accountId, role: 'player' }, accountId, null, 'from the home-screen widget');
    const r = m.mod.resources.find((x) => x.id === out.resource);
    d.hub?.emit(worldId, 'mods-counts', { accountId }, (v: any) => v.role === 'gm' || v.accountId === accountId);
    return { ok: true, text: `${r?.label ?? out.resource}: ${out.before} → ${out.after}` };
  } catch (e: any) {
    return { ok: false, text: String(e?.message ?? 'That did not work').slice(0, 200) };
  }
}

addPanelSource(modPanels);
addPanelPress('mod', (d, worldId, accountId, panelId, buttonId) => modPanelPress(d, worldId, accountId, panelId, buttonId));
