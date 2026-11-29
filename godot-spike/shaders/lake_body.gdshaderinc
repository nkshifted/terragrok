// Lake surface shader body. Port of the material in buildLakeSystem() (viewer/src/rivers.js).
// The mesh is one flat sheet per lake at lake.level; UV.x carries the original aEdgeFade.

#include "common.gdshaderinc"

// The committed three.js lake shader clips only by depth (terrain above the sheet), and that
// is the default here. Switching this on adds the ocean shader's mask test (mask.g > 0.05),
// but masks.u8 marks fewer cells than lakes.json lists, so it visibly shrinks the lakes.
uniform bool clip_to_lake_mask = false;

varying vec3 v_world;
varying float v_edge_fade;

void vertex() {
	v_edge_fade = UV.x;
	v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	vec2 tex_uv = tile_uv_to_tex_uv(world_to_tile_uv(v_world.xz));
	float bed_y = textureLod(height_tex, tex_uv, 0.0).r;
	float depth = v_world.y - bed_y;

	// Discard pixels where terrain pokes above the flat lake surface
	if (depth <= 0.0) {
		discard;
	}
	if (clip_to_lake_mask && texture(masks_tex, tex_uv).g <= 0.05) {
		discard;
	}

	// Gentle wind-driven ripples
	vec2 p1 = v_world.xz * 0.24 + vec2(TIME * 0.35, TIME * 0.22);
	vec2 p2 = v_world.xz * 0.46 - vec2(TIME * 0.28, -TIME * 0.30);
	float w1 = vnoise(p1);
	float w2 = vnoise(p2);
	vec3 n = normalize(vec3((w1 - 0.5) * 0.16 + (w2 - 0.5) * 0.10, 1.0, (w2 - 0.5) * 0.16 - (w1 - 0.5) * 0.10));

	vec3 shallow_col = vec3(0.14, 0.54, 0.58);
	vec3 deep_col = vec3(0.04, 0.20, 0.36);
	vec3 water_col = mix(shallow_col, deep_col, smoothstep(0.25, 5.5, depth));

	float shore_foam = (1.0 - smoothstep(0.0, 0.65, depth)) * (0.45 + 0.35 * sin(TIME * 2.2 + w1 * 5.0));
	water_col = mix(water_col, vec3(0.90, 0.96, 1.0), shore_foam * 0.55);

	vec3 view_dir = normalize(CAMERA_POSITION_WORLD - v_world);
	float fresnel = pow(1.0 - max(dot(n, view_dir), 0.0), 3.2);
	float rim_fade = smoothstep(0.0, 0.55, v_edge_fade);
	float alpha = clamp(smoothstep(0.0, 0.40, depth) * rim_fade * (0.68 + smoothstep(0.0, 2.5, depth) * 0.28 + fresnel * 0.12), 0.0, 0.95);
	if (alpha < 0.015) {
		discard;
	}

#ifdef NATIVE_LIGHTING
	// Godot supplies the sky reflection, sun glint and fog.
	ALBEDO = srgb_to_linear(water_col);
	NORMAL = normalize((VIEW_MATRIX * vec4(n, 0.0)).xyz);
	ROUGHNESS = 0.06;
	SPECULAR = 0.6;
	ALPHA = alpha;
#else
	vec3 sky_refl = mix(vec3(0.26, 0.54, 0.80), fog_color, 0.55);
	water_col = mix(water_col, sky_refl, clamp(fresnel * 0.68, 0.0, 0.68));

	vec3 half_dir = normalize(normalize(sun_dir) + view_dir);
	float spec = pow(max(dot(n, half_dir), 0.0), 120.0);
	water_col += vec3(1.0, 0.97, 0.88) * spec * 1.4;

	float dist = length(CAMERA_POSITION_WORLD - v_world);
	float fog_factor = 1.0 - exp(-pow(dist * fog_density, 1.5));
	water_col = mix(water_col, fog_color, clamp(fog_factor, 0.0, 0.90));

	ALBEDO = srgb_to_linear(water_col);
	ALPHA = alpha;
#endif
}
