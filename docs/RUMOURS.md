# Rumour Mill and Broadsheet

An addon (`rumour-mill`) for what people are saying. Open it from **Rumours** in the menu.

## Rumours

A rumour is a line people say ("The lighthouse keeper sold his soul"), with:

- **truth**: true, half true or false, and a note on what is really going on. Only the GM sees these;
- the **town** where it goes round and **who spreads it**;
- who it is **aimed at**: a player character it is a hook for;
- a state: draft (nobody can hear it yet), going round, died out, debunked.

**Roll 3 drafts** makes drafts from the **Rumour seed** random table (add the starter tables, or write your
own table) with a truth rolled for each: about 6 in 10 true, 2 half true, 2 false. **Ask Minerva** writes some.

## How players hear them

- **Ask around**: a player hears one rumour going round where the party is (from Party travel) that they have
  not heard yet. A rumour aimed at their character comes first.
- **Gather rumours**: a one-day DownTime activity that does the same.
- The GM can **let them hear it**: the whole party or one player.
- **Overheard on arrival**: give a rumour a DC ("Overheard on arrival, DC" in the editor; new rumours start at 12).
  When the party arrives in its town, each player whose passive Perception (from their sheet, else 10) meets the
  DC hears it without asking and gets a note on screen. Each player overhears at most two per arrival, rumours aimed
  at them first. Arrival means Party travel moved them to a new place, or the GM set "Party is here" for a town on
  the Shops page. Staying in the same place does not overhear again. **Overhear in <town>** on the Rumours page
  does it now (say, when they walk into the tavern). A blank DC means the rumour is heard only by asking around.

Players keep the rumours they heard on their Rumours page. They never see whether a rumour is true. What one
player heard is theirs until the GM tells the party.

**Make it a lead** puts a rumour in the quest log as a quest the party has "heard of". When the rumour is not
true, the quest's GM notes say so.

## The mill

When a session closes, the mill rolls 2d6 for each rumour going round:

| 2d6 | Suggestion |
| --- | --- |
| 2-5 | it dies out |
| 6-8 | nothing changes |
| 9-11 | it spreads to another town (a copy, "from travellers from ...") |
| 12 | it grows in the telling |

Nothing changes until the GM says yes to a suggestion on **The mill** tab. **Turn the mill now** rolls it by hand.

## The broadsheet

**New issue from the news** writes a first draft from what the party could know: the weather, rumours someone
heard, and jobs posted on the job boards. The GM edits it (Markdown) and publishes it to the party.

Before it goes out, the **leak judge** checks it: if it repeats a run of words from the GM's own notes, it
stops and says so, and the GM can change it or publish anyway.

## Assistants and other addons

`list_rumours` (GM with truth; players only what they heard) and `make_rumour` (GM). For code:
`addRumour(d, worldId, { text, truth, town, ... })`, `gatherFor(...)` and `turnMill(...)` in
`librarian/src/features/rumours/index.ts`. Living Factions and the Auto-Life sim can add rumours this way.
