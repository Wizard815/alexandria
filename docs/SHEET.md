# Player sheet

A small companion to the paper character sheet (`features/sheet`). Each player
opens **Sheet** (My character) and arranges it with **Arrange**: add, move,
widen, rename, fold or remove modules. Nothing on it replaces the paper sheet.

## Modules

| Module | What it shows | Who edits |
|---|---|---|
| Character | a character imported from D&D Beyond (house rule, unofficial): scores, AC, skills, spells, items | Import / Update |
| Stats | AC, initiative, speed, proficiency, passive Perception / Insight / Investigation, spell save DC and attack, plus any rows the player adds (Edit rows) | the player; the D&D Beyond import fills rows with the same names |
| Health | HP, max HP, temporary HP and conditions; Damage / Heal / Temp buttons | the player and the GM |
| Mana | the mana pool from the Codex (only when the world uses mana); Spend / Restore with a reason | the player (within the pool) and the GM |
| Inventory | the player's pack, read from Inventory | in Inventory |
| People I know | allies, enemies and others, each with a note and optionally their library page (LegendKeeper/Kanka imports included); filter by relation; ask the broker about them | the player |
| Quick notes, Text | free notes | the player |
| Recently | people, places and factions named in the last 3 published session summaries; add a person to your people, or ask the broker | automatic |
| Counters | inspiration, hit dice, arrows… with an optional maximum | the player |
| Checklist | goals and errands | the player |

People, notes, text, counters and checklists can be marked **private** (the
lock): then only that player sees them, the GM included. Health, mana,
inventory and Recently are always visible to the GM.

**Recently** reads the published summaries each time it opens: a person the
party knows (People), a library page the player can open that is a place or a
character (by its kind, tags or folder, e.g. `Locations/Bramblegate`), or a
bold name under *People met*. A tap adds a person as an ally or an enemy.

## Import from D&D Beyond (unofficial)

It is a house rule (`mods/dndbeyond-import.alxmod.json`, setting `sheetDdbImport`, off by default): the GM turns on
**D&D Beyond import** under World → Mods & rules, and then **Import** shows on the sheet (the player on their own, the GM
on any player's). It reads a character from D&D Beyond.
D&D Beyond has **no official API**: this reads the character data the D&D Beyond site uses for itself
(`character-service.dndbeyond.com/character/v5/character/<id>`), so it can break or change without notice. The import
screen and the Character module both say so.

- Paste the character link (`https://www.dndbeyond.com/characters/12345678`). The character must be **public** on D&D
  Beyond (Character Settings › Character Privacy › Public); a private one gets a message saying how to change that.
- If the link stops working, **Paste the JSON**: open the character-service address above in a browser and paste the page.
- **Read character** shows a preview first. The **Character** module (race, classes, ability scores and saves, AC as an
  estimate from worn armour, speed, initiative, passive Perception, inspiration, hit dice, spell slots and pact slots as
  they were when imported, attacks with worn weapons (an estimate assuming proficiency), class features and racial
  traits, limited uses, skills, languages, feats, spells, items, coin, personality and backstory) is always written; the
  rest is chosen: the **Stats** module's rows (AC, initiative, speed, passives, spell DC and attack; the player's own rows
  stay), spell slots (*Spell slots L1*…, *Pact slots*), limited uses (Rage, Ki, Second Wind…) and hit dice as
  **Counters** the player ticks in play (an entry with the same name is updated), HP / max / temporary HP (logged with source *import*), conditions (added, not replaced), the character name,
  class, level and ability scores for spells and mana (skipped for a player when the GM keeps them, `spellPlayerStats`),
  items sent to **Inventory** (a player's wait for the GM's approval as usual; names already there are skipped) and, for
  the GM only, known spells that match the world's spell list.
