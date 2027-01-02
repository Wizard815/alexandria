# Alexandria API

The librarian serves one JSON API to the app, the scribe apps and scripts,
plus an MCP endpoint for AI apps. Base URL: your server, e.g.
`https://alexandria.example.com`.

## Conventions

- **Auth:** `Authorization: Bearer <token>`. The token is one of:

  | Token | Comes from | Can do |
  |---|---|---|
  | Session `alx_ses_…` | `POST /api/auth/login` | Whatever the role allows |
  | Read key `alx_scr_…` | Connect AI | GET only, one world |
  | GM write key `alx_scr_…` | Connect AI (GM only) | Changes in one world |
  | Admin key `alx_adm_…` | Library admin → Connect AI | The admin API |

  Calendar apps can send a key as the Basic-auth password.
- **Bodies** are JSON. Field names in requests are camelCase; responses
  mirror the database (snake_case).
- **Errors** are `{"error": "plain sentence"}` with these statuses:

  | Status | Meaning |
  |---|---|
  | 400 | Bad input |
  | 401 | Not signed in |
  | 403 | Not allowed, or a read-only key |
  | 404 | Not found, or not visible to you |
  | 409 | Conflict, e.g. someone else saved first |
  | 413 | Too large |
  | 429 | Rate-limited; see `Retry-After` |
  | 502 | A source or model failed |
- **Visibility** is enforced on the server for every record. A player
  asking for a GM-only record gets 404, not 403, so its existence isn't
  revealed.
- **Live updates:** `GET /api/worlds/:world/events` is a Server-Sent
  Events stream, filtered per viewer. The typed client
  (`packages/client`) wraps it.

## Accounts and keys

| Method | Path | Notes |
|---|---|---|
| GET | `/api/setup` | `{needsSetup}` |
| POST | `/api/setup` | First account, becomes admin |
| POST | `/api/auth/login` | `{username, password}` → `{token, account}` |
| POST | `/api/auth/logout` | |
| POST | `/api/auth/reset` | `{username, code, password}` with an admin's reset code |
| POST | `/api/join` | `{code, username?, password?, characterName?}`. Makes or joins an account and returns `mcp` settings for a read-only key. |
| GET | `/api/me` | Account, theme, worlds with roles |
| PUT | `/api/me/theme` | `{race, mode, effects}` |
| POST | `/api/me/password` | `{current, password}` |
| GET/POST | `/api/keys` | `{scope: scribe\|admin, access: read\|write, label, worldId}` → key once, plus `mcp` settings |
| DELETE | `/api/keys/:id` | Revoke |
| GET/PUT | `/api/me/notifications` | A signed-in session: `{kinds: {turn, quick, night, reply, request}, buzz}` (which alerts this person gets, on all devices, and whether "Your turn" buzzes the phone; on by default) and `push: {publicKey, devices}` (the VAPID key and the browsers with web push on) |
| POST | `/api/push/subscriptions` | A signed-in session: `{endpoint, keys: {p256dh, auth}, label}` from `PushManager.subscribe`. Only the browsers' own push services are accepted (Google, Mozilla, Apple, Microsoft; `ALX_PUSH_HOSTS` adds more) |
| POST | `/api/push/subscriptions/remove` | `{endpoint}`: this browser turns its notifications off |
| DELETE | `/api/push/subscriptions/:id` | Remove one of your devices |
| POST | `/api/push/test` | A test notification to each of your devices |
| GET | `/api/apps` | Public: `{downloads, version, release, hosted}` for the Get the app page (`ALX_APP_DOWNLOADS`; `hosted` is how many app builds this server keeps) |
| GET | `/api/apps/builds` | Signed in: `{builds: [{file, platform, arch, version, release, size, sha256, at}], latest: {android, windows, macos, linux}}`, the app builds in `ALX_APPS_DIR` |
| POST | `/api/apps/builds/:file/ticket` | A signed-in session (not a key): `{url, ticket, file, sha256, size, version, expiresAt}`, a 15-minute download link for that one file |
| GET/HEAD | `/api/apps/file/:file?t=` | The build itself, with a ticket for it and no sign-in header (the installers and the Android app download it this way) |
| GET | `/api/admin/apps` | Admin: the builds |
| POST | `/api/admin/apps/fetch` | Admin: fetch the latest release's builds from GitHub (`ALX_APP_RELEASES_REPO`) in the background (202) |
| PUT | `/api/admin/apps/:file?version=&replace=1` | Admin, signed in (not a key): upload a build, the raw file as the body (`application/octet-stream`). The name must look like a release file; `version` overrides the one in the name; `replace=1` removes older builds of the same platform and arch. 201 `{build, removed}` |
| DELETE | `/api/admin/apps/:file` | Admin: remove a build |

