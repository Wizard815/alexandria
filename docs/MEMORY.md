# Memory: semantic search, related pages and the story bible

Three things read the library through the optional models, and all three are
built per reader: what you get back is made from the copy of each page you
may read, never from a copy above your level.

- **Semantic search** (the `extra` embeddings job): pages are cut into chunks
  of about 500 characters, embedded in the background and stored in SQLite
  (`search_chunks`). Keyword results and nearest chunks are merged.
- **Smart connections** (related pages with a percent):
  `GET /api/worlds/:w/library/pages/:id/related?limit=8`, MCP `related_pages`,
  the "Connections" panel on a library page.
- **Story bible** (the `chat` job): facts (subject, kind, one sentence, the
  page it came from) read out of each page copy. `GET /api/worlds/:w/bible`
  (`?subject=`, `?kind=`, `?q=`), MCP `story_bible`, the "Story bible" page for
  the GM and for players.

Nothing here runs without its model. Without embeddings, search is keyword
only and Connections stays hidden. Without a chat model the bible is empty.
A model that is down is skipped quietly and tried again later.

## Scopes: who reads which rows

Every row (chunk or fact) belongs to one scope, cut from one copy of the page.

| scope    | cut from                                  | read by                                         |
|----------|-------------------------------------------|-------------------------------------------------|
| `gm`     | the AI copy (everything but classified)   | the GM, and every model on the GM's behalf      |
| `broker` | the broker copy (party + broker content)  | the information broker                          |
| `party`  | the player copy of a party-level page     | every player and guest                          |
| `lifted` | the player copy of a page that is not party-level but that some account may open now | players, one page at a time |

`lifted` is for pages a player may open although the page is GM-level: their
own per-user source key sees it, the GM granted it, or another player shared
it (see `features/sourcekeys`). The text is the same for everyone who may see
it, so it is embedded once. Who may see it is decided live, on every read:
`Library.liftedPages` (access sets, shares, the sharer still seeing the page).

A reader gets `base` plus (players only) the lifted rows of the pages they
may open right now (`features/search/scopes.ts`, `reachOf`):

- GM or model: `gm`. Broker: `broker`. Player: `party` + their lifted pages.
  Guest: `party` only.
- Classified text is never embedded, never extracted and never sent to a
  model (`core/ai.ts` also refuses it). GM-only text is never in `party`,
  `lifted` or `broker`.
