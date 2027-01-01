# Security: what is checked, and how

Two promises, checked by tests that run with `npm test`:

1. **GM-only information never reaches a player.** That means responses,
   live events, MCP tools, files, media and the player's own AI.
2. **Classified information never reaches any AI.** That means model
   requests, MCP answers and anything sent to the model gateway.

The levels (`party`, `broker`, `gm`, `classified`) and the four copies of a
page are described in `librarian/README.md` and `librarian/src/core/levels.ts`.
This page is about the tests and the last lines of defence.

## The leak crawler

`librarian/test/security-crawl.test.ts`, with its world in
`security-world.ts` and helpers in `security-kit.ts`.

**One world, a marker at every secret spot.** `seedContent()` gives each
secret its own random token (for example `ZQX-GMPAGE-7f3a21`, new on every
run) and says who may see it. Spots covered include:

- pages at every level, and secret, broker and classified blocks, headings,
  callouts, comments, frontmatter keys, GM aliases and links inside a shared
  page
- imported pages with GM, broker and classified fact groups, secret blocks,
  map pins; imported relations, timelines, map markers and calendars that are
  private; imported pictures that are GM-only or belong to a GM-only page
  (their bytes carry the marker; checked through the signed media route)
- GM item notes (and alerts after an edit), item pictures, a player's
  proposed item, GM-only people, quotes and notes, the GM's note on a shared
  person, every player's private note and profile block ("only me")
- GM-only map marks, a mark the GM hid, hidden combatants, monster HP
- GM-only clock events, broker notes and spoiler topics, broker offers to
  other players, a player's broker question (and the GM-side evidence), open
  and resolved quick events (DC, success and fail text)
- transcript GM and aside lines, session-log drafts and GM notes, stage cards
  in staging and a card shown to one player, a stage picture, the party chat
  (players only), the table chat, a chat between two players, trades
- quick-gen, Sculpting (templates, history), voice presets, WorldLore broker
  and classified pages, the agent's chats and pending actions, the audit log
- a second world, whose pages must never show up in the first

Look at `mark(id, seen, where)` calls: `seen` lists who may read it
(`gm`, `jess`, `tom`, `guest`; `gm2` means nobody here).

**The crawl.**

- Routes are found by walking the Express router stack of `createApp()`
  (`listRoutes`). A route added tomorrow is crawled with no change.
- Path parameters are filled with real ids from the database (every page id
  and path, every item, person, card, thread...) plus one that does not
  exist. Routes that take a query string are asked several ways (`SPEC` and
  `queries()` in the test).
- **As a player** (session and read key), **as a guest**, and **as the GM**
  (session, read key, write key, and a GM request flagged as a model), every
  GET route is read. Any marker the viewer may not read, found in any
  response, fails the test, naming the marker and the URL.
- Also checked: every live event on each viewer's event stream (open during
  all the seeding), every MCP tool a read key lists, the global search and
  page search (also semantic) for each marker, the offline prefetch routes
  (read from `web/src/lib/prefetch.ts`) and the bulk page fetch, stage and
  item pictures, sound and voice files, media tickets (a player only ever
  gets tickets made for them).
- The GM side: the party chat marker and another player's private markers
  never appear in anything the GM, the GM's keys or the GM's MCP tools read.
- A crawl that finds nothing proves nothing, so two more tests guard it:
  `EverySeededSecretCanBeReadByWhoOwnsIt` (every marker was shown to someone
  allowed to read it) and `TheCrawlerCatchesALeakWhenOneIsMade` (it shares a
  GM page, and lowers a classified page, and the crawl must fail).

**Authorization.**

- `PlayersCannotCallGmRoutes`: every POST, PUT, PATCH and DELETE route, called
  by a player and a guest with real ids and an empty body, must answer 401,
  403 or 404. A 400 or 409 would mean the handler ran before it checked who
  was calling. The routes a player may call are listed by hand in
  `PLAYER_ROUTES`; adding to that list is a review decision.
- Read keys cannot write (all write routes answer 403, and a read key cannot
  call a write tool over MCP). Players cannot make write keys.
- An admin (table session or gateway admin session) is not a GM: world routes
  answer 404 or 403. Push keys read nothing. A key made for one world does
  nothing in another; a person in one world gets nothing from another.
