# Session Zero and Safety Tools

An addon (`safety-tools`) that helps a table agree on what is in the game and lets anyone step out of a scene
without having to explain. GM and players open it from **Safety tools** in the menu.

## Lines and veils

Each person goes through a list of topics on their own and marks the ones they care about:

- **Fine**: it can be in the game.
- **Veil**: it may happen, but off-screen, with no details.
- **Line**: it never happens in the game.

Unmarked means no preference. The world starts with about 30 topics in groups (violence, body and mind, people,
world, fears). The GM can add their own, remove any, and put the starter topics back.

What a person marks is theirs. The **table** tab shows one summary: for each topic, the strictest answer anyone
gave. It never says who chose it. The GM sees each player's answers on the **Players** tab, unless that player
switches on **Stay anonymous**: then their answers count in the summary only, and their note is hidden too.

A player who joins later finds the list waiting on the same page.

## The assistants keep the lines

The table's lines and veils go into the context of Minerva and of every Squire, recaps included, so what they
write steers clear of lines and keeps veiled topics off-screen. The `safety_summary` tool gives them (and any MCP
client) the lines, the veils and the session zero answers.

## Session zero

The GM answers a short set of questions for everyone (tone, fights between player characters, character death,
missed sessions, table habits, unclear rules) and can add or remove questions. Players see the answered ones.

## Pause

During a session a small **Pause** button sits in the bottom-left corner of every page. Anyone can press it.
Nobody, the GM included, is told who pressed it.

While the table is paused:

- every screen dims with a short message;
- music and ambience drop to a low volume (nothing restarts);
- the lights run the **Safety tools: The table is paused** cue, if the GM switched it on under
  Lights → Event hooks → From other addons (a scene, or a flash of a colour).

Only the GM can press **Go on**. Volumes go back to what they were, and the "goes on" light cue runs if it is on.
A second press within ten seconds of the last pause does nothing, so a double tap never pauses twice.

## Check-ins

When a session closes (the GM approved the recap), a check-in opens by itself in every world that uses the
safety tools. Players see it on their glance and phone: "felt good", "okay, small things" or "I would like to talk
about something", with an optional note, and they can send it without their name. The GM sees the answers and how
many players are still to answer, can open a check-in by hand, and closes it when done.

## For addon makers

- `addAssistantNote(fn)` in `librarian/src/core/notes.ts` adds text every assistant keeps in mind.
- `addLightHook({ key, label, from, color })` and `lightCue(d, worldId, key)` in
  `librarian/src/features/lights/hooks.ts` let any addon name a moment the GM can light.
