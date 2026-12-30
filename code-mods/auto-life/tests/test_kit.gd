extends SceneTree
## World kit (Auto-Life-Mod) checks. Run: godot --headless --path . -s tests/test_kit.gd
## 1. Add-on hooks in the engine: add_module, has_module, allows (no gates = no change at all).
## 2. The kit report: on, partly on, off, not built, unused, and bad rules shown as warnings.
## 3. World rules and protected people and places (canon): the gate, players breaking through, fate-bound odds.
## 4. Save and load with the kit.
## 5. A lore run on the continent: the rules hold over months of a busy world.

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func vale_data(extra := {}) -> Dictionary:
	var d := LifeWorld.load_json("res://tests/data/fantasy_vale.json")
	for k: String in extra:
		d[k] = extra[k]
	return d


func _init() -> void:
	_hooks()
	_report()
	_gate()
	_fate_bound()
	_happenings()
	_save_load()
	_same_world()
	_lore_run()
	_kit_dice()
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)


func _hooks() -> void:
	var w := LifeWorld.new(vale_data())
	check(w.allows("war", { "a": "crown", "b": "goblins" }), "no gates: everything is allowed")
	check(w.has_module("core") and w.has_module("factions") and not w.has_module("gossip"), "has_module reads the data sections")
	var said := []
	w.add_gate(func(action: String, ctx: Dictionary) -> bool:
		said.append(action)
		return not (action == "peace" and ctx.get("a") == "crown"))
	check(not w.factions.make_peace("crown", "rebels"), "a gate can stop a peace")
	check(w.factions.at_war("crown"), "the war goes on")
	check(said.has("peace"), "the gate was asked")
	var m := LifeModule.new(w)
	w.add_module("probe", m)
	check(w.module("probe") == m and w.has_module("probe"), "an add-on module can be put in and found")
	w.advance_days(2)
	check(true, "a world with an add-on module runs")


func _report() -> void:
	var w := LifeWorld.new(vale_data({ "canon": { "law": [{ "never": "fly", "text": "bad" }, { "never": "war", "colour": "red" }] }, "macros": {} }))
	# Every feature is built now: a copy of the manifest with one unbuilt shows how the report says so.
	var man := LifeWorld.load_json(LifeKit.MANIFEST)
	man.features.macros.script = ""
	var mf := FileAccess.open("user://kit_unbuilt.json", FileAccess.WRITE)
	mf.store_string(JSON.stringify(man))
	mf.close()
	var kit := LifeKit.attach(w, "user://kit_unbuilt.json")
	var rows := {}
	for r: Dictionary in kit.report():
		rows[r.feature] = r
	check(rows.canon.state == "partly on", "canon is on, partly (some modules it uses are missing): %s" % rows.canon.state)
	check(rows.canon.without.has("people"), "the report names what canon works without")
	check(rows.macros.state == "not built", "a feature the world asks for but the kit lacks says so")
	check(rows.peoples.state == "unused", "a feature the world doesn't ask for is unused")
	check(kit.is_on("canon") and w.module("canon") is LifeCanon, "canon is a module of the world")
	var text := kit.report_text()
	check(text.contains("unknown action 'fly'") and text.contains("unknown condition 'colour'"), "bad rules show as warnings, not silence")
	var w2 := LifeWorld.new(vale_data({ "canon": {} }))
	var kit2 := LifeKit.attach(w2, "res://tests/data/kit_test.json")
	check(kit2.report()[0].state == "off" and kit2.report()[0].missing == ["gossip"], "a feature whose needs are missing is off, with the reason")
	check(w2.module("canon") == null, "an off feature isn't put in")


