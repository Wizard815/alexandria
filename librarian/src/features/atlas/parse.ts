// Atlas import, the reading half (docs/ATLAS_IMPORT.md). Turns what a map generator wrote into plain places, routes and
// regions. Nothing here touches the database, and no generator code is used: only its output is read.
//
//   Azgaar's Fantasy Map Generator (MIT): the full JSON export (info, settings, pack.burgs / routes / states /
//     provinces / cells, biomesData) and, best effort, the .map save file (read line by line for the same lists).
//   Watabou's city and village generator: its JSON export (GeoJSON), one settlement.
//
// Coordinates come out as percent of the picture (0 to 100), like everything on the travel map.

export type Size = 'hamlet' | 'village' | 'town' | 'city' | 'metropolis';
export type Terrain = 'road' | 'plains' | 'trail' | 'forest' | 'hills' | 'desert' | 'swamp' | 'mountains' | 'snow' | 'sea';
export type DistUnit = 'miles' | 'km';

export interface AtlasPlace {
  name: string; x: number; y: number; population: number | null; size: Size; type: string; capital: boolean; port: boolean;
  market: boolean; walls: boolean; region: string; province: string; biome: string; note: string;
}
export interface AtlasLeg { terrain: Terrain; dist: number | null }
export interface AtlasRoute {
  name: string; group: 'roads' | 'trails' | 'searoutes'; from: string; to: string; points: { x: number; y: number }[]; legs: AtlasLeg[]; dist: number | null;
}
export interface AtlasRegion { kind: 'state' | 'province'; name: string; form: string; capital: string; parent: string; places: number; population: number | null }
export interface Atlas {
  source: 'azgaar' | 'azgaar-map' | 'watabou';
  name: string;
  /** The unit the file measures in, as written ("mi", "km"...), and the scale (units per pixel). */
  unit: string; scale: number | null;
  /** Width over height of the picture the coordinates were taken from. */
  aspect: number;
  places: AtlasPlace[]; routes: AtlasRoute[]; regions: AtlasRegion[];
  warnings: string[];
}
export class AtlasError extends Error {}

const MILES_PER: Record<string, number> = { mi: 1, mile: 1, miles: 1, km: 0.621371192, kilometer: 0.621371192, kilometers: 0.621371192, lg: 3, league: 3, leagues: 3, nmi: 1.150779448, vr: 0.662924, ft: 1 / 5280, m: 0.000621371192, yd: 1 / 1760 };
const KM_PER_MILE = 1.609344;
const MAX_ROUTE_POINTS = 100;

