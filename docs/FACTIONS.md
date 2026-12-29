# Living Factions

An addon (`living-factions`) for the groups that move the world while the party is busy: a thieves' guild, a
cult, a merchant bank, a rival company. Open it from **Factions** in the menu.

## A faction

- who they are, their **goal** and their **home town** (their rumours and jobs show up there);
- a **tier** from 1 (a gang) to 5 (an empire);
- a **progress clock** of 4 to 12 steps toward the goal. A full clock means they got what they wanted: the
  faction is marked "goal reached" and the whole town talks about it (a rumour);
- the party's **standing** with them, from -3 to +3: Hostile, Unfriendly, Wary, Neutral, Friendly, Trusted,
  Allied;
- GM notes.

## Two ways to run them

**Threat list** (light): you tick the clock by hand (+1 / -1) when something happens. The GM's glance warns you
when a clock is one step from full.

**Faction turns**: on each turn the faction rolls d6 plus half its tier:

| Roll | What happens |
| --- | --- |
| 2 or less | a setback: the clock goes back a step |
| 3-4 | the clock moves a step |
| 5 | the clock moves a step and a rumour about them goes round their town |
| 6 or more | the clock moves two steps, a rumour goes round, and a job goes up on their town's job board |

Run a turn by hand with **Run a faction turn**, or let the world clock run one **every week** or **every day**
(at most four turns catch up at once). Rumours land in the Rumour Mill and jobs in the Quest Log when the world
uses them.

## What the party sees

A faction stays off the players' page until you set **Does the party know of them?** to yes. Even then its goal
and clock stay hidden until you switch on **The party knows their goal**. Players always see their standing.
What a known faction does shows in its history and in the session draft; moves toward an unknown goal reach the
party only as rumours.

## Assistants and other addons

`list_factions` (everyone; players see what they know), `faction_turn` and `tick_faction` (GM). For code:
`factionTurn(d, worldId)`, and `setFactionDriver(fn)` lets another addon, such as the Auto-Life world sim,
decide each faction's move instead of the dice.

## People, members and quest givers

- **People have standing too**, on the same Hostile (−3) to Allied (+3) scale. The Factions page has a People tab
  with arrows to move it; players see the people they know who feel some way about the party.
- **Hide one person's standing.** The eye button next to a person keeps their standing from the players (the
  GM still sees it, marked "Hidden from players"). Moving their standing keeps it hidden. Minerva can do the same
  with `set_person_standing` and `hidden: true`. Players can never change standing or the switch.
- **Members** of a faction are the people whose Library page says `member_of: "[[Faction name]]"` (Relations).
  They are listed on the faction's card.
- **Quests move standing.** A quest can be given by a person and/or for a faction. When it ends, standing with
  both moves by "Standing when it ends" (±1 by default, 0 for no change): up when done, down when failed or
  dropped. This happens once per quest.
- A scene challenge tied to a faction moves its standing too (+1 won, −1 lost).
