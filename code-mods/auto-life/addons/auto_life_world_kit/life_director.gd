class_name LifeDirector
extends LifeModule
## The DM's hand on the living world (owner, 2026-12-13: "things the DM should have a say in, as it's his story: he can
## add things the auto life will try to do to keep his story going, add thoughts to NPCs, kill someone or force an
## assassin to be bought; his story updates the auto life, and some way to affect it directly"). Three ways in:
##
##   act(kind, args)      it happens now (a death, a marriage, a town changing hands, a thought in someone's head)
##   goal(agent, kind, target, opts)   someone works toward it on their own: they travel there by road and do it when
##                        they arrive (or fail, and the log says why); assassins are hired, then go
##   story beats          LifeArcs.add_arc at runtime: the DM's planned moments with roles, dates, drivers, stand-ins
##                        and protection (the kit's arcs feature), added while the world runs
##
## Every act and goal is logged (s.director.log) with the DM's reason, and its events say "because" the DM's story. A
## secret act's events are GM-only until the DM reveals them. Acts still go through the world's gates (world rules,
## protections): a protected person can't be killed by the DM's hand either, unless the act says force.
##
## Kinds of act:
##   death { agent, why, force }                       someone dies
##   assassinate { target, by?, hired_by?, fee? }       a blade is bought: by (or the nearest mercenary or adventurer)
##                                                     goes to the target and kills them; hired_by pays the fee
##   marry { a, b }                                    two people marry
##   move { agent, to }                                someone sets off for a place (by road, the engine's travel)
##   join { agent, faction }                           someone changes side
##   owner { place, faction }                          a town changes hands
##   war { a, b } | peace { a, b } | aggression { faction, value } | set_lord { faction, agent } | unrest { place, value }
##   thought { of, about, value (-100..100), why, days }   someone's opinion of someone: a reason in their head
##   memory { agent, text }                            something they now remember (what they talk about)
##   mood { agent, value, why, hours }                 (worlds with reactions)
##   money { agent | place, coins }                    give or take money
##   trait { agent, trait, value }                     greed, bravery, loyalty, honor, ambition (0..1)
##   role { agent, role } | add_person { id, name, role, faction, home }   people the DM adds or changes
## Goal kinds: go (to a place), kill (a person: an assassination), marry (a person), join (a faction, at its seat),
##   meet (a person: they become friends, or enemies with value < 0).
## data "director": { fee: 300, assassin_roles: ["mercenary", "adventurer"], log_keep: 500 }
## State s.director: { log: [{ day, kind, args, why, secret, ok, note }], goals: { id: { agent, kind, target, why,
##   secret, made, by_day, state: going | done | failed, note } }, seq }

const ACTS := ["death", "assassinate", "marry", "move", "join", "owner", "war", "peace", "aggression", "set_lord", "unrest",
	"thought", "memory", "mood", "money", "trait", "role", "add_person"]
const GOALS := ["go", "kill", "marry", "join", "meet"]


func _cfg() -> Dictionary:
	return data.get("director", {}) if data.get("director") is Dictionary else {}


func setup() -> void:
	s.director = { "log": [], "goals": {}, "seq": 0 }


func loaded() -> void:
	if not s.has("director"):
		setup()