- **In a world with mana** (the MANA house rule, `spellMana`): mana takes the place of spell slots, so no slot
  counters are made and the import says so. The Character module shows the mana pool where the slots would be
  (the import keeps D&D Beyond's slot numbers in its data, unused). The mana pool comes from the class and level the import sets (or the GM's own maximum). Spells
  a character can cast are the ones in their codex: a player's import lists their D&D Beyond spells on the Character
  module only, and the GM adds them (the import's known-spells option, or by hand) or the player studies them. Squire's
  **Spells** button lists the codex spells with their mana cost and counts the imported ones the codex does not
  have, with an **Import** button that sends them into the codex under the GM's rules for player imports. A mana-world
  import also removes slot counters an earlier import made.
- **Update** on the Character module imports the same character again; the module is replaced, never doubled.
- It only goes one way. Nothing updates by itself, and nothing changed in Alexandria is written back to D&D Beyond (its
  unofficial data is read-only). Item quantities and items removed on D&D Beyond are not changed in Inventory.

Nothing else on the sheet changes, and nothing is sent to D&D Beyond except the request for that character.

## Rests

When the Game Master takes a rest on the world clock (**Short rest** or **Long rest**):

- **Short rest:** counters that come back on a short rest refill (an imported use marked "short rest", such as Second
  Wind, and pact slots). Each player who has hit dice left gets a **Short rest** card on whatever page they are on:
  set how many with − / + and **Roll 2d6** in the app, or tap **I rolled at the table…** and tap each die's number
  (then **Use 2 dice**; a big pool can be typed as one total). Each die heals the roll plus the Constitution modifier
  (at least 0) and is ticked off the hit dice counter. **Done** closes it.
- **Long rest:** full HP, temporary HP gone, one level of Exhaustion off, and every counter that comes back on a rest refills (spell
  slots, uses). Hit dice come back too: all of them (5e 2024, the default) or half the total, biggest dice first
  (Settings, Player sheets: **Hit dice back on a long rest**, `sheetHitDiceLong`).
- Mana refills by the world's mana rules as before. Counters a player made by hand have no reset and are left alone;
  an imported counter keeps its reset (`reset: short | long` on the entry).
- API: `GET /sheet/:aid` has `rest` (the waiting short rest and the dice left); `POST /sheet/:aid/hitdice`
  `{ counterId, rolls: [4, 2] }` (tapped), `{ counterId, count }` (rolled here) or `{ counterId, sum, count }`;
  `POST /sheet/:aid/rest/done`.

### One roll prompt

Every place that asks a player for a roll uses the same prompt (`web/src/ui/DiceRoll.tsx`): a **Roll** button that
rolls in the app, and **I rolled at the table…**, which opens the die's faces to tap. Where the app does not know the
bonus, a bonus box sits in front and is added to the face. A tapped natural 20 or 1 counts as a crit wherever the rule
cares. Used by hit dice, quick-time checks, encounter checks (a story event shows only the faces: players roll real
dice there), downtime events, initiative on the phone (`POST /initiative/mine/roll { d20?, bonus? }`: the bonus box starts
at the sheet's Initiative; a changed one, say for a potion, is logged with what the sheet says), and the weave's checks.

### Passive checks

A quick event of kind **Passive check** (`kind: passive`, `skill` default Perception, `dc`) has no roll. It is settled
when sent: each player's passive score is read from their sheet (the Stats module's "Passive Perception" entry, else
the imported character's), and only those at or over the DC get the prompt ("You notice it"). The rest never see it.
The GM sees every score, "noticed" or "missed it", and "no score on the sheet" for a sheet without one.

## Skills and bonuses

Every sheet has a **Skills and bonuses** module (wide, after Stats; it can be moved or folded, not removed): the six
ability scores with their check and save, all 18 skills, initiative and the passive scores. Tap any row to see what makes
its number.

- **Base**: the ability modifier (the Codex's ability scores, else the imported character's) plus proficiency times the
  row's mark: ○ none, ◐ half (Jack of All Trades), ● proficient, ◉ expertise. Marks come from the D&D Beyond import;
  the GM can change any, and so can the player where they keep their own scores (`spellPlayerStats`). A number typed on
  the **Stats** module under the same name ("Arcana +7", "Initiative +3", "Passive Perception 15") takes the base's place.
- **Bonuses** the GM adds (`＋ Bonus`, or Minerva with `add_sheet_bonus`): from an **item** (counts only while they carry
  it), an **effect** (Bless, Guidance, a curse), a **condition** (counts only while they have it) or a plain **GM edit**. Each
  adds, takes away or sets the row, and may give advantage, disadvantage or an automatic fail. It can aim at one row, a
  passive score only, or a group: every d20 test, every check, every save, every skill, or everything with one ability.
  Edit or remove one from its "…" menu. **Lasts**: until removed, until the next short or long rest, until the next long
  rest, or for a time on the world clock (minutes, hours, days from now; it shows the in-world date it ends). Rests from
  the clock's buttons and the clock passing the end time remove it, and the log says it ended.
- **Build bonuses**: a feat, the background, species, class or a third-party / homebrew option. The player can add, change
  and remove these themselves (where they keep their own scores); item, effect, condition and GM bonuses stay the GM's.
  A proficiency mark can say where it comes from ("Background: Sage").
- **Names from the Compendium**: the bonus form's name field searches the Compendium for what the source is (feats;
  species and their traits; backgrounds; class features; spells for an effect; conditions; anything for "other"),
  covering the core rules, turned-on books, mods and the world's homebrew. Picking one fills the name, shows its text,
  and keeps a link (`ref`), so the name opens its Compendium card on the sheet. Free text still works for anything the
  Compendium lacks. Every name in play (bonuses, condition rules, imported parts) also gets its hover card when it matches.
- **From the D&D Beyond import**: where each proficiency came from (class, background, species, feat), half proficiency
  (Jack of All Trades), and the import's bonuses, advantage and disadvantage on checks, saves, initiative and passives
  (Alert, a cloak, Dwarven Resilience) are listed under In play as "imported". The import's own totals it copies onto
  Stats are then not counted twice; a number the player types there still wins.
- **Condition rules** apply on their own: Poisoned and Frightened give disadvantage on checks, Exhaustion takes 2 per level
  from every d20 test (World setting `sheetExhaustion: '2014'` uses the older disadvantage rule instead), Restrained gives
  disadvantage on Dexterity saves, Paralyzed, Stunned, Unconscious and Petrified fail Strength and Dexterity saves.
  Advantage and disadvantage cancel the 5e way; a passive score takes +5 or −5 for them.

Every change (a mark, a bonus added, changed or removed) is in the sheet log.

The same numbers drive play: the roll prompt (quick events, encounter checks, downtime events) starts its bonus box at the
sheet's number and says when the sheet gives advantage or disadvantage (the player can still change the bonus; the change
is noted); phone initiative and passive quick events read it on the server. Squire answers "what's my Stealth?" from it
with no model, and its brief and Minerva (`sheet_bonuses`) get the whole table with the reasons.

