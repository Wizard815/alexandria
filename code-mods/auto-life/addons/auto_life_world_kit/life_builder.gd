class_name LifeBuilder
extends RefCounted
## The world builder (owner, 2026-12-13): a TTRPG world comes only from the GM's LegendKeeper export and its map
## image. The export gives the pins (towns, places) and the region outlines; everything about the land is a LAYER on
## a grid laid over the map image: water, height, biome. Each layer starts as a guess read from the picture's colours,
## and the GM (or an agent) paints over it. Roads are proposed over the land and edited the same way. Nothing here
## invents lore: names, kinds and regions come from the export; the guesses are only about the drawn land.
##
## The steps, each usable alone:
##   map_from_lk(lk, name)        the map documents in a .lk export (gzipped JSON, or its parsed Dictionary):
##                                  [{ name, size [w, h], pins [{ type, name, page, page_path, folder, hidden, pixel, polygon }] }]
##   guess(img, cell)             layers from the picture: { w, h, cell, water, height, biome } (PackedByteArrays, w*h)
##   paint(layers, layer, cells, value)   the GM's or an agent's brush: sets cells [[x, y], ...] of one layer
##   places(pins, layers, opts)   places from the pins (pins on water moved to the nearest land), regions from outlines
##   roads(places, layers, opts)  proposed links over the land (A*), sea links where no land way is short enough
##   world(layers, places, links, opts)   the map half of an Auto-Life world: places, links, terrain (+ settings)
##   preview(layers, places, links)       an Image to check the guesses by eye
##
## Biome ids (BIOMES): 0 water, 1 plains, 2 forest, 3 hills, 4 mountains, 5 snow, 6 desert, 7 wetland.
## Height: 0 sea level .. 255 the highest peak; opts.peak_m says how many metres 255 is (default 3000).

const BIOMES := ["water", "plains", "forest", "hills", "mountains", "snow", "desert", "wetland"]
const WATER := 0
const PLAINS := 1
const FOREST := 2
const HILLS := 3
const MOUNTAINS := 4
const SNOW := 5
const DESERT := 6
const WETLAND := 7
## How much slower a road is through each biome (travel factor), and how hard a cell is to cross when routing.
## A pin's kind from its LegendKeeper page's folder path (first match wins); a GM's world can pass its own.
const KIND_RULES := [{ "match": "/dungeons/", "kind": "dungeon" }, { "match": "/ruins/", "kind": "ruin" }, { "match": "/camps/", "kind": "camp" },
	{ "match": "/villages/", "kind": "village" }, { "match": "/forts/", "kind": "fort" }]
const SLOW := { "plains": 1.0, "forest": 1.2, "hills": 1.3, "mountains": 1.7, "snow": 2.0, "desert": 1.3, "wetland": 1.5 }


# ---- the .lk export ---------------------------------------------------------------------------------------------------

