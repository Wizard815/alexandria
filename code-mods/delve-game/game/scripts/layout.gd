class_name DelveLayout
extends RefCounted
# Lays the Delve run's rooms out as a dungeon map: rooms are rectangles of floor joined by corridors in a tree.
# Each room's place depends only on the rooms before it (in the Delve page's order) and the run's seed, so a room the
# Game Master adds later never moves the rooms the party already walked. The Game Master can also plan it: a room that
# "opens off" another is placed next to that one, and each room has a kind (hall, stairs, shrine...) the map shows.
# Pure: no nodes, no drawing.

enum { VOID, FLOOR, CORRIDOR, WALL, DOOR }

const MIN_SIZE := 4
const MAX_SIZE := 7
const GAP_MIN := 3
const GAP_MAX := 5
const DIRS := [Vector2i(1, 0), Vector2i(0, 1), Vector2i(-1, 0), Vector2i(0, -1)]

var rects := {}        # room id -> Rect2i (floor cells only)
var order: Array = []   # room ids, in order
var parent := {}       # room id -> parent room id ("" for the first)
var links := {}        # room id -> Array of linked room ids
var corridors := {}    # "a|b" -> Array[Vector2i] cells from a's door to b's door
var cells := {}        # Vector2i -> kind
var cell_room := {}    # Vector2i -> room id (floor and its doors)
var bounds := Rect2i()
var corridor_of := {}  # Vector2i -> [room a, room b] for corridor and door cells
var kinds := {}        # room id -> kind from the plan ("room" when none)


static func hash_int(s: String) -> int:
	# FNV-1a, so a layout is the same on every machine and every Godot build.
	var h := 2166136261
	for b in s.to_utf8_buffer():
		h = ((h ^ b) * 16777619) & 0xFFFFFFFF
	return h


## rooms: [{ id }] in the Delve page's order; plan: { id: { from, kind } } from the Game Master (optional).
static func build(rooms: Array, seed_text: String, plan: Dictionary = {}) -> DelveLayout:
	var l := DelveLayout.new()
	var ids: Array = []
	for r in rooms:
		var id := str(r.get("id", ""))
		if id != "" and not ids.has(id):
			ids.append(id)
	# a room is placed after the room it opens off (rooms with no plan keep the page's order)
	var placed := {}
	var queue := ids.duplicate()
	var guard := 0
	while not queue.is_empty() and guard < 10000:
		guard += 1
		var id: String = queue.pop_front()
		var from := str(plan.get(id, {}).get("from", ""))
		if from != "" and ids.has(from) and not placed.has(from) and from != id:
			queue.append(id)
			continue
		l.kinds[id] = str(plan.get(id, {}).get("kind", "room"))
		l._place(id, seed_text, from if placed.has(from) else "")
		placed[id] = true
	for id in queue:
		l._place(id, seed_text, "")
	# 0.7: loops, a second way between two rooms (the plan's links): a corridor straight across, outside the rooms
	for id in ids:
		for lk in plan.get(id, {}).get("links", []):
			l._link(id, str(lk))
	l._paint()
	return l


func _link(a: String, b: String) -> void:
	if a == b or not rects.has(a) or not rects.has(b) or links[a].has(b):
		return
	if order.find(a) > order.find(b):
		var t := a
		a = b
		b = t
	var path: Array = _elbow(_center(rects[a]), _center(rects[b])).filter(func(c): return not _in_room(c))
	if path.is_empty():
		return
	links[a].append(b)
	links[b].append(a)
	corridors[_key(a, b)] = path


func _in_room(c: Vector2i) -> bool:
	for r in rects.values():
		if r.has_point(c):
			return true
	return false


