# Models

Alexandria uses eight model jobs (five, plus an optional rerank, an optional listen and an optional shield). In
**Admin → Models** you add **providers** (places models live: Argos, OpenAI,
Ollama, LM Studio, or any OpenAI-compatible server), then each job picks a
provider and a model name, and may name a fallback. Features only reach
models through `librarian/src/core/ai.ts`, so swapping a model never touches
a feature.

## The jobs

Each AI role has a name in the app (Admin → Models shows it next to the job):
**Minerva** is the GM's assistant (`gm`), **Oracle** reads maps (`vision`, map
vision), **Squire** is the players' small helper (`helper`), **Arbiter** ranks
(`rerank`), **Historian** keeps the embeddings (`extra`), **Bard** listens to the
music library (`listen`) and **The Broker**
answers what players ask (`player`). The job ids and `ALX_MODEL_*` variables
keep their old names.

| Job | Used for | Endpoint on the server |
|---|---|---|
| **chat** | GM agent, player Ask, broker answers, session summaries. Also the `/v1/models` and `/v1/chat/completions` passthrough. | `POST {base}/chat/completions` |
| **audit** | The small model: question routing, spoiler checks, second opinions | `POST {base}/chat/completions` |
| **audio** | Speech to text | `POST {base}/audio/transcriptions` |
| **voice** | Text to speech (Speak menu, narration) | `POST {base}/audio/speech` |
| **extra** | Historian. Embeddings for library search and broker matching. Also the `/v1/embeddings` passthrough. | `POST {base}/embeddings` |
| **rerank** | Arbiter. Optional. Reorders the top 20 library search results and the agent's library matches, orders the Squire's recalled moments, and gives broker questions a second look (public part sold, GM-only answers stay secret; `ALX_ARBITER_BROKER_GM/_MARGIN/_PUBLIC/_ANSWER/_MS`). | `POST {base}/rerank` |
| **shield** | Prompt Shield. Optional. A small text classifier that spots prompt injections and jailbreaks in what players type and in world text before an assistant reads it ([PROMPT_SHIELD.md](PROMPT_SHIELD.md)). A CPU is enough. Unset: the Prompt Shield plugin can run its model inside this server. The base URL is the server's root (a trailing `/v1` is dropped). | `POST {base}/predict` (text-embeddings-inference) |
| **listen** | Bard. Optional. The music tagger's listener: a CLAP model in the separate `bard` service ([bard/README.md](../bard/README.md)) turns 10-second music clips and tag words into vectors in one space ([MUSIC_TAGGER.md](MUSIC_TAGGER.md)). Model: `music-speech` (default), `general` (also knows sound effects), `music` or `htsat-unfused`. Never an Argos or chat server. | `POST {base}/clap/audio`, `POST {base}/clap/text` |
| **helper** | Squire. Optional. The players' quick helper: a small second model (4B or less, under about 6 GB) for rules lookups, turn options and sheet summaries. Unset: the Players model, then Chat. See [Squire, the players' quick helper](#squire-the-players-quick-helper-a-small-second-model). | `POST {base}/chat/completions` |
| **vision** (part of chat) | Oracle. Map vision: reads a map picture and says where its rooms are, so the assistant uncovers fog in the right place (`look_at_map`, then `reveal_fog`). Not set: Minerva's model (the GM assistant). Before a picture is sent, the provider's `/models` list is checked: Argos `capabilities.vision`, or an `image` input modality (OpenRouter). A model listed without image input is never sent a map, and the GM is told to attach one that can see (Hy4 Flash, Gemma 3, Qwen VL). Handwriting intake uses the same job to read handwritten pages ([HANDWRITING.md](HANDWRITING.md)); with no model that can see, the pages wait. Pictures sent in a chat go to the chat model when it can see them, and otherwise to this job, which describes them for the chat model ([AGENTS.md](AGENTS.md), section 8). | `POST {base}/chat/completions` with an `image_url` part |
| **alt** | ALT. Optional, and never falls back to another model: unset, no ALT button shows anywhere. The GM's second model, often a fast frontier one (OpenRouter, OpenAI...), for when the local model is slow and you want text now (a shop, a description, names). The **ALT** button beside Send (the docked assistant, its pop-out, the phone's Ask tab and the quick chat; Alt+Enter on the desktop) sends that one request to it with the chat so far (last 12 messages) and the same context block Minerva would get (library matches, the page on screen, the campaign status, the date: GM notes included). It has no tools and changes nothing. The request and answer stay in the chat marked ALT, so Minerva can use the answer next ("add that shop to the library"). A cloud ALT model means those words leave your server; classified text is still refused. Set it in Admin → Models or GM → Setup → Models. | `POST {base}/chat/completions` (streamed) |
| **pick** | Tool picker. Optional, and never falls back to another model. Before an assistant answers, this model reads every tool Alexandria has (about 330, one line each) and names the one to four the message needs ([TOOL_PICKER.md](TOOL_PICKER.md)). Helps small chat models that pick the wrong tool; Gemma 4 26B-A4B picked right 29 of 30 times in the house test. | `POST {base}/chat/completions` |

### Providers

A provider is `{ id, name, kind, baseUrl, apiKey, location }`:

- **kind**: `argos`, `openai`, `ollama`, `lmstudio` or `openai-compatible`.
  It sets the defaults (a bare address gets `/v1`) and little else.
- **Base URL**, ending in `/v1`. Paste it with or without `/v1` for Argos,
  Ollama, LM Studio and OpenAI.
- **API key**, optional, sent as `Authorization: Bearer <key>`. It is stored
  on the server and never sent back: the page shows `••••`, and saving with
  `••••` keeps the stored key. Clear the box to remove it.
- **location**: `local` (your own machines) or `cloud` (a third party).
  OpenAI defaults to cloud; Argos, Ollama and LM Studio to local; an
  "other" provider is guessed from its host (a private address or a
  single-word name is local) and you can change it. Location only matters for
  fallback, below.

### Jobs

Each job is `{ providerId, model, options, fallback? }`:

- **Provider** and **model name** (sent as `model` in every request).
- **Extra options**, a JSON object merged into every request, e.g.
  `{"voice":"af_heart"}` for the voice job.
- **On/off.** Off, or no provider, means "use the server's environment".
- **Fallback**, optional: another provider and model (see below).
- **During a game session**: Keep loaded or Load when needed (see Game
  night below), **Warm up** and the loaded/unloaded status.

A job with nothing saved falls back to the environment:
`ALX_MODEL_<JOB>_URL`, `ALX_MODEL_<JOB>_MODEL`, `ALX_MODEL_<JOB>_KEY`
(`<JOB>` is `CHAT`, `AUDIT`, `AUDIO`, `VOICE`, `EXTRA`, `RERANK`, `LISTEN`, `SHIELD`, or a part
of chat with a model of its own: `GM`, `PLAYER`, `BIBLE`, `HELPER`, `VISION`, `ALT`, `PICK`), then
`MODEL_BASE_URL` (or `OPENAI_BASE_URL`, `LOCAL_LLM_URL`) and `MODEL_API_KEY` (or `OPENAI_API_KEY`). With neither, the job
has no model, and features that need it fall back or stay off. Rerank, listen and
shield are only switched on by `ALX_MODEL_RERANK_URL`, `ALX_MODEL_LISTEN_URL` and
`ALX_MODEL_SHIELD_URL` (not by
`MODEL_BASE_URL`), because not every server has those endpoints.

**Settings from before providers** (a base URL and key on each job) are
turned into providers once, automatically, when the librarian starts: one
provider per distinct base URL (a second one only if two jobs used different
keys for it). Nothing for you to do; the jobs keep working as they were.

**Test** runs a tiny real call: a one-word chat, a half second of silence for
audio, a short phrase for voice, one sentence for embeddings, two short
documents for rerank. It shows ok or the error, the time it took and a short
sample. Save first; Test uses what is saved, and only the main provider
(**Test fallback** tries the fallback).

### Fallback

Give a job a fallback provider and model, and when the main provider cannot
answer, the call is retried once on the fallback. It falls back on:

