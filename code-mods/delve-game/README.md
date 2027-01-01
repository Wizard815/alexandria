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

## Turn by turn (0.4)

- **Moving**: click a room, or use the arrow keys / WASD, or the on-screen arrows: the party goes through the door that
  way. For players the same keys are a vote.
- **Locked doors**: on Set up, a DC on a room locks the door into it (drafts from a page set one when the notes mention a
  locked or stuck door). Walking in asks the Game Master: **Pick it** (Sleight of Hand), **Break it** (Athletics; loud, it
  takes a turn and the encounter die may roll), **A spell** (it opens) or **Turn back**. Rolls go to the players as
  Alexandria's roll prompt (a quick event with a timer: roll in the app or tap the dice rolled at the table, the sheet's
  bonus filled in); for a lock the first to roll tries. **Roll for them** rolls for whoever hasn't. Players see that a
  door is locked, never its DC.
- **Traps**: when a hidden trap goes off the card offers **Quick save**: everyone gets the save from the trap's check
  ("DEX save DC 14") with a 10 second timer; too slow is a fail. Who fails takes the effect's dice (half on a save when
  the effect says half), then the Apply card puts it on the sheets. A found trap in the room gives **Disarm** (Sleight of
  Hand, the first to roll tries; missing by 5 or more sets it off; it takes a turn).
- **Initiative**: each player rolls once per dive (the roll prompt), companions are rolled by the game; the mod keeps it
  for the whole delve. Foes roll when each fight starts.
- **Turn by turn**: the encounter card's third way. The fight moves to a board (11 x 7 cells, a few pillars). In
  initiative order each fighter moves up to 6 cells (diagonals count 1) and takes one action: an attack (the sheet's
  weapons and attack cantrips; bows and cantrips reach far), a healing spell, a potion (theirs, then the party stash) or
  Dash. Click a cell to move, a foe to attack (the hero walks into reach first when it can), a friend to heal. A player
  runs their own hero; the Game Master runs companions and the foes, or leaves the foes to their simple mind (close in,
  hit the weakest in reach, run when nearly dead): **Foes: AI / GM**. The mod rolls every die, so everyone's board is the
  same. The fight shows in the Combat tracker while it lasts. When it ends (or **End fight**) the hit points and drunk
  potions go to the Apply card, and a won fight clears the room. **Quick fight** and **At the table** are still there.

## Death saves, conditions and spells (0.5)

- **Death saves**: a player's hero at 0 HP is dying, not out of the fight. On their turn the bar only has **Death save**
  (10 or more a success, a 1 two failures, a 20 back up with 1 HP); pips under the hero show them. Three successes and
  they are stable, three failures and they are dead. A hit on a dying hero is a failure (a crit two, and any hit from
  next to them is a crit); damage of their max HP or more kills. A friend next to them can **Stabilize** (Medicine,
  DC 10), and a heal or a potion brings them back. A hero who starts the fight at 0 HP starts dying.
