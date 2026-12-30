class_name LifeLoreReader
extends RefCounted
## The first guess of a world's people, sides, towns and goods from the GM's LegendKeeper export (owner, 2026-12-13:
## "the first import uses the LK or Alexandria API for the first guess on everything and the DM cleans it up"). It reads
## only what the lore already says, in its tags and its pages' Facts boxes (LegendKeeper "properties", key / value
## rows), and invents nothing: a fact that isn't there stays a plain default, and every guess carries the fact it came
## from ("because"), for the DM to check. Names, words and keys are data (FIELDS, KIND_TAGS, ROLE_WORDS), so another
## world with other habits passes its own.
##
##   read(lk, opts)                 the export's pages: [{ id, name, path, tags, hidden, facts { key: { text, refs } } }]
##   guess(pages, places, opts)     { factions, agents, settlements, markets, goods, groups, notes } for the builder,
##                                  places = the builder's places ({ id, name, page_id }) so a page meets its town
##
## Kinds come from tags (KIND_TAGS). Hidden pages (or under a hidden folder) stay out unless opts.dm, and so do pages
## under folders named in opts.skip_paths (default: DM/). Player characters stay out unless opts.pcs.

## Which Facts keys say what (first key found wins). Keys are compared without case.
const FIELDS := {
	"side": ["Side", "Allegiance"],
	"owner": ["Controlled by", "Owner", "Rulers", "Side", "Allegiance"],
	"leader": ["Leader", "Head", "Rulers", "Lord"],
	"population": ["Population"],
	"known_for": ["Known for", "Exports", "Goods"],
	"role": ["Role", "Class", "Type"],
	"location": ["Location", "Home", "Seat"],
	"member_of": ["Member of", "Clan", "Faction"],
	"clan": ["Clan", "Family", "House"],
	"lineage": ["Lineage", "Race", "People"],
	"status": ["Status", "State"],
	"seat": ["Seat", "Capital", "Base"],
	"rivals": ["Rivals", "Enemies"],
}
## Which tags make a page which kind.
const KIND_TAGS := {
	"town": ["town", "city", "village", "settlement"],
	"person": ["npc", "character"],
	"pc": ["pc"],
	"side": ["faction", "clan", "organization", "group", "kingdom", "nation", "country"],
	"region": ["region"],
	"dead": ["deceased", "dead"],
}
## A Role fact's words that make an engine role (first match wins; else "commoner").
const ROLE_WORDS := [
	["lord", ["lord", "daimyo", "shogun", "king", "queen", "emperor", "ruler", "head", "chief", "commander", "general", "governor", "magistrate", "leader", "master"]],
	["merchant", ["merchant", "trader", "smith", "brewer", "shopkeeper", "innkeeper", "peddler", "broker", "fisher", "farmer"]],
	["mercenary", ["mercenary", "ronin", "sellsword", "sell-sword", "bandit", "blade", "guard", "soldier", "warrior", "samurai", "captain", "duelist", "fighter"]],
	["priest", ["priest", "monk", "shrine", "miko", "cleric", "oracle", "nun", "abbot"]],
	["adventurer", ["adventurer", "hunter", "explorer", "scout", "ranger", "wanderer", "spy", "agent", "ninja", "shinobi"]],
]
## Words that make a "Known for" item a good the towns trade (the rest are notes for the DM).
const GOOD_WORDS := ["fish", "salt", "rice", "sake", "silk", "tea", "iron", "copper", "steel", "timber", "wood", "lumber", "cloth",
	"sailcloth", "lacquer", "paper", "horse", "cattle", "wool", "grain", "wheat", "barley", "wine", "beer", "ale", "spice", "herb",
	"medicine", "pottery", "ceramic", "porcelain", "glass", "gold", "silver", "gem", "jade", "coal", "oil", "fur", "hide", "leather",
	"weapon", "rifle", "gun", "blade", "sword", "armor", "armour", "tool", "ship", "boat", "fruit", "apple", "orange", "plum", "peach",
	"vegetable", "seaweed", "kelp", "pearl", "stone", "marble", "honey", "dye", "indigo", "cotton", "hemp", "linen", "tobacco", "opium",
	"incense", "charcoal", "sulphur", "sulfur", "powder", "ore", "mushroom", "noodle", "soy", "miso", "tofu", "oyster", "crab", "whale",
	"meat", "game", "venison", "pelt", "ivory", "bone", "amber", "crystal", "mana", "potion", "reagent", "ink", "brush", "fan", "doll",
	"lantern", "umbrella", "mirror", "bell", "component", "part", "machine", "engine", "foundry", "forge"]
