extends Node3D
## terragrok Godot spike: renders one finished tile (terrain + lakes + sea) from the tracked
## demo worlds in ../viewer/public/worlds, with the three.js shaders ported to Godot.
##
## Two looks, switched with Tab:
##   ported - the original hand-written lighting/fog, unshaded, for a like-for-like comparison
##   native - same albedo and normals, but Godot's sun, shadow maps, sky, fog and tonemapper
##
## Command line (after `--`):
##   --world=<id>      demo world id (default tectonic_td30m)
##   --shots=<dir>     save a screenshot of every preset view in both looks, benchmark, quit
##   --size=<W>x<H>    window size in pixels (e.g. 2048x1536 to match the explorer's canvas)

const DEFAULT_WORLD := "tectonic_td30m"
const SUN_ELEV_DEG := 26.0 # the explorer's start-up sun
const SUN_AZIM_DEG := 48.0
const DIORAMA_PITCH_DEG := 40.0

## Preset views that mirror the three.js explorer's cameras, so screenshots line up.
##   diorama: window.__terragrok.focusDiorama(x, z, dist)  (24 deg FOV, light fog)
##   third:   the walking camera behind a player standing at (x, z)  (56 deg FOV, full fog)
const VIEWS := [
	{"name": "overview", "kind": "diorama", "x": -600.0, "z": 0.0, "dist": 7000.0},
	{"name": "lake", "kind": "diorama", "x": -1328.0, "z": 669.0, "dist": 900.0},
	# teleportTo('lake'): the player's spot, with the camera yawed toward the peak landmark
	{"name": "ground", "kind": "third", "x": -1921.44, "z": 2287.2, "yaw": 5.6938},
]

var world_id := DEFAULT_WORLD
var meta: Dictionary
var grid := 1024
var span := 4800.0
var heights: PackedFloat32Array
var native_look := false
var walking_fog := false

var _materials := {} # look name -> {"terrain": ShaderMaterial, "lake": ..., "ocean": ...}
var _terrain: MeshInstance3D
var _ocean: MeshInstance3D
var _lakes: MeshInstance3D
var _camera: Camera3D
var _sun: DirectionalLight3D
var _world_env: WorldEnvironment
var _env_ported: Environment
var _env_native: Environment
var _hud: Label
var _load_ms := 0


func _ready() -> void:
	var shots_dir := ""
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--world="):
			world_id = arg.trim_prefix("--world=")
		elif arg.begins_with("--shots="):
			shots_dir = arg.trim_prefix("--shots=")
		elif arg.begins_with("--size="):
			var wh := arg.trim_prefix("--size=").split("x")
			get_window().size = Vector2i(int(wh[0]), int(wh[1]))

	var t0 := Time.get_ticks_msec()
	if not _load_world():
		return
	_build_scene()
	_load_ms = Time.get_ticks_msec() - t0
	print("world %s loaded and built in %d ms" % [world_id, _load_ms])

	_set_look(false)
	_apply_view(0)
	if shots_dir != "":
		_run_shots(shots_dir)


# ---------------------------------------------------------------- loading

func _worlds_dir() -> String:
	# The spike reads the viewer's tracked demo worlds in place; nothing is copied or imported.
	return ProjectSettings.globalize_path("res://").path_join("../viewer/public/worlds").simplify_path()


func _load_world() -> bool:
	var base := _worlds_dir().path_join(world_id)
	var meta_text := FileAccess.get_file_as_string(base + ".json")
	if meta_text == "":
		push_error("Cannot read %s.json - run the spike from inside the terragrok repo." % base)
		return false
	meta = JSON.parse_string(meta_text)
	grid = int(meta["size"])
	span = float(meta["worldSpan"])
	return true


func _raster_texture(suffix: String, size: int, format: Image.Format) -> ImageTexture:
	var bytes := FileAccess.get_file_as_bytes(_worlds_dir().path_join(world_id + suffix))
	return ImageTexture.create_from_image(Image.create_from_data(size, size, false, format, bytes))


