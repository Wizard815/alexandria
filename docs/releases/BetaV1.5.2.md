**Alexandria BetaV1.5.2** (version 1.5.0-beta.2): the second beta. It brings the rebuilt spell weave, the full Game Master app on phones, simpler menus, the Squire one tap away for players, players gaining and importing their own spells, Skills and bonuses on every sheet, a world calendar, a faster Squire, Transcription V2, and fixes from a game-day check of the Game Master's side on desktops and phones. It is still a pre-release.

## What is new

### Spells
- **The Weaving bench** (MANA house rule): lay two spells you know side by side and weave to find the recipe of a new one. One spell shares its school, the other its theme; the result is at most one level above the higher of the two. Weaves a day = Intelligence modifier + 1. A weave costs the mana of the level it reaches, and an item can sit on the bench as a catalyst. Learning a found recipe is still a study. <!-- PR #52, #55 -->
- **Your tree:** the Spell tree's first view grows from the character, with each woven spell sprouting between the two that made it. **Reach higher or Branch sideways** on the bench (sideways stays at the higher spell's level). By school keeps the old map. <!-- PR #55 -->
- **More weave rules:** a scroll in the pack opens its spell for study, an Arcana check decides how much a miss tells you, level 9 and mighty spells need a third spell on the bench, weaves from level 6 take two tries, and level-ups can grant recipe picks (a spell, a school or theme, or random). Gold-cost materials are read from every book and add-on. <!-- PR #55, #52 -->
- **One version per name:** the Codex and Compendium show each spell, item or monster once (the newest source wins); older or homebrew versions sit under **Alternatives**, which the GM can allow or use instead. All 526 spells are counted once. <!-- PR #52, #55 -->
- **The weave's Arcana roll reads the sheet:** the day's roll and the scroll check use the sheet's Arcana line, with advantage or disadvantage from conditions. <!-- PR #71 -->
- **Spells players gain themselves:** free spells the Game Master bestows (cast or learn), studies at once up to proficiency + Intelligence, and a player spell import the Game Master approves or denies. <!-- PR #50 -->

### At the table
- **Simpler menus:** every main page is one tab away for the Game Master, with small settings pages under each area's More button. Players opens on **Crew** (a card per player, companions and the party stash). Players on a desktop get one row of tabs. <!-- PR #49 via #56 -->
- **Squire is one tap away** from every player page, answers simple lookups instantly without a model, and can talk in caveman voice. <!-- PR #48 via #56 -->
- **Session summary and rules check:** the live summary keeps its "Right now" and "Open threads" sections on long nights, and the rules check stops flagging a rule that was only named. <!-- PR #53 -->

- **A faster Squire:** the table helper answers most questions in one model call, about 1.5 to 3 seconds on Hy4 Flash instead of up to 40. The assistants keep a session cache of what they already read, and **Review before the session** gets it ready. **Pre-flight** gets a session ready without starting it. <!-- PR #59 -->
- **World calendar:** moons, party, Game Master-only and private events, tags and search, year to day views, and a day-by-day session log. <!-- PR #62 -->

### Models
- **Background model work runs in sessions:** embeddings and the story bible no longer send calls all day. By default they run during a session; what comes in at other times goes as one batch when the session ends, once a day at 04:00, or when you press **Update now** (World settings, Background model work). <!-- PR #58 -->

### Sheets and notes
- **Rests refill the sheet:** a short rest refills short-rest uses and asks each player to spend hit dice (rolled in the app or typed from the table); a long rest gives full HP, takes one Exhaustion level off and refills slots, uses and hit dice. <!-- PR #48 -->
- **Compendium cards on the Character module:** hover or tap an attack, feat or spell to see its card. Squire reads imported attacks and uses. <!-- PR #48 -->
- **Clue boards and the journal:** cards link library pages, Compendium entries, notes and map pins; the journal links pages while you type, has search, a notes list and titled notes, shares notes, and goals can branch from each other. <!-- PR #49 -->

- **Skills and bonuses:** every player's sheet shows abilities, saves, skills, initiative and passives with what makes each number (items, effects, conditions, Game Master edits). Every roll prompt starts from it. <!-- PR #61 -->

### Library
- **Same-name pages, the newest wins:** links, player copies and guides pick the most recently updated page, and an edit made in the Library goes back to the source. <!-- PR #66 -->

### Live transcription
- **Live words as you speak:** your own words show while you talk, a banned-word list keeps words out of the players' transcript, and Moonshine keeps the ends of lines. <!-- PR #54 -->
- **Transcription V2:** each person picks where their own mic is turned into text (graphics card, processor or server), Moonshine runs on the processor, and an All / Mine switch shows the merged transcript or only your own lines. <!-- PR #44 -->

### Phones
- **The full Game Master app works on a phone:** every control is at least 40px, inputs don't make the iPhone zoom, small text is 12px or more, and the tab strip scrolls to the page you're on. Players' Compendium, Rules and Crew got the same fixes. Phone checks for both sides run in CI. <!-- PR #56 -->

Everything else since BetaV1.5 is in [CHANGELOG.md](../../CHANGELOG.md).

## Known not to work yet, or rough

- Same as [BetaV1.5](BetaV1.5.md#known-not-to-work-yet-or-rough): unsigned apps, no iPhone app (use the website), and phones need the HTTPS setup for the microphone.

## Install

Everything is in [docs/QUICKSTART.md](https://github.com/Wizard815/alexandria/blob/main/docs/QUICKSTART.md).

| Device | File |
|---|---|
| Linux (Ubuntu) | `Alexandria-BetaV1.5.2-1.5.0-beta.2-linux-x86_64.tar.gz` (unpack, run `./install.sh`) |
| Windows | `Alexandria-BetaV1.5.2-1.5.0-beta.2-windows-x64-setup.exe` |
| macOS | `Alexandria-BetaV1.5.2-1.5.0-beta.2-macos-universal.dmg` (first start: right-click, Open) |
| Android | `Alexandria-BetaV1.5.2-1.5.0-beta.2-android.apk` (install by hand; in-app update comes in 1.5.3) |
| iPhone / iPad | open your server's address in Safari, then Share, Add to Home Screen |

The server is the Docker image `ghcr.io/wizard815/alexandria:betav1.5.2` (also `:1.5.0-beta.2`).
