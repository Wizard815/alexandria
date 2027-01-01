# Templates & guides

GM → Prep → **Templates & guides** (`/w/:world/gm/templates`). GM only: players get
403 from every route and never see the page, the tools or what a guide found.

A template is something the GM reuses. A **guide** is a template the assistant
follows by itself. For example, "Towns: for my world always research the real
Japanese town it is based on, my own world lore and the towns around it": every
later request to make a town gets that guide, its research steps and the
structure of the towns already written.

## Kinds

| Kind | What it holds | Using it |
|---|---|---|
| **Agent guide** | task, instructions, steps (below), sections in order, tone, folder, exemplar pages | the assistant uses it when a request matches; **Ask the assistant** fills in "Use guide Towns: " |
| **Generator template** | the generator (town, NPC, tavern, shop…), fields with hints, sections, instructions, folder | read by the assistant like a guide when a request matches |
| **Macro template** | a prompt with `{{blanks}}`, the blanks, mode (propose or do), allowed tools | **Make a macro**: a Minerva macro step (`minerva.run`) the GM fills in when it runs ([MACROS.md](MACROS.md)) |
| **Assist panel** | a workspace layout, its panes and a request for the assistant | **Open**: the workspace with those panes, the request waiting in the assistant's box |
| **Shop generation** | shop type, a guide, typical stock, price notes | **Make a shop**: a draft from the shop generator following the guide (below); the assistant reads it for shop requests |
| **Library page** | folder, title pattern, tags, sections, a page skeleton | **New page from this**: a GM-only page from the skeleton; the assistant reads it like a guide |
| **Quick event** | places (town, road, cave…), theme, instructions, tone, choices a step, skill checks on or off, most coin an event gives, how consequences are noted | **Make a story event**: a draft to check and save as a story event ([ENCOUNTERS.md](ENCOUNTERS.md)); the assistant follows it for "make a quick event…" and saves with `save_encounter_template` |
| **Spell** | lowest and highest level, schools, classes, spell lines, balance, mana note, naming, instructions, "say what happens at higher levels" | **Make a spell**: a draft in the Codex format to check and **Save to the Codex** (homebrew, GM only); the assistant follows it for "make a new spell…" and saves with `save_homebrew_spell` |

Every template is per world, has a name and a short description, and is **on or
off** (off: the assistant never uses it). Saving a change makes a new **version**;
the last 50 are kept and any can be restored (a restore is a new version too).
Turning a template on or off is not a new version. A template that repeats
classified text is refused when it is saved: templates go into model requests.

## Blocks or Tree

A guide's steps have two views, like every builder in Alexandria (story
events, encounters, macros, quick events). **Blocks** stacks the steps as
coloured blocks (library gold, neighbouring places teal, example pages
purple, web research red, instructions green); drag one by its grip, or use
↑ ↓, to change the order, and **+ Step** adds one. **Tree** shows the request
coming in, each step, and the page going out, wired in order: drag a step's
dot onto another step to run that one next, and click a step to edit it.

## Spell lines

A spell template keeps spell lines as names (Fire, Frost…): a drafted spell
lists the lines it fits beside it, and saving puts them in the spell's GM
notes, so a world without spell lines loses nothing.

## Template chats

