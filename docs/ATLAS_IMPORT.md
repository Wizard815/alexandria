# Atlas import

Bring a fantasy map made elsewhere into Travel. GM only. Code:
`librarian/src/features/atlas/` (a plugin of [Party travel](TRAVEL.md)),
`web/src/features/atlas/`. Turn it on under **Mods** (house rule *Atlas
import*, `mods/atlas-import.alxmod.json`); the **Atlas import** page is in the
World group of the GM menu.

Only the files the generators write are read. No generator code is bundled.

## What it reads

| File | From | Notes |
|---|---|---|
| Full JSON export | [Azgaar's Fantasy Map Generator](https://github.com/Azgaar/Fantasy-Map-Generator) (MIT): Export → JSON | Best: has the biome of every cell. |
| `.map` save file | the same | Best effort. Burgs, routes and states are found by the shape of the file's lines. There is no biome per cell, so trails are plain trails. |
| JSON export | Watabou's city or village generator | One settlement. |

From Azgaar's JSON: `pack.burgs`, `pack.routes`, `pack.states`,
`pack.provinces`, `pack.cells` (`biome`, `h`, `province`), `biomesData`,
`info.mapName`, `info.width` and `info.height`, and `settings.distanceScale`,
`distanceUnit`, `populationRate` and `urbanization`.

## What it makes

| In the file | In Alexandria |
|---|---|
| A burg (town) | A **place** on the Map: a point of interest of kind *settlement*, with size, population, state, province and biome in its note. Hidden from players until you reveal it. |
| A burg with a market (`plaza`) | A **shop place** (a Shops location, see [SHOPS.md](SHOPS.md)) of the same name and size; the party arriving at a Travel place of that name opens its shops. |
| A road, trail or sea route | A **route** with the bends of the path, a distance per leg and a terrain per leg. A GM-only draft until you put it to the party. Named "Road: Brindle to Oskar" from the towns at its ends. |
| A state or province | A **region**, listed on the Atlas page with its capital, its state and how many places are in it. A place's note names its region. |
| Watabou settlement | One place (and a shop place if it has a market square), in the middle of the map: drag it where it belongs. |

Population is the burg's value times `populationRate` and `urbanization`.
Size: under 200 people a hamlet, under 1,500 a village, under 8,000 a town,
under 40,000 a city, more a metropolis.

**Distances** are the pixel length of the path times `distanceScale`, in
`distanceUnit` (miles, km, leagues and a few others), converted to the world's
travel unit (World settings → Travel). The distance is stored on every leg, so
routes work without setting a scale on the Map page. A file with no scale gives
routes with no distance (set the Ruler scale on the Map page to get them).

**Terrain**: a road is *road*, a sea route is *sea*. A trail takes its terrain
from the land under each stretch: height 70 and up is mountains, 58 and up is
hills, otherwise the biome (forests and taiga forest, deserts desert, wetland
swamp, tundra and glacier snow, the rest a plain *trail*). Terrain sets how
long a leg takes; see [TRAVEL.md](TRAVEL.md).

## Use

1. Atlas import → choose the file → **Preview**. It lists what would be made
   and what exists already, and warns about anything odd. Nothing changes.
2. Pick options if you want less: places, routes, sea routes, regions, shop
   places, a smallest town size, the map the places sit on (`world` is the Map
   page's world map), show places to players now, put routes to the party now.
3. **Import**.

Importing again, or importing a second file that shares towns with the first,
is safe: a place, route, region or shop place whose name (ignoring case and
punctuation) already exists is skipped and shown as such.

Over HTTP (GM only): `POST /api/worlds/:world/atlas/preview` and
`/atlas/import`, the file as the body with `Content-Type: text/plain` (up to
64 MB) and options in the query (`mapId`, `places`, `routes`, `regions`,
`shops`, `seaRoutes`, `reveal`, `routeVisibility=party`, `minPopulation`,
`filename`); or a small JSON body `{ "file": "<text>" }` / `{ "data": {...},
"options": {...} }`. `GET /atlas` lists earlier imports and the regions.

## What goes wrong

- **"Atlas import is off in this world"** (409): turn on the house rule.
- **"No pack section"**: that is not the full JSON. In Azgaar use Export →
  JSON → Full, not GeoJSON or a picture.
- **Routes have no distance**: the file has no `distanceScale`.
- **The places sit in the wrong spot on your map picture**: positions are a
  share of the map's width and height. Use the same picture Azgaar drew (export
  it as PNG and add it as the world map), or the places will be off.
- **A world holds at most 500 places** (the Travel limit): the smallest towns are
  left out, and the preview says how many.
- **No routes from an old file**: older Azgaar versions keep roads in the cells
  and write no `pack.routes`; export again from a current version.
- **Players cannot see anything**: that is on purpose. Reveal places on the Map
  page, or import with "Show the new places to players now".
