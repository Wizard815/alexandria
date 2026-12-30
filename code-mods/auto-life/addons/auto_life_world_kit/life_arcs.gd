class_name LifeArcs
extends LifeModule
## Arcs, plots and quests the GM plans (the kit's "arcs" feature; design: docs/world-building.md, section 6 "Arcs").
## An arc is a chain of beats. Each beat has roles (who must do it), a date or a place in the chain, what happens,
## and three tiers from 1 (lowest) to 10 (highest), owner 2026-12-10:
##   difficulty  how hard it is to stop or to do: divides how much one deed counts
##   importance  how much it matters: multiplies how much a deed counts, how loud it is (major events), its clues
##   fate        how bound it is: how much of the world's drift and the players' pushes it shrugs off
##
## Each waiting beat has a HOLD (1 = sure). When what it rests on stops being true (rests_on, the same conditions as
## the engine's fate: alive, holds, lord, agent_alive, at_war, at_peace, has_law) the hold slips a little each check,
## less the more fate-bound it is; while it is true it creeps back. Players move it with push(): the quest push
## formula (owner L52):
##   push = deed (0 failed, 0.5 partial, 1 done, 1.5 brilliant) x relevance (1 the quest IS the beat, 0.5 a main-story
##          quest of the same arc, 0.15 a side quest touching it) x (0.5 + importance / 10) / (difficulty / 5)
##          x push_scale, against the beat's player resist (resist ^ player_power: a fate-10 beat keeps about 90% of
##          a push away, so it takes many deeds or many parties to turn it).
##
## When a beat is due (owner L47: players can break canon, and the world still gets as near the plot point as logic
## allows):
##   hold under the threshold    turned: the players changed it ("fate_turned")
##   every role filled           it happens ("arc_beat")
##   a role empty (dead, gone)   a stand-in fills it: the role's stand_ins in order, then by default the lord of the
##                               role's faction, then its most renowned member ("arc_rerouted")
##   still empty                 it waits, up to window_days, in case someone comes (a shift in time)
##   window over                 its echo, a smaller version with the same meaning, if it has one ("arc_echo")
##   no echo                     turned ("fate_turned", with nobody to blame: the world moved on)
## Nothing is ever brought back from the dead or moved by magic to make a beat happen: roles only take the living,
## and every act still goes through the world's gates (world rules, protections).
##
## Convergence: in the lead_days before a beat, the world leans toward what it rests on (a fated war: the two sides'
## hatred grows; a fated fall: the town's guards thin). The lean is stronger the more fate-bound it is.
## Plans in motion: in_motion { step } marks the first steps as already done when the world starts.
## Clues: a done beat with a "clue" puts that line in the talk where it happened (event "arc_clue"), so players can
## find a secret plot by what the world says.
## Storylets (Façade, Old World): a beat can list "options", different ways the moment can come, each with
## requires (conditions that must hold), its own roles, do, text, clue, gist, and weight / priority. On its day the
## beat takes an option the world allows: options whose people are all there first, then the highest priority, then a
## weighted pick with the arc's own dice. With none allowed it waits its window, then echoes or is turned. A beat's
## "gist" is the story point it reached; a later beat's requires can test { gist: g }, so arcs link through what
## happened, not through a fixed tree. requires also takes { dead: id } and { not: condition }.
## Protection while it matters: a beat's "protect": [roles] keeps whoever fills those roles from dying by the
## world's hand (battle, illness, old age, a happening) while the beat waits; players can still kill them (as_player
## or ctx by_player), and the beat then reroutes. Once the beat is resolved the protection ends.
## Drivers act on purpose: in the drive_days before a beat (default its lead_days), the people who fill its roles work
## toward it. They go to its place in time (the engine's own travel: no one is moved by magic), the side that starts a
## fated war gathers men for it (gather), they stay committed (no defecting or founding a house of their own while
## their beat waits; "committed": false turns that off), and a plot leaves traces: lead_clues lines turn up in the talk
## where its drivers are (each check, chance importance / 20). A beat's "drivers": [roles] picks who drives (default:
## every role a person fills); [] means nobody does. Quests: beats the players do; complete(arc, beat, deed, by) marks one
## done by them and pushes every beat it touches.
##
## data "arcs": [ { id, kind (plot, quest, arc), main (bool: main story), secret (bool), tiers { difficulty,
##                  importance, fate }, roles { role: spec }, in_motion { step }, beats: [ {
##   id, day | date ("y-m-d") | after (beat id) + after_days, window_days, place, tiers (override), roles (override),
##   do: action or [actions] (the engine's script actions; "$role" in any field is the role's id), text ("{role}" is
##   the role's name), rests_on [conditions, "$role" allowed], lead_days, echo { do, text }, clue,
##   touches: [{ arc, beat, relevance }] (for quests), drivers [roles], drive_days, committed (default true),
##   gather { role, rate (share of the pool a day, 0.01), max (times the pool at the start of the drive, 1.5) }
##   (default for a war beat: its first side gathers), lead_clues [lines] } ] } ]
## Role specs: { agent: id } | { lord_of: faction } | { member_of: faction } (the most renowned) | { faction: id }
##             | { place: id } | { any: [specs] } (the first that is filled); a role may add stand_ins: [specs].
## data "arc_rules": { fate_curve: { "1": 0.1 ... "10": 0.99 }, player_power: 10, check_every: 7, slip: 0.1,
##                     recover: 0.02, threshold: 0.5, push_scale: 1.0, lead_days: 30, lean: 0.02 }
## State s.arcs: { arc id: { beats: { beat id: { state, hold, due, done_day, filled, stand_ins, pushes, omen } } } }
## Beat states: waiting, done, rerouted, echoed, turned, by_players.

