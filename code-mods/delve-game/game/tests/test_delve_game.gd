extends SceneTree
# Headless checks: godot --headless --path game -s res://tests/test_delve_game.gd
# Exit code 0 when every check passes.

var passed := 0
var failed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		printerr("FAIL: ", what)


func _init() -> void:
	_layout()
	_battle()
	_demo()
	await _game_gm()
	await _game_player()
	print("%d checks passed, %d failed" % [passed, failed])
	quit(1 if failed > 0 else 0)


func _rooms(n: int) -> Array:
	var out: Array = []
	for i in range(n):
		out.append({"id": "drm_%d" % i})
	return out


func _layout() -> void:
	var a := DelveLayout.build(_rooms(12), "dlv_x")
	var b := DelveLayout.build(_rooms(12), "dlv_x")
	check(a.rects.size() == 12, "every room is placed")
	var same := true
	for id in a.rects.keys():
		same = same and a.rects[id] == b.rects[id]
	check(same, "the same rooms and seed give the same map")
	var grown := DelveLayout.build(_rooms(13), "dlv_x")
	var kept := true
	for id in a.rects.keys():
		kept = kept and grown.rects[id] == a.rects[id]
	check(kept, "adding a room never moves the old ones")
	var overlap := false
	var ids := a.rects.keys()
	for i in range(ids.size()):
		for j in range(i + 1, ids.size()):
			if (a.rects[ids[i]] as Rect2i).intersects(a.rects[ids[j]]):
				overlap = true
	check(not overlap, "rooms never overlap")
	var path := a.room_path("drm_0", "drm_11")
	check(path.size() >= 2 and path[0] == "drm_0" and path[path.size() - 1] == "drm_11", "every room can be reached from the first")
	var walk := a.walk_cells("drm_0", a.links["drm_0"][0])
	var steps_ok := walk.size() > 0
	for i in range(1, walk.size()):
		var d: Vector2i = walk[i] - walk[i - 1]
		steps_ok = steps_ok and abs(d.x) + abs(d.y) == 1
	check(steps_ok, "the walk between neighbours goes one cell at a time")
	var walkable := true
	for c in walk:
		walkable = walkable and a.cells.get(c, DelveLayout.VOID) in [DelveLayout.FLOOR, DelveLayout.CORRIDOR, DelveLayout.DOOR]
	check(walkable, "the walk stays on floor, corridor and doors")
	check(DelveLayout.build([], "x").rects.is_empty(), "no rooms, no map")
	check(DelveLayout.hash_int("abc") == DelveLayout.hash_int("abc") and DelveLayout.hash_int("abc") != DelveLayout.hash_int("abd"), "the hash is stable")


func _battle() -> void:
	var rng := RandomNumberGenerator.new()
	rng.seed = 3
	var n := DelveBattle.foe_count("Scavengers drawn by noise: `2d4` giant rats", rng)
	check(n >= 2 and n <= DelveBattle.MAX_FOES, "2d4 rats roll 2 to 6 foes (capped)")
	check(DelveBattle.foe_count("Something hunting alone", rng) == 1, "alone is one foe")
	check(DelveBattle.foe_tile("2d4 giant rats") == 123, "rats look like rats")
	var f1 := DelveBattle.fight(3, 4, 1, 99)
	var f2 := DelveBattle.fight(3, 4, 1, 99)
	check(f1.blows == f2.blows and f1.win == f2.win, "the same fight replays the same for players")
	check(f1.win, "four heroes beat three level-1 foes")
	var hard := DelveBattle.fight(6, 1, 9, 5)
	check(not hard.win, "one hero falls back from six level-9 foes")
	check(f1.rounds <= DelveBattle.MAX_ROUNDS and f1.blows.size() > 0, "a fight has blows and ends")


