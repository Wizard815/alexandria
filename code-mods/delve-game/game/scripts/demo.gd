class_name DelveDemo
extends RefCounted
# A pretend Alexandria in memory: the same answers as the Delve routes give, for a made-up crypt. The game runs on it
# when no Alexandria page passes a config (trying the game alone, the tests, the pictures). Rolls are seeded.

var role := "gm"
var rng := RandomNumberGenerator.new()
var at_room := ""
var fx := {}
var data := {}
var looks := {"acc_a": 5, "acc_j": 8, "acc_t": 18}
var votes := {}
var plan := {"drm_3": {"from": "drm_1", "kind": "shrine"}, "drm_5": {"from": "drm_4", "kind": "stairs", "door": "stuck", "lock": 11, "foes": "2 giant crabs", "content": "foes", "links": ["drm_2"]},
	"drm_6": {"from": "drm_4", "kind": "treasure", "door": "secret", "lock": 12}, "drm_2": {"from": "drm_1", "kind": "water"}, "drm_4": {"from": "drm_3", "kind": "lair", "lock": 13, "door": "locked"}}
var out: Array = []
var npcs: Array = [{"id": "npc-brin", "name": "Brin the porter", "look": 14, "hp": 11, "maxHp": 11, "ac": 12, "hit": 3, "damage": "1d6+1", "diving": true}]
var heroes := {
	"acc_a": {"name": "Anselm", "level": 3, "hp": 28, "maxHp": 28, "ac": 17, "attack": {"name": "Longsword", "hit": 5, "damage": "1d8+3", "from": "sheet"}, "heal": null, "potions": []},
	"acc_j": {"name": "Jessamine", "level": 3, "hp": 21, "maxHp": 21, "ac": 16, "attack": {"name": "Sacred Flame", "hit": 5, "damage": "1d8", "from": "spell"}, "heal": {"name": "Cure Wounds", "dice": "1d8+3", "uses": 2}, "potions": [],
		"spells": [{"key": "guiding bolt", "name": "Guiding Bolt", "level": 1, "kind": "attack", "reach": 24, "range": 24, "r": 0, "targets": 1}, {"key": "bless", "name": "Bless", "level": 1, "kind": "buff", "reach": 6, "range": 6, "r": 0, "targets": 3}, {"key": "hold person", "name": "Hold Person", "level": 2, "kind": "save", "reach": 12, "range": 12, "r": 0, "targets": 1}, {"key": "shatter", "name": "Shatter", "level": 2, "kind": "area", "reach": 12, "range": 12, "r": 2, "targets": 1}],
		"slots": {"1": 4, "2": 2}, "pact": null, "spellDc": 13, "spellHit": 5, "castMod": 3, "saves": {"wis": 5, "con": 1}, "medicine": 5, "conditions": []},
	"acc_t": {"name": "Tomas", "level": 3, "hp": 18, "maxHp": 18, "ac": 14, "attack": {"name": "Shortbow", "hit": 5, "damage": "1d6+3", "from": "sheet"}, "heal": null, "potions": [{"itemId": "itm_t1", "name": "Potion of Healing", "qty": 1, "dice": "2d4+2"}]},
}
var stash: Array = [{"id": "itm_p1", "name": "Potion of Healing", "qty": 1}, {"id": "itm_p2", "name": "Rope (50 ft)", "qty": 1}]
var me := "acc_j" # the player the demo plays as
var init := {}
var disarmed: Array = []
var quick: Array = []      # quick events: the demo's players answer at once (Anselm 15, Jessamine 9, Tomas 12)
var fight := {}
const ANSWERS := {"acc_a": 15, "acc_j": 9, "acc_t": 12}
const DEMO_SPRITE := "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABRElEQVR42mNkwAHs1Qz/o4sdvHWeEV2MkRiN+AxhxKdZd7oknH058zlWQ5iwaf4TwIqiGSaGTS0TuhP/BLAyGLqLYDjd0F0ExRAYYEEXiFpvwsCwHsL2kfOEi295tJ1Bk0GBYRXjcfwGXJ/xgCHMyoKBgYGBYeerTYjwEJNlYGBgYFilj6oewwswzZn6hxg0xGThOFP/ENZYwTDgxqvHOKMQmxyGF5a6nmGI3s3AMP2iHUNl/Ra4eP5ufYZLd54yYE1IyNES9t+SYVngGZTQP7/zDTyAkQPx4K3zjIzImnWnSzJoZihAAgsttMP+W8IDGTlRMSFr1lORZrg+4wGcrztdkiHsvyWKZj0VaZREhhIGl+48Zbic+ZxBk0EB7hKYgZoZChCbp6OFAbbMA0txLBt+Y+WjRCO2LGroLoKSnNH5yIEIAM8reFWiS/rmAAAAAElFTkSuQmCC"
const FOES := [
	{"id": "d-rat", "name": "Giant rat", "look": 0, "hp": 7, "ac": 12, "hit": 4, "damage": "1d4+2", "words": "rat rats vermin"},
	{"id": "d-spider", "name": "Giant spider", "look": 4, "hp": 26, "ac": 14, "hit": 5, "damage": "1d8+3", "words": "spider spiders"},
	{"id": "d-ghost", "name": "Specter", "look": 8, "hp": 22, "ac": 12, "hit": 4, "damage": "3d6", "words": "ghost spirit wraith specter"},
	{"id": "d-knight", "name": "Black knight", "look": 19, "hp": 52, "ac": 18, "hit": 5, "damage": "1d10+3", "words": "knight guard soldier skeleton"},
	{"id": "foe-x", "name": "Crypt skeleton", "look": 19, "hp": 13, "ac": 13, "hit": 4, "damage": "1d6+2", "words": "skeleton skeletons bones", "own": true},
	{"id": "d-wolf", "name": "Wolf", "look": 14, "hp": 11, "ac": 13, "hit": 4, "damage": "2d4+2", "words": "wolf wolves beast hound hunt"},
]

