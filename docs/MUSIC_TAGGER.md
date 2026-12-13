# Music tagger

The music tagger tags your music library by how it sounds, so the sound board
can pick music by vibe. It is a plugin of Sound (`features/vibetag`) and is
built in steps. **Step 1 (this one):** Bard listens to the library and keeps
what it heard, and a timing run tells you how long your whole library takes.
Tags, the review page, play modes (Auto, Half, Manual) and Spotify playlists
come in later steps.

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
