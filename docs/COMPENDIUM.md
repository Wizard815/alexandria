# The Compendium

One searchable list of every spell, weapon, armor, item, monster, condition
and rule a world has, whatever it came from. The Game Master and the players
both have it (World → Compendium, and Compendium in the player menu). It
replaces the old Rules page: `rules?term=<id>` links still open it.

## Where things come from

Each entry carries a source tag:

| Tag | What it is | Turned on by |
|---|---|---|
| Core rules | The built-in 5e rules: SRD 5.2 (2024) or SRD 5.1 (2014) | Books and sources, or World settings → Game module |
| Add-on book | A book in the server's content library (an Open5e book such as Tome of Beasts or Deep Magic) | Books and sources: each book is its own switch |
| Import | A module the Game Master imported, or spells and items imported from a file | Books and sources (modules); always on (spells, items) |
| Mod | Rule text from a mod or house rule that is on | The mod being on |
| Homebrew | A spell or item made in this world | Always on; spells are Game Master only until shown to players |

The core rules and each add-on book are separate modules, not one big pack:
the Game Master turns each one on or off per world and puts them in order.
When two books have an entry with the same name, the one higher in the order
wins (the order is set in World settings → Game module, which also leaves
single entries out).

Nothing is copied into the Compendium. It reads the places where things
already live:

- the game modules the world turned on (`features/modules`)
- rule text the world's mods add to the glossary (`features/mods`)
- the world spell list's own spells, homebrew and imports (`features/spells`,
  the same rows the Codex and the MANA spell tree read). A spell copied into
  the Codex from a module the world shows anyway is not listed twice.
- the item database's custom items (`features/shop`). Items the database got
  from a module are that module's entries.

## Making things

The Game Master's buttons save to the thing's own home, so there is still one
source of truth:

- **New spell**: the spell editor, saved to the world spell list as homebrew.
- **Import spells**: JSON, CSV, a game module or library pages, saved to the
  world spell list. JSON is a list of spells with at least `name`, `level` and
  `school` (also `classes`, `castingTime`, `range`, `components`, `duration`,
  `concentration`, `ritual`, `text`), as in [SPELLS.md](SPELLS.md).
- **New item**: the item editor, saved to the item database.
- On a homebrew spell: Edit spell, and Show to players / Hide from players.

A custom spell keeps its school and level, so the MANA spell tree (on its own
branch for now) places it with the official spells of that school and level.

## Who sees what

- The Game Master sees everything, including off books (in Books and sources).
- Players see the books the world uses, mod rule text, the world's spells the
  Game Master made public or the player knows, and no custom items. Monster
  entries have no AC, ability scores or CR for players (and no HP unless the
  world shows monster health exactly), as on rules cards.

## Assistants

- `search_compendium` (Minerva and the players' table helper): name search
  with `kind` (spell, weapon, armor, item, monster, rule, condition, action,
  class, other), `source`, `homebrew` and `text`. Results are cited in the
  reply as Compendium links.
- `read_compendium_entry`: one entry in full.
- The Squire (small player helper) has no tools; its brief gets the world's own
  spells named in the question, beside the rules passages.

## Links

- Transcript: words that name an entry are highlighted (module terms, library
  pages and the world's own spells and items). Hover shows the card; a click
  keeps it under the transcript with **Go to the Compendium**.
- Assistant chat: a Compendium source opens a preview under the reply, with
  **Go to the Compendium**.
- `compendium?entry=<id>&q=<words>` opens an entry. Module entries keep their
  module id (`dnd-2024:spell-fireball`); world spells are `spell:<id>` and
  items `item:<id>`.

## Sharing into chat

Anyone can put a thing into table or party chat with **Share to chat** (or
**Share**). It works like tapping a name in the turn order: the thing goes into
the chat box that is open (the chat opens if none is) as a chip, and goes to
whichever chat the tab is on, Table or Party. Add a note if you like and press
**Share**. In chat it shows as a card: title, a small label, a short preview and
**Go to**.

| From | What is shared | Go to |
| --- | --- | --- |
| Compendium entry, or a kept transcript word card | The entry as players see it | The Compendium entry |
| A transcript line | The line and its speaker | The transcript at that line |
| An assistant reply | The reply text (from your own chat only) | Nothing |
| A combatant (Live turn order, GM combat tracker) | Name, how hurt it looks, conditions | The monster's Compendium entry, or combat |

The server reads the thing as the sharer may see it and keeps a short snapshot,
so:

- A player can only share what they can see. A hidden homebrew spell, a GM-only
  transcript aside, someone else's assistant chat or a hidden foe is refused.
- A GM sharing to the table always shares the player card: no hidden monster
  numbers, no GM notes, no exact HP. An entry players cannot see yet (a hidden
  spell, a custom item) cannot be shared until it is shown to them.
- A later change to the original never changes an old card. A shared card
  cannot be edited; delete it and share again.

API: `POST /sessionchat/chat/:channel` with `{ "body": "note", "share": { "type":
"compendium" | "transcript" | "assistant" | "combatant", "id": "…" } }`.
Discord, Roll20 and Foundry only mirror dice rolls, so shared cards stay in
Alexandria.