const ROOMS := [
	["Gatehouse", "Rusted portcullis, half raised"], ["Bone hall", "Skulls in niches; one is warm"],
	["Flooded well room", "Knee-deep black water"], ["Chapel of hours", "A cracked bell that rings by itself"],
	["Ossuary", "The thing they bury here is not dead"], ["Collapsed stair", "Down to the next level"],
	["Embalmer's den", "Jars, hooks and a locked chest"],
]


func _init() -> void:
	rng.seed = 7
	var rooms: Array = []
	for i in range(ROOMS.size()):
		rooms.append({"id": "drm_%d" % i, "name": ROOMS[i][0], "state": "cleared" if i == 0 else ("explored" if i == 1 else "unexplored"), "notes": ROOMS[i][1]})
	data = {
		"id": "dlv_demo", "name": "The Sunken Crypt", "place": "Under the old abbey", "depth": 1, "turns": 3, "minutes": 30,
		"status": "running", "nextCheckIn": 1, "turnMinutes": 10, "checkEvery": 2, "encounterTable": "Crypt wanderers",
		"signTable": "Dungeon dressing", "restockDays": 7,
		"lights": [
			{"id": "dlt_1", "label": "Jessamine's torch", "kind": "torch", "owner": "acc_j", "turnsLeft": 3, "lit": true},
			{"id": "dlt_2", "label": "Tomas's lantern", "kind": "lantern", "owner": "acc_t", "turnsLeft": 33, "lit": true},
		],
		"rooms": rooms,
		"traps": [
			{"id": "dtp_1", "name": "Scything blade", "roomId": "drm_2", "found": false, "sprung": false, "trigger": "The third flagstone", "check": "DEX save DC 14", "effect": "2d10 slashing", "initiative": null},
			{"id": "dtp_2", "name": "Poison needle", "roomId": "drm_6", "found": false, "sprung": false, "trigger": "The chest's lock", "check": "CON save DC 12", "effect": "1d6 poison and poisoned for an hour", "initiative": null},
		],
		"log": [{"turn": 0, "kind": "start", "text": "The party enters The Sunken Crypt.", "party": true}],
	}
	at_room = "drm_1"


const ENCOUNTERS := ["A wandering patrol of 1d4+1 skeletons", "Scavengers drawn by noise: 2d4 giant rats", "Something hunting alone, and it is hungry", "A ghost that wants its name back", "1d3 crypt spiders on the ceiling"]
const SIGNS := ["Fresh claw marks on the door", "A cold draught that smells of wax", "Bones, gnawed and recent"]
const LIGHT_TURNS := {"torch": 6, "lantern": 36, "candle": 6, "spell": 6, "everburning": 0}


