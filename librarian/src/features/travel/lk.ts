// The party's pin on a LegendKeeper map (Wizard, 2026-12-10): one pin that stands for the party, kept in step both ways.
// - The GM links it once, on an Alexandria map whose picture came from a LegendKeeper source with an API key: Alexandria
//   makes a shield pin "The party" on that map (or takes an existing pin by id).
// - Every time the party marker moves in Alexandria on that map, the pin moves there (PATCH pos, at most one call every
//   0.6 s, the last spot wins).
// - When someone drags the pin in LegendKeeper, "Pull from LegendKeeper" (and the GM opening Travel, at most once a
//   minute) reads it back and moves the party marker. Only the marker: the place name and the route stay.
// LegendKeeper places pins by [lat, lng] inside the map image's bounds [[minLat, minLng], [maxLat, maxLng]]; Alexandria
// uses 0-100 across and down, so y runs the other way to lat.
import type { DB } from '../../core/db.ts';
import { one, run } from '../../core/db.ts';
import type { Deps } from '../../app.ts';
import { HttpError, now, parseJson } from '../../core/util.ts';
import { effectiveConfig } from '../../intake/connections.ts';
import { connectorFor } from '../../intake/registry.ts';

export const LK_SCHEMA = `
CREATE TABLE IF NOT EXISTS travel_lk (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  map_id TEXT NOT NULL,
  pic TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  feature_id TEXT NOT NULL,
  bounds TEXT NOT NULL,
  last_x REAL, last_y REAL,
  pushed_at TEXT, pulled_at TEXT,
  error TEXT,
  updated_at TEXT NOT NULL
);
`;

const LK_ID = /^[A-Za-z0-9_-]{1,64}$/;
export type Bounds = [[number, number], [number, number]];
export interface LkRow {
  world_id: string; source_id: string; map_id: string; pic: string; resource_id: string; document_id: string; feature_id: string;
  bounds: string; last_x: number | null; last_y: number | null; pushed_at: string | null; pulled_at: string | null; error: string | null; updated_at: string;
}

/** [lat, lng] for a spot on the map, and back. */
export const toLatLng = (b: Bounds, p: { x: number; y: number }): [number, number] =>
  [b[1][0] - (p.y / 100) * (b[1][0] - b[0][0]), b[0][1] + (p.x / 100) * (b[1][1] - b[0][1])];
export const fromLatLng = (b: Bounds, pos: [number, number]) => ({
  x: Math.min(100, Math.max(0, ((pos[1] - b[0][1]) / (b[1][1] - b[0][1])) * 100)),
  y: Math.min(100, Math.max(0, ((b[1][0] - pos[0]) / (b[1][0] - b[0][0])) * 100)),
});
function boundsOf(v: any): Bounds | null {
  const n = Array.isArray(v) ? v.flat().map(Number) : [];
  return n.length === 4 && n.every(Number.isFinite) && n[2] > n[0] && n[3] > n[1] ? [[n[0], n[1]], [n[2], n[3]]] : null;
}

export const lkRow = (db: DB, w: string) => one<LkRow>(db, 'SELECT * FROM travel_lk WHERE world_id = ?', w) ?? null;

/** The API base and key of a LegendKeeper source with an API key, or a readable refusal. */
function apiOf(d: Deps, w: string, sourceId: string) {
  const src = one<any>(d.db, 'SELECT * FROM sources WHERE id = ? AND world_id = ?', sourceId, w);
  if (!src) throw new HttpError(400, 'That map’s source is gone');
  const cfg = effectiveConfig(d.db, src);
  if (connectorFor(src.kind, cfg)?.id !== 'legendkeeper-api' || !cfg.apiKey || !cfg.apiUrl) throw new HttpError(400, 'That map did not come from a LegendKeeper source with an API key');
  return { root: String(cfg.apiUrl).replace(/\/$/, ''), key: String(cfg.apiKey) };
}

