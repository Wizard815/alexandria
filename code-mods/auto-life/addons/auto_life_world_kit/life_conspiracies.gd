class_name LifeConspiracies
extends LifeModule
## Conspiracies with leads (the kit's "conspiracies" feature; research report rec: Dwarf Fortress v50 intrigue, a
## villain network with a leader, members and a plot, and a leads ledger the players fill in). A conspiracy is a hidden
## plot that grows on its own while the world runs, and leaves traces the party can find:
##
##   it grows       progress goes from 0 to 1 in about its days with two or three members (alone a third longer,
##                  with five a quarter quicker)
##   it recruits    now and then someone near a member joins: bribed (greedy), blackmailed (no honour) or talked
##                  round (ambitious, or no love for the target); each recruit leaves a lead
##   it leaves leads  lines the party can find where they happened: who, where, and how it is known (witness,
##                  rumour, document, watch). The GM marks a lead found; found leads raise its exposure
##   it strikes     at progress 1, through the GM's hand (LifeDirector), so the world's gates still hold: a protected
##                  person can't be killed by a plot either
##   it breaks      at exposure 1 it is exposed: everyone hears, the target's side turns on its members
##
## The sim decides all of it with the kit's own dice; a model (the Architect) can only propose a plot through the GM.
## Goal kinds:
##   kill { target: person }        a member who is a blade (mercenary, adventurer) goes and does it
##   take { target: town }          the town goes over to the leader's side
##   rebel { target: town }         the town rises (unrest)
##   turn { target: person }        the target goes over to the leader's side
##   steal { target: town, coins }  the town's treasury is robbed, the coins go to the leader
## data "conspiracies": [ { id, name, leader, goal { kind, target, coins }, members [], days (120), recruit (true),
##   secret (one line the GM knows), leads [ { text, points_to, place, how } ] } ]  (or [] to add them while it runs)
## State s.conspiracies: { plots: { id: { name, leader, goal, members [ { id, how, day } ], progress, exposure,
##   state: plotting | struck | exposed | failed, note, made, ended, leads [ { id, text, points_to, place, how, found,
##   by, day, found_day } ], secret, days, recruit } }, seq, lead_seq }

const GOALS := ["kill", "take", "rebel", "turn", "steal"]
const HOWS := { "document": 0.3, "witness": 0.2, "watch": 0.15, "rumour": 0.1 }
const RECRUIT_EVERY := 12
const BLADES := ["mercenary", "adventurer"]

var _rng := LifeRng.new()   # the kit's own dice (LifeKitDice keys), never the world's


func setup() -> void:
	s.conspiracies = { "plots": {}, "seq": 0, "lead_seq": 0 }
	var given = data.get("conspiracies", [])
	if given is Array:
		for p in given:
			if p is Dictionary:
				add(p)


func loaded() -> void:
	if not s.has("conspiracies"):
		s.conspiracies = { "plots": {}, "seq": 0, "lead_seq": 0 }


func plots() -> Dictionary:
	return s.conspiracies.plots


func plot(id: String) -> Dictionary:
	return s.conspiracies.plots.get(id, {})


