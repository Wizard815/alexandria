# Spells: the Codex, mana and spell crafting

Three parts, all in `librarian/src/features/spells` and `web/src/features/spells`:

1. **The Codex**: every spell of the world, searchable by every field. It ships
   the 339 spells of the SRD 5.2.1 (2024 rules) and holds each world's own
   spells: homebrew and imports.
2. **Mana** (off by default): a mana pool per character instead of spell slots.
3. **Spell crafting** (off by default): a character learns a new spell by
   combining spells they already know.

The GM finds it under World → Codex (and World settings → Spells & mana);
players under My character → Codex, and both from the Codex button on the
Library page. The GM assistant has tools for it (below).

## The spell list

### What ships

`librarian/src/features/spells/data/srd-5.2.1-spells.json` holds the spells of
the System Reference Document 5.2.1, built from the official PDF by
`librarian/scripts/build-spells.ts`:

```
NODE_USE_ENV_PROXY=1 node --experimental-strip-types librarian/scripts/build-spells.ts
# or from a PDF saved earlier:
node --experimental-strip-types librarian/scripts/build-spells.ts --pdf SRD_CC_v5.2.1.pdf
```

It needs `pdftotext` (poppler-utils). The script reads the "Spell
Descriptions" chapter with word coordinates, puts each page's two columns in
reading order and splits it into spells; tables inside a spell become Markdown
tables. It refuses to write a file with fewer than 300 spells.

Only the SRD is in the repository. Spells from other books (the 2024 Player's
Handbook beyond the SRD, Unearthed Arcana and so on) are not: a GM imports what
they may use into their own world (below), where it stays on their server.

**Attribution.** This work includes material from the System Reference
Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC, available at
https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative
Commons Attribution 4.0 International License, available at
https://creativecommons.org/licenses/by/4.0/legalcode. The credit line is shown
on every SRD spell card and under the GM's Codex.

### The spell format

