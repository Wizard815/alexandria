# Handoff: Alexandria

Written 2026-12-24. Read this first if you are a model or person picking the work up cold.

**Which branch to start from:** `main`, once the pull request from `handoff` to `main` is merged. Until then, `handoff`,
which is `main` plus every other open pull request, merged and fixed so they work together.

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

## What the `handoff` branch brings in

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

Types pass for server and web, and the web app builds. The server suite (1,949 tests) had 6 failures after
the merge. All 6 were tests with outdated expectations; they are fixed and pass, but the whole suite was not run again
afterwards. Of the browser tests, only `web/e2e/smoke.mjs` was run (it passes). **Run the rest first.**

## Merging

`main` takes pull requests with one approving review from the owner. Never push to `main` directly. Once the pull
request from `handoff` is merged, the source PRs in the table can be closed.
Release tags (`v1.5.0-beta.N`) are pushed by the owner only; pushing one starts `.github/workflows/release.yml`.

## What to do next

1. Run the browser tests that CI does not cover and fix what the combination broke. Likely spots: the GM tab strip allows at
   most 12 tabs (new pages belong in `GM_MORE` in `web/src/lib/gmnames.ts`), and dock buttons moved into Chats.
2. Close the source PRs after the merge, and delete their branches when the owner agrees.
3. Check these on real hardware or accounts; none has been tried outside tests: the Mac updater on a Mac, the Claude
   Desktop extension, a photo of a real table for Table Link, ElevenLabs voices, a real game night with players' phones.
4. Finish the split: 22 addons are still compiled in because base code imports them.
   `node scripts/addons/graph.mjs` lists them and why. Use hooks to cut the import, then add the addon to PACKAGED in
   `librarian/test/addons-split.test.ts`.
5. Smaller open items: a voice dropdown on the GM's Switch models page; death saves and conditions in Lantern Deep's
   fights; pruning old problem reports; a setting to hide standing from players; weather and rumours fed by Auto-Life.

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
