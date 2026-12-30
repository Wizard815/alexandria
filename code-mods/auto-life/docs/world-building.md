# The Super-Addon: build any world, keep it on its lore

Design, 2026-12-10. **Not built.** Owner answers (L46–L59) are kept in the owner's private notes. Auto-Life-Mod is the TTRPG brother of
Auto-Life (owner, 2026-12-10): Auto-Life is the video-game A-Life; this Mod builds on Auto-Life's core to run tabletop
worlds through Alexandria. Video-game world building is Auto-Life's own design, not this one. No game words: every name, people, faction and
rule comes from a world's own data.

A **Super-Addon** is an add-on that changes core dynamics, not just adds a feature. This one turns Auto-Life from "a sim
you hand a finished world file" into "a kit that builds a world from its lore and keeps it on that lore while it runs".
It is the piece Alexandria needs to run a tabletop world in the background (see "Alexandria" at the end).

## 1. Layers

| Layer | What | Where |
|---|---|---|
| **Base** | Auto-Life core: map, economy, factions, history, people. Runs with any data. | `addons/auto_life_world/` |
| **Modules** | Renown, ambition, fate, gossip, dungeons, risings, seals... Each is on only when its data section is there. | the same folder, one file each |
| **Super-Addon** | World Bible, builder, canon, causes, peoples, feel sliders, narrator prompt. | its own repo, github.com/Wizard815/auto-life-ttrpg (owner, 2026-12-10), until it is a full Alexandria mod: `addons/auto_life_world_kit/`, `tools/build_world.py`, `tags/`, `packs/` |
| **Hosts** | Games (Godot) and Alexandria (a code mod that runs Auto-Life headless beside it). | each host's own repo |

## 2. Dependencies: requires, uses, conflicts

Every Super-Addon feature says what it needs, in a manifest (`kit.json`):

```json
{ "id": "world_kit", "requires": ["core"],
  "features": {
    "canon":   { "requires": [],                      "uses": ["fate", "ambition", "laws", "happenings"] },
    "causes":  { "requires": ["people", "factions"],  "uses": ["gossip", "renown", "personality", "plans"] },
    "peoples": { "requires": ["people"],              "uses": ["personality", "meetings"] },
    "macros":  { "requires": [],                      "uses": ["*"] }
  } }
```

- **requires**: without it, that feature is **off**. It does not crash, and it does not pretend to work.
- **uses**: the feature is better with it and falls back without it. Causes recruit by word of mouth when `gossip` is on,
  and by plain distance in days when it isn't. Leaders are picked by renown when `renown` is on, by ambition when not.
- **conflicts**: two things that must never be on together. None yet; the slot is there so a third-party addon can say so.
- **Never silent.** When the world loads, `world.kit.report()` lists every feature as on, partly on (and which `uses` are
  missing), or off (and why). The builder prints the report, and Alexandria shows it to the GM on the addon's page.
- A module counts as "there" when its data section exists (`world.has_module("gossip")`). Modules are always created but
  idle without data, so nothing changes for worlds that don't use the kit (Japan, the continent and the Goths keep working).
- Canon wraps whatever exists. It gates the decisions of the modules that are on, and the rules about modules that are
  off simply never fire.

## 3. How people build a world: three ways in, one file out

The sim only ever reads **numbers**. A prompt saying "dwarves are proud and hold grudges" does nothing to it by itself.
Words matter only once something turns them into numbers. So the builder has three ways in. All three write the same
World Bible, and a GM can mix them: start with sliders, import later, let an agent fill gaps.

| Way | Who it's for | Needs an AI? | What it does |
|---|---|---|---|
| **1. Presets and sliders** | anyone, five minutes | no | Pick a setting preset (kingdoms at war, goblin frontier, free-for-all wilds, the continent), a map (random, or your places), and the feel sliders. Random names, random past. A world runs at once. |
| **2. Words as tags** | a GM with lore in their head | no | A wizard with pages for peoples, factions, places, history, threats, arcs and canon. Every field is a pick list, a slider, or **tags**: plain words from a tag library that each stand for a bundle of numbers. |
| **3. Import plus agent** | a GM with lore already written (LegendKeeper, Kanka, Biblio) | helps, not needed | The importer does the mechanical part. An agent does the judgement part: it proposes tags and numbers, and the GM checks them. |

### Tags: words that become numbers

A tag library (`tags/*.json`, shared, and any world can add its own) is how a GM writes "how they act" without an AI:

```json
"honorable":   { "traits": { "honor": 0.3, "loyalty": 0.2 }, "personality": { "honest": 2 }, "refuses_laws": ["sword_tax"] },
"grudge-keeper": { "memory_fade": 0.3, "feelings": { "revenge_weight": 2 }, "causes": { "revenge": 2 } },
"seafaring":   { "speeds": { "sea": 1.5 }, "classes": { "sailor": 0.1 }, "happening_tags": ["storm", "shipwreck"] },
"expansionist": { "aggression": 1.5, "war_range": 1.3, "causes": { "conquer": 2 } },
"isolationist": { "aggression": 0.3, "trade": 0.5, "seals": "strict" }
```

