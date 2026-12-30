extends SceneTree
## Arcs, plots and quests (the kit's "arcs" feature) checks. Run: bash test.sh tests/test_arcs.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func world(arcs: Array, extra := {}) -> LifeWorld:
	var d := LifeWorld.load_json("res://tests/data/fantasy_vale.json")
	d.arcs = arcs
	for k: String in extra:
		d[k] = extra[k]
	var w := LifeWorld.new(d)
	LifeKit.attach(w)
	return w


func kinds(w: LifeWorld) -> Array:
	var out := []
	w.event_added.connect(func(e: Dictionary) -> void: out.append(e))
	return out


func of(events: Array, kind: String) -> Array:
	return events.filter(func(e): return e.kind == kind)


func _init() -> void:
	_beats()
	_stand_ins()
	_shift_echo_turn()
	_push_formula()
	_players_turn_it()
	_drift()
	_lean()
	_in_motion()
	_quests()
	_world_rules_win()
	_save_load()
	_drivers()
	_protect()
	_because()
	_storylets()
	_lore_run()
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)


func _beats() -> void:
	var w := world([{ "id": "reckoning", "tiers": { "importance": 8, "fate": 6 }, "roles": { "ruler": { "lord_of": "crown" } }, "beats": [
		{ "id": "council", "day": 5, "place": "kingsreach", "text": "{ruler} calls a council",
			"do": { "do": "event", "kind": "council", "place": "kingsreach", "text": "{ruler} speaks" }, "clue": "riders on the north road" },
		{ "id": "truce", "after": "council", "after_days": 5, "do": { "do": "peace", "a": "crown", "b": "rebels" }, "text": "a truce" } ] }])
	var ev := kinds(w)
	var lt: LifeArcs = w.module("arcs")
	check(lt != null, "arcs is a module of the world")
	w.advance_days(4)
	check(lt.state("reckoning", "council") == "waiting", "a beat waits for its day")
	w.advance_days(3)
	check(lt.state("reckoning", "council") == "done" and lt.record("reckoning", "council").filled.ruler == "king", "on its day it happens, its role filled by the lord")
	var beat_ev := of(ev, "arc_beat")
	check(beat_ev.size() == 1 and str(beat_ev[0].text).contains(w.agents.agent("king").name) and beat_ev[0].major, "the beat is told, with the role's name, loud for an important beat")
	check(of(ev, "council").size() == 1, "its action runs (the engine's script actions)")
	check(of(ev, "arc_clue").size() == 1, "a clue goes into the talk")
	check(lt.status("reckoning") == "on_track", "the arc is on track")
	w.advance_days(10)
	check(lt.state("reckoning", "truce") == "done" and not w.factions.at_war("crown"), "the next beat follows after its days: the truce is made")
	check(lt.status("reckoning") == "done", "the arc is done")


func _stand_ins() -> void:
	var w := world([
		{ "id": "a", "beats": [{ "id": "b", "day": 5, "roles": { "envoy": { "agent": "jarl", "stand_ins": [{ "agent": "captain" }] } }, "text": "{envoy} rides out" }] },
		{ "id": "c", "beats": [{ "id": "d", "day": 5, "roles": { "steward": { "agent": "reeve" } }, "text": "{steward} opens the granary" }] }])
	var ev := kinds(w)
	var lt: LifeArcs = w.module("arcs")
	w.agents.kill("jarl", "test")
	w.agents.kill("reeve", "test")
	w.advance_days(7)
	check(lt.state("a", "b") == "rerouted" and lt.record("a", "b").stand_ins.envoy == "captain", "a dead role is filled by its own stand-in")
	check(lt.state("c", "d") == "rerouted" and lt.record("c", "d").stand_ins.steward == "king", "with no stand-in listed, the lord of the role's faction stands in")
	check(of(ev, "arc_rerouted").size() == 2 and lt.status("a") == "rerouted", "a rerouted beat is told as such, and the arc shows rerouted")
	check(not w.agents.alive("jarl"), "nobody was brought back to make it happen")


