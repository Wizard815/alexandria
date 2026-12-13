# Collections and Adventure packs

A **collection** is one file that carries a named, versioned set of things a
table shares: house rules ([mods](MODS.md)), [templates and guides](TEMPLATES.md)
and macros. An **adventure pack** is a collection that also carries content:
library pages, people, travel places and encounters or quick events.

One install adds all of it to a world and turns the mods on. The Game Master
sees what it will add before anything is saved, nothing the world already has is
replaced, and Uninstall takes out exactly what the install added.

Mods are free to share. A collection can link to a donation page in its
summary, but nothing in it is locked or paid-only (see
[LICENSING.md](LICENSING.md#mods)).

## Using one

**GM → Mods → Collections** (GM only, per world):

1. Pick one that comes with Alexandria, or open or paste a `.alxcollection.json`
   file, and press **See what it adds**.
2. The preview lists every item as *will be added*, *already here, kept as it is*
   or *comes with Alexandria*, plus what it needs and anything to know (a rule
   that will stay off, a rule it turns off, places that are placed by position).
   Anything that stops the install is listed as **Cannot install**.
3. **Install** adds the new items and, if "Turn the mods on" is ticked, turns on
   the rules that can go on. Installing the same collection twice is refused;
   uninstall it first.
4. **Uninstall** removes what the install added: the rules it saved, the
   templates, pages, places and encounters it made. It turns off the rules it
   turned on. Something you changed since (a page you edited, a template you
   saved a new version of, a page of yours under one of its pages) stays, and is
   listed as kept. Removed pages go to the Biblio trash.

Players cannot see or call any of this.

## The file

```json
{
  "type": "alexandria-collection",
  "kit": 1,
  "id": "lantern-hollow",
  "name": "Lantern Hollow",
  "version": "1.2.0",
  "author": "A Game Master",
  "summary": "A marsh village and the chapel under it.",
  "exported": "2026-12-13T00:00:00.000Z",
  "alexandria": ">=1.5",
  "needs": { "mods": { "gritty-rests": ">=1" }, "addons": ["clock"] },
  "parts": {
    "mods": [ { "kit": 2, "id": "hollow-fog", "name": "Hollow fog", "...": "..." } ],
    "templates": [ { "kind": "macro", "name": "Hollow opening", "...": "..." } ],
    "pages": [ { "title": "Lantern Hollow", "template": "location", "level": "party", "body": "..." },
               { "title": "The Drowned Chapel", "template": "location", "parent": "Lantern Hollow", "body": "..." } ],
    "people": [ { "title": "Marta Reed", "template": "character", "summary": "The ferrywoman." } ],
    "places": [ { "name": "Hollow Landing", "mapId": "world", "x": 40, "y": 55, "kind": "settlement", "hidden": true } ],
    "encounters": [ { "kind": "event", "name": "Lantern in the fog", "places": ["swamp"], "script": { "start": "a", "nodes": [] } } ]
  }
}
```

| Field | Holds |
| --- | --- |
| `type`, `kit` | `alexandria-collection` and the format version (1). A higher `kit` needs a newer Alexandria. |
| `id`, `name`, `version`, `author`, `summary` | Who it is. The id is lowercase letters, digits and dashes; the version is semver. |
| `alexandria` | The Alexandria versions it is built for, a range such as `>=1.5` (same ranges as rule files). A server outside the range cannot install it. |
| `needs.mods` | House rules it needs but does not carry: id to version range. |
| `needs.addons` | Parts of Alexandria, addons or game modules that must be there (`clock`, `encounters`, a game module id). |
| `parts.mods` | House rule files, checked by the same code as a house rules package. |
| `parts.templates` | Template files, checked by the same code as a templates package. |
| `parts.pages`, `parts.people` | Library (Biblio) pages. `template` is a library template id (`page`, `location`, `character`, `quest` ...); `parent` is the title of another page in the file; `level` is `gm` (default) or `party`, never classified. People default to the `character` template. |
| `parts.places` | Travel points of interest: `mapId`, `x` and `y` as percent of the map, `kind`, `note`, `gmNote`, `place`, `hidden` (default true). |
| `parts.encounters` | Encounters (`npc`) and quick events (`event`): `name`, `npcName`, `places`, and a `script` as in [ENCOUNTERS.md](ENCOUNTERS.md). They never wander on their own. |

Limits: 25 rules, 100 templates, 200 pages, 200 people, 100 places, 50
encounters, 2 MB.

A rule in the file that is one of the rules that come with Alexandria (the
`mods/` folder) is not saved again: the install only turns it on. That is how
the shipped example works.

## What blocks an install

- The server's version is outside `alexandria`.
- A rule or addon in `needs` is missing, or a rule is the wrong version.
- A page uses a library template this world does not have.
- Too many items for the world's limits, or a template repeats classified text.

A rule that cannot be turned on here (built for a part this world does not
have) is saved but stays off, and the preview says why.

## Making one

**Mods → Collections → Make a collection**: name it, tick rules, templates,
pages, places and encounters of this world, and download the file. The server
fills in `needs` from the rules (rules they build on, parts they are built for)
and `alexandria` from this server's version. Pages keep their text, tags and
place in the tree when their parent is in the file too; ids and sources stay
behind. Pages of the Character template travel as people.

## Shipped collections

Every `*.alxcollection.json` in the repo's `collections/` folder is offered to
every world; the Docker image copies the folder like `mods/` and `templates/`.
`ALX_COLLECTIONS_DIR` points a server at another folder. `gritty-survival`
turns on Gritty realism rests, the Seventh stat pack, the Expedition kit,
Harvest and Craft and Lingering injuries together, with a page that explains
them.

## API

Under `/api/worlds/:world/collections`, all GM only: `GET /` (installed and
shipped), `POST /preview` and `POST /install` (`{ collection }` or `{ shipped:
id }`, install also `turnOn`), `DELETE /:id` (uninstall), `GET /choices`,
`POST /export` (`{ name, version, author, summary, mods, templates, pages,
places, encounters }` with ids from `/choices`).