## A world (`/api/worlds/:world`, id or slug)

| Area | Endpoints |
|---|---|
| World | `GET /` (name, role, settings), `GET /members`, `GET/PATCH /settings` (GM), `POST /invites` (GM), `GET /audit` (GM), `GET /events` |
| Library | `GET /library/pages` (tree list), `GET /library/pages/:id` (blocks, properties, links, children; players get the player copy), `GET /library/pages/:id/markdown` (download), `POST /library/pages/bulk` `{ids}` (offline saves), `PUT /library/pages` (GM, Markdown), `DELETE /library/pages/:id` (GM), `GET /library/search?q=[&semantic=1]` (ranked; hits have `id, path, title, snippet` plus `snippetHtml` with `<mark>`, `titleHtml`, `score`, `matchedOn`; quote "phrases", `-exclude`), `GET /library/relations`, `GET /library/lint` (GM) |
| Biblio | `/biblio/*`: the world library Alexandria hosts itself (articles, templates, history, trash, timeline, suggestions, import and export); see [BIBLIO.md](BIBLIO.md) |
| Requests | `GET/POST /requests`, `POST /requests/:id/decide` (GM, can apply to the page) |
| Messages | `GET/POST /messages`, `GET/POST /messages/:tid`, `POST /messages/:tid/members`, `POST /messages/:tid/keep` |
| Quick events | `GET/POST /quick-events`, `POST /quick-events/:id/respond`, `/resolve`, `/cancel` |
| Encounters | `/encounters/*`: an NPC talks to one player in their app, or a story event (by place) happens to them; see [ENCOUNTERS.md](ENCOUNTERS.md) |
| Discord | `/discord/*`: the world's Discord bot (GM settings, channels, test post, linked players) and a player's own link (`/discord/me`, `/discord/me/code`); see [DISCORD.md](DISCORD.md) |
| Calendar | `GET/POST /calendar`, `PATCH /calendar/:sid`, `PUT /calendar/:sid/rsvp`, `GET/POST /calendar/:sid/chat`, `POST /calendar/:sid/reschedule`, `POST /calendar/:sid/reschedule/:rid`; feed `GET /dav/worlds/:world/sessions.ics` |
| Live session | `GET /live`, `PUT/DELETE /live/presence`, `GET/POST /live/ledger`, `GET/PUT /live/combat`, `POST /live/combat/next`, `POST /live/combatants`, `PATCH/DELETE /live/combatants/:id` |
| Inventory | `GET /inventory?owner=me\|party\|<account or character name>` (with `cp` and `coin`; GM: `owner=all&q=words` for everyone at once), `POST /inventory`, `PATCH/DELETE /inventory/:id`; giving and pictures: see below |
| Map | `GET/POST /map/:mapId/marks`, `PATCH/DELETE /map/:mapId/marks/:mid` |
| People | `GET/POST /people`, `PATCH /people/:pid`, `POST /people/:pid/quotes`, `POST /people/:pid/recalls`, `PUT /people/:pid/note` |
| Me | `GET /profiles/:aid`, `PUT /profiles/me/blocks`, `DELETE /profiles/me/blocks/:bid` |
| Whiteboard | `GET/PUT /whiteboard` (send `baseVersion`), `POST /whiteboard/wipe`, `GET /whiteboard/history[/:v]` |
| Broker | `/broker/*`: see below |
| Approvals | `/approvals/*`: see below |
| Downtime | `/downtime/*`: activities, tasks, Downtime rounds and picks, time, rewards, the log, suggest and decide; see [DOWNTIME.md](DOWNTIME.md) |
| Tavern games | `/tavern/*`: games, the gambler roster, tables, seats, moves, tells, accusations, tricks, the players' screen view; see [TAVERN.md](TAVERN.md) |
| House rules | `/mods/*`: house rules (mods) on and off, options, counters, actions and rerolls, import and export; see [MODS.md](MODS.md) |
| Spells | `/spells/*`: the Codex (search every field), mana, spell crafting; see [SPELLS.md](SPELLS.md) |
| Compendium | `GET /compendium?q=&kind=&source=&sourceType=&text=1`, `GET /compendium/sources`, `GET /compendium/entry/:id`, `POST /compendium/match`: everything the world has, from every source; see [COMPENDIUM.md](COMPENDIUM.md) |

A check-in from `PUT /live/presence` lasts 3 minutes (`ALX_PRESENCE_TTL_MS`). An open `GET /events` stream from the same person renews it on every keep-alive ping, so a client stays checked in while its stream is open; a client without a stream must check in again before it runs out. Stale check-ins are dropped from `GET /live`, the glance, pre-flight and the table chat session. A player or guest checking in opens the table chat when nothing runs and no recap is waiting; the GM checking in alone doesn't.

