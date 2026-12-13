class_name DelveDemo
extends RefCounted
# A pretend Alexandria in memory: the same answers as the Delve routes give, for a made-up crypt. The game runs on it
# when no Alexandria page passes a config (trying the game alone, the tests, the pictures). Rolls are seeded.

var role := "gm"
var rng := RandomNumberGenerator.new()
var at_room := ""
var fx := {}
var data := {}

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
	if parts.size() >= 4 and parts[0] == "codemods" and parts[2] == "state":
		if method == "PUT":
			if not gm:
				return {"error": "Only the Game Master moves the party"}
			at_room = str(b.get("atRoom", ""))
			if b.has("fx"):
				fx = b.fx
		return {"runId": parts[3], "atRoom": at_room, "order": data.rooms.map(func(x): return x.id), "fx": fx}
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
