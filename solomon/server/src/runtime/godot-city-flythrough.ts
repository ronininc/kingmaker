// GODOT CITY FLYTHROUGH — the Blender⇄Godot tandem's second half: take the constructed city .glb
// (Blender geo_city → GLB) and render a MOVING camera flythrough of it to an h264 video.
//
// WHY A NEW LANE. Two proven Godot halves already exist but neither does this alone:
//   • the VIDEO lane (godot-render-lane.ts) moves a camera (orbit/push_in/hold) via Movie Maker → mp4,
//     but builds only hardcoded primitives and imports no .glb;
//   • the TWIN renderer (godot/) imports a .glb via GLTFDocument, but shoots a single still.
// This lane is the synthesis: a self-contained Godot project that imports the city .glb AND drives a
// camera keyed to frame index, captured with Movie Maker (--write-movie), muxed to h264. It reuses the
// video lane's proven capture discipline (real off-screen Metal window — --headless cannot capture —
// fixed-fps Movie Maker, scene-ready marker verification, ffprobe truth check) without touching that
// load-bearing lane. Fails closed honestly: no Godot / no ffmpeg / no GPU window → a stated refusal,
// never a faked clip.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { godotWindowDriver } from './godot-display-driver.js';
import { resolveGodot } from './godot-render-lane.js';
import { describeHeavyRefusal } from './heavy-job-admission.js';
import { paceChild, pacedExecFile, runPacedHeavyJob, runningTimeout } from './paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';

export interface CityFlythroughRequest {
  /** Absolute path to the constructed city .glb (from the Blender geo_city 3d_model export). */
  meshGlbPath: string;
  /** Absolute output .mp4 path. */
  outputPath: string;
  width?: number;
  height?: number;
  frames?: number;
  fps?: number;
  /** 'orbit' circles the city; 'flythrough' descends while orbiting; 'path' drives along the street
   *  waypoints in `cameraPath` at street level (the real walkthrough). */
  cameraMove?: 'orbit' | 'flythrough' | 'path';
  /** Street-level drive route: worker-space [x, y] waypoints (from cameraPathFromCity), same frame as
   *  the .glb. Required for cameraMove 'path'; the scene falls back to orbit if it is missing/invalid. */
  cameraPath?: Array<[number, number]>;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  workDir?: string;
}

export type CityFlythroughResult =
  | { rendered: true; outputPath: string; bytes: number; frameCount: number; width: number; height: number; cameraMove: 'orbit' | 'flythrough' | 'path'; elapsedMs: number; note: string }
  | { rendered: false; code: 'GODOT_UNAVAILABLE' | 'GODOT_NO_DISPLAY' | 'GODOT_UNSUPPORTED_PLATFORM' | 'FFMPEG_UNAVAILABLE' | 'GLB_MISSING' | 'SCENE_FAILED' | 'TIMED_OUT' | 'NO_ARTIFACT' | 'RENDER_FAILED' | 'UNVERIFIABLE' | 'ADMISSION_REFUSED'; reason: string };

function resolveBin(candidates: string[], override?: string): string | null {
  const configured = String(override ?? '').trim();
  if (configured && existsSync(configured)) return configured;
  return candidates.find((p) => existsSync(p)) ?? null;
}

