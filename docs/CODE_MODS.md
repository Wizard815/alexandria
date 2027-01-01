# Code mods

Rule files ([MODS.md](MODS.md)) are data: safe to take from anyone, but they
can only use the parts Alexandria offers (counters, lists, switches, hooks). A
**code mod** is a whole new part of Alexandria written in JavaScript. It can
add its own tables, world settings, pages on the server, assistant tools,
background work, house rules and hooks: anything Alexandria's own parts can do.

Because it is code, it runs with the full power of the server and can read and
change every world. So:

- **Only the server admin installs one**, under **Admin → Code mods**. A Game
  Master can never add code from a world.
- **An approval is for the exact files.** Alexandria keeps a fingerprint
  (sha256) of the folder. Change any file and the mod stops loading until the
  admin approves it again.
- **It loads when Alexandria starts.** Approve, then restart.
- **Each world still chooses.** A code mod that ships a house rule shows up in
  every world's **Mods** page, off, and its hooks only run in worlds where the
  GM turned that rule on.

## Where they live

Each code mod is a folder in the code mods folder:

| Setup | Folder |
| --- | --- |
| `ALX_CODE_MODS_DIR` set | that folder |
| Docker (`ALX_DATA_DIR=/data`) | `/data/code-mods` (on the data volume) |
| Running from the repo | the repo's `code-mods/` |

Approvals are kept in `approved.json` in the same folder. The repo's
`code-mods/examples/` is never loaded: copy a folder out of it to try it.

## A code mod's folder

```
wild-surge/
  codemod.json
  index.mjs
```

`codemod.json`:

```json
{ "id": "wild-surge", "name": "Wild magic surges", "version": "1.0.0", "api": 1,
  "entry": "index.mjs", "author": "You", "summary": "What it does, in one line." }
```

`api` must be `1`. The entry file's default export is a **Feature**, the same
contract as Alexandria's built-in parts (`librarian/src/features/types.ts`):

```js
export default {
  id: 'wild-surge',
  houseRules: [{ kit: 2, id: 'wild-surge', name: 'Wild magic surges', summary: '…' }],
  hooks: (d, kit) => ({
    roll(worldId, roll, author) { /* return { roll, after: [() => kit.chat(worldId, '…')] } or null */ },
    damage(worldId, ev) { /* return { tags: [{ name: 'Burning', rounds: 2 }], after: [] } or null */ },
  }),
  worldRoutes: (d) => { const r = d.Router(); r.get('/table', (req, res) => res.json({})); return r; },
};
```

- Its world routes are at `/api/worlds/:world/codemods/<id>/…` (signed in, the
  world loaded) and admin routes at `/api/admin/codemods/<id>/…`.
- Use `d.Router()` for routes, so the mod needs nothing from `node_modules`.
- `d.askJson(job, messages, { schema?, maxTokens? })` asks the world's model (job `'gm'` is Minerva's) for JSON,
  under the same queue and budget as Alexandria's own calls. It resolves to `null` when no usable answer came.
  Older Alexandrias have no `askJson`: check for it.
  Node's own modules (`node:crypto`, `node:fs`…) are fine.
- `mcpTools` (the same shape as `McpTool` in `features/types.ts`, paths
  relative to `/api/worlds/:world`, so `/codemods/<id>/...`) are offered to
  Claude Desktop and other MCP apps ([MCP.md](MCP.md)) and to the in-app
  assistants while one of the mod's house rules is on in that world (always,
  when it ships none). A name Alexandria already uses is left out.
- `kit.chat(worldId, text)` posts in the running session's table chat as the
  GM; `kit.gmNote(worldId, text)` tells only the GM.
- Settings it adds must not clash with Alexandria's or another mod's; a clash
  (or a house rule that does not check) leaves the mod out, with the reason on
  the admin page.

See `code-mods/examples/wild-surge` for a working one.

## A super addon: plugins, pages, versions

A big code mod (a whole system, like the Auto-Life living world) can say more in
`codemod.json`. Every field below is optional.

```json
{ "id": "auto-life", "name": "Auto-Life living world", "version": "0.6.0", "api": 1,
  "entry": "alexandria/index.mjs", "author": "Zenth", "summary": "…",
  "requires": { "clock": "^1" }, "worksWith": { "shop": "^1", "travel": "^1" },
  "source": { "repo": "https://github.com/owner/name", "tags": "v*" },
  "plugins": [{ "id": "market", "name": "Living markets", "summary": "…", "default": true }],
  "pages": [{ "id": "gm", "title": "Living world", "file": "pages/gm.html", "audience": "gm" }] }
```

