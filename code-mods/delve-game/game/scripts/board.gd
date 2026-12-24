class_name DelveBoard
extends Control
# The turn-based fight board (0.4): 11 x 7 cells drawn over the dungeon. The mod keeps the fight and rolls the dice
# (alexandria/fight.mjs); this only draws it and sends what the viewer does: click a cell to move, a foe to attack
# with the picked attack (the hero walks into reach first when it can), a friend to heal or hand a potion. The bar
# below picks the action. A player runs their own hero; the Game Master runs companions and the foes (or lets the foes'
# mind run them).

const CELL := 16
const WALL_TILE := 40
const FLOOR_TILE := 0
const PILLAR_TILE := 41

var game                      # main.gd
var fight := {}               # the mod's fight view
var pick := "0"               # "0".."3" an attack option, "heal", "potion"
var cell_px := 2.0            # scale of a cell
var origin := Vector2.ZERO
var shown := {}               # unit id -> drawn position (cells, eased toward the real one)
var seen_n := 0
var bar: HBoxContainer
var info: Label


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_STOP
	bar = HBoxContainer.new()
	bar.add_theme_constant_override("separation", 3)
	add_child(bar)
	info = Label.new()
	add_child(info)


func set_fight(f: Dictionary) -> void:
	var first := fight.is_empty()
	fight = f
	for u in f.get("units", []):
		if not shown.has(u.id) or first:
			shown[u.id] = Vector2(u.x, u.y)
	for e in f.get("log", []):
		if int(e.n) > seen_n:
			if not first:
				_show_entry(e)
			seen_n = int(e.n)
	_build_bar()
	queue_redraw()


func unit(id: String) -> Dictionary:
	for u in fight.get("units", []):
		if u.id == id:
			return u
	return {}


func current() -> Dictionary:
	return unit(str(fight.get("current", "")))


## Whether this viewer runs the unit whose turn it is.
func mine() -> bool:
	var u := current()
	if u.is_empty() or fight.get("status", "") != "on":
		return false
	if game.backend.role == "gm":
		return not (u.kind == "foe" and fight.get("ai", true))
	return u.kind == "pc" and str(u.ref) == game.my_id()


func _show_entry(e: Dictionary) -> void:
	var t := unit(str(e.get("target", e.get("unit", ""))))
	var at := _screen(shown.get(t.get("id", ""), Vector2.ZERO)) + Vector2(cell_px * CELL / 2, 0)
	match str(e.kind):
		"hit":
			game._float("-%d" % int(e.amount), at, game.BAD)
		"crit":
			game._float("CRIT -%d" % int(e.amount), at, game.BAD)
			game._shake()
		"miss":
			game._float(game.W.MISS, at, game.MUTED)
		"heal", "potion":
			game._float("+%d" % int(e.amount), at, game.GOOD)
		"down", "flee", "end", "start":
			game.toast(str(e.get("text", "")).to_upper(), game.ACCENT)
		"turn":
			var u := unit(str(e.unit))
			if not u.is_empty():
				game.toast(game.W.TURN_OF % str(u.name).to_upper(), game.INK)


func _process(delta: float) -> void:
	if fight.is_empty():
		return
	var moving := false
	for u in fight.get("units", []):
		var to := Vector2(u.x, u.y)
		var p: Vector2 = shown.get(u.id, to)
		if p.distance_to(to) > 0.02:
			shown[u.id] = p.move_toward(to, delta * 9.0)
			moving = true
		else:
			shown[u.id] = to
	if moving:
		queue_redraw()


func _layout_board() -> void:
	var vp := get_viewport_rect().size
	var w := int(fight.get("w", 11))
	var h := int(fight.get("h", 7))
	cell_px = floorf(minf((vp.x - 20) / (w * CELL), (vp.y - 66) / (h * CELL)) * 4.0) / 4.0
	cell_px = maxf(cell_px, 1.0)
	origin = Vector2(floorf((vp.x - w * CELL * cell_px) / 2), 46)
	bar.position = Vector2(origin.x, origin.y + h * CELL * cell_px + 4)
	info.position = Vector2(origin.x, origin.y - 14)