// The self-contained flythrough script. Reads res://spec.json for {frames, move, path}. Movie Maker
// (--write-movie) captures each drawn frame; the camera is keyed to a frame COUNTER (not wall clock)
// so renders are reproducible. Emits SOLOMON_SCENE_READY / _CAMERA_MOVE markers the lane verifies, so
// a script parse error (which still writes a grey video) is caught. 'path' drives along real street
// waypoints at street level, mapping worker [x,y] -> Godot (x, camh, -y) (Blender Z-up -> glTF Y-up);
// if the first waypoint lands outside the imported city's AABB (a coordinate mismatch) it degrades to
// orbit rather than flying into the void.
const MAIN_GD_CITY = `extends Node3D

var _frame := 0
var _total := 150
var _move := "orbit"
var _cam: Camera3D
var _center := Vector3.ZERO
var _radius := 20.0
var _maxh := 10.0
var _camh := 4.0
var _aabb := AABB()
var _aabb_set := false
var _path: PackedVector3Array = PackedVector3Array()
var _cum: PackedFloat32Array = PackedFloat32Array()
var _pathlen := 0.0

func _accum(node: Node) -> void:
	if node is VisualInstance3D:
		var a: AABB = node.global_transform * node.get_aabb()
		if not _aabb_set:
			_aabb = a
			_aabb_set = true
		else:
			_aabb = _aabb.merge(a)
	for c in node.get_children():
		_accum(c)

func _load_spec() -> Dictionary:
	if not FileAccess.file_exists("res://spec.json"):
		return {}
	var f := FileAccess.open("res://spec.json", FileAccess.READ)
	var txt := f.get_as_text()
	f.close()
	var parsed: Variant = JSON.parse_string(txt)
	if parsed is Dictionary:
		return parsed
	return {}

func _ready() -> void:
	var spec := _load_spec()
	_total = int(spec.get("frames", 150))
	_move = str(spec.get("move", "orbit"))
	var nodes := 0

	var we := WorldEnvironment.new()
	var e := Environment.new()
	e.background_mode = Environment.BG_SKY
	var sky := Sky.new()
	sky.sky_material = ProceduralSkyMaterial.new()
	e.sky = sky
	e.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	e.ambient_light_energy = 0.6
	we.environment = e
	add_child(we)
	nodes += 1

	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-52, -35, 0)
	sun.light_energy = 1.5
	sun.shadow_enabled = true
	add_child(sun)
	nodes += 1

	if FileAccess.file_exists("res://city.glb"):
		var doc := GLTFDocument.new()
		var state := GLTFState.new()
		if doc.append_from_file("res://city.glb", state) == OK:
			var imported := doc.generate_scene(state)
			if imported != null:
				add_child(imported)
				nodes += 1
				_accum(imported)
	if _aabb_set:
		_center = _aabb.get_center()
		_radius = max(_aabb.size.x, _aabb.size.z) * 0.5
		_maxh = max(_aabb.size.y, 1.0)
	_camh = clamp(_maxh * 0.12, 2.0, 10.0)

	if _move == "path" and spec.has("path"):
		var raw: Variant = spec.get("path")
		if raw is Array and raw.size() >= 2:
			var pts: PackedVector3Array = PackedVector3Array()
			for p in raw:
				if p is Array and p.size() >= 2:
					pts.append(Vector3(float(p[0]), _camh, -float(p[1])))
			var ok := pts.size() >= 2
			if ok and _aabb_set:
				var m := _radius * 0.4 + 5.0
				var first := pts[0]
				if first.x < _aabb.position.x - m or first.x > _aabb.end.x + m or first.z < _aabb.position.z - m or first.z > _aabb.end.z + m:
					ok = false
			if ok:
				_path = pts
				_cum.append(0.0)
				for i in range(1, _path.size()):
					_pathlen += _path[i].distance_to(_path[i - 1])
					_cum.append(_pathlen)
		if _path.size() < 2:
			_move = "orbit"

	_cam = Camera3D.new()
	_cam.current = true
	_cam.far = max(4000.0, _radius * 20.0)
	add_child(_cam)
	nodes += 1
	_place(0.0)

	print("SOLOMON_SUBJECT=CITY")
	print("SOLOMON_CAMERA_MOVE=%s" % _move)
	print("SOLOMON_SCENE_READY=%d" % nodes)

func _pos_at_arc(s: float) -> Vector3:
	if _path.size() < 2:
		return Vector3.ZERO
	var d := clamp(s, 0.0, _pathlen)
	for i in range(1, _path.size()):
		if _cum[i] >= d:
			var seg := _cum[i] - _cum[i - 1]
			var f: float = 0.0 if seg <= 0.0001 else (d - _cum[i - 1]) / seg
			return _path[i - 1].lerp(_path[i], f)
	return _path[_path.size() - 1]

func _place(t: float) -> void:
	if _move == "path" and _path.size() >= 2:
		var s := t * _pathlen
		var look := max(2.0, _pathlen * 0.05)
		var pos := _pos_at_arc(s)
		var ahead := _pos_at_arc(min(_pathlen, s + look))
		if pos.distance_to(ahead) < 0.001:
			var back := _pos_at_arc(max(0.0, s - look))
			ahead = pos + (pos - back)
		_cam.global_position = pos
		_cam.look_at(ahead, Vector3.UP)
		return
	var az := deg_to_rad(35.0) + t * TAU
	var high := _radius * 1.9 + _maxh
	var low := _radius * 1.1 + _maxh * 1.2
	var dist: float = high if _move == "orbit" else lerp(high, low, t)
	var lift: float = (dist * 0.55 + _maxh) if _move == "orbit" else lerp(dist * 0.55 + _maxh, _maxh * 0.9 + 2.0, t)
	var pos := _center + Vector3(cos(az) * dist, lift, sin(az) * dist)
	_cam.global_position = pos
	_cam.look_at(_center + Vector3(0.0, _maxh * 0.3, 0.0), Vector3.UP)

func _process(_dt: float) -> void:
	var t := float(_frame) / float(max(1, _total - 1))
	_place(clamp(t, 0.0, 1.0))
	_frame += 1
`;

