**Alexandria BetaV1.5** (version 1.5.0-beta.1): the first beta. Since AlphaV1 the Game Master's side has grown into a full table: house rules as mods, downtime, story events you build as blocks or a tree, a world library Alexandria hosts itself, one Compendium for every rule and item, model switching mid-session, real apps, and better live transcription. It is still a pre-release: it works end to end, and it has rough edges.

## What is new

### At the table
- **The Game Master's Table** is the splash page for a session: what is coming up, who is here, the party status bar and a quick assistant, arranged the way you like. It works on a phone too.
- **Modular player sheet** with a Stats module, HP log and roll buttons, and a party status bar for the Game Master that stays in step with combat.
- **NPC encounters:** an NPC walks up to a player and talks in their app. **Story events by place**, quick events and spell templates, with template chats.
- **Story events as blocks and a tree:** build an event in a Blocks view or a node Tree, add your own blocks, and let the assistant fill the blanks.
- **Shops:** towns, a shopkeeper who remembers, haggling, sending a shop to players, and trade offers with alerts in Inventory.
- **Foldable and phone layouts:** wide foldables, panel position, a phone mode switch and screen size per device.

### House rules and downtime
- **House rules are mods.** Each world turns on the rules it wants: inspiration rerolls, spell points, spell crafting and more, plus starter templates you can import and export. Open5e books are a house rule too.
- **DownTime:** activities from common to legendary, a Downtime button and popup for players, a log, random events, travel days and event packs, with assistant tools to rank and decide. After days pass, the Game Master says what they were (downtime, travel or other), and each player's downtime days are counted. <!-- PR #42 -->
- **Initiative and combat:** an initiative roll button with crits (a house rule), players first in the turn order, HP and AC reveals, ally health and mana, and @mentions from the turn order. <!-- PR #38 -->
- **The MANA spell system** (a house rule, off until a world turns it on): spells cost mana by level, characters study new spells over time, and a spell tree by school in the Codex shows every spell and what unlocks it. The simple mana pool now uses the same costs per spell level (0, 2, 3, 5, 6, 7, 9, 11, 13, 15). <!-- PR #3 -->
- **Character import** from an online character builder link, as an unofficial house rule.

### Your world
- **Biblio:** a world library Alexandria hosts itself at `/biblio`, alongside LegendKeeper, Kanka, World Anvil, Notion, Obsidian and Obsidian Portal sources.
- **Handwriting intake:** Oracle reads photos or scans of handwritten notes into library pages. <!-- PR #41 -->
- **Compendium:** one searchable list of every spell, weapon, item, monster and rule from every source, with homebrew entries and a "Go to" from transcripts. Share a Compendium entry, a transcript line, an assistant reply or a combatant into the Table or Party chat as a card. <!-- PR #37, #46 -->
- **Content from Open5e** and a fresh SRD from the 5e SRD API. A whole world indexes in one fast bulk pass, and pictures from Kanka and LegendKeeper are stored locally.

### Assistants
- **Named roles:** Minerva (the Game Master's assistant), Oracle (vision), Squire (each player's small helper, which players can name and give a personality), Arbiter (ranking and decisions), Historian (the embedder) and The Broker.
- **Minerva's overhaul:** a thoughts window, approvals before changes, sturdier tool use, and tools for the sheet, fog, map vision, the codex, session prep and NPC voices.
- **Game Master first:** the Game Master's requests always get the model; players wait or use their Squire on a small second model.
- **Switch models mid-session**, with a notice at the table when a model fails over to its backup. <!-- PR #33 -->
- Assistants pick up new house rules, items and templates on their own. Chats are a folder tree, with incognito chats.

### Online play
- **Discord bot:** recaps, dice rolls, Broker messages, `/roll`, `/ask` and `/recap`.
- **Owlbear Rodeo extension**, **Roll20** (with or without Pro) and **Foundry VTT** bridges: maps, tokens, fog, HP and conditions in step both ways.

### Apps
- **Apps** for Android, desktop and the web: widgets, notifications, offline use, dice, a tray icon, invite links, share and self-updates. <!-- PR #10 -->

### Live transcription
- **Sound-alike name repair** fixes character and place names the speech model mishears, a **voice gate** skips silent chunks, and whisper.cpp chunks run faster. <!-- PR #39 -->
- **Corner overlay:** a see-through transcript in the corner with names outlined; click a name to pin its card while the transcript keeps going. It runs on its own transcript window page and as an overlay window in the desktop app. <!-- PR #39 -->

## Changes to know about

- **License:** Alexandria is now under the PolyForm Shield License 1.0.0 (was MIT). See [docs/LICENSING.md](../LICENSING.md).
- **Game Master terms:** the app now says Game Master, TTRPG and 5e throughout. Old links still work, and a one-time migration renames stored data on first start.
- Two new world settings, sound-alike name repair and the voice gate, are on by default.
- Version jumps from 0.1.0-alpha.1 to 1.5.0-beta.1. It is a pre-release, so the Docker image is not tagged `:latest`.

## Known not to work yet, or rough

- The apps are **not code-signed**: Windows shows a SmartScreen warning, macOS needs right-click, Open, and Android needs "install unknown apps". Steps are in the quickstart.
- Android: an update only installs over an earlier build if both were signed with the same key (otherwise uninstall first).
- iPhone: no app. Use the website (Add to Home Screen).
- Plain `http://` on a LAN name has no service worker, no installable web app and no microphone in browsers. Use the HTTPS setup for phones and microphones.

## Install

Everything is in [docs/QUICKSTART.md](https://github.com/Wizard815/alexandria/blob/main/docs/QUICKSTART.md).

| Device | File |
|---|---|
| Linux (Ubuntu) | `Alexandria-BetaV1.5-linux-x86_64.tar.gz` (unpack, run `./install.sh`) |
| Windows | `Alexandria-BetaV1.5-windows-x64-setup.exe` |
| macOS | `Alexandria-BetaV1.5-macos-universal.dmg` (first start: right-click, Open) |
| Android | `Alexandria-BetaV1.5-android.apk` |
| iPhone / iPad | open your server's address in Safari, then Share, Add to Home Screen |

The server is the Docker image `ghcr.io/wizard815/alexandria:betav1.5` (also `:1.5.0-beta.1`).
