extends SceneTree
## Tries the world builder on a LegendKeeper export and its map image, and writes a preview and the world's map half.
##   godot --headless --path . -s tools/try_builder.gd -- <export.lk> <map name> <image> <out dir> [km_per_px] [cell]
func _initialize() -> void:
	var a := OS.get_cmdline_user_args()
	var maps := LifeBuilder.map_from_lk(FileAccess.get_file_as_bytes(a[0]), a[1])
	if maps.is_empty():
		print("no map called ", a[1]); quit(1); return
	var m: Dictionary = maps[0]
	var img := Image.load_from_file(a[2])
	var t := Time.get_ticks_msec()
	var layers := LifeBuilder.guess(img, int(a[5]) if a.size() > 5 else 8)
	print("map %s: %d pins, size %s, image %dx%d, grid %dx%d, guess %d ms" % [m.name, m.pins.size(), m.size, img.get_width(), img.get_height(), layers.w, layers.h, Time.get_ticks_msec() - t])
	var counts := {}
	for b in layers.biome:
		counts[LifeBuilder.BIOMES[b]] = int(counts.get(LifeBuilder.BIOMES[b], 0)) + 1
	print("biomes ", counts)
	var pl := LifeBuilder.places(m.pins, layers, { "size": m.size, "image_size": [img.get_width(), img.get_height()] })
	print("places %d, regions %s" % [pl.places.size(), pl.regions.map(func(r): return r.id)])
	t = Time.get_ticks_msec()
	var opts := { "km_per_px": float(a[4]) if a.size() > 4 else 0.45 }
	var links := LifeBuilder.roads(pl.places, layers, opts)
	var sea := links.filter(func(l): return l.by == "sea").size()
	print("links %d (%d sea), roads %d ms" % [links.size(), sea, Time.get_ticks_msec() - t])
	LifeBuilder.preview(layers, pl.places, links, 2).save_png(a[3].path_join(m.name.to_lower().replace(" ", "_") + "_preview.png"))
	var w := LifeBuilder.world(layers, pl.places, links, opts)
	var f := FileAccess.open(a[3].path_join(m.name.to_lower().replace(" ", "_") + "_map.json"), FileAccess.WRITE)
	f.store_string(JSON.stringify(w, "\t")); f.close()
	var lore := LifeLoreReader.read(FileAccess.get_file_as_bytes(a[0]))
	var g := LifeLoreReader.guess(lore, pl.places)
	var owned: int = g.settlements.values().filter(func(s): return s.has("owner")).size()
	print("lore: %d pages; %d factions %s; %d groups; %d people; %d towns (%d held); %d goods" % [lore.pages.size(), g.factions.size() - 1, g.factions.keys(), g.groups.size(), g.agents.size(), g.settlements.size(), owned, g.goods.size()])
	var roles := {}
	for ag in g.agents:
		roles[ag.role] = int(roles.get(ag.role, 0)) + 1
	print("  roles ", roles, " homes ", g.agents.filter(func(x): return x.has("home")).size())
	for n in g.notes.slice(0, 4):
		print("  note ", n.kind, " ", n.id, ": ", n.because)
	for l in links.slice(0, 6):
		print("  ", l.a, " - ", l.b, " ", l.by, " ", l.km, " km ", l.days, " d top ", l.top, " ", l.terrain)
	quit()