func _build_scene() -> void:
	var base := _worlds_dir().path_join(world_id)

	# Heightfield: raw little-endian float32, row 0 at z = -span/2. Kept on the CPU too,
	# for camera placement (and, in a real port, physics / gameplay queries).
	var height_bytes := FileAccess.get_file_as_bytes(base + ".height.f32")
	heights = height_bytes.to_float32_array()
	var height_tex := ImageTexture.create_from_image(
			Image.create_from_data(grid, grid, false, Image.FORMAT_RF, height_bytes))
	var masks_tex := _raster_texture(".masks.u8", grid, Image.FORMAT_RGBA8)
	var has_climate: bool = meta.get("hasClimate", false)
	var climate_tex: ImageTexture
	if has_climate:
		climate_tex = _raster_texture(".climate.u8", int(meta.get("climateSize", grid)), Image.FORMAT_RGBA8)
	else:
		climate_tex = ImageTexture.create_from_image(Image.create_from_data(
				1, 1, false, Image.FORMAT_RGBA8, PackedByteArray([128, 128, 128, 255])))

	var common := {
		"height_tex": height_tex,
		"masks_tex": masks_tex,
		"world_span": span,
		"grid_size": float(grid),
	}
	var temp_range: Array = meta.get("tempRange", [-12.0, 28.0])
	var precip_range: Array = meta.get("precipRange", [0.0, 1200.0])
	var terrain_params := {
		"climate_tex": climate_tex,
		"has_climate": has_climate,
		"temp_range": Vector2(temp_range[0], temp_range[1]),
		"precip_range": Vector2(precip_range[0], precip_range[1]),
		"max_elev": float(meta["maxElev"]),
	}
	for look in ["ported", "native"]:
		var set := {}
		for kind in ["terrain", "lake", "ocean"]:
			var mat := ShaderMaterial.new()
			mat.shader = load("res://shaders/%s_%s.gdshader" % [kind, look])
			for key in common:
				mat.set_shader_parameter(key, common[key])
			set[kind] = mat
		for key in terrain_params:
			set["terrain"].set_shader_parameter(key, terrain_params[key])
		_materials[look] = set

	# Terrain: a flat grid with exactly one vertex per heightfield sample (first and last
	# samples on the tile edges); the vertex shader lifts each vertex to its texel's height.
	var plane := PlaneMesh.new()
	plane.size = Vector2(span, span)
	plane.subdivide_width = grid - 2
	plane.subdivide_depth = grid - 2
	_terrain = MeshInstance3D.new()
	_terrain.mesh = plane
	_terrain.custom_aabb = AABB(
			Vector3(-span * 0.5, float(meta["minElev"]) - 5.0, -span * 0.5),
			Vector3(span, float(meta["maxElev"]) - float(meta["minElev"]) + 10.0, span))
	add_child(_terrain)

	# Sea-level sheet, 1.6x the tile like the explorer.
	var sea := PlaneMesh.new()
	sea.size = Vector2(span * 1.6, span * 1.6)
	sea.subdivide_width = 127
	sea.subdivide_depth = 127
	_ocean = MeshInstance3D.new()
	_ocean.mesh = sea
	_ocean.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(_ocean)

	var lakes: Array = JSON.parse_string(FileAccess.get_file_as_string(base + ".lakes.json"))
	if not lakes.is_empty():
		_lakes = MeshInstance3D.new()
		_lakes.mesh = _build_lake_mesh(lakes, int(meta.get("lakeGridSize", grid)))
		_lakes.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		add_child(_lakes)

	_build_lighting()

	_camera = Camera3D.new()
	_camera.set_script(load("res://fly_camera.gd"))
	_camera.near = 0.4
	_camera.far = 20000.0
	add_child(_camera)
	_camera.make_current()

	var layer := CanvasLayer.new()
	add_child(layer)
	_hud = Label.new()
	_hud.position = Vector2(12, 8)
	_hud.add_theme_color_override("font_outline_color", Color.BLACK)
	_hud.add_theme_constant_override("outline_size", 6)
	layer.add_child(_hud)