signal arc_changed(arc_id: String, beat_id: String, what: String)

const CURVE := { 1: 0.1, 2: 0.25, 3: 0.4, 4: 0.55, 5: 0.7, 6: 0.8, 7: 0.88, 8: 0.95, 9: 0.975, 10: 0.99 }
const RESOLVED := ["done", "rerouted", "echoed", "turned", "by_players"]

var _rng := LifeRng.new()   # the kit's own dice (LifeKitDice keys), never the world's


func _list() -> Array:
	return data.get("arcs", []) + s.get("extra_arcs", [])


## An arc the DM adds while the world runs (the Director's story beats): kept in the save, run like the data's arcs.
## Returns "" when added, else why not.
func add_arc(arc: Dictionary) -> String:
	var id := str(arc.get("id", ""))
	if id == "" or not arc.get("beats") is Array or (arc.beats as Array).is_empty():
		return "an arc needs an id and beats"
	if not arc(id).is_empty():
		return "there is an arc '%s' already" % id
	for b in arc.beats:
		if not (b is Dictionary) or str(b.get("id", "")) == "":
			return "every beat needs an id"
	if not s.has("extra_arcs"):
		s.extra_arcs = []
	s.extra_arcs.append(arc.duplicate(true))
	var st := { "beats": {}, "known_by": arc.get("known_by", []).duplicate() }
	for b: Dictionary in arc.beats:
		st.beats[b.id] = { "state": "waiting", "hold": 1.0, "due": -1, "done_day": -1, "filled": {}, "stand_ins": {}, "pushes": [], "omen": false }
	s.arcs[id] = st
	return ""


func _rules() -> Dictionary:
	return data.get("arc_rules", {})


func _r(id: String, default: float) -> float:
	return float(_rules().get(id, default))


func setup() -> void:
	w.add_gate(_committed)
	w.add_gate(_protected)
	s.arcs = {}
	for arc: Dictionary in _list():
		var st := { "beats": {}, "known_by": arc.get("known_by", []).duplicate() }
		var step := int(arc.get("in_motion", {}).get("step", 0))
		var i := 0
		for b: Dictionary in arc.get("beats", []):
			var bs := { "state": "waiting", "hold": 1.0, "due": -1, "done_day": -1, "filled": {}, "stand_ins": {}, "pushes": [], "omen": false }
			if i < step:
				bs.state = "done"
				bs.done_day = -1
				bs.in_motion = true
			st.beats[b.id] = bs
			i += 1
		s.arcs[arc.id] = st


# --- Questions --------------------------------------------------------------------------------------------------

func arc(id: String) -> Dictionary:
	for a: Dictionary in _list():
		if a.id == id:
			return a
	return {}


func beat(arc_id: String, beat_id: String) -> Dictionary:
	for b: Dictionary in arc(arc_id).get("beats", []):
		if b.id == beat_id:
			return b
	return {}


func tier(arc_id: String, beat_id: String, which: String) -> int:
	var b := beat(arc_id, beat_id)
	return clampi(int(b.get("tiers", {}).get(which, arc(arc_id).get("tiers", {}).get(which, 5))), 1, 10)


## The share of the world's drift a beat shrugs off, from its fate tier (arc_rules.fate_curve).
func resist(arc_id: String, beat_id: String) -> float:
	var t := tier(arc_id, beat_id, "fate")
	var curve: Dictionary = _rules().get("fate_curve", {})
	return clampf(float(curve.get(str(t), CURVE[t])), 0.0, 1.0)


## The share of a player's push it shrugs off: resist ^ player_power (fate 10: about 0.9; fate 5: about 0.03).
func player_resist(arc_id: String, beat_id: String) -> float:
	return pow(resist(arc_id, beat_id), _r("player_power", 10.0))


func hold(arc_id: String, beat_id: String) -> float:
	return float(s.arcs.get(arc_id, {}).get("beats", {}).get(beat_id, {}).get("hold", -1.0))


