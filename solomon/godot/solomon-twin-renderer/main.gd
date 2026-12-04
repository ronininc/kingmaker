extends Control

# Preload helpers (robust across fresh/headless runs where the global class
# registry may not be built yet).
const AuthorityLib = preload("res://scripts/authority.gd")
const ContractValidator = preload("res://scripts/contract_validator.gd")

## Solomon Twin Renderer — orchestrator.
## Reads a governed render request (SOLOMON_REQUEST), validates it against the
## shared contract, builds the evidence workspace scene, captures deterministic
## PNGs, and writes a verifiable result manifest (SOLOMON_OUT/result.json).
## Fails closed on any error. Godot proves only what it rendered — never reality.

var _events: Array = []
var _anchor_cards: Dictionary = {}
var _focus_overlay: Panel = null
var _grounded_cards: Dictionary = {}  # nodeId -> {pos, sz, center, panel}
var _spatial_world: Node3D = null     # the live 3D world, kept so it can be exported to .glb
var _imported_mesh_count: int = 0     # how many objects were rendered from an imported .glb
var _requested_mesh_count: int = 0    # how many objects CARRIED a meshGlbPath (import was requested)
var _failed_mesh_imports: Array = []  # objectIds whose baked-glb import failed (drew a placeholder)

# Mesh-import budget ceiling — mirrors server/src/runtime/godot/godot-contract.ts
# (classifyMeshBudget). A baked .glb over these caps would blow the 8GB render
# budget the instant it is parsed/lit, so it is rejected (a visible placeholder
# is drawn and the render is marked DEGRADED) instead of imported at full
# resolution. A mesh within budget imports UNCHANGED. Rejection only LOWERS peak
# memory; it refuses only meshes that exceed the render budget anyway.
const MESH_TRIANGLE_BUDGET: int = 2_000_000
const MESH_TRIANGLE_HARD_CAP: int = 12_000_000
const MESH_GLB_BYTE_HARD_CAP: int = 256 * 1024 * 1024

func _log_event(type: String, summary: String) -> void:
	_events.append({"type": type, "summary": summary, "at": Time.get_datetime_string_from_system(true)})

