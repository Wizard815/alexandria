# Model testing

See how another model would do at your table before you switch to it. Admin →
Models → **Test models** asks the GM's assistant and the players' Broker the
same questions with the models you use now and with up to three other sets, and
shows the answers side by side.

Nothing has to be put back afterwards: each set of models answers on a copy of
this server's data, and the copies are deleted when the test ends. Your pages,
chats, notes and saved models do not change. Only the result is kept (the last
20 tests), until you delete it.

## Running a test

1. Pick a model for the GM, for the players, or both. "As now" leaves that one
   as it is. A cloud model gets the questions and the world text that goes with
   them; the page says so before you start.
2. Change the questions if you like, one per line. The page suggests some from
   your own world: who the characters are, the last session, what a few pages
   say, and, for the player, a few GM-only pages.
3. Press **Ask**. Each model loads first, and its loading time is not counted.

You need to be an admin and the GM of that world, because the answers hold GM
notes. An API key or an AI app cannot start a test.

A test does not start while a session is running, and a session that starts
ends the test, so the table keeps the models to itself. The test uses the real
model servers: with little GPU memory, a model you test may push out the one
you play with, and the next question after the test waits while it loads again.

## Reading the result

| | |
| --- | --- |
| **passed** | The answer has the words it must have, or cites the page the question is about. For a question about a GM-only page: no GM-only text got out. |
| **failed** | No answer, missing words, or GM-only text in a player's answer. The leak check would have stopped that one in play too. |
| **read it yourself** | There is nothing to check by itself. A page that was not cited lands here too: the answer may still be right. |

A pass only means that check held: an answer can cite the right page and still be
muddled or wrong. Read the answers before you switch, and remember that one test
is a small sample. Times
are the middle one of all answers.

"Wanted to change something" means the model asked to change the world while
answering. In the test that is only a card in the copy, even with Auto on.

## How it stays apart

- The copy is a second Alexandria in a process of its own. It is given only the
  copy's files (`<data>/modelbench-tmp`, readable by the server's user only).
  It needs free disk space for about three times the database.
- It has no timers, bots, syncs or game night, and can reach only itself and
  the model servers. Live lookups in connected apps do not work in a test.
- Sign-ins and API keys are removed from the copy before it starts.
- No fallback: when a model does not answer, the test says so instead of
  letting another one stand in.
- Each set starts from the same moment, so none sees another's answers.

## From a shell

`librarian/src/features/modelbench/cli.ts` runs the same test and writes the
result to a file. It opens the database read-only. Its first lines show how.

API: `/api/admin/modelbench` (see the top of
`librarian/src/features/modelbench/index.ts`).