## Port of the mesh half of buildLakeSystem() in viewer/src/rivers.js: one flat sheet per lake
## at lake.level, covering its cells plus a 2-cell pad whose rim fades to transparent.
func _build_lake_mesh(lakes: Array, lake_grid: int) -> ArrayMesh:
	var verts := PackedVector3Array()
	var normals := PackedVector3Array()
	var uvs := PackedVector2Array() # x = edge fade (three.js attribute aEdgeFade)
	var indices := PackedInt32Array()

	for lake in lakes:
		var cells: Array = lake.get("cells", [])
		if cells.is_empty():
			continue
		var level := float(lake["level"])

		# cell key -> ring distance (0 = lake cell, 1..2 = pad)
		var cell_dist := {}
		var frontier: Array[int] = []
		for cell in cells:
			var k := int(cell[0]) * lake_grid + int(cell[1])
			if not cell_dist.has(k):
				cell_dist[k] = 0
				frontier.append(k)
		for ring in [1, 2]:
			var next: Array[int] = []
			for k in frontier:
				var r := k / lake_grid
				var c := k % lake_grid
				for dr in [-1, 0, 1]:
					for dc in [-1, 0, 1]:
						var nr: int = r + dr
						var nc: int = c + dc
						if nr < 0 or nr >= lake_grid or nc < 0 or nc >= lake_grid:
							continue
						var nk := nr * lake_grid + nc
						if not cell_dist.has(nk):
							cell_dist[nk] = ring
							next.append(nk)
			frontier = next

		# Fade per grid corner: 1 next to a lake cell, 0.65 in ring 1, 0 on the outer rim.
		var vert_fade := func(vr: int, vc: int) -> float:
			var min_ring := 99
			var touches_outside := false
			for dr in [-1, 0]:
				for dc in [-1, 0]:
					var r: int = vr + dr
					var c: int = vc + dc
					if r < 0 or r >= lake_grid or c < 0 or c >= lake_grid:
						touches_outside = true
						continue
					var d: int = cell_dist.get(r * lake_grid + c, -1)
					if d < 0:
						touches_outside = true
					elif d < min_ring:
						min_ring = d
			if touches_outside:
				return 0.0
			if min_ring == 0:
				return 1.0
			if min_ring == 1:
				return 0.65
			return 0.0

		var vert_map := {}
		var get_vert := func(vr: int, vc: int) -> int:
			var key := vr * (lake_grid + 2) + vc
			if vert_map.has(key):
				return vert_map[key]
			var idx := verts.size()
			# Each cell is a quad centred on its sample, so corners sit half a cell out.
			verts.append(Vector3(
					((vc - 0.5) / (lake_grid - 1) - 0.5) * span,
					level,
					((vr - 0.5) / (lake_grid - 1) - 0.5) * span))
			normals.append(Vector3.UP)
			uvs.append(Vector2(vert_fade.call(vr, vc), 0.0))
			vert_map[key] = idx
			return idx

		for k in cell_dist:
			var r: int = k / lake_grid
			var c: int = k % lake_grid
			var v00: int = get_vert.call(r, c)
			var v10: int = get_vert.call(r, c + 1)
			var v01: int = get_vert.call(r + 1, c)
			var v11: int = get_vert.call(r + 1, c + 1)
			# Godot's front faces wind clockwise, the opposite of three.js.
			indices.append_array(PackedInt32Array([v00, v10, v01, v10, v11, v01]))

	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_INDEX] = indices
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return mesh


# ---------------------------------------------------------------- sun, sky, looks

func _sun_direction() -> Vector3:
	var elev := deg_to_rad(SUN_ELEV_DEG)
	var azim := deg_to_rad(SUN_AZIM_DEG)
	return Vector3(cos(elev) * sin(azim), sin(elev), cos(elev) * cos(azim)).normalized()


## three.js lerps its palette in linear space and hands the result to the shaders, which then
## treat it as a display colour. Reproduce that exactly so the ported look matches.
func _three_lerp(hex_a: String, hex_b: String, t: float) -> Vector3:
	var c := Color(hex_a).srgb_to_linear().lerp(Color(hex_b).srgb_to_linear(), t)
	return Vector3(c.r, c.g, c.b)


