class_name DelveBoard
extends Control
# The turn-based fight board (0.4): 11 x 7 cells drawn over the dungeon. The mod keeps the fight and rolls the dice
# (alexandria/fight.mjs); this only draws it and sends what the viewer does: click a cell to move, a foe to attack
# with the picked attack (the hero walks into reach first when it can), a friend to heal or hand a potion. The bar
# below picks the action. A player runs their own hero; the Game Master runs companions and the foes (or lets the foes'
# mind run them).
# 0.5: a dying hero rolls a death save on their turn (pips under them), conditions show as tags over a unit, SPELLS
# lists the hero's sheet spells (click a foe, a friend or a cell, by the spell), and the GM's CONDITION puts one on
# anyone. The bar wraps onto more rows when it needs them.

const CELL := 16
const WALL_TILE := 40
const FLOOR_TILE := 0
const PILLAR_TILE := 41

var game                      # main.gd
var fight := {}               # the mod's fight view
var pick := "0"               # "0".."3" an attack option, "heal", "potion", "stab", "spell:<key>", "cond"
var cell_px := 2.0            # scale of a cell
var origin := Vector2.ZERO
var shown := {}               # unit id -> drawn position (cells, eased toward the real one)
var seen_n := 0
var bar: HFlowContainer
var info: Label
var spell_mode := false       # the bar shows the hero's spells
var cond_unit := ""           # the GM is setting conditions on this unit


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_STOP
	bar = HFlowContainer.new()
	bar.add_theme_constant_override("h_separation", 3)
	bar.add_theme_constant_override("v_separation", 2)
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


func dying(u: Dictionary) -> bool:
	var ds = u.get("ds", null)
	return u.get("kind", "") == "pc" and u.get("down", false) and ds is Dictionary and not ds.get("stable", false) and not ds.get("dead", false)


## Standing, or down and still to be saved (a hero who is not dead): what a click can pick.
func pickable(u: Dictionary) -> bool:
	if u.get("fled", false):
		return false
	if not u.get("down", false):
		return true
	var ds = u.get("ds", null)
	return u.get("side", "") == "hero" and not (ds is Dictionary and ds.get("dead", false))


func spell_def(key: String) -> Dictionary:
	for sp in current().get("spells", []):
		if str(sp.key) == key:
			return sp
	return {}


## Spell slots left as text: "1:2 2:1 P3:1".
func slots_text(u: Dictionary) -> String:
	var mn = u.get("mana", null)
	if mn is Dictionary:
		return "%d/%d" % [int(mn.now), int(mn.max)]
	var parts: Array = []
	var sl: Dictionary = u.get("slots", {})
	var keys := sl.keys()
	keys.sort()
	for k in keys:
		parts.append("%s:%d" % [str(k), int(sl[k])])
	var pc = u.get("pact", null)
	if pc is Dictionary:
		parts.append("P%d:%d" % [int(pc.level), int(pc.left)])
	return " ".join(parts)