func _gate() -> void:
	var canon := {
		"law": [
			{ "never": "peace", "between": ["crown", "rebels"], "text": "the old blood feud" },
			{ "never": "marry", "peoples": ["dwarf", "orc"], "text": "never" },
			{ "never": ["found", "defect"], "people": "orc" },
			{ "never": "pass_law", "law": "magic_ban" },
		],
		"protected": [
			{ "who": "king", "mode": "law" },
			{ "who": "reeve", "mode": "players_only" },
			{ "place": "kingsreach", "mode": "law" },
		] }
	var w := LifeWorld.new(vale_data({ "canon": canon }))
	LifeKit.attach(w)
	var c: LifeCanon = w.module("canon")
	check(not w.factions.make_peace("crown", "rebels") and w.factions.at_war("crown"), "world rule: no peace between crown and rebels")
	check(w.allows("peace", { "a": "crown", "b": "goblins" }), "other peaces are fine")
	w.agents.kill("king", "test")
	check(w.agents.alive("king"), "a law-protected person can't die")
	w.agents.kill("reeve", "test")
	check(w.agents.alive("reeve"), "players-only: the world can't kill the reeve")
	c.as_player(func() -> void: w.agents.kill("reeve", "slain by the party"))
	check(not w.agents.alive("reeve"), "players-only: players can")
	check(c.broken().size() == 1 and c.broken()[0].by_player, "the break is kept for fate")
	c.as_player(func() -> void: w.agents.kill("king", "slain by the party"))
	check(w.agents.alive("king"), "law protection holds even against players")
	w.factions.ruin("kingsreach", "goblins")
	check(not w.factions.is_ruined("kingsreach"), "a protected town is not ruined")
	w.factions.ruin("millbrook", "goblins")
	check(w.factions.is_ruined("millbrook"), "an unprotected town can be")
	w.agents.agent("captain").people = "dwarf"
	w.agents.agent("young_hero").people = "orc"
	check(not w.allows("marry", { "a": "captain", "b": "young_hero" }) and not w.allows("marry", { "a": "young_hero", "b": "captain" }), "peoples who never marry, either way round")
	check(not w.allows("found", { "agent": "young_hero", "from": "free", "town": "fenwick" }), "a people that never founds a realm")
	check(w.allows("found", { "agent": "captain", "from": "free", "town": "fenwick" }), "another people can")
	w.laws.enact("crown", "magic_ban")
	check(not w.laws.has_law("crown", "magic_ban"), "a law the world forbids is never passed, not even forced")
	check(c.refused("peace") == 1 and c.refused() >= 6, "refusals are counted: %d" % c.refused())
	check(c.log_entries().back().has("why"), "the log says why")


func _fate_bound() -> void:
	var w := LifeWorld.new(vale_data({ "canon": { "protected": [{ "who": "x", "mode": "fate_bound" }] } }))
	LifeKit.attach(w)
	var c: LifeCanon = w.module("canon")
	var first := c.gate("death", { "agent": "x", "why": "a" })
	var same := true
	for i in 60:
		w.advance(24)
		same = same and c.gate("death", { "agent": "x", "why": str(i), "place": "p%d" % i }) == first
	check(same, "fate-bound is one roll per world: trying every day doesn't wear it down")
	var held := 0
	for i in 2000:
		w.data.seed = i + 1
		if not c.gate("death", { "agent": "x", "why": str(i) }):
			held += 1
	check(held > 1940 and held < 2000, "fate-bound holds in about 99%% of worlds, never all: %d of 2000" % held)
	check(c.broken().size() == (2000 - held) + (61 if first else 0), "each time fate let go is kept")
	w.data.seed = 1
	var w2 := LifeWorld.new(vale_data({ "canon": { "fate_bound_hold": 0.0,
		"protected": [{ "who": "x", "mode": "fate_bound" }, { "who": "x", "mode": "law" }] } }))
	LifeKit.attach(w2)
	var c2: LifeCanon = w2.module("canon")
	check(not c2.gate("death", { "agent": "x" }) and c2.broken().is_empty(), "a break later refused by a rule is not kept")
	check(c.gate("death", { "agent": "x", "by_player": true }), "fate-bound gives way to players")
	var before := w.rng.state
	c.gate("death", { "agent": "x" })
	check(w.rng.state == before, "asking fate-bound doesn't touch the world's own dice")


func _happenings() -> void:
	var d := vale_data({ "canon": { "law": [{ "never": "happening", "tags": ["plague"] }] } })
	d.happenings = [
		{ "id": "sickness", "text": "sickness in %s", "tags": ["plague"], "effects": { "unrest": 0.1 } },
		{ "id": "fair", "text": "a fair in %s", "tags": ["feast"], "effects": { "unrest": -0.1 } },
	]
	var w := LifeWorld.new(d)
	LifeKit.attach(w)
	var seen := []
	w.event_added.connect(func(e: Dictionary) -> void:
		if e.kind == "happening":
			seen.append(e.get("what", "")))
	w.happenings.happen("sickness", "kingsreach")
	w.happenings.happen("fair", "kingsreach")
	check(not seen.has("sickness") and seen.has("fair"), "a world with no plague never has one; other happenings go on: %s" % [seen])


