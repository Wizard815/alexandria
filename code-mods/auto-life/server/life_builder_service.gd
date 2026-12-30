class_name LifeBuilderService
extends RefCounted
## The world builder's requests (LifeBuilder does the work): one draft per table world, kept next to it as
## <data>/<id>/builder.json, so a GM can build over several sittings and an agent can help between them.
##
##   GET  /w/<id>/builder                       the draft: settings, maps, places, links, gm edits (?layers=1 adds them)
##   POST /w/<id>/builder/lk       { lk (base64 .lk), map }   the export's maps (names), and the chosen map's pins
##   POST /w/<id>/builder/image    { image (base64), cell }   the map picture: first guesses of every layer
##   POST /w/<id>/builder/settings { km_per_px, km_per_day, peak_m, near, max_km, dm, kinds, labels_are_regions }
##   POST /w/<id>/builder/scale    { a, b, km }               km_per_px from two places and the distance between them
##   POST /w/<id>/builder/paint    { layer, cells [[x, y]] | rect [x0, y0, x1, y1], value }   the brush
##   POST /w/<id>/builder/place    { name, kind, at [x, y], region } adds a place | { id, remove: true } | { id, kind }
##   POST /w/<id>/builder/roads    {}                        proposes roads again (the GM's own roads and removals kept)
##   POST /w/<id>/builder/road     { a, b, by, days } adds or changes one | { a, b, remove: true }
##   GET  /w/<id>/builder/lore                               the first guess of sides, people, towns and goods from the
##                                                           export's tags and Facts, with why ("notes")
##   POST /w/<id>/builder/lore     { kind: side | person | town, id, set {...} | remove | reset }   the GM's change
##   GET  /w/<id>/builder/preview                            { png (base64) }: the layers, roads and places
##   POST /w/<id>/builder/build    { seed }                  makes the table world from the draft (replaces the world)
##
## Places come from the export's pins; the GM's added places, kind changes and removals are kept in "gm" and laid over
## the pins every time, so a newer export (or new pins) never undoes them. The same for roads.

var service  # LifeService (for the world's folder and making the world)

const DEFAULT := { "conflict": "quiet", "systems": "standard", "km_per_px": 0.5, "km_per_day": 30.0, "peak_m": 3000.0, "near": 3, "max_km": 250.0, "dm": false, "kinds": {}, "labels_are_regions": true,
	"north_c": 4.0, "south_c": 17.0, "weather": true }


func _init(s) -> void:
	service = s