func _view() -> Dictionary:
	var r: Dictionary = data.duplicate(true)
	if role != "gm":
		r.rooms = r.rooms.filter(func(x): return x.state != "unexplored")
		for x in r.rooms:
			x.erase("notes")
			if x.state == "restocked":
				x.state = "cleared"
		r.traps = r.traps.filter(func(t): return t.found or t.sprung)
		r.log = r.log.filter(func(l): return l.party)
		for k in ["turnMinutes", "checkEvery", "encounterTable", "signTable", "restockDays"]:
			r.erase(k)
	r.nextCheckIn = data.checkEvery - (data.turns % data.checkEvery)
	r.minutes = data.turns * data.turnMinutes
	return r


func _log(kind: String, text: String, party: bool) -> void:
	data.log.append({"turn": data.turns, "kind": kind, "text": text, "party": party})


func _room(id: String) -> Dictionary:
	for x in data.rooms:
		if x.id == id:
			return x
	return {}


func handle(method: String, path: String, body: Variant) -> Dictionary:
	var b: Dictionary = body if body is Dictionary else {}
	var parts := path.split("/", false)
	var gm := role == "gm"
	if path == "/delve" and method == "GET":
		return {"lightKinds": {}, "runs": [_view()]}
	if path == "/members":
		return {"items": [
			{"id": "acc_gm", "display_name": "Game Master", "role": "gm", "character_name": ""},
			{"id": "acc_a", "display_name": "Ana", "role": "player", "character_name": "Anselm"},
			{"id": "acc_j", "display_name": "Jess", "role": "player", "character_name": "Jessamine"},
			{"id": "acc_t", "display_name": "Tom", "role": "player", "character_name": "Tomas"},
		]}
	if parts.size() >= 3 and parts[0] == "codemods":
		return _mod(method, parts, b)
	if parts.size() >= 1 and parts[0] == "quick-events":
		return _quick(method, parts, b)
	if parts.size() >= 3 and parts[0] == "sheet" and parts[2] == "vitals":
		var h: Dictionary = heroes.get(parts[1], {})
		if h.is_empty() or not gm:
			return {"error": "No such sheet"}
		h.hp = clampi(int(h.hp) - int(b.get("damage", 0)) + int(b.get("heal", 0)), 0, int(h.maxHp))
		return {"hp": h.hp, "maxHp": h.maxHp}
	if parts.size() >= 1 and parts[0] == "inventory":
		if method == "POST":
			stash.append({"id": "itm_p%d" % (stash.size() + 10), "name": str(b.get("name", "")), "qty": 1})
			return stash[stash.size() - 1]
		for list in [stash] + heroes.values().map(func(x): return x.potions):
			for it in list:
				if str(it.get("id", it.get("itemId", ""))) == parts[1]:
					it.qty = int(b.get("qty", it.qty))
					return it
		return {"error": "Item not found"}
	if parts.size() < 3 or parts[0] != "delve" or parts[1] != "d":
		return {"error": "No such route in the demo: " + path}
	if parts.size() == 3:
		if method == "PATCH":
			if b.has("depth"):
				data.depth = int(b.depth)
				_log("depth", "Down to level %d." % data.depth, true)
		return _view()
	var what := parts[3]
	if not gm and what != "lights":
		return {"error": "Only the Game Master can do that"}
	match what:
		"turn":
			var action := str(b.get("action", "explore"))
			var n := 6 if action == "rest" else 1
			var rolls: Array = []
			for t in range(data.turns + 1, data.turns + n + 1):
				if t % data.checkEvery != 0:
					continue
				var face := rng.randi_range(1, 6)
				if face == 1:
					var text: String = ENCOUNTERS[rng.randi_range(0, ENCOUNTERS.size() - 1)]
					rolls.append({"turn": t, "face": face, "result": "encounter", "text": text})
					_log("encounter", "Encounter (rolled 1): " + text, false)
					_log("party", "You hear something coming.", true)
				elif face == 2:
					var s: String = SIGNS[rng.randi_range(0, SIGNS.size() - 1)]
					rolls.append({"turn": t, "face": face, "result": "sign", "text": s})
					_log("sign", "Sign (rolled 2): " + s, false)
				else:
					rolls.append({"turn": t, "face": face, "result": "nothing", "text": ""})
			data.turns += n
			_log("turn", "%s%s." % [{"explore": "The party moves on", "search": "The party searches", "rest": "The party rests (an hour)"}.get(action, "Time passes"), (": " + str(b.note)) if str(b.get("note", "")) != "" else ""], true)
			for l in data.lights:
				if not l.lit or LIGHT_TURNS.get(l.kind, 6) == 0:
					continue
				var was: int = l.turnsLeft
				l.turnsLeft = max(0, l.turnsLeft - n)
				if l.turnsLeft == 0:
					l.lit = false
					_log("light", "%s goes out." % l.label, true)
				elif l.turnsLeft == 1 and was > 1:
					_log("light", "%s is guttering: one turn left." % l.label, true)
			return {"rolls": rolls, "run": _view()}
		"end":
			data.status = "ended"
			return _view()
		"lights":
			if parts.size() == 4:
				var kind := str(b.get("kind", "torch"))
				data.lights.append({"id": "dlt_%d" % (data.lights.size() + 1), "label": "Torch" if kind == "torch" else kind.capitalize(), "kind": kind, "owner": null if gm else "acc_j", "turnsLeft": LIGHT_TURNS.get(kind, 6), "lit": true})
				_log("light", "A %s is lit." % kind, true)
			return _view()
		"rooms":
			var rm := _room(parts[4]) if parts.size() > 4 else {}
			if rm.is_empty():
				return {"error": "No such room"}
			if parts.size() > 5 and parts[5] == "enter":
				if rm.state == "unexplored":
					rm.state = "explored"
				_log("room", "The party enters %s." % rm.name, true)
				return {"restocked": null, "run": _view()}
			if b.has("state"):
				rm.state = str(b.state)
				_log("room", "%s: %s." % [rm.name, rm.state], true)
			return _view()
		"traps":
			for t in data.traps:
				if parts.size() > 4 and t.id == parts[4]:
					if parts.size() > 5 and parts[5] == "spring":
						t.sprung = true
						_log("trap", "%s springs! %s. %s" % [t.name, t.check, t.effect], true)
						return {"initiative": t.initiative, "run": _view()}
					if b.get("found", false):
						t.found = true
						_log("trap", "Found: %s." % t.name, true)
					return _view()
			return {"error": "No such trap"}
	return {"error": "No such route in the demo: " + path}


