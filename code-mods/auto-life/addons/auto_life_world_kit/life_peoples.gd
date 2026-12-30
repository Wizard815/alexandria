class_name LifePeoples
extends LifeModule
## Peoples: races, folk and cultures (the kit's "peoples" feature; design: docs/world-building.md, section 7; owner
## L48: detail only for those who matter). A people is not a class: a class is a social rank, so one person has both.
## Only named people get a people (everyone the engine names is someone who matters); the crowd stays counts.
##
## data "peoples": {
##   "kinds": { id: { label, lifespan, adult (age), old (age old age begins), death_per_year_after (0.03),
##            traits { greed|bravery|loyalty|honor|ambition: shift }, likes { people: 0..1 }, hates { people: 0..1 },
##            marry [peoples they marry; left out = anyone], serve [peoples they serve under; left out = anyone],
##            faith, culture } },
##   "default": id,
##   "by_class": { class: id }, "by_faction": { faction: id | { id: share } }, "by_place": { place: id | { id: share } }
## }
## Who is what: the agent's own "people" (world data), else by class, by faction, by home place (shares picked with the
## person's own dice), else the default. Worked out the first time anyone asks (people_of), and weekly for everyone new.
## Effects, each only when its data is there:
##   traits     nudged once, when someone gets their people
##   old age    a people's own: a long-lived folk refuses the engine's old-age death before its "old" age (a gate); a
##              short-lived one dies of age from its "old" age on, death_per_year_after a year past it (own dice)
##   likes / hates   a faction of one people feels them toward factions of another (faction feelings, at the start)
##   marry      a gate: two people marry only if each one's people may marry the other's
##   serve      a gate on taking service or going over to another side ("join" { agent, from, to } on engines that
##              ask it, and a betrayal's "defect" with "to")
##   names      kinds[p].names { male, female, surnames }: on engines with a naming hook (world.namer), anyone the
##              engine names gets a name from their people's pools (a house keeps its own name as the surname); a game's
##              own namer, if it set one first, is left alone
## card(id): { people, label, age, stage (child, adult, old), lifespan, faith, culture } for an info card.
## State s.peoples: { of: { agent id: people } }.

var _rng := LifeRng.new()   # the kit's own dice (LifeKitDice keys), never the world's
var _year := -999


func _cfg() -> Dictionary:
	return data.get("peoples", {})


func kinds() -> Dictionary:
	return _cfg().get("kinds", {})


func setup() -> void:
	s.peoples = { "of": {}, "named": 0 }
	w.add_gate(gate)
	if "namer" in w and not (w.get("namer") as Callable).is_valid() and kinds().values().any(func(k): return k.has("names")):
		w.set("namer", name_for)
	for id: String in s.agents:
		people_of(id)
	_feelings()


func loaded() -> void:
	_year = -999


func daily() -> void:
	if w.day() % 7 == 0:
		for id: String in s.agents:
			if not s.peoples.of.has(id):
				people_of(id)
	var y := w.history.year()
	if y != _year:
		if _year != -999:
			_old_age(y)
		_year = y


## A named person's people (worked out and kept the first time).
func people_of(id: String) -> String:
	if s.peoples.of.has(id):
		return s.peoples.of[id]
	var a := w.agents.agent(id)
	if a.is_empty():
		return ""
	var p := _work_out(a)
	s.peoples.of[id] = p
	a.people = p
	var k: Dictionary = kinds().get(p, {})
	for t: String in k.get("traits", {}):
		if a.traits.has(t):
			a.traits[t] = clampf(float(a.traits[t]) + float(k.traits[t]), 0.0, 1.0)
	return p


## A name for someone the engine is naming (world.namer): from the pools of the people they would be, "" when that
## people has none (the engine's own name is used then). Its own dice, counted in the save, so a load names the same.
func name_for(ctx: Dictionary) -> String:
	var p := _work_out({ "class": ctx.get("class", ""), "faction": ctx.get("faction", ""), "home": ctx.get("place", ""), "id": str(ctx) })
	var pools: Dictionary = kinds().get(p, {}).get("names", {})
	if pools.is_empty():
		return ""
	var g := str(ctx.get("gender", ""))
	var given: Array = pools.get(g, []) if g != "" and pools.has(g) else pools.get("male", []) + pools.get("female", [])
	if given.is_empty():
		return ""
	s.peoples.named = int(s.peoples.get("named", 0)) + 1
	_rng.seed = LifeKitDice.key([int(data.get("seed", 1)), "name", int(s.peoples.named)])
	var out := str(given[_rng.randi_range(0, given.size() - 1)])
	var house := str(ctx.get("house", ""))
	var sur: Array = pools.get("surnames", [])
	if house != "":
		out += " " + house
	elif not sur.is_empty():
		out += " " + str(sur[_rng.randi_range(0, sur.size() - 1)])
	return out