## Do it now. Returns { ok, note, ... } (ok false: why not, nothing changed).
func act(kind: String, args: Dictionary, why := "", secret := false) -> Dictionary:
	if not kind in ACTS:
		return _log(kind, args, why, secret, { "ok": false, "note": "no act '%s'" % kind })
	var out := { "ok": true, "note": "" }
	var vis := ["gm"] if secret else []
	var because := "the DM's story" + (": " + why if why != "" else "")
	match kind:
		"death":
			var a := _alive(args.get("agent", ""))
			if a.is_empty():
				out = { "ok": false, "note": "no living person '%s'" % args.get("agent", "") }
			elif not args.get("force", false) and not w.allows("death", { "agent": a.id, "why": why }):
				out = { "ok": false, "note": "the world's rules protect %s (send force: true to override)" % a.name }
			else:
				w.agents.kill(a.id, str(args.get("why", why if why != "" else "dies")), because)
				_tag_last(vis, because)
		"assassinate":
			out = _hire(args, why, secret)
		"marry":
			var a := _alive(args.get("a", ""))
			var b := _alive(args.get("b", ""))
			if a.is_empty() or b.is_empty() or a.id == b.id:
				out = { "ok": false, "note": "two living people are needed" }
			elif str(a.get("spouse", "")) != "" or str(b.get("spouse", "")) != "":
				out = { "ok": false, "note": "one of them is married already" }
			elif not args.get("force", false) and not w.allows("marry", { "a": a.id, "b": b.id }):
				out = { "ok": false, "note": "the world's rules forbid it" }
			else:
				a.spouse = b.id
				b.spouse = a.id
				_event("marriage", str(a.get("at", "")), "%s marries %s" % [a.name, b.name], { "agent": a.id, "other": b.id }, vis, because)
		"move":
			var a := _alive(args.get("agent", ""))
			var to := str(args.get("to", ""))
			if a.is_empty() or not w.map.places.has(to):
				out = { "ok": false, "note": "a living person and a place are needed" }
			else:
				w.agents._travel(a, to)
				out.note = "%s sets off for %s" % [a.name, to]
		"join":
			var a := _alive(args.get("agent", ""))
			var f := str(args.get("faction", ""))
			if a.is_empty() or not w.s.factions.has(f):
				out = { "ok": false, "note": "a living person and a faction are needed" }
			else:
				var was := str(a.faction)
				a.faction = f
				w.agents.changed()
				_event("joins", str(a.get("at", "")), "%s leaves %s for %s" % [a.name, was, f], { "agent": a.id, "from": was, "to": f, "major": true }, vis, because)
		"owner":
			var place := str(args.get("place", ""))
			var f := str(args.get("faction", ""))
			if not w.s.settlements.has(place) or (f != "" and not w.s.factions.has(f)):
				out = { "ok": false, "note": "a town and a faction are needed" }
			else:
				w.set_owner(place, f)
				_event("town_taken", place, "%s is now held by %s" % [place, f if f != "" else "nobody"], { "faction": f, "major": true }, vis, because)
		"war", "peace", "aggression", "set_lord", "unrest":
			var a2: Dictionary = args.duplicate()
			a2.do = kind
			w.history.do_action(a2)
			_tag_last(vis, because)
		"thought":
			var of := _alive(args.get("of", ""))
			var about := str(args.get("about", ""))
			if of.is_empty() or about == "":
				out = { "ok": false, "note": "of (a living person) and about are needed" }
			else:
				var v := clampf(float(args.get("value", 30)), -100.0, 100.0)
				w.agents.add_opinion(of.id, about, v, str(args.get("why", why if why != "" else "the DM's story")), int(args.get("days", 365)))
				out.opinion = w.agents.opinion(of.id, about)
		"memory":
			var a := _alive(args.get("agent", ""))
			if a.is_empty() or str(args.get("text", "")) == "":
				out = { "ok": false, "note": "a living person and a text are needed" }
			else:
				w.agents.remember(a, str(args.text))
		"mood":
			var a := _alive(args.get("agent", ""))
			if a.is_empty() or not w.reactions.on():
				out = { "ok": false, "note": "this world has no moods (data 'reactions'), or no such person" }
			else:
				w.reactions.add_mood(a.id, float(args.get("value", 0.3)), str(args.get("why", why)), int(args.get("hours", 72)))
		"money":
			var coins := float(args.get("coins", 0))
			if str(args.get("agent", "")) != "" and not _alive(args.agent).is_empty():
				_add_money_agent(_alive(args.agent), coins)
			elif w.s.settlements.has(str(args.get("place", ""))):
				_add_money_town(str(args.place), coins)
			else:
				out = { "ok": false, "note": "an agent or a town is needed" }
		"trait":
			var a := _alive(args.get("agent", ""))
			var t := str(args.get("trait", ""))
			if a.is_empty() or not t in ["greed", "bravery", "loyalty", "honor", "ambition"]:
				out = { "ok": false, "note": "a living person and one of greed, bravery, loyalty, honor, ambition" }
			else:
				a.traits[t] = clampf(float(args.get("value", 0.5)), 0.0, 1.0)
		"role":
			var a := _alive(args.get("agent", ""))
			if a.is_empty() or str(args.get("role", "")) == "":
				out = { "ok": false, "note": "a living person and a role are needed" }
			else:
				a.role = str(args.role)
				w.agents.changed()
		"add_person":
			var id := str(args.get("id", ""))
			var home := str(args.get("home", ""))
			if id == "" or w.s.agents.has(id) or not w.map.places.has(home):
				out = { "ok": false, "note": "a new id and a home place are needed" }
			else:
				var d := { "id": id, "name": str(args.get("name", id)), "role": str(args.get("role", "commoner")), "faction": str(args.get("faction", "free")), "home": home }
				if not w.s.factions.has(d.faction):
					d.faction = "free"
				w.agents.add_agent(d)
				_event("arrival", home, "%s comes to %s" % [d.name, home], { "agent": id }, vis, because)
	return _log(kind, args, why, secret, out)


