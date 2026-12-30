class_name LifeCanon
extends LifeModule
## World rules and protected people and places (the kit's "canon" feature; design: docs/world-building.md,
## section 6). It is a gate (LifeWorld.allows): the world asks it before a big decision and it can say no.
##
## Three kinds of rules (owner L51): engine rules are how the sim works (not here); world rules are a world's truths,
## set here; in-world laws (a curfew, a sword hunt) are the laws module, and people can break those.
##
## data "canon": {
##   "law": [ { "never": action or [actions], <conditions>, "text": why } ],   world rules: never, players included
##   "protected": [ { "who": agent id | "place": place id, "mode": "law" | "fate_bound" | "players_only",
##                    "against": [actions], "text": why } ],
##   "fate_bound_hold": 0.99                                                     the chance a fate-bound protection holds
## }
## Actions: war, peace (a, b factions), ruin (place, by), death (agent, why), marry (a, b agents), pass_law (faction,
## law, forced), defect (agent, from), found (agent, from, town), happening (id, place, tags).
## Conditions (all must match): between [f, g] (the two sides of a war or peace, or the factions of two who marry; any
## order; "*" is anyone), peoples [p, q] (the peoples of two who marry, any order), people p (the one acting), faction
## f (either side, the one acting, or the law's faction), tags [..] (any of a happening's tags), ids [..] (happening
## ids), law, place, agent, forced (true for a law forced by history or fate).
## Protected "against" defaults: a person against death, a place against ruin.
## Protected "while": { arc, beat } makes a protection last only while that arc beat waits (or, with no beat, while any
## beat of the arc waits): when its part in the story is over, the person is mortal again (Oblivion's lesson: a
## protection that never ends breaks other stories). Needs the arcs feature; without it the protection always holds
## and the kit report warns.
## Modes (owner L46, L47): law never breaks. fate_bound holds in fate_bound_hold of worlds (0.99): the roll is made
## once per world, protection and act, not on every try, so a world that tries every day doesn't wear it down. It gives
## way to players. players_only never happens by the world's own hand, only by players.
## Players act through as_player(callable) (or ctx "by_player": true). What players break is kept in broken() for fate
## to work around later.
##
## State s.canon: { refused: { action: n }, log: [last 50 refusals], broken: [player breaks], warnings: [bad rules] }.

const ACTIONS := ["war", "peace", "ruin", "death", "marry", "pass_law", "defect", "found", "happening"]
const CONDITIONS := ["between", "peoples", "people", "faction", "tags", "ids", "law", "place", "agent", "forced"]
const LOG_KEEP := 50

var _player := 0
var _rng := LifeRng.new()   # the kit's own dice (LifeKitDice keys), never the world's


func setup() -> void:
	s.canon = { "refused": {}, "log": [], "broken": [], "warnings": _check_rules() }
	w.add_gate(gate)


func _cfg() -> Dictionary:
	return data.get("canon", {})


## Runs a player's act: anything it sets off counts as done by players (fate-bound and players-only give way).
func as_player(act: Callable) -> void:
	_player += 1
	act.call()
	_player -= 1


func gate(action: String, ctx: Dictionary) -> bool:
	var by_player: bool = _player > 0 or bool(ctx.get("by_player", false))
	# Breaks are kept only once every rule has said yes, so a later refusal leaves no break that never happened.
	var breaks: Array = []
	for rule: Dictionary in _cfg().get("law", []):
		if _names(rule.get("never", ""), action) and _match(rule, action, ctx):
			_refuse(action, ctx, rule.get("text", "world rule"))
			return false
	for p: Dictionary in _cfg().get("protected", []):
		if not _protects(p, action, ctx):
			continue
		var mode: String = p.get("mode", "law")
		var why: String = p.get("text", "protected")
		if mode == "law":
			_refuse(action, ctx, why)
			return false
		if by_player:
			breaks.append([why, mode])
			continue
		if mode == "players_only" or _holds(action, p):
			_refuse(action, ctx, why)
			return false
		breaks.append([why, mode])
	for b: Array in breaks:
		_broken(action, ctx, b[0], b[1])
	return true


## How many times the world was stopped (one action, or all).
func refused(action := "") -> int:
	var r: Dictionary = s.canon.refused
	if action != "":
		return int(r.get(action, 0))
	var n := 0
	for k: String in r:
		n += int(r[k])
	return n


func log_entries() -> Array:
	return s.canon.log


## Protections that gave way (to players, or the 1 time in 100 fate let go): { day, action, why, mode, ctx }.
func broken() -> Array:
	return s.canon.broken


## Rules the world data got wrong (an unknown action or condition): shown in the kit report, never silently ignored.
func warnings() -> Array:
	return s.canon.warnings


# --- Matching -----------------------------------------------------------------------------------------------------

func _names(never, action: String) -> bool:
	if never is Array:
		return (never as Array).has(action)
	return str(never) == action


func _match(rule: Dictionary, action: String, ctx: Dictionary) -> bool:
	for key: String in rule:
		if key in ["never", "text", "id"]:
			continue
		var v = rule[key]
		match key:
			"between":
				if not _pair(v, _sides(action, ctx)):
					return false
			"peoples":
				if action != "marry" or not _pair(v, [_people_of(ctx.get("a", "")), _people_of(ctx.get("b", ""))]):
					return false
			"people":
				if not _actors(action, ctx).any(func(id): return _people_of(id) == str(v)):
					return false
			"faction":
				if not _factions(action, ctx).has(str(v)):
					return false
			"tags":
				var tags: Array = ctx.get("tags", [])
				if not (v as Array).any(func(t): return tags.has(t)):
					return false
			"ids":
				if not (v as Array).has(ctx.get("id", "")):
					return false
			"law", "agent":
				if str(ctx.get(key, "")) != str(v):
					return false
			"place":
				if str(ctx.get("place", ctx.get("town", ""))) != str(v):
					return false
			"forced":
				if bool(ctx.get("forced", false)) != bool(v):
					return false
			_:
				return false
	return true