## Words that are titles, not names (left out of the name pools).
const TITLES := ["brother", "sister", "father", "mother", "lord", "lady", "sir", "dame", "master", "old", "young", "captain", "general",
	"elder", "saint", "the", "king", "queen", "prince", "princess", "doctor", "dr", "mister", "miss", "mr", "mrs"]
## Side values that mean "nobody's".
const NEUTRAL := ["neutral", "none", "independent", "unknown", "free", "unaligned", "contested", "disputed", "unoccupied", "shared", "abandoned", "nobody", "—", "-"]
## Status words that mean the person is gone.
const DEAD_WORDS := ["dead", "deceased", "killed", "slain", "missing presumed dead"]


static func read(lk, opts := {}) -> Dictionary:
	var data = lk
	if lk is PackedByteArray:
		var raw: PackedByteArray = lk
		if raw.size() > 2 and raw[0] == 0x1f and raw[1] == 0x8b:
			raw = raw.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
		data = JSON.parse_string(raw.get_string_from_utf8())
	if not (data is Dictionary):
		return { "pages": [], "names": {} }
	var names := {}
	var parent := {}
	var hidden := {}
	for r in data.get("resources", []):
		var id := str(r.get("id", ""))
		names[id] = str(r.get("name", ""))
		parent[id] = str(r.get("parentId", "")) if r.get("parentId") != null else ""
		if r.get("isHidden", false):
			hidden[id] = true
	var skip: Array = opts.get("skip_paths", ["DM/"])
	var pages := []
	for r in data.get("resources", []):
		var id := str(r.get("id", ""))
		var path := []
		var up := id
		var under_hidden := false
		var guard := 0
		while up != "" and names.has(up) and guard < 40:
			path.push_front(names[up])
			under_hidden = under_hidden or hidden.has(up)
			up = parent.get(up, "")
			guard += 1
		var p := "/".join(path)
		if under_hidden and not opts.get("dm", false):
			continue
		if skip.any(func(s): return p.begins_with(str(s))) and not opts.get("dm", false):
			continue
		var facts := {}
		for prop in r.get("properties", []):
			if not (prop is Dictionary) or str(prop.get("type", "")) != "KEY_VALUE" or prop.get("isHidden", false):
				continue
			for row in prop.get("data", {}).get("rows", []):
				if not (row is Dictionary) or row.get("isHidden", false):
					continue
				var key := str(row.get("key", "")).strip_edges()
				if key == "":
					continue
				var v := _value(row.get("value"), names)
				if v.text != "" or not v.refs.is_empty():
					facts[key.to_lower()] = v
		pages.append({ "id": id, "name": names[id], "path": p, "tags": (r.get("tags", []) as Array).map(func(t): return str(t).to_lower()),
			"hidden": under_hidden, "facts": facts })
	return { "pages": pages, "names": names }


## A fact's value: its plain text, and the pages it mentions (ids), in order.
static func _value(v, names: Dictionary) -> Dictionary:
	var text := []
	var refs := []
	var walk := func(self_ref: Callable, n) -> void:
		if n is Dictionary:
			if n.get("type") == "text":
				text.append(str(n.get("text", "")))
			elif n.get("type") == "mention":
				var rid := str(n.get("attrs", {}).get("id", ""))
				if rid != "":
					refs.append(rid)
					text.append(str(names.get(rid, n.get("attrs", {}).get("text", ""))))
			for c in n.get("content", []):
				self_ref.call(self_ref, c)
		elif n is Array:
			for c in n:
				self_ref.call(self_ref, c)
		elif n is String:
			text.append(n)
	walk.call(walk, v)
	return { "text": " ".join(text).strip_edges(), "refs": refs }


static func _kind(page: Dictionary, kinds: Dictionary) -> String:
	for k in ["pc", "person", "town", "side", "region"]:
		if (page.tags as Array).any(func(t): return t in kinds.get(k, [])):
			return k
	return ""


static func _fact(page: Dictionary, field: String, fields: Dictionary):
	for key in fields.get(field, []):
		var f = page.facts.get(str(key).to_lower())
		if f != null:
			return f
	return null


