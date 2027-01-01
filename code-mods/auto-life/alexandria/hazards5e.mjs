// Travel hazards on a road leg, for the 5e table: which SRD environment rules a leg's land, season and weather bring
// up. Pure functions over a route (LifeTableView.route in server/life_table_view.gd: legs with a, b, a_name, b_name,
// days, by, terrain, region, closed) and one data file, data/srd-hazards.json (tools/make_srd_hazards.mjs), whose
// summaries are checked against the SRD cards they cite. No rules text is copied; each hazard names its Compendium card.
//
// What is the SRD and what is the kit's own guess:
//   SRD   the hazards themselves: falling, difficult terrain, climbing, swimming and rough water, suffocating, obscured
//         areas, food and water, freezing or scorching temperatures as a cause of exhaustion (SRD 5.1; falling and the
//         conditions also SRD 5.2.1).
//   kit   which hazard a land brings (HAZARD_MAP, keyed by the sim's terrain, biome and road words), which a season adds
//         (SEASON_MAP), and the temperatures the kit calls freezing or hot (DEFAULTS.cold_c, hot_c). Each is a default
//         the Game Master changes per world (settings), and every hazard says why it is there.
// Never invented: the bundled SRD files have no rules for extreme cold or heat, strong wind, heavy precipitation, high
// altitude, frigid water or thin ice (GAPS). A storm or a freeze is reported as weather the Game Master rules, not given
// a DC.
import { readFileSync } from 'node:fs';

export const HAZARDS = JSON.parse(readFileSync(new URL('./data/srd-hazards.json', import.meta.url), 'utf8'));
export const CREDIT = [...HAZARDS.attribution];
export const GAPS = HAZARDS.not_in_srd;

const BY_ID = new Map(HAZARDS.hazards.map((h) => [h.id, h]));
export const hazard = (id) => BY_ID.get(id) ?? null;

// ---- the kit's defaults (the Game Master changes each per world) ---------------------------------------------------
/** The sim's land words to SRD hazards. Keys are a leg's terrain (a link's own terrain, else the biome at its far end:
 *  plains, hills, mountains, forest, coast, marsh...; Azgaar maps bring savanna, taiga, tundra, wetland, marine...) and
 *  its "by" (road, trail, mountain, sea). A word not here brings nothing. */
export const HAZARD_MAP = {
  // the kit's own worlds and the engine's tests
  plains: [],
  road: [],
  trail: [],
  hills: ['difficult-terrain'],
  mountain: ['difficult-terrain', 'climbing', 'falling'],
  mountains: ['difficult-terrain', 'climbing', 'falling'],
  forest: ['difficult-terrain', 'obscured'],
  marsh: ['difficult-terrain', 'swimming'],
  coast: ['swimming'],
  sea: ['swimming', 'suffocating'],
  // Azgaar biomes (tools/import_azgaar.py slugs)
  marine: ['swimming', 'suffocating'],
  grassland: [],
  savanna: ['water'],
  hot_desert: ['water', 'food', 'temperature'],
  cold_desert: ['water', 'food', 'temperature'],
  wetland: ['difficult-terrain', 'swimming'],
  taiga: ['difficult-terrain', 'obscured'],
  tundra: ['difficult-terrain', 'food'],
  glacier: ['difficult-terrain', 'falling', 'food', 'temperature'],
  temperate_deciduous_forest: ['difficult-terrain', 'obscured'],
  temperate_rainforest: ['difficult-terrain', 'obscured'],
  tropical_rainforest: ['difficult-terrain', 'obscured'],
  tropical_seasonal_forest: ['difficult-terrain', 'obscured'],
};

/** What a season adds on a land: { season: { land word: [hazard ids] } }. The sim's seasons come from its calendar
 *  (season_of_month: winter, spring, summer, autumn; all_year without one). */
export const SEASON_MAP = {
  winter: { mountain: ['temperature'], mountains: ['temperature'], hills: ['temperature'], taiga: ['temperature'], tundra: ['temperature'], glacier: ['temperature'] },
  summer: { hot_desert: ['water'], savanna: ['water'], cold_desert: ['water'] },
};

export const DEFAULTS = {
  cold_c: -10, // at or below this (°C), the kit calls the day freezing (SRD: "freezing ... temperatures", no number)
  hot_c: 32,   // at or above this, hot weather: the water rule's 2 gallons a day, and scorching temperatures
};

