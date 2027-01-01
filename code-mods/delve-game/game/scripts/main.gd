extends Node2D
# Lantern Deep: the Delve addon as a little video game.
#
# Loop: the Game Master clicks a room -> the party walks there through the corridors, one Delve turn per room (the
# world clock moves, the torches burn down, the encounter die rolls when a check is due) -> a trap may spring, a sign
# shows, or something comes -> Quick fight (a few seconds, the room is cleared if the party wins) or play it at the
# table -> Search, Rest by a campfire, light a torch, go down a level. Players watch the same dungeon, see only the rooms
# the party found, and light their own torches.
#
# The party: every player diving (their pick of 30 looks) and the Game Master's companions; quick fights use their
# sheets (HP, AC, attacks, cantrips, healing spells) and packs (healing potions, weapons not on the sheet). Players vote
# on where to go by clicking a room; the Game Master moves the party. The map follows the Game Master's plan (which room
# opens off which, room kinds).
#
# Alexandria is the only truth: every move is a Delve route, this mod only remembers where the party stands, the plan,
# the votes and the last quick fight (so players see it too). Without Alexandria the game runs on DelveDemo.

const TILE := 16
const TEX := preload("res://assets/tiny-dungeon/tilemap_packed.png")
const FONT := preload("res://assets/fonts/kenpixel.ttf")
const W := preload("res://scripts/words.gd")
const LOOKS_TEX := preload("res://assets/sprites/looks.png")   # 30 hero looks, 10 x 3
const FOES_TEX := preload("res://assets/sprites/foes.png")     # 20 foe looks, 10 x 2
const LOOK_COUNT := 30
const CUSTOM := 100   # looks from 100 up: pictures players gave, approved by the Game Master (the mod's /sprites)

# a room kind's mark in the middle of the room (Tiny Dungeon tiles)
const STRIP_W := 112.0  # the party panel's width
const LOG_LINES := 4
const LIGHT_MAX := {"torch": 6, "lantern": 36, "candle": 6, "spell": 6}
const KIND_TILES := {"stairs": 39, "shrine": 32, "treasure": 89, "lair": 65, "exit": 46, "water": 19}
const FLOOR_TILES := [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 24]
const CORRIDOR_TILE := 48
const WALL_FACE := 40
const DOOR_TILE := 45
const CHEST := 89
const TRAP_SEEN := 41
const STEP_TIME := 0.09
const POLL_GM := 5.0
const POLL_PLAYER := 2.5
const KEY_DIRS := {KEY_UP: Vector2i(0, -1), KEY_W: Vector2i(0, -1), KEY_DOWN: Vector2i(0, 1), KEY_S: Vector2i(0, 1), KEY_LEFT: Vector2i(-1, 0), KEY_A: Vector2i(-1, 0), KEY_RIGHT: Vector2i(1, 0), KEY_D: Vector2i(1, 0)}
const LIGHT_RADIUS := {"torch": 5.0, "lantern": 7.0, "candle": 3.0, "spell": 6.0, "everburning": 6.0}

const INK := Color(0.93, 0.89, 0.8)
const ACCENT := Color(1.0, 0.78, 0.36)
const GOOD := Color(0.5, 0.9, 0.6)
const BAD := Color(1.0, 0.42, 0.36)
const MUTED := Color(0.62, 0.6, 0.66)

## Tests set this before the scene loads: "gm" or "player" runs the demo, never waiting for a page's config.
static var force_demo := ""

var backend: DelveBackend
var run := {}
var rooms := {}            # id -> room dict
var traps: Array = []
var layout: DelveLayout
var order_ids: Array = []  # every room id in order (from the mod: players do not get unexplored rooms)
var heroes: Array = []     # diving: {id, kind "pc"|"npc", name, look, hp, maxHp, ac, attack, heal, potions} (players get names and looks)
var party := {}            # the mod's /party answer
var foe_list: Array = []   # the Foes list (GM)
var plan := {}             # room id -> {from, kind}
var votes := {}            # room id -> [names]
var plan_key := ""
var fighters: Array = []   # during a fight: {look, hp, max} per hero
var custom := {}           # look number -> ImageTexture, for players' own pictures
var custom_heroes: Array = []
var sprites_left := 0.0
var look_grid: GridContainer
var at_room := ""
var party_pos := Vector2.ZERO
var busy := false
var map_mode := false
var resting := 0.0
var t := 0.0
var poll_left := 1.0
var last_log := 0
var last_fx := ""
var foes: Array = []       # {look, pos, hp, max, down, flash}
var floats: Array = []     # {text, pos, color, life}
var ready_done := false
var hover_room := ""
var publish_left := 0.5
var demo_scene := ""  # demo only, for pictures: ?demo&scene=fight|rest|map|trap|board|door|spells|dying|check

var cam: Camera2D
var view: MapView
var hud: CanvasLayer
var top_label: Label
var lights_box: HBoxContainer
var clock_label: Label
var log_label: Label
var log_panel: PanelContainer
var legend: PanelContainer
var group_gaps: Array = []
var plate_cache := {}
var toast_label: Label
var toast_left := 0.0
var buttons := {}
var card: PanelContainer
var tip: PanelContainer
var tip_label: Label
var center_label: Label
var strip: Control
var picker: PanelContainer
var pad: GridContainer
var board: DelveBoard
var fight_poll := 0.0
var fight_busy := false


class MapView extends Node2D:
	var game

	func _draw() -> void:
		game.draw_map(self)


## The map's key: what each icon on a room means.
class Legend extends Control:
	var game
	const ROWS := [["party", W.LEGEND_PARTY], ["cleared", W.LEGEND_CLEARED], ["unknown", W.LEGEND_UNKNOWN], ["locked", W.LEGEND_LOCKED], ["stuck", W.LEGEND_STUCK], ["secret", W.LEGEND_SECRET], ["foes", W.LEGEND_FOES], ["trap", W.LEGEND_TRAP], ["restocked", W.LEGEND_RESTOCKED]]

	const GM_ONLY := ["unknown", "secret", "foes"]

	func rows() -> Array:
		return ROWS if game == null or game.backend.role == "gm" else ROWS.filter(func(r): return not GM_ONLY.has(r[0]))

	func _ready() -> void:
		custom_minimum_size = Vector2(112, rows().size() * 11 + 12)
		mouse_filter = Control.MOUSE_FILTER_IGNORE

	func _draw() -> void:
		draw_string(FONT, Vector2(0, 7), W.LEGEND_TITLE, HORIZONTAL_ALIGNMENT_LEFT, -1, 8, ACCENT)
		var list := rows()
		for i in range(list.size()):
			var y := 12.0 + i * 11.0
			game.draw_mark(self, Rect2(Vector2(1, y), Vector2(8, 8)), list[i][0])
			draw_string(FONT, Vector2(14, y + 7), str(list[i][1]), HORIZONTAL_ALIGNMENT_LEFT, -1, 8, INK)


class PartyStrip extends Control:
	var game

	func _draw() -> void:
		game.draw_strip(self)


func _ready() -> void:
	RenderingServer.set_default_clear_color(Color(0.05, 0.04, 0.07))
	backend = DelveBackend.new()
	add_child(backend)
	backend.failed.connect(func(why): toast(W.ERR % why.to_upper(), BAD))
	view = MapView.new()
	view.game = self
	add_child(view)
	cam = Camera2D.new()
	cam.position_smoothing_enabled = true
	cam.position_smoothing_speed = 6.0
	add_child(cam)
	_build_hud()
	center(W.LOADING)
	await _connect()
	await _load_all()
	ready_done = true
	if backend.is_demo() and demo_scene != "":
		_play_scene(demo_scene)


## Demo pictures: set up a moment of play without clicks.
func _play_scene(name: String) -> void:
	await get_tree().create_timer(0.6).timeout
	match name:
		"fight":
			busy = true
			for i in range(20):
				var list: Array = []
				for k in range(4):
					list.append(foe_list[i % foe_list.size()])
				_spawn_foes(list.map(func(f): return int(f.look)))
				await play_fight(DelveBattle.fight(heroes, list, party.get("stashPotions", []), 11 + i))
			busy = false
		"rest":
			do_rest()
		"map":
			_toggle_map(true)
		"trap":
			walk_to("drm_2")
		"board":
			backend.demo.init = {"acc_a": 15, "acc_j": 9, "acc_t": 12, "npc-brin": 7}
			var wolf: Dictionary = foe_list.filter(func(f): return str(f.name) == "Wolf")[0]
			var sk: Dictionary = foe_list.filter(func(f): return str(f.name) == "Crypt skeleton")[0]
			fight_text = "A wolf and two skeletons"
			await turn_fight(fight_text, [wolf, sk, sk])
		"check":
			# 0.8, the player view: one foe hurt, one bloodied, one whose hit points a health check showed
			backend.demo.init = {"acc_j": 20, "acc_t": 15, "acc_a": 12, "npc-brin": 7}
			var three: Array = backend.demo.FOES.filter(func(f): return str(f.name) in ["Wolf", "Crypt skeleton", "Giant rat"])
			backend.demo.role = "gm"
			backend.demo.handle("POST", "/codemods/delve-game/fight/" + str(run.id), {"foes": three, "ai": true})
			backend.demo.role = "player"
			for i in range(three.size()):
				var fu: Dictionary = backend.demo._unit("f-%d" % i)
				fu.hp = int(ceil(float(fu.max) * [0.9, 0.5, 0.7][i]))
				fu["known"] = i == 2
			await _poll_fight()
			board.pick = "insight"
			board._build_bar()
		"door":
			open_door("drm_4")
		"spells", "dying", "mana":
			# 0.5: Tomas is down and dying, the foes have conditions, Jessamine has her sheet's spells
			# (0.6, "mana": a world that casts with mana instead of spell slots)
			if name == "mana":
				var jj: Dictionary = backend.demo.heroes.acc_j
				jj.slots = {}
				jj.mana = {"now": 14, "max": 20, "top": 2, "costs": [0, 2, 3, 5, 6, 7, 9, 11, 13, 15], "over": false}
				for sp in jj.spells:
					sp["mana"] = 2 if int(sp.level) == 1 else 3
			backend.demo.heroes.acc_t.hp = 0
			backend.demo.init = {"acc_j": 20, "acc_t": 15, "acc_a": 12, "npc-brin": 7}
			_apply_party(await backend.party(str(run.id)))
			var wolf2: Dictionary = foe_list.filter(func(f): return str(f.name) == "Wolf")[0]
			var sk2: Dictionary = foe_list.filter(func(f): return str(f.name) == "Crypt skeleton")[0]
			fight_text = "A wolf and two skeletons"
			turn_fight(fight_text, [wolf2, sk2, sk2])
			await get_tree().create_timer(0.8).timeout
			await fight_cond("f-0", "prone", false)
			await fight_cond("f-1", "paralyzed", false)
			backend.demo._unit("h-acc_t").ds = {"s": 1, "f": 1}
			if name == "dying":
				var anselm: Dictionary = board.unit("h-acc_a")
				board._pick_spell(board.current(), "bless")
				await board.click_cell(Vector2i(int(anselm.x), int(anselm.y)))
			else:
				await _poll_fight()
				board.spell_mode = true
				board._pick_spell(board.current(), "shatter")


# --- connecting ------------------------------------------------------------------------------------------------

func _connect() -> void:
	if force_demo != "":
		backend.use_demo(force_demo == "gm")
		return
	var args := {}
	for a in OS.get_cmdline_user_args():
		var kv := a.trim_prefix("--").split("=", true, 1)
		args[kv[0]] = kv[1] if kv.size() > 1 else "1"
	if args.has("api"):
		backend.configure({"api": args.api, "token": args.get("token", ""), "role": args.get("role", "gm"), "run": args.get("run", "")})
		return
	if OS.has_feature("web"):
		# no eval: the game page's CSP has no 'unsafe-eval'
		var win := JavaScriptBridge.get_interface("window")
		var json := JavaScriptBridge.get_interface("JSON")
		var search := str(win.location.search)
		var demo_url := search.contains("demo")
		if not demo_url:
			# the page that holds the game hands over the config by postMessage (export_presets.cfg head_include)
			for i in range(60):
				var cfg_obj = win.delveGameConfig
				if cfg_obj != null:
					var parsed: Variant = JSON.parse_string(str(json.stringify(cfg_obj)))
					if parsed is Dictionary:
						backend.configure(parsed)
						return
				await get_tree().create_timer(0.1).timeout
		backend.use_demo(not search.contains("demo=player"))
		var m := RegEx.create_from_string("scene=(\\w+)").search(search)
		if m:
			demo_scene = m.get_string(1)
		return
	backend.use_demo(not args.has("player"))


func _load_all() -> void:
	await _load_sprites()
	if backend.role == "gm":
		var f := await backend.foes()
		foe_list = f.get("foes", [])
	await refresh(true)


## Players' own pictures (16 x 16 PNGs the Game Master approved), as textures by look number.
func _load_sprites() -> void:
	var r := await backend.sprites()
	for x in r.get("sprites", []):
		var look := int(x.look)
		if custom.has(look):
			continue
		var img := Image.new()
		if img.load_png_from_buffer(Marshalls.base64_to_raw(str(x.png))) == OK:
			custom[look] = ImageTexture.create_from_image(img)
			if str(x.kind) == "hero":
				custom_heroes.append(look)