func state(arc_id: String, beat_id: String) -> String:
	return str(s.arcs.get(arc_id, {}).get("beats", {}).get(beat_id, {}).get("state", ""))


## The beat's record: { state, hold, due, done_day, filled { role: id }, stand_ins { role: id }, pushes }.
func record(arc_id: String, beat_id: String) -> Dictionary:
	return s.arcs.get(arc_id, {}).get("beats", {}).get(beat_id, {})


## How an arc stands, for the GM's feed: on_track, wobbling (a waiting beat under the threshold, an omen), rerouted
## (a beat happened with a stand-in or as an echo), turned (a beat was turned), done.
func status(arc_id: String) -> String:
	var st: Dictionary = s.arcs.get(arc_id, {})
	if st.is_empty():
		return ""
	var out := "done"
	var waiting := false
	for b: Dictionary in arc(arc_id).get("beats", []):
		var r: Dictionary = st.beats[b.id]
		match r.state:
			"turned":
				return "turned"
			"rerouted", "echoed":
				out = "rerouted"
			"waiting":
				waiting = true
				if float(r.hold) < _r("threshold", 0.5) or r.omen:
					return "wobbling"
	if waiting and out == "done":
		return "on_track"
	return out if not waiting else "rerouted"


## Every arc for a GM's screen: [{ id, kind, status, beats: [{ id, state, hold, due }] }].
func arcs() -> Array:
	var out := []
	for a: Dictionary in _list():
		var beats := []
		for b: Dictionary in a.get("beats", []):
			var r: Dictionary = s.arcs[a.id].beats[b.id]
			beats.append({ "id": b.id, "state": r.state, "hold": r.hold, "due": r.due })
		out.append({ "id": a.id, "kind": a.get("kind", "plot"), "status": status(a.id), "secret": a.get("secret", false), "beats": beats })
	return out


# --- Players ----------------------------------------------------------------------------------------------------

## How much one deed counts against (or for) a beat, before its resist (owner L52).
func push_size(arc_id: String, beat_id: String, deed: float, relevance) -> float:
	var rel := _relevance(relevance)
	var imp := float(tier(arc_id, beat_id, "importance"))
	var diff := float(tier(arc_id, beat_id, "difficulty"))
	return deed * rel * (0.5 + imp / 10.0) / (diff / 5.0) * _r("push_scale", 1.0)


func _relevance(r) -> float:
	match str(r):
		"beat":
			return 1.0
		"main":
			return 0.5
		"side":
			return 0.15
	return float(r)


## A deed that bends a beat. against = true turns it away (the usual: players fighting a plot), false makes it surer.
## relevance: "beat" (1), "main" (0.5), "side" (0.15), or a number. Returns the change in hold.
func push(arc_id: String, beat_id: String, deed: float, relevance = "beat", by := "", why := "", against := true) -> float:
	var r := record(arc_id, beat_id)
	if r.is_empty() or r.state != "waiting":
		return 0.0
	var amount := push_size(arc_id, beat_id, deed, relevance) * (1.0 - player_resist(arc_id, beat_id))
	if against:
		amount = -amount
	var before := float(r.hold)
	r.hold = clampf(before + amount, 0.0, 1.0)
	r.pushes.append({ "day": w.day(), "by": by, "amount": amount, "why": why })
	_omen(arc_id, beat_id)
	arc_changed.emit(arc_id, beat_id, "pushed")
	return float(r.hold) - before


## The players did a quest beat: it is done by them, and every beat it touches is pushed (deed 1 = done).
func complete(arc_id: String, beat_id: String, deed := 1.0, by := "") -> void:
	var r := record(arc_id, beat_id)
	if r.is_empty() or r.state != "waiting":
		return
	r.state = "by_players"
	r.done_day = w.day()
	var b := beat(arc_id, beat_id)
	r.gist = str(b.get("gist", ""))
	w.event("arc_beat", b.get("place", ""), b.get("text", beat_id), _meta(arc_id, { "beat": beat_id, "by": by, "major": tier(arc_id, beat_id, "importance") >= 6 },
		"%s did it" % (_name(by) if by != "" else "the players")))
	_clue(arc_id, b)
	for t: Dictionary in b.get("touches", []):
		push(t.arc, t.beat, deed, t.get("relevance", "side"), by, "%s: %s" % [arc_id, beat_id], t.get("against", true))
	arc_changed.emit(arc_id, beat_id, "by_players")


## A player (or party, or faction) learns of an arc: it is in known_by from then on.
func learn(arc_id: String, who: String) -> void:
	var kb: Array = s.arcs.get(arc_id, {}).get("known_by", [])
	if not kb.has(who):
		kb.append(who)


# --- The day ------------------------------------------------------------------------------------------------------