func _demo() -> void:
	var d := DelveDemo.new()
	var run: Dictionary = d.handle("GET", "/delve", null).runs[0]
	check(run.rooms.size() == DelveDemo.ROOMS.size(), "the GM sees every demo room")
	var before: int = run.lights[0].turnsLeft
	var t: Dictionary = d.handle("POST", "/delve/d/dlv_demo/turn", {"action": "rest"})
	check(t.run.turns == run.turns + 6, "rest is six turns")
	check(t.run.lights[0].turnsLeft == max(0, before - 6), "lights burn by the turn")
	check(not t.run.lights[0].lit, "a burnt-out torch goes out")
	d.role = "player"
	var pv: Dictionary = d.handle("GET", "/delve", null).runs[0]
	check(pv.rooms.size() < DelveDemo.ROOMS.size(), "players do not see unexplored rooms")
	check(not pv.has("encounterTable"), "players do not see the encounter table")
	check(d.handle("POST", "/delve/d/dlv_demo/turn", {}).has("error"), "players cannot take turns")
	check(d.handle("PUT", "/codemods/delve-game/state/dlv_demo", {"atRoom": "drm_3"}).has("error"), "players cannot move the party")


func _start(role: String) -> Node:
	var main_script := load("res://scripts/main.gd")
	main_script.force_demo = role
	var scene: PackedScene = load("res://scenes/main.tscn")
	var g := scene.instantiate()
	root.add_child(g)
	for i in range(60):
		await process_frame
		if g.ready_done:
			break
	return g


func _game_gm() -> void:
	var g := await _start("gm")
	check(g.ready_done, "the game starts on the demo")
	check(not g.run.is_empty() and g.layout != null, "the demo run is loaded and laid out")
	check(g.at_room == "drm_1", "the party stands where the mod says")
	check(g.heroes.size() == 3, "one hero per player")
	check(g.buttons.search.visible and not g.buttons.search.disabled, "the GM gets the buttons")
	# walk to the flooded well room: it has a hidden trap, so a trap card comes up
	var target := "drm_2"
	var turns_before: int = g.run.turns
	g.walk_to(target)
	var asked := false
	for i in range(400):
		await process_frame
		if g.card.visible:
			asked = true
			# an encounter card may come first (the die is seeded); fight it quickly, then the trap
			g.press_card(0)
		if not g.busy:
			break
	check(asked, "a card came up on the way")
	check(not g.busy, "the walk finished")
	check(g.at_room == target, "the party arrived")
	check(g.backend.demo.at_room == target, "the mod was told where the party is")
	check(g.run.turns > turns_before, "walking took Delve turns")
	check(g.rooms[target].state != "unexplored", "the room is explored once entered")
	var trap: Dictionary = g.traps.filter(func(x): return x.id == "dtp_1")[0]
	check(trap.sprung, "the trap was sprung from its card")
	# search: a turn, nothing hidden left
	var t2: int = g.run.turns
	g.do_search()
	for i in range(200):
		await process_frame
		if g.card.visible:
			g.press_card(1)
		if not g.busy:
			break
	check(g.run.turns > t2, "searching takes a turn")
	g.do_torch()
	for i in range(10):
		await process_frame
	check(g.run.lights.size() == 3, "a fresh torch is lit")
	# a quick fight against a known encounter clears the room
	g.encounter("A wandering patrol of 1d4+1 skeletons")
	for i in range(30):
		await process_frame
	check(g.card.visible and g.foes.size() > 0, "foes appear and the encounter card asks")
	g.press_card(0)
	for i in range(600):
		await process_frame
		if g.card.visible:
			g.press_card(1)
		if g.foes.is_empty() and not g.card.visible and g.run.log.any(func(l): return str(l.text).begins_with("The party")) and g.backend.demo.data.log.any(func(l): return str(l.text).contains("Quick fight")):
			break
	check(g.backend.demo.data.log.any(func(l): return str(l.text).contains("Quick fight")), "the quick fight is written in the Delve log")
	check(g.rooms[target].state == "cleared", "a won quick fight clears the room")
	g._toggle_map(true)
	check(g.cam.zoom.x <= 1.0, "the map view zooms out to fit")
	g.queue_free()
	await process_frame


func _game_player() -> void:
	var g := await _start("player")
	check(g.ready_done, "the player view starts")
	check(not g.buttons.search.visible and g.buttons.torch.visible, "players get only the torch and map buttons")
	check(not g._visible_room("drm_4"), "players do not see unexplored rooms")
	check(g._visible_room("drm_0"), "players see explored rooms")
	# the GM moves the party (in the demo's memory): the player's view follows on the next refresh
	g.backend.demo.at_room = "drm_0"
	await g.refresh()
	for i in range(200):
		await process_frame
		if g.at_room == "drm_0" and not g.busy:
			break
	check(g.at_room == "drm_0", "the player's view walks the party where the GM sent it")
	g.queue_free()
	await process_frame
