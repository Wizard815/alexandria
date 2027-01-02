# Changelog

Each release has fuller notes in [docs/releases/](docs/releases/). Versions follow
semver; a version with a `-` is a pre-release.

## Unreleased

### Added
- A small model for quiet nights: the daily story bible batch uses it when at most 40 pages changed (world setting
  `modelsBigAt`), and loads the big story bible model only for more ([docs/MODELS.md](docs/MODELS.md))
- Minerva suggests which hidden pages and parts could go to which player, and the Game Master approves or keeps each one
  hidden ([docs/LOCKS.md](docs/LOCKS.md#let-minerva-find-what-to-share))
- Player-only info, in the Base System ([docs/LOCKS.md](docs/LOCKS.md)): give a hidden part of a page (a LegendKeeper secret,
  a secret block, a hidden fact) or a whole page to one player, kept through every sync; players set a PIN to read theirs
  from a guest account, and can show a note to everyone and hide it again
- Locks and Hidden Finds: lock a page behind a code word, riddle, shuffled letters, cipher wheel or runes; hide marks around
  the library and the app that give texts, items, coins or a page; and sell a hint or the answer through the Broker
- Shops are easy to find: players get a card on their home page with the shops
  of the town they are in, and a message when they arrive. Set up a location
  makes a town's shops in one press. Tidier shop pages on phone and computer,
  with search and sort for players and the shop editor in four short parts
  ([docs/SHOPS.md](docs/SHOPS.md))
- Shops: spell scrolls of every spell, +1 to +3 weapons, armor, shields and
  ammunition, stronger healing potions and giant strength items in the item
  database (worlds already in play get them once); staples on every kind of
  shop's shelves; what a shop offers shows before you sell; the Haggle dialog
  hints how the keeper takes to bargaining
  ([docs/SHOPS.md](docs/SHOPS.md))
- The GM picks the default voice on Setup → Models (Voice card: dropdown, test phrase, Hear it), within the admin's GM access level ([docs/MODELS.md](docs/MODELS.md))
- Gems and art in rolled loot, and the item prices Minerva names, follow the
  world's price level ([docs/MONEY.md](docs/MONEY.md))
- Money page (World → Money): pick the coins the world uses, set its price level
  with a slider, choose whose prices are the standard, and see what goods,
  magic, crafting and services then cost ([docs/MONEY.md](docs/MONEY.md))
- Tavern games: buildings with their own tables. A new building (casino,
  tavern, inn, gambling den or hall) starts from a ready-made layout (five
  come with the Tavern games mod; mods add more under
  content.tavernBuildings), from tables the GM lists, or rolled from its
  size. Each table can take the crowd, just the House or up to n gamblers;
  tables can be added, removed or made high limit later, and a building can
  be saved as a ready-made layout
- Tavern games: an empty table with just the House, waiting for players
- Music tagger step 2, tags: Sound → Tags scores every heard track against a
  tag list of about 50 tags (category, subcategory, type, mood, setting,
  extras), the GM fixes them with ✓ and ✗, and a tag learns from 5 yes and 5
  no fixes; "Sounds like this", tag packs (export and import), mood map spots
  from tags for tracks with none
- Music tagger step 3, music by mood: Auto, Half (default) and Manual modes;
  a fight starting or ending and the party arriving in or leaving a town ask
  for music; a card with Play and Skip on every GM page; skipped and recently
  played tracks go down the list; `play_music` takes a `vibe`, and mood picks
  use the tags too
- Music tagger step 4, genres from the web: artist and song from each file's
  tags or name, genres from the file, Wikidata and (with the GM's own token)
  Discogs nudge the tags; Bard still counts most
- Music tagger step 5, Spotify playlists: approve and label playlists, tag
  songs, and let the picker play songs on the GM's Spotify; only song name,
  artist and playlist are kept, and no model sees them
- Addon updates reach servers when the code changed but the version did not: a new image replaces a bundled addon
  whose files differ, Admin → Addons offers a source's same-version rebuild, and the new code runs without a restart.
  `scripts/addons/versions.json` and the `TestAddonVersions_*` tests make a code change without a version bump fail.
- Downtime, Encounters and Oracle (handwriting) ship as addon packages: the world clock's Pass days and the
  player sheet's Downtime module are slots; quick event templates draft through `templates/eventmaker.ts`; kinds of
  place moved to `core/places.ts`; the session log reads handwritten pages through `addLogSource`, and the spell
  import reads them through `setPaperReader`; the PDF reader moved to `core/pdf.ts`.
- Shop and items ship as an addon package: templates make shops through `templates/shopmaker.ts`, travel says
  where the party is through `core/arrivals.ts`, the assistants read item facts through `core/itemfacts.ts`, and
  the Compendium's New item is a slot. Quick generators moved to the Generators addon.
- Maps (battle board, fog, scenes) ship as an addon package: board shapes and distances moved to `core/grid.ts`,
  Minerva reads the fight's board through `readBoard`, the map vision check moved to `models/sight.ts`, and the GM
  phone and side-screen panels show scenes through slots. A package whose plugin's parent ships in the same package
  is built as an addon, not a plugin of itself.
- Lights ship as an addon package: the "Run a light scene" action goes through the lights API like the other
  actions, so Minerva's actions no longer need the lights code
- The clue board ships as an addon package: base pages show its pin button through a slot (`ui/Slot.tsx`,
  `WebFeature.slots`), and the journal's note editor and link finder moved to Minerva's folder
- Biblio ships as an addon package: the Base System no longer imports it (accepted requests on an article's page
  go through `core/pagewriters.ts`), so a Base System build leaves it out and worlds add it like any addon
- Problem reports: Admin → Problem reports lists them from every world (text
  that quotes a secret page stays hidden there); closed reports are dropped
  after 180 days (setting `auditReportDays`, 0 keeps them all)
- Battle board: Minerva plays creature turns from real token positions
  (reach, range, how far it moves, Dash, falling back, Pack Tactics
  advantage, long range, opportunity attacks); read_board, board_move_token
  and link_token tools; GM → Play → Battle board
- Token positions from Foundry VTT (module 1.1, with Material Plane minis),
  Roll20 (Mod and bridge 1.1, with or without Pro) and Owlbear Rodeo
  (extension 1.1), with moves back
- Table Link: a companion app on the GM's PC for Arkenforge and real minis
  (Material Plane sensor, screen look read by Oracle)
- Setting for how many transcript lines a creature turn reads (default 8)
- Square or hex grid on Alexandria's own map (the GM picks per map picture),
  with tokens that snap to it: the map is a battle board without any VTT,
  and creature turns count hex steps on hexes
- Table Link 1.1: IR touch tables (TUIO markers and touches), a camera
  (`--camera`, `--look photo|game`), and Read a picture on the Table Link page
  (phone photo, VTT or 3D game screenshot; angled photos are flattened from
  the grid's corners); Large and bigger creatures cover their squares from
  their stat block size
- Table Link corner markers: print four ArUco markers for the mat's corners;
  a photo with them is read on an exact grid drawn onto the picture (about
  half a foot off instead of about 5 ft in tests); photos and 3D game
  screenshots without markers get a second look on the grid the model found
- Blocks and Tree views for guides, macros and quick events; the quick-event builder keeps passive checks (no failure outcome) (#40)
- Base System builds: the Docker image compiles only the Base System; addons, plugins and rules ship as
  `.alxaddon` packages that install, turn off, update (one or all) and go back a version while the server runs.
  Admin → Addons, update sources (GitHub/Forgejo releases, a catalog.json, another Alexandria server), and the
  release attaches the packages and catalog.json. First packages: Crew, Discord, Foundry, Open5e, Owlbear,
  Roll20, Tavern games and 30 house rules for 5e worlds (docs/ADDONS.md)
- Addons per world: every world gets the Base System, and each world has its own addons on top. The admin sends
  an addon to worlds (Admin → Addons, Send to worlds…); the GM picks under World settings → Addons. Players are
  sent only their world's addon code, and an addon's routes, house rules and hooks answer only where it is on
- Prompt Shield, a plugin of AI models: a small classifier stops prompt injections and jailbreaks in what players type, leaves injected world text and tool results out, and sends flagged Broker questions to the GM with the Arbiter's price; runs over an API (the new `shield` job, text-embeddings-inference) or on the server's own CPU

- Tool picker, an optional plugin of AI models (the idea of getmytools): a model of its own (the new `pick` job) reads every tool and names the few each message needs; the assistant is offered those plus its core tools, or its usual list with them (Admin → Models → Tool picker, per chat kind, with a box to try an ask). Mistral Nemo 12B called the right tool 26 of 30 times with it, 22 without
- 3D dice are part of the Base System: when the app rolls for you (checks, initiative, hit dice, `/roll`, the GM's own dice), dice drop in and land on the real result. This device → Dice switches to plain numbers or none, and reduced motion skips the tumble. Guide: docs/DICE.md
- The d20 in the Tavern lands with the rolled number facing you; before, a neighbouring face could point at you more
- Accessibility and focus, an addon: each person picks their own fonts, spacing, high contrast, colour-blind colours, bigger buttons, no movement, one-hand layout, read aloud and spoken turns and rolls; a focus view shows a player only the turn, their HP, the last rolls, live captions and four big buttons; and the GM can give a player up to three times as long on timed prompts. Guide: docs/ACCESSIBILITY.md

### Fixed
- Drafting a recap never holds you up: the draft opens at once with what was recorded, the model writes into it in the
  background, and you can stop it, edit or approve meanwhile. When the model doesn't answer the draft says why and offers
  to ask again, and a second draft of the same session asks first ([docs/MODELS.md](docs/MODELS.md#ending-a-session))
- A session where nothing happened makes no recap, and a recap still waiting for you is never replaced. While one waits, a
  new session can't start: approve the recap, or press Carry on as part 2 to go on with the same session. Earlier drafts
  all stay on Recaps to pick from ([docs/MODELS.md](docs/MODELS.md#ending-a-session))
- The Game Master checking in alone no longer starts a game night, and ending a session no longer opens another one while
  people are still checked in
- Screens: pages that sat against the edge of the window now share one page layout, buttons and fields that
  missed their styling have it, small grey text is easier to read, the Game Master's tabs stay on one row on a
  laptop, pages jump less while they load, and on phones the Add button no longer covers the name field in Combat
- Fetch the latest release finds beta releases on a beta server (GitHub's own "latest" skips them), picks the
  highest version, and never removes a newer build. Who builds the apps, and how: docs/HOSTING.md
- Security check: players, guests and past admins could reach things they should not.
  GM text in nested or labelled markers, underlined headings or a callout's last line
  stays out of the players' copy; hidden foes, places, quests, factions, casinos, private
  spells and GM-only rules are no longer named to players; monster numbers stay the
  Game Master's in search, the Compendium and the helpers; a player's own downtime idea
  can't set its reward; an item that changed hands can't be sold or put back; recap
  titles and the day by day are checked before players read them; admin keys need the
  admin sign-in; imports check every redirect ([docs/SECURITY.md](docs/SECURITY.md))
- A player's build of the Mac or Linux app now waits for an admin's OK before anyone is offered it
  (`ALX_APPS_REVIEW_BUILDS=0` goes back to offering it at once)
- What happened last session: a recap that is written but not published no longer leaves players
  with table chatter. The Squire says it is not published yet and answers from the players' running
  notes, and the Game Master's screens offer to share a recap right after it is approved. The recap
  drafted when a night ends covers that night, also after a break, a server restart or an idle recording
- Combat: the turn stays with its creature when the order changes, a healed creature is no longer
  Defeated, damage typed on the sheet asks for the concentration save, and a player character stops
  at 0 HP. A long rest ends temporary HP
- Recordings: words said while the server restarts or the speech model is away are transcribed later
  instead of lost, and a stalled answer no longer holds up the model's queue
- The server no longer stops when a model hangs up in the middle of an answer or a tool server is not installed
- Hidden things that still showed: places in a travel check, towns of unheard rumours, hidden notes in
  play by post, a hidden challenge that was running, a room marked restocked. The audit log keeps the
  safety tools nameless and leaves out titles of players' private notes
- Updated DOMPurify, Vite and the desktop app's libraries with known holes, and dropped two unused ones
- Shops: the plain Shield was missing from every shop; hamlets sold plate
  armor; a blacksmith, enchanter or curio shop saved as a template came back as
  another kind; the Generate draft ignored world and location prices and could
  save a different shop than the one shown; a price change while buying
  charged the new price unseen; selling back where it was cheaper made a
  profit; many tiny purchases farmed reputation; an ordinary 10% ask insulted
  tight-fisted keepers
- A GM's always-on mic is a room mic by default, so players' watching Squires
  silently missed every roll call, damage and coin the GM spoke: the GM's
  Table (while recording), the pre-flight and the player's Squire panel now
  say so, with "It's my own mic" to fix it
- 15 prices in the built-in 5e 2024 rules did not match the SRD 5.2.1 (a longbow
  cost 5 gp, not 50; a hand crossbow 25, not 75; a chest 50, not 5; a dart 5 gp,
  not 5 cp). Item lists already filled from it are corrected; prices a GM
  changed stay
- A page that reloads on a live change no longer misses it when a world setting
  changes at the same moment (a shop's new prices reach players at once)
- The Squire's damage note counts temporary HP, and its notes fit on a phone
- An image built without the version build args reported 0.1.0-alpha.1; it now reads /app/VERSION
- Local 12B models find what they are asked for far more often (tested on
  Gemma 3 12B and Mistral Nemo 12B, 30 lookups): players can be named by
  character name in inventory and coin lookups (the error lists who is
  there), `get_inventory` returns the coin too and `owner=all` finds who holds
  an item, tool calls a model writes as text are made for it, an empty answer
  gets one more go, empty campaign-memory pages no longer crowd out the library
  matches, and the GM's questions about a player's things or about dates bring
  the live inventory and the world calendar with them
- Small models get the hard parts worked out by code: travel times stated in
  library pages ("two days by cart to Kelpford") are summed along the route,
  with the round trip and a check against the calendar event the question
  names; "list all" questions bring 12 pages plus the pages the best match
  names; an answer naming something that is nowhere in the notes is asked
  once more (creative asks are left alone)
- A closed tab no longer leaves a phantom person checked in on /live (and a
  table chat session that never ends): a check-in lasts 3 minutes
  (`ALX_PRESENCE_TTL_MS`) unless it is renewed by a new check-in or an open
  event stream

### Changed
- Faster on slow connections: pages, scripts and replies are sent compressed (`ALX_COMPRESS=off` turns it off),
  unchanged files are not asked for again, and the same question is not asked twice at once
- The app's fonts come from your own server, so it no longer contacts Google Fonts and looks the same without internet
- One Chats button in the bottom-right corner replaces the separate Chat,
  Assistant and Quick buttons (and the player's Squire button): every chat
  panel has the same tabs (Table chat, Minerva, Quick / Squire) and one chat is
  open at a time
- One Give or trade dialog for players replaces Trade…, Give / split… and
  Give coin…: leave "You want back" empty and it is handed over at once (to a
  player or the party stash), ask for something and it is a trade offer; one
  button per screen, and an item's row opens it with that item picked

### Fixed
- Phones: the table chat's message box and Send button stayed hidden at the
  bottom of the chat drawer
- The folded dock on phones showed a red dot for things already on the kept
  buttons, and a hidden quick chat showed a dot like an unread message
- Trades: coin typed in a way the app can't read (like "five gold") was sent
  as nothing; it is now refused with a hint
- Trades: asking for an item failed when the biggest stack of it had a change
  waiting for the GM, even with another stack free
- Sign-in: with Authentik off, the web app's sign-in check logged a 401 error
  on every page load (it now gets 204)
- Pictures in the assistant chats (GM and players): attach, paste or drop up to 4; a chat model that can see gets them, otherwise the Oracle describes them for it ([docs/AGENTS.md](docs/AGENTS.md))
- Voices: the Models page lists the voice model's voices (Kokoro/Argos, any self-hosted server with /audio/voices, OpenAI, OpenRouter, ElevenLabs) with a test phrase and Hear it; ElevenLabs speech; each player picks their Squire's voice ([docs/MODELS.md](docs/MODELS.md))
- Voice in players' chats: the mic (the world's speech model) and Read aloud (the voice model, their own replies only); `agentPlayerVoice` turns it off ([docs/AGENTS.md](docs/AGENTS.md))
- Session audit log addon: every change, crash, model call, app error and live event per table session, a health report with a verdict, Mark this moment, bug report and full log export, MCP tools; a Report a problem flag in the corner for the GM and players that sends their words with their recent error log, tracked open or fixed (docs/AUDIT_LOG.md)
- Build a missing app from source: when the server has no macOS or Linux build of its version, This device gives a one-line Terminal command that builds the app on that computer, installs it, and uploads the build, so the next person on that platform just updates (ALX_APPS_REVIEW_BUILDS=1 holds players' builds for an admin's OK)
- Mac updater: a double-click `Update Alexandria.command` on the Desktop that installs the newest Mac app from the server over the old one, or builds and shares it when the server has none; Skip this version, no automatic updates during a session or Pre-flight, and Go back to the previous build

## 1.5.0-beta.4 (BetaV1.5.4)

Notes: [docs/releases/BetaV1.5.4.md](docs/releases/BetaV1.5.4.md)

### Added
- Party travel: where the party is (map marker, place page), routes drawn leg by
  leg with terrain (mountains, swamps, river up or downstream) and distance in
  miles or km, proposals the party votes on, Travel a day (map, clock, log),
  a travel log for the GM and players that feeds the session log and the
  assistants, and points of interest made by hand or by Minerva.
  Trips for now or later (routes proposed per trip, one active trip, pause and
  pick up, swap direction), comments and votes on the route lines, live
  pointers while planning, editable log entries, a draggable party marker, and
  the party as a pin on a LegendKeeper map (both ways). Zone triggers on
  points of interest (a story event or a check for the party, one, some or
  picked players), pace on the Travel page, "time passes" with part of it on
  the road, and the marker walking the route.
  ([docs/TRAVEL.md](docs/TRAVEL.md)) (#87)
- Shops by location: a players' shop menu by kind, "Here in …" first, Party
  is here opens a location's shops, Spell scribe and Master craftsman kinds,
  shop templates with Blocks and Tree views, a world price level, and haggling
  with a Persuasion check (#85)
- Tavern games: dice and card games with players and NPC gamblers, 3D dice,
  casinos with hours, Simulate and Undo, behind the Tavern games house rule
  (#43)
- GM quick chat (Alt+K) and an optional ALT model for a second short answer
  (#86)
- Pre-flight redoes only what failed, with a refresh button per step and per
  model (#83)
- Parts: a feature.json for every feature (addon, version, needs), checked
  at start, listed at GET /api/admin/parts; no switches yet (#84)

## 1.5.0-beta.3 (BetaV1.5.3)

Notes: [docs/releases/BetaV1.5.3.md](docs/releases/BetaV1.5.3.md)

### Added
- Mods that change Alexandria: switches (gritty rests, long-rest hit dice,
  hidden death saves, Next day triggers), hooks on rolls, damage and "half
  the foes down", who a mod is for (table, GM, player), code mods the server
  admin approves (Admin → Code mods), and a mod editor with Blocks, Tree,
  File and an assistant box; 13 shipped rules that were words only now act
  (#63)
- House rules in a sentence: two-field form, on at once, always known to
  every assistant; Suggest extras adds a roll button (sheet, home, phone), a
  chat word and switches ("half mana on a long rest"); Minerva tool
  `make_house_rule`; mod phone widget panels; guide docs/MAKING_MODS.md (#35)
- The Squire watches the table (players turn it on in the Squire panel):
  while a session records, plain rules read the transcript and nudge that
  player with their roll bonus when the GM calls for one, a line about a name
  they can look up (with their own notes), and HP, condition and coin changes
  to approve with one press. No model calls (#80)
- Squire recall: "what did the crane note say?", "how much was the room?",
  "what was in the chest?" are answered from every recorded session the party
  heard (players' lines only, found by words with no model; the Arbiter orders
  them when there is one), with the session and time. The gist is free; the
  exact words are a History check with the shared roll prompt ("Exact words"
  under the answer, DC `squireRecallDc` 12, +3 for an earlier session; a miss
  locks that moment until the next session; `squireRecallRoll` off makes the
  words free). New player tool `recall_moments` (#81)
- Broker: the Arbiter (rerank job) gives a second look at questions. A public
  affiliation is sold ("who is he affiliated with?" gets the guild everyone
  knows) and held for the GM's review when GM-only text answers it better; a
  question only GM-only text answers stays a guarded secret. Without a ranker
  the word verdict stands (#81)
- Turn help in assistant mode: Minerva proposes each creature's turn (temper
  by a real d100, dice rolled, Approve/Reroll/Dismiss or auto), and each
  player's Squire offers options on their own turn (`creatureTurns`,
  `squireTurnHelp`) (#70)
- Session wrap-up page (Prep) and Add a note on the ending card: notes for
  the next sessions, for Minerva, every player or one player, go into the
  session cache (#76)

### Changed
- Ending a session waits for the recap: once the table chat ends and the
  recording stops the session is "ending"; the model drafts the recap and
  the GM edits and approves it (or approves it as is); the session cache seal
  and the after-session batch run on that approval. World setting
  `recapClosesSession` (#76)
- Outside a session no model stays loaded by itself: using any role (a
  question, a search, speech, Historian, Arbiter) loads its model, and it is
  unloaded again once idle (`outsideIdleMinutes`, 10 by default). Keep loaded
  only holds models while a session is in play (#77)
- Session recap leak check: Arbiter (the rerank model) is now the model judge
  when it is set, with no thinking; it drops GM lines the players already
  know, reads GM notes that say "he" or "she", and catches reworded leaks and
  hints (66 of 66 test lines right with bge-reranker-v2-m3). The audit model
  is the fallback, or runs too with `ALX_LEAK_JUDGE=both` (#79)
- Minerva answers lookups 2-4x faster: no thinking once tools have run
  (questions that ask her to make or weigh something still think), and more
  of the two best library matches up front; search questions keep their
  embedding for an hour (`ALX_QUERY_EMBED_CACHE`) (#70)
- Faster loading: pages load their code on first visit (first load 668 →
  274 KB gzipped); every page is still kept for offline use (#70)
- Search: vectors are held once in memory and big worlds scan them on worker
  threads, so many searches at once no longer stall the server
  (`ALX_VECTOR_WORKER_AT`) (#70)
- World calendar: fits phones, colours by event kind, day by day saves live
  (#75)
- Calls to a local Argos server name the app and each call's priority, so
  background work never pushes another app's model out

### Fixed
- Active mode heard nothing the GM said with an always-on GM mic, which
  counts as a room mic: the recording setup now asks who a GM mic hears (just
  me, or the whole table), and the Active page warns and fixes it in one
  press (#78)
- Active mode no longer tries to play a sound effect the sound library does
  not have (#78)
- Android: the in-app update, widget links and notifications work again (#69)

## 1.5.0-beta.2 (BetaV1.5.2)

Notes: [docs/releases/BetaV1.5.2.md](docs/releases/BetaV1.5.2.md)

### Added
- The rebuilt weave: Weaving bench (weave two known spells to find a new
  spell's recipe, weaves a day from Intelligence, mana cost by level reached,
  catalysts), Your tree view that grows from the character, Reach higher /
  Branch sideways, scrolls open spells for study, Arcana reads a miss, mighty
  spells take three, level-up recipe picks; the material scan reads 2014 and
  Open5e wording (#52, #55)
- One version per spell, item or monster name in the Codex and Compendium:
  the newest source wins, the rest are Alternatives the GM may allow or use;
  all 526 spells counted once (#52, #55)
- Free spells the Game Master bestows, studies at once, player spell import
  with Game Master approval (#50)
- Simpler menus: every main page one tab away, More per area, Crew hub, one
  row of tabs for players on desktop (#49, via #56)
- Squire one tap from every player page, scripted lookups, caveman voice (#48)
- Rests refill the sheet: short rest uses and hit dice cards, long rest full HP
  and slots (`sheetHitDiceLong`); Compendium cards on the Character module (#48)
- Clue boards link library pages, Compendium entries, notes and map pins; the
  journal tags pages, shares notes and branches goals (#49)
- The full Game Master app on phones: 40px targets, 16px inputs, 12px text,
  the tab strip scrolls to the open page; `e2e/gmmobile.mjs` (#56)
- Transcription V2: each person picks where their mic is transcribed,
  Moonshine on the processor, All / Mine view (#44)
- LegendKeeper: upload the project's export (.lk) on the source. The Game
  Master has every page in seconds; players get each page once LegendKeeper's
  API has said who may see it, and that check reads no text the export has
- Skills and bonuses on every player's sheet: abilities, saves, the 18 skills,
  initiative and passives, each with what makes the number (proficiency, items,
  effects, conditions, GM edits); every roll prompt starts from it, and the
  weave's Arcana roll reads it with advantage or disadvantage (#61, #71)
- World calendar: moons, party / GM-only / private events, tags and search,
  year, month, week and day views, a day-by-day session log (#62)
- Live words as you speak: your own lines show while you talk, a banned-word
  list for the players' transcript, Moonshine keeps the ends of lines (#54)
- Pre-flight: get a session ready without starting it; the assistant can run
  it when asked (#59)
- Session cache: the assistants keep notes for themselves (Minerva one shelf,
  each player's Squire its own) and read them first on every message, so a page
  they already read needs no second search (a follow-up went from 3 model
  rounds to 1 on Hy4 Flash). A page or rule an answer quoted is kept on its
  own; `cache_keep`, `cache_lookup` and `cache_drop` let the assistant manage
  it. When a session ends the shelf is saved with that session (searchable
  later), notes unused for two sessions leave the live shelf, and its search
  index is made after the session's batch. **Review before the session**
  (Run → Session cache) brings notes up to date with changed library pages and
  writes each player's Squire prep (last session, open goals, sheet, notebook)

### Changed
- A player's table helper (the Squire's full chat) answers most questions in
  one model call, about 1.5-3 s on Hy4 Flash instead of up to 40 s: the rules
  passages, people, session log, transcript lines and coin it used to search
  for come with the question, it thinks only for sums and prices, it gets at
  most three rounds of tools, and repeat calls are skipped. Tool answers are
  shortened to fit the context window instead of being cut mid-way. Each reply's
  timings now list every model round (tokens, thinking, tools, cost)
- Embeddings and the story bible no longer send model calls all day: by
  default they run during a session, and what comes in at other times goes as
  one batch when the session ends, once a day (04:00, `modelsDaily`), or on
  **Update now** (World settings → Background model work). `embedRuns: always`
  keeps the old behaviour (#58)
- Embeddings for a new world, an import or a first embeddings model run as one
  bulk build per world (big batched requests, a progress bar, resumable)
  instead of a few pages every 20 seconds; story bible fact vectors carry on
  where they stopped after a restart
- The story bible reads a world about 6 times faster at a quarter of the cost:
  short pages share a chat call, OpenRouter models are asked not to think, and
  the background reader keeps every model slot busy (`ALX_BIBLE_PACK`)
- No more multi-second freezes on big worlds (measured on 3,700 pages): the
  classified-text guard keeps its index per page instead of remaking it
  before every model request, and warms it in small steps after a sync;
  saving or uploading a page rebuilds only the player copies of pages that
  name it; the library tree no longer slows down with the square of its size.
  `scripts/route-times.ts` times every page of the app on a copy of a database

- Model tasks that sum up or reshape given text (session summary, session log,
  template, encounter and spell drafts, arc and status notes) no longer ask the
  model to think first unless the job's `reasoning` option is `on`: 3-9x faster
  on hy4-flash with the same output, and the encounter draft no longer needs a
  second call after its thinking used up the limit
- Minerva reads pages as text: tool answers lose editor blocks, HTML copies of
  snippets and empty fields before they reach the model (45-60% smaller; a
  question that took 7 model calls and 128k tokens took 5 and 66k)
- `scripts/models-real.ts` times every model feature against real models

### Fixed
- Library pages that share a name: the newest wins everywhere (links, player
  copies, guides), and an edit made in the Library goes back to the source
  (#66)
- App builds carry the version in their file names, so apps on 1.5.0-beta.2
  are no longer offered the same build again (#64); the macOS app links with
  the speech engine (#72)
- "Do you remember who..." is a question to the Squire, not a request to save
  a note (#70)
- The quick Squire answers how many weaves are left from a script, not a guess
- A player's assistant pins to their own clue board and asks the GM for a
  spell they want to learn (it used to say only the GM could)
- Phones: Compendium and Rules labels are at least 12px, Crew card links are
  40px tap targets (#56); `e2e/mobile.mjs` runs in CI
- The live session summary no longer loses its "Right now" and "Open threads"
  sections on a long night: it is told when it nears its length limit, and a
  summary still too long is cut inside "So far"
- The rules check no longer flags a rule that was only named ("roll
  initiative") over a mistake about another rule: a bare mention is not sent to
  the model, and the model judges only the named rule (12 of 12 right on
  hy4-flash, was 10; every real mistake still caught).
  `scripts/session-sim.ts` counts a recorded session's model calls per hour
- Changing a page's aliases now updates the links other pages make to it
- An encounter draft is no longer thrown away over one coin amount or
  quantity out of range
- The leak guard no longer refuses pages whose links read differently in the
  Game Master and AI copies ("[[Timeline]]" and "[[Timeline · Notes|Timeline]]"),
  and pages it refused under the old rule are tried again after the update
- LegendKeeper: the first page of a resource has the resource's name
  ("Timeline", not "Timeline · Notes"), so links to it keep their text
- Links by name no longer find a source page by the file name it was first
  saved under after its title changed
- Admin → Worlds shows pages left by a removed source and removes them on
  request; removing a source now removes its pages by default
- New sources sync every hour by default
- Admin → Models refuses an embeddings model for a job that writes text
  (Minerva, yes/no checks, story bible...) and flags one already set
- The "First run?" hint is printed only while there is no account

## 1.5.0-beta.1 (BetaV1.5)

Notes: [docs/releases/BetaV1.5.md](docs/releases/BetaV1.5.md)

### Added
- Game Master's Table as the session splash page (#12)
- Modular player sheet, Game Master party status bar (#11); Stats module and
  character import house rule (#21)
- NPC encounters (#5); story events by place, quick event and spell templates,
  template chats (#9); story events as Blocks and Tree views (#31)
- Shops: towns, keeper memory, haggling (#7); trade offers and alerts (#17)
- House rules mod kit with starter templates (#14); Open5e as a house rule (#27)
- DownTime activities (#20); DownTime random events, travel days, event packs (#29);
  "What were these days?" day split and downtime days per player (#42)
- MANA spell system as a house rule: mana costs by level, study, spell tree by
  school in the Codex (#3)
- Initiative roll button with crits (house rule), players first, HP/AC reveal,
  ally health and mana, @mention from the turn order (#38)
- Biblio, a world library Alexandria hosts itself (#36)
- Handwriting intake: Oracle reads handwritten notes into the library (#41)
- Compendium of every spell, weapon, item, monster and rule (#37); share entries,
  transcript lines, replies and combatants to chat as cards (#46)
- World sources: World Anvil, Notion, Obsidian, Obsidian Portal (#18); Open5e books
  and the 5e SRD API (#23); refresh world job and Knowledge page (#6); fast bulk
  index (#2)
- Minerva's Assistant overhaul: thoughts window, approvals, tool use (#4);
  assistant audit: sheet, fog, map vision, codex, session prep, NPC voices (#15)
- Squire quick helper on a small second model (#13); Game Master first model
  queue (#16); named AI roles and per-player Squire names (#28); assistants keep up
  with new house rules, items and templates (#30); chats as a folder tree (#8)
- Switch models mid-session with failover notices (#33)
- Discord bot (#22), Owlbear Rodeo extension (#24), Roll20 bridge (#19), Foundry
  VTT bridge (#26)
- Foldable and phone layouts (#25)
- Apps: widgets, notifications, offline, dice, tray, invite links, share,
  self-updates (#10)
- Live transcription: sound-alike name repair, voice gate, faster whisper.cpp
  chunks, and a see-through corner overlay (#39)

### Changed
- Default mana costs per spell level are now 0, 2, 3, 5, 6, 7, 9, 11, 13, 15, and
  the mana pool house rule (1.2.0) matches them (#3)
- License moved from MIT to PolyForm Shield 1.0.0 (#32)
- Game Master, TTRPG and 5e terms throughout, with a one-time data migration and
  redirects for old links (#34)

### Fixed
- CI installs ffmpeg so the recording tests run (#1)
- Live suggestions race (#4)

## 0.1.0-alpha.1 (AlphaV1)

Notes: [docs/releases/AlphaV1.md](docs/releases/AlphaV1.md). First build to try at
a real table.