- Home-screen widget keys (`alx_wdg_`, made by `POST /api/worlds/:w/glance/link`
  by a signed-in player or GM, never by a key) are read keys that resolve on exactly one
  route, `GET /api/worlds/:w/glance` for their own world. Everywhere else,
  MCP and `/v1` included, they are unknown (401), so a phone's home screen
  never holds a key that can read the library. An account keeps its newest
  four per world; they are listed with the other keys and can be revoked.
  The Android app keeps the key in its own data folder, and the web app hands
  it over in a `#fragment`, which never reaches the server (`Glance_widgetKey` in
  `librarian/test/glance.test.ts`, `web/e2e/apps.mjs`). A widget key can make
  two writes: answering a quick event its owner was asked
  (`POST /glance/answer/:eid`, from an Android notification's buttons), and a
  dice roll as its owner (`POST /glance/roll`, the dice widget; a `/roll` in the
  table chat, never free text). It can also press a home-screen panel's
  button (`POST /glance/panels/:panel/:button`): every press function checks
  the person's role and rights from the database again, and a panel shows only
  what that person sees in the app (no hidden foes, no one else's HP for a
  player, transcript lines the GM left for players). The normal quick-event,
  chat and combat routes still refuse it (`Glance_answer`, `Glance_roll`,
  `Glance_panels`).
- Notifications: web push text is encrypted for the one browser (RFC 8291) and
  signed with this server's VAPID key (kept in the database), so the push
  service can't read it. A subscription is accepted only for the browsers'
  own push services, so the server never posts to an address a page made up.
  Alerts carry what the glance would show that person, nothing more. The
  Android background check uses the widget's glance-only key (`Notify_*` in
  `librarian/test/notify.test.ts`).
- App downloads and updates come only from the server the app was set up with.
  The builds list needs a sign-in; a download needs a ticket that a signed-in
  session (not a key) asks for, which opens one file for 15 minutes and lives
  only in the server's memory. File names are checked against a strict pattern,
  so a name never leaves the apps folder. The web app hands the ticket and the
  file's SHA-256 to the app in a `#fragment`; the app downloads only from its
  saved server's `/api/apps/file/`, and a file whose SHA-256 differs is thrown
  away before anything installs. Android still asks the person to confirm each
  install and only installs over an APK signed with the same key; the app
  checks the key first and says so instead of trying. Only an admin signed in
  (never a key) can upload a build on the Admin page, since the apps install
  what is there. Players and Game Masters (not guests) can also build the
  Mac or Linux app on their own computer and send it in with a one-time link or
  their updater; it is offered to nobody until an admin approves it, unless
  `ALX_APPS_REVIEW_BUILDS=0`. A build that waits can't be swapped for another. The sender's rights are read when the build arrives, so a link
  made by someone since removed does nothing (`AppBuilds_*` in `librarian/test/appbuilds.test.ts`, `web/e2e/apps.mjs`).
- Library files (`docs/LIBRARY_FILES.md`): a viewer gets a file only when they may see its page and its own level; a classified file is in no model's view; the admin library gives a non-GM admin only the party copy. The bytes live under `libfiles/` (exempt from the on-disk classified check: they are served only through those checks).
- Gateway status pages (`/api/admin/gwstatus/*`, `librarian/src/features/gatewaystatus`): connection health, the world mirror, files held from sources and the search log. An admin who is not a world's GM gets counts only for that world (no page paths, file names or search words); errors are cleaned of tokens and keyed URLs before they are kept; searches keep a role, the words and counts for 30 days, never a result title. `TestSecurityCrawl_AdminStatusPagesNeverShowWhatOnlyTheGmMayRead` reads them as an admin against the `gm_search_query` marker.
- Media tickets are signed, for one account and one kind of file, expire, and
  are checked again on every use.
- Revoked and signed-out credentials stop working.

## The AI crawler

In the same file. A recording fake stands in for every model job
(`fakeModels` in `security-kit.ts`, installed with `createApp({ fetch })`) and
the test drives every model-using feature: the GM agent (prefetch and tools,
with a classified page on screen and its words selected), a player's
assistant, Sculpting (every built-in template), the session-log draft and
revise, a statblock from a page, quick-gen flavour, read aloud, the broker's
routing, a recorded chunk of audio (the transcription prompt), embeddings
indexing, and every MCP tool with a GM write key (once per page, the
classified ones included).