A people, faction, place or person gets tags (`"tags": ["honorable", "grudge-keeper", "seafaring"]`). The builder adds
up their numbers, and the report shows where each number came from. That is the "world system guide": the bible plus
its tags is the whole of what the sim knows about how they act.

### Importing lore, culture and history

| Lore | Becomes |
|---|---|
| map pins | places, links between them (roads by distance), regions |
| pages tagged town, faction, person, dungeon | settlements, factions, named agents, dungeons |
| culture and race pages | peoples, plus tags (by the agent, or picked by the GM) |
| timeline events | the world's `past`, town `history`, house renown, and grudges: two factions with a war in the timeline start with hatred, and a lord whose family was killed starts with that memory |
| family links, rulers, members | heirs, lords, faction members, blood claims (L45) |
| secret blocks, hidden pages | the DM overlay only |
| the LK calendar | `calendar` |

Without an agent, an import still gives a full map, the factions, people and history. The culture pages just come in
untagged, and the GM tags them in the wizard.

### What the agent does, and doesn't

- **Does, at build time only:** it reads a culture page and proposes tags and numbers, each with the line that
  justifies it ("honor +0.3: 'an oath broken is a death owed'"). It drafts arcs from the timeline and canon rules from
  "this never happens" notes. It asks the GM what the lore doesn't say.
- **The GM decides.** Each proposal shows as a slider already set, with its reason, to accept or change. Nothing the
  agent writes reaches the world without the GM.
- **Doesn't:** run the world. Once built, the sim runs on numbers alone: cheap, repeatable, and the same lore every time.
  The agent's other job is telling the story afterwards (section 10).

## 4. The World Bible: what the builder writes

One file, plain words, no tuning numbers. `tools/build_world.py bible.json` turns it into the normal `world.json` (which
is still hand-editable, and still the only thing the engine reads).

```json
{
  "name": "Example Vale",
  "calendar": { "preset": "gregorian", "start": [1, 3, 1] },
  "feel": { "lethality": 0.4, "war": 0.6, "monsters": 1.2, "chaos": 0.5, "mobility": 0.5, "groups": 1.0, "magic": "low" },
  "peoples": { "dwarf": { "...": "section 6" }, "goblin": { "...": "" } },
  "factions": {
    "ironhold": { "is": "realm", "people": "dwarf", "alignment": "lawful good", "values": ["honor", "craft"],
                  "wants": ["retake the deep halls"], "seat": "ironhold" },
    "redcap":   { "is": "horde", "people": "goblin", "alignment": "chaotic evil", "wants": ["raid the valley"] }
  },
  "threats": [ { "pack": "invasion", "by": "redcap", "against": "ironhold", "start": "1-05-01", "strength": "high" } ],
  "zones":   [ { "region": "the_wilds", "kind": "free_for_all" } ],
  "causes":  [ "...section 8" ],
  "canon":   { "...": "section 6" },
  "import":  { "legendkeeper": "path/to/world.lk", "tags": { "City": "town", "Dungeon": "dungeon", "NPC": "person" } },
  "places":  [], "people": []
}
```

### Threat packs

A pack is a reusable recipe that writes the right risings, wars, script lines, storyteller events and causes for one
kind of story. A world picks any number of them, or none.

| Pack | Writes |
|---|---|
| `invasion` | a rising or a hostile realm with a start date, raids that grow, a "defend" cause in the lands it hits |
| `neighbour_war` | two realms with hatred, a border, `war_chance` up, a "for the crown" cause |
| `civil_war` | one realm split into sides, posts that defect, a succession fate |
| `succession` | a dying ruler, weak heirs, claims (L45 blood claims) |
| `monster_rising` | the existing `risings` section |
| `plague`, `famine` | spreading happenings, unrest, a "cure" or "bread" cause |
| `free_for_all` | no realm owns the zone; only causes and groups (section 8) |
| `cold_war` | rivals, low aggression that a fate beat can turn hot |
| `crusade` | a faith people, a holy site, a crusade cause |

Japan becomes a bible with the `civil_war` and `monster_rising` packs plus its own kaiju data. A D&D world picks
different packs. `make_japan.py`, `make_vale.py` and `make_continent.py` can then shrink to bibles plus a random-map step.

### Importing from LegendKeeper (L50, L53)

`import.legendkeeper` reads an LK export: map pins become places, tagged pages become factions, people and dungeons, and
secret blocks and hidden pages go **only** into the DM overlay (`secret/`), never into the public world. The tag map in
`import.tags` says which LK tag means what, so it works for any LK world, not only one. Lore text is never copied
into the repo: the importer writes into the world's own folder, and the existing leak test checks it.

The first test uses the owner's own export (kept private, never in this repo). Output goes into a gitignored folder. The tag map comes from the chats that already know the LK files (owner L53: asked 2026-12-10).