func daily() -> void:
	if _list().is_empty():
		return
	var check := w.day() % int(_r("check_every", 7)) == 0
	for a: Dictionary in _list():
		var st: Dictionary = s.arcs.get(a.id, {})
		if st.is_empty():
			continue
		for b: Dictionary in a.get("beats", []):
			var r: Dictionary = st.beats[b.id]
			if r.state != "waiting":
				continue
			var due := int(r.due) if int(r.due) >= 0 and not b.has("after") else _due_day(a, b)
			r.due = due
			if due < 0:
				continue
			if check:
				_drift(a.id, b)
			if w.day() >= due - int(b.get("lead_days", _r("lead_days", 30))) and w.day() < due:
				_lean(a.id, b)
			if w.day() >= due - _drive_days(b) and w.day() < due + int(b.get("window_days", 0)):
				_drive(a, b, r, due, check)
			if w.day() >= due:
				_come(a, b, r, due)


func _due_day(a: Dictionary, b: Dictionary) -> int:
	if b.has("day"):
		return int(b.day)
	if b.has("date"):
		return _day_of(str(b.date))
	if b.has("after"):
		var prev: Dictionary = s.arcs[a.id].beats.get(b.after, {})
		if prev.is_empty() or not RESOLVED.has(prev.state):
			return -1
		return maxi(int(prev.done_day), 0) + int(b.get("after_days", 0))
	return -1


## World day of a "y-m-d" date (the first day whose date string reaches it).
func _day_of(date: String) -> int:
	if w.date_string(0) >= date:
		return 0
	var lo := 0
	var hi := 1
	while w.date_string(hi) < date:
		lo = hi
		hi *= 2
		if hi > 400000:
			return -1
	while lo + 1 < hi:
		var mid := (lo + hi) / 2
		if w.date_string(mid) < date:
			lo = mid
		else:
			hi = mid
	return hi


## Each check: the hold slips for every support that is broken, or creeps back, by (1 - resist).
func _drift(arc_id: String, b: Dictionary) -> void:
	var r := record(arc_id, b.id)
	var keep := 1.0 - resist(arc_id, b.id)
	var broken := 0
	for c: Dictionary in b.get("rests_on", []):
		if not w.fate.rests(_bind(arc_id, b, c)):
			broken += 1
	if broken > 0:
		r.hold = maxf(0.0, float(r.hold) - _r("slip", 0.1) * broken * keep)
	else:
		r.hold = minf(1.0, float(r.hold) + _r("recover", 0.02) * keep)
	_omen(arc_id, b.id)


## The lead-up: the world leans toward what a beat rests on, more the more fate-bound it is.
func _lean(arc_id: String, b: Dictionary) -> void:
	var lean := _r("lean", 0.02) * resist(arc_id, b.id)
	for raw: Dictionary in b.get("rests_on", []):
		var c := _bind(arc_id, b, raw)
		if w.fate.rests(c):
			continue
		if c.has("at_war"):
			_feel(c.at_war[0], c.at_war[1], "hates", lean)
			_feel(c.at_war[1], c.at_war[0], "hates", lean)
		elif c.has("at_peace"):
			_feel(c.at_peace[0], c.at_peace[1], "likes", lean)
			_feel(c.at_peace[1], c.at_peace[0], "likes", lean)
		elif c.has("holds"):
			var place: String = c.holds[1]
			if s.settlements.has(place) and w.factions.owner_of(place) != c.holds[0]:
				s.settlements[place].guards = float(s.settlements[place].guards) * (1.0 - lean)


func _feel(f: String, other: String, how: String, amount: float) -> void:
	if not s.factions.has(f) or not s.factions.has(other):
		return
	if not s.has("feelings"):
		s.feelings = {}
	if not s.feelings.has(f):
		s.feelings[f] = { "likes": {}, "hates": {} }
	var row: Dictionary = s.feelings[f]
	if not row.has(how):
		row[how] = {}
	row[how][other] = clampf(float(row[how].get(other, 0.0)) + amount, 0.0, 1.0)


# --- Drivers ------------------------------------------------------------------------------------------------------

func _drive_days(b: Dictionary) -> int:
	return int(b.get("drive_days", b.get("lead_days", _r("lead_days", 30))))


## The roles of a beat that drive it: its "drivers", or every role a person fills.
func _driver_roles(a: Dictionary, b: Dictionary) -> Array:
	var roles := _roles(a, b)
	if b.has("drivers"):
		return (b.drivers as Array).filter(func(x): return roles.has(x))
	return roles.keys().filter(func(x): return _person_spec(roles[x]))


func _person_spec(spec: Dictionary) -> bool:
	return spec.has("agent") or spec.has("lord_of") or spec.has("member_of") or (spec.has("any") and (spec.any as Array).any(func(x): return _person_spec(x)))


## Who drives a beat right now: role -> agent id (stand-ins included).
func drivers(arc_id: String, beat_id: String) -> Dictionary:
	var a := arc(arc_id)
	var b := beat(arc_id, beat_id)
	var out := {}
	for role: String in _driver_roles(a, b):
		var spec: Dictionary = _roles(a, b)[role]
		var who := _fill(spec)
		if who == "":
			who = _stand_in(spec)
		if who != "" and w.agents.alive(who):
			out[role] = who
	return out