func _save_load() -> void:
	var canon := { "law": [{ "never": "peace", "between": ["crown", "rebels"] }], "protected": [{ "who": "king", "mode": "fate_bound" }] }
	var w := LifeWorld.new(vale_data({ "canon": canon }))
	LifeKit.attach(w)
	w.advance_days(40)
	var save := w.to_bytes()
	var w2 := LifeWorld.new(vale_data({ "canon": canon }))
	LifeKit.attach(w2)
	w2.from_bytes(save)
	check((w2.module("canon") as LifeCanon).refused() == (w.module("canon") as LifeCanon).refused(), "the canon record survives a load")
	w.advance_days(40)
	w2.advance_days(40)
	check(w.to_bytes() == w2.to_bytes(), "after a load the world goes on exactly the same")


## The kit with rules that never fire changes nothing: the same world, bit for bit (apart from its own record).
func _same_world() -> void:
	var plain := LifeWorld.new(LifeWorld.load_world_dir("res://worlds/continent"))
	var d := LifeWorld.load_world_dir("res://worlds/continent")
	d.canon = { "law": [{ "never": "war", "between": ["nobody", "no_one"] }] }
	var kitted := LifeWorld.new(d)
	LifeKit.attach(kitted)
	plain.advance_days(45)
	kitted.advance_days(45)
	var a := plain.to_dict()
	var b := kitted.to_dict()
	b.erase("canon")
	check(var_to_bytes(a) == var_to_bytes(b), "rules that never fire leave the world exactly as it was")


## The lore test, small: a busy world (the continent) for months under world rules, pushed hard so the rules are
## tested: peace is tried every day, and every lord and every town is protected while trolls rise and wars run.
## Nothing they forbid happens. A longer batch run (many seeds, years) comes later.
func _lore_run() -> void:
	for sd in [1, 2]:
		var d := LifeWorld.load_world_dir("res://worlds/continent")
		d.seed = sd
		var pair: Array = d.wars[0]
		var dip: Dictionary = d.get("diplomacy", {})
		dip.peace_after_days = 5
		dip.peace_chance = 1.0
		d.diplomacy = dip
		var lords := []
		var protected := []
		for f: String in d.factions:
			if d.factions[f].has("lord"):
				lords.append(d.factions[f].lord)
				protected.append({ "who": d.factions[f].lord, "mode": "law" })
		for place: String in d.settlements:
			protected.append({ "place": place, "mode": "law" })
		d.canon = { "law": [{ "never": "peace", "between": pair }, { "never": "found" }], "protected": protected }
		var w := LifeWorld.new(d)
		LifeKit.attach(w)
		var bad := []
		w.event_added.connect(func(e: Dictionary) -> void:
			if e.kind == "peace" and pair.has(e.get("a")) and pair.has(e.get("b")):
				bad.append("peace %s" % [pair])
			if e.kind == "founds":
				bad.append("a house was founded")
			if e.kind == "town_ruined":
				bad.append("%s ruined" % e.place)
			if e.kind == "death" and lords.has(e.get("agent")):
				bad.append("%s died" % e.agent))
		w.advance_days(150)
		var c: LifeCanon = w.module("canon")
		check(bad.is_empty(), "seed %d: 150 days, no world rule broken %s" % [sd, bad])
		check(w.factions.at_war(pair[0]) and pair.all(func(f): return w.factions.enemies_of(pair[0] if f == pair[1] else pair[1]).has(f)), "seed %d: the feud goes on" % sd)
		check(c.refused() > 0, "seed %d: the rules were tested (%d refusals: %s)" % [sd, c.refused(), c.s.canon.refused])
		print("  lore run seed %d: %s" % [sd, c.s.canon.refused])


## The kit's dice keys are FNV-1a 64 (pinned vectors, so a port can match them) and feed the engine's LifeRng.
func _kit_dice() -> void:
	check(LifeKitDice.key(["a"]) == -5808556873153909620, "dice key: FNV-1a 64 of \"a\"")
	check(LifeKitDice.key([1, "name", 1]) == -3907059471980266636, "dice key: parts joined by |")
	check(LifeKitDice.key([7, "age", "ag_3", 1200]) == -5508631844514174936, "dice key: mixed parts")
	var a := LifeKitDice.rng([3, "people", "ag_1"])
	var b := LifeKitDice.rng([3, "people", "ag_1"])
	check(a is LifeRng and a.randi() == b.randi() and a.randf() == b.randf(), "the same key gives the same dice")
	check(LifeKitDice.rng([3, "people", "ag_2"]).randi() != LifeKitDice.rng([3, "people", "ag_1"]).randi(), "another key, other dice")
