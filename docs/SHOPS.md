# Shops

Shops players can browse and buy from, stocked from an item database the GM
owns. GM menu: **Shops** (Players group) and **Items** (World group).
Players: **Shops** (in the More menu under World), and a card at the top of
their home page whenever there is a shop to visit. Code:
`librarian/src/features/shop/`, `web/src/features/shop/`.

## The item database

One per world. Each item has a name, type (weapon, armor, shield,
ammunition, gear, tool, potion, scroll, ring, rod, staff, wand, wondrous
item, mount, food, other), category, rarity (mundane, common, uncommon,
rare, very rare, legendary, artifact, varies), cost in copper (shown in the
world's coin setting), weight in pounds, description, properties,
attunement, tags, GM notes (GM only), and its source with that source's
attribution.

- **Seed.** The first time the GM opens Items (or generates a shop) the
  database is filled from the world's enabled built-in modules: the SRD 5.2
  by default, the SRD 5.1 if that is the one enabled. Only SRD content, under
  CC-BY-4.0; every row carries the module's credit line, and the Items page
  shows the credits. This happens once; deleting items does not bring them
  back.
- **Prices.** Mundane gear keeps its listed SRD cost. The SRD lists no magic
  item prices, so a magic item gets a price inside its rarity's band (our
  own bands, the same as the quick item generator: common 50-100 gp,
  uncommon 101-500, rare 501-5,000, very rare 5,001-50,000, legendary
  50,001-150,000; potions, scrolls and ammunition half). The price is
  derived from the name, so it is the same in every world. Artifacts and
  "rarity varies" items have no price; the GM can set one.
- **Versions.** The rules list some magic items once with "rarity varies". The
  item database holds the versions a shop can sell, with a price: +1, +2 and
  +3 of every weapon, armor, shield and kind of ammunition, the four healing
  potions, giant strength potions and belts, the Wand of the War Mage, and a
  **spell scroll of every spell** ("Spell Scroll: Fireball", common to
  legendary by level, 30 to 45,000 gp). A world filled before these existed
  gets them once; items the GM deleted or changed stay that way.
- **Search** puts the item with that name first, then names that start with
  the words, then the rest.
- **Import** (Items → Import…, always previewed first): a game module
  (built-in or imported, see [MODULES.md](MODULES.md)), a JSON file (a list
  or `{ "items": [...] }`) or a CSV file (header row; `name` required;
  `type`, `category`, `rarity`, `cost` like `15 gp` or `cost_cp`, `weight`,
  `attunement`, `description`, `properties`, `source`, `attribution`,
  `tags` separated by `;`, `gm_notes`). Give file imports a source name and
  a credit line if their licence asks for one.
- **Dedupe.** Items are the same when their names match ignoring case and
  punctuation ("Thieves' Tools" = "thieves tools"). An import never adds a
  second one: it skips it, or with "refresh" updates a row that came from
  the same source (a custom item is never overwritten). Duplicates inside
  one file are skipped too.
- **Export** JSON (`format: alexandria-items`, re-importable) or CSV. The
  export is the GM's and includes GM notes.
- **Custom items**: New item, edit, Duplicate (a custom copy), Delete
  (shops lose the line).

## Shops

A shop has a name, a kind (general store, blacksmith, weaponsmith, armorer,
alchemist for potions, enchanter, magic shop, spell scribe for scrolls,
master craftsman, trinkets and curios, tavern shop, fence), a **location**
(a town; see below; a shop in no location is on the **general list**), the **keeper's purse** and how far
the keeper **haggles**, a description, a **shopkeeper** card (name,
race, trade, look, voice, personality, and a GM-only secret; "Save keeper as
NPC page" writes a GM-only library page and links it), a **location** (a
library page; players see it only if they can open that page), a
**markup** (negative for a discount), a **haggle note** and **GM notes**
(GM only), a **restock rule** (by hand, or every N game days on the world
clock) and an optional buy-back percentage.

**Status**, changed live from the Shops page:

| Status | Players see |
|---|---|
| Hidden | Nothing. The shop does not exist for them (404). |
| Closed | The shop and its keeper, a closed sign, no stock. |
| Open | The visible stock, and they can buy. |

**Stock lines** point at items: a price override (else the item's cost
plus the markup), a quantity or unlimited (blank), the usual quantity a
restock returns to, and **hidden** (under the counter: players never see the
line until the GM unhides it). Stocking an item a shop already has adds to
its line.