func _drive(a: Dictionary, b: Dictionary, r: Dictionary, due: int, check: bool) -> void:
	if not r.has("drive"):
		r.drive = { "going": {}, "gathered": 0.0, "clues": 0, "start_pool": {} }
	var d: Dictionary = r.drive
	var who := drivers(a.id, b.id)
	var filled: Dictionary = _swap({ "p": b.get("place", "") }, who)
	var place := str(filled.p)
	# Go: be at the beat's place on its day, by the roads.
	if place != "" and (s.settlements.has(place) or data.get("places", []).any(func(p): return p.id == place)):
		for role: String in who:
			var ag := w.agents.agent(who[role])
			if ag.get("at", "") == place or ag.get("state", "") != "idle":
				continue
			var days := w.map.days(ag.at, place)
			if days < 0.0 or days > float(due - w.day() + int(b.get("window_days", 0))) + 1.0:
				continue
			w.agents._travel(ag, place)
			if ag.state == "away":
				d.going[role] = place
	# Gather: the side that starts a fated war grows its host.
	var g := _gather_of(a, b, who)
	if not g.is_empty() and s.factions.has(g.faction) and s.factions[g.faction].get("alive", false):
		var f: String = g.faction
		if not d.start_pool.has(f):
			d.start_pool[f] = float(s.factions[f].pool)
		var cap := float(d.start_pool[f]) * float(g.get("max", 1.5))
		var pool := float(s.factions[f].pool)
		if pool < cap:
			var add := minf(cap - pool, maxf(pool, 1.0) * float(g.get("rate", 0.01)) * resist(a.id, b.id))
			s.factions[f].pool = pool + add
			d.gathered = float(d.gathered) + add
	# Traces: a plot's drivers are seen at work.
	if check and b.has("lead_clues") and not who.is_empty():
		var lines: Array = b.lead_clues
		var p := float(tier(a.id, b.id, "importance")) / 20.0
		if _roll(a.id, b.id, w.day()) < p:
			var any_driver: String = who.values()[w.day() % who.size()]
			var at: String = w.agents.agent(any_driver).get("at", place)
			w.event("arc_clue", at, lines[int(d.clues) % lines.size()], { "arc": a.id, "beat": b.id, "lead": true, "vis": ["all"],
				"because": "someone is at work on something here" })
			d.clues = int(d.clues) + 1


## The beat's gathering side: its "gather", or for a war beat the first side.
func _gather_of(a: Dictionary, b: Dictionary, who: Dictionary) -> Dictionary:
	var roles := _roles(a, b)
	var filled := {}
	for role: String in roles:
		filled[role] = who.get(role, _fill(roles[role]))
	if b.has("gather"):
		var g: Dictionary = b.gather.duplicate()
		var id := str(filled.get(g.get("role", ""), ""))
		g.faction = id if s.factions.has(id) else str(w.agents.agent(id).get("faction", ""))
		return g
	for act in (b.get("do", []) if b.get("do", []) is Array else [b.get("do", {})]):
		if act is Dictionary and act.get("do", "") == "war":
			var side := str(_swap(act, filled).get("a", ""))
			return { "faction": side if s.factions.has(side) else str(w.agents.agent(side).get("faction", "")) }
	return {}


## Its own dice for drivers, seeded from the world, the beat and the day: the world's own dice are untouched.
func _roll(arc_id: String, beat_id: String, day: int) -> float:
	_rng.seed = LifeKitDice.key([int(data.get("seed", 1)), arc_id, beat_id, day])
	return _rng.randf()


var _player := 0


## Runs a player's act (as canon.as_player does): a beat's protect gives way to players.
func as_player(act: Callable) -> void:
	_player += 1
	act.call()
	_player -= 1


## A beat's protect roles: their fillers can't die by the world's hand while it waits.
func _protected(action: String, ctx: Dictionary) -> bool:
	if action != "death" or not s.has("arcs"):
		return true
	if bool(ctx.get("by_player", false)):
		return true
	if _player > 0:
		return true
	var canon := w.module("canon")
	if canon != null and canon.acting_player():
		return true
	var id := str(ctx.get("agent", ""))
	for a: Dictionary in _list():
		for b: Dictionary in a.get("beats", []):
			if not b.has("protect"):
				continue
			var r: Dictionary = s.arcs.get(a.id, {}).get("beats", {}).get(b.id, {})
			if r.get("state", "") != "waiting":
				continue
			var roles := _roles(a, b)
			for role in b.protect:
				if roles.has(role) and _fill(roles[role]) == id:
					return false
	return true