- A related percent is the cosine of two page vectors (the normalized mean of
  a page's chunk vectors), both taken from the reader's own scope, mapped to
  0 to 100. It cannot carry hidden text or reveal a hidden link. The reason
  shown is the best matching passage of the related page in the same scope.
- Only pages the reader may open are returned; the source page must be
  openable too (a 404 otherwise).

## Permission changes delete at once

`Library.changed(worldId, ids?)` runs `reconcile` (`scopes.ts`) in the same
step as the change, before any read: it deletes every chunk, fact and state
row whose page has no copy for that scope any more (level changed, hidden at
the source, classified, removed, source audience changed, source or world
deleted), whose text is older than the page's current copy, or whose `lifted`
page no player may open (share removed, key revoked or changed, member
removed). Re-embedding and re-extraction happen later in the background.

Called from: `Library.save`, `setLevel`, `saveEntry`, `applyAudience`
(through `rebuildPlayerCopies`), `removeMissing`, `remove`, share and unshare,
key revoke, refresh and change, and removing a member.

Every read checks again (belt and braces): hits, related pages and facts are
filtered against the `pages` table and the live lifted set. A stale row that
somehow survives is never returned.

## Background jobs and the admin page

- `search` feature: every 20 s (`ALX_SEARCH_EMBED_MS`) it looks at each world.
  A world with a backlog (at least `ALX_EMBED_BULK_AT` copies waiting) gets a
  bulk build (below); anything smaller is read right there in one short pass,
  in the order party, gm, lifted, broker. Small edits are handled here: one
  changed page is one small request.
- `bible` feature: extracts facts for pages whose copy changed, every 30 s
  (`ALX_BIBLE_MS`), a few pages per tick, only when "When it reads" allows.
- Admin > Models shows the embeddings job state and, per world and scope,
  pages read, chunks and facts, with "Index all now" and "Re-embed world"
  (`GET /api/admin/embeddings`, `POST /api/admin/embeddings/:world/build`,
  `POST /api/admin/embeddings/:world/reembed`).
  GMs have `POST /worlds/:w/search/build`, `/search/reembed`, `/bible/rebuild`,
  `/bible/refresh` and `/bible/read-now` (`{ "all": true }` for everything).

## Bulk builds (first import, re-embed, rebuild)

A whole world is not left to the ticks above. A bulk build
(`features/search/bulkbuild.ts`) embeds every waiting page copy, then reads
every waiting copy into the story bible, in one pass. It is a job (`index-build`:
the jobs bar on the admin pages shows its progress, it can be stopped, a restart resumes it), and
its model calls go in at background priority so the table's requests still go
first.

It starts on its own:

- when the background tick finds a world with at least `ALX_EMBED_BULK_AT`
  (40) copies waiting for the embeddings model, or that many story bible facts
  with no vector. That covers a new world, any import (Open5e books, library
  files, a source sync, Biblio) and the first embeddings model ever set, so
  none of them trickles in a few pages every 20 seconds;
- right away when the first embeddings model is saved (Admin > Models or the
  Game Master's model page), for every world;
- when the embeddings model changes (the Historian's "embed again" question):
  every world's search vectors and story bible fact vectors are dropped and
  made again, facts kept;
- after a crawl (Library > pull all; the crawl embeds inline and starts the
  bible part), after "Re-embed world", after a story bible rebuild, and on
  `POST /worlds/:w/search/build` (body `{ "embeddings": false }` or
  `{ "bible": false }` to do only one part) or "Index all now".

One per world at a time; asking again while it runs answers `started: false`.
It is resumable: every page and fact it finished is already stored, so a
restart (or Stop, then "Index all now") carries on with what is still waiting,
and fact vectors are only made for facts that have none. A build that stopped
because the model failed is not started again by the tick at once: the wait
doubles from 1 minute to 30 minutes, and a build someone asks for still runs.
The jobs bar on the admin pages and Admin > Models show it with a progress bar.

How wide it goes (`features/search/batching.ts`):

| Setting | Default | What it does |
| --- | --- | --- |
| `ALX_EMBED_BATCH` | 64 | Chunks (or story bible facts) per embeddings request. Chunks of many pages share a request; each request's pages are written in one transaction. |
| `ALX_EMBED_PARALLEL` | the model's `maxConcurrent` | Embeddings requests in flight at once. |
| `ALX_BIBLE_PARALLEL` | the model's `maxConcurrent` | Story bible calls in flight at once. |
| `ALX_BIBLE_PACK` | 8 | Short pages the story bible reads in one call (up to 6,000 characters together, one scope a call; lifted pages and small models always one page a call). 1 turns it off. |
| `ALX_EMBED_BULK_AT` | 40 | Waiting copies (or facts without a vector) that make the background tick start a bulk build instead of reading a few pages itself. |

The model queue still has the last word: a local model takes 2 calls at a time
unless its job option `maxConcurrent` says more. To go faster on a local server,
raise `maxConcurrent` on the embeddings and story bible models to match the
server's parallel slots (llama.cpp `-np`, for example) and, for embeddings,
make sure the server's batch size takes `ALX_EMBED_BATCH` inputs of about 500
characters each. A page the classified guard refuses is sent on its own, so it
never holds back the pages around it.

### How fast, on a real world

Measured on an 875 page LegendKeeper world with `baai/bge-base-en-v1.5` on
OpenRouter (`librarian/scripts/embed-real.ts`, `EMBED_REAL=1`):

- The whole world (2,317 copies, 7,509 chunks) embeds in about 10 seconds at
  `ALX_EMBED_BATCH` 64 or 128. At 32 it took 75 to 160 seconds.
- A fresh LegendKeeper sync took 14.5 minutes, and reading the pages was all of
  it. Embeddings finished 1.6 seconds after the last page arrived. LegendKeeper
  allows about 160 calls a minute and a page takes about 2. The background
  reader's default is 40 calls a minute, and it reads only pages people open or
  link to unless "Fetch everything now" is on. For a first sync, set the
  source's Budget to 160 and press "Fetch everything now" (Admin > Worlds > the
  world > Sources). Faster still: **Upload export (.lk)** on the same source
  (docs/CONNECTORS.md). The Game Master had all 875 pages 2.7 seconds after the
  upload, and players had theirs 8.2 minutes later in 1,014 calls.
- 1, 25 and 310 changed pages: embedded as they arrive, in 1, 9 and 73 requests.

### How fast the story bible reads

The story bible is the slow part of a new world: every page copy is a chat call,
not an embedding. Measured on a 146 page slice of the same world (388 copies)
with `tencent/hy4-flash` on OpenRouter (`librarian/scripts/bible-real.ts`,
`BIBLE_REAL=1`):

| | Copies read | Time | Chat calls | Cost |
| --- | --- | --- | --- | --- |
| Before (one page a call, model thinking) | 101 (stopped at the $0.03 cap) | 200 s | 90 | $0.034 |
| Now (short pages packed, no thinking) | all 388 | 127 s | 70 | $0.029 |

About 6 times as many copies a second at a quarter of the cost a copy; the
whole 875 page world is about 13 minutes and $0.17. What changed:

- **No thinking.** 83% of hy4-flash's output was hidden thinking before each
  answer. The story bible now asks OpenRouter models not to think (like the
  audit job). Job option `reasoning: on` brings it back. A local thinking model
  (Qwen3 and the like) is not told: start its llama-server with
  `--reasoning-budget 0`, or set the job option `reasoning: off` if the server
  takes OpenRouter's `reasoning` field.
- **Short pages share a call.** Half of the world's pages are under 640
  characters, and each call pays the same instructions and the same wait. Up
  to `ALX_BIBLE_PACK` pages of one scope go together; each fact names its page,
  a fact under a page number the call did not have is dropped, and a page of 400
  characters or more that got no fact is read again on its own. Facts per copy
  stayed about the same (910 against 1,010 on the copies both runs read).
- **The background reader keeps every slot busy.** It took 3 pages a pass and
  waited up to 30 seconds between passes; now a pass is `ALX_BIBLE_PARALLEL`
  times `ALX_BIBLE_PACK` copies, and it carries on at once while pages are
  waiting (still only when "When it reads" allows).
- Copies with the same text in several scopes are still read once (191 of the
  388 needed no call).

### llama.cpp for the Historian (nomic-embed-text-v1.5)

One request carries up to `ALX_EMBED_BATCH` chunks. llama-server spreads the
inputs of a request over its parallel slots and computes the slots together,
so `-np` is what makes a batch fast on the GPU; with `-np 1` the inputs of a
request still go one at a time. A setup that suits 500 character chunks:

```bash
llama-server -m nomic-embed-text-v1.5.Q8_0.gguf --embeddings --pooling mean \
  -c 8192 -np 8 -b 2048 -ub 2048 -ngl 99 --port 8081
```

- `-c 8192 -np 8`: eight slots of 1024 tokens; a chunk plus its page title is
  about 150 to 200 tokens.
- `-b 2048 -ub 2048`: an embedding model reads each input in one physical
  batch, so `-ub` must be at least the longest input, and a big `-ub` lets the
  inputs of all eight slots go in one pass.
- On the Historian's job options set `maxConcurrent` to 2 to 4 (the default
  of 2 is fine): each request already holds 64 inputs, so a couple in flight
  keep all eight slots busy. More `-np` with more `maxConcurrent` helps only
  until the GPU is full.

Under Argos put the same flags in the model's `cmd`. Keep the model on
nomic-embed-text-v1.5: another model means every world is embedded again.

## Refresh world and the Knowledge page

GM > Prep > **Knowledge** shows how current everything the assistant knows is:
each source (pages, pictures stored and waiting, last sync), the search index
and story bible (pages read of pages there are), and Minerva's codex links
(codex pages linked to a library page, and ones whose page is gone).

**Refresh world** is one job (`refresh-world`, `features/knowledge/refresh.ts`)
that runs, in order, and shows each step's progress:

1. **Sync sources**: the crawl, sources only (what changed; **Full refresh**
   lists everything again and removes pages a source no longer has).
2. **Store pictures**: every queued portrait and picture in page text,
   downloaded and stored here (`docs/CONNECTORS.md`, "Portraits and pictures in
   page text"). Pictures that failed before get another chance.
3. **Search index and story bible**: one bulk build (above), after any bulk
   build already running for the world.
4. **Minerva's codex links** (`features/minerva/relink.ts`): a codex page whose
   library page was renamed gets its `Library: [[...]]` line fixed; one whose
   page was removed and added again (a new id) is linked again by its title or
   an alias, when exactly one page matches; a codex page with no link is linked
   to a library page of the same name. Ones that cannot be mended are listed,
   never guessed. The home page and calendar index are rewritten.

A step runs even when an earlier one had problems. It is a job: the admin jobs bar
lists it, it can be stopped, a restart starts it again, and one runs per world
at a time (not while a crawl runs). The last run is kept per world.

API (GM): `GET /api/worlds/:w/knowledge`, `POST /api/worlds/:w/knowledge/refresh`
(`{ "full": true }` for a complete listing; 202, or 409 while one runs),
`POST /api/worlds/:w/knowledge/refresh/stop`. MCP: `refresh_world` (GM write key).

Copies with the same text are read once. A page's party, broker and GM copies
are often identical; when one copy's text (its hash) matches another scope's
copy of the same page, the vectors and facts are copied instead of asking the
model again. On a real 825-page world this skipped about 30% of the work.

### Embedding prefixes

Some embeddings models are trained with a prefix that says what a text is.
Set it in the embeddings model's job options (Admin > Models), or with
`ALX_MODEL_EXTRA_OPTIONS`:

```json
{ "docPrefix": "search_document: ", "queryPrefix": "search_query: " }
```

These are the values for nomic-embed-text. `docPrefix` goes before every
stored library chunk and story bible fact, `queryPrefix` before every search.
On an 80-question test over a real world, the top result was right 57.5% of
the time with them and 50% without. The document prefix is part of what the
chunks are recorded as made with, so changing it embeds the world again.
Leave both unset for a model that has no prefixes (most do not).

## Vector store

Chunks go through a small `VectorStore` interface (`features/search/vectorstore.ts`):
`rows(world, scope)`, `replacePage`, `deletePage`, `deleteWorld`, `counts`.
The only backend is SQLite with brute-force cosine in memory. Another backend
could be added behind the same interface; callers pick scopes and check hits
against `pages`, so the permission model does not depend on the store.

## Tests

`librarian/test/memory.test.ts` (scopes, related, bible, immediate deletion
on each change, classified never sent, model down). The leak crawler seeds a
GM-only page, a page shared with jess and then unshared, and a page hidden at
its source, all embedded and extracted first (`security-world.ts`).