### Information broker (`/api/worlds/:world/broker`)

Players ask what a piece of information costs, then pay with the money the
GM set. The broker never makes anything up. It sells only:
- lines from player copies of library pages
- notes the GM wrote for it to sell
- answers the GM writes

Every question is classified (`core/brokerClassify.ts`):
- its type (who, where, when, why, how, price, what)
- the pages and people it names
- a verdict:
  - `shared`: player copies answer it
  - `secret`: it names a GM-only page, or GM-only text (secret blocks, GM
    pages, GM facts) fits it better than what players can read
  - `unknown`: nothing fits

Secret and unknown questions get the same reply, so asking never reveals
that a secret exists. Only the GM sees the classification and the GM-only
lines that matched.

**Where a question goes** (`features/broker2/routing.ts`). The audit model
(`chatJson(d, 'audit', ...)`) labels each question with `scope` (world,
real-world-allowed, rules, item, off-topic), `intent` (fact, spoiler-seeking,
meta-gaming), `type` and `confidence`. Its input is only the question, the
allowed real-world topics and the titles of pages players can read, never GM
text. With no audit model, or if it fails, keyword rules give the same labels
(villain, BBEG, twist, secret, true identity, behind the door: spoiler; HP, AC,
DC, stats: meta; obvious off-topic patterns). The keyword rules also back the
model up: they can only add caution.

| Labels | What happens |
|---|---|
| `off-topic` (confident) | In-character refusal, free. Recorded for the GM as `noted`. |
| spoiler-seeking, meta-gaming, low confidence (< 0.6), or names a GM spoiler tag | Guarded: status `pricing`, the GM decides. Looks the same to the player as any unknown question. |
| `rules` | "Other": free, answered at once, from `searchRules` with citations (says so if there is no rules source) |
| `item` | "Other": free, answered at once, from the item's player-visible note and the player copy of its linked page, only for items the asker can see |
| `world`, `real-world-allowed` | The library classification above, priced by tier |

"Other" is not a price tier: it never appears in `/config` tiers.

**Delivery mode per tier** (`tiers[].delivery`): `auto` delivers when the
wait is over; `review` holds the answer (`needs_review: true` for the GM)
until the GM approves, edits or refuses it. Defaults: common auto, local auto,
deep review. Guarded secrets is always `review`, whatever is saved.

**Output check** (`features/broker2/guard.ts`): every machine-built answer
(auto delivery, Other) is checked once more for GM-only lines and GM-only names
before it is delivered. A hit holds it for the GM instead.

