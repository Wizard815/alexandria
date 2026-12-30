extends SceneTree
## Minds (addons/auto_life_world_kit/life_minds.gd) through the sidecar's mind, sway and brief requests, on the vale.
## Run: bash test.sh tests/test_minds.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func _init() -> void:
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-minds-%d" % Time.get_ticks_usec()))
	check(sv.handle("POST", "/w/m1/create", {}, { "world": "vale", "seed": 3 })[0] == 200, "the vale is made")
	var w: LifeWorld = sv.worlds["m1"]
	sv.handle("POST", "/w/m1/advance", {}, { "days": 20 })
	# Reading a mind: players see who and how they feel; the GM's assistant sees why, and what drives them.
	var pl: Dictionary = sv.handle("GET", "/w/m1/mind", { "agent": "king", "who": "main" }, {})[1]
	var gm: Dictionary = sv.handle("GET", "/w/m1/mind", { "agent": "king", "who": "gm" }, {})[1]
	check(pl.name != "" and pl.toward_party.feeling == "neutral" and not pl.has("traits") and not pl.toward_party.has("value"), "players see a person and a feeling, no numbers: %s" % [pl])
	check(gm.has("traits") and gm.has("drives") and gm.drives.size() > 0 and gm.has("memory") and gm.has("money"), "the GM sees traits, drives, money, memory")
	check(sv.handle("GET", "/w/m1/mind", { "agent": "nobody" }, {})[0] == 404, "an unknown person is a 404")
	# Persuasion: a good roll warms them, by the margin.
	var r := sv.handle("POST", "/w/m1/sway", {}, { "of": "reeve", "about": "party:main", "approach": "persuade", "margin": 6, "why": "we cleared the fort" })
	check(r[0] == 200 and float(r[1].delta) > 10.0 and float(r[1].delta) <= LifeMinds.MAX_SWAY, "a good persuade warms the reeve: %s" % [r[1]])
	check(w.agents.opinion_reasons("reeve", "party:main").any(func(m): return str(m.why).contains("cleared the fort")), "with the table's reason")
	check((w.agents.agent("reeve").memory as Array).back().contains("persuade"), "and they remember it")
	# A bad miss backfires.
	r = sv.handle("POST", "/w/m1/sway", {}, { "of": "king", "about": "party:main", "approach": "intimidate", "margin": -8 })
	check(r[0] == 200 and float(r[1].delta) < 0.0, "a bad intimidate backfires: %s" % [r[1].get("delta")])
	# A bribe: the coins move, and greed decides how much it buys.
	var a: Dictionary = w.agents.agent("trader_0")
	var money_before := float(a.money)
	a.traits.greed = 0.9
	a.traits.honor = 0.1
	r = sv.handle("POST", "/w/m1/sway", {}, { "of": "trader_0", "about": "party:main", "approach": "bribe", "margin": 2, "coins": 50 })
	var greedy := float(r[1].delta)
	check(r[0] == 200 and greedy > 0.0 and is_equal_approx(w.coins(a.money), w.coins(money_before) + 50.0), "a bribe pays the trader and buys goodwill: %s" % greedy)
	var b: Dictionary = w.agents.agent("trader_1")
	b.traits.greed = 0.1
	b.traits.honor = 0.9
	b.money = a.money
	r = sv.handle("POST", "/w/m1/sway", {}, { "of": "trader_1", "about": "party:main", "approach": "bribe", "margin": 2, "coins": 50 })
	check(float(r[1].delta) < greedy, "an honest trader is bought less easily: %s < %s" % [r[1].delta, greedy])
	check(sv.handle("POST", "/w/m1/sway", {}, { "of": "trader_0", "approach": "bribe", "margin": 2 })[0] == 400, "a bribe needs coins")
	check(sv.handle("POST", "/w/m1/sway", {}, { "of": "trader_0", "approach": "charm", "margin": 2 })[0] == 400, "unknown approaches are refused")
	# Turning someone against another person (the sim reads these opinions).
	var before := w.agents.opinion("captain", "king")
	r = sv.handle("POST", "/w/m1/sway", {}, { "of": "captain", "about": "king", "approach": "deceive", "margin": 4, "toward": -1, "why": "forged letters" })
	check(r[0] == 200 and w.agents.opinion("captain", "king") < before, "a lie turns the captain against the king")
	# The architect's brief: news in names, movers, wars.
	var br: Dictionary = sv.handle("GET", "/w/m1/brief", { "since_day": 0 }, {})[1]
	check(br.day == 20 and br.news.size() > 0 and br.news.all(func(e): return not "_" in str(e.what)), "the brief has today's news in names")
	check(br.movers.size() > 0 and br.movers.all(func(m): return m.name != "" and m.drive != ""), "and the people who drive things")
	check(br.has("dm_goals") and br.has("arcs") and br.has("wars"), "and the DM's goals, arcs and wars")
	# Changes are saved: a fresh service reads them from disk.
	var again := LifeService.new(sv.data_dir)
	again.handle("GET", "/w/m1/status", {}, {})
	check(is_equal_approx((again.worlds.m1 as LifeWorld).agents.opinion("reeve", "party:main"), w.agents.opinion("reeve", "party:main")), "a sway is kept on disk")
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)
