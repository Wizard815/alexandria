# Bard: the music listener

Bard runs a CLAP model on CPU for Alexandria's [music tagger](../docs/MUSIC_TAGGER.md).
Alexandria cuts the clips (ffmpeg) and keeps the vectors; Bard only turns audio
clips and tag words into vectors in one space. It is its own service because
its ONNX runtime needs glibc and Alexandria's image is Alpine.

## Run it

```bash
docker compose --profile bard up -d            # from the repo root
docker compose --profile bard run --rm bard npm run fetch   # optional: download the model now
```

Then in Alexandria, **Admin → Models → Listen (Bard)**: `http://bard:8095`,
model `music-speech`.

Without Docker: `cd bard && npm install && npm start` (Node 22.13 or newer).

## API

| Request | Body | Answer |
|---|---|---|
| `GET /health` | | `{ ok, model, loaded, models }` |
| `POST /clap/audio?clips=N&model=` | raw little-endian float32 PCM, mono, 48 kHz: N clips of equal length, end to end (each 0.5 to 30 s, N up to 8) | `{ model, dims, embeddings, ms }` |
| `POST /clap/text` | `{ texts: string[], model? }` (up to 512) | `{ model, dims, embeddings, ms }` |

## Models

Only these load (they download on first use into `BARD_CACHE_DIR`):

| Name | Model | Use |
|---|---|---|
| `music-speech` (default) | `Xenova/larger_clap_music_and_speech` | Music folders |
| `general` | `Xenova/larger_clap_general` | Ambience and sound effects |
| `music` | `Xenova/larger_clap_music` | Music only |
| `htsat-unfused` | `Xenova/clap-htsat-unfused` | Older and smaller |

The weights are LAION's CLAP (Apache 2.0), run by Transformers.js (Apache 2.0).

## Settings

| Variable | Default | |
|---|---|---|
| `BARD_PORT` | `8095` | |
| `BARD_MODEL` | `music-speech` | Used when a request names none |
| `BARD_IDLE_MS` | `600000` | Unload a model after this long unused (0 = never) |
| `BARD_API_KEY` | none | If set, requests need `Authorization: Bearer <key>` |
| `BARD_CACHE_DIR` | `/models` in Docker | Where models are downloaded |

One request runs at a time (CLAP already uses every core). A loaded model uses
about 1.2 GB of RAM.