**Game clock:** the broker has no clock of its own. Game-time waits use the
world clock (`features/clock`). A world whose clock was untouched and whose
broker had game minutes starts the world clock there, once.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/config` | all | Tiers (name, knowledge level, cost in copper, wait, `delivery`), the world clock, `site` (`{url, label}` or null) and allowed `topics` |
| PUT | `/config` | GM | Replace the tiers |
| POST | `/delivery/auto` | GM | Every tier except Guarded delivers automatically |
| POST | `/clock` | GM | Thin wrapper over the world clock (`{addMinutes}` or `{setMinutes}`); game-time waits finish when it passes them |
| GET/POST | `/quote` | player, GM | `{question}` → tier, price, wait, `kind` (`priced`, `secret`, `other`, `offtopic`) and `delivery`. `other` quotes carry the free `answer` and `sources`. Never charges. Read keys may quote. |
| POST | `/ask` | player, GM | `{quoteId, from?}`: pays at once from `from` = `self` (own coin) or `party` (the party pouch); 402 if that purse is short (the quote stays valid), 403 if the GM turned the pouch off for the broker. A question with no match goes to the GM to price. |
| GET | `/pay-options` | player, GM | Both purses (`self.cp`, `party.cp`), whether the party pouch may pay (`party.allowed`, with a `reason` when not) and the preselected `default` |
| GET | `/` | all | Requests: players see only their own |
| POST | `/:id/price` | GM | Offer a price for a question sent to the GM |
| POST | `/:id/accept`, `/:id/decline` | player | Answer the offer; `accept` takes `{from: self \| party}` like `/ask` and can be taken once |
| POST | `/:id/refuse`, `/:id/refund`, `/:id/deliver`, `/:id/approve` | GM | `approve` and `deliver` both release a waiting answer now |
| PATCH | `/:id` | GM | Edit the answer |
| POST | `/:id/note` | GM | Save the answer as a broker note, so later questions on the topic sell it |
| POST | `/classify` | GM | `{question}` → how it would be judged and priced. Nobody is charged. |
| GET/POST | `/notes` | GM | Facts the broker may sell: `{topic, text, knowledge, pageId?}` |
| PATCH/DELETE | `/notes/:nid` | GM | Edit, or `active: false` to stop selling it |
| GET | `/rules` | GM | Per-page rules |
| PUT/DELETE | `/rules/:pageId` | GM | `{knowledge?, multiplier, neverSell, spoiler}`. A `spoiler` page always sends questions that name it to the GM. |
| GET/PUT | `/spoilers` | GM | `{topics: [text]}`: free-text spoiler topics; a question naming one always goes to the GM |
| GET | `/offers` | all | Special offers. Players see open ones meant for them, and paid ones with the information. |
| POST | `/offers` | GM | `{title, teaser?, info, pageId?, priceCp, targets: "party" \| [accountIds], expiresSessions?, fallbackHours?}` |
| POST | `/offers/:oid/pay` | player | `{from: "me" \| "party"}`; 402 if short |
| POST | `/offers/:oid/decline` | player | Hides it for you; it closes once every target declines |
| POST | `/offers/:oid/withdraw` | GM | |

Notes on special offers:
- An offer runs out at the end of the Nth calendar session after it was
  made. With no such session, it runs out after `fallbackHours`.
- When it runs out it disappears, and any coin requests made for it are
  cancelled.

Settings:
- `brokerEnabled`: off fails closed.
- `brokerPayer`: `self` or `party`: the purse preselected for payments (the player chooses when paying).
- `brokerPartyPay` (default on): players may pay the broker from the party pouch. A party payment is logged on the pouch as `Broker purchase (paid by <name> from the party pouch)`, never with what was bought.
- `brokerTopics`: list of allowed real-world topics, e.g.
  `["Feudal Japan: history, folklore, customs"]`.
- `brokerSiteUrl`, `brokerSiteLabel`: an optional link to the world's site,
  shown on the player broker page only when the URL is http(s).
- In the config, `unknown`: `gm` (the GM prices it) or `refuse` (turned
  away; the GM still sees the question, with status `noted`).

### At a glance (`/api/worlds/:world/glance`)

One small read for the Android home-screen widgets and the player's "You" card.

| Method | Path | Notes |
|---|---|---|
| GET | `/glance` | `{world, role, name, date, combat: {active, round, myTurn, turnName, me: {hp, maxHp, tempHp, conditions} \| null}, mana: {now, max} \| null, session: {live, title, since, recording, here}, next, quick, waiting, at}`. A player gets their own HP and mana, quick events meant for them (`answered`) and `waiting: {offers, replies}`; the GM gets every open quick event (`answers`/`of`) and `waiting: {requests, approvals, broker}`. `turnName` is never a hidden foe for players. |
| GET | `/glance` alerts | The glance also has `alerts: [{id, kind, title, body, path, actions?, buzz?}]` (`buzz` on a turn alert when the person wants the phone to buzz): what is worth a notification now (your turn, a quick event for you, game night within the hour, an answer to your request; for the GM, a new request), filtered by the person's choices. Each id is stable, so each app shows it once. |
| POST | `/glance/answer/:eid` | `{action: 'roll' \| 'choice:N'}`: answer a quick event from an Android notification's button. One of the two writes a widget key may make (`core/auth.ts`, `isGlanceWrite`); only for an event the person was asked. |
| GET | `/glance?panels=1` | Adds `panels: [{id, title, place, lines: [{label, value, now?, max?}], buttons: [{id, label}]}]`: the home-screen panels this person gets (built-in: `turn-order`, `party-hp` (GM), `quick`, `mana`, `game-night`, `chat`, `record`, `inventory`, `transcript`; mods' through `core/panels.ts`, ids `mod:<mod>:<widget>`). A line with `max` is drawn as a bar. A button `open:<page>` opens that page of the world in the app; `place: character \| table` lines are added to those widgets. |
| POST | `/glance/panels/:panel/:button` | Press a panel's button (ids URL-encoded): always 200 with `{ok, text}`. A widget key may (`isGlanceWrite`); each press checks the viewer again (turn order: GM only; mana: the player, when the world lets players change it; quick: only an event they were asked; game night: players and the GM). |
| POST | `/glance/roll` | `{dice: 'd20' \| '2d6+3'}` → `{roll, posted}`: the Android dice widget. While a session runs it is a `/roll` in the table chat as this person (`posted: true`), so the GM sees it; with no session it is rolled for this person only and not kept. The other write a widget key may make. Players and the GM. |
| POST | `/glance/link` | A player or the GM, signed in (not with a key; guests get 403). A widget key (`alx_wdg_…`, shown once) that opens only `GET /glance` of this world. Keeps the newest four per account and world. |

### Approvals (`/api/worlds/:world/approvals`)

Players can't change money or items directly. A player's change is saved as
*pending* and counts only once the GM approves it. Changes the GM makes
alert the player, who can mark them right or dispute them.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/` | GM | Pending coin and items, disputes, alerts, recent decisions, `counts` |
| GET | `/mine` | player | My pending changes and alerts |
| POST | `/:id` | GM | `{action: approve\|edit\|reject\|revert, reason?, …}` |
| POST | `/:id/ack` | player | "Looks right" |
| POST | `/:id/dispute` | player | `{reason}` |