func _ready() -> void:
	var request_path := OS.get_environment("SOLOMON_REQUEST")
	var out_dir := OS.get_environment("SOLOMON_OUT")
	var run_id := OS.get_environment("SOLOMON_RUN_ID")
	if run_id == "":
		run_id = "run-unknown"
	if request_path == "" or out_dir == "":
		_fail(out_dir, run_id, {}, ["SOLOMON_REQUEST and SOLOMON_OUT environment variables are required"])
		return
	if not FileAccess.file_exists(request_path):
		_fail(out_dir, run_id, {}, ["request file not found: " + request_path])
		return
	var text := FileAccess.get_file_as_string(request_path)
	var req = JSON.parse_string(text)
	if typeof(req) != TYPE_DICTIONARY:
		_fail(out_dir, run_id, {}, ["request is not a valid JSON object"])
		return
	var errors := ContractValidator.validate(req)
	if not errors.is_empty():
		_fail(out_dir, run_id, req, errors)
		return
	_log_event("twin_render_validated", "Render request validated against contract %s" % str(req.get("schemaVersion")))

	var started_at := Time.get_datetime_string_from_system(true)
	var t0 := Time.get_ticks_msec()
	var authority := str(req.get("authority", "DERIVED_VISUALIZATION"))

	# If the request carries a grounded render plan (source/claim/unknown/
	# contradiction/proof nodes + support/contradiction edges), render the native
	# grounded evidence graph. Otherwise render the legacy source/anchor workspace.
	var meta: Dictionary = req.get("metadata", {})
	var grounded_nodes: Array = meta.get("groundedNodes", [])
	var spatial_objects: Array = meta.get("spatialObjects", [])
	if spatial_objects.size() > 0:
		_build_spatial_scene(req)
		_log_event("spatial_scene_rendered", "Native spatial twin scene constructed (%d objects)" % spatial_objects.size())
	elif grounded_nodes.size() > 0:
		_build_grounded_graph(req)
		_log_event("grounded_graph_rendered", "Native grounded evidence graph constructed (%d nodes)" % grounded_nodes.size())
	else:
		_build_workspace(req)
		_log_event("twin_scene_loaded", "Evidence workspace scene constructed")
	await get_tree().process_frame
	await get_tree().process_frame

	var artifacts: Array = []
	var capture_plan: Dictionary = req.get("capturePlan", {})
	var captures: Array = capture_plan.get("captures", ["overview"])

	if captures.has("overview"):
		var ov_path := out_dir.path_join("overview.png")
		var img := get_viewport().get_texture().get_image()
		if img.save_png(ov_path) != OK:
			_fail(out_dir, run_id, req, ["overview capture failed"])
			return
		artifacts.append(_artifact_meta("overview_image", ov_path, "overview.png", authority, req, img, []))
		_log_event("render_capture_created", "overview.png captured")

	if captures.has("per_anchor"):
		for a in req.get("evidenceAnchors", []):
			var aid := str(a.get("anchorId", ""))
			_set_focus(aid)
			await get_tree().process_frame
			await get_tree().process_frame
			var fname := "anchor_%s.png" % _safe_name(aid)
			var fpath := out_dir.path_join(fname)
			var fimg := get_viewport().get_texture().get_image()
			if fimg.save_png(fpath) != OK:
				_fail(out_dir, run_id, req, ["anchor capture failed for " + aid])
				return
			artifacts.append(_artifact_meta("anchor_focus_image", fpath, fname, authority, req, fimg, [aid]))
			_log_event("evidence_region_highlighted", "anchor %s focus captured" % aid)
		_set_focus("")

	# Assembled-scene .glb export — the Godot->Blender leg of the render round-trip.
	# Requested via metadata.exportAssembledGlb; the exported .glb is added as a
	# verifiable artifact (the governed adapter re-checks its sha256 + size on disk).
	var export_meta: Dictionary = req.get("metadata", {})
	if bool(export_meta.get("exportAssembledGlb", false)):
		var glb_name := str(export_meta.get("assembledGlbFilename", "assembled.glb"))
		if not glb_name.ends_with(".glb") or not glb_name.is_valid_filename():
			glb_name = "assembled.glb"
		var exported := _export_assembled_glb(out_dir, glb_name)
		if bool(exported.get("ok", false)):
			artifacts.append({
				"artifactId": "assembled-scene-glb",
				"artifactType": "assembled_scene_glb",
				"filename": str(exported.get("filename", glb_name)),
				"mimeType": "model/gltf-binary",
				"byteSize": int(exported.get("byteSize", 0)),
				"sha256": str(exported.get("sha256", "")),
				"authority": _result_authority(authority),
				"sceneVersion": int(req.get("twinVersion", 0)),
				"engineVersion": _engine_version(),
				"anchorRefs": [],
				"captureParameters": {"importedMeshCount": _imported_mesh_count, "requestedMeshCount": _requested_mesh_count, "failedMeshImports": _failed_mesh_imports.size()}
			})
			_log_event("assembled_glb_exported", "%s (%d bytes, %d imported meshes)" % [str(exported.get("filename", glb_name)), int(exported.get("byteSize", 0)), _imported_mesh_count])
		else:
			_log_event("assembled_glb_export_failed", str(exported.get("reason", "unknown")))

	var completed_at := Time.get_datetime_string_from_system(true)
	var duration := Time.get_ticks_msec() - t0
	var vp := get_viewport_rect().size
	var config_str := "res=%dx%d;engine=%s;template=%s" % [int(vp.x), int(vp.y), _engine_version(), str(req.get("sceneTemplate"))]
	var scene_str := JSON.stringify({"objects": req.get("objects"), "anchors": req.get("evidenceAnchors"), "authority": authority})

	# A requested baked-mesh import that FAILED (silent primitive placeholder drawn)
	# degrades the render and is surfaced as a degraded capability + error. It is
	# NEVER reported as a clean COMPLETED — that was the fake-pass this fixes.
	var render_status := "COMPLETED"
	var degraded_caps: Array = []
	var render_errors: Array = []
	if _failed_mesh_imports.size() > 0:
		render_status = "DEGRADED"
		for fid in _failed_mesh_imports:
			degraded_caps.append("mesh_import_failed:%s" % str(fid))
			render_errors.append("Baked mesh import failed for object %s; a placeholder primitive was drawn instead of the baked geometry." % str(fid))

	var manifest := {
		"schemaVersion": "1.0.0",
		"requestId": str(req.get("requestId")),
		"runId": run_id,
		"missionId": str(req.get("missionId")),
		"projectTwinId": str(req.get("projectTwinId")),
		"twinVersion": int(req.get("twinVersion", 0)),
		"status": render_status,
		"authority": _result_authority(authority),
		"engine": {"name": "Godot", "version": _engine_version()},
		"startedAt": started_at,
		"completedAt": completed_at,
		"durationMs": duration,
		"inputHash": FileAccess.get_sha256(request_path),
		"sceneHash": scene_str.sha256_text(),
		"configurationHash": config_str.sha256_text(),
		"simulationSeed": null,
		"artifacts": artifacts,
		"events": _events,
		"warnings": [],
		"errors": render_errors,
		"degradedCapabilities": degraded_caps,
		"proof": {"providerTokenRequired": false, "networkAccess": "DENIED", "renderedBy": "godot-solomon-twin-renderer"}
	}
	_write_json(out_dir.path_join("result.json"), manifest)
	print("SOLOMON_GODOT_RENDER_OK runId=%s artifacts=%d" % [run_id, artifacts.size()])
	get_tree().quit(0)

func _engine_version() -> String:
	var info := Engine.get_version_info()
	return str(info.get("string", "%d.%d" % [info.get("major", 0), info.get("minor", 0)]))

func _result_authority(authority: String) -> String:
	if authority == "SIMULATED":
		return "SIMULATED"
	if authority == "RECONSTRUCTION":
		return "RECONSTRUCTION"
	return "DERIVED_VISUALIZATION"

