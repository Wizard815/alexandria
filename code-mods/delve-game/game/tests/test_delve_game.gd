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
	_plan()
	_demo()
	await _game_gm()
	await _game_player()
	await _board_05()
	await _board_06_mana()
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
	var list: Array = DelveDemo.FOES
	check(DelveBattle.match_foe("2d4 giant rats", list).name == "Giant rat", "rats are giant rats")
	var own_first: Array = list.filter(func(f): return f.get("own", false)) + list.filter(func(f): return not f.get("own", false))
	check(DelveBattle.match_foe("1d4+1 skeletons", own_first).name == "Crypt skeleton", "the GM's own foe (listed first) wins a tie with a default")
	check(DelveBattle.match_foe("the wind howls", list).is_empty(), "no match, no foe")
	check(DelveBattle.dice("2d6+3") == [2, 6, 3] and DelveBattle.dice("1d8 - 1") == [1, 8, -1] and DelveBattle.dice("7") == [0, 0, 7], "dice text reads")
	var d := DelveDemo.new()
	var heroes: Array = d.heroes.values()
	var rats: Array = [list[0], list[0], list[0]]
	var f1 := DelveBattle.fight(heroes, rats, [], 99)
	var f2 := DelveBattle.fight(heroes, rats, [], 99)
	check(f1.blows == f2.blows and f1.win == f2.win, "the same fight works out the same")
	check(f1.win, "three level-3 heroes beat three giant rats")
	var knights: Array = [list[3], list[3], list[3], list[3]]
	var hard := DelveBattle.fight([heroes[2]], knights, [], 5)
	check(not hard.win, "one hero falls back from four black knights")
	check(f1.rounds <= DelveBattle.MAX_ROUNDS and f1.blows.size() > 0, "a fight has blows and ends")
	check(f1.hero_start.size() == 3 and f1.hero_end.size() == 3, "hit points before and after for each hero")
	# a healer heals and a hurt hero drinks a potion
	var hurt: Array = heroes.map(func(h): var x: Dictionary = h.duplicate(true); x.hp = 3; return x)
	var f3 := DelveBattle.fight(hurt, [list[1]], [], 4)
	check(f3.blows.any(func(b): return b[4] == DelveBattle.HEAL), "the cleric heals a friend at half or less")
	check(f3.used.any(func(u): return u.itemId == "itm_t1"), "the rogue drinks the potion from the pack")
	var lone: Array = [hurt[0]]
	var f4 := DelveBattle.fight(lone, [list[1]], [{"itemId": "itm_p1", "dice": "2d4+2", "qty": 1}], 4)
	check(f4.used.any(func(u): return u.itemId == "itm_p1"), "with none in the pack, a potion from the party stash")
	var g := DelveBattle.generic_foe("a nameless dread", 3)
	check(int(g.hp) == 13 and g.look >= 0 and g.look < 20, "an unknown foe is scaled to the level")


