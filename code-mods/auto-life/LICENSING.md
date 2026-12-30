# Licensing in plain English

Auto-Life TTRPG's code is under the [PolyForm Shield License 1.0.0](LICENSE). This
page explains what that means for you. It is a summary, not legal advice, and
the license text is what applies if the two ever disagree.

Shield is a *source-available* license. The code is public and free, but it is
not "open source" in the official OSI sense, because it limits one kind of use:
competing with Auto-Life TTRPG.

## What you can do, free

- Read, download and run Auto-Life TTRPG, its tests, tools and demo worlds.
- Put it in your own game, including a game you sell, as long as your game
  isn't itself a living-world simulation library or service that competes with
  Auto-Life TTRPG.
- Change it, fix it and share your changes back with a pull request.
- Make world files, scenarios and mods for it, and share them.

## What needs permission

- Selling Auto-Life TTRPG, or a copy or fork of it, as a library, add-on or
  asset (in an asset store, for example).
- Offering it, or a fork of it, as a hosted world-simulation service for other
  people, whether you charge for it or not.
- Publishing a fork that is marketed as a substitute for Auto-Life TTRPG.

Only the maker can do these, or someone the maker has said yes to in writing.
To ask, open an issue on GitHub titled "License request" and say what you want
to do.

## "What if I rewrite it completely?"

The license covers Auto-Life TTRPG's code and things made from it. If you start
from this code, the license follows your changes, however large. If you build
your own simulation from scratch that does similar things, the license doesn't
apply to it: features, ideas and game rules can't be owned.

## SRD material (CC BY 4.0, not Shield)

`alexandria/data/srd5e-rules.json` and `alexandria/data/srd51-index.json` hold numbers, names, challenge ratings and
prices from the System Reference Document 5.1 and 5.2.1 by Wizards of the Coast LLC. They stay under the
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/legalcode) license they came with, and
each file carries its attribution. The Shield license covers this repo's own code that uses them, not them.

## The name

"Auto-Life TTRPG" as the name of this add-on belongs to its maker. A fork must
use a different name and must not suggest it is the official Auto-Life TTRPG.

## What's in here

All code, docs, tools and demo worlds here are the maker's own. There is no
third-party code. The add-on needs the Godot engine (MIT License), which is not
included. Games, studios and books named in `docs/04-references.md` are
references only; nothing from them is copied. The random continent's names are
made by code from syllables. The 1866 Japan example (`data/japan_1866.json`)
uses historical places, people and dates, which are facts.

## Contributing

Pull requests are welcome. Because the maker may sell Auto-Life TTRPG or offer
it as a paid service, by opening a pull request you agree that the maker may
use, change and relicense your contribution as part of Auto-Life TTRPG,
including commercially. You keep the copyright in your own work.
