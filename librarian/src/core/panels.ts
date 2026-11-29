// Home-screen panels: small cards the Android "Alexandria panel" widget draws (and the glance
// read returns). Built-in panels come from features/glance; others (a mod's widget) register a
// source here at startup. A panel is fixed row kinds only, because a widget cannot load layouts:
// a title, label/value lines (a bar when max is set) and up to two buttons.
//
// Kept free of feature imports so any feature may register without importing another. Deps is
// typed loosely for the same reason.
//
// A press reaches POST /api/worlds/:w/glance/panels/:panel/:button with a widget key, so every
// press function checks that this account may press that button and never trusts the panel id.

export interface PanelLine { label: string; value: string; max?: number; now?: number }
export interface PanelButton { id: string; label: string }
export interface Panel {
  /** Unique across sources, e.g. "turn-order" or "mod:<mod>:<id>". */
  id: string;
  title: string;
  /** own: a panel of its own in the picker; character / table: lines added to those widgets. */
  place?: 'own' | 'character' | 'table';
  lines: PanelLine[];
  buttons: PanelButton[];
}
export interface PressResult { ok: boolean; text: string }

export type PanelSource = (d: any, worldId: string, accountId: string, isGM: boolean) => Panel[];
export type PanelPress = (d: any, worldId: string, accountId: string, panelId: string, buttonId: string, isGM: boolean) => PressResult;

const sources: PanelSource[] = [];
const presses = new Map<string, PanelPress>();

export function addPanelSource(fn: PanelSource): void { sources.push(fn); }
/** prefix is the panel id's first part ("mod" for "mod:<mod>:<id>"). */
export function addPanelPress(prefix: string, fn: PanelPress): void { presses.set(prefix, fn); }

/** Every registered panel for this viewer. A source that throws is skipped, never the whole read. */
export function panelsFor(d: any, worldId: string, accountId: string, isGM: boolean): Panel[] {
  const out: Panel[] = [];
  for (const s of sources) { try { out.push(...s(d, worldId, accountId, isGM)); } catch { /* one broken source */ } }
  return out;
}

/** Press a registered panel's button. Unknown prefix: not ok. */
export function pressPanel(d: any, worldId: string, accountId: string, panelId: string, buttonId: string, isGM: boolean): PressResult {
  const fn = presses.get(panelId.split(':')[0]);
  if (!fn) return { ok: false, text: 'No such panel' };
  return fn(d, worldId, accountId, panelId, buttonId, isGM);
}