## Draw a hero's (looks.png) or foe's (foes.png) look, or a player's own picture.
func _draw_look(ci: CanvasItem, rect: Rect2, look: int, foe: bool, col := Color.WHITE) -> void:
	if look >= CUSTOM:
		if custom.has(look):
			ci.draw_texture_rect(custom[look], rect, false, col)
			return
		look = look % (20 if foe else LOOK_COUNT)
	ci.draw_texture_rect_region(FOES_TEX if foe else LOOKS_TEX, rect, _look_src(look), col)


## The party from the mod: who is diving (players and companions) with their looks, and for the Game Master their
## fight stats from sheets and packs.
func _apply_party(p: Dictionary) -> void:
	if p.has("error") or not p.has("heroes"):
		return
	party = p
	heroes = (p.heroes as Array).filter(func(h): return h.get("diving", true)).slice(0, 8)
	strip.queue_redraw()


## Fetch the run and where the party stands; walks the party if someone else moved it.
func refresh(first := false) -> void:
	var r := {}
	if backend.run_id != "":
		r = await backend.run_of(backend.run_id)
	else:
		var all := await backend.runs()
		for x in all.get("runs", []):
			if x.get("status", "") == "running":
				r = x
				break
	if r.is_empty() or r.has("error"):
		run = {}
		center(W.NO_RUN + ("\n" + W.NO_RUN_GM if backend.role == "gm" else ""))
		_update_hud()
		return
	var st := await backend.state_of(str(r.id))
	if Time.get_ticks_msec() / 1000.0 > sprites_left:
		sprites_left = Time.get_ticks_msec() / 1000.0 + 30.0
		await _load_sprites()
	_apply_party(await backend.party(str(r.id)))
	plan = st.get("rooms", {}) if st.get("rooms", {}) is Dictionary else {}
	votes = st.get("votes", {}) if st.get("votes", {}) is Dictionary else {}
	_apply_run(r, st)
	var target := str(st.get("atRoom", ""))
	if not rooms.has(target) and not order_ids.has(target):
		target = _default_room()
		if backend.role == "gm" and target != "":
			backend.set_at(str(run.id), target)
	if first or at_room == "" or not layout.rects.has(at_room):
		at_room = target
		party_pos = _px(layout.center_of(at_room))
		cam.position = party_pos
		cam.reset_smoothing()
	elif target != at_room and not busy:
		await _walk_path(layout.room_path(at_room, target), false)
	_replay_fx(st.get("fx", {}))
	if st.get("fighting", false) and not board.visible:
		_poll_fight()
	center(("" if not heroes.is_empty() else W.NOT_DIVING) if run.get("status", "") == "running" else W.OVER)
	_update_hud()


func _apply_run(r: Dictionary, st: Dictionary) -> void:
	run = r
	rooms.clear()
	for x in r.get("rooms", []):
		rooms[str(x.id)] = x
	traps = r.get("traps", [])
	var ids: Array = st.get("order", [])
	if ids.is_empty():
		for x in r.get("rooms", []):
			ids.append(str(x.id))
	var key := JSON.stringify(plan)
	if ids != order_ids or layout == null or key != plan_key:
		order_ids = ids
		plan_key = key
		var list: Array = []
		for id in ids:
			list.append({"id": id})
		layout = DelveLayout.build(list, str(r.id), plan)
	# toast the newest party lines (players hear what happens; the GM sees the result of each move anyway)
	var log: Array = r.get("log", [])
	var party_lines := log.filter(func(l): return l.get("party", false))
	if last_log > 0 and party_lines.size() > last_log and backend.role != "gm":
		toast(str(party_lines[party_lines.size() - 1].text).to_upper(), INK)
	last_log = party_lines.size()
	view.queue_redraw()


func _default_room() -> String:
	for id in order_ids:
		if rooms.has(id) and rooms[id].state != "unexplored":
			return id
	return order_ids[0] if not order_ids.is_empty() else ""


# --- the loop ------------------------------------------------------------------------------------------------------

func _process(delta: float) -> void:
	t += delta
	if toast_left > 0.0:
		toast_left -= delta
		toast_label.modulate.a = clampf(toast_left, 0.0, 1.0)
	if resting > 0.0:
		resting -= delta
	for f in floats:
		f.life -= delta
		f.pos.y -= delta * 14.0
	floats = floats.filter(func(f): return f.life > 0.0)
	for f in foes:
		f.flash = max(0.0, f.flash - delta * 4.0)
	if not map_mode:
		cam.position = party_pos
	if ready_done and not busy and not run.is_empty():
		poll_left -= delta
		if poll_left <= 0.0:
			poll_left = POLL_GM if backend.role == "gm" else POLL_PLAYER
			refresh()
	if board != null and board.visible and not fight_busy:
		fight_poll -= delta
		if fight_poll <= 0.0:
			fight_poll = 0.8
			_poll_fight()
	view.queue_redraw()
	publish_left -= delta
	if publish_left <= 0.0:
		publish_left = 0.5
		_publish()


## For the page around the game and its tests: where each room is on screen (0..1 of the canvas), the party's room
## and whether the game is busy, on window.delveGameView. Nothing secret: only rooms this viewer may see.
func _publish() -> void:
	if not OS.has_feature("web") or layout == null:
		return
	var xf := get_viewport().get_canvas_transform()
	var size := get_viewport_rect().size
	var out := {"at": at_room, "busy": busy, "card": card.visible, "turns": int(run.get("turns", 0)), "rooms": {}}
	for id in layout.order:
		if _visible_room(id):
			var p: Vector2 = xf * _px(layout.center_of(id))
			out.rooms[id] = [p.x / size.x, p.y / size.y]
	if card.visible and card.get_child_count() > 0:
		var box := card.get_child(card.get_child_count() - 1)
		var row := box.get_child(box.get_child_count() - 1)
		out["cardButtons"] = row.get_children().map(func(b): var c: Vector2 = b.get_global_rect().get_center(); return [c.x / size.x, c.y / size.y])
	for k in buttons.keys():
		if buttons[k].visible:
			var bc: Vector2 = buttons[k].get_global_rect().get_center()
			out[k] = [bc.x / size.x, bc.y / size.y]
	JavaScriptBridge.get_interface("window").delveGameView = JSON.stringify(out)


func _unhandled_input(event: InputEvent) -> void:
	if layout == null or run.is_empty():
		return
	if event is InputEventMouseMotion:
		var c := _cell_at(get_global_mouse_position())
		var id := str(layout.cell_room.get(c, ""))
		if id != "" and not _visible_room(id):
			id = ""
		hover_room = id
		_show_tip(event.position)
	elif event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		if busy or card.visible or picker.visible or run.get("status", "") != "running":
			return
		var c2 := _cell_at(get_global_mouse_position())
		if backend.role != "gm":
			vote_at(c2)
			return
		var target := str(layout.cell_room.get(c2, ""))
		if target != "" and target != at_room:
			walk_to(target)
	elif event is InputEventMouseButton and event.pressed and event.button_index in [MOUSE_BUTTON_WHEEL_UP, MOUSE_BUTTON_WHEEL_DOWN]:
		_toggle_map(event.button_index == MOUSE_BUTTON_WHEEL_DOWN)
	elif event is InputEventKey and event.pressed and not event.echo:
		var dir: Vector2i = KEY_DIRS.get(event.keycode, Vector2i.ZERO)
		if dir != Vector2i.ZERO:
			get_viewport().set_input_as_handled()
			step(dir)


## Arrow keys, WASD and the on-screen arrows: the room through the door that way. The Game Master walks the party
## there; a player votes for it.
func step(dir: Vector2i) -> void:
	if busy or card.visible or picker.visible or run.get("status", "") != "running" or at_room == "":
		return
	var target := neighbour(dir)
	if target == "":
		toast(W.NO_DOOR, MUTED)
		return
	if backend.role == "gm":
		walk_to(target)
	else:
		await vote_room(target)


## The linked room whose centre lies most nearly in that direction from the party's room ("" when none does).
func neighbour(dir: Vector2i) -> String:
	if layout == null or not layout.links.has(at_room):
		return ""
	var from := Vector2(layout.center_of(at_room))
	var want := Vector2(dir).normalized()
	var best := ""
	var best_dot := 0.35
	for id in layout.links[at_room]:
		if backend.role != "gm" and not _visible_room(id) and not _door_seen(id):
			continue
		var d := (Vector2(layout.center_of(id)) - from).normalized()
		var dot := d.dot(want)
		if dot > best_dot:
			best_dot = dot
			best = id
	return best


## A player may vote for an unexplored room next to one the party has been in (they see its door).
func _door_seen(id: String) -> bool:
	return layout.links.get(id, []).has(at_room) and not _hidden(id)


## The Game Master sends the party to a room: one Delve turn and an "enter" per room on the way. Stops early when
## something comes or a trap needs a call.
func walk_to(target: String) -> void:
	var path := layout.room_path(at_room, target)
	if path.size() < 2:
		toast(W.NO_PATH, BAD)
		return
	busy = true
	_set_buttons()
	for i in range(1, path.size()):
		var next: String = path[i]
		if is_locked(next) and not await open_door(next):
			break
		await _walk_path([at_room, next], true)
		var stop := await _arrive(next)
		if stop:
			break
	busy = false
	_set_buttons()


func _walk_path(path: Array, _driven: bool) -> void:
	if path.size() < 2:
		return
	for i in range(1, path.size()):
		for c in layout.walk_cells(path[i - 1], path[i]):
			var tw := create_tween()
			tw.tween_property(self, "party_pos", _px(c), STEP_TIME)
			await tw.finished
		at_room = path[i]


## The party is in a new room: time passes, the room is entered, and what happens is shown. True: stop walking.
func _arrive(id: String) -> bool:
	var rid := str(run.id)
	var tr := await backend.turn(rid, "explore", "")
	if tr.has("error"):
		return true
	var en := await backend.enter(rid, id)
	await backend.set_at(rid, id)
	if en.has("run"):
		_apply_run(en.run, {"order": order_ids})
	elif tr.has("run"):
		_apply_run(tr.run, {"order": order_ids})
	_update_hud()
	var rm: Dictionary = rooms.get(id, {})
	toast(str(rm.get("name", "")).to_upper(), INK)
	var stop := await _after_turn(tr.get("rolls", []))
	if en.get("restocked", null) != null:
		toast(W.RESTOCKED % str(en.restocked).to_upper(), BAD)
		await encounter(str(en.restocked), str(plan.get(id, {}).get("foes", "")) == "")
		stop = true
	for trap in _hidden_traps(id):
		stop = true
		var pick := await ask_many(W.TRAP_TITLE % str(trap.name).to_upper(), "%s\n%s  %s" % [str(trap.get("trigger", "")), str(trap.get("check", "")), str(trap.get("effect", ""))], [W.TRAP_QUICK, W.TRAP_SPOTTED, W.TRAP_SPRING], [W.TRAP_TIP_QUICK, W.TRAP_TIP_SPOTTED, W.TRAP_TIP_SPRING])
		if pick == 0:
			await trap_quick(trap)
		elif pick == 2:
			var sp := await backend.spring(rid, str(trap.id))
			_shake()
			toast(W.TRAP_SPRUNG % str(trap.name).to_upper(), BAD)
			if sp.has("run"):
				_apply_run(sp.run, {"order": order_ids})
		elif pick == 1:
			var fd := await backend.found(rid, str(trap.id))
			if fd.has("id"):
				_apply_run(fd, {"order": order_ids})
	# 0.7: foes the plan puts in the room (a template's guards, the big fight) wait there until the room is cleared
	var here := str(plan.get(id, {}).get("foes", ""))
	if here != "" and str(rooms.get(id, {}).get("state", "")) != "cleared" and not heroes.is_empty():
		stop = true
		toast(W.ROOM_FOES % [str(rm.get("name", "")).to_upper(), here.to_upper()], BAD)
		await encounter(here, true)
	_update_hud()
	return stop


## Show what a turn's encounter checks rolled; true when something came (the walk stops).
func _after_turn(rolls: Array) -> bool:
	var came := false
	for r in rolls:
		if r.result == "sign":
			toast(W.SIGN % str(r.text).to_upper(), MUTED)
		elif r.result == "encounter":
			came = true
			await encounter(str(r.text))
	for l in run.get("lights", []):
		if l.lit and int(l.turnsLeft) == 1 and LIGHT_RADIUS.has(l.kind) and l.kind != "everburning":
			toast(W.LIGHT_LOW % str(l.label).to_upper(), ACCENT)
	return came


func _hidden_traps(room_id: String) -> Array:
	return traps.filter(func(x): return str(x.get("roomId", "")) == room_id and not x.found and not x.sprung)