## Someone works toward it on their own. opts: { why, secret, by_day (gives up after), value (meet) }.
func goal(agent: String, kind: String, target: String, opts := {}) -> Dictionary:
	var a := _alive(agent)
	if a.is_empty():
		return { "ok": false, "note": "no living person '%s'" % agent }
	if not kind in GOALS:
		return { "ok": false, "note": "no goal '%s' (one of %s)" % [kind, GOALS] }
	if _where(kind, target) == "":
		return { "ok": false, "note": "can't find where '%s' is" % target }
	s.director.seq = int(s.director.seq) + 1
	var gid := "g%d" % s.director.seq
	s.director.goals[gid] = { "agent": agent, "kind": kind, "target": target, "why": str(opts.get("why", "")), "secret": bool(opts.get("secret", false)),
		"made": w.day(), "by_day": int(opts.get("by_day", w.day() + 120)), "state": "going", "note": "", "value": float(opts.get("value", 40)), "hired_by": str(opts.get("hired_by", "")) }
	_log("goal:" + kind, { "agent": agent, "target": target, "goal": gid }, str(opts.get("why", "")), bool(opts.get("secret", false)), { "ok": true, "note": "%s now works to %s %s" % [a.name, "go to" if kind == "go" else kind, _name(target) if kind in ["kill", "marry", "meet"] else _place_or_side(target)] })
	_step(gid)
	return { "ok": true, "goal": gid }


func goals() -> Dictionary:
	return s.director.goals


func log_of(count := 50) -> Array:
	var l: Array = s.director.log
	return l.slice(maxi(0, l.size() - count))


## The DM drops a goal (nothing else changes).
func drop(gid: String) -> bool:
	var g: Dictionary = s.director.goals.get(gid, {})
	if g.is_empty() or g.state != "going":
		return false
	g.state = "failed"
	g.note = "dropped by the DM"
	return true


func daily() -> void:
	for gid: String in s.director.goals.keys():
		if s.director.goals[gid].state == "going":
			_step(gid)


# ---- goals, step by step ----------------------------------------------------------------------------------------------

## Where the goal is done: a place, the target person's place, the faction's seat.
func _where(kind: String, target: String) -> String:
	match kind:
		"go":
			return target if w.map.places.has(target) else ""
		"kill", "marry", "meet":
			var t := _alive(target)
			return str(t.get("at", t.get("home", ""))) if not t.is_empty() else ""
		"join":
			return str(w.factions.fdata(target).get("seat", "")) if w.s.factions.has(target) else ""
	return ""


func _step(gid: String) -> void:
	var g: Dictionary = s.director.goals[gid]
	var a := _alive(g.agent)
	if a.is_empty():
		_end(gid, "failed", "%s is dead" % g.agent)
		return
	if w.day() > int(g.by_day):
		_end(gid, "failed", "ran out of time")
		return
	var where := _where(g.kind, g.target)
	if where == "":
		_end(gid, "failed", "%s is gone" % g.target)
		return
	if str(a.get("at", "")) != where:
		# On the road already (the engine moves them, state "away"); otherwise set off.
		if str(a.get("state", "")) != "away":
			w.agents._travel(a, where)
		return
	var vis := ["gm"] if g.secret else []
	match g.kind:
		"go":
			_end(gid, "done", "%s reached %s" % [a.name, where])
		"kill":
			var r := act("death", { "agent": g.target, "why": "assassinated by %s" % a.name }, g.why, g.secret)
			if r.ok:
				_end(gid, "done", "%s killed %s" % [a.name, _name(g.target)])
				_event("assassination", where, "%s is assassinated%s" % [_name(g.target), "" if g.secret else " by %s" % a.name],
					{ "agent": a.id, "victim": g.target, "hired_by": g.hired_by, "major": true }, vis, "the DM's story" + (": " + g.why if g.why != "" else ""))
			else:
				_end(gid, "failed", r.note)
		"marry":
			var r := act("marry", { "a": a.id, "b": g.target }, g.why, g.secret)
			_end(gid, "done" if r.ok else "failed", r.note)
		"join":
			var r := act("join", { "agent": a.id, "faction": g.target }, g.why, g.secret)
			_end(gid, "done" if r.ok else "failed", r.note)
		"meet":
			w.agents.add_opinion(a.id, g.target, g.value, g.why if g.why != "" else "they met", 365)
			w.agents.add_opinion(g.target, a.id, g.value, g.why if g.why != "" else "they met", 365)
			_end(gid, "done", "%s met %s" % [a.name, _name(g.target)])


