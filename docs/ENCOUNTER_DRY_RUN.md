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

## Battle simulator

The same house rule adds a **Battle simulator** tab. It plays whole fights on
a grid, turn by turn, hundreds of times, so you can see whether a creature is
built well and how to run it.

1. The **party** comes from the players' sheets: hit points, AC, saves, known
   spells, and the weapons of a D&D Beyond import. Anything missing gets a
   usual number for the level, and **things to check** under each name lists
   every guess. Press **Change** to correct one.
2. Add a **creature** from the Compendium or paste a stat block. Creatures in
   the combat tracker are already there, standing where the battle board has
   them.
3. Open **Battlefield** to draw walls and place tokens.
4. Press **Run the fight**.

Then:

- **Versions**: change something and press **Run this version**. Each run gets
  a bar beside the others, with what changed. **Go back to this version** is in
  its "..." menu.
- **Watch** a typical fight, the party's best or its worst, step by step with
  moving tokens.
- **Try a range**: one number from low to high, with the win rate at each
  step. The value nearest your goal is marked, and **Use** puts it in.
- **How to run it**: plays the creature several ways (closest target, weakest,
  casters, hit and back off, at a distance, in the air) and says which is
  hardest on the party.
- **Save as a file** keeps a setup. Nothing is stored on the server, and it is
  gone when you reload the page.

Minerva can do it too: "is the owlbear too hard with 90 hit points?" She calls
`battle_simulator`, which tests up to six changed versions beside the original.
She changes nothing herself.

### What it plays, and what it leaves out

It plays movement, reach, walls, flying height, moving through walls,
opportunity attacks, Multiattack, areas, saves, healing, concentration on
spells that deal damage each turn, recharge, legendary actions and resistances,
Pack Tactics, Magic Resistance, and death saves.

It leaves out cover, light, most conditions (only stunned and restrained, for
one turn), buffs such as Bless or Shield, summons, class features without a
number on the sheet, and every clever idea at the table.

What goes wrong:

- Odds from guessed heroes are guesses. Fix the things to check first.
- **No winner** in many fights means one side can't reach or hurt the other,
  such as a party with no ranged attacks against a flyer.
- Spell slots count as one pool of points, so a caster is a little freer with
  high slots than at the table.
- Trust the difference between two versions more than either number.

API (Game Master only, 409 until the rule is on), under
`/api/worlds/:world/dryrun/arena`: `GET setup`, `GET creatures?q=`,
`GET creature?name=`, `POST read { name, text }`,
`POST run { battle, runs? }`, `POST replay { battle, seed }`,
`POST sweep { battle, unit, knob, values, runs? }`,
`POST tactics { battle, unit, runs? }`,
`POST ask { creature?, count?, versions?, runs? }`. A battle has at most 40
fighters on up to 60 by 60 squares.