## The foes an encounter's text brings: the Foes list's match (or a foe scaled to the level), as many as the text rolls.
func foes_for(text: String, seed_value: int) -> Array:
	var rng := RandomNumberGenerator.new()
	rng.seed = seed_value
	# 0.7: a mixed group ("1 ogre and 2 orcs and 6 goblins"): each part its own count and foe
	# (only when every part starts with a number or dice: "a wolf, lean and hungry" is one foe)
	var parts := Array(text.replace(", ", " and ").split(" and ", false))
	var counted := RegEx.create_from_string("^\\s*\\d")
	if parts.size() > 1 and parts.all(func(p): return counted.search(str(p)) != null):
		var mixed: Array = []
		for part in parts:
			var pf := DelveBattle.match_foe(str(part), foe_list)
			if pf.is_empty():
				pf = DelveBattle.generic_foe(str(part), int(run.get("depth", 1)))
			for i in range(DelveBattle.foe_count(str(part), rng)):
				if mixed.size() < DelveBattle.MAX_FOES:
					mixed.append(pf)
		if not mixed.is_empty():
			return mixed
	var n := DelveBattle.foe_count(text, rng)
	var f := DelveBattle.match_foe(text, foe_list)
	if f.is_empty():
		f = DelveBattle.generic_foe(text, int(run.get("depth", 1)))
	var out: Array = []
	for i in range(n):
		out.append(f)
	return out


## Something comes: the Game Master picks a quick fight here or the real thing at the table.
## own: the room's own foes. Beating something that wandered in does not clear a room whose own foes still wait.
func encounter(text: String, own := false) -> void:
	fight_clears = own or str(plan.get(at_room, {}).get("foes", "")) == ""
	var seed_value := DelveLayout.hash_int(text + str(run.get("turns", 0)) + at_room)
	var list := foes_for(text, seed_value)
	_spawn_foes(list.map(func(f): return int(f.look)))
	var named := str(list[0].get("name", "?"))
	var body := text + ("\n" + W.FOE_NAMES % [list.size(), named.to_upper()] if named != "?" else "")
	var pick := await ask_many(W.ENC_TITLE, body, [W.ENC_TURNS, W.ENC_QUICK, W.ENC_TABLE], [W.ENC_TIP_TURNS, W.ENC_TIP_QUICK, W.ENC_TIP_TABLE])
	if pick == 0 and not heroes.is_empty():
		foes.clear()
		await turn_fight(text, list)
		return
	if pick != 1 or heroes.is_empty():
		foes.clear()
		return
	var res := DelveBattle.fight(heroes, list, party.get("stashPotions", []), seed_value)
	# players' games replay exactly these blows (numbers only: no names, no encounter text)
	var fx := {"id": str(seed_value) + ":" + str(run.get("turns", 0)), "kind": "fight", "room": at_room, "win": res.win, "rounds": res.rounds,
		"heroes": range(heroes.size()).map(func(i): return {"id": str(heroes[i].id), "look": int(heroes[i].look), "hp": int(res.hero_start[i]), "maxHp": int(heroes[i].get("maxHp", 10))}),
		"foes": range(list.size()).map(func(i): return {"look": int(list[i].look), "hp": int(res.foe_hp[i])}), "blows": res.blows}
	backend.set_fx(str(run.id), at_room, fx)
	last_fx = fx.id
	await play_fight(res)
	var rm: Dictionary = rooms.get(at_room, {})
	var lost := 0
	for i in range(heroes.size()):
		lost += max(0, int(res.hero_start[i]) - int(res.hero_end[i]))
	var how: String = W.QUICK_WIN % [res.rounds, lost] if res.win else W.QUICK_LOSE
	var rid := str(run.id)
	if res.win and fight_clears:
		await backend.set_room(rid, at_room, "cleared")
	toast(W.WON % res.rounds if res.win else W.DRIVEN, GOOD if res.win else BAD)
	await _offer_apply(res)
	var tr := await backend.turn(rid, "other", W.QUICK_NOTE % [str(rm.get("name", "a room")), text.substr(0, 120), how])
	if tr.has("run"):
		_apply_run(tr.run, {"order": order_ids})
	_update_hud()
	# a fight takes a turn too, and the die may roll again
	await _after_turn(tr.get("rolls", []))


## After a quick fight: the Game Master puts the hit points on the sheets and takes used potions out of the packs, or
## keeps it a note.
func _offer_apply(res: Dictionary) -> void:
	var lines: Array = []
	for i in range(heroes.size()):
		var d := int(res.hero_end[i]) - int(res.hero_start[i])
		if d != 0:
			lines.append(W.HP_CHANGE % [str(heroes[i].name).to_upper(), d])
	for u in res.used:
		lines.append(W.DRANK % [str(heroes[int(u.hero)].name).to_upper(), _item_name(str(u.itemId)).to_upper()])
	# 0.5: death saves, conditions and spell slots from a board fight
	var extra := _apply_extra(res)
	for i in extra.keys():
		var nm := str(heroes[int(i)].name).to_upper()
		var e: Dictionary = extra[i]
		if e.has("ds"):
			var ds: Dictionary = e.ds
			lines.append(W.DS_LINE_DEAD % nm if ds.get("dead", false) else (W.DS_LINE_STABLE % nm if ds.get("stable", false) else W.DS_LINE_DYING % [nm, int(ds.get("s", 0)), int(ds.get("f", 0))]))
		if not e.add.is_empty() or not e.remove.is_empty():
			var bits: Array = e.add.map(func(c): return "+" + str(W.COND_NAMES.get(c, c)).to_upper()) + e.remove.map(func(c): return "-" + str(W.COND_NAMES.get(c, c)).to_upper())
			lines.append(W.CONDS_LINE % [nm, " ".join(bits)])
		if e.slots > 0:
			lines.append(W.SLOTS_LINE % [nm, e.slots])
		if e.mana > 0:
			lines.append(W.MANA_LINE % [nm, e.mana])
	if lines.is_empty():
		return
	var pick := await ask(W.APPLY_TITLE, "\n".join(lines.slice(0, 8)), W.APPLY, W.NOTE_ONLY, W.TIP_APPLY, W.TIP_NOTE_ONLY)
	if pick != 0:
		return
	var npc_hp := {}
	for i in range(heroes.size()):
		var h: Dictionary = heroes[i]
		var d2 := int(res.hero_end[i]) - int(res.hero_start[i])
		if h.kind == "npc":
			npc_hp[str(h.id)] = int(res.hero_end[i])
		elif d2 < 0:
			await backend.vitals(str(h.id), {"damage": -d2, "note": W.QUICK_NOTE.get_slice(":", 0) % str(rooms.get(at_room, {}).get("name", ""))})
		elif d2 > 0:
			await backend.vitals(str(h.id), {"heal": d2, "note": W.QUICK_NOTE.get_slice(":", 0) % str(rooms.get(at_room, {}).get("name", ""))})
	if not npc_hp.is_empty():
		await backend.set_party(str(run.id), {"npcHp": npc_hp})
	for i in extra.keys():
		var e2: Dictionary = extra[i]
		if heroes[int(i)].kind == "pc" and (e2.slots > 0 or e2.mana > 0 or not e2.add.is_empty() or not e2.remove.is_empty()):
			await backend.apply_fight(str(heroes[int(i)].id), {"spent": e2.spent, "add": e2.add, "remove": e2.remove, "run": str(run.id), "fight": str(res.get("fight", "")), "note": W.QUICK_NOTE.get_slice(":", 0) % str(rooms.get(at_room, {}).get("name", ""))})
	var counts := {}
	for u in res.used:
		counts[str(u.itemId)] = int(counts.get(str(u.itemId), 0)) + 1
	for item in counts.keys():
		await backend.item_qty(item, max(0, _item_qty(item) - int(counts[item])), W.TIP_APPLY)
	_apply_party(await backend.party(str(run.id)))
	toast(W.APPLIED, GOOD)


## Per hero (by index): death saves when they ended down, conditions to put on or take off the sheet, slots spent.
func _apply_extra(res: Dictionary) -> Dictionary:
	var out := {}
	for i in range(heroes.size()):
		if i >= res.get("ds", []).size():
			break
		var e := {"add": [], "remove": [], "spent": res.spent[i], "slots": 0, "mana": 0}
		if res.ds[i] is Dictionary:
			e["ds"] = res.ds[i]
		var start: Array = res.conds_start[i]
		var end: Array = res.conds_end[i]
		e.add = end.filter(func(c): return not start.has(c))
		e.remove = start.filter(func(c): return not end.has(c))
		for k in e.spent.keys():
			if str(k) == "mana":
				e.mana += int(e.spent[k])
			else:
				e.slots += int(e.spent[k])
		if e.has("ds") or not e.add.is_empty() or not e.remove.is_empty() or e.slots > 0 or e.mana > 0:
			out[i] = e
	return out


func _item_name(item: String) -> String:
	for p in party.get("stashPotions", []):
		if str(p.itemId) == item:
			return str(p.name)
	for h in heroes:
		for p in h.get("potions", []):
			if str(p.itemId) == item:
				return str(p.name)
	return "?"


func _item_qty(item: String) -> int:
	for p in party.get("stashPotions", []):
		if str(p.itemId) == item:
			return int(p.qty)
	for h in heroes:
		for p in h.get("potions", []):
			if str(p.itemId) == item:
				return int(p.qty)
	return 1


func _replay_fx(fx: Variant) -> void:
	if not (fx is Dictionary) or fx.is_empty() or str(fx.get("id", "")) == last_fx:
		return
	var first := last_fx == ""
	last_fx = str(fx.id)
	if first or backend.role == "gm" or busy or not fx.has("blows"):
		return # do not replay a fight from before the game was opened
	_spawn_foes((fx.get("foes", []) as Array).map(func(f): return int(f.look)))
	var hs: Array = fx.get("heroes", [])
	var res := {"blows": fx.blows, "hero_start": hs.map(func(h): return int(h.get("hp", h.get("health", 4)))), "hero_max": hs.map(func(h): return int(h.get("maxHp", 4))),
		"hero_looks": hs.map(func(h): return int(h.look)), "foe_hp": (fx.get("foes", []) as Array).map(func(f): return int(f.get("hp", 4)))}
	busy = true
	await play_fight(res)
	busy = false


func _spawn_foes(looks: Array) -> void:
	foes.clear()
	var c := party_pos
	var n := looks.size()
	for i in range(n):
		var ang: float = -0.9 + 1.8 * (float(i) / max(n - 1, 1))
		foes.append({"look": int(looks[i]), "pos": c + Vector2(cos(ang), sin(ang)) * 34.0 + Vector2(6, 0), "down": false, "flash": 0.0})


func play_fight(res: Dictionary) -> void:
	for i in range(foes.size()):
		var mx: int = res.foe_hp[i] if i < res.foe_hp.size() else 1
		foes[i].hp = mx
		foes[i].max = mx
	fighters.clear()
	var starts: Array = res.get("hero_start", [])
	for i in range(starts.size()):
		var mxh: int = res.hero_max[i] if res.has("hero_max") else int(heroes[i].get("maxHp", 10)) if i < heroes.size() else 10
		var lk: int = res.hero_looks[i] if res.has("hero_looks") else int(heroes[i].look) if i < heroes.size() else 0
		fighters.append({"look": lk, "hp": int(starts[i]), "max": max(mxh, 1)})
	for b in res.blows:
		var from: int = b[0]
		var who: int = b[1]
		var target: int = b[2]
		var amt: int = b[3]
		var kind: int = b[4]
		if from == 0 and kind in [DelveBattle.HEAL, DelveBattle.POTION]:
			if target < fighters.size():
				# players get how another hero looks after it, not their hit points
				fighters[target].hp = int(b[5]) if b.size() > 5 else mini(int(fighters[target].hp) + amt, int(fighters[target].max))
			_float("+" + str(amt), party_pos + _hero_offset(target) + Vector2(0, -12), GOOD)
		elif from == 0:
			if target < foes.size():
				var f: Dictionary = foes[target]
				if kind == DelveBattle.MISS:
					_float("-", f.pos + Vector2(0, -10), MUTED)
				else:
					f.flash = 1.0
					# players get how hurt the foe looks after the blow (4 unhurt to 0 down), never its hit points
					f.hp = int(b[5]) if b.size() > 5 else max(0, int(f.hp) - amt)
					_float(str(amt) + ("!" if kind == DelveBattle.CRIT else ""), f.pos + Vector2(0, -10), ACCENT)
					if f.hp == 0:
						f.down = true
		else:
			if kind == DelveBattle.MISS:
				_float("-", party_pos + _hero_offset(target) + Vector2(0, -12), MUTED)
			else:
				if target < fighters.size():
					fighters[target].hp = int(b[5]) if b.size() > 5 else max(0, int(fighters[target].hp) - amt)
				_float(str(amt) + ("!" if kind == DelveBattle.CRIT else ""), party_pos + _hero_offset(target) + Vector2(0, -12), BAD)
				if kind == DelveBattle.CRIT:
					_shake()
		await get_tree().create_timer(0.16).timeout
	await get_tree().create_timer(0.4).timeout
	foes.clear()
	fighters.clear()


## A player clicks the map: a vote for the room there (or the room a corridor there leads to); again to take it back.
func vote_at(c: Vector2i) -> void:
	var target := str(layout.cell_room.get(c, ""))
	if target == "":
		for id in layout.corridor_ends(c):
			if id != at_room:
				target = id
	await vote_room(target)


func vote_room(target: String) -> void:
	if target == "" or target == at_room or _hidden(target):
		return
	var mine := _my_vote()
	var r := await backend.vote(str(run.id), "" if mine == target else target)
	if r.has("votes"):
		votes = r.votes
		var nm := str(rooms.get(target, {}).get("name", W.UNEXPLORED)).to_upper()
		toast(W.UNVOTED if mine == target else W.VOTED % nm, ACCENT)


