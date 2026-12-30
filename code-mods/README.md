# Code mods

A code mod is a whole new part of Alexandria written in JavaScript: its own
tables, settings, routes, assistant tools, house rules and hooks. Unlike rule
files in [`mods/`](../mods/README.md), it runs with the full power of the
server, so **only the server admin installs one** and approves it under
**Admin → Code mods**. See [docs/CODE_MODS.md](../docs/CODE_MODS.md).

Put each code mod in its own folder here (or in `ALX_CODE_MODS_DIR`; the
Docker image uses `/data/code-mods`). `examples/` is never loaded: copy a
folder out of it to try it.

Shipped here:

- [`delve-game/`](delve-game/README.md): **Lantern Deep**, the Delve addon as a little Godot game (a Game view on
  the Delve page). Approve it to use it; in Docker, copy it to `/data/code-mods`.
- [`auto-life/`](auto-life/README.md): **Auto-Life**, a living world sim in a Godot sidecar, plus 5e table tools
  built only from SRD 5.1 / 5.2.1 (CC BY 4.0): stat blocks and CR, encounters from the world, travel, shop prices,
  downtime, standing, dungeons and a session recap. Its tests run inside its folder:
  `bash test.sh`.
