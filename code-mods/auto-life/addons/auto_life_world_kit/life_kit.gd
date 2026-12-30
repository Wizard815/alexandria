class_name LifeKit
extends RefCounted
## The world kit (Auto-Life-Mod, the TTRPG Super-Addon): features an Auto-Life world can switch on by data. Design:
## docs/world-building.md.
##
##   var w := LifeWorld.new(data)
##   var kit := LifeKit.attach(w)        # after a load too: LifeKit.attach(w) then w.from_bytes(save)
##   print(kit.report_text())
##
## kit.json lists every feature with what it requires (without it the feature is off) and uses (better with it, works
## without). A feature is on when the world data has its section (data "canon" turns on canon) and all it requires is
## there. Nothing is ever silently off: report() says why.

const MANIFEST := "res://addons/auto_life_world_kit/kit.json"

var w: LifeWorld
var manifest: Dictionary
var _report: Array = []


static func attach(world: LifeWorld, manifest_path := MANIFEST) -> LifeKit:
	var kit := LifeKit.new()
	kit.w = world
	kit.manifest = LifeWorld.load_json(manifest_path)
	kit._start()
	return kit


func _start() -> void:
	_report.clear()
	var features: Dictionary = manifest.get("features", {})
	for id: String in features:
		var f: Dictionary = features[id]
		var row := { "feature": id, "label": f.get("label", id), "state": "", "missing": [], "without": [] }
		for need: String in f.get("requires", []):
			if not w.has_module(need):
				row.missing.append(need)
		for use: String in f.get("uses", []):
			if not w.has_module(use):
				row.without.append(use)
		var wanted: bool = w.data.has(id)
		if not wanted:
			row.state = "unused"
		elif str(f.get("script", "")) == "":
			row.state = "not built"
		elif not row.missing.is_empty():
			row.state = "off"
		else:
			var script: GDScript = load(MANIFEST.get_base_dir().path_join(f.script))
			if script == null or not script.can_instantiate():
				row.state = "broken"
			else:
				w.add_module(id, script.new(w))
				row.state = "partly on" if not row.without.is_empty() else "on"
		_report.append(row)


## One row per feature: { feature, label, state (on, partly on, off, broken, not built, unused), missing (requires that are
## not there), without (uses that are not there) }.
func report() -> Array:
	return _report.duplicate(true)


func report_text() -> String:
	var lines := []
	for r: Dictionary in _report:
		var line := "%s (%s): %s" % [r.label, r.feature, r.state]
		if r.state == "off":
			line += ", needs " + ", ".join(r.missing)
		elif r.state == "partly on":
			line += ", works without " + ", ".join(r.without)
		elif r.state == "broken":
			line += ", its script did not load (see the error above)"
		elif r.state == "not built":
			line += ", the world asks for it but this kit doesn't have it yet"
		lines.append(line)
		var m := w.module(r.feature)
		if m != null and m.has_method("warnings"):
			for warn: String in m.warnings():
				lines.append("  warning: " + warn)
	return "\n".join(lines)


func is_on(feature: String) -> bool:
	for r: Dictionary in _report:
		if r.feature == feature:
			return r.state in ["on", "partly on"]
	return false
