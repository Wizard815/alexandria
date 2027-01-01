# Tavern games

Dice games at the tavern, with the players and NPC gamblers at the same
table. It is a house rule (`mods/tavern-games.alxmod.json`): the Game Master
turns **Tavern games** on under **Mods & rules**. Its options say whether
players may sit down at an open table themselves, whether they may play
from the party pouch, and whether cheating is allowed.

![The House screen](screenshots/tavern/tavern-house.png)

| Who | Where | What they get |
| --- | --- | --- |
| Game Master | **Tavern games** (Play menu) | The House screen: tables, the gambler roster, the games, past games. Every hidden die, purse, temperament, loaded roll and tell. A table's controls (start, pause, end, the players' screen, pace...) are under its ⋯ menu. |
| Player | **Tavern** (player menu, and a card on Home when it is their turn) | Their own seat on the phone: big buttons, the pot, whose turn, a turn timer, every roll. |
| The table | The players' screen (TV) | Each table the GM puts on it: open dice, the pot, whose turn, the last thing that happened. |
| The GM's Table | A Tavern games block | Each table playing, its pot, whose turn, and tricks waiting on the GM. |
| Home-screen panel | The Android panel widget (pick a Tavern table) | The game, round, pot, your dice and score, whose turn; Bank / Roll again buttons on your turn. |
| Notifications | "Your turn at the tavern" (the *Your turn* alert) | On the page, the Android app and web push, once per turn. |

## The games

Games are data. The rule brings seven; the GM copies one on the **Games**
tab to make a world's own (change the buy-in, rounds, dice...), and another
mod can add a pack under `content.tavernGames`.

| Game | How it plays |
| --- | --- |
| Troll's Dice | Everyone and the House roll 2d8. Once, re-roll one or both dice at 5 sp a die, then stand. Ties go to the House. |
| King's Gambit | 10 gp buy-in, 5 rounds of 4d4. Re-roll any dice at 1 gp each (into the pot). Four of a kind counts double. |
| Dragon's Hoard | 5 rounds of pushing your luck on 2d6. Bank any time; a 7 loses what is not banked. |
| Bones and Bluff | 3d6 under the cup, then bet: raise, call or fold. Triples double; best hand takes the pot. |
| Giant's Twenty-One | Real cards from a four-deck shoe against the House: hit, stand, or double down on the first two cards. Aces 1 or 11; the House keeps its second card face down and draws below 17. Twenty-one on the deal pays 3 to 2. |
| Wyrm's Wheel | A real single-zero wheel (0 to 36 in the true pocket order), one ball for the whole table: colours, odd or even, low or high (×2), dozens and columns (×3), or one number (×36). The House keeps 2.7%. |
| Gnome Reels | Three weighted reels of 20 stops (1 Crown, 2 Dragons, 3 Goblets, 4 Skulls, 4 Coins, 6 Moons). Three crowns ×60, dragons ×30, goblets ×20, any three alike ×12, two crowns ×6, one crown ×2. Pays back about 93.5%. |

**What changed in the overhaul (1.5.4).** The first versions came from a
Python app and some were thin: twenty-one ran on 2d10, the wheel was a d37
with a few colour bets, the reels were even dice with a pay table that lost
nearly everything, and Troll's Dice had no choice to make. Now twenty-one
deals real cards, the wheel spins once for everyone with every standard bet,
the reels have weighted stops and a pay table worked out to a fair House
edge, Troll's Dice has a paid re-roll, and every dice game can be played
with **real dice at the table** (the GM turns it on per table: each player
gets the app's one roll prompt and taps the faces they rolled; the server
checks them and rolls for the gamblers). The odds (what each bet pays, how
often, what the House keeps, a player's chance to bust on the next roll or
card) show on the bet board, in the rules, and to the Squire.