func _shift_echo_turn() -> void:
	var w := world([
		{ "id": "e", "beats": [{ "id": "b", "day": 5, "window_days": 6, "roles": { "who": { "agent": "nobody_at_all" } }, "text": "the great deed",
			"echo": { "do": { "do": "event", "kind": "lesser", "text": "a lesser thing" }, "text": "only an echo of it" } }] },
		{ "id": "t", "beats": [{ "id": "b", "day": 5, "window_days": 2, "roles": { "who": { "agent": "nobody_at_all" } }, "text": "never to be" }] }])
	var ev := kinds(w)
	var lt: LifeArcs = w.module("arcs")
	w.advance_days(9)
	check(lt.state("e", "b") == "waiting", "with nobody to fill a role, it waits inside its window (a shift)")
	w.advance_days(4)
	check(lt.state("e", "b") == "echoed" and of(ev, "lesser").size() == 1 and of(ev, "arc_echo").size() == 1, "when the window ends, its echo happens")
	check(lt.state("t", "b") == "turned" and of(ev, "fate_turned").size() == 1 and of(ev, "fate_turned")[0].by.is_empty(), "no echo: it is turned, with nobody to blame")


func _push_formula() -> void:
	var w := world([
		{ "id": "big", "tiers": { "fate": 10, "importance": 9, "difficulty": 7 }, "beats": [{ "id": "b", "day": 900, "text": "the doom" }] },
		{ "id": "mid", "tiers": { "fate": 5, "importance": 5, "difficulty": 5 }, "beats": [{ "id": "b", "day": 900, "text": "a plot" }] }])
	var lt: LifeArcs = w.module("arcs")
	check(absf(lt.push_size("big", "b", 1.0, "beat") - 1.0) < 0.001, "push size: deed 1 x relevance 1 x (0.5 + 0.9) / (7 / 5) = 1.0")
	check(absf(lt.push_size("big", "b", 1.0, "side") - 0.15) < 0.001 and absf(lt.push_size("big", "b", 0.5, "main") - 0.25) < 0.001, "relevance: side 0.15, main 0.5; a partial deed counts half")
	lt.push("big", "b", 1.0, "beat", "party", "freed the seer")
	var h := lt.hold("big", "b")
	check(h > 0.88 and h < 0.92, "one quest that IS a fate-10 beat shakes it, doesn't break it: %.3f" % h)
	lt.push("mid", "b", 1.0, "beat", "party")
	check(lt.hold("mid", "b") < 0.1, "the same deed nearly breaks a fate-5 plot: %.3f" % lt.hold("mid", "b"))
	var before := lt.hold("big", "b")
	lt.push("big", "b", 1.0, "side", "party")
	check(before - lt.hold("big", "b") < 0.02, "a side quest barely moves a fate-10 beat")


func _players_turn_it() -> void:
	var w := world([{ "id": "doom", "tiers": { "fate": 10, "importance": 9, "difficulty": 7 }, "beats": [{ "id": "b", "day": 30, "place": "kingsreach", "text": "the doom",
		"do": { "do": "event", "kind": "doom", "text": "doom" } }] }])
	var ev := kinds(w)
	var lt: LifeArcs = w.module("arcs")
	for i in 3:
		lt.push("doom", "b", 1.0, "main", "party_%d" % i)
	check(lt.hold("doom", "b") > 0.5, "three main-story quests aren't enough against a fate-10 beat: %.3f" % lt.hold("doom", "b"))
	for i in 4:
		lt.push("doom", "b", 1.5, "beat", "party_a")
	check(of(ev, "omen").size() == 1 and lt.status("doom") == "wobbling", "when it slips under the line there is an omen, and the arc wobbles")
	w.advance_days(31)
	var turned := of(ev, "fate_turned")
	check(lt.state("doom", "b") == "turned" and of(ev, "doom").is_empty(), "enough great deeds turn even a fate-10 beat")
	check(turned.size() == 1 and turned[0].by.has("party_a"), "history remembers who turned it")


