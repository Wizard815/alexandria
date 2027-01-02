# Mods (house rules)

Every house rule that comes with Alexandria is a rule file in this folder.
The server reads each `*.alxmod.json` here when it starts, and the GM turns
them on under **World → Mods & rules**. See [docs/MODS.md](../docs/MODS.md)
for the format.

| File | Rule | Switches on |
| --- | --- | --- |
| `inspiration-rerolls.alxmod.json` | Inspiration as rerolls | Personal, everyone and GM rerolls, the sheet's Re-rolls module and `/reroll` |
| `spell-points.alxmod.json` | Spell points | The standard spell points variant for every character (spells feature) |
| `mana-pool.alxmod.json` | Simple mana pool | Alexandria's own mana numbers (spells feature) |
| `mana-system.alxmod.json` | MANA spell system | Wizard's MANA rules; needs the MANA engine |
| `spell-crafting.alxmod.json` | Spell crafting (Codex) | Learning spells by combining known ones (spells feature) |
| `downtime.alxmod.json` | DownTime | Downtime activities from common to legendary, the GM's Downtime button and the players' popup (downtime feature); the ready-made activities are data in its `presets.downtimePremade` |
| `downtime-haunted-events.alxmod.json` | Haunted town events | An event pack for DownTime (`content.downtimeEvents`; needs DownTime) |
| `tavern-games.alxmod.json` | Tavern Games | Dice, card, wheel and reel games with NPC gamblers (tavern feature, see [docs/TAVERN.md](../docs/TAVERN.md)) |
| `handwriting-intake.alxmod.json` | Handwriting intake | Handwritten pages read into searchable notes (handwriting feature, see [docs/HANDWRITING.md](../docs/HANDWRITING.md)) |
| `open5e.alxmod.json` | Open5e and the 5e SRD API | Lets the GM import free rules books into the world (open5e feature, see [docs/MODULES.md](../docs/MODULES.md)) |
| `initiative-crits.alxmod.json` | Initiative crits | A natural 20 or 1 on initiative counts once the GM confirms it (options; initiative feature) |
| `potion-bonus-action.alxmod.json` | Potions as a bonus action | Rule text and assistant guidance |
| `flanking-bonus.alxmod.json` | Flanking: +2, not advantage | Hook: `flank` in an attack roll's words adds the bonus (option) |
| `skill-check-crits.alxmod.json` | Criticals on ability checks | Hooks: a natural 20 or 1 on a check says so |
| `hidden-death-saves.alxmod.json` | Hidden death saves | Switch: players see a dying character only as down |
| `max-hp-level.alxmod.json` | Hit points: roll, keep the better | Rule text and assistant guidance |
| `gritty-rests.alxmod.json` | Gritty realism rests | Switch: the clock's rests take 8 hours and 7 days |
| `party-inspiration.alxmod.json` | Party inspiration pool | A shared pool on every sheet (data system) |
| `lingering-injuries.alxmod.json` | Lingering injuries | Injuries per player that heal over long rests (data system); hooks remind the GM on a drop to 0 or a crit |
| `brutal-crits.alxmod.json` | Brutal critical hits | A crit deals the dice's maximum plus one normal roll. (hook: `crit` in a damage roll's words) |
| `critical-fumbles.alxmod.json` | Critical fumbles | A natural 1 on an attack gives a mild mishap: drop the weapon, an opening, or a stumble. (hook) |
| `free-feat.alxmod.json` | A free feat at 1st level | Every character starts with one extra feat. (rule text) |
| `full-hit-dice.alxmod.json` | Full hit dice on a long rest | A long rest gives back all spent hit dice. (switch) |
| `massive-damage.alxmod.json` | Massive damage | Half your HP maximum in one hit: DC 15 Constitution save or a d10 result. (hook: GM note) |
| `morale.alxmod.json` | Morale | Enemies may flee or surrender (DC 10 Wisdom save) when a fight turns against them. (hook: GM note when half the foes are down) |
| `cleave.alxmod.json` | Cleaving through creatures | Leftover melee damage carries to another creature in reach. (hook: GM note with the leftover) |
| `side-initiative.alxmod.json` | Side initiative | Each side rolls one initiative and acts together. (rule text) |
| `slot-encumbrance.alxmod.json` | Slot inventory | Carry items equal to your Strength score; bulky ones take 2 slots. (rule text) |
| `bloodied.alxmod.json` | Bloodied | Players see foes' health in words; a Bloodied tag and chat line at half HP (switch, hook) |
| `potion-max-heal.alxmod.json` | Potions heal fully as an action | Drinking a healing potion with your action heals its maximum. (rule text) |
| `climb-big-creatures.alxmod.json` | Climbing onto big creatures | Climb a creature two sizes larger and attack it with advantage. (rule text) |
| `luck-points.alxmod.json` | Luck points | Reroll a d20 after seeing it; refills each session. Chat word /luck. (counters) |
| `stress.alxmod.json` | Stress | Horror adds stress; at the limit the character breaks for the session. A long rest takes 2 off. (counters) |
| `honor.alxmod.json` | Honor | An Honor score (0 to 20) the GM raises or lowers. (counters) |
| `exhaustion-2024.alxmod.json` | Simple exhaustion | Each level is -2 to d20 rolls and -5 feet of speed; a long rest takes one off. (counters) |
| `crafting-projects.alxmod.json` | Crafting projects | Players start projects; each long rest adds a day of work until the item is done. (data system) |
| `faction-renown.alxmod.json` | Faction renown | The party's renown and rank with each faction. (data system) |
| `training.alxmod.json` | Training | Learn a language or a tool over days of training. (data system) |
| `hirelings.alxmod.json` | Hirelings | The party's hirelings with their job, wage and loyalty. (data system) |
| `dndbeyond-import.alxmod.json` | D&D Beyond import | Import on the player sheet: Character and Stats modules, HP, counters, items (sheet feature; unofficial) |
| `degrees-of-success.alxmod.json` | Degrees of success | How far a roll beats or misses the DC in its words (`dc15`): big win, success at a cost, near miss, bad fail (hooks: `margin`) |
| `polyglot.alxmod.json` | Polyglot | Each character's languages (sheet records); a chat message starting `[Elvish]` reads garbled to players who don't speak it, partly to those who speak it a little (polyglot feature, chat body views) |
| `encounter-dry-run.alxmod.json` | Encounter dry run | GM only: XP difficulty against the party's budget and the odds from quick simulated fights, on a Dry run tab and Minerva's `encounter_dry_run`; the Battle simulator tab and `battle_simulator` play whole fights on a grid (dryrun feature, see [docs/ENCOUNTER_DRY_RUN.md](../docs/ENCOUNTER_DRY_RUN.md)) |
| `play-by-post.alxmod.json` | Play-by-post | Scenes between sessions: posts in or out of character, server rolls, a turn order with nudges, GM notes, and a linked Discord channel with `/post` (playbypost feature, see [docs/PLAY_BY_POST.md](../docs/PLAY_BY_POST.md)) |
| `initiative-pack.alxmod.json` | Initiative pack | Popcorn, speed factor, phases or fast/slow initiative (option); combatant list, `/fastinit`, `/slowinit` (data system, rolls, hooks) |
| `theatre-of-mind.alxmod.json` | Theatre-of-mind combat | Zones, hordes as one stat block and countdown dials for big threats (data system, hooks) |
| `tension-intrusions.alxmod.json` | Tension and Intrusions | A tension pool of dice, GM intrusions that offer a twist for a boon (reroll). Chat word /boon. (data system, counters, hooks) |
| `recurring-villains.alxmod.json` | Recurring Villains | Escape budget, grudge track and a due-to-return reminder, GM only (data system, hooks) |
| `seventh-stat.alxmod.json` | Seventh stat pack | Sanity, corruption, divine favour, hunger, thirst and fatigue tracks, turned on per player (data system, timers, hooks) |
| `kids-table.alxmod.json` | Kids' table | Hearts, stars, d6 only, no death, picture cards and short scenes. Chat word /star. (counters, data system, hooks) |
| `war-table.alxmod.json` | War Table | Battles, units, ships, crew stations and wind, plus a hero deed each round. Chat words /deed, /deedroll. (data system, counters, rolls, hooks) |
| `monster-taming.alxmod.json` | Monster Taming | Bond levels, training and commands for tamed creatures. Chat words /treat, /befriend. (data system, counters, timers, rolls, hooks) |
| `heists-scores.alxmod.json` | Heists and Scores | Plan less, flash back more: engagement roll, load, strain, heat and clocks. Chat word /flashback. Blades SRD credit. (data system, counters, hooks) |
| `vows-progress.alxmod.json` | Vows and progress tracks | Vows, journeys, fights and bonds as progress tracks with rank and momentum. Chat word /momentum. Ironsworn credit. (data system, counters, hooks) |
| `strongholds.alxmod.json` | Strongholds and Domains | A base with rooms, staff, treasury, unrest and seasons; turn clock on Next day or long rest; domain events table; daily order token. Chat word /order. (data system, counters, timers) |
| `harvest-craft.alxmod.json` | Harvest and Craft | Biomes, monster parts, recipes, materials that spoil, craft batches, tool wear. Chat words /toolwear, /gather, /harvestpart, /craftcheck. (data system, counters, timers, rolls, hooks) |
| `expedition-kit.alxmod.json` | Expedition kit | Journey roles, supplies that spoil, Camp and Night danger prompts, camp activities, strain. Chat words /pushon, /foragecheck, /watchcheck. (data system, counters, timers, prompts, rolls, hooks) |
| `bonds-backstories.alxmod.json` | Bonds and Backstories | Goals and people from each past, a screen-time tracker, NPC standing, deeds, debts and grudges. Chat word /bond. (data system, counters, timers) |
| `mystery-builder.alxmod.json` | Mystery Builder | GM only: cases, suspects, timeline, clue web and idea tables, ready for the clue board. (data system, hooks, timers) |
| `social-event.alxmod.json` | Social Event builder | Venue zones, guests with agendas, a timeline the party can derail, topics, an hour prompt. Chat words /poise, /mingle. (data system, counters, prompts, rolls, hooks) |
| `time-skip.alxmod.json` | Time Skip and Generations | Plan a skip, everyone picks a path, ageing, heirs, legacy, a What changed recap. Chat word /legacy. (data system, counters, timers, prompts) |
| `loot-stash.alxmod.json` | Loot, stash and wagon | Need or greed prompt, unidentified items that reveal over days, signature items that grow, a stash and wagon with slot capacity. Chat words /priority, /lootroll. (data system, counters, timers, prompts, rolls, hooks) |
| `npc-letters.alxmod.json` | NPC conversations and letters | Letters and dreams that arrive, players write to NPCs, the GM approves each line, answers come later. Chat word /letter. (data system, counters, timers, prompts) |
| `progress-trophies.alxmod.json` | Progress and Trophies | XP and milestone counters with a GM award button; party and personal progress bars, one that fills each session (counters, data system) |
| `chronicle-deeds.alxmod.json` | Chronicle of Deeds | Counts natural 20s, natural 1s and drops to 0 HP; deeds that fill each session; a hall of fame (hooks, counters, data system) |
| `recap-kit.alxmod.json` | Recap kit | Session gems the table votes on, a recap style option the assistant follows, catch-me-up notes, continuity threads (data system) |
| `pacing-coach.alxmod.json` | Pacing coach | Private spotlight count per player, the beat of the night, What next? / Break? / Pace check polls on phones (counters, prompts) |
| `gm-screen.alxmod.json` | GM Screen | A pinnable grid of rule, condition, table, note and NPC cards, for the GM only (data system, audience gm) |
| `dramatic-moments.alxmod.json` | Dramatic moments | One tap for a boss reveal, crit or last breath: chat line plus a lights/sound/stage cue note; hooks on natural 20 and drops to 0 (hooks, chat words) |
| `solo-oracle.alxmod.json` | Solo and GM-less oracle | Yes/no oracle roll buttons with odds, scene twist, NPC reaction and action-word tables; Ironsworn credit (rolls, rules tables, data system) |
| `handout-shop.alxmod.json` | Handout and print shop | A grid of handouts (letter, wanted poster, map scrap, terminal, note) the GM reveals to chat; players see revealed ones (data system) |
| `atlas-import.alxmod.json` | Atlas import | GM only: Azgaar and Watabou map files become Travel places, routes with distances and terrain, regions and shop places, previewed first and safe to repeat (atlas feature, see [docs/ATLAS_IMPORT.md](../docs/ATLAS_IMPORT.md)) |

