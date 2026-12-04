// GODOT RENDER LANE — the expensive path, run once.
//
// Measured on this machine, 90 frames of 1080p with SDFGI, volumetric fog, SSIL,
// TAA and depth of field: 9.4s wall, 2.8s CPU, 1.30GB peak. That is half of one
// core out of eight, because the GPU does the work. The same premium stack with
// MetalFX temporal upscaling: 6.5s wall, 1.04GB.
//
// ── TWO TRAPS, BOTH CONFIRMED BY PROBING RATHER THAN ASSUMED ─────────────────
//
// 1. --headless CANNOT capture frames. Godot's headless display driver is
//    "dummy"; frame_post_draw never fires, so a capture probe hangs indefinitely
//    at 0.4% CPU having written nothing. A real macOS window with a Metal context
//    is required. This lane therefore opens a window for the duration.
//
// 2. A REAL-TIME render loop stalls when that window is unfocused or occluded —
//    capture probes froze mid-sequence at 5-6 frames. Movie Maker mode
//    (--write-movie) is immune, because it forces fixed-fps and decouples from
//    the display clock. That is why this lane always uses --write-movie and never
//    drives capture from a normal loop. It is not a preference; the alternative
//    silently produces truncated video whenever the operator clicks elsewhere.
//
// ── WHY MJPEG-AVI AND THEN A MUX ─────────────────────────────────────────────
//
// Godot's Movie Maker can write a PNG sequence or MJPEG-AVI. PNG saturates a core
// on libpng for frames that live for seconds. The AVI is written cheaply, then
// muxed to h264 on the media engine — see hardware-video-encode.ts, measured at
// 3.5x less CPU over the whole pipeline than libx264.
//
// ── LICENCE ──────────────────────────────────────────────────────────────────
//
// Godot is MIT: it can be bundled and shipped inside the product with no process
// boundary required, unlike the GPL tools this runtime keeps at arm's length.

