extends SceneTree
## The sidecar's view of the engine's newer parts (server/life_world_view.gd): place cards, dungeons, weather and the
## GM's levers, on the random continent (it turns on weather, hidden places, draws, dungeons and states).
## Run: bash test.sh tests/test_world_view.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func _init() -> void:
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-view-%d" % Time.get_ticks_usec()))
	var r := sv.handle("POST", "/w/c1/create", {}, { "world": "continent", "seed": 2 })
	check(r[0] == 200, "the continent is made")
	r = sv.handle("POST", "/w/c1/advance", {}, { "days": 60 })
	check(r[0] == 200 and r[1].day == 60, "and lives 60 days")
	var w: LifeWorld = sv.worlds["c1"]
	var town := ""
	for p: String in w.s.settlements:
		if w.people.total(p) > 0.0 and not w.people.notables_at(p).is_empty():
			town = p
			break
	check(town != "", "a town with notables: %s" % town)
	var gm: Dictionary = sv.handle("GET", "/w/c1/here", { "place": town, "who": "gm" }, {})[1]
	check(gm.has("weather") and gm.weather.has("temp") and gm.has("closed_roads"), "the place card has the weather: %s" % [gm.get("weather")])
	check(gm.has("people") and gm.people.total > 0 and gm.people.has("happiness"), "people (the GM sees happiness and crime)")
	check(gm.get("notables", []).size() > 0 and gm.notables[0].name != "", "named notables: %s" % [gm.get("notables", []).slice(0, 2)])
	check(gm.has("states") and gm.has("draws") and gm.has("dungeons"), "states, draws and dungeons are listed")
	var pl: Dictionary = sv.handle("GET", "/w/c1/here", { "place": town, "who": "main" }, {})[1]
	check(not pl.people.has("happiness"), "players do not see happiness and crime")
	check(sv.handle("GET", "/w/c1/here", { "place": "atlantis" }, {})[0] == 404, "an unknown place is a 404")
	# Hidden places: the GM sees the hints near one, a player only once they know the way.
	var hp := ""
	var near := ""
	for h: String in w.s.get("hidden", {}):
		if w.hidden.is_hidden(h):
			for p: String in w.s.settlements:
				if w.hidden.hints_at(p).any(func(x): return x.place == h):
					hp = h; near = p
					break
		if hp != "":
			break
	check(hp != "", "a hidden place with a town near it: %s near %s" % [hp, near])
	gm = sv.handle("GET", "/w/c1/here", { "place": near, "who": "gm" }, {})[1]
	pl = sv.handle("GET", "/w/c1/here", { "place": near, "who": "partyx" }, {})[1]
	check(gm.hidden_near.any(func(x): return x.place == hp), "the GM sees the hidden place near the town")
	check(not pl.hidden_near.any(func(x): return x.place == hp), "a party that doesn't know the way does not")
	r = sv.handle("POST", "/w/c1/reveal", {}, { "place": hp, "who": "partyx" })
	check(r[0] == 200 and r[1].knows_way, "the GM reveals it to the party: %s" % [r[1]])
	pl = sv.handle("GET", "/w/c1/here", { "place": near, "who": "partyx" }, {})[1]
	check(pl.hidden_near.any(func(x): return x.place == hp), "now the party sees it")
	check(sv.handle("POST", "/w/c1/reveal", {}, { "place": town })[0] == 404, "a town that isn't hidden can't be revealed")
	# Dungeons.
	var dl: Array = sv.handle("GET", "/w/c1/dungeons", { "who": "gm" }, {})[1].dungeons
	check(dl.size() > 0 and dl[0].has("holder"), "dungeons with the GM's details: %d" % dl.size())
	var dp: Array = sv.handle("GET", "/w/c1/dungeons", { "who": "main" }, {})[1].dungeons
	check(dp.size() == dl.size() and not dp[0].has("holder") and not dp[0].has("break_days"), "players see no claim or timers")
	var open = dl.filter(func(d): return d.floors > d.floors_cleared and d.state == "open")
	if not open.is_empty():
		var before: int = open[0].floors_cleared
		r = sv.handle("POST", "/w/c1/dungeon", {}, { "id": open[0].id, "floors": 1, "by": "main" })
		check(r[0] == 200 and r[1].dungeon.floors_cleared == before + 1, "the party clears a floor: %s" % [r[1].get("dungeon")])
	check(sv.handle("POST", "/w/c1/dungeon", {}, { "id": "nope" })[0] == 404, "an unknown dungeon is a 404")
	# Draws.
	var ids := w.draws.ids()
	if not ids.is_empty():
		var f0 := w.draws.fame(ids[0])
		r = sv.handle("POST", "/w/c1/fame", {}, { "draw": ids[0], "x": 0.3, "why": "the party's deed" })
		check(r[0] == 200 and float(r[1].fame) > f0, "a deed makes a draw more famous: %s -> %s" % [f0, r[1].get("fame")])
	check(sv.handle("POST", "/w/c1/fame", {}, { "draw": "nope" })[0] == 404, "an unknown draw is a 404")
	# Weather and states.
	var wx: Dictionary = sv.handle("GET", "/w/c1/weather", {}, {})[1]
	check(wx.on and wx.regions.size() > 0 and wx.closed is Array, "today's weather per region: %d regions" % wx.get("regions", {}).size())
	check(wx.regions.values().all(func(x): return x.has("fall") and x.has("snow") and x.has("rain")), "each region says today's snowfall (fall) as well as the snow lying")
	var w2: LifeWorld = sv.worlds["c1"]
	var r0: String = wx.regions.keys()[0]
	check(float(wx.regions[r0].fall) == snappedf(float(w2.weather.today(r0).get("fall", 0)), 0.1), "fall is the engine's snowfall today")
	r = sv.handle("POST", "/w/c1/state", {}, { "target": town, "state": "boom", "why": "a fair" })
	check(r[0] == 200 and r[1].states.any(func(x): return x.state == "boom"), "the GM starts a boom in the town: %s" % [r[1]])
	r = sv.handle("POST", "/w/c1/state", {}, { "target": town, "state": "boom", "end": true })
	check(r[0] == 200 and not r[1].states.any(func(x): return x.state == "boom" and x.phase != "recovering"), "and ends it: %s" % [r[1]])
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed else 0)
