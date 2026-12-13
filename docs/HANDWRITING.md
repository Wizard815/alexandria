# Handwriting

Handwritten notes become searchable library text. Upload a PDF (a reMarkable
export, a scan) or photos of the pages, or point Alexandria at a folder.
Oracle, the vision model, reads each page. The owner checks it next to the
picture and presses **Save**.

It is a house rule (`mods/handwriting-intake.alxmod.json`). The Game Master
turns it on under **Mods**. Its one option, *Players can read their own
handwriting in*, is on by default.

![The Game Master's queue](screenshots/handwriting/gm-queue.png)

## Ways in

| Way | Who | How |
| --- | --- | --- |
| PDF upload | Game Master, players | **Pick files** on the Handwriting page. Each page is drawn to a picture on the server (`pdftoppm`). |
| Photos | Game Master, players | Pick several photos (they become one document, a page each) or **Take a photo** on a phone. The browser turns each photo upright and makes it at most 2400 px. The server greys it and adds contrast (`ffmpeg` or ImageMagick). |
| A library folder | Game Master | A Markdown folder, Obsidian vault or Obsidian Sync source already in the library, for example where reMarkable or Scrybble put their PDFs. Add it under **Folders** with a subfolder. It is scanned every 5 minutes, or with **Look now**. |
| The watched folder | Game Master | `$ALX_DATA_DIR/handwriting-inbox/<world>/`. Drop PDFs or photos there. |

Every source has an on/off switch, and so does every document (**Read it**).

## Reading

Each page goes to the `vision` job (Oracle) through `core/ai.ts`. Oracle is
asked to write the page out exactly, put drawings in `[brackets]` and write
`[?]` for a word it cannot read. The request carries a vocabulary hint: the
names of the world, like the audio hint. A player's hint holds only names
that player may see. The owner's **Note for Oracle** goes with every page.

Statuses: *Waiting to be read*, *Reading*, *Needs review*, *Done*, *Failed*
(with the error and **Retry**), and *Waiting* (see below).

## Review

![Reviewing a page](screenshots/handwriting/gm-review.png)

- The picture is next to the text. Words marked `[?]` are red.
- **Fix the text** edits a page. **Re-read** asks Oracle again; **Turn and
  re-read** turns the picture first.
- **New version** uploads the notebook again. Only the pages whose content
  changed are read again; the other pages keep their text and fixes. Every
  version is kept under **Versions and activity**.
- **Save** writes a library page under `Handwriting/`. It is searched and
  embedded like any page (the `extra` job).
- **Make an NPC page** and **Make a quest** ask Minerva, who reads the
  document (`handwriting_read`) and writes the page with `save_page`. That
  waits for your approval as usual.

## Who sees it

**The Game Master's notes** are Game Master only. Under *Who sees it* choose
*Players see all of it*, or tick single lines: players then see the title and
those lines, and the rest stays in a Game Master block of the page.
*Classified* is never sent to a model, not even Oracle: those pages wait.

**A player's notes** are theirs alone, the Game Master included. Under *Who
sees it* the player picks *Sent to the Game Master* (the Game Master can read
it under **From players**) or *Shared with the party* (it becomes a library
page everyone reads, under `Handwriting/<character>/`). A player's notes never
have Game Master text mixed in, and their hint never names what they may not
see.

![A player's notes on a phone](screenshots/handwriting/player-phone-review.png)

## Sessions and the session log

A document links to a session. Pick one, or Alexandria guesses it from the
date the notebook was written (within two days). Saved pages players may read
are an extra source for the session-log draft (*Use in the session recap*).

## When something is missing

- **No vision model.** Uploads are kept and wait with a notice. When a model
  that can see is set for the `vision` job (see [MODELS.md](MODELS.md)), the
  waiting pages are read by themselves.
- **No `pdftoppm`.** PDFs whose pages are one picture (most scans and phone
  scanner apps) still work. Other PDFs wait until `poppler-utils` is
  installed. The Docker image has it.
- **No `ffmpeg` or ImageMagick.** Photos are read as the browser sent them.

## Settings

| Setting | Where |
| --- | --- |
| On/off and players | The house rule's switch and option |
| `ALX_HANDWRITING_MAX_MB` | Largest upload (default 60) |
| `ALX_PDFTOPPM_BIN`, `ALX_FFMPEG_BIN`, `ALX_MAGICK_BIN` | Tools, if not on the PATH |
| `ALX_HANDWRITING_PDF=embedded`, `ALX_HANDWRITING_PHOTO=none` | Do without the tools |