function projectGodot(width: number, height: number): string {
  return `config_version=5

[application]
config/name="Solomon City Flythrough"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.4", "Forward Plus")

[display]
window/size/viewport_width=${width}
window/size/viewport_height=${height}

[debug]
gdscript/warnings/enable=false

[rendering]
anti_aliasing/quality/msaa_3d=2
`;
}

const MAIN_TSCN = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://main.gd" id="1"]

[node name="Main" type="Node3D"]
script = ExtResource("1")
`;

/** Run the Godot binary, streaming nothing, with a hard timeout on its running time (paced pauses do not count). */
function runGodot(bin: string, args: string[], timeoutMs: number): Promise<{ code: number | null; timedOut: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    paceChild(child);
    let stdout = '', stderr = '', timedOut = false;
    const timer = runningTimeout(child, timeoutMs, () => { timedOut = true; child.kill('SIGKILL'); });
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.on('close', (code) => { timer.clear(); resolve({ code, timedOut, stdout, stderr }); });
    child.on('error', () => { timer.clear(); resolve({ code: -1, timedOut, stdout, stderr }); });
  });
}

/**
 * Render a moving camera flythrough of a constructed city .glb to an h264 mp4 via Godot Movie Maker.
 * Reuses the video lane's proven capture discipline; fails closed honestly at every missing prereq.
 */
export async function renderCityFlythrough(request: CityFlythroughRequest): Promise<CityFlythroughResult> {
  const env = request.env ?? process.env;
  const started = Date.now();
  const godot = resolveGodot(env);
  if (!godot) return { rendered: false, code: 'GODOT_UNAVAILABLE', reason: 'No Godot binary was found. Install Godot 4.x or set SOLOMON_GODOT_BIN.' };
  const ffmpeg = resolveBin(['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'], env.SOLOMON_FFMPEG_BIN);
  if (!ffmpeg) return { rendered: false, code: 'FFMPEG_UNAVAILABLE', reason: 'ffmpeg was not found, so the rendered frames cannot be muxed into a deliverable.' };
  if (!request.meshGlbPath || !existsSync(request.meshGlbPath)) return { rendered: false, code: 'GLB_MISSING', reason: `The city .glb to fly through was not found at "${request.meshGlbPath}".` };
  const windowDriver = godotWindowDriver(process.platform, env);
  if (!windowDriver.ok) return { rendered: false, code: windowDriver.code, reason: windowDriver.reason };

  const width = Math.max(320, Math.min(request.width ?? 1600, 3840));
  const height = Math.max(180, Math.min(request.height ?? 900, 2160));
  const fps = Math.max(1, Math.min(request.fps ?? 30, 60));
  const frames = Math.max(2, Math.min(request.frames ?? 150, 3600));
  const requestedMove = request.cameraMove ?? 'orbit';
  const path = Array.isArray(request.cameraPath) ? request.cameraPath.filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])) : [];

  // One render lease covers the Godot Movie Maker pass AND the ffmpeg mux that follows it (sequential,
  // the mux is the smaller spike). Admitted BEFORE the project dir exists, so a refusal leaves nothing.
  // Paced: pressure slows Godot and the mux, a full slot makes the render wait; only CONFIG_HOLD (or a cancel)
  // comes back as ADMISSION_REFUSED.
  const admitted = await runPacedHeavyJob({ kind: 'render', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.godotRender, owner: 'godot-city-flythrough', maxHoldMs: (request.timeoutMs ?? 600_000) + 6 * 60_000 }, async (): Promise<CityFlythroughResult> => {
    const base = request.workDir ?? join(env.TMPDIR ?? '/tmp', 'solomon-godot-city');
    const projectDir = join(base, `city-${Date.now().toString(36)}`);
    const aviPath = join(projectDir, 'out.avi');
    try {
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(join(projectDir, 'project.godot'), projectGodot(width, height), 'utf8');
      writeFileSync(join(projectDir, 'main.tscn'), MAIN_TSCN, 'utf8');
      writeFileSync(join(projectDir, 'main.gd'), MAIN_GD_CITY, 'utf8');
      writeFileSync(join(projectDir, 'spec.json'), JSON.stringify({ frames, move: requestedMove, path }), 'utf8');
      copyFileSync(request.meshGlbPath, join(projectDir, 'city.glb'));

      const args = [
        '--path', projectDir,
        ...windowDriver.args,
        '--position', '-10000,-10000',
        '--fixed-fps', String(fps),
        '--quit-after', String(frames),
        '--write-movie', aviPath,
      ];
      const execution = await runGodot(godot, args, request.timeoutMs ?? 600_000);
      if (execution.timedOut) return { rendered: false, code: 'TIMED_OUT', reason: `Godot did not finish within the timeout. ${String(execution.stderr).slice(0, 200)}` };

      const combined = `${execution.stdout}\n${execution.stderr}`;
      const sceneReady = /SOLOMON_SCENE_READY=(\d+)/.exec(combined);
      const scriptError = /SCRIPT ERROR|Failed to load script|Parse Error/i.exec(combined);
      if (!sceneReady || scriptError || Number(sceneReady[1]) < 3) {
        const detail = /(?:SCRIPT ERROR|Parse Error)[^\n]*/i.exec(combined)?.[0] ?? `(scene built ${sceneReady?.[1] ?? '0'} nodes)`;
        return { rendered: false, code: 'SCENE_FAILED', reason: `The flythrough scene did not build (glb import or script). ${detail}` };
      }
      if (!existsSync(aviPath) || statSync(aviPath).size === 0) {
        return { rendered: false, code: 'NO_ARTIFACT', reason: `Godot exited ${execution.code} without writing frames. ${String(execution.stderr || execution.stdout).slice(0, 300)}` };
      }

      rmSync(request.outputPath, { force: true });
      mkdirSync(dirname(request.outputPath), { recursive: true });
      const mux = await pacedExecFile(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', aviPath,
        '-c:v', 'h264_videotoolbox', '-b:v', '12M', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', request.outputPath,
      ], { timeout: 300_000 }).then(() => ({ status: 0, stderr: '' }), (error: { code?: unknown; stderr?: string; message?: string }) => ({ status: typeof error.code === 'number' ? error.code : null, stderr: String(error.stderr || error.message || '') }));
      if (mux.status !== 0 || !existsSync(request.outputPath)) {
        return { rendered: false, code: 'RENDER_FAILED', reason: `Frames were rendered but the mux failed: ${String(mux.stderr).slice(0, 300)}` };
      }

      const verified = verifyVideo(request.outputPath, env);
      if (!verified.ok) return { rendered: false, code: 'UNVERIFIABLE', reason: verified.reason };

      // Report the move the scene ACTUALLY built (read back from its marker), not the one requested —
      // a 'path' that degraded to 'orbit' (bad/absent waypoints) must say 'orbit', never a faked path.
      const actualMove = (/SOLOMON_CAMERA_MOVE=(\w+)/.exec(combined)?.[1] ?? requestedMove) as 'orbit' | 'flythrough' | 'path';
      return {
        rendered: true,
        outputPath: request.outputPath,
        bytes: statSync(request.outputPath).size,
        frameCount: verified.frames,
        width: verified.width,
        height: verified.height,
        cameraMove: actualMove,
        elapsedMs: Date.now() - started,
        note: `Rendered ${verified.frames} frames at ${verified.width}x${verified.height} — Godot Movie Maker flythrough (${actualMove}) of the constructed city, muxed to h264.`,
      };
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
  if (!admitted.ok) return { rendered: false, code: 'ADMISSION_REFUSED', reason: describeHeavyRefusal(admitted.refusal) };
  return admitted.value;
}

function verifyVideo(path: string, env: NodeJS.ProcessEnv): { ok: true; width: number; height: number; frames: number } | { ok: false; reason: string } {
  const ffprobe = resolveBin(['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe'], env.SOLOMON_FFPROBE_BIN);
  if (!ffprobe) return { ok: false, reason: 'ffprobe was not found, so the rendered video cannot be verified.' };
  const probe = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', path], { encoding: 'utf8', timeout: 60_000 });
  if (probe.status !== 0) return { ok: false, reason: `ffprobe rejected the output: ${String(probe.stderr).slice(0, 200)}` };
  try {
    const stream = JSON.parse(String(probe.stdout)).streams?.[0] ?? {};
    const width = Number(stream.width) || 0;
    const height = Number(stream.height) || 0;
    const frames = Number(stream.nb_read_frames) || 0;
    if (!width || !height || !frames) return { ok: false, reason: 'The output has no verifiable dimensions or frames.' };
    return { ok: true, width, height, frames };
  } catch {
    return { ok: false, reason: 'ffprobe returned metadata that could not be read.' };
  }
}
