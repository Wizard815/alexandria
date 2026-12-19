class_name DelveWords
# Every word a player or Game Master reads in the game. PLACEHOLDER wording: change it here, nowhere else.

const TITLE := "LANTERN DEEP"
const LOADING := "LIGHTING THE LANTERN..."
const NO_RUN := "NO DELVE IS RUNNING"
const NO_RUN_GM := "START ONE ON THE DELVE PAGE"
const DEMO := "DEMO DUNGEON"
const LEVEL := "LV %d"
const TURNS := "TURN %d"
const CHECK_IN := "CHECK IN %d"
const DARK := "NO LIGHT - IT IS DARK"
const NEVER_OUT := "ALWAYS"
const LEFT := "%d"
const OVER := "THIS DELVE IS OVER"

# buttons
const SEARCH := "SEARCH"
const REST := "REST"
const TORCH := "+TORCH"
const DOWN := "DOWN"
const MAP := "MAP"
const LEAVE := "LEAVE"
const TIP_SEARCH := "Search this room: one turn (10 minutes)"
const TIP_REST := "Rest here for an hour: six turns, the lights burn"
const TIP_TORCH := "Light a fresh torch"
const TIP_DOWN := "Go down a level"
const TIP_MAP := "See the whole dungeon"
const TIP_LEAVE := "Leave the delve"
const TIP_ROOM_GM := "Click a room, or use the arrows, to walk the party there (a turn per room)"

# rooms
const UNEXPLORED := "?"
const STATE := {"unexplored": "UNEXPLORED", "explored": "EXPLORED", "cleared": "CLEARED", "restocked": "RESTOCKED"}
const WALKING := "THE PARTY MOVES ON"
const ENTERS := "%s"
const NO_PATH := "NO WAY THERE YET"
const RESTOCKED := "SOMETHING MOVED IN: %s"

# encounter card
const ENC_TITLE := "SOMETHING COMES!"
const ENC_QUICK := "QUICK FIGHT"
const ENC_TABLE := "AT THE TABLE"
const ENC_TIP_QUICK := "Fight it out here in a few seconds (one turn); the room is cleared if the party wins"
const ENC_TIP_TABLE := "Play it out for real: go to Combat"
const SIGN := "A SIGN: %s"
const FOES := "FOES: %d"
const WON := "THE PARTY WINS IN %d ROUNDS"
const DRIVEN := "THE PARTY FALLS BACK - PLAY IT AT THE TABLE"
const QUICK_NOTE := "Quick fight in %s: %s (%s)"
const QUICK_WIN := "won in %d rounds, about %d damage taken"
const QUICK_LOSE := "the party fell back"
const HEAR := "YOU HEAR SOMETHING COMING..."

# trap card
const TRAP_TITLE := "TRAP: %s"
const TRAP_SPRING := "IT SPRINGS"
const TRAP_SPOTTED := "THEY SPOT IT"
const TRAP_TIP_SPRING := "Someone set it off"
const TRAP_TIP_SPOTTED := "Mark it found: it does not go off"
const TRAP_SPRUNG := "%s SPRINGS!"
const SEARCH_FOUND := "DID THEY FIND IT? %s"
const SEARCH_YES := "FOUND IT"
const SEARCH_NO := "NOT YET"
const NOTHING := "NOTHING HERE"

# rest
const RESTING := "RESTING..."

# lights
const LIGHT_LOW := "%s IS GUTTERING"
const LIGHT_OUT := "%s GOES OUT"
const TORCH_LABEL := "Torch"

# errors
const ERR := "COULD NOT REACH ALEXANDRIA: %s"

# party, looks, votes, loot (0.2)
const LOOK := "LOOK"
const TIP_LOOK := "Pick how your hero looks"
const LOOK_TITLE := "PICK YOUR LOOK"
const LOOT := "LOOT"
const TIP_LOOT := "Put something the party found into the party stash"
const LOOT_TITLE := "WHAT DID THEY FIND?"
const LOOT_ADD := "ADD TO STASH"
const LOOT_ADDED := "INTO THE STASH: %s"
const CLOSE := "CLOSE"
const VOTES := "%d WANT TO GO"
const VOTED := "YOU VOTED: %s"
const UNVOTED := "VOTE TAKEN BACK"
const TIP_ROOM_PLAYER := "Click (or use the arrows) to vote to go here (the Game Master moves the party)"
const NOT_DIVING := "NOBODY IS DIVING - SET UP THE PARTY ON THE DELVE PAGE"
const KIND := {"hall": "HALL", "stairs": "STAIRS", "shrine": "SHRINE", "treasure": "TREASURE", "lair": "LAIR", "exit": "WAY OUT", "water": "WATER", "secret": "SECRET", "room": ""}
const FOE_NAMES := "%d x %s"
const APPLY_TITLE := "PUT THIS ON THE SHEETS?"
const APPLY := "APPLY"
const NOTE_ONLY := "JUST A NOTE"
const TIP_APPLY := "Hit points go on the sheets, used potions come out of the packs"
const TIP_NOTE_ONLY := "Only the Delve log gets a note; sheets stay as they are"
const HP_CHANGE := "%s %+d HP"
const DRANK := "%s DRINKS %s"
const HEALS := "%s HEALS %s"
const APPLIED := "SHEETS UPDATED"
const DOWN_HERO := "%s IS DOWN"

# moving (0.4)
const NO_DOOR := "NO DOOR THAT WAY"
const ARROWS := {"up": "^", "down": "v", "left": "<", "right": ">"}
const TIP_ARROW := "Go through the door that way (arrow keys and WASD work too)"
