# Party travel

Where the party is right now, the road they are on, and what they find along
the way. Travel ties the Map, the world clock, the session log and the
assistants together.

- **Where the party is**: a place (a name, and a library page if there is one)
  and a spot on a map, shown as a 🛡 marker on the Map page, on the GM's Table
  and on the player home page.
- **Routes with terrain**: a route is drawn point by point, so it can follow a
  road, bend round mountains or go up a river. Every leg has a terrain, and
  terrain changes how long the leg takes.
- **Proposed routes**: anyone may propose a route; it becomes the party's route
  when the GM approves it or enough players vote yes.
- **The travel log**: the GM and players write in it during a session. It goes
  into the session notes and recap, and into the assistants' session cache.
- **Points of interest (POIs)**: optional spots with a reach. They can be
  hidden until found, hold the party up, change which story events fit there,
  and carry a story event to run. Make them by hand or let Minerva make some.

## Set up

1. **Map scale.** On the Map page, pick the **Ruler**, measure something you
   know and type how far it really is (Set scale). Distances and days come from
   this scale. Without one a leg has no distance, so **Travel a day** cannot
   move the party.
2. **World settings → Travel.**

| Setting | Default | What it does |
|---|---|---|
| `travelOn` | on | Players see where the party is, routes and the log. |
| `travelUnit` | miles | Miles or km. A map scale set in the other unit is converted. |
| `travelPace` | normal | 5e pace: slow 18, normal 24, fast 30 miles a day (30, 40, 50 km). |
| `travelPerDay` | none | A day's travel of your own, in the world's unit (wins over the pace). |
| `travelTerrain` | 5e-ish | How many times longer a mile of each terrain takes than a mile of road. |
| `travelApprove` | majority | When a proposal becomes the route: `gm` (only the GM), `any` (one yes), `majority`, `all`. |
| `travelPlayersPropose` | on | Players may draw and propose routes. |
| `travelPlayerLog` | review | Players' arrivals and camps: `review` (the GM accepts first), `free`, `off`. |
| `travelAdvanceClock` | on | Travel a day moves the world clock a day. |

Terrain speeds by default: road and plains 1, trail 1.25, forest, hills and
desert 1.5, swamp, mountains and snow 2, river upstream 1.5, river downstream
0.75, open sea 0.5.

## Play

- **Draw a route.** Map → 🧭 **Travel**. Pick the terrain, click the next
  bend, change the terrain when the land changes, double-click (or Enter) at
  the end. Name it and say where it goes (a library page helps shops and
  Minerva). A player's route goes to the party; the GM can put it to the
  party, travel it at once, or keep it as a GM-only draft.
- **Vote.** Players press 👍 or 👎 on the Travel page or on the route on the
  map. A player's own proposal counts as their yes. When most players say no,
  it is turned down.
- **Travel a day.** The party moves one day along the route (Half a day for
  shorter hops), the world clock moves, and the log says how far and through
  what. A delay from a POI eats travel time first. At the end of the route the
  party arrives at its destination.
- **POIs.** Map → ✦ **POI** (GM). When a day's travel passes within a POI's
  reach, it is logged: for the party if they can see it, for the GM only if it
  is hidden. Press **The party found it** to show it to players. **Run a story
  event here** sends its story event (or a random one that fits its place) to
  the party.
- **Put the party somewhere.** Map → 🛡 **Party** (GM), or a log entry
  "We arrived" / "We camped" with a place. Moving the party by hand leaves the
  route they were on.

## Minerva

Minerva has tools for all of it: `travel_where`, `travel_overview`,
`travel_around` (nearby POIs, the terrain, which story events fit),
`travel_log_add`, `travel_move_party`, `travel_day`, `poi_list`, `poi_add`,
`poi_update` and `poi_reveal`. On the Travel page, **Minerva: make POIs**
drafts a few along the route (or around the party) from a short ask; keep the
ones you like. Without a chat model it uses built-in lists per terrain.

"Where the party is" is kept on the session cache shelves (Minerva's and every
Squire's), so every assistant knows it without asking.

## For other features

`partyWhere(db, worldId)` in `librarian/src/features/travel/store.ts` gives the
current place label and page, the map spot and the route id.

**Shops open where the party is.** When the party's place changes (arrived,
camped, moved by the GM, set out on a route), travel calls the shops'
`arriveAt` (docs/SHOPS.md, "Where the party is"): a town linked to the place's
library page, or else named like the place, opens its shops; a place with no
town (open country, a camp) or setting out on a route leaves the old town.
`GET /api/worlds/:world/travel/where` gives the same to any client.

## What goes wrong

- **"This route has no distance yet"**: no map scale for that map picture.
  The scale belongs to the picture the route was drawn on; set it with the
  Ruler while that picture is showing.
- **A player's arrival did nothing**: with `travelPlayerLog: review` it waits
  under "Waiting for you" on the GM's Travel page.
- **A vote never passes**: with `travelApprove: gm` only the GM approves.
