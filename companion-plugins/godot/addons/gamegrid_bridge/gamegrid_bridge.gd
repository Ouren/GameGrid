@tool
extends EditorPlugin

const ENDPOINT_NAME := "agent-endpoint.json"

var _dock: VBoxContainer
var _status_label: Label
var _http: HTTPRequest

func _enter_tree() -> void:
	_dock = VBoxContainer.new()
	_dock.name = "GameGrid"
	var btn := Button.new()
	btn.text = "Check GameGrid Status"
	btn.pressed.connect(_check_status)
	_status_label = Label.new()
	_status_label.text = "Idle"
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_dock.add_child(btn)
	_dock.add_child(_status_label)
	_http = HTTPRequest.new()
	_http.request_completed.connect(_on_response)
	_dock.add_child(_http)
	add_control_to_dock(DOCK_SLOT_RIGHT_UL, _dock)

func _exit_tree() -> void:
	if _dock:
		remove_control_from_docks(_dock)
		_dock.queue_free()

func _endpoint_path() -> String:
	var appdata := OS.get_environment("APPDATA")
	if appdata != "":
		return appdata.path_join("GameGrid").path_join(ENDPOINT_NAME)
	var xdg := OS.get_environment("XDG_CONFIG_HOME")
	if xdg != "":
		return xdg.path_join("GameGrid").path_join(ENDPOINT_NAME)
	if OS.get_name() == "macOS":
		return OS.get_environment("HOME").path_join("Library/Application Support/GameGrid").path_join(ENDPOINT_NAME)
	return OS.get_environment("HOME").path_join(".config/GameGrid").path_join(ENDPOINT_NAME)

func _load_endpoint() -> Dictionary:
	var path := _endpoint_path()
	if not FileAccess.file_exists(path):
		return {}
	var text := FileAccess.get_file_as_string(path)
	var parsed = JSON.parse_string(text)
	return parsed if typeof(parsed) == TYPE_DICTIONARY else {}

func _check_status() -> void:
	var ep := _load_endpoint()
	if ep.is_empty():
		_status_label.text = "GameGrid agent endpoint not found. Enable Settings > Local agents (MCP)."
		return
	var url: String = str(ep.get("url", ""))
	if not url.begins_with("http://127.0.0.1") and not url.begins_with("http://localhost"):
		_status_label.text = "Refused non-loopback URL."
		return
	var headers := ["Authorization: Bearer %s" % str(ep.get("token", "")), "Accept: application/json"]
	_status_label.text = "Querying..."
	_http.request(url + "/agent/v1/status", headers, HTTPClient.METHOD_GET)

func _on_response(_result: int, code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
	if code != 200:
		_status_label.text = "HTTP %d" % code
		return
	var parsed = JSON.parse_string(body.get_string_from_utf8())
	if typeof(parsed) == TYPE_DICTIONARY:
		_status_label.text = "Connected · %d project(s), %d source(s)" % [
			int(parsed.get("projects", 0)),
			int(parsed.get("sources", 0)),
		]
	else:
		_status_label.text = "Unexpected response."