func _safe_name(s: String) -> String:
	var out := ""
	for c in s:
		if (c >= "a" and c <= "z") or (c >= "A" and c <= "Z") or (c >= "0" and c <= "9") or c == "-" or c == "_":
			out += c
		else:
			out += "_"
	if out.is_empty():
		out = "anchor"
	return out.substr(0, 48)

func _artifact_meta(artifact_type: String, path: String, filename: String, authority: String, req: Dictionary, img: Image, anchor_refs: Array) -> Dictionary:
	var f := FileAccess.open(path, FileAccess.READ)
	var size := 0
	if f != null:
		size = f.get_length()
		f.close()
	return {
		"artifactId": "%s-%s" % [artifact_type, _safe_name(filename)],
		"artifactType": artifact_type,
		"filename": filename,
		"mimeType": "image/png",
		"byteSize": size,
		"sha256": FileAccess.get_sha256(path),
		"authority": _result_authority(authority),
		"sceneVersion": int(req.get("twinVersion", 0)),
		"engineVersion": _engine_version(),
		"width": img.get_width(),
		"height": img.get_height(),
		"redaction": str((req.get("governance", {}) as Dictionary).get("dataClassification", "INTERNAL")),
		"anchorRefs": anchor_refs,
		"captureParameters": {"deterministic": true, "template": str(req.get("sceneTemplate"))}
	}

func _write_json(path: String, data) -> void:
	var f := FileAccess.open(path, FileAccess.WRITE)
	if f != null:
		f.store_string(JSON.stringify(data, "  "))
		f.close()

func _fail(out_dir: String, run_id: String, req: Dictionary, errors: Array) -> void:
	push_error("Solomon Twin Renderer failed: " + str(errors))
	if out_dir != "":
		var manifest := {
			"schemaVersion": "1.0.0",
			"requestId": str(req.get("requestId", "unknown")),
			"runId": run_id,
			"missionId": str(req.get("missionId", "unknown")),
			"projectTwinId": str(req.get("projectTwinId", "unknown")),
			"twinVersion": int(req.get("twinVersion", 0)),
			"status": "FAILED",
			"authority": "FAILED",
			"engine": {"name": "Godot", "version": _engine_version()},
			"startedAt": Time.get_datetime_string_from_system(true),
			"completedAt": Time.get_datetime_string_from_system(true),
			"durationMs": 0,
			"inputHash": "0000000000000000000000000000000000000000000000000000000000000000",
			"sceneHash": "0000000000000000000000000000000000000000000000000000000000000000",
			"configurationHash": "0000000000000000000000000000000000000000000000000000000000000000",
			"artifacts": [],
			"events": _events,
			"warnings": [],
			"errors": errors,
			"degradedCapabilities": []
		}
		_write_json(out_dir.path_join("result.json"), manifest)
	print("SOLOMON_GODOT_RENDER_FAILED errors=%d" % errors.size())
	get_tree().quit(2)

# ---------------------------------------------------------------------------
# Evidence workspace scene construction (deterministic, absolute layout).
# ---------------------------------------------------------------------------

func _build_workspace(req: Dictionary) -> void:
	for c in get_children():
		c.queue_free()
	_anchor_cards.clear()

	var vp := get_viewport_rect().size
	var W := vp.x
	var H := vp.y
	var authority := str(req.get("authority", "DERIVED_VISUALIZATION"))

	_panel(Vector2(0, 0), Vector2(W, H), Color(0.06, 0.07, 0.11))

	# Header
	_panel(Vector2(0, 0), Vector2(W, 92), Color(0.10, 0.12, 0.18))
	_label("SOLOMON TWIN RENDERER", 22, Color(0.92, 0.94, 0.98), Vector2(24, 16), Vector2(W - 340, 32), false)
	_label("Mission %s   ·   Project Twin %s   ·   Twin v%d" % [str(req.get("missionId")), str(req.get("projectTwinId")), int(req.get("twinVersion", 0))], 13, Color(0.62, 0.68, 0.78), Vector2(24, 52), Vector2(W - 340, 24), false)
	_authority_badge(authority, Vector2(W - 300, 26), Vector2(276, 40))

	var content_top := 108.0
	var footer_h := 76.0
	var content_h := H - content_top - footer_h
	var gap := 20.0
	var col_w := (W - gap * 3.0) / 2.0

	# Left column — source objects
	_label("SOURCE OBJECTS", 13, Color(0.55, 0.62, 0.72), Vector2(gap, content_top - 4), Vector2(col_w, 20), false)
	var oy := content_top + 22.0
	var objects: Array = req.get("objects", [])
	for i in objects.size():
		var card_h := 96.0
		if oy + card_h > content_top + content_h:
			break
		_source_card(objects[i], Vector2(gap, oy), Vector2(col_w, card_h))
		oy += card_h + 12.0

	# Right column — evidence anchors
	var rx := gap * 2.0 + col_w
	_label("EVIDENCE ANCHORS", 13, Color(0.55, 0.62, 0.72), Vector2(rx, content_top - 4), Vector2(col_w, 20), false)
	var ay := content_top + 22.0
	var anchors: Array = req.get("evidenceAnchors", [])
	for i in anchors.size():
		var ah := 92.0
		if ay + ah > content_top + content_h:
			break
		_anchor_card(anchors[i], Vector2(rx, ay), Vector2(col_w, ah))
		ay += ah + 10.0

	# Footer disclaimer
	_panel(Vector2(0, H - footer_h), Vector2(W, footer_h), Color(0.09, 0.10, 0.15))
	if AuthorityLib.requires_disclaimer(authority):
		_label(AuthorityLib.disclaimer_for(authority), 13, AuthorityLib.color_for(authority), Vector2(24, H - footer_h + 12), Vector2(W - 380, 40), true)
	_label("Godot %s   ·   %s   ·   %d objects / %d anchors" % [_engine_version(), Time.get_datetime_string_from_system(true), objects.size(), anchors.size()], 11, Color(0.5, 0.55, 0.64), Vector2(W - 360, H - footer_h + 44), Vector2(340, 20), false)

	# Focus overlay (hidden until a per-anchor capture)
	_focus_overlay = Panel.new()
	_focus_overlay.visible = false
	_style_border(_focus_overlay, Color(0.98, 0.82, 0.30), 3)
	add_child(_focus_overlay)