`examples/` holds rules that are not built in. The assistant reads them as
patterns when it makes a rule for you (`house_rule_file`), and you can paste
one under **Mods & rules → Make or add one** to try it:

| File | Shows |
| --- | --- |
| `examples/hero-points.alxmod.json` | A small counters rule: give, spend, a session-start trigger, a chat word |
| `examples/downtime-lite.alxmod.json` | A whole data system: activities by tier (common 1 day to legendary 90), each player's tasks, a Downtime day popup, a timer to the goal, GM and sheet views |

## A file is a rule or a package

A rule file holds one rule (`{ "kit": 2, "id": ..., "name": ..., ... }`). A
package holds several, and is what **Export** in Alexandria gives you:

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

Both end in `.alxmod.json`, and both import the same way.

## Adding a rule here

1. Drop the file in this folder (one rule or a package). The id must be new.
2. Restart the server. A broken file is skipped with a warning in the log; it
   never stops the server.
3. `npm test` in `librarian/` checks every file in this folder.

A server can read its own folder instead with `ALX_MODS_DIR=/path/to/mods`
(for Docker, mount it and set the variable).

A rule that switches on a feature's settings (spell points, MANA, spell
crafting) is claimed by that feature by id in its `houseRules`, so it shows
the feature it belongs to. A rule that needs new code is built as a feature:
see "For developers" in [docs/MODS.md](../docs/MODS.md).

## Collections

Several of these rules can be shared and installed together as a
[collection](../docs/COLLECTIONS.md): one `.alxcollection.json` file that carries
rules, templates and guides (and, for an adventure pack, pages, people, places
and encounters). The collections that come with Alexandria live in
[`collections/`](../collections/), for example `gritty-survival` (Gritty
realism rests, Seventh stat pack, Expedition kit, Harvest and Craft, Lingering
injuries). The GM adds one under **Mods → Collections**; a rule in it that is
already in this folder is only turned on, not copied.