func _work_out(a: Dictionary) -> String:
	if str(a.get("people", "")) != "" and kinds().has(a.people):
		return a.people
	var c: Dictionary = _cfg()
	var cls := str(a.get("class", ""))
	if c.get("by_class", {}).has(cls):
		return str(c.by_class[cls])
	var f := str(a.get("faction", ""))
	if c.get("by_faction", {}).has(f):
		return _pick(c.by_faction[f], a.id)
	var home := str(a.get("home", ""))
	if c.get("by_place", {}).has(home):
		return _pick(c.by_place[home], a.id)
	return str(c.get("default", ""))


func _pick(v, id: String) -> String:
	if not (v is Dictionary):
		return str(v)
	_rng.seed = LifeKitDice.key([int(data.get("seed", 1)), "people", id])
	var total := 0.0
	for k: String in v:
		total += float(v[k])
	var roll := _rng.randf() * total
	for k: String in v:
		roll -= float(v[k])
		if roll < 0.0:
			return k
	return str(v.keys().back())


## For an info card: { people, label, age, stage, lifespan, faith, culture }.
func card(id: String) -> Dictionary:
	var a := w.agents.agent(id)
	if a.is_empty():
		return {}
	var p := people_of(id)
	var k: Dictionary = kinds().get(p, {})
	var age := w.history.year() - int(a.get("born", w.history.year()))
	var stage := "adult"
	if age < int(k.get("adult", 16)):
		stage = "child"
	elif age >= int(k.get("old", data.get("lifespan", {}).get("old_age", 55))):
		stage = "old"
	return { "people": p, "label": k.get("label", p), "age": age, "stage": stage, "lifespan": k.get("lifespan", 0),
		"faith": k.get("faith", ""), "culture": k.get("culture", "") }


## How one people feels about another: likes - hates (-1..1).
func feeling(p: String, q: String) -> float:
	var k: Dictionary = kinds().get(p, {})
	return float(k.get("likes", {}).get(q, 0.0)) - float(k.get("hates", {}).get(q, 0.0))


## The people of a faction: its data "people", else its single by_faction people, else the default (a faction with
## mixed shares has no single people).
func faction_people(f: String) -> String:
	var fd := w.factions.fdata(f)
	if fd.has("people"):
		return str(fd.people)
	var v = _cfg().get("by_faction", {}).get(f, null)
	if v is Dictionary:
		return ""
	return str(v) if v != null else str(_cfg().get("default", ""))


func _feelings() -> void:
	if not s.has("feelings"):
		s.feelings = {}
	for f: String in s.factions:
		var p := faction_people(f)
		if p == "":
			continue
		for g: String in s.factions:
			var q := faction_people(g)
			if g == f or q == "":
				continue
			for how: String in ["likes", "hates"]:
				var v := float(kinds().get(p, {}).get(how, {}).get(q, 0.0))
				if v <= 0.0:
					continue
				if not s.feelings.has(f):
					s.feelings[f] = { "likes": {}, "hates": {} }
				if not s.feelings[f].has(how):
					s.feelings[f][how] = {}
				s.feelings[f][how][g] = maxf(float(s.feelings[f][how].get(g, 0.0)), v)


func _old_age(y: int) -> void:
	for id: String in s.peoples.of:
		var a := w.agents.agent(id)
		if a.is_empty() or a.state in ["dead", "faded"]:
			continue
		var k: Dictionary = kinds().get(s.peoples.of[id], {})
		if not k.has("old"):
			continue
		var over := y - int(a.born) - int(k.old)
		if over <= 0 or int(k.old) >= int(data.get("lifespan", {}).get("old_age", 55)):
			continue
		_rng.seed = LifeKitDice.key([int(data.get("seed", 1)), "age", id, y])
		if _rng.randf() < over * float(k.get("death_per_year_after", 0.03)):
			w.agents.kill(id, "old age (%d)" % (y - int(a.born)))


func gate(action: String, ctx: Dictionary) -> bool:
	match action:
		"death":
			var why := str(ctx.get("why", ""))
			if why.begins_with("old age"):
				var id := str(ctx.get("agent", ""))
				var k: Dictionary = kinds().get(people_of(id), {})
				if k.has("old"):
					var age := w.history.year() - int(w.agents.agent(id).get("born", 0))
					return age >= int(k.old)
		"marry":
			var p := people_of(str(ctx.get("a", "")))
			var q := people_of(str(ctx.get("b", "")))
			return _may(p, q, "marry") and _may(q, p, "marry")
		"join":
			var p := people_of(str(ctx.get("agent", "")))
			var q := faction_people(str(ctx.get("to", "")))
			return q == "" or _may(p, q, "serve")
		"defect":
			if ctx.has("to"):
				var p := people_of(str(ctx.get("agent", "")))
				var q := faction_people(str(ctx.to))
				return q == "" or _may(p, q, "serve")
	return true


func _may(p: String, q: String, what: String) -> bool:
	var k: Dictionary = kinds().get(p, {})
	if not k.has(what) or p == "" or q == "":
		return true
	return (k[what] as Array).has(q)
