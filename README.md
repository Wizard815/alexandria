<div align="center">

# Alexandria

**One app for the whole table.** The Game Master runs the world, the players carry their part of it on a phone,
and a local AI helps both sides without ever leaking a secret.

Tabletop role-playing games (TTRPG), built around 5e. Self-hosted. Works with local models.

**BetaV1.5** · [Release notes](docs/releases/BetaV1.5.md) · [Quickstart](docs/QUICKSTART.md) · [All guides](docs/GUIDES.md) · [Changelog](CHANGELOG.md)

![The Game Master's Table, then the Compendium](docs/media/gm-table-compendium.gif)

</div>

## What it does

| | |
|---|---|
| **The Table.** One page for the session: the party, the world clock, combat, what is coming up and a quick assistant, arranged the way you like. | ![Table](docs/screenshots/v1.5/table.jpg) |
| **The Compendium.** Every spell, weapon, item, monster and rule from every book you turned on, plus your homebrew, in one search. Share an entry into the table chat as a card. | ![Compendium](docs/screenshots/v1.5/compendium.jpg) |
| **Live transcription.** A see-through transcript in the corner. Names are outlined; click one to pin its card while the talk keeps going. It runs in the desktop app as an overlay over other apps. | ![Transcript overlay](docs/screenshots/v1.5/transcript-island.jpg) |
| **Combat and initiative.** Players roll initiative from their phone, crits get marked, the Game Master chooses when HP and AC show. | ![Initiative](docs/screenshots/v1.5/initiative.jpg) |
| **Story events as blocks.** Build an event as blocks or a node tree, then let the assistant fill the blanks. | ![Story blocks](docs/screenshots/v1.5/story-blocks.jpg) |
| **House rules are mods.** Turn on inspiration rerolls, spell points, the MANA spell system, DownTime, initiative crits and more per world, or write your own. | ![House rules](docs/screenshots/v1.5/house-rules.jpg) |
| **DownTime.** Activities from common to legendary, random events, travel days, and "What were these days?" when time passes. | ![DownTime days](docs/screenshots/v1.5/downtime-days.jpg) |
| **Biblio.** A world library Alexandria hosts itself, with templates, GM-only fields, links and a timeline. Or bring LegendKeeper, Kanka, World Anvil, Notion or Obsidian. | ![Biblio](docs/screenshots/v1.5/biblio.jpg) |
| **Maps and online play.** Fog of war, tokens and HP in step with Foundry VTT, Roll20 and Owlbear Rodeo, plus a Discord bot. | ![Map and fog](docs/screenshots/v1.5/map-fog.jpg) |

## For players, on a phone

![A player on a phone](docs/media/player-phone.gif)

| Sheet | Compendium | Initiative | DownTime | App |
|---|---|---|---|---|
| ![](docs/screenshots/v1.5/sheet-phone.jpg) | ![](docs/screenshots/v1.5/compendium-phone.jpg) | ![](docs/screenshots/v1.5/initiative-phone.jpg) | ![](docs/screenshots/v1.5/downtime-phone.jpg) | ![](docs/screenshots/v1.5/app-android.jpg) |

Players see only what the Game Master shares. Every record is checked on the server, and GM-only parts of a page are
removed before a player's copy is made.

## The assistants

Each AI job has its own name, and each can run on its own model, local or cloud:

- **Minerva**, the Game Master's assistant: looks things up, prepares sessions, voices NPCs, and asks before changing anything.
- **Squire**, each player's small helper on a light model. Players can name it and give it a personality.
- **Oracle** reads pictures and handwritten notes, **Arbiter** ranks and decides, **Historian** remembers, **The Broker** handles trades.

The Game Master's requests always go first, and a model can be switched mid-session. If one goes down, its backup takes
over and the table gets a notice.

![House rules and story events](docs/media/gm-house-rules-events.gif)

## Try it

The demo starts a made-up world with stand-in models, so it needs no GPU:

```bash
cd web && npm install && npm run build && cd ..
npm install
node --experimental-strip-types librarian/scripts/demo.ts
```

It prints sign-ins for the admin, the Game Master (`gm` / `game master 123`) and three players
(`jess`, `tom`, `ana` / `player pass 123`). Open the address it prints.

## Run it for real

**[docs/QUICKSTART.md](docs/QUICKSTART.md)** goes from a fresh Linux server to a table: Docker, nginx and HTTPS,
first run, inviting players, models, microphones and the apps for every device.

```bash
docker compose up -d --build     # one container, data in ./data
```

Without Docker (Node 22.13 or newer):

```bash
cd web && npm install && npm run build && cd ..
cd librarian && npm install && npm start      # app and API on :8090
```

Open http://localhost:8090, create the admin account, make a world and pick its Game Master, then send each player
an invite code. Players open `/join` and that's all they set up.

**Apps:** Windows, macOS, Linux and Android, from the [releases page](https://github.com/Wizard815/alexandria/releases).
iPhone and iPad use the website (Share, Add to Home Screen).

## Guides

Everything is in **[docs/GUIDES.md](docs/GUIDES.md)**. The ones people reach for first:

- [Parts: Base System, addons, plugins and rules](docs/PARTS.md) (versions and needs of every part)
- [House rules and writing your own mod](docs/MODS.md), with [every built-in rule](mods/README.md) and [examples to copy](mods/examples/)
- [Models](docs/MODELS.md): local or cloud, one per job, backups
- [Model testing](docs/MODEL_TESTING.md): compare models on your own world without changing it
- [Compendium](docs/COMPENDIUM.md), [DownTime](docs/DOWNTIME.md), [NPC encounters and story events](docs/ENCOUNTERS.md), [Biblio](docs/BIBLIO.md)
- [Foundry VTT](docs/FOUNDRY.md), [Roll20](docs/ROLL20.md), [Owlbear Rodeo](docs/OWLBEAR.md), [Table Link for Arkenforge and real minis](docs/TABLE_LINK.md), [the battle board](docs/BATTLE_BOARD.md), [Discord](docs/DISCORD.md)
- [Hosting](docs/HOSTING.md) and [Security](docs/SECURITY.md)

## Connect your own AI (MCP)

Alexandria is an MCP server at `/mcp`. Players get a read-only key when they join, with ready-to-paste settings for
Claude, Cursor and Claude Code, and their AI sees only what they can see. The Game Master can make a write key to let
an AI save pages, add NPCs, schedule sessions and hand out items. Keys are stored only as hashes. Claude Desktop
connects with the Alexandria extension (a one-click `.mcpb` download that works on a home network), and mods and
code mods can add their own tools. AI apps can also ask for a connection (OAuth sign-in, or a code for agents) and
the GM or player approves it in Alexandria. See [docs/MCP.md](docs/MCP.md).

## In this repository

```
librarian/   the server: API, live updates, MCP, the leak guard (Node.js)
web/         the app: admin, Game Master and player screens (React + Vite)
desktop/     the Windows, macOS, Linux and Android apps (Tauri)
mods/        the built-in house rules
docs/        guides, the API, release notes
```

The full API is in [docs/API.md](docs/API.md). To add a feature, start with [docs/FEATURES.md](docs/FEATURES.md).

## License

Alexandria is source-available under the [PolyForm Shield License 1.0.0](LICENSE). You can read, run, change and share
it for free, including at a table where you're paid to run the game. You can't sell it or offer it as a competing
product or hosted service without permission. The built-in house rules in `mods/` are MIT.
[docs/LICENSING.md](docs/LICENSING.md) explains it in plain English, including the free-mods policy.

Rules text in the Compendium comes from the System Reference Document 5.1 and 5.2 under CC-BY-4.0, and from Open5e
books you choose to turn on, each under its own license.
