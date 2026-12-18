class_name DelveBattle
extends RefCounted
# A quick fight for small encounters, the kind a Game Master waves through: the party (players from their sheets, and
# companions) against the foes the encounter text names, blow by blow. Attack rolls against AC, damage dice, crits on a
# 20, healers heal friends who are down to half, heroes drink healing potions when low. Seeded, so the Game Master's
# game can work it out and send the blows to the players' games to watch.
#
# A blow is [from, who, target, amount, kind]: from 0 a hero, 1 a foe; kind HIT, MISS, HEAL, POTION or CRIT.

enum { HIT, MISS, HEAL, POTION, CRIT }

const MAX_ROUNDS := 12
const MAX_FOES := 6
const GENERIC_FOES := [0, 2, 6, 10, 4, 14, 8, 9] # foe looks for an encounter that names nothing in the Foes list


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


## The foe in the Foes list an encounter's text names: the longest matching word wins, a tie goes to the earlier foe
## (the Game Master's own come first). The same rule as the mod's rules.mjs matchFoe.
static func match_foe(text: String, foes: Array) -> Dictionary:
	var clean := RegEx.create_from_string("[^a-z0-9' ]").sub(text.to_lower(), " ", true)
	var low := " " + clean + " "
	var best := {}
	var best_len := 0
	for f in foes:
		var words: Array = [str(f.get("name", "")).to_lower()]
		words.append_array(str(f.get("words", "")).split(" ", false))
		for w in words:
			if w == "":
				continue
			if low.contains(" " + w + " ") or low.contains(" " + w + "s "):
				var l: int = w.trim_suffix("s").length()
				if l > best_len:
					best = f
					best_len = l
	return best


## A foe for an encounter the Foes list knows nothing about, scaled by the dungeon level.
static func generic_foe(text: String, level: int) -> Dictionary:
	level = max(level, 1)
	return {"name": "?", "look": GENERIC_FOES[DelveLayout.hash_int(text) % GENERIC_FOES.size()], "hp": 7 + 3 * (level - 1), "ac": 12, "hit": 3 + level / 2, "damage": "1d6+%d" % level}


## Dice text ("2d6+3", "1d8 - 1", "7") as [n, sides, plus].
static func dice(text: String) -> Array:
	var m := RegEx.create_from_string("(\\d*)\\s*d\\s*(\\d+)\\s*(?:([+-])\\s*(\\d+))?").search(text.to_lower())
	if m:
		var plus := int(m.get_string(4)) * (-1 if m.get_string(3) == "-" else 1)
		return [mini(int(m.get_string(1)) if m.get_string(1) != "" else 1, 40), mini(int(m.get_string(2)), 100), plus]
	var f := RegEx.create_from_string("-?\\d+").search(text)
	return [0, 0, int(f.get_string()) if f else 1]


static func roll(text: String, rng: RandomNumberGenerator, crit := false) -> int:
	var d := dice(text)
	var total: int = d[2]
	for i in range(d[0] * (2 if crit else 1)):
		total += rng.randi_range(1, max(d[1], 1))
	return max(total, 1)