func _my_name() -> String:
	for h in party.get("heroes", []):
		if h.get("mine", false):
			return str(h.name)
	return ""


func _my_vote() -> String:
	var nm := _my_name()
	for id in votes.keys():
		if nm != "" and (votes[id] as Array).has(nm):
			return id
	return ""


# --- buttons -------------------------------------------------------------------------------------------------------

func do_search() -> void:
	busy = true
	_set_buttons()
	var rid := str(run.id)
	var tr := await backend.turn(rid, "search", "")
	if tr.has("run"):
		_apply_run(tr.run, {"order": order_ids})
	var hidden := _hidden_traps(at_room)
	await _after_turn(tr.get("rolls", []))
	if hidden.is_empty():
		toast(W.NOTHING, MUTED)
	for trap in hidden:
		var pick := await ask(W.SEARCH_FOUND % str(trap.name).to_upper(), "%s\n%s" % [str(trap.get("trigger", "")), str(trap.get("check", ""))], W.SEARCH_YES, W.SEARCH_NO, "", "")
		if pick == 0:
			var fd := await backend.found(rid, str(trap.id))
			if fd.has("id"):
				_apply_run(fd, {"order": order_ids})
	# 0.7: a secret door out of this room: the party rolls Perception against its DC (the turn is already spent). In a
	# dungeon whose plan has any secret door the roll is asked in every room, so being asked gives nothing away.
	if plan.values().any(func(v): return str(v.get("door", "")) == "secret"):
		var doors := secret_doors_here()
		var id: String = str(doors[0]) if not doors.is_empty() else ""
		var r := await party_check(W.DOOR_SEARCH_Q, W.SECRET_PROMPT, "Perception", int(plan.get(id, {}).get("lock", 12)), "group", 30, true)
		if not r.cancelled and r.ok and id != "":
			toast(W.DOOR_FOUND % _hero_name(str(r.first)).to_upper(), GOOD)
			var st := await backend.set_map(rid, {id: {"open": true}})
			if st.has("rooms"):
				plan = st.rooms
		elif not r.cancelled:
			toast(W.NOT_FOUND, MUTED)
	busy = false
	_set_buttons()
	_update_hud()


## Rooms behind a secret door nobody has found, joined to the party's room.
func secret_doors_here() -> Array:
	if layout == null:
		return []
	return layout.links.get(at_room, []).filter(func(id): return str(plan.get(id, {}).get("door", "")) == "secret" and not plan.get(id, {}).get("open", false))


## Rooms next door where foes wait (the plan's), not cleared and not behind a door nobody has found.
func heard_here() -> Array:
	if layout == null:
		return []
	return layout.links.get(at_room, []).filter(func(id): return not secret_doors_here().has(id) and str(plan.get(id, {}).get("foes", "")) != "" and str(rooms.get(id, {}).get("state", "")) != "cleared")


## Listen at the doors (0.7): a turn passes; the party rolls Perception and on a success the Game Master hears what
## waits next door (foes the plan puts there). The players hear it from the Game Master.
func do_listen() -> void:
	busy = true
	_set_buttons()
	var rid := str(run.id)
	var r := await party_check(W.LISTEN_Q, W.LISTEN_PROMPT, "Perception", 12, "group", 30, true)
	if not r.cancelled:
		var tr := await backend.turn(rid, "other", W.LISTEN_NOTE)
		if tr.has("run"):
			_apply_run(tr.run, {"order": order_ids})
		var heard := heard_here()
		if r.ok and not heard.is_empty():
			var lines: Array = []
			for id in heard:
				lines.append(W.HEAR_LINE % [str(rooms.get(id, {}).get("name", W.UNEXPLORED)).to_upper(), str(plan[id].foes)])
			await ask(W.HEAR_TITLE, "\n".join(lines), W.OK, W.OK, "", "")
		else:
			toast(W.HEAR_NOTHING, MUTED)
		await _after_turn(tr.get("rolls", []))
	busy = false
	_set_buttons()
	_update_hud()


func do_rest() -> void:
	busy = true
	_set_buttons()
	resting = 3.0
	toast(W.RESTING, ACCENT)
	var tr := await backend.turn(str(run.id), "rest", "")
	await get_tree().create_timer(1.5).timeout
	if tr.has("run"):
		_apply_run(tr.run, {"order": order_ids})
	await _after_turn(tr.get("rolls", []))
	busy = false
	_set_buttons()
	_update_hud()


func do_torch() -> void:
	var r := await backend.light(str(run.id), "torch")
	if r.has("id"):
		_apply_run(r, {"order": order_ids})
	_update_hud()


## The Game Master puts something the party found into the party stash (Alexandria's inventory: items not on sheets).
func do_loot() -> void:
	for c in card.get_children():
		c.queue_free()
	var box := VBoxContainer.new()
	box.add_theme_constant_override("separation", 4)
	var tl := Label.new()
	tl.text = W.LOOT_TITLE
	tl.add_theme_color_override("font_color", ACCENT)
	tl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	box.add_child(tl)
	var line := LineEdit.new()
	line.max_length = 120
	line.custom_minimum_size = Vector2(200, 14)
	box.add_child(line)
	var row := HBoxContainer.new()
	row.alignment = BoxContainer.ALIGNMENT_CENTER
	row.add_theme_constant_override("separation", 6)
	var done := [false]
	var add := Button.new()
	add.text = W.LOOT_ADD
	add.pressed.connect(func():
		var nm := line.text.strip_edges()
		if nm == "":
			return
		line.text = ""
		var r := await backend.add_stash(nm, str(rooms.get(at_room, {}).get("name", "")))
		if r.has("id"):
			toast(W.LOOT_ADDED % nm.to_upper(), GOOD)
			_apply_party(await backend.party(str(run.id))))
	row.add_child(add)
	var close := Button.new()
	close.text = W.CLOSE
	close.pressed.connect(func(): done[0] = true)
	row.add_child(close)
	box.add_child(row)
	card.add_child(box)
	card.visible = true
	card.reset_size()
	line.grab_focus()
	while not done[0]:
		await get_tree().process_frame
	card.visible = false


func open_picker() -> void:
	# the 30 looks, then the players' own pictures the Game Master approved
	for c in look_grid.get_children():
		c.queue_free()
	for i in range(LOOK_COUNT) + custom_heroes:
		var tex: Texture2D
		if i >= CUSTOM:
			tex = custom[i]
		else:
			var at := AtlasTexture.new()
			at.atlas = LOOKS_TEX
			at.region = _look_src(i)
			tex = at
		var tb := Button.new()
		tb.icon = tex
		tb.expand_icon = true
		tb.custom_minimum_size = Vector2(20, 20)
		tb.pressed.connect(func(): pick_look(i))
		look_grid.add_child(tb)
	picker.visible = not picker.visible
	picker.reset_size()


## A player picks their look (one of 30); everyone sees it on the next refresh.
func pick_look(i: int) -> void:
	picker.visible = false
	var r := await backend.set_look("me", i)
	if r.has("look"):
		_apply_party(await backend.party(str(run.id)))


func do_down() -> void:
	var r := await backend.set_depth(str(run.id), int(run.get("depth", 1)) + 1)
	if r.has("id"):
		_apply_run(r, {"order": order_ids})
		toast(W.LEVEL % int(run.depth), ACCENT)
	_update_hud()


func do_leave() -> void:
	var pick := await ask(W.TIP_LEAVE.to_upper() + "?", str(run.get("name", "")), W.LEAVE, "STAY", "", "")
	if pick == 0:
		var r := await backend.end_run(str(run.id))
		if r.has("id"):
			_apply_run(r, {"order": order_ids})
		center(W.OVER)
		_update_hud()


func _toggle_map(on: Variant = null) -> void:
	map_mode = (not map_mode) if on == null else bool(on)
	if map_mode and layout != null:
		var b := layout.bounds
		var size := Vector2(b.size) * TILE
		# the party strip takes the left side
		var vp := get_viewport_rect().size - Vector2(100, 40)
		var z := clampf(minf(vp.x / max(size.x, 1.0), vp.y / max(size.y, 1.0)), 0.4, 1.0)
		cam.zoom = Vector2(z, z)
		# a little lower than the middle: the room names sit above the rooms, under the top bar
		cam.position = (Vector2(b.position) + Vector2(b.size) / 2.0) * TILE - Vector2(48.0 / z, 14.0 / z)
	else:
		cam.zoom = Vector2.ONE
	view.queue_redraw()


# --- drawing -------------------------------------------------------------------------------------------------------

func _px(c: Vector2i) -> Vector2:
	return Vector2(c) * TILE + Vector2(TILE, TILE) / 2.0


func _cell_at(p: Vector2) -> Vector2i:
	return Vector2i(floori(p.x / TILE), floori(p.y / TILE))


func _src(tile: int) -> Rect2:
	return Rect2((tile % 12) * TILE, (tile / 12) * TILE, TILE, TILE)


## A look in looks.png or foes.png (10 to a row).
func _look_src(i: int) -> Rect2:
	return Rect2((i % 10) * TILE, (i / 10) * TILE, TILE, TILE)


func _visible_room(id: String) -> bool:
	if backend.role == "gm":
		return layout.rects.has(id)
	return rooms.has(id) and rooms[id].state != "unexplored" and not _hidden(id)


## A room behind a secret door nobody has found (players only: the Game Master always sees it).
func _hidden(id: String) -> bool:
	return plan.get(id, {}).get("hidden", false)


func _seen_cell(c: Vector2i, kind: int) -> bool:
	if kind == DelveLayout.FLOOR:
		return _visible_room(str(layout.cell_room.get(c, "")))
	if kind == DelveLayout.CORRIDOR or kind == DelveLayout.DOOR:
		if layout.corridor_ends(c).any(func(id): return _hidden(str(id))):
			return false
		for id in layout.corridor_ends(c):
			if _visible_room(id) and (backend.role == "gm" or rooms[id].state != "unexplored"):
				return true
		return false
	return false


func _light_radius() -> float:
	var best := 0.0
	for l in run.get("lights", []):
		if not l.lit:
			continue
		var r: float = LIGHT_RADIUS.get(str(l.kind), 4.0)
		if str(l.kind) != "everburning" and int(l.turnsLeft) <= 1:
			r *= 0.6
		best = maxf(best, r)
	return best


func draw_map(ci: CanvasItem) -> void:
	if layout == null or run.is_empty():
		return
	var radius := _light_radius()
	var flick := sin(t * 9.0) * 0.18 + sin(t * 23.0) * 0.08
	var pcell := party_pos / TILE - Vector2(0.5, 0.5)
	var gm := backend.role == "gm"
	for c in layout.cells.keys():
		var kind: int = layout.cells[c]
		var seen := false
		if kind == DelveLayout.WALL:
			for d in [Vector2i(0, 1), Vector2i(0, -1), Vector2i(1, 0), Vector2i(-1, 0), Vector2i(1, 1), Vector2i(-1, 1), Vector2i(1, -1), Vector2i(-1, -1)]:
				var k2: int = layout.cells.get(c + d, DelveLayout.VOID)
				if k2 != DelveLayout.WALL and k2 != DelveLayout.VOID and _seen_cell(c + d, k2):
					seen = true
					break
		else:
			seen = _seen_cell(c, kind)
		if not seen:
			continue
		var room_id := str(layout.cell_room.get(c, ""))
		var unexplored: bool = gm and room_id != "" and rooms.has(room_id) and rooms[room_id].state == "unexplored" and kind == DelveLayout.FLOOR
		var dist := pcell.distance_to(Vector2(c))
		var lit := 0.0
		if radius > 0.0:
			lit = clampf(1.15 - dist / (radius + flick), 0.0, 1.0)
		else:
			lit = clampf(1.0 - dist / 1.8, 0.0, 0.5)
		lit = snappedf(lit, 0.125)
		var b := maxf(lit, (0.2 if unexplored else 0.32) + (0.18 if map_mode else 0.0))
		var col := Color(b * 1.0, b * 0.9, b * 0.74) if lit > 0.0 else Color(b * 0.75, b * 0.8, b * 1.0)
		if unexplored:
			col = Color(b * 0.7, b * 0.75, b * 1.0)
		var at := Vector2(c) * TILE
		var dst := Rect2(at, Vector2(TILE, TILE))
		match kind:
			DelveLayout.FLOOR:
				var h := DelveLayout.hash_int("%d,%d" % [c.x, c.y])
				ci.draw_texture_rect_region(TEX, dst, _src(FLOOR_TILES[h % FLOOR_TILES.size()]), col)
			DelveLayout.CORRIDOR:
				ci.draw_texture_rect_region(TEX, dst, _src(CORRIDOR_TILE), col)
			DelveLayout.DOOR:
				ci.draw_texture_rect_region(TEX, dst, _src(CORRIDOR_TILE), col)
				var owner_id := str(layout.cell_room.get(c, ""))
				if rooms.has(owner_id) and rooms[owner_id].state == "unexplored":
					ci.draw_texture_rect_region(TEX, dst, _src(DOOR_TILE), col)
			DelveLayout.WALL:
				var below: int = layout.cells.get(c + Vector2i(0, 1), DelveLayout.VOID)
				if below != DelveLayout.WALL and below != DelveLayout.VOID:
					ci.draw_texture_rect_region(TEX, dst, _src(WALL_FACE), col)
				else:
					ci.draw_rect(dst, Color(0.07, 0.06, 0.09))
					# a thin lit rim where the wall meets the floor
					var rim := Color(col.r * 0.55, col.g * 0.5, col.b * 0.6)
					for d2 in [Vector2i(1, 0), Vector2i(-1, 0), Vector2i(0, -1)]:
						var k3: int = layout.cells.get(c + d2, DelveLayout.VOID)
						if k3 != DelveLayout.WALL and k3 != DelveLayout.VOID:
							var edge := Rect2(at + Vector2(TILE - 2, 0), Vector2(2, TILE)) if d2.x > 0 else (Rect2(at, Vector2(2, TILE)) if d2.x < 0 else Rect2(at, Vector2(TILE, 2)))
							ci.draw_rect(edge, rim)
	_draw_rooms(ci)
	_draw_party(ci)
	for f in foes:
		var fc := Color(1, 1, 1, 0.35 if f.down else 1.0).lerp(Color(3, 3, 3), f.flash)
		_draw_look(ci, Rect2(f.pos - Vector2(8, 8), Vector2(TILE, TILE)), int(f.look), true, fc)
		if not f.down and f.has("max"):
			_bar(ci, f.pos + Vector2(-6, -11), float(f.hp) / max(float(f.max), 1.0), BAD)
	for i in range(fighters.size()):
		_bar(ci, party_pos + _hero_offset(i) + Vector2(-6, -11), float(fighters[i].hp) / float(fighters[i].max), GOOD)
	for f in floats:
		ci.draw_string(FONT, f.pos - Vector2(6, 0), str(f.text), HORIZONTAL_ALIGNMENT_CENTER, 12, 8, Color(f.color, clampf(f.life, 0.0, 1.0)))