func _build_lighting() -> void:
	var sun_dir := _sun_direction()
	var t := smoothstep(10.0, 46.0, SUN_ELEV_DEG) # golden hour -> noon palette (updateSun)
	var fog_col := _three_lerp("#e2bea0", "#a8d0ea", t)
	var mist_col := _three_lerp("#f0d4ba", "#d4e6f2", t)

	for look in _materials:
		for kind in _materials[look]:
			var mat: ShaderMaterial = _materials[look][kind]
			mat.set_shader_parameter("sun_dir", sun_dir)
			mat.set_shader_parameter("fog_color", fog_col)
		_materials[look]["terrain"].set_shader_parameter("mist_color", mist_col)

	# Ported look: the sky dome shader, no tonemapping, no engine fog (shaders do their own).
	var sky_mat := ShaderMaterial.new()
	sky_mat.shader = load("res://shaders/sky_ported.gdshader")
	sky_mat.set_shader_parameter("sun_dir", sun_dir)
	sky_mat.set_shader_parameter("zenith", _three_lerp("#234c88", "#2872cc", t))
	sky_mat.set_shader_parameter("horizon", _three_lerp("#f2bc8a", "#b6dcf5", t))
	_env_ported = Environment.new()
	_env_ported.background_mode = Environment.BG_SKY
	_env_ported.sky = Sky.new()
	_env_ported.sky.sky_material = sky_mat
	_env_ported.tonemap_mode = Environment.TONE_MAPPER_LINEAR

	# Native look: everything below is stock Godot, a few lines of setup and no shader code.
	var proc_sky := ProceduralSkyMaterial.new()
	proc_sky.sky_top_color = Color(0.24, 0.38, 0.60)
	proc_sky.sky_horizon_color = Color(0.62, 0.74, 0.86)
	proc_sky.ground_horizon_color = Color(0.62, 0.74, 0.86)
	proc_sky.ground_bottom_color = Color(0.2, 0.25, 0.3)
	_env_native = Environment.new()
	_env_native.background_mode = Environment.BG_SKY
	_env_native.sky = Sky.new()
	_env_native.sky.sky_material = proc_sky
	_env_native.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	_env_native.reflected_light_source = Environment.REFLECTION_SOURCE_SKY
	_env_native.tonemap_mode = Environment.TONE_MAPPER_ACES
	_env_native.tonemap_white = 6.0
	_env_native.ssao_enabled = true
	_env_native.fog_enabled = true
	_env_native.fog_light_color = Color(0.62, 0.74, 0.86)
	_env_native.fog_density = 0.00012
	_env_native.fog_aerial_perspective = 0.6
	_env_native.fog_sky_affect = 0.0

	_world_env = WorldEnvironment.new()
	add_child(_world_env)

	_sun = DirectionalLight3D.new()
	_sun.light_color = Color(1.0, 0.93, 0.82)
	_sun.light_energy = 1.6
	_sun.shadow_enabled = true
	_sun.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS
	_sun.directional_shadow_max_distance = 4000.0
	_sun.directional_shadow_blend_splits = true
	add_child(_sun)
	_sun.look_at_from_position(sun_dir * 1000.0, Vector3.ZERO)


func _set_look(native: bool) -> void:
	native_look = native
	var set: Dictionary = _materials["native" if native else "ported"]
	_terrain.material_override = set["terrain"]
	_ocean.material_override = set["ocean"]
	if _lakes:
		_lakes.material_override = set["lake"]
	_world_env.environment = _env_native if native else _env_ported
	_sun.visible = native


func _set_walking_fog(walking: bool) -> void:
	# syncFogDensity() in main.js: the diorama camera uses 24 % of the walking fog.
	walking_fog = walking
	var base := 0.00044 * (0.62 + 0.38 * minf(2400.0 / maxf(span, 2400.0), 1.0))
	var density := base if walking else base * 0.24
	for look in _materials:
		for kind in _materials[look]:
			_materials[look][kind].set_shader_parameter("fog_density", density)
	_env_native.fog_density = 0.0003 if walking else 0.00004


# ---------------------------------------------------------------- camera views

## Bilinear height at a world position (sampleHeight() in main.js).
func sample_height(x: float, z: float) -> float:
	var u := clampf((x / span + 0.5) * (grid - 1), 0.0, grid - 1.0)
	var v := clampf((z / span + 0.5) * (grid - 1), 0.0, grid - 1.0)
	var x0 := int(u)
	var y0 := int(v)
	var x1 := mini(x0 + 1, grid - 1)
	var y1 := mini(y0 + 1, grid - 1)
	var tx := u - x0
	var ty := v - y0
	var a := lerpf(heights[y0 * grid + x0], heights[y0 * grid + x1], tx)
	var b := lerpf(heights[y1 * grid + x0], heights[y1 * grid + x1], tx)
	return lerpf(a, b, ty)