func has_slot(u: Dictionary, level: int, cost: int = 0) -> bool:
	var mn = u.get("mana", null)
	if mn is Dictionary:
		return (mn.get("top", null) == null or int(mn.top) >= level) and (int(mn.now) >= cost or mn.get("over", false))
	var sl: Dictionary = u.get("slots", {})
	for k in sl.keys():
		if int(k) >= level and int(sl[k]) > 0:
			return true
	var pc = u.get("pact", null)
	return pc is Dictionary and int(pc.level) >= level and int(pc.left) > 0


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
		"down", "flee", "end", "start", "dead", "rise":
			game.toast(str(e.get("text", "")).to_upper(), game.ACCENT)
		"deathsave":
			var ds: Dictionary = e.get("ds", {})
			var says := str(e.get("text", ""))
			game._float(game.W.DS_FLOAT % int(e.face), at, game.GOOD if int(e.face) >= 10 else game.BAD)
			game.toast(says.to_upper() if says != "" else game.W.DS_NOW % [str(t.get("name", "")).to_upper(), int(ds.get("s", 0)), int(ds.get("f", 0))], game.ACCENT)
		"deathfail":
			game._float(game.W.DS_FAIL, at, game.BAD)
		"stabilize":
			game._float(game.W.STABLE if e.get("ok", false) else game.MISS, at, game.GOOD if e.get("ok", false) else game.MUTED)
		"cond":
			game._float(game.W.COND_NAMES.get(str(e.cond), str(e.cond)).to_upper(), at, game.ACCENT)
		"save":
			game._float(game.W.SAVE_OK if e.get("ok", false) else game.W.SAVE_FAIL, at, game.MUTED if e.get("ok", false) else game.BAD)
		"cast":
			var cu := unit(str(e.unit))
			game.toast(game.W.CASTS % [str(cu.get("name", "")).to_upper(), str(e.get("with", "")).to_upper(), int(e.get("level", 1))], game.ACCENT)
		"conc":
			game._float(game.W.CONC_LOST, at, game.MUTED)
		"skip":
			game._float(game.W.COND_NAMES.get(str(e.get("cond", "")), "").to_upper(), at, game.MUTED)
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
	cell_px = floorf(minf((vp.x - 20) / (w * CELL), (vp.y - 82) / (h * CELL)) * 4.0) / 4.0
	cell_px = maxf(cell_px, 1.0)
	origin = Vector2(floorf((vp.x - w * CELL * cell_px) / 2), 46)
	bar.position = Vector2(maxf(4.0, origin.x - 60), origin.y + h * CELL * cell_px + 4)
	bar.size = Vector2(minf(vp.x - 8, w * CELL * cell_px + 120), 0)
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
		if u.id == cond_unit:
			draw_rect(r.grow(2), game.GOOD, false, 1.0)
		game._draw_look(self, r, int(u.look), u.side == "foe", col)
		if not u.get("down", false):
			var share := clampf(float(u.hp) / maxf(1.0, float(u.max)), 0.0, 1.0)
			draw_rect(Rect2(r.position + Vector2(0, r.size.y + 1), Vector2(r.size.x, 2)), Color(0.2, 0.05, 0.05))
			draw_rect(Rect2(r.position + Vector2(0, r.size.y + 1), Vector2(r.size.x * share, 2)), game.GOOD if u.side == "hero" else game.BAD)
		elif u.get("ds", null) is Dictionary:
			_draw_saves(r, u.ds)
		_draw_tags(r, u)
	# the order: who goes when
	var x0 := origin.x
	var font: Font = game.FONT
	var top := origin.y - 29
	draw_string(font, Vector2(x0, top + 8), game.W.ROUND % int(fight.get("round", 1)), HORIZONTAL_ALIGNMENT_LEFT, -1, 8, game.MUTED)
	x0 += 44
	for id in fight.get("order", []):
		var u := unit(str(id))
		if u.is_empty() or u.get("fled", false) or (u.get("down", false) and not dying(u)):
			continue
		var rr := Rect2(Vector2(x0, top), Vector2(10, 10))
		if id == cur.get("id", ""):
			draw_rect(rr.grow(1), game.ACCENT, false, 1.0)
		game._draw_look(self, rr, int(u.look), u.side == "foe")
		x0 += 13


## Death saves under a downed hero: three green pips for successes, three red for failures; a cross when dead.
func _draw_saves(r: Rect2, ds: Dictionary) -> void:
	var ph := maxf(3.0, cell_px * 2.0)
	var y := r.end.y - ph - 1
	draw_rect(Rect2(Vector2(r.position.x, y - 1), Vector2(r.size.x, ph + 2)), Color(0, 0, 0, 0.75))
	if ds.get("dead", false):
		draw_line(r.position, r.end, game.BAD, 1.5)
		draw_line(Vector2(r.end.x, r.position.y), Vector2(r.position.x, r.end.y), game.BAD, 1.5)
		return
	var step := r.size.x / 6.0
	for i in range(3):
		var on: bool = ds.get("stable", false) or int(ds.get("s", 0)) > i
		draw_rect(Rect2(Vector2(r.position.x + i * step, y), Vector2(step - 1, ph)), game.GOOD if on else Color(0.12, 0.25, 0.12))
		draw_rect(Rect2(Vector2(r.position.x + (i + 3) * step, y), Vector2(step - 1, ph)), game.BAD if int(ds.get("f", 0)) > i else Color(0.28, 0.08, 0.08))


## A unit's conditions as short tags over it (the first one, and how many more).
func _draw_tags(r: Rect2, u: Dictionary) -> void:
	var conds: Array = u.get("conds", [])
	if conds.is_empty():
		return
	var tag: String = game.W.COND_TAGS.get(str(conds[0].name), str(conds[0].name).substr(0, 2).to_upper())
	if conds.size() > 1:
		tag += "+%d" % (conds.size() - 1)
	var font: Font = game.FONT
	var tw := font.get_string_size(tag, HORIZONTAL_ALIGNMENT_LEFT, -1, 8).x
	var at := Vector2(r.position.x + (r.size.x - tw) / 2, r.position.y + 7)
	draw_rect(Rect2(at - Vector2(1, 7), Vector2(tw + 2, 8)), Color(0, 0, 0, 0.7))
	draw_string(font, at, tag, HORIZONTAL_ALIGNMENT_LEFT, -1, 8, game.ACCENT)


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
	var down := {}
	for u in fight.get("units", []):
		if int(u.x) == c.x and int(u.y) == c.y and pickable(u):
			if not u.get("down", false):
				return u
			down = u
	return down