- no connection, or a timeout;
- a 5xx, including a 503 while the model loads;
- a model that is unloaded or not found (404, or a server that says "no
  models loaded").

It never falls back on a 4xx about the request itself (400, 401, 403, 422,
429): a bad request would fail the same way elsewhere, and a wrong key should
be fixed, not hidden. A streamed chat answer only falls back if it fails
before any text has reached the screen. A request refused because it repeats
classified text is never retried anywhere.

**Local to cloud needs an explicit switch.** If the main provider is `local`
and the fallback is `cloud`, tick **Allow falling back to the cloud** on that
job. Until then the fallback is saved but never used, and the page says so.
Turning it on means world text will leave this server whenever the local
model fails (it is written to the audit log). The classified guard in
`core/ai.ts` screens every attempt, the fallback included, so classified
text still never goes to any model.

**A main model that failed rests for a minute.** After it fails, calls go to
the fallback first, so a server that went away mid-session costs one timeout,
not one per request. After the minute the main model is tried first again, and
its first answer ends the rest.

**The GM is told.** When a job moves to its fallback, has nothing left that
answers, or is back, every GM with a world open gets a `models-health` event,
and a band on every GM page names the role and model, with **Switch model**.
It goes away when the model answers again or the GM picks another one. Test
and Warm up (here and on the GM's page) never set it off.

### The GM's model switcher (GM → Setup → Models)

The GM picks the model behind each AI role (Minerva, Chat, The Broker, Squire,
Audit, Story bible, Historian, Arbiter) and its backup from the table, without
the admin page: **Switch models** on the Table's AI card, or the notice band.
These are the same server-wide settings as this page, so every world uses
them, and each change is in the audit log with the GM's world. Roles that can
follow another one (Minerva, The Broker and Story bible follow Chat; Squire
follows The Broker) have **Same as Chat**. Speech, voice and job options stay
here.

How far a GM may go is the admin's choice, **GMs and models** (`PUT
/api/admin/models/gm-access { level?, cloud?, local? }`):

| level | the GM may |
|---|---|
| `off` | see each role's model and health, and test it |
| `switch` | pick any saved provider and model it lists, for the main model and the backup |
| `setup` (default) | also add a provider (address and key), and let a local role fall back to a cloud one |

Changes come from the GM's own sign-in only, never from an API key or a model
calling the world's tools. Admins always have `setup`.

**Which providers a GM may use.** The same card has two boxes, **Local
providers** and **Cloud providers** (`cloud`, `local`, both on by default).
Turning one off keeps GMs off the admin's providers of that kind. A GM with
`setup` can still add their own provider, local or cloud, with their own key;
it shows as "yours" on the GM page and "Added by <name> (a GM)" in Admin →
Models. Both pages read the same settings, and a change on either one reloads
the other (`models-changed`).

The model picker is always a dropdown: the provider's own list, then the
models the roles already use, then **Another model…** for a name it does not
list. On a phone the page shows one square per role, green when it answers,
amber on its backup, red when down; tapping one opens its card.

**The Historian (embeddings) asks first.** Vectors from two models do not mix,
so a new embeddings model, or a backup that is another model, is refused with
`409 { code: "reindex" }`, on this page and in Admin → Models, until the GM or
admin says yes. Then every world is embedded again in the background: the
search vectors, and the story bible's fact vectors (`revectorFacts`). The story
bible keeps its facts; no page is read again by the chat model. Embedding is
batched and fast (minutes for a large world on a local GPU); search falls back
to keywords until it is done. The first embeddings model ever set needs no
question: every world is read right away in one bulk build per world, with a
progress bar in Admin > Models (docs/MEMORY.md, "Bulk builds", also has the
llama.cpp flags that make it quick). Keep it on `nomic-embed-text-v1.5`; for a
backup, pick the same model on another server.

GM routes (GM only): `GET /api/worlds/:w/models/switch`, `GET .../models/health`,
`POST .../models/switch/discover { providerId }`, `PUT .../models/switch { job,
providerId, model, fallback?, follow?, confirmReindex? }`, `POST
.../models/switch/test { job, which? }`, `POST .../models/switch/providers`. Admin: `GET`/`PUT /api/admin/models/gm-access`.
Source: `features/models/gmswitch.ts`, web `features/models/SwitchPage.tsx`
and `HealthBand.tsx`. Tests: `test/models-gmswitch.test.ts`,
`web/e2e/modelswitch.mjs` (`MODELSWITCH_REAL=1` uses `tencent/hy4-flash` on
OpenRouter as the backup).

### The story bible on a small model

The story bible job (`bible`) is a chat model, not an embedder: it reads each
page into short facts as JSON, and the Historian embeds those. Unset, it uses
the Chat model. Its prompt asks for facts in the caveman voice
([JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman): few words,
names, numbers and every *not*, *never*, *no*, *only* kept), and sends a JSON
schema, so a 0.5 to 2B model can do it.

A small model is known by its name (`qwen3-0.6b`, `lfm-3-1.7b`, `gemma-3-1b`)
or by the job option `{"smallModel": true}`. It then reads a page in pieces of
about 1,800 characters, at most 10 facts a piece, and a fact about a name the
page never says is dropped. Run a small local model with reasoning off
(`--reasoning off`, or the job option `{"reasoning": "off"}`): thinking spends
the token budget before any JSON is written. A changed prompt re-reads every
page in the background once (`PROMPT_VERSION` in `features/bible/extract.ts`).

### Warm up and status

- **Warm up** sends the job's tiny request to the main provider, so an
  unloaded model starts loading before the session does.
- Each job shows whether its model is **loaded** or **unloaded**, read from
  Argos's `GET /v1/models` (other servers show "status unknown"), or that the
  model is not found or the provider is unreachable. **Refresh status**
  asks again.
- Keeping a model loaded during a session is the job's **During a game
  session** choice, handled by Game night below.

### Local or cloud, per job

Every job row has a **Local** / **Cloud** choice and a chip saying which it
is. Picking one filters the provider list to providers of that location
(set on the provider: **Where it runs**). The last provider and model you
saved in each place is remembered per job, so switching back is one click;
a choice you have not saved yet is kept while you flip between the two. A
fallback shows its own location, and the rule is unchanged: a local job with
a cloud fallback only falls back to the cloud when **Allow falling back to
the cloud** is ticked.

### Game night: loading and unloading around a session

Admin → Models → **Game night** is one setting for the whole server (not
per world: the GPUs are shared by every world). A session is live while a
GM records audio, has the session chat open, or has pressed **Start game
night** (rows older than a day are ignored, so a crashed recording cannot
hold models forever).

Each job has a policy:

| Policy | What it does |
| --- | --- |
| **Keep loaded during a session** (`hold`, the default for chat, audit, audio and embeddings) | Loaded when a session starts, held while it runs, unloaded after it once its work is done. Outside a session it is not held: using it loads it and it is unloaded again once idle (see below) |
| **Load when needed** (`ondemand`, voice, rerank and story bible) | Never loaded ahead; the server loads it on use, and it is unloaded once idle while no session is on (see below) |
| **Always loaded** (`always`) | Loaded when the server starts and held at all times, session or not; never unloaded, not even by **Unload all** |

While a session runs, every held model is checked every minute and reloaded
if the server let it go. After the last session ends:

1. A grace period (`graceMinutes`, 10 by default), so a break or a
   restarted recording does not unload anything.
2. Then each model is unloaded once its after-session work is done: nothing
   running or waiting on it, no background job running (session notes from
   the recording, the story bible, embeddings, an import), and no real work
   on it for `idleMinutes` (3 by default). Test and Warm up calls do not
   count as work.
3. At most `maxWaitMinutes` (120 by default) after the grace period, a model
   is unloaded busy or not, so a stuck job cannot hold the GPU all night.
   `0` unloads everything when the grace period ends, the old behaviour.

Outside a session no model is held (except **Always loaded**), but anyone
can still use one: a question (Minerva between sessions, a player's Squire,
Oracle), a search (Historian embeddings, Arbiter rerank), speech to text or
text to speech, an import. The server loads the model for that use, and
Alexandria unloads it again once nothing has used it for
`outsideIdleMinutes` (10 by default). This goes for every role, **Load when
needed** ones too; one used during a session is unloaded this way after it.
A background job still running on it (embeddings, story bible) keeps it, for
at most `maxWaitMinutes`. `0` leaves it to the server's own idle timer, the
old behaviour. A plain OpenAI-compatible server has nothing to unload, so
nothing changes there. If a session starts meanwhile, the session holds it.

The four numbers are under **Game night** in Admin → Models (`PUT
/api/admin/models/lifecycle { graceMinutes, idleMinutes, maxWaitMinutes,
outsideIdleMinutes, policies }`). The GM picks a role's policy on their Models page (`PUT
/api/worlds/:w/models/switch/load { job, policy }`, `switch` level or
higher); it is the same setting. While no session is open, nothing is held
and nobody asked anything, Alexandria sends the model servers nothing. A restart mid-session
re-warms; a restart after one unloads what was left held (but not an
always-loaded model).

What "load", "hold" and "unload" mean depends on the server, found by asking
it once (cached; **Detect again** or pick the type by hand under **Model
servers**):

| Server | Load and hold | Unload |
| --- | --- | --- |
| Argos | a tiny request; Argos keeps the model for its `ttl` (`0` = never unloads), refreshed before a non-zero ttl runs out | `POST /api/models/unload/{model}` |
| llama-swap | a tiny request, repeated just inside the ttl you enter (llama-swap does not report it) | `POST /api/models/unload/{model}` (older builds: `GET /unload`, which unloads everything) |
| Ollama | `keep_alive: -1` | `keep_alive: 0` |
| LM Studio | `POST /api/v1/models/load` when it has it, else a tiny request | `POST /api/v1/models/unload`, else its own idle timer |
| Other OpenAI-compatible (vLLM, llama.cpp, a proxy) | nothing: it cannot be told to keep a model; optional ping every N minutes | nothing |
| Hosted (OpenAI, OpenRouter, any cloud provider) | nothing, never pinged | nothing |

If a server keeps unloading a held model (more than three times in ten
minutes, usually one model at a time on that server), Alexandria stops
reloading it for ten minutes and says so instead of thrashing.

The GM's table page shows a **Models ready** card while a session is live:
`chat ✓ audit ✓ whisper … loading`. **Unload all job models now** unloads
every job model on a server that can, whether or not it was held.

The requests are fixed strings ("Reply with the single word: ready", a
half second of silence, a short test sentence) and body-less management
calls. No world text is sent.

### The VRAM view

Admin → Models → **VRAM** reads each Argos provider's `GET /api/pool` and
`GET /running` and shows:

- the cards: total, used and free GiB (the pool's plan from each model's
  declared `vram`, not live memory);
- the loaded models with their declared VRAM;
- a **budget** for the models the jobs use: the sum of their declared VRAM
  against the free space (plus what they already hold), and a check per job
  model: fits, **no vram declared** (the pool cannot plan for it), **not an
  Argos model name**, **too big** (more than all the cards together) or
  **won't fit with the others** (placed largest first, each model on the
  card with the most room; only a model bigger than one card is split, as
  the pool does).

If the pool router is off, it says so and lists what `/running` reports.

**Copy Argos config** produces YAML to merge into Argos's config so the job
models stay resident. Which one to use depends on Argos's router:

- **Group router** (the default): `ttl: 0` on each model (never unload on
  idle) and an `alexandria` group with `persistent: true`, `swap: false`,
  `exclusive: false` and the models as members, so they all stay loaded and
  no other group can evict them.
- **Pool router:** `ttl: 0` and a `vram:` per model, and the models under
  `routing.router.settings.pool.persistent`, so the pool never evicts them
  for another model.

Merge the `ttl` and `vram` lines into your existing model entries; do not
repeat a model key.

### Rerank

If the rerank job is set, library search and the GM agent's library matches
take the top 20 hits, send the query and each hit's title and snippet to
`POST {base}/rerank` with `{ model, query, documents, top_n }`, and order by
the returned `results[{ index, relevance_score }]`. It has a 300 ms budget:
slower, failing or returning nonsense, the keyword order stands. The
snippets come from the same viewer's copy of each page (a player's search
sends only what a player may read), and the classified guard applies.

### Switching model calls off

The **Model calls** switch at the top of Admin → Models stops every model call
Alexandria makes (every job, the `/v1` gateway, OpenRouter web research), local
or cloud, without stopping the server. Nothing leaves for a model; features
carry on the way they do without one (search by keywords, no assistant
answers), and no fallback model is tried. It is saved, so it stays off after a
restart, and the audit log says who flipped it. `GET /api/admin/model-calls`
gives `{ on }`; `PUT` it with `{ "on": false }` (admin only).
`ALX_MODEL_CALLS=off` starts the server with it off. Argos can block
Alexandria too, but only this switch stops a cloud provider set up here.

### Background model work: during sessions, then one batch

Embeddings and the story bible send model calls when pages change (an edit, a
source sync). So they don't add up cents all day, both run only **during a
session** by default (a recording or the table chat's session is on). What
comes in at other times waits and goes as **one batch**, which stops once it's
done:

- when the session closes (the GM approved its recap, see **Ending a session**);
- once a day, at 04:00 server time by default;
- when the Game Master presses **Update now** (World settings → Background
  model work), or runs **Refresh world** on the Knowledge page.

A batch only sends what waits; with nothing waiting it makes no call. Searches
and questions still embed their own words when asked.

**Small model for a quiet night.** Give the job **Story bible, quiet night** a
small model (Admin → Models, or `ALX_MODEL_NIGHT_URL` and
`ALX_MODEL_NIGHT_MODEL`). The daily batch then reads the story bible with it
when at most `modelsBigAt` pages changed, so the big story bible model is not
loaded for a small edit. More pages than that, the after-session batch and
**Update now** use the Story bible model. With no quiet night model, every batch
uses the Story bible model.

| World setting | Values | Default |
|---|---|---|
| `embedRuns` | `session`, `always` (the old behaviour: whenever pages wait), `off` (never by itself, not in batches either) | `session` |
| `bibleRuns` | the same, for the story bible | `session` |
| `modelsDaily` | `"HH:MM"` (24-hour, server time) or `"off"` | `"04:00"` |
| `modelsBigAt` | changed pages the quiet night model may still read | `40` |

`GET /api/worlds/:w/search/schedule` (GM) shows the settings, what waits, and
the last batch. `POST /api/worlds/:w/search/catch-up` sends what waits now.

### Ending a session

A session ends in two steps. When the table chat ends and the last recording
stops, the world is **ending**: the game is over for the players, but the
after-session work waits. The model drafts the recap right away (titled after
the table chat's session), and the GM's Table and Prep → Recaps show a **The
session is ending** card. The session finishes when the GM approves the recap:
**Edit the recap**, then **Approve without publishing** or **Publish** on the
draft, or **Approve the recap as is** on the card to take the model's version
unchanged. Approving does not share it: right after, a card offers **Share with players** (Recaps,
the Table and Session wrap-up). It publishes the recap after the usual leak check.

Then the after-session work runs, once:

- the session cache is saved for every shelf (Minerva and each Squire);
- the after-session batch (embeddings, story bible) sends what waited;
- each player's Squire notebook gets its search vectors.

A session where nothing happened (no chat or roll, nothing heard, no fight, no
player doing anything, no coin, loot, travel or time passing) makes no recap
and changes nothing: a recap that was waiting keeps waiting.

While a recap waits, no other session or recording starts. **Start session**
offers **Carry on as part 2** (then part 3, and so on) instead: one press goes
on with the same session, and its recap is drafted again over all its parts.
To start a new session, approve the recap first. Every earlier draft stays on
Recaps, so you can pick one: approving any draft about that session finishes
it, and approving an older session's draft leaves the waiting one alone.

The draft is there at once, built from the recorded data, and the model writes
into it in the background. Recaps shows what the model is doing and for how
long, with **Stop the model**; you can edit, approve or publish meanwhile, and
text you saved is never replaced (the model's then only joins the versions).
When the model fails or runs out of time, the draft says why and offers **Ask
the model again**. The limit is 5 minutes for the summary or a revision and 2
for the date change, waiting for a busy model included; a longer `timeoutMs` on
the chat job raises it, and `ALX_RECAP_TIMEOUT_MS` sets it for all three.
**Draft a summary** tells you when a draft of the same session already waits.
API (GM): `POST /sessionlog/drafts` with `background: true` returns at once,
`POST /sessionlog/drafts/:id/stop`, `POST /sessionlog/drafts/:id/write`; a draft
has `writing` and `modelError`.

**Add a note** on the card (or Prep → **Session wrap-up**, opened with
**Open**) leaves a note for the next sessions: for Minerva, for every player,
or for one player. It goes into the session cache (that shelf, or each
player's Squire shelf), so the assistants read it from the next session on. A
note leaves after two sessions nobody used it; **Always (world note)** keeps
it. The wrap-up page also shows the recap, the table chat, the recording, the
day-by-day log and links to them. API (GM): `GET /sessionlog/wrapup`, `POST
/sessionlog/wrapup/notes` (`text`, `title`, `for`: `gm` | `players` | account
id, `keep`), `PUT` / `DELETE /sessionlog/wrapup/notes?key=`, `POST
/sessionlog/wrapup/notes/check` (the model reads the newest recap and marks
notes it settled or changed; nothing is removed). Each note shows when the
assistant last used it, as the Session cache page does. Tools `session_wrapup`,
`add_next_session_note`. The daily batch still runs while a session is ending.

| World setting | Values | Default |
|---|---|---|
| `recapClosesSession` | `true` (wait for the recap), `false` (finish as soon as the session ends, the old behaviour) | `true` |

World settings → Ending a session has the switch. API (GM): `GET
/api/worlds/:w/sessionlog/closing` (`ending`, `since`, `live`,
`waitsForRecap`, `draftId`, `drafting`, `waiting`: `title` and `nextPart`), `POST /sessionlog/drafts/:id/approve`,
`POST /sessionlog/closing/close` (approve the drafted recap as is). `POST /sessionchat/sessions/start` and `POST
/audio/sessions` answer 409 with `code: recap-waiting` while a recap waits; send `continue: true` to carry on. Assistant tools: `approve_session_recap`,
`session_closing_state`. Server features listen for the `session-closed` hub
event; `session-end` still fires when the table chat ends (house rule
triggers).

### Admin API

All admin only (others get 403).

- `GET /api/admin/models` lists `{ jobs, providers }`, never with a key.
- `PUT /api/admin/models` with `{ "jobs": { "chat": { "providerId", "model", "options", "enabled", "gameNight", "fallback": { "providerId", "model", "options", "allowCloud" } } } }`
  (`"fallback": null` removes it). Only the jobs and fields you send change.
  The older `{ "baseUrl", "apiKey" }` shape still works: it finds or makes a
  provider for that URL.
- `POST /api/admin/models/providers`, and `PUT` / `DELETE
  /api/admin/models/providers/:id`. A provider a job uses cannot be deleted.
- `POST /api/admin/models/discover` with `{ "providerId" }` or
  `{ "kind": "argos", "baseUrl", "apiKey" }`: the provider's models, a
  suggested model per job with the reason (or why it is left unset) and
  Argos's voices.
- `GET /api/admin/models/status`: loaded or unloaded per job, from Argos.
- `GET /api/admin/models/lifecycle`: `phase` (`off`, `warming`, `ready`,
  `releasing`), `live` and `reasons`, `graceUntil`, `holds` (per held model:
  jobs, backend, state), `policies` per job, `lastRelease` and per provider
  the detected `backend` with what it can do. `PUT` it with
  `{ "graceMinutes", "policies": { "chat": "hold" | "ondemand" } }`.
- `POST /api/admin/models/game-night/start` and `/game-night/end`
  (`{ "now": true }` skips the grace period).
- `POST /api/admin/models/providers/:id/detect` probes the server type
  again; `PUT /api/admin/models/providers/:id` with `{ "backend", "ttl",
  "pingMinutes" }` overrides it.
- `POST /api/admin/models/unload-all` (returns `results` per model).
- `GET /api/admin/models/vram`: per Argos provider, `pool`, `running`,
  `budget`, `jobModels` and the `config` snippets for both routers.
- `GET /api/worlds/:world/models/ready` (GM only): the warm state for the
  table page card.
- Each job in `GET /api/admin/models` has `location` and `lastChoice`
  (`{ local, cloud }`, each `{ providerId, model }` or `null`).
- `GET /api/admin/models/providers/:id/voices?model=`: preset voices.
- `POST /api/admin/models/:job/test` (`?which=fallback`) and
  `POST /api/admin/models/:job/warm` return `{ ok, job, ms, sample }` or
  `{ ok: false, error }`.

- `POST /api/admin/models/voices` `{ providerId?, model?, options? }`: the voice
  list for a provider and model picked on the page (saved or not), as
  `{ voices: [{ id, name }], from, current, note? }`.
- `POST /api/admin/models/voice-test` `{ providerId?, model?, voice?, text }`:
  the test phrase (300 characters at most) as audio.

### Voice providers and voice lists

The Voice job's card has a **Default voice** dropdown and a test phrase with
**Hear it**. The dropdown writes `voice` into the job's options. The list comes
from whatever runs the voice model (`features/models/voices.ts`, cached ten
minutes, cleared on save):

| Provider | How it speaks | Where the voices come from |
|---|---|---|
| Kokoro-FastAPI, Argos, any self-hosted OpenAI-style server | `POST {base}/audio/speech` | `GET {base}/audio/voices` |
| OpenAI (`gpt-4o-mini-tts`, `tts-1`) | `POST {base}/audio/speech` | OpenAI's built-in voices (alloy ... marin, cedar) |
| OpenRouter (`https://openrouter.ai/api/v1`) | `POST {base}/audio/speech` | `GET {base}/audio/speech/models/{model}` |
| ElevenLabs (`https://api.elevenlabs.io/v1`) | `POST /v1/text-to-speech/{voice_id}`, key in `xi-api-key` | `GET /v2/voices` (your voice library) |
| Anything else | `POST {base}/audio/speech` | no list: type the voice name its docs give |

The GM can pick the default voice too: GM → Setup → Models → Voice, with the
same dropdown and test phrase (`GET/PUT /api/worlds/:world/models/switch/voice`,
`POST .../switch/voice/test`). Saving needs the admin's GM access level
`switch` or `setup`; listing and hearing a voice are open to any GM; players
get 403. Only the voice changes: the provider and model stay in Admin → Models.
A voice model set only in the environment can't be changed there.

ElevenLabs needs a voice picked (it has no default); its model name is the
ElevenLabs model id (e.g. `eleven_flash_v2_5`, default
`eleven_multilingual_v2`). Every player can pick their own Squire's voice from
the same list (Ask, Your Squire); the default voice is used otherwise.

The voice feature can ask for voice names with `listVoiceNames(deps)` from
`features/models/index.ts` (the same list, ids only).

## Argos (one link for everything)

Argos is a model gateway that serves every job from one address and routes
each request by model name:

| Job | Argos endpoint |
|---|---|
| chat, audit | `/v1/chat/completions` |
| extra | `/v1/embeddings` |
| audio (speech to text, e.g. whisper) | `/v1/audio/transcriptions` |
| voice (text to speech, e.g. Kokoro) | `/v1/audio/speech`, voices at `/v1/audio/voices` |
| rerank | `/v1/rerank` |

In **Admin → Models**, use the **Argos** card at the top:

1. Paste the address, with or without `/v1` (`http://argos:8080`), and the
   API key if Argos has `apiKeys` set (it is sent as a Bearer token; Argos is
   open when none are set).
2. Press **Discover**. Alexandria reads `GET /v1/models`, which tells it each
   model's `status` (loaded or unloaded), input and output modalities,
   capabilities (tools, vision, reranker) and context length, and shows them
   in a table. It suggests a model per job:

   | Job | Picked when |
   |---|---|
   | voice | the model's output is audio |
   | audio | audio in and text out (and it does not call tools, or is named like whisper) |
   | rerank | the reranker capability, or "rerank" in its name |
   | chat | text in and out **with tools**; several: the loaded one with the largest context |
   | audit | named like an auditor or classifier, else the smallest text model (by the size in its name, then context) that is not the chat model |
   | extra | "embed" in its name or description |

   When the metadata does not make the answer clear (no model says it can
   call tools, two text models and nothing to tell their size apart, no
   reranker listed), the job is left unset and the page says why. You choose
   it yourself.
3. **Save provider**. The suggestions are assigned to the jobs that have no
   provider yet.

The provider card links to the Argos web page (the address without `/v1`),
and **Discover models** on it asks again after you change Argos's config. The
job page shows each model as loaded or unloaded, and **Warm up** loads it
before the session starts.

To set it from the environment instead, see
`deploy/examples/argos.override.yml`.

**Argos's scheduler.** Every call to a local server sends `X-Argos-App:
Alexandria`, so Argos shows Alexandria's usage and applies its rules to it
alone. The priority Alexandria already gives each call goes along too:
background work (priority 0: embeddings, the story bible, summaries, rules
checks, Minerva's suggestions, batches) sends `X-Argos-Priority: low`, so
Argos never unloads another app's model for it and it waits for room instead.
The GM and the live transcript (priority 2 and 3) send `high`, which Argos
only honours when Alexandria's Argos key has scheduler access `control`
(Settings → Security in Argos); otherwise Argos drops it. Players' calls send
no priority. Cloud providers get none of these headers. See Argos's
[apps and the scheduler](https://github.com/Wizard815/argos/blob/main/docs/kb/guides/routing/apps-and-the-scheduler.md).

## Mixing local and cloud

Providers are independent, so a job can use any of them. Typical mixes:

- **Everything on Argos.** One provider, six jobs.
- **Local audio, frontier chat.** Whisper and Kokoro on Argos (the table's
  audio never leaves home), chat on OpenAI or another frontier provider
  (`cloud`). Chat sends the GM's questions and the library text it needs to a
  third party, so check what that provider keeps.
- **Local with a cloud safety net.** Chat on Argos, fallback to a cloud
  model. Tick **Allow falling back to the cloud** only if you are happy for
  world text to go there when your local model is down. Without the switch
  the job simply stops answering until Argos is back.
- **Two local boxes.** Fallback from one local provider to another needs no
  switch.

Whatever the mix, classified text is never sent to any model, cloud or
local, main or fallback: `core/ai.ts` refuses the request before it leaves.

## Squire, the players' quick helper (a small second model)

**Where players find it.** A **Squire** button (a wizard's hat, with the
Squire's name on wide screens) sits in the dock on every player page. On a
phone it stays out while the rest of the dock folds, so it is always one tap
away. It opens the Squire card above the dock; the same card is still on the
Ask page under the Squire tab. A hand-off from the dock opens the Ask page with
the question waiting in the right box.

Each player can name their Squire and give it a personality trait (the
*Edit* button on the Squire card; `PUT /api/worlds/:w/helper/squire
{ name, trait }`, up to 40 and 200 characters). The Squire answers in that
personality. The trait changes only how it sounds: one that is blank, tries to
change what it may say (ignore the rules, reveal secrets), would make answers
unusable (only emojis, another language) or is unkind is not used, the card
says why, and the Squire answers in its plain voice.

The card has two rows of buttons and a box for a quick question:

- **Instant lookups, no model:** **HP**, **Pack**, **Coin**, **Slots**,
  **Spells** and **Stats**. A script reads them straight from the player's
  own sheet, items and coin (`librarian/src/features/playerhelp/scripts.ts`),
  so they are instant, free, and never wrong about a number: HP, temporary HP,
  conditions and hit dice; items with notes, items waiting for the GM and
  coin; spell slots (the slot counters the player ticks, else the imported
  ones), or mana instead in a world with mana, limited uses and counters;
  known spells by level with spell DC and attack (with mana on: each spell's
  mana cost; imported D&D Beyond spells the codex does not have are only
  counted, not listed as theirs, and the card offers **Import** into the codex
  under the GM's rules for player imports; each
  name links to its Compendium entry when the player may read one there, and
  a link opens the codex); AC, speed, initiative,
  passives, the Stats module and ability scores. A typed question that is
  only a lookup ("what's in my pack?", "spell slots left?", "how much HP?")
  runs the same script. A script never reads another player's rows, an
  item's GM note or the *From the GM* module. When the sheet has nothing for
  it, the card says so ("No HP on your sheet yet") instead of letting a model
  guess; only when the player keeps notes on that topic in a text or
  checklist module (titled "Spell slots", say) does the small model read
  them. The lookups work even with no Squire model set up.
- **The small model:** **My turn**, **Sum up my sheet**, **What next?**,
  **Story so far** and any other question. These run the **helper** job,
  meant for a small model on its own llama.cpp server next to the main chat
  model, and show only when one is set up.

**The caveman voice.** The Squire answers terse, in the style of the
[caveman](https://github.com/JuliusBrussee/caveman) skill (Apache-2.0):
answer first, no greeting or recap, short words, one idea a sentence, and
never a dropped "not" or number. The rules are adapted, not copied, into
`CAVEMAN` in `quick.ts`. The player's name and personality still show in
every answer; the system prompt puts the voice last and every request ends
with a one-line reminder of it, because small models keep what they read
last. In our Bonsai 2 9B runs (`web/e2e/squire-real.mjs`, same questions on the
old and new prompt) the answers came out roughly half as long, and the
personalities showed where they had not before.

How it works (`librarian/src/features/playerhelp/quick.ts`):

- **No conversation.** Every tap starts fresh: one system prompt and one short
  brief, rebuilt from what this player may see. That is their character, HP
  and conditions (the player sheet, or their own line in the combat tracker),
  their items, the combat as they see it, tonight's party summary and the
  last six lines the table heard, their goals and journal, two rules passages
  from the world's module and three library chunks shared with the party.
  GM-only text never goes in, and every section passes the classified guard
  first. The brief is about 1,000 to 2,000 characters, so a 4K context per
  slot is plenty and the slots are reused call after call.
- **What they can do.** For My turn, What next? and a sheet summary the brief
  also lists the character's class and level, ability scores with modifiers,
  mana, weapons they carry (with damage and properties from the module's
  item cards), class features up to their level, known spells, and sheet
  modules about abilities, attacks or spells. My turn answers only from that
  list.
- **Story so far** (`recap`) sums up the last four published session logs,
  the chronicle arcs players can see, the player's goals and journal, goals
  the GM gave them and broker answers they bought. Nothing unpublished or
  GM-only goes in, and the model is told to say "not known yet" instead of
  filling a gap.
- **Narrow jobs.** `rules`, `turn`, `sheet`, `suggest`, `recap` and short
  `ask` questions. It changes nothing and has no tools.
- **Hand-offs.** Who, why, history and rumour questions go to the **broker**
  without asking the small model, because small models invent names there.
  Writing, changes ("add a potion to my pack") and questions over 400
  characters go to the **Squire's full chat**, the player assistant on the main
  model with tools. The model can also hand off by replying
  `HANDOFF broker:` or `HANDOFF helper:`. If it is down or slow, the question
  goes to the Squire's full chat. A hand-off puts the question in that chat's box
  for the player to send.
- **The broker, in the background.** When a question goes to the broker, or
  the answer says the character does not know, the card offers **Ask the
  broker** right there: it gets the usual quote, the player pays (or not),
  and the answer arrives on the Broker page. **Talk to the broker instead**
  opens the broker chat with the question in its box.
- **Made-up names are dropped.** A line that names two or more capitalised
  words the brief never mentions (a "Silas Blackwood" behind the council) is
  removed. If nothing is left, the question goes to the broker.
- One question at a time per player. A second tap while one is running gets
  a 429.

Real-model tests (`web/e2e/quickhelp.mjs` with `QUICK_HELPER_URL`, and
`web/e2e/tablenight.mjs`) use Bonsai 2 9B on OpenRouter
(`prism-ml/ternary-bonsai-2-9b`) for this job; the agentic jobs there use
`tencent/hy4-flash`.

Turn it off for a world with the setting `quickHelper: false`. The GM can see
exactly what a player's helper is given at
`GET /api/worlds/:w/helper/quick/brief?task=sheet&account=<player id>`.

### Setting it up

Admin → Models → **Squire (small player helper)**: a provider pointing at the
small server, and its model name. Or use the environment:
`ALX_MODEL_HELPER_URL`, `ALX_MODEL_HELPER_MODEL`, `ALX_MODEL_HELPER_KEY`,
`ALX_MODEL_HELPER_OPTIONS`. Extra options that fit a small non-thinking model:

```json
{ "contextTokens": 4096, "reasoningModel": false, "maxConcurrent": 4 }
```

`contextTokens` sizes the brief (4096 gives about 10,000 characters of room,
far more than it uses). `reasoningModel: false` sends the 400-token answer
limit as it is, instead of the 2,000-token floor that thinking models need.
`maxConcurrent` should match the server's `-np`.

A llama-server for it, on the gfx906 ROCm fork (`Wizard815/mx-llama.cpp-Rocm10`):

```bash
llama-server -m Ternary-Bonsai-2-9B-Q2_0.gguf --port 8081 \
  -ngl 99 -fa on -c 16384 -np 4 --jinja --reasoning off \
  --temp 0.7 --top-p 0.8 --top-k 20 --min-p 0 --presence-penalty 1.5
```

`-c 16384 -np 4` gives four players a 4K slot each. `--reasoning off` stops
Qwen-family models from thinking (the quick helper wants short answers). The
sampling values are Bonsai's own non-thinking settings. For another model,
use what its card recommends.

### Which model

Anything about 4B or less, or a ternary model, with a file of 6 GB at most:

| Model | File | Notes |
|---|---|---|
| `prism-ml/Ternary-Bonsai-2-9B-gguf`, the **Q2_0** file | 2.56 GB | 9B Qwen3.5 with ternary weights. The best answers in our runs. On the fork use the `Q2_0` file: `PQ2_0` and `PTQ1_0` need PrismML's own llama.cpp, and the fork rejects them as unknown types. |
| Ministral 3B | about 2–3 GB at Q4–Q6 | Fast and well-formatted. Pads turn options with things the character may not have. |
| Llama 3.2 3B Instruct | about 2–3 GB at Q4–Q6 | Good rules answers. |
| Qwen3 4B / 1.7B | about 1–3 GB | Run with `--reasoning off`. |
| Gemma 3 4B | about 3 GB at Q4 | Weakest in our runs: stray words at the start of answers, one empty reply. |

**Ternary GGUFs on the gfx906 fork.** The fork has the `Q2_0` type with HIP
kernels (dequantize, mat-vec and the MMQ tiles for GCN), and the
`prism.hadamard` runtime that the Bonsai weights need (the rotation folded
into them is undone on the activations by a plain matmul). Without that
runtime the output is silent garbage. We loaded
`Ternary-Bonsai-2-9B-Q2_0.gguf` on a CPU build of the fork and got coherent
answers. It was not run on a gfx906 card. The MTP and DFlash drafter files
are for PrismML's fork. Bonsai is a hybrid model (3 linear-attention layers
to 1 full-attention), so llama.cpp cannot roll part of a prompt back; the log
says `refusing rollback`. That is harmless here, because every quick-helper
call is a fresh prompt anyway.

Real-model run (Nov 2026; 8 player questions against a small world with a
fight on; OpenRouter, about $0.0003 per model): Bonsai 2 9B, Ministral 3B
and Llama 3.2 3B gave correct Dodge and Hide rules from the module passages,
sensible turn options and a correct sheet summary. Before the who/why rule,
Gemma 3 4B answered "who secretly controls the council" with a merchant it
made up; now that question goes to the broker before any model sees it.
Qwen3 was not in this run. Every model sometimes
invented details in "What next?" (a chest, a goal to escape a warehouse).
Treat it as ideas for the player, not facts.

### The Squire watches the table (player Active mode, no model)

A player can tick **<Squire> watches the table for me** in the Squire panel (dock button). While a session records,
each settled transcript line is read once by plain rules (`features/playerhelp/watch.ts`, no model call) for every
player who turned it on, and their Squire nudges only them (event `squire-nudge`, a badge on the dock button):

- **Rolls:** the GM calls for initiative, a save or a check (for everyone, or naming their character): their bonus
  from their own sheet, with where it comes from.
- **HP and conditions:** the GM says their character takes damage, is healed or becomes poisoned, prone...; or they
  say "I take 4 damage" / "I'm down to 18 hit points": a change to their sheet, with the HP before and after.
- **Coin:** the GM gives their character coin, or "each" of the party; or they say "I take the twelve silver": an
  entry in their purse.
- **Names:** a page title they may open is said: its first line and their own notebook notes that name it. Once per
  name per session, at most one every 30 seconds.

Changes are proposals: **Approve** sends them through the player's own routes (sheet vitals, `/live/ledger`, where
"player changes need approval" still applies), **✕** dismisses. Nudges last 20 minutes. Never read: GM-only lines,
GM-only or classified pages, a line naming only another player's character, a what-if or a price ("If Aiko takes 7",
"costs 50 gold"). A room mic counts as the GM only when Active mode is told so; until then the player's
panel, the GM's Table (while recording) and the pre-flight say that the GM's voice is not known, with *It's my own mic*
to fix it. The GM turns it off for the world with
the `squireWatch` setting. API: `GET /helper/watch`, `PUT /helper/watch {on}`, `POST /helper/watch/:id {status}`.

On the 2-hour BloodEarth test transcript it made, per player, 8-9 roll nudges, 1-5 HP changes, 1 coin entry and 37
name lines.

### The Squire notebook (a small wiki per player)

The Squire keeps what a player tells it to: short **notes** (a debt, a reminder, how they like answers) and titled
**pages** in folders ("Plans", "People/Saltmarsh"). It saves them itself with `squire_remember` (no approval: the
player's own memory, not a fact about the world); `squire_search`, `squire_read` and `squire_forget` find, open and
drop entries. Only that player and the GM read a notebook; the GM's view (Players → Squire notebooks) is read only. Minerva reads them for the GM too, with the read-only `player_notebook` tool: one player by character name, or a search across every player ("what are they planning?"). She never writes or deletes there.
Players browse and edit theirs on **Squire notebook** (My character), laid out like the library, and the Squire's
settings card links to it.

The quick answers (the brief's "Your notes for them") and the full chat (its context block) both get the entries that
match the question, so a new chat still knows. Matching is by words and, with an embeddings model (the `extra` job),
by meaning through hidden vectors (`squire_vectors`, machine data nobody browses). Those follow the batch rule: an
entry saved during a game session is embedded right away; otherwise it waits for the session's end (or a catch-up
batch, `embedSquireWaiting`). API: `GET/POST /helper/notes`, `GET /helper/notes/search?q=`, `GET/PUT/DELETE
/helper/notes/:id`. Real-model check: `web/e2e/notebook-real.mjs` (NOTEBOOK_REAL=1).

### Turn help in a fight (both assistants, 1.5.3)

Part of assistant mode, for both assistants; switches on GM → Active mode → Turn help.

- **Minerva, creature turns** (job `gm`; world setting `creatureTurns`: `off`, `suggest` by default, or `auto`). When
  the combat tracker reaches a creature the GM runs, a real d100 (never the model) picks its temper for the turn:
  aggressive, cautious, cunning or wild, weighted by its stat block (Pack Tactics leans cunning, Rampage aggressive, a
  beast wild) and its health. The model then picks the action, a target among its foes and the movement, from the
  stat block (the page saved with it, else the rules modules), HP, conditions, the other combatants and the last
  transcript lines. Attack, damage and save dice are rolled by the server. The card has Approve (damage through the
  combatant PATCH, a condition), Reroll and Dismiss; `auto` applies it with an undo and logs it, but an effect that
  waits on a save always asks. The agent tool `creature_turn` answers "what does the goblin do?". API: `GET
  /active/turn?combatant=`, `POST /active/turn`, `POST /active/log/:id/reroll`.
- **The Squire, your turn** (job `helper`; world setting `squireTurnHelp`, on by default, needs `quickHelper`). On a
  player character's turn, that player alone gets 2 or 3 options in their Squire panel, in its name, personality and
  caveman voice, from their own sheet and the fight as players see it (no hidden foes, no GM asides). An option that
  names a sheet attack, spell, potion or check carries a roll for the shared roll prompt (`ui/DiceRoll.tsx`). API:
  `GET/POST /helper/turn`, `POST /helper/turn/roll`.

Each is one small call: one round, no tools, no thinking, at the GM's priority (2) or a player's (1), and only while
combat runs in a live session (`worldInSession`). Otherwise, with no model set, or when the reply is not usable, the
rules pick from the stat block's actions (Minerva) or scripted options come from the sheet (the Squire). Real check
(Dec 2026, OpenRouter): `tencent/hy4-flash` for a creature turn 0.7-1.8 s, about 55 output tokens, $0.00004; the
Squire on `prism-ml/ternary-bonsai-2-9b` 0.9-1.2 s, about 60 tokens, $0.00008. Given one list of combatants, hy4-flash
once sent a goblin after its own wounded ally, so foes and allies are listed apart and a target must be a foe.

## Recommended local models (64 GB of VRAM)

Pick current versions when you build; these are size classes, not pins.

| Job | Size class | Examples | About |
|---|---|---|---|
| chat | 27–32B, 4–6 bit | Qwen3 32B, Gemma 3 27B, or a 30B mixture-of-experts model for speed | 20–26 GB plus context |
| audit | 3–4B | Qwen3 4B, Gemma 3 4B | 3–5 GB |
| audio | Whisper large-v3 class | faster-whisper or whisper.cpp with large-v3-turbo | 3–6 GB |
| voice | Small | Kokoro-82M | under 1 GB |
| extra | Small | bge-m3 or similar | 1–2 GB |
| helper (optional) | ≤4B, or ternary 9B | Ternary Bonsai 2 9B (Q2_0), Ministral 3B, Llama 3.2 3B | 2–6 GB |

That is about 30–40 GB loaded together. The rest is for the chat model's
context (long transcripts need it) and a larger model later.

### Running everything locally on 64 GB

A plan for one box with 64 GB of VRAM (for example two 32 GB cards). The
sizes are estimates: check your own model files, quant and context, and set
Argos's `vram` from what you measure.

| Job | Suggested | Approx. VRAM |
|---|---|---|
| Chat | A ~30B mixture-of-experts model (about 3B active) at Q4_K_M, 32k context, 4 parallel slots | 22–26 GB |
| Audit (decision) | A 3–4B instruct model at Q8, 8k context | ~5 GB |
| Speech to text | Whisper large-v3-turbo (faster-whisper int8), one instance handling 5 live mics at 5 s chunks | 3–4 GB |
| Text to speech | Kokoro-82M | under 1 GB |
| Embeddings | bge-m3 class | ~1.5 GB |
| Rerank | bge-reranker-v2-m3 class | ~1.5 GB |
| Total | | about 34–39 GB, leaving ~25 GB free |

Why these choices:

- **MoE over dense for chat.** A dense 32B model reads all 32B weights for
  every token, so it is about 3× slower per token than a mixture-of-experts
  model that activates about 3B of its 30B, and it needs more KV cache (the
  attention memory that grows with context and parallel slots). The MoE
  still holds all its weights in VRAM, which is why it is 22–26 GB and not 3.
- **The 2 GB reserve.** Argos's pool keeps `reserveGiB` (default 2 GiB per
  card) free for KV cache growth, compute buffers and other processes, so a
  32 GB card plans with about 30. Do not plan to fill a card.
- **On 2 × 32 GB,** put chat on one card and everything else on the other.
  The chat model gets a whole card's compute and bandwidth, and the small
  models (about 12 GB together) never compete with it. The pool router does
  this by itself when the sizes are declared; with the group router, pin each
  model's card with `HIP_VISIBLE_DEVICES` or `CUDA_VISIBLE_DEVICES` in its
  `env`.
- **The ~25 GB left over** can go to a longer context (chat memory grows with
  it), a bigger quant of the chat model (Q6 instead of Q4_K_M), or a vision
  model for maps and handouts.
- **What a reranker is.** Search first finds candidates cheaply (keywords,
  embeddings). A reranker is a relevance scorer: it reads the question and
  each candidate together and scores how well the candidate answers it, then
  the list is reordered by score. Cloudflare's bge-reranker, Jina Reranker
  and Cohere Rerank are hosted ones; bge-reranker-v2-m3 is a common local
  one. It is optional: without it search keeps its keyword order.
- **Why audit is a small chat model, not a reranker.** The audit job decides
  things in words: whether a question is about a secret, where a question
  should be routed, whether an answer spoils the plot. That needs a model
  that can follow an instruction and answer in JSON, which a reranker (it
  only returns a score per document) cannot do. Keep it small so the check
  is fast.
- **Arbiter checks session recaps for secrets.** Is this recap line saying
  what a GM-only note says? That is a score, not a decision in words, so when
  Arbiter is set it is the recap leak judge and the audit model is not asked.
  A reranker scores "same subject", not "says the secret", so the check first
  drops GM sentences the players already know (a GM page also describes what
  the party has seen), writes each secret so it stands alone ("He owes" on
  Lord Ardent's page becomes "Lord Ardent owes"), scores each recap line both
  ways against each secret, against the secret with its name swapped for the
  description the players know, and against just its rare words, and takes
  away what the line scores against what players know of the same person. A
  line left at 0.17 or more is flagged for the GM, with the note it matched.
  Tested with bge-reranker-v2-m3 on four test worlds, 66 recap lines (reworded
  leaks with no names, subtle hints, lines about the same people that leak
  nothing): every line right. It makes many small rerank calls (about
  secrets x lines x 3), so it wants the reranker on a GPU; on a CPU it can take
  minutes. Settings: `ALX_LEAK_JUDGE` `auto` (Arbiter, else the audit model;
  also the audit model when Arbiter did not finish in time), `arbiter`,
  `audit` or `both`; `ALX_ARBITER_LEAK_SCORE` (0.17);
  `ALX_ARBITER_KNOWN_SCORE` (0.25, how close a party sentence must be for a
  secret to count as known); `ALX_ARBITER_LEAK_NOTES` (64 GM sentences at
  most); `ALX_ARBITER_PUBLIC` (48 party sentences); `ALX_ARBITER_LEAK_MS`
  (60000). llama.cpp's `/rerank` returns raw scores; they are turned into 0
  to 1 for you. A different reranker may need its own cut: try it on your own
  server with `librarian/scripts/arbiter-leak-real.ts`.
- **What players ask needs no leak judge model.** Their models are only
  given what that player may read (Arbiter just puts those search hits in
  order), so a secret is never in front of them. On top of that, a player
  chat reply goes out one sentence at a time through the 8-word check
  against GM-only text, and a Broker answer is checked for GM-only lines and
  names before it is sent. Both are word checks: instant, no model.

Leave those jobs on **Keep loaded** (Game night above), press **Copy Argos
config**, and Argos keeps all of this resident for the whole session.

## Pointing each job at a server

- **Argos or llama-server** (chat, audit, extra). Base URL
  `http://<host>:8080/v1`. llama-server serves one model per process, so
  run a second one on another port for audit and a third with `--embedding`
  for extra. The model name is usually ignored; put something readable.
  Example override: `deploy/examples/argos.override.yml`.
- **A whisper server** (audio). faster-whisper-server, whisper.cpp's server
  or similar, on `http://<host>:8000/v1`. The model name is the model it
  loads (e.g. `Systran/faster-whisper-large-v3`). Alexandria asks for
  `verbose_json` with word timestamps. Example:
  `deploy/examples/whisper.override.yml`.
- **Kokoro** (voice). A Kokoro server exposing `/v1/audio/speech`, e.g.
  `http://<host>:8880/v1`, model `kokoro`, options `{"voice":"af_heart"}`.
  Example: `deploy/examples/kokoro.override.yml`.
- **Ollama.** `http://<host>:11434/v1` for chat, audit and extra, model
  names as in `ollama list`. Ollama has no speech endpoints. Example:
  `deploy/examples/ollama.override.yml`.
- **A cloud endpoint.** Its `/v1` URL, the model name and the API key.
  Remember that anything sent to chat leaves your server. Players' questions
  never include GM-only text, but check what a provider keeps before you
  point the GM agent at one.

Inside Docker, use the service name (`http://whisper:8000/v1`) when the
server is in the same Compose project, and `host.docker.internal` (see
`argos.override.yml`) for the machine running Docker.

## OpenAI and compatible servers

Every chat call goes through `librarian/src/core/ai.ts`, which speaks the
OpenAI Chat Completions API and adapts to the server behind the URL. It
streams replies, sends `tools` with `tool_choice` and `parallel_tool_calls`,
asks for JSON with `response_format`, and gives clear errors: a wrong key
(401), a wrong model name (404), a rate limit (429, retried twice after
`Retry-After`) and a server that does not answer (a timeout).

### Job options

Put these in the job's **Extra options** (Admin → Models). Alexandria reads
them itself and does not send them to the server. Any other key in Extra
options is sent as is (`top_k`, `chat_template_kwargs`, ...).

| Option | Values | What it does |
|---|---|---|
| `maxTokensParam` | `"auto"` (default), `"max_tokens"`, `"max_completion_tokens"` | Which field carries the reply length limit. `auto` sends `max_completion_tokens` to `api.openai.com` (newer OpenAI models reject `max_tokens`) and `max_tokens` everywhere else. If a server answers 400 about it, the other name is tried and remembered. |
| `noTemperature` | `true` / `false` (default) | Leave `temperature` out. Set it for OpenAI reasoning models (o-series, GPT-5 family), which only accept the default. A 400 that mentions `temperature` turns it on by itself. |
| `jsonMode` | `"auto"` (default), `"schema"`, `"object"`, `"off"` | How a job that needs JSON asks for it. `auto` tries `json_schema` when a schema is given, then `json_object`, then falls back to a plain instruction in the prompt, moving down whenever the server answers 400 (llama-server, Ollama, LM Studio and vLLM differ here). The mode that works is remembered per job and model until the server restarts. `object` and `off` cap how far it tries. |
| `timeoutMs` | milliseconds; default `120000` for chat and audit, `300000` for the rest | Give up when the server has not answered, or (for a streamed reply) has sent nothing, for this long. A slow local model on a long prompt may need more. |
| `minOutputTokens` | a number; default `2000` for chat and audit | The least `max_tokens` a chat or audit request asks for. A reasoning model spends part of the limit thinking, so a small limit can come back empty; the floor stops that. If an answer still comes back empty because the limit cut it off, Alexandria asks once more with twice the limit (and, on OpenRouter, with `reasoning: {enabled: false}`). |
| `reasoningModel` | `false` to switch the floor off | Set `false` for a model that does not think, to send the small limits as they are. |
| `reasoning` | `"on"` / `"off"` / unset | Whether the model may think first (sent as OpenRouter's `reasoning: {enabled: false}`; a plain server gets it only when set to `"off"`). Unset: audit and story bible jobs don't think, and on the chat job neither do the tasks that sum up or reshape given text (session summary, session log, arc and status drafts, template, encounter and spell drafts); Minerva's chats and the player chat still may. On hy4-flash that made those tasks 3-9x faster with the same output: thinking took 85-90% of their tokens, and an encounter draft's thinking used up its whole limit, so it always needed a second call. `"on"` lets every task on that job think; `"off"` stops all of them. |

Example, for an OpenAI reasoning model:

```json
{ "noTemperature": true, "timeoutMs": 180000 }
```

### Recommended settings

| Server | Base URL | Extra options | Notes |
|---|---|---|---|
| **OpenAI** | `https://api.openai.com/v1` | Nothing for a chat model such as `gpt-4o-mini` or `gpt-4.1-mini`. For a reasoning model: `{"noTemperature": true}`. | Put the key in the API key field. Anything sent to chat leaves your server. `max_completion_tokens` is used automatically. Use a small model for **audit**. |
| **Argos** | `http://<host>:8080` | Nothing. Use the Argos card: Discover assigns every job. | One address for chat, audit, speech, voice, embeddings and rerank. |
| **llama-server** | `http://<host>:8080/v1` | Usually nothing. Start it with `--jinja` so tool calls work. | Streams, tool calls and `json_object` work. Older builds ignore `json_schema` or answer 400, and Alexandria falls back by itself. The model name is ignored. Keep the prompt cache on (the default): the system prompt is the same for every message, so only the new part is processed. |
| **Ollama** | `http://<host>:11434/v1` | `{"jsonMode": "object"}` if you see structured-output errors. | Model names as in `ollama list`. Use a model that supports tools. Raise the context (`num_ctx`) for long transcripts, and set `OLLAMA_KEEP_ALIVE` so the model stays loaded between messages. |
| **LM Studio** | `http://<host>:1234/v1` | `{"jsonMode": "object"}` | Load the model first. Its `json_schema` support depends on the model, which the fallback covers. |
| **vLLM** | `http://<host>:8000/v1` | Start it with `--enable-auto-tool-choice` and a `--tool-call-parser` for your model. | `json_schema` works and `parallel_tool_calls` is accepted. |

### Reading the timings

Each assistant reply carries `timings` (shown under the message in the GM's
assistant, and written to the audit log as `agent.timing`), in milliseconds:

- `totalMs`: from the message arriving to the reply being finished.
- `firstTokenMs`: until the first text reached the screen. Almost all of it
  is the model's own time to first token, prompt processing included.
- `modelMs`: time inside model calls. `rounds` is how many calls there were;
  a question answered from the library matches that come with it takes one.
- `toolMs`: wall time running tools. Several tool calls in one turn run
  together, so this is the slowest one, not the sum.
- `prepMs`: the library search and context gathering before the first model
  call (part of `gatewayMs`).
- `gatewayMs`: `totalMs - modelMs - toolMs`, Alexandria's own overhead. It
  should stay under about 50 ms per round. If it does not, look at the
  size of the world: the player leak check reads every page once per reply
  (`gateMs` is the time it spent checking sentences).
- `toolsOffered`, `snippets`: how many tools and library matches went to the
  model. `fast: true` means a rule answered (dice, the date, next turn, add
  creatures) and no model was called.
- `steps`: one entry per model round: its time (`ms`, `firstByteMs`,
  `firstTextMs`), the tokens the provider reported (`inTok`, `outTok`, and
  `thinkTok` of those spent thinking), its `cost` where the provider sends one
  (OpenRouter does), and the `tools` it called with `toolMs` and `toolChars`
  (how much their answers added to the next request).

Reading it: a high `firstTokenMs` with a low `gatewayMs` is the model or its
server (a bigger prompt, a cold model, a slow disk): try a smaller or
quantized model, keep it loaded, and check that prompt caching is on. A high
`toolMs` is a slow tool. A high `rounds` means the model keeps calling tools
because the matches did not answer it. A step with a large `thinkTok` and a
long `ms` is the model thinking, not searching.

### A player's chat (the table helper and the broker)

A player's chat is tuned to answer in one round from what comes with the
question (measure it with `web/e2e/helper-speed.mjs`):

- The context block carries their sheet, items, coin and the party purse, the
  library matches, and for the table helper the rules passages that name what
  the question is about and the people, session log and transcript lines it
  matches (what `lookup_rule`, `search_world` and `get_live` used to be called
  for).
- It answers without thinking first, except for a question that needs working
  out (buying, prices, totals, splitting): on Hy4 Flash thinking was 70-90% of
  the output. A player job set to `reasoning: "on"` always thinks; `"off"`
  never does. This only reaches OpenRouter, or a server whose job sets
  `reasoning`; a local llama.cpp model still thinks unless started with
  reasoning off.
- It gets at most three rounds of tool calls, then answers (with no
  thinking) from what it has. The same call twice in one answer (same tool,
  same arguments) is not run again.
- Tool answers share what is left of the context window, and a long answer is
  shortened as JSON (long text clipped, the last list items dropped and
  counted) rather than cut off in the middle, so a small window (4,096) no
  longer drops earlier results and makes the model search again.

### Minerva's chat (1.5.3)

Measured with `GM_SPEED=1 EMBED_SPEED=1 node e2e/helper-speed.mjs` (Hy4 Flash
on OpenRouter, bge-base embeddings). Before, a lookup took 5-7 rounds and
13-17 s: the last round spent 1,100-1,450 tokens thinking (6-7 s) before an
answer it wrote in 300, and rounds 2-5 were `read_page` calls for pages the
search had already found.

- Minerva thinks on her first round (deciding what to look up) and on any
  question that asks her to make something or weigh choices (an encounter,
  an idea, a plan, "should", "why", a twist, a trap). Once tools have run, a
  lookup's answer is written without thinking. A GM job set to
  `reasoning: "on"` always thinks.
- The context block carries the first 1,800 characters of the two best
  library matches (500 before), so most lookups need no `read_page` round.
- Search questions keep their embedding for an hour, per model
  (`ALX_QUERY_EMBED_CACHE` entries, default 2,000; `0` turns it off). The
  same names come up all session, and the query embedding is nearly all of a
  semantic search's time (300-1,200 ms on a cloud model).

Result, same five questions: lookups 13.6 / 16.6 / 6.8 / 5.9 s became
4.7 / 3.9 / 4.4 / 5.1 s (3.0 / 4.5 / 3.6 / 3.5 s with
`{"provider":{"sort":"throughput"}}` in the GM job options, which picks the
fastest OpenRouter provider; providers run 40-200 tokens/s). An encounter
idea still thinks and took 9.5 s with the fast provider. Answers kept their
citations and facts.

### The session cache

Each assistant keeps a shelf of short notes for itself (`features/sessioncache`):
one for Minerva and one per player (their Squire chat; the player and the GM can
read it, only the player and their assistant change it). The live shelf comes
first in every message's context block (about a tenth of the window), so a page
it already read needs no second search. A library page, rule or compendium
entry the assistant read in full and named in its answer is kept on its own;
the tools `cache_keep`, `cache_lookup` (past sessions too) and `cache_drop` are
offered when a message talks about the cache or earlier sessions.

When a session closes (the GM approved its recap, see **Ending a session**
below) the shelf is saved under that session, notes unused for two sessions leave the live
shelf (`keep` ones never do; the saved copies stay searchable), each player's
Squire gets its prep for next time, and once the after-session batch is done the
notes get their hidden search vectors. No chat model is called for any of that.
Before a session the GM presses **Review before the session** (Run → Session
cache, or `POST /cache/review`): notes that came from a library page are checked
against the page now; a copied note is refreshed, a note the assistant wrote is
rewritten by the chat model (one call per changed note, at most 20), and a page
that is gone marks it. `sessionCache: false` in the world settings turns it off.
`web/e2e/cache-real.mjs` checks it with a real model.

On OpenRouter, the same model is served by several providers at very
different speeds (on Hy4 Flash, 40 to 200 tokens a second). Any job option
that is not one of Alexandria's own goes into the request as it is, so
`{"provider": {"sort": "throughput"}}` in the player job's options asks
OpenRouter for the fastest one.

Measured with Hy4 Flash on OpenRouter (five questions, each asked twice, the
demo world):

| | before | after, 4,096 window | after, fastest provider |
|---|---|---|---|
| a lookup or rules question | 1.9-39.7 s (2-9 rounds) | 1.5-2.8 s (1 round) | 1.2-2.4 s (1 round) |
| a shopping sum (thinks) | 11.6-16.7 s (5-6 rounds) | 7.3-8.0 s (2 rounds) | 6.3-6.5 s (2 rounds) |

## The fake models server

For demos and tests there is a deterministic OpenAI-compatible server with
no dependencies beyond `node:http`:

```bash
node --experimental-strip-types librarian/scripts/fake-models.ts --port 8300
```

Then add `http://127.0.0.1:8300` as one **Argos** provider in Admin → Models
and press Discover (that is what `librarian/scripts/demo.ts` does), or set
`ALX_MODEL_CHAT_URL=http://127.0.0.1:8300/v1` and so on. It never calls a
real model.

| Endpoint | What it does |
|---|---|
| `GET /v1/models` | Argos-shaped records for `fake-chat` (tools, 32768 context), `fake-audit`, `fake-whisper`, `fake-kokoro`, `fake-embed` and `fake-rerank`: `status`, `architecture` modalities, `capabilities` and `context_length`. `startFakeModels(0, host, { unloaded: ['fake-rerank'], apiKey: 'sk-x' })` reports models as unloaded and requires a Bearer key |
| `GET /api/pool` | The pool router's shape: `cards` (`cap_gib`, `used_gib`, `free_gib`, `models`) and `models` (`state` ready or stopped, `size_gib`, `size_known`, `cards`, `persistent`), with declared sizes for a 64 GB box (chat 24, audit 5, whisper 3.5, kokoro 0.9, embed 1.5, rerank 1.5). `startFakeModels(0, host, { router: 'group' })` answers `{ "router": "group", "enabled": false }` like an Argos without the pool; `vram: { 'fake-audit': null }` leaves a model undeclared |
| `GET /running` | `{ "running": [{ model, state, cmd, proxy, ttl, name, description }] }` for the loaded models |
| `POST /api/models/unload/{model}` | `OK` (404 `model not found` for an unknown name). The model reads unloaded until a request to it loads it again; `fake.loaded()` lists what is loaded |
| `GET /v1/audio/voices` | `{ "voices": ["af_heart", "af_bella", "bm_george", "bf_emma"] }` |
| `POST /v1/rerank` | `{ model, query, documents, top_n }` in, `results[{ index, relevance_score }]` out, scored by words shared with the query |
| `POST /v1/chat/completions` | If `tools` are given and the last message is the user's and contains a tool's name (e.g. `list_pages`), returns a `tool_calls` entry for it with `{}` arguments. With `response_format: json_object`, returns the JSON from a `FAKE_JSON: {...}` line in the system prompt, or `{}`. Otherwise echoes `You said: "<first 80 chars of the last user message>"` and, if a `Context:` block is in the prompt, its first sentence (or, for the agent, the first library match it was given). `stream: true` sends OpenAI-shaped chunks: content a few words at a time, tool calls as an id and name then the arguments in pieces, and a usage chunk with `stream_options.include_usage`. Set `FAKE_TOKEN_DELAY_MS` to slow the chunks down for a demo. |
| `POST /v1/audio/transcriptions` | `verbose_json` with segments and word timings. If the uploaded file's bytes start with `FAKE:`, the rest is the transcript, spaced 0.4 s per word, one segment per sentence. Any word may end in `\|p=0.4` to set its probability (the default is 0.95). Any other file gives `(inaudible)`. |
| `POST /v1/audio/speech` | A valid 0.3 s, 440 Hz WAV |
| `POST /v1/embeddings` | A 64-float unit vector from a hash of the text, the same every time |

In a test:

```ts
import { startFakeModels } from '../scripts/fake-models.ts';
const fake = await startFakeModels(0);      // 0 = any free port
fake.baseUrl;                                // http://127.0.0.1:<port>/v1
fake.requests;                               // every request seen: method, path, authorization, body
await fake.close();
```

To feed it speech, upload bytes such as `new TextEncoder().encode('FAKE: the orc attacks.')`
to `transcribe()` from `core/ai.ts`.


## Audio: transcription tuning

- **Hint.** Each chunk is sent a prompt of at most 150 characters: player and character names, proper nouns from pages players can read (ranked by recency and how often the table said them), and dice words (`d4 d6 d8 d10 d12 d20 nat 20 advantage disadvantage`). GM-only, broker and classified titles never go in it, and a quiet chunk gets none. World setting `transcriptHint: on|off` (default on). `transcriptContext: on|off` (default off) also sends the mic's previous words.
- **Dropped:** segments with compression ratio above 2.4, log probability below -1.0, no-speech probability above 0.6 (unless the words are confident), known junk phrases, repeats of the prompt, and word loops. The GM sees counters in `GET /audio/status` (`dropped`). A chunk with any of these made-up segments is asked again without the hint (names the speech does not contain can pull a small model off course), and the answer with more confident words is kept; on a 10-minute real recording with base.en this cut empty chunks from several to 2 of 121 and brought word error down to that of no hint at all, for about 30% more calls on that noisy table. A chunk that still loops is asked once more with `temperature` 0.4; otherwise temperature is left to the server.
- **Chunks.** The browser sends a chunk every 5 s that also carries the 3 s before it; the server keeps each stretch from the chunk it is most central in.
- **Name repair.** World setting `transcriptNameFix: on|off` (default on). After the words come back (from the server's model or a device's), a run of one to four words that sounds like a name players can read is replaced by that name: "Ancelm" becomes "Anselm", "salt marsh" becomes "Saltmarsh", "Ota Bright water" becomes "Odda Brightwater". It checks every player-visible name, not just the few that fit in the hint, by a sound key plus spelling (`features/audio/soundalike.ts`). Runs of everyday words are never changed, short names need a near-exact match, and words the model was sure of are left alone. GM-only names are never used. The GM sees the count as `namesFixed` in `GET /audio/status`.
- **Voice gate.** World setting `transcriptVoiceGate: on|off` (default on). The browser sends each chunk's share of 100 ms frames that rise well above the room's noise floor (`speech=` on the upload). Below 3% the chunk is kept (it is still in the recording) but not sent to the speech model (`dropped['no-voice']`), and a device does not run its own model on it. Below 15%, a doubtful answer is not asked for again. Hold-to-talk chunks with the key down, the first 10 s of a recording, and older apps send no share and are always transcribed. Turn it off if quiet speakers go missing.
- **Faster whisper.cpp on short chunks.** Whisper always encodes a 30 s window, so most of the work on an 8 s chunk goes into padding. The audio job option `audioCtx: true` (env `ALX_MODEL_AUDIO_OPTIONS='{"audioCtx":true}'`, or the job's options in Admin → Models) sends whisper.cpp's `audio_ctx` sized to each live chunk (one second spare, rounded up to 64: 512 for 8 s). On CPU that cuts the encoder's work to about a third. It is off by default because some models lose a little accuracy with a smaller window, and servers other than whisper.cpp ignore it. A number sends that window as it is. The refine pass never sends it. For silence inside chunks, start `whisper-server` with `--vad --vad-model ggml-silero-v5.1.2.bin`.
- **Reading it live.** Said names and rules terms are outlined in the transcript; hover for a preview, click to keep the card open under the transcript while it goes on streaming. With the island's background at 20% or less it is a ghost: clicks on its empty space reach the page under it, and only the header, bubbles and cards answer. The island's pop-out button opens `/w/<world>/transcript-window`, which the desktop app shows as a see-through overlay over other programs, with click-through on Ctrl+Shift+O (see `desktop/README.md`). Check with `node web/e2e/overlay.mjs`.
- **Lines.** At most 20 s long and updated in place. A GM-only title that shows up in a line heard by one mic only makes the line GM-only. A personal mic is credited only when clearly louder than the others; otherwise the speaker is "Table".
- **Where each mic is transcribed.** World setting `speechToText: server|device|auto` is the GM's rule. Within it, each person picks for their own mic on their Audio panel: **Automatic** (graphics card if there is one, else the server), **My graphics card** (Whisper base on WebGPU, word times), **My processor** (Moonshine tiny int8 on WASM, about 3x faster than Whisper tiny on 2 threads and the same words on our test clip; no word times, so the worker cuts the chunk at pauses and runs each stretch on its own), or **The server**. A device only ever transcribes its own mic, so GM asides never pass through a player's computer. The choice is kept on that device (`alx.audio.sttLocal`).
- **Live words.** While a device transcribes its own mic, it also shows that person's words as they say them, before the line comes in: an audio worklet (`web/public/audio-tap.worklet.js`) hands the raw mic over every 100 ms, the speech worker cuts it into utterances by loudness against the room's floor, and runs the utterance so far through the same model about twice a second (never in front of a waiting chunk). Rules terms and names are outlined in it like any line. These words never leave the device (the desktop overlay window gets them through a same-browser channel); the transcript still comes from the chunks. Each person can turn it off under "Show my words as I say them".
- **Measured (2026-12).** Twelve table lines with made-up names, twelve synthetic voices, light room noise, one processor thread. Word error rate before name repair → after it, and speed as a share of the speech's length: Whisper tiny.en 25% → 19%, 0.25; Whisper base 33% → 26%, 0.41; Moonshine tiny 27% → 20%, 0.05; Moonshine base 33% → 27%, 0.11; streaming Zipformer (sherpa-onnx, 2023-06-26) 30% → 22%, 0.20 (its hotword boost did not help). Moonshine is run with about 6.5 tokens per second of speech allowed: its default budget cut off the ends of lines (34% before that fix).
- **The desktop app's own engine.** Inside the Windows, Linux and macOS app, a mic is transcribed by whisper.cpp built into the app (`desktop/src-tauri/src/stt.rs`, through whisper-rs), not by the browser engine: it uses the processor's cores (all but one, up to 8), Metal on a Mac, and Vulkan when the app is built with `--features gpu-vulkan`. It takes every choice in "Turn this mic into text with" except "Let the server do it" (and "My graphics card" goes to the browser's WebGPU when the app has no GPU backend and the browser has one). The model comes from the table's own server once (`/api/stt/<ticket>/models/ggerganov/whisper.cpp/...`, only the four allowed files, only from the server the app is set to) and stays in the app's data folder: base.en on 6+ threads, tiny.en below that, small.en with a GPU. The page sends 16 kHz samples as raw bytes and the players' spelling hint (`/audio/hint`) as the prompt. Measured on the same twelve lines with 3 threads: base.en 25% → 16.7% after name repair (8 of 11 names), 0.32 of the speech's length; tiny.en 28.7% → 20.4%, 0.16. That is the best of every engine tried. On a processor the audio window is cut to the chunk's length (no shorter than 768 frames: shorter windows made it repeat itself) and the tokens are capped at about 6.5 a second. Live words still use the browser engine where it runs; the app's engine does the lines.
- **One room, many mics: the splicer.** In one room every mic hears everyone, so each device writes its own version of every sentence. Each device sends its mic's loudness every 100 ms with each chunk (`lv`, one character a frame), and the merge (`merge.ts` `splice`) works like one person listening to all the tracks:
  1. It lines the mics' clocks up: the shift at which their loudness rises and falls together, up to 500 ms.
  2. It works out who talks when. Each mic is scaled by its own loud level over the last ten minutes. In each 100 ms, a mic is talking when it is near the loudest, unless its loudness just follows the loudest mic's: that is the same voice from farther off, like a table mic in the middle hearing everyone. Two people talking at once into their own mics rise and fall separately, so both count.
  3. One line per stretch of one person talking. Their own mic's words are the line, every other mic's words from that stretch vote on each word (`VOTE`), and only the speaker's mic decides who may read it. Words from when no one was talking by any mic's loudness are dropped.
  4. Live lines wait until every mic has sent that moment (the sync delay, up to `ALX_AUDIO_SETTLE_MAX_MS`, 10 s), so they are written once with every mic's votes.

  Chunks without level frames (older apps, a single mic) are grouped by their words as before. Tested on five recorded rooms (`web/e2e/table-real.mjs` records, `librarian/scripts/audio-replay.ts` replays them in seconds): quiet cross-talk, close cross-talk, cross-talk with echo and a 250 ms clock difference, three people talking over each other, and a table mic in the middle. Before, the same sentence came in up to three times and a third of the lines had the wrong speaker. Now each sentence comes in once in every room, with the right speaker for 10 or 11 of 12 lines. Word errors stay about 30%: every mic runs the same small model, so they mostly make the same mistakes, and a better model (the desktop app's own engine) is what lowers them.
- **Device clocks.** Every time in a session is milliseconds since 1970 UTC, so time zones never matter. Each device reads the server's clock (`GET /audio/clock`) seven times when a session starts, and again every two minutes while recording. It keeps the readings with the shortest round trip and sets its offset from them, to about half that round trip (a millisecond or two on a home network). Times come from the browser's monotonic clock (`performance.timeOrigin + performance.now()`), which is steady to microseconds and does not jump when the computer adjusts its clock. The splicer's loudness match then lines the mics up to the 100 ms frame. With devices whose clocks were set 3.7 s and 1.9 s wrong on purpose (`TABLE_SKEW`), 4.6% of words had the wrong speaker or came twice in the live transcript and 1.9% after the final pass.
- **Voices on the table mic** (GM, Audio page, off by default; `transcriptVoices`). Lines only the table mic heard are told apart by voice, as **Voice 1** to **Voice 9** for the session, or **Unknown** when the voice is unclear (too short, two people at once, background). People with their own mic keep their name, as before.
  - While a device transcribes, it also turns each 1.5 s of speech into a voice print (`voice.worker.ts`): 256 numbers from WeSpeaker ResNet34, about 50 ms of work each, and numbers, not sound. The device sends the prints with its text.
  - The server (`voices.ts`, table `audio_session_voices`) keeps up to nine voices per session, each the average of its prints. A stretch close to a voice (`VOICE.min`) and clearly closer than to the next (`VOICE.margin`) is that voice. Two or more prints that agree with each other and are far from every voice (`VOICE.fresh`) start the next number. A line with two voices is cut where the voice changes. When a new voice starts, the last few minutes of Unknown lines are looked at again.
  - No names and nothing past the session's lines. Named profiles (learning a person, Teach my voice) are planned for 1.5.3, on branch `claude/voice-profiles-1.5.3`.
  - The model is `onnx-community/wespeaker-voxceleb-resnet34-LM` (weights CC-BY-4.0, WeSpeaker and pyannote). The server fetches it the first time a world turns this on.
  - Tested in a recorded room with four people: the GM at the table mic, two players with phones, and one player with no device. Without voices, 29 to 33% of words had the wrong speaker, because the GM's and the deviceless player's lines all came out as Table. With voices, 7.7% were wrong live and 2.1% after the final pass, with the GM and that player each on their own number, scored by who said most of each number's lines.
- **Transcript files.** Recordings has .md and .txt (each person by line, with times) and **Word log (.csv)**: every word with its start, end, speaker and confidence, from `GET /audio/sessions/:sid/transcript?format=csv|txt`. Players get only the lines they may read.
- **Banned list.** GM only, on the Audio page. A line that says a banned word or phrase is GM-only whichever mics heard it. Entries of six letters or more also catch runs of words that sound the same ("Vala Kar" for "Valakar"). Adding an entry hides matching lines players could already read, past sessions included. A GM's own "players may read this" mark still wins. On a line, **Revoke** takes it back from the players at once. **Ban words** then asks the chat model (Minerva) which words in the line are the secret; only words really in the line are kept. Without a model, the GM-only names in the line are suggested, else the whole line. Suggestions wait under the line and on the list until the GM bans or drops them. Routes: `GET/POST /audio/banned`, `PATCH/DELETE /audio/banned/:id`, and `PATCH /audio/lines/:id {audience:"gm", ban:true}`.
- **All or Mine.** The transcript's All / Mine button shows the one merged transcript or only the lines credited to you. Kept on that device.
- **Refine pass (off).** World setting `transcriptRefine: on` plus the audio job option `refineModel` (env `ALX_MODEL_AUDIO_OPTIONS='{"refineModel":"large-v3"}'`) re-transcribes kept audio in 60 s windows after a recording stops (needs `ffmpeg` on the server). Lines keep ids; GM-only lines stay GM-only. Job options `temperatureFallback: true` lets a list of temperatures be sent.

## What helps the GM agent (real-model ablations)

Measured with deepseek-v4.1-flash through OpenRouter on a made-up demo world
(83 fresh natural requests, 32 world-knowledge questions, 57 broker questions).
Samples are small (28 requests per variant; one request is 3.6 points), so only
large effects are trustworthy. The embedding-only checks over all 83 requests
are free and more reliable.

| Tool offer | Wanted tool offered (83) | Strict pass (28) | Tools offered |
|---|---|---|---|
| keywords (old default) | 73/83 | 22/28 | 16 |
| all 123 tools | 83/83 | 25/28 | 120 (2x cost) |
| embeddings only (k=10) | 63/83 | 25/28 | 19 |
| keywords + embeddings | 78/83 | 23/28 | 23 |
| concise descriptions, keywords | n/a | 25/28 | 16 |
| concise + keywords + embeddings | 82/83 | 24/28 | 22 |

Concise "use when ... example" descriptions are what make embedding selection
work. With the lighter system prompt on top (a different 28 requests, where the
old default scored 24/28) the result was 26/28, 2.6 model rounds instead of 3.3
and one unrequested write instead of four.

- **Embedding model matters.** `cohere/embed-5-fast` put the right page first
  for only 13 of 29 questions; `baai/bge-m3` (about $0.01 per million tokens) 26,
  `google/gemini-embedding-001` 26, `openai/text-embedding-3-small` 25. Use a
  retrieval model such as bge-m3 for the `extra` job. (cohere was better at the
  broker's short-question examples.)
- **Hybrid retrieval** has to weight the embeddings above the keyword list (loose
  word matches): equal-weight fusion with cohere lowered the right page in the
  top 3 from 23/29 to 19/29. The agent uses the five nearest pages at weight 1.5
  plus the keyword hits; a title named in the question stays on top. The rule
  was chosen offline on the same 29 questions; no end-to-end run with bge-m3.
- **System prompt rules** (look up the codex first, always add to it) made 39%
  of requests call who_is or context_for needlessly and 13% make an unrequested
  write. The `lite` prompt keeps the grounding rules and says to call the
  matching tool right away.
- **Campaign Status prefetch** and **story_bible**: no measurable difference
  (24/28 without the status vs 22/28 with; the bible tool was called in 2 of
  83). Both stay switchable.
- **Broker examples** (nearest-example caution, few-shot): decisions identical
  (53/57 exact in every variant, 0 unsafe); label agreement 52 to 54 of 57. Off
  by default (`ALX_BROKER_EXAMPLES=nn|fewshot|both`).
- Not measured: rerank end to end, Active mode with examples, the adopted
  configuration on the old 112 requests (budget and time).

Switches: `ALX_AGENT_OPTS='{"tools":"keywords","desc":"current","skills":"full","retrieval":"keyword","status":true,"bible":true}'`.
The defaults are hybrid tools, concise descriptions, the lite prompt and hybrid
retrieval; without an embeddings model the embedding parts act as keywords.
`ALX_BIBLE=off` stops the background story bible build (one chat call per page).

## Active mode: hy4-flash and deepseek-v4.1-flash compared (Nov 2026)

Four scripted sessions (95 expected actions), scored by time window, bge-m3 embeddings, after the
item, fight and skill fixes:

| Model | Actions caught | Automatic actions right | Suggestions right | Median / p90 latency | Cost per call |
|---|---|---|---|---|---|
| tencent/hy4-flash, reasoning off | 82% | 90% | 93% | 1.8 s / 3.4 s | $0.00004 |
| tencent/hy4-flash, reasoning on | 80% | 89% | 81% | 4.9 s / 13.9 s | $0.00018 |
| deepseek/deepseek-v4.1-flash | 85% | 89% | 85% | 2.9 s / 8.9 s | $0.00050 |

hy4-flash thinks before every answer unless told not to. The `audit` job now sends OpenRouter
`reasoning: {enabled: false}` by default; the job option `reasoning: "on"` lets it think, and
`reasoning: "off"` turns it off for the chat job too (and sends the field to a non-OpenRouter
server; a server that refuses it is remembered). The few-shot line examples
(`ALX_ACTIVE_EXAMPLES=1`) did not help either model and stay off.

Replaying three real hour-long sessions (one table recorder, crosstalk, rules chatter) showed no
leaks; the misses were a fight already under way when the recording began (now offered as
"start the combat tracker?") and item suggestions from table talk ("Plus Four", "Resistance"),
which are now filtered by name.

## Minerva request sets on hy4-flash (Nov 2026)

The 112-request tool set and the 83-request fresh set, with `tencent/hy4-flash` for chat and audit
(job option `reasoning: "off"`), bge-m3 embeddings and the default agent options:

| Run | Requested job done, by the scorer | Judged by reading each reply | Median reply | Cost per request |
|---|---|---|---|---|
| hy4-flash, before the fixes below | 177/194 (91.2%) | 189/193 (97.9%) | 6.3 s | $0.00018 |
| deepseek-v4.1-flash, same code | 177/194 (91.2%) | 190/194 (97.9%) | 3.7 s | $0.00089 |
| hy4-flash, after the fixes | 182/194 (93.8%) | 191/194 (98.5%) | 6.3 s | $0.0002 |

The scorer counts a request as missed when the expected tool was not called; reading the replies,
most of those were right (the date answered from the context block, "no macros saved", a vote that
could not be cancelled before approval, a question about which of three drafts). The fixes: the
lite prompt now says to go on to the write after a look-up instead of asking "shall I?" (hy4-flash
stopped there), "display ... for the players" offers show_on_stage, and "something spooky for the
cellar" offers the music tools. Left: "next Friday" for a game night (asks for the real date),
writing and then linking an item page in one turn, and a date change on a draft.

