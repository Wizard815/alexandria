# Tavern games

Dice games at the tavern, with the players and NPC gamblers at the same
table. It is a house rule (`mods/tavern-games.alxmod.json`): the Game Master
turns **Tavern games** on under **House rules**. Its options say whether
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
| Troll's Dice | Everyone and the House roll 2d8. Ties go to the House. |
| King's Gambit | 10 gp buy-in, 5 rounds of 4d4. Re-roll any dice at 1 gp each (into the pot). Four of a kind counts double. |
| Dragon's Hoard | 5 rounds of pushing your luck on 2d6. Bank any time; a 7 loses what is not banked. |
| Bones and Bluff | 3d6 under the cup, then bet: raise, call or fold. Triples double; best hand takes the pot. |
| Giant's Twenty-One | Against the House: start on 2d10, hit for another d10, stand. Over 21 is bust; the House hits below 17. |
| Wyrm's Wheel | A wheel of 0 to 36: bet red or black, odd or even, low or high, or the Wyrm's green 0. |
| Gnome Reels | Three reels of Crown, Dragon, Goblet, Skull, Coin and Moon. Three crowns pay 12 times, any three alike 6 times, a pair half again. |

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
| `allSameX`, `picks`, `pays` | All alike multiplies the score; bets on sets of faces; payouts on pairs, three alike or a face. |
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

![A player's turn on the phone](screenshots/tavern/tavern-phone-turn.png)
![The players' screen](screenshots/tavern/tavern-screen.png)

## The assistant

`start_tavern_game` (GM only, through an approval card) sets up and starts
a table: a game by name, players, how many gamblers, a buy-in.
`tavern_status` reads every table in a few lines: the GM's view for the GM,
a player's own view (their dice and moves) for a player helper. When a
game ends, a line goes to the table chat, to Minerva's memory and to the
next session log.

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
