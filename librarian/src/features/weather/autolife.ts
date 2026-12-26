// Weather from the Auto-Life living world (the auto-life code mod, github.com/Wizard815/auto-life-ttrpg). When a world
// picks it as its weather source and is linked to a living world, each new day asks the Auto-Life sidecar for today's
// weather and turns it into a step of the region's ladder: a storm, snow, rain or a hot or cold day. Regions match
// the living world's regions by name; the party's region also follows the sim's weather at the party's town. Anything
// that does not match (or a sidecar that does not answer) keeps rolling the dice as before.
//
// It reads the mod's own link (table auto_life_worlds, and auto_life_places for a matched town) and the same server
// settings the mod uses: ALX_AUTO_LIFE_URL (default http://127.0.0.1:8095) and ALX_AUTO_LIFE_TOKEN.
import type { DB } from '../../core/db.ts';
import { one } from '../../core/db.ts';
import type { WeatherState } from './climates.ts';

/** Today's weather in the sim: temperature in °C, rain in mm, fall = cm of snow today, snow = cm lying, storm. */
export interface Sky { temp: number; rain: number; fall?: number; snow: number; storm: boolean }
/** late: the living world had not reached today yet when asked (its weather is a day or more behind). */
export interface SkyToday { day: number; regions: Record<string, Sky>; here: Sky | null; failed?: string; late?: boolean }

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

/** The ladder step that fits the sim's weather best, or null when nothing on this ladder is close. */
export function skyLabel(x: Sky, ladder: WeatherState[]): string | null {
  const labels = ladder.map((s) => s.label);
  const cold = x.temp <= 1;
  const fall = x.fall ?? (cold ? x.rain / 10 : 0);
  let want: string[];
  if (x.storm) want = cold ? ['Blizzard', 'Heavy snow', 'Sandstorm', 'Strong wind', 'Thunderstorm'] : ['Thunderstorm', 'Tropical storm', 'Sandstorm', 'Strong wind', 'Downpour', 'Steady rain'];
  // A ladder with no snow on it (a temperate spring): the nearest wet, slow step stands in.
  else if (fall >= 5) want = ['Heavy snow', 'Blizzard', 'Snow flurries', 'Steady rain', 'Downpour', 'Strong wind'];
  else if (fall > 0 || (cold && x.rain >= 1)) want = ['Snow flurries', 'Heavy snow', 'Grey and freezing', 'Drizzle', 'Afternoon showers', 'Overcast'];
  else if (x.rain >= 15) want = ['Downpour', 'Steady rain', 'Afternoon showers', 'Drizzle'];
  else if (x.rain >= 5) want = ['Steady rain', 'Downpour', 'Afternoon showers', 'Drizzle'];
  else if (x.rain >= 1) want = ['Drizzle', 'Afternoon showers', 'Steady rain', 'Overcast'];
  else if (x.temp >= 35) want = ['Scorching', 'Clear and hot', 'Hot and still', 'Hot and steamy'];
  else if (x.temp >= 27) want = ['Clear and hot', 'Hot and still', 'Hot and steamy', 'Clear skies', 'Dry breeze'];
  else if (cold) want = ['Cold and crisp', 'Grey and freezing', 'Cool clear night', 'Clear skies'];
  else want = ['Clear skies', 'Fair, some cloud', 'Sun and passing cloud', 'Dry breeze', 'Cool clear night', 'Overcast'];
  const hit = want.find((l) => labels.includes(l));
  if (hit) return hit;
  // Nothing by name: a storm is the worst step, wet weather the wettest rainy step (never fog), a dry day the mildest.
  if (x.storm) return labels[labels.length - 1] ?? null;
  if (x.rain >= 1 || fall > 0) {
    const wet = ladder.filter((s) => s.ambience === 'rain' && !s.severe);
    return (wet.length ? wet[wet.length - 1] : ladder.filter((s) => !s.severe).at(-1))?.label ?? null;
  }
  return labels[0] ?? null;
}

/** The living world this Alexandria world is linked to, or null (no mod, not linked). */
export function lifeIdOf(db: DB, w: string): string | null {
  try { return one<{ life_id: string }>(db, 'SELECT life_id FROM auto_life_worlds WHERE world_id = ?', w)?.life_id ?? null; } catch { return null; }
}

