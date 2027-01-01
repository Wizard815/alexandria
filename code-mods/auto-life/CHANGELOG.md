# Changelog

Versions are this repo's tags (`v0.6.0`); Alexandria's Admin → Code mods checks them for updates.

## 0.9.0 (unreleased, on Alexandria's `autolife` branch)

- Engine repinned to auto-life main ec24271 (paths at scale).
- Table view: the engine's danger (`danger_at`, `road_danger`, `region_danger`) on threats, lairs, legs and trips; a
  band's spot along its road (`t`, `point`); `rough` for places in far regions under distance detail; the route's season.
- Fix: `threats` around a place read `within()` as place ids; it gives `{id, days}`, so only the place itself was
  found. Every lair within the reach is found now (tested).
- 5e: danger raises the chance of a meeting, bands show "between A and B", danger words (quiet … deadly), rough notes.
- New: rumour tables (`5e/rumours`, `rumours5e.mjs`), SRD services and hirelings (`5e/services`, `5e/hire`,
  `services5e.mjs`), SRD travel hazards on `5e/travel` (`hazards5e.mjs`); two new Minerva tools; page sections.
- Tests: 452 Godot checks, 58 node tests.

## 0.8.0 (unreleased, work in progress)

The living world at a 5e table (plugin `srd5e`, GM page **5e table**, ten `auto_life_5e_*` tools for Minerva). Kit
side only: no game system in the engine or the sidecar's sim.

- **Sidecar table view** (`server/life_table_view.gd`, `/w/<id>/table/...`): threats (lairs, bands on the move,
  risings) by region or around a place, a route leg by leg with who is on it, a dungeon's floors with the kinds and
  heads on each, people with power and class, each side's feeling about a party, and `take` (the party's purchases come
  out of a market's stock). `market` also gives each good against the same good in every market (`goods_relative`).
- **5e rules** (`alexandria/srd5e.mjs`): stat blocks for named people by power, class and role; monster sides by plain
  name or the GM's link (never guessed otherwise); d100 encounter tables from who is out there, with XP and difficulty
  for the party (SRD 5.2.1 budget); travel pace and forced march; SRD gear at a town's prices; downtime; standing on
  -3..+3; dungeons stocked by CR band; the session recap with XP.
- **SRD data** (`alexandria/data/`, CC BY 4.0, credited): the numbers, and a name/CR/price index of the SRD 5.1's 334
  monsters and 237 priced items, built from Alexandria's own SRD module by `tools/make_srd_index.mjs`. No rules text.

## 0.7.0 (unreleased, work in progress)

On main to build on; not ready for a live table yet.

The living world gets an LLM architect, and Minerva can read and sway NPC minds (needs Alexandria with `d.ai` for
code mods; stacked on the Director).

- **The Architect** (plugin `architect`, `alexandria/architect.mjs`): looks every few days, summarises for the GM with
  adventure hooks, and steers through the Director with the GM's story notes. Modes off, suggest, half (default),
  auto; big moves wait for the GM; it can never force past the world's protections.
- **Minds and sway** (plugin `minds`, kit `LifeMinds`): sidecar `mind`, `sway` and `brief`; tools `auto_life_mind`,
  `auto_life_sway`, `auto_life_architect`. The house rule's assistant text is now always on.
- **The kit's own dice use the engine's LifeRng** (`LifeKitDice`): people names and picks, old age, arc drivers and
  fate-bound rolls are seeded by an FNV-1a 64 key instead of Godot's `hash()` and `RandomNumberGenerator`, so a port
  gives the same results. This changes those results once for every world (same seed, other names and rolls).
