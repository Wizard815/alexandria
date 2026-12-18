# Play-by-post

Slow play between sessions. The GM opens a **scene**, says who is in it and
in what order they act, and the story goes on in posts over days. It works in
the app (**Play-by-post** in the menu, phone friendly) and, if the world has a
[Discord bot](DISCORD.md), in a Discord channel linked to the scene.

Turn it on under **Mods**: the house rule *Play-by-post*
(`mods/play-by-post.alxmod.json`, claimed by `features/playbypost`). Its options:

| Option | Default | What it does |
| --- | --- | --- |
| `nudgeHours` | 24 | Hours before the player whose turn it is gets a nudge, then again every that many hours. 0 never nudges. A scene can set its own. |
| `autoAdvance` | on | An in-character post passes the turn to the next in the order. Out-of-character posts and rolls never do. |
| `discord` | on | Scenes linked to a Discord channel post there too. |

## A scene

- **Title**, and **who is in it**. With nobody picked, the whole party can read
  and post. With a cast, everyone can still read it but only the cast posts.
- **Private**: only its cast and the GM can see it at all (a whisper, a split
  party). A private scene needs a cast.
- **Turn order** (optional): the players in the order they act. The player
  whose turn it is gets a *Your turn* notification (the notifications kind
  *Your turn*), and *Still your turn* each time the nudge time passes.
  **Pass my turn** hands it on; the GM's **Next turn** skips someone.
- **Posts** are *in character*, *out of character*, or a **GM note** that only
  the GM sees. `/roll d20+5 stealth` in a post is rolled on the server, with
  house rule roll bonuses (flanking, degrees of success). A post marked
  `[Elvish] …` reads garbled to players who do not speak it while
  [Polyglot](../mods/README.md) is on.
- **Close with a summary**: the GM writes it, or asks Minerva to sum the scene
  up (`list_pbp_threads`, `read_pbp_thread`, `close_pbp_thread`). Players see
  the summary. A closed scene takes no posts; the GM can reopen it.

## Discord

Put a Discord channel id on a scene. Then:

- every post made in the app is posted in that channel as
  `**Brindle**: what she says`, rolls as a dice line; GM notes never are;
- a linked player types **`/post text: …`** (and *voice: Out of character* if
  they want) in that channel to post as their character;
- **`/roll`** in that channel lands in the scene instead of the table chat;
- closing the scene posts its summary there.

The bot needs no new permissions (it still needs View Channel and Send
Messages in that channel). To use a Discord *thread*, give the bot **Send
Messages in Threads** there and use the thread's id. The bot does not read
ordinary Discord messages (no Message Content intent), so posts come in through
`/post` only. The channel is Discord's to protect: link a private scene only
to a channel just its cast can see.

## What goes wrong

- **"Play-by-post is off in this world"**: turn the house rule on under Mods.
- **`/post` says there is no scene**: the scene is closed, it has no channel
  id, the id is another channel, or the player is not in a private scene.
  Players must link their account first (`/link`, see DISCORD.md).
- **No nudges**: the scene has no turn order, `nudgeHours` is 0, or the player
  turned *Your turn* notifications off.
- **A post in Discord but not in the app**: Discord was down when it was
  posted in the app; the app keeps the post either way.
- House rule roll hooks add their bonuses to a scene roll, but their chat
  lines (a fumble note) go to the table chat only while a session runs.

## API

Under `/api/worlds/:world/pbp`: `GET /` (`{ on, threads }`), `POST /` (GM:
`{ title, private?, cast?, turnOrder?, nudgeHours?, discordChannel? }`),
`GET /:id` (the scene and its posts; marks it read), `PATCH /:id` (GM: the
same fields plus `turnIndex`, `status`), `POST /:id/posts { body, voice: ic | ooc | note }`,
`DELETE /:id/posts/:pid` (GM or author), `POST /:id/pass`, `POST /:id/close { summary }` (GM).
Live event: `pbp` (to everyone who can see the scene).

Addons talk to Discord through the chat bridge (`librarian/src/core/chatbridge.ts`):
`addBridgeCommand` adds a slash command, `addBridgeRoller` claims `/roll` in a
channel, and `bridgePost` posts. Nothing there imports the bot.