What the export holds, as the Auto-Life architecture chat reported it (structure only):
- **Format:** gzipped JSON with `resources` (pages in a folder tree: `parentId`, `name`, `aliases`, `tags`, `isHidden`,
  `documents`, `properties`), `calendars` (months, leap days, moons) and an export id and date.
- **Infobox facts** are `properties` blocks (mostly titled Facts; some pages also have FRIENDS, ENEMIES, FOUNDER,
  LOCATION) and in-page infobox nodes. The importer reads them as fields: FRIENDS and ENEMIES become likes and hates,
  FOUNDER becomes house history. Auto-list blocks hold nothing to import.
- **Documents:** `page` (rich text whose mentions point to resource ids, which become relations), `map` (pins with a
  position, a max zoom and a link to their page), `time` (lanes and events, which become the `past`; the old reader
  skipped these).
- **Secrets** come three ways: a hidden page (folders pass it down), a hidden document (DM briefs), and inline secret
  blocks. All three go only into the DM overlay.
- **Two sources, same importer:** the live LegendKeeper connector (the source of truth while a GM is still writing)
  or an `.lk` export (an offline snapshot). Both give the same pages, tags, maps and timelines.
- **Allegiance tags** sit on people and towns (which side they're on), apart from the faction pages themselves. The
  config maps them to membership: `"allegiance": { "<tag>": "<faction id>" }`. Tags are matched ignoring case (another
  world of the owner's uses capitalised tags), and page icons are a fallback for the kind (a flag icon for a faction, a
  city icon for a town, a person icon for a person).
- **Working pages** (session notes, prep, rules) are skipped. DM-tagged pages are treated as hidden even where the
  hidden flag is missing.
- **Races and cultures have no tag of their own** in the owner's world; they live in region, clan and class pages.
  Those come in as candidate peoples, for the GM to confirm or tag (way 2) or for the agent to propose (way 3).
- **Kinds come from tags and folders.** There are no templates in the export, and tags are used loosely (both `faction`
  and `organization`, both `npc` and `character`). So the map is a config the GM edits, never code:
  `"import": { "kinds": { "town": ["town"], "faction": ["faction", "organization", "clan", "group"], "person": ["npc",
  "character"], "dungeon": ["dungeon"], "people": ["lineage"] }, "skip": ["session", "prep"], "dead": ["deceased"],
  "folders": { "Clans & Families": "house" }, "world_root": { "exclude": ["Other World"] } }`.
  One export can hold more than one world: an export can hold a main world plus a separate one under its own top folder, so
  the importer picks a world by its top folders.
- **Reuse, don't copy:** the old reader's page walk, mention handling and secret skipping are generic. Its image scale,
  pin pixels, calendar and folder names, and region tags belong to Japan and stay there.

## 5. Building the start

1. **Write the bible.** Do it by hand, or have Minerva (Alexandria) interview the GM: peoples, realms, threats, what must
   never happen, who matters. The AI writes the **bible**, never `world.json`.
2. **Build:** `tools/build_world.py bible.json --out worlds/<name>/` writes `world.json`, `secret/dm.json`, `prompt.md`
   and `report.txt` (the kit report plus anything the builder had to guess).
3. **Lore test:** `tools/canon_check.sh worlds/<name> --seeds 50 --years 10` runs the world many times and fails on any
   break of a fixed rule, and on fate-bound beats that miss too often (section 6).
4. **Warm-up:** run 5–20 years **before** the campaign start (canon on), so towns have history, grudges, groups and
   renown when the players arrive. This works the same way as the continent's random past.
5. **Review:** the GM reads the snapshot (who rules, who is feuding, which groups exist, top stories), then edits the
   bible, re-rolls the seed, or accepts it.
6. **Lock day one.** The accepted snapshot is saved with `to_bytes()` and becomes the campaign's start.

## 6. Canon: lore rules (L46, L47, L51)

### Three kinds of rules (L51)

| Kind | Example | Who sets it | Can it break? |
|---|---|---|---|
| **Engine rules** | one place at a time, the dead stay dead, armies walk the roads | Auto-Life itself, for every world | never; they aren't canon, they're how the sim works |
| **World rules** (canon `law`) | no gunpowder, elves never marry orcs, goblins never found realms, no plague in this world | the GM, per world, in the bible | never, players included |
| **In-world laws** ("police") | a sword hunt, a curfew, a magic ban, a tax | factions pass and repeal them (`laws`, already built) | yes: people break them (crime), guards enforce them, a new lord repeals them |

So canon `law` means world rules: the setting's truths. The police kind is the existing laws module: rules a faction
makes inside the world, which its people can break.

### Levels

| Level | Meaning | How it works |
|---|---|---|
| `law` | A world rule (no gunpowder, elves don't marry orcs). | The gate refuses it, always. |
| `fate_bound` | Owner L46: about **99%**. It basically happens, and it takes a lot of players to change it. | A fate with resist 0.99: each broken support slips it only 1% as much as a normal fate, and only big, repeated player pushes move it. |
| `likely` | The lore's usual way, but the world can go elsewhere. | Weights on the decisions (war, peace, marriage) plus a fate with normal resist. |
| `free` | Anything the sim decides. | No rule. |

### The gate

`world.canon.allows(action, ctx)` is asked at every decision point: declare war, make peace, defect, found a house,
marry, kill, sack or ruin a town, pass a law, spawn, a happening by tag. `ctx` carries who, whom, where and which people.

```json
"canon": {
  "law": [
    { "never": "peace",  "between": ["ironhold", "redcap"] },
    { "never": "marry",  "peoples": ["elf", "orc"] },
    { "never": "found",  "people": "goblin" },
    { "never": "happening", "tags": ["plague", "undead"] }
  ],
  "fate_bound": [
    { "id": "siege_of_ironhold", "date": "3-10-01", "do": { "do": "war", "a": "redcap", "b": "ironhold" },
      "roles": { "attacker": { "lord_of": "redcap" } }, "window_days": 60 }
  ],
  "protected": [
    { "who": "queen_ela", "mode": "players_only" },
    { "place": "ironhold", "mode": "fate_bound" }
  ]
}
```

`protected` modes are `law` (never), `fate_bound` (99%), and `players_only`. With `players_only`, the sim never does it,
but the party can.

### When players break canon (L47): reroute, don't reset

Owner L47: players **can** break canon. The world does not snap back, but fate-bound beats still try to happen, with
different people or a slightly different story, as near the lore as logic allows. So a beat names **roles**, not only
people ("the ruler of Ironhold signs the peace", not "King Bram signs").

When a beat's support breaks, fate **reroutes**. It tries each of these in order, and takes the first that is logical:

1. **Stand-in:** someone else who could plausibly fill the role: the heir, the usurper, the most renowned commander, or
   the next of that people at that place. They must be alive, on the right side, able to reach the place in time, and
   allowed by `law` canon.
2. **Shift:** the same beat, a little later (inside `window_days`) or at the nearest fitting place.
3. **Echo:** a smaller version of the beat with the same meaning: a raid instead of a siege, an envoy instead of a
   treaty.
4. **Turned:** none of these fits, so the beat does not happen. It goes into history as turned, with who turned it
   (`fate_turned`, which already exists).

The rules for rerouting: never bring back the dead, never teleport an army, never break a `law` rule, and never pick
someone the world has given no reason to act.

**Convergence:** in the lead-up to a fate-bound beat, the world leans toward it. Aggression rises before a fated war, a
fated marriage's houses grow friendlier, and a fated fall's guards thin. The lean is the same `slip` and `recover`
machinery fate already has, applied to the supports, so players can see the omens and fight them.

**How much a deed counts (L46, L52):** it depends on how much the quest touches the main or side story. Auto-Life works
it out from the world guide: push = the deed's size × how much the beat matters to the arc it pushes (the arc's
`importance`, main or side story) ÷ the beat's `difficulty`. A side quest barely moves a main-story beat; the quest
that *is* that beat moves it a lot. Pushes add up across every player and every deed. A rule `push_scale` tunes it all.

### Arcs, plots and quests: three tiers, 1 to 10

Owner (2026-12-10): fate-bound beats can be part of planned **arcs**, plots or quests, and each has three tiers, 1 (lowest)
to 10 (highest). An arc is a chain of beats, each with roles, a date or window, and `then` links (like fate events and
happening chains today). The arc has default tiers, and any beat can set its own.

```json
"arcs": [
  { "id": "fall_of_the_deep_halls", "kind": "plot", "tiers": { "difficulty": 7, "importance": 9, "fate": 8 },
    "beats": [
      { "id": "omens", "day": 30, "do": { "do": "event", "kind": "omen", "text": "omens" }, "tiers": { "fate": 4 } },
      { "id": "siege", "date": "3-10-01", "roles": { "attacker": { "lord_of": "redcap" } },
        "do": { "do": "war", "a": "redcap", "b": "ironhold" }, "window_days": 60 },
      { "id": "fall", "after": "siege", "after_days": 20, "do": { "do": "event", "kind": "fall", "place": "deep_halls", "text": "the deep halls fall" }, "tiers": { "fate": 10, "difficulty": 9 } } ] },
  { "id": "lost_heir", "kind": "quest", "for": "players", "tiers": { "difficulty": 3, "importance": 5, "fate": 2 } }
]
```

| Tier | 1 means | 10 means | What it drives |
|---|---|---|---|
| **difficulty** | a day's work for one party | needs a whole army or many parties | the strength of what guards the beat (roles' groups, guards, the boss), and the size of the push one deed gives against it. A GM reads it as a CR hint. |
| **importance** | a local tale | shapes the whole world | how widely it's told (gossip heat and lore tier), renown for whoever makes or stops it, how hard fate works to reroute it (stand-in search reach, how many echoes it tries), and its rank in story sifting and in the GM's feed |
| **fate** | free: easily changed or dropped | fate-bound: about 99% (L46) | the fate's resist, from a curve in data (`fate_curve`, L55). Starting curve: 1 ≈ 0.1, 5 ≈ 0.7, 8 ≈ 0.95, 10 = 0.99, to be tuned by batch runs until tier 10 matches "it takes a lot of players". Also how strong the convergence lean is in the lead-up. |

