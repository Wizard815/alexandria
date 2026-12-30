class_name LifeMinds
extends RefCounted
## What people think, and the table changing it (owner, 2026-12-18: "Minerva will help sway the minds and worth of the
## NPCs"; "auto life will depend on LLMs" as its architect). Static helpers over the engine's own people: nothing here
## keeps state of its own, every change is an engine opinion, memory or coin that the sim already reads.
##
##   mind(w, id, gm, name_of)        a person as the table sees them: who they are, and (for the GM's assistant) their
##                                   traits, what drives them, who they like and hate and why, what they remember
##   sway(w, of, about, approach, margin, opts)   the table works on someone's mind (persuade, intimidate, deceive, bribe,
##                                   gift, inspire): the roll's margin (total - DC) and the person's own nature decide how
##                                   far they move. A bad miss backfires. Coins change hands for a bribe or a gift.
##   brief(w, since_day, name_of, public)   what an architect (a model steering the world) needs to read: the day's most
##                                   important news, wars, unrest, the DM's goals and arcs, and the people who drive things
##
## Opinions are the engine's (LifeAgents.add_opinion): about any id, so "party:main" works for a party. The sim reads
## opinions between its own people (who betrays whom, who helps whom); a party's are for the table and the assistants.

const APPROACHES := ["persuade", "intimidate", "deceive", "bribe", "gift", "inspire"]
const MAX_SWAY := 30.0


## A word for an opinion number, for players and for a model.
static func feeling(v: float) -> String:
	if v >= 60.0:
		return "devoted"
	if v >= 25.0:
		return "friendly"
	if v > -25.0:
		return "neutral"
	if v > -60.0:
		return "hostile"
	return "hateful"


static func mind(w: LifeWorld, id: String, gm: bool, name_of: Callable, about := "party:main") -> Dictionary:
	var a := w.agents.agent(id)
	if a.is_empty():
		return {}
	var toward := w.agents.opinion(id, about)
	var out := { "id": id, "name": str(a.get("name", id)).trim_prefix("PLACEHOLDER "), "role": str(a.get("role", "")), "title": str(a.get("title", "")),
		"side": name_of.call(str(a.get("faction", ""))), "home": name_of.call(str(a.get("home", ""))),
		"at": name_of.call(str(a.get("at", ""))), "alive": w.agents.alive(id),
		"toward_party": { "feeling": feeling(toward) } }
	if not gm:
		return out
	out.toward_party.value = snappedf(toward, 0.1)
	out.toward_party.reasons = w.agents.opinion_reasons(id, about).map(func(m): return { "value": m.value, "why": str(m.get("why", "")) })
	out.traits = a.get("traits", {}).duplicate()
	out.money = snappedf(_coins_of(w, a), 1.0)
	out.fame = snappedf(float(a.get("fame", 0)), 0.1)
	out.power = snappedf(float(a.get("power", 0)), 0.1)
	out.spouse = name_of.call(str(a.get("spouse", "")))
	var m: Dictionary = w.agents.motives(id) if w.agents.alive(id) else {}
	var drives := m.keys()
	drives.sort_custom(func(x, y): return float(m[x]) > float(m[y]))
	out.drives = drives.slice(0, 3).map(func(k): return { "drive": k, "strength": snappedf(float(m[k]), 0.01) })
	# Who they feel most strongly about, either way (not the party: that's above).
	var ops := []
	for other: String in a.get("opinions", {}):
		if other == about:
			continue
		var v := w.agents.opinion(id, other)
		if absf(v) >= 5.0:
			var why: Array = w.agents.opinion_reasons(id, other).map(func(r): return str(r.get("why", "")))
			ops.append({ "about": name_of.call(other), "id": other, "value": snappedf(v, 0.1), "feeling": feeling(v), "why": why.slice(-2) })
	ops.sort_custom(func(x, y): return absf(x.value) > absf(y.value))
	out.opinions = ops.slice(0, 8)
	var grudges := []
	for f: String in a.get("grudges", {}):
		grudges.append({ "against": name_of.call(f), "strength": snappedf(float(a.grudges[f]), 0.01) })
	out.grudges = grudges
	out.memory = (a.get("memory", []) as Array).slice(-8)
	return out


