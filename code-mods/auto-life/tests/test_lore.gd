extends SceneTree
## The first guess of sides, people, towns and goods from an export's tags and Facts (life_lore_reader.gd), and the
## builder laying it into the world, on a made-up export. Run: bash test.sh tests/test_lore.gd

var failed := 0
var passed := 0


func check(ok: bool, what: String) -> void:
	if ok:
		passed += 1
	else:
		failed += 1
		print("FAIL: ", what)


func text(t: String) -> Dictionary:
	return { "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": t }] }] }


func mention(id: String) -> Dictionary:
	return { "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "mention", "attrs": { "id": id } }] }] }


func facts(rows: Dictionary) -> Array:
	var out := []
	for k in rows:
		out.append({ "id": k, "key": k, "value": rows[k] })
	return [{ "id": "f", "title": "Facts", "type": "KEY_VALUE", "data": { "rows": out } }]


func export() -> PackedByteArray:
	var res := [
		{ "id": "land", "name": "Land" },
		{ "id": "crown", "name": "The Crown", "parentId": "land", "tags": ["faction"], "properties": facts({ "Seat": mention("t_alpha"), "Leader": mention("n_queen"), "Rivals": mention("guild") }) },
		{ "id": "guild", "name": "Salt Guild", "parentId": "land", "tags": ["faction"], "properties": facts({ "Leader": mention("n_boss") }) },
		{ "id": "cult", "name": "Quiet Cult", "parentId": "land", "tags": ["group"] },
		{ "id": "t_alpha", "name": "Alpha", "parentId": "land", "tags": ["town"], "properties": facts({ "Side": mention("crown"), "Population": text("about 12,000"), "Known for": text("Salt and silk, harbour duels"), "Leader": mention("n_queen") }) },
		{ "id": "t_beta", "name": "Beta", "parentId": "land", "tags": ["town"], "properties": facts({ "Controlled by": text("Salt Guild (uneasy)"), "Population": text("800"), "Known for": text("Smoked fish") }) },
		{ "id": "t_gamma", "name": "Gamma", "parentId": "land", "tags": ["town"], "properties": facts({ "Side": text("Neutral") }) },
		{ "id": "n_queen", "name": "Queen Ada", "parentId": "land", "tags": ["npc"], "properties": facts({ "Role": text("Ruler of the realm"), "Location": mention("t_alpha"), "Side": mention("crown"), "Lineage": text("Human") }) },
		{ "id": "n_boss", "name": "Old Bram", "parentId": "land", "tags": ["npc"], "properties": facts({ "Role": text("Guildmaster"), "Location": mention("t_beta"), "Member of": mention("guild") }) },
		{ "id": "n_trader", "name": "Mira", "parentId": "land", "tags": ["npc"], "properties": facts({ "Role": text("Merchant"), "Location": text("Gamma") }) },
		{ "id": "n_monk", "name": "Brother Ilo", "parentId": "land", "tags": ["npc"], "properties": facts({ "Role": text("Monk"), "Member of": mention("cult"), "Location": mention("t_gamma") }) },
		{ "id": "n_dead", "name": "Lost Lord", "parentId": "land", "tags": ["npc"], "properties": facts({ "Status": text("Deceased") }) },
		{ "id": "n_pc", "name": "Hero", "parentId": "land", "tags": ["pc"] },
		{ "id": "dm", "name": "DM", "parentId": "land", "isHidden": true },
		{ "id": "n_spy", "name": "Secret Spy", "parentId": "dm", "tags": ["npc"] },
	]
	var pins := []
	for t in [["t_alpha", "Alpha", 80, 90], ["t_beta", "Beta", 300, 90], ["t_gamma", "Gamma", 80, 300]]:
		pins.append({ "id": "pin_" + t[0], "type": "pin", "name": t[1], "uri": "lk://resources/" + t[0], "pos": [-float(t[3]), float(t[2])] })
	res.append({ "id": "map", "name": "Map", "parentId": "land", "documents": [{ "id": "doc", "type": "map",
		"map": { "min_x": 0, "max_x": 512, "min_y": -384, "max_y": 0, "max_zoom": 0 }, "content": { "pins": pins } }] })
	for r in res:
		if not r.has("documents"):
			r.documents = []
	return JSON.stringify({ "resources": res }).to_utf8_buffer().compress(FileAccess.COMPRESSION_GZIP)


func picture() -> Image:
	var img := Image.create(512, 384, false, Image.FORMAT_RGB8)
	img.fill(Color8(98, 126, 130))
	img.fill_rect(Rect2i(40, 60, 300, 260), Color8(140, 132, 70))
	return img


func _init() -> void:
	var lore := LifeLoreReader.read(export())
	var names: Array = lore.pages.map(func(p): return p.name)
	check(not names.has("Secret Spy"), "pages under a hidden folder stay out")
	var alpha = lore.pages.filter(func(p): return p.name == "Alpha")[0]
	check(alpha.facts.has("side") and alpha.facts.side.refs == ["crown"] and alpha.facts["known for"].text.begins_with("Salt"), "Facts rows are read with their mentions")
	var places := [{ "id": "alpha", "name": "Alpha", "page_id": "t_alpha" }, { "id": "beta", "name": "Beta", "page_id": "t_beta" }, { "id": "gamma", "name": "Gamma", "page_id": "t_gamma" }]
	var g := LifeLoreReader.guess(lore, places)
	check(g.factions.has("the_crown") and g.factions.has("salt_guild") and g.factions.has("free"), "sides that hold towns become factions: %s" % [g.factions.keys()])
	check(g.groups.has("quiet_cult") and not g.factions.has("quiet_cult"), "a side with no town or seat is a group (for causes)")
	check(g.factions.the_crown.seat == "alpha" and g.factions.the_crown.lord == "queen_ada" and g.factions.the_crown.rivals == ["salt_guild"], "a faction's seat, lord and rivals from its Facts")
	check(g.settlements.alpha.owner == "the_crown" and g.settlements.beta.owner == "salt_guild", "town owners: a mention, and words with a note in brackets")
	check(not g.settlements.gamma.has("owner"), "a Neutral town is nobody's")
	check(g.settlements.alpha.size == 2 and g.settlements.beta.size == 0.5, "size from Population: %s, %s" % [g.settlements.alpha.size, g.settlements.beta.size])
	check(g.markets.alpha.produce.has("salt") and g.markets.alpha.produce.has("silk") and not g.markets.alpha.produce.has("harbour_duels"), "goods from Known for; 'harbour duels' is not a good")
	check(g.markets.beta.produce.has("smoked_fish") and g.goods.has("silk"), "every town's goods are listed")
	var by := {}
	for a in g.agents:
		by[a.id] = a
	check(by.has("queen_ada") and by.queen_ada.role == "lord" and by.queen_ada.home == "alpha" and by.queen_ada.faction == "the_crown", "a ruler: lord, home, side")
	check(by.has("old_bram") and by.old_bram.faction == "salt_guild" and by.old_bram.role == "lord", "Member of a faction; a guildmaster leads it")
	check(by.has("mira") and by.mira.role == "merchant" and by.mira.home == "gamma" and by.mira.faction == "free", "a merchant found by her town's name")
	check(by.has("brother_ilo") and by.brother_ilo.role == "priest" and by.brother_ilo.faction == "free" and by.brother_ilo.groups == ["quiet_cult"], "a monk of a group stays free, in the group")
	check(not by.has("lost_lord") and not by.has("hero"), "the dead and the player characters stay out")
	check(by.queen_ada.people == "human", "Lineage becomes the person's people")
	check(g.settlements.alpha.leader == "queen_ada", "a town's Leader")
	check(g.notes.any(func(n): return n.id == "alpha" and n.because.contains("held by the_crown")), "every guess says why")

	# The builder: export + picture → a world with the guesses; the DM's changes stick.
	var sv := LifeService.new(OS.get_user_data_dir().path_join("test-lore-%d" % Time.get_ticks_usec()))
	var r := sv.handle("POST", "/w/l1/builder/lk", {}, { "lk": Marshalls.raw_to_base64(export()) })
	check(r[0] == 200 and r[1].lore_pages > 0, "the builder keeps the export's pages: %s" % [r[1]])
	sv.handle("POST", "/w/l1/builder/image", {}, { "image": Marshalls.raw_to_base64(picture().save_png_to_buffer()), "cell": 8 })
	var lg: Dictionary = sv.handle("GET", "/w/l1/builder/lore", {}, {})[1]
	check(lg.factions.has("the_crown") and lg.agents.size() == 4, "builder/lore shows the guess: %d people" % lg.get("agents", []).size())
	r = sv.handle("POST", "/w/l1/builder/lore", {}, { "kind": "side", "id": "salt_guild", "remove": true })
	r = sv.handle("POST", "/w/l1/builder/lore", {}, { "kind": "person", "id": "mira", "set": { "role": "adventurer" } })
	r = sv.handle("POST", "/w/l1/builder/lore", {}, { "kind": "town", "id": "gamma", "set": { "owner": "the_crown" } })
	r = sv.handle("POST", "/w/l1/builder/build", {}, { "seed": 4 })
	check(r[0] == 200, "the world builds with the guesses: %s" % [r[1].get("error", "")])
	var w: LifeWorld = sv.worlds["l1"]
	check(w.data.factions.has("the_crown") and not w.data.factions.has("salt_guild"), "a side the DM removed is not in the world")
	check(not w.data.settlements.beta.has("owner") and w.data.settlements.gamma.owner == "the_crown", "its town is nobody's; the DM's owner sticks")
	check(w.data.agents.any(func(a): return a.id == "mira" and a.role == "adventurer"), "the DM's role sticks")
	check(not w.data.agents.any(func(a): return a.id == "old_bram"), "people of a removed side go with it")
	check(w.data.goods.has("silk") and w.data.markets.alpha.produce.has("silk"), "the lore's goods are traded")
	r = sv.handle("POST", "/w/l1/advance", {}, { "days": 120 })
	check(r[0] == 200 and r[1].day == 120, "and it lives: %s" % [r[1]])
	var kinds := {}
	for e in sv.handle("GET", "/w/l1/events", { "who": "gm", "limit": "500" }, {})[1].events:
		kinds[e.kind] = int(kinds.get(e.kind, 0)) + 1
	print("  events in 120 days: ", kinds)
	# Rival factions: quiet by default (no war starts by itself), or the DM picks "war" (rivals start at war).
	check(w.data.diplomacy.war_chance == 0.0 and w.data.factions.the_crown.aggression == 0.1 and w.s.wars.is_empty(), "quiet by default: no war chance, no wars")
	var r2 := sv.handle("POST", "/w/l2/builder/lk", {}, { "lk": Marshalls.raw_to_base64(export()) })
	sv.handle("POST", "/w/l2/builder/image", {}, { "image": Marshalls.raw_to_base64(picture().save_png_to_buffer()), "cell": 8 })
	check(sv.handle("POST", "/w/l2/builder/settings", {}, { "conflict": "war" })[1].settings.conflict == "war", "the DM sets rivals to war")
	r2 = sv.handle("POST", "/w/l2/builder/build", {}, { "seed": 4 })
	var w3: LifeWorld = sv.worlds["l2"]
	check(r2[0] == 200 and w3.data.wars.any(func(p): return p.has("the_crown") and p.has("salt_guild")), "rivals start at war: %s" % [w3.data.get("wars")])
	check(w3.factions.enemies_of("the_crown").has("salt_guild") and w3.data.diplomacy.war_chance > 0.0, "the engine has them at war")
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed else 0)