func _plan() -> void:
	var plan := {"drm_3": {"from": "drm_0", "kind": "shrine"}, "drm_1": {"from": "drm_3", "kind": "stairs"}}
	var l := DelveLayout.build(_rooms(6), "dlv_p", plan)
	check(l.rects.size() == 6, "a planned map places every room")
	check(l.parent["drm_3"] == "drm_0" and l.parent["drm_1"] == "drm_3", "a room opens off the room the plan says")
	check(l.order.find("drm_3") < l.order.find("drm_1"), "a room is placed after the room it opens off")
	check(l.kinds["drm_3"] == "shrine" and l.kinds["drm_2"] == "room", "room kinds come from the plan")
	check(l.room_path("drm_0", "drm_1") == ["drm_0", "drm_3", "drm_1"], "the way there goes through the planned rooms")
	var loop := DelveLayout.build(_rooms(3), "dlv_p", {"drm_1": {"from": "drm_2"}, "drm_2": {"from": "drm_1"}})
	check(loop.rects.size() == 3, "a plan with a loop still places every room")
	# 0.7: links make a second way round (a loop in the dungeon, not in "opens off")
	var ring := DelveLayout.build(_rooms(4), "dlv_p", {"drm_1": {"from": "drm_0"}, "drm_2": {"from": "drm_1"}, "drm_3": {"from": "drm_2", "links": ["drm_0"]}})
	check(ring.links["drm_3"].has("drm_0") and ring.corridors.has(DelveLayout._key("drm_0", "drm_3")), "a link joins two rooms with a corridor")
	check(ring.room_path("drm_0", "drm_3") == ["drm_0", "drm_3"], "and the way there takes it")
	check(not ring.walk_cells("drm_3", "drm_0").is_empty(), "the party can walk it")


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
	var pst: Dictionary = d.handle("GET", "/codemods/delve-game/state/dlv_demo", null)
	check(pst.rooms.drm_6.get("hidden", false) and not pst.rooms.drm_6.has("door") and not pst.rooms.drm_5.has("foes"), "players do not see a secret door, nor foes waiting")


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
	check(g.heroes.size() == 4, "one hero per player, and the companion")
	check(g.heroes[0].has("hp") and g.heroes[3].kind == "npc", "the GM gets fight stats; the companion dives too")
	check(g.layout.parent["drm_6"] == "drm_4" and g.layout.kinds["drm_5"] == "stairs", "the map follows the GM's plan")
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
	g.press_card(1)
	for i in range(600):
		await process_frame
		if g.card.visible:
			g.press_card(1)
		if g.foes.is_empty() and not g.card.visible and g.run.log.any(func(l): return str(l.text).begins_with("The party")) and g.backend.demo.data.log.any(func(l): return str(l.text).contains("Quick fight")):
			break
	check(g.backend.demo.data.log.any(func(l): return str(l.text).contains("Quick fight")), "the quick fight is written in the Delve log")
	check(g.rooms[target].state == "cleared", "a won quick fight clears the room")
	check(g.backend.demo.fx.has("blows") and not str(g.backend.demo.fx).contains("skeletons"), "players get the blows, not the encounter text")
	# something that wandered in is beaten: the room's own foes still wait, so it is not cleared
	g.at_room = "drm_5"
	g.encounter("1 giant rat")
	for i in range(10):
		await process_frame
	check(not g.fight_clears, "a wandering encounter does not clear a room whose own foes wait")
	g.press_card(2)
	for i in range(20):
		await process_frame
	g.at_room = target
	# the GM applies a fight to the sheets: damage, a companion's hit points, a used potion
	var hp_a: int = g.backend.demo.heroes.acc_a.hp
	var res := {"hero_start": [hp_a, 21, 18, 11], "hero_end": [hp_a - 8, 21, 18, 5], "used": [{"itemId": "itm_t1", "hero": 2}]}
	g._offer_apply(res)
	for i in range(20):
		await process_frame
	check(g.card.visible, "the GM is asked to put the fight on the sheets")
	g.press_card(0)
	for i in range(60):
		await process_frame
	check(g.backend.demo.heroes.acc_a.hp == hp_a - 8, "damage goes on the player's sheet")
	check(g.backend.demo.npcs[0].hp == 5, "the companion's hit points are kept")
	check(g.backend.demo.heroes.acc_t.potions[0].qty == 0, "the potion comes out of the pack")
	g.do_loot()
	for i in range(5):
		await process_frame
	var box: Node = g.card.get_child(g.card.get_child_count() - 1)
	(box.get_child(1) as LineEdit).text = "Silver chalice"
	(box.get_child(2).get_child(0) as Button).pressed.emit()
	for i in range(10):
		await process_frame
	(box.get_child(2).get_child(1) as Button).pressed.emit()
	for i in range(5):
		await process_frame
	check(g.backend.demo.stash.any(func(it): return it.name == "Silver chalice"), "loot goes into the party stash")
	check(not g.card.visible, "the loot card closes")
	# arrows: the room through the door that way
	var from_room: String = g.at_room
	var way := Vector2i.ZERO
	for d in [Vector2i(1, 0), Vector2i(0, 1), Vector2i(-1, 0), Vector2i(0, -1)]:
		# a plain way on (no shut door, no foes waiting)
		var nb: String = g.neighbour(d)
		if nb != "" and not g.is_locked(nb) and str(g.plan.get(nb, {}).get("foes", "")) == "":
			way = d
			break
	var next_room: String = g.neighbour(way)
	check(next_room != "" and g.layout.links[from_room].has(next_room), "an arrow finds the room through the door that way")
	var ev := InputEventKey.new()
	ev.keycode = {Vector2i(1, 0): KEY_RIGHT, Vector2i(0, 1): KEY_S, Vector2i(-1, 0): KEY_A, Vector2i(0, -1): KEY_UP}[way]
	ev.pressed = true
	g._unhandled_input(ev)
	for i in range(400):
		await process_frame
		if g.card.visible:
			g.press_card(1)
		if not g.busy and g.at_room == next_room:
			break
	check(g.at_room == next_room, "an arrow key walks the party through that door")
	check(g.buttons.has("go_up") and g.buttons.go_up.visible, "the on-screen arrows are there")
	await _gm_turns(g)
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
	check(not g.heroes[0].has("hp") and g.heroes[1].has("hp"), "a player sees their own hit points, not the others'")
	check(g.buttons.look.visible and not g.buttons.loot.visible, "players get the look button, not loot")
	g.pick_look(21)
	for i in range(10):
		await process_frame
	check(g.backend.demo.looks["acc_j"] == 21, "a player picks their look")
	check(g.heroes[1].look == 21, "the new look shows")
	check(g.custom.has(101) and g.custom_heroes.has(101), "players' own approved pictures are loaded")
	g.open_picker()
	await process_frame
	check(g.look_grid.get_child_count() == 31, "the picker offers the 30 looks and the player's own picture")
	g.picker.visible = false
	g.pick_look(101)
	for i in range(10):
		await process_frame
	check(g.heroes[1].look == 101, "a player can wear an approved picture of their own")
	await g.vote_at(g.layout.center_of("drm_1"))
	check(g.votes.get("drm_1", []).has("Jessamine"), "a player votes by clicking a room")
	await g.vote_at(g.layout.center_of("drm_1"))
	check(not g.votes.has("drm_1"), "clicking again takes the vote back")
	var pway := Vector2i.ZERO
	for d in [Vector2i(1, 0), Vector2i(0, 1), Vector2i(-1, 0), Vector2i(0, -1)]:
		if g.neighbour(d) != "":
			pway = d
			break
	var pnext: String = g.neighbour(pway)
	check(pnext != "", "a player's arrows find a door too")
	await g.step(pway)
	for i in range(10):
		await process_frame
	check(g.votes.get(pnext, []).has("Jessamine") and g.at_room == "drm_0", "a player's arrow is a vote, the party stays")
	check(g.is_locked("drm_4") and not g.plan["drm_4"].has("lock"), "players see a door is locked, not its DC")
	# a fight on the board: the player runs their own hero
	var demo: DelveDemo = g.backend.demo
	demo.init = {"acc_j": 20}
	demo.role = "gm"
	demo.handle("POST", "/codemods/delve-game/fight/dlv_demo", {"foes": [{"name": "Giant rat", "look": 0, "hp": 7, "ac": 12, "hit": 4, "damage": "1d4+2"}], "ai": true})
	demo.role = "player"
	await g._poll_fight()
	check(g.board.visible and g.board.mine(), "the board shows, and it is the player's own hero's turn")
	var me_u: Dictionary = g.board.current()
	await g.board.click_cell(Vector2i(int(me_u.x) + 2, int(me_u.y)))
	check(int(g.board.current().x) == int(me_u.x) + 2, "a click moves the player's hero")
	check(not g.board.unit("f-0").has("hp") and not g.board.unit("f-0").has("max") and g.board.health_text(g.board.unit("f-0")) == "UNHURT", "a player sees how a foe looks, not its hit points")
	var pal: Dictionary = g.board.unit("h-acc_a")
	check(not pal.has("hp") and not pal.has("ac") and not pal.has("opts") and g.board.health_text(pal) == "UNHURT" and g.board.unit("h-acc_j").has("hp"), "a player sees their own hero's numbers, and only how another hero looks")
	await g.board.click_cell(Vector2i(10, 2))
	check(int(demo._unit("f-0").hp) < 7 and g.board.health_share(g.board.unit("f-0")) < 1.0, "a click on a foe attacks it (a cantrip reaches), and its bar drops a step")
	check(not g.board.mine(), "the turn passes after the action")
	# 0.8: a health check takes the action and shows the foe's hit points
	demo.fight.turn = demo.fight.order.find("h-acc_j")
	demo._unit("f-0").hp = 5
	demo._unit("f-0").down = false
	demo.fight.status = "on"
	await g._poll_fight()
	check(g.board.bar.get_children().any(func(c): return not c.is_queued_for_deletion() and str(c.text) == g.W.INSIGHT), "the hero's bar has Health check")
	g.board.pick = "insight"
	await g.board.click_cell(Vector2i(10, 2))
	check(g.board.health_text(g.board.unit("f-0")) == "5/7" and not g.board.mine(), "a health check shows the foe's hit points and uses the turn")
	g.queue_free()
	await process_frame