- The tiers are independent. A beat can be easy but fate-bound (it happens unless someone bothers to stop it, but stopping
  it is easy once found), or hard but free (a great fortress the world isn't bound to keep).
- World rules (`law`) sit above fate 10: they never break (L51).
- `kind` is `arc`, `plot` (the world's), or `quest` (offered to players: it becomes a contract or an Alexandria story event,
  and `for` says who may take it). A quest's outcome pushes the plot beats it touches.
- A GM's feed shows an arc's state: on track, wobbling (the hold fell under the threshold, so an omen), rerouted (with whom
  or where), or turned (by whom).

**Lore test targets:** `law` breaks = 0. `fate_bound` beats happen (as themselves or rerouted) in at least 95% of seeds
with no players, and the test also runs a simulated party pushing against them, to show it can be done but is hard.

## 7. Peoples (L48)

A new `life_peoples.gd`. A **people** is a race, folk or culture. A class is a social rank, so one person has both.

```json
"peoples": {
  "dwarf": { "label": "Dwarf", "lifespan": 300, "adult": 50, "old": 250,
             "traits": { "honor": 0.3, "greed": 0.1 }, "personality": { "proud": 2, "curious": 0.5 },
             "likes": { "gnome": 0.3 }, "hates": { "goblin": 0.8 },
             "marry": ["dwarf", "gnome"], "serve": ["dwarf", "gnome", "human"],
             "might": 1.2, "names": "names_dwarf", "faith": "forge", "alignment_lean": "lawful" }
}
```

- **Detail only for those who matter** (owner L48): named people (notables and up, heroes, anyone a meeting has named)
  get a people, culture, origin, faith, age against their people's lifespan, and an info card. A nameless person gets one
  the moment they are named. The crowd is only a count per people per town, the way classes are counted now.
- **Effects:** traits and personality lean by people. Liking and hatred feed opinion, chemistry, faction feelings and
  causes. `marry` and `serve` limit families and service (as `law` canon by default). Lifespan drives old age and heirs.
  Name pools come per people.
- **Alignment (D&D):** a faction's or people's alignment sets trait leans: lawful → loyalty and honour, chaotic →
  ambition and less loyalty, good → kind and honest, evil → greed and cruel. It's a lean, not a cage.

## 8. Causes and groups: free-for-all, with factions as an option (L49)

A new `life_causes.gd`. This is how like-minded people find each other and do something together.

### A cause

```json
{ "id": "defend_the_valley", "want": "defend", "against": "redcap",
  "fed_by": { "raid": 2, "town_ruined": 5, "kin_killed": 3 },
  "draws": { "traits": { "bravery": 1, "loyalty": 0.5 }, "classes": ["farmer", "smith"], "peoples": ["human", "dwarf"] },
  "forms": "militia", "acts": ["patrol", "clear_lair", "guard_town"],
  "ends": { "won": { "broken": "redcap" }, "lost": { "members_below": 3 } } }
```

Wants (data, extendable): `defend`, `revenge`, `rebel`, `conquer`, `profit`, `faith`, `explore`, `protect` (a person or
relic), `survive`. Group kinds (data): `company`, `militia`, `warband`, `cult`, `guild`, `gang`, `crusade`, `party`.

### Life of a group

1. **Spark:** events feed a cause's heat in a region (raids feed "defend", a tyrant's law feeds "rebel", hunger feeds
   "survive", a holy site feeds "faith"). Packs and the bible write the causes, and the sim can also spark one from any
   event kind that `fed_by` lists.
