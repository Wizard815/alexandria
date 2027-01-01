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
var hover := Vector2i(-1, -1) # the cell under the pointer (for the hit chance and the tip)
var gm_bar: VBoxContainer     # the Game Master's own buttons, apart on the right
var end_btn: Button           # End turn, alone at the bottom right
const SPEED := 6              # cells a turn (fight.mjs SPEED)


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_STOP
	bar = HFlowContainer.new()
	bar.add_theme_constant_override("h_separation", 3)
	bar.add_theme_constant_override("v_separation", 2)
	add_child(bar)
	gm_bar = VBoxContainer.new()
	gm_bar.add_theme_constant_override("separation", 2)
	add_child(gm_bar)
	end_btn = Button.new()
	end_btn.custom_minimum_size = Vector2(0, 15)
	end_btn.add_theme_color_override("font_color", game.ACCENT if game else Color(1, 0.78, 0.36))
	add_child(end_btn)
	end_btn.visible = false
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


## How full a unit's bar is. Players get no hit points for a foe or another hero, only how hurt they look (4 unhurt to 0 down), unless
## a health check showed them.
func health_share(u: Dictionary) -> float:
	if u.has("hp"):
		return clampf(float(u.hp) / maxf(1.0, float(u.get("max", 1))), 0.0, 1.0)
	return float(u.get("health", 4)) / 4.0


## What the tip says about a unit's health: its hit points if this viewer may know them, else how hurt it looks.
func health_text(u: Dictionary) -> String:
	if u.has("hp"):
		return "%d/%d" % [int(u.hp), int(u.get("max", 1))]
	return game.W.HEALTH[clampi(int(u.get("health", 4)), 0, 4)]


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
			game._float(game.W.STABLE if e.get("ok", false) else game.W.MISS, at, game.GOOD if e.get("ok", false) else game.MUTED)
		"insight":
			var seen: bool = e.get("ok", false)
			# the total is only sent to who rolled it
			if e.has("total"):
				game._float(game.W.INSIGHT_FLOAT % int(e.total), at, game.GOOD if seen else game.MUTED)
			game.toast((game.W.INSIGHT_OK % [str(t.get("name", "")).to_upper(), health_text(t)]) if seen else game.W.INSIGHT_FAIL % str(t.get("name", "")).to_upper(), game.GOOD if seen else game.MUTED)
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
	# room on the right for the Game Master's buttons, below for the hotbar
	var side := 62.0 if game.backend.role == "gm" else 0.0
	cell_px = floorf(minf((vp.x - 20 - side * 2) / (w * CELL), (vp.y - 96) / (h * CELL)) * 4.0) / 4.0
	cell_px = maxf(cell_px, 1.0)
	origin = Vector2(floorf((vp.x - w * CELL * cell_px) / 2), 52)
	var board_bottom := origin.y + h * CELL * cell_px
	bar.position = Vector2(4, board_bottom + 9)
	bar.size = Vector2(vp.x - 8 - 64, 0)
	end_btn.position = Vector2(vp.x - 4 - end_btn.size.x, vp.y - 4 - end_btn.size.y)
	gm_bar.position = Vector2(vp.x - 4 - 58, origin.y)
	gm_bar.size = Vector2(58, 0)
	info.position = Vector2(origin.x, origin.y - 12)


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
			var share := health_share(u)
			draw_rect(Rect2(r.position + Vector2(0, r.size.y + 1), Vector2(r.size.x, 2)), Color(0.2, 0.05, 0.05))
			draw_rect(Rect2(r.position + Vector2(0, r.size.y + 1), Vector2(r.size.x * share, 2)), game.GOOD if u.side == "hero" else game.BAD)
		elif u.get("ds", null) is Dictionary:
			_draw_saves(r, u.ds)
		_draw_tags(r, u)
	_draw_order(cur)
	_draw_turn(cur)
	_draw_hover(sz)