func _end(gid: String, state: String, note: String) -> void:
	var g: Dictionary = s.director.goals[gid]
	g.state = state
	g.note = note
	g.ended = w.day()
	_event("dm_goal_" + state, str(_alive(g.agent).get("at", "")), note, { "agent": g.agent, "goal": gid }, ["gm"], "the DM's story")


## Buy a blade: the given one, or the nearest living mercenary (or adventurer) who isn't the target; they get a kill goal.
func _hire(args: Dictionary, why: String, secret: bool) -> Dictionary:
	var target := _alive(args.get("target", ""))
	if target.is_empty():
		return { "ok": false, "note": "no living target '%s'" % args.get("target", "") }
	var by := _alive(args.get("by", ""))
	if by.is_empty():
		var roles: Array = _cfg().get("assassin_roles", ["mercenary", "adventurer"])
		var best := {}
		var bd := INF
		for id: String in w.s.agents:
			var c: Dictionary = w.s.agents[id]
			if id == target.id or c.get("state", "") in ["dead", "faded"] or not str(c.get("role", "")) in roles:
				continue
			var d := w.map.days(str(c.get("at", "")), str(target.get("at", ""))) if str(c.get("at", "")) != "" and str(target.get("at", "")) != "" else INF
			if d < bd:
				bd = d
				best = c
		by = best
	if by.is_empty():
		return { "ok": false, "note": "no blade for hire in this world (no mercenary or adventurer)" }
	var fee := float(args.get("fee", _cfg().get("fee", 300)))
	var payer := str(args.get("hired_by", ""))
	var pa := _alive(payer)
	if not pa.is_empty():
		_add_money_agent(pa, -fee)
	_add_money_agent(by, fee)
	var r := goal(by.id, "kill", target.id, { "why": why, "secret": secret, "hired_by": payer, "by_day": w.day() + int(args.get("days", 90)) })
	return { "ok": r.ok, "note": "%s is hired to kill %s" % [by.name, target.name], "assassin": by.id, "goal": r.get("goal", "") }


# ---- helpers ----------------------------------------------------------------------------------------------------------

func _alive(id) -> Dictionary:
	var a := w.agents.agent(str(id))
	return a if not a.is_empty() and not (a.get("state", "") in ["dead", "faded"]) else {}


func _name(id: String) -> String:
	return str(w.agents.agent(id).get("name", id))


## A place's or a side's name for the GM's log ("go to Millbrook", not "go millbrook"); the id when it has none.
func _place_or_side(id: String) -> String:
	for p in w.data.get("places", []):
		if p is Dictionary and str(p.get("id", "")) == id:
			return str(p.get("name", id.capitalize()))
	var f = w.data.get("factions", {}).get(id)
	return str(f.get("name", id.capitalize())) if f is Dictionary else id


## Money through the engine's helpers when it has them (AL-22: stored balances are whole units, scale in data
## "money"), else in coins as before.
func _add_money_agent(a: Dictionary, coins: float) -> void:
	if w.has_method("to_units"):
		w.add_money(a, "money", w.to_units(coins))
	else:
		a.money = float(a.get("money", 0.0)) + coins


func _add_money_town(place: String, coins: float) -> void:
	var st: Dictionary = w.s.settlements[place]
	if w.has_method("to_units"):
		w.add_money(st, "treasury", w.to_units(coins))
	else:
		st.treasury = float(st.get("treasury", 0.0)) + coins


func _event(kind: String, place: String, text: String, extra: Dictionary, vis: Array, because: String) -> void:
	var e := extra.duplicate()
	if not vis.is_empty():
		e.vis = vis
	e.because = because
	w.event(kind, place, text, e)


## The engine's own act just made an event: mark it (GM-only when secret, and why).
func _tag_last(vis: Array, because: String) -> void:
	var ev: Array = w.s.get("events", [])
	if ev.is_empty():
		return
	var e: Dictionary = ev[-1]
	if int(e.get("day", -1)) != w.day():
		return
	if not vis.is_empty():
		e.vis = vis
	e.because = because


func _log(kind: String, args: Dictionary, why: String, secret: bool, out: Dictionary) -> Dictionary:
	var l: Array = s.director.log
	l.append({ "day": w.day(), "kind": kind, "args": args, "why": why, "secret": secret, "ok": bool(out.get("ok", false)), "note": str(out.get("note", "")) })
	var keep := int(_cfg().get("log_keep", 500))
	if l.size() > keep:
		s.director.log = l.slice(l.size() - keep)
	return out