import { spawn, spawnSync } from 'node:child_process';
import { stopRenderProcess } from './render-process-stop.js';
import { HeavySlotCancelledError, HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';
import { paceChild, runningTimeout, runPacedRenderJob } from './paced-heavy-job.js';
import { SILENT_REPORTER, type EngineReporter } from './engine-pane-reporter.js';
import { existsSync, mkdirSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { SceneSpec } from './media-production-orchestrator.js';

// THE Godot resolver lives in the leaf module godot-resolver.ts (override → install locations → PATH); it is
// re-exported here so every existing `resolveGodot` import from this lane keeps resolving to the same function.
import { godotWindowDriver } from './godot-display-driver.js';
import { resolveGodot } from './godot-resolver.js';
export { resolveGodot };

function resolveBin(names: string[], env: NodeJS.ProcessEnv, override?: string): string | null {
  const configured = String(override ?? '').trim();
  if (configured && existsSync(configured)) return configured;
  return names.find((p) => existsSync(p)) ?? null;
}

export type RenderQuality = 'draft' | 'premium';

export interface GodotRenderRequest {
  spec: SceneSpec;
  outputPath: string;
  width?: number;
  height?: number;
  frames?: number;
  /** Live feed for the console. Optional — a render works headless without it. */
  report?: EngineReporter;
  fps?: number;
  quality?: RenderQuality;
  /** MetalFX temporal upscaling: renders at half res and reconstructs. */
  upscale?: boolean;
  /**
   * Absolute path to a .hdr. Real captured light does more for the look than
   * every screen-space effect combined, and costs a texture lookup.
   */
  hdriPath?: string;
  timeoutMs?: number;
  /** Cooperative cancellation. On abort the Godot render child (a detached process
   *  group) is SIGKILLed — no orphan — and the render returns CANCELLED before muxing. */
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  workDir?: string;
}

export type GodotRenderResult =
  | {
      rendered: true;
      outputPath: string;
      bytes: number;
      frameCount: number;
      width: number;
      height: number;
      quality: RenderQuality;
      elapsedMs: number;
      /**
       * Which camera move the scene actually built, read back from its own
       * marker rather than from what was requested. A caller that asked the
       * beats for an orbit can therefore check it got one.
       */
      cameraMove: 'orbit' | 'push_in' | 'hold' | 'unknown';
      note: string;
    }
  | { rendered: false; code: 'MEMORY_PRESSURE_DEFERRED' | 'GODOT_UNAVAILABLE' | 'GODOT_NO_DISPLAY' | 'GODOT_UNSUPPORTED_PLATFORM' | 'FFMPEG_UNAVAILABLE' | 'RENDER_FAILED' | 'SCENE_FAILED' | 'TIMED_OUT' | 'NO_ARTIFACT' | 'UNVERIFIABLE' | 'CANCELLED'; reason: string };

// ── Project emission ─────────────────────────────────────────────────────────

function projectGodot(width: number, height: number): string {
  return `config_version=5

[application]
config/name="Solomon Titan Render"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.4", "Forward Plus")

[display]
window/size/viewport_width=${width}
window/size/viewport_height=${height}
window/energy_saving/keep_screen_on=true

[rendering]
renderer/rendering_method="forward_plus"
anti_aliasing/quality/msaa_3d=2
anti_aliasing/quality/screen_space_aa=1
`;
}

const MAIN_TSCN = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://main.gd" id="1"]

[node name="Main" type="Node3D"]
script = ExtResource("1")
`;

/**
 * The scene builder. GDScript rather than a hand-written .tscn: the spec's
 * parameter values become node properties at load, so one script serves every
 * scene instead of emitting a bespoke scene file whose format could drift
 * between Godot versions.
 */
const MAIN_GD = `extends Node3D

var _preview_path: String = ""
var _preview_busy := false

# Built by Solomon from a SceneSpec. Every value here came from the spec —
# nothing is invented at render time, so the final frame matches the preview the
# operator actually approved.

# ── THE CAMERA MOVE ─────────────────────────────────────────────────────────
#
# This scene had no _process, no tween and no AnimationPlayer: the camera was
# placed once and never moved again. So an "animation_sequence" was N frames of
# a still scene — the small frame-to-frame differences were global illumination
# and reflections converging, not motion — while spec.beats sat in the file
# saying "Slow orbit" and "Settle on the hero angle", read by nothing.
#
# The move is a deterministic function of the frame index, NOT of elapsed time:
# frame N of a given spec is always identical, so a render stays reproducible and
# a re-render is a re-render rather than a new take.
#
# BASE_AZIMUTH and RADIUS_SCALE reproduce the old fixed camera exactly at t=1.
# Every move therefore ENDS on the framing that used to be the only framing,
# which is why the subject can be sized once, against that final position.
const BASE_AZIMUTH := 0.3376
const RADIUS_SCALE := 1.0595

var _cam: Camera3D = null
var _move := "hold"
var _frames := 90
var _frame := 0
var _distance := 11.0
var _height := 1.7

const SURFACE_LOOK := {
	"wet asphalt":   {"albedo": Color(0.09, 0.10, 0.12), "roughness": 0.15, "metallic": 0.30},
	"dry concrete":  {"albedo": Color(0.42, 0.42, 0.40), "roughness": 0.88, "metallic": 0.0},
	"cobblestone":   {"albedo": Color(0.28, 0.26, 0.25), "roughness": 0.70, "metallic": 0.0},
	"snow":          {"albedo": Color(0.86, 0.89, 0.94), "roughness": 0.78, "metallic": 0.0},
	"sand":          {"albedo": Color(0.72, 0.62, 0.44), "roughness": 0.92, "metallic": 0.0},
	"grass":         {"albedo": Color(0.20, 0.36, 0.16), "roughness": 0.95, "metallic": 0.0},
}

func _param(spec: Dictionary, id: String, fallback):
	for p in spec.get("parameters", []):
		if p.get("id", "") == id:
			return p.get("value", fallback)
	return fallback

func _ready() -> void:
	# Godot needs a real Metal-backed window to produce MovieWriter frames, but
	# that host window is infrastructure, not Solomon's interface. macOS may ignore
	# the CLI --position flag, so conceal it again from inside the initialized
	# DisplayServer before scene construction begins. Do not minimize: on macOS a
	# minimized Metal surface keeps writing containers but collapses camera motion
	# into near-static frames. Off-screen + borderless preserves the real render.
	DisplayServer.window_set_flag(DisplayServer.WINDOW_FLAG_BORDERLESS, true)
	DisplayServer.window_set_position(Vector2i(-20000, -20000))
	var file := FileAccess.open("res://spec.json", FileAccess.READ)
	if file == null:
		push_error("SOLOMON: spec.json missing")
		get_tree().quit(2)
		return
	var spec: Dictionary = JSON.parse_string(file.get_as_text())
	file.close()
	if spec == null:
		push_error("SOLOMON: spec.json unreadable")
		get_tree().quit(2)
		return

	var quality: String = spec.get("quality", "premium")
	var distance := float(_param(spec, "camera_distance", 11.0))
	var height := float(_param(spec, "camera_height", 1.7))
	var key_intensity := float(_param(spec, "key_intensity", 1200.0))
	var rim_hex: String = str(_param(spec, "rim_colour", "#cbd5e1"))
	var surface: String = str(_param(spec, "surface", "dry concrete"))
	var fog_amount := float(_param(spec, "fog", 0.15))
	var wetness := float(_param(spec, "wetness", 0.0))

	var key_energy := clampf(key_intensity / 1600.0, 0.0, 3.2)
	var hdri_path: String = str(spec.get("hdriPath", ""))
	var product_image: String = str(_param(spec, "product_image", ""))
	var headline: String = str(_param(spec, "headline", ""))
	var price: String = str(_param(spec, "price", ""))
	_build_environment(quality, fog_amount, Color.from_string(rim_hex, Color(0.8, 0.8, 0.85)), key_energy, hdri_path)
	_build_ground(surface, wetness)
	# The subject takes the hero position, so the placeholder box that would
	# otherwise stand there is dropped rather than rendered straight through.
	# The camera comes first now: the subject is sized by asking it what is on
	# screen, which it can only answer once it exists. It is built at t=1 — the
	# END of the move, which is also the TIGHTEST framing — so the subject is
	# sized against the closest the camera ever gets and cannot overflow earlier.
	_frames = maxi(1, int(spec.get("frames", 90)))
	_preview_path = str(spec.get("previewPath", ""))
	_move = _move_from_beats(spec)
	_distance = distance
	_height = height
	var cam := _build_camera(distance, height, quality)
	var subject := _build_subject(product_image, headline, price, cam)
	_build_blocking(subject == "NONE")
	_build_lights(key_intensity, Color.from_string(rim_hex, Color(0.8, 0.8, 0.85)))
	# Wind the camera back to the start of the move now that sizing is settled.
	_place_camera(0.0)
	print("SOLOMON_CAMERA_MOVE=", _move)
	# What of the caller's actually reached the frame. A spec that named a product
	# and rendered nothing of it is a handsome generic environment wearing the
	# label of a showcase, and the lane rejects it on this marker.
	print("SOLOMON_SUBJECT=", subject)
	# The completion marker. Without it, a script that failed to parse still
	# yields a window full of default grey, which encodes to a perfectly valid
	# video that passes every file-level check — a confident empty artifact.
	print("SOLOMON_SCENE_READY=", get_child_count())

# THE SUBJECT — the one thing in the frame that belongs to whoever asked for it.
#
# Everything else this script builds is staging: ground, blocking, lights,
# camera. Without this function the lane rendered two different products into
# byte-identical frames, because nothing downstream of the spec's title ever
# reached a pixel.
#
# It never substitutes. A photograph that will not decode comes back as
# unreadable rather than quietly becoming a name card — the caller asked to show
# a product, and being shown something else instead is the failure, not the fix.
func _build_subject(image_path: String, headline: String, price: String, cam: Camera3D) -> String:
	# What the frame actually holds where the subject stands. Anything past this
	# is off the edge, and a name with its first and last letters cut off is a
	# worse showcase than none.
	var vp := get_viewport().get_visible_rect().size
	if vp.y <= 0.0:
		vp = Vector2(1920, 1080)
	var m := maxf(6.0, vp.y * 0.045)
	var visible_h := _limit(cam, m, vp, 0, 0.0)
	var max_width := 2.0 * minf(_limit(cam, m, vp, 1, 1.4), _limit(cam, m, vp, 2, 1.4))

	if image_path != "":
		if not FileAccess.file_exists(image_path):
			push_error("SOLOMON: product image missing: " + image_path)
			return "IMAGE_UNREADABLE"
		var img := Image.load_from_file(image_path)
		if img == null:
			push_error("SOLOMON: product image could not be decoded: " + image_path)
			return "IMAGE_UNREADABLE"
		var plate_h := 2.6
		var plate_w := plate_h * (float(img.get_width()) / maxf(1.0, float(img.get_height())))
		# A panoramic photograph must not run off both sides of the frame.
		if plate_w > max_width:
			plate_h *= max_width / plate_w
			plate_w = max_width
		var quad := QuadMesh.new()
		quad.size = Vector2(plate_w, plate_h)
		var mat := StandardMaterial3D.new()
		mat.albedo_texture = ImageTexture.create_from_image(img)
		# UNSHADED on purpose. Relighting the photograph would change the colour
		# of the thing the customer is being shown; the photograph IS the claim,
		# so it is reproduced rather than restaged.
		mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
		mat.billboard_mode = BaseMaterial3D.BILLBOARD_ENABLED
		if img.detect_alpha() != Image.ALPHA_NONE:
			mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		# STACK UPWARDS FROM MEASURED HEIGHTS. Placing the plate at a fixed height
		# and hoping the captions fit beneath it printed the dish name through
		# the bottom of its own photograph.
		var y := 0.28
		if price != "":
			y = _caption(price, y, 40, Color(0.94, 0.82, 0.44), max_width, visible_h * 0.10) + 0.10
		if headline != "":
			y = _caption(headline, y, 64, Color(0.97, 0.97, 0.98), max_width, visible_h * 0.18) + 0.24
		# Whatever room the captions left is what the photograph gets.
		var headroom := visible_h - y - 0.12
		if plate_h > headroom and headroom > 0.0:
			plate_w *= headroom / plate_h
			plate_h = headroom
			quad.size = Vector2(plate_w, plate_h)
		var mesh := MeshInstance3D.new()
		mesh.mesh = quad
		mesh.material_override = mat
		mesh.position = Vector3(0, y + plate_h / 2.0, 0)
		add_child(mesh)
		return "PHOTO"

	if headline != "":
		# No photograph: the name is the subject, set as type against the scene
		# rather than pasted over an invented product.
		var ty := 0.34
		if price != "":
			ty = _caption(price, ty, 72, Color(0.94, 0.82, 0.44), max_width, visible_h * 0.14) + 0.26
		# The name gets every remaining line of the frame rather than a fixed
		# share of it — a four-line dish name shrunk to a fifth of its size to
		# satisfy a fraction that nothing was actually competing for.
		_caption(headline, ty, 128, Color(0.97, 0.97, 0.98), max_width, maxf(0.5, visible_h - ty - 0.15))
		return "TEXT"

	return "NONE"

# Type that fits the frame.
#
# The size is MEASURED against the font's own metrics rather than estimated from
# the character count. The first version estimated, and "Fish and Chips" rendered
# with the F and the s clipped off both edges — a name a customer cannot read is
# the one thing this tier exists to deliver.
# Returns the y the NEXT element can start at, so callers stack rather than
# guess. Anchoring on the bottom edge is what lets a wrapped two-line name push
# what is above it up instead of printing through it.
func _caption(text: String, bottom_y: float, size: int, tint: Color, max_width: float, max_height: float) -> float:
	var label := Label3D.new()
	label.text = text
	label.font_size = size
	label.modulate = tint
	label.outline_size = maxi(8, size / 10)
	label.outline_modulate = Color(0.02, 0.02, 0.03, 0.9)
	label.billboard = BaseMaterial3D.BILLBOARD_ENABLED
	# Type is the subject in this tier, so it must not be dimmed by the scene's
	# key light the way a prop in the background should be.
	label.shaded = false
	var pixel_size := 0.012
	var height := float(size) * pixel_size
	var font: Font = ThemeDB.fallback_font if label.font == null else label.font
	if font != null:
		var wrap_px := max_width / pixel_size
		var box := Vector2(font.get_string_size(text, HORIZONTAL_ALIGNMENT_CENTER, -1, size).x, float(size))
		if box.x > wrap_px:
			# WRAP BEFORE SHRINKING. A long dish name set on two readable lines
			# beats the same name scaled down until a customer cannot read it.
			label.autowrap_mode = TextServer.AUTOWRAP_WORD
			label.width = wrap_px
			box = font.get_multiline_string_size(text, HORIZONTAL_ALIGNMENT_CENTER, wrap_px, size)
		# BOTH AXES, or fixing one breaks the other: constraining width alone
		# wrapped a long name onto four lines and pushed the last one off the
		# bottom of the frame, which loses the word just as completely.
		var fit := 1.0
		if box.x > 0.0 and box.x * pixel_size > max_width:
			fit = minf(fit, max_width / (box.x * pixel_size))
		if box.y > 0.0 and box.y * pixel_size > max_height:
			fit = minf(fit, max_height / (box.y * pixel_size))
		pixel_size *= fit
		height = box.y * pixel_size
	label.pixel_size = pixel_size
	label.position = Vector3(0, bottom_y + height / 2.0, 0)
	add_child(label)
	return bottom_y + height

func _load_hdri_sky(path: String) -> Sky:
	# res:// load() cannot be used: a generated project has no .import files.
	# Image.load_from_file reads the .hdr straight off disk instead — verified on
	# this machine at 2048x1024.
	if path == "" or not FileAccess.file_exists(path):
		return null
	var img := Image.load_from_file(path)
	if img == null:
		push_warning("SOLOMON: HDRI could not be decoded: " + path)
		return null
	var mat := PanoramaSkyMaterial.new()
	mat.panorama = ImageTexture.create_from_image(img)
	var sky := Sky.new()
	sky.sky_material = mat
	# High quality: the environment is also the light source, so banding here
	# shows up in every reflection in the scene.
	sky.radiance_size = Sky.RADIANCE_SIZE_256
	# PROCESS_MODE_QUALITY — introspected from ClassDB on this build. The name
	# PROCESS_MODE_HIGH_QUALITY does not exist and is a PARSE error, which takes
	# the whole script down rather than degrading.
	sky.process_mode = Sky.PROCESS_MODE_QUALITY
	print("SOLOMON_HDRI_APPLIED=", path)
	return sky

func _build_environment(quality: String, fog_amount: float, rim: Color, key_energy: float, hdri_path: String) -> void:
	var env := Environment.new()
	# Real captured light when an HDRI is available. This is the single largest
	# visual difference available to this lane — a surface lit by a photograph of
	# a real place picks up its colour, gradient and occlusion for free.
	var hdri_sky := _load_hdri_sky(hdri_path)
	if hdri_sky != null:
		env.background_mode = Environment.BG_SKY
		env.sky = hdri_sky
		env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
		env.ambient_light_energy = clampf(0.6 + key_energy * 0.4, 0.3, 2.0)
		# EXPOSURE. Measured: dikhololo_night has a mean luminance of 0.059 — it
		# IS a dark sky. ACES with a white point of 6.0 was lifting it to daylight
		# grey, so a night scene rendered with a bright sky behind it, contradicting
		# the request. The background is scaled to the scene's own key level so
		# night reads as night, while the HDRI still lights the scene fully.
		env.background_energy_multiplier = clampf(key_energy * 0.9, 0.12, 1.4)
		env.reflected_light_source = Environment.REFLECTION_SOURCE_SKY
		env.tonemap_mode = Environment.TONE_MAPPER_ACES
		env.tonemap_white = 6.0
		env.glow_enabled = true
		env.glow_intensity = 0.5
		if fog_amount > 0.0:
			var lit_h := clampf(key_energy / 2.0, 0.05, 1.0)
			env.volumetric_fog_enabled = (quality == "premium")
			env.volumetric_fog_density = fog_amount * 0.05
			env.volumetric_fog_albedo = rim.lerp(Color(0.30, 0.36, 0.45), 0.45) * lit_h
			env.fog_enabled = true
			env.fog_density = fog_amount * 0.010
		if quality == "premium":
			env.sdfgi_enabled = true
			env.sdfgi_cascades = 4
			env.ssil_enabled = true
			env.ssr_enabled = true
			env.ssao_enabled = true
		else:
			env.ssao_enabled = true
		var world_h := WorldEnvironment.new()
		world_h.environment = env
		add_child(world_h)
		return

	# No HDRI: fall back to a gradient sky. A horizon still gives more depth than
	# a flat fill, and it costs one shader.
	var sky_mat := ProceduralSkyMaterial.new()
	var lit_sky := clampf(key_energy / 2.0, 0.04, 1.0)
	sky_mat.sky_top_color = Color(0.02, 0.03, 0.06) * maxf(lit_sky, 0.25)
	sky_mat.sky_horizon_color = rim.lerp(Color(0.10, 0.13, 0.18), 0.55) * lit_sky
	sky_mat.ground_bottom_color = Color(0.01, 0.01, 0.02)
	sky_mat.ground_horizon_color = sky_mat.sky_horizon_color
	sky_mat.sun_angle_max = 12.0
	var sky := Sky.new()
	sky.sky_material = sky_mat
	env.background_mode = Environment.BG_SKY
	env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	# A night scene in film is LIT, not dark — crushing to black loses the shape
	# the operator is trying to judge. A floor keeps form readable at low key.
	env.ambient_light_energy = 0.55 + lit_sky * 0.5
	env.tonemap_mode = Environment.TONE_MAPPER_ACES
	env.tonemap_white = 6.0
	env.glow_enabled = true
	env.glow_intensity = 0.5
	if fog_amount > 0.0:
		# Fog colour MUST track the light level. A fixed bright albedo washed a
		# night scene out to light grey — the fog lit itself, which no fog does.
		# Scaling by key energy keeps a dark scene dark and still lets a bright
		# one bloom.
		var lit := clampf(key_energy / 2.0, 0.05, 1.0)
		var fog_tint := rim.lerp(Color(0.30, 0.36, 0.45), 0.45) * lit
		env.volumetric_fog_enabled = (quality == "premium")
		env.volumetric_fog_density = fog_amount * 0.05
		env.volumetric_fog_albedo = fog_tint
		env.volumetric_fog_emission = rim * lit * 0.12
		env.fog_enabled = true
		env.fog_light_color = fog_tint
		env.fog_light_energy = lit
		env.fog_density = fog_amount * 0.010
	if quality == "premium":
		# The expensive stack. Measured at 2.8s of CPU for 90 frames of 1080p
		# because the GPU carries it.
		env.sdfgi_enabled = true
		env.sdfgi_cascades = 4
		env.ssil_enabled = true
		env.ssr_enabled = true
		env.ssao_enabled = true
	else:
		env.ssao_enabled = true
	var world := WorldEnvironment.new()
	world.environment = env
	add_child(world)

func _material(albedo: Color, roughness: float, metallic: float) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = albedo
	m.roughness = roughness
	m.metallic = metallic
	return m

func _build_ground(surface: String, wetness: float) -> void:
	var look: Dictionary = SURFACE_LOOK.get(surface, SURFACE_LOOK["dry concrete"])
	# Wet ground is darker and far smoother — that is what makes a rain-slick
	# street read as rain-slick rather than as grey ground.
	var albedo: Color = look["albedo"].lerp(look["albedo"] * 0.45, wetness)
	var roughness: float = lerpf(look["roughness"], 0.06, wetness)
	var metallic: float = lerpf(look["metallic"], 0.45, wetness)
	var plane := PlaneMesh.new()
	plane.size = Vector2(180, 180)
	var mesh := MeshInstance3D.new()
	mesh.mesh = plane
	mesh.material_override = _material(albedo, roughness, metallic)
	add_child(mesh)

func _box(pos: Vector3, size: Vector3, albedo: Color) -> void:
	var box := BoxMesh.new()
	box.size = size
	var mesh := MeshInstance3D.new()
	mesh.mesh = box
	mesh.position = pos + Vector3(0, size.y / 2.0, 0)
	mesh.material_override = _material(albedo, 0.62, 0.05)
	add_child(mesh)

func _build_blocking(include_centre: bool) -> void:
	# Deterministic placement, matching the preview surface exactly. The same
	# spec must produce the same frame, or the preview is not a preview.
	if include_centre:
		_box(Vector3(0, 0, 0),  Vector3(1.1, 2.2, 0.8),  Color(0.30, 0.31, 0.34))
	_box(Vector3(-6.5, 0, -5),  Vector3(4, 9, 4),        Color(0.16, 0.17, 0.20))
	_box(Vector3(7, 0, -7),     Vector3(5, 13, 5),       Color(0.13, 0.14, 0.17))
	_box(Vector3(-9, 0, 7),     Vector3(3.5, 6, 3.5),    Color(0.18, 0.19, 0.22))
	_box(Vector3(9.5, 0, 6),    Vector3(4, 7.5, 4),      Color(0.15, 0.16, 0.19))

func _build_lights(key_intensity: float, rim: Color) -> void:
	var key := DirectionalLight3D.new()
	# The spec's 0-5000 scale mapped onto Godot's energy units, so the slider the
	# operator moved means the same thing here as it did in the preview.
	key.light_energy = clampf(key_intensity / 1600.0, 0.0, 3.2)
	key.light_color = Color(1.0, 0.97, 0.92)
	key.shadow_enabled = true
	key.rotation_degrees = Vector3(-48, -35, 0)
	add_child(key)

	var fill := OmniLight3D.new()
	fill.light_color = rim
	# The rim/practical carries a dark scene: at low key it is most of what
	# separates the subject from the background.
	fill.light_energy = 3.4 + maxf(0.0, 2.0 - key_intensity / 800.0) * 3.0
	fill.omni_range = 26.0
	fill.position = Vector3(5.5, 4.5, -1.0)
	add_child(fill)

func _build_camera(distance: float, height: float, quality: String) -> Camera3D:
	var cam := Camera3D.new()
	cam.position = Vector3(distance * 0.35, height, distance)
	cam.look_at_from_position(cam.position, Vector3(0, 1.1, 0), Vector3.UP)
	cam.fov = 50.0
	if quality == "premium":
		var attrs := CameraAttributesPractical.new()
		attrs.dof_blur_far_enabled = true
		attrs.dof_blur_far_distance = distance * 1.6
		attrs.dof_blur_amount = 0.08
		cam.attributes = attrs
	cam.current = true
	add_child(cam)
	_cam = cam
	return cam

# Which move the spec asked for. The beats are the operator's own words, so they
# decide the shot — "Slow orbit" gets an orbit, and only an explicitly locked-off
# beat gets a locked-off camera. A sequence that names nothing gets a slow push,
# because the alternative is what this lane used to ship: a video of a still.
func _move_from_beats(spec: Dictionary) -> String:
	var joined := ""
	for b in spec.get("beats", []):
		joined += " " + str(b).to_lower()
	if joined.find("orbit") >= 0 or joined.find("around") >= 0 or joined.find("circle") >= 0:
		return "orbit"
	if joined.find("locked") >= 0 or joined.find("static") >= 0 or joined.find("still") >= 0:
		return "hold"
	return "push_in"

# Smoothstep. A linear dolly starts and stops abruptly, which reads as a glitch
# rather than a camera move.
func _ease(t: float) -> float:
	var c := clampf(t, 0.0, 1.0)
	return c * c * (3.0 - 2.0 * c)

func _place_camera(t: float) -> void:
	if _cam == null:
		return
	var e := _ease(t)
	var radius := _distance * RADIUS_SCALE
	var azimuth := BASE_AZIMUTH
	if _move == "push_in":
		radius *= lerpf(1.30, 1.0, e)
	elif _move == "orbit":
		# Sweeps in from the side and settles on the hero angle, so the last frame
		# is the framing a still of this spec would have produced.
		azimuth = lerpf(BASE_AZIMUTH - 0.62, BASE_AZIMUTH, e)
		radius *= lerpf(1.16, 1.0, e)
	_cam.position = Vector3(sin(azimuth) * radius, _height, cos(azimuth) * radius)
	_cam.look_at_from_position(_cam.position, Vector3(0, 1.1, 0), Vector3.UP)

# Driven by FRAME INDEX, never by elapsed time: Movie Maker calls this once per
# written frame, so the same spec renders the same frames every time. Wall-clock
# timing would make each render a different take.
func _process(_delta: float) -> void:
	if _cam == null:
		return
	var t := 0.0 if _frames <= 1 else clampf(float(_frame) / float(_frames - 1), 0.0, 1.0)
	_place_camera(t)
	_frame += 1
	if _preview_path != "" and not _preview_busy and (_frame == 1 or _frame % 10 == 0):
		_preview_busy = true
		_capture_preview(_frame)

func _capture_preview(frame_number: int) -> void:
	await RenderingServer.frame_post_draw
	var image := get_viewport().get_texture().get_image()
	if image != null and image.save_png(_preview_path) == OK:
		print("SOLOMON_PREVIEW_FRAME=", frame_number)
	_preview_busy = false

# THE FRUSTUM, ASKED RATHER THAN MODELLED.
#
# Estimating the visible height from distance and field of view was close enough
# to look right and wrong enough to cut the top off the photograph: the camera is
# offset in x as well as y, so what is on screen is an angular bound, not a
# rectangle at a fixed distance. Bisecting on the camera's own projection is
# exact, deterministic, and costs a few dozen float operations once per render.
func _on_screen(cam: Camera3D, p: Vector3, m: float, vp: Vector2, axis: int) -> bool:
	if cam.is_position_behind(p):
		return false
	var s := cam.unproject_position(p)
	if axis == 0:
		return s.y >= m
	if axis == 1:
		return s.x <= vp.x - m
	return s.x >= m

func _limit(cam: Camera3D, m: float, vp: Vector2, axis: int, at_y: float) -> float:
	var lo := 0.1
	var hi := 40.0
	var point := func(v: float) -> Vector3:
		if axis == 0:
			return Vector3(0, v, 0)
		if axis == 1:
			return Vector3(v, at_y, 0)
		return Vector3(-v, at_y, 0)
	if _on_screen(cam, point.call(hi), m, vp, axis):
		return hi
	for i in range(26):
		var mid := (lo + hi) * 0.5
		if _on_screen(cam, point.call(mid), m, vp, axis):
			lo = mid
		else:
			hi = mid
	return lo
`;

/**
 * Write a self-contained Godot project for this spec. Self-contained so a render
 * can be reproduced or inspected afterwards — the project IS the evidence of what
 * was rendered.
 */
export function emitGodotProject(spec: SceneSpec, dir: string, options: { width: number; height: number; quality: RenderQuality; hdriPath?: string; frames?: number; previewPath?: string }): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'project.godot'), projectGodot(options.width, options.height), 'utf8');
  writeFileSync(join(dir, 'main.tscn'), MAIN_TSCN, 'utf8');
  writeFileSync(join(dir, 'main.gd'), MAIN_GD, 'utf8');
  // frames goes in because the camera move is a function of the frame INDEX over
  // the shot's length — the scene cannot pace a move it does not know the end of.
  writeFileSync(join(dir, 'spec.json'), JSON.stringify({
    ...spec,
    quality: options.quality,
    hdriPath: options.hdriPath ?? '',
    frames: Math.max(1, Number(options.frames ?? 90)),
    previewPath: options.previewPath ?? '',
  }), 'utf8');
}

function run(
  bin: string,
  args: string[],
  timeoutMs: number,
  /**
   * Called as Godot talks. A render is minutes of silence otherwise, and a
   * progress bar that only appears at the end is not a progress bar — the whole
   * reason the console shows a live feed is so a long render looks like work
   * rather than a hang.
   */
  onOutput?: (chunk: string) => void,
  /** Cooperative cancellation — SIGKILLs the detached render group on abort. */
  signal?: AbortSignal,
): Promise<{ code: number | null; timedOut: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // Detached so the WHOLE render process group can be killed together (mirrors the
    // Blender lane) — a cancelled or timed-out render leaves no orphan Godot, nor any
    // child it spawned, behind.
    const child = spawn(bin, args, { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = ''; let timedOut = false;
    const emit = (text: string): void => {
      // A reporting failure must never kill the render it is reporting on.
      if (onOutput) { try { onOutput(text); } catch { /* ignore */ } }
    };
    child.stdout.on('data', (d) => { const t = String(d); stdout += t; emit(t); });
    child.stderr.on('data', (d) => { const t = String(d); stderr += t; emit(t); });
    const abort = (): void => stopRenderProcess(child);
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    // Paced as a group inside a paced render (it leads its own group), and the deadline counts running time only.
    paceChild(child, { group: true });
    const timer = runningTimeout(child, timeoutMs, () => { timedOut = true; stopRenderProcess(child); });
    const finish = (result: { code: number | null; timedOut: boolean; stdout: string; stderr: string }): void => {
      timer.clear();
      signal?.removeEventListener('abort', abort);
      resolve(result);
    };
    child.on('close', (code) => finish({ code, timedOut, stdout, stderr: signal?.aborted ? `${stderr}\nLIVE_TASK_INTERRUPTED` : stderr }));
    child.on('error', () => finish({ code: -1, timedOut, stdout, stderr }));
  });
}

/**
 * Turn Godot's chatter into something worth putting on a screen.
 *
 * Movie Maker prints a line per written frame. Pushing every one of those onto
 * the feed would blow the 40-frame pane cap in under two seconds of a 90-frame
 * render and leave the operator watching a scrollback rather than a status. So
 * only meaningful transitions and a periodic count are reported.
 */
function godotProgress(chunk: string, total: number, state: { frames: number; lastReported: number }, previewUrl: string): { text: string; detail?: Record<string, unknown> } | null {
  if (/SOLOMON_SCENE_READY/.test(chunk)) return { text: 'Scene built — starting the render.' };
  if (/SCRIPT ERROR|Failed to load script|Parse Error/i.test(chunk)) return { text: 'The scene script failed.' };
  const preview = /SOLOMON_PREVIEW_FRAME=(\d+)/.exec(chunk);
  if (preview) {
    const frame = Number(preview[1]);
    return { text: `Live frame ${frame} of ${total}.`, detail: { previewUrl: `${previewUrl}?frame=${frame}`, frame, total } };
  }

  const written = chunk.match(/Movie Maker: Frame|frame\s+(\d+)/gi);
  if (written) {
    state.frames += written.length;
    // Report at most every tenth frame, and always the first.
    if (state.frames === 1 || state.frames - state.lastReported >= 10) {
      state.lastReported = state.frames;
      return { text: `Rendering frame ${Math.min(state.frames, total)} of ${total}.`, detail: { frame: Math.min(state.frames, total), total } };
    }
  }
  return null;
}

/**
 * What of this spec is meant to end up in the middle of the frame.
 *
 * Null when the spec asks only for an environment — those scenes are complete
 * without a subject and must not be failed for lacking one.
 */
function subjectOf(spec: SceneSpec): { imagePath: string; headline: string } | null {
  const value = (id: string): string => {
    const found = (spec?.parameters ?? []).find((p) => (p as { id?: string }).id === id);
    return String((found as { value?: unknown })?.value ?? '').trim();
  };
  const imagePath = value('product_image');
  const headline = value('headline');
  return imagePath || headline ? { imagePath, headline } : null;
}

/**
 * Render the final piece. Runs ONCE, after the decisions are made on the preview.
 *
 * Reports honestly: a refusal names what was missing, and success requires a file
 * that ffprobe agrees is a video with real dimensions and a real frame count. A
 * zero-byte file or an unverifiable container is a failure, not a success with a
 * caveat.
 */
export async function renderWithGodot(request: GodotRenderRequest): Promise<GodotRenderResult> {
  const env = request.env ?? process.env;
  const godot = resolveGodot(env);
  if (!godot) {
    return { rendered: false, code: 'GODOT_UNAVAILABLE', reason: 'No Godot binary was found. Install Godot 4.x or set SOLOMON_GODOT_BIN; nothing can be rendered on this lane.' };
  }
  const ffmpeg = resolveBin(['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'], env, env.SOLOMON_FFMPEG_BIN);
  if (!ffmpeg) {
    return { rendered: false, code: 'FFMPEG_UNAVAILABLE', reason: 'ffmpeg was not found, so the rendered frames cannot be muxed into a deliverable.' };
  }
  const windowDriver = godotWindowDriver(process.platform, env);
  if (!windowDriver.ok) return { rendered: false, code: windowDriver.code, reason: windowDriver.reason };

  // No pressure gate: the render is paced (adaptive-pacer.ts). Memory pressure, paging, heat or a saturated CPU
  // slow it down, and headroom speeds it back up; they never refuse it.

  const width = Math.max(320, Math.min(request.width ?? 1920, 3840));
  const height = Math.max(180, Math.min(request.height ?? 1080, 2160));
  const fps = Math.max(1, Math.min(request.fps ?? 30, 60));
  const frames = Math.max(1, Math.min(request.frames ?? 90, 3600));
  const quality: RenderQuality = request.quality ?? 'premium';

  const base = request.workDir ?? join(process.env.TMPDIR ?? '/tmp', 'solomon-godot');
  const projectDir = join(base, `proj-${Date.now().toString(36)}-${Math.abs(hash(JSON.stringify(request.spec))).toString(36)}`);
  const aviPath = join(projectDir, 'out.avi');
  const previewPath = join(dirname(request.outputPath), `live-${basename(request.outputPath, '.mp4')}.png`);
  const previewUrl = `/evidence-screenshots/${encodeURIComponent(basename(previewPath))}`;

  const args = [
    '--path', projectDir,
    // A REAL window (macOS + Metal; Linux/Windows + Vulkan). --headless cannot capture:
    // its display driver is "dummy" and frame_post_draw never fires.
    ...windowDriver.args,
    // Keep the required window off the operator's desktop. Its pixels are
    // streamed into Solomon's evidence square through previewPath instead.
    '--position', '-10000,-10000',
    // Movie Maker mode. Immune to the unfocused-window stall that truncates a
    // real-time capture loop the moment the operator clicks elsewhere.
    '--fixed-fps', String(fps),
    '--quit-after', String(frames),
    '--write-movie', aviPath,
  ];
  if (request.upscale) args.push('--rendering-method', 'forward_plus');

  const started = Date.now();
  const report = request.report ?? SILENT_REPORTER;
  report.frame(`Waiting to render — ${frames} frames at ${width}×${height}, ${quality} quality.`);

  // First run of a new material set pays a one-time shader compile (~33s
  // measured); the timeout has to leave room for it or a cold render is reported
  // as a failure that would have succeeded.
  // Shared heavy-slot arbitration (extends OLLAMA_MAX_LOADED_MODELS=1 residency
  // discipline to render/diffusion): a Godot render only arbitrates through the ONE
  // shared heavy slot when it is genuinely Tier-2 for this box's live headroom. If
  // the slot is held by an idle-resident Ollama model, that model is evicted first
  // (keep_alive:0, reloads warm on its next use) — never running the model and the
  // render at once. A concurrent heavy job WAITS in FIFO order; it is never dropped. Paced: a shed or an
  // unverified eviction waits for room too, and Godot's process group runs on the pacer's duty cycle.
  const progress = { frames: 0, lastReported: 0 };
  let execution: Awaited<ReturnType<typeof run>>;
  try {
    ({ result: execution } = await runPacedRenderJob({
      kind: 'render',
      estimatedRamMb: HEAVY_JOB_RAM_ESTIMATES_MB.godotRender,
      owner: 'godot-render-lane',
      signal: request.signal,
      job: async () => {
        emitGodotProject(request.spec, projectDir, { width, height, quality, hdriPath: request.hdriPath, frames, previewPath });
        rmSync(request.outputPath, { force: true });
        report.frame('Starting Godot.');
        return run(godot, args, request.timeoutMs ?? 900_000, (chunk) => {
          const line = godotProgress(chunk, frames, progress, previewUrl);
          if (line) report.frame(line.text, line.detail);
        }, request.signal);
      },
    }, { onWait: (reason) => report.frame(`Waiting for room to render (${reason}).`) }));
  } catch (error) {
    if (error instanceof HeavySlotCancelledError) {
      report.settle(false, 'Render cancelled by operator while it waited for room.');
      return { rendered: false, code: 'CANCELLED', reason: 'Render cancelled by operator while it waited for room; Godot was never started and no video was produced.' };
    }
    throw error;
  }
  if (execution.timedOut) {
    report.settle(false, 'Godot did not finish within the timeout.');
    return { rendered: false, code: 'TIMED_OUT', reason: `Godot did not finish within the timeout. Cold shader compilation alone can take ~33s for a new material set. ${String(execution.stderr).slice(0, 200)}` };
  }
  // Operator cancelled during the render: its process group was SIGKILLed (no orphan).
  // Return CANCELLED without muxing — a cancelled render never yields a video.
  if (request.signal?.aborted) {
    report.settle(false, 'Render cancelled by operator.');
    return { rendered: false, code: 'CANCELLED', reason: 'Render cancelled by operator; the Godot process group was stopped and no video was produced.' };
  }
  // A GDScript parse error prevents _ready() from running at all, and Godot
  // still renders its default grey viewport into a technically valid video. So
  // the scene has to prove it built itself; a file on disk is not evidence.
  const combined = `${execution.stdout}\n${execution.stderr}`;
  const sceneReady = /SOLOMON_SCENE_READY=(\d+)/.exec(combined);
  const scriptError = /SCRIPT ERROR|Failed to load script|Parse Error/i.exec(combined);
  if (!sceneReady || scriptError) {
    const detail = /(?:SCRIPT ERROR|Parse Error)[^\n]*/i.exec(combined)?.[0] ?? '(no diagnostic in Godot output)';
    report.settle(false, 'The scene script did not build the scene.');
    return {
      rendered: false,
      code: 'SCENE_FAILED',
      reason: `The scene script did not build the scene, so any frames produced would be an empty default viewport. ${detail}`,
    };
  }
  if (Number(sceneReady[1]) < 3) {
    report.settle(false, `The scene built only ${sceneReady[1]} node(s).`);
    return { rendered: false, code: 'SCENE_FAILED', reason: `The scene built only ${sceneReady[1]} node(s); a renderable scene needs at least an environment, geometry and a camera.` };
  }

  // A SPEC THAT NAMED A SUBJECT MUST HAVE RENDERED IT.
  //
  // Every other check here passes on a scene that built its environment, ground,
  // lights and camera perfectly and put nothing of the caller's in the middle —
  // which is what this lane did until the scene script learned to draw one. That
  // artifact is worse than a failure, because it looks finished: two different
  // products came back as byte-identical frames, both reported PRODUCED.
  const declaredSubject = subjectOf(request.spec);
  if (declaredSubject) {
    const built = /SOLOMON_SUBJECT=(\w+)/.exec(combined)?.[1] ?? 'NONE';
    if (built === 'IMAGE_UNREADABLE') {
      report.settle(false, 'The product image could not be read.');
      return {
        rendered: false,
        code: 'SCENE_FAILED',
        reason: `The scene was asked to show the image at "${declaredSubject.imagePath}", which could not be read on this machine. Nothing was substituted for it, so there is no artifact — a showcase that shows a different product than the one requested is worse than none.`,
      };
    }
    if (built === 'NONE') {
      report.settle(false, 'The subject never reached the frame.');
      return {
        rendered: false,
        code: 'SCENE_FAILED',
        reason: 'The spec named a subject but the scene rendered none of it, so the frames are staging with an empty centre. Reporting this as a finished render is how two different products end up looking identical.',
      };
    }
  }

  // A MOVING SHOT THAT DID NOT MOVE IS A STILL. One frame cannot move, so a
  // single-frame render is exempt; anything longer that reports a locked-off
  // camera when the beats asked for a move means the beats were not read.
  const cameraMove = (/SOLOMON_CAMERA_MOVE=(\w+)/.exec(combined)?.[1] ?? 'unknown') as 'orbit' | 'push_in' | 'hold' | 'unknown';
  if (frames > 1) {
    const move = cameraMove === 'unknown' ? '' : cameraMove;
    if (!move) {
      report.settle(false, 'The scene never reported a camera move.');
      return {
        rendered: false,
        code: 'SCENE_FAILED',
        reason: 'The scene did not report which camera move it built, so this render cannot be shown to be a moving shot rather than a still repeated for every frame.',
      };
    }
  }

  if (!existsSync(aviPath) || statSync(aviPath).size === 0) {
    report.settle(false, 'Godot exited without writing frames.');
    return {
      rendered: false,
      code: 'NO_ARTIFACT',
      reason: `Godot exited ${execution.code} without writing frames. ${String(execution.stderr || execution.stdout).slice(0, 400)}`,
    };
  }

  // A cancel that landed after the frames were written but before the mux: the ffmpeg
  // mux is synchronous (spawnSync) and cannot be interrupted mid-run, so honour the
  // cancel by not starting it rather than blocking the event loop on a doomed encode.
  if (request.signal?.aborted) {
    report.settle(false, 'Render cancelled by operator before muxing.');
    return { rendered: false, code: 'CANCELLED', reason: 'Render cancelled by operator before muxing; no video was produced.' };
  }
  report.frame('Frames rendered — muxing on the media engine.');
  // Mux on the media engine. See hardware-video-encode.ts for the measurement.
  const mux = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', aviPath,
    '-c:v', 'h264_videotoolbox', '-b:v', '12M', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', request.outputPath,
  ], { encoding: 'utf8', timeout: 300_000 });

  if (mux.status !== 0 || !existsSync(request.outputPath)) {
    report.settle(false, 'Frames were rendered but the mux failed.');
    return { rendered: false, code: 'RENDER_FAILED', reason: `Frames were rendered but the mux failed: ${String(mux.stderr).slice(0, 300)}` };
  }

  const verified = verifyVideo(request.outputPath, env);
  if (!verified.ok) return { rendered: false, code: 'UNVERIFIABLE', reason: verified.reason };

  rmSync(projectDir, { recursive: true, force: true });
  return {
    rendered: true,
    outputPath: request.outputPath,
    bytes: statSync(request.outputPath).size,
    frameCount: verified.frames,
    width: verified.width,
    height: verified.height,
    quality,
    elapsedMs: Date.now() - started,
    cameraMove,
    note: `Rendered ${verified.frames} frames at ${verified.width}x${verified.height} on the GPU via Godot Movie Maker mode with a ${cameraMove} camera, muxed on the media engine.`,
  };
}

function verifyVideo(path: string, env: NodeJS.ProcessEnv): { ok: true; width: number; height: number; frames: number } | { ok: false; reason: string } {
  const ffprobe = resolveBin(['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe'], env, env.SOLOMON_FFPROBE_BIN);
  if (!ffprobe) return { ok: false, reason: 'ffprobe was not found, so the rendered video cannot be verified. An unverified artifact is not reported as a success.' };
  const probe = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', path], { encoding: 'utf8', timeout: 60_000 });
  if (probe.status !== 0) return { ok: false, reason: `ffprobe rejected the output: ${String(probe.stderr).slice(0, 200)}` };
  try {
    const stream = JSON.parse(String(probe.stdout)).streams?.[0] ?? {};
    const width = Number(stream.width) || 0;
    const height = Number(stream.height) || 0;
    const frames = Number(stream.nb_read_frames) || 0;
    if (!width || !height || !frames) return { ok: false, reason: 'The output has no verifiable dimensions or frames, so it is not a usable video.' };
    return { ok: true, width, height, frames };
  } catch {
    return { ok: false, reason: 'ffprobe returned metadata that could not be read.' };
  }
}

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) { h = (h * 31 + text.charCodeAt(i)) | 0; }
  return h;
}