Settings: `playerChangesNeedApproval` and `gmChangeReason` (the GM must
give a reason when changing a player's things). `GET /` also lists recent
`transfers` (free gives; nothing to approve) and `counts.transfers` unseen.

### Giving and pictures (`/api/worlds/:world/inventory`)

Players give coin and items to each other, and move things in and out of
the party stash, without the GM's approval (setting `playerTransfers`,
default on). Every give is checked (you can only give what you have) and
logged for the GM.

**Sleight of hand.** A player moving coin or an item in or out of the party
stash or pouch can add `sleight: {d20?}` to `/coin/transfer` or `/:id/move`
(the d20 face they rolled at the table, or none to roll on the server). The
total is d20 + the sheet's Sleight of Hand. Every other player whose passive
Perception (sheet, else 10) meets or beats it notices: they get the move in
`/transfers` (`noticed: true`) and a `sleight-noticed` event. Nobody else sees
it, and the stash and pouch lines name no one. The GM always sees it, with
the roll and `noticedBy`. The reply carries `sleight: {d20, bonus, total}`.

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/coin/transfer` | player, GM | `{from?: "me" \| "party", to: accountId \| "party", amountCp, note?}`. Players give only their own coin or take from the party pouch. |
| POST | `/:id/move` | player, GM | `{to: accountId \| "party" \| "me", qty?}`. Moving part of a stack splits it; matching items stack. |
| GET | `/transfers` | all | Recent gives (players: theirs and the party's; a secret one only if they made or noticed it) |
| POST | `/transfers/seen` | GM | Mark them seen |
| GET/POST | `/coin-requests` | player | Ask a player or the party for coin: `{to, amountCp, note?, offerId?}` |
| POST | `/coin-requests/:rid/give` | player | `{amountCp?}`, defaults to what's left |
| POST | `/coin-requests/:rid/decline`, `/cancel` | player | |
| POST | `/images` | player, GM | A PNG, JPEG, GIF or WebP, at most 2 MB, as raw bytes (`Content-Type: image/*`) or JSON `{dataBase64}` → `{id}` |
| GET | `/images/:id` | | Only for people who can see an item that uses it |
| GET | `/overview` | GM | The Players page in one answer: `players[]` (`id`, `character`, `player`, `cp`, `items[]`, `waiting`) then `party` (`cp` or null when the pouch is off, `items[]`) |
| GET | `/summary` | player, GM | Mine and Party for the Inventory header: `mine {cp, kinds, qty}` and `party {cp, purse, kinds, qty}` |

Items take `image`: an upload id or an `https://` link.

### Library sharing (`/api/worlds/:world/libshare`)

One answer for every page, file and folder: who can see it. `party` (everyone),
`players` (chosen players only) or `gm`. Per-player page shares use the page
shares of `features/sourcekeys`; a file share is its own row; a folder rule
covers the pages and files in a folder, including ones added or moved in later
(read live, so nothing goes stale). A rule with an empty path covers a whole
source; it is only made when `whole: true` is sent, never from a missing path. Classified items can never be shared, broker
items are refused until their level is changed, and a folder rule skips both.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/overview` | GM | `players[]`, `pages{id: {mode, to, via}}` (pages shared by a share or rule), `files{id: {mode, to, via}}` (every file), `folders[]` (the rules) and `shared[]` (everything players can open now) |
| GET | `/preview` | GM | `?kind=page\|file\|folder&id=` (folder: `&sourceId=&path=`, or `&whole=1` for a whole source): counts, what is skipped, whether the page has classified text or parts players will not see |
| PUT | `/share` | GM | `{kind: page\|file\|folder, id \| sourceId+path (or sourceId+whole: true), mode: party\|players\|gm (folder: also off), players?, notify?, confirm?, withPage?, withFiles?}`. A folder, or an item with classified text, answers 409 `needsConfirm` until `confirm: true`. `notify` records it as new from the GM and sends a `libshare-new` event to the people it is for. |
| GET | `/new` | player, GM | What was sent or shared with this player (checked again on every read), newest first, with `isNew`; the GM gets the send log |
| POST | `/seen` | player | Marks everything seen |

### Money (`/api/worlds/:world/money`)

GM only. See [MONEY.md](MONEY.md). Amounts are in copper.

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/` | GM | `{coins, coinList, pricePct, lootFollows, basis, modules, shop, groups: [{id, title, rows: [{name, cp, note?, from, now}]}]}`: `cp` is the book price, `now` the price here as text |
| PUT | `/` | GM | Any of `{coins, pricePct, lootFollows, basis}` → the same, plus `repriced` (items that took the new module's price) |

### Shop (`/api/worlds/:world/shop`)

Shops, the item database they stock from, and buying. See
[SHOPS.md](SHOPS.md). Guests get 403 everywhere. Prices are in copper.
Players only ever get the player view: shops that are not hidden, an open
shop's visible lines, the keeper's public card; a hidden shop is a 404.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/config` | player, GM | `{approval, sellBack, sellPct, partyPay, coins, kinds, sizes}` (GM also `model, types, rarities`) |
| GET | `/items` | GM | `?q=&type=&rarity=&source=&tag=&limit=&offset=` → `{total, all, items[], sources[], tags[]}`. The first call seeds the SRD items. |
| GET | `/items/:iid` | GM | One item |
| POST | `/items` | GM | `{name, type?, category?, rarity?, cost? ("15 gp") or costCp?, weight?, description?, properties?, attunement?, tags?, gmNotes?}`; 409 on a name already there |
| PATCH | `/items/:iid` | GM | The fields to change |
| POST | `/items/:iid/duplicate` | GM | `{name?}` → a custom copy |
| DELETE | `/items/:iid` | GM | Also removes its stock lines |
| GET | `/sources` | GM | Game modules with items to import, and their credit lines |
| POST | `/items/import` | GM | `{type: module, module}` \| `{type: json, json}` \| `{type: csv, csv}`, plus `onDuplicate: skip\|update`, `preview`, and for files `source`, `sourceLabel`, `attribution` → `{added, updated, skipped, errors[], sample[], duplicates[]}` |
| GET | `/items/export` | GM | `?format=json\|csv` |
| GET | `/shops` | player, GM | The list (players: open and closed shops only), each with `group` and `here` (in the party's town), plus `here` (GM: `{townId, name, via, at}`; players: `{name, description, prices}`) |
| GET | `/shops/:sid` | player, GM | One shop; the GM's has `keeper.secret`, `haggle`, `gmNotes`, hidden lines and line `gmNote`s |
| POST | `/shops` | GM | `{name, kind, description?, keeper?, locationPageId?, markupPct?, haggle?, gmNotes?, status?, restock?: {rule: manual\|days, days}, sellPct?, townId?, goldCp? (null: never runs out), barterPct? (0-90), hereStatus?: open\|closed\|stay, hours?: {always, from, to} (minutes after midnight), entry?: {kind: none\|fee\|password\|secret, feeCp?, password?, hint?}, stock?: [{itemId, qty? (null: unlimited), priceCp?, hidden?, gmNote?}]}` |
| PATCH | `/shops/:sid` | GM | The fields to change |
| POST | `/shops/:sid/status` | GM | `{status: hidden\|closed\|open}` |
| DELETE | `/shops/:sid` | GM | 409 while purchases wait |
| POST | `/shops/:sid/stock` | GM | One line or `{items: [...]}`; an item already stocked adds to its line |
| PATCH/DELETE | `/shops/:sid/stock/:stid` | GM | `{qty?, baseQty?, priceCp?, hidden?, gmNote?}` |
| POST | `/shops/:sid/restock` | GM | Every line back to its usual quantity |
| POST | `/shops/:sid/stage` | GM | `{show}`: the stock as a stage card (shown on the players' TV with `show: true`) |
| POST | `/shops/:sid/keeper-page` | GM | Save the keeper as a GM-only NPC page and link it |
| POST | `/keeper` | GM | `{shopId?, kind?, seed?, race?, gender?, savePage?}`: a keeper from the NPC generator (given to the shop when `shopId`) |
| POST | `/generate` | GM | `{templateId? (a shop template: its kind, always-stocked items and guide), kind, stock? (item names always stocked), size, townId? (takes its size), level?, theme?, guide?, seed?, count?, name?, enrich?, save?, status?}` → `{draft}`, or with `save: true` also `{shop}` (hidden unless `status`) |
| GET | `/pay-options` | player, GM | Like the broker's: `self {cp, available}`, `party {cp, available, allowed, reason}` |
| POST | `/setup` | GM | `{townId}` or `{name, size?, pricePct?, description?}`, with `kinds: [...]` (up to 24), `level?`, `here?`: one stocked shop per kind in that location → 201 `{town, here, shops}`. They open when the party arrives, or at once when it is there. 409 when a new location's name is taken |
| POST | `/shops/:sid/buy` | player, GM | `{stockId, qty?, from?: self\|party, to?: me\|party, expectCp?}` (`expectCp`: the total the buyer saw; 409 if it costs more now) → 201, or 202 `{pending: true}` with `shopApproval`. 402 not enough coin, 409 sold out or closed, 404 hidden. |
| POST | `/shops/:sid/sell` | player | `{itemId, qty?}` (an approved item of yours or the party's) → 202; with `quote: true` nothing is saved: `{known, pct, unitCp, totalCp, afford}`; 403 unless `shopSellBack` |
| POST | `/shops/:sid/haggle` | player | `{stockId, pct}` → `{accepted, mood: agreed\|grudging\|refused\|insulted\|never, pct, counter, message, deal}`. 403 with `shopHaggle` off, 409 with a deal already on that line, 429 after a haggle on that line this game day |
| GET | `/shops/:sid/memory` | GM | The keeper's memory: `{goldCp, barterPct, repEffect, players: [{accountId, name, rep, standing, repPct, spentCp, soldCp, purchases, hagglesWon, hagglesLost, note, lastAt}], deals: [...]}` |
| PUT | `/shops/:sid/memory/:aid` | GM | `{rep? (-100..100), note?}` for one player |
| POST | `/shops/:sid/deals` | GM | `{accountId, stockId? (blank: the whole shop), pct (1-90), days? (blank: until used), note?}` |
| DELETE | `/shops/:sid/deals/:did` | GM | Cancel a deal |
| POST | `/shops/:sid/present` | GM | `{to: [accountId] \| 'all', message?, open?}`: the shop pops up on those players' screens (live event `shop-present`). 409 for a hidden or closed shop unless `open: true`, which opens it |
| GET | `/towns` | GM | Towns (locations) with `pricePct`, `prices` (in words), `size`, `description`, `gmNotes`, `locationPageId`, `here`, `shops` (with `hereStatus`), plus `here` |
| GET | `/here` | player, GM | Where the party is: GM `{here: {townId, name, via, at} \| null}`, players `{here: {name, description, prices} \| null}` |
| POST | `/here` | GM | `{townId \| pageId \| name, via?: gm\|travel\|session-log}` moves the party there (its shops open per `hereStatus`, the last town's hide); `{townId: null}` leaves town. 404 when no town matches → `{here, left, opened, closed, hidden}` |
| POST | `/templates/describe` | GM | `{text}` → `{blocks}`: template blocks from a plain description (no model) |
| POST | `/shops/:sid/enter` | player | `{password?}`: get in (fee from own coin → 402 when short; wrong word or secret way → 403) |
| POST | `/shops/:sid/entries` | GM | `{accountId, inside}`: let a player in, or turn them out |
| GET | `/templates` | GM | Shop templates: `{id, name, shopType, kind, stock, guide, priceNotes, blocks}` |
| POST | `/shops/:sid/template` | GM | `{name?}`: save the shop as a shop template (kind, shelves, markup, top rarity, feel) → 201 `{template: {id, name}}` |
| POST | `/towns` | GM | `{name, size?, pricePct? (-90..500), description?, gmNotes?, locationPageId?, shopIds?}` |
| PATCH/DELETE | `/towns/:tid` | GM | Change a town (its shops' prices follow live); deleting leaves its shops at their own prices (and the party on the road if they were there) |
| GET | `/orders` | player, GM | Players: their own; GM: all (`?status=pending`) |
| POST | `/orders/:oid` | GM | `{action: approve\|reject, priceCp?}` (`priceCp`: a sale's total) |
| POST | `/orders/:oid/cancel` | player | Take back your own pending purchase or sale |

A player's `GET /shops/:sid` prices are their own: each line has
`listPriceCp` (everyone's price), `priceCp` (theirs, after reputation and
their best deal) and `dealPct`; the shop has `town` (`{name, description,
prices}` in words), `haggles` and `you` (`{standing, repPct, deals}`).

Live events: `shop` `{id}` (to players only for shops they can see or just
lost), `shop-order` (GM and the buyer), `shop-items`, `shop-towns` and
`shop-haggle` (GM), `shop-present` `{shopId, shopName, keeper, role,
message}` (only the players it was sent to), and the usual `coin`, `item`,
`item-removed`, `approval`. Settings: `shopApproval`, `shopPartyPay`,
`shopSellBack`, `shopSellBackPct`, `shopHaggle`, `shopRepEffect`. MCP:
`search_items`, `list_shops`, `read_shop`, `create_item`, `edit_item`,
`generate_shop`, `create_shopkeeper`, `stock_shop`, `set_shop_status`,
`list_towns`, `set_town`, `shop_memory`, `give_shop_deal`, `present_shop`.

From code (another feature), `presentShop(d, worldId, shopId, { to, open?,
message? })` from `features/shop/index.ts` does what `/present` does.

## Locks and Hidden Finds (`/api/worlds/:world/locks`)

A locked page is stored GM only whatever its source or an edit says, and opens through its lock alone ([LOCKS.md](LOCKS.md)).

| | |
|---|---|
| `GET /` | GM: every lock, find, answer and who found it. Others: the doors, their finds and their own pages |
| `POST /things`, `PATCH/DELETE /things/:id` | Make, change or remove a door or a find (GM) |
| `POST /things/:id/open`, `POST /things/:id/reset` | Open it without solving, or close it again (GM) |
| `GET /pages/:pid`, `PUT /pages/:pid/owner` | What locks a page; whose private page it is, `{accountId \| null, inside?}` (GM) |
| `GET /parts[/:pid]`, `PUT /parts/:pid`, `DELETE /parts/given/:id` | The hidden parts of pages; `{key, players}` who reads one (GM) |
| `GET /suggest`, `POST /suggest/look` | What Minerva suggests to share, as cards; have her read more, in the background (GM) |
| `POST /suggest/:id/approve`, `POST /suggest/:id/deny` | `{players}`: give it to them; or don't suggest it again (GM, never an assistant) |
| `GET /suggest/candidates` | The same suggestions for an assistant, and how many things are not read yet (GM) |
| `PUT /suggest/names/:accountId` | `{names}`: what else a player is called in the GM's notes (GM) |
| `POST /reveal` | `{pageId \| partId, on}`: its player (or the GM) shows it to everyone, or hides it again |
| `PUT/DELETE /pin`, `DELETE /pins/:aid` | The player's own PIN; forget a player's PIN (GM) |
| `POST /people/:aid/open` | `{pin}`: that player's pages, in this answer only |
| `GET /here?at=`, `POST /marks/:sid/touch` | The marks at one place; find one |
| `POST /things/:id/answer` | `{answer}`: a word, or a list of rune numbers |

PINs, answers and marks refuse a request an assistant makes.

## Library admin (`/api/admin`, admins only)

| Area | Endpoints |
|---|---|
| Overview | `GET /overview` (counts, sources, recent sync runs, system), `GET /audit`, `GET /backup` (a `.tar.gz` of the database and recordings; `?db=1` for the SQLite file alone) |
| Accounts | `GET/POST /accounts`, `PATCH/DELETE /accounts/:id`, `POST /accounts/:id/reset-code` |
| Worlds | `GET/POST /worlds`, `DELETE /worlds/:id` (`{confirm: true}`), `GET /worlds/:id/members`, `PUT/DELETE /worlds/:id/members/:account` |
| Connectors | `GET /connectors` (id, label, description, form fields) |
| Sources | `GET /sources`, `GET/POST /worlds/:id/sources`, `PATCH /sources/:sid` (secrets come back as `••••`; send them back unchanged to keep them), `DELETE /sources/:sid[?pages=1]` |
| Sync | `POST /sources/test` `{kind, config}`, `POST /sources/:sid/test`, `POST /sources/:sid/sync` (202, background; `?wait=1` waits), `POST /sources/:sid/stop`, `GET /sources/:sid/runs`, `GET /runs/:rid` (log) |

## MCP (`POST /mcp`)

Streamable HTTP, stateless, JSON replies. Use a scribe key as the bearer
token.
- **A read key** lists the read tools: `world_info`, `list_pages`,
  `read_page`, `search_library`, `list_people`, `get_live`,
  `list_calendar`, `ask_broker_quote`, `list_broker_requests`,
  `list_broker_offers`, `list_transfers`, and more.
- **A GM's write key** also lists: `save_page`, `add_person`, `add_quote`,
  `schedule_session`, `send_quick_event`, `add_item`, `add_coin`,
  `decide_request`, `broker_answer`, `send_broker_offer`, `add_broker_note`. `add_item` takes a `reason`.

Each tool calls the API above with the caller's key, so the same
visibility rules apply. Settings to paste into Claude, Cursor or Claude
Code come back from `/api/join` and `/api/keys` (`mcp.config`,
`mcp.claudeCode`).

## Models (`/v1`)

`/v1/models`, `/v1/chat/completions` and `/v1/embeddings` pass through to
the chat and embeddings jobs. Only the GM and the admin (signed in) may call
them, plus accounts and keys the admin lists with `PUT /api/admin/models/access`
(see [SECURITY.md](SECURITY.md)).

## Search

`GET /api/worlds/:world/search?q=&kinds=&limit=` is one ranked list over library pages, people, game module terms, transcript lines, session log entries and items. `kinds` is a comma list of `page,person,term,transcript,log,item`. Each result has `kind, id, title, snippet, snippetHtml, titleHtml, link, score` (`link` is a path under `/w/:world/`). Players only get what they may see: player copies of pages, shared people, published log entries, players' transcript lines, their own and the party's items. With an embeddings model (the `extra` job) page results are merged with nearest-meaning matches; `semantic=0` turns that off. MCP tool: `search_world`.
