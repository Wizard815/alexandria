extends SceneTree
## The table's view for a rules layer (server/life_table_view.gd, requests /w/<id>/table/<op>). Run:
## bash test.sh tests/test_table_view.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func _init() -> void:
	var dir := OS.get_user_data_dir().path_join("test-table-%d" % Time.get_ticks_usec())
	var sv := LifeService.new(dir)
	check(sv.handle("GET", "/w/c1/table/threats", {}, {})[0] == 404, "no world yet: a 404")
	check(sv.handle("POST", "/w/c1/create", {}, { "world": "continent", "seed": 7 })[0] == 200, "the continent is made")
	sv.handle("POST", "/w/c1/advance", {}, { "days": 90 })
	var w: LifeWorld = sv._world("c1")
	check(sv.handle("GET", "/w/c1/table/nothing", {}, {})[0] == 404, "an unknown table request is a 404")

	# Threats: every lair the sim has, with its side and heads.
	var t: Dictionary = sv.handle("GET", "/w/c1/table/threats", {}, {})[1]
	check(t.lairs.size() == w.s.lairs.size(), "all lairs with no region: %d of %d" % [t.lairs.size(), w.s.lairs.size()])
	check(t.lairs.size() > 0, "the continent has lairs after 90 days")
	if t.lairs.size() > 0:
		var l: Dictionary = t.lairs[0]
		check(l.side != "" and l.heads == roundi(float(w.s.lairs[l.place].members)) and l.kind in ["monster", "bandit"], "a lair: side, heads, kind: %s" % [l])
		var reg := str(l.region)
		var tr: Dictionary = sv.handle("GET", "/w/c1/table/threats", { "region": reg }, {})[1]
		check(tr.lairs.all(func(x): return x.region == reg) and tr.lairs.size() >= 1, "a region's threats are only that region's")
		var tp: Dictionary = sv.handle("GET", "/w/c1/table/threats", { "place": l.place }, {})[1]
		check(tp.lairs.any(func(x): return x.place == l.place and x.days_away == 0.0), "around a place: its own lair, 0 days away")
		var wide: Dictionary = sv.handle("GET", "/w/c1/table/threats", { "place": l.place, "days": "10" }, {})[1]
		check(wide.lairs.size() >= tp.lairs.size() and wide.reach_days == 10.0, "a wider reach finds at least as many lairs")
	check(t.bands.size() == w.s.groups.size(), "all bands on the move: %d" % t.bands.size())
	if t.bands.size() > 0:
		var b: Dictionary = t.bands[0]
		check(b.heads >= 1 and b.side != "" and b.has("hostile_to_travellers"), "a band: heads, side, hostile or not: %s" % [b])
	check(sv.handle("GET", "/w/c1/table/threats", { "place": "nowhere" }, {})[0] == 400, "a wrong place is a 400")

	# From the engine: danger 0..1, a band's spot on its road, and rough numbers (distance detail is off here).
	check(t.danger == -1.0 and t.rough == false, "the whole world: no one danger, not rough")
	check(t.lairs.all(func(x): return x.danger >= 0.0 and x.danger <= 1.0 and x.rough == false), "each lair says its danger 0..1")
	check(t.bands.all(func(x): return x.t >= 0.0 and x.t <= 1.0 and x.point is Array and x.point.size() == 2), "each band: how far along its road, and its point")
	var moving: Array = t.bands.filter(func(x): return x.t > 0.0)
	if moving.size() > 0:
		check(moving[0].to != "" and moving[0].to != moving[0].at, "a band part way along a road says where it is heading")
	if t.lairs.size() > 0:
		var lp := str(t.lairs[0].place)
		var tl: Dictionary = sv.handle("GET", "/w/c1/table/threats", { "place": lp }, {})[1]
		check(absf(float(tl.danger) - snappedf(w.danger_at(lp), 0.01)) < 0.001, "around a place: the engine's danger_at there")
		var wide5: Dictionary = sv.handle("GET", "/w/c1/table/threats", { "place": lp, "days": "5" }, {})[1]
		var others: Array = w.s.lairs.keys().filter(func(x): return x != lp and w.map.days(lp, x) <= 5.0)
		check(others.all(func(x): return wide5.lairs.any(func(y): return y.place == x)), "every other lair within 5 days is found: %d" % others.size())
		check(wide5.lairs.all(func(y): return y.place == lp or y.in_range or y.days_away <= 5.0), "and none beyond (unless its range covers the place)")

	# A route, leg by leg.
	var towns: Array = w.s.settlements.keys()
	towns.sort()
	var a := str(towns[0])
	var far := ""
	for x in towns:
		if w.map.days(a, str(x)) > 3.0 and w.map.days(a, str(x)) < 1e6:
			far = str(x)
			break
	var r: Array = sv.handle("GET", "/w/c1/table/route", { "from": a, "to": far }, {})
	check(r[0] == 200 and r[1].legs.size() >= 1, "a route between two towns: %s to %s" % [a, far])
	if r[0] == 200:
		var sum := 0.0
		for leg in r[1].legs:
			sum += float(leg.days)
		check(absf(sum - float(r[1].days)) < 0.1, "the legs add up to the trip: %.2f vs %.2f" % [sum, r[1].days])
		check(r[1].legs[0].a == a and r[1].legs[-1].b == far, "it starts and ends where asked")
		check(r[1].legs.all(func(x): return x.has("lairs") and x.has("bands") and x.has("terrain") and x.has("closed")), "each leg says lairs, bands, terrain, closed")
		check(r[1].legs.all(func(x): return x.danger >= 0.0 and x.danger <= 1.0 and x.rough == false), "each leg says its danger")
		check(absf(float(r[1].danger) - snappedf(w.road_danger(a, far), 0.01)) < 0.001, "the trip: the engine's road_danger")
	check(sv.handle("GET", "/w/c1/table/route", { "from": a, "to": "nowhere" }, {})[0] == 400, "a route to nowhere is a 400")

	# People and standing.
	var ppl: Array = sv.handle("GET", "/w/c1/table/people", {}, {})[1].people
	check(ppl.size() > 0 and ppl.all(func(x): return x.has("power") and x.has("role") and x.has("class")), "named people with power, role, class")
	var lord := ""
	var side := ""
	for x in ppl:
		if x.role == "lord":
			lord = x.id
			side = x.side
			break
	check(lord != "", "a lord is among them")
	var st0: Array = sv.handle("GET", "/w/c1/table/standing", {}, {})[1].sides
	var before := 0.0
	for x in st0:
		if x.side == side:
			before = x.lord_feeling
	w.agents.add_opinion(lord, "party:main", 40.0, "they saved his son")
	var st: Array = sv.handle("GET", "/w/c1/table/standing", {}, {})[1].sides
	var row := {}
	for x in st:
		if x.side == side:
			row = x
	check(not row.is_empty() and row.lord_feeling > before and row.know_party >= 1, "a lord who likes the party lifts the side's standing: %s" % [row])
	var by_side: Array = sv.handle("GET", "/w/c1/table/people", { "side": side }, {})[1].people
	check(by_side.size() >= 1 and by_side.all(func(x): return x.side == side), "people of one side")

	# The party buys in a market: stock goes down.
	var mk := ""
	for x in towns:
		if w.economy.has_market(str(x)):
			mk = str(x)
			break
	var good := "iron" if w.economy.goods().has("iron") else str(w.economy.goods().keys()[0])
	var had := w.economy.stock(mk, good)
	var tk: Array = sv.handle("POST", "/w/c1/table/take", {}, { "place": mk, "good": good, "qty": 2 })
	check(tk[0] == 200 and absf(w.economy.stock(mk, good) - (had - minf(2.0, had))) < 0.01, "buying takes it from the market's stock: %s" % [tk[1]])
	check(sv.handle("POST", "/w/c1/table/take", {}, { "place": mk, "good": "nothing_like_it", "qty": 1 })[0] == 400, "an unknown good is a 400")

	# Dungeons with ecology: floors and the kinds on them.
	var eco := LifeWorld.load_json("res://tests/data/eco_vale.json")
	if eco.is_empty():
		print("(no eco_vale.json: skipping dungeon floors)")
	else:
		check(sv.handle("POST", "/w/e1/create", {}, { "data": eco, "seed": 3 })[0] == 200, "the eco vale is made")
		sv.handle("POST", "/w/e1/advance", {}, { "days": 3 })
		var dg: Array = sv.handle("GET", "/w/e1/table/dungeon", { "id": "hill" }, {})
		check(dg[0] == 200 and dg[1].rank == "F" and dg[1].rank_index == 0 and dg[1].ranks == 7, "a dungeon's rank among the world's ranks: %s" % [dg[1]])
		if dg[0] == 200:
			check(dg[1].floor_list.size() == int(dg[1].floors) and dg[1].floor_list.size() > 0, "one entry a floor")
			var heads := 0
			for f in dg[1].floor_list:
				for k in f.heads:
					heads += int(f.heads[k])
			check(heads > 0, "the floors have monsters on them: %d" % heads)
		check(sv.handle("GET", "/w/e1/table/dungeon", { "id": "nope" }, {})[0] == 404, "an unknown dungeon is a 404")

	# Distance detail on (one watcher at a town): places in far regions are "rough", near ones are not.
	var dd: Dictionary = LifeWorld.load_world_dir(str(sv.BUILTIN.continent))
	dd.detail = { "near_days": 1.0, "far_every": 7 }
	check(sv.handle("POST", "/w/d1/create", {}, { "data": dd, "seed": 7 })[0] == 200, "a continent with distance detail")
	var wd: LifeWorld = sv._world("d1")
	var home := str(towns[0])
	wd.watch("party", home)
	sv.handle("POST", "/w/d1/advance", {}, { "days": 2 })
	var far_place := ""
	for x in wd.map.places:
		if wd.detail.tier(str(x)) == "far":
			far_place = str(x)
			break
	check(far_place != "" and wd.detail.tier(home) == "near", "the watcher's town is near, some place is far")
	if far_place != "":
		var tf: Dictionary = sv.handle("GET", "/w/d1/table/threats", { "place": far_place }, {})[1]
		var tn: Dictionary = sv.handle("GET", "/w/d1/table/threats", { "place": home }, {})[1]
		check(tf.rough == true and tn.rough == false, "threats around a far place are rough, around the party's town not")
		var rr: Array = sv.handle("GET", "/w/d1/table/route", { "from": home, "to": far_place }, {})
		if rr[0] == 200:
			check(rr[1].rough == true and rr[1].legs.any(func(x): return x.rough), "a road into a far region is rough")

	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)