## The order across the top, left to right from whose turn it is: a portrait, an HP bar (players see how hurt a foe looks, not its hit
## points), death save pips on a dying hero, a dot per condition.
func _draw_order(cur: Dictionary) -> void:
	var font: Font = game.FONT
	var top := 17.0
	var x0 := 4.0
	draw_string(font, Vector2(x0, top + 11), game.W.ROUND % int(fight.get("round", 1)), HORIZONTAL_ALIGNMENT_LEFT, -1, 8, game.MUTED)
	x0 += 44
	var order: Array = fight.get("order", [])
	var at := maxi(0, order.find(cur.get("id", "")))
	for k in range(order.size()):
		var u := unit(str(order[(at + k) % order.size()]))
		if u.is_empty() or u.get("fled", false) or (u.get("down", false) and not dying(u)):
			continue
		var now: bool = u.id == cur.get("id", "")
		var sz := 18.0 if now else 14.0
		var rr := Rect2(Vector2(x0, top + (0.0 if now else 2.0)), Vector2(sz, sz))
		draw_rect(rr.grow(1), Color(0.05, 0.04, 0.07, 0.9))
		draw_rect(rr.grow(1), game.ACCENT if now else (Color(0.5, 0.9, 0.6, 0.4) if u.side == "hero" else Color(1, 0.42, 0.36, 0.4)), false, 1.0)
		game._draw_look(self, rr, int(u.look), u.side == "foe", Color(1, 1, 1, 0.5) if u.get("down", false) else Color.WHITE)
		var share := health_share(u)
		draw_rect(Rect2(Vector2(rr.position.x, rr.end.y + 2), Vector2(sz, 2)), Color(0.2, 0.05, 0.05))
		draw_rect(Rect2(Vector2(rr.position.x, rr.end.y + 2), Vector2(sz * share, 2)), game.GOOD if u.side == "hero" else game.BAD)
		if u.get("ds", null) is Dictionary and dying(u):
			for i in range(3):
				draw_rect(Rect2(Vector2(rr.position.x + i * 3, rr.end.y + 5), Vector2(2, 2)), game.GOOD if int(u.ds.get("s", 0)) > i else Color(0.12, 0.25, 0.12))
				draw_rect(Rect2(Vector2(rr.position.x + 9 + i * 3, rr.end.y + 5), Vector2(2, 2)), game.BAD if int(u.ds.get("f", 0)) > i else Color(0.28, 0.08, 0.08))
		var ci := 0
		for c in u.get("conds", []):
			draw_circle(Vector2(rr.end.x - 2 - ci * 4, rr.position.y + 2), 1.6, cond_color(str(c.name)))
			ci += 1
		x0 += sz + 4
		if x0 > get_viewport_rect().size.x - 20:
			break


## What the unit whose turn it is has left: the action, and a pip per cell of movement.
func _draw_turn(cur: Dictionary) -> void:
	if cur.is_empty() or str(fight.get("status", "on")) != "on" or dying(cur):
		return
	var font: Font = game.FONT
	var y := origin.y + int(fight.get("h", 7)) * CELL * cell_px + 1
	var x := origin.x + int(fight.get("w", 11)) * CELL * cell_px
	var acted: bool = fight.get("acted", false)
	var left := int(fight.get("left", 0))
	# right-aligned under the board: ACTION [o]  MOVE ......
	var mv_w := SPEED * 4.0
	var mx := x - mv_w
	for i in range(SPEED):
		draw_rect(Rect2(Vector2(mx + i * 4, y + 1), Vector2(3, 3)), game.ACCENT if i < left else Color(1, 1, 1, 0.12))
	var mw := font.get_string_size(game.W.MOVE_LEFT, HORIZONTAL_ALIGNMENT_LEFT, -1, 8).x
	draw_string(font, Vector2(mx - mw - 3, y + 6), game.W.MOVE_LEFT, HORIZONTAL_ALIGNMENT_LEFT, -1, 8, game.MUTED)
	var ax := mx - mw - 16
	draw_rect(Rect2(Vector2(ax, y), Vector2(5, 5)), game.MUTED if acted else game.GOOD, acted, 1.0)
	var aw := font.get_string_size(game.W.ACTION_LEFT, HORIZONTAL_ALIGNMENT_LEFT, -1, 8).x
	draw_string(font, Vector2(ax - aw - 3, y + 6), game.W.ACTION_LEFT, HORIZONTAL_ALIGNMENT_LEFT, -1, 8, game.MUTED if acted else game.INK)


