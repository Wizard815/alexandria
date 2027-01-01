# Handoff: Alexandria

Written 2026-12-24, brought up to date 2026-12-31. Read this first if you are a model or person picking the work up cold.

**Which branch to start from:** `main`. The `handoff` branch is merged and done with. Claude builds the app; a local
model is only the fallback when Claude is not available. Version `1.5.0-beta.4`, release `BetaV1.5.4` (`VERSION` and
`RELEASE_NAME`); what is new since then is under *Unreleased* in `CHANGELOG.md`.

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
cd librarian && npm test                                    # everything, about 9 minutes; run single files while you work
cd web && npx tsc --noEmit -p . && npm run build            # web types and build
cd web && node e2e/<name>.mjs                               # one browser test; build first, one at a time

node scripts/addons/build.mjs dist-split                    # Base System + addon packages
docker compose up -d --build                                # the real thing, see docs/HOSTING.md
```

If the root install lacks a tool, run `npm ci` in `librarian/` too. Model servers and keys are set in the app under
Admin, then Models, or with `ALX_MODEL_<JOB>_URL/_KEY` settings (docs/MODELS.md). No key belongs in this repo.

## Open work

Look at the open pull requests on GitHub before you start, so nothing is done twice. On 2026-12-31 these were open:

| PR | Branch `claude/project-thread-…` | What it does |
|---|---|---|
| #117 | `y2dthr` | Lantern Deep, the game view for Delve (`code-mods/delve-game`) |
| #119 | `ttuy3y` | Code mods: `d.ai` says why a model did not answer |
| #122 | `9a7j6d` | Addon split: handwriting, places, travel and DownTime |
| #123 | `x8rckj` | Shop |
| #124 | `hhz0hc` | Money: coins, price level and example prices |

CI (`.github/workflows/ci.yml`) checks types, the server and Bard tests, and a set of browser tests in three parallel
jobs. The browser tests not listed there (`web/e2e/`) only run when someone runs them.

Two calls do the same job for code mods, `deps.ai` and `deps.askJson` (`librarian/src/app.ts`). Moving
`code-mods/delve-game` to `d.ai.json` and deleting `askJson` would be a good small cleanup once #117 and #119 are in.

## Merging

`main` takes pull requests with one approving review from the owner. Never push to `main` directly.
Release tags (`v1.5.0-beta.N`) are pushed by the owner only; pushing one starts `.github/workflows/release.yml`.

## What to do next

1. Get the open pull requests above reviewed and merged.
2. Run the browser tests that CI does not cover and fix what they find. The GM tab strip allows at most 12 tabs, so new
   pages belong in `GM_MORE` in `web/src/lib/gmnames.ts`.
3. Check these on real hardware or accounts; none has been tried outside tests: the Mac updater on a Mac, the Claude
   Desktop extension, a photo of a real table for Table Link, ElevenLabs voices, a real game night with players' phones.
4. Finish the split: some addons are still compiled in because base code imports them.
   `node scripts/addons/graph.mjs` lists them and why. Use hooks to cut the import, then add the addon to PACKAGED in
   `librarian/test/addons-split.test.ts`.
5. Smaller open items: death saves and conditions in Lantern Deep's fights; rumours fed by Auto-Life.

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
- A new `ALX_…` setting must be in the docs (docs/HOSTING.md or the feature's guide), a new guide in `docs/GUIDES.md`, and
  a link must lead somewhere: `librarian/test/docs.test.ts` checks.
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