## A new conspiracy. Returns { ok, plot, note }.
func add(p: Dictionary) -> Dictionary:
	var leader := _alive(p.get("leader", ""))
	if leader.is_empty():
		return { "ok": false, "note": "a conspiracy needs a living leader ('%s' isn't one)" % p.get("leader", "") }
	var g: Dictionary = p.get("goal", {}) if p.get("goal") is Dictionary else {}
	var kind := str(g.get("kind", ""))
	if not kind in GOALS:
		return { "ok": false, "note": "a goal kind is one of %s" % [GOALS] }
	var target := str(g.get("target", ""))
	if kind in ["kill", "turn"] and _alive(target).is_empty():
		return { "ok": false, "note": "no living person '%s' to %s" % [target, kind] }
	if kind in ["take", "rebel", "steal"] and not w.s.settlements.has(target):
		return { "ok": false, "note": "no town '%s'" % target }
	if target == leader.id:
		return { "ok": false, "note": "the leader can't plot against themself" }
	var c: Dictionary = s.conspiracies
	var id := str(p.get("id", ""))
	if id == "" or c.plots.has(id):
		c.seq = int(c.seq) + 1
		id = "plot_%d" % c.seq
	var members := []
	for m in p.get("members", []):
		var a := _alive(m)
		if not a.is_empty() and a.id != leader.id and a.id != target and not members.any(func(x): return x.id == a.id):
			members.append({ "id": a.id, "how": "sworn", "day": w.day() })
	var given_name := str(p.get("name", "")).strip_edges()
	c.plots[id] = { "name": given_name if given_name != "" else "the plot to %s" % _label(kind, target), "own_name": given_name != "", "leader": leader.id,
		"goal": { "kind": kind, "target": target, "coins": float(g.get("coins", 200)) }, "members": members,
		"progress": clampf(float(p.get("progress", 0.0)), 0.0, 0.99), "exposure": 0.0, "state": "plotting", "note": "",
		"made": w.day(), "days": maxi(1, int(p.get("days", 120))), "recruit": bool(p.get("recruit", true)),
		"secret": str(p.get("secret", "")), "leads": [] }
	var leads: Array = p.get("leads", []) if p.get("leads") is Array else []
	for l in leads:
		if l is Dictionary:
			lead(id, l)
	if leads.is_empty():
		var home := str(leader.get("at", leader.get("home", "")))
		lead(id, { "text": "Strangers come and go from %s's door at night" % _name(leader.id), "points_to": leader.id, "place": home, "how": "watch", "sim": true })
	_event("conspiracy_formed", str(leader.get("at", "")), "%s begins to plot: %s" % [_name(leader.id), c.plots[id].name], { "plot": id, "agent": leader.id })
	return { "ok": true, "plot": id, "note": "%s now plots to %s" % [_name(leader.id), _label(kind, target)] }


## A lead: a trace of the plot the party can find. Returns the lead, or {} when the plot or the text is missing.
func lead(id: String, l: Dictionary) -> Dictionary:
	var p := plot(id)
	if p.is_empty() or str(l.get("text", "")).strip_edges() == "":
		return {}
	s.conspiracies.lead_seq = int(s.conspiracies.lead_seq) + 1
	var how := str(l.get("how", "rumour"))
	var place := str(l.get("place", ""))
	if place == "":
		var who := _alive(l.get("points_to", ""))
		place = str(who.get("at", who.get("home", "")))
	var one := { "id": "lead_%d" % s.conspiracies.lead_seq, "text": str(l.text).strip_edges(), "points_to": str(l.get("points_to", "")),
		"place": place, "how": how if HOWS.has(how) else "rumour", "found": false, "by": "", "day": w.day(), "sim": bool(l.get("sim", false)) }
	p.leads.append(one)
	return one


## The party (by) finds a lead. Returns { ok, exposure, exposed, note }.
func find(id: String, lead_id: String, by := "party:main") -> Dictionary:
	var p := plot(id)
	if p.is_empty():
		return { "ok": false, "note": "no plot '%s'" % id }
	for l: Dictionary in p.leads:
		if l.id != lead_id:
			continue
		if l.found:
			return { "ok": true, "exposure": p.exposure, "exposed": p.state == "exposed", "note": "already found" }
		l.found = true
		l.by = by
		l.found_day = w.day()
		var gain: float = HOWS.get(l.how, 0.1) * (1.5 if l.points_to == p.leader else 1.0)
		p.exposure = clampf(float(p.exposure) + gain, 0.0, 1.0)
		if p.exposure >= 1.0 and p.state == "plotting":
			expose(id, "the party pieced it together")
		return { "ok": true, "exposure": snappedf(p.exposure, 0.01), "exposed": p.state == "exposed", "note": "" }
	return { "ok": false, "note": "no lead '%s' in %s" % [lead_id, id] }


