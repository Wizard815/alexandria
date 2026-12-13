# Game systems

A world picks its game system. Alexandria ships the systems whose license
allows it and only links to the rest; the GM imports what they own.
[Compendium](COMPENDIUM.md) and the rules lookup read whichever system the
world uses. The list is [`game-systems/catalog.json`](../game-systems/catalog.json).

| System | Status | License |
| --- | --- | --- |
| 5e SRD 5.2 | Ships with Alexandria (default, can be turned off) | CC-BY 4.0 |
| 5e SRD 5.1 | Ships with Alexandria | CC-BY 4.0 |
| Pathfinder 2e (Remaster), Starfinder 2e | Planned to ship: rules only, no setting names | ORC |
| Basic Roleplaying | Planned to ship (not Call of Cthulhu) | ORC |
| Fate Core / Accelerated | Planned to ship | CC-BY 3.0 |
| Blades in the Dark | Planned once the license is confirmed | CC-BY 3.0 (to confirm) |
| Daggerheart | Link only, until Alexandria is on the publisher's tool whitelist | DPCGL |
| Cypher System | Link only, until the publisher says apps are fine | Cypher System Open License |
| Lancer | Link only: Massif's text and art need their permission | Lancer Third Party License |
| Pokemon fan systems | Link only, never bundled | Nintendo / The Pokemon Company property |

Licenses were read on each publisher's own page on 2026-12-10. This is not
legal advice: check the license again before shipping a system's data.

## What goes wrong

- **Shipping a "link only" system's text** breaks its license. Add it to the
  bundle only after the status in the catalog changes, with the reason.
- **Setting names in an ORC system** (gods, places, factions) are Reserved
  Material. Ship the rules without them.
