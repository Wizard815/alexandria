# Alexandria Librarian

The librarian is the one server behind every Alexandria screen: accounts and
keys, worlds, each world's library (the mirror), and everything at the table
(live session, combat, quick events, messages, calendar, map marks,
inventory, people, whiteboard). Admin, GM, player and phone screens all talk
to it over the same JSON API.

- One SQLite file (Node's built-in `node:sqlite`, nothing native to build)
- Live updates over Server-Sent Events, filtered per viewer on the server
- A Markdown mirror per world on disk that Obsidian-style editors can open

## Run it

Needs Node 22.13 or newer.

```bash
cd librarian
cp .env.example .env
npm install
npm start            # or: npm run dev (restarts on change)
```

First run: create the admin (the first account is always the admin):

```bash
curl -X POST localhost:8090/api/setup -H 'Content-Type: application/json' \
  -d '{"username":"wizard","password":"at least ten characters"}'
```

Docker: run `docker compose up -d --build` in the repo root, not here: the
server also needs the root's `mods/`, `templates/` and the web app (see
[docs/HOSTING.md](../docs/HOSTING.md)).

Checks: `npm run check` (types) and `npm test` (end-to-end API tests and the
leak crawler described in `docs/SECURITY.md`).

## How nothing GM-only reaches a player

All rules live in `src/core/policy.ts`.

1. **Every record has a visibility**: `gm` (GMs and the owner), `party`
   (everyone in the world) or `me` (only the owner, so a player's "only me"
   notes are hidden from the GM too). Anything missing or unknown counts as
   `gm`.
2. **Library pages are GM-only unless marked** `visibility: party`.
3. **Player copies are made when a page is saved**, not when it is read.
   The copy drops:
   - frontmatter keys `secret:` and `gm_*`
   - `> [!secret]` and `> [!gm]` callouts
   - `%% comments %%`
   - `<!-- gm -->…<!-- /gm -->` blocks (an unclosed one hides the rest of
     the page)
   - headings marked `(GM)`, `[GM]` or "GM only", or titled Secrets or
     GM notes, along with everything under them

   Players are only ever served this copy. The party search index is built
   from it, and the `party/` folder of the on-disk mirror holds only these
   copies.
4. **Relations** from frontmatter (`parents`, `children`, `spouse`,
   `siblings`, `member_of`, `relations:`…) are GM-only when they are under
   `secret:`, or when they point at a GM-only page.
5. **Role-filtered views are computed on the server.** In the combat view
   for players:
   - hidden combatants are left out
   - the party has no health
   - monster health appears only as World settings allows (hidden, words
     like "Bloodied", a bar, or numbers)

   Quick events never show a player the DC, or the success or fail text,
   before the GM resolves them, and afterwards a player sees only their own
   outcome.
6. **Live events** carry an audience check that runs for each connected
   viewer, so a GM-only event is never written to a player's stream.
7. **Admin is not GM.** The admin flag manages accounts, worlds and sources
   but opens no world's content. **Scribe keys** (`alx_scr_`) work only for
   their own world and never carry admin rights. Keys cannot mint keys.
   Keys and sessions are stored only as hashes.

## Secrecy levels

Pages, blocks, fact groups and frontmatter keys carry one of four levels (`src/core/levels.ts`). `pages.visibility` is `party`, `broker`, `gm` or `classified`; the most secret level wins and anything unknown is `gm`.

| Level | Players | Broker (may sell it) | Any AI or model context | The GM in the app |
|---|---|---|---|---|
| `party` | yes | yes | yes | yes |
| `broker` | no | yes, held for GM review by default (`brokerLevelDelivery`: `review` or `auto`) | yes | yes |
| `gm` | no | no | yes | yes |
| `classified` | no | no | never sent to any model or MCP client, never embedded | yes, in a red "Classified: never shared with any AI" frame |

Each page stores four copies, rebuilt on every save and sync (and once on start for older databases): the player copy (`player_*`), the broker copy (`broker_*`, party plus broker), the AI copy (`ai_*`, everything except classified) and the GM copy. Each has its own search index (`fts_party`, `fts_broker`, `fts_ai`, `fts_gm`), and the GM's semantic index is cut from the AI copy. Requests from the MCP server and the agent's tools send `X-Alexandria-Caller: model` and are served the AI copy. `copyFor(page, 'player' | 'broker' | 'ai' | 'gm')` returns a page's stored blocks, markdown, properties and frontmatter for an audience. How to mark each level in each source is in `docs/CONNECTORS.md`.

## Keys and the MCP endpoint

| Key | Made by | Can do |
|---|---|---|
| Browser session `alx_ses_` | signing in | whatever the account's role allows |
| Read key `alx_scr_` (`access: read`) | any member; a player's works with AI apps once the GM allows it (`aiPlayers`) | GET only, in one world |
| Write key `alx_scr_` (`access: write`) | the GM only | changes in that world while its owner is GM |
| Admin key `alx_adm_` | admins | the admin API |

`POST /mcp` is an MCP server (Streamable HTTP, stateless) that takes a
scribe key as the bearer token.
- A read key lists the tools that look things up (`world_info`, `list_pages`,
  `read_page`, `search_library`, `list_people`, `get_live` and many more). A
  player's key lists only what players may use.
- A GM's write key adds the tools that change things (`save_page`,
  `add_person`, `schedule_session`, `send_quick_event`, `add_item` and so on).

`tools/list` gives the exact list; see [docs/MCP.md](../docs/MCP.md).

