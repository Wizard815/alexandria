class_name DelveBattle
extends RefCounted
# A quick fight for small encounters, the kind a Game Master waves through: the party against what the encounter table
# rolled, blow by blow, seeded so a replay looks the same. It only decides how the fight looks and whether the party
# wins; the real hit points stay the Game Master's (the result is a note in the Delve log, not a change to sheets).

const HERO_HP := 24
const HERO_HIT := [3, 8]
const FOE_HP := 7
const FOE_HP_PER_LEVEL := 3
const FOE_HIT := [1, 5]
const FOE_HIT_PER_LEVEL := 1
const MAX_ROUNDS := 12
const MAX_FOES := 6

# monster tiles in the Tiny Dungeon sheet, matched by words in the encounter text
const FOE_TILES := {
	"rat": 123, "vermin": 123, "bat": 120, "ghost": 121, "spirit": 121, "wraith": 121, "spider": 122,
	"slime": 108, "ooze": 108, "jelly": 108, "ogre": 109, "giant": 109, "cyclops": 109, "brute": 109,
	"demon": 110, "devil": 110, "crab": 110, "cultist": 111, "mage": 111, "wizard": 111, "priest": 111,
	"orc": 112, "goblin": 112, "bandit": 112, "party": 112, "patrol": 112, "hunt": 124, "beast": 124, "wolf": 124,
}
const ANY_FOES := [123, 120, 108, 112, 122, 124, 121, 110]


## How many foes the encounter text says ("2d4 giant rats", "`1d4+1` of whatever"), rolled; 1 to 3 when it gives none.
static func foe_count(text: String, rng: RandomNumberGenerator) -> int:
	var re := RegEx.new()
	re.compile("(\\d*)d(\\d+)\\s*([+-]\\s*\\d+)?")
	var m := re.search(text)
	var n := 0
	if m:
		var count := int(m.get_string(1)) if m.get_string(1) != "" else 1
		var sides := int(m.get_string(2))
		for i in range(clampi(count, 1, 10)):
			n += rng.randi_range(1, max(sides, 1))
		var plus := m.get_string(3).replace(" ", "")
		if plus != "":
			n += int(plus)
	else:
		var num := RegEx.new()
		num.compile("\\b(\\d+)\\b")
		var m2 := num.search(text)
		if m2:
			n = int(m2.get_string(1))
		elif text.to_lower().contains("alone") or text.to_lower().contains("one "):
			n = 1
		else:
			n = rng.randi_range(1, 3)
	return clampi(n, 1, MAX_FOES)


static func foe_tile(text: String) -> int:
	var low := text.to_lower()
	for word in FOE_TILES.keys():
		if low.contains(word):
			return FOE_TILES[word]
	return ANY_FOES[DelveLayout.hash_int(text) % ANY_FOES.size()]


## How a fight against this encounter goes: the foe count is rolled from the text, then fight() plays it out.
static func fight_text(text: String, heroes: int, level: int, seed_value: int) -> Dictionary:
	var rng := RandomNumberGenerator.new()
	rng.seed = seed_value
	return fight(foe_count(text, rng), heroes, level, seed_value)


## Fight it out: n foes against the party (heroes: how many), at the delve's level. The same numbers always give the
## same fight, so players watching replay exactly what the Game Master saw. Returns
## { win, rounds, damage, foes, blows: [{ round, from: "hero"|"foe", who, target, dmg, down }] }.
static func fight(n: int, heroes: int, level: int, seed_value: int) -> Dictionary:
	var rng := RandomNumberGenerator.new()
	rng.seed = seed_value + 1
	heroes = clampi(heroes, 1, 8)
	n = clampi(n, 1, MAX_FOES)
	level = max(level, 1)
	var hp_h: Array = []
	for i in range(heroes):
		hp_h.append(HERO_HP)
	var hp_f: Array = []
	for i in range(n):
		hp_f.append(FOE_HP + FOE_HP_PER_LEVEL * (level - 1) + rng.randi_range(0, 3))
	var start_f := hp_f.duplicate()
	var blows: Array = []
	var taken := 0
	var round := 0
	while round < MAX_ROUNDS and _alive(hp_h) > 0 and _alive(hp_f) > 0:
		round += 1
		for h in range(heroes):
			if hp_h[h] <= 0 or _alive(hp_f) == 0:
				continue
			var t := _first_alive(hp_f, rng)
			var dmg := rng.randi_range(HERO_HIT[0], HERO_HIT[1])
			hp_f[t] = max(0, hp_f[t] - dmg)
			blows.append({"round": round, "from": "hero", "who": h, "target": t, "dmg": dmg, "down": hp_f[t] == 0})
		for f in range(n):
			if hp_f[f] <= 0 or _alive(hp_h) == 0:
				continue
			if rng.randf() < 0.35:
				continue # a miss
			var t2 := _first_alive(hp_h, rng)
			var dmg2 := rng.randi_range(FOE_HIT[0], FOE_HIT[1] + FOE_HIT_PER_LEVEL * (level - 1))
			hp_h[t2] = max(0, hp_h[t2] - dmg2)
			taken += dmg2
			blows.append({"round": round, "from": "foe", "who": f, "target": t2, "dmg": dmg2, "down": hp_h[t2] == 0})
	var win := _alive(hp_f) == 0 and _alive(hp_h) > 0
	return {"win": win, "rounds": round, "damage": taken, "foes": n, "blows": blows, "foe_hp": start_f, "hero_hp": HERO_HP}


static func _alive(hp: Array) -> int:
	var n := 0
	for v in hp:
		if v > 0:
			n += 1
	return n


static func _first_alive(hp: Array, rng: RandomNumberGenerator) -> int:
	var live: Array = []
	for i in range(hp.size()):
		if hp[i] > 0:
			live.append(i)
	return live[rng.randi_range(0, live.size() - 1)]