func _screen(c: Vector2) -> Vector2:
	return origin + c * CELL * cell_px


func _draw() -> void:
	if fight.is_empty():
		return
	_layout_board()
	var w := int(fight.get("w", 11))
	var h := int(fight.get("h", 7))
	var sz := Vector2(CELL, CELL) * cell_px
	draw_rect(Rect2(Vector2(0, 14), get_viewport_rect().size), Color(0.02, 0.015, 0.03, 0.82))
	draw_rect(Rect2(origin - Vector2(4, 4), Vector2(w, h) * CELL * cell_px + Vector2(8, 8)), Color(0.04, 0.03, 0.05, 0.92))
	for y in range(h):
		for x in range(w):
			draw_texture_rect_region(game.TEX, Rect2(_screen(Vector2(x, y)), sz), game._src(FLOOR_TILE))
			draw_rect(Rect2(_screen(Vector2(x, y)), sz), Color(0, 0, 0, 0.12), false, 1.0)
	for wl in fight.get("walls", []):
		draw_texture_rect_region(game.TEX, Rect2(_screen(Vector2(wl[0], wl[1])), sz), game._src(WALL_TILE))
	var cur := current()
	# where the unit whose turn it is can walk
	if mine() and not cur.is_empty():
		for c in reach_cells(cur, int(fight.get("left", 0))):
			var mid := _screen(Vector2(c)) + sz / 2
			draw_rect(Rect2(mid - Vector2(1.5, 1.5) * cell_px, Vector2(3, 3) * cell_px), Color(1.0, 0.78, 0.36, 0.55))
	for u in fight.get("units", []):
		var p: Vector2 = shown.get(u.id, Vector2(u.x, u.y))
		var r := Rect2(_screen(p), sz)
		if u.get("fled", false):
			continue
		var col := Color(1, 1, 1, 0.35) if u.get("down", false) else Color.WHITE
		if u.id == cur.get("id", ""):
			draw_rect(r.grow(1), game.ACCENT, false, 1.0)
		game._draw_look(self, r, int(u.look), u.side == "foe", col)
		if not u.get("down", false):
			var share := clampf(float(u.hp) / maxf(1.0, float(u.max)), 0.0, 1.0)
			draw_rect(Rect2(r.position + Vector2(0, r.size.y + 1), Vector2(r.size.x, 2)), Color(0.2, 0.05, 0.05))
			draw_rect(Rect2(r.position + Vector2(0, r.size.y + 1), Vector2(r.size.x * share, 2)), game.GOOD if u.side == "hero" else game.BAD)
	# the order: who goes when
	var x0 := origin.x
	var font: Font = game.FONT
	var top := origin.y - 29
	draw_string(font, Vector2(x0, top + 8), game.W.ROUND % int(fight.get("round", 1)), HORIZONTAL_ALIGNMENT_LEFT, -1, 8, game.MUTED)
	x0 += 44
	for id in fight.get("order", []):
		var u := unit(str(id))
		if u.is_empty() or u.get("down", false) or u.get("fled", false):
			continue
		var rr := Rect2(Vector2(x0, top), Vector2(10, 10))
		if id == cur.get("id", ""):
			draw_rect(rr.grow(1), game.ACCENT, false, 1.0)
		game._draw_look(self, rr, int(u.look), u.side == "foe")
		x0 += 13


## Cells the unit can walk to with `steps` moves (diagonals count one), as Vector2i.
func reach_cells(u: Dictionary, steps: int) -> Array:
	var w := int(fight.get("w", 11))
	var h := int(fight.get("h", 7))
	var blocked := {}
	for wl in fight.get("walls", []):
		blocked[Vector2i(wl[0], wl[1])] = true
	for o in fight.get("units", []):
		if o.id != u.id and not o.get("down", false) and not o.get("fled", false):
			blocked[Vector2i(o.x, o.y)] = true
	var seen := {Vector2i(u.x, u.y): true}
	var edge := [Vector2i(u.x, u.y)]
	var out: Array = []
	for s in range(steps):
		var next: Array = []
		for c in edge:
			for dx in [-1, 0, 1]:
				for dy in [-1, 0, 1]:
					var n: Vector2i = c + Vector2i(dx, dy)
					if (dx == 0 and dy == 0) or seen.has(n) or blocked.has(n) or n.x < 0 or n.y < 0 or n.x >= w or n.y >= h:
						continue
					seen[n] = true
					next.append(n)
					out.append(n)
		edge = next
	return out