Each tool calls the normal API with the caller's key, so the rules above
apply to AI apps too. `POST /api/join` and `POST /api/keys` return
ready-to-paste MCP settings (`mcp.config`, `mcp.claudeCode`).

## Screens → API

All world routes are under `/api/worlds/:world` (id or slug). Send
`Authorization: Bearer <session or key>`.

| Screen (canvas board) | Endpoints |
|---|---|
| Sign in, player sign-in | `POST /api/setup`, `POST /api/auth/login`, `POST /api/join` (invite code; with a session it adds the world to that account), `POST /api/auth/reset` |
| Accounts & roles | `/api/admin/accounts` (create gives a one-time reset code), `PATCH …/:id`, `POST …/:id/reset-code` |
| Worlds | `/api/admin/worlds`, `PUT /api/admin/worlds/:id/members/:account` |
| World sources | `POST /api/admin/worlds/:id/sources`, `POST /api/admin/sources/:sid/sync` |
| MCP keys | `GET/POST /api/keys`, `DELETE /api/keys/:id` |
| World mirror, Lore | `GET /library/pages`, `GET /library/pages/:id`, `PUT /library/pages` (GM), `GET /library/search?q=` |
| Relations & family | `GET /library/relations` |
| Change requests, My requests | `GET/POST /requests`, `POST /requests/:id/decide` (can apply to the page) |
| Messages (GM and player) | `GET/POST /messages`, `GET/POST /messages/:tid`, `POST /messages/:tid/keep`, `POST /messages/:tid/members` |
| Quick events, player prompt | `GET/POST /quick-events`, `POST …/:id/respond`, `POST …/:id/resolve`, `POST …/:id/cancel` |
| Session calendar | `GET/POST /calendar`, `PATCH /calendar/:sid`, `PUT …/rsvp`, `GET/POST …/chat`, `POST …/reschedule`, `POST …/reschedule/:rid`; feed at `/dav/worlds/:world/sessions.ics` |
| Live session (player) | `GET /live`, `PUT/DELETE /live/presence`, `GET/POST /live/ledger` |
| Combat | `GET/PUT /live/combat`, `POST /live/combat/next`, `POST /live/combatants`, `PATCH/DELETE /live/combatants/:id` (`damage`, `heal` for the wheel/numpad) |
| Party & inventory, Inventory | `GET /inventory?owner=me\|party\|<account>`, `POST /inventory`, `PATCH/DELETE /inventory/:id` |
| Map (player tools) | `GET/POST /map/:mapId/marks` (pin, note, route, stop, icon), `PATCH/DELETE …/:mid` |
| Me | `GET /profiles/:aid` (`me` works), `PUT /profiles/me/blocks`, `DELETE /profiles/me/blocks/:bid` |
| People | `GET/POST /people`, `PATCH /people/:pid`, `POST …/quotes`, `POST …/recalls`, `PUT …/note` |
| Whiteboard | `GET/PUT /whiteboard` (with `baseVersion`), `POST /whiteboard/wipe`, `GET /whiteboard/history[/:v]` |
| World settings | `GET/PATCH /settings` (GM), `POST /invites` (GM) |
| Appearance | `PUT /api/me/theme` |
| Live updates | `GET /events` (Server-Sent Events) |
| Models | `/v1/models`, `/v1/chat/completions`, `/v1/embeddings` (the GM, the admin and accounts the admin lists), passed to the chat and embeddings jobs |

## Sources

A source belongs to exactly one world. Its pages are GM-only unless the
source's `defaultVisibility` is `party` or a page says `visibility: party`.

Every connector (LegendKeeper, Kanka, World Anvil, Notion, Obsidian and more) is
in [docs/CONNECTORS.md](../docs/CONNECTORS.md). The first four:

- **vault**: a folder of Markdown under `ALX_VAULTS_DIR`, for example an
  Obsidian, Lokus or Otterly vault. Config: `{"folder": "bloodearth"}`.
- **git**: a repo of reference files, such as your TTRPG reference repo. It is
  cloned read-only into the data folder and pulled again on each sync.
  Config: `{"url": "https://github.com/you/ttrpg-ref", "subdir": "families"}`.
- **kanka**: a Kanka campaign. Config: `{"campaignId": "123", "token": "…"}`.
  Entities Kanka marks private are always GM-only. The token is never sent
  back by the API.
- **mcp**: an MCP server, either the LegendKeeper MCP or mcp-kanka, over
  HTTP or a local server the operator listed in `ALX_MCP_STDIO`. Only read
  tools are called. See [docs/MCP_SOURCES.md](docs/MCP_SOURCES.md) for
  setup and how each server marks GM-only content.

After every sync, player copies are rebuilt:
- links to GM-only pages become `(hidden)`, so players don't learn those
  pages' names
- `GET /library/lint` (GM) lists shared pages that still read like GM
  notes, such as "The secret:" or "GM note:"

## Not built yet

- The old MCP module gateway in `src/mcp/` isn't wired in and is left out of
  the type check. A world's Kanka, git and vault data come in through sources
  instead.
- Some parts of a source: see "Not imported yet" in
  [docs/MCP_SOURCES.md](docs/MCP_SOURCES.md) and each connector in
  [docs/CONNECTORS.md](../docs/CONNECTORS.md).
- Writing to the calendar from a calendar app (CalDAV write-back). The
  feed is a read-only iCalendar subscription, which Apple Calendar,
  Thunderbird, DAVx⁵ and Google can all subscribe to.
