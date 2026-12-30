extends SceneTree
## The world builder (addons/auto_life_world_kit/life_builder.gd) and its requests (server/life_builder_service.gd), on a
## made-up map: a picture drawn here and a tiny LegendKeeper-style export. Run: bash test.sh tests/test_builder.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


## A 512 x 384 picture: blue-grey sea with a thin grid drawn on it, one big island (olive plains, a grey mountain
## range, a dark green forest, a lake) and one small island to the east.
func picture() -> Image:
	var img := Image.create(512, 384, false, Image.FORMAT_RGB8)
	img.fill(Color8(98, 126, 130))
	for x in range(0, 512, 48):
		img.fill_rect(Rect2i(x, 0, 3, 384), Color8(120, 110, 90))
	img.fill_rect(Rect2i(40, 60, 300, 260), Color8(140, 132, 70))
	img.fill_rect(Rect2i(150, 80, 40, 220), Color8(150, 148, 144))
	img.fill_rect(Rect2i(60, 220, 70, 80), Color8(40, 70, 35))
	img.fill_rect(Rect2i(250, 100, 40, 40), Color8(98, 126, 130))
	img.fill_rect(Rect2i(400, 150, 70, 60), Color8(140, 132, 70))
	return img


## A tiny export: folders Land/Regions/North, Land/Regions/South, Land/Dungeons, a hidden DM folder; one map whose
## pins sit on the picture (LegendKeeper keeps [lat, lng] at max zoom: pixel = [lng * 2^zoom, -lat * 2^zoom]).
func export() -> PackedByteArray:
	var res := [
		{ "id": "land", "name": "Land" }, { "id": "regions", "name": "Regions", "parentId": "land" },
		{ "id": "north", "name": "North", "parentId": "regions" }, { "id": "south", "name": "South", "parentId": "regions" },
		{ "id": "dungeons", "name": "Dungeons", "parentId": "land" }, { "id": "dm", "name": "DM", "parentId": "land", "isHidden": true },
		{ "id": "p_alpha", "name": "Alpha", "parentId": "north" }, { "id": "p_beta", "name": "Beta", "parentId": "north" },
		{ "id": "p_gamma", "name": "Gamma", "parentId": "south" }, { "id": "p_delta", "name": "Delta", "parentId": "south" },
		{ "id": "p_isle", "name": "Isle", "parentId": "south" }, { "id": "p_pit", "name": "The Pit", "parentId": "dungeons" },
		{ "id": "p_secret", "name": "Secret Lair", "parentId": "dm" },
	]
	var z := 2.0  # max_zoom 1
	var pin := func(id: String, name: String, x: float, y: float, type := "pin"): return { "id": "pin_" + id, "type": type, "name": name, "uri": "lk://resources/" + id, "pos": [-y / z, x / z] }
	var pins := [
		pin.call("p_alpha", "Alpha", 80, 90), pin.call("p_beta", "Beta", 300, 90), pin.call("p_gamma", "Gamma", 80, 300),
		pin.call("p_delta", "Delta", 300, 290), pin.call("p_isle", "Isle", 440, 180), pin.call("p_pit", "The Pit", 230, 250),
		pin.call("p_secret", "Secret Lair", 100, 150), pin.call("north", "North", 200, 70, "label"), pin.call("south", "South", 200, 310, "label"),
	]
	res.append({ "id": "map", "name": "World Map", "parentId": "land", "documents": [{ "id": "doc", "type": "map",
		"map": { "min_x": 0, "max_x": 512, "min_y": -384, "max_y": 0, "max_zoom": 1 }, "content": { "pins": pins } }] })
	return JSON.stringify({ "resources": res }).to_utf8_buffer().compress(FileAccess.COMPRESSION_GZIP)


