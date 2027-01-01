# Money and prices

GM menu: **World → Money** (under More). Which coins your world uses, how dear
things are, and what that makes everyday things cost. Code:
`librarian/src/features/money/`, `librarian/src/core/money.ts`,
`web/src/features/money/`. It is part of the Base System.

## Coins in use

Tick any of platinum, gold, electrum, silver and copper. Purses and
rolled treasure then use only those. Amounts are stored in copper, so changing
the coins never changes what anyone owns. If the smallest coin you keep cannot
pay an amount, the rest shows as a decimal ("12.5 gp"). Prices here and on tavern
menus are named in gold, silver and copper ("15 gp", not "1 pp 5 gp"); platinum
and electrum are for purses and treasure.

Setting `coins`: `gsc` (gold, silver, copper), `all`, `gold`, or a list such as
`pp,gp,sp,cp`.

## Price level

A percent over or under book prices, from -90 to +500. Presets run from a
silver standard (-90: book gold prices become silver) to a gold rush (+100).
The examples follow the slider at once; nothing changes for players until
**Use these prices**.

Worked-out prices are tidy: whole gold from 100 gp, whole silver from 10 gp,
and nothing with a price is ever free.

What follows it by itself: shop prices and what shops pay (a location's price
level and a shop's markup go on top, see [SHOPS.md](SHOPS.md)), tavern menus
and rooms, rolled items, gems and art in rolled loot, and the prices Minerva
names for items. **Treasure follows the price level** (off by default) ties
rolled coins and hoards to it too. Coin people hold, prices typed on a shelf or
in the Broker, and values written in your own roll tables do not change.

The setting is `shopWorldPricePct`; it keeps the name it had as a Shop setting,
so older worlds keep their value. `moneyLoot` is the treasure switch.

## Standard prices

With more than one game module on that lists prices, pick whose prices are the
standard (`moneyPriceModule`). Items in the shops' item database still at a
book price take the new module's price; an item whose price you changed stays.

## The examples

Goods come from the chosen module. An item in your own item database at another
price shows that price, marked "your price". Crafting costs, services and
magic items the module has no price for come from the System Reference Document
5.2.1 (CC-BY-4.0). They are a guide: nothing charges them by itself.

## Minerva

`money_scale` (GM only) reads the level, the coins and the examples;
`set_money_scale` changes the level or coins, with your approval. API:
`GET` and `PUT /api/worlds/:world/money`.