## Everyone hears of it: the plot is over, and the target's side turns on its members.
func expose(id: String, why := "") -> bool:
	var p := plot(id)
	if p.is_empty() or p.state != "plotting":
		return false
	p.exposure = 1.0
	var who: Array = [p.leader] + p.members.map(func(m): return m.id)
	var foes := []
	var g: Dictionary = p.goal
	if g.kind in ["kill", "turn"]:
		foes.append(g.target)
		var lord := w.agents.lord_of(str(_alive(g.target).get("faction", "")))
		if lord != "":
			foes.append(lord)
	else:
		var lord := w.agents.lord_of(w.factions.owner_of(g.target))
		if lord != "":
			foes.append(lord)
	for f: String in foes:
		for m: String in who:
			if f != m and w.agents.alive(f):
				w.agents.add_opinion(f, m, -50.0, "plotted to %s" % _label(g.kind, g.target), 730)
	_end(id, "exposed", why if why != "" else "exposed")
	_event("conspiracy_exposed", str(_alive(p.leader).get("at", "")), "A plot is exposed: %s, led by %s, meant to %s" % [p.name, _name(p.leader), _label(g.kind, g.target)],
		{ "plot": id, "agent": p.leader, "major": true }, [])
	return true


## The GM drops a plot (nothing else changes).
func drop(id: String) -> bool:
	var p := plot(id)
	if p.is_empty() or p.state != "plotting":
		return false
	_end(id, "failed", "dropped by the GM")
	return true


func daily() -> void:
	for id: String in s.conspiracies.plots.keys():
		if s.conspiracies.plots[id].state == "plotting":
			_tick(id)


func _tick(id: String) -> void:
	var p: Dictionary = s.conspiracies.plots[id]
	p.members = p.members.filter(func(m): return w.agents.alive(m.id))
	if not w.agents.alive(p.leader):
		if p.members.is_empty():
			_end(id, "failed", "%s is dead and nobody carries it on" % _name(p.leader))
			return
		var best: Dictionary = p.members[0]
		for m: Dictionary in p.members:
			if float(w.agents.agent(m.id).get("fame", 0)) > float(w.agents.agent(best.id).get("fame", 0)):
				best = m
		_event("conspiracy_leader", str(_alive(best.id).get("at", "")), "%s takes over %s" % [_name(best.id), p.name], { "plot": id, "agent": best.id })
		p.leader = best.id
		p.members.erase(best)
	var g: Dictionary = p.goal
	if g.kind in ["kill", "turn"] and not w.agents.alive(g.target):
		_end(id, "failed", "%s is dead already" % _name(g.target))
		return
	var size: int = mini(p.members.size(), 5)
	p.progress = minf(1.0, float(p.progress) + (0.75 + 0.1 * size) / float(p.days))
	if p.recruit and (w.day() - int(p.made)) % RECRUIT_EVERY == RECRUIT_EVERY - 1 and _roll(id, "recruit") < 0.6 * (w.knob("groups") if w.module("macros") != null else 1.0):
		_recruit(id)
	if p.progress >= 1.0:
		_strike(id)