Open a saved template and use **Chat with the assistant about this
template**: its own chats, kept apart from the main chat (they show in
the assistant's chat list under **Templates**, and all of them on the
**Template chats** tab). In a template chat the template is always at
hand: ask about the template itself ("add a step that…", "change this
template so…") and the assistant gets its content to change it
(`update_gm_template`); ask it to make something ("make one where…") and
it follows the template as if you had named it.

## Making one with the assistant

- **New with the assistant**: pick the kind and describe it in your own words.
  The assistant drafts it and asks up to three questions (which real place to use
  when a request names none, which sections every page needs, which pages are the
  best examples…). Answer some and **Redraft with my answers**, or edit the draft
  and **Save**. Without a chat model the draft comes from rules (the kind of thing
  you named, the cues "IRL", "real-world", "research", a nationality, "lore",
  "around"), so it still works.
- **From examples**: pick one to eight library pages made the way you like (three
  towns, say). Their common structure becomes a guide: the headings most of them
  share, in their usual order; the folder and tags they share; whether they keep
  GM-only details in `> [!secret]` blocks and link with `[[wikilinks]]`; their
  length. The pages are read as the assistant reads them (the AI copy), so a
  classified page is left out and named in the notes. A chat model, when set, only
  words the instructions and tone; the structure comes from the pages.
- **In the chat**: the assistant has `list_gm_templates`, `get_gm_template`,
  `create_gm_template` and `update_gm_template`. Creating or changing one is a
  card the GM approves (or runs at once in Auto).

## How a guide is used

A request uses a guide when:

1. it names it: "use guide Towns: …", "follow the Towns guide", "using guide Towns"; or
2. it is a request to make something (make, create, write, draft, generate,
   build, design, prep, new, add…) and holds one of the guide's **trigger words**,
   whole word or plural: `town` matches "towns", `city` matches "cities", not
   "downtown". A guide marked *always* matches the word alone.

Not when the message is about guides or templates themselves ("make a guide for
towns"), or says "no guide". At most two guides per message, a named one first.

The chat then shows **Using guide: Towns** above the reply, with each step and
what it did (done, waiting, skipped, blocked). Before the model is asked, the
guide's steps run:

| Step | What it does |
|---|---|
| `library` | searches the world library for the places, names and words in the request |
| `neighbours` | the places the request puts it near ("near Saltmarsh", "between X and Y", "around X"): their pages, the pages they link to and their relations; with none named, the places of this kind the world has (the guide's folder, or pages tagged with a trigger word) |
| `exemplars` | reads the exemplar pages (or two pages of this kind) and passes their headings and opening |
| `web` | web research (below), with the step's search words; `{reference}` is the real-world place the request names ("based on Tomonoura", "inspired by …"), `{name}` the name given ("called Kirihama"). A step that needs a reference the request does not give is skipped and says so |
| `instruction` | a line of instructions |

What they found goes into the assistant's context with the guide (instructions,
sections in order, tone, folder) and the library pages and web sources are the
reply's sources. Everything is read as the assistant may read it: never
classified text, and a guide that would repeat classified text is not used.

New pages go through the normal approval flow: the assistant proposes `save_page`
(a card, also in Auto: `save_page` always asks), GM only unless you say
otherwise, in the guide's folder, ending with a **Sources** section.

## Web research

The `web_research` tool searches the web for a real-world reference. It is the
GM's choice per world and **off by default**: Templates & guides → Web research.

- **Providers**: OpenRouter's web search (a provider added in Admin → Models
  whose address is OpenRouter; the model is the one you name, or the chat job's
  when the chat job is on OpenRouter) or a **SearXNG** instance (its address; the
  JSON output must be on: `search.formats: [html, json]`).
- **Only the query words leave Alexandria.** To OpenRouter the request is the
  query as the only message (with the `web` plugin); to SearXNG, `GET
  /search?q=…&format=json`.
- **Fail closed.** Before anything is sent, every query is checked against this
  world: a query holding a word that only classified text has, or a name
  (capitalised word, page title or alias) that only GM-only text has, is refused
  and nothing is sent, not even the other queries in the same call. A refused
  classified word is never repeated back. The GM may allow a GM-only word under
  *GM-only words you allow in searches*; a classified word can never be allowed.
  The core classified guard also screens the OpenRouter request. Every search and
  every refusal is written to the audit log.
- **Approval.** In Ask first, a search is a card showing the exact words ("Search
  the web for "Tomonoura Japan town history". Only these words leave
  Alexandria"); nothing is sent until it is approved. In Auto it runs at once (it
  is not on the always-ask list). A search that would be refused never becomes a
  card.
- **Results feed the draft.** An approved search puts its sources in the chat
  (titles, links, snippets) and the assistant carries on from them by itself,
  with the same guide, without searching again. Results are cited as sources;
  nothing is published without the GM.

## Shop generator

A shop generation template passes its whole text (type, guide, stock, prices) to
the shop generator, `generateShop(d, worldId, opts, guide)` in
`features/shop/gen.ts`. Without a model the guide weights the item picks and the
generator reads directives in it: "12 items", "markup 20%", "no magic", "max
rarity rare"; with a chat model it is the brief. The shop type picks the
generator's kind ("apothecary" is an alchemist). **Make a shop** shows the draft;
the GM makes and stocks shops on the Shops page.

## Starter templates

The **Starters** tab lists ready-made templates, 8 of each kind:
- **Guides:** towns, NPCs, quests, factions, dungeons, session recaps, magic items and monsters.
- **Generators:** tavern, shopkeeper, villain, random encounter, monster, names, rumours and treasure hoard.
- **Macros:** start and end the session, long rest, shop visit, travel day, quick NPC, loot the room and a downtime day.
- **Assist panels:** session prep, combat night, worldbuilding, game night, between sessions, live transcript, scene builder and macro workshop.
- **Shops:** blacksmith, alchemist, general store, magic shop, fletcher, temple, stables and black market.
- **Library pages:** NPC, location, faction, session notes, quest, item, deity and player character.
- **Quick events:** town and city temptations, wilderness hazards and finds, underground moments, tavern trouble, shore and sea, swamp and bog, night streets, and shrines and holy places.
- **Spells:** balanced homebrew spell, cantrip, ritual utility, healing or support, battlefield control, reaction, summoning, and a MANA spell line spell.

**Add** copies one into the world, and **Add all** copies the whole pack.
Once added, it is an ordinary template you can change. A starter you already
have, changed or not, is left as it is. The starters are packages in the
repo's top-level `templates/` folder (or `ALX_TEMPLATES_DIR`). Add a
`.alxtemplates.json` there to ship more; a broken file is skipped with a
warning.

## Sharing templates (import and export)

On the **Templates** tab, **Export all** (or **Export these** when one kind is
shown) saves a `.alxtemplates.json` file, and each template has its own
**Export** button. **Import** opens a file, lists what is in it, and saves
them all only when you press **Import** (all or none). Take the file to
another world, another table, or share it with other GMs.

```json
{ "type": "alexandria-templates", "version": 1, "name": "My town guides",
  "exported": "2026-11-27T04:30:00.000Z", "alexandria": "0.1.0-alpha.1",
  "templates": [ { "kind": "guide", "name": "Make a town", "triggers": ["town"], "spec": { "...": "..." } } ] }
```

- No ids travel. A guide's example pages are left out, because they are this
  world's library pages.
- If you already have a template of the same kind and name, the file's copy
  becomes its **new version**. The old one stays in its history, and your
  on/off choice and example pages are kept. An identical file changes nothing.
- One bare template (`{kind, name, ...}`) imports too.
- A file with a bad template, two templates of the same name, or classified
  text saves nothing, and the error names the template. A world keeps at most
  300 templates, and a file holds at most 100.
- A house rules file (`.alxmod.json`) is refused here. Import it under Mods &
  rules instead.

## API (GM only)

All under `/api/worlds/:world/templates`:

| Route | |
|---|---|
| `GET /?kind=` | the templates, the kinds, whether a chat model is set |
| `POST /:id/event` `{prompt?}` | quick event template: a story event draft (nothing saved) |
| `POST /:id/spell` `{prompt}` | spell template: a spell draft in the Codex format, and the spell lines it fits (nothing saved) |
| `POST /` | create `{kind, name, description, triggers, enabled, spec}` |
| `GET /:id` | one (by id or name), with its versions |
| `PUT /:id` | change (a spec with some keys changes only those); a new version |
| `POST /:id/restore` `{version}` | an earlier version back, as a new version |
| `DELETE /:id` | delete it and its versions |
| `POST /draft` `{kind, description, answers?, current?}` | the assistant's draft and questions (nothing saved) |
| `POST /derive` `{pageIds, name?}` | a guide from example pages (nothing saved) |
| `GET/PUT /web` | web research settings |
| `POST /web/check` `{queries}` | would these words be sent? |
| `POST /web/search` `{queries}` | search (1 to 3 queries) |
| `POST /:id/shop` `{options?}` | a shop draft from the shop generator with this template's guide |
| `GET /starters` | the starter packs, each template marked `added` if the world has it |
| `POST /starters/add` `{pack, names?}` | add a pack (or some of it); ones the world has are left alone |
| `GET /export?ids=a,b&kind=` | a package of those templates (or every one, or one kind) |
| `POST /import` `{file, check?}` | import a package or one template, all or none; `check: true` lists them and saves nothing. Returns `{created, updated, unchanged}` |

MCP (GM only): `list_gm_templates`, `get_gm_template`, `create_gm_template`
(write), `update_gm_template` (write), `web_research` (write),
`save_homebrew_spell` (write).

## Code

`librarian/src/features/templates/`: `spec.ts` (kinds and their specs),
`store.ts` (tables, versions, web settings), `match.ts` (triggers), `draft.ts`
(drafting and deriving), `guides.ts` (running a guide for the assistant),
`web.ts` (query checks and providers), `shop.ts` (the shop adapter),
`spell.ts` (spell drafts), `share.ts` (import and export packages),
`starters.ts` (the `templates/` folder). The harness
calls `applyGuides` before the first model call (`features/agent/harness.ts`).
The page is `web/src/features/templates/`. Tests: `librarian/test/templates.test.ts`
and `web/e2e/templates.mjs`.