- **`requires` / `worksWith`**: the parts it needs or uses when there, with
  version ranges, like a `feature.json` ([PARTS.md](PARTS.md)). `GET /api/admin/parts`
  shows the mod as an addon with its own name and version.
- **`plugins`**: switches inside the mod. Each one is a part of its own (kind
  `plugin`, parent the mod), and the GM turns each on or off per world on the
  mod's tab under **Mods**. `default` is the state in a world nobody changed
  (on unless `false`). The mod reads the GM's choice from the
  `codemod_plugins` table: `SELECT enabled FROM codemod_plugins WHERE world_id = ?
  AND mod = ? AND plugin = ?` (no row: the default).
- **`pages`**: the mod's own HTML files, shown inside Alexandria while one of
  its house rules is on. A `gm` page is a tab on the GM's Mods page (with the
  plugin switches above it); an `everyone` page is also listed for players on
  their home page. A page is served sandboxed: no cookies, no same-origin and
  no network of its own, only inline script and style. Inside the app it is
  drawn from `srcdoc` (some browsers, like the Claude app's own and some ad
  blockers, block every frame load by URL, and some load no script by URL
  into such a frame): its inline scripts stay inline and run by hash (the
  app's CSP lists the hash of every loaded mod page script), and any
  `<script src>` is dropped. Keep all script inline, with no `on...=""`
  attributes (set handlers from script instead). It talks to Alexandria
  through the frame bridge, with the viewer's own rights and only to the mod's
  own routes:
  - page to app: `{ type: 'alx:call', id, method, path, body }`, where `path`
    starts with `/codemods/<id>/`. The answer is `{ type: 'alx:reply', id, ok,
    data | error }`.
  - app to page: `{ type: 'alx:hello', world, gm, mod, plugins, theme }` on load and
    after a plugin change.
  - page to app: `{ type: 'alx:listen', types: [...] }` for live events
    (`alx:event`), and `{ type: 'alx:height', height }` to fit the frame.
- **`source`**: where its releases are, a GitHub repo or a Forgejo/Gitea one
  at any host. Its version tags (`v1.2.3` for `"tags": "v*"`) are the
  releases. **Check for updates** on Admin → Code mods compares the newest
  with the installed version. It never downloads anything: pull the new
  version into the folder, then approve it again.

More a Feature can do for a super addon:

- `health: async (d) => ({ ok, detail })`: shown on Admin → Code mods (a
  sidecar service up or down). It gets 4 seconds.
- Model calls: a code mod can't import the app's code, so `d.ai` gives it the
  app's own model jobs (with their queue, fallbacks and screening):
  `await d.ai.json(job, messages, { schema, maxTokens })` gives the parsed
  object, or null when the answer wasn't JSON. When the job has no model, or the
  model refused (a wrong key, down), it throws with the reason to show the GM.
  `await d.ai.text(job, messages, { maxTokens })` gives the text. `job` is
  one of the text jobs (`gm` is the Game Master's model, `alt`, `chat`...).
- Assistant tools (`mcpTools`): give `path` from the world, starting with
  `/codemods/<id>/...` (a path without the leading slash also works).
- More hooks, run only in worlds where its house rule is on:
  - `clockPassed(worldId, fromMinutes, toMinutes)`: the world clock moved
    (forward, back, or a new calendar).
  - `arrived(worldId, town, via)`: the party arrived in a town (`town` is
    `{ id, name, pageId }`, or null when they left town).
  - `townPrices(worldId, town)`: a percent on top of the town's own price
    level (+25 is a quarter dearer), or null. Hooks are synchronous, so
    answer from something the mod already has (a cache), never a network call.

## What goes wrong

- **Approved, but "Not running"**: restart Alexandria.
- **"Its files changed"**: someone edited the folder after you approved it
  (an update, or a change you did not expect). Read the change, then approve
  again.
- **"Did not load: …"**: the entry file threw, the manifest is wrong, or a
  setting clashes. The message says which.
- **A page shows "Only calls to /codemods/<id>/… are allowed"**: the page
  asked for another part's route. A page can only reach its own mod.
- **"codemod.json: pages[0].file …"**: a page must be an `.html` file inside
  the mod's folder.
- **Code that imports a package** (`import express from 'express'`) fails in
  Docker, where the mod is outside the app's packages. Use `d.Router()` and
  Node's built-in modules.