/**
 * The day the living world has reached, by the mod's last sync with the world clock (auto_life_worlds.synced_minutes),
 * or null when unknown. The mod syncs on the clock's move a moment after the weather wants it, so a pull waits for it.
 */
export function simDayOf(db: DB, w: string): number | null {
  try { const r = one<{ synced_minutes: number }>(db, 'SELECT synced_minutes FROM auto_life_worlds WHERE world_id = ?', w); return r ? Math.floor(Number(r.synced_minutes) / 1440) : null; } catch { return null; }
}

/** The sim place the party is in: the town matched on the Auto-Life page, else the town's name. */
function partyPlace(db: DB, w: string): string | null {
  try {
    const t = one<{ id: string; name: string }>(db, 'SELECT t.id, t.name FROM shop_here h JOIN shop_towns t ON t.id = h.town_id WHERE h.world_id = ?', w);
    if (!t) return null;
    try { const m = one<{ place: string }>(db, 'SELECT place FROM auto_life_places WHERE world_id = ? AND town_id = ?', w, t.id); if (m) return m.place; } catch { /* no table */ }
    return t.name.trim().toLowerCase();
  } catch { return null; }
}

const skyOf = (v: any): Sky | null => (v && typeof v === 'object' && Number.isFinite(Number(v.temp))
  ? { temp: Number(v.temp), rain: Number(v.rain) || 0, fall: v.fall === undefined ? undefined : Number(v.fall) || 0, snow: Number(v.snow) || 0, storm: !!v.storm }
  : null);

/** Ask the sidecar for today's weather: every sim region, and the party's town. Never throws: `failed` says why. */
export async function fetchSky(db: DB, env: Record<string, string | undefined>, f: typeof fetch, w: string, day: number, o: { waitMs?: number; stepMs?: number } = {}): Promise<SkyToday> {
  const id = lifeIdOf(db, w);
  if (!id) return { day, regions: {}, here: null, failed: 'This world is not linked to an Auto-Life living world' };
  // Wait (a while) for the mod to bring the living world up to today, so the weather is today's and not yesterday's.
  const until = Date.now() + (o.waitMs ?? 90_000);
  while ((simDayOf(db, w) ?? day) < day && Date.now() < until) await new Promise((r) => setTimeout(r, o.stepMs ?? 250));
  const behind = (simDayOf(db, w) ?? day) < day;
  const base = (env.ALX_AUTO_LIFE_URL || 'http://127.0.0.1:8095').replace(/\/$/, '');
  const headers: Record<string, string> = env.ALX_AUTO_LIFE_TOKEN ? { 'x-life-token': env.ALX_AUTO_LIFE_TOKEN } : {};
  const get = async (path: string) => {
    const r = await f(base + path, { headers, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`the sidecar answered ${r.status}`);
    return r.json() as Promise<any>;
  };
  try {
    const all = await get(`/w/${encodeURIComponent(id)}/weather`);
    if (all?.on === false) return { day, regions: {}, here: null, failed: 'Weather is off in the living world' };
    const regions: Record<string, Sky> = {};
    for (const [k, v] of Object.entries(all?.regions ?? {})) { const s = skyOf(v); if (s) regions[norm(k)] = s; }
    let here: Sky | null = null;
    const place = partyPlace(db, w);
    if (place) { try { here = skyOf((await get(`/w/${encodeURIComponent(id)}/here?place=${encodeURIComponent(place)}&who=gm`))?.weather); } catch { /* the region's weather will do */ } }
    return { day, regions, here, ...(behind ? { late: true } : {}) };
  } catch (e: any) {
    return { day, regions: {}, here: null, failed: `Auto-Life weather: ${e?.message ?? e}` };
  }
}

/** The sim's weather for one Alexandria region: by the region's name, or the party's town for the party's region. */
export function skyFor(t: SkyToday, region: { name: string }, isParty: boolean): Sky | null {
  return (isParty && t.here) || t.regions[norm(region.name)] || null;
}
