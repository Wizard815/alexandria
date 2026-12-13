# Encounter dry run

Check a fight before the session: how hard it looks on paper, and the odds
from a few hundred quick simulated fights.

Turn on **Encounter dry run** under **Mods** (it is a Game Master only rule:
players never see it). The Mods page then has a **Dry run** tab:

1. List the party (a level each) and the foes (name, CR and how many), or
   press **From the combat tracker** to use the characters and monsters in the
   fight. With no character in the fight, every player in the world is used,
   at the level on their spell sheet.
2. Press **Run it**.

You get:

- **Difficulty**: the foes' XP (by CR) against the party's XP budget per
  character at low, moderate and high (5e 2024 style). The word is *trivial*,
  *low*, *moderate*, *high* or *over the top*.
- **Odds** from 500 quick fights: how often the party wins, how often someone
  goes down, how often everyone does, and about how many rounds a win takes.

Minerva can run it too: ask "how hard is this fight?" and she calls
`encounter_dry_run`, which reads the combat tracker or takes a party and foes.

## What it leaves out

The quick fight is our own small model, so read it as a rough guide:

- Each creature attacks once per round. Hit chance is attack bonus against
  AC; damage comes from a damage-per-round figure with some spread.
- No spells, healing, movement, cover, conditions or legendary actions.
- Foes with only HP (from the tracker) get the CR whose usual HP is closest;
  characters with no numbers get rough ones from their level.

What goes wrong: a fight full of healing or control spells looks harder than
it plays. A foe typed in with no CR and no HP counts as CR 1.

API: `POST /api/worlds/:world/dryrun { party?: [{ name?, level, ac?, hp?, atk?, dpr? }], foes?: [{ name?, cr?, count?, ac?, hp?, atk?, dpr? }], fromCombat?, runs? }`
(Game Master; 409 until the rule is on).
