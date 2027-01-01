class_name LifeTableView
extends RefCounted
## What a tabletop rules layer needs to read from the living world, for the GM (requests /w/<id>/table/<op>). The
## numbers are the sim's own: no game system lives here. The Alexandria mod turns them into 5e (alexandria/srd5e.mjs);
## another system could read the same.
##
##   threats(w, region, place, reach)   who is out there: lairs (side, heads, home range), bands on the move (raiders,
##                               prowlers, armies, caravans, travellers), risings; in one region, within reach days of
##                               a place (and lairs whose range covers it), or all
##   route(w, from, to)          the road a party would take, leg by leg: days, by, terrain, closed, and on each leg the
##                               lairs whose range covers it and the bands on it now
##   dungeon(w, id)              one dungeon for stocking: rank and where it sits among the world's ranks, floors with
##                               the kinds and heads on each (with ecology), the boss
##   people(w, place, side)      named people with role, class, power, fame and title
##   standing(w, about)          each side's feeling about a party: the mean of what its named people think of it
##   take(w, place, good, qty)   the party bought (or sold, qty < 0) goods in a market: its stock moves
##
## From the engine (docs/22-paths-at-scale.md): "danger" 0..1 (danger_at, road_danger, region_danger: raids, clashes,
## marches, falls and beatings of the last 7 days, and fighting bands there now), a band's spot on its road ("t" of
## the way from "at" to "to", and "point" in map units), and "rough": true for a place in a far region when the world
## runs distance detail (the sim works it only every few days there, so its numbers lag).

const MOVERS := ["raid", "prowl", "attack", "clear", "settle", "trade", "travel", "return"]


static func threats(w: LifeWorld, region: String, place: String, name_of: Callable, reach := 2.0) -> Dictionary:
	var near := {}
	if place != "":
		near[place] = 0.0
		for e: Dictionary in w.map.within(place, reach):   # [{ id, days }], nearest first
			near[str(e.id)] = float(e.days)
	var wanted := func(p: String) -> bool:
		if place != "":
			return near.has(p)
		return region == "" or w.map.region_of(p) == region
	var lairs := []
	for lp: String in w.s.get("lairs", {}):
		var l: Dictionary = w.s.lairs[lp]
		var covers := false
		if place != "":
			covers = w.factions.in_range(lp, place)
		if not (wanted.call(lp) or covers):
			continue
		var f := str(l.get("faction", ""))
		lairs.append({ "place": lp, "place_name": name_of.call(lp), "region": w.map.region_of(lp), "side": f, "side_name": name_of.call(f),
			"kind": w.factions.kind(f), "heads": roundi(float(l.get("members", 0))), "strength": snappedf(w.factions.lair_strength(lp), 0.1),
			"range_days": snappedf(w.factions.lair_range(lp), 0.1), "hunger": snappedf(float(l.get("hunger", 0)), 0.01),
			"days_away": snappedf(near.get(lp, w.map.days(place, lp) if place != "" else -1.0), 0.1), "in_range": covers,
			"danger": snappedf(w.danger_at(lp), 0.01), "rough": rough_at(w, lp) })
	var bands := []
	for g: Dictionary in w.s.get("groups", []):
		var at := str(g.get("at", ""))
		var next := str(g.path[0]) if g.get("path", []).size() > 0 else at
		if not (wanted.call(at) or wanted.call(next)):
			continue
		bands.append(band(w, g, name_of))
	var risings := []
	for r: Dictionary in w.data.get("risings", []):
		if w.risings != null:
			var rs := w.risings.state(str(r.id))
			if not rs.is_empty():
				risings.append({ "id": r.id, "side": str(r.get("faction", "")), "side_name": name_of.call(str(r.get("faction", ""))),
					"fury": snappedf(float(rs.get("fury", 0)), 0.1), "warlord": name_of.call(str(rs.get("warlord", ""))) if str(rs.get("warlord", "")) != "" else "" })
	var danger := -1.0
	if place != "":
		danger = w.danger_at(place)
	elif region != "":
		danger = w.region_danger(region)
	var rough := false
	if place != "":
		rough = rough_at(w, place)
	elif region != "":
		rough = w.detail != null and w.detail.on and not w.detail.near_regions().has(region)
	return { "day": w.day(), "region": region, "place": place, "reach_days": reach if place != "" else -1.0, "lairs": lairs, "bands": bands, "risings": risings,
		"danger": snappedf(danger, 0.01), "rough": rough }