func _protects(p: Dictionary, action: String, ctx: Dictionary) -> bool:
	if p.has("while") and not _while_waits(p.while):
		return false
	if p.has("who"):
		if not (p.get("against", ["death"]) as Array).has(action):
			return false
		return str(ctx.get("agent", "")) == str(p.who) or (action == "marry" and (ctx.get("a") == p.who or ctx.get("b") == p.who))
	if p.has("place"):
		if not (p.get("against", ["ruin"]) as Array).has(action):
			return false
		return str(ctx.get("place", ctx.get("town", ""))) == str(p.place)
	return false


func _while_waits(c) -> bool:
	var arcs := w.module("arcs")
	if arcs == null or not (c is Dictionary):
		return true
	var st: Dictionary = s.get("arcs", {}).get(str(c.get("arc", "")), {})
	if st.is_empty():
		return false
	if c.has("beat"):
		return str(st.beats.get(str(c.beat), {}).get("state", "")) == "waiting"
	for id: String in st.beats:
		if st.beats[id].state == "waiting":
			return true
	return false


## True while a player's act is being done (as_player): other gates (arc protections) use it too.
func acting_player() -> bool:
	return _player > 0


## Does a fate-bound protection hold in this world? One roll per world seed, protection and act (not per day or per
## try), so it holds in fate_bound_hold of worlds however often the world tries. Its own dice, so the world's own dice
## (and so its whole future) are untouched by asking.
func _holds(action: String, p: Dictionary) -> bool:
	_rng.seed = LifeKitDice.key([int(data.get("seed", 1)), action, str(p.get("who", "")), str(p.get("place", ""))])
	return _rng.randf() < float(_cfg().get("fate_bound_hold", 0.99))


func _pair(want, got: Array) -> bool:
	if not (want is Array) or (want as Array).size() != 2 or got.size() != 2:
		return false
	var a := str(want[0])
	var b := str(want[1])
	var x := str(got[0])
	var y := str(got[1])
	return ((a == "*" or a == x) and (b == "*" or b == y)) or ((a == "*" or a == y) and (b == "*" or b == x))


func _sides(action: String, ctx: Dictionary) -> Array:
	if action in ["war", "peace"]:
		return [str(ctx.get("a", "")), str(ctx.get("b", ""))]
	if action == "marry":
		return [_faction_of(ctx.get("a", "")), _faction_of(ctx.get("b", ""))]
	return []


func _actors(action: String, ctx: Dictionary) -> Array:
	if action == "marry":
		return [str(ctx.get("a", "")), str(ctx.get("b", ""))]
	if ctx.has("agent"):
		return [str(ctx.agent)]
	return []


func _factions(action: String, ctx: Dictionary) -> Array:
	var out := []
	if action in ["war", "peace"]:
		out = [str(ctx.get("a", "")), str(ctx.get("b", ""))]
	for k: String in ["faction", "from", "by"]:
		if ctx.has(k):
			out.append(str(ctx[k]))
	for id: String in _actors(action, ctx):
		out.append(_faction_of(id))
	return out


func _people_of(id) -> String:
	var pm := w.module("peoples")
	if pm != null:
		return pm.people_of(str(id))
	return str(w.agents.agent(str(id)).get("people", ""))


func _faction_of(id) -> String:
	return str(w.agents.agent(str(id)).get("faction", ""))


# --- Records --------------------------------------------------------------------------------------------------------

func _refuse(action: String, ctx: Dictionary, why: String) -> void:
	s.canon.refused[action] = int(s.canon.refused.get(action, 0)) + 1
	var lg: Array = s.canon.log
	lg.append({ "day": w.day(), "action": action, "why": why, "ctx": ctx.duplicate() })
	if lg.size() > LOG_KEEP:
		lg.pop_front()


func _broken(action: String, ctx: Dictionary, why: String, mode: String) -> void:
	s.canon.broken.append({ "day": w.day(), "action": action, "why": why, "mode": mode, "ctx": ctx.duplicate(),
		"by_player": _player > 0 or bool(ctx.get("by_player", false)) })


func _check_rules() -> Array:
	var out := []
	for rule: Dictionary in _cfg().get("law", []):
		var nv = rule.get("never", "")
		for a in (nv if nv is Array else [nv]):
			if not ACTIONS.has(str(a)):
				out.append("unknown action '%s' in a world rule" % a)
		for key: String in rule:
			if not key in ["never", "text", "id"] and not CONDITIONS.has(key):
				out.append("unknown condition '%s' in a world rule (it never matches)" % key)
	for p: Dictionary in _cfg().get("protected", []):
		if not p.get("mode", "law") in ["law", "fate_bound", "players_only"]:
			out.append("unknown protection mode '%s'" % p.get("mode"))
		for a in p.get("against", []):
			if not ACTIONS.has(str(a)):
				out.append("unknown action '%s' in a protection" % a)
		if p.has("while") and not w.data.has("arcs"):
			out.append("a protection lasts 'while' an arc waits, but this world has no arcs: it always holds")
	return out