## 0.5 on the board: spells from the sheet, a dying hero's death save, the GM's conditions, and the Apply card.
func _board_05() -> void:
	var g := await _start("gm")
	var demo: DelveDemo = g.backend.demo
	demo.heroes.acc_t.hp = 0
	demo.init = {"acc_j": 20, "acc_t": 15, "acc_a": 5, "npc-brin": 1}
	var r: Dictionary = demo.handle("POST", "/codemods/delve-game/fight/dlv_demo", {"foes": [{"name": "Giant rat", "look": 0, "hp": 30, "ac": 12, "hit": 4, "damage": "1d4+2"}], "ai": false})
	g._show_fight(r)
	var b: DelveBoard = g.board
	check(b.visible and str(b.current().name) == "Jessamine", "the board opens on Jessamine's turn")
	check(b.dying(b.unit("h-acc_t")), "Tomas comes in at 0 HP: dying")
	var labels := func() -> Array: return b.bar.get_children().filter(func(c): return not c.is_queued_for_deletion()).map(func(c): return str(c.text))
	check(labels.call().any(func(t): return t.begins_with(g.W.SPELLS + " 1:4")), "a caster gets SPELLS, with the slots left")
	check(b.end_btn.visible and b.end_btn.text == g.W.END_TURN and not labels.call().has(g.W.END_TURN), "End turn sits alone, not in the hotbar")
	check(b.gm_bar.get_children().any(func(c): return c is Button and c.text == g.W.END_FIGHT), "the Game Master's tools are in their own panel")
	check(b.hit_chance(5, 12) == 70 and b.hit_chance(30, 10) == 95 and b.hit_chance(0, 30) == 5, "hit chance: d20 + hit vs AC, a 1 misses and a 20 hits")
	b.spell_mode = true
	b._build_bar()
	check(labels.call().any(func(t): return t.begins_with("BLESS")) and labels.call().any(func(t): return t.begins_with("SLOTS")), "the sheet's spells and slots show")
	var anselm := b.unit("h-acc_a")
	b._pick_spell(b.current(), "bless")
	await b.click_cell(Vector2i(int(anselm.x), int(anselm.y)))
	check(demo.fight.units.filter(func(u): return u.conds.any(func(c): return c.name == "blessed")).size() >= 2, "bless takes the friend clicked and the nearest others")
	check(int(demo._unit("h-acc_j").slots["1"]) == 3, "a level 1 slot is spent")
	check(str(b.current().name) == "Tomas" and b.mine(), "Tomas's turn: he is dying")
	check(labels.call().has(g.W.DEATH_SAVE) and not b.end_btn.visible, "a dying hero only rolls the death save")
	await g.fight_act({"unit": b.current().id, "deathSave": true})
	check(int(demo._unit("h-acc_t").ds.s) == 1, "the death save counts")
	# the GM's conditions: pick the rat, knock it prone
	b.pick = "cond"
	var rat := b.unit("f-0")
	await b.click_cell(Vector2i(int(rat.x), int(rat.y)))
	check(b.cond_unit == "f-0" and labels.call().has("PRONE"), "the GM picks someone and gets the conditions")
	await g.fight_cond("f-0", "prone", false)
	check(demo._unit("f-0").conds.any(func(c): return c.name == "prone"), "the condition goes on")
	b.queue_redraw()
	await process_frame
	# end it: the Apply card lists Tomas still dying and Jessamine's spell slot, and puts the slot on her sheet
	var fe := func(): await g.fight_end()
	fe.call()
	await _press_until(g, func(): return not demo.heroes.acc_j.slots.is_empty() and int(demo.heroes.acc_j.slots["1"]) == 3, {"SHEETS": 0}, 300)
	check(int(demo.heroes.acc_j.slots["1"]) == 3, "Apply takes the spent slot off Jessamine's sheet")
	g.queue_free()
	await process_frame