2. **Pull:** each week, each named person's pull to a cause = trait match + grievance (their memory: a burned home, a
   dead kin) + liking for its members + its leader's renown there (`renown_at`, and word of mouth when gossip is on).
3. **Form:** once enough pull gathers in a region and someone with ambition steps up, a group is born. It's a real
   faction of kind `free` with a goal, a leader and members. Crowd counts can join too (fighters with no names).
4. **Act:** through machinery that already exists: patrols, plans, contracts, raids, lair clearing, guarding a town,
   pilgrimage, trade.
5. **End:** the goal is met, the leader dies with no successor, members fall below the line, or a better cause drains
   them. Members go home with memory and renown.

### Free-for-all, factions optional (L49)

- In a `free_for_all` zone no realm owns anything at the start. Groups may take places and **regions**. A group that
  holds land becomes a realm (the existing `found` path, so it gets posts, laws and an heir).
- **Union is a choice, not a rule.** Groups with a shared cause, liked leaders or a common enemy may ally or merge. Each
  person has a `joins` lean (loners, proud and independent people stay alone more often), so some never join anything.
- **Balance against the strong:** when one group holds more than `dominance` (default 0.4) of a zone, its rivals gain a
  "stop them" cause, which can unite them into a coalition. When the threat is gone, the coalition can fall apart again.
  That gives a free-for-all that forms factions, and factions that bring their own opposition.