func _init() -> void:
	# ---- the pieces ----
	var maps := LifeBuilder.map_from_lk(export())
	check(maps.size() == 1 and maps[0].name == "World Map" and maps[0].size == [512, 384], "the export's map is found: %s" % [maps.map(func(m): return [m.name, m.size])])
	var alpha = maps[0].pins.filter(func(p): return p.name == "Alpha")[0]
	check(alpha.pixel == [80, 90] and alpha.page_path == "Land/Regions/North/Alpha", "pins land on their pixels with the page's folder path")
	check(maps[0].pins.filter(func(p): return p.name == "Secret Lair")[0].hidden, "a pin under a hidden folder is hidden")
	var layers := LifeBuilder.guess(picture(), 8)
	check(layers.w == 64 and layers.h == 48, "one cell per 8 pixels")
	var at := func(x: int, y: int): return layers.biome[(y / 8) * layers.w + (x / 8)]
	check(at.call(10, 10) == LifeBuilder.WATER and at.call(480, 340) == LifeBuilder.WATER, "the sea is water")
	check(at.call(96, 10) == LifeBuilder.WATER, "a thin line drawn on the sea is not land")
	check(at.call(90, 120) == LifeBuilder.PLAINS, "olive land is plains")
	check(at.call(170, 180) == LifeBuilder.MOUNTAINS, "grey land is mountains")
	check(at.call(90, 260) == LifeBuilder.FOREST, "dark green land is forest")
	check(at.call(270, 120) == LifeBuilder.WATER, "a patch of sea colour inside the land is a lake")
	check([128, 136, 144, 196, 204].any(func(x): return at.call(x, 180) == LifeBuilder.HILLS), "hills ring the mountains")
	check(layers.height[(180 / 8) * layers.w + (170 / 8)] > layers.height[(120 / 8) * layers.w + (60 / 8)], "mountains are higher than the coast")
	var pl := LifeBuilder.places(maps[0].pins, layers, { "size": [512, 384], "image_size": [512, 384] })
	var ids: Array = pl.places.map(func(p): return p.id)
	check(ids.size() == 6 and not ids.has("secret_lair"), "pins become places, hidden ones left out: %s" % [ids])
	check(pl.places.filter(func(p): return p.id == "the_pit")[0].kind == "dungeon", "a pin under Dungeons/ is a dungeon")
	check(pl.places.filter(func(p): return p.id == "gamma")[0].region == "south" and pl.places.filter(func(p): return p.id == "alpha")[0].region == "north", "regions from the page folders")
	check(pl.regions.map(func(r): return r.id) == ["north", "south"], "labels are regions")
	var dm := LifeBuilder.places(maps[0].pins, layers, { "size": [512, 384], "image_size": [512, 384], "dm": true })
	check(dm.places.size() == 7, "with dm, hidden pins come in too")
	var links := LifeBuilder.roads(pl.places, layers, { "km_per_px": 1.0 })
	var isle := links.filter(func(l): return l.a == "isle" or l.b == "isle")
	check(isle.size() >= 1 and isle.all(func(l): return l.by == "sea"), "the island is reached by sea only")
	var ab := links.filter(func(l): return [l.a, l.b] == ["alpha", "beta"])
	check(not ab.is_empty() and ab[0].by == "road", "neighbours on the island get a road")
	check(not ab.is_empty() and ab[0].top > 0 and ab[0].days > 0, "a road has days and a top height: %s" % [ab])
	var w := LifeBuilder.world(layers, pl.places, links, { "km_per_px": 1.0 })
	check(w.places.size() == 6 and w.places.all(func(p): return p.has("biome")) and w.links.size() == links.size(), "the world's map half")
	check(LifeBuilder.preview(layers, pl.places, links).get_width() == 128, "a preview picture")
	var n := LifeBuilder.paint(layers, "water", [[0, 0], [5, 10]], 1)
	check(n == 1 and layers.biome[10 * layers.w + 5] == LifeBuilder.WATER, "painting water changes only land cells")

	# ---- the requests ----
	var dir := OS.get_user_data_dir().path_join("test-builder-%d" % Time.get_ticks_usec())
	var sv := LifeService.new(dir)
	var r := sv.handle("POST", "/w/b1/builder/lk", {}, { "lk": Marshalls.raw_to_base64(export()) })
	check(r[0] == 200 and r[1].map == "World Map" and r[1].pins == 9, "builder/lk takes the export: %s" % [r])
	r = sv.handle("POST", "/w/b1/builder/image", {}, { "image": Marshalls.raw_to_base64(picture().save_png_to_buffer()), "cell": 8 })
	check(r[0] == 200 and r[1].grid.w == 64 and r[1].places.size() == 6 and r[1].links.size() > 0, "builder/image guesses the layers and places: %s" % [r[1].get("grid")])
	r = sv.handle("POST", "/w/b1/builder/scale", {}, { "a": "alpha", "b": "beta", "km": 110 })
	check(r[0] == 200 and absf(float(r[1].km_per_px) - 0.5) < 0.01, "builder/scale: 220 px = 110 km")
	r = sv.handle("POST", "/w/b1/builder/road", {}, { "a": "gamma", "b": "isle", "by": "sea", "days": 2 })
	check(r[0] == 200, "the GM adds a sea road")
	r = sv.handle("POST", "/w/b1/builder/road", {}, { "a": "alpha", "b": "beta", "remove": true })
	r = sv.handle("POST", "/w/b1/builder/roads", {}, {})
	var view: Dictionary = sv.handle("GET", "/w/b1/builder", {}, {})[1]
	var keys: Array = view.links.map(func(l): return l.a + "|" + l.b)
	check(keys.has("gamma|isle") and view.links.filter(func(l): return l.a == "gamma" and l.b == "isle")[0].days == 2, "the GM's road stays after roads are proposed again")
	check(not keys.has("alpha|beta"), "a road the GM removed stays removed")
	r = sv.handle("POST", "/w/b1/builder/place", {}, { "name": "New Port", "at": [320, 300], "kind": "village" })
	check(r[0] == 200 and r[1].places == 7, "the GM adds a place that has no pin")
	r = sv.handle("POST", "/w/b1/builder/place", {}, { "id": "the_pit", "kind": "ruin" })
	view = sv.handle("GET", "/w/b1/builder", {}, {})[1]
	check(view.places.filter(func(p): return p.id == "the_pit")[0].kind == "ruin" and view.places.filter(func(p): return p.id == "new_port")[0].region == "south", "kind changes stick; a new place takes the nearest region")
	r = sv.handle("POST", "/w/b1/builder/lk", {}, { "lk": Marshalls.raw_to_base64(export()) })
	view = sv.handle("GET", "/w/b1/builder", {}, {})[1]
	check(view.places.size() == 7 and view.places.filter(func(p): return p.id == "the_pit")[0].kind == "ruin", "a new export keeps the GM's edits")
	r = sv.handle("POST", "/w/b1/builder/paint", {}, { "layer": "biome", "rect": [20, 10, 22, 12], "value": LifeBuilder.FOREST })
	check(r[0] == 200 and r[1].changed > 0, "builder/paint with a rectangle")
	r = sv.handle("GET", "/w/b1/builder/preview", {}, {})
	check(r[0] == 200 and Marshalls.base64_to_raw(r[1].png).size() > 100, "builder/preview gives a picture")
	r = sv.handle("POST", "/w/b1/builder/build", {}, { "seed": 3 })
	check(r[0] == 200 and r[1].day == 0, "builder/build makes the table world: %s" % [r[1].get("error", "")])
	r = sv.handle("POST", "/w/b1/advance", {}, { "days": 20 })
	check(r[0] == 200 and r[1].day == 20, "the built world lives: %s" % [r[1]])
	var wx: Dictionary = sv.handle("GET", "/w/b1/weather", {}, {})[1]
	check(wx.on and wx.regions.has("north") and wx.regions.has("south"), "the built world has a first-guess climate per region: %s" % [wx.get("regions", {}).keys()])
	var places: Array = sv.handle("GET", "/w/b1/places", {}, {})[1].places
	check(places.size() == 7, "the built world has the draft's places")
	check(sv.handle("POST", "/w/b2/builder/build", {}, {})[0] == 409, "an empty draft cannot build")
	check(sv.handle("POST", "/w/b1/builder/nothing", {}, {})[0] == 404, "unknown builder requests are refused")
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed else 0)