func _state() -> Dictionary:
	var by_room := {}
	for who in votes.keys():
		var nm: String = heroes.get(who, {}).get("name", "?")
		if not by_room.has(votes[who]):
			by_room[votes[who]] = []
		by_room[votes[who]].append(nm)
	var shown := plan.duplicate(true)
	if role != "gm":
		for id in shown.keys():
			# as the mod does: a secret door nobody found keeps its place on the map, nothing else
			if str(shown[id].get("door", "")) == "secret" and not shown[id].get("open", false):
				shown[id] = {"from": shown[id].get("from", ""), "kind": "room", "hidden": true}
				continue
			shown[id].erase("foes")
			shown[id].erase("content")
			if int(shown[id].get("lock", 0)) > 0:
				shown[id].erase("lock")
				shown[id]["locked"] = true
	return {"runId": "dlv_demo", "atRoom": at_room, "order": data.rooms.map(func(x): return x.id), "fx": fx, "rooms": shown, "votes": by_room, "fighting": not fight.is_empty()}


func _party() -> Dictionary:
	var list: Array = []
	for who in heroes.keys():
		var h: Dictionary = heroes[who]
		var x := {"id": who, "kind": "pc", "name": h.name, "look": looks.get(who, 0), "diving": not out.has(who), "mine": who == me and role != "gm"}
		if role == "gm" or x.mine:
			x.merge(h)
		list.append(x)
	for n in npcs:
		var y := {"id": n.id, "kind": "npc", "name": n.name, "look": n.look, "diving": n.get("diving", true), "mine": false}
		if role == "gm":
			y.merge({"level": 1, "hp": n.hp, "maxHp": n.maxHp, "ac": n.ac, "attack": {"name": "Attack", "hit": n.hit, "damage": n.damage, "from": "npc"}, "heal": null, "potions": []})
		list.append(y)
	var pots: Array = stash.filter(func(it): return str(it.name).to_lower().contains("potion of healing") and int(it.qty) > 0).map(func(it): return {"itemId": it.id, "name": it.name, "qty": it.qty, "dice": "2d4+2"})
	return {"runId": "dlv_demo", "heroes": list, "stash": stash, "stashPotions": pots, "init": init, "disarmed": disarmed}