## How far someone moves: the roll's margin, their nature against this approach, and (bribe, gift) the coins against what
## they already have. Returns { ok, before, after, delta, feeling, note } (ok false: nothing changed).
static func sway(w: LifeWorld, of: String, about: String, approach: String, margin: int, opts := {}) -> Dictionary:
	if not approach in APPROACHES:
		return { "ok": false, "note": "approach is one of %s" % [APPROACHES] }
	if not w.agents.alive(of):
		return { "ok": false, "note": "no living person '%s'" % of }
	if about == "" or about == of:
		return { "ok": false, "note": "about: a party (party:<id>) or another person" }
	var a := w.agents.agent(of)
	var t: Dictionary = a.traits
	var coins := maxf(0.0, float(opts.get("coins", 0)))
	var by := str(opts.get("by", about))
	var before := w.agents.opinion(of, about)
	# Turning someone against their own side or lord is harder: loyalty holds them.
	var against_own := false
	if not about.begins_with("party:"):
		var other := w.agents.agent(about)
		against_own = not other.is_empty() and str(other.get("faction", "")) != "" and other.get("faction") == a.get("faction") and int(opts.get("toward", 1)) < 0
	var nature := 1.0
	var delta := 0.0
	var days := 365
	match approach:
		"persuade":
			nature = 1.2 - 0.5 * float(t.get("loyalty", 0.5)) if against_own else 1.0
		"inspire":
			nature = 0.6 + 0.6 * float(t.get("bravery", 0.5)) * float(t.get("ambition", 0.5)) * 2.0
		"intimidate":
			nature = 1.4 - float(t.get("bravery", 0.5))
			days = 60
		"deceive":
			nature = 1.2 - 0.4 * float(t.get("honor", 0.5))
			days = 30
		"bribe":
			nature = 0.4 + float(t.get("greed", 0.5)) - 0.4 * float(t.get("honor", 0.5))
		"gift":
			nature = 0.6 + 0.4 * float(t.get("honor", 0.5))
	if approach in ["bribe", "gift"]:
		if coins <= 0.0:
			return { "ok": false, "note": "a %s needs coins" % approach }
		# What the coins mean to them: a purse to a pauper, pocket money to a lord.
		var weight := coins / (20.0 + 0.1 * _coins_of(w, a))
		delta = clampf(weight * 12.0, 0.0, MAX_SWAY) * nature
		if margin < 0:
			delta *= 0.5 if margin > -5 else 0.0
		if w.has_method("to_units"):
			w.add_money(a, "money", w.to_units(coins))
		else:
			a.money = float(a.get("money", 0)) + coins
	elif margin >= 0:
		delta = (8.0 + 2.0 * margin) * nature
	elif margin <= -5:
		delta = -(4.0 + float(-margin)) * (1.0 if approach != "persuade" else 0.5)   # it backfires
	delta *= float(opts.get("toward", 1)) if approach in ["persuade", "deceive", "inspire"] and margin >= 0 else 1.0
	delta = clampf(delta, -MAX_SWAY, MAX_SWAY)
	var why := str(opts.get("why", ""))
	var label := "%s (%s%s)" % [why if why != "" else approach, approach, ", %d coins" % int(coins) if coins > 0.0 else ""]
	if absf(delta) >= 0.5:
		w.agents.add_opinion(of, about, snappedf(delta, 0.1), label, days)
	if approach == "intimidate" and margin >= 0:
		w.agents.add_opinion(of, about, -minf(10.0, delta * 0.5), "resents being threatened", 365)   # fear now, a grudge later
	w.agents.remember(a, "%s tried to %s me%s" % [by, approach, ": " + why if why != "" else ""])
	var after := w.agents.opinion(of, about)
	var note := "%s %s" % [str(a.get("name", of)).trim_prefix("PLACEHOLDER "), "is unmoved" if absf(after - before) < 0.5 else ("warms" if after > before else "turns cold")]
	return { "ok": true, "before": snappedf(before, 0.1), "after": snappedf(after, 0.1), "delta": snappedf(after - before, 0.1),
		"feeling": feeling(after), "note": note, "days": days }


## A short read of the world for an architect model: only what it needs to steer, already in names.
static func brief(w: LifeWorld, since_day: int, name_of: Callable, public: Callable, count := 15) -> Dictionary:
	var news := []
	for i in range(w.s.events.size() - 1, -1, -1):
		var e: Dictionary = w.s.events[i]
		if int(e.day) < since_day:
			break
		news.append(e)
	news.sort_custom(func(x, y): return float(x.get("salience", 0)) > float(y.get("salience", 0)) or (float(x.get("salience", 0)) == float(y.get("salience", 0)) and int(x.id) > int(y.id)))
	var top: Array = news.slice(0, count).map(func(e):
		var p: Dictionary = public.call(e)
		return { "day": p.day, "where": str(p.get("place_name", "")), "what": str(p.text), "kind": str(p.kind), "secret": not (p.get("vis", ["all"]) as Array).has("all") })
	top.sort_custom(func(x, y): return int(x.day) < int(y.day))
	var wars := []
	for pair: Array in w.s.get("wars", []):
		wars.append([name_of.call(str(pair[0])), name_of.call(str(pair[1]))])
	var out := { "day": w.day(), "date": w.date_string(), "since_day": since_day, "happened": news.size(), "news": top, "wars": wars,
		"moods": w.reactions.on() }
	var director := w.module("director")
	if director != null:
		var goals := []
		for gid: String in director.goals():
			var g: Dictionary = director.goals()[gid]
			if str(g.get("state", "")) == "going":
				goals.append({ "id": gid, "who": name_of.call(str(g.agent)), "kind": g.kind, "target": name_of.call(str(g.target)), "why": g.get("why", "") })
		out.dm_goals = goals
	var arcs := w.module("arcs")
	if arcs != null:
		out.arcs = arcs.arcs().map(func(x): return { "id": x.id, "kind": x.kind, "status": x.status, "secret": x.secret })
	# The people who drive things: the most powerful and famous living named people.
	var movers := []
	for id: String in w.s.agents:
		var a: Dictionary = w.s.agents[id]
		if not w.agents.alive(id) or str(a.get("name", "")) == "" or a.get("role", "") in ["child", "commoner"]:
			continue
		movers.append(a)
	movers.sort_custom(func(x, y): return float(x.get("power", 0)) + float(x.get("fame", 0)) > float(y.get("power", 0)) + float(y.get("fame", 0)))
	out.movers = movers.slice(0, 8).map(func(a):
		var m: Dictionary = w.agents.motives(a.id)
		var top_drive := ""
		for k in m:
			if top_drive == "" or float(m[k]) > float(m[top_drive]):
				top_drive = k
		return { "id": a.id, "name": a.name, "role": a.role, "side": name_of.call(str(a.get("faction", ""))), "at": name_of.call(str(a.get("at", ""))), "drive": top_drive })
	return out


## A person's money in coins (AL-22 engines store whole units, scale in data money.scale).
static func _coins_of(w: LifeWorld, a: Dictionary) -> float:
	return w.coins(a.get("money", 0)) if w.has_method("to_units") else float(a.get("money", 0))
