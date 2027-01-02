# Mods

New to mods? Start with the short guide, [Making mods](MAKING_MODS.md): which size fits
your rule and how to make each.

Mods are your table's own rules, from a one-line house rule ("a bonus action
attack at disadvantage") through rules like inspiration as rerolls, up to a
whole system (spell points, the MANA spell system, spell crafting). The GM
runs them from **World → Mods & rules** (the page used to be called House
rules), one page with these tabs:

- **In play**: every player's counters (rerolls, hero points) with Grant and
  Take back, and the log of every change with its reason.
- **Rules**: every mod this world has in one list, house rules and the spell
  systems included, each with its switch, options, **Shows up in** and
  Export. **＋ New house rule** at the top of the House rules section makes one.
- **Make or add one**: a **New house rule** (a name and a sentence) first, then
  a full mod written with the assistant, a file someone shared, and how to go
  further with code.

The same list is also under **World settings → Mods & rules**. Nobody has to
touch Alexandria's code.

There are two kinds, and both show up in the same place:

| Kind | Who makes it | What it is |
| --- | --- | --- |
| **Rule file** | Any GM, by hand or with the assistant | A JSON file (`.alxmod.json`). It is data, never code, so it is safe to take one from a stranger. |
| **System** | Developers | A feature (`librarian/src/features/<id>`, see [FEATURES.md](FEATURES.md)) that claims rule files in its `houseRules`. Usually a rule whose `presets` switch the feature's settings on, so the GM turns the whole system on with one switch. |

Every rule that comes with Alexandria is a file in the repo's
[`mods/`](../mods/README.md) folder. The server reads each `*.alxmod.json`
there when it starts. Whoever runs a server can drop more files in (or set
`ALX_MODS_DIR` to a folder of their own) and restart, and the rules show up in
every world.

![House rules, the Rules tab](screenshots/house-rules/6-gm-house-rules-all-rules.png)

![World settings, House rules](screenshots/house-rules/1-world-settings-house-rules.png)

## House rules (your own rules in a sentence)