## Someone near the plot is drawn in, and it leaves a lead.
func _recruit(id: String) -> void:
	var p: Dictionary = s.conspiracies.plots[id]
	var near: Dictionary = {}
	for m in [p.leader] + p.members.map(func(x): return x.id):
		near[str(w.agents.agent(m).get("at", ""))] = m
	var g: Dictionary = p.goal
	var best := {}
	var best_score := 0.6
	for aid: String in w.s.agents:
		var a: Dictionary = w.s.agents[aid]
		if not near.has(str(a.get("at", ""))) or a.get("state", "") in ["dead", "faded", "away"] or a.get("role", "") == "child":
			continue
		if str(a.get("name", "")) == "" or aid == p.leader or aid == g.target or p.members.any(func(m): return m.id == aid):
			continue
		var t: Dictionary = a.get("traits", {})
		var score := float(t.get("greed", 0.3)) + float(t.get("ambition", 0.3)) + (1.0 - float(t.get("loyalty", 0.5))) * 0.5
		if g.kind in ["kill", "turn"]:
			score -= w.agents.opinion(aid, g.target) / 100.0
		score += _roll(id, "pick:" + aid) * 0.3
		if score > best_score:
			best_score = score
			best = a
	if best.is_empty():
		return
	var t: Dictionary = best.get("traits", {})
	var how := "persuaded"
	var text := "%s has been seen meeting %s after dark" % [_name(best.id), _name(str(near[str(best.get("at", ""))]))]
	var kind := "witness"
	if float(t.get("greed", 0.3)) >= 0.6:
		how = "bribed"
		text = "%s has coin to spare lately, and nobody knows where it came from" % _name(best.id)
		kind = "rumour"
		var dir := w.module("director") as LifeDirector
		var leader := _alive(p.leader)
		if dir != null and not leader.is_empty():
			dir._add_money_agent(leader, -50.0)
			dir._add_money_agent(best, 50.0)
	elif float(t.get("honor", 0.5)) < 0.3:
		how = "blackmailed"
		text = "%s looks frightened these days, and pays someone in secret" % _name(best.id)
	p.members.append({ "id": best.id, "how": how, "day": w.day() })
	p.exposure = clampf(float(p.exposure) + 0.03, 0.0, 0.95)
	lead(id, { "text": text, "points_to": best.id, "place": str(best.get("at", "")), "how": kind, "sim": true })
	_event("conspiracy_recruit", str(best.get("at", "")), "%s is %s into %s" % [_name(best.id), how, p.name], { "plot": id, "agent": best.id })


## The plot's day: it happens through the GM's hand, so the world's gates still hold.
func _strike(id: String) -> void:
	var p: Dictionary = s.conspiracies.plots[id]
	var dir := w.module("director") as LifeDirector
	if dir == null:
		_end(id, "failed", "this world has no GM's hand for a plot to strike with")
		return
	var g: Dictionary = p.goal
	var leader := _alive(p.leader)
	var side := str(leader.get("faction", ""))
	var why := "a conspiracy: %s" % p.name
	var r := {}
	match g.kind:
		"kill":
			var by := ""
			for m: Dictionary in p.members:
				if str(w.agents.agent(m.id).get("role", "")) in BLADES:
					by = m.id
					break
			# Not secret: everyone hears of the killing and who did it (the blade, a lead in itself), not who paid.
			r = dir.act("assassinate", { "target": g.target, "by": by, "hired_by": p.leader, "fee": 0 }, why)
		"take":
			r = dir.act("owner", { "place": g.target, "faction": side }, why)
		"rebel":
			r = dir.act("unrest", { "place": g.target, "value": 0.8 }, why)
		"turn":
			r = dir.act("join", { "agent": g.target, "faction": side }, why)
		"steal":
			var coins := float(g.get("coins", 200))
			dir._add_money_town(g.target, -coins)
			dir._add_money_agent(leader, coins)
			_event("theft", g.target, "%s's treasury is robbed of %d coins" % [g.target, int(coins)], { "plot": id, "major": true }, [])
			r = { "ok": true, "note": "%d coins taken" % int(coins) }
	if r.get("ok", false):
		_end(id, "struck", str(r.get("note", "")))
	else:
		_end(id, "failed", str(r.get("note", "it could not be done")))


func _end(id: String, state: String, note: String) -> void:
	var p: Dictionary = s.conspiracies.plots[id]
	p.state = state
	p.note = note
	p.ended = w.day()
	if state != "exposed":   # expose() tells everyone itself
		_event("conspiracy_" + state, str(_alive(p.leader).get("at", "")), "%s: %s" % [p.name, note], { "plot": id })