## The map documents of a LegendKeeper export. `lk` is the file's bytes (gzipped or plain JSON) or the parsed export.
## Pixels are on the full-size map image (LegendKeeper keeps positions as lat/lng at its deepest zoom).
static func map_from_lk(lk, only := "") -> Array:
	var data = lk
	if lk is PackedByteArray:
		var raw: PackedByteArray = lk
		if raw.size() > 2 and raw[0] == 0x1f and raw[1] == 0x8b:
			raw = raw.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
		data = JSON.parse_string(raw.get_string_from_utf8())
	if not (data is Dictionary):
		return []
	var names := {}
	var parent := {}
	var hidden := {}
	for r in data.get("resources", []):
		names[str(r.get("id", ""))] = str(r.get("name", ""))
		parent[str(r.get("id", ""))] = str(r.get("parentId", "")) if r.get("parentId") != null else ""
		if r.get("isHidden", false):
			hidden[str(r.get("id", ""))] = true
	var out := []
	for r in data.get("resources", []):
		for doc in r.get("documents", []):
			var m = doc.get("map")
			var content = doc.get("content")
			if doc.get("type") != "map" or not (m is Dictionary) or not (content is Dictionary):
				continue
			if only != "" and str(r.get("name", "")).to_lower() != only.to_lower():
				continue
			var zoom := pow(2, int(m.get("max_zoom", 0)))
			var folders := {}
			for q in content.get("pins", []):
				if q.get("type") == "folder":
					folders[q.get("id")] = str(q.get("name", ""))
			var pins := []
			for q in content.get("pins", []):
				if q.get("type") == "folder":
					continue
				var rid := str(q.get("uri", "")).replace("lk://resources/", "")
				# The page's folder path, and hidden if the page or any folder above it is.
				var path := []
				var up := rid
				var under_hidden := false
				var guard := 0
				while up != "" and names.has(up) and guard < 40:
					path.push_front(names[up])
					under_hidden = under_hidden or hidden.has(up)
					up = parent.get(up, "")
					guard += 1
				var pin := { "type": str(q.get("type", "pin")), "name": str(q.get("name", "")), "page": names.get(rid, ""), "page_id": rid if names.has(rid) else "",
					"page_path": "/".join(path), "folder": folders.get(q.get("parentId"), ""), "hidden": under_hidden or bool(q.get("isHidden", false)) }
				if q.get("pos") is Array and q.pos.size() == 2:
					pin.pixel = [roundi(float(q.pos[1]) * zoom), roundi(-float(q.pos[0]) * zoom)]
				if q.get("polygon") is Array:
					var poly := []
					for p in q.polygon:
						poly.append([roundi(float(p[1]) * zoom), roundi(-float(p[0]) * zoom)])
					pin.polygon = poly
				pins.append(pin)
			out.append({ "name": str(r.get("name", "")), "size": [int(m.get("max_x", 0)) - int(m.get("min_x", 0)), int(m.get("max_y", 0)) - int(m.get("min_y", 0))], "pins": pins })
	return out


# ---- layers from the picture -------------------------------------------------------------------------------------------

