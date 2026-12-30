extends SceneTree
## Conspiracies with leads (addons/auto_life_world_kit/life_conspiracies.gd) through the sidecar's plots requests, on the
## small vale world. Run: bash test.sh tests/test_conspiracies.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func _init() -> void:
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-plots-%d" % Time.get_ticks_usec()))
	check(sv.handle("POST", "/w/p1/create", {}, { "world": "vale", "seed": 3 })[0] == 200, "the vale is made")
	var w: LifeWorld = sv.worlds["p1"]
	var rep: Array = sv.handle("GET", "/w/p1/status", {}, {})[1].report
	check(rep.any(func(r): return r.feature == "conspiracies" and r.state in ["on", "partly on"]), "the kit report has conspiracies on")
	check(sv.handle("GET", "/w/p1/plots", {}, {})[1].plots.is_empty(), "no plots yet")
	# Bad plots are refused.
	check(sv.handle("POST", "/w/p1/plots/add", {}, { "leader": "nobody", "goal": { "kind": "kill", "target": "king" } })[0] == 400, "a plot needs a living leader")
	check(sv.handle("POST", "/w/p1/plots/add", {}, { "leader": "reeve", "goal": { "kind": "poison", "target": "king" } })[0] == 400, "a goal kind must be known")
	check(sv.handle("POST", "/w/p1/plots/add", {}, { "leader": "reeve", "goal": { "kind": "take", "target": "atlantis" } })[0] == 400, "a town goal needs a town")
	# The reeve plots to kill the king, with the captain as the blade.
	var r := sv.handle("POST", "/w/p1/plots/add", {}, { "name": "The Mill Oath", "leader": "reeve", "members": ["captain"],
		"goal": { "kind": "kill", "target": "king" }, "days": 30, "recruit": true, "secret": "the reeve wants the crown for his son" })
	check(r[0] == 200 and str(r[1].plot) != "", "a plot is made")
	var pid := str(r[1].plot)
	var gm: Dictionary = sv.handle("GET", "/w/p1/plots", { "who": "gm" }, {})[1]
	var p: Dictionary = gm.plots[0]
	check(p.name == "The Mill Oath" and p.leader_id == "reeve" and p.members.size() == 1 and p.state == "plotting", "the GM sees the plot, its leader and members")
	check(p.leads.size() == 1 and not p.leads[0].found and p.leads[0].place_id != "", "a plot with no leads given gets one at the leader's door")
	# Players see nothing until they find a lead, and no plot events.
	check(sv.handle("GET", "/w/p1/plots", { "who": "main" }, {})[1].plots.is_empty(), "players see no plot before they find a lead")
	var pl: Array = sv.handle("GET", "/w/p1/events", { "who": "main", "limit": "100", "place": "*" }, {})[1].events
	check(not pl.any(func(e): return str(e.kind).begins_with("conspiracy")), "a plot's events are GM-only")
	# The GM adds a lead; the party finds two; the ledger shows only those, under an unknown plot.
	var l: Dictionary = sv.handle("POST", "/w/p1/plots/lead", {}, { "plot": pid, "text": "A letter with the reeve's seal names the king's road", "points_to": "reeve", "how": "document" })[1].lead
	check(l.place == "millbrook" and l.how == "document", "a lead goes where the person it points to is (%s)" % l.get("place"))
	check(sv.handle("POST", "/w/p1/plots/lead", {}, { "plot": pid, "text": "" })[0] == 400, "a lead needs a text")
	var gl: Array = sv.handle("GET", "/w/p1/plots", { "who": "gm" }, {})[1].plots[0].leads
	check(gl.any(func(x): return x.text == "A letter with the reeve's seal names the king's road"), "the GM's own words stay as written")
	check(gl.any(func(x): return x.sim and not str(x.text).contains("reeve'")), "the sim's lines say names, not ids (%s)" % gl[0].text)
	var here: Array = sv.handle("GET", "/w/p1/plots/here", { "place": "millbrook" }, {})[1].leads
	check(here.size() >= 1 and here.any(func(x): return x.lead == l.id), "the GM can ask which leads wait at a town")
	var f := sv.handle("POST", "/w/p1/plots/find", {}, { "plot": pid, "lead": l.id })
	check(f[0] == 200 and float(f[1].exposure) >= 0.44 and not f[1].exposed, "a document pointing to the leader raises exposure a lot (%s)" % f[1].get("exposure"))
	check(sv.handle("POST", "/w/p1/plots/find", {}, { "plot": pid, "lead": "lead_999" })[0] == 404, "an unknown lead is refused")
	var led: Array = sv.handle("GET", "/w/p1/plots", { "who": "main" }, {})[1].plots
	check(led.size() == 1 and led[0].label == "an unknown plot" and led[0].leads.size() == 1 and not led[0].leads[0].has("points_to"), "the ledger: one found lead, an unknown plot, no names behind it")
	f = sv.handle("POST", "/w/p1/plots/find", {}, { "plot": pid, "lead": p.leads[0].id })
	led = sv.handle("GET", "/w/p1/plots", { "who": "main" }, {})[1].plots
	check(led[0].label.contains("against") and led[0].leads.size() == 2, "half exposed: the ledger says who it's against (%s)" % led[0].label)
	# A second plot runs to its day: the captain kills the king through the GM's hand (or is stopped by the rules).
	var r2 := sv.handle("POST", "/w/p1/plots/add", {}, { "name": "Ironford Coin", "leader": "jarl", "goal": { "kind": "steal", "target": "ironford", "coins": 120 }, "days": 10, "recruit": false })
	var pid2 := str(r2[1].plot)
	var money_before := int(w.agents.agent("jarl").get("money", 0))
	sv.handle("POST", "/w/p1/advance", {}, { "days": 15 })
	var p2: Dictionary = sv.handle("GET", "/w/p1/plots", { "who": "gm" }, {})[1].plots.filter(func(x): return x.id == pid2)[0]
	check(p2.state == "struck", "a plot strikes on its day (%s: %s)" % [p2.state, p2.note])
	check(int(w.agents.agent("jarl").get("money", 0)) > money_before, "the stolen coins go to the leader")
	var pub: Array = sv.handle("GET", "/w/p1/events", { "who": "main", "limit": "200", "place": "*" }, {})[1].events
	check(pub.any(func(e): return e.kind == "theft"), "everyone hears of the theft")
	# The first plot: recruits come in over the weeks, each with a lead, or it strikes first.
	sv.handle("POST", "/w/p1/advance", {}, { "days": 30 })
	p = sv.handle("GET", "/w/p1/plots", { "who": "gm" }, {})[1].plots.filter(func(x): return x.id == pid)[0]
	check(p.state in ["struck", "failed", "exposed"], "the first plot reached its day (%s: %s)" % [p.state, p.note])
	if p.state == "struck":
		check(sv.worlds["p1"].module("director").goals().values().any(func(g): return g.kind == "kill" and g.target == "king"), "the strike is a kill goal through the GM's hand")
		sv.handle("POST", "/w/p1/advance", {}, { "days": 30 })
		if not w.agents.alive("king"):
			var heard: Array = sv.handle("GET", "/w/p1/events", { "who": "main", "limit": "300", "place": "*" }, {})[1].events
			check(heard.any(func(e): return e.kind in ["assassination", "death"] and str(e.get("text_ids", "")).contains("king")), "players hear of the killing")
			check(not heard.any(func(e): return str(e.kind).begins_with("conspiracy")), "but not of the plot behind it")
	# A third plot is exposed: everyone hears, the target's side turns on it.
	var r3 := sv.handle("POST", "/w/p1/plots/add", {}, { "name": "Southport Ships", "leader": "trader_2", "members": ["trader_3"], "goal": { "kind": "take", "target": "southport" }, "days": 200 })
	var pid3 := str(r3[1].plot)
	check(sv.handle("POST", "/w/p1/plots/expose", {}, { "plot": pid3, "why": "the harbour master talked" })[0] == 200, "the GM exposes a plot")
	check(sv.handle("POST", "/w/p1/plots/expose", {}, { "plot": pid3 })[0] == 400, "an exposed plot can't be exposed again")
	pub = sv.handle("GET", "/w/p1/events", { "who": "main", "limit": "200", "place": "*" }, {})[1].events
	check(pub.any(func(e): return e.kind == "conspiracy_exposed" and str(e.text).contains("Southport Ships")), "everyone hears of an exposed plot")
	led = sv.handle("GET", "/w/p1/plots", { "who": "main" }, {})[1].plots
	check(led.any(func(x): return x.exposed and str(x.label).contains("Southport Ships")), "an exposed plot shows by name in the ledger")
	# Drop, save and load.
	var r4 := sv.handle("POST", "/w/p1/plots/add", {}, { "leader": "jarl", "goal": { "kind": "rebel", "target": "millbrook" } })
	check(sv.handle("POST", "/w/p1/plots/drop", {}, { "plot": str(r4[1].plot) })[0] == 200, "the GM drops a plot")
	var n: int = sv.handle("GET", "/w/p1/plots", { "who": "gm" }, {})[1].plots.size()
	sv.worlds.erase("p1")
	var again: Array = sv.handle("GET", "/w/p1/plots", { "who": "gm" }, {})[1].plots
	check(again.size() == n and again.any(func(x): return x.id == pid3 and x.state == "exposed"), "plots come back after a reload")
	# A world made before conspiracies existed gets them when it loads.
	var d: Dictionary = bytes_to_var(FileAccess.get_file_as_bytes(sv._dir("p1").path_join("world.bin")))
	d.erase("conspiracies")
	var fb := FileAccess.open(sv._dir("p1").path_join("world.bin"), FileAccess.WRITE)
	fb.store_buffer(var_to_bytes(d))
	fb.close()
	sv.worlds.erase("p1")
	check(sv.handle("GET", "/w/p1/plots", { "who": "gm" }, {})[0] == 200, "an older world gets conspiracies when it loads")
	check(sv.handle("POST", "/w/p1/plots/add", {}, { "leader": "jarl", "goal": { "kind": "rebel", "target": "millbrook" } })[0] == 200, "and can start one")
	# Same seed, same story.
	var a := _run(7)
	var b := _run(7)
	check(a == b and a != "", "the same world and plot tell the same story (%s)" % a)
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)


func _run(seed: int) -> String:
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-plots-run-%d" % Time.get_ticks_usec()))
	sv.handle("POST", "/w/r/create", {}, { "world": "vale", "seed": seed })
	sv.handle("POST", "/w/r/plots/add", {}, { "leader": "captain", "goal": { "kind": "take", "target": "millbrook" }, "days": 80 })
	sv.handle("POST", "/w/r/advance", {}, { "days": 60 })
	var p: Dictionary = sv.handle("GET", "/w/r/plots", { "who": "gm" }, {})[1].plots[0]
	return "%s %s %d %d" % [p.state, p.progress, p.members.size(), p.leads.size()]
