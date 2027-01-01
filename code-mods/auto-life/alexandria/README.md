# Auto-Life for Alexandria

This repo is an Alexandria code mod as well as the kit: `codemod.json` at its root points Alexandria at
`alexandria/index.mjs`. Nothing needs to go into Alexandria's own repo.

> **Work in progress.** Everything here is on main so it can be built on, but the mod is not ready for a live table
> yet: leave it off (or unapproved) in Alexandria for real games. Still to build: groups taking land and becoming
> realms, the Magic feel slider, and the Architect reading plots and causes. See HANDOFF.md.

## Install

1. Put this folder in Alexandria's code mods folder (`ALX_CODE_MODS_DIR`; `/data/code-mods` in Docker,
   which is `./data/code-mods` next to Alexandria's compose file). It must be a real folder, not a link. It ships
   on Alexandria's `autolife` branch as `code-mods/auto-life/`; running that branch from source loads it from there.
   For Docker, copy it out:
   ```bash
   git -C alexandria checkout autolife && cp -r alexandria/code-mods/auto-life data/code-mods/auto-life
   ```
2. Run the sidecar (the simulation): with Docker, use `docker/alexandria.override.example.yml` (it builds
   `docker/sidecar.Dockerfile` and wires both together). Without Docker: `LIFE_TOKEN=<secret> bash tools/run_server.sh`
   on the same machine and set `ALX_AUTO_LIFE_URL=http://127.0.0.1:8095` and `ALX_AUTO_LIFE_TOKEN=<secret>` for
   Alexandria.
3. In Alexandria: **Admin > Code mods**, approve "Auto-Life living world", restart.
4. In a world: **Mods**, turn on "Auto-Life living world". A **Living world** tab appears on the Mods page: start
   the living world there (a built-in world and a seed), or from code with
   `POST /api/worlds/<world>/codemods/auto-life/link` and `{ "world": "continent", "seed": 1 }` or `{ "data": {...} }`.
5. On the same tab, match your towns (Shops → Towns) to the living world's places. A town whose name is a place's
   name is matched by itself.

From then on, whenever the world clock passes whole days, the living world lives them at once (Alexandria's
`clockPassed` hook; a timer every 30 minutes catches up anything missed). The GM gets a note each time.

### Its parts (plugins)

The tab shows a switch for each part, per world:

| Part | What it does |
| --- | --- |
| News and rumours | Players hear what reached them, as it is told. Off: only the GM sees the news. |
| News you approve | Off by default. On: players hear living-world news only after the GM shows it, from "News waiting for you" on the Living world tab (show or hide each, or show all) or by asking Minerva (`auto_life_news_review`). Hidden news stays away until the GM puts it back to waiting. A new world starts with nothing shown. |
| Conspiracies and leads | Start a hidden plot on the Director page (or ask Minerva, `auto_life_plots`): a leader, a goal (kill someone, take or raise a town, turn someone, rob a treasury) and about how many days. It grows on its own, draws in greedy, ambitious or disloyal people near its members, and each one leaves a lead in a town. When the party arrives somewhere, you get the leads they could find there; mark one found and it goes in the players' leads ledger (Board), under "an unknown plot" until enough is known. Enough found leads expose it; if not, on its day it strikes through the Director, so protected people stay protected. Players never see who is behind a plot until it is exposed. |
| Causes and groups | Add a cause on the Director page (or ask Minerva, `auto_life_causes`): what it wants (defend, protect, revenge, rebel, faith, profit...) and whom it is against. What happens in the world heats it in a town (raids feed "defend", a death or a lost town feeds "revenge"); you can also light it yourself. Where it burns, the people it fits (traits, role, grudges) band together under an ambitious leader: a militia stands guard at home (the town's guards grow), a warband goes after its target, a gang stirs unrest. Groups end when they win, fall below their line, or lose their leader with no one to step up. Players hear when a group forms. Optional: data `causes_rules { dominance: 0.4 }` sparks a league against any side that holds too much of the land. |
| Feel sliders | On the Living world tab (or ask Minerva, `auto_life_feel`): Lives matter, War, Chaos, Gossip, Groups and Monsters. Each moves several of the world's rules at once (War 2 means armies march twice as often, with more defections and revolts); 1 is the world as built. A rule the world has its own setting slider for is left to that slider. |
| Since you were here | When the party arrives in a matched town, the GM gets what happened there since their last visit. |
| Living markets | Shop prices in matched towns follow the sim's market there, on top of the GM's own town level. It is the town against the rest of the world (a siege or a bad harvest shows, the sim's overall drift does not), held to -30%..+60%. |
| Job board | The jobs the sim's towns post, for the GM and players (`auto_life_jobs` for the assistants). |
| Arcs and fate | The GM's arcs table and levers (push, complete, learn). |
| The Architect | A model looks at the world every few days and steers it through the Director, with the GM's story notes. See below. |
| Minds and sway | Minerva reads an NPC's real mind before playing them (`auto_life_mind`) and records the party persuading, threatening, lying to, inspiring, bribing or gifting them after a roll (`auto_life_sway`). |
| 5e table tools | The living world at a 5e table, on the **5e table** GM page and Minerva's `auto_life_5e_*` tools. See below. |

Players get a **News and jobs** page (Home → Addons) with only what they may know.

### The Architect (an LLM steering the world)

The simulation is the only truth; the Architect is a model that reads it and nudges it, so the world keeps serving
the GM's story. It needs Alexandria with model calls for code mods (`d.ai`) and uses the Game Master model by
default (the ALT or main chat model can be picked).

- **When:** as the world lives days (the clock, Catch up, or days by hand) it lives them in steps of *Every* days
  (default 7). After each step the Architect reads a brief (the sidecar's `brief`: the most important news in names,
  wars, the GM's goals and arcs, the people who drive things) and answers with a summary for the GM, up to three
  adventure hooks, and up to *Up to* moves (default 3). A long gap makes at most 12 looks and lives the rest alone.
- **Moves** are Director steps only (act, goal, beat), so the world's rules and protections still hold; the
  Architect can never force past them. It prefers nudges: a thought in someone's head with a reason, a memory, a
  mood, someone setting off or meeting someone.
- **Modes:** off · suggest (every move waits for the GM) · **half** (default: nudges happen at once; a death, a war, a
  town changing hands, a new lord, an assassin, a marriage, someone changing sides or a story beat waits) · auto.
- **Story notes:** what the story builds toward, who must not die yet, what stays secret. They go with every look.
- **Where:** Mods → Living world → The Architect (settings, what it saw, Make it happen / No for waiting moves, its
  last moves), the `auto_life_architect` tool, and a GM note after every look.

Measured with Tencent Hy4 Flash on the small vale: about 20 s per look. In 14 days it summarised the siege and the
goblins without inventing anything, sent a sell-sword to meet the reeve, and turned the reeve against the king
(the story notes asked for his rising), all as secret nudges.

### Minds and sway

`GET mind` (GM) gives a person as the sim has them: who they are, where, how they feel about the party and why,
traits, what drives them, who they love and hate and why, money, fame, power, memories. `POST sway` records the
table working on them: persuade, intimidate, deceive and inspire need the roll's total and DC; bribe and gift need
coins. Their nature decides how far they move (greed for a bribe, bravery against threats, loyalty against turning
on their own side), a bad miss backfires, a threat leaves a grudge, a lie fades in 30 days, and they remember who
tried. Opinions between the sim's own people change what the sim does (who betrays whom); `toward: -1` turns
someone against another person.

### Versions and updates

Releases are this repo's version tags (`v0.6.0`, …); `codemod.json` names the repo as its `source`. Admin → Code mods
→ **Check for updates** says when a newer tag is out. To update: `git fetch --tags && git checkout v<new>` (or
`git pull`) in the folder, then approve it again. Alexandria fingerprints the mod's files and won't run changed code
until an admin approves it. Don't run the tests inside that folder, because fetching the engine there changes the
fingerprint. Admin → Code mods also shows whether the sidecar is up.

### One sidecar for every world

One sidecar serves all of a server's worlds. Each world is saved after every change, so a world nobody asked about
for `LIFE_IDLE_MINUTES` (30) leaves memory and loads again on its next request, and at most `LIFE_MAX_LOADED` (8)
stay loaded at once (least recently used first out).

### World builder (GM page)

The living world can be built from your own world only: your LegendKeeper export and its map picture.
**Mods → World builder**: pick the export you uploaded to one of this world's LegendKeeper sources (or upload a .lk
file), then the map picture. The map's pins become places (kinds from the page folders: `Dungeons/` → dungeon), its
region outlines or labels become regions, and the land is guessed from the picture's colours on a grid: water, height
and biome. Fix it with the brush, add places that have no pin, add or remove roads (proposed over the land; sea links
where no road reaches), set the scale from two places and the km between them, then **Build the living world**. Your
edits are kept when you upload a newer export. Agents can help with the `auto_life_builder` tool (never builds).
Money, goods and factions are not read from the export yet: towns get plain stand-in markets by biome.

### 5e table tools (GM page "5e table")

The sim knows numbers (heads in a lair, a person's power, days on a road, a market's prices); this part says what they
are at a 5e table, with the SRD's own numbers. Everything is GM-only; tell the players what you choose.

| Tool | What it gives |
| --- | --- |
| Stat blocks (`auto_life_5e_npc`) | A named person as the strongest SRD person of their class or role whose CR fits their power (a knight-born with power 12 is a Knight, CR 3; a weak one a Guard). Compendium id, CR, AC, HP, why. |
| Encounter tables (`auto_life_5e_encounters`) | A d100 table for a region (`*` for the whole world), or within some days of a place (default: 2 days around the party), from who is really out there: lairs (a quarter of their heads goes out), raiders and prowlers on the roads, and the patrols and caravans you could meet instead. Each row: its SRD stat block, how many, its XP, and how hard for the party (SRD 5.2.1 budgets). When the sim has 40 goblins out, it says so, and how many of them would be a fair fight. |
| Travel (`auto_life_5e_travel`) | A trip over the sim's roads at a fast, normal or slow pace (SRD travel pace and forced march): miles, days and hours per leg, closed roads, who is on each road now (bands part way along a road say where), the engine's danger on each road (raids, clashes and marches of the last week: quiet to deadly), the kit's estimate of the chance a day of a hostile meeting, and the SRD hazards that fit each road's land, season and weather (falling, climbing, swimming, food and water, temperature). Numbers from a far region, which the sim works out only every few days, are marked rough. |
| Prices (`auto_life_5e_shop`) | The SRD's priced gear at a town's prices: each category follows its goods there against the same goods elsewhere (no iron after a siege: swords are dear). `POST 5e/buy` takes what the party bought out of the sim's stock. |
| Downtime (`auto_life_5e_downtime`) | Crafting, practicing a profession, recuperating, researching and training (SRD 5.1) at the town's prices. Research there turns up what the living world knows (news, leads, minds): you pick. |
| Standing (`auto_life_5e_standing`) | Each side's standing with the party on the -3..+3 faction scale, from what its named people and its lord really think of the party (sway, deeds, the Director). |
| Dungeons (`auto_life_5e_dungeon`) | A dungeon's rank as a CR band, and each floor's monsters (the sim's own kinds and numbers) as stat blocks with XP and difficulty. A kind with no SRD match lists SRD suggestions in the band for you to link. |
| Links (`auto_life_5e_link`) | Which SRD stat block a side, kind, class, role, person or kind of band is. A monster side gets one only by its plain name (goblins are Goblin) or by your link: what a monster is belongs to your world, so it is never guessed. Bandit sides are the SRD Bandit and patrols are Guards until you link another. |
| Rumours (`auto_life_5e_rumours`) | A tavern rumour table (d6 to d20) from the public news that really reached a town. Old or far news comes garbled (numbers grow, a person becomes "one of the <side>", a place becomes its region); each row's truth note, for you only, says what really happened. Hidden or unapproved news never shows. |
| Services (`auto_life_5e_services`) | The SRD 5.1 services the Compendium holds (hirelings skilled and untrained, a night at a poor inn, rations, animal feed, stabling) at the town's prices, and what hirelings cost for some days. |
| Recap (`auto_life_5e_recap`) | Since the last session: the big news, your own records (Director log), the fights the party won (`auto_life_5e_fight`) and XP each. End the session to start the next recap there. |

Settings (`GET/POST 5e/settings`): `party` (the characters' levels), `pace`, `miles_per_day` (24: a sim travel day is a
normal-pace day), `encounter_scale`, and the kit's curves `power_cr`, `families`, `goods`, `rank_cr`, each changeable per
world. What is the SRD and what is the kit's guess is written at the top of `alexandria/srd5e.mjs`, and each answer says
where its numbers came from.

**Credits.** The 5e numbers and the names, CR and prices of monsters and gear come from the System Reference Document
5.1 (and the XP budget per character from SRD 5.2.1) by Wizards of the Coast LLC, licensed under CC BY 4.0
(`alexandria/data/`, built from Alexandria's own SRD modules by `tools/make_srd_index.mjs`, `make_srd_services.mjs`
and `make_srd_hazards.mjs`). What the SRD files do not hold (extreme cold or heat, wind, thin ice, messengers, tolls,
passage, meals) is left out and listed, never filled in from memory. No rules text is copied: the
full cards are in Alexandria's Compendium under the same ids. `GET 5e/credits` gives the attribution.

## What players and the GM see

- **GM:** everything: `status`, `news`, `digest`, `arcs`, and can record deeds (`push`, `complete`, `learn`).
- **Players:** the date, and `news` / `digest` filtered by the sim: only events whose `vis` lets their party
  (`ALX_AUTO_LIFE_PARTY`, default `main`) or their own account know them. Secret plots stay GM-only until a party
  learns of them. With **News you approve** on, only what the GM showed (`GET/POST news/review`). From
  `plots`, only the leads their party found (the GM gets every plot, `plots/here` and `POST plots/add|lead|find|expose|drop`).
- **Minerva and players' assistants** get MCP tools (`auto_life_news`, `auto_life_digest`, and for the GM
  `auto_life_status`, `auto_life_arcs`, `auto_life_push`). They read what the sim did; they never make world state up.

## Tests

`bash test.sh` (at the repo root) runs `alexandria/test/` with Node 22+, against a real sidecar it starts itself.
