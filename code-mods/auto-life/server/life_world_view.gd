class_name LifeWorldView
extends RefCounted
## What the table can see and do with the engine's newer parts (Auto-Life main: weather, hidden places, draws, dungeons
## v2, timed states, people and notables), for the sidecar's requests. Each part answers only when the world's data
## turns it on, and players get only what they could see at the place: no hidden places, no dungeon timers, no GM state.
##
##   here(w, place, gm, who)    a place card: weather, closed roads, states, people and notables, draws, dungeons,
##                              hidden places hinted at (GM: all of them; players: only ones they know the way to)
##   dungeons(w, gm)            every dungeon not gone: place, rank, floors, cleared, boss, (GM) claim, neglect, breaks
##   weather(w)                 today's weather per region ({ temp °C, rain mm, fall cm of snow today, snow cm lying,
##                              storm }), and the roads closed by weather
##   reveal / fame / dungeon / state   the GM's levers (see the service)

static func here(w: LifeWorld, place: String, gm: bool, who: Array, name_of: Callable) -> Dictionary:
	var out := { "place": place, "name": name_of.call(place), "region": w.map.region_of(place) }
	if w.weather.on():
		var x := w.weather.at(place)
		if not x.is_empty():
			out.weather = { "temp": snappedf(float(x.get("temp", 0)), 0.1), "rain": snappedf(float(x.get("rain", 0)), 0.1),
				"fall": snappedf(float(x.get("fall", 0)), 0.1), "snow": snappedf(float(x.get("snow", 0)), 0.1), "storm": bool(x.get("storm", false)) }
		var closed := []
		for c in w.weather.closed_by_weather():
			var pair := _pair(c)
			if place in pair:
				closed.append({ "to": pair[1] if pair[0] == place else pair[0], "to_name": name_of.call(pair[1] if pair[0] == place else pair[0]) })
		out.closed_roads = closed
	if w.states.on():
		out.states = w.states.states_of(place).map(func(st): return { "state": str(st.get("state", "")), "phase": str(st.get("phase", "")) } if st is Dictionary else { "state": str(st), "phase": w.states.phase(place, str(st)) })
	if w.s.has("notables") and w.people.total(place) > 0.0:
		out.people = { "total": roundi(w.people.total(place)) }
		if gm:
			out.people.happiness = snappedf(w.people.happiness(place), 0.01)
			out.people.crime = snappedf(w.people.crime(place), 0.01)
		out.notables = w.people.notables_at(place).map(func(id):
			var a := w.agents.agent(id)
			return { "id": id, "name": name_of.call(id), "role": str(a.get("role", "")) })
	if w.draws.on():
		out.draws = w.draws.draws_at(place).map(func(id): return { "id": id, "name": name_of.call(id.get_slice(":", 0)),
			"fame": snappedf(w.draws.fame(id), 0.01), "visitors": roundi(w.draws.visitors(id)) })
	if w.s.has("dungeons"):
		out.dungeons = w.dungeons.at(place).map(func(d): return _dungeon(w, str(d.id), gm, name_of))
	if w.hidden.on():
		var hinted := []
		for h in w.hidden.hints_at(place):
			var hp := str(h.get("place", h)) if h is Dictionary else str(h)
			if gm or who.any(func(p): return w.hidden.knows_way(p, hp)):
				hinted.append({ "place": hp, "name": name_of.call(hp), "known_by": w.hidden.knowers(hp).size() if gm else null })
		out.hidden_near = hinted
	return out


static func dungeons(w: LifeWorld, gm: bool, name_of: Callable) -> Array:
	var out := []
	if not w.s.has("dungeons"):
		return out
	for id: String in w.s.dungeons:
		var d: Dictionary = w.s.dungeons[id]
		if str(d.get("state", "")) == "gone":
			continue
		out.append(_dungeon(w, id, gm, name_of))
	return out


static func _dungeon(w: LifeWorld, id: String, gm: bool, name_of: Callable) -> Dictionary:
	var d := w.dungeons.dungeon(id)
	var o := { "id": id, "place": str(d.get("place", "")), "place_name": name_of.call(str(d.get("place", ""))), "type": str(d.get("type", "")),
		"rank": str(d.get("rank", "")), "floors": int(d.get("floors", 0)), "floors_cleared": int(d.get("floors_cleared", 0)),
		"state": str(d.get("state", "")), "boss_alive": bool(d.get("boss_alive", false)), "boss_name": str(d.get("boss_name", "")) }
	if gm:
		o.holder = w.dungeons.holder(id)
		o.neglect = snappedf(float(d.get("neglect", 0.0)), 0.01)
		o.breaks = int(d.get("breaks", 0))
		o.break_days = float(d.get("break_days", -1.0))
	return o


static func weather(w: LifeWorld, name_of: Callable) -> Dictionary:
	if not w.weather.on():
		return { "on": false }
	var regions := {}
	for r in w.weather.regions():
		var x := w.weather.today(str(r))
		regions[str(r)] = { "temp": snappedf(float(x.get("temp", 0)), 0.1), "rain": snappedf(float(x.get("rain", 0)), 0.1),
			"fall": snappedf(float(x.get("fall", 0)), 0.1), "snow": snappedf(float(x.get("snow", 0)), 0.1), "storm": bool(x.get("storm", false)) }
	var closed := []
	for c in w.weather.closed_by_weather():
		var pair := _pair(c)
		closed.append({ "a": pair[0], "b": pair[1], "a_name": name_of.call(pair[0]), "b_name": name_of.call(pair[1]) })
	return { "on": true, "regions": regions, "closed": closed }


## A closed road as [a, b] (the engine keeps them as "a|b").
static func _pair(c) -> Array:
	if c is Array:
		return [str(c[0]), str(c[1])]
	if c is Dictionary:
		return [str(c.get("a", "")), str(c.get("b", ""))]
	var parts := str(c).split("|")
	return [parts[0], parts[1] if parts.size() > 1 else ""]
