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
| A player's key (read-only; works once the GM lets players connect AI apps) | Read what that player can see. Never GM pages, never another player's things. |
| A GM's read key | Read everything in the world. Change nothing. |
| A GM's write key | Also save pages, add NPCs, give items and coin, send quick events, run combat... |

Make keys in the world under **Connect an AI**. A key is shown once.

## Who can connect

The **Game Master** sets this up for their own world. No admin needs to
allow it.

- The GM can always connect their own AI apps.
- Players can connect theirs only once the GM ticks **Players can connect AI
  apps** on the GM's Connect AI page (the world setting `aiPlayers`). Then
  players find it under **More → Connect an AI**, and each new player gets a
  read-only key when they join. Off, players don't see the page, their keys
  don't work on `/mcp`, and they can't approve an app. Their keys still work
  for calendar sync. Worlds that had players before this switch came in keep
  it on.
- A player's app is always read-only and sees only what that player sees.
- The server admin has one switch for the whole server:
  `ALX_APP_CONNECT=0` turns off apps that ask for a connection (below).

### Ways to sign an app in

`/mcp` does not talk to Authentik or any other sign-in service itself. An
app gets a scribe key one of three ways:

1. **Paste a key** made under Connect an AI (Claude Desktop extension,
   Claude Code, Cursor).
2. **Sign in and approve** (OAuth): the app opens Alexandria's approve page,
   the person signs in the way they normally do (password, or Authentik if
   the server uses it), picks the world and read or write, and taps Allow.
3. **A device code** for apps with no browser: the app shows a code, the
   person types it at `/connect`.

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

## Apps that ask for a connection

An AI app does not need a key pasted in. It can ask Alexandria, and a
signed-in person says yes on the **Connect an app** page (`/connect`): they
pick one of their worlds and **Read only** or (the GM) **Make changes**.
Only then does the app get its key, the same kind Connect an AI makes. It
shows there as "<app name> (connected app)", and **Revoke** cuts it off.

![Approving an app](screenshots/app-connect/1-approve-app-desktop.png)

There are two ways to ask:

**Sign in (OAuth 2.1).** This is what Claude's custom connectors (claude.ai,
the phone apps, Claude Desktop's Connectors), ChatGPT and other MCP apps do
by themselves. Add a custom connector with your address ending in `/mcp`
and leave the sign-in settings on their defaults. The app finds Alexandria's
sign-in from `/mcp`, registers itself (or, for Claude, uses its published
identity), and sends you to Alexandria to say yes. These connectors are
reached from the app maker's servers, so Alexandria needs a public HTTPS
address (`ALX_PUBLIC_URL`, see [HOSTING.md](HOSTING.md)).

**A code (device flow).** For an LLM, agent or script that cannot open a
browser, on any network:

```bash
curl -s https://alexandria.example.com/oauth/device -d client_name="My agent"
# { "user_code": "KGVT-PSSQ", "verification_uri_complete": "https://.../connect?code=KGVT-PSSQ",
#   "device_code": "alx_dev_...", "interval": 5, "expires_in": 600 }
```

The app shows the code or the link. The person opens it in Alexandria and
says yes. Meanwhile the app asks every 5 seconds:

```bash
curl -s https://alexandria.example.com/oauth/token \
  -d grant_type=urn:ietf:params:oauth:grant-type:device_code -d device_code=alx_dev_...
# { "access_token": "alx_scr_...", "token_type": "Bearer", "scope": "read",
#   "mcp_url": "https://.../mcp", "world": { "name": "Ravenmoor", ... } }
```

Before that it answers `authorization_pending`, `slow_down` (asked too
fast), `access_denied` (the person said no) or `expired_token` (after 10
minutes). Then the app uses `access_token` as its bearer token on `mcp_url`.

The endpoints, for app makers: `/.well-known/oauth-protected-resource`,
`/.well-known/oauth-authorization-server`, `POST /oauth/register`
(dynamic registration, public clients), `GET /oauth/authorize` (PKCE S256
only), `POST /oauth/device`, `POST /oauth/token`. `/mcp` answers 401 with
a `WWW-Authenticate` header that points at the first one.

| Setting | Default | What it does |
| --- | --- | --- |
| `ALX_APP_CONNECT` | on | `0` turns asking off: no registration, no requests. Keys made by hand still work. |
| `ALX_OAUTH_CIMD_HOSTS` | `claude.ai,claude.com` | Hosts whose `https://` client ids Alexandria reads as a client metadata document. Other apps register. |

What is safe about it: nothing is granted without a signed-in person's tap
(a key cannot approve), an app can only be sent back to an address it
registered, codes work once and are kept only as hashes, and a player can
never give an app more than read access to what they can see.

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
- **"Your GM has not turned on AI apps for players"**: the GM needs to
  tick **Players can connect AI apps** on their Connect AI page.
- **"No app is waiting with that code"**: the code ran out (10 minutes)
  or was already answered. Ask the app for a new one.
- **A custom connector says it cannot reach the server**: Alexandria is
  not reachable from the internet. Use the Claude Desktop extension, or a
  public address.
- **Claude lists the old tools**: Claude reads the list when it connects.
  Turn the extension off and on, or start a new chat.