Every spell, bundled or not, has: `name`, `level` (0 is a cantrip), `school`,
`classes[]`, `castingTime`, `ritual`, `range`, `components {v, s, m}`,
`material`, `materialCost` (the material has a gold value), `materialConsumed`,
`duration`, `concentration`, `damageTypes[]`, `saves[]`, `attack` (`melee`,
`ranged` or empty), `text` (Markdown, including "Using a Higher-Level Spell
Slot"), `source` and optionally `manaCost`. Damage types, saves, the attack, a
costly or consumed material, a ritual and concentration are read from the text
when a source does not give them ("3d6 Fire damage", "a Dexterity saving
throw", "worth 50 GP", "which the spell consumes", "Concentration, up to 1
minute", "1 minute or Ritual").

### Searching

`GET /api/worlds/:w/spells/list` takes any of: `q` (name; `text=1` also searches
the description), `level` (`3`, `1,2` or `1-3`), `school`, `class`, `v`, `s`,
`m` (1 or 0), `material` (words in the material), `costly`, `consumed`,
`castingTime` (`action`, `bonus`, `reaction`, `long` for minutes or hours, or
any words), `range` (`self`, `touch` or words), `duration`, `concentration`,
`ritual`, `damage`, `save`, `attack`, `source`, `limit`, `offset`, `full=1`
(with the text). Players add `known=1` for their own spells. Every spell carries
its `manaCost` (see Mana). `GET /spells/facets` lists the values of the menus.

### Who reads what

- The GM reads every spell, with its GM notes.
- A player reads a spell only when their character knows it or the GM made it
  public (per spell, or every SRD spell with the setting `spellsPublicSrd`).
  Anything else is a 404, as if it did not exist.
- GM notes on spells never reach a player.

### Homebrew, imports and export (GM)

| Method | Path | Notes |
|---|---|---|
| POST | `/spells/s` | A homebrew spell (the format above; source defaults to `Homebrew`). Also `public`, `manaOverride`, `gmNotes`. |
| PUT | `/spells/s/:id` | Edit a homebrew or imported spell. SRD spells are not edited. |
| DELETE | `/spells/s/:id` | Not while a recipe uses it. |
| PUT | `/spells/s/:id/meta` | Any spell: `public`, `manaOverride` (null for the table), `gmNotes`. |
| POST | `/spells/public` | `{ids, public}` for many at once. |
| POST | `/spells/import/preview`, `/spells/import` | See below; preview saves nothing. |
| GET | `/spells/export` | The world's own spells as JSON, or `?format=csv`. |

Import bodies (each may carry `source`, `attribution`, `replace: true`,
`public: true`):

| `type` | Body | Notes |
|---|---|---|
| `json` | `{json}` | A list of spells, `{spells: [...]}`, a game module (`{terms: [...]}`, its spells) or the 5e SRD API shape (`casting_time`, `desc[]`, `higher_level[]`). |
| `csv` | `{csv}` | A header row; columns named like the fields (`casting time`, `mana cost`, `higher level` work too). Commas or semicolons. |
| `module` | `{moduleId}` | The spells of a game module the world has (docs/MODULES.md), with its attribution. |
| `library` | `{folder}` or `{pageIds}` | Library pages with a `level` in their frontmatter, `kind: spell` or a `spell` tag; the frontmatter gives the fields and the page text the description. Classified pages are never read, and GM-only parts of a page (secret blocks, GM comments) are left out. |

Every imported spell keeps its source. **Dedupe:** a spell with the same name
(case, accents and apostrophes aside) and the same source as one already in the
world is skipped, or replaced with `replace: true`; the same name from another
source is a second spell. A spell named like an SRD spell with the source
`SRD 5.2.1` is always skipped.

## Mana

World settings → Spells & mana → **Use mana** (`spellMana`). Then:

- **Pool.** Each character's maximum comes from `spellManaPool`: a formula
  (default `level * 4 + mod`, where `mod` is the spellcasting modifier: the
  sheet's spellcasting ability, else the best of INT, WIS and CHA) or a table of
  20 numbers by level. Names in a formula: `level`, `mod`, `str` ... `cha` (the
  scores), `strMod` ... `chaMod`, and `min`, `max`, `floor`, `ceil`, `round`,
  `abs`. The GM can set a maximum by hand per character.
- **Cost.** `spellManaCosts`: ten numbers, cantrip then levels 1 to 9. The
  default is Spell_Plan.md's table, `0, 2, 3, 5, 6, 7, 9, 11, 13, 15` (what 5e
  spell slots are worth); change it to taste. A spell can have its own cost (Codex → the spell → Mana
  cost, or `manaCost` in an import); casting it higher adds the table's step.
- **Casting.** A player casts a spell they know from the Codex (My spells →
  Cast, or the spell card with a level to cast at); the GM can cast for anyone.
  Not enough mana is refused unless `spellManaOverdraw` is on (mana then goes
  below zero). With `spellManaMaxLevel.on`, a table of 20 numbers limits the
  spell level mana can cast at each character level.
- **Rests.** `spellManaRest {long, short}`: `none`, `quarter`, `half` or
  `full` of the maximum back, never above it (defaults: a long rest fills the
  pool, a short rest gives nothing). The rest presets of the world clock (Clock
  page, Minerva's `advance_world_time`, the macro actions) give it back by
  themselves; the Codex's Characters tab has its own rest buttons.
- **Changing mana.** `POST /spells/characters/:aid/mana {delta | set | full, note}`.
  The GM can set anything. A player changes their own mana (a potion, a
  feature) with a note saying why, never above their maximum; the world can
  turn that off with `spellManaPlayerEdit`. Every change is logged with who made
  it, and the GM sees each character's mana in `GET /spells/characters`.

Everything is logged per character (`GET /spells/log`: casts, rests,
adjustments, spells learned). Changes reach the player and the GM live
(`spells-char`).

## Spell crafting

World settings → Spells & mana → **Learn spells by combining known ones**
(`spellCrafting`). Off, players see no recipes and cannot ask.

A **recipe** says: the result spell; 1 to 5 prerequisite spells the character
must know; optionally items (by name, matched case-insensitively against the
character's own approved items; the party stash does not count; each item
optionally used up; an `itemId` may be stored for the shop's item database
later), minimum ability scores, a minimum character level and a mana cost to
learn (only when mana is on). A recipe is **visible** to players or **hidden**;
hidden ones show as "???" or not at all (`spellCraftHidden`: `mystery` or
`hide`), never with their name, spells or notes, and cannot be asked for. A
**draft** (from the assistant) is never shown to players until the GM approves
it. GM notes on recipes never reach players.

**Tiers.** A spell no recipe makes is tier 0; a recipe's tier is one more than
the highest tier among its prerequisites. The GM's recipe editor shows recipes
by tier (and as a list).

**School paths and class lists.** With the rules engine on, a spell no recipe
teaches is taught by its school (`spellSchoolPaths`, on by default). Any class
may study any spell. A spell on the character's own class list needs
`learning.classDiscount` fewer study points (0.25, a quarter, by default; 0
turns it off), and there is no penalty for the rest. A wizard studying
Fireball: alone 10 days, with a text 5, with a mentor 4 (off the list: 13, 7,
5). A multiclass character ("Wizard 6 / Paladin 4") gets it on both lists.
The Game Master can set what a character learns faster instead (Codex,
Characters, "Learns faster"; `PUT /spells/characters/:aid/caster {affinity}`):
class lists, schools or themes such as "Divination" or "Healing", for a
background or a patron. `null` goes back to their class lists.

**Spell books.** Besides the 339 SRD 5.2.1 spells, every official book's
spells ship as facts only: name, level, school, class lists and book, with no
rules text (`data/official-spells.json`, 187 spells, ids `book:<name>`). The
world setting `spellBooks` turns a book off (`{"XGE": false}`); the SRD is
always on.

**The Weaving bench.** With `learning.weave.on` (default) a spell no GM
recipe teaches is found, not walked to: the player lays two spells they know on
the bench (Codex → Spell tree → Weaving bench) and weaves. One of the two must
share the new spell's school and the other its theme (its first theme, as the
bubbles read them: an element, Healing, or Movement, Mind and the rest); a spell
with no theme takes two of its school. The result is the highest-level spell the
pair weaves, at most `learning.weave.step` (1) levels above the higher of the
two and no higher than the caster can cast; among several of that level the pair
always picks the same one. A found recipe is kept (weaving that pair again
shows it and costs nothing) and is learned by study as usual (days, gold, the
final check); its study recipe id is `weave:<id>`. A miss gives a hint ("Close:
something Fire stirs at level 2, but it wants a Transmutation spell beside it")
and may be tried again once the caster knows or casts more. A character has
weaves a day, back on a long rest: their Intelligence modifier + 1, at least 1
(`learning.weave.limit` `int`, the default; INT 16 gives 4, INT 8 gives 1). With
`limit` `fixed`, or no Intelligence score on the sheet, it is
`learning.weave.perRest` (4; 0 for no limit). Cantrips and
spells up to `learning.weave.openLevel` (1) need no weave and never come out of
one. A weave costs mana (`learning.weave.mana`): the price of casting a spell of
the level it reaches (two 2nd-level spells weaving toward 3rd cost 5), paid even
on a miss, so weaving waits for a rest day. A spell with a gold-cost component
(`learning.weave.catalyst`; Revivify's diamond worth 300+ GP) is woven only with
a matching item from the character's inventory laid on the bench as a catalyst
(`catalyst: <item id>`); the item is kept. An item matches when its name holds
the component's word ("Diamond", "Diamond (300 gp)") and, if it states a worth,
that worth is enough. Casting such a spell (`components.costly`, on by default)
needs an item for every costly component (Clone: the diamond and the vessel) and
uses up each one the spell consumes; mana never stands in for it. Components are
read from the spell's material text, in 2024 wording ("X worth N+ GP") or 2014
and Open5e wording ("worth at least N gp", "N gp worth of X", "a total value
of"), with "which the spell consumes" or "all of which the spell consumes"
marking what is used up. So spells from add-on modules (Open5e books, 5e SRD
API imports, homebrew) are read the same way. The official-book spells (facts
only) carry their gold costs as facts (Summon Fiend's ruby vial worth 600+ GP). Any stated worth counts
as costly; `components.minGp` (1) raises the line, so 10 lets Bless's 5 GP holy
symbol be covered by a focus as an ordinary material. The GM may cast anyway with `force: true`. GM recipes come first: a spell a recipe teaches is never woven.

*Reach higher or branch sideways.* The bench has two ways to weave
(`way: 'up' | 'side'` on `POST /spells/weave`). Reach higher (the default) is
the rule above. Branch sideways stays at the level of the higher of the two
(Thunderwave + Scorching Ray finds another 2nd-level spell), for a wider tree
instead of a taller one; it costs the mana of that level. A pair may be woven
once each way (the sideways try is stored as its own pair, `a+b@side`; found
and tried entries carry `way`). `learning.weave.sideways` (true) turns the
sideways choice off.

*Mighty spells and high weaves.* `learning.weave.mighty` {on, from 9, names}:
every spell of level 9, and with `names` the ones bigger than their level
(Power Word..., Mass..., True..., Wish, Time Stop, Meteor Swarm, Gate and the
like), comes out of a weave only with a third known spell on the bench (`c`)
that shares its school or theme; without one the hint says it wants a third.
`learning.weave.cost` {twoFrom 6, oncePerDayFrom 8}: a try toward level 6 and up
uses 2 weaves (a character with only 1 a day spends it), and toward 8 and up
only one such try a day; both come back on a long rest.

*Arcana reads a miss.* `learning.weave.lore` {on, dcs [10, 15, 20]}: a miss is
read with an Arcana check. The bench asks for it like the hit dice prompt
(`web/src/ui/DiceRoll.tsx`): Roll Arcana (the server rolls d20 + bonus) or "I
rolled at the table…" and tap the d20 face (`d20`, bonus added by the server). A
whole total (`arcana`) still works over the API. The study's Arcana check to
start (`d20`, `roll: true` or `arcana`) and the final check use the same prompt. The bonus is an "Arcana" row on the sheet's Stats,
else the Intelligence modifier plus proficiency when the sheet's Character
(the D&D Beyond import) lists Arcana. Under 10 they learn only that the threads
slipped; 10+ the level that stirred; 15+ what kind of thing is missing (a third
spell, another school, a costly material) but not the catalyst's worth; 20+ the
whole hint. A catalyst is read one step further (`dcs` has a fourth total, 25):
10+ "something laid on the bench", 15+ its kind ("a gem", "a precious metal"),
20+ the thing ("a diamond"), 25+ its worth (300+ GP). The told hint is the one
kept, with the catalyst laid and the Arcana total, and the bench lists every
attempt (Your attempts): the spells, the way, the catalyst, and what it made or
said. The third ring shows only when the two laid reach the mighty level, a
miss asked for a third (read at 15+), or the player adds it.

*Level-up picks: what they can take* (Wizard, 2026-12-06). `learning.weave.picks`
`from` 'near' (default) offers only spells sharing a school or theme with a spell
they know; 'any' offers every spell. `maxLevel` caps a pick's level (0: the
highest level they can cast). `check` {on, counts [2, 3, 4, 6, 8]}: in mode
'pick' only counts[tier] spells come to mind, by the day's Arcana roll against the
lore DCs (under 10: 2, 10+: 3, 15+: 4, 20+: 6, 25+: 8), drawn at random. The list
stays after a pick; the next weave draws a new one (POST /spells/weave/pick/roll
draws only when there is no list or nothing on it is left).

*One Arcana roll a day.* The bench takes one Arcana roll a day (the first weave,
or the level-up card, asks for it; `spells_weave_use.arcana_*`, cleared on a long
rest). Every weave that day and the level-up list use it. A changed bonus (an
item, Guidance) is sent as `bonus` and noted in the log.


*Level-up recipes.* `learning.weave.picks` {on, perLevel 1, atStart 0, mode}:
each level gained (caster level past 1) gives a free recipe, taken on the bench
(`POST /spells/weave/pick`). The GM sets `mode` per world: `pick` (the player
picks any spell they can cast, above the open levels, not known or found yet;
`spellId`), `theme` (they pick a school or theme, `tag`, and get a random spell
in it), or `random`. A spell with a gold-cost component still needs its
catalyst on the bench (kept). The recipe is kept like a woven one (`a` is
`pick`) and learned by study as usual; the tree shows it dashed on the
starting ring. The bench state carries `picks` {earned, used, left}.

*Scrolls.* With the bench on, a scroll of a spell in the character's inventory
(an item named like "Spell scroll (Wish)" or "Scroll of Fireball") opens that
spell for study with no weave (`learning.scroll.opens`), connected to nothing:
its study recipe id is `scroll:<item id>` and the tree shows it dashed on the
starting ring. The level gate still holds, so a level 1 wizard can't study Wish
from a scroll until they cast 9th-level spells. Starting from a scroll takes an
Arcana check, DC 10 + the spell's level (`learning.scroll.arcana`), as in 5e.
Once learned it weaves with any spell they know.

*Your tree.* The Spell tree's first view (Your tree) grows from the character:
they sit at the centre with the spells they started with (and gifts) on a ring
around them, grouped by school. Each spell they wove sprouts between the two
spells that made it, one step further out, and a spell a GM recipe teaches
sprouts from the known spells the recipe names, so every character grows a
different shape. A found recipe not learned yet shows dashed; a study in
progress shows its share as a gold arc. By school keeps the old map of what
they know, study and found (`from` holds the pair), with `weave: true` and no
bubbles. Turning weave off goes back to paths and bubbles below.

**Paths and bubbles.** With weave off and `learning.bubbles.on` (default), a spell no
recipe teaches sits on its school's path, level by level. Spells of a school
and level that share a theme (an element such as Fire, Healing for spells
that heal or raise the dead, or for the rest what they do: Elements, Movement,
Protection, Mind, Senses, Summons, Illusions) sit together in a bubble of up to
`learning.bubbles.size` (4); the rest stand alone. The first ones of a school
are open from the start. Any other opens once a spell is known in the one
before it on the path (the same theme one level lower when there is one), in a
linked one of the same theme one level lower in another school (`links`: fire
evocation opens fire conjuration, healing crosses every school), or in the
bubble itself (a gift or a level-up pick). This replaces the "know 2 spells one
level lower" count for school paths. The tree sends `bubbles` (id, school,
level, name, theme, parent, links, spells) and a `bubble` id on each spell; a
study plan says `bubble: {open, parent}`, where `parent` reads like "Fireball
or a spell in the Fire Bolt bubble".

**The player's Codex** shows the spells they know (cast them), the recipes they
can learn now (all met, highlighted), the next ones with what is missing (a
spell, an item and how many they have, an ability score and their score, a
level, mana), the "???" entries, and their requests.

**Ability scores and level** live on the character's spell sheet (Codex → My
spell sheet; the GM edits any). Players may fill in their own unless
`spellPlayerStats` is off. When the sheet has no value, the player's Me page is
read: a block titled `Level`, a block titled `Intelligence` (or `INT`, ...)
holding the number, or a block titled `Abilities` / `Ability scores` / `Stats`
with `STR 10, INT 13, ...`. Only blocks the GM may read count (never "only me").

**Learning.** The player asks (`POST /spells/learn {recipeId}`); with
`spellCraftApproval: gm` (default) the GM approves or rejects it on the Codex's
Requests tab, with `auto` it happens at once. On approval everything is checked
again; then the consumed items are taken from the character's pack (the owner
gets the usual "the GM changed your things" alert), the mana is paid, the spell
is added (`how: crafted`) and it is logged. The GM may "Approve anyway" when
something is missing.

**Import and export.** `GET /spells/recipes/export` gives recipes by spell name
(`{result, prereqs, items, stats, minLevel, manaCost, visibility, gmNotes,
draft}`); `POST /spells/recipes/import {recipes, replace?}` takes the same and
skips one that is already there (same result and prerequisites).

### API (`/api/worlds/:world/spells`)

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/` | all | Settings in short, the SRD credit, sources |
| GET | `/list`, `/facets`, `/s/:id` | all | See above; players only what they may read |
| GET | `/characters` | GM | Every player's sheet and mana |
| GET/PUT | `/characters/:aid` (`me`) | GM, the player | Sheet: `class`, `level`, `abilities {int: 13}`, `castingAbility`; `manaMax` is the GM's |
| POST/DELETE | `/characters/:aid/known[/:sid]` | GM | Give or take a known spell |
| POST | `/characters/:aid/mana` | GM | Adjust mana |
| POST | `/cast` | player, GM | `{spellId, level?, accountId? (GM)}` |
| POST | `/rest` | GM | `{kind: long \| short}` |
| GET | `/log` | all | Players: their own |
| GET | `/recipes` | all | GM: all with notes; players: visible, live ones and a count of "???" |
| POST, PUT, DELETE | `/recipes[/:rid]` | GM | `draft: true` for a draft |
| POST | `/recipes/:rid/approve` | GM | A draft goes live |
| GET, POST | `/recipes/export`, `/recipes/import` | GM | |
| GET | `/codex` | player, GM (`?account=`) | Learned, ready, next, mystery, requests |
| GET, POST | `/learn` | player, GM | Requests; ask to learn |
| POST | `/learn/:lid/approve`, `/reject`, `/cancel` | GM; the player cancels their own | `approve {force?}`, `reject {reason}` |
| GET | `/weave` (`?accountId=` GM) | player, GM | The bench: `on`, `perRest`, `used`, `left`, `step`, `openLevel`, `cap`, `found`, `tried` |
| POST | `/weave` | player, GM | `{a, b, catalyst? (item id), accountId? (GM)}`: `{again, mana, result {spellId, name, level} \| null, hint, plan, bench}`; 409 when off, out of weaves or out of mana |
| GET | `/weave/ways?spell=&accountId=` | GM | Which known pairs would weave a spell |
| POST | `/weave/rest` | GM | `{accountId}`: give the weaves back now (a long rest does it) |
| DELETE | `/weave/:wid` | GM | Take a found recipe or a tried pair back |

Live events: `spells` (the list changed), `spells-recipes`, `spells-char`
(`{accountId}`, to that player and the GM), `spells-learn` (likewise). None
carries content.

## The assistant

| Tool | Who | What |
|---|---|---|
| `list_spells` | everyone (players: what they may read) | Search the Codex |
| `read_spell` | everyone | One spell in full |
| `list_spell_recipes` | GM | Recipes with tiers and notes |
| `draft_spell_recipe` | GM (write) | Suggest a recipe: a card to approve, and even then it lands as a draft the GM approves in the editor |
| `my_spell_codex` | players | Their spells, mana and what they can learn |
| `my_spell_tree` | players | Their spell tree as a flat list (`GET /tree?compact=1`), filtered by status, school or element, or name |
| `my_study_plan` | players | Days, gold, checks and scroll points to study a spell, without starting |
| `my_studies` | players | Their studies: points, days left, waiting for a check or a long rest |
| `my_start_study`, `my_study_days`, `my_study_check` | players | Start a study, log downtime days, roll the final check (their own character only) |
| `my_cast_quote` | players | What a cast costs now and whether it is allowed |

The player tools are not marked write: the player harness only offers tools
without it, and each route keeps a player to their own character. Messages
like "what spells can I learn", "how long to study Fireball" or "how much mana
to cast it at 5th" offer them.

## The spell rules engine

`librarian/src/features/spells/rules.ts` holds the rest of
[Spell_Plan.md](../Spell_Plan.md) as pure formulas with the plan's numbers as
defaults: pools and highest spell level per caster type (full, half, third,
none) and for multiclass characters, upcasting with a surcharge, the casting
limits (one leveled spell per turn, surge cast, echo strain, the high-level
limit, overchannel, low mana), dual cast (empower, fuse, the Arcana check,
the fuse insight), learning (tier gates, ability minimums, study points,
progress per day, materials, the graded final check, level-up insight, memory
a memory of learning, scroll) and spell line mastery.

A world changes any part of it with the setting `spellRules`: a partial object
laid over the defaults, so `{"dualCast": {"unlock": "level"}}` changes only
that. Unknown keys and wrong kinds of value are refused. Lists (the pool
tables, the DC table) are replaced whole; `learning.gates` merges per spell
level. `GET /api/worlds/:w/spells/rules` returns the merged rules and the
preview tables (pool and highest level per character level and caster type;
complexity, study points, days per source, materials and DC per spell level).

The plan's open questions, answered as settings:

| Question | Default | Setting |
|---|---|---|
| Third-caster pool | the plan's table; every pool table is editable per world | `pools.full`, `pools.half`, `pools.third`, `pools.none` |
| Dual cast at level 5 or by a feat | an ability the GM grants; nothing in play gives it yet | `dualCast.unlock` (`ability` or `level`), `dualCast.level` |
| Failed final checks cost coin | no | `learning.failCoinLoss`, `learning.setbackCoinLoss` (share of the materials) |
| Gifted spells count toward line mastery | yes | `lines.giftsCountForMastery` |
| Scrolls and memories | a scroll is a study aid (adds study points; the spell is still studied and checked); a full memory of learning a spell (e.g. taken by a memory spell) teaches it at once | `learning.scroll`, `learning.memory` (`save: true` adds a WIS save) |

### Spell lines

The GM defines lines (World → Codex, or the API): a name (unique, up to 40
characters), a colour (`#e25822`) and a short theme. A spell can be in more
than one line; one in two or more is a hybrid. Line mastery (how many known
spells a character has in a line) comes from `lineMastery` in `rules.ts`.

| Method | Path | Notes |
|---|---|---|
| GET | `/spells/lines` | Every line with its spell ids; a player gets only the spells they may read |
| POST | `/spells/lines` | GM: `{name, color, theme, spells: [names or ids]}` |
| PUT | `/spells/lines/:lid` | GM: change any of those; `spells` replaces the list |
| DELETE | `/spells/lines/:lid` | GM |
| PUT | `/spells/s/:id/lines` | GM: `{lines: [line ids or names]}` replaces a spell's lines |

### The spell rules profile

Everything a world's spell rules are made of, by spell name so it moves
between worlds: the mana settings (`spellManaCosts`, `spellManaPool`,
`spellManaRest`, `spellManaMaxLevel`, `spellManaOverdraw`), `spellRules` (only
what the world changed), the lines with their spells, and the recipes.

- `GET /spells/profile/export` (GM): `{format: "alexandria-spell-rules", version: 1, settings, lines, recipes}`.
- `POST /spells/profile/import/preview` (GM), body `{profile, replace?}`:
  which settings would change, the lines added and updated, the spells this
  world lacks (skipped), the tags and the recipes added and skipped. Nothing is
  written.
- `POST /spells/profile/import` (GM): the same, done. A bad setting, a setting
  a profile does not carry or a bad line refuses the whole import. Lines merge
  by name; `replace: true` clears the world's lines and recipes first.

### The engine in play

World setting `spellRulesOn` (off by default, needs `spellMana`) puts the
engine into casting:

- **Caster levels.** `PUT /spells/characters/:aid/caster {casterLevels: {full, half, third}}`
  (the player too when `spellPlayerStats` is on). With caster levels set, the
  pool and the highest spell level come from the engine's tables (multiclass:
  the full table at the combined caster level); a mana maximum set by hand
  still wins. Without them the old formula or table applies.
- **Abilities.** `PUT .../caster {dualAbility: true, silentAbility: true}`, the
  GM only. Silent casting (`POST /spells/cast {silent: true}`) costs no extra
  mana; the log marks the cast as silent.
- **Casting.** `POST /spells/cast` applies every limit: upcast surcharge, echo
  strain, one leveled spell per turn with the surge cast, the high-level
  limit, overchannel and low mana. It answers with the cost breakdown and the
  saves to roll (the GM applies fatigue on a failure). `POST /spells/cast/quote`
  shows the same without casting.
- **Turns.** `POST /spells/characters/:aid/turn` starts a new turn.
- **Dual cast.** `POST /spells/dual/quote {spellA, spellB}` (the same spell
  twice is empower), then `POST /spells/dual {..., arcana: total}`. The mana is
  spent either way; a failure gives the next Arcana check its penalty.
- **Rests.** A short rest resets the turn, echo strain, the surge cast and the
  dual cast; a long rest also the high-level spells.

### Studying a spell

With `spellRulesOn`, a character learns a spell taught by a recipe by studying
it on downtime days. Downtime is time between adventures, not a rest: one day
is 8 hours of study. Each day earns 1 to 3 study points: 1 alone, 2 with a
text, 3 with a mentor (a lab adds 1). A DownTime task linked to a study
(link kind `spell-study`) adds a study day for every 480 minutes worked, and
keeps the rest for next time; travel rounds never count. For a 3rd-level spell
(13 points):

| How | Days | Gold |
|---|---|---|
| Alone | 13 | 250 |
| With a text | 7 | 250 |
| With a mentor | 5 | 500 |

- **Plan.** `POST /spells/study/plan {spellId, source, lab}` shows what is
  missing (the recipe's spells, the tier gate, ability, level, pool, the source
  the tier allows), the points, days by source, gold, the final check's DC and
  the character's bonus (casting modifier + proficiency).
- **Start.** `POST /spells/study {spellId, source, scroll, arcana}`. A tier with
  an Arcana check needs its total to start. Starting again picks up a stopped
  study with its points.
- **Days.** `POST /spells/study/:sid/days {days}`. The GM's days count at once,
  a player's wait for `POST /spells/study/:sid/approve` unless
  `spellCraftApproval` is `auto`. The GM can set points with `PUT /spells/study/:sid`.
- **Final check.** When the points are complete, `POST /spells/study/:sid/check
  {d20}` (or leave d20 out to roll on the server). A failure keeps the points
  and waits for a long rest; then try again. A natural 1 or failing by 10 sets
  the points back.
- **Scrolls.** A scroll is used once. Studying with it (`scroll: true`) adds a
  quarter of the points and keeps the scroll, so it can still be cast after
  the spell is learned. Casting it first (`POST /spells/study/:sid/scroll-cast`)
  spends it and takes its points back off the study.
- **Stop.** `POST /spells/study/:sid/stop` keeps the points.

`GET /spells/study` lists the character's studies (the GM sees all). Changes
go out live as `spells-study`.

### The spell tree

`GET /spells/tree` lists every spell in the world (all SRD spells, and homebrew
a player may see), grouped by school of magic, with hybrid spells (in two or
more lines) in `hybrids` between the schools and spells without a school
under Others. Each spell has a status: `known`, `gift`, `studying`, `stopped`,
`learn` (its requirements are met: it can be started), `locked` (a recipe
teaches it but something is missing, listed in `missing`), `hidden` (a hidden
recipe, GM only; a player sees it as dark) or `dark` (no recipe yet).

In the app: Codex → **Spell tree** (players see their own; the GM picks a
character). Picking a spell opens its panel: what is missing, the study table,
Start learning, days of study, the final check and the scroll. The view lives
in `web/src/features/spells/tree/` and is copied from the standalone Spell
Tree app ([Wizard815/DND-Spell-Tree](https://github.com/Wizard815/DND-Spell-Tree),
`scripts/sync-alexandria.sh`): change it there. On the web each spell shows
an icon for its element (or its school), and `dark` and `hidden` spells show
no icon or name. To change which spells teach a spell, the GM edits its
recipe in Codex → Recipes; a spell with no recipe is taught by its school.
That app can also sign in to
a world and show its tree; the server must list the app's address in
`ALX_CORS_ORIGINS`.

Not yet: the fuse insight toward recipes, and the cast panel.

## Players gain and import spells

Players get new spells without the Game Master handing out each one. Every
option is per world (World settings → Spells & mana → **Players gain spells**)
or per player (their card on Codex → Characters). Players use the **New
spells** tab of their Codex. Code: `librarian/src/features/spells/gain.ts`
(rules) and `changes.ts` (routes); web `GainTab.tsx` and `GMGain.tsx`.

**Gift spells.** Codex → **Gift spells** (or the button on a character's
card) is one menu for every gift: tick the players, then add gifts. Each gift
is either **a spell you pick** (given now; a player who knows it already is
skipped) or **they choose** (an open free spell they spend later, up to a
level and optionally only from their tree, with a count), and each gift can be
unticked for some of the players. A named spell is found by searching
(capitals, spaces and apostrophes don't matter) and tapping it; nothing needs
exact typing. Each gift is one of:

- **Learn instantly**: the player learns the spell right away,
  with no study days and no final check.
- **Start learning**: they get the spell's recipe (how to cast it) and its
  study starts at once, with
  no requirements (gates) and no materials to buy. They can cast it once they
  master it: the study days and the final check. Needs the spell rules (studying) on.

A free spell can be capped at a spell level (default: what they can cast) and
limited to what is open on their spell tree, and can carry a reason the
player sees. The player chooses when to spend it. The Game Master can take
back one that is not spent.

**Studies at once** (`spellStudyLimit`). A character may be studying only so
many spells at the same time: proficiency bonus + Intelligence modifier by
default (at least 1), or + spellcasting modifier, a set number, or no limit.
Starting a new study past it fails with a message; free-to-learn spells from
the Game Master don't check it. The Game Master is never stopped.

**Spell picks by level** (`spellPicks`, off by default). Like 5e's spells
known: `first` picks at level 1, `perLevel` more each level after, `cantrips`
apart, plus the bonus picks the Game Master sets per player. Up to a cap (what
they can cast, or a set level), from any spell or only open ones on the tree.
A pick is learned at once or starts a study already part done (`mode`,
`headStart`), and happens at once or waits for approval (`approval`).

**Importing spells.** A player brings in the spells they already have from:

- **browsing all spells**: search, filter by level and school, tick,

- **their Character module** (filled by the 5e character import on the sheet,
  for a character brought in from an online 5e character builder),
- **a pasted list** from any other sheet or app (headings like "1st level:",
  checkboxes, page numbers and "(R)" marks are ignored), or spells found by
  searching and tapped onto the list,
- **a handwritten page** they photographed on the Handwriting page, once
  Oracle has read it.

Names are matched to the world's spells: exact names first, then without the
owner ("Tasha's Hideous Laughter" is Hideous Laughter in the SRD), then a
close spelling when only one spell is that close (shown as "read as …"). A
player only matches spells their tree shows them (SRD, the official books,
public and their own spells), so an import never reveals hidden homebrew.
Names not found are listed for the Game Master to add as homebrew.

**Player changes** (`spellPlayerEdits`): imports and removing a spell
**work at once while the Game Master reviews them** (`trial`, default),
**wait for approval** (`approve`), **happen at once** with no review (`free`),
or are **not allowed** (`off`). The per-player **Can edit their spells
freely** switch makes one player's changes happen at once whatever the world
setting. On the Requests tab the Game Master keeps (or approves) all of a
request, unticks some spells and keeps the rest, or denies it with a reason.
In `trial` mode, unticked or denied spells are taken back (added ones removed,
removed ones restored), and the player can undo their own change while it is
under review. Every change is in the spell log.

Routes: `GET /spells/gain`, `POST /spells/picks` (`grantId` to spend a free
spell), `POST /spells/changes/preview`, `POST /spells/changes`,
`GET /spells/changes`, `POST /spells/changes/:id/approve|reject|cancel`,
`POST /spells/gifts`, `GET /spells/changes/names`,
`POST|DELETE /spells/characters/:aid/grants[/:gid]`,
`PUT /spells/characters/:aid/rights`.

## Settings

| Key | Default | |
|---|---|---|
| `spellsPublicSrd` | false | Players may read every SRD spell |
| `spellPlayerStats` | true | Players fill in their own spell sheet |
| `spellMana` | false | Mana instead of spell slots |
| `spellManaCosts` | `[0,2,3,5,6,7,9,11,13,15]` | Cost per spell level |
| `spellManaPool` | formula `level * 4 + mod` | `{mode: formula \| table, formula, table[20]}` |
| `spellManaRest` | `{long: full, short: none}` | |
| `spellManaMaxLevel` | off | `{on, table[20]}` |
| `spellManaOverdraw` | false | |
| `spellManaPlayerEdit` | true | Players may change their own mana, with a note |
| `spellRulesOn` | false | The spell rules engine in casting and studying (needs `spellMana`) |
| `spellRules` | `{}` (all defaults) | The spell rules engine, above; only what the world changes |
| `spellSchoolPaths` | true | With the engine on, a spell with no recipe is taught by its school |
| `spellBooks` | `{}` | Official books turned off, e.g. `{"XGE": false}` |
| `spellCrafting` | false | |
| `spellCraftApproval` | `gm` | or `auto` |
| `spellCraftHidden` | `mystery` | or `hide` |
| `spellPlayerEdits` | `trial` | or `approve`, `free`, `off`: players' imports and edits |
| `spellStudyLimit` | `{mode: int, fixed: 2}` | Studies at once: `int`, `casting`, `fixed` or `off` |
| `spellPicks` | `{on: false, first: 2, perLevel: 1, cantrips: 2, cap: castable, from: any, mode: learn, headStart: 0.5, approval: auto}` | Spell picks by level |

## Tests

`librarian/test/spells.test.ts` (the list, filters, imports and dedupe, mana,
crafting, approval, items used up, visibility, the assistant tools), the
security seeds in `librarian/test/security-world.ts` (crawled by
`security-crawl.test.ts` and `web/e2e/leaks.mjs`), and `web/e2e/spells.mjs`
(the GM turns everything on and makes Fire Bolt + Burning Hands → Scorching
Ray with INT 13; a player on a phone sees it locked, meets it, asks; the GM
approves; the player casts it with mana). `librarian/test/spell-gain.test.ts`
and `web/e2e/spellgain.mjs` cover free spells, studies at once, picks,
imports and approval.