**Show on players' TV** sends the stock as a stage card (shown), **Stage it**
stages it; the card holds only what players could see, and is refused if it
repeats GM-only words.

## Setting up a location in one go

Shops → **Set up a location** makes a whole town's shops in one press: give
it a name and a size (or pick a location you already have) and tick the kinds
of shop. The kinds a place of that size usually has are ticked already (a
village: general store, blacksmith, tavern). Every shop gets a name, a
keeper, stock and prices, and opens when the party arrives; tick **The party
is here now** to open them at once. **Add shops** on a location (Shops →
Locations) opens the same dialog for it. To make one shop with a theme or a
template, use Generate (the "…" beside the button).

A picked shop has four parts: **Stock**, **Shop** (its settings), **Keeper**
and **Players** (send it to their screens, reputation, deals). Its "…" menu
shows it on the players' TV, restocks it, saves it as a template or deletes it.

## How a price is worked out

Every price rule is in `shop/pricing.ts`, in this order: the item's cost; the
world's level × the location's level × the shop's markup (`listPrice`; a
line's own price replaces all of that); the player's reputation and best deal
(`personalPrice`). What a keeper pays is `sellUnit`. Worked-out prices are
rounded to coins people would ask for: whole gold from 100 gp, whole silver
from 10 gp, exact below; nothing with a price is ever free. A price the GM
typed is never rounded.

## World price level

Item costs come from the item database (the 5e book prices). The world
setting **Price level** (`shopWorldPricePct`, World → Money, see
[MONEY.md](MONEY.md), -90 to 500, default 0) says how common coin is in this world: 60 means gold
is 1.6 times as common, so every price is 1.6 times the book price, and
shops pay that much more when they buy. A location's price level and a
shop's markup go on top, each multiplying: world +60%, town +20%, markup
+25% gives 1.6 × 1.2 × 1.25 = 2.4 times the book price.

## Locations (towns) and their price level

Shops → Locations (the API and tools still say town). A town has a name, a size, a **price level** in percent
(+25 for a town under siege, -10 for a cheap market town), a description
players can read and GM notes. Every shop in a town follows its level at
once, on top of its own markup: price = cost × (100 + town %) × (100 +
markup %). A stock line's own price is final and ignores both. Players see
the town's name, its description and the prices in words (cheap, a little
cheap, fair, a little dear, dear, steep), never the number or the GM notes.
Generating a shop in a town takes the town's size. Deleting a town leaves
its shops at their own prices.