## Guesses the layers from the map image, one cell per `cell` pixels. The sea is the colour round the image's edge;
## water is that colour (or its hue: the glow along a coast) joined to the edge, plus big patches of it inside the land
## (lakes). On land: grey-white and
## bright = snow, grey = mountains, dark and green = forest, pale yellow-brown = desert, the rest plains; hills ring
## the mountains. Height grows with the distance from the coast and jumps on mountains and snow, then is smoothed.
static func guess(img: Image, cell := 8) -> Dictionary:
	var w := maxi(1, img.get_width() / cell)
	var h := maxi(1, img.get_height() / cell)
	var small := img.duplicate() as Image
	if small.is_compressed():
		small.decompress()
	small.convert(Image.FORMAT_RGB8)
	small.resize(w, h, Image.INTERPOLATE_LANCZOS)
	var n := w * h
	var cols: Array[Color] = []
	cols.resize(n)
	for y in h:
		for x in w:
			cols[y * w + x] = small.get_pixel(x, y)
	# The sea colour: the median of the edge cells, channel by channel.
	var rs := []; var gs := []; var bs := []
	for i in n:
		var x := i % w
		var y := i / w
		if x == 0 or y == 0 or x == w - 1 or y == h - 1:
			rs.append(cols[i].r); gs.append(cols[i].g); bs.append(cols[i].b)
	rs.sort(); gs.sort(); bs.sort()
	var sea := Color(rs[rs.size() / 2], gs[gs.size() / 2], bs[bs.size() / 2])
	var near_sea := PackedByteArray(); near_sea.resize(n)
	for i in n:
		var c := cols[i]
		var d := Vector3(c.r - sea.r, c.g - sea.g, c.b - sea.b).length()
		# Like the sea colour, or of the sea's hue (a lighter glow along the coast, a paler lake) with some colour in it.
		var sea_hue := absf(c.h - sea.h) < 0.09 and c.s > 0.1 and sea.s > 0.08
		near_sea[i] = 1 if d < 0.11 or sea_hue else 0
	# Sea: like the sea colour and joined to the edge. Lakes: like it, inside, at least 6 cells big.
	var water := PackedByteArray(); water.resize(n)
	var queue := []
	for i in n:
		var x := i % w
		var y := i / w
		if near_sea[i] and (x == 0 or y == 0 or x == w - 1 or y == h - 1):
			water[i] = 1
			queue.append(i)
	_flood(queue, water, near_sea, w, h)
	var seen := water.duplicate()
	for i in n:
		if near_sea[i] and not seen[i]:
			var blob := [i]
			seen[i] = 1
			var k := 0
			while k < blob.size():
				var j: int = blob[k]
				k += 1
				for nb in _nbrs(j, w, h):
					if near_sea[nb] and not seen[nb]:
						seen[nb] = 1
						blob.append(nb)
			if blob.size() >= 6:
				for j in blob:
					water[j] = 1
	# Thin lines drawn on the sea (a hex grid, a border, a label's outline) are not land. Opening: land that touches
	# water anywhere round it goes (lines up to two cells thick vanish), then the coast grows back one step, but only
	# onto what was land before.
	var eroded := water.duplicate()
	for i in n:
		if not water[i]:
			for nb in _nbrs(i, w, h, true):
				if water[nb]:
					eroded[i] = 1
					break
	var opened := eroded.duplicate()
	for i in n:
		if eroded[i] and not water[i]:
			for nb in _nbrs(i, w, h, true):
				if not eroded[nb]:
					opened[i] = 0
					break
	water = opened
	# Specks of land left on the sea (a grid's crossings, a stray mark): fewer than 4 cells together become water.
	var looked := water.duplicate()
	for i in n:
		if looked[i]:
			continue
		var blob := [i]
		looked[i] = 1
		var k := 0
		while k < blob.size():
			var j: int = blob[k]
			k += 1
			for nb in _nbrs(j, w, h, true):
				if not looked[nb]:
					looked[nb] = 1
					blob.append(nb)
		if blob.size() < 4:
			for j in blob:
				water[j] = 1
	# Biomes on land, from hue, saturation and value.
	var biome := PackedByteArray(); biome.resize(n)
	for i in n:
		if water[i]:
			biome[i] = WATER
			continue
		var c := cols[i]
		if c.s < 0.14 and c.v > 0.78:
			biome[i] = SNOW
		elif c.s < 0.2 and c.v > 0.45:
			biome[i] = MOUNTAINS
		elif c.v < 0.42 and c.h > 0.14 and c.h < 0.45:
			biome[i] = FOREST
		elif c.v < 0.3:
			biome[i] = FOREST
		elif c.h > 0.07 and c.h < 0.14 and c.s < 0.45 and c.v > 0.6:
			biome[i] = DESERT
		else:
			biome[i] = PLAINS
	# Each cell takes the most common biome round it (a drawn road, border, town icon or label is not a biome).
	var tidy := biome.duplicate()
	for i in n:
		if water[i]:
			continue
		var count := { biome[i]: 1 }
		for nb in _nbrs(i, w, h, true):
			if not water[nb]:
				count[biome[nb]] = int(count.get(biome[nb], 0)) + 1
		var best := biome[i]
		var most := 0
		for b in count:
			if count[b] > most:
				most = count[b]; best = b
		tidy[i] = best
	biome = tidy
	# Hills: land next to mountains.
	var hills := biome.duplicate()
	for i in n:
		if biome[i] == PLAINS or biome[i] == FOREST:
			for nb in _nbrs(i, w, h, true):
				if biome[nb] == MOUNTAINS or biome[nb] == SNOW:
					hills[i] = HILLS
					break
	biome = hills
	# Height: distance from the coast, raised by the biome, smoothed twice.
	var coast := _distance(water, w, h)
	var height := PackedFloat32Array(); height.resize(n)
	for i in n:
		if water[i]:
			continue
		var base := minf(60.0, 4.0 + coast[i] * 2.0)
		match int(biome[i]):
			HILLS: base += 50.0
			MOUNTAINS: base += 130.0
			SNOW: base += 170.0
		height[i] = base
	for _pass in 2:
		var next := height.duplicate()
		for i in n:
			if water[i]:
				continue
			var sum := height[i]
			var k := 1
			for nb in _nbrs(i, w, h, true):
				if not water[nb]:
					sum += height[nb]; k += 1
			next[i] = sum / k
		height = next
	var hb := PackedByteArray(); hb.resize(n)
	for i in n:
		hb[i] = 0 if water[i] else clampi(roundi(height[i]), 1, 255)
	return { "w": w, "h": h, "cell": cell, "water": water, "height": hb, "biome": biome, "sea_colour": sea.to_html(false) }


