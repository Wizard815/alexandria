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
- **Trips (travel plans)**: a trip from one place to another, for now or for
  later. Keep as many as you like; one is the active trip. Routes are proposed
  for a trip, and the approved one becomes its route.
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
| `travelHoursPerDay` | 8 | Hours on the road that make a day's travel (for "Time passes"). |

Terrain speeds by default: road and plains 1, trail 1.25, forest, hills and
desert 1.5, swamp, mountains and snow 2, river upstream 1.5, river downstream
0.75, open sea 0.5.

## Play

- **Plan a trip.** Travel → Add → 🗺 **Trip plan**: from, to, and why. Players
  can plan too (when `travelPlayersPropose` is on), so the party can think
  about a trip for later without anyone moving. Open the trip and press
  🧭 **Propose a route**: the Map opens with that trip picked.
- **A trip's route.** When a route for a trip wins its vote (or the GM picks
  **Choose for this trip**), it becomes the trip's route. Nobody moves yet.
- **Make active.** The GM makes one trip active. The party marker goes to the
  start of its route (or where they paused on it). **Travel a day** sets out.
  Making another trip active pauses this one; it keeps how far they got, and
  making it active again picks up there (the log says "Back on the road").
- **Swap direction.** ⇄ on a trip trades from and to and walks every route of
  it the other way: rivers flip (upstream becomes downstream). Under way, the
  party stays on the same spot; the distance left becomes the distance done.
- **Move the marker.** GM: on the Map, with **Select**, drag the 🛡 marker.
  Only the marker moves; the place name and the route stay (the next Travel a
  day puts them back on the route). The 🛡 **Party** tool still puts the party
  somewhere new (and leaves the route).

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

## Pace and time passing

On the Travel page (GM), **Pace and time**:

- **Pace**: Slow, Normal or Fast (the 5e numbers), or your own distance a day.
  The same as World settings → Travel, one tap away.
- **Time passes**: how many hours pass, and how many of them were on the road.
  The world clock moves the whole time once. The party moves along its route
  as far as those hours take them: `travelHoursPerDay` hours (8) is a day's
  travel at the pace. Six hours with four on the road at 24 miles a day moves
  them 12 miles.

On the Map the 🛡 marker walks along the route's bends to its new spot.

## Zone triggers

A point of interest can start something when the party comes into its reach
(Travel a day, Time passes, the Party tool or dragging the marker):

- **A story event**: its own story event, or a random one that fits its place.
- **A check**: a saving throw, a skill check, a group check or a passive score
  (no roll), with the ability or skill and the DC. It goes out as a quick
  event, so players roll on their usual prompt and you resolve it as always.
- **Who**: the whole party, one player at random, some players at random, or
  the players you pick.
- **When**: right away, or **Ask me first** (it waits under "The party came
  near" on the Travel page with Run and Skip).
- **Only the first time** (on by default). Changing the trigger, or **Arm
  again**, lets it go off again. **⚡ Run now** sends it wherever the party is.

What goes wrong: a random story event needs at least one event that fits the
place; when none does, the trigger says it could not send.

## The party on LegendKeeper

For a map that came from a LegendKeeper source with an API key: Map → 🛡
**Party** → **Show the party on LegendKeeper**. Alexandria makes a shield pin
"The party" on that LegendKeeper map (or uses a pin you name by id).

- When the party marker moves in Alexandria on that map (Travel a day, the
  Party tool, a drag, an accepted arrival), the pin moves in LegendKeeper.
  Calls are at least 0.6 s apart; the last spot wins.
- When someone drags the pin in LegendKeeper, **Pull from LegendKeeper** (on
  the Map's Party tool and the Travel page) moves the party marker there. The
  GM opening Travel also checks, at most once a minute. Only the marker moves.
- What goes wrong: the API key must be allowed to edit maps, and LegendKeeper
  API keys need the project owner on a paid plan. A legacy tiled map has no
  image bounds, so it cannot be linked. The last error shows under the
  Party tool.

## Minerva

Minerva has tools for all of it: `travel_where`, `travel_overview`,
`travel_around` (nearby POIs, the terrain, which story events fit),
`travel_log_add`, `travel_move_party`, `travel_day`, `poi_list`, `poi_add`,
`poi_update` and `poi_reveal`. On the Travel page, **Minerva: make POIs**
drafts a few along the route (or around the party) from a short ask; keep the
ones you like. Without a chat model it uses built-in lists per terrain.

"Where the party is" is kept on the session cache shelves (Minerva's and every
Squire's), so every assistant knows it without asking.

## Importing a map

Towns, roads and states from Azgaar's Fantasy Map Generator and Watabou's city generator come in as places, routes with
distances and terrain, regions and shop places: see [ATLAS_IMPORT.md](ATLAS_IMPORT.md).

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