# ---------------------------------------------------------------------------
# Spatial Digital Twin — real Godot 3D viewport driven by compact Solomon/DimOS
# scene objects. Geometry is generic and derived; it never claims a scan/reality.
# ---------------------------------------------------------------------------

func _build_spatial_scene(req: Dictionary) -> void:
	for c in get_children():
		c.queue_free()
	var vp_size := get_viewport_rect().size
	_panel(Vector2(0, 0), vp_size, Color(0.018, 0.028, 0.045))
	_panel(Vector2(0, 0), Vector2(vp_size.x, 78), Color(0.035, 0.075, 0.105))
	var meta: Dictionary = req.get("metadata", {})
	var objects: Array = meta.get("spatialObjects", [])
	_label("SOLOMON SPATIAL DIGITAL TWIN", 22, Color(0.77, 0.96, 1.0), Vector2(24, 12), Vector2(vp_size.x - 360, 30), false)
	_label("%s   ·   %d live scene objects   ·   derived visualization" % [str(meta.get("environmentId", req.get("projectTwinId", "scene"))), objects.size()], 12, Color(0.50, 0.72, 0.80), Vector2(24, 46), Vector2(vp_size.x - 360, 20), false)

	var container := SubViewportContainer.new()
	container.position = Vector2(0, 78)
	container.size = Vector2(vp_size.x, vp_size.y - 118)
	container.stretch = true
	add_child(container)
	var sub := SubViewport.new()
	sub.size = Vector2i(int(vp_size.x), int(vp_size.y - 118))
	sub.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	sub.transparent_bg = false
	container.add_child(sub)
	var world := Node3D.new()
	world.name = "SolomonAssembledScene"
	sub.add_child(world)
	_spatial_world = world

	var env := WorldEnvironment.new()
	var environment := Environment.new()
	environment.background_mode = Environment.BG_COLOR
	environment.background_color = Color(0.018, 0.028, 0.045)
	environment.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	environment.ambient_light_color = Color(0.35, 0.52, 0.62)
	environment.ambient_light_energy = 0.72
	env.environment = environment
	world.add_child(env)
	var light := DirectionalLight3D.new()
	light.rotation_degrees = Vector3(-58, -28, 0)
	light.light_energy = 1.4
	light.shadow_enabled = true
	world.add_child(light)

	var ground := MeshInstance3D.new()
	var plane := PlaneMesh.new()
	plane.size = Vector2(80, 80)
	ground.mesh = plane
	var ground_mat := StandardMaterial3D.new()
	ground_mat.albedo_color = Color(0.035, 0.085, 0.10)
	ground_mat.metallic = 0.35
	ground_mat.roughness = 0.82
	ground.material_override = ground_mat
	world.add_child(ground)

	var center := Vector3.ZERO
	for raw in objects:
		var obj: Dictionary = raw
		var p: Dictionary = obj.get("position", {})
		center += Vector3(float(p.get("x", 0.0)), float(p.get("y", 0.0)), float(p.get("z", 0.0)))
	if objects.size() > 0:
		center /= float(objects.size())
	for raw in objects:
		_spatial_object(world, raw)

	var camera := Camera3D.new()
	camera.position = center + Vector3(12, 11, 15)
	camera.look_at(center, Vector3.UP)
	camera.fov = 55.0
	world.add_child(camera)
	var footer_y := vp_size.y - 40
	_panel(Vector2(0, footer_y), Vector2(vp_size.x, 40), Color(0.025, 0.045, 0.065))
	_label("Godot %s · Solomon/DimOS compact scene graph · render authority: DERIVED VISUALIZATION" % _engine_version(), 11, Color(0.45, 0.72, 0.78), Vector2(24, footer_y + 10), Vector2(vp_size.x - 48, 20), false)