**How it looks.** Twenty-one is laid out as a blackjack table: the House
deals at the top (hole card face down), every gambler's spot along the felt
with their chip and cards, your spot at the bottom, and no pot (each spot
plays the House alone). The shoe is real: a set number of decks (1 to 8),
cards never come back until it is shuffled, and a cut card (40 to 95% in)
says when; the dealer shuffles before the next hand, a "Play again" keeps the
shoe, and the GM can **Shuffle the shoe now** from the ⋯ menu. The meter on
the felt shows the cards left and the cut card; a player's bust chance counts
only cards they have not seen. The wheel is a roulette wheel (wooden rim,
gold frets, turret, a ball that spins round and drops into its pocket,
tilted in 3D), bets go on a felt table (0 on top, three columns, dozens and
even-money bets down the side, "2 to 1" under the columns; lying down on
wide screens) with a chip on the bet. Dice drop onto the table and tumble in
3D: d6 cubes with pips, and d4, d8, d10, d12 and d20 shapes.

![Twenty-one with real cards](screenshots/tavern/tavern-cards.png)
![The roulette wheel](screenshots/tavern/tavern-wheel.png)
![3D dice dropping](screenshots/tavern/tavern-dice-dropping.png)
![A one-number bet on the wheel](screenshots/tavern/tavern-wheel-bet.png)
![Real dice tapped at the table](screenshots/tavern/tavern-real-dice.png)
![The wheel on the players' screen](screenshots/tavern/tavern-screen-wheel.png)

A game's fields (see `librarian/src/features/tavern/engine.ts`, `parseGame`):

| Field | Meaning |
| --- | --- |
| `dice` | `{ count, sides }`, plus `faces` (names, e.g. reels) or `zero` (faces 0 to sides-1, a wheel). |
| `rounds`, `mode` | How many rounds; `pot` (seats play for the pot) or `house` (each seat against the House). |
| `buyInCp`, `anteCp`, `stake` | Coin in copper: a buy-in once, an ante each round, or a bet each round (`{ minCp, maxCp }`). |
| `reroll` | `{ costCp, maxPerRound }`: re-roll any dice, paying per die into the pot. |
| `push` | `{ mode: again or add, dice, max, label }`: roll again and add up (Dragon's Hoard) or add a die (twenty-one). |
| `bust` | `{ sumIs: [7] }` or `{ sumOver: 21 }`. |
| `betting` | `{ minRaiseCp, maxRaises }`: a betting round before the dice show. |
| `house` | `{ hitBelow, hidden }`: the dealer draws below a number and hides some dice. |
| `allSameX`, `picks`, `pays` | All alike multiplies the score; bets on sets of faces; payouts on pairs, three alike, a face, or `count` (at least `n` of a face). |
| `cards` | `{ decks, cut }`: a shuffled shoe instead of dice (cut: percent dealt before the shuffle, default 75); hands count like twenty-one. `dice.count` is the cards dealt. |
| `double`, `naturalX` | Double down on the first cards; twenty-one on the deal pays this many times the stake back. |
| `wheel`, `numberX` | The pockets in order round the wheel (one spin for the table); a stake on one number (`n:17`) pays this. |
| `weights` | Stops per face on a reel (uneven faces, slot machines). |
| `win`, `tie` | `highest`, `beatHouse`, `picks` or `pays`; ties go to the `house`, `split`, `rolloff` or `push`. |

Every roll comes from a seeded generator on the server (the seed never
leaves it), so a fixed seed replays a whole game, and every roll is logged.

## Coin

Coin is kept in copper and shown as gp, sp and cp. It comes out of the
player's purse on the sheet (or the party pouch, when the rule allows it)
and goes back the same way, as the shop does; an NPC's purse is on the
roster. Every coin change writes a row the GM sees under **Coin moved**.

Table options: a House **rake** (a % of each pot), a **table limit** (the
most one seat can put in), a **max bet a round**, and a **turn timer**. A
seat that is all in plays on for a **side pot**: it can only win what it
matched. The **House bias** loads the House's dice (only the GM sees it).

## Gamblers

Up to 10 NPC gamblers sit at a table, plus the House dealer. Each has a
name, a blurb, a portrait (or comes from a person in the library), a purse
tier (Pauper 1 to 20 gp, Commoner, Merchant, Wealthy, Noble, High roller up
to 5,000 gp), a temperament and a Sleight of Hand bonus, and may have a
tell. **Make gamblers** generates them. The roster carries over between
games; a regular sits at one table at a time, and **Swap** on a seat
before the game trades places with one waiting at another table.

| Temperament | Plays |
| --- | --- |
| Cautious | Banks early, re-rolls little. |
| Steady | Plays the odds. |
| Reckless | Pushes long, raises often. |
| Sore loser | Steady when ahead, reckless when behind. |
| Cheat | Sometimes rolls loaded dice (two rolls, the better kept). The GM sees each loaded roll. |

How a gambler decides, in order: the **Arbiter** (the rerank model) ranks
the legal moves for its situation; then the **small model** (the audit job,
else the player helper) picks for every waiting gambler in one call, from
numbered legal moves only; then the **rules**: odds by temperament. A
model that is off or does not answer, or an answer that is not a legal
move, falls through to the next. Each gambler sees only its own hand and
the open table. The GM sets the **pace** (instant, or 1 to 3 seconds a
move), can turn the models off for a table, and can switch any gambler to
**I click its moves**.

## Cheating and tells

Each of these uses the app's one roll prompt: the bonus starts from the
sheet's Skills and bonuses (the player may change it), and the player rolls
here or taps the d20 they rolled at the table.

- **Watch** a gambler: Perception or Insight against the table's DC (13).
  Spotted, the tell shows to that player only.
- **Call cheat**: Insight or Perception against their Sleight of Hand. A
  cheat with a loaded roll is thrown out and loses what they put in.
- **Try a trick**: the player rolls Sleight of Hand; the GM lets it happen
  or refuses; allowed, their next roll is loaded, and the House rolls
  Perception to notice (the GM sees whether it did).

These checks go through the world's house-rule roll hooks like any roll in
the chat, so a mod that changes rolls changes them here too.

The GM also has the House's own levers from the old app: **Add to the pot**
(⋯ menu, pot games: the House sweetens the pot) and, on a seat's ⋯, **roll
its dice again** for a cocked die (free, logged).

![A player's turn on the phone](screenshots/tavern/tavern-phone-turn.png)
![The players' screen](screenshots/tavern/tavern-screen.png)

## The assistant

`start_tavern_game` (GM only, through an approval card) sets up and starts
a table: a game by name, players, how many gamblers, a buy-in.
`tavern_status` reads every table in a few lines: the GM's view for the GM,
a player's own view (their dice or cards, their moves, their chance to
bust, and what each bet pays and how often) for the Squire. When a
game ends, a line goes to the table chat, to Minerva's memory and to the
next session log.

## Buildings: casinos, taverns, inns and dens

A building is a place with its own crowd and tables: a casino, a tavern, an inn, a gambling den or a gambling hall. On the House screen, **Buildings → New building** starts from one of three things (**Start from**):

- **A ready-made building.** Its own tables and games, with names, who sits where and a high-limit room if it has one. Five come with the Tavern games mod: *Tavern corner* (one dice table), *Inn card room* (a card table run by the House and a bluffing table), *Dockside den* (illegal, dice only), *Gambling hall* (wheel, cards, reels, dice and a high-limit room) and *Grand casino* (never closes, nine tables). It also fills in its crowd, hours, legal or not and the town's money; anything you set yourself wins. Other mods can add buildings under `content.tavernBuildings`, the same way they add games.
- **Set the tables myself.** List the tables: a game, a name, who sits there and whether it is high limit.
- **Roll the tables from the crowd.** The tables are rolled from how big the place is (below).

Each table has **Who sits**: *The crowd* (gamblers fill it, the usual), *Just the House* (no gamblers: the table waits for players, and the simulation leaves it alone until one sits down), or *Up to n gamblers*. Change it in the building's table list at any time; it counts from the next game. A building's **⋯** menu has **Add a table…**, and each table's **⋯** has **Make it high limit** and **Remove this table** (not while a game is on). **Save as a ready-made building…** keeps a building's tables, crowd, hours and rules under a name, so the next one like it is one click; saved ones show under *Saved by you* in **Start from**, with **Forget this saved building**.

### Rolled tables

**New building** with *Roll the tables from the crowd* asks only how many people come; everything else is rolled at random unless the GM sets it under **Choose more yourself**, and all of it can be changed after. Players see none of a casino until the GM presses **Open to players**. The choices:

| Answer | What it does |
| --- | --- |
| Name and where | Shown on the House screen and the players' screen |
| People in the house | The crowd: that many NPC gamblers |
| High rollers (%) | The share of the crowd with big purses |
| Average money in town (gp) | A low roller carries a quarter to twice this; a high roller 10 to 50 times it. Table stakes scale with it |
| How big | Den: 1 to 2 tables. Hall: 3 to 5 and a high-limit room. Grand: 6 to 10 and a high-limit room |
| Legal or illegal | Legal: posted limits, guards (cheats are caught more), the town takes 5% of a win of 10 gp or more. Illegal: no limits, more cheats, the house may cock a die, and a raid chance each hour (10% by default) |

The **house bank** starts at twice what the crowd carries and moves with every game (taxes and GM fixes aside).

**Simulate** keeps every table going with no model calls: NPCs play by temperament, a few seconds a move. Between games the crowd moves: broke gamblers go home, some wander to another table, big winners head for the high-limit room, and free gamblers fill empty seats. A player can **Join the next game** at a running table; when that game ends they are seated, the table plays for real (Arbiter and model brains, a turn timer) and the NPCs read the player's timing: a fast, sure move makes them careful, a long pause makes them bold. To keep the free script at a table even with a player, pick **NPCs: keep Simple, even with a player** in that table's menu; for every table at once, turn on the Simple switch in **Change the rules…**. **Play an hour now** plays about a round every 30 seconds of game time at once and reports winners, losers, who went broke and what the house made. The simulation stops when the session ends, on **Stop**, or when the watch raids an illegal den (every game ends with the stakes handed back).

### Where and when a casino opens

Each casino can have a **Location** (a place from the Shops page's Locations) and **Opening hours** on the world clock: open all day and night, or from one time to another (past midnight is fine, such as 6 PM to 4 AM). Set both under **Choose more yourself** when you make it, or later in **Change the rules…**. Left blank, the hours are rolled: legal houses mostly keep noon to 2 AM, dens mostly 8 PM to 6 AM, and some never close.

Players can join a casino only when all three hold: the GM opened it to players, the party is in its location (the Shops page's **Party is here**, which travel moves too), and the clock is inside its hours. Outside its hours players at that location see **Closed, opens at …** and cannot join; games already running finish, and the simulation starts no new ones until it opens. Moving the clock or the party updates players' screens at once. The hours use the shared `core/hours.ts`, which shops use as well.

### A one-off game at the bar

For a single game the players start with a few NPCs, and no building, use **Tables → New table**: pick the game, add the players and how many gamblers, and Start. When it is over, remove it or press **Play again**.

### An empty table with just the House

In **Tables → New table**, set **Who sits here** to *Nobody yet: just the House, players sit down*. The table waits with only the House; players take a seat from their Tavern page, then the GM presses **Start**. A game against the House (Giant's Twenty-One, the wheel, the reels) starts with one player; a pot game needs two seats. At a building, *Just the House* on a table does the same, and the simulation starts the game when a player sits down.


## Fixing a table

The GM can fix any table, and each fix is logged with the old and new value:

- **Score, purse, dice or cards** (a seat's ⋯, one Save): set a gambler's purse, or a player's (the difference goes in the ledger as a GM fix).
- **Fix the dice / cards** (a seat's ⋯ during play): set what a hand shows. Cards come out of the shoe and the old ones go under it.
- **Change the rounds…** and **Set the pot…** (the table's ⋯ menu).
- **Undo this round**: back to how the current round began (or, if nothing happened yet, the round before). Every coin since is handed back: ledger rows, NPC purses, results. The table is paused after; press Resume. The last 10 rounds are kept per table.

## Privacy

Players never see a gambler's purse, temperament or cheat flag, the
House's bias, hidden dice before they show, other players' asks, or the
seed. The security crawl seeds a table with these and checks each one.

## Tests

`librarian/test/tavern.test.ts` (each game on a fixed seed, coin and side
pots, each decision path falling back, a 10-gambler game to the end),
`web/e2e/tavern.mjs` (browser), and with a real model
`NODE_USE_ENV_PROXY=1 TAVERN_REAL=1 node web/e2e/tavern-real.mjs`
(Hy4 Flash: the assistant starts a game, four gamblers play one; about
$0.001).
