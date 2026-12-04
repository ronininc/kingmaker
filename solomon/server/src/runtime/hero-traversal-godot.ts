// Fixed, data-driven Godot controller for the playable counterpart of the Blender cinematic lane.
// Creative input may tune bounded JSON values; it never writes or executes GDScript.

export const HERO_TRAVERSAL_GD = `extends CharacterBody3D

enum MotionState { GROUNDED, LAUNCH, FLIGHT, DIVE, SWING, LANDING }

@export var cruise_speed := 34.0
@export var boost_speed := 58.0
@export var acceleration := 24.0
@export var turn_rate := 2.8
@export var launch_impulse := 24.0
@export var gravity_strength := 18.0
@export var max_altitude := 180.0
@export var camera_distance := 8.0

var state := MotionState.GROUNDED
var heading := Vector3.FORWARD
var vertical_speed := 0.0
var swing_anchor := Vector3.ZERO
var has_swing_anchor := false

func _ready() -> void:
  floor_stop_on_slope = true
  safe_margin = 0.05

func _physics_process(delta: float) -> void:
  var move2 := Input.get_vector("move_left", "move_right", "move_forward", "move_back")
  var desired := Vector3(move2.x, 0.0, move2.y)
  if desired.length_squared() > 0.01:
    desired = desired.normalized()
    heading = heading.slerp(desired, clamp(turn_rate * delta, 0.0, 1.0)).normalized()

  if state == MotionState.GROUNDED:
    velocity.x = move_toward(velocity.x, heading.x * cruise_speed, acceleration * delta)
    velocity.z = move_toward(velocity.z, heading.z * cruise_speed, acceleration * delta)
    if Input.is_action_just_pressed("launch"):
      state = MotionState.LAUNCH
      vertical_speed = launch_impulse
  elif state == MotionState.LAUNCH:
    vertical_speed -= gravity_strength * 0.32 * delta
    velocity = heading * cruise_speed + Vector3.UP * vertical_speed
    if vertical_speed <= 5.0:
      state = MotionState.FLIGHT
  elif state == MotionState.FLIGHT:
    var target_speed := boost_speed if Input.is_action_pressed("boost") else cruise_speed
    var climb := Input.get_axis("dive", "climb")
    vertical_speed = move_toward(vertical_speed, climb * target_speed * 0.55, acceleration * delta)
    velocity = heading * target_speed + Vector3.UP * vertical_speed
    if Input.is_action_pressed("dive"):
      state = MotionState.DIVE
    elif Input.is_action_just_pressed("swing") and has_swing_anchor:
      state = MotionState.SWING
  elif state == MotionState.DIVE:
    vertical_speed = move_toward(vertical_speed, -boost_speed, acceleration * 1.4 * delta)
    velocity = heading * boost_speed + Vector3.UP * vertical_speed
    if not Input.is_action_pressed("dive"):
      state = MotionState.FLIGHT
  elif state == MotionState.SWING:
    var rope := swing_anchor - global_position
    if rope.length_squared() < 1.0 or not Input.is_action_pressed("swing"):
      state = MotionState.FLIGHT
    else:
      var tangent := velocity.slide(rope.normalized()).normalized()
      velocity = tangent * boost_speed + rope.normalized() * min(rope.length() * 0.8, 18.0)
  elif state == MotionState.LANDING:
    vertical_speed -= gravity_strength * delta
    velocity = heading * min(cruise_speed, velocity.length()) + Vector3.UP * vertical_speed

  if global_position.y > max_altitude:
    velocity.y = min(velocity.y, 0.0)
  move_and_slide()
  if is_on_floor():
    state = MotionState.GROUNDED
    vertical_speed = 0.0
  elif state == MotionState.GROUNDED:
    state = MotionState.LANDING

func set_swing_anchor(anchor: Vector3, valid: bool) -> void:
  swing_anchor = anchor
  has_swing_anchor = valid
`;

export const HERO_CAMERA_GD = `extends Camera3D

@export var target_path: NodePath
@export var follow_distance := 8.0
@export var follow_height := 2.4
@export var position_smoothing := 7.5
@export var look_smoothing := 10.0
var target: Node3D

func _ready() -> void:
  target = get_node_or_null(target_path)

func _process(delta: float) -> void:
  if target == null:
    return
  var speed := 0.0
  if target is CharacterBody3D:
    speed = (target as CharacterBody3D).velocity.length()
  var dynamic_distance := follow_distance + clamp(speed * 0.055, 0.0, 5.0)
  var desired := target.global_position - target.global_transform.basis.z * dynamic_distance + Vector3.UP * follow_height
  global_position = global_position.lerp(desired, 1.0 - exp(-position_smoothing * delta))
  var ahead := target.global_position + target.global_transform.basis.z * clamp(speed * 0.08, 0.0, 4.0)
  var desired_basis := global_transform.looking_at(ahead, Vector3.UP).basis
  global_basis = global_basis.slerp(desired_basis, 1.0 - exp(-look_smoothing * delta))
`;

export const HERO_INPUT_ACTIONS = Object.freeze([
  'move_left', 'move_right', 'move_forward', 'move_back', 'launch', 'boost', 'climb', 'dive', 'swing',
]);
