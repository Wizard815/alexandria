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

## What goes wrong

- **Approved, but "Not running"**: restart Alexandria.
- **"Its files changed"**: someone edited the folder after you approved it
  (an update, or a change you did not expect). Read the change, then approve
  again.
- **"Did not load: …"**: the entry file threw, the manifest is wrong, or a
  setting clashes. The message says which.
- **Code that imports a package** (`import express from 'express'`) fails in
  Docker, where the mod is outside the app's packages. Use `d.Router()` and
  Node's built-in modules.
