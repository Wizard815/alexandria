extends SceneTree
## Feel sliders (addons/auto_life_world_kit/life_macros.gd) through the sidecar's macros requests, on the small vale
## world. Run: bash test.sh tests/test_macros.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func _init() -> void:
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-macros-%d" % Time.get_ticks_usec()))
	check(sv.handle("POST", "/w/m1/create", {}, { "world": "vale", "seed": 3 })[0] == 200, "the vale is made")
	var w: LifeWorld = sv.worlds["m1"]
	var rep: Array = sv.handle("GET", "/w/m1/status", {}, {})[1].report
	check(rep.any(func(r): return r.feature == "macros" and r.state == "on"), "the kit report has feel sliders on")
	var v: Array = sv.handle("GET", "/w/m1/macros", {}, {})[1].sliders
	check(v.size() >= 6 and v.all(func(x): return is_equal_approx(float(x.value), 1.0)), "six sliders, all at 1")
	check(v.any(func(x): return x.id == "war" and x.moves.has("march_every")), "each slider says what it moves")
	# At 1 the rules are the engine's own.
	check(is_equal_approx(w.rule("hero_death_chance", 0.35), 0.35) and is_equal_approx(w.rule("march_every", 12), 12.0)
		and is_equal_approx(w.rule("news_speed", 1.0), 1.0) and is_equal_approx(w.rule("law_every", 30), 30.0), "at 1 every rule is what it was")
	# War up: armies march twice as often, people defect and revolt more.
	var r := sv.handle("POST", "/w/m1/macros", {}, { "values": { "war": 2, "lethality": 0.2, "gossip": 99, "nonsense": 3 } })
	check(r[0] == 200, "the GM sets sliders")
	check(is_equal_approx(w.rule("march_every", 12), 6.0), "war 2: marches every 6 days, not 12 (%s)" % w.rule("march_every", 12))
	check(is_equal_approx(w.rule("defect_chance", 0.15), 0.15 * sqrt(2.0)), "war 2 at power 0.5: defections up by the square root")
	check(is_equal_approx(w.knob("war"), 2.0), "the slider is also a knob data fields can name")
	check(is_equal_approx(w.rule("hero_death_chance", 0.35), 0.07), "lives matter 0.2: heroes fall a fifth as often")
	check(is_equal_approx(w.knob("gossip"), 3.0) and is_equal_approx(w.rule("news_speed", 1.0), 3.0), "a value past the top is the top")
	check(not w.s.settings.has("nonsense"), "an unknown slider is left out")
	check(sv.handle("POST", "/w/m1/macros", {}, { "values": {} })[0] == 400, "values are needed")
	# The groups slider: causes heat up faster.
	sv.handle("POST", "/w/m1/causes/add", {}, { "id": "valley", "want": "defend", "against": "goblins", "fed_by": { "raid": 3 } })
	sv.handle("POST", "/w/m1/macros", {}, { "values": { "groups": 2 } })
	w.event("raid", "millbrook", "goblins raid millbrook", { "faction": "goblins" })
	var hot: Array = sv.handle("GET", "/w/m1/causes", {}, {})[1].causes[0].hot
	check(hot.size() == 1 and is_equal_approx(float(hot[0].heat), 6.0), "groups 2: a raid feeds a cause twice as much (%s)" % [hot])
	# The world still runs with the sliders moved.
	check(sv.handle("POST", "/w/m1/advance", {}, { "days": 30 })[0] == 200, "a month passes with war up")
	# Save and load keep them.
	sv.worlds.erase("m1")
	var again: Array = sv.handle("GET", "/w/m1/macros", {}, {})[1].sliders
	check(again.any(func(x): return x.id == "war" and is_equal_approx(float(x.value), 2.0)), "the sliders come back after a reload")
	check(is_equal_approx(sv.worlds["m1"].rule("march_every", 12), 6.0), "and so do the rules they move")
	# A world's own setting slider for a rule wins over a feel slider.
	var d := LifeWorld.load_json("res://tests/data/fantasy_vale.json")
	d.settings = [{ "id": "news_speed", "label": "News", "min": 0.5, "max": 2, "default": 0.5 }]
	d.macros = { "gossip": 2.0, "war": { "label": "Battle", "max": 4.0 } }
	var w2 := LifeWorld.new(d)
	w2.s.settings = LifeWorld.default_settings(d)
	LifeKit.attach(w2)
	check(is_equal_approx(w2.rule("news_speed", 1.0), 0.5), "the world's own slider for news speed wins (%s)" % w2.rule("news_speed", 1.0))
	check(is_equal_approx(w2.knob("gossip"), 2.0), "a world can start a slider elsewhere")
	var m2 := w2.module("macros") as LifeMacros
	check(m2.defs().war.label == "Battle" and is_equal_approx(m2.set_values({ "war": 4 }).war, 4.0) and m2.defs().war.scales.has("march_every"), "a world can change a slider and keep what it moves")
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)