## Drivers stay committed: no defecting or founding a house of their own while their beat waits.
func _committed(action: String, ctx: Dictionary) -> bool:
	if not action in ["defect", "found"] or not s.has("arcs"):
		return true
	var id := str(ctx.get("agent", ""))
	for a: Dictionary in _list():
		for b: Dictionary in a.get("beats", []):
			if not b.get("committed", true):
				continue
			var r: Dictionary = s.arcs.get(a.id, {}).get("beats", {}).get(b.id, {})
			if r.get("state", "") != "waiting" or int(r.get("due", -1)) < 0 or w.day() < int(r.due) - _drive_days(b):
				continue
			if drivers(a.id, b.id).values().has(id):
				return false
	return true


func _come(a: Dictionary, b: Dictionary, r: Dictionary, due: int) -> void:
	if float(r.hold) < _r("threshold", 0.5):
		_turn(a.id, b, r, true)
		return
	var way := ""
	if b.has("options"):
		var opt := _pick_option(a, b)
		if opt.is_empty():
			if w.day() < due + int(b.get("window_days", 0)):
				return  # no way the world allows yet: wait inside the window
			if b.has("echo"):
				_echo(a.id, b, r)
			else:
				_turn(a.id, b, r, false)
			return
		r.option = opt.id
		way = _way_text(a.id, b, opt)
		b = _with_option(b, opt)
	var filled := {}
	var stand := {}
	for role: String in _roles(a, b):
		var spec: Dictionary = _roles(a, b)[role]
		var who := _fill(spec)
		if who == "":
			who = _stand_in(spec)
			if who != "":
				stand[role] = who
		if who == "":
			if w.day() < due + int(b.get("window_days", 0)):
				return  # a shift: wait inside the window, someone may come
			if b.has("echo"):
				_echo(a.id, b, r)
			else:
				_turn(a.id, b, r, false)
			return
		filled[role] = who
	r.filled = filled
	r.stand_ins = stand
	r.done_day = w.day()
	_run(a.id, b, b.get("do", []), filled)
	var text := _text(b.get("text", b.id), filled)
	if stand.is_empty():
		r.state = "done"
		var doers := _people(filled)
		w.event("arc_beat", _place(b, filled), text, _meta(a.id, { "beat": b.id, "option": r.get("option", ""), "major": tier(a.id, b.id, "importance") >= 6 },
			"it was meant to be (fate %d)%s%s" % [tier(a.id, b.id, "fate"), (" and " + doers + " saw it through") if doers != "" else "", way]))
	else:
		r.state = "rerouted"
		var why := []
		var roles := _roles(a, b)
		for role: String in stand:
			var spec: Dictionary = roles[role]
			var gone: String = _name(str(spec.agent)) if spec.has("agent") else "the %s" % role
			why.append("%s was gone, so %s stood in" % [gone, _name(stand[role])])
		w.event("arc_rerouted", _place(b, filled), text, _meta(a.id, { "beat": b.id, "option": r.get("option", ""), "stand_ins": stand, "major": tier(a.id, b.id, "importance") >= 6 },
			"; ".join(why) + way))
	r.gist = str(b.get("gist", ""))
	_clue(a.id, b)
	arc_changed.emit(a.id, b.id, r.state)


func _echo(arc_id: String, b: Dictionary, r: Dictionary) -> void:
	r.state = "echoed"
	r.done_day = w.day()
	var e: Dictionary = b.echo
	r.gist = str(e.get("gist", ""))
	_run(arc_id, b, e.get("do", []), {})
	w.event("arc_echo", b.get("place", ""), e.get("text", "an echo of what was meant: %s" % b.get("text", b.id)),
		_meta(arc_id, { "beat": b.id, "major": tier(arc_id, b.id, "importance") >= 6 }, "nobody could do it in time, so only an echo of it came"))
	arc_changed.emit(arc_id, b.id, "echoed")


func _turn(arc_id: String, b: Dictionary, r: Dictionary, by_push: bool) -> void:
	r.state = "turned"
	r.done_day = w.day()
	var by := {}
	if by_push:
		for p: Dictionary in r.pushes:
			if float(p.amount) < 0.0 and p.by != "":
				by[p.by] = float(by.get(p.by, 0.0)) - float(p.amount)
	w.event("fate_turned", b.get("place", ""), b.get("turned_text", "what was meant is turned aside: %s" % b.get("text", b.id)),
		_meta(arc_id, { "beat": b.id, "by": by.keys(), "major": tier(arc_id, b.id, "importance") >= 4 },
			("it was turned by " + ", ".join(by.keys().map(func(x): return _name(x)))) if not by.is_empty() else "nobody was left to do it"))
	arc_changed.emit(arc_id, b.id, "turned")


