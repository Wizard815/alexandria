// Weather and Sky: each region has a climate, and every new day on the world clock its weather walks a ladder for
// that climate and season (2d6: usually the same as yesterday, sometimes a step milder or worse), so days follow on
// from each other. The GM can lock a region's weather, nudge it, set it, or re-roll today. Each weather says what it
// does at the table and to travel, can run a light cue in its own colour, and suggests a sound board ambience.
// Now and then an omen comes from the "Omen" random table. The party's region follows where the party is (travel).
// Another addon (the Auto-Life world sim) can drive the weather instead with setWeatherDriver.
// A world can also take its weather from the Auto-Life living world (weather source "auto-life", see autolife.ts):
// each new day asks the sim, and regions it knows follow it instead of the dice.
//
//   GET    /api/worlds/:world/weather                         { climates, season, here, regions } (everyone)
//   POST   /api/worlds/:world/weather/regions                 { name, climate, places? } (GM)
//   PATCH  /api/worlds/:world/weather/regions/:id             { name?, climate?, places?, locked? } (GM)
//   DELETE /api/worlds/:world/weather/regions/:id             (GM; the last region stays)
//   POST   /api/worlds/:world/weather/regions/:id/roll        re-roll today (GM)
//   POST   /api/worlds/:world/weather/regions/:id/nudge       { dir: -1 | 1 } milder or worse (GM)
//   POST   /api/worlds/:world/weather/regions/:id/set         { label } any weather of its ladder (GM)
//   GET    /api/worlds/:world/weather/regions/:id/days        the last 30 days
//   PUT    /api/worlds/:world/weather/source                  { source: dice | auto-life } (GM)
//   POST   /api/worlds/:world/weather/source/pull             ask Auto-Life again now and redo today (GM)
//
// Live event `weather` on every change.
import { Router } from 'express';
import { randomInt } from 'node:crypto';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone } from '../../core/events.ts';
import { addPanelSource } from '../../core/panels.ts';
import { HttpError, id as newId, now, parseJson, str } from '../../core/util.ts';
import { ctx } from '../../routes/_shared.ts';
import { getCalendar, getClock } from '../clock/api.ts';
import { addLightHook, lightCue } from '../lights/hooks.ts';
import { rollTableByName } from '../tables/index.ts';
import { fetchSky, lifeIdOf, skyFor, skyLabel, type SkyToday } from './autolife.ts';
import { partyWhere } from '../travel/store.ts';
import { CLIMATES, SEASONS, seasonOf, stepFor, type Season, type WeatherState } from './climates.ts';

const schema = `
CREATE TABLE IF NOT EXISTS weather_world (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'dice',
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS weather_regions (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  climate TEXT NOT NULL DEFAULT 'temperate',
  places TEXT NOT NULL DEFAULT '[]',
  idx INTEGER NOT NULL DEFAULT 1,
  season TEXT NOT NULL DEFAULT '',
  locked INTEGER NOT NULL DEFAULT 0,
  last_day INTEGER,
  omen TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS weather_days (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  region_id TEXT NOT NULL REFERENCES weather_regions(id) ON DELETE CASCADE,
  day INTEGER NOT NULL,
  label TEXT NOT NULL,
  how TEXT NOT NULL,
  omen TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS weather_days_region ON weather_days (region_id, day);
`;

const DAY = 24 * 60;
const MAX_REGIONS = 40;
const OMEN_CHANCE = 6; // 1 in 6 days

interface RRow { id: string; world_id: string; name: string; climate: string; places: string; idx: number; season: string; locked: number; last_day: number | null; omen: string; updated_at: string }

/** Auto-Life (or any addon) can decide the weather: return a label from the region's ladder, or null to leave it to the dice. */
export type WeatherDriver = (db: DB, worldId: string, region: { id: string; name: string; climate: string; places: string[] }, day: number, season: Season) => string | null;
let driver: WeatherDriver | null = null;
export function setWeatherDriver(fn: WeatherDriver | null) { driver = fn; }