func _drift() -> void:
	var rests := [{ "at_peace": ["crown", "rebels"] }]
	var w := world([
		{ "id": "loose", "tiers": { "fate": 1 }, "beats": [{ "id": "b", "day": 500, "rests_on": rests }] },
		{ "id": "bound", "tiers": { "fate": 10 }, "beats": [{ "id": "b", "day": 500, "rests_on": rests }] }],
		{ "arc_rules": { "lean": 0.0 } })
	var lt: LifeArcs = w.module("arcs")
	w.advance_days(100)
	check(w.factions.at_war("crown"), "(the war goes on)")
	check(lt.hold("loose", "b") < 0.5, "a loose beat slips while what it rests on is broken: %.2f" % lt.hold("loose", "b"))
	check(lt.hold("bound", "b") > 0.95, "a fate-10 beat barely slips: %.3f" % lt.hold("bound", "b"))


func _lean() -> void:
	var arcs := [{ "id": "war", "tiers": { "fate": 10 }, "beats": [{ "id": "b", "day": 40, "lead_days": 30, "rests_on": [{ "at_war": ["rebels", "goblins"] }] }] }]
	var w := world(arcs)
	var before := w.factions.hate("rebels", "goblins")
	w.advance_days(9)
	check(w.factions.hate("rebels", "goblins") == before, "no lean before the lead-up")
	w.advance_days(25)
	check(w.factions.hate("rebels", "goblins") > before + 0.2, "in the lead-up to a fated war, hatred grows: %.2f -> %.2f" % [before, w.factions.hate("rebels", "goblins")])
	var w2 := world([{ "id": "war", "tiers": { "fate": 1 }, "beats": arcs[0].beats }])
	w2.advance_days(34)
	check(w2.factions.hate("rebels", "goblins") < w.factions.hate("rebels", "goblins"), "a loose beat leans less")


func _in_motion() -> void:
	var w := world([{ "id": "cult", "secret": true, "in_motion": { "step": 1 }, "beats": [
		{ "id": "gather", "day": 0, "do": { "do": "event", "kind": "should_not_run", "text": "x" } },
		{ "id": "summon", "after": "gather", "after_days": 3, "text": "the summoning" } ] }])
	var ev := kinds(w)
	var lt: LifeArcs = w.module("arcs")
	check(lt.state("cult", "gather") == "done", "a plan in motion starts with its first steps done")
	w.advance_days(5)
	check(of(ev, "should_not_run").is_empty() and lt.state("cult", "summon") == "done", "the done steps don't run again; the next one follows")
	lt.learn("cult", "party")
	check(lt.s.arcs.cult.known_by == ["party"], "players can come to know of an arc")


func _quests() -> void:
	var w := world([
		{ "id": "plot", "main": true, "tiers": { "fate": 6, "importance": 8, "difficulty": 6 }, "beats": [{ "id": "crowning", "day": 200, "text": "the usurper is crowned" }] },
		{ "id": "rescue", "kind": "quest", "for": "players", "beats": [{ "id": "free_heir", "text": "the true heir is freed",
			"touches": [{ "arc": "plot", "beat": "crowning", "relevance": "main" }] }] }])
	var lt: LifeArcs = w.module("arcs")
	var size := lt.push_size("plot", "crowning", 1.0, "main") * (1.0 - lt.player_resist("plot", "crowning"))
	lt.complete("rescue", "free_heir", 1.0, "party")
	check(lt.state("rescue", "free_heir") == "by_players", "a quest the players did is theirs")
	check(absf((1.0 - lt.hold("plot", "crowning")) - size) < 0.0001, "and it pushes the plot it touches by the formula: %.3f" % size)


func _world_rules_win() -> void:
	var w := world([{ "id": "p", "beats": [{ "id": "b", "day": 3, "do": { "do": "peace", "a": "crown", "b": "rebels" } }] }],
		{ "canon": { "law": [{ "never": "peace", "between": ["crown", "rebels"] }] } })
	w.advance_days(5)
	check(w.factions.at_war("crown"), "an arc can't break a world rule: its acts go through the gates too")


