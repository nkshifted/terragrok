// Sea-level water plane. Port of createWaterMaterial() in viewer/src/terrainShader.js.

#include "common.gdshaderinc"

varying vec3 v_world;

void vertex() {
	VERTEX.y += sin(VERTEX.x * 0.045 + TIME * 1.7) * 0.24 + cos(VERTEX.z * 0.055 - TIME * 1.35) * 0.20;
	v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	vec2 uv = world_to_tile_uv(v_world.xz);
	bool in_map = tile_uv_inside(uv);
	vec2 tex_uv = tile_uv_to_tex_uv(uv);
	// Never draw the y=0 sheet under an inland lake whose floor dips below sea level
	if (in_map && texture(masks_tex, tex_uv).g > 0.05) {
		discard;
	}
	float terrain_h = in_map ? textureLod(height_tex, tex_uv, 0.0).r : -30.0;
	float depth_m = max(-terrain_h, 0.0);

	vec2 p1 = v_world.xz * 0.14 + vec2(TIME * 0.45, TIME * 0.28);
	vec2 p2 = v_world.xz * 0.27 - vec2(TIME * 0.32, -TIME * 0.41);
	float w1 = vnoise(p1);
	float w2 = vnoise(p2);
	vec3 n = normalize(vec3((w1 - 0.5) * 0.24 + (w2 - 0.5) * 0.14, 1.0, (w2 - 0.5) * 0.24 - (w1 - 0.5) * 0.14));

	vec3 shallow_col = vec3(0.14, 0.62, 0.66);
	vec3 deep_col = vec3(0.05, 0.20, 0.38);
	vec3 base_col = mix(shallow_col, deep_col, smoothstep(0.0, 16.0, depth_m));

	float shore_mask = 1.0 - smoothstep(0.0, 3.8, depth_m);
	float foam_ripple = sin(depth_m * 3.8 - TIME * 3.2 + w1 * 3.0) * 0.5 + 0.5;
	float foam = smoothstep(0.42, 0.72, shore_mask + foam_ripple * shore_mask * 0.5);
	base_col = mix(base_col, vec3(0.92, 0.97, 1.0), foam * 0.85);

	float alpha = mix(0.65, 0.95, smoothstep(0.0, 4.0, depth_m));

#ifdef NATIVE_LIGHTING
	ALBEDO = srgb_to_linear(base_col);
	NORMAL = normalize((VIEW_MATRIX * vec4(n, 0.0)).xyz);
	ROUGHNESS = mix(0.08, 0.5, foam);
	SPECULAR = 0.6;
	ALPHA = alpha;
#else
	vec3 view_dir = normalize(CAMERA_POSITION_WORLD - v_world);
	float fresnel = pow(1.0 - max(dot(n, view_dir), 0.0), 3.4);
	base_col = mix(base_col, fog_color * 1.05, fresnel * 0.58);

	vec3 half_dir = normalize(normalize(sun_dir) + view_dir);
	float spec = pow(max(dot(n, half_dir), 0.0), 96.0);
	base_col += vec3(1.0, 0.96, 0.86) * spec * 0.95;

	float dist = length(CAMERA_POSITION_WORLD - v_world);
	float fog_factor = 1.0 - exp(-pow(dist * fog_density, 1.5));
	base_col = mix(base_col, fog_color, clamp(fog_factor, 0.0, 0.90));

	ALBEDO = srgb_to_linear(base_col);
	ALPHA = alpha;
#endif
}