## The brush: sets `value` in `layer` ("water", "height" or "biome") on each cell [x, y]. Painting water sets the biome
## to water and the height to 0; painting land on water makes it plains at height 10. Returns how many cells changed.
static func paint(layers: Dictionary, layer: String, cells: Array, value: int) -> int:
	var w: int = layers.w
	var h: int = layers.h
	var changed := 0
	for c in cells:
		var x := int(c[0])
		var y := int(c[1])
		if x < 0 or y < 0 or x >= w or y >= h:
			continue
		var i := y * w + x
		match layer:
			"water":
				var wet := 1 if value else 0
				if layers.water[i] == wet:
					continue
				layers.water[i] = wet
				layers.biome[i] = WATER if wet else PLAINS
				layers.height[i] = 0 if wet else 10
			"height":
				if layers.water[i] or layers.height[i] == clampi(value, 1, 255):
					continue
				layers.height[i] = clampi(value, 1, 255)
			"biome":
				var b := clampi(value, 0, BIOMES.size() - 1)
				if layers.biome[i] == b:
					continue
				layers.biome[i] = b
				layers.water[i] = 1 if b == WATER else 0
				if b == WATER:
					layers.height[i] = 0
				elif layers.height[i] == 0:
					layers.height[i] = 10
			_:
				continue
		changed += 1
	return changed


# ---- places and roads -------------------------------------------------------------------------------------------------

## Places from the map's pins. Region outlines are regions, and so are labels (a map's region names; opts
## labels_are_regions false makes labels places). Hidden pins (or pins of pages under a hidden folder) stay out unless
## opts.dm. A place's region: a region named in its page's folder path, else the outline it lies in, else the nearest
## region label, else its pin folder. Its kind: the
## GM's own (opts.kinds { pin name: kind }), else the first KIND_RULES match on the page's folder path, else town.
## opts: { image_size [w, h] and size [w, h] (pins are on the map's full size), dm, kinds, kind_rules, labels_are_regions }.
## Each place: { id, name, kind, region, at [x, y] (pixels on the image), cell [x, y], page }.
static func places(pins: Array, layers: Dictionary, opts := {}) -> Dictionary:
	var scale := 1.0
	if opts.get("size") is Array and opts.get("image_size") is Array and float(opts.size[0]) > 0:
		scale = float(opts.image_size[0]) / float(opts.size[0])
	var regions := []
	var labels := []
	for p in pins:
		if p.get("hidden", false) and not opts.get("dm", false):
			continue
		if p.get("polygon") is Array:
			var poly := PackedVector2Array()
			for q in p.polygon:
				poly.append(Vector2(q[0], q[1]) * scale)
			regions.append({ "id": _id(str(p.name)), "name": str(p.name), "page": p.get("page", ""), "polygon": poly })
		elif p.get("type") == "label" and p.get("pixel") is Array and opts.get("labels_are_regions", true):
			labels.append({ "id": _id(str(p.name)), "name": str(p.name), "page": p.get("page", ""), "at": Vector2(p.pixel[0], p.pixel[1]) * scale })
	var out := []
	var used := {}
	var kinds: Dictionary = opts.get("kinds", {})
	var kind_rules: Array = opts.get("kind_rules", KIND_RULES)
	for p in pins:
		if p.get("polygon") is Array or not (p.get("pixel") is Array) or str(p.get("name", "")).strip_edges() == "":
			continue
		if p.get("type") == "label" and opts.get("labels_are_regions", true):
			continue
		if p.get("hidden", false) and not opts.get("dm", false):
			continue
		var at := Vector2(p.pixel[0], p.pixel[1]) * scale
		var region := ""
		# The page's folders name its region (…/Regions/Texas/Austino), when a region of that name is on the map.
		var segs: PackedStringArray = str(p.get("page_path", "")).split("/")
		for k in range(segs.size() - 2, -1, -1):
			var sid := _id(segs[k])
			if regions.any(func(r): return r.id == sid) or labels.any(func(l): return l.id == sid):
				region = sid
				break
		for r in regions:
			if region != "":
				break
			if Geometry2D.is_point_in_polygon(at, r.polygon):
				region = r.id
				break
		if region == "" and not labels.is_empty():
			var best = labels[0]
			for l in labels:
				if l.at.distance_to(at) < best.at.distance_to(at):
					best = l
			region = best.id
		if region == "" and str(p.get("folder", "")) != "":
			region = _id(str(p.folder))
		var kind := str(kinds.get(str(p.name), ""))
		if kind == "":
			kind = "town"
			for rule in kind_rules:
				if str(p.get("page_path", "")).to_lower().contains(str(rule.match).to_lower()):
					kind = str(rule.kind)
					break
		var id := _id(str(p.name))
		while used.has(id):
			id += "_2"
		used[id] = true
		var cell := _land_cell(layers, Vector2i(int(at.x) / int(layers.cell), int(at.y) / int(layers.cell)))
		out.append({ "id": id, "name": str(p.name), "kind": kind, "region": region if region != "" else "wild",
			"at": [roundi(at.x), roundi(at.y)], "cell": [cell.x, cell.y], "page": p.get("page", ""), "page_id": p.get("page_id", "") })
	var reg_out := []
	for r in regions:
		reg_out.append({ "id": r.id, "name": r.name, "page": r.page })
	for l in labels:
		reg_out.append({ "id": l.id, "name": l.name, "page": l.page, "at": [roundi(l.at.x), roundi(l.at.y)] })
	return { "places": out, "regions": reg_out }


