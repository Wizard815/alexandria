# Music tagger

The music tagger tags your music library by how it sounds, so the sound board
can pick music by vibe. It is a plugin of Sound (`features/vibetag`) and is
built in steps:

1. **Listening:** Bard listens to the library and keeps what it heard; a timing
   run tells you how long your whole library takes.
2. **Tags:** each heard track gets tags from what it sounds like, and you fix
   them on **Sound → Tags**. Each tag learns from your fixes.
3. **Music by mood:** music is picked by its tags when a fight starts or ends,
   the party arrives in a town or leaves it, or Minerva plays a vibe, in
   **Auto**, **Half** (the default) or **Manual** mode.

4. **Genres from the web:** each file's artist and song (from its tags, else
   its name) are looked up on Wikidata and, with your own token, Discogs. The
   genres nudge the tags; what Bard hears counts most.
5. **Spotify playlists:** approve playlists, label them, tag songs; the picker
   can then play songs from them on your own Spotify. Only song name, artist
   and playlist are used.

## How it listens

**Bard** is the music listener: a CLAP model (`laion/larger_clap_music_and_speech`,
Apache 2.0) that puts audio and words in one space, so a track can later be
scored against tags like "tense orchestral battle music". It runs on CPU in its
own small service, [`bard/`](../bard/README.md), because its runtime does not
load on the Alpine image Alexandria uses.

For each track Alexandria:

1. Reads its length with `ffprobe` and cuts three 10-second clips with `ffmpeg`,
   at 20%, 50% and 80% of the track. A track under 30 seconds gives one clip.
2. Sends the clips to Bard (48 kHz mono) and keeps one vector per clip plus
   the track's average.
3. Keys them by the file's content (its size and first and last 64 KB), so a
   moved or renamed file is never heard twice. A re-encoded file is new.

The music library is the server's (`ALX_DATA_DIR/music`), so what Bard heard
is shared by every world. Only one run goes at a time.

## Set it up

1. Start Bard: `docker compose --profile bard up -d` (see
   [bard/README.md](../bard/README.md)). The first use downloads the model
   (about 780 MB) into `data/bard-models`.
2. In **Admin → Models**, set **Listen (Bard)**: URL `http://bard:8095`, model
   `music-speech`. Press **Test**. Or set `ALX_MODEL_LISTEN_URL` and
   `ALX_MODEL_LISTEN_MODEL`.
3. Open **Sound → Tagger** as the GM.

```bash
# librarian/.env
ALX_MODEL_LISTEN_URL=http://bard:8095
ALX_MODEL_LISTEN_MODEL=music-speech
```

## Timing and listening

- **Time 50 tracks** listens to 50 tracks spread over the library (again, even
  ones heard before) and says how long a track takes and how long the whole
  library would take.
- **Listen to the library** listens to every track Bard has not heard yet.
  **Stop** ends a run; what was heard is kept.

Measured on a 4-core cloud CPU with 3-minute MP3s: about 1 second a track
(0.3 s for ffmpeg, 0.65 s for the model, 3 clips), so 1,000 tracks take about
17 minutes. Bard uses about 1.2 GB of RAM while a model is loaded and unloads
it after 10 idle minutes.

API (GM only): `GET /api/worlds/:w/vibetag/status`,
`POST .../vibetag/time { count }`, `POST .../vibetag/listen { limit? }`,
`POST .../vibetag/stop`.

## What goes wrong

- **"Bard is not set up"**: the Listen job has no URL. Set it as above.
- **The first run sits on "Loading the model"**: the model is downloading.
  Pre-download it: `docker compose --profile bard run --rm bard npm run fetch`.
- **"ffmpeg is not installed"**: the Docker image has it; a bare install needs
  `ffmpeg` and `ffprobe` on the PATH (or `ALX_FFMPEG` / `ALX_FFPROBE`).
- **A run stops with "The listen model did not answer"**: Bard is down or out
  of memory. A run stops at the first such error instead of failing every track.
- **Changing Bard's model** (for example to `general`) means every track is
  heard again: vectors from different models never mix.

## Tags (step 2)

On **Sound → Tags**, press **Tag the library**. Bard turns each tag's words
into a vector once (they are kept), and every heard track is scored against
every tag. It takes well under a second for a few hundred tracks.

- **The tag list** starts with about 50 tags in six groups: Category (Combat,
  Town, Dungeon…), Subcategory (a kind of one category: Skirmish is a kind of
  Combat), Type (Orchestral, Folk, Choir…), Mood, Setting and Extras. Each has
  words Bard compares the music with, like "merry tavern folk music with fiddle
  and lute". Say how it **sounds**, not only what it is for. Add your own,
  change the words, or switch a tag off under **Tag list**.