## 0.6: a world that casts with mana: the board shows the pool and costs, a cast takes mana, Apply takes it off.
func _board_06_mana() -> void:
	var g := await _start("gm")
	var demo: DelveDemo = g.backend.demo
	var jj: Dictionary = demo.heroes.acc_j
	jj.slots = {}
	jj.mana = {"now": 14, "max": 20, "top": 2, "costs": [0, 2, 3, 5, 6, 7, 9, 11, 13, 15], "over": false}
	for sp in jj.spells:
		sp["mana"] = 2 if int(sp.level) == 1 else 3
	demo.init = {"acc_j": 20, "acc_t": 15, "acc_a": 5, "npc-brin": 1}
	var r: Dictionary = demo.handle("POST", "/codemods/delve-game/fight/dlv_demo", {"foes": [{"name": "Giant rat", "look": 0, "hp": 30, "ac": 12, "hit": 4, "damage": "1d4+2"}], "ai": false})
	g._show_fight(r)
	var b: DelveBoard = g.board
	var labels := func() -> Array: return b.bar.get_children().filter(func(c): return not c.is_queued_for_deletion()).map(func(c): return str(c.text))
	b.spell_mode = true
	b._build_bar()
	check(labels.call().has(g.W.MANA % "14/20") and labels.call().has("BLESS 2"), "a mana world shows the pool and each spell's cost")
	var anselm := b.unit("h-acc_a")
	b._pick_spell(b.current(), "bless")
	await b.click_cell(Vector2i(int(anselm.x), int(anselm.y)))
	check(int(demo._unit("h-acc_j").mana.now) == 12 and int(demo._unit("h-acc_j").spent.mana) == 2, "bless takes 2 mana, no slot")
	var fe := func(): await g.fight_end()
	fe.call()
	await _press_until(g, func(): return int(jj.mana.now) == 12, {"SHEETS": 0}, 300)
	check(int(jj.mana.now) == 12, "Apply takes the mana off her pool")
	g.queue_free()
	await process_frame