const rec = (v: unknown): Record<string, any> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : null);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => { const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
const text = (v: unknown, max = 120) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');
const pct = (v: number, of: number) => Math.round(Math.min(100, Math.max(0, (v / of) * 100)) * 1000) / 1000;
const rn = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

export function sizeOf(pop: number | null): Size {
  if (pop == null) return 'town';
  return pop < 200 ? 'hamlet' : pop < 1500 ? 'village' : pop < 8000 ? 'town' : pop < 40000 ? 'city' : 'metropolis';
}

const DEFAULT_BIOMES = ['Marine', 'Hot desert', 'Cold desert', 'Savanna', 'Grassland', 'Tropical seasonal forest', 'Temperate deciduous forest', 'Tropical rainforest', 'Temperate rainforest', 'Taiga', 'Tundra', 'Glacier', 'Wetland'];

/** The travel terrain of a biome name. */
export function terrainOfBiome(name: string): Terrain {
  const n = name.toLowerCase();
  if (/marine|ocean|sea\b|lake/.test(n)) return 'sea';
  if (/glacier|ice|snow|tundra/.test(n)) return 'snow';
  if (/desert|dune|badland/.test(n)) return 'desert';
  if (/wetland|swamp|marsh|bog|fen/.test(n)) return 'swamp';
  if (/forest|jungle|taiga|wood/.test(n)) return 'forest';
  if (/mountain|alpine/.test(n)) return 'mountains';
  return 'plains';
}

/** Cells as the file keeps them: a list of objects, or one list per field. */
function cellReader(cells: unknown) {
  const list = Array.isArray(cells) ? cells : null;
  const cols = rec(cells);
  return (i: number, field: string): number | null => {
    if (!Number.isInteger(i) || i < 0) return null;
    if (list) return num(rec(list[i])?.[field]);
    if (cols && cols[field] != null) { const c = cols[field]; return num(Array.isArray(c) ? c[i] : (c as any)?.[i]); }
    return null;
  };
}

function polyline(points: { x: number; y: number }[]): number {
  let s = 0;
  for (let i = 1; i < points.length; i++) s += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return s;
}

interface Raw { info: Record<string, any>; settings: Record<string, any>; biomes: string[]; cells: unknown; burgs: any[]; routes: any[]; states: any[]; provinces: any[]; width: number | null; height: number | null; name: string; source: Atlas['source']; warnings: string[] }

/** Whatever a file is: Azgaar JSON, an Azgaar .map file or Watabou JSON. */
export function parseAtlas(input: string | object, o: { unit?: DistUnit; fileName?: string } = {}): Atlas {
  let data: unknown = input;
  let raw = typeof input === 'string' ? input.replace(/^﻿/, '') : '';
  if (typeof input === 'string') {
    const t = raw.trimStart();
    if (t.startsWith('{') || t.startsWith('[')) {
      try { data = JSON.parse(t); } catch { throw new AtlasError('This looks like JSON but does not parse. Was the file cut short?'); }
    } else if (/^\d+\.\d+/.test(t) && t.includes('|')) {
      return fromRaw(readMap(raw, o.fileName), o);
    } else throw new AtlasError('This is not an Azgaar JSON or .map file, or a Watabou JSON file');
  }
  const d = rec(data);
  if (!d) throw new AtlasError('This is not a map file: expected a JSON object');
  if (d.type === 'FeatureCollection' && Array.isArray(d.features)) return fromWatabou(d, o);
  const pack = rec(d.pack);
  if (!pack) throw new AtlasError('No "pack" section: export the full JSON from Azgaar (Export → JSON → Full), not a GeoJSON or a picture');
  const biomesData = rec(d.biomesData) ?? rec(d.biomes);
  const names = arr(biomesData?.name).map((n) => text(n, 60));
  const info = rec(d.info) ?? {};
  const settings = rec(d.settings) ?? {};
  const name = text(info.mapName, 120) || text(d.mapName, 120) || fileTitle(o.fileName);
  return fromRaw({
    info, settings, biomes: names.length ? names : DEFAULT_BIOMES, cells: pack.cells, burgs: arr(pack.burgs), routes: arr(pack.routes),
    states: arr(pack.states), provinces: arr(pack.provinces), width: num(info.width) ?? num(settings.graphWidth), height: num(info.height) ?? num(settings.graphHeight),
    name, source: 'azgaar', warnings: [],
  }, o);
}

const fileTitle = (f?: string) => text((f ?? '').replace(/^.*[\\/]/, '').replace(/\.(json|map|geojson)$/i, '').replace(/[_-]+/g, ' '), 120);

/** The .map save file: lines of text, most of them a JSON list. Burgs, states, provinces and routes are found by shape. */
function readMap(raw: string, fileName?: string): Raw {
  const lines = raw.split(/\r?\n/);
  const head = (lines[0] ?? '').split('|');
  const set = (lines[1] ?? '').split('|');
  const warnings = ['A .map file has no biome per cell, so trails are plain trails. Export the full JSON for terrain from biomes.'];
  let burgs: any[] = []; let states: any[] = []; let provinces: any[] = []; let routes: any[] = [];
  for (const line of lines.slice(2)) {
    const t = line.trim();
    if (!t.startsWith('[{') && !t.startsWith('[0') && !t.startsWith('[null') && !t.startsWith('[[')) continue;
    if (t.length < 2) continue;
    let v: any; try { v = JSON.parse(t); } catch { continue; }
    if (!Array.isArray(v)) continue;
    const any = (f: (x: Record<string, any>) => boolean) => v.some((x) => { const o = rec(x); return !!o && f(o); });
    if (any((f) => 'cell' in f && 'population' in f && 'name' in f)) burgs = v;
    else if (any((f) => 'points' in f && 'group' in f)) routes = v;
    else if (any((f) => ('capital' in f && 'diplomacy' in f) || ('form' in f && 'formName' in f))) states = v;
    else if (any((f) => 'state' in f && 'fullName' in f && 'center' in f)) provinces = v;
  }
  if (!burgs.length) throw new AtlasError('No burgs found in this .map file. Export the full JSON from Azgaar instead.');
  return {
    info: {}, settings: { distanceUnit: set[0], distanceScale: set[1], populationRate: set[12], urbanization: set[13] }, biomes: DEFAULT_BIOMES, cells: null,
    burgs, routes, states, provinces, width: num(head[3]), height: num(head[4]), name: fileTitle(fileName) || 'Azgaar map', source: 'azgaar-map', warnings,
  };
}

function fromRaw(r: Raw, o: { unit?: DistUnit }): Atlas {
  const warnings = [...r.warnings];
  const worldUnit: DistUnit = o.unit === 'km' ? 'km' : 'miles';
  const unitWord = text(r.settings.distanceUnit, 20);
  const scale = num(r.settings.distanceScale);
  const perMile = MILES_PER[unitWord.toLowerCase().replace(/\.$/, '')];
  if (scale == null) warnings.push('No distance scale in this file: routes have no distances until you set a map scale on the Map page.');
  else if (!perMile) warnings.push(`Unknown distance unit "${unitWord}": distances are read as ${worldUnit}.`);
  // One pixel in the world's unit.
  const perPx = scale == null ? null : (scale * (perMile ?? (worldUnit === 'km' ? 1 / KM_PER_MILE : 1))) * (worldUnit === 'km' ? KM_PER_MILE : 1);

  const burgsAll = r.burgs.map((b, i) => ({ b: rec(b), i })).filter((e) => e.b && !e.b.removed && text(e.b.name) && num(e.b.x) != null && num(e.b.y) != null);
  const pts = [...burgsAll.map((e) => [num(e.b!.x)!, num(e.b!.y)!]), ...r.routes.flatMap((rt) => arr(rt?.points).map((p) => [num(p?.[0]) ?? 0, num(p?.[1]) ?? 0]))];
  let width = r.width; let height = r.height;
  if (!(width! > 0) || !(height! > 0)) {
    width = Math.max(1, ...pts.map((p) => p[0])) * 1.05; height = Math.max(1, ...pts.map((p) => p[1])) * 1.05;
    warnings.push('The file does not say how big the map is, so places are spread over the area they cover.');
  }
  const W = width!; const H = height!;
  const cell = cellReader(r.cells);
  const rate = num(r.settings.populationRate) ?? 1000;
  const urban = num(r.settings.urbanization) ?? 1;

  const stateName = new Map<number, { name: string; form: string; capital: number | null }>();
  r.states.forEach((s, i) => { const v = rec(s); if (v && i > 0 && !v.removed && text(v.fullName || v.name)) stateName.set(i, { name: text(v.fullName || v.name), form: text(v.formName || v.form, 40), capital: num(v.capital) }); });
  const provName = new Map<number, { name: string; state: number | null; form: string }>();
  r.provinces.forEach((p, i) => { const v = rec(p); if (v && i > 0 && !v.removed && text(v.fullName || v.name)) provName.set(i, { name: text(v.fullName || v.name), state: num(v.state), form: text(v.formName || v.form, 40) }); });
  const provOfCell = (c: number | null) => (c == null ? null : cell(c, 'province'));

  const names = new Set<string>();
  const byCell = new Map<number, string>();
  const places: AtlasPlace[] = [];
  const burgPos: { name: string; x: number; y: number }[] = [];
  for (const { b, i } of burgsAll) {
    const bb = b!;
    let name = text(bb.name);
    if (names.has(name.toLowerCase())) name = `${name} (${i})`;
    names.add(name.toLowerCase());
    const c = num(bb.cell);
    const pop = num(bb.population) == null ? null : Math.max(1, Math.round(num(bb.population)! * rate * urban));
    const st = stateName.get(num(bb.state) ?? -1);
    const pv = provName.get(provOfCell(c) ?? -1);
    const biome = c == null ? '' : r.biomes[cell(c, 'biome') ?? -1] ?? '';
    const type = text(bb.type, 30);
    const p: AtlasPlace = {
      name, x: pct(num(bb.x)!, W), y: pct(num(bb.y)!, H), population: pop, size: sizeOf(pop), type, capital: !!num(bb.capital), port: !!num(bb.port),
      market: !!num(bb.plaza), walls: !!num(bb.walls), region: st?.name ?? '', province: pv?.name ?? '', biome, note: '',
    };
    p.note = [p.capital ? 'Capital' : p.size[0].toUpperCase() + p.size.slice(1), pop != null ? `population about ${pop.toLocaleString('en-US')}` : '', type && type !== 'Generic' ? `${type.toLowerCase()} settlement` : '',
      p.port ? 'port' : '', p.walls ? 'walled' : '', p.market ? 'has a market' : '', p.region ? `in ${p.region}` : '', p.province ? `(${p.province})` : '', biome ? `${biome.toLowerCase()} land` : '']
      .filter(Boolean).join(', ').slice(0, 400);
    places.push(p);
    if (c != null) byCell.set(c, name);
    burgPos.push({ name, x: num(bb.x)!, y: num(bb.y)! });
  }
  if (!places.length) warnings.push('No burgs (towns) in this file.');

  const nearest = (x: number, y: number, cellId: number | null): string => {
    if (cellId != null && byCell.has(cellId)) return byCell.get(cellId)!;
    let best = ''; let bd = Infinity;
    for (const b of burgPos) { const d = Math.hypot(b.x - x, b.y - y); if (d < bd) { bd = d; best = b.name; } }
    return bd <= Math.max(8, W / 150) ? best : '';
  };

  const routes: AtlasRoute[] = [];
  const rnames = new Set<string>();
  const GROUP_WORD = { roads: 'Road', trails: 'Trail', searoutes: 'Sea route' } as const;
  let skipped = 0;
  for (const [i, rtRaw] of r.routes.entries()) {
    const rt = rec(rtRaw);
    if (!rt) continue;
    const g = text(rt.group, 20).toLowerCase();
    const group: AtlasRoute['group'] = g.startsWith('sea') ? 'searoutes' : g.startsWith('trail') ? 'trails' : g.startsWith('road') ? 'roads' : 'trails';
    const raw3 = arr(rt.points).map((p) => ({ x: num(p?.[0]), y: num(p?.[1]), c: num(p?.[2]) })).filter((p) => p.x != null && p.y != null) as { x: number; y: number; c: number | null }[];
    if (raw3.length < 2) { skipped++; continue; }
    // A long path is thinned to at most MAX_ROUTE_POINTS bends; every leg keeps the length of the stretch it replaces.
    const keep = raw3.length <= MAX_ROUTE_POINTS ? raw3.map((_, k) => k) : Array.from({ length: MAX_ROUTE_POINTS }, (_, k) => Math.round((k * (raw3.length - 1)) / (MAX_ROUTE_POINTS - 1)));
    const legs: AtlasLeg[] = []; const out: { x: number; y: number }[] = [];
    let total = 0;
    const terrainAt = (k: number): Terrain => {
      if (group === 'roads') return 'road';
      if (group === 'searoutes') return 'sea';
      const c = raw3[k].c;
      if (c == null) return 'trail';
      const h = cell(c, 'h');
      if (h != null && h >= 70) return 'mountains';
      if (h != null && h >= 58) return 'hills';
      const biome = r.biomes[cell(c, 'biome') ?? -1];
      const t = biome ? terrainOfBiome(biome) : 'plains';
      return t === 'plains' || t === 'sea' ? 'trail' : t;
    };
    for (let k = 0; k < keep.length; k++) {
      const p = raw3[keep[k]];
      out.push({ x: pct(p.x, W), y: pct(p.y, H) });
      if (k === 0) continue;
      const seg = raw3.slice(keep[k - 1], keep[k] + 1);
      const px = polyline(seg);
      const d = perPx == null ? null : rn(px * perPx);
      if (d != null) total += d;
      legs.push({ terrain: terrainAt(Math.ceil((keep[k - 1] + keep[k]) / 2)), dist: d });
    }
    const a = nearest(raw3[0].x, raw3[0].y, raw3[0].c);
    const z = nearest(raw3[raw3.length - 1].x, raw3[raw3.length - 1].y, raw3[raw3.length - 1].c);
    let name = a && z && a !== z ? `${GROUP_WORD[group]}: ${a} to ${z}` : a || z ? `${GROUP_WORD[group]} from ${a || z}` : `${GROUP_WORD[group]} ${num(rt.i) ?? i}`;
    if (rnames.has(name.toLowerCase())) name = `${name} (${num(rt.i) ?? i})`;
    rnames.add(name.toLowerCase());
    routes.push({ name, group, from: a, to: z, points: out, legs, dist: perPx == null ? null : rn(total) });
  }
  if (skipped) warnings.push(`${skipped} route${skipped === 1 ? ' has' : 's have'} fewer than two points and ${skipped === 1 ? 'was' : 'were'} left out.`);
  if (!r.routes.length) warnings.push('No routes in this file (pack.routes). Newer Azgaar versions write them; roads of an older file cannot be read.');

  const regions: AtlasRegion[] = [];
  const count = (key: 'region' | 'province', name: string) => places.filter((p) => p[key] === name);
  for (const [, s] of stateName) {
    const inState = count('region', s.name);
    const cap = s.capital != null ? text(rec(r.burgs[s.capital])?.name) : '';
    regions.push({ kind: 'state', name: s.name, form: s.form, capital: cap, parent: '', places: inState.length, population: inState.reduce((a, p) => a + (p.population ?? 0), 0) || null });
  }
  for (const [, p] of provName) {
    const inProv = count('province', p.name);
    regions.push({ kind: 'province', name: p.name, form: p.form, capital: '', parent: stateName.get(p.state ?? -1)?.name ?? '', places: inProv.length, population: inProv.reduce((a, q) => a + (q.population ?? 0), 0) || null });
  }

  return { source: r.source, name: r.name || 'Azgaar map', unit: unitWord, scale, aspect: rn(W / H, 4), places, routes, regions, warnings };
}

// ---- Watabou ----

/** A Watabou city or village JSON (GeoJSON): one settlement, with nothing to say where on a world map it stands. */
function fromWatabou(d: Record<string, any>, o: { fileName?: string }): Atlas {
  const features = arr(d.features).map(rec).filter(Boolean) as Record<string, any>[];
  const values = features.find((f) => f.id === 'values') ?? {};
  const props = { ...rec(d.properties), ...rec(values.properties), ...values };
  const byId = (id: string) => features.find((f) => f.id === id);
  const members = (id: string) => arr(byId(id)?.geometries ?? byId(id)?.coordinates ?? rec(byId(id)?.geometry)?.geometries ?? rec(byId(id)?.geometry)?.coordinates);
  const buildings = members('buildings').length;
  const squares = members('squares').length;
  const walls = !!byId('walls');
  const gates = members('gates').length;
  const towers = members('towers').length;
  const roads = members('roads').length;
  const declared = num(props.population) ?? num(props.pop);
  const pop = declared ?? (buildings ? buildings * 12 : null);
  const name = text(props.name) || text(props.title) || text(d.name) || fileTitle(o.fileName) || 'Watabou settlement';
  const size = sizeOf(pop);
  const market = squares > 0;
  const warnings: string[] = [];
  if (declared == null) warnings.push(pop == null ? 'The file has no population and no buildings to count.' : `No population in the file: about ${pop.toLocaleString('en-US')}, a dozen people for each of ${buildings} buildings.`);
  warnings.push('A Watabou file says nothing about where the settlement stands: it is put in the middle of the map. Drag it to its place on the Map page.');
  const note = [size[0].toUpperCase() + size.slice(1), pop != null ? `population about ${pop.toLocaleString('en-US')}` : '', walls ? `walled${towers ? `, ${towers} towers` : ''}${gates ? `, ${gates} gates` : ''}` : '',
    market ? `${squares} market square${squares === 1 ? '' : 's'}` : '', buildings ? `${buildings} buildings` : '', roads ? 'streets and roads mapped' : ''].filter(Boolean).join(', ');
  return {
    source: 'watabou', name, unit: '', scale: null, aspect: 1.6, routes: [], regions: [], warnings,
    places: [{ name, x: 50, y: 50, population: pop, size, type: '', capital: false, port: false, market, walls, region: '', province: '', biome: '', note: note.slice(0, 400) }],
  };
}