- **How sure:** 70% or more and the tag is on; 40 to 70% is a maybe (dashed).
  A tag counts for a track when it fits better than it fits your library's
  usual track, and better than the track's other tags do. So the same track can
  get different tags in a different library.
- **Fixing:** the list shows the least sure tracks first. Press ✓ (yes) or ✗
  (no) on a tag, or **+ tag** for one it is missing; ↺ takes a fix back. Your
  fix always wins for that track. Once a tag has **5 yes and 5 no** fixes it
  learns from them (a small classifier on Bard's vectors, started from what the
  words said) and the other tracks move too. The Tag list shows what each tag
  still needs.
- **Sounds like this** lists the ten tracks that sound nearest, to fix a batch
  of similar tracks at once.
- **Mood map:** a track with no spot (not placed by you, by `moods.yaml` or by
  a folder named calm, tense, sneaky or combat) gets one from its Calm, Tense,
  Sneaky and Action tags, so the mood buttons and Active mode can play it.
- **Tag packs:** **Export** saves the tag list and what the tags learned as a
  JSON file (tick **with my fixes** to include them); **Import** brings one in.
  What a tag learned only fits the Bard model that heard the music, so a pack
  from another model brings just its tag list.

Tags and fixes belong to a world; what Bard heard belongs to the server.

## Music by mood (step 3)

A **vibe** is a few words ("tense forest exploration"). Words that name a tag
(or a plain word for one, like "fight" or "spooky") pick that tag; Bard hears
the rest as words, so "haunted swamp" still finds swampy, haunted-sounding
music. A mood (calm, tense, sneaky, combat) adds its spot on the mood map.

Each track gets a fit from what it has: its tags, how it sounds, its mood spot.
Only tracks close to the best fit are candidates; among them, a track that
played in the last hour or that you skipped for this vibe goes down the list. A
poor fit never wins just because the good ones played lately.

**Modes** (top of Sound → Tags):

| Mode | What happens when something asks for music |
|---|---|
| Auto | The best pick plays. At most one change every 90 seconds, except a fight starting, which changes at once |
| Half (default) | A card shows on any page with the pick: **Play** or **Skip** (the next pick; the skipped one goes down the list for this vibe) |
| Manual | The card shows the top five |

**Signals** that ask for music, each with its own vibe and mood, each can be
switched off: a fight starts (combat, combat corner), a fight ends
(exploration, calm), the party arrives in a town (town), the party leaves town
(travel). Signals only act in a world that uses the sound board.

**Minerva and Active mode:** `play_music` takes a `vibe` ("tavern folk") as
well as a mood. Those play at once, because the GM asked. The mood buttons,
Active mode's music cues and `play_music` with a mood also use the tagger: the
track that plays now stays if it still fits, otherwise a fitting track that did
not play lately.

**What fits?** at the top of the page lists the picks for any vibe without
playing anything.

API (GM only, under `/api/worlds/:w/vibetag`): `GET /tags`, `POST /tags/run`,
`POST /vocab`, `PUT|DELETE /vocab/:id`, `GET /review?tag&state&q&offset&limit`,
`PUT /review/:trackId/:tagId { yes: true|false|null }`,
`GET /review/:trackId/like`, `GET|POST /pack`, `GET|PUT /picker`,
`POST /pick { vibe?, tags?, mood?, area? }`, `POST /offer` (the same, as a
signal would), `POST /suggestions/:id/play|skip|dismiss`.

## What goes wrong (tags and picking)

- **"Bard has not heard the library yet"**: run **Listen to the library** on
  the Tagger tab first.
- **"Bard is not set up, and these tags have new words"**: a new or changed tag
  needs Bard to read its words once. Start Bard and press **Tag the library**.
- **"Bard is running another model now"**: the library was heard with one CLAP
  model and Bard now runs another. Listen to the library again, or set Bard
  back.
- **Every tag lands on a few odd tracks**: a small library of very different
  sounds (sound effects mixed into music) skews what "usual" means. Keep
  effects in `sfx/` and ambience in `ambience/`, and fix a few tags.
- **No card shows in Half mode**: the signal is off, the world never used the
  sound board, or what plays already fits best.
- **Auto mode did not switch**: the music changed less than 90 seconds ago.

## Genres from the web (step 4)

**Sound → Tags → Genres from the web** (on by default). Press **Look up
genres**: for each music file Alexandria works out who it is, then asks:

- **The file itself**: its genre tag, if it has one.
- **Wikidata** (no account, CC0 data): the song's genres, else the album's,
  else the artist's.
- **Discogs** (optional): paste a personal access token from discogs.com →
  Settings → Developers. Genres and styles found on at least two matching
  releases count. Discogs genres show with "Data provided by Discogs." and a
  link, as Discogs' terms ask. This application uses Discogs' API but is not
  affiliated with, sponsored or endorsed by Discogs.

Who a file is comes from its **tags** (artist and title) first, else its name:

| File | Artist | Song |
|---|---|---|
| `Clannad - Harry's Game.mp3`, `07. Clannad – Harry's Game (Official Video).mp3` | Clannad | Harry's Game |
| `Harry's Game by Clannad.mp3` | Clannad | Harry's Game |
| `Clannad/Magical Ring/01 - Harry's Game.mp3` | Clannad | Harry's Game (album Magical Ring) |

Folders named after a scene, a mood corner or a tag (`town/calm/…`) are never
read as an artist. Genres become small pushes on tags by fixed rules ("heavy
metal" pushes Action and Combat up and Calm down; "sea shanty" pushes Sea
voyage; a genre that names one of your own tags pushes it). The push is
smaller than what Bard hears, so a clear "no" from Bard stays a no. When the
lookup ends, the world is tagged again. Turn it off and the genres stop
counting (they are kept).

MusicBrainz tags and Last.fm are not used: their data may not be used in a
commercial product without a deal. The lookup asks about one source a second.

API (GM only): `GET|PUT .../vibetag/lookup { on?, discogsToken? }`,
`POST .../vibetag/lookup/run { force? }`, `POST .../vibetag/lookup/stop`.
The token is never sent back to a page.

## Spotify playlists (step 5)

**Sound → Spotify → Playlists for music by mood.** Connect Spotify first (the
card above it). Then:

1. Paste a playlist link, pick labels ("Tavern", "Joyful") and press
   **Approve playlist**. Alexandria reads its songs.
2. Under **Songs**, ✓ or ✗ a song's tag, or add one. Your tag on a song beats
   a playlist label, which beats a genre from the web.
3. Set **Music comes from** to **Spotify**. Fights starting or ending, towns,
   the music card and "What fits?" now pick from these songs and play the pick
   on your own Spotify app, in Auto, Half or Manual mode. Minerva's
   `play_music`, Active mode's music cues and the board's mood buttons play
   the best song on your Spotify too.

From Spotify, Alexandria keeps only each song's name, artists, Spotify id and
which approved playlist it is in. No audio, previews, Spotify genres or audio
features, and no AI model ever sees a Spotify song: Spotify's Developer Policy
forbids analysing Spotify content or feeding it to AI. Bard never hears or
judges Spotify songs; their tags come only from you, your playlist labels and
Wikidata or Discogs genres found by song name and artist (on their own those
only reach "maybe"). Removing a playlist forgets its songs and what was looked
up for them.

Your Spotify app is your own: Spotify's Personal tier (development mode) is for
personal, non-commercial use, needs Premium for playback and allows five
users per app.

API (GM only): `GET|PUT .../vibetag/spotify { source: library | spotify }`,
`POST .../vibetag/spotify/playlists { link, tags? }`,
`PUT|DELETE .../vibetag/spotify/playlists/:id`,
`POST .../vibetag/spotify/playlists/:id/sync`,
`GET .../vibetag/spotify/songs?q&playlist&offset&limit`,
`PUT .../vibetag/spotify/songs/:songId/:tagId { yes: true | false | null }`.

## What goes wrong (genres and Spotify)

- **Few files have genres**: the files have no artist and title tags and their
  names are not "Artist - Song". Fix the tags (any tag editor) or rename them,
  then **Look up all again**.
- **The wrong artist matched**: a common name can match someone else on
  Wikidata. Fix the tags the genres pushed wrong; the fixes win.
- **"api.discogs.com refused the key"**: the Discogs token is wrong or was
  revoked. Make a new one and save it.
- **"Spotify refused to show that playlist. … sign in again"**: you connected
  Spotify before Alexandria asked to read playlists. Press **Disconnect**, then
  **Connect Spotify** again.
- **Spotify can't be picked as the source**: Spotify is not connected.
- **"Spotify has no active device"**: open Spotify on your computer or phone
  and start any song once.
- **The board's mood buttons play on Spotify**: with Spotify as the source,
  every mood or vibe ask goes there. Set **Music comes from** back to **The
  music library** to play your files.