func _save_load() -> void:
	var arcs := [{ "id": "a", "tiers": { "fate": 7 }, "roles": { "r": { "lord_of": "rebels" } }, "beats": [
		{ "id": "b1", "day": 20, "rests_on": [{ "at_peace": ["crown", "rebels"] }], "do": { "do": "event", "kind": "x", "text": "{r}" } },
		{ "id": "b2", "after": "b1", "after_days": 30, "text": "then" } ] }]
	var w := world(arcs)
	w.advance_days(10)
	var save := w.to_bytes()
	var w2 := world(arcs)
	w2.from_bytes(save)
	w.advance_days(60)
	w2.advance_days(60)
	check(w.to_bytes() == w2.to_bytes(), "after a load, arcs and the world go on exactly the same")


func _drivers() -> void:
	# The king must be at millbrook (4 days by road) on day 30; the crown starts a fated war; the plot leaves traces.
	var arcs := [{ "id": "summit", "secret": true, "tiers": { "importance": 10, "fate": 9 }, "roles": { "envoy": { "agent": "king" } }, "beats": [
		{ "id": "meet", "day": 30, "place": "millbrook", "drive_days": 20, "text": "{envoy} comes to millbrook",
			"lead_clues": ["the king's riders were seen on the millbrook road", "rooms are made ready at millbrook"] },
		{ "id": "war", "day": 60, "drive_days": 25, "roles": { "side": { "faction": "crown" } },
			"do": { "do": "war", "a": "$side", "b": "goblins" }, "text": "the crown marches on the goblins" } ] }]
	var w := world(arcs)
	var ev := kinds(w)
	var lt: LifeArcs = w.module("arcs")
	var start: String = w.agents.agent("king").at
	w.advance_days(9)
	check(w.agents.agent("king").at == start, "before the drive, the king stays at home (%s)" % start)
	check(w.allows("defect", { "agent": "king", "from": "crown" }), "and may still do as he likes")
	w.advance_days(3)
	check(not w.allows("defect", { "agent": "king", "from": "crown" }) and not w.allows("found", { "agent": "king", "from": "crown", "town": "x" }), "in the drive a driver stays committed: no defecting, no founding")
	check(w.allows("defect", { "agent": "jarl", "from": "rebels" }), "others are free")
	w.advance_days(19)
	check(lt.state("summit", "meet") == "done" and w.agents.agent("king").at == "millbrook", "the king went to millbrook by road, in time: %s" % w.agents.agent("king").at)
	check(lt.record("summit", "meet").drive.going.has("envoy"), "the drive is recorded for the GM")
	var clues := of(ev, "arc_clue").filter(func(e): return e.get("lead", false))
	check(clues.size() >= 1, "a secret plot's drivers leave traces in the talk: %d" % clues.size())
	check(w.allows("defect", { "agent": "king", "from": "crown" }), "once the beat is done, he's free again")
	var base := world([])
	base.advance_days(59)
	w.advance_days(28)
	var gathered := float(lt.record("summit", "war").drive.gathered)
	check(gathered > 5.0 and float(w.s.factions.crown.pool) > float(base.s.factions.crown.pool), "before a fated war its side gathers men: +%d (crown %d, %d without the arc)" % [gathered, w.s.factions.crown.pool, base.s.factions.crown.pool])
	var w3 := world([{ "id": "q", "roles": { "envoy": { "agent": "king" } }, "beats": [{ "id": "m", "day": 30, "place": "millbrook", "drivers": [] }] }])
	w3.advance_days(25)
	check(w3.agents.agent("king").at == start, "drivers: [] means nobody works toward it")


