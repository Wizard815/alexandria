# Delve

An addon (`delve`) for running a dungeon crawl turn by turn. Open it from **Delve** in the menu.

## Turns

A delve counts time in **turns** of 10 minutes on the world clock. The GM presses:

- **Explore**, **Search** or **Other**: one turn;
- **Rest**: six turns (an hour).

Each turn moves the world clock, so the calendar, the weather and faction turns keep up.

## The encounter die

Every few turns (2 by default) the encounter die is rolled:

| d6 | What |
| --- | --- |
| 1 | an **encounter**, rolled on the delve's encounter table |
| 2 | a **sign** of what lives here, rolled on its sign table |
| 3-6 | nothing |

Both tables are Random tables, so they can roll on other tables and roll dice in their text. A new delve makes a
starter **Delve encounters** table if the world has none, and uses **Dungeon dressing** (a Random tables starter)
for signs. Point a delve at your own tables when you make it. The rolls are for the GM; players only read "You
hear something coming."

## Lights

Anyone can light a torch (6 turns), a candle (6), a lantern flask (36) or a light spell (6); the GM can also add an
everburning light. Lit lights burn down with each turn. The log says when one is guttering (one turn left) and when
it goes out. A player can put out or light their own light; only the GM sets how long one has left.

## Rooms

Add rooms as the party finds them. **Enter** marks an unexplored room explored. A room marked **cleared** can be
**restocked** when the party comes back after the restock time (7 days by default): a 1 or 2 on a d6 means
something moved in, rolled on the encounter table. Players see explored rooms only, and a restocked room looks
cleared to them until they meet what is inside.

## Traps

The trap builder has **Blocks** (when, check, on a fail, acts in initiative on) and a **Tree**. Mark a trap
**Found**, **Spring** it (the log says what it does), and **Add to initiative** puts a trap that keeps acting into
the combat tracker. Players see found and sprung traps only, and a trap's check never.

## Weather and lights

The first log line notes the weather outside, from Weather and Sky. Three light cues show under
**Lights → Event hooks → From other addons**: something comes (an encounter or a sprung trap), a light is about
to go out, a light goes out.

## Assistants

`delve_status` (everyone; players see the party's view) and `delve_turn` (GM).

## Game view (Lantern Deep)

Approve the Lantern Deep code mod ([code-mods/delve-game](../code-mods/delve-game/README.md), under **Admin → Code mods**) and the Delve page gets
**Game** and **Lists** tabs. **Game** shows the delve as a little pixel dungeon built from its rooms: the Game Master
clicks a room and the party walks there (a turn per room, with the same encounter checks, burning lights, restocks
and traps as the buttons), quick fights for small encounters, Search, Rest by a campfire, a torch. Players watch the
same dungeon with only the rooms they found. **Open in a window** pops it out for a second screen. **Lists** is the
page as it was. The Game Master also gets **Set up the game**: who is diving, companions (NPCs who fight with the
party), the dungeon plan (which room opens off which, room kinds) and the Foes list. Quick fights there use the
sheets (hit points, AC, attacks, cantrips, healing spells) and the healing potions in packs and the party stash, and
ask the Game Master before putting hit points on the sheets. Players pick one of 30 looks and vote on where to go.
**From a world page** drafts a delve from a dungeon page (and the sessions that mention it) with the world's model;
the Game Master reviews and edits it before it is saved, and can refresh it from the page later. Players can suggest
foes, items and their own 16 x 16 hero pictures on an **Ideas** tab; the Game Master takes or leaves each.
The party moves by clicking rooms, arrow keys or on-screen arrows. Doors can be locked (pick, break or a spell), traps
go off as quick-time saves and found ones can be disarmed: the rolls reach players as the standard roll prompt. Fights
can be played turn by turn on a small board, in initiative order (players roll once per dive), with the foes run by
the Game Master or by a simple mind; the fight shows in the Combat tracker. On the board a hero at 0 HP rolls death saves (friends
can stabilize or heal them), conditions (prone, restrained, paralyzed and the rest) change attacks, moving and turns,
casters cast the spells on their sheet and in the spell book with its spell slots (or with mana, in a world with the
MANA house rule on), and the Combat page's turn and effects follow the board. After the fight the Game Master's Apply
card puts hit points, spent slots or mana and changed conditions on the sheets.
Without the mod the page is unchanged.
