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

## The party, the dungeon, the foes (0.2)

- **Looks**: 30 hero looks (`web/looks.png`, recoloured Tiny Dungeon heroes, made by `tools/make-sprites.py`). Each
  player picks theirs with **Look** in the game; the Game Master can change anyone's on the **Set up the game** tab.
- **Who dives**: every player in the world, unless the Game Master unticks them on Set up. Two groups diving at once
  are two delves, each with its own game.
- **Companions**: NPCs the Game Master adds on Set up (from People or by name) with a look, hit points, AC, to-hit and
  damage. They walk with the party and fight in quick fights; their hit points are kept by the mod.
- **Quick fights use the sheets**: hit points from the sheet, AC, the best attack from the Character module (a D&D
  Beyond import or typed in), damage cantrips (Fire Bolt, Sacred Flame...) with the spell attack, and healing spells
  (Cure Wounds, Healing Word) while spell slots last. Attack rolls against AC, crits on a 20.
- **Items not on the sheet**: each player's inventory and the party stash. Healing potions get drunk by a hero who is
  low (their own first, then the stash); a weapon in the pack is used when the sheet has no attacks. **Loot** (Game
  Master) puts what the party found into the party stash.
- **After a fight** the Game Master is asked: **Apply** puts the hit points on the sheets (Alexandria's own sheet
  route, logged) and takes used potions out of the packs; **Just a note** leaves the sheets alone. Changing a player's
  inventory needs "GM edits to player inventories" on in World settings.
- **Foes**: the encounter text picks the foe from the Foes list by name or words ("2d4 giant rats" is Giant rat),
  16 defaults with numbers from the 5e SRD 5.1 (written from memory: check them) plus the Game Master's own, with 20
  foe looks. Text that names nothing gets a foe scaled to the dungeon level.
- **The dungeon plan**: on Set up the Game Master says which room opens off which and each room's kind (hall, stairs,
  shrine, treasure, lair, way out, water, secret); the map is laid out from that. Players only see the doors out of
  rooms the party has been in.
- **Where to go**: players click a room (or a door) to vote; everyone sees "2 want to go", the Game Master sees who,
  and moves the party. Votes clear when the party moves.

## Dungeons from the world, ideas from players (0.3)

- **From a world page** (Game Master, on the Delve page): pick a page (dungeon-looking titles are listed first, or
  search). The world's own model (Minerva) reads it, the pages it links to and the session notes that mention it, and
  drafts a delve: rooms with notes, which room opens off which, room kinds, loot, an encounter table, a signs table,
  traps (trigger, check, effect) and foes boiled down to hit points, AC, to-hit and damage. Room notes it made up
  start with "Guess:". A statblock from another system (an AP/DR one, say) is boiled down and the foe's note says how.
- **Review before saving**: every room, trap and foe is editable, can be removed or added. **Make the delve** saves it
  through the Delve and Tables routes: the delve, its rooms (loot in the notes), traps, the plan, the two tables, and the
  foes into the Foes list (same name = updated). The world page is never changed.
- **Refresh from the page**: a delve made from a page remembers it; Set up shows **Refresh from the page**, which drafts
  again with the delve's rooms in mind. Saving adds new rooms and traps and updates notes and foes; nothing is removed.
- **Player ideas** (players' **Ideas** tab): suggest a foe (with numbers), an item or a 16 x 16 PNG look for their hero
  (a foe can carry a picture too). At most 10 waiting per player. The Game Master sees them on Set up: **Take it** adds
  the foe to the Foes list, the item to the party stash or a player's pack, the picture to the world's looks (and puts
  a look on the player who sent it); **Not this time** declines. The player sees the answer.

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
| `GET /api/worlds/:world/codemods/delve-game/info` | signed in | `{ version, built, play, looks, foeLooks, roomKinds }` |
| `GET /api/worlds/:world/codemods/delve-game/state/:run` | GM, players (running delves) | `{ atRoom, order, fx }`: where the party stands, the rooms' ids in order (so everyone's map is laid out the same: ids only, never names or notes), the last quick fight (numbers only) |
| `PUT /api/worlds/:world/codemods/delve-game/state/:run` | GM | `{ atRoom?, fx? }` (fx: the fight's blows, numbers only) |
| `PUT .../map/:run` | GM | `{ rooms: { id: { from, kind } } }` the dungeon plan (no loops) |
| `POST .../vote/:run` | players | `{ room }` (empty to take it back) |
| `GET .../looks`, `PUT .../looks/:who` | players their own (`me`), GM anyone | `{ look }` 0 to 29, or 100+ for this world's own pictures |
| `GET .../sprites` | signed in | the world's own pictures `{ look, kind, name, png }` (base64 16 x 16 PNG) |
| `GET/POST .../ideas` | GM all, players their own; POST players and GM | `{ kind: foe\|item\|look, name, note, sprite?, hp, ac, hit, damage, words }` |
| `POST .../ideas/:id/approve\|reject` | GM | `{ answer?, owner?, data? }` |
| `GET .../pages?q=` | GM | pages to make a delve from |
| `POST .../draft` | GM | `{ pageId, runId? }` -> `{ draft, sources }` (asks the world's model; 501 on an Alexandria too old to lend it) |
| `POST .../draft/save` | GM | `{ draft, pageId, runId? }` -> `{ runId, rooms, foes, traps }` |
| `GET .../source/:run` | GM | the page a delve was made from |
| `GET/POST .../foes`, `PUT/DELETE .../foes/:id` | GM | the Foes list |
| `GET .../party/:run`, `PUT .../party/:run` | GET: GM (stats), players (names, looks, their own stats); PUT: GM | `{ out, npcs, npcHp }` |

Everything else the game does is the Delve addon's own routes (turn, rooms, enter, traps, lights, depth, end), as the
viewer: the page hands the game the viewer's token by `postMessage` (same origin only, never in a URL).

Tests: `tools/test.sh` (the game, headless, 79 checks), `node --test test/rules.test.mjs` (the mod's rules),
`tools/alexandria-e2e.mjs` (a real Alexandria demo server in a browser).

## Try it alone

Open `web/index.html?demo` from any static server (`python3 -m http.server` in `web/`): the game runs on a pretend
Alexandria in memory (`game/scripts/demo.gd`). `?demo=player` is the player view; `&scene=fight|rest|map|trap` sets
up a moment for pictures.

## Tests

- `tools/test.sh`: 79 headless Godot checks (map layout, quick fights, the demo, GM and player views).
- `node --experimental-strip-types code-mods/delve-game/tools/alexandria-e2e.mjs . [out]` (from the repo root, with
  `web/dist` built): installs the mod in a fresh Alexandria demo, plays as the GM and a player in Chromium, checks the Delve log and the mod's state, and takes
  screenshots. 51 checks.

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
