# Session audit log

A record of what Alexandria did in a world, kept so the Game Master can check
after a session that everything went well, or find what broke, when and on
whose screen, and fix it later. It is the **Session audit log** addon
(`librarian/src/features/auditlog`). Only the GM of the world can read it.

Open it at **Setup → More → Audit log**.

## What it keeps

| Kind | What | Detail kept |
|---|---|---|
| Changes & pages | Every change anyone made (a roll, an HP change, a purchase), and page loads that failed or were slow | method, page, who, status, time taken, what was sent (see below) |
| Crashes | Errors on the server while answering someone | the message and the first lines of the stack |
| App errors | Errors in someone's app (GM or player, browser, phone app) | message, stack, page, device |
| Models | Every model call: job, model, how long, failures | never the prompt or the answer |
| GM actions | The world's action log (invites, sessions, imports, …) | what was done |
| Live events | Every live update the table heard | what it carried; very chatty ones (presence, typing) are counted, not kept one by one |
| Marked | Moments you mark with **Mark this moment** ("the map froze for Tom") | your words and the page |
| Server | Warnings and errors the server printed, crashes nothing caught (admin only) | text and stack |

Every entry carries the table session that was running, so a session reads as
one piece. Passwords, keys, tokens and cookies are never kept. In what a change
or live event carried, written text (page bodies, notes, chat lines, anything
over 80 characters) is kept as its length only, never the words: the log is
not a second copy of your world, and classified text stays only in its page.
Of what a player sent, only what kind of change it was is kept (ids, kinds,
numbers), never a title, a name or a search, and a live update that went to
players but not to you (a chat between two players, a mark only its author
sees) is kept without what it carried: a player's private things stay
private from the log too. Anything that still repeats classified text is
withheld whole. What people do
with the safety tools (Pause, lines and veils, check-ins) is kept without a
name and without what was sent, and never travels with a problem report. Pictures and
big lists are cut. Errors keep their message and stack.

## Report a problem (the flag in the corner)

Every GM and player screen has a flag in the dock in the bottom-right corner
(on a phone, behind the **⋯** button). Whoever presses it picks what kind of
problem it is (something broke, slow or stuck, wrong information, idea,
other) and says in their own words what went wrong. The report goes to the
GM with:

- the page they were on and the last pages they opened, their screen size;
- their app's recent errors and failed calls (path, status and time only);
- the server's log for them in the 15 minutes before.

The GM finds reports at the top of **Audit log → Problem reports**, with
the count of open ones on the GM's own flag. Open one to read both logs, add
a note (cause, fix, the version it was fixed in), **Mark fixed** or **Won't
fix**, or **Save for a fix** to get the report as a Markdown file. Someone
can send at most 10 reports an hour. World settings → Session audit log →
*Report a problem flag* shows it to everyone, only the GM, or no one.

Reports marked fixed or won't fix are dropped once an hour after the days
set in *Keep closed reports for* (180 by default, counted from when they were
closed; 0 keeps them all). Open reports are never dropped.

### Every world, for the server admin

**Admin → Problem reports** lists the reports from every world on the
server, newest first, with the world each came from and how many are open in
each. Pick a world or Open, Fixed or All; open a report to read both logs,
add a note, mark it fixed or save it as Markdown, as the GM can. The world's
GM sees the change.

The admin is not always that world's GM, so this page keeps the same rule as
the rest of the log: classified text lives only in its page. A summary or
note that quotes a page marked secret is replaced with a line saying so, and
app or server lines that quote one are left out. The GM reads the report in
full in the world's own Audit log, and a hidden note can only be changed
there.

## Reading a session

Pick a session (it opens on the newest). The report on top gives a verdict:

- **Went well**: no errors, no warnings.
- **Worth a look**: warnings (refused or missing pages, slow pages) or a moment you marked.
- **Something went wrong**: server crashes, failed model calls or app errors.

Under it: errors and warnings grouped with how many times and when (tap one for
a sample), model calls per job, the slowest pages, who did what, and live
events. **Every entry** below lists the log itself with filters and a search.

**Bug report** saves a Markdown file with the report and every problem in
order, ready to read later or hand to whoever fixes it. **Full log** saves
every entry (one JSON object per line).

## Settings

World settings → **Session audit log**:

| Setting | Default | What it does |
|---|---|---|
| `auditLog` | on | Off keeps only moments you mark |
| `auditLogDetail` | `full` | `light` keeps only what happened, who and how it went, not what each change carried |
| `auditLogReads` | `problems` | `all` keeps every page load too (many rows on a busy night) |
| `auditLogSlowMs` | 2000 | A request this slow counts as a warning |
| `auditLogDays` | 30 | Older entries are dropped once an hour |
| `auditReportButton` | `everyone` | Who sees the Report a problem flag: `everyone`, `gm`, `off` |
| `auditReportDays` | 180 | Days a fixed or won't-fix report is kept after it was closed; open ones stay; 0 keeps them all |

## API and MCP

- `GET /api/worlds/:w/auditlog` entries (`?session ?from ?to ?kind ?level=warn|error ?q ?before ?limit`)
- `GET /api/worlds/:w/auditlog/sessions`, `GET .../auditlog/report?session=`
- `GET .../auditlog/export?session=&format=md|ndjson|json`
- `POST .../auditlog/note {text}` (GM), `POST .../auditlog/client {message, stack, page}` (any member, 20 a minute)
- `POST .../auditlog/report {category, summary, page, client}` (any member, 10 an hour), `GET .../auditlog/reports?status=`, `GET .../auditlog/reports/:id?format=md`, `PATCH .../auditlog/reports/:id {status, note}` (GM)
- `DELETE .../auditlog?before=` clears it (problem reports are kept)
- Server admin: `GET /api/admin/auditlog/reports` (`?status ?world ?limit`) returns `{reports, worlds, open}`,
  `GET /api/admin/auditlog/reports/:id?format=md`, `PATCH /api/admin/auditlog/reports/:id {status, note}`

MCP tools for the GM (Minerva, Claude Desktop): `audit_sessions`,
`audit_report`, `audit_entries`, `audit_problem_reports`. Ask "did last night's session go well?" or
"what broke at 9 pm?".

## What goes wrong

- **Nothing shows for a session**: the log was off then, or the session was
  before the addon was installed. Pick *Everything kept*.
- **The server's own lines are missing**: they show only to the server admin.
- **An error happened but no app error shows**: the device was offline, or
  the same error was already sent in the last minute.
- **A report says "Hidden: this quotes a secret page"**: it is on the admin
  page, and the GM's words matched a page marked secret. Read it in that
  world's Audit log.
- **An old report is gone**: it was closed longer ago than *Keep closed
  reports for*. Set it to 0 to keep every report.
- **The file is big**: set Reads to *Problems only* and Detail to *Light*, or
  lower the days kept.

For code: core code says what happened with `trail(db, entry)`
(`librarian/src/core/trail.ts`); a new feature can log its own entries the
same way.
