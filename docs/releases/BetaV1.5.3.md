**Alexandria BetaV1.5.3** (version 1.5.0-beta.3): the third beta. Mods can now change how Alexandria plays, the Squire watches the table and remembers what the party heard, the Arbiter guards the Game Master's secrets in recaps and the broker, sessions end on an approved recap, Minerva answers lookups faster, and models no longer stay loaded outside a session. It is still a pre-release.

## What is new

### Mods
- **Mods that change the game:** a house rule can now flip switches (gritty rests, hit dice back on a long rest, hidden death saves, Next day triggers) and hook rolls, damage and "half the foes down" with When / If / Do steps. Thirteen shipped rules that were only words now do something: Gritty rests, Full hit dice, Hidden death saves, Bloodied, Flanking, Brutal crits, Fumbles, Skill check crits, Massive damage, Cleave, Morale, Lingering injuries reminders, and the new Long rests heal by themselves. <!-- PR #63 -->
- **Who a mod is for:** the whole table, the Game Master only, or players (the Game Master allows it, each player turns it on). <!-- PR #63 -->
- **The mod editor:** Edit on every rule, with Blocks, Tree, File and an assistant box. Shipped rules stay protected: saving makes the world's own copy. <!-- PR #63 -->
- **Code mods:** a folder with `codemod.json` and code that adds tables, settings, routes, tools and hooks. It only loads after the server admin approves it on Admin → Code mods, pinned to its files. See `docs/CODE_MODS.md`. <!-- PR #63 -->
- **House rules in a sentence:** New house rule takes a name and the rule. It goes on at once, every assistant follows it, and Suggest extras offers a roll button (sheet, home page or phone), a chat word and Alexandria switches. "Half their mana back on a long rest" sets mana on a long rest to half while the rule is on. Minerva can make one too. Guide: `docs/MAKING_MODS.md`. <!-- PR #35 -->
- **Mod panels on the phone widget:** a mod can show its counters and up to two buttons (a roll or an action) on the phone widget. <!-- PR #35 -->

### Squire
- **The Squire watches the table:** a player turns it on in the Squire panel. While a session records, plain rules (no model) nudge that player with their bonus when a roll is called, a line about a name they can look up, and HP, condition and coin changes to approve with one press. It never reads Game Master-only lines or pages. <!-- PR #80 -->
- **Squire recall:** "what did the crane note say?" is answered from every session the party heard, with the session and time. The gist is free; the exact words are a History check through the shared roll prompt (`squireRecallDc`, `squireRecallRoll`). <!-- PR #81 -->
- **Turn help:** in a fight, Minerva proposes each creature's turn (a real d100 picks its temper, its dice are rolled, Approve / Reroll / Dismiss or auto) and each player's Squire offers 2 or 3 options on their own turn (`creatureTurns`, `squireTurnHelp`). <!-- PR #70 -->

### Secrets
- **The broker's second look:** the Arbiter sells a public answer ("who is he affiliated with?" gets the guild everyone knows) and holds it for the Game Master when Game Master-only text answers it better. <!-- PR #81 -->
- **Recap leak check by the Arbiter:** each recap line is scored against Game Master-only notes; it skips what the players already know and catches reworded leaks and hints (66 of 66 test lines right). The audit model is the fallback (`ALX_LEAK_JUDGE`). <!-- PR #79 -->

### Sessions
- **Ending a session waits for the recap:** the session is "ending" until the Game Master approves a recap (edited, or as is); the session cache and after-session work run then (`recapClosesSession`). The **Session wrap-up** page holds the recap, stats and notes for the next sessions. <!-- PR #76 -->
- **Active mode hears the Game Master:** each GM mic says who it hears (just me, or the whole table), and the Active page warns and fixes a room-mic setup in one press. Missing sound effects are no longer played. <!-- PR #78 -->
- **World calendar:** fits phones, colours by event kind, and the day by day saves as you type. <!-- PR #75 -->

### Models
- **Faster Minerva lookups:** no thinking once tools have run, more of the best matches up front, and a one-hour cache of question embeddings. Typical lookups went from 7-17 s to 3-5 s on Hy4 Flash. <!-- PR #70 -->
- **Faster first load:** pages load their code on first visit (668 KB down to 274 KB gzipped) and still work offline. <!-- PR #70 -->
- **Search on big worlds:** vectors are held once in memory and scanned on worker threads, so many searches at once no longer stall the server. <!-- PR #70 -->
- **Nothing stays loaded outside a session:** using any role loads its model and it is unloaded once idle (`outsideIdleMinutes`, 10 minutes). Keep loaded holds models only in a session. <!-- PR #77 -->
- **Argos:** calls to a local Argos server name the app and the call's priority, so background work never pushes out another app's model.

### Apps
- **Android in-app updates work:** the update, widget links and notifications read the right folder. <!-- PR #69 -->

## Upgrading
- The database updates itself on start. New world settings default to on (`squireWatch`, `squireRecallRoll`, `recapClosesSession`, `squireTurnHelp`); turn them off in World settings for the old behaviour.
- Code mods are off until the server admin approves each one.
