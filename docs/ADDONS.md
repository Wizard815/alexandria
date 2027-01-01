# Addons: the Base System build and packages

Alexandria's build compiles only the **Base System**. Addons, plugins and rules
(see [PARTS.md](PARTS.md) for the words) are **packages**: files the server
installs, turns on and off, updates and removes while it runs. Nothing is
rebuilt and nothing restarts.

- An update can be **one addon** (a new package) or **the whole Base System**
  (a new image). They have their own versions.
- The desktop, Mac, Windows, Linux and Android apps are shells that load the
  server's pages. They never contain addons, so a new or updated addon never
  needs a new app build. Players get it the next time their page loads (they
  see a "Reload" banner if Alexandria is open).
- A world's data stays when its addon is turned off or removed.
- **Every world gets the Base System; each world's addons come on top.** The
  server (the gateway) installs and updates packages for all its worlds, and
  each world has its own list of addons on. See [Addons per world](#addons-per-world).

## What is in the Base System today

An addon can leave the build only when nothing in the Base System imports its
code. `node scripts/addons/graph.mjs` prints the split:

- **Packages:** the addons in `PACKAGED` in `librarian/test/addons-split.test.ts`
  (maps, shop, quest log, weather, lights, Discord, Foundry VTT, Tavern games and
  more), and every house rule file that no compiled-in part claims.
- **Still compiled in:** the other addons (player sheet, Minerva, spells, the
  Squire, the world clock, and so on). Each one is listed with the import that holds
  it, for example `librarian/src/routes/live.ts imports ../features/sheet/vitals.ts`.
  They move out as those links are untangled, one at a time.

`librarian/test/addons-split.test.ts` keeps a list of the addons that already
left. A change that pulls one back into the base fails that test.

## Building

```bash
node scripts/addons/build.mjs dist-split
```

writes:

| Path | What |
| --- | --- |
| `dist-split/server/` | `librarian/src` without the packaged addons |
| `dist-split/mods/` | the rule files the Base System still uses itself |
| `dist-split/web/` | the Base System web app, plus `/share/` modules for addons |
| `dist-split/addons/` | one `<id>-<version>.alxaddon` per addon and rule, and `catalog.json` |
| `dist-split/split.json` | what went where, and why each held addon is held |

The Dockerfile runs this. The image carries the packages in `/app/addons`
(`ALX_BUNDLED_ADDONS_DIR`) and installs them on first start, so a new image
works out of the box. The release workflow also attaches the packages and
`catalog.json` to the GitHub release.

Running from source (`npm run dev`, tests, the demo) still compiles every part
in. An installed package whose part is already compiled in is skipped and the
compiled copy runs.

## A package

A `.alxaddon` file is a tar.gz:

```
addon.json                   manifest, with a sha256 for every other file
server/features/<part>/...   server parts (the same folders as librarian/src/features)
web/index.js ...             the built web part
rules/<id>.alxmod.json       rule files it brings
```

```json
{
  "format": 1, "id": "tavern", "name": "Tavern games", "version": "1.0.0",
  "kind": "addon", "base": ">=1.5 <2",
  "needs": { "player-sheet": "^1", "minerva": "^1" },
  "gameSystem": "5e",
  "parts": ["tavern"], "rules": ["tavern-games"],
  "web": { "entry": "index.js", "css": [] },
  "files": { "server/features/tavern/index.ts": "<sha256>", "...": "..." }
}
```

- `kind`: `addon`, `plugin` (also names its `parent`) or `rules`.
- `base`: the Base System versions it runs on.
- `needs`: other addons and version ranges. An addon that is compiled into the
  base counts as there.

Server parts import the Base System as they do in the repo
(`../../core/db.ts`, `express`): the server maps those imports into its own
code. A web part imports the Base System from `/share/...` and React from
`/share/npm/react.js`, so it uses the same React and router as the app.

## Admin → Addons

- **Installed:** each package with its version, where it came from, what it
  needs and what needs it. The switch turns it off (hidden in every world, data
  kept) or on. The ⋯ menu has Update, Go back (the version before is kept) and
  Remove. Turning off or removing an addon that another one needs is refused.
- **Get more:** upload a `.alxaddon`, or install what the sources offer.
- **Sources:** where updates come from, one per line:
  - `github:Wizard815/alexandria`: the newest release with a `catalog.json`,
    pre-releases included
  - `forgejo:repo.example.com/owner/alexandria`: the same on Forgejo or Gitea
  - any address of a `catalog.json`
  - another Alexandria server that shares its addons:
    `https://its-address/api/addons/catalog`
- **Check for updates** lists newer addons (Update one, or Update all), and a
  build of the version you have whose package differs ("Update to the new build
  of 1.0.0"). It also says
  when a newer Base System is out. The Base System updates with the server
  itself (`docker compose pull && docker compose up -d`).

Settings: `ALX_ADDONS_DIR` (default `<data>/addons`), `ALX_ADDON_SOURCES`
(sources for a new server), `ALX_ADDONS_MAX_MB` (default 50),
`ALX_ADDONS_SHARE=1` (let other servers use this one as a source).

## Addons per world

One server (the gateway) can hold many worlds. The admin installs and updates
packages once for all of them; which addons a world uses is set per world.

- **Everyone gets the Base System.** A person in a world gets the Base System
  plus that world's addons, nothing else. The server answers an addon's world
  routes only in worlds that have it on, its house rules and code hooks are
  hidden elsewhere, and the browser is sent only that world's addon code
  (`GET /api/worlds/<world>/addons/web`). The admin pages load every addon in
  use (`GET /api/admin/addons/web`).
- **A new world starts with the Base System alone.**
- **A newly installed addon starts off in every world.** Packages that came
  with the image are on in the worlds that already existed (they had them
  before), once; after that the choices stick.
- **The admin sends an addon to worlds:** Admin → Addons, ⋯ → Send to
  worlds… (`PUT /api/admin/addons/<id>/worlds` with `{ "worlds": "all" |
  [ids], "on": true|false }`). Each addon shows "In N of M worlds".
- **The GM picks for their world:** World settings → Addons. A plugin brings
  its addon, an addon brings what it needs, and an addon another one needs
  here cannot be turned off first. The page picks the change up at once
  (turning one off reloads the page).
- **Admin off beats world on:** an addon the admin turns off is hidden in every
  world; a world's choice comes back when the admin turns it on again.
- **Rules packages** (house rules only) are not on this list: each world's GM
  turns them on under World → Mods & rules, as before.
- **Compiled into the build:** addons the Base System still reaches into
  (listed under "Part of this build") are in every world until they become
  packages. Running from source, every part is compiled in, so per-world
  switches only apply to the packaged build.
- **Not yet:** sending a whole world to another server. A world export would
  list its addons so the receiving server pulls them from its sources.

## Versions

An addon's version is the highest `version` in its parts' `feature.json`. A
server installs an addon again when the version is new. It also does so when a
package of the same version has different files: a new image whose bundled
addon changed replaces it at start, and a source's rebuild shows as an update.
The new code runs at once, with no restart.

Still raise the version when an addon's code changes (1.0.0 to 1.0.1 for a fix,
1.1.0 for something new), so people can tell builds apart and Go back means
something. `scripts/addons/versions.json` records each packaged addon's
version and a fingerprint of its code, and the librarian tests
(`TestAddonVersions_*`) fail when the code changed but the version did not:

```bash
node scripts/addons/versions.mjs           # what changed
node scripts/addons/versions.mjs --write   # record, after raising versions
```

`--write` refuses while a changed addon still has its old version. `--force`
records anyway, for code that moved without changing what it does.

## What goes wrong

- **"needs the Base System >=1.5 <2 (this server runs 0.1.0)":** the package
  is for a newer Base System. Update the server first. (An image built without
  the version build args reads `/app/VERSION`, so this only shows when the
  versions really differ.)
- **"needs player-sheet ^2 (here: 1.0.0)":** install or update that addon
  first. The package stays installed and starts once its needs are met.
- **"does not match its sha256":** the file was damaged or changed after it was
  made. Nothing was installed.
- **An addon's page is missing for a player:** the world does not have it on
  (World settings → Addons, or the admin's Send to worlds), or their page
  loaded before it was turned on. Reload.
- **An addon's API answers 404 in one world and works in another:** it is on
  in only one of them. That is the per-world switch working.
- **An update changed an addon's background work** (timers, watchers): the new
  version starts at once; the old version's code stays in memory until the next
  restart, which changes nothing you can see.
- **The build stops with "imports ... from addon ...":** one packaged addon's
  web code imports another packaged addon. Move the shared code into
  `web/src/lib` or `web/src/ui`.
