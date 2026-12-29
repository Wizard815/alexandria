// App features: each folder web/src/features/<id>/index.tsx default-exports
// a WebFeature. They are picked up here, so adding one never means editing
// App.tsx, the layouts, World settings or the home pages.
import type { ComponentType, ReactNode } from 'react';
import type { GMGroupId } from '../lib/gmnames.ts';

export interface FeatureRoute { path: string; element: ReactNode }
/** Where a block sits on the GM's Table: the band across the top (the world right now), the wide play column, the side
 * column (what needs the GM), or the world row at the bottom. */
export type TableZone = 'now' | 'main' | 'side' | 'world';
/** A block on the GM's Table. The GM can hide any block; `order` sorts inside a zone (built-in blocks use 10, 20, 30…). */
export interface TableBlock { id: string; label: string; zone: TableZone; order?: number; component: ComponentType }
export interface WebFeature {
  id: string;
  /** Under /w/:world/gm/<path>. */
  gmRoutes?: FeatureRoute[];
  /** Under /w/:world/<path> (players). */
  playerRoutes?: FeatureRoute[];
  /** Under /admin/<path>. */
  adminRoutes?: FeatureRoute[];
  /** A page in the GM menu. Known routes take name, icon, description and group from lib/gmnames.ts; a new route gives its own. */
  gmNav?: { to: string; group?: GMGroupId; label?: string; icon?: string; desc?: string }[];
  /** icon: a Font Awesome solid name, e.g. 'fa-scroll'. */
  playerNav?: { to: string; label: string; icon: string }[];
  adminNav?: { to: string; label: string }[];
  /** A section in the GM's World settings. */
  settings?: { title: string; component: ComponentType };
  /** Blocks on the GM's Table, each in a zone and hideable. */
  gmTable?: TableBlock[];
  /** Extra cards on the GM's Table (a notice or status card, not hideable) and the player's home page. */
  gmHome?: ComponentType[];
  playerHome?: ComponentType[];
  /** Shown on every GM and player page (e.g. the transcript island). */
  overlay?: ComponentType;
  /** Shown in the top bar next to the world name (e.g. the world date). */
  topbar?: ComponentType;
  /** A band across the top of every GM page, under the menu tabs (e.g. the party's health and mana). */
  gmBand?: ComponentType;
  /** Extra buttons under a session chat message (e.g. Reroll on a roll, from house rules). */
  chatActions?: ComponentType<{ message: ChatActionMessage; channel: 'table' | 'party' }>[];
  /** Tabs on the GM's House rules page for a system rule (shown while the rule `mod` is on), e.g. DownTime's activities. */
  houseRuleTabs?: { mod: string; title: string; component: ComponentType }[];
  /** Components an addon puts into the Base System's own pages, by slot name (ui/Slot.tsx), e.g. the clue board's
   * pin button on library pages and map marks. The base names the slot and its props; nothing shows when no addon fills it. */
  slots?: Record<string, ComponentType<any>>;
}
/** What a chat action sees of a message. */
export interface ChatActionMessage { id: string; authorId: string; kind: 'text' | 'roll' | 'share'; roll: { total: number; expr: string } | null }

// Features compiled into this build. A Base System build (scripts/addons/build.mjs) leaves out the folders of addons
// that ship as packages; those arrive at start from the server (lib/addons.ts calls addFeatures before the app draws).
const mods = import.meta.glob<{ default: WebFeature }>('./*/index.tsx', { eager: true });
export const FEATURES: WebFeature[] = Object.keys(mods).sort().map((k) => mods[k].default).filter(Boolean);

const pickAll = <T,>(list: WebFeature[], pick: (f: WebFeature) => T[] | T | undefined): T[] => list.flatMap((f) => { const v = pick(f); return v === undefined ? [] : Array.isArray(v) ? v : [v]; });
const picks: [unknown[], (f: WebFeature) => unknown][] = [];
const flat = <T,>(pick: (f: WebFeature) => T[] | T | undefined): T[] => { const arr = pickAll(FEATURES, pick); picks.push([arr, pick]); return arr; };
export const gmRoutes = flat((f) => f.gmRoutes);
export const playerRoutes = flat((f) => f.playerRoutes);
export const adminRoutes = flat((f) => f.adminRoutes);
export const gmNav = flat((f) => f.gmNav);
export const playerNav = flat((f) => f.playerNav);
export const adminNav = flat((f) => f.adminNav);
export const settingsSections = flat((f) => (f.settings ? { id: f.id, ...f.settings } : undefined));
export const gmTable = flat((f) => f.gmTable);
export const gmHome = flat((f) => f.gmHome);
export const playerHome = flat((f) => f.playerHome);
export const overlays = flat((f) => f.overlay);
export const topbars = flat((f) => f.topbar);
export const gmBands = flat((f) => f.gmBand);
export const chatActions = flat((f) => f.chatActions);
export const houseRuleTabs = flat((f) => f.houseRuleTabs);
export const slots = flat((f) => (f.slots ? Object.entries(f.slots).map(([name, component]) => ({ id: f.id, name, component })) : undefined));
/** Is this feature here (compiled in, or an addon this world has on)? For a button that calls an addon's API. */
export const hasFeature = (id: string) => FEATURES.some((f) => f.id === id);

/** Adds features from addon packages (lib/addons.ts). Call before the app first draws; a feature already here is skipped. */
export function addFeatures(list: WebFeature[]) {
  const fresh = list.filter((f) => f && f.id && !FEATURES.some((x) => x.id === f.id));
  if (!fresh.length) return;
  FEATURES.push(...fresh);
  FEATURES.sort((a, b) => a.id.localeCompare(b.id));
  // Same order as a build that compiled them in: every list is rebuilt from the sorted features.
  for (const [arr, pick] of picks) arr.splice(0, arr.length, ...pickAll(FEATURES, pick as (f: WebFeature) => unknown));
}
