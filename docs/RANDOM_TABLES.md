# Random tables and decks

The addon `random-tables` (feature folder `librarian/src/features/tables`) gives every world its own roll tables and
card decks. Other addons roll on them by name, so the GM can swap any table they use for their own.

## Tables

- **Die:** d4, d6, d8, d10, d12, d20, d100, d66 (tens and ones), 2d6, 3d6, or weights (no die; each row has a weight).
- **Rows** cover numbers (`min` to `max`). The editor lists numbers that no row covers, or that two rows share.
- **Rolling on another table:** `[[Gems]]` in a row rolls on the table called Gems; `2x [[Gems]]` rolls twice. A missing
  table shows as `[[Gems?]]`. Rolls stop 10 tables deep and after 60 rolls, so a table that calls itself cannot loop.
- **Dice in the text:** `` `2d6` `` or `` `1d4+1` `` in a row becomes a number when it is rolled.
- **Who sees it:** GM only, or the party. A party table never reveals a GM table it calls (it shows `[[Name?]]`).
- **I rolled:** a player or the GM can type the number they rolled with real dice instead of letting Alexandria roll.

## Paste a table

Tables → Paste a table reads:

- numbered lines: `1-3 Goblins`, `01–05. Wolves`, `6: Bats`, `00 Dragon` (00 is 100 on a d100),
- a first line like `d6 Strange smells:` as the name,
- CSV: `1,4,Rain` or `1-4,Rain`,
- a Foundry VTT roll table export (JSON),
- a plain list (one row per line; a standard die when the count fits one, otherwise weights).

It shows a preview first and saves nothing until the GM presses Save.

## Decks

A deck is a list of cards with a draw pile, a discard pile, cards face up on the table, and a private hand per player.
The GM draws face up, deals to a player, discards, shuffles the discards back in, or gathers everything and shuffles.
With **Players may draw** on, players draw into their own hand. Players see the face-up cards, their own hand and how
many cards everyone else holds, never another player's hand.

## Where you can roll

- The Tables page (GM: Play → Tables; players: At the table → Tables).
- Session chat: `/table gems` rolls a table, `/draw fortune deck` draws a card face up.
- Minerva and Squire: `list_tables`, `roll_table`, `make_table` (GM), `draw_card` (GM).
- Other addons, in code: `rollTableByName(db, worldId, name)`, `findTable`, and `ensureTable` to seed a default table.

## Starter tables

Add starter tables installs twelve tables we wrote for Alexandria (tavern tonight, townsfolk, trinkets, gems, small
treasure, wilderness signs, dungeon dressing, weather words, NPC mood, rumour seeds, complications, omens) and a
Fortune deck. Names the world already has are skipped.
