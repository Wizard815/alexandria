# Weather and Sky

An addon (`weather-sky`) that gives the world weather that changes day by day on the world clock. Open it from
**Weather** in the menu; the weather where the party is also sits in the top bar.

## How the weather changes

Each **region** has a climate: temperate, cold, arid, tropical or coastal. Each climate has a **ladder** per
season, from the mildest weather to the worst (summer in a temperate land runs from "Clear and hot" to
"Thunderstorm"). Every new day on the world clock, each region's weather walks its ladder with 2d6:

| 2d6 | Change |
| --- | --- |
| 2 | two steps milder |
| 3-4 | one step milder |
| 5-9 | the same as yesterday |
| 10-11 | one step worse |
| 12 | two steps worse |

So a storm usually builds over a few days and clears the same way. When the season changes, the weather keeps
about the same place on the new season's ladder. A jump of many days rolls at most seven of them.

The season comes from the world calendar's season names when it has them, and otherwise from the month.

## What it does

Each weather says what it does at the table in 5e terms (light or heavy obscurement, disadvantage on some
checks, exhaustion saves in extreme heat or cold) and what it does to travel: as usual, half pace, or stop and
find shelter. Severe weather (storms, blizzards, sandstorms) is marked.

About one day in six brings an **omen**, rolled on the **Omen** table from Random tables (when the world has it;
edit that table to make the omens your own).

## Regions and the party

The world starts with one region, **Everywhere**. Add regions with a climate and the place names in them, as
**Party travel** names places. When the party is at one of those places, that region's weather is theirs.

## GM controls

- **Lock**: the region keeps today's weather until you unlock it.
- **Milder / Worse**: one step along the ladder.
- Tap any weather on the ladder to set it.
- **Re-roll today**: rolls today again from yesterday's weather.
- **Play ... ambience**: starts the matching ambience layer (rain, wind, storm) on the sound board.
- **Past days** shows the last 30 days (the GM also sees the 2d6 roll).

## Lights

Two cues under **Lights → Event hooks → From other addons**: the weather changes where the party is (it
flashes in the weather's own colour, or runs a scene), and severe weather where the party is.

## Assistants and other addons

`get_weather` (everyone) and `set_weather` (GM). For code: `weatherNow(db, worldId, regionId?)` returns today's
weather, and `setWeatherDriver(fn)` lets another addon, such as the Auto-Life world sim, choose the weather
instead of the dice (return a label from the region's ladder, or null to roll).