func _spatial_object(world: Node3D, raw: Dictionary) -> void:
	var p: Dictionary = raw.get("position", {})
	var style: Dictionary = raw.get("style", {})
	var kind := str(raw.get("kind", "object")).to_lower()
	# BLENDER<->GODOT ROUND-TRIP — when the object carries a Solomon-produced baked
	# .glb, import it into the LIVE world instead of a primitive. On failure we draw a
	# VISIBLE placeholder primitive so the scene isn't empty, but the failure is
	# recorded and turns the whole render DEGRADED — it is NEVER a silent success.
	var mesh_glb_path := str(raw.get("meshGlbPath", ""))
	if mesh_glb_path != "":
		_requested_mesh_count += 1
		if _import_mesh_glb(world, raw, mesh_glb_path):
			return
		# Import failed: record it (a matching mesh_import_failed event carries the
		# reason). The placeholder below is drawn only so the failure is visible.
		_failed_mesh_imports.append(str(raw.get("objectId", "object")))
	var mesh_instance := MeshInstance3D.new()
	if "sphere" in kind or "orb" in kind or "planet" in kind:
		var sphere := SphereMesh.new()
		sphere.radius = 0.65
		sphere.height = 1.3
		mesh_instance.mesh = sphere
	else:
		var box := BoxMesh.new()
		box.size = Vector3(1.4, 1.4 if not ("building" in kind) else 3.2, 1.4)
		mesh_instance.mesh = box
	mesh_instance.position = Vector3(float(p.get("x", 0.0)), max(0.7, float(p.get("y", 0.0)) + 0.7), float(p.get("z", 0.0)))
	# clamp() returns Variant in Godot 4.7, so := would infer Variant and the
	# project treats that warning as an error. Type it explicitly.
	var scale_value: float = clamp(float(style.get("scale", 1.0)), 0.1, 20.0)
	mesh_instance.scale = Vector3.ONE * scale_value
	var material := StandardMaterial3D.new()
	material.albedo_color = Color.from_string(str(style.get("accent", "#3fe6ff")), Color(0.25, 0.9, 1.0))
	material.metallic = 0.7 if str(style.get("material", "")).contains("metal") else 0.18
	material.roughness = 0.28 if bool(style.get("emissive", false)) else 0.58
	if bool(style.get("emissive", false)):
		material.emission_enabled = true
		material.emission = material.albedo_color
		material.emission_energy_multiplier = 1.8
	mesh_instance.material_override = material
	world.add_child(mesh_instance)
	var label := Label3D.new()
	label.text = str(raw.get("label", raw.get("objectId", "object")))
	label.position = mesh_instance.position + Vector3(0, 1.4 * scale_value, 0)
	label.font_size = 28
	label.modulate = Color(0.8, 0.95, 1.0)
	label.billboard = BaseMaterial3D.BILLBOARD_ENABLED
	world.add_child(label)

# Import a Solomon-produced baked .glb into the live world. Returns true only when
# the glTF was actually parsed and a scene was instanced; false makes the caller
# fall back to a primitive. Fails closed and logs — never renders a broken import
# as an empty success.
func _import_mesh_glb(world: Node3D, raw: Dictionary, path: String) -> bool:
	if not FileAccess.file_exists(path):
		_log_event("mesh_import_failed", "baked glb not found: %s" % path)
		return false
	# Byte ceiling BEFORE parsing — reject an over-budget file without ever loading
	# its geometry into memory (the real peak-memory win).
	var probe := FileAccess.open(path, FileAccess.READ)
	if probe != null:
		var bytes := probe.get_length()
		probe.close()
		if bytes > MESH_GLB_BYTE_HARD_CAP:
			_log_event("mesh_import_failed", "baked glb %d bytes exceeds hard cap %d; over the 8GB render budget: %s" % [bytes, MESH_GLB_BYTE_HARD_CAP, path])
			return false
	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	var err := doc.append_from_file(path, state)
	if err != OK:
		_log_event("mesh_import_failed", "append_from_file failed (err %d) for %s" % [err, path])
		return false
	var scene_root := doc.generate_scene(state)
	if scene_root == null:
		_log_event("mesh_import_failed", "generate_scene returned null for %s" % path)
		return false
	# Triangle ceiling AFTER parse — an over-budget mesh is freed and rejected (a
	# placeholder is drawn, the render is marked DEGRADED) rather than added to the
	# live world where shadows + materials would render it every frame.
	var tri_count := _mesh_triangle_count(scene_root)
	if tri_count > MESH_TRIANGLE_HARD_CAP:
		_log_event("mesh_import_failed", "baked glb %d triangles exceeds hard cap %d; decimation cannot bring it within the render budget: %s" % [tri_count, MESH_TRIANGLE_HARD_CAP, path])
		scene_root.queue_free()
		return false
	if tri_count > MESH_TRIANGLE_BUDGET:
		_log_event("mesh_import_failed", "baked glb %d triangles exceeds budget %d; a decimated LOD is required before import: %s" % [tri_count, MESH_TRIANGLE_BUDGET, path])
		scene_root.queue_free()
		return false
	scene_root.name = str(raw.get("objectId", "imported_mesh"))
	if scene_root is Node3D:
		var node3d := scene_root as Node3D
		var p: Dictionary = raw.get("position", {})
		node3d.position = Vector3(float(p.get("x", 0.0)), max(0.0, float(p.get("y", 0.0))), float(p.get("z", 0.0)))
		var style: Dictionary = raw.get("style", {})
		var scale_value: float = clamp(float(style.get("scale", 1.0)), 0.1, 20.0)
		node3d.scale = Vector3.ONE * scale_value
	# Interactivity/identity metadata Godot owns, preserved so a later export + the
	# mesh-recombine step can match this node back to its re-baked material.
	scene_root.set_meta("solomon_object_id", str(raw.get("objectId", "")))
	scene_root.set_meta("solomon_label", str(raw.get("label", raw.get("objectId", ""))))
	world.add_child(scene_root)
	_imported_mesh_count += 1
	_log_event("mesh_import_ok", "imported baked glb for %s (%d triangles)" % [str(raw.get("objectId", "object")), tri_count])
	return true

