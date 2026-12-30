# Auto-Life TTRPG

A world kit for tabletop role-playing games, built on the [Auto-Life](https://github.com/Wizard815/auto-life)
living-world engine. It builds a world from its lore and keeps it on that lore while it runs, so a GM's world keeps
living between sessions: rulers rise and fall, groups form around shared causes, rumours travel, and the lore's
fixed points still happen. It is meant to run behind [Alexandria](https://github.com/Wizard815/alexandria), and lives
here until it works as a full Alexandria mod.

Auto-Life itself is the engine for video games; this kit is its tabletop brother. The kit never changes the engine:
it plugs into three small hooks the engine offers (`add_module`, `has_module`, `allows`), and a world without the
kit's data runs exactly as it would without the kit.

Design: [docs/world-building.md](docs/world-building.md).

## Upstream

**Upstream: [Wizard815/auto-life](https://github.com/Wizard815/auto-life)** (main). This repo is its tabletop
downstream: the engine is not copied in, it is pinned by commit in [engine.json](engine.json) and fetched by
`tools/get_engine.sh` (gitignored copies). The two stay in lockstep (owner rule) until the owner says to diverge:
one engine, this kit on top, no tabletop code in the engine.

- After each push to upstream main: `bash tools/check_upstream.sh --repin` on a branch, then a pull request.
- In a clone, the engine repo is the `upstream` remote (fetch only):
  `git remote add upstream https://github.com/Wizard815/auto-life.git && git remote set-url --push upstream no-push`.
- Engine changes the kit needs are asked of upstream, never made here.

## Use

```gdscript
var w := LifeWorld.new(data)
var kit := LifeKit.attach(w)      # after a load too: LifeKit.attach(w), then w.from_bytes(save)
print(kit.report_text())          # every feature: on, partly on (and what it works without), off (and why), not built
```

## Built

| Feature | Data | State |
|---|---|---|
| kit manifest and report | `addons/auto_life_world_kit/kit.json` | built |
| world rules and protected | `canon` | built: `law` (world rules: never war, peace, marriage, founding... by sides, peoples, tags, law), `protected` people and places with modes `law`, `fate_bound` (holds in about 99% of worlds, gives way to players) and `players_only`; players act through `canon.as_player(...)`; breaks are kept for fate to work around; a protection can last only `while` an arc beat waits |
| arcs, plots and quests | `arcs`, `arc_rules` | built: beats with roles and three 1–10 tiers (difficulty, importance, fate); holds that drift when what a beat rests on breaks; the quest push formula; on its day a beat happens, or a stand-in fills an empty role, or it waits inside its window, or its echo happens, or it is turned; the lead-up leans the world toward it; plans already in motion; clues in the talk; quests the players complete; drivers: in the lead-up the people in a beat's roles go to its place by road, the side of a fated war gathers men, drivers stay committed (no defecting or founding while their beat waits), and a plot's drivers leave traces in the talk; `protect: [roles]` keeps a beat's people alive by the world's hand until it happens (players still can, and it reroutes); storylets: a beat's `options` are different ways the moment can come, each with `requires`, and the beat takes one the world allows; `gist` story points let later beats branch on what happened |
| peoples | `peoples` | built: races and cultures for named people only (the crowd stays counts): a people per person from their own data, class, faction or home place (with shares), trait leans, their own old age (long-lived folk outlive the engine's old-age check, short-lived die sooner), likes and hates carried into faction feelings, who may marry whom, who will serve whom (where the engine says who a turncoat goes to), and an info card. On engines with the join gate and naming hook (auto-life 41982f3 on): serve applies to every change of side, and `names` pools name each people's newcomers (feature-detected; older engines skip them) |
| causes and groups | `causes` | planned |
| feel sliders | `macros` | planned |

## Events

Every event the kit makes carries the keys agreed with Auto-Life for all events:
- `vis`: who may know it: `["all"]`, or for a secret arc `["gm"]` plus `"party:<id>"` for each party that has learned
  of it (`arcs.learn(arc, who)`);
- `because`: a short machine-made reason ("Bram was gone, so Ela stood in", "it was turned by party1", "what it rests
  on broke (at peace crown / rebels)").

Clues are for everyone, and their `because` gives nothing away.

## Alexandria

This repo is also an Alexandria code mod: clone it into Alexandria's code mods folder and run the sidecar (Godot
headless, `server/`). See [alexandria/README.md](alexandria/README.md). Nothing goes into Alexandria's own repo.

## Engine and tests

The engine is not copied into this repo. `engine.json` pins the Auto-Life commit the kit runs on, and
`tools/get_engine.sh` fetches it (with two test worlds) into gitignored folders.

```bash
bash test.sh        # fetches the engine if needed, then runs every tests/test_*.gd on a local copy with Godot 4.7
```

Set `GODOT=/path/to/godot` if Godot is somewhere else. To try another engine without changing the pin:
`ENGINE_REPO=/path/to/auto-life ENGINE_COMMIT=main bash test.sh` (a URL or a local checkout, a commit or a branch).

## Staying in step with Auto-Life

The game Auto-Life and this kit move together until they are ready to diverge: one engine, two layers. Generic sim
mechanics go into the engine (github.com/Wizard815/auto-life, main); the tabletop layer stays here. After every engine
change on main, run:

```bash
bash tools/check_upstream.sh --repin    # tests the kit on auto-life main, and moves the pin there if every check passes
```

## Changes

`main` takes changes only through pull requests: work on a branch, run `bash test.sh`, open a PR. A PR is merged once
every check passes.

## License

Source-available under the [PolyForm Shield License 1.0.0](LICENSE); [LICENSING.md](LICENSING.md) explains it in
plain English.
