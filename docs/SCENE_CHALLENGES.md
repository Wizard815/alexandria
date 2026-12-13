# Scene challenges

An addon (`scene-challenges`) for scenes that are not a fight but still need tension: a chase, sneaking in, a
heist, a debate, a research crunch, a hard journey. The party earns points toward a goal; something works
against them; they win or it slips away.

## How it scores

Each check is scored against the skill's DC:

| Outcome | When | Points |
| --- | --- | --- |
| Crit | beat the DC by 10 or more | +2 |
| Success | meet the DC | +1 |
| Fail | miss it | 0 |
| Crit fail | miss by 10 or more | -1 (never below 0) |

A natural 20 moves the outcome up one step, a natural 1 down one. Trying the **same skill again** raises its DC
(by 2 by default), so the party has to mix approaches.

The **opposition** can work in one of three ways:

- none;
- **grows every round** (a chase: the quarry pulls ahead by its "per round" each time the GM presses Next round);
- **grows on failures** (an alarm: a fail adds 1, a crit fail adds 2, and a crit fail costs no points).

The challenge is **won** when the points reach the goal. It is **lost** when the opposition reaches its number,
or when a round limit passes without the goal. The GM can also end it as won or lost at any time, and **Undo**
takes back the last line (and opens a finished challenge again).

**Thresholds** are milestones ("Past the outer guards" at 4 points). Players see a threshold's text only when
it is reached, and it is posted in the table chat during a session.

Sizes: quick (4 points), standard (8), long (20), epic (35).

## Templates

Chase, journey montage, infiltration, research, influence, heist, and a blank one. Each comes with skills, DCs
and thresholds the GM can change as **Blocks**, or see as a **Tree** (start, thresholds, won, lost).

## At the table

- Players see a bar across the top of their screen with the points, the opposition, the last threshold, and a
  button per skill. A tap opens the usual roll prompt (roll in the app, or tap the face rolled at the table), with
  the bonus from the sheet. Players never see DCs.
- The GM gets a band on every GM page: pick the skill and who rolled, score Crit / Success / Fail / Crit fail,
  Next round, Undo, Won, Lost. The DC shown is the current one.
- A challenge set to "Only me" shows no bar to players.

## Lights and sound

Six light cues show under **Lights → Event hooks → From other addons**: a challenge starts, a check scores, a
setback, a threshold, won, lost. Each can run a scene or flash a colour.

For sound, the GM picks a sound effect from the library for each cue in the challenge's setup; the GM's screen
plays it at the table when that cue happens.

## Assistants and the recap

`list_challenges` (everyone, no DCs for players), `start_challenge` and `score_challenge` (GM). A finished
challenge the party could see becomes a line in the session draft ("Rooftop chase: won with 8 of 8 points.").

## Ties to quests, factions and clue boards

In the challenge editor, **Ties to** links a challenge to other parts of the world:

- **Quest and step.** Winning ticks that quest step. Losing writes a line in the quest's log. A quest step's flag
  button ("Run as a challenge") opens this page so the next template you pick is already tied to that step.
- **Faction.** A win moves their standing with the party up by one, a loss down by one.
- **Pin clues on.** Each threshold with text is pinned as a clue card on the party's clue board or your own.

A result is applied once: undoing the last check and winning again does not tick or move anything twice.
Players never see what a challenge is tied to.