- **News you approve** (plugin `review`, off by default): players hear living-world news only after the GM shows
  it (Living world tab, or Minerva's `auto_life_news_review`). Sidecar `events?place=*`: what players could hear
  anywhere, for that list.
- **Conspiracies with leads** (kit feature `conspiracies`, `LifeConspiracies`; plugin `plots`, on by default): hidden
  plots with a leader, a goal (kill, take, rebel, turn, steal), members and a day they are ready. They recruit nearby
  people by bribe, blackmail or talk, each recruit leaves a lead in a town, and the GM hears of the leads where the
  party arrives. Found leads raise exposure and go in the players' leads ledger (Board); at full exposure everyone
  hears and the target's side turns on the plotters, otherwise it strikes through the Director. Sidecar `plots`,
  Director page section, tool `auto_life_plots`.
- **Causes and groups** (kit feature `causes`, `LifeCauses`; plugin `causes`): events heat a cause in a town; where it
  burns, the people it fits form a group under an ambitious leader. Defend and protect groups stand guard (the
  town's guards grow), revenge groups go after their target through the Director, rebel groups stir unrest; members
  grow close and colder to their foe. Groups end won, lost or leaderless. Optional balance rule (`causes_rules
  { dominance }`) sparks a league against a side that holds too much. Sidecar `causes`, Director page section, tool
  `auto_life_causes`.
- **Feel sliders** (kit feature `macros`, `LifeMacros`; plugin `feel`): Lives matter, War, Chaos, Gossip, Groups,
  Monsters. Each scales several engine rules through its own settings (base x slider ^ power) and sets a knob of
  its name; at 1 every rule is what it was. A world's own setting slider for a rule wins. Living world tab section,
  sidecar `macros`, tool `auto_life_feel`.
- **Fixes from a GM run inside Alexandria:** places can be named in any case or by the Alexandria town (`?place=Millbrook`),
  and a wrong one lists the places; the first visit to a town tells the GM what happened there before the party came;
  players' news no longer comes up empty right after a restart; linking or building a new world clears the old world's
  visits, prices and Architect briefs, and the Architect no longer waits weeks after one; the Architect won't give
  someone a goal they already have; the Director's log says "go to Millbrook"; "GM", not "DM", in what Alexandria shows.
- **Fix:** assistant tool paths start with `/codemods/...` (Alexandria gave "World not found" for every write tool).

## 0.6.0 (unreleased)

The Alexandria code mod becomes a full super addon (needs Alexandria with code mod plugins, pages and the
`clockPassed`, `arrived` and `townPrices` hooks).

- **Pages:** a Living world tab for the GM on the Mods page (start or unlink the world, catch up, live days by hand,
  the kit's features, arcs, town matching, the job board, all news) and a News and jobs page for players.
- **Parts you switch per world:** News and rumours, Since you were here, Living markets, Job board, Arcs and fate.
- **Towns and places:** Alexandria towns match sim places by name or by the GM's choice (`places`, `places/map`).
- **Living markets:** shop prices in matched towns follow how dear the town is against the rest of the world (the
  sidecar's `relative`, a geometric mean so one scarce good can't pull the whole level), held to -30%..+60%.
- **Names, not ids:** news, digests and jobs say "Old Fort", not `old_fort` (the id text stays in `text_ids`).
- **News travels:** players hear only what has reached the party's town (gossip, or travel time x news speed) plus
  what was told to them; the GM still sees everything.
- **Since you were here:** arriving in a matched town tells the GM what happened there since the last visit.
- **Job board:** `jobs` route and the `auto_life_jobs` assistant tool.
- **Clock:** syncs on Alexandria's `clockPassed` hook at once; the fallback timer is now every 30 minutes.
- **Health:** Admin → Code mods shows whether the sidecar is up and how many worlds it holds.
- **Sidecar:** `places`, `market` and `jobs` requests; idle worlds leave memory (`LIFE_IDLE_MINUTES`,
  `LIFE_MAX_LOADED`).
- `codemod.json` names its source repo, the parts it needs (`clock`) and uses (`shop`, `travel`), its plugins and pages.

## 0.5.0

The kit as an Alexandria code mod with a Godot sidecar: link, sync with the world clock, news and digest by who may
know, arcs and the GM's levers, MCP tools.