The GM's Shops tab lists shops under their location. Only the party's
location (and the picked shop's) starts open; tap a location's name to fold
or unfold it, and the app remembers. With more than four locations a search
box and Close all appear. A shop hidden because the party is elsewhere says
"Hidden: party away".

## Where the party is

The party's location follows the party's marker on the map (the travel
log moves it with `arriveAt`). The bar above the Shops list shows where it
came from (the map marker, the session log, or set by hand); **Change by
hand (GM only)** there, or **Party is here** on Shops → Locations, overrides
it. Players can never move it. Every shop bound to it follows
its **When the party is here** setting:

| Setting | When the party arrives | When they leave |
|---|---|---|
| Opens (default) | open | hidden |
| Shows closed | closed | hidden |
| Leave as is | untouched | untouched |

Shops on the general list (no location) are never touched. **Leave town**
puts the party on the road: the last location's shops hide. Deleting the
location the party is in leaves them on the road. Players see "Here in
*name*" (with its public description and prices in words) at the top of
their shop menu, the shops there first; never the location's id or GM notes.

The GM's Shops list groups shops by location, the party's first, then the
general list. The assistant moves the party with `set_party_location`
(always asks). Other features move it from code (the travel log and the
session log):

```ts
import { arriveAt } from '../features/shop/index.ts';
arriveAt(d, worldId, { pageId }, { by: accountId, via: 'travel' }); // or { townId } or { name: 'Brindle' }; null leaves town
```

`arriveAt` finds the location by id, by its **library page** (set on the
location) or by name (case and punctuation ignored), and returns null when
none matches (nothing moves). `setPartyTown`, `partyTown`, `findTown` and
`hereForPlayer` are exported too. Live events: `shop` for each shop that
changed, `shop-here` (players: the town's name only), `shop-towns` (GM).

## Getting in

A shop can ask something at the door (the shop's **Getting in**): walk in
(the default), an **entry fee** (paid once from the player's own coin, into
the keeper's purse), a **code word** (GM only; players type it, case and
punctuation ignored; a wrong word is logged for the GM), or a **secret way**
(no button: the GM ticks the player under Inside when they find it; sending
the shop to players lets them in too). Players see the door and its hint,
never the code word, the stock or the stock count, and cannot buy, sell or
haggle until they are in. Each player gets in on their own; the GM's
Inside ticks let anyone in free or turn them out.

## Opening hours

Each shop has **Opening hours** on the world clock: open all day and night
(the default) or from one time to another (past midnight is fine, e.g. 6 PM
to 4 AM). Outside them an open shop shows players a closed sign ("Closed.
Opens at 8 AM."), no stock, and buying, selling and haggling answer 409. The
GM still sees the status they set, plus `openNow`, `closesInMin` and the
sign players see. Pages refresh when the clock moves. Casinos use the same
helper (`core/hours.ts`, `ui/HoursField.tsx`).

## Shop templates

Shops → Templates. **Describe the shop** fills the blocks from plain words
("a pricey dwarven armorer, about 10 things, nothing above uncommon, always
has Chain Mail and a Shield, run by a grumpy old smith"): the kind, a count,
cheap or pricey or a percent, a rarity cap or no magic, items named in the
item database, the keeper ("run by …") and the rest as the theme. No model;
check and edit the blocks, then save. A template is a recipe the generator follows every time,
built from blocks in two views on the same data: **Blocks** (a card per
part with "+ Add") and **Tree** (a node graph: the shop, its four parts,
a node per block; tap a node to edit it, "+" adds one).

| Part | Blocks |
|---|---|
| Kind of shop | one kind, or another trade in words ("leatherworker") |
| Always stocks | items by name, stocked whatever the kind (a name not in the item database is reported, not invented) |
| Rules | how many items, markup or discount, rarity cap, no magic |
| Feel | theme, the keeper's manner, price notes, a free note |

The server writes the generator's fields (shop type, stock, guide, price
notes) from the blocks, so the Templates page lists the same template
("Edit as plain text instead" there drops the blocks). **Make a shop from
it** opens Generate with the template picked; Generate's "From a template"
does the same. **Save as template** on a shop makes a template of its kind,
its shelves, its markup, its top rarity and its feel. "Ask Minerva" puts a
request in the assistant's box; `create_gm_template` takes `spec.blocks`,
and `list_shop_templates` + `generate_shop` with `template` make a shop
from one.

## The players' shop menu

The menu groups shops by what they sell: Magic (enchanter, magic shop),
Weapons (blacksmith, weaponsmith), Armor, Alchemy, Spells (spell scribe),
Craftsmen, General goods (general store, tavern) and Other (curios,
fence). A chip per group present filters the list.

Players find shops in three ways: a **card on their home page** with the shops
of the town the party is in (else any open shop), a **message when the party
arrives** in a town with open shops, and Shops in the menu. A shop with more
than seven things for sale has a search box, a type picker and a sort.

## What a keeper remembers

Each shop remembers every player who dealt there: **reputation** (-100 to
100), coin spent and sold, purchases, haggles won and lost, a GM note, and
**deals**. All of it is GM-only (the shop's "What … remembers" panel, or the
`shop_memory` tool), except what a player reads about themselves: a
standing (Unwelcome, Distrusted, Stranger, Customer, Regular, Friend,
Trusted friend), their percentage off and their deals.

- **Reputation moves prices.** At +100 a player pays `shopRepEffect`% less
  (default 10), at -100 that much more, in a straight line (+10 rep is 1%).
  A good reputation also raises what the shop pays for things they sell.
- It **rises** by 1 for the first purchase of a game day, plus 1 for every
  50 gp spent in a purchase (at most +5). Buying candles one at a time earns
  no more than buying them together. It **falls** with failed haggles (-1, -2, or -5 for an insulting
  offer). The GM can set it to anything.
- **Deals** are a percentage off one line, or the whole shop, for one
  player. They come from haggling (one game day), a keeper's counter-offer
  (one game day) or the GM (any number of game days, or until used). The
  best deal on a line is used up by the next purchase of it; a purchase the
  GM rejects or the player takes back gives it back. A player's price is
  never more than 90% off.

## Haggling

On an open shop, a player taps **Haggle** on a line and asks for a
percentage off. The keeper's **barter %** (0: never haggles; generated
keepers: fences and curio sellers haggle most, magic shops and taverns
least) plus their reputation / 10 is how far they will go:

| Ask | What happens |
|---|---|
| up to half of that | agreed |
| up to all of it | agreed by chance, from 100% down to 30% at the limit; otherwise refused (-1 rep) with a counter-offer of half the limit |
| up to twice it | refused (-2 rep) with the counter-offer |
| more (and over 10 points past what they accept) | insulted (-5 rep), nothing |

The Haggle dialog says in words how the keeper takes to bargaining (hardly
ever moves, will hear a fair offer, enjoys a good haggle), never the number.

With **Haggling takes a Persuasion check** on (world setting
`shopHaggleRoll`, default on), the middle row is a roll instead of hidden
chance: the keeper asks for a Persuasion check in the standard roll prompt
(roll in the app, tap the dice, or type a table roll). The DC runs from 10
at half the limit to 20 at the limit, plus `shopHaggleDcAdd` (-10..10); a
natural 20 wins, a natural 1 loses. Players never see the DC; the GM's log
shows the total and the DC. No assistant or model is involved, so it works
when Minerva is off.

A player gets one haggle per line per game day (the keeper remembers), and
cannot haggle over a line they already have a deal on. After that try the
line says "Haggled today". A deal is used up by the next purchase of the line,
however many are bought, and the Buy dialog says so. The world setting
`shopHaggle` turns haggling off. The haggle note stays the GM's own flavour
text for haggling at the table.

## The keeper's purse

A shop's purse (blank: it never runs out) grows with every purchase and
pays for what players sell. A sale offer worth more than the purse is
refused at once ("cannot afford that right now"), and the GM cannot approve
a sale for more than the purse holds. Generated shops get a purse by
settlement and kind (a city magic shop is rich; a hamlet tavern is not).

## Sending a shop to a player

**Send to players** on a shop (or `present_shop`, or `presentShop()` from
code, which NPC encounters use) pops the shop up on chosen players' screens
(or everyone's) with the keeper's name and an optional line: "Fine wares,
friend!". **Browse** opens it. A hidden or closed shop is opened by sending
it (the API needs `open: true`, so nothing opens by accident). Only the
players it was sent to get it.

## The shop generator

Shops → Generate (optionally from a template), the `generate_shop` agent tool, or from code:

```ts
import { generateShop } from '../features/shop/gen.ts'; // also re-exported by features/shop/index.ts
const draft = await generateShop(d, worldId, { kind: 'magic', size: 'city', level: 7, theme: 'elven', seed: 'x' }, guide);
```

- Stock comes from the world's item database: items that fit the kind,
  priced, up to a rarity capped by both the settlement (hamlet common,
  village uncommon, town rare, city very rare, metropolis legendary) and
  the party level (1-4 uncommon, 5-10 rare, 11-16 very rare, 17-20
  legendary). The count follows the size (6 to 20). A fence keeps most of
  its better pieces under the counter.
- **Staples** come first, on up to a third of the shelves: rations, rope and
  torches in a general store, a healing potion and antitoxin at an
  alchemist's, a shield and leather armor at an armorer's, ink and parchment
  at a scribe's.
- Plain goods have a price ceiling by settlement: 100 gp in a hamlet, 500 gp
  in a village, 2,000 gp in a town, none from a city up. So no plate armor in
  a hamlet. Items a template names ignore it.
- The draft shows the prices players will see: the world's and the location's
  price levels are in them. Changing the choices after generating does not
  change the shop on screen, and Save keeps the one shown.
- Each kind stocks its own things: a weaponsmith weapons and ammunition, an
  armorer armor and shields, a spell scribe spell scrolls, inks, parchment
  and spellbooks, a master craftsman fine mundane arms, armor and the tools
  of a trade, an enchanter rings, wands, staffs, scrolls and
  magic arms, a curio shop trinkets, instruments, games and common wondrous
  items. "armourer", "potions", "enchantment", "trinkets" and the like are
  read as the nearest kind.
- The keeper gets a purse (settlement size × kind) and a barter percent.
- The shopkeeper comes from the NPC generator (a shopkeeper, dwarf, wizard,
  tavern-keeper or rogue preset by kind); its want, secret and world tie go
  in the keeper's GM-only secret.
- Same seed, same shop. No model is needed; with a chat model and "improve
  the wording" the model rewrites the description and the keeper's look,
  voice and personality only, never stock or prices.
- **`guide`** (optional text, e.g. a GM template) steers it. Offline its
  words weigh the draw like a theme (whole words, from their start), a
  template's keeper block becomes the keeper's personality, and plain directives are read:
  `12 items`, `markup 20%`, `discount 10%`, `no magic`,
  `max rarity rare`. With a model the guide is also the model's brief.
- `stock` (a list of item names, a template's "always stocks") puts those
  items on the shelves first, whatever the kind.
- A draft is not saved. Saving regenerates from the same seed, hidden from
  players unless "Open it to players when saved" is ticked.

## Buying and selling

Players buy from an open shop with **their own coin or the party pouch**,
under the same rules as the broker:

- If the price went up after the Buy dialog opened, nothing is charged: the
  dialog shows the new price and the player decides again.
- The server prices it (never the browser) and checks `spendable()`: coin
  promised to debits still waiting for the GM is not available.
- Coin, stock and the item move in **one database transaction**, so two
  players can never both buy the last one, and two purchases can never
  overdraw a purse. Too little coin is a 402; too little stock a 409.
- The item goes to the buyer's pack or the party stash (their choice); a
  line with the same name stacks. GM notes on the item never go with it.
- A party-pouch payment reads **"Shop purchase (paid by X from the party
  pouch)"** in the log everyone (guests too) can read: it never names what
  was bought. The buyer's own log reads "Shop: item at shop".
- Coin, inventory, stock and prices update live on every screen.

World settings (Shops → Settings):

| Setting | Default | Effect |
|---|---|---|
| `shopApproval` | off | "GM approves shop purchases": a purchase waits (202). The coin is held as a pending debit and the stock reserved; the GM approves or rejects it under Shops → Orders. A player can take back their own. |
| `shopPartyPay` | on | The party pouch may pay shops (needs the party pouch on). |
| `shopSellBack` | off | Players may offer an item to an open shop. |
| `shopHaggle` | on | Players may haggle (see Haggling). |
| `shopRepEffect` | 10 | How far reputation moves prices, in percent at the best and worst reputation (0 turns it off). |
| `shopSellBackPct` | 50 | What a shop offers, as a percentage of the item's price in the database, or of the shop's own price when that is lower (a shop can override it; good reputation adds to it, so a well-liked haggler can come out a little ahead). The player sees the offer before they agree when the shop has the item on its shelves. The GM approves, and may change the price; the coin goes to the seller (or the pouch for a party item) and the item onto the shop's shelves. |

Coin held for a shop purchase does not appear in the Inbox's coin
approvals; it is decided with the purchase.

## What players never get

Hidden shops (listed or by id), hidden stock lines, the item database, GM
notes on items, lines, shops and towns, a town's exact price level, the
keeper's purse and barter percent, other players' reputation and deals, the
GM's note on a reputation, the haggle note, the keeper's secret, the
location when its page is not shared with them, and other players' orders.
Everything a player receives is built by `playerShop()` from an allow-list.
Guests get 403 from the whole Shop API. The leak crawler seeds all of these
(`librarian/test/security-world.ts`) and `web/e2e/leaks.mjs` checks the Shop
page.

## Agent tools

`search_items`, `list_shops`, `read_shop` (reads), and `create_item`,
`edit_item`, `generate_shop`, `create_shopkeeper`, `stock_shop` (add lines or
restock), `set_shop_status`, `list_towns` (read), `set_town`, `shop_memory`
(read), `list_shop_templates` (read), `give_shop_deal`, `present_shop`,
`set_party_location` (writes: proposed to the GM like every write tool;
`set_shop_status`, `present_shop` and `set_party_location` always ask, even
in Auto mode). Players' agents only
get `list_shops` and `read_shop`, with the player view.

New items reach the assistant without new words in its tool picker. When a
GM's message names an item in the database (a whole name of six letters or
more, such as "Emberglass Lantern"), the assistant gets that item's entry
(price, properties, description, GM notes, id), the item tools, and the
players' account ids for `add_item`. A player's Squire chat gets the
database entry for each item the player or the party holds: type, rarity,
properties and description, never the GM notes or the price. To keep an item
a mystery, give it under another name ("smoky red lantern") until the party
learns what it is.

## Encounters

An NPC encounter can end with "show me your wares" and open a shop for the
player: see [ENCOUNTERS.md](ENCOUNTERS.md#shops).

## API

See [API.md](API.md#shop-apiworldsworldshop).