func _bar(ci: CanvasItem, at: Vector2, share: float, col: Color) -> void:
	ci.draw_rect(Rect2(at, Vector2(12, 2)), Color(0, 0, 0, 0.7))
	ci.draw_rect(Rect2(at, Vector2(12.0 * clampf(share, 0.0, 1.0), 2)), col)


func _draw_rooms(ci: CanvasItem) -> void:
	var gm := backend.role == "gm"
	for id in layout.order:
		if not _visible_room(id):
			continue
		var rect: Rect2i = layout.rects[id]
		var rm: Dictionary = rooms.get(id, {})
		var state := str(rm.get("state", "unexplored"))
		# a chest in cleared rooms, by the wall
		if state == "cleared" and (DelveLayout.hash_int(id) % 3) != 0:
			var cc := rect.position + Vector2i(rect.size.x - 1, 0)
			ci.draw_texture_rect_region(TEX, Rect2(Vector2(cc) * TILE, Vector2(TILE, TILE)), _src(CHEST), Color(0.85, 0.8, 0.7))
		# traps: found or sprung for everyone, hidden ones blink for the Game Master only
		var ti := 0
		for trap in traps:
			if str(trap.get("roomId", "")) != id:
				continue
			ti += 1
			var tc := rect.position + Vector2i((DelveLayout.hash_int(str(trap.id)) % max(rect.size.x - 2, 1)) + 1, (DelveLayout.hash_int(str(trap.id) + "y") % max(rect.size.y - 2, 1)) + 1)
			var tr := Rect2(Vector2(tc) * TILE, Vector2(TILE, TILE))
			if trap.sprung:
				ci.draw_texture_rect_region(TEX, tr, _src(TRAP_SEEN), Color(1.0, 0.45, 0.4))
			elif trap.found:
				ci.draw_texture_rect_region(TEX, tr, _src(TRAP_SEEN), Color(0.9, 0.85, 0.75))
			elif gm:
				ci.draw_rect(tr.grow(-2), Color(1, 0.3, 0.25, 0.35 + 0.3 * sin(t * 5.0)), false, 1.0)
		# the room's kind (from the Game Master's plan): a mark in the middle
		var kind := str(layout.kinds.get(id, "room"))
		if KIND_TILES.has(kind) and not (kind == "treasure" and state == "cleared"):
			var kc := rect.position + Vector2i(rect.size.x / 2, 1)
			ci.draw_texture_rect_region(TEX, Rect2(Vector2(kc) * TILE, Vector2(TILE, TILE)), _src(KIND_TILES[kind]), Color(0.9, 0.85, 0.75) if state != "unexplored" else Color(0.5, 0.5, 0.65))
		var label := str(rm.get("name", W.UNEXPLORED)).to_upper()
		var colr := INK
		match state:
			"cleared": colr = GOOD
			"restocked": colr = BAD
			"unexplored": colr = MUTED
		if id == hover_room:
			colr = ACCENT
			ci.draw_rect(Rect2(Vector2(rect.position) * TILE, Vector2(rect.size) * TILE), Color(ACCENT, 0.6), false, 1.0)
		# the name on a plate over the room's wall, cut to the room's width (the tip has it whole); on the
		# whole-dungeon map the names grow so they stay readable when zoomed out
		var fs := 8 if cam.zoom.x >= 0.99 else 8 * int(ceil(1.0 / cam.zoom.x))
		var room_px := Rect2(Vector2(rect.position) * TILE, Vector2(rect.size) * TILE)
		# a long name takes two lines, then is cut
		# measured once per name and size (drawing runs every frame)
		var key := "%s|%d|%d" % [label, rect.size.x, fs]
		if not plate_cache.has(key):
			var ls := wrap_text(label, room_px.size.x + 32, fs, 2)
			var w0 := 0.0
			for ln in ls:
				w0 = maxf(w0, FONT.get_string_size(ln, HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x)
			plate_cache[key] = [ls, w0]
		var lines: Array = plate_cache[key][0]
		var tw: float = plate_cache[key][1]
		var lh := fs + 1
		var plate := Rect2(Vector2(room_px.position.x + (room_px.size.x - tw) / 2 - 2, room_px.position.y - lh * lines.size() - 4), Vector2(tw + 4, lh * lines.size() + 2))
		ci.draw_rect(plate, Color(0.05, 0.04, 0.07, 0.85))
		ci.draw_rect(plate, Color(colr, 0.35), false, 1.0)
		for li in range(lines.size()):
			ci.draw_string(FONT, plate.position + Vector2(2, fs + li * lh), lines[li], HORIZONTAL_ALIGNMENT_CENTER, tw, fs, colr)
		# what is known about the room, as icons along its floor (the legend explains them)
		_draw_marks(ci, id, room_px, state, gm)
		_draw_votes(ci, id, Vector2(rect.position + Vector2i(rect.size.x / 2, rect.size.y)) * TILE + Vector2(0, 2), fs)
	# votes for rooms the players cannot see yet sit on the door that leads there
	if not gm:
		for id in votes.keys():
			if layout.rects.has(id) and not _visible_room(id):
				_draw_votes(ci, id, _door_of(id), 8)


## `text` cut with "..." to fit `width` pixels at size `fs`.
static func fit_text(text: String, width: float, fs: int) -> String:
	if FONT.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x <= width:
		return text
	var t2 := text
	while t2.length() > 1 and FONT.get_string_size(t2 + "..", HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x > width:
		t2 = t2.substr(0, t2.length() - 1)
	return t2.strip_edges() + ".."


## Words in up to `max_lines` lines of `width` pixels; the last one cut with ".." if it still runs over.
static func wrap_text(text: String, width: float, fs: int, max_lines: int) -> Array:
	var out: Array = []
	var cur := ""
	for word in text.split(" ", false):
		var next := word if cur == "" else cur + " " + word
		if cur != "" and FONT.get_string_size(next, HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x > width:
			out.append(cur)
			cur = word
		else:
			cur = next
	if cur != "":
		out.append(cur)
	if out.size() > max_lines:
		var rest := " ".join(out.slice(max_lines - 1))
		out = out.slice(0, max_lines - 1)
		out.append(rest)
	if not out.is_empty():
		out[out.size() - 1] = fit_text(out[out.size() - 1], width, fs)
	return out


## What a room shows: unexplored for the Game Master, locked, a found or sprung trap, votes are drawn elsewhere.
func room_marks(id: String, state: String, gm: bool) -> Array:
	var out: Array = []
	var door := str(plan.get(id, {}).get("door", ""))
	if is_locked(id):
		out.append("secret" if door == "secret" else ("stuck" if door == "stuck" else "locked"))
	# 0.7: foes waiting there (the Game Master's plan)
	if gm and str(plan.get(id, {}).get("foes", "")) != "" and state != "cleared":
		out.append("foes")
	for trap in traps:
		if str(trap.get("roomId", "")) == id and (trap.found or trap.sprung):
			out.append("trap")
			break
	if state == "unexplored" and gm:
		out.append("unknown")
	if state == "restocked":
		out.append("restocked")
	if state == "cleared":
		out.append("cleared")
	return out


func _draw_marks(ci: CanvasItem, id: String, room_px: Rect2, state: String, gm: bool) -> void:
	var marks := room_marks(id, state, gm)
	var x := room_px.position.x + 3
	var y := room_px.end.y - 11
	for m in marks:
		draw_mark(ci, Rect2(Vector2(x, y), Vector2(8, 8)), m)
		x += 10


## One small icon: drawn shapes, so they read the same at every zoom.
static func draw_mark(ci: CanvasItem, r: Rect2, m: String) -> void:
	ci.draw_rect(r.grow(1), Color(0.05, 0.04, 0.07, 0.85))
	var c := r.get_center()
	match m:
		"locked":
			ci.draw_rect(Rect2(c + Vector2(-3, -1), Vector2(6, 5)), ACCENT)
			ci.draw_arc(c + Vector2(0, -1), 2.2, PI, TAU, 6, ACCENT, 1.0)
		"trap":
			ci.draw_colored_polygon(PackedVector2Array([c + Vector2(0, -4), c + Vector2(4, 3), c + Vector2(-4, 3)]), BAD)
			ci.draw_rect(Rect2(c + Vector2(-0.5, -1.5), Vector2(1, 2.5)), Color(0.05, 0.04, 0.07))
		"unknown":
			ci.draw_string(FONT, r.position + Vector2(1, 8), "?", HORIZONTAL_ALIGNMENT_LEFT, -1, 8, MUTED)
		"restocked":
			ci.draw_circle(c, 3.0, BAD)
		"party":
			ci.draw_circle(c + Vector2(0, -1), 2.0, ACCENT)
			ci.draw_rect(Rect2(c + Vector2(-1, 1), Vector2(2, 3)), ACCENT)
		"cleared":
			ci.draw_polyline(PackedVector2Array([c + Vector2(-3, 0), c + Vector2(-1, 2), c + Vector2(3, -2)]), GOOD, 1.5)
		"secret":
			# an eye: only the Game Master sees these
			ci.draw_arc(c, 3.2, PI * 1.1, PI * 1.9, 6, Color(0.7, 0.6, 1.0), 1.0)
			ci.draw_arc(c, 3.2, PI * 0.1, PI * 0.9, 6, Color(0.7, 0.6, 1.0), 1.0)
			ci.draw_circle(c, 1.2, Color(0.7, 0.6, 1.0))
		"stuck":
			ci.draw_rect(Rect2(c + Vector2(-3, -3), Vector2(6, 6)), ACCENT, false, 1.0)
			ci.draw_line(c + Vector2(-3, 3), c + Vector2(3, -3), ACCENT, 1.0)
		"foes":
			ci.draw_line(c + Vector2(-3, -3), c + Vector2(3, 3), BAD, 1.5)
			ci.draw_line(c + Vector2(3, -3), c + Vector2(-3, 3), BAD, 1.5)


func _draw_votes(ci: CanvasItem, id: String, at: Vector2, fs: int) -> void:
	var n := (votes.get(id, []) as Array).size()
	if n == 0:
		return
	var text := W.VOTES % n
	var mine := _my_vote() == id
	ci.draw_rect(Rect2(at + Vector2(-34, -1), Vector2(68, fs + 3)), Color(0, 0, 0, 0.7))
	ci.draw_string(FONT, at + Vector2(-34, fs), text, HORIZONTAL_ALIGNMENT_CENTER, 68, fs, ACCENT if mine or backend.role == "gm" else INK)


## Where the corridor into a room meets it (for a room the viewer cannot see yet).
func _door_of(id: String) -> Vector2:
	for c in layout.cells.keys():
		if layout.cells[c] == DelveLayout.DOOR and str(layout.cell_room.get(c, "")) == id:
			return _px(c) + Vector2(0, 6)
	return _px(layout.center_of(id))


func _hero_offset(i: int) -> Vector2:
	var spots := [Vector2(-8, -6), Vector2(8, -6), Vector2(-8, 8), Vector2(8, 8), Vector2(0, -16), Vector2(0, 16), Vector2(-20, 1), Vector2(20, 1)]
	return spots[i % spots.size()]


func _draw_party(ci: CanvasItem) -> void:
	var radius := _light_radius()
	# the light itself: a soft warm glow under the party
	if radius > 0.0:
		for k in range(8):
			ci.draw_circle(party_pos, (radius * 0.25 + k * radius * 0.11) * TILE * (1.0 + sin(t * 9.0) * 0.02), Color(1.0, 0.68, 0.3, 0.018))
	if resting > 0.0:
		var fire := party_pos + Vector2(0, 2)
		for k in range(5):
			var p := fire + Vector2(sin(t * 7.0 + k) * 3.0, -fmod(t * 18.0 + k * 4.0, 14.0))
			ci.draw_circle(p, 2.5 - fmod(t * 18.0 + k * 4.0, 14.0) / 7.0, Color(1.0, 0.55 + 0.3 * sin(t * 11.0 + k), 0.15, 0.9))
		ci.draw_rect(Rect2(fire + Vector2(-5, 2), Vector2(10, 2)), Color(0.4, 0.25, 0.12))
	var walking := busy and foes.is_empty() and resting <= 0.0
	# while a fight replays, the party is the fight's (the same heroes, in the same order, as the Game Master's)
	if not fighters.is_empty() and backend.role != "gm":
		for i in range(fighters.size()):
			var fp := party_pos + _hero_offset(i)
			_draw_look(ci, Rect2(fp - Vector2(8, 8), Vector2(TILE, TILE)), int(fighters[i].look), false, Color(1, 1, 1, 0.35 if int(fighters[i].hp) <= 0 else 1.0))
		return
	for i in range(heroes.size()):
		var bob := -1.0 if walking and int(t * 8.0 + i) % 2 == 0 else 0.0
		var p := party_pos + _hero_offset(i) + Vector2(0, bob)
		var down := i < fighters.size() and int(fighters[i].hp) <= 0
		_draw_look(ci, Rect2(p - Vector2(8, 8), Vector2(TILE, TILE)), int(heroes[i].look), false, Color(1, 1, 1, 0.35 if down else 1.0))


## The party down the left side: each hero's look and name, and for the Game Master (and a player's own hero) the
## hit points from the sheet.
func draw_strip(ci: CanvasItem) -> void:
	if run.is_empty() or heroes.is_empty():
		return
	var w := STRIP_W
	var panel := Rect2(Vector2(-2, -2), Vector2(w + 4, heroes.size() * 18 + 3))
	ci.draw_rect(panel, Color(0.05, 0.04, 0.07, 0.88))
	ci.draw_rect(panel, Color(1, 1, 1, 0.1), false, 1.0)
	var y := 0.0
	for h in heroes:
		_draw_look(ci, Rect2(Vector2(0, y), Vector2(TILE, TILE)), int(h.look), false, Color(1, 1, 1, 0.45 if h.has("hp") and int(h.hp) <= 0 else 1.0))
		var nm := str(h.name).to_upper()
		var hp_w := 22.0 if h.has("hp") else 0.0
		ci.draw_string(FONT, Vector2(19, y + 7), fit_text(nm, w - 19 - hp_w, 8), HORIZONTAL_ALIGNMENT_LEFT, -1, 8, ACCENT if h.get("mine", false) else (MUTED if h.kind == "npc" else INK))
		if h.has("hp"):
			var share: float = float(h.hp) / max(float(h.get("maxHp", 1)), 1.0)
			ci.draw_string(FONT, Vector2(w - 22, y + 7), "%d" % int(h.hp), HORIZONTAL_ALIGNMENT_RIGHT, 22, 8, BAD if int(h.hp) <= 0 else MUTED)
			ci.draw_rect(Rect2(Vector2(19, y + 10), Vector2(w - 19, 3)), Color(0, 0, 0, 0.8))
			ci.draw_rect(Rect2(Vector2(19, y + 10), Vector2((w - 19) * clampf(share, 0.0, 1.0), 3)), GOOD if share > 0.5 else (ACCENT if share > 0.25 else BAD))
		y += 18.0


# --- HUD -----------------------------------------------------------------------------------------------------------

func _theme() -> Theme:
	var th := Theme.new()
	th.default_font = FONT
	th.default_font_size = 8
	th.set_color("font_color", "Label", INK)
	th.set_stylebox("panel", "PanelContainer", _flat(Color(0.07, 0.06, 0.09, 0.92), Color(1, 1, 1, 0.14), 3, 5))
	th.set_stylebox("normal", "Button", _flat(Color(1, 1, 1, 0.06), Color(1, 1, 1, 0.14), 2, 2))
	th.set_stylebox("hover", "Button", _flat(Color(1, 1, 1, 0.12), Color(ACCENT, 0.7), 2, 2))
	th.set_stylebox("pressed", "Button", _flat(Color(ACCENT, 0.2), ACCENT, 2, 2))
	th.set_stylebox("disabled", "Button", _flat(Color(0, 0, 0, 0), Color(1, 1, 1, 0.06), 2, 2))
	th.set_stylebox("focus", "Button", StyleBoxEmpty.new())
	th.set_color("font_color", "Button", INK)
	th.set_color("font_hover_color", "Button", ACCENT)
	th.set_color("font_disabled_color", "Button", Color(1, 1, 1, 0.3))
	th.set_stylebox("panel", "TooltipPanel", _flat(Color(0.07, 0.06, 0.09, 0.95), Color(1, 1, 1, 0.14), 2, 3))
	return th


static func _flat(fill: Color, border: Color, radius: int, margin: int) -> StyleBoxFlat:
	var s := StyleBoxFlat.new()
	s.bg_color = fill
	s.border_color = border
	s.set_border_width_all(1)
	s.set_corner_radius_all(radius)
	s.set_content_margin_all(margin)
	return s


func _build_hud() -> void:
	hud = CanvasLayer.new()
	add_child(hud)
	var root := Control.new()
	root.set_anchors_preset(Control.PRESET_FULL_RECT)
	root.mouse_filter = Control.MOUSE_FILTER_IGNORE
	root.theme = _theme()
	hud.add_child(root)
	var topbar := ColorRect.new()
	topbar.color = Color(0.05, 0.04, 0.07, 0.75)
	topbar.set_anchors_preset(Control.PRESET_TOP_WIDE)
	topbar.custom_minimum_size = Vector2(0, 15)
	topbar.mouse_filter = Control.MOUSE_FILTER_IGNORE
	root.add_child(topbar)
	top_label = Label.new()
	top_label.position = Vector2(4, 3)
	root.add_child(top_label)
	clock_label = Label.new()
	clock_label.position = Vector2(4, 3)
	clock_label.add_theme_color_override("font_color", ACCENT)
	root.add_child(clock_label)
	lights_box = HBoxContainer.new()
	lights_box.set_anchors_preset(Control.PRESET_TOP_RIGHT)
	lights_box.position = Vector2(-4, 2)
	lights_box.grow_horizontal = Control.GROW_DIRECTION_BEGIN
	lights_box.add_theme_constant_override("separation", 6)
	root.add_child(lights_box)
	# the buttons in groups: exploring, the party, the Game Master's own, then leaving on its own
	var bottom := HBoxContainer.new()
	bottom.set_anchors_preset(Control.PRESET_BOTTOM_LEFT)
	bottom.position = Vector2(4, -17)
	bottom.grow_vertical = Control.GROW_DIRECTION_BEGIN
	bottom.add_theme_constant_override("separation", 3)
	root.add_child(bottom)
	var groups := [
		[["search", W.SEARCH, W.TIP_SEARCH, do_search], ["listen", W.LISTEN, W.TIP_LISTEN, do_listen], ["disarm", W.DISARM, W.TIP_DISARM, do_disarm], ["rest", W.REST, W.TIP_REST, do_rest], ["torch", W.TORCH, W.TIP_TORCH, do_torch]],
		[["loot", W.LOOT, W.TIP_LOOT, do_loot], ["look", W.LOOK, W.TIP_LOOK, func(): open_picker()], ["map", W.MAP, W.TIP_MAP, func(): _toggle_map()], ["legend", W.LEGEND, W.TIP_LEGEND, func(): legend.visible = not legend.visible]],
		[["down", W.DOWN, W.TIP_DOWN, do_down], ["leave", W.LEAVE, W.TIP_LEAVE, do_leave]],
	]
	for gi in range(groups.size()):
		if gi > 0:
			var gap := ColorRect.new()
			gap.color = Color(1, 1, 1, 0.12)
			gap.custom_minimum_size = Vector2(1, 11)
			gap.size_flags_vertical = Control.SIZE_SHRINK_CENTER
			gap.mouse_filter = Control.MOUSE_FILTER_IGNORE
			bottom.add_child(gap)
			group_gaps.append(gap)
		for spec in groups[gi]:
			var b := Button.new()
			b.text = spec[1]
			b.tooltip_text = spec[2]
			b.custom_minimum_size = Vector2(0, 13)
			b.pressed.connect(spec[3])
			bottom.add_child(b)
			buttons[spec[0]] = b
	buttons.leave.add_theme_color_override("font_color", BAD)
	# the walking pad sits in the bottom right corner, over the log, out of the dungeon's way
	pad = GridContainer.new()
	pad.columns = 3
	pad.set_anchors_preset(Control.PRESET_BOTTOM_RIGHT)
	pad.position = Vector2(-46, -88)
	pad.grow_horizontal = Control.GROW_DIRECTION_BEGIN
	pad.modulate = Color(1, 1, 1, 0.75)
	pad.add_theme_constant_override("h_separation", 1)
	pad.add_theme_constant_override("v_separation", 1)
	for spec in [["", Vector2i.ZERO], ["up", Vector2i(0, -1)], ["", Vector2i.ZERO], ["left", Vector2i(-1, 0)], ["", Vector2i.ZERO], ["right", Vector2i(1, 0)], ["", Vector2i.ZERO], ["down", Vector2i(0, 1)], ["", Vector2i.ZERO]]:
		if spec[0] == "":
			var gap2 := Control.new()
			gap2.custom_minimum_size = Vector2(13, 13)
			gap2.mouse_filter = Control.MOUSE_FILTER_IGNORE
			pad.add_child(gap2)
			continue
		var pb := Button.new()
		pb.text = W.ARROWS[spec[0]]
		pb.tooltip_text = W.TIP_ARROW
		pb.custom_minimum_size = Vector2(13, 13)
		var dir: Vector2i = spec[1]
		pb.pressed.connect(func(): step(dir))
		pad.add_child(pb)
		buttons["go_" + spec[0]] = pb
	root.add_child(pad)
	# the log: the last few things that happened, in a panel
	log_panel = PanelContainer.new()
	log_panel.set_anchors_preset(Control.PRESET_BOTTOM_RIGHT)
	log_panel.position = Vector2(-4, -4)
	log_panel.grow_horizontal = Control.GROW_DIRECTION_BEGIN
	log_panel.grow_vertical = Control.GROW_DIRECTION_BEGIN
	log_panel.custom_minimum_size = Vector2(152, 0)
	log_panel.mouse_filter = Control.MOUSE_FILTER_IGNORE
	log_panel.modulate = Color(1, 1, 1, 0.85)
	root.add_child(log_panel)
	legend = PanelContainer.new()
	legend.set_anchors_preset(Control.PRESET_CENTER_RIGHT)
	legend.position = Vector2(-4, -50)
	legend.grow_horizontal = Control.GROW_DIRECTION_BEGIN
	legend.visible = false
	var lg := Legend.new()
	lg.game = self
	legend.add_child(lg)
	root.add_child(legend)
	log_label = Label.new()
	log_label.autowrap_mode = TextServer.AUTOWRAP_OFF
	log_panel.add_child(log_label)
	toast_label = Label.new()
	toast_label.set_anchors_preset(Control.PRESET_CENTER_TOP)
	toast_label.position = Vector2(0, 22)
	toast_label.grow_horizontal = Control.GROW_DIRECTION_BOTH
	toast_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	toast_label.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.9))
	toast_label.add_theme_constant_override("outline_size", 3)
	root.add_child(toast_label)
	center_label = Label.new()
	center_label.set_anchors_preset(Control.PRESET_CENTER)
	center_label.grow_horizontal = Control.GROW_DIRECTION_BOTH
	center_label.grow_vertical = Control.GROW_DIRECTION_BOTH
	center_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	center_label.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.9))
	center_label.add_theme_constant_override("outline_size", 3)
	root.add_child(center_label)
	card = PanelContainer.new()
	card.set_anchors_preset(Control.PRESET_CENTER)
	card.grow_horizontal = Control.GROW_DIRECTION_BOTH
	card.grow_vertical = Control.GROW_DIRECTION_BOTH
	card.custom_minimum_size = Vector2(230, 0)
	card.visible = false
	root.add_child(card)
	strip = PartyStrip.new()
	strip.game = self
	strip.position = Vector2(2, 17)
	strip.size = Vector2(STRIP_W, 160)
	strip.mouse_filter = Control.MOUSE_FILTER_IGNORE
	root.add_child(strip)
	picker = PanelContainer.new()
	picker.set_anchors_preset(Control.PRESET_CENTER)
	picker.grow_horizontal = Control.GROW_DIRECTION_BOTH
	picker.grow_vertical = Control.GROW_DIRECTION_BOTH
	picker.visible = false
	var pbox := VBoxContainer.new()
	var ptitle := Label.new()
	ptitle.text = W.LOOK_TITLE
	ptitle.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	ptitle.add_theme_color_override("font_color", ACCENT)
	pbox.add_child(ptitle)
	look_grid = GridContainer.new()
	look_grid.columns = 10
	look_grid.add_theme_constant_override("h_separation", 2)
	look_grid.add_theme_constant_override("v_separation", 2)
	pbox.add_child(look_grid)
	var pclose := Button.new()
	pclose.text = W.CLOSE
	pclose.pressed.connect(func(): picker.visible = false)
	pbox.add_child(pclose)
	picker.add_child(pbox)
	root.add_child(picker)
	board = DelveBoard.new()
	board.game = self
	board.set_anchors_preset(Control.PRESET_FULL_RECT)
	board.visible = false
	root.add_child(board)
	root.move_child(board, card.get_index())
	tip = PanelContainer.new()
	tip.visible = false
	tip.mouse_filter = Control.MOUSE_FILTER_IGNORE
	tip_label = Label.new()
	tip.add_child(tip_label)
	root.add_child(tip)