export const settingsOf = (s = {}) => ({ ...DEFAULTS, ...s, hazards: { ...HAZARD_MAP, ...(s.hazards ?? {}) }, seasons: { ...SEASON_MAP, ...(s.seasons ?? {}) } });

// ---- a leg ---------------------------------------------------------------------------------------------------------
/** The weather on a leg: a place's or region's weather ({ temp, rain, fall, snow, storm }, LifeWorldView.here/weather),
 *  or the whole world's ({ on, regions: { region: {...} } }), from which the leg's region is picked. */
function weatherOf(leg, weather) {
  if (!weather || weather.on === false) return null;
  if (weather.regions) return weather.regions[leg.region] ?? null;
  return weather;
}

/** The SRD hazards a leg brings, each with why: [{ id, name, srd, refs, save, damage, summary, why: [...] }].
 *  opts: { season, weather, settings }. */
export function legHazards(leg, { season, weather, settings } = {}) {
  const st = settingsOf(settings);
  const found = new Map();
  const add = (id, why) => {
    const h = BY_ID.get(id);
    if (!h) throw new Error(`no SRD hazard "${id}" (known: ${[...BY_ID.keys()].join(', ')})`);
    if (!found.has(id)) found.set(id, { ...h, why: [] });
    const w = found.get(id).why;
    if (!w.includes(why)) w.push(why);
  };
  const words = [['terrain', String(leg?.terrain ?? '')], ['by', String(leg?.by ?? '')]].filter(([, v]) => v);
  for (const [kind, word] of words) for (const id of st.hazards[word] ?? []) add(id, `${kind} ${word}`);
  if (season) for (const [, word] of words) for (const id of st.seasons[season]?.[word] ?? []) add(id, `season ${season}`);
  const x = weatherOf(leg, weather);
  if (x) {
    const snow = Number(x.snow ?? 0);
    const fall = Number(x.fall ?? 0);
    if (snow > 0 || fall > 0) add('difficult-terrain', `weather snow (${snow > 0 ? `${snow} cm lying` : `${fall} cm falling`})`);
    const t = x.temp;
    if (typeof t === 'number' && t <= st.cold_c) add('temperature', `weather ${t} °C (freezing at or below ${st.cold_c} °C)`);
    if (typeof t === 'number' && t >= st.hot_c) {
      add('water', `weather ${t} °C (hot at or above ${st.hot_c} °C)`);
      add('temperature', `weather ${t} °C (hot at or above ${st.hot_c} °C)`);
    }
  }
  return [...found.values()];
}

/** What the weather on a leg holds that the bundled SRD files do not rule (a storm): for the Game Master. */
export function legUnruled(leg, weather) {
  const x = weatherOf(leg, weather);
  const out = [];
  if (!x) return out;
  if (x.storm) out.push('storm: no wind or storm rule in the bundled SRD files');
  return out;
}

// ---- a route -------------------------------------------------------------------------------------------------------
/** A route's hazards, leg by leg and in all: { from, to, days, legs: [{ a, b, a_name, b_name, days, by, terrain, region,
 *  closed, hazards, unruled }], hazards: [{ id, name, srd, legs: [leg index], days, why }], gaps, credit }. */
export function routeHazards(route, opts = {}) {
  const legs = (route?.legs ?? []).map((leg) => ({
    a: leg.a, b: leg.b, a_name: leg.a_name, b_name: leg.b_name, days: leg.days, by: leg.by, terrain: leg.terrain,
    region: leg.region, closed: !!leg.closed,
    hazards: legHazards(leg, opts),
    unruled: legUnruled(leg, opts.weather),
  }));
  const all = new Map();
  legs.forEach((leg, i) => {
    for (const h of leg.hazards) {
      if (!all.has(h.id)) all.set(h.id, { id: h.id, name: h.name, srd: h.srd, refs: h.refs, summary: h.summary, legs: [], days: 0, why: [] });
      const t = all.get(h.id);
      t.legs.push(i);
      t.days = Math.round((t.days + Number(leg.days ?? 0)) * 100) / 100;
      for (const w of h.why) if (!t.why.includes(w)) t.why.push(w);
    }
  });
  return {
    from: route?.from, to: route?.to, from_name: route?.from_name, to_name: route?.to_name, days: route?.days,
    legs, hazards: [...all.values()], gaps: GAPS.map((g) => g.topic), credit: CREDIT,
  };
}
