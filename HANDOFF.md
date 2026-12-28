# Handoff: Alexandria

Written 2026-12-24. Read this first if you are a model or person picking the work up cold.

**Who builds right now: Claude** (the owner's decision, 2026-12-28). Local models: do not start a task unless the owner tells you to.
The rest of this file stays valid for when the owner switches back; then only this line changes.

**Which branch to start from:** `handoff`. Finished work goes from there to `main`, see "Branches and pull requests".

## What this is

Alexandria is a self-hosted app for running tabletop role-playing games: a GM's assistant (Minerva), player
helpers (Squire), world library, maps, combat, sheets, shops, travel, music, transcription and more. It is built to
run on local models. One server, one web app, and thin native shells that load the server's pages.

| Folder | What is in it |
|---|---|
| `librarian/` | The server. Node 22.13+, Express 5, `node:sqlite`, TypeScript run directly (no build step) |
| `librarian/src/core/` | Database, events, auth, model calls (`ai.ts`), addon loading, policy |
| `librarian/src/features/<id>/` | One folder per feature: `index.ts` + `feature.json`. Start here for most work |
| `librarian/src/routes/` | Older core routes and the MCP server (`mcpServer.ts`) |
| `librarian/test/` | Server tests (`*.test.ts`, node's own test runner) |
| `web/` | React 19 + Vite 8 app. `src/features/<id>/` mirrors the server; `e2e/*.mjs` are browser tests |
| `mods/` | House rules as data files (`*.alxmod.json`) |
| `code-mods/` | Code mods. `delve-game/` is the Godot game view "Lantern Deep" |
| `desktop/` | Tauri 2 shell for desktop and Android |
| `scripts/addons/` | Splits the app into the Base System and `.alxaddon` packages |
| `docs/` | One guide per feature. `docs/GUIDES.md` is the index |

## Run, check, build

```bash
npm ci && (cd web && npm ci)              # once
node --experimental-strip-types librarian/scripts/demo.ts   # demo world with fake models; prints its sign-ins

cd librarian && ../node_modules/.bin/tsc --noEmit -p .      # server types
cd librarian && node --experimental-strip-types --disable-warning=ExperimentalWarning --test test/<name>.test.ts
cd librarian && npm test                                    # everything, about 9 minutes
cd web && npx tsc --noEmit -p . && npm run build            # web types and build
cd web && node e2e/<name>.mjs                               # one browser test; build first, one at a time

node scripts/addons/build.mjs dist-split                    # Base System + addon packages
docker compose up -d --build                                # the real thing, see docs/HOSTING.md
```

If the root install lacks a tool, run `npm ci` in `librarian/` too. Model servers and keys are set in the app under
Admin, then Models, or with `ALX_MODEL_<JOB>_URL/_KEY` settings (docs/MODELS.md). No key belongs in this repo.

## What the 2026-12-24 merge brought in (#105)

Merged in this order. The original branches still exist. The owner said on 2026-12-24 to merge all of it.

| PR | Branch `claude/project-thread-…` | What it adds | Guide |
|---|---|---|---|
| #100 | `o8v1bz` | One Chats button, one Give or trade dialog | CHANGELOG |
| #101 | `9a7j6d` | Base System build; addons install and update live, per world | docs/ADDONS.md |
| #103 | `n7bh99` | Better lookups with 12B models; optional Tool picker | docs/TOOL_PICKER.md |
| none | `s2wqkk` | 8 mods: tables, safety, quests, challenges, weather, rumours, factions, delve | one doc each |
| #93 | `y2dthr` | Lantern Deep, the game view for Delve | code-mods/delve-game/README.md |
| #91 | `ttuy3y` | Code mods as super addons: plugins, pages, hooks, `d.ai` | docs/CODE_MODS.md |
| #98 | `me1t5m` | Claude Desktop extension, OAuth and device-code connect, tools from mods | docs/MCP.md |
| #97 | `pgcpid` | Pictures and voice in chats, Squire voices | docs/AGENTS.md section 8 |
| #99 | `1vcdjm` | Session audit log, Report a problem flag | docs/AUDIT_LOG.md |
| #102 | `0hgh1y` | Mac updater, build a missing app from source | docs/HOSTING.md |
| #92 | `ld5h80` | 30 table and story mods, play-by-post, Atlas import, Collections | docs/COLLECTIONS.md |
| #88 | `86gv4u` | Battle board and Table Link (first planned for V2) | docs/BATTLE_BOARD.md, docs/TABLE_LINK.md |

**To take #88 out:** it is the last merge, commit `36dea0a4`, so `git revert -m 1 36dea0a4` takes it out. To
bring it back later, revert that revert.

Not merged because it is out of date: `claude/project-thread-q58ciq` (Authentik sign-in). Main has the final version
of the same change (#104). Every other `claude/*` branch is already fully in main.

### How conflicts were settled

- `librarian/src/features/registry.ts`: #101's live addon loader is the base. #91's code-mod plugin parts are added
  before it, and `PARTS()` includes them. `setFeatureIds` always gets the parts too, which #92 needs.
- `librarian/src/app.ts`: code mods get both `deps.ai` (#91) and `deps.askJson` (#93). They do the same job. Moving
  `code-mods/delve-game` to `d.ai.json` and deleting `askJson` would be a good small cleanup.
- `web/public/sw.js`: never caches `codemod-games` or `codemod-pages`.
- Two tests expected addons that did not exist yet. They exist now, so the tests use `auto-life` as the missing one.
- #98 keeps players' AI keys off until the GM turns on `aiPlayers`. Four older tests now turn it on first.

### State of the checks

All checks pass on `main` at `5a73aea1` (2026-12-25): types, the server suite, the web build and the browser tests in CI.
The browser tests that CI does not run passed on the same work. Not run: tests that call paid models.

## Branches and pull requests

The owner's rule, 2026-12-25: **`handoff` is the place to work from. Finished work goes from `handoff` to `main`.**

- **Who builds** is the line at the top of this file. The steps below are for local models, when it is their turn. Claude opens its
  pull requests straight into `main`.
- **Working:** make a branch from `handoff` for each task. Merge it into `handoff` yourself and push, with no need to wait for
  anyone. Half-done work may sit there, but it must not break the build or the tests. Never force-push `handoff`.
- **Finished** means the whole task is done and its tests pass. Then open a pull request into `main`. **The owner merges it.** Never
  push to `main`, never merge into it yourself, and never go around the review rule.
- **Keep half-done work out of that pull request.** Do not open it from `handoff` itself, because that would bring everything in
  `handoff` along. Make a clean branch and copy over only the finished task's commits:

  ```bash
  git fetch origin
  git log --oneline --no-merges origin/main..origin/handoff   # find the task's commits
  git checkout -b finished/<task> origin/main
  git cherry-pick -x <commit> <commit>                       # oldest first
  git diff --stat origin/main                                 # only this task's files may show
  ```

  Run the tests again on this branch, then push it. If a commit does not apply because it needs other unfinished work, finish
  that work first. To make this easy, name the task in every commit message, and put changes to this file in commits
  of their own.
- **After the owner merges,** bring `handoff` level: `git checkout handoff && git pull && git merge origin/main`, then push.
- The checks in `.github/workflows/ci.yml` run on every pull request, about 40 minutes.

Release tags (`v1.5.0-beta.N`) are pushed by the owner only; pushing one starts `.github/workflows/release.yml`.

## What to do next

Nothing here is started unless it says so. One task, one branch, one pull request.

### 1. Approved by the owner on 2026-12-24, build these first

**All five are built** and wait as open pull requests into `main` (2026-12-28): #108 voice dropdown, #107 hidden standing, #110 rumours,
#111 weather, #109 sleight of hand. The notes below are what was asked for. Skip any whose pull request is merged.

1. **Voice dropdown on the GM's Switch models page.** The admin's page has it: `VoiceField` in
   `web/src/features/models/ModelsPage.tsx`. Share it with `SwitchPage.tsx` in the same folder. The admin routes are in
   `librarian/src/features/models/index.ts` (`/voices`, `/voice-test`), and the GM's own routes come from `gmSwitchRoutes`.
   Done when a GM who is not an admin can list, hear and save a voice, and a player gets refused. Test: `model-voices.test.ts`.
2. **Hide a person's standing from players.** A switch for each person. The table is `people_standing` in
   `librarian/src/features/factions/index.ts`, and the player's view is built in the same file. Done when a hidden standing
   is missing from every player answer, assistant tools included. Test: `factions.test.ts`.
3. **Rumours overheard on arrival.** When the party arrives in a town, compare passive Insight with a DC on the rumour.
   `arrivedHooks` in `librarian/src/core/hooks.ts` fires on arrival, and `gatherFor` in `features/rumours/index.ts` hands
   out a rumour. Auto-Life's events should feed the mill too. Never show players if a rumour is true. Test: `rumours.test.ts`.
4. **Weather from Auto-Life.** `setWeatherDriver` in `features/weather/index.ts` is ready and nothing calls it yet. The kit
   answers `GET /w/<id>/weather`. The driver must answer at once, so keep the last answer in a cache. With Auto-Life off,
   the dice decide as they do today. Test: `weather.test.ts`.
5. **Secret sleight of hand with the party stash.** An option when a player moves something in or out of the stash
   (`librarian/src/routes/inventory.ts`). The other players must not learn of it, not even through live events. How the check
   is judged is not decided: ask the owner before you build that part.

Addons must not import each other. Quests, factions, rumours and challenges talk through
`librarian/src/core/storylinks.ts`; use it, or a hook in `core/hooks.ts`, for anything new.

### 2. Started, not finished

Claude is working on the addon split, the music tagger, Lantern Deep and problem reports since 2026-12-28. Before you take one, look
at the open pull requests and the newest branches. Music tagger steps 2 and 3 are in #114.

| What | What works now | What is left |
|---|---|---|
| Addon split (`docs/ADDONS.md`) | 21 addons ship as packages | 22 are still compiled in because base code imports them. `node scripts/addons/graph.mjs` lists each one and why. Cut the import with a hook, then add the addon to PACKAGED in `librarian/test/addons-split.test.ts` |
| Music tagger (`docs/MUSIC_TAGGER.md`) | Step 1: the `bard/` service listens to the library and stores what it heard | Step 2, tags with a review page for the GM. Step 3, picking music by tag, with Auto, Half (the default) and Manual. Step 4, looking up genres on Wikidata and Discogs. Step 5, Spotify by song name, artist and playlist only: its rules forbid running its music through a model |
| Lantern Deep (`code-mods/delve-game`) | Playable dives with turn-based fights | Death saves, conditions, spells from the sheet, turn order shared with the Combat page. The name is a placeholder |
| Battle board and Table Link (`docs/BATTLE_BOARD.md`, `docs/TABLE_LINK.md`) | Tested against stand-ins only | A try with the real Foundry, Roll20, Owlbear, Arkenforge and Material Plane, and a photo of a real table |
| Problem reports (`docs/AUDIT_LOG.md`) | Players and the GM can send them | Old reports are never deleted. There is no page for admins across worlds |

### 3. Planned, not started

Ask the owner before starting one of these. They are ideas from the mod list, and each needs real code: e-paper badges, a
dice bridge (Pixels dice first), a Discord activity, an image studio, a host for mini games, an open table, 3D dice skins and
an accessibility kit.

### 4. Only on real hardware or accounts

Not tried outside tests: the Mac updater on a Mac, the Claude Desktop extension, ElevenLabs voices, and a real game night
with players on phones.

### Good to know

- New GM pages go in `GM_MORE` in `web/src/lib/gmnames.ts`: the GM tab strip allows at most 12 tabs.
- The old `claude/*` branches are all in `main`. Delete them only when the owner agrees.

`PLAN.md`, `TODO.md` and `Spell_Plan.md` are early plans from November. Trust the code and `docs/` over them.

## Rules the owner set

- In the app and docs, never write "D&D", "DnD", "Dungeons & Dragons" or "DM". Write Game Master, tabletop
  role-playing game (TTRPG) and 5e.
- GM secrets must never reach a player. `librarian/test/security-*.test.ts` guard this; fix the leak, not the test.
- One look everywhere: the shared roll prompt for every player roll, slim rows with extra actions under a "…" menu.
- Every builder (templates, encounters, events) offers both a Tree view and a Blocks view.
- Mods must not need changes to core files. Third-party content (books, ffmpeg) is downloaded by the user, not shipped.
- License is PolyForm Shield. History was rewritten on 2026-11-28: never merge from a clone made before that.
- This repo is public. No keys, home addresses, server paths or a real campaign's lore.

## Traps

- A new feature needs a `feature.json` listing every feature it imports, or the server refuses to start.
- A new player route must be listed in `PLAYER_ROUTES` in `librarian/test/security-crawl.test.ts`.
- A new assistant tool needs a category in `librarian/src/features/agent/intent.ts` and an entry in the
  agent-coverage test.
- A feature must not import values from `app.ts`, and must not import the assistant's `harness.ts`: start-up hangs.
- Never walk an uploaded file's bytes with `Object.entries`; it froze the server once.
- Any change to an approved code mod's files needs the admin to approve it again.
- Browser tests share ports. "demo did not start" means a leftover demo process is still running.
- Which addons are on per world only applies to the packaged build. From source, everything is on.

More detailed notes for each piece of work, and private information about the owner's own server, are kept on the
owner's network storage in `handoff/`, not here.

Do not deploy, restart or change the live server without the owner's OK.
