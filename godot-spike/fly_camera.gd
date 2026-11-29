extends Camera3D
## Minimal free-fly camera: hold the right mouse button to look, WASD to move,
## Q/E down/up, Shift to go fast, mouse wheel to change speed.

var speed := 120.0 # m/s
var _yaw := 0.0
var _pitch := 0.0


## Call after something else moved the camera, so mouse-look continues from that pose.
func sync_from_transform() -> void:
	var e := global_transform.basis.get_euler(EULER_ORDER_YXZ)
	_pitch = e.x
	_yaw = e.y


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseButton:
		if event.button_index == MOUSE_BUTTON_RIGHT:
			Input.mouse_mode = Input.MOUSE_MODE_CAPTURED if event.pressed else Input.MOUSE_MODE_VISIBLE
		elif event.pressed and event.button_index == MOUSE_BUTTON_WHEEL_UP:
			speed = minf(speed * 1.2, 2000.0)
		elif event.pressed and event.button_index == MOUSE_BUTTON_WHEEL_DOWN:
			speed = maxf(speed / 1.2, 5.0)
	elif event is InputEventMouseMotion and Input.mouse_mode == Input.MOUSE_MODE_CAPTURED:
		_yaw -= event.relative.x * 0.003
		_pitch = clampf(_pitch - event.relative.y * 0.003, -1.5, 1.5)
		global_transform.basis = Basis.from_euler(Vector3(_pitch, _yaw, 0.0), EULER_ORDER_YXZ)


func _process(delta: float) -> void:
	var dir := Vector3.ZERO
	if Input.is_physical_key_pressed(KEY_W):
		dir -= global_transform.basis.z
	if Input.is_physical_key_pressed(KEY_S):
		dir += global_transform.basis.z
	if Input.is_physical_key_pressed(KEY_A):
		dir -= global_transform.basis.x
	if Input.is_physical_key_pressed(KEY_D):
		dir += global_transform.basis.x
	if Input.is_physical_key_pressed(KEY_E):
		dir += Vector3.UP
	if Input.is_physical_key_pressed(KEY_Q):
		dir += Vector3.DOWN
	if dir != Vector3.ZERO:
		var boost := 5.0 if Input.is_physical_key_pressed(KEY_SHIFT) else 1.0
		global_position += dir.normalized() * speed * boost * delta
