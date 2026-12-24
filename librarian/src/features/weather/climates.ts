// Weather tracks (our own wording): each climate and season is a ladder from the mildest weather to the worst.
// Every new day the weather walks the ladder with 2d6, so days follow on from each other instead of jumping:
// 2 = two steps milder, 3-4 = one milder, 5-9 = the same, 10-11 = one worse, 12 = two worse.

export interface WeatherState {
  label: string;
  icon: string;          // Font Awesome solid name
  effects: string;       // what it does at the table, in 5e terms
  travel: 'normal' | 'slow' | 'halt';
  color: string;         // for the lights
  ambience?: string;     // a sound board ambience layer that fits (rain, wind...)
  severe?: boolean;
}

export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
export type Season = (typeof SEASONS)[number];

const S = (label: string, icon: string, effects: string, travel: WeatherState['travel'], color: string, ambience?: string, severe?: boolean): WeatherState =>
  ({ label, icon, effects, travel, color, ...(ambience ? { ambience } : {}), ...(severe ? { severe } : {}) });

const MILD = {
  clearHot: S('Clear and hot', 'fa-sun', 'Long marches in armour risk exhaustion (CON save DC 10 each hour past the first 4).', 'normal', '#ffcc55'),
  clear: S('Clear skies', 'fa-sun', 'No effect.', 'normal', '#ffe9a8'),
  fair: S('Fair, some cloud', 'fa-cloud-sun', 'No effect.', 'normal', '#e8eef5'),
  overcast: S('Overcast', 'fa-cloud', 'Dim light outdoors at dusk an hour early.', 'normal', '#b8c2cc'),
  fog: S('Morning fog', 'fa-smog', 'Heavily obscured beyond 30 ft until midday. Navigation checks at disadvantage.', 'slow', '#c8ccd0', 'wind'),
  drizzle: S('Drizzle', 'fa-cloud-rain', 'Lightly obscured beyond 100 ft. Open flames sputter.', 'normal', '#8fa7c0', 'rain'),
  rain: S('Steady rain', 'fa-cloud-showers-heavy', 'Lightly obscured; disadvantage on Perception checks that rely on hearing. Tracks wash out.', 'slow', '#5a7da8', 'rain'),
  storm: S('Thunderstorm', 'fa-cloud-bolt', 'Heavily obscured beyond 60 ft, ranged attacks at disadvantage past normal range, no flames in the open. Shelter is wise.', 'halt', '#3344aa', 'storm', true),
  wind: S('Strong wind', 'fa-wind', 'Disadvantage on ranged weapon attacks and on Perception checks that rely on hearing. Flying is harder.', 'slow', '#a0b8c8', 'wind'),
};
const COLD = {
  crisp: S('Cold and crisp', 'fa-snowflake', 'Without cold weather gear, a CON save DC 10 each hour or gain a level of exhaustion.', 'normal', '#dff3ff'),
  grey: S('Grey and freezing', 'fa-cloud', 'As cold and crisp; ice on water and stone.', 'normal', '#c0ccd8'),
  flurries: S('Snow flurries', 'fa-snowflake', 'Lightly obscured beyond 100 ft. Fresh snow shows tracks well.', 'normal', '#e8f0ff', 'wind'),
  snow: S('Heavy snow', 'fa-snowflake', 'Heavily obscured beyond 60 ft. The ground is difficult terrain; travel at half pace.', 'slow', '#ffffff', 'wind'),
  blizzard: S('Blizzard', 'fa-icicles', 'Heavily obscured beyond 10 ft, travel is nearly impossible, extreme cold. Find shelter.', 'halt', '#aaccff', 'storm', true),
};
const DRY = {
  scorching: S('Scorching', 'fa-temperature-arrow-up', 'Extreme heat: without water, a CON save each hour (DC 5, +1 per hour) or a level of exhaustion. Heavy armour at disadvantage.', 'slow', '#ff8833'),
  hot: S('Hot and still', 'fa-sun', 'Water use doubles.', 'normal', '#ffbb55'),
  breeze: S('Dry breeze', 'fa-wind', 'No effect.', 'normal', '#ffe0a0'),
  haze: S('Dust haze', 'fa-smog', 'Lightly obscured beyond 100 ft.', 'normal', '#d8b080', 'wind'),
  duststorm: S('Sandstorm', 'fa-tornado', 'Heavily obscured beyond 10 ft, travel stops, 1d4 slashing per hour to anyone unsheltered (DC 12 CON save for half).', 'halt', '#cc8844', 'storm', true),
  coolNight: S('Cool clear night', 'fa-moon', 'Nights are cold: rest without a fire is uncomfortable.', 'normal', '#99aaff'),
};
const WET = {
  steamy: S('Hot and steamy', 'fa-temperature-high', 'Water use doubles; heavy armour tires quickly.', 'normal', '#ffcc77'),
  sunAndCloud: S('Sun and passing cloud', 'fa-cloud-sun', 'No effect.', 'normal', '#f0f0c8'),
  showers: S('Afternoon showers', 'fa-cloud-sun-rain', 'Lightly obscured in the afternoon; paths turn to mud.', 'normal', '#88b8a8', 'rain'),
  downpour: S('Downpour', 'fa-cloud-showers-heavy', 'Heavily obscured beyond 60 ft; rivers rise; travel at half pace.', 'slow', '#336688', 'rain'),
  tempest: S('Tropical storm', 'fa-hurricane', 'Gale winds and rain: as a thunderstorm, and unsecured things blow away. Travel stops.', 'halt', '#224477', 'storm', true),
};