## True when a place's numbers lag: it lies in a far region while the world runs distance detail.
static func rough_at(w: LifeWorld, place: String) -> bool:
	return w.detail != null and w.detail.on and place != "" and w.detail.tier(place) == "far"


## A group on the move as the table sees it. heads: about how many there are (strength over the side's might).
static func band(w: LifeWorld, g: Dictionary, name_of: Callable) -> Dictionary:
	var f := str(g.get("faction", ""))
	var might := maxf(w.factions.might(f), 0.01)
	var o := { "id": str(g.id), "side": f, "side_name": name_of.call(f), "side_kind": w.factions.kind(f), "kind": str(g.get("kind", "")),
		"job": str(g.get("job", "")), "at": str(g.get("at", "")), "at_name": name_of.call(str(g.get("at", ""))),
		"to": str(g.path[0]) if g.get("path", []).size() > 0 else "", "target": str(g.get("target", "")), "target_name": name_of.call(str(g.get("target", ""))),
		"strength": snappedf(float(g.get("strength", 0)), 0.1), "heads": maxi(1, roundi(float(g.get("strength", 0)) / might)),
		"hostile_to_travellers": w.factions.lairfolk(f) or str(g.get("job", "")) in ["raid", "prowl", "attack"] }
	var pos := w.group_position(g)
	o.t = snappedf(float(pos.t), 0.01)
	if str(pos.to) != str(pos.from):
		o.to = str(pos.to)
	o.to_name = name_of.call(o.to) if o.to != "" else ""
	var pt := w.group_point(g)
	o.point = [snappedf(pt.x, 0.1), snappedf(pt.y, 0.1)]
	o.rough = rough_at(w, o.at)
	if str(g.get("agent", "")) != "":
		o.leader = str(g.agent)
		o.leader_name = name_of.call(str(g.agent))
	if not g.get("cargo", {}).is_empty():
		o.cargo = g.cargo.duplicate()
	return o


static func route(w: LifeWorld, from: String, to: String, name_of: Callable) -> Dictionary:
	var way := w.map.route(from, to)
	if way.is_empty():
		return {}
	var stops: Array = way.get("stops", [])
	var legs := []
	for i in range(stops.size() - 1):
		var a := str(stops[i])
		var b := str(stops[i + 1])
		var link := _link(w, a, b)
		var leg := { "a": a, "b": b, "a_name": name_of.call(a), "b_name": name_of.call(b), "days": snappedf(w.map.leg_days(a, b), 0.01),
			"by": str(link.get("by", "road")), "terrain": str(link.get("terrain", w.map.biome_of(b))), "region": w.map.region_of(b),
			"closed": not w.map.can_pass(a, b), "lairs": [], "bands": [],
			"danger": snappedf(maxf(w.danger_at(a), w.danger_at(b)), 0.01), "rough": rough_at(w, a) or rough_at(w, b) }
		for lp: String in w.s.get("lairs", {}):
			if w.factions.in_range(lp, a) or w.factions.in_range(lp, b):
				var l: Dictionary = w.s.lairs[lp]
				leg.lairs.append({ "place": lp, "place_name": name_of.call(lp), "side": str(l.faction), "side_name": name_of.call(str(l.faction)),
					"kind": w.factions.kind(str(l.faction)), "heads": roundi(float(l.get("members", 0))) })
		for g: Dictionary in w.s.get("groups", []):
			var at := str(g.get("at", ""))
			var nx := str(g.path[0]) if g.get("path", []).size() > 0 else at
			if (at == a and nx == b) or (at == b and nx == a) or at == a or at == b:
				leg.bands.append(band(w, g, name_of))
		legs.append(leg)
	return { "from": from, "to": to, "from_name": name_of.call(from), "to_name": name_of.call(to), "days": snappedf(float(way.get("days", 0)), 0.01), "legs": legs,
		"danger": snappedf(w.road_danger(from, to), 0.01), "rough": legs.any(func(l): return l.rough), "season": w.season() }


