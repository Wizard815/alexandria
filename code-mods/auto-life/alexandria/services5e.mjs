// The 5e table layer's services: what hired hands, food and lodging cost in a town of the living world. Pure functions
// over the sidecar's market answer (GET /w/<id>/market, server/life_service.gd) and one data file of SRD 5.1 prices
// (data/srd51-services.json, made by tools/make_srd_services.mjs). No rules text is copied here.
//
// What is the SRD and what is the kit's own guess:
//   SRD   the prices: a laborer's half day, a skilled artisan's day, a night in a poor inn, rations, animal feed and
//         stabling. Only what Alexandria's SRD 5.1 module holds; it has no Services or Food, Drink and Lodging table, so
//         messengers, tolls, passage and coach cabs are not priced (data file: `missing`).
//   kit   the town factor: how dear a service is there. Hired hands follow the town's wages when the market answer
//         carries a labour signal, else its price level; food and lodging follow the town's food goods (their
//         geometric mean against the same goods elsewhere, as shopList does), else its price level. Clamped 0.5..3.
//         The Game Master can change which goods count per world (settings.service_goods).
import { readFileSync } from 'node:fs';

export const SERVICES = JSON.parse(readFileSync(new URL('./data/srd51-services.json', import.meta.url), 'utf8'));
export const CREDIT = [...SERVICES.attribution];
export const FROM_NOTE = 'SRD 5.1 price; the town factor is the kit\'s estimate';

/** Which of a market's goods a kind of service follows (a word in a good's id is enough: "grain_sack" counts as grain).
 *  Hired hands follow no goods: their factor is the town's wages, else its price level. */
export const SERVICE_GOODS = {
  food: ['food', 'grain', 'bread', 'flour', 'fish', 'meat', 'cheese', 'ale', 'beer', 'wine'],
  lodging: ['food', 'grain', 'bread', 'flour', 'fish', 'meat', 'cheese', 'ale', 'beer', 'wine'],
  feed: ['grain', 'hay', 'fodder', 'oats', 'food'],
  stabling: ['hay', 'fodder', 'grain', 'oats', 'horse'],
};
const HIRED = new Set(['skilled', 'untrained']);
/** The fields a market answer may carry for the town's wages (1 = as dear as elsewhere). The sidecar's market route
 *  does not return one yet; a world or a later sidecar that does is used first. */
export const LABOUR_FIELDS = ['wage_relative', 'wages_relative', 'labour_relative', 'labor_relative', 'wages', 'labour', 'labor'];

const KINDS = {
  services: (r) => HIRED.has(r.kind), hireling: (r) => HIRED.has(r.kind),
  food_lodging: (r) => !HIRED.has(r.kind),
};
const clamp = (f) => Math.max(0.5, Math.min(3, f));
const round = (x) => Math.round(x * 100) / 100;
const levelOf = (market) => Number(market?.relative ?? market?.index ?? 1) || 1;

/** A kind of service's factor in a town, and what drove it. */
export function factorOf(kind, market, settings = {}) {
  const level = levelOf(market);
  if (HIRED.has(kind)) {
    for (const k of LABOUR_FIELDS) {
      const v = Number(market?.[k]);
      if (typeof market?.[k] === 'number' && v > 0) return { f: v, by: `the town's wages (${k})` };
    }
    return { f: level, by: 'the town\'s price level (no wage signal in the market)' };
  }
  const goods = market?.goods_relative ?? market?.goods ?? {};
  const words = { ...SERVICE_GOODS, ...(settings.service_goods ?? {}) }[kind] ?? [];
  const hit = Object.entries(goods).filter(([g, ratio]) => ratio > 0 && words.some((w) => g.includes(w)));
  if (!hit.length) return { f: level, by: 'the town\'s price level' };
  return { f: Math.exp(hit.reduce((s, [, r]) => s + Math.log(r), 0) / hit.length), by: hit.map(([g]) => g).join(', ') };
}

/** The SRD's services, food and lodging at a town's prices: SRD gp times the town factor of the row's kind.
 *  kind: '' (all), 'services' or 'hireling' (hired hands), 'food_lodging', or one row kind (skilled, untrained, food,
 *  lodging, feed, stabling). */
export function servicesList(market, settings = {}, { kind = '' } = {}) {
  const level = levelOf(market);
  const keep = !kind ? () => true : KINDS[kind] ?? ((r) => r.kind === kind);
  const factors = {};
  const rows = [];
  for (const [table, list] of [['services', SERVICES.services], ['food_lodging', SERVICES.food_lodging]]) {
    for (const r of list) {
      if (!keep(r)) continue;
      const c = (factors[r.kind] ??= factorOf(r.kind, market, settings));
      const f = clamp(c.f);
      rows.push({ id: r.id, name: r.name, table, kind: r.kind, unit: r.unit, srd_gp: r.gp, gp: round(r.gp * f), factor: round(f), by: c.by,
        dear: f >= 1.5 ? 'scarce here' : f <= 0.75 ? 'cheap here' : '', source: r.source, from_note: FROM_NOTE });
    }
  }
  return { place: market?.place ?? '', level,
    factors: Object.fromEntries(Object.entries(factors).map(([k, v]) => [k, { factor: round(clamp(v.f)), by: v.by }])),
    rows, missing: [...SERVICES.missing], credit: CREDIT };
}

/** What hiring `count` hands for `days` costs in a town. A skilled hand is the SRD's skilled artisan's day; an
 *  untrained one is two of the SRD's laborer's half days. */
export function hireQuote({ skilled = false, count = 1, days = 1, market = null, settings = {} } = {}) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const d = Math.max(0, Number(days) || 0);
  const row = servicesList(market, settings, { kind: skilled ? 'skilled' : 'untrained' }).rows[0];
  if (!row) return { error: 'no SRD price for that hireling in the data file' };
  const per = row.unit === 'half a day' ? 2 : 1;
  const srdDay = round(row.srd_gp * per);
  const hereDay = round(row.srd_gp * row.factor * per);
  return {
    skilled: !!skilled, hirelings: n, days: d, srd_gp_per_day: srdDay, factor: row.factor, by: row.by, gp_per_day: hereDay,
    total_gp: round(hereDay * n * d),
    breakdown: [
      `${row.name}: ${row.srd_gp} gp ${row.unit}${per === 2 ? ', twice a day' : ''} = ${srdDay} gp a day (SRD 5.1)`,
      `times ${row.factor} for this town (${row.by}) = ${hereDay} gp a day`,
      `times ${n} hireling${n === 1 ? '' : 's'} times ${d} day${d === 1 ? '' : 's'} = ${round(hereDay * n * d)} gp`,
    ],
    source: row.source, from_note: FROM_NOTE,
  };
}