## A colour per condition (the same on the board, the order and the tip).
static func cond_color(name: String) -> Color:
	match name:
		"prone", "grappled", "restrained": return Color(0.85, 0.65, 0.35)
		"poisoned": return Color(0.45, 0.85, 0.35)
		"frightened", "laughing": return Color(0.75, 0.5, 0.95)
		"paralyzed", "stunned", "asleep", "incapacitated", "unconscious": return Color(0.5, 0.7, 1.0)
		"blinded", "invisible": return Color(0.7, 0.7, 0.75)
		"blessed", "shielded": return Color(1.0, 0.85, 0.4)
		"marked": return Color(1.0, 0.5, 0.4)
	return Color(0.9, 0.9, 0.9)


## The chance to hit (a d20 + `hit` against `ac`): a 1 always misses and a 20 always hits.
static func hit_chance(hit: int, ac: int) -> int:
	return clampi(21 - (ac - hit), 1, 19) * 5


## Over the cell under the pointer: who it is, their conditions in full, and for an attack the chance to hit.
func _draw_hover(sz: Vector2) -> void:
	var t := unit_at(hover)
	if t.is_empty():
		return
	var lines: Array = [str(t.name).to_upper()]
	lines[0] += "  " + health_text(t)
	for c in t.get("conds", []):
		var nm := str(game.W.COND_NAMES.get(str(c.name), str(c.name))).to_upper()
		lines.append(nm + (" (%d)" % int(c.rounds) if c.get("rounds", null) != null else ""))
	var u := current()
	if mine() and not u.is_empty() and t.side != u.side and pick.is_valid_int():
		var opts: Array = u.get("opts", [])
		if int(pick) < opts.size():
			var o: Dictionary = opts[int(pick)]
			if t.get("ac", null) != null:
				lines.append(game.W.HIT_CHANCE % [hit_chance(int(o.hit), int(t.ac)), str(o.damage)])
			else:
				lines.append(game.W.HIT_BONUS % [int(o.hit), str(o.damage)])
	var font: Font = game.FONT
	var w := 0.0
	for ln in lines:
		w = maxf(w, font.get_string_size(ln, HORIZONTAL_ALIGNMENT_LEFT, -1, 8).x)
	var p := _screen(Vector2(hover)) + Vector2(sz.x + 3, 0)
	var vp := get_viewport_rect().size
	if p.x + w + 6 > vp.x:
		p.x = _screen(Vector2(hover)).x - w - 9
	var box := Rect2(p, Vector2(w + 6, lines.size() * 9 + 4))
	draw_rect(box, Color(0.05, 0.04, 0.07, 0.95))
	draw_rect(box, Color(1, 1, 1, 0.15), false, 1.0)
	for i in range(lines.size()):
		var col: Color = game.ACCENT if i == 0 else (cond_color(str(t.conds[i - 1].name)) if i - 1 < t.get("conds", []).size() else game.INK)
		draw_string(font, p + Vector2(3, 9 + i * 9), lines[i], HORIZONTAL_ALIGNMENT_LEFT, -1, 8, col)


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
	# a coloured dot per condition along the top (the tip names them); the first one's short tag too
	var tag: String = game.W.COND_TAGS.get(str(conds[0].name), str(conds[0].name).substr(0, 2).to_upper())
	var font: Font = game.FONT
	var tw := font.get_string_size(tag, HORIZONTAL_ALIGNMENT_LEFT, -1, 8).x
	var at := Vector2(r.position.x + 1, r.position.y + 7)
	draw_rect(Rect2(at - Vector2(1, 7), Vector2(tw + 2 + (conds.size() - 1) * 4, 8)), Color(0, 0, 0, 0.75))
	draw_string(font, at, tag, HORIZONTAL_ALIGNMENT_LEFT, -1, 8, cond_color(str(conds[0].name)))
	for i in range(1, conds.size()):
		draw_circle(at + Vector2(tw + 2 + (i - 1) * 4, -3.5), 1.5, cond_color(str(conds[i].name)))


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
	if event is InputEventMouseMotion:
		var hc := cell_at(event.position)
		if hc != hover:
			hover = hc
			queue_redraw()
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
	elif t.side != u.side and pick == "insight":
		pick = "0"
		await game.fight_act({"unit": u.id, "insight": {"target": t.id}})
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
	for c in gm_bar.get_children():
		c.queue_free()
	end_btn.visible = false
	for cn in end_btn.pressed.get_connections():
		end_btn.pressed.disconnect(cn.callable)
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
	elif mine() and pick == "insight":
		info.text = game.W.INSIGHT_AIM
	elif mine():
		info.text = game.W.YOUR_MOVE % str(u.name).to_upper()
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
		if not pick.is_valid_int() and not ((pick == "heal" and u.get("heal") != null) or pick == "potion" or pick == "stab" or pick == "insight" or pick.begins_with("spell:")):
			pick = "0"
		var opts: Array = u.get("opts", [])
		for i in range(opts.size()):
			_btn(str(opts[i].name).to_upper().substr(0, 14), game.W.TIP_ATTACK % [str(opts[i].name), int(opts[i].hit), str(opts[i].damage)], func(): pick = str(i); _build_bar(), pick == str(i))
		if not u.get("spells", []).is_empty():
			var stext := slots_text(u)
			_btn(game.W.SPELLS + (" " + stext if stext != "" else ""), game.W.TIP_SPELLS, func(): spell_mode = true; _build_bar(), false)
		if u.get("heal") != null and int(u.heal.get("uses", 0)) > 0:
			_btn(str(u.heal.name).to_upper().substr(0, 14), game.W.TIP_HEAL_PICK, func(): pick = "heal"; _build_bar(), pick == "heal")
		_btn(game.W.POTION, game.W.TIP_POTION, func(): pick = "potion"; _build_bar(), pick == "potion")
		if fight.get("units", []).any(func(o): return o.side == u.side and dying(o)):
			_btn(game.W.STABILIZE, game.W.TIP_STABILIZE, func(): pick = "stab"; _build_bar(), pick == "stab")
		if u.get("side", "") == "hero" and fight.get("units", []).any(func(o): return o.side != u.side and not o.get("down", false) and not o.get("fled", false) and not o.get("known", false)):
			_btn(game.W.INSIGHT, game.W.TIP_INSIGHT, func(): pick = "insight"; _build_bar(), pick == "insight")
		if not fight.get("acted", false):
			_btn(game.W.DASH, game.W.TIP_DASH, func(): game.fight_act({"unit": u.id, "dash": true}), false)
		end_btn.text = game.W.END_TURN
		end_btn.tooltip_text = game.W.TIP_END_TURN
		end_btn.pressed.connect(func(): game.fight_act({"unit": u.id, "end": true}))
		end_btn.visible = true
		end_btn.reset_size()
	if gm:
		var gl := Label.new()
		gl.text = game.W.GM_TOOLS
		gl.modulate = Color(1, 1, 1, 0.6)
		gm_bar.add_child(gl)
		_btn(game.W.CONDITION, game.W.TIP_CONDITION, func(): pick = "cond"; cond_unit = ""; _build_bar(), false, gm_bar)
		_btn(game.W.FOES_AI if fight.get("ai", true) else game.W.FOES_GM, game.W.TIP_FOES_MIND, func(): game.fight_ai(not fight.get("ai", true)), false, gm_bar)
		_btn(game.W.END_FIGHT, game.W.TIP_END_FIGHT, func(): game.fight_end(), false, gm_bar).add_theme_color_override("font_color", game.BAD)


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


func _btn(text: String, tip: String, f: Callable, on: bool, into: Container = null) -> Button:
	var b := Button.new()
	b.text = text
	b.tooltip_text = tip
	b.custom_minimum_size = Vector2(0, 13)
	if on:
		b.add_theme_color_override("font_color", game.ACCENT)
	b.pressed.connect(f)
	(into if into != null else bar).add_child(b)
	return b