func _omen(arc_id: String, beat_id: String) -> void:
	var r := record(arc_id, beat_id)
	if not r.omen and float(r.hold) < _r("threshold", 0.5):
		r.omen = true
		var b := beat(arc_id, beat_id)
		var broke := []
		for c: Dictionary in b.get("rests_on", []):
			var bound := _bind(arc_id, b, c)
			if not w.fate.rests(bound):
				broke.append(_cond_text(bound))
		var pushers := {}
		for p: Dictionary in r.pushes:
			if float(p.amount) < 0.0 and p.by != "":
				pushers[_name(p.by)] = true
		var why := []
		if not broke.is_empty():
			why.append("what it rests on broke (%s)" % ", ".join(broke))
		if not pushers.is_empty():
			why.append("%s worked against it" % ", ".join(pushers.keys()))
		w.event("omen", b.get("place", ""), "what was meant wavers: %s" % b.get("text", beat_id),
			_meta(arc_id, { "beat": beat_id }, "; ".join(why) if not why.is_empty() else "its hold slipped"))


func _clue(arc_id: String, b: Dictionary) -> void:
	if b.has("clue"):
		w.event("arc_clue", b.get("place", ""), b.clue, { "arc": arc_id, "beat": b.id, "heat": tier(arc_id, b.id, "importance") / 10.0,
			"vis": ["all"], "because": "something happened here" })


# --- Storylets: options, requires, gists ----------------------------------------------------------------------

## The option a beat takes now: among those whose requires hold, the ones whose people are all there come first; then
## the highest priority; then a weighted pick with the arc's own dice. {} when the world allows none of them.
func _pick_option(a: Dictionary, b: Dictionary) -> Dictionary:
	var allowed := []
	var ready := []
	for o: Dictionary in b.options:
		var bo := _with_option(b, o)
		if not requires(a.id, bo, o.get("requires", [])):
			continue
		allowed.append(o)
		var roles := _roles(a, bo)
		if roles.keys().all(func(role): return _fill(roles[role]) != ""):
			ready.append(o)
	var pool := ready if not ready.is_empty() else allowed
	if pool.is_empty():
		return {}
	var top := -INF
	for o: Dictionary in pool:
		top = maxf(top, float(o.get("priority", 0)))
	pool = pool.filter(func(o): return float(o.get("priority", 0)) == top)
	var total := 0.0
	for o: Dictionary in pool:
		total += maxf(0.0, float(o.get("weight", 1.0)))
	var pick := _roll(a.id, b.id, w.day()) * total
	for o: Dictionary in pool:
		pick -= maxf(0.0, float(o.get("weight", 1.0)))
		if pick < 0.0:
			return o
	return pool.back()


## The beat as this option tells it: the option's fields over the beat's, its roles added to the beat's.
func _with_option(b: Dictionary, o: Dictionary) -> Dictionary:
	var out := b.duplicate()
	out.erase("options")
	for k: String in o:
		if k in ["id", "requires", "weight", "priority"]:
			continue
		if k == "roles":
			var roles: Dictionary = b.get("roles", {}).duplicate()
			for role: String in o.roles:
				roles[role] = o.roles[role]
			out.roles = roles
		else:
			out[k] = o[k]
	return out


func _way_text(arc_id: String, b: Dictionary, o: Dictionary) -> String:
	var conds := []
	for c: Dictionary in o.get("requires", []):
		conds.append(_cond_text(_bind(arc_id, _with_option(b, o), c)))
	return "; it came this way (%s)%s" % [o.id, (" because " + ", ".join(conds)) if not conds.is_empty() else ""]


## Do these conditions hold? The engine's fate conditions (alive, holds, lord, agent_alive, at_war, at_peace, has_law,
## "$role" allowed), plus { gist: g } (some beat reached that story point), { dead: id }, and { not: condition }.
func requires(arc_id: String, b: Dictionary, conds: Array) -> bool:
	for c: Dictionary in conds:
		if not _holds_cond(arc_id, b, c):
			return false
	return true


func _holds_cond(arc_id: String, b: Dictionary, c: Dictionary) -> bool:
	if c.has("not"):
		return not _holds_cond(arc_id, b, c.not)
	var bound := _bind(arc_id, b, c)
	if bound.has("gist"):
		return reached(str(bound.gist))
	if bound.has("dead"):
		return not w.agents.alive(str(bound.dead))
	return w.fate.rests(bound)


## Has any beat (in any arc) reached this story point?
func reached(gist: String) -> bool:
	for arc_id: String in s.get("arcs", {}):
		for id: String in s.arcs[arc_id].beats:
			if str(s.arcs[arc_id].beats[id].get("gist", "")) == gist:
				return true
	return false


# --- Because and who may know (the shared event keys: vis, because) ---------------------------------------------

## Who may know of an arc's events: everyone, or for a secret arc the GM plus whoever has learned of it (learn()).
func vis(arc_id: String) -> Array:
	if not arc(arc_id).get("secret", false):
		return ["all"]
	var out := ["gm"]
	for who in s.arcs.get(arc_id, {}).get("known_by", []):
		var k := str(who)
		out.append(k if k.contains(":") else "party:" + k)
	return out


