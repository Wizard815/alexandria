extends SceneTree
## Peoples (the kit's "peoples" feature) checks. Run: bash test.sh tests/test_peoples.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


const PEOPLES := {
	"default": "human",
	"kinds": {
		"human": { "label": "Human", "lifespan": 70 },
		"dwarf": { "label": "Dwarf", "lifespan": 300, "adult": 50, "old": 250, "traits": { "honor": 0.3 }, "hates": { "goblin": 0.8 },
			"marry": ["dwarf"], "serve": ["dwarf"], "faith": "the forge", "culture": "hold" },
		"goblin": { "label": "Goblin", "lifespan": 35, "adult": 8, "old": 30, "death_per_year_after": 0.5, "hates": { "dwarf": 0.6 } },
	},
	"by_faction": { "rebels": "dwarf", "goblins": "goblin" },
	"by_place": { "millbrook": { "human": 1, "dwarf": 1 } },
}


func world(extra := {}, peoples := PEOPLES) -> LifeWorld:
	var d := LifeWorld.load_json("res://tests/data/fantasy_vale.json")
	if not peoples.is_empty():
		d.peoples = peoples
	for k: String in extra:
		d[k] = extra[k]
	var w := LifeWorld.new(d)
	LifeKit.attach(w)
	return w


func _init() -> void:
	var w := world()
	var pm: LifePeoples = w.module("peoples")
	check(pm != null, "peoples is a module of the world")
	check(pm.people_of("king") == "human" and pm.people_of("jarl") == "dwarf", "people come from faction, else the default")
	var plain := world({}, {})
	check(plain.module("peoples") == null, "a world without peoples has no peoples module")
	var h0 := float(plain.agents.agent("jarl").traits.honor)
	check(absf(float(w.agents.agent("jarl").traits.honor) - minf(1.0, h0 + 0.3)) < 0.001, "a people's traits lean its people once (honor %.2f -> %.2f)" % [h0, w.agents.agent("jarl").traits.honor])
	var c := pm.card("jarl")
	check(c.label == "Dwarf" and c.faith == "the forge" and c.lifespan == 300 and c.stage in ["child", "adult"], "an info card: %s" % [c])
	check(float(w.s.feelings.get("rebels", {}).get("hates", {}).get("goblins", 0.0)) >= 0.8 and pm.feeling("goblin", "dwarf") < 0.0, "a people's hatreds carry into its faction's feelings")
	check(not w.allows("marry", { "a": "jarl", "b": "king" }) and not w.allows("marry", { "a": "king", "b": "jarl" }), "a dwarf marries only dwarves, either way round")
	check(w.allows("marry", { "a": "king", "b": "captain" }), "humans marry anyone their people allows")
	check(not w.allows("defect", { "agent": "jarl", "from": "rebels", "to": "crown" }), "a dwarf won't go over to a human realm")
	check(w.allows("defect", { "agent": "jarl", "from": "rebels" }), "where the engine doesn't say to whom, nothing is stopped")
	# Lifespans.
	w.agents.agent("jarl").born = w.history.year() - 120
	check(not w.allows("death", { "agent": "jarl", "why": "old age (120)" }), "a 120-year-old dwarf doesn't die of old age")
	check(w.allows("death", { "agent": "jarl", "why": "illness" }), "but can die of other things")
	var gob := w.agents.add_agent({ "id": "gob", "name": "Snag", "role": "adventurer", "faction": "goblins", "home": "kingsreach", "born": w.history.year() - 40 })
	check(pm.people_of("gob") == "goblin", "someone named later gets a people the first time anyone asks")
	w.advance_days(380)
	check(not w.agents.alive("gob"), "a goblin of 40 dies of old age (short-lived folk)")
	# The crowd stays counts; new named people get a people each week; shares are the person's own dice.
	for i in 12:
		w.agents.add_agent({ "id": "mb%d" % i, "name": "M%d" % i, "role": "adventurer", "faction": "free", "home": "millbrook" })
	w.advance_days(8)
	var seen := {}
	for i in 12:
		seen[w.s.peoples.of.get("mb%d" % i, "")] = true
	check(seen.has("human") and seen.has("dwarf") and not seen.has(""), "new named people get a people each week, by their home's shares: %s" % [seen.keys()])
	# Canon reads the peoples module.
	var w2 := world({ "canon": { "law": [{ "never": "found", "people": "dwarf" }] } })
	check(not w2.allows("found", { "agent": "jarl", "from": "rebels", "town": "stonegate" }), "world rules see each person's people")
	# Save and load.
	var w3 := world()
	w3.advance_days(30)
	var save := w3.to_bytes()
	var w4 := world()
	w4.from_bytes(save)
	w3.advance_days(400)
	w4.advance_days(400)
	check(w3.to_bytes() == w4.to_bytes(), "after a load, peoples and the world go on exactly the same")
	_hooks()
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)


## On engines with the join gate and the naming hook (auto-life 41982f3 on); skipped on older engines.
func _hooks() -> void:
	var probe := world()
	if not ("namer" in probe):
		print("  (engine has no naming hook or join gate yet: skipped)")
		return
	check(not probe.allows("join", { "agent": "jarl", "from": "rebels", "to": "crown" }), "join: a dwarf won't take service with a human realm")
	check(probe.allows("join", { "agent": "king", "from": "crown", "to": "rebels" }), "join: a human may")
	var pe: Dictionary = PEOPLES.duplicate(true)
	pe.kinds.dwarf.names = { "male": ["Durin", "Balin"], "female": ["Dis"], "surnames": ["Stonebeard"] }
	var w := world({}, pe)
	check((w.get("namer") as Callable).is_valid(), "a people with name pools sets the world's namer")
	var n: String = w.call("new_name", "male", { "faction": "rebels", "place": "stonegate" })
	check(n.begins_with("Durin") or n.begins_with("Balin"), "someone of a dwarf realm gets a dwarf name: %s" % n)
	check(str(w.call("new_name", "female", { "faction": "rebels", "house": "Ironfist" })) == "Dis Ironfist", "a house keeps its name as the surname")
	var h: String = w.call("new_name", "male", { "faction": "crown" })
	check(not h.begins_with("Durin") and not h.begins_with("Balin"), "a people without pools keeps the engine's names: %s" % h)