# Cheap triangle count over an imported scene — reads only surface array lengths
# (no geometry copy), so counting an over-budget mesh does not itself allocate the
# geometry. Recurses through the imported node tree.
func _mesh_triangle_count(node: Node) -> int:
	var total := 0
	if node is MeshInstance3D:
		var m: Mesh = (node as MeshInstance3D).mesh
		if m is ArrayMesh:
			var am := m as ArrayMesh
			for s in range(am.get_surface_count()):
				var idx := am.surface_get_array_index_len(s)
				var vtx := am.surface_get_array_len(s)
				total += int((idx if idx > 0 else vtx) / 3)
	for child in node.get_children():
		total += _mesh_triangle_count(child)
	return total

# Export the assembled 3D world to a binary glTF so Blender can re-bake it. This is
# the Godot->Blender leg of the round-trip. Returns a small descriptor the caller
# turns into a verifiable artifact entry, or {ok=false, reason} on any failure.
func _export_assembled_glb(out_dir: String, filename: String) -> Dictionary:
	if _spatial_world == null:
		return {"ok": false, "reason": "no assembled 3D world to export"}
	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	var err := doc.append_from_scene(_spatial_world, state)
	if err != OK:
		return {"ok": false, "reason": "append_from_scene failed (err %d)" % err}
	var path := out_dir.path_join(filename)
	err = doc.write_to_filesystem(state, path)
	if err != OK:
		return {"ok": false, "reason": "write_to_filesystem failed (err %d)" % err}
	if not FileAccess.file_exists(path):
		return {"ok": false, "reason": "export reported success but produced no file"}
	var f := FileAccess.open(path, FileAccess.READ)
	var size := 0
	if f != null:
		size = f.get_length()
		f.close()
	return {"ok": true, "filename": filename, "path": path, "sha256": FileAccess.get_sha256(path), "byteSize": size}

func _source_card(obj: Dictionary, pos: Vector2, sz: Vector2) -> void:
	_panel(pos, sz, Color(0.12, 0.14, 0.20))
	var auth := str(obj.get("authority", "DERIVED_VISUALIZATION"))
	_label(str(obj.get("label", "(untitled)")), 15, Color(0.92, 0.94, 0.98), pos + Vector2(14, 10), Vector2(sz.x - 150, 24), false)
	_label(str(obj.get("twinType", "")), 11, Color(0.58, 0.64, 0.74), pos + Vector2(14, 34), Vector2(sz.x - 150, 18), false)
	var conf := float(obj.get("confidence", -1.0))
	if conf >= 0.0:
		_label("confidence %d%%" % int(round(conf * 100.0)), 11, Color(0.62, 0.72, 0.86), pos + Vector2(14, 54), Vector2(180, 18), false)
	var conflict := str(obj.get("conflictState", "none"))
	if conflict == "conflicts" or conflict == "mixed":
		_label("⚠ conflict", 11, Color(0.86, 0.36, 0.36), pos + Vector2(180, 54), Vector2(120, 18), false)
	var missing: Array = obj.get("missingInformation", [])
	if missing.size() > 0:
		_label("missing: %s" % str(missing[0]), 11, Color(0.86, 0.62, 0.30), pos + Vector2(14, 72), Vector2(sz.x - 150, 18), false)
	_authority_badge(auth, pos + Vector2(sz.x - 132, 12), Vector2(120, 26))

func _anchor_card(a: Dictionary, pos: Vector2, sz: Vector2) -> void:
	_panel(pos, sz, Color(0.11, 0.13, 0.19))
	var support := str(a.get("supportOrConflict", "neutral"))
	# support/conflict color stripe
	_panel(pos, Vector2(6, sz.y), AuthorityLib.support_color(support))
	_label(str(a.get("regionType", "")) + ("  · REDACTED" if a.get("redacted", false) else ""), 11, Color(0.58, 0.64, 0.74), pos + Vector2(18, 8), Vector2(sz.x - 150, 18), false)
	var excerpt := str(a.get("excerpt", ""))
	if a.get("redacted", false):
		excerpt = "[redacted evidence excerpt]"
	_label(excerpt, 13, Color(0.90, 0.92, 0.96), pos + Vector2(18, 28), Vector2(sz.x - 150, 40), true)
	var conf := float(a.get("confidence", -1.0))
	if conf >= 0.0:
		_label("%s · %d%%" % [support, int(round(conf * 100.0))], 11, AuthorityLib.support_color(support), pos + Vector2(18, sz.y - 22), Vector2(200, 18), false)
	_authority_badge(str(a.get("authority", "DERIVED_VISUALIZATION")), pos + Vector2(sz.x - 132, 10), Vector2(120, 24))
	_anchor_cards[str(a.get("anchorId", ""))] = {"pos": pos, "sz": sz}

