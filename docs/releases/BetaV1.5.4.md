**Alexandria BetaV1.5.4** (version 1.5.0-beta.4): the fourth beta and the bridge build into V2. The party can now travel the map, shops belong to places, the tavern runs dice games with NPC gamblers, the Game Master has a quick chat, and Pre-flight only redoes what failed. Behind the scenes every feature now says which addon it belongs to and what it needs. It is still a pre-release.

## What is new

### Travel and places
- **Party travel:** where the party is (a map marker, a place page and a card on the Table and the player home page), routes drawn leg by leg with terrain and real distance from the map scale, trips planned for now or later, proposals the party votes on, Travel a day (map, world clock and travel log), a travel log the Game Master and players write in, points of interest with zone triggers, and the party as a pin on a LegendKeeper map. Minerva can make points of interest along a route. See `docs/TRAVEL.md`. <!-- PR #87 -->
- **Shops by location:** a players' shop menu by kind (Magic, Weapons, Armor, Alchemy, Spells, Craftsmen ...), "Here in Brindle" on top, shops grouped by location in the Game Master's list, Party is here opens a location's shops, and new Spell scribe and Master craftsman kinds. Travel opens the shops of the town the party reaches. <!-- PR #85 -->
- **Haggling takes a Persuasion check:** an ask between an easy yes and too greedy asks the player for a Persuasion check in the standard roll prompt (`shopHaggleRoll`, `shopHaggleDcAdd`). A world price level sets how common coin is. <!-- PR #85 -->
- **Shop templates:** a builder with Blocks and Tree views; "Make a shop from it" and "Save as template". See `docs/SHOPS.md`. <!-- PR #85 -->

### At the table
- **Tavern games:** dice and card games with the players and NPC gamblers (Troll's Dice, King's Gambit, Dragon's Hoard, Bones and Bluff, Giant's Twenty-One, Wyrm's Wheel, Gnome Reels), real 3D dice, casinos with opening hours in a town, a Simulate button that keeps the tables busy, and Undo for a round. A house rule turns it on (Tavern games). <!-- PR #43 -->
- **Quick chat:** Alt+K opens a small chat with Minerva from any Game Master page. An optional ALT model (your own model only) gives a second, short answer. <!-- PR #86 -->
- **Pre-flight redoes only what failed:** Redo N not ready keeps every step that passed, and each step and each failed model has its own refresh button. The popup now uses the screen's height. <!-- PR #83 -->

### Behind the scenes
- **Parts:** every feature has a `feature.json` with its name, version, the addon it belongs to and the parts it needs. The server checks them at start and admins can see them at `GET /api/admin/parts`. Nothing can be turned off yet; that comes in V2. See `docs/PARTS.md`. <!-- PR #84 -->

## Upgrading
- The database updates itself on start. Tavern games stay off until the Game Master turns the house rule on. Travel is on (`travelOn`); distances need a map scale set with the Ruler.

## Not in this build
- Battle board and Table Link (PR #88) are held for V2.
- Blocks and Tree views for guides, macros and quick events (PR #40) are held.