// Weather source per world: 'dice' (the ladder walk) or 'auto-life' (the living world's weather, autolife.ts).
export const SOURCES = ['dice', 'auto-life'] as const;
const sourceOf = (db: DB, w: string): string => one<{ source: string }>(db, 'SELECT source FROM weather_world WHERE world_id = ?', w)?.source ?? 'dice';
// Today's sim weather per world, fetched once a day (the steps below read it), and the fetches running now.
const skies = new Map<string, SkyToday>();
const pulling = new Set<string>();
/** Ask Auto-Life for today's weather, then step the regions. Never throws. */
export async function pullSky(d: Deps, w: string, day: number): Promise<SkyToday | null> {
  if (pulling.has(w)) return null;
  pulling.add(w);
  try {
    const t = await fetchSky(d.db, d.env, d.fetch, w, day, { waitMs: Number(d.env.ALX_WEATHER_SIM_WAIT_MS ?? 90_000) });
    skies.set(w, t);
    const note = t.failed ?? (t.late ? 'The living world had not reached today yet, so this is its weather from a day or more before. Ask Auto-Life again once it has caught up.' : null);
    run(d.db, `INSERT INTO weather_world (world_id, source, last_error) VALUES (?, 'auto-life', ?) ON CONFLICT (world_id) DO UPDATE SET last_error = excluded.last_error`, w, note);
    catchUp(d, w);
    return t;
  } finally { pulling.delete(w); }
}

addLightHook({ key: 'weather-change', label: 'The weather changes where the party is (its own colour)', from: 'Weather and Sky', color: '#aaccff' });
addLightHook({ key: 'weather-severe', label: 'A storm, blizzard or sandstorm where the party is', from: 'Weather and Sky', color: '#3344aa' });

const dayOf = (minutes: number) => Math.floor(minutes / DAY);
function seasonNow(db: DB, w: string): { season: Season; day: number } {
  const c = getClock(db, w);
  const months = getCalendar(db, w).definition.months.length;
  return { season: seasonOf(c.date.season, c.date.month, months), day: dayOf(c.minutes) };
}
const ladder = (climate: string, season: Season): WeatherState[] => (CLIMATES[climate] ?? CLIMATES.temperate).tracks[season];
const clampIdx = (i: number, l: WeatherState[]) => Math.max(0, Math.min(l.length - 1, i));
/** Moving into a new season keeps the weather about as mild or bad as it was. */
const carry = (idx: number, from: WeatherState[], to: WeatherState[]) => clampIdx(Math.round((idx / Math.max(1, from.length - 1)) * (to.length - 1)), to);

function regionsOf(db: DB, w: string): RRow[] {
  let rs = all<RRow>(db, 'SELECT * FROM weather_regions WHERE world_id = ? ORDER BY name', w);
  if (!rs.length) {
    run(db, 'INSERT INTO weather_regions (id, world_id, name, climate, places, idx, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', newId('wrg_'), w, 'Everywhere', 'temperate', '[]', 1, now());
    rs = all<RRow>(db, 'SELECT * FROM weather_regions WHERE world_id = ? ORDER BY name', w);
  }
  return rs;
}

/** The region the party is in: the one listing the party's place, else the first. */
export function partyRegion(db: DB, w: string): RRow {
  const rs = regionsOf(db, w);
  let place = '';
  try { place = partyWhere(db, w).placeLabel.toLowerCase(); } catch { /* no travel */ }
  return (place && rs.find((r) => parseJson<string[]>(r.places, []).some((p) => p.toLowerCase() === place))) || rs.find((r) => r.name === 'Everywhere') || rs[0];
}

/** Today's weather for a region (or the party's). Others read this: travel pace, encounter flavour, Minerva. */
export function weatherNow(db: DB, w: string, regionId?: string): (WeatherState & { region: string; season: Season; omen: string }) | null {
  const r = regionId ? one<RRow>(db, 'SELECT * FROM weather_regions WHERE id = ? AND world_id = ?', regionId, w) : partyRegion(db, w);
  if (!r) return null;
  const season = (SEASONS as readonly string[]).includes(r.season) ? (r.season as Season) : seasonNow(db, w).season;
  const l = ladder(r.climate, season);
  return { ...l[clampIdx(r.idx, l)], region: r.name, season, omen: r.omen };
}