func _set_focus(anchor_id: String) -> void:
	if _focus_overlay == null:
		return
	if anchor_id == "" or not _anchor_cards.has(anchor_id):
		_focus_overlay.visible = false
		return
	var card = _anchor_cards[anchor_id]
	_focus_overlay.position = card["pos"] - Vector2(3, 3)
	_focus_overlay.size = card["sz"] + Vector2(6, 6)
	_focus_overlay.visible = true

# --- primitive builders ----------------------------------------------------

func _panel(pos: Vector2, sz: Vector2, color: Color) -> ColorRect:
	var r := ColorRect.new()
	r.color = color
	r.position = pos
	r.size = sz
	add_child(r)
	return r

func _label(text: String, font_size: int, color: Color, pos: Vector2, sz: Vector2, wrap: bool) -> Label:
	var l := Label.new()
	l.text = text
	l.position = pos
	l.size = sz
	l.add_theme_font_size_override("font_size", font_size)
	l.add_theme_color_override("font_color", color)
	if wrap:
		l.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	l.clip_text = true
	add_child(l)
	return l

func _authority_badge(authority: String, pos: Vector2, sz: Vector2) -> void:
	var col := AuthorityLib.color_for(authority)
	_panel(pos, sz, Color(col.r, col.g, col.b, 0.24))
	_panel(pos, Vector2(4, sz.y), col)
	var l := _label(authority, 11, col, pos + Vector2(12, (sz.y - 16) / 2.0), Vector2(sz.x - 16, 18), false)
	l.horizontal_alignment = HORIZONTAL_ALIGNMENT_LEFT

func _style_border(panel: Panel, color: Color, width: int) -> void:
	var sb := StyleBoxFlat.new()
	sb.bg_color = Color(0, 0, 0, 0)
	sb.border_color = color
	sb.set_border_width_all(width)
	panel.add_theme_stylebox_override("panel", sb)

# ---------------------------------------------------------------------------
# Native grounded evidence graph (source/claim/unknown/contradiction/proof
# nodes + support/contradiction edges), rendered from a GENERIC typed factory —
# never hardcoded demo nodes. Godot renders validated commands only.
# ---------------------------------------------------------------------------

func _kind_color(kind: String) -> Color:
	match kind:
		"source": return Color(0.44, 0.72, 0.95)        # blue
		"claim": return Color(0.50, 0.95, 0.87)          # teal
		"unknown": return Color(0.94, 0.81, 0.54)        # amber
		"contradiction": return Color(0.95, 0.63, 0.60)  # red
		"proof": return Color(0.76, 0.72, 0.95)          # violet
		_: return Color(0.6, 0.66, 0.76)

# Truth treatment → border colour + tag text.
func _truth_style(state: String) -> Dictionary:
	match state:
		"supported": return {"color": Color(0.30, 0.85, 0.55), "tag": "SUPPORTED"}
		"disputed": return {"color": Color(0.92, 0.35, 0.35), "tag": "DISPUTED"}
		"unknown": return {"color": Color(0.86, 0.70, 0.32), "tag": "UNKNOWN"}
		"rejected": return {"color": Color(0.78, 0.28, 0.28), "tag": "REJECTED"}
		_: return {"color": Color(0.55, 0.62, 0.74), "tag": "PENDING"}