## The first guess. places: the builder's places ({ id, name, page_id }). opts: { fields, kinds, role_words, pcs, dm }.
static func guess(read_out: Dictionary, places: Array, opts := {}) -> Dictionary:
	var fields: Dictionary = opts.get("fields", FIELDS)
	var kinds: Dictionary = opts.get("kinds", KIND_TAGS)
	var role_words: Array = opts.get("role_words", ROLE_WORDS)
	var good_words: Array = opts.get("good_words", GOOD_WORDS)
	var pages: Array = read_out.get("pages", [])
	var by_id := {}
	for p in pages:
		by_id[p.id] = p
	var place_of_page := {}
	var place_by_name := {}
	for pl in places:
		if str(pl.get("page_id", "")) != "":
			place_of_page[str(pl.page_id)] = pl.id
		place_by_name[LifeBuilder._id(str(pl.name))] = pl.id
	var notes := []
	# Where a fact points: a place id (by its page, else by name).
	var place_from := func(f) -> String:
		if f == null:
			return ""
		for rid in f.refs:
			if place_of_page.has(rid):
				return place_of_page[rid]
		for rid in f.refs:
			var nid := LifeBuilder._id(str(read_out.names.get(rid, "")))
			if place_by_name.has(nid):
				return place_by_name[nid]
		for part in str(f.text).split(","):
			var nid := LifeBuilder._id(part)
			if place_by_name.has(nid):
				return place_by_name[nid]
		return ""
	# A side's id from a fact: its page's name when it mentions one, else its words; "" for nobody's.
	# Words in brackets or after a ";" or a dash are a note ("Iron Crest (nominal)"); a value that starts with a known
	# side's name is that side ("Iron Crest checkpoint garrison").
	var side_pages := {}
	for p in pages:
		if _kind(p, kinds) == "side":
			side_pages[LifeBuilder._id(p.name)] = true
	var side_from := func(f) -> String:
		if f == null:
			return ""
		var t := ""
		if not f.refs.is_empty():
			t = str(read_out.names.get(f.refs[0], ""))
		if t == "":
			t = str(f.text)
			for cut in ["(", ";", ",", " — ", " - ", ":"]:
				t = t.split(cut)[0]
		t = t.strip_edges()
		var sid := LifeBuilder._id(t)
		if sid == "" or t.to_lower() in NEUTRAL or NEUTRAL.any(func(n): return t.to_lower().begins_with(str(n) + " ")):
			return ""
		var best := ""
		for k in side_pages:
			if (sid == k or sid.begins_with(k + "_") or sid.ends_with("_" + k)) and k.length() > best.length():
				best = k
		if best != "":
			return best
		for word in ["contested", "the"]:
			if sid.begins_with(word + "_"):
				sid = sid.substr(word.length() + 1)
		return sid
	# ---- sides: every side page, and every side a town is held by ----
	var sides := {}
	var side_names := {}
	for p in pages:
		if _kind(p, kinds) == "side":
			var sid := LifeBuilder._id(p.name)
			side_names[sid] = p.name
			sides[sid] = { "page": p, "towns": [] }
	# ---- towns ----
	var settlements := {}
	var markets := {}
	var goods := {}
	for p in pages:
		if _kind(p, kinds) != "town":
			continue
		var pid: String = place_of_page.get(p.id, place_by_name.get(LifeBuilder._id(p.name), ""))
		if pid == "":
			continue
		var s := { "guards": 10, "guard_cap": 20, "guard_growth": 0.2, "fort": 1.0, "tax": 4, "size": 1, "treasury": 200 }
		var why := []
		var owner_f = _fact(p, "owner", fields)
		var owner: String = side_from.call(owner_f)
		if owner != "":
			s.owner = owner
			why.append("held by %s (%s)" % [owner, "Facts"])
			if not sides.has(owner):
				side_names[owner] = str(read_out.names.get(owner_f.refs[0], "")) if not owner_f.refs.is_empty() else str(owner_f.text).split(",")[0].strip_edges()
				sides[owner] = { "page": null, "towns": [] }
			sides[owner].towns.append(pid)
		var pop_f = _fact(p, "population", fields)
		if pop_f != null:
			var n := _number(str(pop_f.text))
			if n > 0:
				s.size = 0.5 if n < 1000 else (1 if n < 5000 else (2 if n < 20000 else 3))
				s.guards = int(clampf(n / 250.0, 5, 200))
				s.guard_cap = int(s.guards * 1.4)
				s.treasury = int(clampf(n / 10.0, 100, 5000))
				why.append("population %d" % n)
		var known_f = _fact(p, "known_for", fields)
		var produce := {}
		var flavour := []
		if known_f != null:
			for word in _list(str(known_f.text)):
				var g := LifeBuilder._id(word)
				if g == "" or g.length() > 30:
					continue
				# Only what reads like a good becomes one: its last word (the thing itself, singular) is in GOOD_WORDS.
				# "smoked fish" and "sea salt" are goods; "fishing docks", "tea trade" and "sunrise duels" stay notes.
				var last: String = word.split(" ")[-1].strip_edges()
				var one := last.trim_suffix("ies") + "y" if last.ends_with("ies") else (last.trim_suffix("es") if last.ends_with("ses") or last.ends_with("shes") else last.trim_suffix("s"))
				if not (last in good_words or one in good_words):
					flavour.append(word)
					continue
				produce[g] = 4.0
				goods[g] = int(goods.get(g, 0)) + 1
			if not produce.is_empty():
				why.append("known for %s" % ", ".join(produce.keys()))
			if not flavour.is_empty():
				why.append("also known for %s (not goods)" % ", ".join(flavour))
		settlements[pid] = s
		if not produce.is_empty():
			markets[pid] = { "produce": produce }
		notes.append({ "kind": "town", "id": pid, "page": p.name, "because": "; ".join(why) if not why.is_empty() else "no Facts: plain defaults" })
	# ---- people ----
	var agents := []
	var used := {}
	var lord_of := {}
	for p in pages:
		var k := _kind(p, kinds)
		if k != "person" and not (k == "pc" and opts.get("pcs", false)):
			continue
		var st = _fact(p, "status", fields)
		var dead := (p.tags as Array).any(func(t): return t in kinds.get("dead", [])) or (st != null and DEAD_WORDS.any(func(w): return str(st.text).to_lower().contains(w)))
		if dead:
			continue
		var aid := LifeBuilder._id(p.name)
		if aid == "" or used.has(aid):
			continue
		used[aid] = true
		var why := []
		var home: String = place_from.call(_fact(p, "location", fields))
		if home != "":
			why.append("lives in %s" % home)
		var side: String = side_from.call(_fact(p, "side", fields))
		if side == "":
			var mf = _fact(p, "member_of", fields)
			if mf != null:
				var cand: String = side_from.call(mf)
				if sides.has(cand):
					side = cand
		var role_text := str(_fact(p, "role", fields).text if _fact(p, "role", fields) != null else "").to_lower()
		var role := "commoner"
		for rw in role_words:
			if (rw[1] as Array).any(func(w): return role_text.contains(w)):
				role = rw[0]
				break
		var a := { "id": aid, "name": p.name, "role": role, "faction": side if side != "" else "free", "born": -25 - posmod(hash(aid), 30) }
		if home != "":
			a.home = home
		if role_text != "":
			why.append("role '%s' → %s" % [role_text, role])
		if side != "":
			why.append("side %s" % side)
		var cl = _fact(p, "clan", fields)
		if cl != null:
			a.house = LifeBuilder._id(str(read_out.names.get(cl.refs[0], cl.text)) if not cl.refs.is_empty() else str(cl.text))
		var ln = _fact(p, "lineage", fields)
		if ln != null:
			a.people = LifeBuilder._id(str(read_out.names.get(ln.refs[0], ln.text)) if not ln.refs.is_empty() else str(ln.text).split(",")[0])
		agents.append(a)
		notes.append({ "kind": "person", "id": aid, "page": p.name, "because": "; ".join(why) if not why.is_empty() else "no Facts: a commoner of no side" })
	var agent_by_page := {}
	for a in agents:
		agent_by_page[a.id] = a
	# Town leaders: a town's Leader fact names its lord (when that person is in the list).
	for p in pages:
		if _kind(p, kinds) != "town":
			continue
		var pid: String = place_of_page.get(p.id, place_by_name.get(LifeBuilder._id(p.name), ""))
		var lf = _fact(p, "leader", fields)
		if pid == "" or lf == null or not settlements.has(pid):
			continue
		for rid in lf.refs:
			var aid := LifeBuilder._id(str(read_out.names.get(rid, "")))
			if agent_by_page.has(aid):
				settlements[pid].leader = aid
				agent_by_page[aid].role = "lord"
				if not agent_by_page[aid].has("home"):
					agent_by_page[aid].home = pid
				break
	# ---- sides become factions: a side that holds a town or has a seat; the rest are groups (for causes, DK-12) ----
	var factions := {}
	var groups := {}
	var max_towns := 1
	for sid in sides:
		max_towns = maxi(max_towns, sides[sid].towns.size())
	for sid in sides:
		var info: Dictionary = sides[sid]
		var page = info.page
		var seat := ""
		var lord := ""
		var rivals := []
		if page != null:
			seat = place_from.call(_fact(page, "seat", fields))
			var lf = _fact(page, "leader", fields)
			if lf != null:
				for rid in lf.refs:
					var aid := LifeBuilder._id(str(read_out.names.get(rid, "")))
					if agent_by_page.has(aid):
						lord = aid
						break
			var rf = _fact(page, "rivals", fields)
			if rf != null:
				for rid in rf.refs:
					var r2 := LifeBuilder._id(str(read_out.names.get(rid, "")))
					if r2 != sid:
						rivals.append(r2)
				if rf.refs.is_empty():
					for word in _list(str(rf.text)):
						rivals.append(LifeBuilder._id(word))
		if seat == "" and not info.towns.is_empty():
			seat = info.towns[0]
		if info.towns.is_empty() and seat == "":
			groups[sid] = { "name": side_names.get(sid, sid), "members": agents.filter(func(a): return a.faction == sid).map(func(a): return a.id) }
			for a in agents:
				if a.faction == sid:
					a.faction = "free"
					a.groups = [sid]
			continue
		var f := { "kind": "kingdom", "name": side_names.get(sid, sid), "might": snappedf(0.8 + 0.6 * float(info.towns.size()) / float(max_towns), 0.01),
			"pool": 40 + 30 * info.towns.size(), "recruit_per_town": 0.3, "army_fraction": 0.5, "war_range": 8, "aggression": 0.1, "margin": 1.3, "seat": seat }
		if lord != "":
			f.lord = lord
			agent_by_page[lord].role = "lord"
			agent_by_page[lord].faction = sid
		if not rivals.is_empty():
			f.rivals = rivals
		factions[sid] = f
		notes.append({ "kind": "side", "id": sid, "page": page.name if page != null else side_names.get(sid, sid),
			"because": "holds %d towns%s%s%s" % [info.towns.size(), ", seat %s" % seat if seat != "" else "", ", led by %s" % lord if lord != "" else "", ", rivals %s" % ", ".join(rivals) if not rivals.is_empty() else ""] })
	for sid in factions:
		if factions[sid].has("rivals"):
			factions[sid].rivals = (factions[sid].rivals as Array).filter(func(r): return factions.has(r))
	factions["free"] = { "kind": "free" }
	# Names for people the world brings in later, from the lore's own names: surnames from the first word of the
	# two-word names, given names from the last ("Tamura Fusa"), so newcomers sound like the world (no new words).
	var names := {}
	var sur := {}
	var given := {}
	for p in pages:
		if _kind(p, kinds) in ["person", "pc"]:
			var parts: PackedStringArray = str(p.name).strip_edges().split(" ", false)
			if parts.size() == 2 and parts[0][0] == parts[0][0].to_upper() and parts[1][0] == parts[1][0].to_upper() \
					and not parts[0].to_lower() in TITLES and not parts[1].to_lower() in TITLES:
				sur[parts[0]] = true
				given[parts[1]] = true
	if sur.size() >= 8 and given.size() >= 8:
		names = { "surnames": sur.keys(), "male": given.keys(), "female": given.keys() }
	return { "factions": factions, "agents": agents, "settlements": settlements, "markets": markets, "goods": goods, "groups": groups, "notes": notes, "names": names }


## "about 12,000" → 12000; "3k" → 3000; 0 when no number.
static func _number(t: String) -> int:
	var digits := ""
	var seen := false
	for ch in t.to_lower().replace(",", ""):
		if ch >= "0" and ch <= "9" or (ch == "." and seen):
			digits += ch
			seen = true
		elif seen:
			if ch == "k":
				return int(float(digits) * 1000)
			if ch == "m":
				return int(float(digits) * 1000000)
			break
	return int(float(digits)) if digits != "" else 0


## "Smoked fish, sea salt and silk" → ["smoked fish", "sea salt", "silk"].
static func _list(t: String) -> Array:
	var out := []
	for part in t.replace(" and ", ",").replace(";", ",").replace("/", ",").split(","):
		var s := part.strip_edges().to_lower()
		if s != "":
			out.append(s)
	return out