function cue(d: Deps, w: string, r: RRow) {
  if (partyRegion(d.db, w).id !== r.id) return;
  const s = weatherNow(d.db, w, r.id);
  if (!s) return;
  lightCue(d, w, s.severe ? 'weather-severe' : 'weather-change', { color: s.color });
}

/** Move one region to a new day: the driver, else 2d6 along the ladder (a locked region stays). */
function stepRegion(d: Deps, w: string, r: RRow, day: number, season: Season, how: 'day' | 'roll'): RRow {
  const prevSeason = (SEASONS as readonly string[]).includes(r.season) ? (r.season as Season) : season;
  const to = ladder(r.climate, season);
  let idx = prevSeason === season ? clampIdx(r.idx, to) : carry(r.idx, ladder(r.climate, prevSeason), to);
  let why = 'locked';
  // The living world's weather for today, when this world follows it and the sim knows this region.
  const sky = !r.locked && sourceOf(d.db, w) === 'auto-life' ? skies.get(w) : undefined;
  const fromSky = sky && sky.day === day && !sky.failed ? skyFor(sky, r, partyRegion(d.db, w).id === r.id) : null;
  const skyAt = fromSky ? to.findIndex((s) => s.label === skyLabel(fromSky, to)) : -1;
  if (skyAt >= 0) { idx = skyAt; why = 'Auto-Life'; }
  else if (!r.locked) {
    const want = driver ? (() => { try { return driver!(d.db, w, { id: r.id, name: r.name, climate: r.climate, places: parseJson(r.places, []) }, day, season); } catch { return null; } })() : null;
    const at = want ? to.findIndex((s) => s.label.toLowerCase() === want.toLowerCase()) : -1;
    if (at >= 0) { idx = at; why = 'driver'; }
    else { const a = randomInt(1, 7), b = randomInt(1, 7); idx = clampIdx(idx + stepFor(a + b), to); why = `2d6 ${a + b}`; }
  }
  let omen = '';
  if (randomInt(0, OMEN_CHANCE) === 0) { try { omen = rollTableByName(d.db, w, 'Omen')?.text ?? ''; } catch { /* no tables */ } }
  run(d.db, 'UPDATE weather_regions SET idx = ?, season = ?, last_day = ?, omen = ?, updated_at = ? WHERE id = ?', idx, season, day, omen, now(), r.id);
  run(d.db, 'INSERT INTO weather_days (id, world_id, region_id, day, label, how, omen, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId('wdy_'), w, r.id, day, to[idx].label, how === 'roll' ? `re-rolled (${why})` : why, omen, now());
  run(d.db, 'DELETE FROM weather_days WHERE region_id = ? AND day < ?', r.id, day - 365);
  return one<RRow>(d.db, 'SELECT * FROM weather_regions WHERE id = ?', r.id)!;
}

/** Catch every region up to today (at most a week of days, so a jump of a year does not roll 365 times). */
export function catchUp(d: Deps, w: string): boolean {
  let changed = false;
  let sn: { season: Season; day: number };
  try { sn = seasonNow(d.db, w); } catch { return false; }
  // Following Auto-Life: wait for today's answer from the sim first (pullSky steps the regions when it comes).
  if (sourceOf(d.db, w) === 'auto-life' && skies.get(w)?.day !== sn.day && regionsOf(d.db, w).some((r) => r.last_day !== null && r.last_day !== sn.day)) {
    void pullSky(d, w, sn.day);
    return false;
  }
  for (const r of regionsOf(d.db, w)) {
    if (r.last_day === sn.day) continue;
    if (r.last_day === null) { run(d.db, 'UPDATE weather_regions SET last_day = ?, season = ? WHERE id = ?', sn.day, sn.season, r.id); changed = true; continue; }
    const days = Math.min(7, Math.max(1, sn.day - r.last_day));
    let cur = r;
    tx(d.db, () => { for (let i = days - 1; i >= 0; i--) cur = stepRegion(d, w, cur, sn.day - i, sn.season, 'day'); });
    cue(d, w, cur);
    changed = true;
  }
  if (changed) d.hub.emit(w, 'weather', {}, everyone);
  return changed;
}

function regionOut(db: DB, w: string, r: RRow, gm: boolean) {
  const s = weatherNow(db, w, r.id)!;
  const l = ladder(r.climate, s.season);
  return {
    id: r.id, name: r.name, climate: r.climate, climateLabel: (CLIMATES[r.climate] ?? CLIMATES.temperate).label, places: parseJson<string[]>(r.places, []),
    season: s.season, today: { label: s.label, icon: s.icon, effects: s.effects, travel: s.travel, color: s.color, ambience: s.ambience ?? null, severe: !!s.severe, omen: r.omen },
    ...(gm ? { locked: !!r.locked, ladder: l.map((x, i) => ({ label: x.label, icon: x.icon, now: i === clampIdx(r.idx, l) })), lastDay: r.last_day } : {}),
  };
}

// The Table widget and glance: today's weather where the party is.
addPanelSource((d, w) => {
  try {
    const s = weatherNow(d.db, w);
    return s ? [{ id: 'weather', title: 'Weather', place: 'table', lines: [{ label: s.region, value: s.label }], buttons: [] }] : [];
  } catch { return []; }
});

const feature: Feature = {
  id: 'weather',
  schema,
  worldMount: 'weather',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    const W = (res: any) => ctx(res).world.id;
    const gm = (res: any) => ctx(res).viewer.role === 'gm';
    const changed = (w: string) => d.hub.emit(w, 'weather', {}, everyone);
    const row = (res: any, rid: string) => {
      const x = one<RRow>(db, 'SELECT * FROM weather_regions WHERE id = ? AND world_id = ?', rid, W(res));
      if (!x) throw new HttpError(404, 'No such region');
      return x;
    };
    const climateOf = (v: unknown) => { const s = String(v ?? 'temperate'); if (!CLIMATES[s]) throw new HttpError(400, `climate must be one of ${Object.keys(CLIMATES).join(', ')}`); return s; };
    const placesOf = (v: unknown) => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || v.length > 100) throw new HttpError(400, 'places must be a list of up to 100 place names');
      return [...new Set(v.map((p) => String(p).trim().slice(0, 120)).filter(Boolean))];
    };

    r.get('/', requirePlayerOrGM, (_req, res) => {
      const w = W(res);
      try { catchUp(d, w); } catch { /* the clock may be missing */ }
      const here = partyRegion(db, w);
      let season: Season = 'spring';
      try { season = seasonNow(db, w).season; } catch { /* default */ }
      const src = one<{ source: string; last_error: string | null }>(db, 'SELECT source, last_error FROM weather_world WHERE world_id = ?', w);
      res.json({
        climates: Object.entries(CLIMATES).map(([k, c]) => ({ key: k, label: c.label, about: c.about })), season, here: here.id,
        ...(gm(res) ? { source: src?.source ?? 'dice', autoLife: { linked: !!lifeIdOf(db, w), error: src?.source === 'auto-life' ? src.last_error ?? null : null } } : {}),
        regions: regionsOf(db, w).map((x) => regionOut(db, w, x, gm(res))),
      });
    });

    r.post('/regions', requireGM, (req, res) => {
      const w = W(res);
      regionsOf(db, w);
      if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM weather_regions WHERE world_id = ?', w)!.n >= MAX_REGIONS) throw new HttpError(409, `A world holds at most ${MAX_REGIONS} regions`);
      const name = str(req.body?.name, 'name', { max: 60 }).trim();
      if (!name) throw new HttpError(400, 'name is required');
      if (one(db, 'SELECT 1 FROM weather_regions WHERE world_id = ? AND name = ? COLLATE NOCASE', w, name)) throw new HttpError(409, `There is already a region called ${name}`);
      const climate = climateOf(req.body?.climate);
      let sn: { season: Season; day: number } = { season: 'spring', day: 0 };
      try { sn = seasonNow(db, w); } catch { /* no clock */ }
      const rid = newId('wrg_');
      run(db, 'INSERT INTO weather_regions (id, world_id, name, climate, places, idx, season, last_day, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        rid, w, name, climate, JSON.stringify(placesOf(req.body?.places) ?? []), Math.floor(ladder(climate, sn.season).length / 3), sn.season, sn.day, now());
      changed(w);
      res.status(201).json(regionOut(db, w, row(res, rid), true));
    });

    r.patch('/regions/:id', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      const b = req.body ?? {};
      const name = b.name === undefined ? x.name : str(b.name, 'name', { max: 60 }).trim() || x.name;
      if (one(db, 'SELECT 1 FROM weather_regions WHERE world_id = ? AND name = ? COLLATE NOCASE AND id != ?', w, name, x.id)) throw new HttpError(409, `There is already a region called ${name}`);
      const climate = b.climate === undefined ? x.climate : climateOf(b.climate);
      const places = placesOf(b.places);
      run(db, 'UPDATE weather_regions SET name = ?, climate = ?, places = ?, locked = ?, idx = ?, updated_at = ? WHERE id = ?',
        name, climate, places ? JSON.stringify(places) : x.places, b.locked === undefined ? x.locked : b.locked ? 1 : 0,
        climate === x.climate ? x.idx : Math.floor(ladder(climate, weatherNow(db, w, x.id)!.season).length / 3), now(), x.id);
      changed(w);
      res.json(regionOut(db, w, row(res, x.id), true));
    });

    r.delete('/regions/:id', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM weather_regions WHERE world_id = ?', w)!.n <= 1) throw new HttpError(409, 'A world keeps at least one region');
      run(db, 'DELETE FROM weather_regions WHERE id = ?', x.id);
      changed(w);
      res.json({ ok: true });
    });

    r.post('/regions/:id/roll', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      const sn = seasonNow(db, w);
      // A re-roll walks from yesterday again: undo today's step first when today was already rolled.
      const y = one<{ label: string }>(db, 'SELECT label FROM weather_days WHERE region_id = ? AND day < ? ORDER BY day DESC, rowid DESC LIMIT 1', x.id, sn.day);
      const l = ladder(x.climate, sn.season);
      const from = y ? l.findIndex((s) => s.label === y.label) : -1;
      const base = { ...x, idx: from >= 0 ? from : x.idx, locked: 0 };
      run(db, 'DELETE FROM weather_days WHERE region_id = ? AND day = ?', x.id, sn.day);
      const next = stepRegion(d, w, base, sn.day, sn.season, 'roll');
      run(db, 'UPDATE weather_regions SET locked = ? WHERE id = ?', x.locked, x.id);
      cue(d, w, next);
      changed(w);
      res.json(regionOut(db, w, row(res, x.id), true));
    });

    r.post('/regions/:id/nudge', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      const dir = Number(req.body?.dir);
      if (dir !== 1 && dir !== -1) throw new HttpError(400, 'dir must be 1 (worse) or -1 (milder)');
      const l = ladder(x.climate, weatherNow(db, w, x.id)!.season);
      run(db, 'UPDATE weather_regions SET idx = ?, updated_at = ? WHERE id = ?', clampIdx(x.idx + dir, l), now(), x.id);
      cue(d, w, row(res, x.id));
      changed(w);
      res.json(regionOut(db, w, row(res, x.id), true));
    });

    r.post('/regions/:id/set', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      const label = str(req.body?.label, 'label', { max: 60 }).trim().toLowerCase();
      const l = ladder(x.climate, weatherNow(db, w, x.id)!.season);
      const i = l.findIndex((s) => s.label.toLowerCase() === label);
      if (i < 0) throw new HttpError(400, `label must be one of: ${l.map((s) => s.label).join(', ')}`);
      run(db, 'UPDATE weather_regions SET idx = ?, updated_at = ? WHERE id = ?', i, now(), x.id);
      cue(d, w, row(res, x.id));
      changed(w);
      res.json(regionOut(db, w, row(res, x.id), true));
    });

    r.put('/source', requireGM, (req, res) => {
      const w = W(res);
      const source = String(req.body?.source ?? '');
      if (!(SOURCES as readonly string[]).includes(source)) throw new HttpError(400, `source must be one of ${SOURCES.join(', ')}`);
      if (source === 'auto-life' && !lifeIdOf(db, w)) throw new HttpError(409, 'Link this world to an Auto-Life living world first (the Auto-Life page)');
      run(db, 'INSERT INTO weather_world (world_id, source, last_error) VALUES (?, ?, NULL) ON CONFLICT (world_id) DO UPDATE SET source = excluded.source, last_error = NULL', w, source);
      skies.delete(w);
      changed(w);
      res.json({ source });
      // Switching to Auto-Life redoes today from the living world at once (not only from tomorrow).
      if (source === 'auto-life') { try { void redoToday(w); } catch { /* no clock */ } }
    });

    // Ask the sim again and redo today in every region that follows it (a region the GM locked stays).
    const redoToday = (w: string) => {
      const sn = seasonNow(db, w);
      skies.delete(w);
      run(db, 'UPDATE weather_regions SET last_day = ? WHERE world_id = ? AND last_day = ? AND locked = 0', sn.day - 1, w, sn.day);
      run(db, 'DELETE FROM weather_days WHERE world_id = ? AND day = ? AND region_id IN (SELECT id FROM weather_regions WHERE world_id = ? AND locked = 0)', w, sn.day, w);
      return pullSky(d, w, sn.day);
    };
    r.post('/source/pull', requireGM, async (_req, res) => {
      const w = W(res);
      if (sourceOf(db, w) !== 'auto-life') throw new HttpError(409, 'This world takes its weather from the dice');
      const t = await redoToday(w);
      changed(w);
      res.json({ ok: !t?.failed, error: t?.failed ?? null, regions: regionsOf(db, w).map((x) => regionOut(db, w, x, true)) });
    });

    r.get('/regions/:id/days', requirePlayerOrGM, (req, res) => {
      const x = row(res, String(req.params.id));
      res.json(all<any>(db, 'SELECT day, label, how, omen, at FROM weather_days WHERE region_id = ? ORDER BY day DESC, rowid DESC LIMIT 30', x.id).map((r2) => ({ day: r2.day, label: r2.label, omen: r2.omen, ...(gm(res) ? { how: r2.how } : {}) })));
    });

    return r;
  },
  // A new day on the world clock rolls the weather.
  start: (d: Deps) => {
    const off = d.hub.tap((w: string, type: string) => {
      if (type !== 'clock') return;
      queueMicrotask(() => { try { if (one(d.db, 'SELECT 1 FROM weather_regions WHERE world_id = ?', w)) catchUp(d, w); } catch (e: any) { console.error('weather: new day failed', e?.message ?? e); } });
    });
    return typeof off === 'function' ? off : () => {};
  },
  mcpTools: [
    { name: 'get_weather', description: 'Today\'s weather in each region of the world (and which one the party is in): what it is, what it does at the table and to travel, the season, and any omen.', props: {}, call: () => ({ method: 'GET', path: '/weather' }) },
    { name: 'weather_source', write: true, gmOnly: true, description: 'GM: where the weather comes from: dice (each region walks its ladder) or auto-life (the linked Auto-Life living world decides each day; regions it does not know keep the dice).', props: { source: { type: 'string', enum: ['dice', 'auto-life'] } }, required: ['source'], call: (a) => ({ method: 'PUT', path: '/weather/source', body: { source: a.source } }) },
    { name: 'set_weather', write: true, gmOnly: true, description: 'GM: set today\'s weather in a region (by region id) to one of the labels on its ladder (get_weather lists them for the GM).', props: { regionId: { type: 'string' }, label: { type: 'string' } }, required: ['regionId', 'label'], call: (a) => ({ method: 'POST', path: `/weather/regions/${encodeURIComponent(a.regionId)}/set`, body: { label: a.label } }) },
  ],
};

export default feature;