## Compendium cards on the Character module

Attacks, limited uses, feats, features, skills and spells on the Character module that the Compendium knows are
underlined. Hover one (desktop) for its card; click, tap or press and hold it to keep the card open with **Go to the
Compendium** and **Share**. The names are matched as a list (`POST /compendium/match` with `list: true`), so a
common one-word name such as Dagger counts here, unlike in a transcript.

## From the GM

The GM can leave one player secret **notes** and **goals** (Player sheets, that player's tab). They show in that player's **From
the GM** module (movable, not removable) and nowhere else; new ones carry a New tag and a toast. The player can tick a
goal done; only the GM can change or delete them.

## Conditions

The condition picker lists the conditions the world's game modules define (SRD 5.2, 5.1 or an import), plus a few table
states (Concentrating, Blessed…). Hovering a condition shows its rules summary; a tap opens the full text. With no
module that defines conditions, the usual 5e list is used.

## House rule: inspiration as re-rolls

Off by default (World settings → Player sheets, `sheetRerolls`, with `sheetRerollCap`, default 3 of each kind). The GM
rewards good role play with re-roll tokens of three kinds: **personal** (re-roll your own roll), **everyone** (re-roll
anyone's roll at the table) and **GM** (make the GM re-roll). Each sheet gets a Re-rolls module; the player taps Use, the
GM gives or takes back from the sheet or the status bar's quick panel, with a reason. Every change is in the sheet log
(kind `reroll`), and the GM gets a toast when a player spends one.

## Asking the broker

The speech-bubble button on a person, place or faction opens a question with ready-made ideas (who they work for, what
shops a town has, who leads a faction). The player can rewrite it; *Ask the broker* opens the Broker page with the
question filled in, and the broker names its price as usual before anything is spent.

## Health and the combat tracker

The sheet keeps a player's HP between sessions. When the GM adds the player to
the combat tracker without numbers, the tracker starts from the sheet. After
that they stay in step both ways: damage in the tracker shows on the sheet,
and damage or healing on the sheet updates the tracker (death saves and the
Stable/Dead tags follow the same rules).

## The log and the GM's status bar

Every HP, max HP, temporary HP and condition change is written to the sheet
log with who made it and where (sheet, combat tracker, GM). Mana changes stay
in the spells log (`GET /spells/log`); the sheet log view merges both.

The GM sees a status bar across the top of every GM page: each player's name,
HP bar, temporary HP, conditions, death saves when down, and mana. A tap opens a quick
panel to deal damage, heal, add conditions, change mana and give re-rolls, with a link to **Player sheets**, which shows each sheet (without private modules) and the
whole party's change log.

## API

Under `/api/worlds/:world/sheet` (`:aid` is `me`, or for the GM any player's
account id or character name):

- `GET /:aid`: the sheet (vitals, mana, modules).
- `POST /:aid/import/ddb { url | json, dryRun?, apply?: { health, conditions, name, stats, sheetStats, counters, spells } }` (403 unless the house rule is on): import from D&D Beyond (unofficial; `spells` is the GM's only).
- `PUT /me/modules { modules }`: the player's own layout.
- `POST /:aid/vitals { damage | heal | hp | maxHp | tempHp | setTempHp | conditions, note? }`.
- `POST /:aid/mana { delta | set | full, note? }` (mana must be on).
- `GET /:aid/recent`: recently seen people and places, as that player sees them.
- `GET /log[?account=]`: HP, mana and bonus changes, newest first.
- `GET /:aid/bonuses[?text=1]`: every check, save, skill, initiative and passive with its parts and the bonuses in play.
- `POST /:aid/bonuses { target, amount, mode: add|set, roll: adv|dis|fail|null, source: item|effect|condition|gm|feat|background|species|class|other, label, itemId|item, condition, note, until: none|short|long|time, minutes }` (GM; the player for build sources), `PATCH /:aid/bonuses/:id`, `DELETE /:aid/bonuses/:id` (same rule).
- `POST /:aid/proficiency { key, mark: none|half|prof|expert|null, from? }` (the GM; the player too when `spellPlayerStats` is on).
- `GET /party` (GM): every player's health, mana and re-rolls.
- `POST /:aid/rerolls { kind: personal|party|gm, delta, note? }` (re-rolls on; the GM gives or takes back, a player spends their own).
- `POST /:aid/gm-notes { kind: note|goal, text }` (GM), `PATCH /:aid/gm-notes/:id` (GM: text/kind/done; the player: done on a goal), `DELETE /:aid/gm-notes/:id` (GM).

Assistant tools: `party_status` (GM read), `read_sheet`, `sheet_bonuses` and `sheet_log` (reads for both: a player's helper only ever gets that player's own sheet and log, and the GM's assistant never gets a module the player marked private), and `change_player_hp`, `change_player_mana`, `give_reroll`, `add_sheet_note`, `update_sheet_note`, `add_sheet_bonus`, `remove_sheet_bonus` and `set_sheet_proficiency` (writes the GM approves; a player's helper may set their own proficiency where allowed). The player helper is also given the goals and notes the GM put on that player's sheet with every question, so it can answer "what does the GM want me to do" without a tool call.

A check against real models (Hy4 Flash for the GM, Ternary Bonsai 9B for a player) is in `web/e2e/features-real.mjs` (`FEATURES_REAL=1`; it costs under a cent).

## Session prep

Before game night the GM can have the assistant write each player a short
note (Session prep card on the GM home page, or "send each player a session
prep"): last time, where their character stands, their open threads, and
one thing to think about. Each draft is written by the Players model from
that player's own brief only (their sheet, items, goals, journal, the
published session log), so a GM-only note or another player's quest never
reaches it; with no model it is built from that brief for the GM to edit.
The GM's own line for everyone is added as written. Drafts are the GM's
alone until sent; a sent prep arrives as a kept private chat in Messages.

API (`/api/worlds/:w/prep`): `GET /` (GM: drafts and the last two weeks
sent; player: theirs), `POST /` `{accountIds?, note?, title?}` (GM),
`PATCH /:id` `{text?, title?}`, `DELETE /:id`, `POST /send` `{ids?}`.
MCP tools: `draft_session_prep`, `list_session_prep` (GM),
`edit_session_prep`, `send_session_prep` (GM write key).