func cell_at(p: Vector2) -> Vector2i:
	var c := (p - origin) / (CELL * cell_px)
	return Vector2i(floori(c.x), floori(c.y))


func unit_at(c: Vector2i) -> Dictionary:
	for u in fight.get("units", []):
		if int(u.x) == c.x and int(u.y) == c.y and not u.get("down", false) and not u.get("fled", false):
			return u
	return {}


func _gui_input(event: InputEvent) -> void:
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		accept_event()
		var c := cell_at(event.position)
		if c.x < 0 or c.y < 0 or c.x >= int(fight.get("w", 11)) or c.y >= int(fight.get("h", 7)):
			return
		click_cell(c)


## What a click on a cell does for the unit whose turn it is.
func click_cell(c: Vector2i) -> void:
	if not mine():
		return
	var u := current()
	var t := unit_at(c)
	if t.is_empty():
		await game.fight_act({"unit": u.id, "move": [c.x, c.y]})
	elif t.side != u.side and pick.is_valid_int():
		await game.fight_act({"unit": u.id, "attack": {"target": t.id, "option": int(pick)}})
	elif t.side == u.side and pick == "heal":
		await game.fight_act({"unit": u.id, "heal": {"target": t.id}})
	elif t.side == u.side and pick == "potion":
		await game.fight_act({"unit": u.id, "potion": {"target": t.id}})


func _build_bar() -> void:
	for c in bar.get_children():
		c.queue_free()
	var u := current()
	var gm: bool = game.backend.role == "gm"
	var status := str(fight.get("status", "on"))
	if status != "on":
		info.text = game.W.FIGHT_OVER % (game.W.FIGHT_WON if status == "won" else game.W.FIGHT_LOST)
	elif mine():
		info.text = game.W.YOUR_MOVE % [str(u.name).to_upper(), int(fight.get("left", 0))]
	else:
		info.text = game.W.WAITING_FOR % str(u.get("name", "?")).to_upper()
	if mine() and status == "on":
		if not pick.is_valid_int() and not ((pick == "heal" and u.get("heal") != null) or pick == "potion"):
			pick = "0"
		var opts: Array = u.get("opts", [])
		for i in range(opts.size()):
			_btn(str(opts[i].name).to_upper().substr(0, 14), game.W.TIP_ATTACK % [str(opts[i].name), int(opts[i].hit), str(opts[i].damage)], func(): pick = str(i); _build_bar(), pick == str(i))
		if u.get("heal") != null and int(u.heal.get("uses", 0)) > 0:
			_btn(str(u.heal.name).to_upper().substr(0, 14), game.W.TIP_HEAL_PICK, func(): pick = "heal"; _build_bar(), pick == "heal")
		_btn(game.W.POTION, game.W.TIP_POTION, func(): pick = "potion"; _build_bar(), pick == "potion")
		if not fight.get("acted", false):
			_btn(game.W.DASH, game.W.TIP_DASH, func(): game.fight_act({"unit": u.id, "dash": true}), false)
		_btn(game.W.END_TURN, game.W.TIP_END_TURN, func(): game.fight_act({"unit": u.id, "end": true}), false)
	if gm:
		_btn(game.W.FOES_AI if fight.get("ai", true) else game.W.FOES_GM, game.W.TIP_FOES_MIND, func(): game.fight_ai(not fight.get("ai", true)), false)
		_btn(game.W.END_FIGHT, game.W.TIP_END_FIGHT, func(): game.fight_end(), false)


func _btn(text: String, tip: String, f: Callable, on: bool) -> void:
	var b := Button.new()
	b.text = text
	b.tooltip_text = tip
	b.custom_minimum_size = Vector2(0, 13)
	if on:
		b.add_theme_color_override("font_color", game.ACCENT)
	b.pressed.connect(f)
	bar.add_child(b)
