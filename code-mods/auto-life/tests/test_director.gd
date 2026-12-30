extends SceneTree
## The DM's hand (addons/auto_life_world_kit/life_director.gd) through the sidecar's director requests, on the small
## vale world. Run: bash test.sh tests/test_director.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func _init() -> void:
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-director-%d" % Time.get_ticks_usec()))
	check(sv.handle("POST", "/w/d1/create", {}, { "world": "vale", "seed": 3 })[0] == 200, "the vale is made")
	var w: LifeWorld = sv.worlds["d1"]
	var view: Dictionary = sv.handle("GET", "/w/d1/director", {}, {})[1]
	check(view.people.any(func(p): return p.id == "king") and view.factions.size() > 0 and view.towns.size() > 0 and view.acts.has("assassinate"), "the director lists people, sides, towns and acts")
	# A thought in someone's head.
	var r := sv.handle("POST", "/w/d1/director/act", {}, { "kind": "thought", "args": { "of": "reeve", "about": "king", "value": -60, "why": "the king took his land" } })
	check(r[0] == 200 and float(r[1].opinion) < 0.0, "a thought: the reeve now dislikes the king (%s)" % [r[1].get("opinion")])
	check(w.agents.opinion_reasons("reeve", "king").any(func(x): return str(x).contains("took his land") or (x is Dictionary and str(x.get("why", "")).contains("took his land"))), "with the DM's reason")
	# A marriage, a death.
	r = sv.handle("POST", "/w/d1/director/act", {}, { "kind": "marry", "args": { "a": "trader_0", "b": "trader_1" }, "why": "an alliance of houses" })
	check(r[0] == 200 and w.agents.agent("trader_0").spouse == "trader_1", "two people marry")
	check(sv.handle("POST", "/w/d1/director/act", {}, { "kind": "marry", "args": { "a": "trader_0", "b": "trader_2" } })[0] == 400, "a married person can't marry again")
	r = sv.handle("POST", "/w/d1/director/act", {}, { "kind": "death", "args": { "agent": "reeve" }, "why": "the plot needs it" })
	check(r[0] == 200 and not w.agents.alive("reeve"), "the DM kills someone")
	var ev: Array = sv.handle("GET", "/w/d1/events", { "who": "gm", "limit": "50" }, {})[1].events
	check(ev.any(func(e): return e.kind == "death" and str(e.get("because", "")).contains("the DM's story")), "the death says it was the DM's story")
	# A secret: the town changes hands, players don't hear it.
	r = sv.handle("POST", "/w/d1/director/act", {}, { "kind": "owner", "args": { "place": "millbrook", "faction": "rebels" }, "why": "a quiet coup", "secret": true })
	check(r[0] == 200 and w.factions.owner_of("millbrook") == "rebels", "a town changes hands")
	var pl: Array = sv.handle("GET", "/w/d1/events", { "who": "main", "limit": "50" }, {})[1].events
	check(not pl.any(func(e): return e.kind == "town_taken" and e.place == "millbrook"), "a secret act stays GM-only")
	check(sv.handle("POST", "/w/d1/director/act", {}, { "kind": "explode", "args": {} })[0] == 400, "unknown acts are refused")
	# A goal: the farm boy goes to the port on his own.
	r = sv.handle("POST", "/w/d1/director/goal", {}, { "agent": "young_hero", "kind": "go", "target": "southport", "why": "a letter calls him" })
	check(r[0] == 200, "a goal is set: %s" % [r[1]])
	var gid: String = r[1].get("goal", "")
	# An assassin is bought: the king pays, the nearest blade goes.
	var king_money := float(w.agents.agent("king").get("money", 0))
	r = sv.handle("POST", "/w/d1/director/act", {}, { "kind": "assassinate", "args": { "target": "jarl", "hired_by": "king", "fee": 200 }, "why": "the king wants the jarl dead" })
	check(r[0] == 200 and r[1].assassin != "" and r[1].assassin != "jarl", "a blade is hired: %s" % [r[1]])
	check(float(w.agents.agent("king").get("money", 0)) < king_money, "the king paid")
	# A story beat in 10 days.
	r = sv.handle("POST", "/w/d1/director/beat", {}, { "text": "the crown turns warlike", "in_days": 10, "do": { "do": "aggression", "faction": "crown", "value": 0.9 } })
	check(r[0] == 200, "a story beat is added: %s" % [r[1]])
	var arc_id: String = r[1].get("arc", "")
	for i in 12:
		sv.handle("POST", "/w/d1/advance", {}, { "days": 10 })
		var gs: Dictionary = sv.handle("GET", "/w/d1/director", {}, {})[1].goals
		if i >= 2 and gs.values().all(func(g): return g.state != "going"):
			break
	var goals: Dictionary = sv.handle("GET", "/w/d1/director", {}, {})[1].goals
	check(goals[gid].state == "done" and str(goals[gid].note).contains("southport"), "the farm boy reached the port on his own: %s" % [goals[gid]])
	var kill = goals.values().filter(func(g): return g.kind == "kill")
	check(kill.size() == 1 and kill[0].state in ["done", "failed"], "the assassin's job ended: %s" % [kill[0] if not kill.is_empty() else "none"])
	if not kill.is_empty() and kill[0].state == "done":
		check(not w.agents.alive("jarl"), "the jarl is dead")
		ev = sv.handle("GET", "/w/d1/events", { "who": "gm", "limit": "2000" }, {})[1].events
		check(ev.any(func(e): return e.kind == "assassination"), "an assassination event")
	var arcs := w.module("arcs") as LifeArcs
	check(arcs.state(arc_id, "b") in ["done", "rerouted"] and float(w.s.factions.crown.aggression) == 0.9, "the story beat happened: %s" % arcs.state(arc_id, "b"))
	# It all survives a save and a load.
	sv.max_loaded = 0
	sv.sweep()
	var v2: Dictionary = sv.handle("GET", "/w/d1/director", {}, {})[1]
	check(v2.log.size() >= 6 and v2.goals.has(gid), "the log and goals are saved: %d entries" % v2.log.size())
	check((sv.worlds["d1"].module("arcs") as LifeArcs).arc(arc_id).size() > 0, "a story beat added at runtime is saved too")
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed else 0)
