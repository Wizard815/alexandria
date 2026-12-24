# Quest Log and Job Board

An addon (`quest-log`) for the party's quests. GM and players open it from **Quests** in the menu; players also
see their open quests on their home page.

## A quest

- a title and what it is about;
- who gave it (someone from **People**, or just a name) and where;
- steps. The GM can mark a step **Hidden**: players see "there is more to this than you know yet" until the GM
  taps the eye to reveal it. Revealing a step writes "New step: ..." in the quest's log;
- a reward: coin in gp and anything else in words (a favour, a map);
- a deadline in days from now on the **world clock**. Cards show the time left, and a party quest due within a
  day shows on everyone's glance;
- who can see it: the party, or the GM only;
- GM notes nobody else reads.

The GM edits the steps as **Blocks** or sees them as a **Tree** (quest, steps, reward). **Ask Minerva** helps
with steps, a twist or a reward, and **Draft from the last recap** asks Minerva to turn the last session into
quests and leads.

## Where a quest is

| Tab | Status | What it means |
| --- | --- | --- |
| Open | active | the party took it on |
| Job board | posted | a job on offer at a place; players vote **Take it** or **Pass** |
| Heard of | rumoured | a lead nobody followed up yet |
| Finished | done, failed, dropped | over; the GM can open it again |

The job board groups jobs by place and puts the party's current place first (from **Party travel**, when the
world uses it). Players see how many want to take or pass a job; the GM sees who. When more than half the players
voted to take a job, the GM gets a glance alert. **Take it for the party** moves it to Open and clears the votes.

**Done and pay the reward** puts the coin reward into the party purse, once.

## Notes and the session log

Anyone can add a note to a quest. A player's note is theirs and the GM's only. Party quest changes (taken on,
done, failed, and so on) become lines in the session draft, so the recap mentions them.

## Assistants

`list_quests` (GM and players; players get party quests without hidden steps), `make_quest` and
`set_quest_status` (GM).

## For addon makers

`createQuest(d, worldId, { title, status, placeLabel, steps, ... })` and `openQuestsAt(db, worldId, place)` in
`librarian/src/features/quests/index.ts`. Rumours and factions use them to turn a lead into a quest.

## Givers and standing

A quest's "Given by" person and "For a faction" both feel it when the quest ends: done raises their standing with
the party, failed or dropped lowers it (±1 by default; set "Standing when it ends" to 0, 2 or 3). It happens once.
A quest step's flag button runs it as a scene challenge: winning ticks the step.