func handle(id: String, method: String, op: String, query: Dictionary, body: Dictionary) -> Array:
	var d := _load(id)
	match [method, op]:
		["GET", ""]:
			return [200, _view(d, query.get("layers", "") == "1")]
		["POST", "lk"]:
			var raw := Marshalls.base64_to_raw(str(body.get("lk", "")))
			var maps := LifeBuilder.map_from_lk(raw)
			if maps.is_empty():
				return [400, { "error": "no maps in that export (send the .lk file as base64 in lk)" }]
			var want := str(body.get("map", ""))
			var chosen = null
			for m in maps:
				if want == "" and maps.size() == 1 or m.name.to_lower() == want.to_lower():
					chosen = m
					break
			var names := maps.map(func(m): return { "name": m.name, "pins": m.pins.size(), "size": m.size })
			if chosen == null:
				return [200, { "maps": names, "note": "pick a map: send lk again with map" }]
			d.map = { "name": chosen.name, "size": chosen.size, "pins": chosen.pins }
			# The rest of the export: its pages' tags and Facts, for the first guess of sides, people, towns and goods.
			d.lore = LifeLoreReader.read(raw, { "dm": d.settings.get("dm", false) })
			_refresh(d)
			_save(id, d)
			return [200, { "maps": names, "map": chosen.name, "pins": chosen.pins.size(), "places": d.places.size(), "lore_pages": d.lore.pages.size() }]
		["POST", "image"]:
			var img := Image.new()
			var raw := Marshalls.base64_to_raw(str(body.get("image", "")))
			var err := ERR_FILE_UNRECOGNIZED
			if raw.size() > 12 and raw[0] == 0xff and raw[1] == 0xd8:
				err = img.load_jpg_from_buffer(raw)
			elif raw.size() > 12 and raw[0] == 0x89 and raw[1] == 0x50:
				err = img.load_png_from_buffer(raw)
			elif raw.size() > 12 and raw.slice(8, 12).get_string_from_ascii() == "WEBP":
				err = img.load_webp_from_buffer(raw)
			if err != OK:
				return [400, { "error": "send the map picture (jpg, png or webp) as base64 in image" }]
			var cell := clampi(int(body.get("cell", 0)), 0, 64)
			if cell == 0:
				cell = maxi(4, int(maxf(img.get_width(), img.get_height()) / 512.0))
			d.image_size = [img.get_width(), img.get_height()]
			d.layers = LifeBuilder.pack(LifeBuilder.guess(img, cell))
			_refresh(d)
			_save(id, d)
			return [200, _view(d, false)]
		["POST", "settings"]:
			for k in DEFAULT:
				if body.has(k):
					d.settings[k] = body[k]
			_refresh(d)
			_save(id, d)
			return [200, { "settings": d.settings }]
		["POST", "scale"]:
			var a = _place(d, str(body.get("a", "")))
			var b = _place(d, str(body.get("b", "")))
			var km := float(body.get("km", 0))
			if a == null or b == null or km <= 0:
				return [400, { "error": "give two place ids (a, b) and the km between them" }]
			var px := Vector2(a.at[0], a.at[1]).distance_to(Vector2(b.at[0], b.at[1]))
			if px < 1:
				return [400, { "error": "those two places are on the same spot" }]
			d.settings.km_per_px = km / px
			_refresh(d)
			_save(id, d)
			return [200, { "km_per_px": d.settings.km_per_px }]
		["POST", "paint"]:
			if d.layers.is_empty():
				return [409, { "error": "send the map picture first (builder/image)" }]
			var layers := LifeBuilder.unpack(d.layers)
			var cells: Array = body.get("cells", [])
			if body.get("rect") is Array and body.rect.size() == 4:
				cells = []
				for y in range(int(body.rect[1]), int(body.rect[3]) + 1):
					for x in range(int(body.rect[0]), int(body.rect[2]) + 1):
						cells.append([x, y])
			if cells.size() > 250000:
				return [400, { "error": "too many cells in one stroke" }]
			var changed := LifeBuilder.paint(layers, str(body.get("layer", "")), cells, int(body.get("value", 0)))
			d.layers = LifeBuilder.pack(layers)
			d.edits = int(d.get("edits", 0)) + 1
			_save(id, d)
			return [200, { "changed": changed }]
		["POST", "place"]:
			var pid := str(body.get("id", ""))
			if pid != "":
				if body.get("remove", false):
					d.gm.removed_places[pid] = true
					d.gm.added_places = d.gm.added_places.filter(func(p): return p.id != pid)
				elif body.has("kind"):
					d.gm.kinds[pid] = str(body.kind)
				elif body.has("at") and body.at is Array:
					d.gm.moved[pid] = [int(body.at[0]), int(body.at[1])]
			else:
				var name := str(body.get("name", "")).strip_edges()
				if name == "" or not (body.get("at") is Array):
					return [400, { "error": "a new place needs a name and at [x, y] (pixels on the map picture)" }]
				var nid := LifeBuilder._id(name)
				d.gm.removed_places.erase(nid)
				d.gm.added_places = d.gm.added_places.filter(func(p): return p.id != nid)
				d.gm.added_places.append({ "id": nid, "name": name, "kind": str(body.get("kind", "town")), "region": str(body.get("region", "")), "at": [int(body.at[0]), int(body.at[1])] })
				pid = nid
			_refresh(d)
			_save(id, d)
			return [200, { "id": pid, "places": d.places.size() }]
		["POST", "roads"]:
			_refresh(d, true)
			_save(id, d)
			return [200, { "links": d.links.size(), "sea": d.links.filter(func(l): return l.by == "sea").size() }]
		["POST", "road"]:
			var a := str(body.get("a", ""))
			var b := str(body.get("b", ""))
			if _place(d, a) == null or _place(d, b) == null:
				return [400, { "error": "a and b must be place ids in the draft" }]
			var key := _key(a, b)
			if body.get("remove", false):
				d.gm.removed_roads[key] = true
				d.gm.roads.erase(key)
			else:
				d.gm.removed_roads.erase(key)
				var r := { "a": a if a < b else b, "b": b if a < b else a, "by": str(body.get("by", "road")) }
				if body.has("days"):
					r.days = float(body.days)
				d.gm.roads[key] = r
			_refresh(d)
			_save(id, d)
			return [200, { "links": d.links.size() }]
		["GET", "lore"]:
			# The first guess from the export's pages (with the GM's changes), and why each was guessed.
			return [200, _lore(d)]
		["POST", "lore"]:
			# The DM changes a guess: { kind: side | person | town, id, set { field: value } } or { kind, id, remove: true }.
			var kind := str(body.get("kind", ""))
			var key: String = { "side": "factions", "person": "agents", "town": "settlements" }.get(kind, "")
			if key == "" or str(body.get("id", "")) == "":
				return [400, { "error": "kind is side, person or town, and id is needed" }]
			var patches: Dictionary = d.gm.lore.get(key, {})
			if body.get("remove", false):
				patches[str(body.id)] = null
			elif body.get("set") is Dictionary:
				var cur = patches.get(str(body.id), {})
				if not (cur is Dictionary):
					cur = {}
				cur.merge(body.set, true)
				patches[str(body.id)] = cur
			elif body.get("reset", false):
				patches.erase(str(body.id))
			d.gm.lore[key] = patches
			_save(id, d)
			return [200, { "ok": true }]
		["GET", "preview"]:
			if d.layers.is_empty():
				return [409, { "error": "send the map picture first (builder/image)" }]
			var img := LifeBuilder.preview(LifeBuilder.unpack(d.layers), d.places, _with_paths(d), 2)
			return [200, { "png": Marshalls.raw_to_base64(img.save_png_to_buffer()), "w": img.get_width(), "h": img.get_height() }]
		["POST", "build"]:
			if d.layers.is_empty() or d.places.is_empty():
				return [409, { "error": "the draft needs the map picture (builder/image) and the export's pins (builder/lk)" }]
			_refresh(d)
			var data := world_data(d, int(body.get("seed", 1)))
			return service._create(id, { "data": data })
	return [404, { "error": "no such builder request" }]