func _meta(arc_id: String, extra: Dictionary, because: String) -> Dictionary:
	var out := extra.duplicate()
	out.arc = arc_id
	out.vis = vis(arc_id)
	out.because = because
	return out


func _name(id: String) -> String:
	var a := w.agents.agent(id)
	return str(a.get("name", id)) if not a.is_empty() else id


## The people among a beat's filled roles, by name.
func _people(filled: Dictionary) -> String:
	var out := []
	for role: String in filled:
		if not w.agents.agent(str(filled[role])).is_empty():
			out.append(_name(str(filled[role])))
	return ", ".join(out)


func _cond_text(c: Dictionary) -> String:
	for k: String in c:
		var v = c[k]
		if v is Array:
			return "%s %s" % [k.replace("_", " "), " / ".join((v as Array).map(func(x): return _name(str(x))))]
		return "%s %s" % [k.replace("_", " "), _name(str(v))]
	return "?"


# --- Roles ---------------------------------------------------------------------------------------------------------

func _roles(a: Dictionary, b: Dictionary) -> Dictionary:
	var out: Dictionary = a.get("roles", {}).duplicate()
	for k: String in b.get("roles", {}):
		out[k] = b.roles[k]
	return out


## Who fills a role now ("" = nobody: the person is dead, the faction is gone).
func _fill(spec: Dictionary) -> String:
	if spec.has("agent"):
		return str(spec.agent) if w.agents.alive(str(spec.agent)) else ""
	if spec.has("lord_of"):
		return w.agents.lord_of(str(spec.lord_of))
	if spec.has("member_of"):
		return _renowned(str(spec.member_of))
	if spec.has("faction"):
		return str(spec.faction) if s.factions.get(spec.faction, {}).get("alive", false) else ""
	if spec.has("place"):
		return str(spec.place) if s.settlements.has(spec.place) or data.get("places", []).any(func(p): return p.id == spec.place) else ""
	if spec.has("any"):
		for sub: Dictionary in spec.any:
			var who := _fill(sub)
			if who != "":
				return who
	return ""


## A stand-in when the role is empty: its own stand_ins in order, then (for a person of a faction) the lord of that
## faction, then its most renowned member.
func _stand_in(spec: Dictionary) -> String:
	for sub: Dictionary in spec.get("stand_ins", []):
		var who := _fill(sub)
		if who != "":
			return who
	var f := ""
	if spec.has("agent"):
		f = str(w.agents.agent(str(spec.agent)).get("faction", ""))
	elif spec.has("lord_of"):
		f = str(spec.lord_of)
	elif spec.has("member_of"):
		f = str(spec.member_of)
	if f == "" or f == "free" or not s.factions.get(f, {}).get("alive", false):
		return ""
	var lord := w.agents.lord_of(f)
	if lord != "" and lord != str(spec.get("agent", "")):
		return lord
	return _renowned(f)


func _renowned(f: String) -> String:
	var best := ""
	var top := -1.0
	for a: Dictionary in w.agents.of_faction(f):
		if a.get("role", "") == "child":
			continue
		var fame := float(a.get("fame", 0.0))
		if fame > top or (fame == top and str(a.id) < best):
			top = fame
			best = a.id
	return best


## A condition or action with "$role" swapped for whoever fills that role now.
func _bind(arc_id: String, b: Dictionary, c: Dictionary) -> Dictionary:
	var a := arc(arc_id)
	var roles := _roles(a, b)
	var filled := {}
	for role: String in roles:
		filled[role] = _fill(roles[role])
		if filled[role] == "":
			filled[role] = _stand_in(roles[role])
	return _swap(c, filled)


func _swap(v, filled: Dictionary):
	if v is String and v.begins_with("$"):
		return filled.get(v.substr(1), v)
	if v is Array:
		return (v as Array).map(func(x): return _swap(x, filled))
	if v is Dictionary:
		var out := {}
		for k in v:
			out[k] = _swap(v[k], filled)
		return out
	return v


func _run(arc_id: String, b: Dictionary, acts, filled: Dictionary) -> void:
	var list: Array = acts if acts is Array else [acts]
	for act in list:
		if act is Dictionary and not act.is_empty():
			var bound: Dictionary = _swap(act, filled)
			if bound.has("text"):
				bound.text = _text(str(bound.text), filled)
			w.history.do_action(bound)


func _text(t: String, filled: Dictionary) -> String:
	for role: String in filled:
		var id: String = filled[role]
		var nm: String = str(w.agents.agent(id).get("name", id)) if w.agents.agent(id).size() > 0 else id
		t = t.replace("{%s}" % role, nm)
	return t


func _place(b: Dictionary, filled: Dictionary) -> String:
	var p = b.get("place", "")
	if p is String and p.begins_with("$"):
		return str(filled.get(p.substr(1), ""))
	return str(p)