## Proposed roads. Each place is joined to its `near` (3) nearest places that a land way reaches within `max_km`
## (A* over the land, cost by biome and climb); a road that would pass right by another place is left out, so roads
## chain from town to town. A place with no land road gets a sea link to its nearest place. opts: { km_per_px
## (required for days), km_per_day (30), near (3), max_km (250), peak_m (3000) }.
## Each link: { a, b, by: "road" | "sea", days, km, top (metres), terrain (the slowest biome on the way), path [[x, y]] }.
static func roads(places_list: Array, layers: Dictionary, opts := {}) -> Array:
	var w: int = layers.w
	var h: int = layers.h
	var km_cell := float(opts.get("km_per_px", 1.0)) * float(layers.cell)
	var per_day := float(opts.get("km_per_day", 30.0))
	var near := int(opts.get("near", 3))
	var max_cells := float(opts.get("max_km", 250.0)) / km_cell
	var peak := float(opts.get("peak_m", 3000.0))
	var cell_of := {}
	for p in places_list:
		cell_of[p.id] = Vector2i(p.cell[0], p.cell[1])
	var grid := _grid(layers)
	var links := []
	var have := {}
	for p in places_list:
		var others := places_list.filter(func(q): return q.id != p.id)
		others.sort_custom(func(a, b): return Vector2(cell_of[a.id]).distance_to(cell_of[p.id]) < Vector2(cell_of[b.id]).distance_to(cell_of[p.id]))
		var joined := 0
		for q in others:
			if joined >= near or Vector2(cell_of[q.id]).distance_to(cell_of[p.id]) > max_cells:
				break
			var key := [p.id, q.id] if p.id < q.id else [q.id, p.id]
			if have.has(str(key)):
				joined += 1
				continue
			var path := _astar(grid, cell_of[p.id], cell_of[q.id], max_cells * 1.6)
			if path.is_empty():
				continue
			# Passing right by a third place: that place should be on the way, so no direct road.
			var by_other := false
			for r in places_list:
				if r.id == p.id or r.id == q.id:
					continue
				var rc: Vector2i = cell_of[r.id]
				for k in range(2, path.size() - 2):
					if Vector2(path[k]).distance_to(rc) <= 1.5:
						by_other = true
						break
				if by_other:
					break
			if by_other:
				continue
			have[str(key)] = true
			joined += 1
			links.append(_link(key[0], key[1], path, layers, km_cell, per_day, peak, "road"))
	# Places no road reaches: a sea link to the nearest place.
	var reached := {}
	for l in links:
		reached[l.a] = true; reached[l.b] = true
	for p in places_list:
		if reached.has(p.id) or places_list.size() < 2:
			continue
		var best = null
		for q in places_list:
			if q.id != p.id and (best == null or Vector2(cell_of[q.id]).distance_to(cell_of[p.id]) < Vector2(cell_of[best.id]).distance_to(cell_of[p.id])):
				best = q
		var key := [p.id, best.id] if p.id < best.id else [best.id, p.id]
		if have.has(str(key)):
			continue
		have[str(key)] = true
		reached[p.id] = true
		links.append(_link(key[0], key[1], [cell_of[key[0]], cell_of[key[1]]], layers, km_cell, per_day * 2.0, peak, "sea"))
	return links