## For the table. gm: everything. Players: only the leads the party found, under "an unknown plot" until it is half
## exposed ("a plot against <target>"), then its name.
func view(gm: bool, name_of: Callable) -> Array:
	var out := []
	for id: String in s.conspiracies.plots:
		var p: Dictionary = s.conspiracies.plots[id]
		var found: Array = p.leads.filter(func(l): return l.found)
		var leads: Array = (p.leads if gm else found).map(func(l): return { "id": l.id, "text": l.text, "place": name_of.call(l.place),
			"how": l.how, "found": l.found, "sim": l.get("sim", false) } if not gm else { "id": l.id, "text": l.text, "place": name_of.call(l.place), "place_id": l.place,
			"how": l.how, "found": l.found, "points_to": name_of.call(l.points_to), "day": l.day, "sim": l.get("sim", false) })
		if gm:
			out.append({ "id": id, "name": p.name, "own_name": p.get("own_name", false), "leader": name_of.call(p.leader), "leader_id": p.leader,
				"goal": { "kind": p.goal.kind, "target": name_of.call(p.goal.target), "target_id": p.goal.target },
				"members": p.members.map(func(m): return { "id": m.id, "name": name_of.call(m.id), "how": m.how }),
				"progress": snappedf(p.progress, 0.01), "exposure": snappedf(p.exposure, 0.01), "state": p.state, "note": p.note,
				"secret": p.secret, "days_left": int(ceil((1.0 - float(p.progress)) * float(p.days))) if p.state == "plotting" else 0, "leads": leads })
			continue
		if found.is_empty() and p.state != "exposed":
			continue
		var label := "an unknown plot"
		if p.state == "exposed":
			label = "%s (led by %s)" % [p.name, name_of.call(p.leader)]
		elif float(p.exposure) >= 0.5:
			label = "a plot against %s" % name_of.call(p.goal.target)
		out.append({ "id": id, "label": label, "own_name": p.state == "exposed" and p.get("own_name", false), "exposed": p.state == "exposed", "leads": leads })
	return out


## Leads not found yet at a place (for the GM when the party arrives there).
func leads_at(place: String) -> Array:
	var out := []
	for id: String in s.conspiracies.plots:
		var p: Dictionary = s.conspiracies.plots[id]
		if p.state != "plotting":
			continue
		for l: Dictionary in p.leads:
			if not l.found and l.place == place:
				out.append({ "plot": id, "name": p.name, "own_name": p.get("own_name", false), "lead": l.id, "text": l.text, "how": l.how, "sim": l.get("sim", false) })
	return out


# ---- helpers ----------------------------------------------------------------------------------------------------------

func _roll(id: String, what: String) -> float:
	_rng.seed = LifeKitDice.key([int(data.get("seed", 1)), "plot", id, what, w.day()])
	return _rng.randf()


func _alive(id) -> Dictionary:
	var a := w.agents.agent(str(id))
	return a if not a.is_empty() and not (a.get("state", "") in ["dead", "faded"]) else {}


## Texts keep ids ("reeve", "old_fort"): the sidecar turns them into names on the way out, so they follow renames.
func _name(id: String) -> String:
	return id


func _label(kind: String, target: String) -> String:
	var t := target
	match kind:
		"kill":
			return "kill %s" % t
		"take":
			return "take %s" % t
		"rebel":
			return "raise %s in revolt" % t
		"turn":
			return "turn %s" % t
		"steal":
			return "rob %s's treasury" % t
	return kind


## Every conspiracy event is GM-only (vis gm) unless given others: the world doesn't know a plot until it strikes or
## is exposed.
func _event(kind: String, place: String, text: String, extra: Dictionary, vis := ["gm"]) -> void:
	var e := extra.duplicate()
	if not vis.is_empty():
		e.vis = vis
	w.event(kind, place, text, e)