It then checks that no classified marker appears in **any** recorded model
request body, in any MCP answer, or in any GET answer given to a caller flagged
as a model. It also checks that a player's assistant was sent nothing that
player may not see, and that the GM's was sent no player's private note.

## The last line of defence: `core/ai.ts`

Before any request leaves for a model (`chat`, `chatStream`, `chatJson`,
`embed`, `speak`, a transcription prompt, and the `/v1` gateway) the outgoing
text is checked against an index of every 8-word run of classified text, in
every world.

- Classified text is whatever the GM copy of a page has that no AI copy has
  (a classified page, block, fact group or frontmatter key), minus any run that
  also appears in text a model may read.
- The index (`Library.classifiedGrams()`) is built on first use and again
  after any page changes (`touchClassified()`, called on every write in
  `core/library.ts`). A check is a hash lookup per run of eight words: about
  0.15 ms for a typical prompt, 0.5 ms for a long one, and free when nothing is
  classified (`security-guard.test.ts` times it).
- A hit throws `ClassifiedRefused` (a `ModelUnavailable`, so callers fall back
  as they do with no model; `chatJson` answers `null`), nothing is sent, and an
  audit row `ai.classified_refused` names the world and page, never the text.
- `isModelSafe` and `classifiedMatch` in `core/levels.ts` do the matching.
- The other way out is an *answer* to a caller that says it is a model (the
  MCP server, the agent's tools, any client sending `X-Alexandria-Caller:
  model`). `loadWorld` wraps `res.json` for those callers: an answer that
  repeats classified text is replaced by a 409 and audited as
  `ai.classified_withheld`.
- What it cannot do: a classified fact shorter than 8 words is not caught
  here (the copies keep it out; this is the net). Words typed in a different
  order or paraphrased are not matched.

## The model gateway and who can spend your credit

Every route that reaches a model needs a sign-in (without one: 401): `/v1/*`, `/mcp` (a scribe key only), the search, the agent, the
voice and the audio routes. The `/v1` gateway (a pass-through to your provider, for tools that speak the OpenAI API) is stricter:

- It is for **the admin and GMs, signed in**. A player, a guest and every scribe or MCP key get `403`, even a scribe key made on the GM's
  own account: a leaked key must not be able to spend the provider credit.
- The admin lists the accounts or keys that may also use it, with limits of their own (Admin > Models, or
  `PUT /api/admin/models/access {kind: "account" | "key", id, dailyRequests, dailyTokens}`).
- Each caller has a rate a minute and a cap on requests and tokens a day (`ALX_V1_*` in HOSTING.md). Over it: `429` with a message that says
  which and when it resets (00:00 UTC) and a `Retry-After`.
- The per-IP limiter (`ALX_RATE_LIMIT`) covers `/api`, `/mcp` and `/v1`. CORS is closed unless `ALX_CORS_ORIGINS` names an origin.
- Every call to a model, by the gateway or by a feature, is logged (`model_calls`: when, job, model, feature and function that asked, account,
  tokens when the server says): `GET /api/admin/models/activity` shows who has been calling, per job, in the last hour and day.
  `test/model-gateway.test.ts` covers the 401 and 403 cases and the caps.

**Keep the model servers private.** Argos, Ollama, LM Studio, a whisper or a TTS server have no idea who Alexandria's users are: a model server
that can be reached from the internet bypasses all of the above, and the classified-text guard too. Bind them to `127.0.0.1` or to the Docker
network and never forward their ports on the router. Set an API key on them (Argos `apiKeys`, and `ARGOS_API_KEY` for Alexandria; Ollama
behind a proxy that checks a key) so a neighbour on your LAN cannot use them either.

## What is stored, not just served

`librarian/test/security-state.test.ts`:

- Classified text lives only in the GM columns of `pages` and the GM search
  index (`fts_gm`). No other table, no `player_*`, `broker_*` or `ai_*`
  column, no other search index, and no file outside the GM's `vault/` folder
  holds it.
- Changing a page's level, or deleting it, takes it out of every copy, every
  index, every semantic chunk and every file the new audience must not have
  (including the `party/` and `_api/` files), and cards, item cards and people
  that used it stop showing it.
- A broker-level answer waits for the GM.

Semantic rows (`search_chunks`, `bible_facts`, see `docs/MEMORY.md`) have four
scopes: `gm` (AI copy), `broker`, `party` and `lifted` (the player copy of a
GM-level page that some account may open through its own key, a grant or a
share). Each viewer reads only their own: players `party` plus the `lifted`
rows of the pages they may open right now. Unsharing, revoking a key,
demoting a page at the source, a level change, a source audience change and a
removal delete the rows they make wrong in the same step
(`Library.changed`), and every read checks the page again.
`memory.test.ts` and the markers `bible_gm`, `share_revoked` and
`demoted_page` in `security-world.ts` cover this.

## Adding a feature: how it gets covered

1. Your routes are crawled automatically. If a player may call one of your
   write routes, add it to `PLAYER_ROUTES` in `security-crawl.test.ts`.
2. If your feature stores something that not everyone may see, add a marker to
   `seedContent()` in `security-world.ts`:
   ```ts
   await gm('POST', '/myfeature/things', { title: mark('thing_gm', ['gm'], 'a GM-only thing') });
   ```
   Use `mark('id', ['gm', 'jess'], ...)` for something one player owns, and
   `{ ai: false, long: true }` for classified text (a whole sentence). If the
   secret is a number, use `markNum`.
3. If a path parameter of yours is not an id the crawler knows, add its table
   to `SPEC`. Without it the crawl still asks for an id that does not exist.
4. Run `npm test`. A leak fails with the marker's name, where it was seeded and
   the URL (or the live event, MCP tool or model request) that carried it.
5. Never call a model except through `core/ai.ts`, and never import
   `app.ts` at runtime from a feature.

## Handwriting

- A Game Master document is GM-level until lines are shown; then the title
  and the shown lines are party-level, the rest a GM block (marker
  `hw_gm_line`). Its picture is served only by a short ticket, checked again
  on every use.
- A player's document is readable by that player only (`hw_jess_private`),
  the Game Master included, until it is sent (`hw_jess_sent`) or shared with
  the party. The player routes are on `PLAYER_ROUTES` and only reach the
  player's own documents.
- Classified documents are never sent to Oracle, and a page whose reading
  repeats classified text is refused by `core/ai.ts`
  (`VisionRequestNeverCarriesClassifiedText`).

## Stories the crawl does not reach

Some leaks need something to happen first (a fight, a sale, a raid on a closed
casino). `librarian/test/security-tables.test.ts` plays those out as a player and
a guest, `security-redact.test.ts` holds the ways a GM marks text as hidden in
Markdown, and `security-admin.test.ts` the ways around the admin sign-in. When
you fix a leak, add its story there. Rules they hold:

- A player's copy hides too much rather than too little: nested and labelled
  markers, a `%%` left open (everything after it), underlined headings, and text
  straight under a secret callout with no blank line between (Markdown draws it
  inside the callout).
- A note, a name or a title the GM keeps hidden is not named in a change log, a
  chat line, a history or an error a player gets. A thing a player may not see
  answers 404, like one that is not there.
- An admin key is made from the admin sign-in. A table session that may not open
  the admin pages can't make one.
- A fetch for an import checks every redirect, not only the first address.

### Locked pages

`test/locks.test.ts` locks a page every player could read and then asks for it by every road (lists, search, related pages,
links, Markdown, files on disk, shares, the assistants' tools), as another player and as a guest, and again after an edit, a
sync, and a page that comes back under a new id. The same goes for a hidden part given to one player (`core/pageparts.ts`): it
is added to that player's copy as it is read and stored in no shared copy, and a part that can't be told apart any more is shown
to nobody. The rule lives in `core/pagelocks.ts`, under the
library, so a new road to a page is covered without knowing about locks. PINs are stored as hashes, and answers never leave
the server.

## Known, by design

- An address that resolves to this server's own network by DNS passes the
  import check (only addresses and local names are refused). Only a GM can import.

- The whiteboard is one shared board. Everyone reads every version, so a
  drawing of the GM's is visible to the table (the crawler checks that it is,
  as a control).
- A map mark a player shared and the GM hid later was in a live event when it
  was made (`eventsOk` in the seed). It is gone from every read after the
  hide.
- Another world's text can be in the same embeddings batch (one model for the
  whole server). It is never in an answer to anyone.
