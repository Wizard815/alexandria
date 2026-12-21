# Tool picker

Alexandria has about 330 tools. An assistant is offered about 25 of them per
message, picked by the words of the message and by meaning (embeddings). That
nearly always includes the right tool, but a small chat model then has to find
it among 25, and it often takes a near miss: `lookup_term` for a magic item,
`get_live` for a player's coin, `activate_scene` for the lights.

The **Tool picker** is an optional plugin (under AI models) that does what
[getmytools](https://github.com/Wizard815/getmytools) does for MCP: a second
model reads the whole toolbox, one line per tool, and names the one to four
tools the message needs. The assistant is then offered:

- **Narrow** (the default, best for small chat models): the picks plus a few
  core tools (library search and reading, who is, rules lookup, the combat
  tracker, `more_tools`). About 11 tools instead of 25.
- **Add**: its usual list, with the picks added if they were missing.

A pick that fails, is slow (6 s by default) or names no real tool changes
nothing: the usual list is used. Picks are kept for an hour per wording, so a
repeated ask costs nothing.

## Turning it on

1. Admin → Models → Jobs → **Tool picker**: give it a model. It never falls
   back to the chat model, so nothing changes until you do.
2. Admin → Models → **Tool picker** card: on or off, Narrow or Add, which chats
   ask it (Minerva, player chats, the Squire, macros and spoken commands), and
   a box to try an ask and see what it picks.

The prompt is about 12,000 tokens (the toolbox) plus the ask. The toolbox comes
first and in name order, so a server with prompt caching (llama.cpp, vLLM)
reads it once.

## Which model

House test, 30 asks worded the way people talk (24 Game Master, 4 player, 2
Squire), each with the tools that answer it:

| Picker model | Right tool picked | Time per pick |
|---|---|---|
| Gemma 4 26B-A4B | 29 of 30 | about 2 s |
| Mistral Nemo 12B | 27 of 30 | 2 to 3 s, some over 20 s; names tools that do not exist (dropped) |

Gemma 4 26B-A4B (a mixture of experts with 4B active) is the one to use; it
should fit beside a 12B chat model on a 24 GB card at Q4 with a modest context
(not tried on a real card yet).

## Where it helps

Same 30 asks, the chat model's tool calls with the picker off and on (Narrow,
Gemma 4 26B-A4B picking):

| Chat model | Off | On |
|---|---|---|
| Mistral Nemo 12B | 22 of 30 | 26 of 30 (players and the Squire: 2 of 6 to 4 of 6) |
| Tencent Hy4 Flash | 26 of 30 | 27 of 30 |
| Ternary Bonsai 2 9B (player asks only) | 2 of 6 | 2 of 6 |

- It helps chat models that do call tools but pick the wrong one (Nemo class).
- A strong tool caller (Hy4 Flash) already picks right; the picker adds a
  second call for little.
- Models that rarely call tools at all (Gemma 3 12B, Bonsai 9B) answer from the
  context Alexandria prefetches, so the picker cannot help them. What helps
  them is the context itself.
- Maths, deadlines and gathering facts from many pages are not tool choices:
  the picker does not help there (see [MINERVA.md](MINERVA.md)).

## API

- `GET /api/admin/toolpick`: settings, whether the `pick` job has a model, picks since start.
- `PUT /api/admin/toolpick` `{ on, mode: 'narrow'|'add', gm, player, helper, task, max (1-8), timeoutMs }`.
- `POST /api/admin/toolpick/test` `{ text, harness: 'gm'|'player'|'helper'|'task' }`: what it picks, how long it took.