func _apply_view(index: int) -> void:
	var view: Dictionary = VIEWS[index]
	var pos: Vector3
	var target: Vector3
	if view["kind"] == "diorama":
		# The explorer's aerial camera: orbit at a fixed 40 deg pitch, looking north.
		var pitch := deg_to_rad(DIORAMA_PITCH_DEG)
		var dist: float = view["dist"]
		target = Vector3(view["x"], maxf(float(meta["maxElev"]) * 0.22, 20.0), view["z"])
		pos = target + Vector3(0.0, sin(pitch) * dist, cos(pitch) * dist)
		pos.y = maxf(pos.y, sample_height(pos.x, pos.z) + 45.0)
		_camera.fov = 24.0
	else:
		# The explorer's third-person camera, 18 m behind a player standing on the ground.
		var yaw: float = view["yaw"]
		var pitch := 0.09
		var dist := 18.0
		target = Vector3(view["x"], maxf(sample_height(view["x"], view["z"]), 0.5) + 4.2, view["z"])
		pos = target + Vector3(sin(yaw) * cos(pitch) * dist, sin(pitch) * dist, cos(yaw) * cos(pitch) * dist)
		pos.y = maxf(pos.y, sample_height(pos.x, pos.z) + 2.5)
		_camera.fov = 56.0
	_camera.look_at_from_position(pos, target)
	_camera.call("sync_from_transform")
	_set_walking_fog(view["kind"] == "third")


func _unhandled_key_input(event: InputEvent) -> void:
	if not event.pressed or event.echo:
		return
	match event.physical_keycode:
		KEY_TAB:
			_set_look(not native_look)
		KEY_F:
			_set_walking_fog(not walking_fog)
		KEY_1, KEY_2, KEY_3:
			var i: int = event.physical_keycode - KEY_1
			if i < VIEWS.size():
				_apply_view(i)
		KEY_P:
			var path := ProjectSettings.globalize_path("res://shots")
			DirAccess.make_dir_recursive_absolute(path)
			var file := path.path_join("manual_%d.png" % Time.get_ticks_msec())
			get_viewport().get_texture().get_image().save_png(file)
			print("saved ", file)
		KEY_ESCAPE:
			get_tree().quit()


func _process(_delta: float) -> void:
	if _hud and _hud.visible:
		var p := _camera.global_position
		_hud.text = "%s | %s look | %d fps | %s fog | cam %.0f, %.0f, %.0f\n" % [
			world_id, "native" if native_look else "ported", Engine.get_frames_per_second(),
			"walking" if walking_fog else "diorama", p.x, p.y, p.z,
		] + "RMB drag look, WASD move, Q/E down/up, Shift fast | Tab look, F fog, 1-3 views, P screenshot"


# ---------------------------------------------------------------- automated shots + benchmark

func _run_shots(dir: String) -> void:
	DirAccess.make_dir_recursive_absolute(dir)
	_hud.visible = false
	for native in [false, true]:
		_set_look(native)
		for i in VIEWS.size():
			_apply_view(i)
			for f in 40: # let shader compilation and shadow cascades settle
				await get_tree().process_frame
			await RenderingServer.frame_post_draw
			var file := dir.path_join("godot_%s_%s.png" % ["native" if native else "ported", VIEWS[i]["name"]])
			get_viewport().get_texture().get_image().save_png(file)
			print("saved ", file)

	# Frame rate with vsync off, so the number is the renderer's and not the display's.
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	var win := get_window().size
	for native in [false, true]:
		_set_look(native)
		for i in VIEWS.size():
			_apply_view(i)
			for f in 60:
				await get_tree().process_frame
			var frames := 300
			var start := Time.get_ticks_usec()
			for f in frames:
				await get_tree().process_frame
			var ms := (Time.get_ticks_usec() - start) / 1000.0 / frames
			print("bench %s %s @ %dx%d: %.2f ms/frame (%.0f fps)" % [
				"native" if native else "ported", VIEWS[i]["name"], win.x, win.y, ms, 1000.0 / ms])
	get_tree().quit()
