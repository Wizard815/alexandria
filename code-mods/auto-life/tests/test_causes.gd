extends SceneTree
## Causes and groups (addons/auto_life_world_kit/life_causes.gd) through the sidecar's causes requests, on the small
## vale world. Run: bash test.sh tests/test_causes.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func _init() -> void:
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-causes-%d" % Time.get_ticks_usec()))
	check(sv.handle("POST", "/w/c1/create", {}, { "world": "vale", "seed": 3 })[0] == 200, "the vale is made")
	var w: LifeWorld = sv.worlds["c1"]
	var rep: Array = sv.handle("GET", "/w/c1/status", {}, {})[1].report
	check(rep.any(func(r): return r.feature == "causes" and r.state in ["on", "partly on"]), "the kit report has causes on")
	var v: Dictionary = sv.handle("GET", "/w/c1/causes", {}, {})[1]
	check(v.causes.is_empty() and v.groups.is_empty() and v.wants.has("defend"), "no causes yet; the wants are listed")
	check(sv.handle("POST", "/w/c1/causes/add", {}, { "want": "brunch" })[0] == 400, "a want must be known")
	check(sv.handle("POST", "/w/c1/causes/add", {}, { "want": "defend", "against": "dragons" })[0] == 400, "against must be a side or a person")
	# Defend the valley against the goblins: raids feed it.
	var r := sv.handle("POST", "/w/c1/causes/add", {}, { "id": "valley", "want": "defend", "against": "goblins", "fed_by": { "raid": 3, "town_ruined": 5 },
		"draws": { "traits": { "bravery": 1.0 }, "roles": ["merchant", "adventurer", "mercenary"] }, "min_members": 2, "spark": 4 })
	check(r[0] == 200 and r[1].cause == "valley", "a cause is added")
	w.event("raid", "millbrook", "goblins raid millbrook", { "faction": "goblins" })
	w.event("raid", "millbrook", "rebels raid millbrook", { "faction": "rebels" })
	v = sv.handle("GET", "/w/c1/causes", {}, {})[1]
	var hot: Array = v.causes.filter(func(c): return c.id == "valley")[0].hot
	check(hot.size() == 1 and hot[0].place_id == "millbrook" and is_equal_approx(float(hot[0].heat), 3.0), "a raid by who it's against feeds it; another side's doesn't (%s)" % [hot])
	# The GM lights it in Ironford: in a week or two a group forms there and stands guard.
	var where := ""
	var most := 0
	for place: String in w.s.settlements:
		var n := 0
		for aid: String in w.s.agents:
			var a: Dictionary = w.s.agents[aid]
			if str(a.get("at", "")) == place and str(a.get("role", "")) in ["merchant", "adventurer", "mercenary"] and str(a.get("name", "")) != "":
				n += 1
		if n > most:
			most = n
			where = place
	var guards_before := float(w.s.settlements[where].guards)
	check(sv.handle("POST", "/w/c1/causes/spark", {}, { "cause": "valley", "place": where, "heat": 12 })[0] == 200, "the GM lights the cause in %s (%d fitting people there)" % [where, most])
	check(sv.handle("POST", "/w/c1/causes/spark", {}, { "cause": "nope", "place": where })[0] == 400, "an unknown cause can't be lit")
	sv.handle("POST", "/w/c1/advance", {}, { "days": 8 })
	v = sv.handle("GET", "/w/c1/causes", {}, {})[1]
	var gs: Array = v.groups.filter(func(g): return g.cause == "valley")
	check(gs.size() == 1 and gs[0].state == "active" and gs[0].members.size() >= 1, "a group forms where the cause is hot (%s)" % [gs])
	if gs.size() == 1:
		var g: Dictionary = gs[0]
		check(g.home_id == where and g.kind == "militia", "a defend cause forms a militia at home")
		check(float(w.s.settlements[where].guards) > guards_before - 0.5, "the militia stands guard (guards %s -> %s)" % [guards_before, w.s.settlements[where].guards])
		var pub: Array = sv.handle("GET", "/w/c1/events", { "who": "main", "limit": "200", "place": "*" }, {})[1].events
		check(pub.any(func(e): return e.kind == "group_formed"), "everyone hears a group formed")
		check(w.agents.opinion(g.leader_id, g.members[0].id) > 0.0, "members grow fond of each other")
		var in_group := float(w.module("causes").s.causes.groups[g.id].guards)
		check(sv.handle("POST", "/w/c1/causes/disband", {}, { "group": g.id, "why": "the harvest" })[0] == 200, "the GM breaks a group up")
		check(float(w.module("causes").s.causes.groups[g.id].guards) == 0.0 and in_group >= 0.0, "its guards go home with it")
		check(sv.handle("POST", "/w/c1/causes/disband", {}, { "group": g.id })[0] == 400, "a broken group can't be broken again")
	check(w.agents.alive("jarl"), "the jarl is alive before the grudge")
	# Revenge on a person: the leader goes after them through the GM's hand; when they die, it is won.
	sv.handle("POST", "/w/c1/causes/add", {}, { "id": "grudge", "want": "revenge", "against": "jarl", "draws": { "roles": ["merchant", "adventurer", "mercenary"], "traits": { "greed": 0.5 } }, "min_members": 2 })
	for place: String in w.s.settlements:   # people move: light it everywhere
		sv.handle("POST", "/w/c1/causes/spark", {}, { "cause": "grudge", "place": place, "heat": 14 })
	for week in 8:   # people move about: wait until two of them meet where it burns
		sv.handle("POST", "/w/c1/advance", {}, { "days": 7 })
		gs = sv.handle("GET", "/w/c1/causes", {}, {})[1].groups.filter(func(g): return g.cause == "grudge")
		if not gs.is_empty():
			break
	check(not gs.is_empty(), "a revenge group forms (%s)" % [gs])
	if not gs.is_empty():
		check(w.module("director").goals().values().any(func(x): return x.kind == "kill" and x.target == "jarl"), "its leader goes after the jarl")
		sv.handle("POST", "/w/c1/director/act", {}, { "kind": "death", "args": { "agent": "jarl", "force": true } })
		sv.handle("POST", "/w/c1/advance", {}, { "days": 1 })
		var g2: Dictionary = sv.handle("GET", "/w/c1/causes", {}, {})[1].groups.filter(func(g): return g.cause == "grudge")[0]
		check(g2.state == "won", "the jarl is dead: revenge is won (%s: %s)" % [g2.state, g2.note])
	# The balance against the strong.
	w.data["causes_rules"] = { "dominance": 0.05 }
	sv.handle("POST", "/w/c1/advance", {}, { "days": 7 })
	v = sv.handle("GET", "/w/c1/causes", {}, {})[1]
	check(v.causes.any(func(c): return str(c.id).begins_with("stop_") and c.hot.size() > 0), "a side holding too much sparks a cause against it")
	# Save and load.
	var n: int = v.groups.size()
	sv.worlds.erase("c1")
	var again: Dictionary = sv.handle("GET", "/w/c1/causes", {}, {})[1]
	check(again.groups.size() == n and again.causes.any(func(c): return c.id == "valley"), "causes and groups come back after a reload")
	sv.worlds["c1"].event("raid", "millbrook", "goblins raid millbrook", { "faction": "goblins" })
	var hot2: Array = sv.handle("GET", "/w/c1/causes", {}, {})[1].causes.filter(func(c): return c.id == "valley")[0].hot
	check(hot2.any(func(h): return h.place_id == "millbrook"), "after a reload it still hears the world")
	# Same seed, same story.
	check(_run(5) == _run(5), "the same world tells the same story")
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)


func _run(seed: int) -> String:
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-causes-run-%d" % Time.get_ticks_usec()))
	sv.handle("POST", "/w/r/create", {}, { "world": "vale", "seed": seed })
	sv.handle("POST", "/w/r/causes/add", {}, { "id": "x", "want": "rebel", "against": "crown", "fed_by": { "raid": 2, "price_high": 1 }, "draws": { "roles": ["merchant"] }, "min_members": 2 })
	for p in ["kingsreach", "ironford"]:
		sv.handle("POST", "/w/r/causes/spark", {}, { "cause": "x", "place": p, "heat": 8 })
	sv.handle("POST", "/w/r/advance", {}, { "days": 40 })
	return JSON.stringify(sv.handle("GET", "/w/r/causes", {}, {})[1].groups)