## The table world from a draft: the map half (places, links, terrain) plus a plain stand-in for what the export does
## not give yet (calendar, goods, a market and a settlement per town, by biome). The stand-ins are marked PLACEHOLDER
## until the LegendKeeper reading of money, goods and factions is built.
func world_data(d: Dictionary, seed: int) -> Dictionary:
	var layers := LifeBuilder.unpack(d.layers)
	var map_half := LifeBuilder.world(layers, d.places, _with_paths(d), d.settings)
	var produce := { "plains": { "food": 6 }, "forest": { "timber": 5, "food": 2 }, "hills": { "iron_ore": 3, "food": 3 }, "mountains": { "iron_ore": 5 },
		"snow": { "food": 1 }, "desert": { "food": 1 }, "wetland": { "food": 3 } }
	var markets := {}
	var settlements := {}
	for p in map_half.places:
		if p.kind != "town" and p.kind != "village" and p.kind != "city":
			continue
		markets[p.id] = { "produce": produce.get(p.biome, { "food": 3 }), "consume": { "food": 3 } }
		settlements[p.id] = { "guards": 10, "guard_cap": 20, "guard_growth": 0.2, "fort": 1.0, "tax": 4, "size": 1, "treasury": 200 }
	var lore := _lore(d)
	var factions := { "free": { "kind": "free" } }
	var agents := []
	if not lore.is_empty():
		factions = lore.factions
		agents = lore.agents
		var ids := {}
		for p in map_half.places:
			ids[p.id] = true
		for pid in lore.settlements:
			if settlements.has(pid):
				settlements[pid].merge(lore.settlements[pid], true)
		for pid in lore.markets:
			if markets.has(pid):
				var m: Dictionary = markets[pid]
				m.produce.merge(lore.markets[pid].produce, true)
		# A town held by a side that isn't a faction any more (the GM removed it) is nobody's.
		for pid in settlements:
			if settlements[pid].has("owner") and not factions.has(settlements[pid].owner):
				settlements[pid].erase("owner")
		agents = agents.filter(func(a): return factions.has(a.faction) and (not a.has("home") or ids.has(a.home)))
		# What the engine needs for each kind of person to act (plain starting numbers, not lore).
		for a in agents:
			match str(a.role):
				"merchant":
					a.merge({ "money": 600, "capacity": 30, "reach": 10 }, false)
				"mercenary":
					a.merge({ "power": 40, "reach": 10, "min_fee": 300 }, false)
				"adventurer":
					a.merge({ "power": 10, "reach": 6 }, false)
		for a in agents:
			if not a.has("home"):
				var seat: String = str(factions.get(a.faction, {}).get("seat", ""))
				a.home = seat if seat != "" and ids.has(seat) else (settlements.keys()[0] if not settlements.is_empty() else map_half.places[0].id)
		for f in factions:
			if factions[f].has("lord") and not agents.any(func(a): return a.id == factions[f].lord):
				factions[f].erase("lord")
			if factions[f].has("seat") and not ids.has(factions[f].seat):
				factions[f].erase("seat")
	var goods := { "food": { "base": 2, "days_cover": 120 }, "timber": { "base": 3 }, "iron_ore": { "base": 3, "days_cover": 6 }, "tools": { "base": 18 } }
	for g in lore.get("goods", {}):
		if not goods.has(g):
			goods[g] = { "base": 6 }
	# A town wants a little of what the towns of its own region are known for, so goods travel without every good
	# being short everywhere (which would fill the news with prices).
	# Only goods two or more towns make are wanted elsewhere: one maker can't feed a region, and its price would be
	# news every day.
	var region_of := {}
	for p in map_half.places:
		region_of[p.id] = p.region
	for pid in markets:
		var c: Dictionary = markets[pid].consume
		for other in markets:
			if other != pid and region_of.get(other) == region_of.get(pid):
				for g in markets[other].produce:
					if int(lore.get("goods", {}).get(g, 0)) >= 2 and not markets[pid].produce.has(g):
						c[g] = 0.08
	var out := {
		"_read_me": "Built by the Auto-Life world builder from the GM's LegendKeeper map '%s' and its picture. Sides, people, town owners and goods are first guesses from the export's tags and Facts (the GM checks them); markets start as stand-ins by biome." % d.map.get("name", ""),
		"seed": seed,
		"calendar": { "start": [1, 1, 1], "days_per_month": 30, "months": 12, "season_of_month": ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"] },
		"rules": { "siege_days_per_fort": 4, "allegiance_every": 10, "retake_cooldown": 20, "march_every": 12, "days_cover": 15, "transport_per_day": 0.15,
			"flow_reach": 8, "flow_per_pair": 8, "fight_luck": 0.25, "news_speed": 1.0, "overstock": 3 },
		"diplomacy": { "peace_after_days": 40, "peace_chance": 0.03, "war_chance": 0.01 },
		"contract_rules": { "escalate_days": 6, "ask_again_days": 10, "base_reward": 100, "reward_per_strength": 6, "raise_per_day": 0.06 },
		"goods": goods,
		"places": map_half.places, "links": map_half.links, "terrain": map_half.terrain, "regions_named": d.regions,
		"markets": markets, "settlements": settlements, "factions": factions, "agents": agents,
		"weather": _climate(d, layers) if d.settings.get("weather", true) else {},
	}
	_conflict(out, str(d.settings.get("conflict", "quiet")))
	if not lore.get("names", {}).is_empty():
		out.names = lore.names
	if str(d.settings.get("systems", "standard")) == "standard":
		out.merge(_systems(), false)
	return out


## How far rival factions (a side's Rivals in the lore) go, per world (owner, approved 2026-12-24: quiet is the default):
##   quiet   rivals stay rivals: no war starts by itself (the DM can still start one with the Director)
##   tense   rivals may come to blows: a war can break out when the stronger side feels strong enough, and wars end in
##           peace by weariness
##   war     every pair of rivals is at war when the world starts, and more can break out
const CONFLICT := {
	"quiet": { "aggression": 0.1, "war_chance": 0.0 },
	"tense": { "aggression": 0.3, "war_chance": 0.01 },
	"war": { "aggression": 0.5, "war_chance": 0.02 },
}


static func _conflict(world: Dictionary, level: String) -> void:
	var c: Dictionary = CONFLICT.get(level, CONFLICT.quiet)
	world.diplomacy.war_chance = c.war_chance
	var wars := []
	for f in world.factions:
		var fd: Dictionary = world.factions[f]
		if str(fd.get("kind", "")) != "kingdom":
			continue
		fd.aggression = c.aggression
		if level == "war":
			for r in fd.get("rivals", []):
				if world.factions.has(r) and not wars.any(func(p): return p.has(f) and p.has(r)):
					wars.append([f, r])
	if not wars.is_empty():
		world.wars = wars


## The engine's standard living-world rules (classes of people and named notables, personalities, talk and rumour,
## ambition, renown, meetings, old age, town states), taken from the engine's own example world so they follow the
## engine. They are rules, not lore: no places, no names, no events. A GM can turn them off (settings.systems "none").
static func _systems() -> Dictionary:
	var src := LifeWorld.load_json("res://worlds/continent/world.json") if FileAccess.file_exists("res://worlds/continent/world.json") else {}
	var out := {}
	for k in ["people", "personality", "gossip", "ambition", "meetings", "renown", "lifespan", "states", "rumours"]:
		if src.has(k):
			out[k] = src[k].duplicate(true)
	if out.has("people"):
		var pe: Dictionary = out.people
		pe.staple = "food"
		for c in pe.get("classes", {}):
			pe.classes[c].erase("band")
			pe.classes[c].erase("banned_by")
		if pe.has("notables"):
			pe.notables.gang_faction = "free"
	return out


## The first guess from the export's pages, with the GM's changes laid over ({} when there is no export yet).
func _lore(d: Dictionary) -> Dictionary:
	if not (d.get("lore") is Dictionary) or d.lore.get("pages", []).is_empty():
		return {}
	var g := LifeLoreReader.guess(d.lore, d.places, { "pcs": d.settings.get("pcs", false) })
	var pl: Dictionary = d.gm.lore
	for key in ["factions", "settlements"]:
		var patches: Dictionary = pl.get(key, {})
		for k in patches:
			if patches[k] == null:
				g[key].erase(k)
			elif g[key].has(k):
				g[key][k].merge(patches[k], true)
			elif key == "factions":
				var f: Dictionary = { "kind": "kingdom", "might": 1.0, "pool": 60, "recruit_per_town": 0.3, "army_fraction": 0.5, "war_range": 8, "aggression": 0.1, "margin": 1.3 }
				f.merge(patches[k], true)
				g.factions[k] = f
	var ap: Dictionary = pl.get("agents", {})
	var out := []
	for a in g.agents:
		if ap.has(a.id) and ap[a.id] == null:
			continue
		if ap.has(a.id):
			a.merge(ap[a.id], true)
		out.append(a)
	for k in ap:
		if ap[k] is Dictionary and not out.any(func(a): return a.id == k) and ap[k].has("name"):
			var a: Dictionary = { "id": k, "role": "commoner", "faction": "free", "born": -30 }
			a.merge(ap[k], true)
			out.append(a)
	g.agents = out
	return g


## A first guess of each region's climate (the engine's "weather" data, simple model): colder to the north of the map
## (settings north_c / south_c: the mean temperature at the top and the bottom of the picture) and up high, drier in
## desert, 12 months with winter at the start of the year. A GM with real numbers replaces it.
func _climate(d: Dictionary, layers: Dictionary) -> Dictionary:
	var by_region := {}
	for p in d.places:
		var i: int = int(p.cell[1]) * int(layers.w) + int(p.cell[0])
		var r: Dictionary = by_region.get(p.region, { "y": 0.0, "h": 0.0, "dry": 0.0, "n": 0 })
		r.y += float(p.cell[1]) / float(layers.h)
		r.h += float(layers.height[i]) / 255.0
		r.dry += 1.0 if layers.biome[i] == LifeBuilder.DESERT else 0.0
		r.n += 1
		by_region[p.region] = r
	var climate := {}
	for reg in by_region:
		var r: Dictionary = by_region[reg]
		var mean: float = lerpf(float(d.settings.north_c), float(d.settings.south_c), r.y / r.n) - 12.0 * (r.h / r.n)
		var dry: float = r.dry / r.n
		var temp := []
		var rain := []
		var snow := []
		for m in 12:
			var t: float = mean - 10.0 * cos(TAU * float(m) / 12.0)
			var mm: float = lerpf(90.0, 15.0, dry)
			temp.append(snappedf(t, 0.1))
			rain.append(snappedf(mm, 0.1))
			snow.append(snappedf(mm / 2.0 if t < 1.0 else 0.0, 0.1))
		climate[reg] = { "temp": temp, "rain": rain, "snow": snow }
	return { "model": "simple", "climate": climate, "high_m": 1500, "close_cm": 40, "open_cm": 15,
		"_read_me": "PLACEHOLDER climate guessed by the world builder from the map: colder north and high, drier in desert." }


# ---- the draft --------------------------------------------------------------------------------------------------------

func _load(id: String) -> Dictionary:
	var p: String = service._dir(id).path_join("builder.json")
	var d := {}
	if FileAccess.file_exists(p):
		var j = JSON.parse_string(FileAccess.get_file_as_string(p))
		if j is Dictionary:
			d = j
	var s: Dictionary = DEFAULT.duplicate(true)
	s.merge(d.get("settings", {}), true)
	d.settings = s
	for k in ["map", "layers", "lore"]:
		if not (d.get(k) is Dictionary):
			d[k] = {}
	for k in ["places", "links", "regions"]:
		if not (d.get(k) is Array):
			d[k] = []
	var gm: Dictionary = d.get("gm", {}) if d.get("gm") is Dictionary else {}
	for k in ["removed_places", "kinds", "moved", "roads", "removed_roads"]:
		if not (gm.get(k) is Dictionary):
			gm[k] = {}
	if not (gm.get("lore") is Dictionary):
		gm.lore = {}
	if not (gm.get("added_places") is Array):
		gm.added_places = []
	d.gm = gm
	return d


func _save(id: String, d: Dictionary) -> void:
	DirAccess.make_dir_recursive_absolute(service._dir(id))
	var f := FileAccess.open(service._dir(id).path_join("builder.json"), FileAccess.WRITE)
	f.store_string(JSON.stringify(d))
	f.close()


## Places from the pins with the GM's edits laid over; roads proposed only when asked (or when there are none yet),
## then the GM's own roads and removals laid over.
func _refresh(d: Dictionary, new_roads := false) -> void:
	if d.layers.is_empty() or d.map.is_empty():
		return
	var layers := LifeBuilder.unpack(d.layers)
	var opts: Dictionary = d.settings.duplicate()
	opts.size = d.map.size
	opts.image_size = d.get("image_size", d.map.size)
	opts.kinds = d.settings.get("kinds", {})
	var got := LifeBuilder.places(d.map.pins, layers, opts)
	var places := []
	for p in got.places:
		if d.gm.removed_places.has(p.id):
			continue
		if d.gm.kinds.has(p.id):
			p.kind = d.gm.kinds[p.id]
		if d.gm.moved.has(p.id):
			p.at = d.gm.moved[p.id]
			var c := LifeBuilder._land_cell(layers, Vector2i(int(p.at[0]) / layers.cell, int(p.at[1]) / layers.cell))
			p.cell = [c.x, c.y]
		places.append(p)
	for a in d.gm.added_places:
		var c := LifeBuilder._land_cell(layers, Vector2i(int(a.at[0]) / layers.cell, int(a.at[1]) / layers.cell))
		var p: Dictionary = a.duplicate()
		p.cell = [c.x, c.y]
		p.kind = d.gm.kinds.get(a.id, a.kind)
		if str(p.get("region", "")) == "":
			p.region = _nearest_region(got.regions, p.at, places)
		places.append(p)
	d.places = places
	d.regions = got.regions
	var ids := {}
	for p in places:
		ids[p.id] = true
	var proposed: Array = d.get("proposed", [])
	if new_roads or proposed.is_empty():
		proposed = LifeBuilder.roads(places, layers, d.settings).map(func(l): return _plain(l))
		d.proposed = proposed
	var links := []
	var seen := {}
	for key in d.gm.roads:
		var r: Dictionary = d.gm.roads[key]
		if ids.has(r.a) and ids.has(r.b):
			var l := _measured(r, places, layers, d.settings)
			l.gm = true
			links.append(l)
			seen[key] = true
	for l in proposed:
		var key := _key(l.a, l.b)
		if seen.has(key) or d.gm.removed_roads.has(key) or not ids.has(l.a) or not ids.has(l.b):
			continue
		seen[key] = true
		links.append(l)
	d.links = links


## A GM's road measured over the land (or straight across the sea), unless the GM gave its days.
func _measured(r: Dictionary, places: Array, layers: Dictionary, settings: Dictionary) -> Dictionary:
	var a = places.filter(func(p): return p.id == r.a)[0]
	var b = places.filter(func(p): return p.id == r.b)[0]
	var ca := Vector2i(a.cell[0], a.cell[1])
	var cb := Vector2i(b.cell[0], b.cell[1])
	var path := []
	if r.by == "road":
		path = LifeBuilder._astar(LifeBuilder._grid(layers), ca, cb, 1e9)
	if path.is_empty():
		path = [ca, cb]
	var km_cell := float(settings.km_per_px) * float(layers.cell)
	var per_day := float(settings.km_per_day) * (2.0 if r.by == "sea" else 1.0)
	var by: String = "road" if r.by == "road" and path.size() > 2 else "sea"
	if by == "sea" and r.by == "road":
		per_day *= 2.0
	var l := _plain(LifeBuilder._link(r.a, r.b, path, layers, km_cell, per_day, float(settings.peak_m), by))
	if r.has("days"):
		l.days = r.days
	return l


func _view(d: Dictionary, with_layers: bool) -> Dictionary:
	var out := { "settings": d.settings, "map": { "name": d.map.get("name", ""), "size": d.map.get("size", []), "pins": d.map.get("pins", []).size() },
		"image_size": d.get("image_size", []), "places": d.places, "regions": d.regions, "edits": d.get("edits", 0),
		"links": d.links.map(func(l): return { "a": l.a, "b": l.b, "by": l.by, "days": l.days, "km": l.get("km", 0), "gm": l.get("gm", false) }),
		"gm": d.gm, "biomes": LifeBuilder.BIOMES }
	if not d.layers.is_empty():
		out.grid = { "w": d.layers.w, "h": d.layers.h, "cell": d.layers.cell }
	if with_layers:
		out.layers = d.layers
	return out


func _place(d: Dictionary, id: String):
	for p in d.places:
		if p.id == id:
			return p
	return null


static func _key(a: String, b: String) -> String:
	return a + "|" + b if a < b else b + "|" + a


## A link as plain JSON (paths as [[x, y]]).
static func _plain(l: Dictionary) -> Dictionary:
	var out := l.duplicate()
	out.path = l.get("path", []).map(func(p): return [p.x, p.y] if p is Vector2i else p)
	return out


## Links with their paths as Vector2i again (for LifeBuilder.world / preview).
static func _with_paths(d: Dictionary) -> Array:
	return d.links.map(func(l):
		var o: Dictionary = l.duplicate()
		o.path = l.get("path", []).map(func(p): return Vector2i(int(p[0]), int(p[1])))
		if not o.has("top"):
			o.top = 0
		if not o.has("terrain"):
			o.terrain = "plains"
		return o)


static func _nearest_region(regions: Array, at: Array, places: Array) -> String:
	var best := ""
	var bd := INF
	for r in regions:
		if r.get("at") is Array:
			var dd := Vector2(r.at[0], r.at[1]).distance_to(Vector2(at[0], at[1]))
			if dd < bd:
				bd = dd; best = r.id
	if best == "":
		for p in places:
			var dd := Vector2(p.at[0], p.at[1]).distance_to(Vector2(at[0], at[1]))
			if dd < bd:
				bd = dd; best = p.region
	return best if best != "" else "wild"