func _build_grounded_graph(req: Dictionary) -> void:
	for c in get_children():
		c.queue_free()
	_grounded_cards.clear()

	var vp := get_viewport_rect().size
	var W := vp.x
	var H := vp.y
	var reduced := OS.get_environment("SOLOMON_REDUCED_EFFECTS") == "1"
	var meta: Dictionary = req.get("metadata", {})
	var nodes: Array = meta.get("groundedNodes", [])
	var edges: Array = meta.get("groundedEdges", [])

	_panel(Vector2(0, 0), Vector2(W, H), Color(0.05, 0.06, 0.10))

	# Header
	_panel(Vector2(0, 0), Vector2(W, 84), Color(0.09, 0.11, 0.17))
	_label("SOLOMON EVIDENCE HOLOGRAM", 22, Color(0.92, 0.94, 0.98), Vector2(24, 14), Vector2(W - 360, 30), false)
	_label("Mission %s   ·   Response %s   ·   %d nodes / %d edges%s" % [str(req.get("missionId")), str(meta.get("responseId", "")), nodes.size(), edges.size(), ("   ·   REDUCED EFFECTS" if reduced else "")], 13, Color(0.62, 0.68, 0.78), Vector2(24, 50), Vector2(W - 360, 22), false)

	# Deterministic grid layout (generic; positions derived from index only).
	var top := 108.0
	var cols := 3
	var gap := 24.0
	var node_w := (W - gap * float(cols + 1)) / float(cols)
	var node_h := 104.0
	var row_gap := 34.0
	var centers := {}
	for i in nodes.size():
		var node: Dictionary = nodes[i]
		var col := i % cols
		var row := int(i / cols)
		var pos := Vector2(gap + float(col) * (node_w + gap), top + float(row) * (node_h + row_gap))
		var sz := Vector2(node_w, node_h)
		centers[str(node.get("objectId", ""))] = pos + sz * 0.5

	# Edges first (behind nodes) — support (green) / contradiction (red).
	for e in edges:
		var from_id := str(e.get("from", ""))
		var to_id := str(e.get("to", ""))
		if not centers.has(from_id) or not centers.has(to_id):
			continue
		var ekind := str(e.get("kind", "support"))
		var ecolor := Color(0.32, 0.80, 0.52) if ekind == "support" else Color(0.90, 0.36, 0.36)
		_edge_line(centers[from_id], centers[to_id], ecolor, ekind, reduced)

	# Nodes via the generic typed factory.
	for i in nodes.size():
		var node: Dictionary = nodes[i]
		var col := i % cols
		var row := int(i / cols)
		var pos := Vector2(gap + float(col) * (node_w + gap), top + float(row) * (node_h + row_gap))
		_grounded_node(node, pos, Vector2(node_w, node_h), reduced)

	# Footer disclaimer (holograms prove only what was rendered).
	_panel(Vector2(0, H - 40), Vector2(W, 40), Color(0.08, 0.09, 0.14))
	_label("Godot %s   ·   Derived visualization — evidence, not reality   ·   %s" % [_engine_version(), Time.get_datetime_string_from_system(true)], 11, Color(0.5, 0.55, 0.64), Vector2(24, H - 30), Vector2(W - 48, 20), false)

	# Focus overlay + optional narration focus from env (comma-separated ids).
	_focus_overlay = Panel.new()
	_focus_overlay.visible = false
	_style_border(_focus_overlay, Color(0.98, 0.82, 0.30), 3)
	add_child(_focus_overlay)
	var focus_ids := OS.get_environment("SOLOMON_FOCUS_NODE_IDS")
	if focus_ids != "":
		_set_node_focus(focus_ids.split(",", false)[0])

func _grounded_node(node: Dictionary, pos: Vector2, sz: Vector2, reduced: bool) -> void:
	var kind := str(node.get("kind", "source"))
	var truth := str(node.get("truthState", "pending"))
	var kc := _kind_color(kind)
	var ts := _truth_style(truth)

	# Body panel tinted by kind.
	_panel(pos, sz, Color(kc.r * 0.18 + 0.06, kc.g * 0.18 + 0.06, kc.b * 0.18 + 0.06))
	# Left kind stripe.
	_panel(pos, Vector2(6, sz.y), kc)
	# Truth-treatment border (skipped in reduced-effects for a flat look).
	if not reduced:
		var border := Panel.new()
		_style_border(border, ts["color"], 2)
		border.position = pos
		border.size = sz
		add_child(border)

	# Kind tag + truth tag.
	_label(kind.to_upper(), 11, kc, pos + Vector2(16, 10), Vector2(sz.x - 120, 16), false)
	var truth_tag := _label(str(ts["tag"]), 10, ts["color"], pos + Vector2(sz.x - 108, 10), Vector2(96, 16), false)
	truth_tag.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	# Readable label (accessible).
	_label(str(node.get("label", "(untitled)")), 15, Color(0.92, 0.94, 0.98), pos + Vector2(16, 34), Vector2(sz.x - 28, 44), true)
	# Object id (provenance / accessible identity).
	_label(str(node.get("objectId", "")), 10, Color(0.52, 0.58, 0.68), pos + Vector2(16, sz.y - 22), Vector2(sz.x - 28, 16), false)

	_grounded_cards[str(node.get("objectId", ""))] = {"pos": pos, "sz": sz, "center": pos + sz * 0.5}

func _edge_line(a: Vector2, b: Vector2, color: Color, kind: String, reduced: bool) -> void:
	var line := Line2D.new()
	line.add_point(a)
	line.add_point(b)
	line.width = 2.0 if reduced else 3.0
	line.default_color = Color(color.r, color.g, color.b, 0.55 if reduced else 0.85)
	# Contradiction edges are drawn dashed-look via a thinner overlay; support solid.
	add_child(line)
	if kind == "contradiction" and not reduced:
		var mid := (a + b) * 0.5
		_label("✕", 14, color, mid - Vector2(6, 10), Vector2(16, 16), false)

func _set_node_focus(node_id: String) -> void:
	if _focus_overlay == null:
		return
	if node_id == "" or not _grounded_cards.has(node_id):
		_focus_overlay.visible = false
		return
	var card = _grounded_cards[node_id]
	_focus_overlay.position = card["pos"] - Vector2(3, 3)
	_focus_overlay.size = card["sz"] + Vector2(6, 6)
	_focus_overlay.visible = true
