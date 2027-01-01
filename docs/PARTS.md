# Parts: Base System, addons, plugins and rules

Alexandria is moving to a small **Base System** (Alexandria itself, with no
addons) plus things a world can add:

| Word | What it is | Example |
| --- | --- | --- |
| Base System | What every world has: sign-in, worlds, world sources, the library, search, game modules and the Compendium, table chat and dice, notifications, the addon manager | Search |
| Addon | A part a world can turn on or off | Player sheet, Minerva, Discord bot |
| Plugin | An addon that lives under another and needs it | MANA under Spells |
| Rules | House rules: the rule files in [`mods/`](../mods/README.md) | Inspiration rerolls |

Every part says what it is and what it needs, and that is checked. Addons the
Base System no longer imports ship as packages that the server installs, turns
off, updates and removes while it runs, and each world has its own list of addons
on: see [ADDONS.md](ADDONS.md).

## feature.json

Every folder in `librarian/src/features/` has a `feature.json` next to its
`index.ts`:

```json
{
  "name": "Player sheet",
  "version": "1.0.0",
  "kind": "addon",
  "addon": "player-sheet",
  "addonName": "Player sheet",
  "requires": { "clock": "^1", "spells": "^1" },
  "worksWith": { "foundry": "^1" }
}
```

- `kind`: `base`, `addon` or `plugin`. A plugin also has `parent`, the part it
  lives under, and always needs it.
- `addon`: the addon this part belongs to as a GM sees it. Several parts can
  share one (Minerva is `agent`, `minerva`, `active`, `actions`, `tabletools`
  and `prep`).
- `requires`: part id to version range (`^1`, `>=1.2`, `*`, the same ranges
  rule files use). A part that imports code from another part must list it here.
- `worksWith`: parts it uses when present but never needs.

Approved [code mods](CODE_MODS.md) show up as addons of their own, with the name,
version and needs from their `codemod.json`. Each plugin a code mod lists is a
part of kind `plugin` under it (`code-<mod>-<plugin>`), switched per world by
the GM.

## What goes wrong

- **The server will not start** with "parts do not fit together": a part needs
  another that is missing, or the version is outside the range. The message
  names both.
- **A missing or broken feature.json** stops the start and names the folder.
- **`TestParts_NeedsMatchTheCode` fails**: a part imports from another part
  that its `requires` does not list (or lists one it no longer uses). Fix the
  `feature.json`.
- **`TestParts_BaseNeedsOnlyShrink` fails**: a Base System part now needs an
  addon, which would make that addon impossible to turn off. Move the shared
  code into `librarian/src/core/` or use a hook instead.

## Seeing it

`GET /api/admin/parts` (admins; there is no page for it) lists every part with its version,
kind and needs, the addons they group into, and the check: errors, Base System
parts that still need an addon, and loops of parts that need each other.
`GET /api/admin/parts/<id>` adds what that part pulls in and what needs it.
