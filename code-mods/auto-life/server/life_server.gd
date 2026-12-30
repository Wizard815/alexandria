extends SceneTree
## The Auto-Life TTRPG sidecar: LifeService on plain HTTP with JSON (one request per connection).
##   godot --headless --path . -s server/life_server.gd
## Settings (environment):
##   LIFE_BIND   address to listen on (127.0.0.1; 0.0.0.0 inside a container)
##   LIFE_PORT   port (8095)
##   LIFE_DATA   where worlds are kept (the user data folder's life-data)
##   LIFE_TOKEN  a shared secret: every request but /health must send it as "X-Life-Token". With none set, the server
##               only listens on 127.0.0.1, whatever LIFE_BIND says.

const MAX_BODY := 32 * 1024 * 1024
const TIMEOUT_MS := 30000

var server := TCPServer.new()
var service: LifeService
var token := ""
var clients: Array = []


func _initialize() -> void:
	token = OS.get_environment("LIFE_TOKEN")
	var bind := OS.get_environment("LIFE_BIND")
	if bind == "" or token == "":
		bind = "127.0.0.1"
	var port := int(OS.get_environment("LIFE_PORT")) if OS.get_environment("LIFE_PORT") != "" else 8095
	var dir := OS.get_environment("LIFE_DATA")
	if dir == "":
		dir = OS.get_user_data_dir().path_join("life-data")
	service = LifeService.new(dir)
	var err := server.listen(port, bind)
	if err != OK:
		printerr("auto-life sidecar: cannot listen on %s:%d (%s)" % [bind, port, error_string(err)])
		quit(1)
		return
	print("auto-life sidecar on %s:%d, worlds in %s%s" % [bind, port, dir, "" if token != "" else " (no LIFE_TOKEN: local only)"])


func _process(_delta: float) -> bool:
	while server.is_connection_available():
		clients.append({ "peer": server.take_connection(), "buf": PackedByteArray(), "since": Time.get_ticks_msec() })
	if clients.is_empty():
		OS.delay_msec(5)
		return false
	for c: Dictionary in clients.duplicate():
		var peer: StreamPeerTCP = c.peer
		peer.poll()
		if peer.get_status() != StreamPeerTCP.STATUS_CONNECTED or Time.get_ticks_msec() - int(c.since) > TIMEOUT_MS:
			peer.disconnect_from_host()
			clients.erase(c)
			continue
		var n := peer.get_available_bytes()
		if n > 0:
			var got: Array = peer.get_data(n)
			if got[0] == OK:
				var buf: PackedByteArray = c.buf   # a packed array is a value: append to a copy, then put it back
				buf.append_array(got[1])
				c.buf = buf
		var req := _parse(c.buf)
		if req.is_empty():
			if (c.buf as PackedByteArray).size() > MAX_BODY:
				_reply(peer, 413, { "error": "too big" })
				clients.erase(c)
			continue
		var ans: Array
		if req.has("error"):
			ans = [400, { "error": req.error }]
		elif req.path != "/health" and token != "" and req.headers.get("x-life-token", "") != token:
			ans = [401, { "error": "bad or missing X-Life-Token" }]
		else:
			ans = service.handle(req.method, req.path, req.query, req.body)
		_reply(peer, ans[0], ans[1])
		clients.erase(c)
	return false


## {} while the request is still coming; { method, path, query, headers, body } or { error } once it's all here.
func _parse(buf: PackedByteArray) -> Dictionary:
	var text := buf.get_string_from_ascii()
	var end := text.find("\r\n\r\n")
	if end < 0:
		return {}
	var lines := text.substr(0, end).split("\r\n")
	var first := lines[0].split(" ")
	if first.size() < 2:
		return { "error": "bad request line" }
	var headers := {}
	for i in range(1, lines.size()):
		var at := lines[i].find(":")
		if at > 0:
			headers[lines[i].substr(0, at).strip_edges().to_lower()] = lines[i].substr(at + 1).strip_edges()
	var length := int(headers.get("content-length", "0"))
	var head_bytes := end + 4
	if buf.size() < head_bytes + length:
		return {}
	var body := {}
	if length > 0:
		var parsed = JSON.parse_string(buf.slice(head_bytes, head_bytes + length).get_string_from_utf8())
		if not (parsed is Dictionary):
			return { "error": "the body must be a JSON object" }
		body = parsed
	var target := first[1]
	var query := {}
	var q := target.find("?")
	if q >= 0:
		for pair: String in target.substr(q + 1).split("&", false):
			var kv := pair.split("=")
			query[kv[0].uri_decode()] = kv[1].uri_decode() if kv.size() > 1 else ""
		target = target.substr(0, q)
	return { "method": first[0].to_upper(), "path": target, "query": query, "headers": headers, "body": body }


func _reply(peer: StreamPeerTCP, status: int, answer: Dictionary) -> void:
	var body := JSON.stringify(answer).to_utf8_buffer()
	var words := { 200: "OK", 400: "Bad Request", 401: "Unauthorized", 404: "Not Found", 409: "Conflict", 413: "Too Large" }
	var head := "HTTP/1.1 %d %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % [status, words.get(status, "Error"), body.size()]
	peer.put_data(head.to_utf8_buffer())
	peer.put_data(body)
	peer.disconnect_from_host()