/** climate -> season -> the ladder, mildest first. */
export const CLIMATES: Record<string, { label: string; about: string; tracks: Record<Season, WeatherState[]> }> = {
  temperate: {
    label: 'Temperate', about: 'Four real seasons: warm summers, wet autumns, snowy winters.',
    tracks: {
      spring: [MILD.clear, MILD.fair, MILD.fog, MILD.overcast, MILD.drizzle, MILD.rain, MILD.wind, MILD.storm],
      summer: [MILD.clearHot, MILD.clear, MILD.fair, MILD.overcast, MILD.drizzle, MILD.rain, MILD.storm],
      autumn: [MILD.clear, MILD.fair, MILD.overcast, MILD.fog, MILD.drizzle, MILD.wind, MILD.rain, MILD.storm],
      winter: [COLD.crisp, MILD.overcast, COLD.grey, MILD.fog, COLD.flurries, COLD.snow, COLD.blizzard],
    },
  },
  cold: {
    label: 'Cold (north, high mountains)', about: 'Short summers, long hard winters.',
    tracks: {
      spring: [COLD.crisp, MILD.fair, MILD.overcast, COLD.flurries, MILD.wind, COLD.snow, COLD.blizzard],
      summer: [MILD.clear, MILD.fair, MILD.overcast, MILD.fog, MILD.drizzle, MILD.rain, MILD.wind],
      autumn: [COLD.crisp, MILD.overcast, COLD.grey, MILD.wind, COLD.flurries, COLD.snow, COLD.blizzard],
      winter: [COLD.crisp, COLD.grey, COLD.flurries, MILD.wind, COLD.snow, COLD.blizzard],
    },
  },
  arid: {
    label: 'Arid (desert, steppe)', about: 'Hot days, cold nights, rare rain, dust.',
    tracks: {
      spring: [DRY.coolNight, DRY.breeze, DRY.hot, DRY.haze, MILD.wind, DRY.duststorm],
      summer: [DRY.breeze, DRY.hot, DRY.haze, DRY.scorching, MILD.wind, DRY.duststorm],
      autumn: [DRY.coolNight, DRY.breeze, DRY.hot, DRY.haze, MILD.drizzle, DRY.duststorm],
      winter: [DRY.coolNight, MILD.clear, DRY.breeze, MILD.overcast, MILD.drizzle, MILD.wind, DRY.duststorm],
    },
  },
  tropical: {
    label: 'Tropical (jungle, islands)', about: 'Always warm; a wet season and a dry one.',
    tracks: {
      spring: [WET.sunAndCloud, WET.steamy, WET.showers, MILD.overcast, WET.downpour, MILD.storm],
      summer: [WET.steamy, WET.showers, MILD.overcast, WET.downpour, MILD.storm, WET.tempest],
      autumn: [WET.steamy, WET.showers, WET.downpour, MILD.wind, MILD.storm, WET.tempest],
      winter: [MILD.clear, WET.sunAndCloud, WET.steamy, WET.showers, MILD.overcast, WET.downpour],
    },
  },
  coastal: {
    label: 'Coastal (sea, islands)', about: 'Mild, windy and changeable, with fog and sea storms.',
    tracks: {
      spring: [MILD.clear, MILD.fair, MILD.fog, MILD.wind, MILD.drizzle, MILD.rain, MILD.storm],
      summer: [MILD.clear, MILD.fair, MILD.fog, MILD.overcast, MILD.wind, MILD.rain, MILD.storm],
      autumn: [MILD.fair, MILD.overcast, MILD.fog, MILD.wind, MILD.rain, MILD.storm, WET.tempest],
      winter: [COLD.crisp, MILD.overcast, MILD.fog, MILD.wind, MILD.rain, COLD.flurries, MILD.storm],
    },
  },
};

/** 2d6 -> steps along the ladder. */
export const stepFor = (sum: number): number => (sum <= 2 ? -2 : sum <= 4 ? -1 : sum <= 9 ? 0 : sum <= 11 ? 1 : 2);

/** The calendar's season name if it is one we know, else from the month: the first and last eighth of the year are winter. */
export function seasonOf(calendarSeason: string | null, month: number, months: number): Season {
  const s = (calendarSeason ?? '').toLowerCase();
  if (/spring/.test(s)) return 'spring';
  if (/summer|midsummer/.test(s)) return 'summer';
  if (/autumn|fall|harvest/.test(s)) return 'autumn';
  if (/winter|midwinter/.test(s)) return 'winter';
  const f = months > 0 ? (month - 0.5) / months : 0;
  return f < 0.17 || f >= 0.92 ? 'winter' : f < 0.42 ? 'spring' : f < 0.67 ? 'summer' : 'autumn';
}
