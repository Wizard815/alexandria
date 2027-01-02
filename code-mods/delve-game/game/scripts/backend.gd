class_name DelveBackend
extends Node
# Talks to Alexandria's Delve routes (/api/worlds/:world/delve/...) and this mod's own routes
# (/api/worlds/:world/codemods/delve-game/...). Every call is `await backend.call_api(method, path, body)` and gives the
# answer's JSON, or { "error": "..." }. Paths are relative to the world, e.g. "/delve/d/<id>/turn".
# The page that holds the game passes the config (see web/shell.html): { api, token, role, run, origin }.
# With no config the game runs on DelveDemo, a pretend Alexandria in memory, so it can be tried and tested alone.

signal failed(message: String)

var api := ""          # e.g. "https://alexandria.example/api/worlds/my-world"
var token := ""
var role := "gm"       # "gm" or "player"
var run_id := ""
var demo: DelveDemo = null


func is_demo() -> bool:
	return demo != null


func use_demo(gm := true) -> void:
	demo = DelveDemo.new()
	role = "gm" if gm else "player"
	demo.role = role


func configure(cfg: Dictionary) -> void:
	var origin := str(cfg.get("origin", ""))
	api = origin + str(cfg.get("api", ""))
	token = str(cfg.get("token", ""))
	role = "gm" if str(cfg.get("role", "player")) == "gm" else "player"
	run_id = str(cfg.get("run", ""))


func call_api(method: String, path: String, body: Variant = null) -> Dictionary:
	if demo != null:
		await get_tree().process_frame
		return demo.handle(method, path, body)
	var req := HTTPRequest.new()
	req.timeout = 20.0
	add_child(req)
	var headers := PackedStringArray(["Accept: application/json"])
	if token != "":
		headers.append("Authorization: Bearer " + token)
	var data := ""
	if body != null:
		headers.append("Content-Type: application/json")
		data = JSON.stringify(body)
	var m := HTTPClient.METHOD_GET
	match method:
		"POST": m = HTTPClient.METHOD_POST
		"PATCH": m = HTTPClient.METHOD_PATCH
		"PUT": m = HTTPClient.METHOD_PUT
		"DELETE": m = HTTPClient.METHOD_DELETE
	var err := req.request(api + path, headers, m, data)
	if err != OK:
		req.queue_free()
		return _fail("request %d" % err)
	var res: Array = await req.request_completed
	req.queue_free()
	var code: int = res[1]
	var text: String = (res[3] as PackedByteArray).get_string_from_utf8()
	var out: Variant = JSON.parse_string(text) if text != "" else {}
	if res[0] != HTTPRequest.RESULT_SUCCESS:
		return _fail("network %d" % res[0])
	if code >= 400:
		var why := str(out.get("error", "HTTP %d" % code)) if out is Dictionary else "HTTP %d" % code
		return _fail(why)
	return out if out is Dictionary else {"items": out}


func _fail(why: String) -> Dictionary:
	failed.emit(why)
	return {"error": why}


# The calls the game makes, by name.
func runs() -> Dictionary: return await call_api("GET", "/delve")
func run_of(id: String) -> Dictionary: return await call_api("GET", "/delve/d/" + id)
func members() -> Dictionary: return await call_api("GET", "/members")
func state_of(id: String) -> Dictionary: return await call_api("GET", "/codemods/delve-game/state/" + id)
func set_at(id: String, room: String) -> Dictionary: return await call_api("PUT", "/codemods/delve-game/state/" + id, {"atRoom": room})
func turn(id: String, action: String, note := "") -> Dictionary: return await call_api("POST", "/delve/d/%s/turn" % id, {"action": action, "note": note})
func enter(id: String, room: String) -> Dictionary: return await call_api("POST", "/delve/d/%s/rooms/%s/enter" % [id, room], {})
func set_room(id: String, room: String, state: String) -> Dictionary: return await call_api("PATCH", "/delve/d/%s/rooms/%s" % [id, room], {"state": state})
func spring(id: String, trap: String) -> Dictionary: return await call_api("POST", "/delve/d/%s/traps/%s/spring" % [id, trap], {})
func found(id: String, trap: String) -> Dictionary: return await call_api("PATCH", "/delve/d/%s/traps/%s" % [id, trap], {"found": true})
func light(id: String, kind: String) -> Dictionary: return await call_api("POST", "/delve/d/%s/lights" % id, {"kind": kind})
func set_depth(id: String, depth: int) -> Dictionary: return await call_api("PATCH", "/delve/d/" + id, {"depth": depth})
func end_run(id: String) -> Dictionary: return await call_api("POST", "/delve/d/%s/end" % id, {})
const MOD := "/codemods/delve-game"
func party(id: String) -> Dictionary: return await call_api("GET", MOD + "/party/" + id)
func set_party(id: String, body: Dictionary) -> Dictionary: return await call_api("PUT", MOD + "/party/" + id, body)
func foes() -> Dictionary: return await call_api("GET", MOD + "/foes")
func set_look(who: String, look: int) -> Dictionary: return await call_api("PUT", MOD + "/looks/" + who, {"look": look})
func vote(id: String, room: String) -> Dictionary: return await call_api("POST", MOD + "/vote/" + id, {"room": room})
func set_fx(id: String, room: String, fx: Dictionary) -> Dictionary: return await call_api("PUT", MOD + "/state/" + id, {"atRoom": room, "fx": fx})
func vitals(account: String, body: Dictionary) -> Dictionary: return await call_api("POST", "/sheet/%s/vitals" % account, body)
func item_qty(item: String, qty: int, reason: String) -> Dictionary: return await call_api("PATCH", "/inventory/" + item, {"qty": qty, "reason": reason})
func add_stash(name: String, reason: String) -> Dictionary: return await call_api("POST", "/inventory", {"owner": "party", "name": name, "reason": reason})
func sprites() -> Dictionary: return await call_api("GET", MOD + "/sprites")
func fight(id: String) -> Dictionary: return await call_api("GET", MOD + "/fight/" + id)
func fight_start(id: String, foes: Array, ai: bool) -> Dictionary: return await call_api("POST", MOD + "/fight/" + id, {"foes": foes, "ai": ai})
func fight_act(id: String, body: Dictionary) -> Dictionary: return await call_api("POST", MOD + "/fight/%s/act" % id, body)
func fight_set(id: String, body: Dictionary) -> Dictionary: return await call_api("PUT", MOD + "/fight/" + id, body)
func fight_end(id: String, fled := false) -> Dictionary: return await call_api("POST", MOD + "/fight/%s/end" % id, {"fled": fled})
func fight_cond(id: String, body: Dictionary) -> Dictionary: return await call_api("POST", MOD + "/fight/%s/cond" % id, body)
func apply_fight(account: String, body: Dictionary) -> Dictionary: return await call_api("POST", MOD + "/apply/" + account, body)
func set_map(id: String, rooms: Dictionary) -> Dictionary: return await call_api("PUT", MOD + "/map/" + id, {"rooms": rooms})
# Alexandria's quick events: the roll prompt with a timer that pops up on players' screens
func quick_new(body: Dictionary) -> Dictionary: return await call_api("POST", "/quick-events", body)
func quick_list() -> Dictionary: return await call_api("GET", "/quick-events")
func quick_resolve(ev: String) -> Dictionary: return await call_api("POST", "/quick-events/%s/resolve" % ev, {})
func quick_cancel(ev: String) -> Dictionary: return await call_api("POST", "/quick-events/%s/cancel" % ev, {})