async function lk(d: Deps, api: { root: string; key: string }, method: string, path: string, body?: unknown): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const r = await d.fetch(api.root + path, {
      method, headers: { Authorization: `Bearer ${api.key}`, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
    if (r.status === 429 && attempt < 2) {
      const ra = Number(r.headers.get('retry-after'));
      await new Promise((ok) => setTimeout(ok, Math.min(Number.isFinite(ra) && ra > 0 ? ra : 2, 10) * 1000));
      continue;
    }
    if (r.status === 402) throw new HttpError(400, 'LegendKeeper API keys need the project owner on a paid plan');
    if (r.status === 401 || r.status === 403) throw new HttpError(400, `LegendKeeper refused (${r.status}). The API key must be allowed to edit maps.`);
    if (r.status === 404) throw new HttpError(400, 'LegendKeeper could not find that map or pin');
    if (!r.ok) throw new HttpError(502, `LegendKeeper answered ${r.status}`);
    return r.json().catch(() => ({}));
  }
}

/** Link the party to a pin on the LegendKeeper map behind this Alexandria map picture (`imp:<image id>`). */
export async function lkLink(d: Deps, w: string, o: { mapId: string; pic: string; featureId?: string | null; at: { x: number; y: number } | null }) {
  const image = /^imp:(.+)$/.exec(o.pic)?.[1];
  if (!image) throw new HttpError(400, 'Show a map that came from LegendKeeper first (Map page → picture from a source)');
  const img = one<any>(d.db, 'SELECT source_id, page_external FROM intake_images WHERE id = ? AND world_id = ?', image, w);
  if (!img?.page_external) throw new HttpError(400, 'That picture did not come from a source map');
  const api = apiOf(d, w, img.source_id);
  const [rid, did0] = String(img.page_external).replace(/#mapimg$/, '').split('#');
  if (!LK_ID.test(rid) || (did0 && !LK_ID.test(did0))) throw new HttpError(400, 'That picture did not come from a LegendKeeper map');
  let did = did0;
  if (!did) {
    const docs = await lk(d, api, 'GET', `/resources/${rid}/docs`);
    const list: any[] = Array.isArray(docs?.data) ? docs.data : Array.isArray(docs) ? docs : [];
    did = String(list.find((x) => x?.type === 'map')?.id ?? '');
    if (!LK_ID.test(did)) throw new HttpError(400, 'That LegendKeeper page has no map');
  }
  const doc = await lk(d, api, 'GET', `/resources/${rid}/docs/${did}`);
  const bounds = boundsOf((doc?.data ?? doc)?.mapImage?.bounds);
  if (!bounds) throw new HttpError(400, 'That LegendKeeper map has no image bounds (a legacy tiled map?)');
  const at = o.at ?? { x: 50, y: 50 };
  let fid = o.featureId ? String(o.featureId) : '';
  if (fid) {
    if (!LK_ID.test(fid)) throw new HttpError(400, 'Bad pin id');
    await lk(d, api, 'PATCH', `/resources/${rid}/docs/${did}/features/${fid}`, { pos: toLatLng(bounds, at) });
  } else {
    const f = await lk(d, api, 'POST', `/resources/${rid}/docs/${did}/features`, { type: 'pin', name: 'The party', pos: toLatLng(bounds, at), iconShape: 'shield', iconColor: '#D9B26A', iconGlyph: 'users', isHidden: false });
    fid = String((f?.data ?? f)?.id ?? '');
    if (!fid) throw new HttpError(502, 'LegendKeeper did not return the new pin');
  }
  run(d.db, `INSERT INTO travel_lk (world_id, source_id, map_id, pic, resource_id, document_id, feature_id, bounds, last_x, last_y, pushed_at, pulled_at, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
    ON CONFLICT(world_id) DO UPDATE SET source_id = excluded.source_id, map_id = excluded.map_id, pic = excluded.pic, resource_id = excluded.resource_id, document_id = excluded.document_id,
    feature_id = excluded.feature_id, bounds = excluded.bounds, last_x = excluded.last_x, last_y = excluded.last_y, pushed_at = excluded.pushed_at, pulled_at = NULL, error = NULL, updated_at = excluded.updated_at`,
  w, img.source_id, o.mapId, o.pic, rid, did, fid, JSON.stringify(bounds), at.x, at.y, now(), now());
  return lkRow(d.db, w)!;
}

export function lkUnlink(db: DB, w: string) { run(db, 'DELETE FROM travel_lk WHERE world_id = ?', w); }

// Pushes: one per world in flight, the latest spot wins, at least 0.6 s apart (LegendKeeper asks for 0.5 s).
const pending = new Map<string, { x: number; y: number }>();
const busy = new Set<string>();
export function lkPush(d: Deps, w: string, mapId: string, at: { x: number; y: number }) {
  const l = lkRow(d.db, w);
  if (!l || l.map_id !== mapId) return;
  if (l.last_x != null && Math.abs(l.last_x - at.x) < 0.01 && Math.abs((l.last_y ?? 0) - at.y) < 0.01) return;
  pending.set(w, at);
  if (busy.has(w)) return;
  busy.add(w);
  const step = async () => {
    const spot = pending.get(w);
    pending.delete(w);
    if (!spot) { busy.delete(w); return; }
    const row = lkRow(d.db, w);
    if (!row) { busy.delete(w); return; }
    try {
      const api = apiOf(d, w, row.source_id);
      await lk(d, api, 'PATCH', `/resources/${row.resource_id}/docs/${row.document_id}/features/${row.feature_id}`, { pos: toLatLng(parseJson<Bounds>(row.bounds, [[0, 0], [1, 1]]), spot) });
      run(d.db, 'UPDATE travel_lk SET last_x = ?, last_y = ?, pushed_at = ?, error = NULL WHERE world_id = ?', spot.x, spot.y, now(), w);
    } catch (e: any) {
      try { run(d.db, 'UPDATE travel_lk SET error = ? WHERE world_id = ?', String(e?.message ?? e).slice(0, 300), w); } catch { /* the world may be gone */ }
    }
    setTimeout(() => void step(), 600);
  };
  void step();
}

/** Read the pin's spot from LegendKeeper. Returns the spot on the Alexandria map, and whether it moved since we last knew. */
export async function lkPull(d: Deps, w: string): Promise<{ at: { x: number; y: number }; moved: boolean; mapId: string } | null> {
  const row = lkRow(d.db, w);
  if (!row) return null;
  try {
    const api = apiOf(d, w, row.source_id);
    const f = await lk(d, api, 'GET', `/resources/${row.resource_id}/docs/${row.document_id}/features/${row.feature_id}`);
    const pos = (f?.data ?? f)?.pos;
    if (!Array.isArray(pos) || pos.length !== 2 || !pos.every((n: unknown) => Number.isFinite(Number(n)))) throw new HttpError(502, 'The party pin has no position in LegendKeeper');
    const at = fromLatLng(parseJson<Bounds>(row.bounds, [[0, 0], [1, 1]]), [Number(pos[0]), Number(pos[1])]);
    const r2 = { x: Math.round(at.x * 100) / 100, y: Math.round(at.y * 100) / 100 };
    const moved = row.last_x == null || Math.abs(row.last_x - r2.x) > 0.05 || Math.abs((row.last_y ?? 0) - r2.y) > 0.05;
    run(d.db, 'UPDATE travel_lk SET last_x = ?, last_y = ?, pulled_at = ?, error = NULL WHERE world_id = ?', r2.x, r2.y, now(), w);
    return { at: r2, moved, mapId: row.map_id };
  } catch (e: any) {
    run(d.db, 'UPDATE travel_lk SET pulled_at = ?, error = ? WHERE world_id = ?', now(), String(e?.message ?? e).slice(0, 300), w);
    throw e;
  }
}

export const lkView = (l: LkRow | null) => l && ({
  mapId: l.map_id, pic: l.pic, featureId: l.feature_id, pushedAt: l.pushed_at, pulledAt: l.pulled_at, error: l.error,
});