func center(text: String) -> void:
	center_label.text = text


func toast(text: String, color: Color) -> void:
	toast_label.text = text.substr(0, 90)
	toast_label.add_theme_color_override("font_color", color)
	toast_left = 3.0


func _float(text: String, pos: Vector2, color: Color) -> void:
	floats.append({"text": text, "pos": pos, "color": color, "life": 1.0})


func _shake() -> void:
	var tw := create_tween()
	for i in range(6):
		tw.tween_property(cam, "offset", Vector2(randf_range(-3, 3), randf_range(-3, 3)), 0.04)
	tw.tween_property(cam, "offset", Vector2.ZERO, 0.04)


func _show_tip(at: Vector2) -> void:
	if hover_room == "" or card.visible:
		tip.visible = false
		return
	var rm: Dictionary = rooms.get(hover_room, {})
	var lines := [str(rm.get("name", W.UNEXPLORED)).to_upper() + "  " + str(W.STATE.get(str(rm.get("state", "unexplored")), ""))]
	if backend.role == "gm":
		if str(rm.get("notes", "")) != "":
			lines.append(str(rm.notes))
		for trap in _hidden_traps(hover_room):
			lines.append("TRAP: " + str(trap.name))
		if hover_room != at_room and run.get("status", "") == "running":
			lines.append(W.TIP_ROOM_GM)
	elif hover_room != at_room and run.get("status", "") == "running":
		lines.append(W.TIP_ROOM_PLAYER)
	var who: Array = votes.get(hover_room, [])
	if not who.is_empty():
		lines.append(", ".join(who))
	tip_label.text = "\n".join(lines)
	tip.visible = true
	tip.reset_size()
	var vp := get_viewport_rect().size
	tip.position = Vector2(minf(at.x + 8, vp.x - tip.size.x - 2), minf(at.y + 10, vp.y - tip.size.y - 18))