- **Player groups:** a player party is a group too (`player` kind), so NPC groups can ally with it, join it or turn on it.

## 9. Feel sliders: macros

Each slider the GM sees scales many rules through the existing knob system (`world.knob`):

```json
"macros": {
  "lethality": { "label": "Lives matter", "min": 0.2, "max": 2, "default": 1,
                 "scales": { "hero_death_chance": 1, "renown.death.lose": 1, "renown.death.win": 1, "fight_luck": 0.5,
                             "happenings.kill_chance": 1, "people.notables.death": 1 } }
}
```

The number after each rule is the power: 1 scales it fully, 0.5 halfway.

| Slider | Moves |
|---|---|
| Lethality ("lives matter") | deaths in battle, heroes, happenings, notables |
| War | aggression, `war_chance`, `peace_chance` (the opposite way) |
| Monsters | rising wake and fury, raid hunger, lair growth |
| Chaos | storyteller `calm_days`, happenings per year, fate `slip` |
| Mobility | caste mobility, `low_born` |
| Groups | cause heat, form threshold, union chance |
| Magic | which happening, spoil and law tags are allowed (with canon) |
| Gossip | word-of-mouth speed and drift |

A world can add its own macros, and any old single-rule slider still works.

Built (2026-12-29): `life_macros.gd` with Lives matter, War, Chaos, Gossip, Groups and Monsters; each scale is
`rule: [power, base]` (base is the engine's default when the world's data has no rule). Magic is not built yet.

## 10. The narrator prompt