## Press the first card that shows whose title has `title_has` (or any card) with button `i`, while a coroutine runs.
func _press_until(g: Node, done: Callable, presses: Dictionary, frames := 600) -> void:
	for f in range(frames):
		await process_frame
		if g.card.visible and g.card.get_child_count() > 0:
			var box: Node = g.card.get_child(g.card.get_child_count() - 1)
			var title := str((box.get_child(0) as Label).text)
			for k in presses.keys():
				if title.contains(k):
					g.press_card(int(presses[k]))
					break
		if done.call():
			return


func _gm_turns(g: Node) -> void:
	var demo: DelveDemo = g.backend.demo
	# the cleaned-up screen: the map key opens and closes, names fit their rooms, the clock is apart from the name
	check(g.buttons.has("legend") and g.buttons.legend.visible, "the map key button shows")
	g.buttons.legend.emit_signal("pressed")
	check(g.legend.visible, "the map key opens")
	g.buttons.legend.emit_signal("pressed")
	check(not g.legend.visible, "and closes")
	check(g.wrap_text("FLOODED WELL ROOM", 80, 8, 2).size() == 2, "a long room name takes two lines")
	check(g.fit_text("BRIN THE PORTER OF THE NORTH", 60, 8).ends_with(".."), "a name too long is cut with ..")
	check(g.clock_label.text.begins_with(g.W.TURNS % int(g.run.turns)), "the clock shows the turn")
	# 0.7: doors, foes and loops from the plan
	check(g.room_marks("drm_6", "unexplored", true).has("secret") and g.room_marks("drm_5", "unexplored", true).has("stuck"), "the GM's map marks a secret and a stuck door")
	check(g.room_marks("drm_5", "unexplored", true).has("foes") and not g.room_marks("drm_5", "cleared", true).has("foes"), "and foes waiting, until the room is cleared")
	check(g.layout.links["drm_5"].has("drm_2"), "the plan's loop joins the stairs to the well room")
	var was: String = g.at_room
	g.at_room = "drm_4"
	check(g.secret_doors_here() == ["drm_6"], "Search looks for the secret door out of the room")
	check(g.heard_here() == ["drm_5"], "and Listen hears the foes waiting next door")
	var heard := [false]
	var ls := func(): await g.do_listen(); heard[0] = true
	ls.call()
	await _press_until(g, func(): return heard[0], {"BEYOND": 0, "ENCOUNTER": 1, "SIGN": 0, "SOMETHING": 1})
	check(heard[0] and demo.quick.any(func(e): return e.skill == "Perception" and e.dc == 12), "Listen asks the players for Perception (DC 12) and takes a turn")
	g.at_room = was
	check(g.buttons.has("listen") and g.buttons.listen.visible, "the GM has a Listen button")
	check(g.foes_for("Something hunting alone, and it is hungry", 7).size() == 1, "a comma in an encounter's text is not another group")
	var mixed: Array = g.foes_for("1 specter and 2 giant rats", 7)
	check(mixed.size() == 3 and mixed[0].name == "Specter" and mixed[2].name == "Giant rat", "a mixed group: each part its own foe and count")
	# a locked door: pick it; the first to roll (Anselm, 15) beats DC 13
	check(g.is_locked("drm_4"), "the GM's plan locks the Ossuary door")
	var opened := [false]
	var go := func(): opened[0] = await g.open_door("drm_4")
	go.call()
	await _press_until(g, func(): return not g.is_locked("drm_4"), {"LOCKED": 0})
	check(not g.is_locked("drm_4") and demo.plan.drm_4.open, "picking the lock opens the door for good")
	check(demo.quick.any(func(e): return e.skill == "Sleight of Hand" and e.dc == 13), "the pick goes to the players as a roll prompt (Sleight of Hand, DC 13)")
	# a trap's quick-time save: Jessamine (9) fails CON DC 12, the others make it
	var trap: Dictionary = g.traps.filter(func(x): return x.id == "dtp_2")[0]
	var hp_j: int = demo.heroes.acc_j.hp
	var tq := func(): await g.trap_quick(trap)
	tq.call()
	await _press_until(g, func(): return demo.heroes.acc_j.hp < hp_j, {"POISON": 0, "PUT IT": 0, "FIGHT": 0, "SHEETS": 0, "APPLY": 0})
	check(demo.quick.any(func(e): return e.kind == "save" and e.skill == "Constitution" and e.dc == 12), "the trap asks for a Constitution save, DC 12, on a short timer")
	check(demo.heroes.acc_j.hp < hp_j, "who failed the save takes the damage (applied to the sheet)")
	# disarming a found trap here
	demo.data.traps.append({"id": "dtp_9", "name": "Pit", "roomId": g.at_room, "found": true, "sprung": false, "trigger": "The floor", "check": "DEX save DC 12", "effect": "2d6", "initiative": null})
	await g.refresh()
	check(g.buttons.disarm.visible, "a found trap here offers Disarm")
	await g.do_disarm()
	check(demo.disarmed.has("dtp_9") and not g.buttons.disarm.visible, "the first to roll disarms it (Anselm, 15 vs 12)")
	# a turn-by-turn fight: initiative once for the dive, then the board
	var rat: Dictionary = {"name": "Giant rat", "look": 0, "hp": 7, "ac": 12, "hit": 4, "damage": "1d4+2"}
	var tf := func(): await g.turn_fight("2 giant rats", [rat, rat])
	tf.call()
	await _press_until(g, func(): return g.board.visible, {}, 200)
	check(demo.init.get("acc_a") == 15 and demo.init.get("acc_j") == 9 and demo.init.has("npc-brin"), "initiative: the players' rolls, the companion rolled here")
	# the companion's roll is a real d20, so the highest goes first (Anselm's 15 unless Brin beats it)
	var top_init := -1
	for x in g.board.fight.units if g.board.visible else []:
		top_init = maxi(top_init, int(x.init))
	check(g.board.visible and int(g.board.unit(str(g.board.fight.order[0])).init) == top_init and int(g.board.unit("h-acc_a").init) == 15, "the board opens in initiative order (Anselm 15)")
	for i in range(160):
		if not g.board.visible:
			break
		var u: Dictionary = g.board.current()
		if u.is_empty() or g.board.fight.get("status", "on") != "on":
			await process_frame
			continue
		# a hero who dropped rolls the death save (the demo's always succeed)
		if g.board.dying(u):
			await g.fight_act({"unit": u.id, "deathSave": true})
			for k in range(3):
				await process_frame
			continue
		var foe: Dictionary = {}
		for x in g.board.fight.units:
			if x.side == "foe" and not x.down:
				foe = x
				break
		var before: int = g.board.fight.n
		await g.board.click_cell(Vector2i(int(foe.x), int(foe.y)))
		if int(g.board.fight.n) == before:
			await g.board.click_cell(Vector2i(int(u.x) + 5, int(u.y)))
			await g.fight_act({"unit": u.id, "end": true})
		for k in range(3):
			await process_frame
	await _press_until(g, func(): return demo.data.log.any(func(l): return str(l.text).contains("Fight in")), {"SHEETS": 1, "APPLY": 1, "FIGHT": 1}, 400)
	check(not g.board.visible and demo.fight.is_empty(), "the fight ends and the board goes")
	check(demo.data.log.any(func(l): return str(l.text).contains("Fight in")), "the fight is written in the Delve log")
