# Handoff: Auto-Life TTRPG (the tabletop kit and Alexandria addon)

Written 2026-12-24. Read this first if you are a model or person picking the work up cold.

**Which branch to start from:** `main`, once the pull request from `handoff` to `main` is merged. Until then, `handoff`,
which is `main` plus the whole stack of open pull requests, on main's engine version.

## What this is

A kit on top of the [Auto-Life](https://github.com/Wizard815/auto-life) engine that keeps a tabletop world living
between sessions and on its own lore. It is also an [Alexandria](https://github.com/Wizard815/alexandria) code mod: a
headless Godot server (the sidecar) runs the world, and the mod connects it to the app.

| Where | What |
|---|---|
| `addons/auto_life_world_kit/` | The kit. `life_kit.gd` (loads features), `life_canon.gd` (world rules), `life_arcs.gd` (plots), `life_peoples.gd`, `life_builder.gd` and `life_lore_reader.gd` (world from a LegendKeeper export and map), `life_director.gd` (the GM's hand), `life_minds.gd` (what an NPC thinks, and swaying them) |
| `server/` | The sidecar: `life_server.gd` (HTTP), `life_service.gd` (routes), `life_builder_service.gd`, `life_world_view.gd` |
| `alexandria/` | The mod: `index.mjs` (routes, hooks, assistant tools), `architect.mjs` (the model that steers the world), `pages/` |
| `codemod.json` | The mod's id, version (0.7.0) and its switchable plugins |
| `engine.json` | The exact engine commit. The engine is fetched, never copied in |
| `docker/` | The sidecar image and an example compose override for Alexandria |
| `docs/world-building.md` | The design |

## Check

```bash
GODOT=/path/to/Godot_v4.7.2-stable_linux.x86_64 bash test.sh                       # everything; needs rsync and node
GODOT=... bash test.sh tests/test_minds.gd                                         # one file
bash tools/check_upstream.sh --repin                                               # move to a newer engine
```

On `handoff`, 2026-12-24: every kit test and the 12 mod tests pass, on engine 3938bbf.

## What the `handoff` branch brings in

| PR | Branch | What |
|---|---|---|
| #4 | `claude/project-thread-ttuy3y` | Mod 0.6.0: plugins (news, arrivals, market, jobs, arcs), GM and player pages |
| #9 | `world-builder` | A living world from a LegendKeeper export and its map picture |
| #10 | `engine-parts` | Place cards, dungeons, weather, GM levers |
| #12 | `lore-guess` | First guess of sides, people, towns and goods from the lore pages |
| #14 | `director` | The Director: GM acts, NPC goals, story beats |
| #16 | `claude/project-thread-ttuy3y-architect` | The LLM Architect, NPC minds and swaying them |

Also in it: a fix for bribes and gifts. The newer engine stores money as whole units, 100 to a coin, and
`life_minds.gd` still counted in coins, so bribes did nothing. Its test is updated to match.

The mod needs Alexandria's code-mod plugins and pages (Alexandria PR #91). They come in with
Alexandria's own `handoff` pull request.

## Merging

`main` takes pull requests with one approving review from the owner. Merge this after Alexandria's `handoff` pull
request. The six above can then be closed. The owner pushes version tags.

## What to do next

1. Run the mod inside Alexandria with a real sidecar.
2. Point the Architect at a local model (Alexandria job `gm`) and time a look. It took about 20 seconds with a hosted
   model on a tiny world; big worlds and local models are untested.
3. Done (its own pull request): the kit's own dice (`life_peoples`, `life_arcs`, `life_canon`) use the engine's
   `LifeRng` through `LifeKitDice` (FNV-1a 64 keys). It changed those results once.
4. Done: a queue where the GM approves news (plugin `review`), conspiracies with leads (kit `conspiracies`,
   plugin `plots`), and causes and groups (kit `causes`, plugin `causes`; not yet: groups taking land and becoming
   realms, merging, player parties as groups), and feel sliders (kit `macros`, plugin `feel`).

## Known problems

- The world builder guesses roughly: a compass rose can read as land, climate runs too cold, some words make the wrong
  person a lord. The GM fixes these on the World builder page.
- Built worlds have no wars yet: every side's aggression is 0.1. Whether rivals should fight is the owner's call.
- The shop market's prices use the engine's coin readers. Job rewards are already in coins.

## Rules

- No tabletop code in the engine, and no engine changes from here. Ask for them in the engine repo.
- The simulation decides what happens. A model may only propose, and only through the Director.
- Never invent lore, and never copy a real campaign's lore or `.lk` files into a repo. GM-only stays GM-only.
- In anything Alexandria shows: Game Master, TTRPG, 5e. Never "D&D" or "DM".
- License PolyForm Shield. This repo is public: no keys, home addresses or paths.