## The map half of an Auto-Life world: places (with biome and position), links (days, top, terrain) and the terrain
## settings, plus "builder" (the layers' size and settings, for the GM page). Merge it over a world's other data.
static func world(layers: Dictionary, places_list: Array, links: Array, opts := {}) -> Dictionary:
	var out_places := []
	for p in places_list:
		var i: int = p.cell[1] * layers.w + p.cell[0]
		out_places.append({ "id": p.id, "name": p.name, "kind": p.kind, "region": p.region, "at": p.at, "biome": BIOMES[layers.biome[i]] })
	var out_links := []
	for l in links:
		var e := { "a": l.a, "b": l.b, "by": l.by, "days": l.days }
		if l.by == "road":
			e.top = l.top
			if l.terrain != "plains":
				e.terrain = l.terrain
		out_links.append(e)
	return {
		"places": out_places, "links": out_links,
		"terrain": { "factor": SLOW, "climb_per_100m": 0.02, "from_biome": true },
		"builder": { "w": layers.w, "h": layers.h, "cell": layers.cell, "km_per_px": opts.get("km_per_px", 1.0), "peak_m": opts.get("peak_m", 3000.0) },
	}


## A picture of the layers for checking by eye: biome colours, darker by height, roads white, sea links dashed blue,
## places as red dots.
static func preview(layers: Dictionary, places_list := [], links := [], scale := 2) -> Image:
	var tint := [Color(0.2, 0.35, 0.55), Color(0.62, 0.7, 0.38), Color(0.2, 0.45, 0.22), Color(0.6, 0.55, 0.35), Color(0.5, 0.47, 0.45), Color(0.95, 0.95, 0.97), Color(0.85, 0.75, 0.5), Color(0.35, 0.5, 0.45)]
	var w: int = layers.w
	var h: int = layers.h
	var img := Image.create(w * scale, h * scale, false, Image.FORMAT_RGB8)
	for y in h:
		for x in w:
			var i := y * w + x
			var c: Color = tint[layers.biome[i]]
			if not layers.water[i]:
				c = c.lerp(Color.BLACK, float(layers.height[i]) / 255.0 * 0.35)
			img.fill_rect(Rect2i(x * scale, y * scale, scale, scale), c)
	for l in links:
		var col := Color.WHITE if l.by == "road" else Color(0.5, 0.75, 1.0)
		for k in range(l.path.size()):
			if l.by == "sea" and k % 2:
				continue
			var p: Vector2i = l.path[k]
			img.fill_rect(Rect2i(p.x * scale, p.y * scale, scale, scale), col)
	for p in places_list:
		img.fill_rect(Rect2i(p.cell[0] * scale - scale, p.cell[1] * scale - scale, scale * 3, scale * 3), Color(0.9, 0.1, 0.1))
	return img


## Layers to and from plain data (for saving next to a world, or sending to a page): bytes as base64.
static func pack(layers: Dictionary) -> Dictionary:
	return { "w": layers.w, "h": layers.h, "cell": layers.cell, "water": Marshalls.raw_to_base64(layers.water),
		"height": Marshalls.raw_to_base64(layers.height), "biome": Marshalls.raw_to_base64(layers.biome) }

static func unpack(d: Dictionary) -> Dictionary:
	return { "w": int(d.w), "h": int(d.h), "cell": int(d.cell), "water": Marshalls.base64_to_raw(str(d.water)),
		"height": Marshalls.base64_to_raw(str(d.height)), "biome": Marshalls.base64_to_raw(str(d.biome)) }


# ---- helpers ----------------------------------------------------------------------------------------------------------

static func _id(name: String) -> String:
	var s := name.to_lower().strip_edges()
	var out := ""
	for ch in s:
		out += ch if (ch >= "a" and ch <= "z") or (ch >= "0" and ch <= "9") else "_"
	while out.contains("__"):
		out = out.replace("__", "_")
	return out.trim_prefix("_").trim_suffix("_")


static func _nbrs(i: int, w: int, h: int, diag := false) -> Array:
	var x := i % w
	var y := i / w
	var out := []
	for d in ([Vector2i(1, 0), Vector2i(-1, 0), Vector2i(0, 1), Vector2i(0, -1)] + ([Vector2i(1, 1), Vector2i(-1, 1), Vector2i(1, -1), Vector2i(-1, -1)] if diag else [])):
		var nx: int = x + d.x
		var ny: int = y + d.y
		if nx >= 0 and ny >= 0 and nx < w and ny < h:
			out.append(ny * w + nx)
	return out