- **Conditions**: prone, poisoned, frightened, blinded, restrained, grappled, paralyzed, stunned, asleep, incapacitated
  and invisible do what 5e says to attacks (advantage, disadvantage, a crit from next to a paralyzed or sleeping
  creature), moving (none when restrained or grappled; standing from prone takes half the move) and turns (paralyzed,
  stunned, asleep and laughing lose them). Some last a number of rounds, some until a save at the end of each of the
  creature's turns. Heroes start with the ones on their sheet; a foe's hit can give one (the Wolf knocks prone on a
  failed DC 11 Strength save: a foe's `rider` in the Foes list); the GM's **Condition** puts one on anyone or takes it
  off. A tag over a unit shows its first condition.
- **Spells from the sheet**: **Spells** lists the spells on the hero's sheet that the board knows (19 of levels 1 to 5,
  from magic missile and bless to fireball and hold monster, checked against the SRD 5.1: `alexandria/rules.mjs` SPELLS), cast with the sheet's spell
  slots: the Counters rows the player ticks ("Spell slots L1", "Pact slots (L2)"), else the D&D Beyond import's own
  slots. The lowest slot that fits is used (a higher one adds the spell's dice); click a foe, a friend or a cell. Areas
  hit everyone in them, friends too, with a save against the hero's spell save DC. Concentration ends when the caster
  fails a Constitution save after damage, drops, or casts another.
- **The Combat page**: the tracker's turn follows the board's, conditions show as effects with their rounds, and
  **Next** on the Combat page ends the board's turn. Players' moves reach the tracker when the GM's game next looks
  (about a second).
- **After the fight** the Apply card also lists who is still dying, stable or dead, the conditions the fight gave or
  ended, and the spell slots spent: **Apply** takes the slots off the sheet and changes those conditions (others, like
  exhaustion, stay).

Not yet: reactions and opportunity attacks, more than one attack per foe, foe spells.

## Mana worlds and the spell book (0.6)

- **The spell book**: the spells a hero knows in Alexandria's own spell book (**Spells** page) join the ones on their
  sheet, so a hero with no D&D Beyond import casts too. Their spell sheet's level and casting ability give the spell
  attack and save DC when the sheet has none, and a known cantrip (Fire Bolt...) is an attack.
- **Mana instead of slots**: in a world with the MANA house rule on (**Spells → Mana**), heroes cast with their mana
  pool, not slots. Each spell button shows its mana cost (the GM's cost for that spell, else the world's cost table;
  a level higher adds the table's step), the bar shows **MANA now/max**, and the highest level mana allows at their
  level is kept. Overdraw follows the world's setting.
- **After the fight** the Apply card lists the mana spent, and **Apply** takes it off the hero's pool through the
  spell book, so its log shows "Lantern Deep" as the reason.

The board uses the plain mana cost: the MANA rules engine's extras (surges, dual casting, components) stay on the
**Spells** page.

## A cleaner screen, the fight board, dungeons from templates (0.7)

- **The screen**: room names on plates, a map key (**KEY**), the clock (turn, time, next encounter check) after the
  dungeon's name, lights with a meter, buttons in groups, the log in its own panel.
- **The fight board**: the order across the top from whose turn it is (portraits, HP bars, death save pips, a dot
  per condition), **ACTION** and **MOVE** pips under the board, a tip over a unit with its full condition names and,
  for the Game Master, the chance to hit with the picked attack (players see the bonus and damage only: foes' AC is
  hidden). The Game Master's tools sit apart on the right; **End turn** is alone at the bottom right. There is no bonus
  action: the board does not model one.
- **From a template** (Delve page): pick a template (five-room dungeon, tomb, monster lair, bandit hideout, ruined
  temple) and a size, a premade dungeon (The Sunken Crypt, Goblin Warren) or one of the world's own templates (**Keep
  as a template** on Set up the game). Give the party's level and size: fights are sized to the 5e XP budget per
  character (SRD 5.2.1: low, moderate, high), traps to the SRD trap DCs and damage, and the draft shows each room's
  fight against the budget. **Roll again** for another seed; edit, then **Make the delve**.
- **Doors and loops**: a room's door is open, a door, stuck (break it), locked (pick, break or a spell) or secret
  (search: Perception against its DC). Players never see a room behind a secret door until it is found. A room can
  also join another (a loop), drawn as a second corridor. A room can hold foes: they start a fight when the party
  walks in, until the room is cleared. A mixed group ("1 ogre and 2 orcs") fights as written, 6 foes at most.
- **Listen** (Game Master): Perception DC 12, a turn passes, and you hear what waits next door. **Search** also looks
  for secret doors out of the room. The encounter die is the Delve addon's (every 2 turns by default: 1 something
  comes, 2 a sign); the clock moves only when the party does something, so it needs no pause.

## A foe's health (0.8)

- Players never get a foe's hit points, on screen or from the routes: the bar drops in steps and the tip says how it
  looks, in the Combat page's words (unhurt, hurt, bloodied at half, near death at a quarter). Damage numbers still
  show. The Game Master sees everything.
- **Health check** (any hero, any distance, uses the action): click a foe and roll Insight. 12 or more shows that
  foe's hit points to the whole party until the fight ends; its AC stays hidden. A miss shows nothing, and they can
  try again on a later turn.
- **Other heroes**: a player gets their own hero's numbers only. Another hero shows how hurt they look, their
  conditions and their death save pips, never their hit points, AC, attacks or spells.
- **Rolls**: everyone sees hits, misses, damage and made or failed saves; the die and its total go to the player who
  rolled it and the Game Master. Death saves show to all.