`build_world.py` writes `prompt.md` from the bible for any AI that voices the world (Alexandria's Minerva and Squire, or a
game's dialogue):

- the tone and feel, the peoples and how they talk, naming rules;
- the `law` canon as "never say or suggest" lines;
- **The sim decides what happens; you only tell it.** Describe only events and facts the sim reports. Never invent a
  death, war, alliance or ruler. When asked about something the sim doesn't know, say it's rumour or unknown.
- what the listener knows: the player's region's talk (`rumours_at`, `as_told`), never the DM overlay.

## 11. Alexandria

- **Built (2026-12-12):** the mod lives in this repo, not in Alexandria's (owner: "its a whole repo itself. just have
  the mod link to the repo"). `codemod.json` at the root points Alexandria at `alexandria/index.mjs`. Install it by
  cloning this repo into Alexandria's code mods folder; see `alexandria/README.md`.
- The sim runs in a sidecar: Godot headless (`server/life_server.gd`, `server/life_service.gd`), one Auto-Life world
  per Alexandria world, saved after every change, behind a shared token. `docker/` has its image and a compose
  override for Alexandria.
- The mod ships the "Auto-Life living world" house rule (per world, under Mods). It follows the world clock
  (Alexandria's event hub, plus a catch-up every 5 minutes): whole days passed are lived, once. It gives the GM
  status, news, digest, arcs and deed routes; players get the date and news filtered by the sim's `vis`. It also adds
  MCP tools for Minerva.
- Nothing is needed in Alexandria itself. A `clockPassed` hook would still be cleaner than listening to clock events,
  and an approval queue (the GM releasing news before players see it) and the Living World pages in Biblio are the
  next steps.

## 12. Alexandria: import, the DM's levers, maps (owner L53, 2026-12-10)

The owner's flow: import a world from an API into Alexandria, add this mod, and it turns that world into a running
A-Life world. The DM can still tweak everything: put quests and arcs in places, add people, change people.

### One importer, every source

Alexandria already turns every source into one shape. Its connectors (LegendKeeper live and `.lk` export, Kanka, World
Anvil, Notion, Obsidian, Obsidian Portal, Markdown) and its own Biblio all become **library pages**, with:
- a template;
- fields;
- relation fields (*Member of*, *Allies*, *Enemies*, *Parents*, *Spouse*);
- a timeline from date fields;
- map pictures with pins;
- levels (players, GM only, classified).

So the mod reads Alexandria's library, never the APIs themselves. One importer works for every source.

| Library | Becomes |
|---|---|
| template *location* (with *Kind*: region, town, inn...), *Located in* | places and regions (inns and shops are detail inside a town) |
| template *organisation* | factions; *Kind* or tags pick realm, horde, guild, cult, militia |
| template *character* | named people; *Member of* gives faction, *Parents* and *Spouse* give family, heirs and blood claims |
| template *people* | peoples (section 7) |
| *Allies* / *Enemies* | faction and personal likes and hates |
| template *event*, timeline | the world's `past`, grudges, house renown |
| template *quest* | a quest beat at its place (DM sets the tiers) |
| template *creature* (challenge rating) | monster strength for lairs, risings and dungeon bosses |
| map pins | places' positions (below) |
| GM only, `[!secret]` | the DM overlay; classified never reaches the sim's AI or narrator |

The mapping is a config the DM can edit (`import.templates`, `import.kinds`), with LegendKeeper tag rules (section 4)
for pages that came in without a clear template.

### Layers: the import never eats the DM's work

The world the sim runs is four files laid over each other with `LifeWorld.merge_data` (it merges entries by `id`):

| Layer | Made by | Changed when |
|---|---|---|
| **base** | the importer, from the library | re-import |
| **kit** | packs, tags, macros the DM picked | the DM changes the setup |
| **dm** | every DM edit (section below), one entry each, with who, when and why | the DM acts, during prep or play |
| **secret** | GM-only lore | re-import, and DM edits marked secret |

- **Re-sync:** when the lore source changes, the importer rebuilds only `base` and shows the difference as proposals:
  "new town Vale", "Bram marked deceased in the lore". The DM accepts or skips each one. Nothing overwrites the
  running world on its own.
- **Lore against the sim (L58): always ask, lean to the lore.** When the sim has changed something the lore still
  says (the lore says Bram rules, the sim killed him in year 2), the GM gets a card with three choices: **keep the
  lore** (undo or reroute the sim's change), **keep the sim** (its history stands, and the Living World pages say so),
  or **change it another way** (an edit). The card is never skipped.
  - **The default the card starts on** is a world setting the GM picks: `favour_lore` (the default, owner L58: the sim
    could go far off if left alone), `favour_sim`, or `no_default`. The GM can change the setting any time, and can
    pick a different answer on any single card.
  - **An answer can be changed later.** Every choice is a DM-layer entry, so it can be undone or flipped.
  - **Drift alarm:** a measure of how far the world has moved from its lore (protected people and places changed,
    fate-bound beats rerouted, lore conflicts kept as sim). Past a line the GM sets, Minerva warns the GM before the
    next session.
- **Undo:** each DM edit is an entry, so it can be undone, and a saved world keeps the journal.

### The DM's levers: arcs, events and plans in motion

Everything the DM knows is data the sim can use. The DM never fights the sim; they give it intentions and then watch.

| Lever | What it does | Example |
|---|---|---|
| **Place** | put a quest, arc, person, item, lair or dungeon at a place or on a person | "a lost heir lives in Vale"; "the bandit camp is here" |
| **Plan in motion** | a secret arc that already started: its steps, how far along it is, who drives it, its pace. The sim keeps carrying it out, and its actors act for it. | a cult two steps into five toward a summoning; a duke secretly buying the guards |
| **Schedule** | a beat on a date or window, with the three tiers (section 6) | a comet on 3-10-01; a festival at the capital |
| **Change** | edit a person or place: traits, tags, people, post, home, alive, loyalties; move a group; give or take a relic | "make the captain corrupt"; "the smith moves to Ironhold" |
| **Nudge** | soft moves the sim weighs: fate push, a cause's heat, feelings between two factions, a region's unrest | "tension rises between the realms" |
| **Protect** | the protected modes (section 6): `law`, `fate_bound`, `players_only` | "only the party may kill the lich" |
| **Forecast** | run a copy of the world N days ahead without keeping it, and show what would happen: top stories, wars, deaths, arcs on track or wobbling. It's cheap and repeatable, because the sim gives the same result for the same seed. | "what happens in the next month if the party goes north?" |
| **Approve** | the sim proposes, the DM decides what players hear (the approval queue) | hold the duke's death back until next session |
| **Glimpses** (L57) | players get a slice of the forecast in play: see "Players glimpsing what's coming" below | a ranger reads the land; a fence sells a tip |
| **Watch** | a watch list: tell me when this person moves, this arc wobbles, this cause forms, this town is threatened | "ping me when the cult reaches step 4" |

```json
"arcs": [ { "id": "the_quiet_cult", "kind": "plot", "secret": true, "in_motion": { "step": 2, "since": "0-11-01" },
  "tiers": { "difficulty": 6, "importance": 8, "fate": 6 },
  "drivers": [ { "role": "leader", "who": "sister_maren" }, { "role": "faction", "who": "the_quiet" } ],
  "beats": [ { "id": "recruit",  "do": "cause_heat", "cause": "faith", "place": "vale", "every_days": 14 },
             { "id": "buy_guards", "do": "nudge", "loyalty_of": "vale_guard", "towards": "the_quiet" },
             { "id": "summon", "date": "2-12-21", "do": "event", "kind": "summoning", "place": "old_shrine" } ],
  "known_by": [] } ]
```

(`cause_heat` and `nudge` are planned with causes and groups; the rest of this works today.)


How this uses the DM's knowledge against the sim:
- **Drivers act on purpose** (built: go, gather, stay committed, leave traces). People with a role in an arc weigh their arc's next step in their own choices (recruit,
  move, buy, hide). It's a real goal, so the sim plays them as smart, not random.
- **Clues fall out on their own.** Each step done by a secret arc makes events, and with gossip on those become rumours
  ("hooded strangers buying lamp oil"). The players can find the plot by what the world says, and `known_by` grows as
  they learn.
- **The DM sees the board.** The forecast and the watch list show what the sim will do, so the DM can prepare the
  session, or change course before it happens.
- **The sim fills the gaps.** The DM only says what matters. Everything they don't specify (who the cult's other members
  are, what the town thinks) comes from the world's numbers.

### Players glimpsing what's coming (L57)

The forecast is the GM's, but players can earn a glimpse of it in two ways:

- **A roll in the field:** a Nature check (a world can add others, such as Survival or Insight, or a divination spell)
  where they are. The result picks how much they get:

  | Roll | What they get |
  |---|---|
  | under the DC | nothing, or a false sign when a liar's rumour is about |
  | DC | a mood: "the animals are leaving the hills", "the roads feel tense" |
  | DC + 5 | a direction: "trouble is coming from the north, within weeks" |
  | DC + 10 | a thing: "goblin warbands are massing near the old mine" |

- **Paying in a town:** an informant, a fence, a seer or a guild. This uses Alexandria's Broker and its "GM only
  (broker may sell)" level. A higher price buys more: what, then where, then when, then who. Some things can't be
  bought at any price (secret arcs above a fate tier the GM sets).
- **Where a glimpse comes from:** the forecast run, the place's own talk (word of mouth), and the arcs' clues, all
  filtered by the leak guard. It's told as an omen or a rumour, never as a certainty, because players change what
  happens next.
- **The GM's control:** glimpses go through the approval queue, or go out straight away if the GM says so. The GM sets
  the DC, the prices, and which arcs can never be glimpsed.

### How much a quest counts (L52)

`push = deed × relevance × (0.5 + importance ÷ 10) ÷ (difficulty ÷ 5)`
- `deed`: how big the deed was. Failed 0, partial 0.5, done 1, done brilliantly 1.5 (the DM can set it when a quest
  closes).
- `relevance`: 1 if the quest *is* that beat, 0.5 if it's a main-story quest in the same arc, 0.15 if it's a side
  quest that touches it, 0 if unrelated. Quests set `main` or `side` and the arcs they touch.
- `importance` and `difficulty`: the beat's tiers.
- The push then fights the beat's **player resist**, `resist ^ player_power` (default 10), where `resist` comes from
  the fate curve. The world's own drift fights the full `resist` (fate 10: 0.99), but players fight a softer one
  (fate 10: about 0.9; fate 8: about 0.6; fate 5: about 0.03). So one main-story quest that *is* a fate-10 beat takes
  its hold from 1 to about 0.9: it shakes, it isn't broken. Five or six of those, or several parties, break it (L46),
  while the world alone almost never does. `push_scale` tunes the whole thing. **Built** (`life_arcs.gd`).

### Maps and distance

The sim needs places with positions (`at`), links between them (`by`: road, river, sea, pass, waystone...) and travel
days. In order of what's available:

1. **A world map with pins** (an Alexandria map picture, a LegendKeeper map). Pins give positions. The DM sets the
   scale **once**, in one of three ways: by picking two pins and saying how far apart they are ("Ironhold to Vale is
   3 days by road"), by putting in the map's own scale bar (km per 100 pixels), or by saying how wide the map is.
2. **Roads:**
   - Paths drawn on the source map (LegendKeeper paths) become roads.
   - Otherwise the builder proposes them: each place links to its nearest neighbours without crossing another link, and
     the DM sees them drawn on the map.
   - On the map view the DM can draw a link, erase one, set its kind, shut it, or type its days ("the pass takes 5").
3. **Terrain:** region shapes on the map (mountains, forest, swamp, sea) slow the links through them by a factor per
   kind (`terrain: { mountain: 0.5, swamp: 0.6 }`).
4. **No map at all:** a table of places and the days between them. The sim doesn't need a picture, only the graph.

More:
- **Days** = distance ÷ `speeds[by]` × terrain, unless the DM typed the link's days. Travel speeds are per world
  (foot, horse, ship).
- **Time scale:** the sim can run travel at a different scale from the table (Japan's 1:70). The DM sets "a sim day is
  N table days", or leaves it at 1.
- **More than one map:** the sim runs on the world map. City and dungeon maps are detail inside one place (pins there
  become shops, inns and the like for encounters), not part of the travel graph. Several world maps (two continents)
  join through a sea or portal link the DM draws.
- **Battle maps** (Foundry, Roll20, Owlbear) are for combat, not travel. The sim only tells them who is there.

## 13. Build order

1. `kit.json` manifest, `world.kit.report()`, `has_module`. (Small; everything else hangs on it.)
2. **Canon:** the gate, `law` and `protected`, then `fate_bound` with roles, rerouting and convergence. Lore test script.
3. **Peoples.**
4. **Causes and groups**, including free-for-all, union and the dominance coalition.
5. **Macros.**
6. **Bible, tags and builder** (ways 1 and 2), then the threat packs, then the LegendKeeper importer (tested on
   the owner's private export), then the agent's proposal step (way 3).
7. `prompt.md` writer.
8. The Alexandria code mod (in the Alexandria repo, after its `clockPassed` hook): the library importer, the four
   layers, the DM levers (place, plan in motion, change, nudge, forecast, watch), and the map scale and road editor.

Each step is optional data with its own tests and a fingerprint check (`tests/fingerprint.gd`). A world without the new
sections runs bit for bit the same.
