class_name LifeMacros
extends LifeModule
## Feel sliders (the kit's "macros" feature; design: docs/world-building.md, section 9). Each slider the GM sees scales
## many of the engine's rules at once, through the engine's own settings (LifeWorld.rule reads s.settings first), so
## the engine needs no change:
##
##   rule value = its base (data "rules", else the engine's default given here) x slider ^ power
##
## A power of 1 scales the rule fully, 0.5 halfway, -1 the opposite way (a "war" slider of 2 halves the days between
## marches). A slider also sets a KNOB of its own id (LifeWorld.knob), which data fields name to be scaled by it
## (a faction's "aggression_knob": "war", a rising's "every_knob": "monsters"). The kit's own parts read some too:
## causes heat up faster and plots recruit more with "groups".
##
## Rules a world has its own setting slider for (data "settings") are left to that slider: the GM's own wins.
## data "macros": {} (the built-in sliders at 1), or { id: value } to start them elsewhere, or { id: { label, min,
##   max, default, scales { rule: [power, base] } } } to change one or add a world's own.
## State s.macros: { id: value }

const BUILT_IN := {
	"lethality": { "label": "Lives matter", "help": "Deaths in battle, heroes falling, sieges that sicken", "min": 0.2, "max": 2.0, "default": 1.0,
		"scales": { "hero_death_chance": [1.0, 0.35], "fight_luck": [0.5, 0.3], "siege_sickness": [1.0, 0.01] } },
	"war": { "label": "War", "help": "How often armies march, people change sides, towns revolt", "min": 0.2, "max": 2.0, "default": 1.0,
		"scales": { "march_every": [-1.0, 12.0], "defect_chance": [0.5, 0.15], "revolt_chance": [0.5, 0.3] } },
	"chaos": { "label": "Chaos", "help": "Laws come and go, price shocks, unrest in stretched realms", "min": 0.2, "max": 2.0, "default": 1.0,
		"scales": { "law_every": [-1.0, 30.0], "spike_ratio": [-0.3, 1.8], "overextension_unrest": [1.0, 0.004] } },
	"gossip": { "label": "Gossip", "help": "How fast news travels by word of mouth", "min": 0.25, "max": 3.0, "default": 1.0,
		"scales": { "news_speed": [1.0, 1.0] } },
	"groups": { "label": "Groups", "help": "How fast causes catch fire and plots draw people in", "min": 0.2, "max": 3.0, "default": 1.0,
		"scales": {} },
	"monsters": { "label": "Monsters", "help": "Rising and lair rules that name the \"monsters\" knob", "min": 0.2, "max": 2.0, "default": 1.0,
		"scales": {} },
}


func setup() -> void:
	s.macros = {}
	var given = data.get("macros", {})
	for id: String in defs():
		var v := float(defs()[id].default)
		if given is Dictionary and (given.get(id) is float or given.get(id) is int):
			v = float(given[id])
		s.macros[id] = v
	apply()


func loaded() -> void:
	if not s.has("macros"):
		setup()
	else:
		apply()


## Every slider: the built-in ones with the world's changes, and the world's own.
func defs() -> Dictionary:
	var out := BUILT_IN.duplicate(true)
	var given = data.get("macros", {})
	if given is Dictionary:
		for id: String in given:
			if given[id] is Dictionary:
				var d: Dictionary = out.get(id, { "label": id.capitalize(), "help": "", "min": 0.2, "max": 2.0, "default": 1.0, "scales": {} })
				d.merge(given[id], true)
				out[id] = d
	return out


func value(id: String) -> float:
	return float(s.macros.get(id, 1.0))


## Set sliders: { id: value }. Returns the values now (clamped to each slider's range); unknown ids are left out.
func set_values(values: Dictionary) -> Dictionary:
	var d := defs()
	for id: String in values:
		if d.has(id):
			s.macros[id] = clampf(float(values[id]), float(d[id].min), float(d[id].max))
	apply()
	return s.macros.duplicate()


## Puts every slider's rules and knob into the engine's settings.
func apply() -> void:
	if not s.has("settings"):
		s.settings = {}
	var own := {}
	for slider in data.get("settings", []):
		if slider is Dictionary:
			own[str(slider.get("id", ""))] = true
	var d := defs()
	for id: String in d:
		var v := value(id)
		if not own.has(id):
			s.settings[id] = v
		var scales: Dictionary = d[id].get("scales", {})
		for rule: String in scales:
			if own.has(rule):
				continue
			var ps = scales[rule]
			var power := float(ps[0]) if ps is Array else float(ps)
			var base := float(data.get("rules", {}).get(rule, ps[1] if ps is Array and ps.size() > 1 else 1.0))
			var x := base * pow(v, power)
			if rule.ends_with("_chance") or rule == "fight_luck":
				x = clampf(x, 0.0, 0.95)
			s.settings[rule] = x


## For the GM: each slider, its value, and what it moves.
func view() -> Array:
	var out := []
	var d := defs()
	for id: String in d:
		out.append({ "id": id, "label": str(d[id].label), "help": str(d[id].get("help", "")), "min": float(d[id].min), "max": float(d[id].max),
			"default": float(d[id].default), "value": snappedf(value(id), 0.01), "moves": d[id].get("scales", {}).keys() })
	return out