func _place(id: String, seed_text: String, from := "") -> void:
	if id == "" or rects.has(id):
		return
	var h := hash_int(seed_text + "/" + id)
	var size := Vector2i(MIN_SIZE + h % (MAX_SIZE - MIN_SIZE + 1), MIN_SIZE + (h >> 5) % (MAX_SIZE - MIN_SIZE + 1))
	links[id] = []
	if not kinds.has(id):
		kinds[id] = "room"
	if order.is_empty():
		rects[id] = Rect2i(Vector2i(-size.x / 2, -size.y / 2), size)
		parent[id] = ""
		order.append(id)
		return
	if from != "" and rects.has(from):
		# planned: beside the room it opens off, a little further out if the near spots are taken
		for extra in [0, 3, 6]:
			if _try_beside(id, from, size, h, extra):
				return
		_place_far(id, size, from)
		return
	# branch off one of the last few rooms (seeded), then try the others, newest first
	var first_back := int((h >> 9) % mini(3, order.size()))
	for back in range(order.size()):
		var p: String = order[order.size() - 1 - ((back + first_back) % order.size())]
		if _try_beside(id, p, size, h, 0):
			return
	# nowhere near: far to the east of everything (never fails)
	_place_far(id, size, order[order.size() - 1])


func _try_beside(id: String, p: String, size: Vector2i, h: int, extra: int) -> bool:
	var pr: Rect2i = rects[p]
	for k in range(4):
		var dir: Vector2i = DIRS[(k + (h >> 11)) % 4]
		var gap := GAP_MIN + ((h >> (13 + k)) % (GAP_MAX - GAP_MIN + 1)) + extra
		var slide := int((h >> (17 + k)) % 3) - 1
		var at := Vector2i()
		if dir.x != 0:
			at.x = pr.position.x + pr.size.x + gap if dir.x > 0 else pr.position.x - gap - size.x
			at.y = pr.position.y + (pr.size.y - size.y) / 2 + slide
		else:
			at.y = pr.position.y + pr.size.y + gap if dir.y > 0 else pr.position.y - gap - size.y
			at.x = pr.position.x + (pr.size.x - size.x) / 2 + slide
		var rect := Rect2i(at, size)
		if _fits(rect):
			rects[id] = rect
			parent[id] = p
			links[id].append(p)
			links[p].append(id)
			order.append(id)
			corridors[_key(p, id)] = _corridor(pr, rect, dir)
			return true
	return false


func _place_far(id: String, size: Vector2i, p: String) -> void:
	var far := Rect2i(Vector2i(_right_edge() + GAP_MAX, 0), size)
	rects[id] = far
	parent[id] = p
	links[id].append(p)
	links[p].append(id)
	order.append(id)
	corridors[_key(p, id)] = _elbow(_center(rects[p]), _center(far))


func _right_edge() -> int:
	var x := 0
	for r in rects.values():
		x = max(x, r.position.x + r.size.x)
	return x


func _fits(rect: Rect2i) -> bool:
	var grown := rect.grow(2)
	for r in rects.values():
		if grown.intersects(r):
			return false
	for path in corridors.values():
		for c in path:
			if rect.grow(1).has_point(c):
				return false
	return true


static func _key(a: String, b: String) -> String:
	return a + "|" + b if a < b else b + "|" + a


static func _center(r: Rect2i) -> Vector2i:
	return r.position + r.size / 2


func _corridor(a: Rect2i, b: Rect2i, dir: Vector2i) -> Array:
	# a straight run out of a's side, a jog if the rooms do not line up, then straight into b
	var path: Array = []
	if dir.x != 0:
		var lo: int = max(a.position.y, b.position.y)
		var hi: int = min(a.position.y + a.size.y, b.position.y + b.size.y) - 1
		var y0 := clampi(_center(a).y, a.position.y, a.position.y + a.size.y - 1)
		var y1 := clampi(_center(b).y, b.position.y, b.position.y + b.size.y - 1)
		if lo <= hi:
			y0 = (lo + hi) / 2
			y1 = y0
		var x0 := a.position.x + a.size.x if dir.x > 0 else a.position.x - 1
		var x1 := b.position.x - 1 if dir.x > 0 else b.position.x + b.size.x
		var mid := (x0 + x1) / 2
		var x := x0
		while x != mid:
			path.append(Vector2i(x, y0)); x += dir.x
		path.append(Vector2i(mid, y0))
		var y := y0
		while y != y1:
			y += signi(y1 - y0); path.append(Vector2i(mid, y))
		x = mid
		while x != x1:
			x += dir.x; path.append(Vector2i(x, y1))
	else:
		var lo2: int = max(a.position.x, b.position.x)
		var hi2: int = min(a.position.x + a.size.x, b.position.x + b.size.x) - 1
		var xa := clampi(_center(a).x, a.position.x, a.position.x + a.size.x - 1)
		var xb := clampi(_center(b).x, b.position.x, b.position.x + b.size.x - 1)
		if lo2 <= hi2:
			xa = (lo2 + hi2) / 2
			xb = xa
		var ya := a.position.y + a.size.y if dir.y > 0 else a.position.y - 1
		var yb := b.position.y - 1 if dir.y > 0 else b.position.y + b.size.y
		var mid2 := (ya + yb) / 2
		var yy := ya
		while yy != mid2:
			path.append(Vector2i(xa, yy)); yy += dir.y
		path.append(Vector2i(xa, mid2))
		var xx := xa
		while xx != xb:
			xx += signi(xb - xa); path.append(Vector2i(xx, mid2))
		yy = mid2
		while yy != yb:
			yy += dir.y; path.append(Vector2i(xb, yy))
	return path


