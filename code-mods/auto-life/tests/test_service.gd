extends SceneTree
## The sidecar's requests (server/life_service.gd), without sockets. Run: bash test.sh tests/test_service.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func _init() -> void:
	var dir := OS.get_user_data_dir().path_join("test-life-%d" % Time.get_ticks_usec())
	var sv := LifeService.new(dir)
	var r := sv.handle("GET", "/health", {}, {})
	check(r[0] == 200 and r[1].ok and r[1].worlds.is_empty(), "health answers, no worlds yet")
	check(sv.handle("GET", "/w/t1/status", {}, {})[0] == 404, "an unknown world is a 404")
	check(sv.handle("POST", "/w/../x/create", {}, {})[0] == 404 and sv.handle("POST", "/w/a b/create", {}, {})[0] == 400, "bad world ids are refused")
	check(sv.handle("POST", "/w/t1/create", {}, { "world": "nowhere" })[0] == 400, "an unknown built-in world is refused")
	var d := LifeWorld.load_json("res://tests/data/fantasy_vale.json")
	d.arcs = [
		{ "id": "open", "beats": [{ "id": "b", "day": 2, "text": "a fair at kingsreach", "place": "kingsreach" }] },
		{ "id": "cult", "secret": true, "beats": [{ "id": "b", "day": 3, "text": "the cult meets", "place": "kingsreach" }, { "id": "c", "day": 300, "text": "the summoning" }] }]
	r = sv.handle("POST", "/w/t1/create", {}, { "data": d, "seed": 5 })
	check(r[0] == 200 and r[1].day == 0, "a world is made from data")
	check(r[1].report.any(func(x): return x.feature == "arcs" and x.state in ["on", "partly on"]), "with the kit attached (arcs on)")
	r = sv.handle("POST", "/w/t1/advance", {}, { "days": 10 })
	check(r[0] == 200 and r[1].day == 10 and r[1].events > 0, "advance moves the world on: %s" % [r[1]])
	var gm: Array = sv.handle("GET", "/w/t1/events", { "who": "gm", "limit": "500" }, {})[1].events
	var open_at := ""
	for e in gm:
		if e.get("arc", "") == "open":
			open_at = str(e.place)
	var pl: Array = sv.handle("GET", "/w/t1/events", { "who": "main,acc1", "limit": "500", "place": open_at }, {})[1].events
	var kinds_gm := gm.filter(func(e): return e.get("arc", "") == "cult")
	var kinds_pl := pl.filter(func(e): return e.get("arc", "") == "cult")
	check(not kinds_gm.is_empty() and kinds_pl.is_empty(), "the GM sees the secret cult's news; players don't")
	check(pl.any(func(e): return e.get("arc", "") == "open"), "players see a public arc's news")
	check(gm.all(func(e): return not e.keys().any(func(k): return str(k).begins_with("_"))), "engine-internal keys never leave the sidecar")
	r = sv.handle("POST", "/w/t1/learn", {}, { "arc": "cult", "who": "main" })
	check(r[0] == 200 and r[1].known_by == ["main"], "a party can learn of a secret arc")
	r = sv.handle("POST", "/w/t1/push", {}, { "arc": "cult", "beat": "c", "deed": 1.0, "relevance": "beat", "by": "main" })
	check(r[0] == 200 and float(r[1].hold) < 1.0, "a players' deed pushes a beat: hold %s" % r[1].get("hold"))
	check(sv.handle("POST", "/w/t1/push", {}, { "arc": "nope", "beat": "c" })[0] == 404, "an unknown arc is a 404")
	r = sv.handle("GET", "/w/t1/digest", { "place": "kingsreach", "since_day": "0", "who": "main" }, {})
	check(r[0] == 200 and r[1].digest is Array, "a digest for a place: %d lines" % r[1].get("digest", []).size())
	check(sv.handle("GET", "/w/t1/digest", { "place": "atlantis" }, {})[0] == 400, "a digest for an unknown place is refused")
	r = sv.handle("GET", "/w/t1/status", {}, {})
	check(r[0] == 200 and r[1].arcs.size() == 2 and r[1].date != "", "status: date and arcs")
	# Saved after every change: a fresh service on the same folder goes on exactly as the running one.
	sv.handle("POST", "/w/t1/advance", {}, { "days": 5 })
	var again := LifeService.new(dir)
	check(again.handle("GET", "/health", {}, {})[1].worlds == ["t1"], "the world is kept on disk")
	check(again.handle("GET", "/w/t1/status", {}, {})[1].day == 15, "a fresh service loads it from disk, at the same day")
	sv.handle("POST", "/w/t1/advance", {}, { "days": 40 })
	again.handle("POST", "/w/t1/advance", {}, { "days": 40 })
	check((sv.worlds.t1 as LifeWorld).to_bytes() == (again.worlds.t1 as LifeWorld).to_bytes(), "a reloaded world goes on exactly the same")
	check(sv.handle("POST", "/w/t1/create", {}, { "world": "vale", "seed": 2 })[0] == 200, "a built-in world can be made too (and replaces the old one)")
	check(sv.handle("POST", "/w/t1/delete", {}, {})[0] == 200 and sv.handle("GET", "/w/t1/status", {}, {})[0] == 404, "a world can be deleted")
	# One sidecar for every table world: places, markets and jobs; idle worlds leave memory and come back from disk.
	sv.handle("POST", "/w/v1/create", {}, { "world": "vale", "seed": 3 })
	sv.handle("POST", "/w/v2/create", {}, { "world": "vale", "seed": 4 })
	r = sv.handle("GET", "/w/v1/places", {}, {})
	check(r[0] == 200 and r[1].places.any(func(p): return p.id == "millbrook" and p.market), "places list the sim's places and markets")
	r = sv.handle("GET", "/w/v1/market", { "place": "millbrook" }, {})
	check(r[0] == 200 and float(r[1].index) > 0.0 and not (r[1].goods as Dictionary).is_empty(), "a market's prices against the base: index %s" % r[1].get("index"))
	check(sv.handle("GET", "/w/v1/market", { "place": "atlantis" }, {})[0] == 404, "no market, no prices")
	check(r[1].has("relative") and float(r[1].relative) > 0.0, "a market's level against every other market: %s" % r[1].get("relative"))
	sv.handle("POST", "/w/v1/advance", {}, { "days": 30 })
	var all_ev: Array = sv.handle("GET", "/w/v1/events", { "who": "gm", "limit": 500 }, {})[1].events
	check(all_ev.all(func(e): return not "_" in str(e.text) and e.has("text_ids")), "news reads names, not ids (ids kept in text_ids)")
	check(all_ev.any(func(e): return str(e.text_ids).contains("old_fort") and str(e.text).contains("Old Fort")), "an id with no name reads as words: old_fort -> Old Fort")
	var far: Array = sv.handle("GET", "/w/v1/events", { "who": "main", "limit": 500, "place": "kingsreach" }, {})[1].events
	var near: Array = sv.handle("GET", "/w/v1/events", { "who": "main", "limit": 500, "place": "millbrook" }, {})[1].events
	check(far.size() < all_ev.size() and near.size() <= all_ev.size(), "players hear only what has travelled to where they are: %d (kingsreach) / %d (millbrook) of %d" % [far.size(), near.size(), all_ev.size()])
	check(sv.handle("GET", "/w/v1/events", { "who": "main", "limit": 500 }, {})[1].events.is_empty(), "a player with no place hears only what was told to them")
	check(sv.handle("GET", "/w/v1/events", { "who": "main", "place": "atlantis" }, {})[0] == 400, "an unknown place is refused")
	r = sv.handle("GET", "/w/v1/jobs", { "place": "millbrook", "reach": 30 }, {})
	check(r[0] == 200 and r[1].jobs is Array, "a town's job board: %d jobs" % r[1].get("jobs", []).size())
	var v1_day := int(sv.handle("POST", "/w/v1/advance", {}, { "days": 3 })[1].day)
	sv.max_loaded = 1
	sv.sweep()
	check(sv.worlds.size() == 1, "at most max_loaded worlds stay in memory: %d" % sv.worlds.size())
	check(int(sv.handle("GET", "/w/v1/status", {}, {})[1].day) == v1_day and sv.worlds.has("v1") and sv.worlds.size() == 1, "a dropped world loads again from disk, where it was")
	sv.max_loaded = 8
	sv.idle_ms = -1
	sv.sweep()
	check(sv.worlds.is_empty() and sv.handle("GET", "/health", {}, {})[1].loaded == 0, "idle worlds leave memory")
	check(LifeService.may_know({ "vis": ["gm", "party:main"] }, ["main"]) and not LifeService.may_know({ "vis": ["gm"] }, ["main"]) and LifeService.may_know({}, []), "may_know: parties, the GM, and events everyone may know")
	# What leaves the sidecar: no stand-in marker, place names, and the small things can be left out.
	check(LifeService._named({ "king": "PLACEHOLDER King" }, "PLACEHOLDER a roof falls on king") == "a roof falls on King", "the engine's PLACEHOLDER marker never shows")
	sv.handle("POST", "/w/s9/create", {}, { "world": "continent", "seed": 2 })   # the continent gives events a salience
	sv.handle("POST", "/w/s9/advance", {}, { "days": 20 })
	var every: Array = sv.handle("GET", "/w/s9/events", { "who": "gm", "limit": "500" }, {})[1].events
	var big: Array = sv.handle("GET", "/w/s9/events", { "who": "gm", "limit": "500", "min_salience": "0.5" }, {})[1].events
	check(big.size() < every.size() and big.all(func(e): return float(e.get("salience", 1.0)) >= 0.5), "min_salience leaves out the small things (%d of %d kept)" % [big.size(), every.size()])
	var places: Array = sv.handle("GET", "/w/s9/places", {}, {})[1].places
	check(places.all(func(p): return str(p.name) != "" and str(p.name)[0] == str(p.name)[0].to_upper()), "places have names, not ids (%s)" % places[0].name)
	var rv: Dictionary = sv.handle("GET", "/w/s9/realms", {}, {})[1]
	check(rv.sides.size() > 3 and rv.sides[0].towns.size() > 0 and str(rv.sides[0].lord) != "", "realms: the sides with their lords and towns (%s)" % [rv.sides[0].name])
	check(rv.chronicle is Array and rv.stories is Array, "realms: the chronicle and the stories")
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)