func _set_buttons() -> void:
	var gm := backend.role == "gm"
	var running: bool = run.get("status", "") == "running"
	for k in buttons.keys():
		var b: Button = buttons[k]
		b.visible = (gm and k != "look" or k in ["torch", "map", "legend"] or k.begins_with("go_") or (not gm and k == "look")) and not run.is_empty()
		if board != null and board.visible:
			b.visible = false
			continue
		if k == "disarm":
			b.visible = b.visible and not _disarmable().is_empty()
		b.disabled = (busy or not running) and k != "map" and k != "legend"
	# a divider shows only when the group after it has a button showing
	var after := [["loot", "look", "map", "legend"], ["down", "leave"]]
	for i in range(group_gaps.size()):
		group_gaps[i].visible = (after[i] as Array).any(func(k): return buttons[k].visible)


func _update_hud() -> void:
	_set_buttons()
	for c in lights_box.get_children():
		c.queue_free()
	if run.is_empty():
		top_label.text = W.TITLE + ("  -  " + W.DEMO if backend.is_demo() else "")
		clock_label.text = ""
		log_label.text = ""
		log_panel.visible = false
		return
	var mins := int(run.get("minutes", 0))
	var bits := [str(run.get("name", "")).to_upper(), W.LEVEL % int(run.get("depth", 1))]
	top_label.text = "  ".join(bits)
	var clock := [W.TURNS % int(run.get("turns", 0)), W.CLOCK % [mins / 60, mins % 60]]
	if backend.role == "gm" and run.get("nextCheckIn", null) != null:
		clock.append(W.CHECK_IN % int(run.nextCheckIn))
	clock_label.text = "   ".join(clock)
	# the clock follows the name
	clock_label.position.x = 4 + FONT.get_string_size(top_label.text, HORIZONTAL_ALIGNMENT_LEFT, -1, 8).x + 14
	var any_lit := false
	for l in run.get("lights", []):
		var box := HBoxContainer.new()
		box.add_theme_constant_override("separation", 2)
		var flame := ColorRect.new()
		flame.custom_minimum_size = Vector2(3, 8)
		flame.color = ACCENT if l.lit else Color(0.3, 0.28, 0.3)
		box.add_child(flame)
		var lab := Label.new()
		var never := str(l.kind) == "everburning"
		# whose light, in a word ("Jessamine's torch" -> JESSAMINE); the tip has the whole label
		lab.text = fit_text(str(l.label).get_slice(" ", 0).trim_suffix("'s").trim_suffix("’s").to_upper(), 58, 8)
		lab.modulate = Color(1, 1, 1, 1.0 if l.lit else 0.4)
		box.add_child(lab)
		# a meter of the turns left (full = a fresh one of its kind)
		var left := int(l.turnsLeft)
		var mx := maxi(int(LIGHT_MAX.get(str(l.kind), 6)), left)
		var meter := ProgressBar.new()
		meter.show_percentage = false
		meter.custom_minimum_size = Vector2(22, 4)
		meter.size_flags_vertical = Control.SIZE_SHRINK_CENTER
		meter.max_value = 1.0 if never else float(mx)
		meter.value = 1.0 if never else float(left)
		var low: bool = l.lit and not never and left <= 1
		meter.add_theme_stylebox_override("background", _flat(Color(0, 0, 0, 0.7), Color(1, 1, 1, 0.15), 1, 0))
		meter.add_theme_stylebox_override("fill", _flat(BAD if low else (ACCENT if l.lit else Color(0.3, 0.28, 0.3)), Color(0, 0, 0, 0), 1, 0))
		box.add_child(meter)
		box.tooltip_text = "%s: %s" % [str(l.label), W.NEVER_OUT if never else W.TURNS_LEFT % left]
		lights_box.add_child(box)
		any_lit = any_lit or l.lit
	if not any_lit:
		var dark := Label.new()
		dark.text = W.DARK
		dark.add_theme_color_override("font_color", BAD)
		lights_box.add_child(dark)
	var log: Array = run.get("log", [])
	var shown: Array = []
	for i in range(log.size() - 1, -1, -1):
		if backend.role == "gm" or log[i].get("party", false):
			shown.push_front(fit_text(str(log[i].text), 146, 8))
		if shown.size() >= LOG_LINES:
			break
	log_label.text = "\n".join(shown)
	log_panel.visible = not shown.is_empty() and not (board != null and board.visible)


## A choice card with two buttons; gives 0 or 1.
func ask(title: String, body: String, a: String, b: String, tip_a: String, tip_b: String) -> int:
	return await ask_many(title, body, [a, b], [tip_a, tip_b])


## A choice card with a button per choice; gives the index picked.
func ask_many(title: String, body: String, labels: Array, tips: Array) -> int:
	var picked := card_open(title, body, labels, tips)
	while picked[0] < 0:
		await get_tree().process_frame
	card.visible = false
	return picked[0]


## Shows a card and gives back [picked]: -1 until a button is pressed (the caller may close it: card.visible = false).
func card_open(title: String, body: String, labels: Array, tips: Array) -> Array:
	for c in card.get_children():
		c.queue_free()
	var box := VBoxContainer.new()
	box.add_theme_constant_override("separation", 4)
	var tl := Label.new()
	tl.text = title
	tl.add_theme_color_override("font_color", ACCENT)
	tl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	box.add_child(tl)
	if body.strip_edges() != "":
		var bl := Label.new()
		bl.text = body.strip_edges()
		bl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		bl.custom_minimum_size = Vector2(220, 0)
		bl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
		box.add_child(bl)
	var row := HBoxContainer.new()
	row.alignment = BoxContainer.ALIGNMENT_CENTER
	row.add_theme_constant_override("separation", 6)
	var picked := [-1]
	for i in range(labels.size()):
		var btn := Button.new()
		btn.text = labels[i]
		btn.tooltip_text = tips[i] if i < tips.size() else ""
		btn.custom_minimum_size = Vector2(80 if labels.size() <= 2 else 60, 14)
		btn.pressed.connect(func(): picked[0] = i)
		row.add_child(btn)
	box.add_child(row)
	card.add_child(box)
	card.visible = true
	tip.visible = false
	card.reset_size()
	return picked


## Tests: press a card button by index.
func press_card(i: int) -> bool:
	if not card.visible or card.get_child_count() == 0:
		return false
	var box := card.get_child(card.get_child_count() - 1)
	var row := box.get_child(box.get_child_count() - 1)
	(row.get_child(i) as Button).pressed.emit()
	return true


# --- rolls through Alexandria's roll prompt (0.4) ------------------------------------------------------------------
# A check for the party: Alexandria's quick event pops the standard roll prompt (roll in the app or tap the dice rolled
# at the table, the sheet's bonus filled in) on each diving player's screen, with a timer. The Game Master's card waits;
# "Roll for them" rolls for whoever has not. Companions are rolled here.

var rng := RandomNumberGenerator.new()


func my_id() -> String:
	for h in party.get("heroes", []):
		if h.get("mine", false):
			return str(h.id)
	return ""


func _pcs() -> Array:
	return heroes.filter(func(h): return str(h.get("kind", "pc")) == "pc")


func _wait(sec: float) -> void:
	if backend.is_demo():
		await get_tree().process_frame
	else:
		await get_tree().create_timer(sec).timeout


## { results: { heroId: { total, ok, by } }, first: heroId | "", ok, cancelled }. first_only: the first to roll is the
## one who tries (a lock, a trap to disarm); late: what an unanswered roll counts as when time runs out, "computer"
## (rolled here, d20 + 2) or "fail" (a quick-time save not made in time).
func party_check(title: String, prompt: String, skill: String, dc: int, kind := "group", timer := 30, first_only := false, late := "computer") -> Dictionary:
	var out := {"results": {}, "first": "", "ok": false, "cancelled": false}
	var pcs := _pcs()
	var waiting := {}
	var ev_id := ""
	if not pcs.is_empty():
		var body := {"kind": kind, "title": title, "prompt": prompt, "skill": skill, "timerS": timer, "audience": pcs.map(func(h): return str(h.id))}
		if dc > 0:
			body["dc"] = dc
		var ev := await backend.quick_new(body)
		ev_id = str(ev.get("id", ""))
	if ev_id != "":
		var holder := card_open(title, W.WAITING_ROLLS % [pcs.size(), timer], [W.ROLL_FOR_THEM, W.CANCEL], [W.TIP_ROLL_FOR_THEM, W.TIP_CANCEL_ROLL])
		var end_at := Time.get_ticks_msec() + (timer + 2) * 1000
		var responses: Array = []
		while true:
			await _wait(1.0)
			var lst := await backend.quick_list()
			for e in lst.get("items", []):
				if e is Dictionary and str(e.get("id", "")) == ev_id:
					responses = e.get("responses", [])
			if responses.size() >= pcs.size() or (first_only and responses.size() >= 1):
				break
			if holder[0] >= 0 or Time.get_ticks_msec() > end_at:
				break
		card.visible = false
		if holder[0] == 1:
			await backend.quick_cancel(ev_id)
			out.cancelled = true
			return out
		await backend.quick_resolve(ev_id)
		for r in responses:
			if r.get("total", null) != null:
				out.results[str(r.account_id)] = {"total": int(r.total), "ok": dc <= 0 or int(r.total) >= dc, "by": "player"}
				if out.first == "":
					out.first = str(r.account_id)
		for h in pcs:
			if not out.results.has(str(h.id)):
				waiting[str(h.id)] = true
		var pressed: bool = holder[0] == 0
		for id in waiting.keys():
			if first_only and out.first != "":
				break
			if late == "fail" and not pressed:
				out.results[id] = {"total": 0, "ok": false, "by": "late"}
			else:
				var tot := rng.randi_range(1, 20) + 2
				out.results[id] = {"total": tot, "ok": dc <= 0 or tot >= dc, "by": "computer"}
				if out.first == "":
					out.first = id
	# companions roll here (d20 + 1); with no players, the first companion tries
	for h in heroes:
		if str(h.get("kind", "pc")) == "npc" and not (first_only and out.first != ""):
			var t2 := rng.randi_range(1, 20) + 1
			out.results[str(h.id)] = {"total": t2, "ok": dc <= 0 or t2 >= dc, "by": "computer"}
			if out.first == "":
				out.first = str(h.id)
	out.ok = out.results.get(out.first, {}).get("ok", false) if first_only else out.results.values().any(func(x): return x.ok)
	return out


func _hero_name(id: String) -> String:
	for h in heroes:
		if str(h.id) == id:
			return str(h.name)
	return "?"