static func _elbow(a: Vector2i, b: Vector2i) -> Array:
	var path: Array = []
	var x := a.x
	while x != b.x:
		x += signi(b.x - a.x); path.append(Vector2i(x, a.y))
	var y := a.y
	while y != b.y:
		y += signi(b.y - a.y); path.append(Vector2i(b.x, y))
	return path


func _paint() -> void:
	cells.clear()
	cell_room.clear()
	for id in order:
		var r: Rect2i = rects[id]
		for x in range(r.position.x, r.position.x + r.size.x):
			for y in range(r.position.y, r.position.y + r.size.y):
				cells[Vector2i(x, y)] = FLOOR
				cell_room[Vector2i(x, y)] = id
	corridor_of.clear()
	for key in corridors.keys():
		for c in corridors[key]:
			if not cells.has(c):
				cells[c] = CORRIDOR
			if not corridor_of.has(c):
				corridor_of[c] = key.split("|")
	# a corridor cell that touches a room's floor is that room's door
	for key in corridors.keys():
		for c in corridors[key]:
			if cells.get(c) != CORRIDOR:
				continue
			for d in DIRS:
				if cells.get(c + d) == FLOOR:
					cells[c] = DOOR
					cell_room[c] = cell_room[c + d]
					break
	var walls: Array = []
	for c in cells.keys():
		for dx in range(-1, 2):
			for dy in range(-1, 2):
				var n: Vector2i = c + Vector2i(dx, dy)
				if not cells.has(n):
					walls.append(n)
	for w in walls:
		cells[w] = WALL
	var first := true
	for c in cells.keys():
		if first:
			bounds = Rect2i(c, Vector2i.ONE); first = false
		else:
			bounds = bounds.expand(c).expand(c + Vector2i.ONE)


func center_of(id: String) -> Vector2i:
	return _center(rects[id]) if rects.has(id) else Vector2i.ZERO


## The rooms from a to b through the corridors (both ends included), or [] if they are not joined.
func room_path(a: String, b: String) -> Array:
	if not rects.has(a) or not rects.has(b):
		return []
	var prev := {a: ""}
	var queue := [a]
	while not queue.is_empty():
		var cur: String = queue.pop_front()
		if cur == b:
			break
		for n in links[cur]:
			if not prev.has(n):
				prev[n] = cur
				queue.append(n)
	if not prev.has(b):
		return []
	var out := [b]
	while out[0] != a:
		out.push_front(prev[out[0]])
	return out


## The cells to walk from room a's centre to room b's (a neighbour), through their corridor.
func walk_cells(a: String, b: String) -> Array:
	var key := _key(a, b)
	if not corridors.has(key):
		return [center_of(b)]
	var path: Array = corridors[key].duplicate()
	# corridors are stored from the first-placed room to the later one
	if order.find(a) > order.find(b):
		path.reverse()
	if path.is_empty():
		return [center_of(b)]
	var out: Array = _elbow(center_of(a), path[0])
	out.append_array(path.slice(1))
	out.append_array(_elbow(path[path.size() - 1], center_of(b)))
	return out


## Which room's corridors a corridor cell belongs to (both ends), for showing only corridors the party has seen.
func corridor_ends(c: Vector2i) -> Array:
	return corridor_of.get(c, [])