func _gui_input(event: InputEvent) -> void:
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		accept_event()
		var c := cell_at(event.position)
		if c.x < 0 or c.y < 0 or c.x >= int(fight.get("w", 11)) or c.y >= int(fight.get("h", 7)):
			return
		click_cell(c)


## What a click on a cell does for the unit whose turn it is.
func click_cell(c: Vector2i) -> void:
	var t := unit_at(c)
	if pick == "cond" and game.backend.role == "gm":
		if not t.is_empty() or not cond_unit.is_empty():
			cond_unit = str(t.get("id", ""))
			_build_bar()
			queue_redraw()
		return
	if not mine():
		return
	var u := current()
	if pick.begins_with("spell:"):
		await _cast_at(u, pick.substr(6), c, t)
		return
	if t.is_empty():
		await game.fight_act({"unit": u.id, "move": [c.x, c.y]})
	elif t.side != u.side and pick.is_valid_int():
		await game.fight_act({"unit": u.id, "attack": {"target": t.id, "option": int(pick)}})
	elif t.side == u.side and pick == "heal":
		await game.fight_act({"unit": u.id, "heal": {"target": t.id}})
	elif t.side == u.side and pick == "potion":
		await game.fight_act({"unit": u.id, "potion": {"target": t.id}})
	elif t.side == u.side and pick == "stab":
		await game.fight_act({"unit": u.id, "stabilize": {"target": t.id}})


## A spell aimed at what was clicked: a foe, a friend (and the nearest others it can take), or a cell.
func _cast_at(u: Dictionary, key: String, c: Vector2i, t: Dictionary) -> void:
	var sp := spell_def(key)
	var kind := str(sp.get("kind", ""))
	var body := {"spell": key}
	if kind in ["area", "sleep"]:
		body.cell = [c.x, c.y]
	elif kind in ["buff", "heal"]:
		if t.is_empty() or t.side != u.side:
			game.toast(game.W.PICK_FRIEND, game.MUTED)
			return
		var many := int(sp.get("targets", 1))
		var ids: Array = [t.id]
		var others: Array = fight.get("units", []).filter(func(o): return o.side == u.side and o.id != t.id and pickable(o) and (kind == "heal" or not o.get("down", false)))
		others.sort_custom(func(a, b): return maxi(absi(int(a.x) - int(u.x)), absi(int(a.y) - int(u.y))) < maxi(absi(int(b.x) - int(u.x)), absi(int(b.y) - int(u.y))))
		for o in others:
			if ids.size() >= many:
				break
			if maxi(absi(int(o.x) - int(u.x)), absi(int(o.y) - int(u.y))) <= int(sp.get("reach", 1)):
				ids.append(o.id)
		body.targets = ids
	else:
		if t.is_empty() or t.side == u.side:
			game.toast(game.W.PICK_FOE, game.MUTED)
			return
		body.target = t.id
	spell_mode = false
	pick = "0"
	await game.fight_act({"unit": u.id, "cast": body})


