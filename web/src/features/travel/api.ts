// Shapes the travel API returns (librarian/src/features/travel) and the hook every travel view reads it with.
import { useLoad, useWorld } from '../../lib/world.tsx';

export interface Pt { x: number; y: number }
export type Terrain = 'road' | 'plains' | 'trail' | 'forest' | 'hills' | 'desert' | 'swamp' | 'mountains' | 'snow' | 'river-down' | 'river-up' | 'sea';
export interface PageRef { id: string; title: string }
export interface Leg { terrain: Terrain; label: string; dist: number | null; days: number | null }
export interface Route {
  id: string; planId: string | null; name: string; mapId: string; pic: string; aspect: number; points: Pt[]; legs: Leg[];
  dist: number | null; days: number | null; unit: string; perDay: number; scaled: boolean; distText: string; daysText: string;
  toLabel: string; toPage: PageRef | null; status: 'proposed' | 'chosen' | 'active' | 'done' | 'rejected' | 'replaced'; visibility: 'party' | 'gm';
  progress: number; delay: number; at: Pt | null; leg: number | null; left: number | null;
  votes: { yes: number; no: number; needed: number | null; players: number; mine: number | null };
  proposedBy: string | null; mine: boolean; note: string; createdAt: string;
  comments: { id: string; by: string; mine: boolean; text: string; at: string }[];
}
export interface Poi {
  id: string; mapId: string; x: number; y: number; radius: number; name: string; kind: string; note: string; page: PageRef | null; found: boolean; place: string | null;
  gmNote?: string; effect?: string; extraDays?: number; templateId?: string | null; hidden?: boolean; madeBy?: string;
  trigger?: Trigger | null; triggerText?: string | null; firedAt?: string | null;
}
/** What starts when the party comes into a POI's reach. */
export interface Trigger {
  what: 'event' | 'check'; mode: 'auto' | 'ask'; who: 'party' | 'one' | 'some' | 'list'; count?: number; ids?: string[]; once: boolean;
  check?: { kind: 'save' | 'notice' | 'group' | 'passive'; skill: string; dc: number; prompt: string; successText?: string; failText?: string };
}
export interface Where {
  placeLabel: string | null; placePage: PageRef | null; mapId: string; x: number | null; y: number | null;
  route: { id: string; name: string; toLabel: string; toPage: PageRef | null; dayOn: number; left: number | null } | null;
  terrain: Terrain | null; terrainLabel: string | null; place: string | null; onTheRoad: boolean; updatedAt: string | null;
  plan: { id: string; name: string; fromLabel: string | null; toLabel: string | null } | null;
}
/** A trip for now or later: routes are proposed for it, the approved one is its route, one plan is the active trip. */
export interface Plan {
  id: string; name: string; status: 'open' | 'active' | 'done'; visibility: 'party' | 'gm'; note: string;
  fromLabel: string | null; fromPage: PageRef | null; toLabel: string | null; toPage: PageRef | null;
  mapId: string | null; from: Pt | null; to: Pt | null; routeId: string | null; proposals: number;
  distText: string | null; daysText: string | null; left: number | null; started: boolean; createdBy: string | null; mine: boolean; createdAt: string;
}
export interface LogEntry {
  id: string; kind: string; text: string; placeLabel: string | null; placePage: PageRef | null; mapId: string | null; x: number | null; y: number | null;
  status: 'ok' | 'pending' | 'rejected'; visibility: 'party' | 'gm'; by: string; mine: boolean; at: string; worldMinutes: number | null;
}
export interface Overview {
  on: boolean;
  settings: {
    unit: string; perDay: number; approve: 'gm' | 'any' | 'majority' | 'all'; playerLog: 'review' | 'free' | 'off'; playersPropose: boolean; advanceClock: boolean;
    terrains: { id: Terrain; label: string; factor: number }[]; poiKinds: string[]; places: { id: string; label: string }[];
  };
  /** GM only: zone triggers waiting for the GM to run or skip. */
  triggers?: { id: string; poiId: string; name: string; text: string; at: string }[];
  /** GM only: the party's pin on a LegendKeeper map, when linked. */
  legendKeeper?: { mapId: string; pic: string; featureId: string; pushedAt: string | null; pulledAt: string | null; error: string | null } | null;
  where: Where; plans: Plan[]; routes: Route[]; pois: Poi[]; log: LogEntry[]; pending: LogEntry[];
}

/** Someone else's pointer and the route they are drawing right now (live, never stored). */
export interface Presence { id: string; name: string; mapId: string; gone: boolean; x: number | null; y: number | null; draft: Pt[]; legs: Terrain[]; gm: boolean; seen: number }
/** A colour per person, the same on every screen. */
export const personColor = (id: string) => { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0; return `hsl(${h % 360} 75% 62%)`; };

export const TRAVEL_EVENTS = ['travel', 'lk', 'travel-trigger', 'travel-near', 'travel-pending', 'map-scale', 'clock'];

export function useTravel() {
  const { w } = useWorld();
  return useLoad<Overview>(() => w.call('GET', '/travel'), [w], TRAVEL_EVENTS);
}

/** A colour per terrain, so a route shows its mountains and rivers at a glance. */
export const TERRAIN_COLOR: Record<Terrain, string> = {
  road: '#D9B26A', plains: '#C9D97A', trail: '#B89462', forest: '#5FAF6B', hills: '#A3B86C', desert: '#E8C77A', swamp: '#6E8F6A',
  mountains: '#B0A8A0', snow: '#E6F0F5', 'river-down': '#5AB4E0', 'river-up': '#3C7FC0', sea: '#2F6FA8',
};
export const TERRAIN_GLYPH: Record<Terrain, string> = {
  road: '🛤', plains: '🌾', trail: '🥾', forest: '🌲', hills: '⛰', desert: '🏜', swamp: '🪷', mountains: '🏔', snow: '❄', 'river-down': '⬇', 'river-up': '⬆', sea: '⛵',
};
export const POI_GLYPH: Record<string, string> = {
  landmark: '🗿', danger: '⚠', camp: '⛺', settlement: '🏘', ruin: '🏚', resource: '💧', shop: '🛒', mystery: '❓', other: '•',
};
export const LOG_LABEL: Record<string, string> = { note: 'Note', depart: 'Set out', arrive: 'Arrived', camp: 'Camped', day: 'On the road', poi: 'Point of interest', move: 'Moved' };
export const fmtDays = (v: number | null) => (v == null ? '?' : v < 1 ? `${Math.max(1, Math.round(v * 24))} h` : `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} day${Math.abs(v - 1) < 0.05 ? '' : 's'}`);
export const fmtDist = (v: number | null, unit: string) => (v == null ? '?' : `${v >= 100 ? Math.round(v).toLocaleString() : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${unit}`);
