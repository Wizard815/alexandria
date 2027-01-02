# Licensing in plain English

Alexandria's code is under the [PolyForm Shield License 1.0.0](../LICENSE).
This page explains what that means for you. It is a summary, not legal advice,
and the license text is what applies if the two ever disagree.

Shield is a *source-available* license. The code is public and free, but it is
not "open source" in the official OSI sense, because it limits one kind of use:
competing with Alexandria.

## What you can do, free

- Read, download, build and run Alexandria.
- Run it for your own table, your friends, your club or your Discord, online or
  in person.
- Use it while you run games as the GM, including games where players pay you to run them.
- Change it, fix it and share your changes back with a pull request.
- Write mods, templates and worlds for it, and share them.
- Use pieces of it inside your own project, as long as that project doesn't
  compete with Alexandria.

## What needs permission

- Selling Alexandria, or a copy or fork of it.
- Offering Alexandria, or a fork of it, as a hosted service or app for other
  people to sign up to, whether you charge for it or not.
- Publishing a fork that is marketed as a substitute for Alexandria.

Only the maker can do these, or someone the maker has said yes to in writing.
To ask, open an issue on GitHub titled "License request" and say what you want
to do.

The license also keeps this protection if the maker stops offering a hosted
version for a while (see "Licensor Line of Business" in the LICENSE file).

## "What if I rewrite it completely?"

The license covers Alexandria's code and things made from it. If you start
from this code, the license follows your changes, however large. If you build
your own app from scratch that does similar things, the license doesn't apply
to it: features, ideas and game rules can't be owned. There is no "changed
enough" line in between.

## Releases

Every release of Alexandria is under the PolyForm Shield license. There has
never been a release under another license.

## The name

"Alexandria" as the name of this app belongs to its maker. A fork or a rebuild
must use a different name and must not suggest it is the official Alexandria.

Alexandria is not affiliated with Wizards of the Coast. It doesn't use their
trademarks, such as "D&D", "Dungeons & Dragons" or "Dungeon Master", to name
itself or its features. It says Game Master (GM), tabletop roleplaying game
(TTRPG) and 5e instead. The SRD credit lines stay exactly as the SRD license
requires.

## Mods

Mods are meant to be free.

- **Your mod is yours.** A house rule or system you write is your own work, and
  you pick its license. It is not bound by the Shield license unless it copies
  Alexandria's code.
- **Built-in rules are MIT.** The house rules in `mods/` are under the MIT
  License in [mods/LICENSE](../mods/LICENSE), so you can copy them as a start
  for your own.
- **Sharing on Alexandria is free.** Any mod listed in Alexandria's mod catalog
  or shared through the repository's `mods/` folder must be free to download in
  full.
- **Donations are welcome.** A mod can link to Ko-fi, Buy Me a Coffee, a tip
  jar or similar, and say thanks to people who give.
- **No paywalls.** No paid-only mods, paid early access, locked features or
  "pay to unlock" versions in Alexandria's catalog. Patreon or similar is fine
  as a way to donate, as long as everyone gets the same mod.

## Game content

Material from the System Reference Document 5.1 and 5.2, Open5e and other
sources keeps its own license (usually CC-BY-4.0) and its attribution. The
Shield license covers only Alexandria's own code. A server that serves
Open5e books under the Open Game License shows the OGL 1.0a text and each
book's Section 15 copyright notice on its credits page.

## Third-party software

Alexandria uses open source packages (npm, Rust crates for the desktop app)
and, in its Docker image, system tools such as ffmpeg. Each keeps its own
license; the Shield license covers only Alexandria's own code. As of the
switch, every dependency is under a permissive license (MIT, Apache-2.0, BSD,
ISC, Zlib, Unicode) or a file-level one (MPL-2.0, used unmodified). None is
GPL, AGPL, share-alike or noncommercial. Optional outside tools, such as ffmpeg or Obsidian's official Sync
client, come from their makers' own sites under their own terms, and users set
them up themselves. Font Awesome Free's icons are
CC-BY-4.0 and its fonts are OFL-1.1; the credit comments in its files must be
kept.

The app's text fonts are served from your own server, unmodified, through the
[Fontsource](https://fontsource.org) packages, each under the SIL Open Font
License 1.1: Alegreya (Copyright 2011 The Alegreya Project Authors), Alegreya
Sans (Copyright 2013 The Alegreya Sans Project Authors), Cinzel (Copyright 2020
The Cinzel Project Authors), and IBM Plex Mono, Sans and Sans Condensed
(Copyright 2017 IBM Corp., Reserved Font Name "Plex"). Each package carries its
full license text. The accessibility addon adds Atkinson Hyperlegible (Copyright
2020 Braille Institute of America, Inc.) and OpenDyslexic (Copyright 2019 Abbie
Gonzalez, Reserved Font Name "OpenDyslexic"), same license; its page shows both
texts, and they sit next to the font files.

Squire's terse answer style is adapted from the rules of the caveman skill
([github.com/JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman),
Copyright 2026 Julius Brussee, Apache-2.0). No caveman code is included; the
credit comments in `librarian/src/features/playerhelp/quick.ts` must be kept.

## Contributing

Pull requests are welcome. Because the maker may offer Alexandria as a paid
hosted service, contributors agree to the short terms in
[CONTRIBUTING.md](../CONTRIBUTING.md) before a pull request is merged.