func _protect() -> void:
	var arcs := [{ "id": "heir", "roles": { "heir": { "agent": "reeve" } }, "beats": [
		{ "id": "crowned", "day": 30, "protect": ["heir"], "text": "{heir} is crowned" } ] }]
	var w := world(arcs)
	var lt: LifeArcs = w.module("arcs")
	w.agents.kill("reeve", "illness")
	check(w.agents.alive("reeve"), "while the beat waits, the world can't kill whoever fills a protected role")
	w.advance_days(31)
	check(lt.state("heir", "crowned") == "done", "the beat happens with them")
	w.agents.kill("reeve", "illness")
	check(not w.agents.alive("reeve"), "once the beat is done, they are mortal again")
	var w2 := world(arcs)
	var lt2: LifeArcs = w2.module("arcs")
	lt2.as_player(func() -> void: w2.agents.kill("reeve", "slain by the party"))
	check(not w2.agents.alive("reeve"), "players can still kill them")
	w2.advance_days(31)
	check(lt2.state("heir", "crowned") == "rerouted", "and the beat reroutes: %s" % lt2.state("heir", "crowned"))
	# World rules: a protection that lasts only while an arc beat waits.
	var w3 := world([{ "id": "duel", "beats": [{ "id": "b", "day": 10 }] }],
		{ "canon": { "protected": [{ "who": "captain", "mode": "law", "while": { "arc": "duel", "beat": "b" } }] } })
	w3.agents.kill("captain", "test")
	check(w3.agents.alive("captain"), "canon protection with while: holds while its beat waits")
	w3.advance_days(12)
	w3.agents.kill("captain", "test")
	check(not w3.agents.alive("captain"), "and ends when the beat is done")
	var w4 := LifeWorld.new(LifeWorld.merge_data(LifeWorld.load_json("res://tests/data/fantasy_vale.json"),
		{ "canon": { "protected": [{ "who": "captain", "while": { "arc": "x" } }] } }))
	var kit := LifeKit.attach(w4)
	check(kit.report_text().contains("no arcs"), "a while-protection in a world without arcs is warned about")


func _because() -> void:
	var arcs := [
		{ "id": "open", "tiers": { "fate": 8 }, "roles": { "ruler": { "lord_of": "crown" } }, "beats": [{ "id": "b", "day": 3, "text": "{ruler} holds court" }] },
		{ "id": "plot", "secret": true, "beats": [
			{ "id": "r", "day": 3, "roles": { "envoy": { "agent": "jarl", "stand_ins": [{ "agent": "captain" }] } }, "text": "{envoy} rides", "clue": "hoofprints" },
			{ "id": "t", "day": 40, "rests_on": [{ "at_peace": ["crown", "rebels"] }], "text": "the secret pact", "lead_clues": ["whispers"], "drive_days": 30,
				"roles": { "agent": { "agent": "captain" } } } ] }]
	var w := world(arcs)
	var ev := kinds(w)
	var lt: LifeArcs = w.module("arcs")
	w.agents.kill("jarl", "test")
	w.advance_days(5)
	var beat_ev: Dictionary = of(ev, "arc_beat")[0]
	check(beat_ev.vis == ["all"] and str(beat_ev.because).contains("fate 8") and str(beat_ev.because).contains(w.agents.agent("king").name), "a public beat: vis all, and because names the fate and who did it: %s" % beat_ev.because)
	var re: Dictionary = of(ev, "arc_rerouted")[0]
	check(re.vis == ["gm"], "a secret arc's events are for the GM only")
	check(str(re.because).contains(w.agents.agent("jarl").name) and str(re.because).contains(w.agents.agent("captain").name), "a reroute says who was gone and who stood in: %s" % re.because)
	var clue: Dictionary = of(ev, "arc_clue")[0]
	check(clue.vis == ["all"] and not str(clue.because).contains("plot"), "a clue is for everyone, and its because gives nothing away")
	lt.learn("plot", "party1")
	for i in 3:
		lt.push("plot", "t", 1.5, "beat", "party1")
	var omen: Dictionary = of(ev, "omen")[0]
	check(omen.vis == ["gm", "party:party1"], "once a party learns of a plot, they may know its news: %s" % [omen.vis])
	check(str(omen.because).contains("party1"), "an omen says why it wavers: %s" % omen.because)
	w.advance_days(40)
	var lead := of(ev, "arc_clue").filter(func(e): return e.get("lead", false))
	check(lead.is_empty() or lead[0].vis == ["all"], "lead clues are for everyone")
	var turned: Dictionary = of(ev, "fate_turned")[0]
	check(str(turned.because).contains("party1"), "a turned beat says who turned it: %s" % turned.because)
	for e: Dictionary in ev:
		if str(e.kind) in ["arc_beat", "arc_rerouted", "arc_echo", "fate_turned", "omen", "arc_clue"]:
			check(e.has("vis") and e.has("because") and str(e.because) != "", "every kit event carries vis and because (%s)" % e.kind)