static func _link(w: LifeWorld, a: String, b: String) -> Dictionary:
	for l: Dictionary in w.data.get("links", []):
		if (str(l.a) == a and str(l.b) == b) or (str(l.a) == b and str(l.b) == a):
			return l
	return {}


static func dungeon(w: LifeWorld, id: String, name_of: Callable) -> Dictionary:
	if not w.s.has("dungeons") or not w.s.dungeons.has(id):
		return {}
	var d := w.dungeons.dungeon(id)
	var ranks: Array = w.dungeons.ranks()
	var rank := str(d.get("rank", ""))
	var o := { "id": id, "place": str(d.get("place", "")), "place_name": name_of.call(str(d.get("place", ""))), "type": str(d.get("type", "")),
		"state": str(d.get("state", "")), "rank": rank, "rank_index": ranks.find(rank), "ranks": ranks.size(),
		"floors": int(d.get("floors", 0)), "floors_cleared": int(d.get("floors_cleared", 0)), "boss_alive": bool(d.get("boss_alive", false)),
		"boss_name": str(d.get("boss_name", "")), "holder": w.dungeons.holder(id), "monsters": d.get("monsters", {}).duplicate(), "floor_list": [] }
	o.holder_name = name_of.call(o.holder) if o.holder != "" else ""
	var eco := w.dungeons.ecology(id)
	if not eco.is_empty():
		o.top = str(eco.get("top", ""))
		for f: Dictionary in eco.get("floors", []):
			o.floor_list.append({ "floor": int(f.floor), "terrain": str(f.get("terrain", "")), "heads": f.get("heads", {}).duplicate() })
	return o


static func people(w: LifeWorld, place: String, side: String, name_of: Callable) -> Array:
	var out := []
	for id: String in w.s.get("agents", {}):
		var a: Dictionary = w.s.agents[id]
		if str(a.get("state", "")) == "dead":
			continue
		if place != "" and str(a.get("at", a.get("home", ""))) != place and str(a.get("home", "")) != place:
			continue
		if side != "" and str(a.get("faction", "")) != side:
			continue
		out.append({ "id": id, "name": name_of.call(id), "role": str(a.get("role", "")), "class": str(a.get("class", "")),
			"power": snappedf(float(a.get("power", 0)), 0.1), "fame": snappedf(float(a.get("fame", 0)), 0.1), "title": str(a.get("title", "")),
			"side": str(a.get("faction", "")), "side_name": name_of.call(str(a.get("faction", ""))), "at": str(a.get("at", "")),
			"items": w.items.of(id).size() if w.items != null else 0 })
	return out


static func standing(w: LifeWorld, about: String, name_of: Callable) -> Array:
	var by := {}
	for id: String in w.s.get("agents", {}):
		var a: Dictionary = w.s.agents[id]
		if str(a.get("state", "")) == "dead":
			continue
		var f := str(a.get("faction", ""))
		if f == "" or f == "free":
			continue
		var v := w.agents.opinion(id, about)
		var row: Dictionary = by.get(f, { "sum": 0.0, "people": 0, "know": 0 })
		row.people += 1
		if v != 0.0:
			row.sum += v
			row.know += 1
		by[f] = row
	var out := []
	for f: String in by:
		var row: Dictionary = by[f]
		var lord := w.agents.lord_of(f)
		out.append({ "side": f, "side_name": name_of.call(f), "people": row.people, "know_party": row.know,
			"feeling": snappedf(row.sum / maxf(1.0, float(row.people)), 0.1),
			"lord": lord, "lord_name": name_of.call(lord) if lord != "" else "", "lord_feeling": snappedf(w.agents.opinion(lord, about), 0.1) if lord != "" else 0.0 })
	out.sort_custom(func(x, y): return absf(x.feeling) > absf(y.feeling))
	return out


static func take(w: LifeWorld, place: String, good: String, qty: float) -> Dictionary:
	if not w.economy.has_market(place) or not w.economy.goods().has(good):
		return {}
	var have := w.economy.stock(place, good)
	var moved := minf(qty, have) if qty > 0 else qty
	w.economy.add_stock(place, good, -moved)
	return { "place": place, "good": good, "moved": snappedf(moved, 0.01), "stock": snappedf(w.economy.stock(place, good), 0.01),
		"price": snappedf(w.economy.price(place, good), 0.01) }