func _mod(method: String, parts: PackedStringArray, b: Dictionary) -> Dictionary:
	var gm := role == "gm"
	match parts[2]:
		"state":
			if method == "PUT":
				if not gm:
					return {"error": "Only the Game Master moves the party"}
				if b.has("atRoom"):
					if str(b.atRoom) != at_room:
						votes.clear()
					at_room = str(b.atRoom)
				if b.has("fx"):
					fx = b.fx
			return _state()
		"party":
			if method == "PUT":
				if not gm:
					return {"error": "Only the Game Master sets up the party"}
				if b.has("npcHp"):
					for n in npcs:
						if b.npcHp.has(n.id):
							n.hp = clampi(int(b.npcHp[n.id]), 0, int(n.maxHp))
				if b.has("out"):
					out = b.out
				if b.has("init"):
					init.merge(b.init, true)
				if b.has("disarmed"):
					disarmed.append_array(b.disarmed)
			return _party()
		"foes":
			return {"foes": FOES.filter(func(f): return f.get("own", false)) + FOES.filter(func(f): return not f.get("own", false)), "looks": 20} if gm else {"error": "Foes are the Game Master's"}
		"looks":
			var who := me if parts.size() < 4 or parts[3] == "me" else parts[3]
			if who != me and not gm:
				return {"error": "You can only change your own look"}
			looks[who] = int(b.get("look", 0)) if int(b.get("look", 0)) == 101 else clampi(int(b.get("look", 0)), 0, 29)
			return {"who": who, "look": looks[who]}
		"vote":
			if gm:
				return {"error": "Only players vote"}
			if str(b.get("room", "")) == "":
				votes.erase(me)
			else:
				votes[me] = str(b.room)
			return _state()
		"sprites":
			# one picture a player gave: a green hood (16 x 16 PNG)
			return {"sprites": [{"look": 101, "kind": "hero", "name": "Moss cloak", "png": DEMO_SPRITE}]}
		"map":
			if not gm:
				return {"error": "Only the Game Master plans the dungeon"}
			for id in b.get("rooms", {}).keys():
				if not plan.has(id):
					plan[id] = {}
				plan[id].merge(b.rooms[id], true)
			return _state()
		"fight":
			return _fight(method, parts, b)
		"apply":
			if not gm:
				return {"error": "The Game Master applies a fight"}
			var hh: Dictionary = heroes.get(parts[3], {})
			if hh.get("mana", null) is Dictionary and b.get("spent", {}).has("mana"):
				hh.mana.now = max(0, int(hh.mana.now) - int(b.spent.mana))
			for k in b.get("spent", {}).keys():
				if hh.has("slots") and hh.slots.has(str(k)):
					hh.slots[str(k)] = max(0, int(hh.slots[str(k)]) - int(b.spent[k]))
			if hh.has("conditions"):
				for c in b.get("remove", []):
					hh.conditions.erase(c)
				for c in b.get("add", []):
					if not hh.conditions.has(c):
						hh.conditions.append(c)
			return {"ok": true}
	return {"error": "No such mod route in the demo"}


# --- quick events: the roll prompt; the demo's players answer at once ---------------------------------------------

