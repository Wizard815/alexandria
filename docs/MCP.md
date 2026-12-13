# Connect Claude and other AI apps (MCP)

Alexandria is an [MCP](https://modelcontextprotocol.io) server. Claude Desktop,
Claude Code, Cursor or any other MCP app can look things up in a world and,
with a Game Master's write key, make changes there. Mods and code mods can
add their own tools to it.

The server is at `/mcp` on your Alexandria address (Streamable HTTP, JSON
replies, no sessions). Every call carries a **scribe key**, and every tool
calls Alexandria's own API with that key. So the app gets exactly that
person's access:

| Key | The app can |
| --- | --- |
| A player's key (read-only, one is made when they join) | Read what that player can see. Never GM pages, never another player's things. |
| A GM's read key | Read everything in the world. Change nothing. |
| A GM's write key | Also save pages, add NPCs, give items and coin, send quick events, run combat... |

Make keys in the world under **Connect an AI**. A key is shown once.

## Claude Desktop

Claude Desktop runs the **Alexandria extension** on your computer. The
extension passes every message on to your server, so Alexandria can stay on
your home network: no public address, no port forwarding, no sign-in page.
The computer only has to be able to open Alexandria in a browser.

1. In your world, open **Connect an AI** and make a key.
2. Press **Download for Claude Desktop** (the file is `alexandria.mcpb`,
   also at `https://<your server>/mcp/claude-desktop.mcpb`).
3. Open the file, or drag it onto Claude Desktop's **Settings → Extensions**.
4. Press **Install**. **Alexandria address** is filled in. Paste the key
   into **Scribe key** (Claude Desktop keeps it in the system keychain).
5. Turn the extension on and ask Claude about your world.

The download holds no key. It works on macOS, Windows and Linux, using the
Node.js that comes with Claude Desktop.

The address it fills in is `ALX_PUBLIC_URL` when that is set, otherwise the
address you downloaded it from. If you downloaded it on a different address
than your other computers use (say `localhost`), change the address in the
extension's settings.

## Claude Code, Cursor and other apps

The card shown when you make a key has ready-to-paste settings. For Claude
Code:

```bash
claude mcp add --transport http alexandria https://alexandria.example.com/mcp \
  --header "Authorization: Bearer alx_..."
```

For apps that read an `mcpServers` file (Cursor, VS Code, a project's
`.mcp.json`):

```json
{ "mcpServers": { "alexandria": { "type": "http", "url": "https://alexandria.example.com/mcp",
  "headers": { "Authorization": "Bearer alx_..." } } } }
```

Claude Desktop's own `claude_desktop_config.json` only starts local
programs, so it cannot take this; use the extension above.

## Claude on the web and phones (custom connectors)

A custom connector on claude.ai is reached from Anthropic's servers, so
Alexandria needs a public HTTPS address. Alexandria does not sign in with
OAuth yet, so a custom connector only works where your Claude organisation
has **Request headers** (in beta): add the connector with **No sign-in** and
an `authorization` header of `Bearer <scribe key>`. Otherwise use Claude
Desktop with the extension.

## Tools from mods and plugins

Two kinds of mod add tools. Both show up next to Alexandria's own tools only
in worlds where they are on. Inside Alexandria, Minerva and the players'
broker chat get them too.

**A rule file** (`.alxmod.json`, see [MODS.md](MODS.md#tools-for-ai-apps))
names up to 8 tools in its `tools` part. Each one is a shortcut to something
the rule already has: its counters, one of its lists, an action, a record
action or a prompt. So a tool never does more than the rule's own buttons,
and a file from a stranger is still safe. An AI app sees them as
`mod_<rule id>__<name>`, for example `mod_hero_dice__grant`.

**A code mod** (see [CODE_MODS.md](CODE_MODS.md)) lists `mcpTools`, the same
shape as Alexandria's built-in parts. Its tools are offered while one of its
house rules is on in the world (always, when it ships none).

Who gets which tool follows the part it points at: a GM action is a GM write
tool, a player's own action goes to that player's key, reads go to everyone
who may read. A rule for the GM only (`"audience": "gm"`) never gives a
player a tool, and a rule each player turns on for themselves gives tools
only to the players who did.

## What goes wrong

- **"Cannot reach Alexandria at ..."** in Claude Desktop: the extension's
  address is wrong, or the server is off. Open the address (without `/mcp`)
  in a browser on the same computer.
- **"Alexandria did not accept the scribe key"**: the key was revoked, or is
  for another server. Make a new one under **Connect an AI**.
- **A mod's tools are missing**: the mod is off in this world, it is for the
  GM only, or (a rule each player turns on) this player has not turned it on.
  A tool name an Alexandria tool already uses is left out.
- **Claude lists the old tools**: Claude reads the list when it connects.
  Turn the extension off and on, or start a new chat.