func _build_bar() -> void:
	for c in bar.get_children():
		c.queue_free()
	var u := current()
	var gm: bool = game.backend.role == "gm"
	var status := str(fight.get("status", "on"))
	if status != "on":
		info.text = game.W.FIGHT_OVER % (game.W.FIGHT_WON if status == "won" else game.W.FIGHT_LOST)
	elif pick == "cond" and gm:
		info.text = game.W.COND_PICK if cond_unit.is_empty() else game.W.COND_ON % str(unit(cond_unit).get("name", "")).to_upper()
	elif mine() and dying(u):
		info.text = game.W.DYING_TURN % [str(u.name).to_upper(), int(u.ds.get("s", 0)), int(u.ds.get("f", 0))]
	elif mine() and pick.begins_with("spell:"):
		info.text = game.W.SPELL_AIM % str(spell_def(pick.substr(6)).get("name", "")).to_upper()
	elif mine():
		info.text = game.W.YOUR_MOVE % [str(u.name).to_upper(), int(fight.get("left", 0))]
		var conds: Array = u.get("conds", [])
		if not conds.is_empty():
			info.text += "  " + ", ".join(conds.map(func(x): return game.W.COND_NAMES.get(str(x.name), str(x.name)).to_upper()))
	else:
		info.text = game.W.WAITING_FOR % str(u.get("name", "?")).to_upper()
	if pick == "cond" and gm and status == "on":
		_cond_bar()
		return
	if mine() and status == "on" and dying(u):
		_btn(game.W.DEATH_SAVE, game.W.TIP_DEATH_SAVE, func(): game.fight_act({"unit": u.id, "deathSave": true}), false)
	elif mine() and status == "on" and spell_mode:
		for sp in u.get("spells", []):
			var key := str(sp.key)
			var manaw := u.get("mana", null) is Dictionary
			var ok := has_slot(u, int(sp.level), int(sp.get("mana", 0)))
			var label := "%s %d" % [str(sp.name).to_upper().substr(0, 14), int(sp.get("mana", 0)) if manaw else int(sp.level)]
			var tip: String = game.W.TIP_SPELL_MANA % [str(sp.name), int(sp.level), int(sp.get("mana", 0))] if manaw else game.W.TIP_SPELL % [str(sp.name), int(sp.level)]
			var b := _btn(label, tip, func(): _pick_spell(u, key), pick == "spell:" + key)
			b.disabled = not ok or fight.get("acted", false)
		if u.get("mana", null) is Dictionary:
			_btn(game.W.MANA % slots_text(u), game.W.TIP_MANA, func(): pass, false).disabled = true
		else:
			_btn(game.W.SLOTS % slots_text(u), game.W.TIP_SLOTS, func(): pass, false).disabled = true
		_btn(game.W.BACK, game.W.TIP_BACK, func(): spell_mode = false; pick = "0"; _build_bar(), false)
	elif mine() and status == "on":
		if not pick.is_valid_int() and not ((pick == "heal" and u.get("heal") != null) or pick == "potion" or pick == "stab" or pick.begins_with("spell:")):
			pick = "0"
		var opts: Array = u.get("opts", [])
		for i in range(opts.size()):
			_btn(str(opts[i].name).to_upper().substr(0, 14), game.W.TIP_ATTACK % [str(opts[i].name), int(opts[i].hit), str(opts[i].damage)], func(): pick = str(i); _build_bar(), pick == str(i))
		if not u.get("spells", []).is_empty():
			_btn(game.W.SPELLS, game.W.TIP_SPELLS, func(): spell_mode = true; _build_bar(), false)
		if u.get("heal") != null and int(u.heal.get("uses", 0)) > 0:
			_btn(str(u.heal.name).to_upper().substr(0, 14), game.W.TIP_HEAL_PICK, func(): pick = "heal"; _build_bar(), pick == "heal")
		_btn(game.W.POTION, game.W.TIP_POTION, func(): pick = "potion"; _build_bar(), pick == "potion")
		if fight.get("units", []).any(func(o): return o.side == u.side and dying(o)):
			_btn(game.W.STABILIZE, game.W.TIP_STABILIZE, func(): pick = "stab"; _build_bar(), pick == "stab")
		if not fight.get("acted", false):
			_btn(game.W.DASH, game.W.TIP_DASH, func(): game.fight_act({"unit": u.id, "dash": true}), false)
		_btn(game.W.END_TURN, game.W.TIP_END_TURN, func(): game.fight_act({"unit": u.id, "end": true}), false)
	if gm:
		_btn(game.W.CONDITION, game.W.TIP_CONDITION, func(): pick = "cond"; cond_unit = ""; _build_bar(), false)
		_btn(game.W.FOES_AI if fight.get("ai", true) else game.W.FOES_GM, game.W.TIP_FOES_MIND, func(): game.fight_ai(not fight.get("ai", true)), false)
		_btn(game.W.END_FIGHT, game.W.TIP_END_FIGHT, func(): game.fight_end(), false)


func _pick_spell(u: Dictionary, key: String) -> void:
	var sp := spell_def(key)
	# a spell around the caster goes off at once
	if str(sp.get("kind", "")) == "area" and int(sp.get("range", 1)) == 0:
		spell_mode = false
		game.fight_act({"unit": u.id, "cast": {"spell": key}})
		return
	pick = "spell:" + key
	_build_bar()


## The GM's conditions: tap a unit on the board, then a condition to put it on or take it off.
func _cond_bar() -> void:
	var t := unit(cond_unit)
	if not t.is_empty():
		var on: Array = t.get("conds", []).map(func(x): return str(x.name))
		for name in game.W.COND_NAMES.keys():
			var nm := str(name)
			var has_it := on.has(nm)
			_btn(str(game.W.COND_NAMES[nm]).to_upper(), game.W.TIP_COND_TOGGLE, func(): game.fight_cond(cond_unit, nm, has_it), has_it)
	_btn(game.W.DONE, game.W.TIP_BACK, func(): pick = "0"; cond_unit = ""; _build_bar(); queue_redraw(), false)


func _btn(text: String, tip: String, f: Callable, on: bool) -> Button:
	var b := Button.new()
	b.text = text
	b.tooltip_text = tip
	b.custom_minimum_size = Vector2(0, 13)
	if on:
		b.add_theme_color_override("font_color", game.ACCENT)
	b.pressed.connect(f)
	bar.add_child(b)
	return b