func _quick(method: String, parts: PackedStringArray, b: Dictionary) -> Dictionary:
	if method == "GET":
		return {"items": quick}
	if parts.size() == 1:
		var ev := {"id": "qe_%d" % (quick.size() + 1), "kind": b.get("kind", "group"), "title": b.get("title", ""), "skill": b.get("skill", ""), "dc": b.get("dc", null), "status": "open", "audience": b.get("audience", []), "responses": []}
		for a in ev.audience:
			if ANSWERS.has(a):
				ev.responses.append({"account_id": a, "roll": ANSWERS[a], "total": ANSWERS[a]})
		quick.append(ev)
		return ev
	for ev in quick:
		if ev.id == parts[1]:
			ev.status = "resolved" if parts[2] == "resolve" else "cancelled"
			return ev
	return {"error": "No such quick event"}


# --- a small stand-in for the mod's fight (alexandria/fight.mjs): every blow lands for the average ------------------

func _fight(method: String, parts: PackedStringArray, b: Dictionary) -> Dictionary:
	var gm := role == "gm"
	if method == "GET":
		return {"fight": _fight_view()} if not fight.is_empty() else {"fight": null}
	if parts.size() == 4 and method == "POST":
		if not gm:
			return {"error": "Only the Game Master starts a fight"}
		var units: Array = []
		var i := 0
		for h in _party_gm():
			units.append({"id": "h-" + str(h.id), "side": "hero", "ref": str(h.id), "kind": h.kind, "name": h.name, "look": h.look, "x": 0, "y": 1 + i, "hp": int(h.hp), "max": int(h.maxHp), "ac": int(h.ac),
				"opts": [{"name": h.attack.name, "hit": h.attack.hit, "damage": h.attack.damage, "reach": 12 if h.attack.from == "spell" else 1}], "heal": null if h.has("spells") else h.heal, "potions": [], "init": int(init.get(str(h.id), 10)), "down": int(h.hp) <= 0,
				"spells": h.get("spells", []).duplicate(true), "slots": h.get("slots", {}).duplicate(), "pact": null, "mana": h.get("mana", null).duplicate() if h.get("mana", null) is Dictionary else null, "conds": h.get("conditions", []).map(func(c): return {"name": c, "sheet": true}), "spent": {}, "ds": {"s": 0, "f": 0} if int(h.hp) <= 0 and h.kind == "pc" else null})
			i += 1
		var j := 0
		for f in b.get("foes", []):
			units.append({"id": "f-%d" % j, "side": "foe", "ref": str(j), "kind": "foe", "name": f.name, "look": int(f.look), "x": 10, "y": 2 + j, "hp": int(f.hp), "max": int(f.hp), "ac": int(f.ac), "opts": [{"name": "Attack", "hit": f.hit, "damage": f.damage, "reach": 1}], "init": 5, "down": false, "conds": []})
			j += 1
		units.sort_custom(func(x, y): return int(x.init) > int(y.init))
		fight = {"v": 1, "w": 11, "h": 7, "walls": [[5, 0], [5, 6]], "units": units, "order": units.map(func(u): return u.id), "turn": 0, "round": 1, "moved": 0, "acted": false, "status": "on", "ai": b.get("ai", true), "n": 1, "log": [{"n": 1, "kind": "start", "text": "Initiative"}], "start": {}}
		for u in units:
			if u.side == "hero":
				fight.start[u.ref] = u.hp
		return {"fight": _fight_view()}
	if fight.is_empty():
		return {"error": "No fight"}
	if parts.size() == 4 and method == "PUT":
		fight.ai = b.get("ai", fight.ai)
		return {"fight": _fight_view()}
	if parts[4] == "end":
		var res := {"status": fight.status if fight.status != "on" else "stopped", "heroes": fight.units.filter(func(u): return u.side == "hero").map(func(u): return {"id": u.ref, "kind": u.kind, "start": fight.start[u.ref], "end": u.hp, "ds": u.get("ds"), "conds": u.conds.map(func(c): return c.name).filter(func(n): return not n in ["marked", "blessed", "shielded", "laughing", "unconscious"]), "sheetConds": u.conds.filter(func(c): return c.get("sheet", false)).map(func(c): return c.name), "spent": u.get("spent", {})}), "used": [], "rounds": fight.round}
		fight = {}
		return {"result": res}
	if parts[4] == "cond":
		if not gm:
			return {"error": "Only the Game Master sets conditions"}
		var cu := _unit(str(b.get("unit", "")))
		if cu.is_empty():
			return {"error": "No such fighter"}
		cu.conds = cu.conds.filter(func(c): return c.name != str(b.name))
		if not b.get("off", false):
			cu.conds.append({"name": str(b.name)})
			_flog({"kind": "cond", "unit": cu.id, "cond": str(b.name)})
		return {"fight": _fight_view()}
	# act
	var u := _unit(str(fight.order[fight.turn]))
	if str(b.get("unit", "")) != u.id:
		return {"error": "It is not that one's turn"}
	if not gm and not (u.kind == "pc" and u.ref == me):
		return {"error": "You run your own hero"}
	if _dying(u):
		if not b.has("deathSave"):
			return {"error": "Dying: roll the death save"}
		# the demo's death saves always succeed
		u.ds.s = int(u.ds.s) + 1
		if int(u.ds.s) >= 3:
			u.ds["stable"] = true
		_flog({"kind": "deathsave", "unit": u.id, "face": 12, "ds": u.ds.duplicate(), "text": u.name + " is stable." if u.ds.get("stable", false) else ""})
		_next()
		return {"fight": _fight_view()}
	if b.has("cast"):
		var sp: Dictionary = {}
		for x in u.get("spells", []):
			if str(x.key) == str(b.cast.spell):
				sp = x
		if sp.is_empty():
			return {"error": "That spell is not on their sheet"}
		var lv := -1
		if u.get("mana", null) is Dictionary:
			var cost := int(sp.get("mana", 0))
			if int(u.mana.now) < cost:
				return {"error": "Not enough mana for " + str(sp.name)}
			u.mana.now = int(u.mana.now) - cost
			u.spent["mana"] = int(u.spent.get("mana", 0)) + cost
			lv = int(sp.level)
		else:
			var keys: Array = u.slots.keys()
			keys.sort()
			for k in keys:
				if int(k) >= int(sp.level) and int(u.slots[k]) > 0:
					lv = int(k)
					break
			if lv < 0:
				return {"error": "No spell slot left for " + str(sp.name)}
			u.slots[str(lv)] = int(u.slots[str(lv)]) - 1
			u.spent[str(lv)] = int(u.spent.get(str(lv), 0)) + 1
		_flog({"kind": "cast", "unit": u.id, "with": sp.name, "level": lv})
		var hit_ids: Array = []
		if b.cast.has("cell"):
			for o in fight.units:
				if o.side == "foe" and not o.down and max(abs(int(o.x) - int(b.cast.cell[0])), abs(int(o.y) - int(b.cast.cell[1]))) <= int(sp.r):
					hit_ids.append(o.id)
		elif b.cast.has("targets"):
			hit_ids = b.cast.targets
		elif b.cast.has("target"):
			hit_ids = [b.cast.target]
		for id in hit_ids:
			var t := _unit(str(id))
			if str(sp.kind) == "buff":
				t.conds.append({"name": "blessed"})
				_flog({"kind": "cond", "unit": t.id, "cond": "blessed"})
			elif str(sp.kind) == "save":
				t.conds.append({"name": "paralyzed"})
				_flog({"kind": "cond", "unit": t.id, "cond": "paralyzed"})
			else:
				t.hp = max(0, int(t.hp) - 9)
				_flog({"kind": "hit", "unit": u.id, "target": t.id, "amount": 9})
				if t.hp == 0:
					t.down = true
					_flog({"kind": "down", "unit": t.id, "text": t.name + " falls."})
		_next()
		return {"fight": _fight_view()}
	if b.has("move"):
		var mv: Array = b.move
		var dd: int = max(abs(int(mv[0]) - int(u.x)), abs(int(mv[1]) - int(u.y)))
		if dd > 6 - int(fight.moved):
			return {"error": "Too far"}
		u.x = int(mv[0])
		u.y = int(mv[1])
		fight.moved += dd
		_flog({"kind": "move", "unit": u.id})
	elif b.has("attack"):
		var t := _unit(str(b.attack.target))
		var reach: int = int(u.opts[0].get("reach", 1))
		var dd2: int = max(abs(int(t.x) - int(u.x)), abs(int(t.y) - int(u.y)))
		if dd2 > reach:
			if dd2 - reach > 6 - int(fight.moved):
				return {"error": "Out of reach this turn"}
			u.x = int(t.x) - 1 if int(t.x) > int(u.x) else int(t.x) + 1
			u.y = int(t.y)
		var dmg := int(DelveBattle.dice(str(u.opts[0].damage))[1]) / 2 + 1 + int(DelveBattle.dice(str(u.opts[0].damage))[2])
		t.hp = max(0, int(t.hp) - dmg)
		_flog({"kind": "hit", "unit": u.id, "target": t.id, "amount": dmg})
		if t.hp == 0:
			t.down = true
			_flog({"kind": "down", "unit": t.id, "text": t.name + " falls."})
		_next()
	elif b.has("stabilize"):
		var st := _unit(str(b.stabilize.target))
		if not _dying(st):
			return {"error": "Only a dying friend needs that"}
		st.ds["stable"] = true
		_flog({"kind": "stabilize", "unit": u.id, "target": st.id, "ok": true})
		_next()
	elif b.has("insight"):
		# the demo's health checks always succeed
		var it := _unit(str(b.insight.target))
		if it.is_empty() or it.side != "foe" or it.down:
			return {"error": "Check a foe"}
		it["known"] = true
		_flog({"kind": "insight", "unit": u.id, "target": it.id, "face": 12, "total": 15, "ok": true})
		_next()
	elif b.has("end"):
		_next()
	return {"fight": _fight_view()}