A house rule is the smallest kind of mod: one change to the 5e rules at your
table ("you can make one weapon attack with your bonus action, at
disadvantage"). It sits in the same **Mods** list as every other mod, with a
*House rule* badge.

1. **New house rule** (under **Make or add one**, or **＋ New house rule** in the
   Mods list): a name and the rule, the way players should read it, then
   **Save and turn on**. **Start from** fills in an example.
2. Open it in the list and press **Suggest extras**. The Game Master's
   assistant reads the rule and suggests what could go with it: a roll
   button, a note only Minerva sees, words players might use. Each one has its
   own **Add**. With no assistant model set up, the rule's words suggest a
   roll button (an attack, check or save with advantage or disadvantage).
3. **Shows up in** sets where players meet it, with a live **What players
   see** preview next to it:
   - the players' Mods page, with a *House rule* badge (always);
   - Minerva, the player's table helper, Squire and the Broker, on every
     question, not only when a message uses the rule's words (always);
   - a roll button (a weapon attack, or a check or save) on the player sheet
     as a **House rules** module, on the player's home page, or both;
   - a chat word, such as `/bastrike` (a plain roll), `/bastrike 5` (plus 5)
     or `/bastrike longsword` (that weapon's attack bonus).
4. **Grow into a full mod** opens the Mod studio with the house rule loaded, so
   the assistant can add counters, lists or prompts. It keeps the same id.

The roll button and chat word roll on the server (`2d20kl1` at disadvantage,
`2d20kh1` with advantage, plus the bonus) and post in table chat with the
house rule's name. For a weapon attack the player picks a weapon from their
Character module, or types a bonus. The House rules module is added to every
sheet while a roll is placed there.

A house rule is an ordinary mod file underneath (`homebrew: true`,
`assistant.always: true`, optionally `rolls`), so Export and sharing work as
usual. Editing keeps its id and raises the version.

### Changes in Alexandria (switches)

A house rule can also flip a switch Alexandria already has (see
[Switches](#switches) for the list), so the app does the rule for you.
"Casters only get half their mana back on a long rest" becomes **Mana back on a
long rest: half**: while the rule is on, a **Long rest** on the world clock
gives half, and turning the rule off puts the old value back. **Suggest
extras** finds the switch from the rule's words (the model, or word rules
without one), and Minerva's `make_house_rule` tool takes `settings` too. A
system turned on after the house rule keeps the house rule's change on top.

What goes wrong: **Next day** on the world clock is not a rest, so it gives no
mana back; use **Long rest**. A mana switch only matters while MANA or spell
points are on.

### Shows up in, for every mod

Every mod in the list has a **Shows up in** line (Mods page, assistants, sheet,
home page, GM bar, GM Table, its own GM tab, chat words). For a mod you added
from a file or made with the assistant, **Shows up in and extras** also lets
you add a roll button, its places and chat word, a note for Minerva and more
words, or ask **Suggest extras**. Each change raises the mod's version. A mod
that comes with Alexandria only shows where it appears: export it and add it
back under a new id to change it.

What goes wrong: a roll says *No session is running* until you start one. A
chat word another mod already uses (like `/reroll`) is refused. Weapons only
show up after the player imports a character, so without one they type
their bonus. A mod that is off is left out of every assistant's context.

## What comes with Alexandria

| Rule | Group | What it does |
| --- | --- | --- |
| Inspiration as rerolls | | The GM rewards roleplay with a **personal** reroll (your own roll), an **everyone** reroll (any player's roll) or a **GM** reroll (the GM rolls again). Cap per type (default 1), keep-the-better option. It switches on the player sheet's Re-rolls module and the GM status bar chips (`sheetRerolls`, `sheetRerollCap`), which read and write the same counters (the sheet calls "everyone" "party"). |
| Spell points | magic | The standard spell points variant: a pool by caster level, costs 2/3/5/6/7/9/10/11/13 by spell level, highest spell level by character level, full refill on a long rest. |
| Simple mana pool | magic | Alexandria's own mana numbers (4 per level plus the casting modifier). |
| MANA spell system | magic | Wizard's MANA rules. Needs the MANA engine (`spellRulesOn`); until it is on this server the rule shows but cannot be turned on. |
| Spell crafting (Codex) | | Learn new spells by combining known ones, with the GM's approval or automatically. |
| D&D Beyond import | | Import on the player sheet reads a public D&D Beyond character into the Character and Stats modules, HP, counters and Inventory (`sheetDdbImport`). Unofficial: D&D Beyond has no official API, so it can break without notice; it never writes back. |
| Handwriting intake | | Handwritten notes (a PDF, phone photos, a reMarkable, Scrybble or Obsidian folder) are read by Oracle, checked by their owner and saved as library pages. The Game Master's stay Game Master only until shown, whole or line by line; a player's are theirs alone until shared. See [HANDWRITING.md](HANDWRITING.md). |
| DownTime | | Downtime activities from common to legendary: the GM presses Downtime when days pass and each player picks what to work on. See [DOWNTIME.md](DOWNTIME.md). |
| Tavern games | | Dice games at the tavern with the players and NPC gamblers: purses, tells, loaded dice, a House screen for the GM and big buttons on the phone. See [TAVERN.md](TAVERN.md). |

Table rules, the house rules 5e tables use most (from house-rule surveys and
threads on EN World, TheGamer, ScreenRant and GamersDecide). Each one is off
until the GM turns it on, and each one tells the assistant and the player
helper how it works:

| Rule | Kind | What it does |
| --- | --- | --- |
| Potions as a bonus action | rule text | Drinking a potion yourself is a bonus action; giving one is an action. |
| Flanking: +2, not advantage | hook, option | Allies on opposite sides each get a bonus to hit (option, default +2). |
| Criticals on ability checks | hook | A natural 20 is the best result the task allows; a natural 1 adds a complication. |
| Hidden death saves | switch | The GM rolls death saves in secret; Medicine DC 10 shows stable or not. |
| Hit points: roll, keep the better | rule text | On level up, the Hit Die roll or the average, whichever is higher. |
| Gritty realism rests | switch | Short rest 8 hours, long rest 7 days: the clock's rest buttons move that far. |
| Party inspiration pool | data system | One shared pool (up to 10). The GM adds points; any player draws one for advantage. Turns inspiration rerolls off. |
| Lingering injuries | data system, hook | The GM gives an injury on a crit or a drop to 0 HP. Each long rest counts toward healing; 0 days means magic only. |
| Brutal critical hits | hook | A crit deals the dice's maximum plus one normal roll. |
| Critical fumbles | hook | A natural 1 on an attack gives a mild mishap: drop the weapon, an opening, or a stumble. |
| A free feat at 1st level | rule text | Every character starts with one extra feat. |
| Full hit dice on a long rest | switch | A long rest gives back all spent hit dice on every sheet. |
| Massive damage | hook | Half your HP maximum in one hit: DC 15 Constitution save or a d10 result. |
| Morale | hook | Enemies may flee or surrender (DC 10 Wisdom save) when a fight turns against them. |
| Cleaving through creatures | hook | Leftover melee damage carries to another creature in reach. |
| Side initiative | rule text | Each side rolls one initiative and acts together. |
| Initiative crits | system, options | A natural 20 or 1 on initiative is a crit the GM confirms: a gold or red mark, first or last in the order, or advantage on the first attack / off guard. See below. |
| Slot inventory | rule text | Carry items equal to your Strength score; bulky ones take 2 slots. |
| Bloodied | switch, hook | The GM says when a creature is at half HP or less. |
| Potions heal fully as an action | rule text | Drinking a healing potion with your action heals its maximum. |
| Climbing onto big creatures | rule text | Climb a creature two sizes larger and attack it with advantage. |
| Luck points | counters | Reroll a d20 after seeing it; refills each session. Chat word /luck. |
| Stress | counters | Horror adds stress; at the limit the character breaks for the session. A long rest takes 2 off. |
| Honor | counters | An Honor score (0 to 20) the GM raises or lowers. |
| Simple exhaustion | counters | Each level is -2 to d20 rolls and -5 feet of speed; a long rest takes one off. |
| Crafting projects | data system | Players start projects; each long rest adds a day of work until the item is done. |
| Faction renown | data system | The party's renown and rank with each faction. |
| Training | data system | Learn a language or a tool over days of training. |
| Hirelings | data system | The party's hirelings with their job, wage and loyalty. |

The table and story pack (2026-12, from the 50-idea list). Each one is off until
the GM turns it on. **Works with** names the parts and other mods it fits with;
on the Mods page each shows whether that part is here and on. Random tables,
Quest log, Safety tools, Scene challenges, Weather and sky, Rumour mill, Living
factions and Delve are addons of their own and show as "not installed" on a
server without them.

| Mod | What it does | Works with |
| --- | --- | --- |
| Initiative pack | Popcorn, speed factor, phases or fast/slow initiative: pick one mode and track the order. | initiative, side-initiative, combatreveal, encounters, stage, morale |
| Theatre-of-mind combat | Zones instead of a grid, hordes as one stat block, and countdown dials for big threats. | initiative, stage, morale, encounters, combatreveal, scenes |
| Tension and Intrusions | A tension pool that grows while the party dawdles, plus GM intrusions that offer a twist for a reward. | delve, inspiration-rerolls, stage, lights, scene-challenges, clock |
| Recurring Villains | Each villain gets an escape budget and a grudge track, so they come back changed. Minerva reminds the GM when one is due. | minerva, living-factions, encounters, initiative, morale, chronicle-deeds |
| Seventh stat pack | An extra track for the world: sanity, corruption, divine favour, or grind conditions (hunger, thirst, fatigue). | sheet, gritty-rests, delve, expedition-kit, stress, clock |
| Kids' table | Big buttons, picture cards, d6 only, no death and short scenes for young players. | sessionchat, stage, sheet, scenes, playerscreen, safety-tools |
| War Table | Battles, sieges and ships: units with a few stats, a short battle turn, heroes acting inside the fight, and ship sheets with crew stations and wind. | initiative, strongholds, living-factions, crew, morale, side-initiative, encounters, stage |
| Monster Taming | Befriend or tame creatures with bond levels, training and commands. Tamed creatures join the Crew list. | crew, harvest-craft, initiative, encounters, sheet, hirelings |
| Heists and Scores | Plan less, flash back more. Engagement roll, loadout, heat and clocks. | scene-challenges, living-factions, tension-intrusions, delve, clock, stage, minerva |
| Vows and progress tracks | Swear a vow, fill a progress track by milestones, roll against it to finish. | quest-log, bonds-backstories, chronicle-deeds, sheet, travel |
| Strongholds and Domains | The party builds a base with rooms, staff and upgrades. Later it grows into a domain with land, income, unrest and seasons. | downtime, hirelings, clock, living-factions, shop, calendar, random-tables |
| Harvest and Craft | Gather by biome with tools and danger, harvest monster parts, then brew and craft from recipes with time and checks. | crafting-projects, shop, travel, downtime, itemcards, slot-encumbrance, random-tables |
| Expedition kit | Journey roles, supplies that spoil, and Camp and Rest scenes with camp activities and night danger checks. Plugs into Party travel. | travel, weather-sky, harvest-craft, gritty-rests, clock, encounters, rumour-mill, delve |
| Bonds and Backstories | Each player lists goals and people from their past. A tracker shows which ones got screen time, and NPC standing moves with deeds, grudges and debts. | encounters, minerva, vows-progress, faction-renown, sheet, living-factions, rumour-mill |
| Mystery Builder | Build a whole case: culprit, motive, suspects, a timeline and a web of clues for the clue board. Tables first, Minerva optional. | clueboard, minerva, random-tables, encounters, scene-challenges, living-factions, rumour-mill, generators |
| Social Event builder | Run a ball, feast or market day: venue zones, guests with agendas, an event timeline the party can derail, and topics of conversation. | encounters, scene-challenges, living-factions, rumour-mill, tavern, faction-renown, random-tables, playerscreen |
| Time Skip and Generations | Jump months or years: the clock moves, everyone picks what they did, characters age, heirs take over, and a What changed recap tells the table. | clock, downtime, living-factions, strongholds, calendar, hirelings, bonds-backstories, gritty-rests |
| Loot, stash and wagon | Need or greed loot split, unidentified items that reveal over time, signature items that grow, a shared stash, and a wagon or ship hold with capacity. | shop, itemcards, slot-encumbrance, crew, strongholds, harvest-craft, travel, hirelings |
| NPC conversations and letters | Letters and dreams arrive between sessions. Players write to NPCs and the GM approves each line before the NPC answers. | voice, broker2, sessionchat, minerva, encounters, rumour-mill, living-factions, bonds-backstories |
| Progress and Trophies | XP or milestone levelling with a GM award button, plus party-wide and per-player progress bars. | sheet, chronicle-deeds, quest-log |
| Chronicle of Deeds | A hall of fame, dice luck stats (natural 20s, natural 1s, drops to 0) and deeds that fill as sessions end. | initiative, sheet, sessionlog, discord, progress-trophies |
| Recap kit | Session gems voted by the table, a recap style the assistant follows, a catch-me-up note for late players and continuity checks. | sessionlog, minerva, broker2 |
| Pacing coach | Spotlight taps per player, the beat of the night, a break reminder and quick table polls on phones. | sessionchat, initiative, prep |
| GM Screen | A pinnable grid of rules, conditions, tables, notes and NPCs for the session. For the GM alone. | compendium, random-tables, prep |
| Dramatic moments | One tap for a boss reveal, a crit or a last breath: a chat line plus a cue note for the lights, sound and stage. | lights, sound, stage, scenes |
| Solo and GM-less oracle | A yes/no oracle with odds, scene twists and NPC reactions for solo or GM-less play. Our own tables, with Ironsworn oracle wording credited. | random-tables, playerhelp, vows-progress |
| Handout and print shop | Letters, wanted posters, map scraps and terminal screens in aged styles. The GM keeps a grid of handouts and reveals one with a tap. | stage, itemcards, polyglot, rumour-mill |
| Degrees of success | How far a roll beats or misses its DC matters: a big win, a clean success, success at a cost, or a bad fail. | chat, assistant, skill-check-crits, scene-challenges, tension-intrusions |
| Polyglot | Languages matter: a chat message in a language you don't speak shows as garbled words. | sheet, assistant, glance, handout-shop |
| Encounter dry run | Before the session, see how hard a fight is, run it hundreds of times on a grid, compare versions of a creature and watch a fight. | combat, encounters, generators, assistant, theatre-of-mind, initiative-pack |

Rules in the same **group** are exclusive: turning on spell points turns the
simple mana pool or MANA off first. With no magic rule on, spells use slots.

## Rules that change Alexandria itself

A rule can do more than tell the assistants a rule. Three parts let it change
how Alexandria plays while it is on. Each rule lists what it changes on its card
(**Mods** page), to the GM and to players.

### Switches

A rule's `presets` can flip Alexandria's own settings. The ones a GM is most
likely to want have names and words (`librarian/src/features/mods/switches.ts`,
listed at `GET /mods/switches` with this world's value):

| Switch | Setting | Values | Used by |
| --- | --- | --- | --- |
| How long rests take | `restLength` | `standard`, `gritty` (short rest 8 h, long rest 7 days) | Gritty realism rests |
| Hit dice back on a long rest | `sheetHitDiceLong` | `all` (5e 2024, the default), `half` (the older rule) | Full hit dice |
| Death saving throws | `deathSavesHidden` | `true` (players see only *down*) | Hidden death saves |
| Monster health for players | `monsterHealth` | `none`, `words`, `bar`, `exact` | Bloodied |

Others: mana on a long or short rest, overdrawing mana, long rest length,
carrying weight, the turn order shown or hidden, players trading. Turning the
rule off puts every setting back as it was. Rests themselves (HP, hit dice,
counters back when the GM presses **Long rest** on the clock) are the sheet's
own; a rule only changes how much comes back. The clock's **Next day** also runs a rule's
`triggers` and `timers` with `"on": "nextDay"`.

### Hooks

`hooks` step in on things that happen at the table. Each hook is **when**,
**if** and **do**, from a fixed menu, so a rule from anyone stays safe:

```json
"hooks": [{ "id": "flank", "label": "Flanking", "on": "roll",
  "if": { "kind": ["attack"], "word": "flank" },
  "do": [{ "bonus": "$bonus" }] }]
```

| `on` | when | `if` can check |
| --- | --- | --- |
| `roll` | a `/roll` in session chat | `kind` (attack, damage, check, save, initiative, death, other; from the roll's words), `natural` (the d20's face), `totalAtLeast`, `word`, `who` (pc, monster: the GM's rolls), `margin` (`{ atLeast?, below? }`: the total minus the DC written in the roll, `/roll d20+5 dc15` or `vs 15`; a roll with no DC never matches) |
| `damage` | damage in the combat tracker | `who`, `amountAtLeast` (a number or `"half"` of max HP), `crossedHalf`, `dropped` (to 0 HP), `crit` |
| `foesHalfDown` | the fall that brings half the foes down | nothing |

`do` (one or more, in order): `bonus` (add to a roll's total), `critDamage`
(`double`, `maxPlusRoll`, `max`: a damage roll's dice), `chat` (a line in the
table chat, as the GM), `gmnote` (only the GM sees it), `tag` (a condition on the
creature, `{ "name", "rounds"? }`), `counter` (`{ "resource", "add" }` on one
of the rule's own counters). Lines fill in `{name}`, `{total}`, `{natural}`,
`{amount}`, `{overflow}`, `{dc}`, `{margin}` (total minus DC), `{by}` (how far, without the sign) and the rule's options.

Shipped rules that use them: Degrees of success (`/roll d20+5 stealth dc15`), Flanking (`/roll d20+5 attack flank`), Brutal
crits (`/roll 2d6+3 damage crit`), Critical fumbles, Criticals on ability
checks, Massive damage, Cleave, Bloodied, Morale and Lingering injuries.

What goes wrong: a roll's kind comes from its words, so `/roll d20+5` with no
words counts as a check, not an attack. Hooks see chat rolls and the combat
tracker; damage typed on a player's sheet outside a fight does not run them.

### Who a rule is for

`audience` says who a rule is for:

- `table` (the default): the GM turns it on for everyone.
- `gm`: for the GM alone. Players never see it, its rule text or its notes,
  and the player helper never hears of it. It cannot have a sheet card, chat
  words or actions players take.
- `player`: the GM allows it in the world, then **each player turns it on for
  themselves** on their House rules page (`PUT /mods/:id/mine`). Its hooks and
  helper notes reach only those players. It cannot have presets or a group,
  which change the whole world.

### Code mods

For anything the menu above cannot do, the server admin can install a code
mod: see [CODE_MODS.md](CODE_MODS.md).

## Initiative rolls and crits

On **Combat**, the Initiative field in *Add to the fight* has a **Roll** button
and the bar has **Roll all** (monsters and NPCs; tick *and PCs* for player
characters too). The server rolls a d20 plus the creature's modifier when it
knows it: a monster's Dexterity from its rules statblock, a player's
Initiative row on their sheet. Each roll reads `17 (d20 15 +2)`. A player whose
character is in the fight gets a **Roll initiative** button on their phone
(home page and Live); they roll once, only for their own character, and Roll
all never rolls it again.

The house rule **Initiative crits** (`mods/initiative-crits.alxmod.json`,
claimed by `features/initiative`) adds the crit check:

```json
"options": { "critMode": "natural", "critEffect": "mark" }
```

While the rule is on, every row has **Crit: 20 success / 1 fail / None**, so
the GM can mark a crit any time (real dice, a call that was missed). Each row
also takes a typed total for a roll made with real dice.

- `critMode`: `natural` brings up *Crit success (20) / Crit fail (1) / No* by
  itself when a roll shows a natural 20 or 1 (a player's roll too, for the GM
  to confirm or dismiss); `manual` puts a *Crit?* switch by the field, for real
  dice typed in; `off` never asks.
- `critEffect`: `mark` (a gold or red mark on the initiative chip), `order` (a
  natural 20 goes first, a natural 1 last), or `edge` (a natural 20 gets the
  condition *Advantage on first attack* until the end of its first turn; a
  natural 1 gets *Off guard* until its turn starts).

The mark stays on the combatant for the whole encounter, and players see it
in the turn order. What goes wrong: the effect is applied when the GM confirms
a crit, so changing `critEffect` mid-fight does not move crits already
confirmed (confirm them again). A new roll clears the old crit. Typing a new
number over a rolled one hides the `(d20 …)` detail, since it no longer adds up.

**Who goes first** (above the tracker, setting `initPlayersFirst`): players go
by their roll (`off`), win ties (`ties`), or always go before every monster
(`always`).

**What players see** (`features/combatreveal`). Each monster row has its HP
and AC (set them there or in the add form) and two choices: *Players see AC*
(hidden, the default; exact; or a range of five that holds it, e.g. 11–15,
which stays put until the GM picks it again) and *Health* (the world's
`monsterHealth` setting, nothing, words, a bar, max HP only, or all HP). Above
the tracker, *Allies see each other's health* (`combatAllyHealth`: no, a bar,
numbers) and *and mana* (`combatAllyMana`) set what players see of each other.
Anyone at 0 HP shows as Down (a player character as Dying, Stable or Dead).
`PUT /api/worlds/:world/combat-reveal/:cid { ac?, hp? }` (GM). On a player's
phone, tapping a name in the turn order puts `@Name` in the table chat box.

API under `/api/worlds/:world/initiative`: `GET /` (the rules in force),
`POST /roll { combatant? | name? | accountId? }`, `POST /roll-all { pcs? }`,
`PUT /:cid { d20?, mod?, crit?: "high" | "low" | null, dismiss? }` (GM),
`GET /mine` and `POST /mine/roll` (a player, own character only).

## How a rule works in play

- **Counters** (reroll tokens, hero points) live on the server per character.
  Every change is logged with who, when, the amount and the reason. The GM sees
  everyone's on the **Mods** page (Grant and Take back); a player sees
  their own on their home page and the Mods page.
- **Actions** change a counter. Each one says who may run it: `gm`, `owner`
  (only that character's player), `player` (any player, on anyone) or `any`
  (the GM or the owner). The server checks it.
- **Rerolls** happen on the server, so nobody can fudge them. A player presses
  the Reroll button under a roll in session chat, or types `/reroll personal`
  (as a reply to pick a roll, otherwise the latest one that fits). The new roll
  is posted under the old one. A token spent on a roll made with real dice is
  "Used at the table".
- **Triggers** run on a long or short rest on the world clock, and when a
  session starts or ends.
- **Rule text** joins the world's glossary while the rule is on: hover cards,
  the Rules page, rules lookups, the broker and the assistant all know it.
- **Presets** set world settings while the rule is on. The GM confirms the
  change; turning the rule off puts the old values back.

![A personal reroll under a chat roll](screenshots/house-rules/3-player-reroll-button.png)

![The GM's Mods page](screenshots/house-rules/5-gm-house-rules-page.png)

## The file

A file holds one rule, or a **package** of several (see Sharing).

```json
{
  "kit": 2,
  "id": "hero-points",
  "name": "Hero points",
  "version": "1.0.0",
  "author": "Wizard",
  "summary": "1 per session, spend one to add 1d6 to a roll.",
  "options": {
    "max": { "type": "int", "default": 3, "min": 1, "max": 10, "label": "Most hero points" }
  },
  "resources": [
    { "id": "hero", "label": "Hero point", "icon": "fa-star", "max": "$max", "start": 1 }
  ],
  "actions": [
    { "id": "give", "label": "Give", "by": "gm", "resource": "hero", "add": 1, "askReason": true },
    { "id": "spend", "label": "Spend", "by": "owner", "resource": "hero", "add": -1,
      "effect": { "chat": "{name} spends a hero point: +1d6 ({note})" } }
  ],
  "triggers": [{ "on": "sessionStart", "resource": "hero", "add": 1 }],
  "commands": [{ "word": "hero", "action": "spend" }],
  "sheet": { "title": "Hero points", "resources": ["hero"] },
  "gmBand": { "chips": ["hero"], "actions": ["give"] },
  "rules": [{ "term": "Hero points", "text": "Spend one to add 1d6 to any roll." }]
}
```

| Part | Holds |
| --- | --- |
| `kit` | The format version: `2` (files with `1` still work; the kit 2 fields are below). |
| `id`, `name` | Required. The id is lowercase letters, digits and dashes. |
| `version`, `author`, `summary` | Shown in World settings. |
| `group` | Rules of one group are exclusive (`magic`). |
| `options` | What the GM tunes: `{ type: boolean \| int \| enum \| string, default, label, help? }` (`min`/`max` for int, `values` for enum). Anywhere a number or yes/no goes, `"$name"` reads an option. |
| `resources` | Counters: `{ id, label, icon? (Font Awesome, e.g. fa-star), max? (null = no cap), start?, private? }`. |
| `actions` | `{ id, label, by, resource (an id, or "*" when the caller says which), add, askReason?, effect? }`. |
| `effect` | `reroll: { whose: own \| anyPlayer \| gm, keepBetter }`, `chat: "text"` (posted to table chat; `{name}` and `{note}` are filled in), `gmnote: "text"` (a note only the GM sees). |
| `triggers` | `{ on: longRest \| shortRest \| nextDay \| sessionStart \| sessionEnd, resource (or "*"), set (a number or "max") and/or add }`. |
| `commands` | Chat words: `{ word, args?, action }`; `"use-$1"` with `args: ["a","b"]` makes `/word a` run `use-a`. `roll`, `me` and `help` are taken. |
| `sheet`, `gmBand`, `table` | Where the counters show: the player's card and sheet, the GM's status bar chips and actions, a Table block. |
| `rules` | `{ term, text }`: the rule in plain words (Markdown). |
| `presets` | World settings to set while on, e.g. `{ "spellMana": true }`. A setting this server does not have yet is skipped. |
| `requires` | `{ settings: [...], mods: { "rule-id": "^1" } }`: settings the rule cannot work without, and other house rules it builds on with a version range. Turning it on turns those on first; turning one of them off asks to turn this one off too. |
| `alexandria` | Kit 2: the Alexandria versions it is built for, a range like `">=0.2"`, `"^0.1"` or `">=1.2 <2"`. Outside it the rule shows why and cannot be turned on. |
| `targets` | Kit 2: `{ builtFor: [...], worksWith: [...] }`. The parts it is made for (`sheet`, `codex`, `chat`, `table`, `combat`, `inventory`, `clock`, `map`, `shop`, `encounters`, `stage`, `assistant`, `library`, or a game module id such as `dnd-2024`) and the ones it only adds to. Shown as badges; a missing `builtFor` part keeps it off. |
| `conflicts` | Kit 2: ids of rules that cannot be on at the same time. Turning this one on turns them off, like a `group`. |
| `permissions` | Kit 2: what it touches beyond what its parts already say (`records`, `net`, ...). The GM sees the full list under Options and details. |
| `assistant` | Kit 2: how the GM's assistant and the player helper work with the rule (see below). `always: true` keeps it in every assistant's context while it is on. |
| `content` | Kit 2: content another part of Alexandria reads while the rule is on, by key. `downtimeEvents` is a DownTime event pack: `{ "pre-cellar": [events], "_general": [events] }` (see docs/DOWNTIME.md). `tavernGames` is a list of tavern games and `tavernBuildings` of ready-made buildings (see docs/TAVERN.md). The part that owns a key checks it. |
| `rolls` | Up to 6 roll buttons: `{ id, label, kind: attack \| d20, mode: normal \| advantage \| disadvantage, note?, places?: [sheet, home, phone], word? }`. The server rolls and posts in table chat; `word` is a chat word that rolls it; `phone` gives it a panel in the phone's home-screen widget. |
| `homebrew` | `true` for a house rule (it has the House rule badge and its quick form in the Mods list). |
| `widgets` | Up to 4 panels for the phone's home-screen widget: `{ id, title, place?: own \| character \| table, show: [...] }`. `show` lists, in order, `{ resource, label? }` (the viewer's counter, with a bar when it has a max), `{ records: kind, label? }` (how many records they have) and at most two buttons: `{ roll: rollId }` or `{ action: actionId }` (a player's own action, not a reroll). `own` is a panel of its own; `character` and `table` add its lines to those widgets. The GM's panels list every player's counters and have no buttons. See `librarian/src/core/panels.ts`. |
| `api` | Kit 2: the mod API version a code mod was written against (data rules leave it out). |

Limits: 128 KB per file, 12 resources, 24 actions, 12 triggers, 8 commands, 16
options. A world holds up to 50 of its own rules.

## Data systems: lists, progress and a popup for each player

Counters cover points and tokens. A rule that has to keep lists (downtime
activities, crafting projects, reputation with factions) uses the data-system
parts, with no code. [`mods/examples/downtime-lite.alxmod.json`](../mods/examples/downtime-lite.alxmod.json)
is a whole downtime system in about 60 lines.

| Part | Holds |
| --- | --- |
| `records` | Kinds of record: `{ "<kind>": { label, plural?, owned?, title?, fields, seed? } }`. `owned`: each record belongs to one player. Fields are `"text"`, `"int"`, `"bool"`, `"enum:a\|b"`, `"ref:<kind>"` (add `?` for optional), or `{ type, label, default, min, max, values, ref }`. `seed`: ready-made records made the first time the rule goes on (not for owned kinds). |
| `recordActions` | `{ id, label, by, record, do: create \| set \| add \| remove }` with `ask` (fields the caller fills in), `set` (fixed values), `copy: { via, fields }` (copy from the record a ref points at), `field` + `amount` (a number or `"ask"`) for add, `where` (only records like this) and `effect` (`chat`, `gmnote`). |
| `timers` | `{ id, record, on, where, field, add, goal, done: { set, chat } }`. `on` is a rest, a session start or end, or `prompt:<id>`. `goal` is a number, an option or another field of the record. `done` runs once when the field reaches it. |
| `prompts` | `{ id, button, title, text, choices: [{ label, action } \| { label, skip: true }] }`. The GM presses the button and every player gets a popup. A choice runs its record action for them, and `prompt:<id>` timers move only the records of players who did not skip. |
| `views` | `{ id, title, record, place: gm \| sheet \| player, columns, where?, actions?, groupByPlayer? }`. `gm` is a tab on the GM's Mods page, `sheet` the player's sheet and home card, `player` the player's Mods page. |

Chat text in a data system may use `{name}` (the record's player; on a shared record, whoever ran the action), `{note}` (the reason given),
`{field}`, `{title}`, `{kind.field}` for the record's own field (so a field
called `name` is `{project.name}`) and `{ref.field}` (the record a ref points
at). The check names any placeholder that does not exist.

A field written as an object can be **GM only**: `{ "type": "text", "label": "What it really is", "secret": true }`.
Players never get it: not in record lists, the change log, the reply to an
action they run, or their table helper's notes. A `player` or `sheet` view
cannot show it (the check says so). Table chat can still name it, so an action
like *Identify* is how the GM reveals it on purpose. Loot, stash and wagon uses
one for what an unknown item really is.

Limits: 8 kinds, 16 fields each, 300 seed records, 24 record actions, 8
timers, 4 prompts of up to 6 choices, 8 views. Every change is logged with
who did it.

What goes wrong: a record action whose `by` is `owner` on a shared kind can
only be run by the GM (nobody owns it). Use `any` or `player`. Removing a rule
deletes its records and log.

![The GM's downtime tab](screenshots/house-rules/8-gm-downtime-tab.png)
![A player's downtime popup](screenshots/house-rules/9-player-downtime-popup.png)

## How the assistant and the player helper work with a rule

A rule that is on is known to the GM's assistant and to each player's table
helper without any code. When a message is about the rule (its name, its
counters, its record kinds, its prompt button, its chat words, or the words in
its `assistant` part), they get a short note with:

- the rule's summary and the guidance written for them. The GM's text is
  only for the GM, and the player's text only for players.
- the rule text itself (its `rules` entries, in plain words). So a rule with
  no `assistant` part, such as one downloaded or written by hand, still
  explains itself: asked "what happens if my corruption keeps going up?", the
  player helper answers from the rule's own text.
- the exact calls they can make with it, such as
  `house_rule_my_record {"mod":"downtime-lite","action":"start","values":{"activity":...}}`.
- what they may see now. The GM sees every record and counter. A player sees
  shared lists (the activities) and their own records and counters, never
  another player's.

They are also offered the house rule tools, and any feature tools the rule
names. That is how a Codex rule hooks the assistant into the Codex:

```json
"assistant": {
  "words": ["craft a spell", "combine spells", "spell recipe", "codex"],
  "tools": ["my_spell_codex", "list_spell_recipes", "read_spell", "draft_spell_recipe"],
  "player": "To help a player craft: read their codex with my_spell_codex, then list_spell_recipes; say which recipes they can make now and what each still needs.",
  "gm": "draft_spell_recipe proposes a new recipe for the GM to approve. When a player asks to craft, check they know every spell the recipe needs."
}
```

| Field | Holds |
| --- | --- |
| `words` | Up to 24 extra words or phrases (3 to 40 letters) that bring the rule up. |
| `gm` | Guidance only the GM's assistant sees (up to 1,200 letters). |
| `player` | Guidance only the player helper sees. Write it as advice to the helper. |
| `tools` | Tools from features to offer with the rule (Codex: `my_spell_codex`, `read_spell`, `list_spell_recipes`, `draft_spell_recipe`, `list_spells`). A tool the server does not have is left out. |

Spell crafting, spell points and the simple mana pool ship with an
`assistant` part, and so does `mods/examples/downtime-lite.alxmod.json`. In a
test with the real player model, a player asked their helper "what should I
do for downtime? I want gold or contacts". The helper suggested Work a trade
and Carouse from the rule's list. Told "a day passes", the GM's assistant
proposed opening the Downtime day (`web/e2e/houserule-helpers-real.mjs`).

What goes wrong: a word that is too common (`day`, `rest`) brings the rule
into messages that are not about it. Use phrases. At most three rules are
added to one message.

The `house_rules` tool gives the assistant a short list: the rules that are
on, the GM's own and imported ones first, and only the names of the rest.
The full list runs to tens of kilobytes with thirty rules, and a tool result
is cut long before that, which used to hide a new rule at the end.

### Tools for AI apps

A rule can give Claude Desktop, Claude Code and other MCP apps its own tools
([MCP.md](MCP.md)), in a `tools` part. Each tool is a name, a sentence that
says when to use it, and one thing it points at:

```json
"tools": [
  { "name": "counts", "description": "How many hero dice each player holds.", "read": "counters" },
  { "name": "deeds", "description": "Brave deeds logged so far.", "read": "records", "kind": "deed" },
  { "name": "grant", "description": "Give a player a hero die for a brave deed.", "action": "grant" },
  { "name": "log_deed", "description": "Write down a brave deed.", "recordAction": "log-deed" },
  { "name": "day", "description": "Start a downtime day.", "prompt": "day" }
]
```

| Points at | What the tool does | Who gets it |
| --- | --- | --- |
| `"read": "counters"` | Everyone's counters (a player: their own) | every key |
| `"read": "records", "kind"` | One of the rule's lists | every key |
| `"action"` | Runs one of its actions | `by: gm`: GM write keys; `by: player` or `owner`: that player's key; `by: any`: GM write keys |
| `"recordAction"` | Runs one of its record actions, with the fields it asks for | as for actions |
| `"prompt"` | Opens one of its prompts | GM write keys |

At most 8 tools; names are lowercase letters, digits and `_`. Apps see them
as `mod_<rule id>__<name>` (so `mod_hero_dice__grant`), and only while the
rule is on in that world. A rule for the GM only never gives players a tool.
The check says what is wrong, e.g. *tools[2].action "nope" is not one of
this rule's actions*.

### New things piling up

`web/e2e/buildup-real.mjs` (real models, about half a cent) turns on most
shipped rules, then over four sessions adds a new rule with no `assistant`
part, a new item, and a templates pack. After each one, a fresh chat must use
it, and the last session asks for all of them at once and asks "what have I
added lately?". The `whats_new` tool answers that from the audit log: house
rules added or turned on, items, templates and guides, game modules and
spells. A new item the GM names in a message comes with its item database
entry (see SHOPS.md).

## Making one with the assistant (the Mod studio)

Under **Mods → Make or add one**, describe the rule (or pick a starter
idea: hero points, downtime, crafting projects, spell points...) and press
**Ask the assistant**. Or say it in the chat in your own words ("my players
get hero points: one per session, spend one to add 1d6 to a roll").

The assistant:

1. reads `house_rule_guide`, which says which kind of rule fits (counters, a
   data system, or presets for a system Alexandria already has) and gives
   every field,
2. opens a close example with `house_rule_file` (`hero-points`,
   `downtime-lite`, or any rule that comes with Alexandria),
3. writes the file and runs `house_rule_check` until it has no errors,
4. tells you what the rule does from the check's **preview**, in plain words,
5. saves it with `house_rule_save { draft }` once you agree. The draft id
   from the check saves exactly the file that was checked, so nothing is
   retyped. A save of a file that does not check is never shown to you as a
   card.

It starts off; turn it on under Rules. To change a rule, ask for the change:
the assistant reads it with `house_rule_file`, keeps its id and raises its
version. A rule that comes with Alexandria is copied under a new id instead.
You can also paste a file under **Add a house rule** and press **Check**;
**What it does** shows the same preview.

![Make or add one](screenshots/house-rules/7-gm-make-or-add-a-rule.png)

Assistant tools: `house_rules` (what is on and how it works),
`house_rule_counters`, `house_rule_grant` (GM: give a reroll for good
roleplay, with the reason), `house_rule_spend` (a player spends their own),
`house_rule_records`, `house_rule_record_act` (GM) and `house_rule_my_record`
(a player) for data systems, `house_rule_prompt` (GM: open a downtime day),
and `house_rule_guide`, `house_rule_file`, `house_rule_check`,
`house_rule_save` (GM: make and change rules).

Tested against the test chat model (`web/e2e/modstudio-real.mjs`, a few
tenths of a cent a run): from one sentence each it made luck points
(counters), crafting projects (a data system with a long-rest timer and two
views), a full Downtime rule with tiers and the daily popup, and a copy of
inspiration rerolls with a higher cap. Each one saved and turned on.

## Sharing

**Export** gives a package: one `.alxmod.json` file with the rule (or, with
**Export the rules that are on**, every rule that is on), who made it, when,
and for which Alexandria:

```json
{
  "type": "alexandria-house-rules",
  "kit": 2,
  "name": "Saltreach table rules",
  "author": "Wizard",
  "summary": "Inspiration as rerolls, Hero points",
  "exported": "2026-11-26T15:00:00.000Z",
  "alexandria": "0.1.0-alpha.1",
  "mods": [ { "kit": 2, "id": "inspiration-rerolls", "...": "..." } ]
}
```

The other GM opens or pastes it under **Make or add one → Add a house rule**.
Check lists every rule in it; Save adds them all, each starting off. A package
holds up to 25 rules (512 KB). A bare rule file works the same way. Saving a
rule whose id the world already has replaces it and keeps the counters of
resources that still exist. The ids of rules that come with Alexandria are
taken, and a package with one of them is refused whole.

To make a rule built in for everyone on a server, put the file (rule or
package) in `mods/` instead. To share rules together with templates, library
pages, places and encounters as one install, use a
[collection](COLLECTIONS.md).

Mods are free to share. You can link to a donation page such as Ko-fi, but a
mod shared through Alexandria can't be paid-only or locked. The built-in rules
in `mods/` are MIT, so you can copy them as a start. See
[LICENSING.md](LICENSING.md#mods).

## API

Under `/api/worlds/:world/mods`: `GET /` (the GM gets every rule, a player
only those on), `GET /rules`, `GET /counters`, `GET /log`, `POST /check`,
`POST /import` (a rule or a package), `GET /export?ids=a,b` (a package of
those rules, or of every rule that is on), `GET /:id/export` (a package of one), `PUT /:id/enabled { on }`,
`PUT /:id/options { options }`, `DELETE /:id` (GM only, except the reads), and
`POST /:id/act { action, player?, resource?, note?, rollId?, channel?, atTable? }`.
House rules: `POST /homebrew { id?, name, text, gm?, words?, roll?: { label, kind, mode, places, word }, settings?: { switchId: value }, on? }`
(Game Master; no `id` makes a new rule `hb-<name>` and turns it on),
`POST /:id/rolls/:roll { attack? (index into the Character module's attacks), bonus? }`
`POST /:id/suggest` (Game Master; suggested extras for any of this world's own mods, also at `/homebrew/:id/suggest`),
`PUT /:id/extras { roll?: {...} | null, gm?, words? }` (Game Master; a non-mini mod's extras, raises the version)
and `GET /attacks` (my Character module's attacks).
Mod studio: `GET /guide?part=start|counters|data|presets|manifest` and
`GET /:id/file` (a rule or an example as its file), both GM only; `POST /check`
also returns `preview` (lines) and `draft`, and `POST /import { draft }` saves
a checked draft (an hour). Data systems: `GET /:id/records?kind&player`,
`GET /:id/records-log`, `POST /:id/records/:action { recordId?, player?, values?, amount?, note? }`,
`POST /:id/prompts/:prompt` (GM), `GET /prompts/open`,
`POST /:id/prompts/round/:round/answer { choice, values? }` and
`POST /:id/prompts/round/:round/close` (GM).
Live events: `mods` (rules changed), `mods-counts` (to the GM and the
player whose counters changed), `mods-note` (GM only), `mods-records` and `mods-prompt`.

## For developers: shipping a system as a house rule

A feature adds `houseRules: ['spell-points', ...]` to its `Feature`: the ids
of its rule files in `mods/` (an inline rule object works too). The rule
usually holds only `presets` for the feature's own settings (and `options`
the presets read), plus `requires` when it needs settings that may be
missing. The spells feature ships spell points, the simple mana pool and spell
crafting this way. Two hooks let a feature work with house rules without
editing them:

- `addCommandResolver` (`features/sessionchat/hooks.ts`) answers a chat word;
  `postChat` posts a message as someone.
- `addTermSource` (`features/modules/store.ts`) adds glossary terms.

On the web, a feature may add `chatActions` (buttons under a chat message)
and `houseRuleTabs: [{ mod, title, component }]`: its own tab on the GM's
Mods page, shown while that rule is on (DownTime's activities, say).