- The Combat page follows its own world setting for monster health (words by default).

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
| `PUT .../map/:run` | GM | `{ rooms: { id: { from, kind, door?, lock?, open?, links?, content?, foes? } } }` the dungeon plan ("opens off" has no loops; `links` add them); `lock` is the DC of a locked, stuck or secret door |
| `GET .../templates` | GM | `{ templates, premade, own }` |
| `POST .../templates/draft` | GM | `{ id, size?, level?, party?, seed? }` -> `{ draft, check }` (the XP check) |
| `POST .../templates/check` | GM | `{ draft, level?, party? }` -> the XP check again |
| `POST .../templates`, `DELETE .../templates/:id` | GM | `{ runId \| draft, name, level? }` keep a delve or a draft as a template |
| `GET .../fight/:run` | GM, players | the fight (a player: their own hero's numbers and rolls only), and for the GM `result` when it is over |
| `POST .../fight/:run` | GM | `{ foes, ai }` starts a fight (initiative from the dive), adds it to the Combat tracker |
| `PUT .../fight/:run` | GM | `{ ai }` who runs the foes |
| `POST .../fight/:run/act` | the hero's player, GM | `{ unit, move: [x, y] \| attack: { target, option } \| cast: { spell, level?, target?, targets?, cell? } \| heal: { target } \| potion: { target? } \| stabilize: { target } \| insight: { target } \| deathSave \| dash \| end }` |
| `POST .../fight/:run/cond` | GM | `{ unit, name, rounds?, off? }` a condition on or off |
| `POST .../apply/:aid` | GM | `{ spent: { '1': n, pact: n, mana: n }, add, remove }` spell slots (or mana) and conditions from a fight onto a player's sheet |
| `POST .../fight/:run/end` | GM | `{ fled? }` -> `{ result }` (hit points before and after, potions drunk) |
| `POST .../vote/:run` | players | `{ room }` (empty to take it back) |
| `GET .../looks`, `PUT .../looks/:who` | players their own (`me`), GM anyone | `{ look }` 0 to 29, or 100+ for this world's own pictures |
| `GET .../sprites` | signed in | the world's own pictures `{ look, kind, name, png }` (base64 16 x 16 PNG) |
| `GET/POST .../ideas` | GM all, players their own; POST players and GM | `{ kind: foe\|item\|look, name, note, sprite?, hp, ac, hit, damage, words }` |
| `POST .../ideas/:id/approve\|reject` | GM | `{ answer?, owner?, data? }` |
| `GET .../pages?q=` | GM | pages to make a delve from |
| `POST .../draft` | GM | `{ pageId, runId? }` -> `{ draft, sources }` (asks the world's model; 501 on an Alexandria too old to lend it) |
| `POST .../draft/save` | GM | `{ draft, pageId, runId? }` -> `{ runId, rooms, foes, traps }` |
| `GET .../source/:run` | GM | the page a delve was made from |
| `GET/POST .../foes`, `PUT/DELETE .../foes/:id` | GM | the Foes list (`save?`, `rider?: { cond, save, dc, rounds? }`) |
| `GET .../party/:run`, `PUT .../party/:run` | GET: GM (stats), players (names, looks, their own stats); PUT: GM | `{ out, npcs, npcHp, init, disarmed }` |

Everything else the game does is the Delve addon's own routes (turn, rooms, enter, traps, lights, depth, end), as the
viewer: the page hands the game the viewer's token by `postMessage` (same origin only, never in a URL).

Tests: `tools/test.sh` (the game, headless, 136 checks), `node --test test/*.test.mjs` (the mod's rules, the turn-based fight, templates),
`tools/alexandria-e2e.mjs` (a real Alexandria demo server in a browser).

## Try it alone

Open `web/index.html?demo` from any static server (`python3 -m http.server` in `web/`): the game runs on a pretend
Alexandria in memory (`game/scripts/demo.gd`). `?demo=player` is the player view (`?demo=player&scene=check` a health check); `&scene=fight|rest|map|trap` sets
up a moment for pictures.

To play it for real without a server of your own, `tools/playtest.mjs` starts a throwaway Alexandria (the made-up
demo world, fake models, data thrown away on Ctrl+C) with this mod approved, a delve ready to dive and three players'
sheets: Jessamine with spells and slots, Anselm poisoned, Tomas at 0 HP. `--mana` makes it a mana world.

```
npm ci && npm --prefix web ci && npm run build          # once, in the Alexandria checkout
node --experimental-strip-types code-mods/delve-game/tools/playtest.mjs [--port 8495] [--mana]
```

It answers on every address of the machine, so players can join from other devices on the LAN.

## Tests

- `tools/test.sh`: 142 headless Godot checks (map layout, quick fights, the demo, GM and player views).
- `node --experimental-strip-types code-mods/delve-game/tools/alexandria-e2e.mjs . [out]` (from the repo root, with
  `web/dist` built): installs the mod in a fresh Alexandria demo, plays as the GM and a player in Chromium, checks the Delve log and the mod's state, and takes
  screenshots. 108 checks.

## Files

| Path | What |
| --- | --- |
| `game/scripts/main.gd` | the game: drawing, walking, cards, buttons, HUD |
| `game/scripts/layout.gd` | rooms → a dungeon map (seeded; adding a room never moves old ones) |
| `game/scripts/battle.gd` | quick fights (seeded, so players replay the GM's fight exactly) |
| `game/scripts/backend.gd` | Alexandria's routes; `demo.gd` the pretend Alexandria |
| `game/scripts/words.gd` | every word on screen |
| `alexandria/index.mjs` | the code mod |
| `alexandria/templates.mjs` | templates, premade dungeons, the XP budget check |

Art: Kenney's Tiny Dungeon and KenPixel font, CC0 (`game/assets/CREDITS.md`). The code is Alexandria's, under its
licence.