func _party_gm() -> Array:
	var keep := role
	role = "gm"
	var p := _party()
	role = keep
	return p.heroes.filter(func(h): return h.diving)


func _unit(id: String) -> Dictionary:
	for u in fight.units:
		if u.id == id:
			return u
	return {}


func _flog(e: Dictionary) -> void:
	fight.n += 1
	e["n"] = fight.n
	fight.log.append(e)


func _next() -> void:
	if not fight.units.any(func(u): return u.side == "foe" and not u.down):
		fight.status = "won"
		return
	if not fight.units.any(func(u): return u.side == "hero" and not u.down):
		fight.status = "lost"
		return
	for i in range(fight.order.size()):
		fight.turn += 1
		if fight.turn >= fight.order.size():
			fight.turn = 0
			fight.round += 1
		var nx := _unit(str(fight.order[fight.turn]))
		if not nx.down or _dying(nx):
			break
	fight.moved = 0
	fight.acted = false
	var u := _unit(str(fight.order[fight.turn]))
	_flog({"kind": "turn", "unit": u.id})
	if u.side == "foe" and fight.ai:
		for h in fight.units:
			if h.side == "hero" and not h.down:
				h.hp = max(0, int(h.hp) - 2)
				_flog({"kind": "hit", "unit": u.id, "target": h.id, "amount": 2})
				if h.hp == 0:
					h.down = true
					h["ds"] = {"s": 0, "f": 0}
					_flog({"kind": "down", "unit": h.id, "text": h.name + " drops, dying."})
				break
		_next()