static func _flood(queue: Array, mark: PackedByteArray, allowed: PackedByteArray, w: int, h: int) -> void:
	var k := 0
	while k < queue.size():
		var i: int = queue[k]
		k += 1
		for nb in _nbrs(i, w, h):
			if allowed[nb] and not mark[nb]:
				mark[nb] = 1
				queue.append(nb)


## Steps from each land cell to the nearest water cell (0 on water).
static func _distance(water: PackedByteArray, w: int, h: int) -> PackedInt32Array:
	var n := w * h
	var dist := PackedInt32Array(); dist.resize(n); dist.fill(-1)
	var queue := []
	for i in n:
		if water[i]:
			dist[i] = 0
			queue.append(i)
	var k := 0
	while k < queue.size():
		var i: int = queue[k]
		k += 1
		for nb in _nbrs(i, w, h):
			if dist[nb] < 0:
				dist[nb] = dist[i] + 1
				queue.append(nb)
	for i in n:
		if dist[i] < 0:
			dist[i] = 255
	return dist


## The nearest land cell to `c` (a pin drawn just off the coast).
static func _land_cell(layers: Dictionary, c: Vector2i) -> Vector2i:
	var w: int = layers.w
	var h: int = layers.h
	c = Vector2i(clampi(c.x, 0, w - 1), clampi(c.y, 0, h - 1))
	if not layers.water[c.y * w + c.x]:
		return c
	for r in range(1, 12):
		for dy in range(-r, r + 1):
			for dx in range(-r, r + 1):
				var x := c.x + dx
				var y := c.y + dy
				if x >= 0 and y >= 0 and x < w and y < h and not layers.water[y * w + x]:
					return Vector2i(x, y)
	return c


## A* over land cells (8 ways), on Godot's AStarGrid2D: water is solid, a cell's weight is its biome's slowness plus
## its height (climbing). Built once per roads() call.
static func _grid(layers: Dictionary) -> AStarGrid2D:
	var w: int = layers.w
	var h: int = layers.h
	var g := AStarGrid2D.new()
	g.region = Rect2i(0, 0, w, h)
	g.diagonal_mode = AStarGrid2D.DIAGONAL_MODE_ONLY_IF_NO_OBSTACLES
	g.default_compute_heuristic = AStarGrid2D.HEURISTIC_OCTILE
	g.default_estimate_heuristic = AStarGrid2D.HEURISTIC_OCTILE
	g.update()
	for y in h:
		for x in w:
			var i := y * w + x
			if layers.water[i]:
				g.set_point_solid(Vector2i(x, y), true)
			else:
				g.set_point_weight_scale(Vector2i(x, y), float(SLOW.get(BIOMES[layers.biome[i]], 1.0)) + float(layers.height[i]) / 120.0)
	return g


## The land way from one cell to another, or [] when there is none within `limit` cells.
static func _astar(grid: AStarGrid2D, from: Vector2i, to: Vector2i, limit: float) -> Array:
	if grid.is_point_solid(from) or grid.is_point_solid(to):
		return []
	var path := Array(grid.get_id_path(from, to))
	if path.is_empty() or path.size() > limit * 1.5:
		return []
	return path


static func _link(a: String, b: String, path: Array, layers: Dictionary, km_cell: float, per_day: float, peak: float, by: String) -> Dictionary:
	var km := 0.0
	var top := 0
	var slowest := "plains"
	for k in path.size():
		var p: Vector2i = path[k]
		if k > 0:
			km += Vector2(p).distance_to(path[k - 1]) * km_cell
		if by == "road":
			var i: int = p.y * layers.w + p.x
			top = maxi(top, layers.height[i])
			var bname: String = BIOMES[layers.biome[i]]
			if bname != "water" and float(SLOW.get(bname, 1.0)) > float(SLOW.get(slowest, 1.0)):
				slowest = bname
	return { "a": a, "b": b, "by": by, "km": snappedf(km, 0.1), "days": snappedf(maxf(0.1, km / per_day), 0.1),
		"top": roundi(top / 255.0 * peak), "terrain": slowest, "path": path }
