// Party travel (Wizard, 2026-12-10): where the party is right now, the routes they travel (with a terrain for every
// leg, so mountains and going upstream take longer than a straight line), the travel log the GM and players keep during
// a session, and points of interest (POIs) along the way that change what happens near them.
//
// Map coordinates are 0-100 on both axes, like map marks. A route keeps the map picture it was drawn on (`pic`, the
// key map_scales uses) and that picture's shape (`aspect`), so the server can turn a leg into miles or km with the
// GM's scale for that picture. A leg can also carry its own distance (`dist`, in the world's unit), which wins.
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { HttpError, parseJson } from '../../core/util.ts';
import type { Place } from '../encounters/script.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS travel_state (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  map_id TEXT NOT NULL DEFAULT 'world',
  x REAL, y REAL,
  place_label TEXT NOT NULL DEFAULT '',
  place_page_id TEXT,
  route_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS travel_routes (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  map_id TEXT NOT NULL DEFAULT 'world',
  pic TEXT NOT NULL DEFAULT 'none',
  aspect REAL NOT NULL DEFAULT 1.6,
  name TEXT NOT NULL DEFAULT '',
  points TEXT NOT NULL,
  legs TEXT NOT NULL,
  to_label TEXT NOT NULL DEFAULT '',
  to_page_id TEXT,
  status TEXT NOT NULL DEFAULT 'proposed',
  visibility TEXT NOT NULL DEFAULT 'party',
  progress REAL NOT NULL DEFAULT 0,
  extra_days REAL NOT NULL DEFAULT 0,
  passed TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  proposed_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  plan_id TEXT
);
CREATE INDEX IF NOT EXISTS travel_routes_world ON travel_routes (world_id, status);
CREATE TABLE IF NOT EXISTS travel_plans (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  from_label TEXT NOT NULL DEFAULT '',
  from_page_id TEXT,
  to_label TEXT NOT NULL DEFAULT '',
  to_page_id TEXT,
  map_id TEXT,
  from_x REAL, from_y REAL,
  to_x REAL, to_y REAL,
  status TEXT NOT NULL DEFAULT 'open',
  route_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'party',
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS travel_plans_world ON travel_plans (world_id, status);
CREATE TABLE IF NOT EXISTS travel_votes (
  route_id TEXT NOT NULL REFERENCES travel_routes(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  yes INTEGER NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (route_id, account_id)
);
CREATE TABLE IF NOT EXISTS travel_comments (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  route_id TEXT NOT NULL REFERENCES travel_routes(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  text TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS travel_comments_route ON travel_comments (route_id, at);
CREATE TABLE IF NOT EXISTS travel_log (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'note',
  text TEXT NOT NULL,
  place_label TEXT NOT NULL DEFAULT '',
  place_page_id TEXT,
  map_id TEXT,
  x REAL, y REAL,
  route_id TEXT,
  poi_id TEXT,
  status TEXT NOT NULL DEFAULT 'ok',
  visibility TEXT NOT NULL DEFAULT 'party',
  world_minutes INTEGER,
  by TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS travel_log_world ON travel_log (world_id, at);
CREATE TABLE IF NOT EXISTS travel_pois (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  map_id TEXT NOT NULL DEFAULT 'world',
  x REAL NOT NULL, y REAL NOT NULL,
  radius REAL NOT NULL DEFAULT 4,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'landmark',
  note TEXT NOT NULL DEFAULT '',
  gm_note TEXT NOT NULL DEFAULT '',
  effect TEXT NOT NULL DEFAULT '',
  extra_days REAL NOT NULL DEFAULT 0,
  place TEXT NOT NULL DEFAULT '',
  template_id TEXT,
  page_id TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  found_at TEXT,
  made_by TEXT NOT NULL DEFAULT 'gm',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  trig TEXT NOT NULL DEFAULT '',
  fired_at TEXT
);
CREATE TABLE IF NOT EXISTS travel_triggers (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  poi_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  result TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS travel_triggers_world ON travel_triggers (world_id, status);
CREATE INDEX IF NOT EXISTS travel_pois_world ON travel_pois (world_id, map_id);
`;

export const TERRAINS = ['road', 'plains', 'trail', 'forest', 'hills', 'desert', 'swamp', 'mountains', 'snow', 'river-down', 'river-up', 'sea'] as const;
export type Terrain = (typeof TERRAINS)[number];
/** How many times longer a mile of this terrain takes than a mile of road (5e: difficult terrain is half speed). */
export const TERRAIN_FACTOR: Record<Terrain, number> = {
  road: 1, plains: 1, trail: 1.25, forest: 1.5, hills: 1.5, desert: 1.5, swamp: 2, mountains: 2, snow: 2,
  'river-down': 0.75, 'river-up': 1.5, sea: 0.5,
};
export const TERRAIN_LABEL: Record<Terrain, string> = {
  road: 'Road', plains: 'Open plains', trail: 'Trail', forest: 'Forest', hills: 'Hills', desert: 'Desert', swamp: 'Swamp',
  mountains: 'Mountains', snow: 'Snow and ice', 'river-down': 'River, downstream', 'river-up': 'River, upstream', sea: 'Open sea',
};
/** "through the forest", "over the mountains": how a day on this terrain reads in the log. */
export const TERRAIN_THROUGH: Record<Terrain, string> = {
  road: 'along the road', plains: 'across open plains', trail: 'along the trail', forest: 'through the forest', hills: 'over the hills',
  desert: 'across the desert', swamp: 'through the swamp', mountains: 'over the mountains', snow: 'through snow and ice',
  'river-down': 'down the river', 'river-up': 'up the river', sea: 'across the sea',
};
/** Which story-event place (features/encounters) fits a stretch of this terrain, for "what happens out here". */
export const TERRAIN_PLACE: Record<Terrain, Place> = {
  road: 'road', plains: 'road', trail: 'road', forest: 'woods', hills: 'road', desert: 'road', swamp: 'swamp',
  mountains: 'mountains', snow: 'mountains', 'river-down': 'coast', 'river-up': 'coast', sea: 'coast',
};
export const POI_KINDS = ['landmark', 'danger', 'camp', 'settlement', 'ruin', 'resource', 'shop', 'mystery', 'other'] as const;
export const LOG_KINDS = ['note', 'depart', 'arrive', 'camp', 'day', 'poi', 'move'] as const;
export type LogKind = (typeof LOG_KINDS)[number];
/** Log entries that move the party when they carry a place or a spot. */
export const MOVES: LogKind[] = ['arrive', 'camp', 'move'];

/** A day's travel in the world's unit: 5e's slow, normal and fast pace (miles), and the same in km. */
export const PACE: Record<'miles' | 'km', Record<'slow' | 'normal' | 'fast', number>> = {
  miles: { slow: 18, normal: 24, fast: 30 },
  km: { slow: 30, normal: 40, fast: 50 },
};
export const KM_PER_MILE = 1.609344;

export interface Pt { x: number; y: number }
export interface Leg { terrain: Terrain; dist?: number | null }
export interface TravelSettings { unit: 'miles' | 'km'; perDay: number; factors: Record<Terrain, number> }

export function travelSettings(s: Record<string, unknown>): TravelSettings {
  const unit = s.travelUnit === 'km' ? 'km' : 'miles';
  const pace = (['slow', 'normal', 'fast'].includes(String(s.travelPace)) ? s.travelPace : 'normal') as 'slow' | 'normal' | 'fast';
  const custom = Number(s.travelPerDay);
  const factors = { ...TERRAIN_FACTOR };
  const over = s.travelTerrain && typeof s.travelTerrain === 'object' ? s.travelTerrain as Record<string, unknown> : {};
  for (const t of TERRAINS) { const f = Number(over[t]); if (Number.isFinite(f) && f > 0 && f <= 10) factors[t] = f; }
  return { unit, perDay: custom > 0 ? custom : PACE[unit][pace], factors };
}

/** The GM's scale for a map picture, in the world's unit (a scale set in km on a miles world is converted). */
export function scaleFor(db: DB, w: string, pic: string, unit: 'miles' | 'km'): number | null {
  const r = one<{ width: number; unit: string }>(db, 'SELECT width, unit FROM map_scales WHERE world_id = ? AND pic = ?', w, pic);
  if (!r || !(r.width > 0)) return null;
  const u = r.unit.trim().toLowerCase();
  const isKm = /^(km|kilomet)/.test(u);
  const isMi = /^(mi|mile)/.test(u);
  if (unit === 'miles' && isKm) return r.width / KM_PER_MILE;
  if (unit === 'km' && isMi) return r.width * KM_PER_MILE;
  return r.width;
}

/** Length of one leg in picture widths (y counts by the picture's own shape, like the ruler). */
export const legWidths = (a: Pt, b: Pt, aspect: number) => Math.hypot((b.x - a.x) / 100, (b.y - a.y) / 100 / aspect);

export interface LegOut { terrain: Terrain; label: string; dist: number | null; days: number | null }
export interface Plan { legs: LegOut[]; dist: number | null; days: number | null; unit: 'miles' | 'km'; perDay: number; scaled: boolean }

/** Distance and days for every leg and the whole route. A leg with no distance (no scale, none typed) has null days. */
export function planOf(points: Pt[], legs: Leg[], aspect: number, width: number | null, ts: TravelSettings): Plan {
  const out: LegOut[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const leg = legs[i] ?? { terrain: 'road' };
    const dist = leg.dist != null && leg.dist >= 0 ? leg.dist : width ? legWidths(points[i], points[i + 1], aspect) * width : null;
    out.push({ terrain: leg.terrain, label: TERRAIN_LABEL[leg.terrain], dist, days: dist == null ? null : (dist * ts.factors[leg.terrain]) / ts.perDay });
  }
  const known = out.every((l) => l.dist != null);
  return {
    legs: out,
    dist: known ? out.reduce((s, l) => s + l.dist!, 0) : null,
    days: known ? out.reduce((s, l) => s + l.days!, 0) : null,
    unit: ts.unit, perDay: ts.perDay, scaled: width != null,
  };
}

/** Where on the route the party is after `progress` days of travel: the spot, the leg, and the stretch walked. */
export function pointAt(points: Pt[], plan: Plan, progress: number): { at: Pt; leg: number; done: boolean } {
  let left = Math.max(0, progress);
  for (let i = 0; i < plan.legs.length; i++) {
    const d = plan.legs[i].days ?? 0;
    if (left < d || (i === plan.legs.length - 1 && left <= d)) {
      const t = d > 0 ? left / d : 0;
      return { at: { x: points[i].x + (points[i + 1].x - points[i].x) * t, y: points[i].y + (points[i + 1].y - points[i].y) * t }, leg: i, done: false };
    }
    left -= d;
  }
  return { at: points[points.length - 1], leg: Math.max(0, plan.legs.length - 1), done: true };
}

/** Distance travelled between two progress values (days), leg by leg, and the terrain most of it was. */
export function distBetween(plan: Plan, from: number, to: number): { dist: number | null; terrain: Terrain | null } {
  let start = 0, total = 0, best = -1, terrain: Terrain | null = null;
  for (const l of plan.legs) {
    const d = l.days ?? 0;
    const a = Math.max(from, start), b = Math.min(to, start + d);
    if (b > a && d > 0) {
      if (l.dist == null) return { dist: null, terrain: l.terrain };
      total += ((b - a) / d) * l.dist;
      if (b - a > best) { best = b - a; terrain = l.terrain; }
    }
    start += d;
  }
  return { dist: total, terrain };
}

/** The path walked between two progress values, as points (every corner in between included). */
export function stretch(points: Pt[], plan: Plan, from: number, to: number): Pt[] {
  const a = pointAt(points, plan, from);
  const b = pointAt(points, plan, to);
  const out = [a.at];
  for (let i = a.leg + 1; i <= b.leg; i++) out.push(points[i]);
  out.push(b.at);
  return out;
}

/** Closest distance from p to a path, in picture widths. */
export function distToPath(p: Pt, path: Pt[], aspect: number): number {
  const sy = 1 / aspect;
  let best = Infinity;
  for (let i = 0; i < path.length; i++) {
    const a = path[i];
    const b = path[i + 1] ?? a;
    const ax = a.x / 100, ay = a.y / 100 * sy, bx = b.x / 100, by = b.y / 100 * sy, px = p.x / 100, py = p.y / 100 * sy;
    const dx = bx - ax, dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(px - (ax + dx * t), py - (ay + dy * t)));
  }
  return best;
}

// ---- rows ----

export interface RouteRow {
  id: string; world_id: string; map_id: string; pic: string; aspect: number; name: string; points: string; legs: string;
  to_label: string; to_page_id: string | null; status: string; visibility: string; progress: number; extra_days: number;
  passed: string; note: string; proposed_by: string | null; created_at: string; updated_at: string; plan_id: string | null;
}
/** A trip the party may take, now or later: from, to, and the route chosen for it (players propose routes per plan). */
export interface PlanRow {
  id: string; world_id: string; name: string; from_label: string; from_page_id: string | null; to_label: string; to_page_id: string | null;
  map_id: string | null; from_x: number | null; from_y: number | null; to_x: number | null; to_y: number | null;
  status: string; route_id: string | null; visibility: string; note: string; created_by: string | null; created_at: string; updated_at: string;
}
export const planRow = (db: DB, w: string, pid: string) => {
  const r = one<PlanRow>(db, 'SELECT * FROM travel_plans WHERE id = ? AND world_id = ?', pid, w);
  if (!r) throw new HttpError(404, 'No such travel plan');
  return r;
};
/** Rivers flow one way: going back up a river you came down is the slow way. */
export const FLIP: Partial<Record<Terrain, Terrain>> = { 'river-up': 'river-down', 'river-down': 'river-up' };
/** The same path walked the other way: points and legs reversed, river legs flipped. */
export function reversed(points: Pt[], legs: Leg[]): { points: Pt[]; legs: Leg[] } {
  const n = points.length - 1;
  const full = Array.from({ length: n }, (_, i) => legs[i] ?? { terrain: 'road' as Terrain });
  return {
    points: [...points].reverse(),
    legs: full.reverse().map((l) => ({ ...l, terrain: FLIP[l.terrain] ?? l.terrain })),
  };
}
export interface PoiRow {
  id: string; world_id: string; map_id: string; x: number; y: number; radius: number; name: string; kind: string; note: string;
  gm_note: string; effect: string; extra_days: number; place: string; template_id: string | null; page_id: string | null;
  hidden: number; found_at: string | null; made_by: string; created_at: string; updated_at: string; trig: string; fired_at: string | null;
}
/**
 * What happens when the party comes into a POI's reach (Wizard, 2026-12-11):
 * - what 'event': a story event (the POI's templateId, or a random one that fits its place) goes to the players.
 * - what 'check': a quick check (a Dexterity save, a Perception check...) for the players.
 * - who: the whole party, one player at random, `count` at random, or the players listed in `ids`.
 * - mode 'auto' runs it at once; 'ask' puts it in the GM's "Waiting for you" with Run and Skip.
 * - once: only the first time the party comes near (default); off, every time.
 */
export interface Trigger {
  what: 'event' | 'check';
  mode: 'auto' | 'ask';
  who: 'party' | 'one' | 'some' | 'list';
  count?: number; ids?: string[]; once: boolean;
  check?: { kind: 'save' | 'notice' | 'group' | 'passive'; skill: string; dc: number; prompt: string; successText?: string; failText?: string };
}
export const CHECK_KINDS = ['save', 'notice', 'group', 'passive'] as const;
export interface StateRow { world_id: string; map_id: string; x: number | null; y: number | null; place_label: string; place_page_id: string | null; route_id: string | null; updated_at: string }

export const routeRow = (db: DB, w: string, rid: string) => {
  const r = one<RouteRow>(db, 'SELECT * FROM travel_routes WHERE id = ? AND world_id = ?', rid, w);
  if (!r) throw new HttpError(404, 'No such route');
  return r;
};
export const poiRow = (db: DB, w: string, pid: string) => {
  const r = one<PoiRow>(db, 'SELECT * FROM travel_pois WHERE id = ? AND world_id = ?', pid, w);
  if (!r) throw new HttpError(404, 'No such point of interest');
  return r;
};
export const stateRow = (db: DB, w: string): StateRow =>
  one<StateRow>(db, 'SELECT * FROM travel_state WHERE world_id = ?', w) ?? { world_id: w, map_id: 'world', x: null, y: null, place_label: '', place_page_id: null, route_id: null, updated_at: '' };

export function saveState(db: DB, w: string, s: Partial<StateRow>, at: string) {
  const cur = stateRow(db, w);
  const n = { ...cur, ...s };
  run(db, `INSERT INTO travel_state (world_id, map_id, x, y, place_label, place_page_id, route_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(world_id) DO UPDATE SET map_id = excluded.map_id, x = excluded.x, y = excluded.y, place_label = excluded.place_label,
    place_page_id = excluded.place_page_id, route_id = excluded.route_id, updated_at = excluded.updated_at`,
  w, n.map_id, n.x, n.y, n.place_label, n.place_page_id, n.route_id, at);
  return stateRow(db, w);
}

export const pointsOf = (r: RouteRow) => parseJson<Pt[]>(r.points, []);
export const legsOf = (r: RouteRow) => parseJson<Leg[]>(r.legs, []);
export const planFor = (db: DB, r: RouteRow, ts: TravelSettings) => planOf(pointsOf(r), legsOf(r), r.aspect, scaleFor(db, r.world_id, r.pic, ts.unit), ts);

/**
 * Where the party is, for other features (shops open where the party is, Minerva, the session log): the place page and
 * label, the map spot, and the route they are on. Read straight from the table; no visibility check (callers decide).
 */
export function partyWhere(db: DB, w: string): { placeLabel: string; placePageId: string | null; mapId: string; x: number | null; y: number | null; routeId: string | null; updatedAt: string | null } {
  const s = stateRow(db, w);
  return { placeLabel: s.place_label, placePageId: s.place_page_id, mapId: s.map_id, x: s.x, y: s.y, routeId: s.route_id, updatedAt: s.updated_at || null };
}

/** The travel log lines the players could read, between two times, for the session log, notes and recap. */
export function travelForLog(db: DB, w: string, from: string, to: string): string[] {
  try {
    return all<any>(db, "SELECT kind, text, place_label FROM travel_log WHERE world_id = ? AND status = 'ok' AND visibility = 'party' AND at >= ? AND at <= ? ORDER BY at, rowid", w, from, to)
      .map((l) => `${l.text}${l.place_label && !String(l.text).includes(l.place_label) ? ` (${l.place_label})` : ''}`);
  } catch { return []; }
}

export const fmtDist = (v: number | null, unit: string) => (v == null ? '?' : `${v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${unit}`);
export const fmtDays = (v: number | null) => (v == null ? '?' : v < 1 ? `${Math.max(1, Math.round(v * 24))} hours` : `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} day${Math.abs(v - 1) < 0.05 ? '' : 's'}`);