## "DEX save DC 13" -> ["Dexterity", 13]; "Wisdom saving throw DC 15" -> ["Wisdom", 15].
static func parse_check(text: String) -> Array:
	var low := text.to_lower()
	var abil := "Dexterity"
	for k in [["str", "Strength"], ["dex", "Dexterity"], ["con", "Constitution"], ["int", "Intelligence"], ["wis", "Wisdom"], ["cha", "Charisma"]]:
		if low.contains(k[0]):
			abil = k[1]
			break
	var m := RegEx.create_from_string("dc\\s*(\\d+)").search(low)
	return [abil, int(m.get_string(1)) if m else 12]


# --- locked doors ---------------------------------------------------------------------------------------------------

func is_locked(id: String) -> bool:
	var p: Dictionary = plan.get(id, {})
	return (int(p.get("lock", 0)) > 0 or p.get("locked", false)) and not p.get("open", false)


## The party is at a shut door. Locked: pick it (Sleight of Hand, the first to roll tries), break it (Athletics, loud:
## a turn passes and the die may roll), a spell (Knock and the like: it opens), or turn back. Stuck: only breaking it.
## Secret (0.7, only the Game Master sees it): search for it (Perception, a turn passes). True when it opens.
func open_door(id: String) -> bool:
	var p: Dictionary = plan.get(id, {})
	var dc := int(p.get("lock", 12))
	var door := str(p.get("door", "locked"))
	var nm := str(rooms.get(id, {}).get("name", W.UNEXPLORED)).to_upper()
	var acts: Array = ["pick", "break", "spell", "back"]
	var title: String = W.DOOR_TITLE % nm
	var body: String = W.DOOR_BODY % dc
	if door == "stuck":
		acts = ["break", "back"]
		title = W.STUCK_TITLE % nm
		body = W.STUCK_BODY % dc
	elif door == "secret":
		acts = ["search", "back"]
		title = W.SECRET_TITLE % nm
		body = W.SECRET_BODY % dc
	var labels := {"pick": W.DOOR_PICK, "break": W.DOOR_BREAK, "spell": W.DOOR_SPELL, "back": W.DOOR_BACK, "search": W.DOOR_SEARCH}
	var tips := {"pick": W.TIP_DOOR_PICK, "break": W.TIP_DOOR_BREAK, "spell": W.TIP_DOOR_SPELL, "back": W.TIP_DOOR_BACK, "search": W.TIP_DOOR_SEARCH}
	var act: String = acts[await ask_many(title, body, acts.map(func(a): return labels[a]), acts.map(func(a): return tips[a]))]
	var rid := str(run.id)
	var opened := false
	if act == "pick" or act == "break" or act == "search":
		var q: String = {"pick": W.DOOR_PICK_Q, "break": W.DOOR_BREAK_Q, "search": W.DOOR_SEARCH_Q}[act]
		var skill: String = {"pick": "Sleight of Hand", "break": "Athletics", "search": "Perception"}[act]
		var prompt: String = W.SECRET_PROMPT if act == "search" else W.DOOR_PROMPT % nm
		var r := await party_check(q, prompt, skill, dc, "group", 30, true)
		if r.cancelled:
			return false
		var who := _hero_name(str(r.first)).to_upper()
		opened = r.ok
		var good: String = {"pick": W.DOOR_OPENED, "break": W.DOOR_BROKEN, "search": W.DOOR_FOUND}[act]
		toast(good % who if opened else (W.NOT_FOUND if act == "search" else W.DOOR_HOLDS % who), GOOD if opened else BAD)
		if act != "pick":
			# breaking a door down is loud, and searching a wall takes a while: a turn passes either way
			var tr := await backend.turn(rid, "search" if act == "search" else "other", W.SEARCH_NOTE if act == "search" else W.DOOR_NOISE % nm)
			if tr.has("run"):
				_apply_run(tr.run, {"order": order_ids})
			if await _after_turn(tr.get("rolls", [])):
				opened = false
	elif act == "spell":
		opened = true
		toast(W.DOOR_SPELLED, GOOD)
	if opened:
		var st := await backend.set_map(rid, {id: {"open": true}})
		if st.has("rooms"):
			plan = st.rooms
	return opened


# --- traps: a quick-time save, disarming found ones -----------------------------------------------------------------

## The trap goes off and everyone in it rolls the save right now (a short timer): who doesn't make it in time takes it.
func trap_quick(trap: Dictionary) -> void:
	var rid := str(run.id)
	var chk := parse_check(str(trap.get("check", "")))
	var sp := await backend.spring(rid, str(trap.id))
	_shake()
	if sp.has("run"):
		_apply_run(sp.run, {"order": order_ids})
	var r := await party_check(W.TRAP_QUICK_Q % str(trap.name), str(trap.get("trigger", "")), str(chk[0]), int(chk[1]), "save", 10, false, "fail")
	var effect := str(trap.get("effect", ""))
	var hurt: bool = int(DelveBattle.dice(effect)[0]) > 0
	var half := effect.to_lower().contains("half")
	var res := {"hero_start": [], "hero_end": [], "used": []}
	var lines: Array = []
	for h in heroes:
		var hp := int(h.get("hp", 0))
		var x: Dictionary = r.results.get(str(h.id), {"ok": false, "by": "late"})
		var dmg := 0
		if hurt and (not x.ok or half):
			dmg = DelveBattle.roll(effect, rng)
			if x.ok:
				dmg = dmg / 2
		res.hero_start.append(hp)
		res.hero_end.append(max(0, hp - dmg))
		lines.append((W.SAVED if x.ok else (W.TOO_SLOW if x.by == "late" else W.FAILED)) % str(h.name).to_upper() + (" -%d" % dmg if dmg > 0 else ""))
	toast(W.TRAP_SPRUNG % str(trap.name).to_upper(), BAD)
	await ask(W.TRAP_RESULT % str(trap.name).to_upper(), "\n".join(lines.slice(0, 8)) + ("\n" + effect if not hurt else ""), W.OK, W.OK, "", "")
	if hurt:
		await _offer_apply(res)


func _disarmable() -> Array:
	var done: Array = party.get("disarmed", [])
	return traps.filter(func(x): return str(x.get("roomId", "")) == at_room and x.get("found", false) and not x.get("sprung", false) and not done.has(str(x.id)))


## A found trap in this room: the first to roll tries (Sleight of Hand against its DC). Missing by 5 or more sets it off.
func do_disarm() -> void:
	var list := _disarmable()
	if list.is_empty() or busy:
		return
	busy = true
	_set_buttons()
	var trap: Dictionary = list[0]
	var dc := int(parse_check(str(trap.get("check", "")))[1])
	var r := await party_check(W.DISARM_Q % str(trap.name), str(trap.get("trigger", "")), "Sleight of Hand", dc, "group", 30, true)
	var rid := str(run.id)
	if not r.cancelled:
		var x: Dictionary = r.results.get(str(r.first), {"total": 0, "ok": false})
		var who := _hero_name(str(r.first)).to_upper()
		var tr := await backend.turn(rid, "other", (W.DISARM_NOTE_OK if x.ok else W.DISARM_NOTE_FAIL) % [_hero_name(str(r.first)), str(trap.name)])
		if tr.has("run"):
			_apply_run(tr.run, {"order": order_ids})
		if x.ok:
			_apply_party(await backend.set_party(rid, {"disarmed": [str(trap.id)]}))
			toast(W.DISARMED % [who, str(trap.name).to_upper()], GOOD)
		elif int(x.total) <= dc - 5:
			toast(W.DISARM_SPRUNG % who, BAD)
			await trap_quick(trap)
		else:
			toast(W.DISARM_NOT_YET % who, MUTED)
		await _after_turn(tr.get("rolls", []))
	busy = false
	_update_hud()


# --- turn-based fights ----------------------------------------------------------------------------------------------

## Players roll initiative once per dive (the roll prompt); companions are rolled here. Foes roll when each fight starts.
func _ensure_init() -> void:
	var have: Dictionary = party.get("init", {})
	var missing := heroes.filter(func(h): return not have.has(str(h.id)))
	if missing.is_empty():
		return
	var pcs_missing := missing.filter(func(h): return str(h.get("kind", "pc")) == "pc")
	var init := {}
	if not pcs_missing.is_empty():
		var r := await party_check(W.INIT_Q, W.INIT_PROMPT, "Initiative", 0, "group", 30)
		for id in r.results.keys():
			if not have.has(id):
				init[id] = int(r.results[id].total)
	for h in missing:
		if not init.has(str(h.id)):
			init[str(h.id)] = rng.randi_range(1, 20) + 1
	_apply_party(await backend.set_party(str(run.id), {"init": init}))


func turn_fight(text: String, list: Array) -> void:
	# the demo keeps its dice the same every time (its pictures and the tests rely on it)
	if not backend.is_demo():
		rng.randomize()
	await _ensure_init()
	var r := await backend.fight_start(str(run.id), list.map(_foe_body), true)
	if r.has("error") or not r.has("fight"):
		return
	fight_text = text
	_show_fight(r)
	# the walk waits here until the Game Master ends the fight
	while board.visible:
		await get_tree().process_frame


var fight_text := ""
var fight_clears := true


## A foe as the fight wants it: its numbers, plus (0.5) its saving throw bonus and what its hit does.
func _foe_body(f: Dictionary) -> Dictionary:
	var out := {"name": f.get("name", "Foe"), "look": int(f.get("look", 0)), "hp": int(f.get("hp", 7)), "ac": int(f.get("ac", 12)), "hit": int(f.get("hit", 3)), "damage": str(f.get("damage", "1d6"))}
	if f.has("save"):
		out["save"] = int(f.save)
	if f.get("rider", null) is Dictionary:
		out["rider"] = f.rider
	return out


func _show_fight(r: Dictionary) -> void:
	if not (r.get("fight", null) is Dictionary):
		_board_off()
		return
	board.visible = true
	strip.visible = false
	pad.visible = false
	board.set_fight(r.fight)
	_set_buttons()
	tip.visible = false
	if backend.role == "gm" and str(r.fight.get("status", "on")) != "on" and not fight_busy:
		fight_end()


func _poll_fight() -> void:
	if run.is_empty():
		return
	fight_busy = true
	var r := await backend.fight(str(run.id))
	fight_busy = false
	if r.has("error"):
		return
	if r.get("fight", null) == null:
		_board_off()
		return
	_show_fight(r)


func fight_act(body: Dictionary) -> void:
	fight_busy = true
	var r := await backend.fight_act(str(run.id), body)
	fight_busy = false
	if r.has("error"):
		toast(str(r.error).to_upper(), BAD)
		return
	_show_fight(r)


## The Game Master puts a condition on someone on the board, or takes it off.
func fight_cond(unit_id: String, cond: String, off: bool) -> void:
	var r := await backend.fight_cond(str(run.id), {"unit": unit_id, "name": cond, "off": off})
	if r.has("error"):
		toast(str(r.error).to_upper(), BAD)
		return
	_show_fight(r)


func fight_ai(on: bool) -> void:
	var r := await backend.fight_set(str(run.id), {"ai": on})
	if not r.has("error"):
		_show_fight(r)


## The Game Master ends the fight (or it ended): the hit points go to the Apply card, the room is cleared on a win.
func fight_end() -> void:
	if fight_busy:
		return
	fight_busy = true
	var r := await backend.fight_end(str(run.id), board.fight.get("status", "on") == "on")
	fight_busy = false
	_board_off()
	if not r.has("result"):
		return
	var out: Dictionary = r.result
	var res := {"hero_start": [], "hero_end": [], "used": [], "ds": [], "conds_start": [], "conds_end": [], "spent": []}
	var by_id := {}
	for h in out.get("heroes", []):
		by_id[str(h.id)] = h
	for h in heroes:
		var x: Dictionary = by_id.get(str(h.id), {})
		res.hero_start.append(int(x.get("start", h.get("hp", 0))))
		res.hero_end.append(int(x.get("end", h.get("hp", 0))))
		res.ds.append(x.get("ds", null))
		res.conds_start.append(x.get("sheetConds", []))
		res.conds_end.append(x.get("conds", []))
		res.spent.append(x.get("spent", {}))
	res["fight"] = str(out.get("fight", ""))
	for u in out.get("used", []):
		var idx := heroes.map(func(h): return str(h.id)).find(str(u.hero))
		if idx >= 0:
			res.used.append({"itemId": str(u.itemId), "hero": idx})
	var won := str(out.get("status", "")) == "won"
	var rid := str(run.id)
	if won and fight_clears:
		await backend.set_room(rid, at_room, "cleared")
	toast(W.WON % int(out.get("rounds", 1)) if won else W.DRIVEN, GOOD if won else BAD)
	await _offer_apply(res)
	var rm: Dictionary = rooms.get(at_room, {})
	var tr := await backend.turn(rid, "other", W.TURNS_NOTE % [str(rm.get("name", "a room")), fight_text.substr(0, 120), str(out.get("status", "")), int(out.get("rounds", 1))])
	if tr.has("run"):
		_apply_run(tr.run, {"order": order_ids})
	_update_hud()


func _board_off() -> void:
	board.visible = false
	board.fight = {}
	board.shown.clear()
	board.seen_n = 0
	strip.visible = true
	pad.visible = true
	_set_buttons()
