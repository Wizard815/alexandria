# Lantern Deep

The Delve addon of Alexandria as a little video game: a top-down pixel
dungeon built from the delve's rooms, the party walking room to room by torchlight, quick fights for small
encounters, traps that spring, a campfire to rest by. Made in Godot 4.7, played in the browser inside Alexandria's
Delve page. Names and words are placeholders (`game/scripts/words.gd`).

This folder is an Alexandria **code mod** (docs/CODE_MODS.md): `codemod.json` + `alexandria/index.mjs`, the Godot
project in `game/`, and its web build in `web/`.

## How it plays

**Game Master**
- Click a room: the party walks there through the corridors. Each room on the way is one Delve turn: the world clock
  moves 10 minutes, the torches burn down, the encounter die rolls when a check is due, and the room is entered
  (a cleared room may be restocked, as the Delve addon decides).
- **Something comes**: the foes show up around the party. **Quick fight** plays it out in a few seconds (one more
  turn); a win clears the room and the result goes in the Delve log. **At the table** leaves it to you (go to Combat).
- **A hidden trap** in the room you walk into asks: **It springs** or **They spot it**.
- **Search** (a turn; asks about any trap still hidden here), **Rest** (an hour by a campfire, six turns), **+Torch**,
  **Down** a level, **Map** (the whole dungeon; the mouse wheel does it too), **Leave**.
- Unexplored rooms show dim with a "?"; hidden traps blink red only for you.

**Players** see the same dungeon from the party's eyes: only rooms the party found, lit by the torches they carry
(the light shrinks as a torch gutters), the party walking when the Game Master moves it, quick fights replayed, and
what happens. They can light their own torch.

The quick fight never changes hit points: it decides how the fight looks and whether the party wins, and the note in
the log says about how much damage the party took, for the Game Master to use or ignore.

## Install in Alexandria

Needs Alexandria with the Delve addon and code mods.

1. Running from the repo it is already in the code mods folder. In Docker, copy this folder to `/data/code-mods/delve-game`
   (or point `ALX_CODE_MODS_DIR` at a folder that has it).
2. **Admin → Code mods**: approve it, then restart Alexandria.
3. Open **Delve**: it now has **Game** and **Lists** tabs. **Open in a window** pops the game out (a second screen
   or the table's TV).

The built game is in `web/` already. After changing the game, run `tools/build-web.sh` (Godot 4.7.2 and its web
export templates) and approve the mod again (its files changed).

## What the mod adds to Alexandria

| Route | Who | What |
| --- | --- | --- |
| `GET /codemod-games/delve-game/<file>` | anyone | the built game (public files, gzipped; may sit in a frame on Alexandria's own pages) |
| `GET /api/worlds/:world/codemods/delve-game/info` | signed in | `{ version, built, play }` |
| `GET /api/worlds/:world/codemods/delve-game/state/:run` | GM, players (running delves) | `{ atRoom, order, fx }`: where the party stands, the rooms' ids in order (so everyone's map is laid out the same: ids only, never names or notes), the last quick fight (numbers only) |
| `PUT /api/worlds/:world/codemods/delve-game/state/:run` | GM | `{ atRoom?, fx? }` |

Everything else the game does is the Delve addon's own routes (turn, rooms, enter, traps, lights, depth, end), as the
viewer: the page hands the game the viewer's token by `postMessage` (same origin only, never in a URL).

## Try it alone

Open `web/index.html?demo` from any static server (`python3 -m http.server` in `web/`): the game runs on a pretend
Alexandria in memory (`game/scripts/demo.gd`). `?demo=player` is the player view; `&scene=fight|rest|map|trap` sets
up a moment for pictures.

## Tests

- `tools/test.sh`: 47 headless Godot checks (map layout, quick fights, the demo, GM and player views).
- `node --experimental-strip-types code-mods/delve-game/tools/alexandria-e2e.mjs . [out]` (from the repo root, with
  `web/dist` built): installs the mod in a fresh Alexandria demo, plays as the GM and a player in Chromium, checks the Delve log and the mod's state, and takes
  screenshots. 20 checks.

## Files

| Path | What |
| --- | --- |
| `game/scripts/main.gd` | the game: drawing, walking, cards, buttons, HUD |
| `game/scripts/layout.gd` | rooms → a dungeon map (seeded; adding a room never moves old ones) |
| `game/scripts/battle.gd` | quick fights (seeded, so players replay the GM's fight exactly) |
| `game/scripts/backend.gd` | Alexandria's routes; `demo.gd` the pretend Alexandria |
| `game/scripts/words.gd` | every word on screen |
| `alexandria/index.mjs` | the code mod |

Art: Kenney's Tiny Dungeon and KenPixel font, CC0 (`game/assets/CREDITS.md`). The code is Alexandria's, under its
licence.