func _storylets() -> void:
	var arcs := [
		{ "id": "feud", "beats": [{ "id": "end", "day": 5, "options": [
			{ "id": "treaty", "requires": [{ "at_peace": ["crown", "rebels"] }], "text": "a treaty is signed", "gist": "feud_over" },
			{ "id": "duel", "requires": [{ "at_war": ["crown", "rebels"] }], "roles": { "champion": { "agent": "captain" } },
				"text": "{champion} fights a duel to end it", "gist": "feud_over" } ] }] },
		{ "id": "ready", "beats": [{ "id": "b", "day": 5, "options": [
			{ "id": "jarl_speaks", "roles": { "who": { "agent": "jarl" } }, "text": "the jarl speaks", "priority": 1 },
			{ "id": "captain_speaks", "roles": { "who": { "agent": "captain" } }, "text": "the captain speaks" } ] }] },
		{ "id": "after", "beats": [{ "id": "b", "day": 8, "options": [
			{ "id": "usurp", "requires": [{ "gist": "feud_over" }, { "dead": "jarl" }], "priority": 2, "text": "a usurper rises" },
			{ "id": "quiet", "requires": [{ "not": { "gist": "feud_over" } }], "text": "all is quiet" } ] }] },
		{ "id": "none", "beats": [{ "id": "b", "day": 5, "window_days": 3, "options": [
			{ "id": "x", "requires": [{ "dead": "king" }], "text": "the king's funeral" } ] }] }]
	var w := world(arcs)
	var ev := kinds(w)
	var lt: LifeArcs = w.module("arcs")
	w.agents.kill("jarl", "test")
	w.advance_days(6)
	check(lt.record("feud", "end").option == "duel", "the option the world allows is taken (at war: a duel, not a treaty)")
	var e: Dictionary = of(ev, "arc_beat").filter(func(x): return x.arc == "feud")[0]
	check(str(e.text).contains(w.agents.agent("captain").name) and str(e.because).contains("duel"), "it is told as that option, and says why: %s" % e.because)
	check(lt.record("ready", "b").option == "captain_speaks", "an option whose people are all there beats a higher-priority one that needs a stand-in")
	check(lt.reached("feud_over"), "a beat records the story point it reached")
	w.advance_days(4)
	check(lt.record("after", "b").option == "usurp", "a later beat branches on what happened (a gist, a death)")
	check(lt.state("none", "b") == "turned", "when the world allows no option, it waits its window, then is turned")
	var w2 := world([arcs[2]])
	w2.advance_days(10)
	check((w2.module("arcs") as LifeArcs).record("after", "b").option == "quiet", "with no feud ended, the quiet option: %s" % (w2.module("arcs") as LifeArcs).record("after", "b").get("option", ""))


## On the busy continent: a fate-10 war between two realms at peace comes on its day in every seed, with stand-ins
## if its lords are gone.
func _lore_run() -> void:
	for sd in [1, 2, 3]:
		var d := LifeWorld.load_world_dir("res://worlds/continent")
		d.seed = sd
		var ks := []
		for f: String in d.factions:
			if d.factions[f].get("kind") == "kingdom" and d.factions[f].has("lord"):
				ks.append(f)
		var x: String = ks[0]
		var y := ""
		for f: String in ks:
			if f != x and not d.wars.any(func(p): return p.has(x) and p.has(f)):
				y = f
				break
		d.arcs = [{ "id": "great_war", "main": true, "tiers": { "fate": 10, "importance": 10, "difficulty": 8 },
			"roles": { "king": { "lord_of": x }, "foe": { "faction": y } }, "beats": [
			{ "id": "declared", "day": 60, "window_days": 30, "text": "{king} declares war", "do": { "do": "war", "a": x, "b": y } }] }]
		var w := LifeWorld.new(d)
		LifeKit.attach(w)
		w.advance_days(65)
		var lt: LifeArcs = w.module("arcs")
		var st := lt.state("great_war", "declared")
		check(st in ["done", "rerouted"] and w.factions.enemies_of(x).has(y), "seed %d: the fated war comes (%s)" % [sd, st])