## Fight it out. heroes: [{ hp, maxHp, ac, attack: { hit, damage }, heal: { dice, uses } | null, potions: [{ itemId,
## dice, qty }] }]; foes: [{ hp, ac, hit, damage }]; stash: healing potions in the party stash anyone may drink.
## Returns { win, rounds, blows, hero_start, hero_end, foe_hp, used: [{ itemId, hero }] }.
static func fight(heroes: Array, foes: Array, stash: Array, seed_value: int) -> Dictionary:
	var rng := RandomNumberGenerator.new()
	rng.seed = seed_value + 1
	var hp_h: Array = heroes.map(func(h): return int(h.get("hp", h.get("maxHp", 10))))
	var max_h: Array = heroes.map(func(h): return max(int(h.get("maxHp", 10)), 1))
	var heals: Array = heroes.map(func(h): return int(h.get("heal", {}).get("uses", 0)) if h.get("heal") is Dictionary else 0)
	var packs: Array = heroes.map(func(h): return (h.get("potions", []) as Array).map(func(p): return p.duplicate()))
	var shared: Array = stash.map(func(p): return p.duplicate())
	var hp_f: Array = foes.map(func(f): return max(int(f.get("hp", 7)), 1))
	var start_h := hp_h.duplicate()
	var start_f := hp_f.duplicate()
	var blows: Array = []
	var used: Array = []
	var round := 0
	while round < MAX_ROUNDS and _alive(hp_h) > 0 and _alive(hp_f) > 0:
		round += 1
		for h in range(heroes.size()):
			if hp_h[h] <= 0 or _alive(hp_f) == 0:
				continue
			var hero: Dictionary = heroes[h]
			# a healer helps the friend in the worst way (down or at half), while they have the spell
			var hurt := _worst(hp_h, max_h, 0.5)
			if heals[h] > 0 and hurt >= 0:
				var amt: int = roll(str(hero.heal.dice), rng)
				heals[h] -= 1
				hp_h[hurt] = mini(max(hp_h[hurt], 0) + amt, max_h[hurt])
				blows.append([0, h, hurt, amt, HEAL])
				continue
			# low on hit points: drink a healing potion from the pack, then from the party stash
			if hp_h[h] * 3 <= max_h[h]:
				var pot := _potion(packs[h], shared)
				if not pot.is_empty():
					var amt2: int = roll(str(pot.dice), rng)
					hp_h[h] = mini(hp_h[h] + amt2, max_h[h])
					used.append({"itemId": str(pot.itemId), "hero": h})
					blows.append([0, h, h, amt2, POTION])
					continue
			var t := _random_alive(hp_f, rng)
			var foe: Dictionary = foes[t]
			var d20 := rng.randi_range(1, 20)
			var atk: Dictionary = hero.get("attack", {"hit": 3, "damage": "1d6+1"})
			if d20 == 1 or (d20 != 20 and d20 + int(atk.get("hit", 3)) < int(foe.get("ac", 12))):
				blows.append([0, h, t, 0, MISS])
				continue
			var dmg := roll(str(atk.get("damage", "1d6")), rng, d20 == 20)
			hp_f[t] = max(0, hp_f[t] - dmg)
			blows.append([0, h, t, dmg, CRIT if d20 == 20 else HIT])
		for f in range(foes.size()):
			if hp_f[f] <= 0 or _alive(hp_h) == 0:
				continue
			var t2 := _random_alive(hp_h, rng)
			var fd20 := rng.randi_range(1, 20)
			if fd20 == 1 or (fd20 != 20 and fd20 + int(foes[f].get("hit", 3)) < int(heroes[t2].get("ac", 12))):
				blows.append([1, f, t2, 0, MISS])
				continue
			var dmg2 := roll(str(foes[f].get("damage", "1d6")), rng, fd20 == 20)
			hp_h[t2] = max(0, hp_h[t2] - dmg2)
			blows.append([1, f, t2, dmg2, CRIT if fd20 == 20 else HIT])
	var win := _alive(hp_f) == 0 and _alive(hp_h) > 0
	return {"win": win, "rounds": round, "blows": blows, "hero_start": start_h, "hero_end": hp_h, "foe_hp": start_f, "used": used}


static func _worst(hp: Array, mx: Array, share: float) -> int:
	var at := -1
	var low := 2.0
	for i in range(hp.size()):
		var s := float(hp[i]) / float(mx[i])
		if s <= share and s < low:
			low = s
			at = i
	return at


static func _potion(pack: Array, shared: Array) -> Dictionary:
	for list in [pack, shared]:
		for p in list:
			if int(p.get("qty", 0)) > 0:
				p.qty = int(p.qty) - 1
				return p
	return {}


static func _alive(hp: Array) -> int:
	var n := 0
	for v in hp:
		if v > 0:
			n += 1
	return n


static func _random_alive(hp: Array, rng: RandomNumberGenerator) -> int:
	var live: Array = []
	for i in range(hp.size()):
		if hp[i] > 0:
			live.append(i)
	return live[rng.randi_range(0, live.size() - 1)]