func _dying(u: Dictionary) -> bool:
	var ds = u.get("ds", null)
	return u.get("kind", "") == "pc" and u.get("down", false) and ds is Dictionary and not ds.get("stable", false) and not ds.get("dead", false)


func _fight_view() -> Dictionary:
	var v: Dictionary = fight.duplicate(true)
	# as the mod does: a player gets their own hero's numbers; the others show how they look (a foe's hit points only
	# after a health check), and a roll's total goes to who rolled it
	if role != "gm":
		for u in v.units:
			if str(u.get("ref", "")) == me and u.kind == "pc":
				continue
			var share := float(u.hp) / maxf(1.0, float(u.max))
			u["health"] = 0 if int(u.hp) <= 0 else (1 if share <= 0.25 else (2 if share <= 0.5 else (3 if share < 1.0 else 4)))
			for k in ["ac", "opts", "spells", "slots", "pact", "mana", "potions", "heal", "spent"] + ([] if u.get("known", false) else ["hp", "max"]):
				u.erase(k)
		for e in v.get("log", []):
			if str(e.get("unit", "")) != "h-" + me:
				for k in ["total", "dc"] + ([] if str(e.kind) in ["deathsave", "rise"] else ["face"]):
					e.erase(k)
	v["current"] = fight.order[fight.turn]
	v["left"] = max(0, 6 - int(fight.moved))
	return v
