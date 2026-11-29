// Terrain shader body. Port of createTerrainMaterial() in viewer/src/terrainShader.js,
// style mode 0 ("High-Detail World") only.
//
// Included by two wrappers:
//   terrain_ported.gdshader  - unshaded; the original hand-written lighting, shadows and fog.
//   terrain_native.gdshader  - defines NATIVE_LIGHTING; same albedo/normal, Godot does the rest.

#include "common.gdshaderinc"

uniform sampler2D climate_tex : filter_linear, repeat_disable; // R=temperature G=precipitation
uniform bool has_climate = true;
uniform vec2 temp_range = vec2(-12.0, 28.0);
uniform vec2 precip_range = vec2(0.0, 1200.0);
uniform float max_elev = 520.0;
uniform vec3 mist_color = vec3(0.82, 0.89, 0.94);

varying vec3 v_world;
varying vec3 v_normal_w;
varying float v_elev;

void vertex() {
	// The grid mesh has one vertex per heightfield sample, so fetch the exact texel.
	ivec2 hi = ivec2(int(grid_size) - 1);
	ivec2 t = clamp(ivec2(round(world_to_tile_uv(VERTEX.xz) * (grid_size - 1.0))), ivec2(0), hi);
	float h = texelFetch(height_tex, t, 0).r;
	float h_l = texelFetch(height_tex, clamp(t - ivec2(1, 0), ivec2(0), hi), 0).r;
	float h_r = texelFetch(height_tex, clamp(t + ivec2(1, 0), ivec2(0), hi), 0).r;
	float h_d = texelFetch(height_tex, clamp(t - ivec2(0, 1), ivec2(0), hi), 0).r;
	float h_u = texelFetch(height_tex, clamp(t + ivec2(0, 1), ivec2(0), hi), 0).r;
	float eps = world_span / (grid_size - 1.0);

	VERTEX.y = h;
	v_elev = h;
	v_normal_w = normalize(vec3(h_l - h_r, 2.0 * eps, h_d - h_u));
	NORMAL = v_normal_w;
	v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

float fbm3(vec2 p) {
	float v = 0.0;
	float a = 0.5;
	mat2 rot = mat2(vec2(0.8, 0.6), vec2(-0.6, 0.8));
	for (int i = 0; i < 3; i++) {
		v += a * vnoise(p);
		p = rot * p * 2.04;
		a *= 0.5;
	}
	return v;
}

// Ridged craggy rock height for triplanar cliff detail
float rock_pattern(vec2 p) {
	float strata = sin(p.y * 2.6 + fbm3(p * 0.6) * 3.8) * 0.5 + 0.5;
	float n1 = 1.0 - abs(vnoise(p * 1.4) * 2.0 - 1.0);
	float n2 = 1.0 - abs(vnoise(p * 3.7 + vec2(4.2, 1.7)) * 2.0 - 1.0);
	float cracks = pow(n1, 1.8) * 0.55 + pow(n2, 2.2) * 0.30;
	return mix(cracks, strata, 0.38);
}

// Triplanar scalar rock height + finite-difference normal perturbation
vec3 perturb_triplanar_normal(vec3 wp, vec3 base_n, float rock_amt, float ground_amt) {
	vec3 w = pow(abs(base_n), vec3(4.0));
	w /= max(w.x + w.y + w.z, 0.0001);

	float scale = 0.14;
	float eps = 0.35;

	float h0 = rock_pattern(wp.zy * scale) * w.x
			+ rock_pattern(wp.xz * scale) * w.y
			+ rock_pattern(wp.xy * scale) * w.z;
	float hx = rock_pattern(wp.zy * scale) * w.x
			+ rock_pattern((wp.xz + vec2(eps, 0.0)) * scale) * w.y
			+ rock_pattern((wp.xy + vec2(eps, 0.0)) * scale) * w.z;
	float hy = rock_pattern((wp.zy + vec2(0.0, eps)) * scale) * w.x
			+ rock_pattern(wp.xz * scale) * w.y
			+ rock_pattern((wp.xy + vec2(0.0, eps)) * scale) * w.z;
	float hz = rock_pattern((wp.zy + vec2(eps, 0.0)) * scale) * w.x
			+ rock_pattern((wp.xz + vec2(0.0, eps)) * scale) * w.y
			+ rock_pattern(wp.xy * scale) * w.z;
	vec3 rock_grad = vec3(hx - h0, hy - h0, hz - h0) / eps;

	float g_scale = 0.42;
	float g0 = fbm3(wp.xz * g_scale);
	float gx = fbm3((wp.xz + vec2(0.4, 0.0)) * g_scale);
	float gz = fbm3((wp.xz + vec2(0.0, 0.4)) * g_scale);
	vec3 ground_grad = vec3(gx - g0, 0.0, gz - g0) * 1.1;

	vec3 grad = rock_grad * (1.85 * rock_amt) + ground_grad * (0.65 * ground_amt);
	grad -= base_n * dot(grad, base_n);
	return normalize(base_n - grad);
}

float sample_height_at_world(vec2 xz) {
	vec2 uv = world_to_tile_uv(xz);
	if (!tile_uv_inside(uv)) {
		return -50.0;
	}
	return textureLod(height_tex, tile_uv_to_tex_uv(uv), 0.0).r;
}

// Full-resolution heightfield normal so distant peaks stay sharp
vec3 compute_height_tex_normal(vec2 xz) {
	float eps = world_span / max(grid_size - 1.0, 1.0);
	float half_span = world_span * 0.5;
	float h_l = sample_height_at_world(clamp(xz - vec2(eps, 0.0), -half_span, half_span));
	float h_r = sample_height_at_world(clamp(xz + vec2(eps, 0.0), -half_span, half_span));
	float h_d = sample_height_at_world(clamp(xz - vec2(0.0, eps), -half_span, half_span));
	float h_u = sample_height_at_world(clamp(xz + vec2(0.0, eps), -half_span, half_span));
	return normalize(vec3(h_l - h_r, 2.0 * eps, h_d - h_u));
}

#ifndef NATIVE_LIGHTING
// Mountain self-shadowing via heightfield raymarch toward the sun
float compute_mountain_shadow(vec3 wp, vec3 sd) {
	if (sd.y <= 0.05) {
		return 0.25;
	}
	float shadow = 1.0;
	float t = 10.0;
	for (int i = 0; i < 14; i++) {
		vec3 sp = wp + sd * t;
		float h = sample_height_at_world(sp.xz);
		float diff = h - sp.y;
		if (diff > 0.0) {
			float penumbra = clamp(1.0 - (diff / (t * 0.065 + 2.5)), 0.12, 1.0);
			shadow = min(shadow, penumbra);
			if (shadow < 0.14) {
				break;
			}
		}
		t *= 1.38;
		if (t > 900.0) {
			break;
		}
	}
	return shadow;
}
#endif

void fragment() {
	vec2 tex_uv = tile_uv_to_tex_uv(world_to_tile_uv(v_world.xz));
	vec4 m = texture(masks_tex, tex_uv);
	float river_wet = m.r;
	float lake = m.g;
	float curv_ao = m.b; // 0 = deep gully, 0.5 = flat, 1 = sharp ridge
	float moisture = m.a;

	vec3 n_tex = compute_height_tex_normal(v_world.xz);
	vec3 base_n = normalize(mix(normalize(v_normal_w), n_tex, 0.88));

	float base_slope = 1.0 - clamp(base_n.y, 0.0, 1.0);
	float elev = v_elev;
	float h_norm = clamp(elev / max(max_elev, 1.0), 0.0, 1.0);

	float rock_mask = smoothstep(0.08, 0.22, base_slope) * smoothstep(1.2, 6.5, elev);
	float ground_mask = (1.0 - rock_mask) * smoothstep(2.0, 7.0, elev);
	vec3 n = perturb_triplanar_normal(v_world, base_n, rock_mask, ground_mask);

	float macro_noise = fbm3(v_world.xz * 0.008);
	float mid_noise = fbm3(v_world.xz * 0.045);
	float fine_noise = vnoise(v_world.xz * 0.35);

	// --- Albedo palette (climate-driven when the climate raster is present) ---
	vec3 seabed = vec3(0.08, 0.19, 0.28);
	vec3 wet_sand = vec3(0.55, 0.49, 0.36);
	vec3 dry_sand = vec3(0.82, 0.75, 0.56);
	vec3 arid_steppe = vec3(0.71, 0.62, 0.38);
	vec3 warm_scrub = vec3(0.56, 0.55, 0.30);
	vec3 meadow = vec3(0.30, 0.51, 0.22);
	vec3 lush_moss = vec3(0.16, 0.37, 0.18);
	vec3 boreal_pine = vec3(0.19, 0.31, 0.19);
	vec3 alpine_tund = vec3(0.42, 0.44, 0.32);

	vec3 rock_dark = vec3(0.24, 0.24, 0.27);
	vec3 rock_warm = vec3(0.52, 0.43, 0.33);
	vec3 rock_slate = vec3(0.37, 0.41, 0.46);
	vec3 snow_col = vec3(0.95, 0.97, 1.00);

	float temp_c = 14.0 - h_norm * 18.0;
	float precip_norm = moisture;
	if (has_climate) {
		vec4 cl = texture(climate_tex, tex_uv);
		temp_c = mix(temp_range.x, temp_range.y, cl.r);
		float precip_mm = mix(precip_range.x, precip_range.y, cl.g);
		precip_norm = clamp(precip_mm / 650.0, 0.0, 1.0);
	}

	float eff_moist = clamp(mix(moisture, precip_norm, has_climate ? 0.55 : 0.0) + river_wet * 0.45, 0.0, 1.0);
	vec3 warm_ground = mix(arid_steppe, warm_scrub, smoothstep(0.18, 0.48, eff_moist));
	vec3 lush_ground = mix(meadow, lush_moss, smoothstep(0.52, 0.88, eff_moist));
	vec3 desert_sand = vec3(0.87, 0.72, 0.46);
	vec3 desert_dune = vec3(0.79, 0.59, 0.34);
	vec3 red_mesa = vec3(0.64, 0.33, 0.21);
	vec3 tundra_moss = vec3(0.46, 0.43, 0.29);
	vec3 glacier_ice = vec3(0.73, 0.88, 0.96);

	float desert_mask = 0.0;
	float glacier_mask = 0.0;
	vec3 grass_col = mix(warm_ground, lush_ground, smoothstep(0.30, 0.65, eff_moist));
	if (has_climate) {
		desert_mask = smoothstep(12.0, 20.0, temp_c) * (1.0 - smoothstep(0.16, 0.46, precip_norm));
		float dune_ripple = 0.5 + 0.5 * sin(v_world.x * 0.16 + v_world.z * 0.09 + macro_noise * 4.5);
		vec3 dune_col = mix(desert_dune, desert_sand, dune_ripple * 0.55 + mid_noise * 0.45);
		float warm_dry = smoothstep(9.0, 17.0, temp_c) * (1.0 - smoothstep(0.22, 0.54, precip_norm));
		grass_col = mix(grass_col, arid_steppe * 1.04, warm_dry * 0.78);
		grass_col = mix(grass_col, dune_col, desert_mask * 0.95);
		float cool_boreal = (1.0 - smoothstep(2.0, 9.5, temp_c)) * smoothstep(0.25, 0.65, eff_moist);
		grass_col = mix(grass_col, boreal_pine, cool_boreal * 0.62);
		float cold_tundra = 1.0 - smoothstep(-1.5, 4.2, temp_c);
		grass_col = mix(grass_col, mix(tundra_moss, alpine_tund, mid_noise), cold_tundra * 0.85);
		glacier_mask = 1.0 - smoothstep(-5.5, -1.8, temp_c);
		grass_col = mix(grass_col, mix(snow_col * 0.94, glacier_ice, mid_noise * 0.35), glacier_mask * 0.96);
	} else {
		grass_col = mix(grass_col, alpine_tund, smoothstep(0.42, 0.72, h_norm));
	}
	grass_col = mix(grass_col * 0.84, grass_col * 1.13, macro_noise * 0.55 + mid_noise * 0.30 + fine_noise * 0.15);

	// Beach transition
	vec3 sand_col = mix(wet_sand, dry_sand, smoothstep(0.3, 2.8, elev));
	sand_col = mix(sand_col, glacier_ice * 0.95, glacier_mask * 0.85);
	vec3 albedo = mix(seabed, sand_col, smoothstep(-5.0, 0.8, elev));
	albedo = mix(albedo, grass_col, smoothstep(2.0, 7.5, elev));

	// Stratified rock on slopes & high peaks
	float strata_band = rock_pattern(vec2(v_world.x * 0.08 + v_world.z * 0.08, v_world.y * 0.14));
	float cold_rock_t = has_climate ? (1.0 - smoothstep(0.0, 14.0, temp_c)) : smoothstep(0.30, 0.78, h_norm);
	vec3 rock_col = mix(rock_warm, rock_slate, cold_rock_t);
	rock_col = mix(rock_col, red_mesa, desert_mask * 0.78);
	rock_col = mix(rock_dark, rock_col * 1.16, strata_band);
	rock_col *= (0.72 + 0.42 * curv_ao);
	vec3 glacial_slope = mix(glacier_ice, rock_col, smoothstep(0.28, 0.52, base_slope));
	rock_col = mix(rock_col, glacial_slope, glacier_mask * 0.82);
	float scree_mask = clamp(rock_mask * (1.0 - desert_mask * 0.45) + smoothstep(0.58, 0.82, h_norm) * 0.65 * (1.0 - desert_mask * 0.6), 0.0, 1.0);
	albedo = mix(albedo, rock_col, scree_mask);

	// Snow & polar ice
	float snow_mask = 0.0;
	if (has_climate) {
		float freeze_t = 1.6 + (macro_noise - 0.5) * 2.2 + precip_norm * 1.4;
		float alpine_snow = (1.0 - smoothstep(freeze_t - 2.6, freeze_t, temp_c)) * smoothstep(14.0, 55.0, elev);
		float polar_snow = glacier_mask * smoothstep(0.4, 3.5, elev);
		snow_mask = max(alpine_snow, polar_snow);
		snow_mask *= (1.0 - smoothstep(0.22, 0.44, base_slope));
	} else {
		float snow_line = 0.62 + (macro_noise - 0.5) * 0.10 + (1.0 - moisture) * 0.06;
		snow_mask = smoothstep(snow_line, snow_line + 0.13, h_norm) * (1.0 - smoothstep(0.18, 0.36, base_slope));
	}
	albedo = mix(albedo, snow_col, snow_mask);

	// Wet riverbanks & lakebeds
	float wet_spec = 0.0;
	if (river_wet > 0.05 && elev > -1.0) {
		vec3 wet_pebbles = mix(vec3(0.24, 0.23, 0.20), vec3(0.38, 0.35, 0.30), fine_noise);
		float bank_mask = smoothstep(0.06, 0.45, river_wet);
		albedo = mix(albedo, wet_pebbles, bank_mask * 0.82);
		wet_spec = bank_mask * 0.45;
	}
	if (lake > 0.35 && elev > 0.0) {
		vec3 lake_bed = mix(vec3(0.22, 0.24, 0.21), vec3(0.12, 0.16, 0.18), fine_noise);
		albedo = mix(albedo, lake_bed, smoothstep(0.35, 0.7, lake) * 0.85);
		wet_spec = max(wet_spec, 0.35);
	}

	// Cavity AO (darkens gullies, brightens ridges)
	float ao = mix(0.66, 1.12, curv_ao);

#ifdef NATIVE_LIGHTING
	// Hand the surface to Godot: sun, shadow maps, sky ambient, fog and tonemapping are the engine's.
	ALBEDO = srgb_to_linear(albedo);
	NORMAL = normalize((VIEW_MATRIX * vec4(n, 0.0)).xyz);
	ROUGHNESS = clamp(mix(0.92, 0.40, wet_spec * 2.0) - snow_mask * 0.25, 0.1, 1.0);
	SPECULAR = 0.3;
	AO = clamp(ao, 0.0, 1.0);
	AO_LIGHT_AFFECT = 0.35;
#else
	// --- Original hand-written lighting ---
	vec3 sd = normalize(sun_dir);
	float n_dot_l = max(dot(n, sd), 0.0);
	vec3 sun_color = mix(vec3(1.0, 0.72, 0.46), vec3(1.0, 0.96, 0.89), smoothstep(0.10, 0.52, sd.y));
	vec3 sky_ambient = mix(vec3(0.28, 0.36, 0.52), vec3(0.42, 0.58, 0.80), smoothstep(0.10, 0.52, sd.y));
	vec3 bounce_light = vec3(0.26, 0.24, 0.18) * (0.5 - 0.5 * n.y);

	float mtn_shadow = compute_mountain_shadow(v_world, sd);
	float cloud_val = fbm3(v_world.xz * 0.0018 + vec2(TIME * 0.008, TIME * 0.004));
	float cloud_shadow = mix(0.74, 1.0, smoothstep(0.38, 0.62, cloud_val));

	float direct_shadow = mtn_shadow * cloud_shadow;
	vec3 direct = sun_color * n_dot_l * direct_shadow * 1.38;
	vec3 ambient = (sky_ambient * (0.42 + 0.58 * max(n.y, 0.0)) + bounce_light) * ao * 0.68;

	vec3 view_dir = normalize(CAMERA_POSITION_WORLD - v_world);
	vec3 half_dir = normalize(sd + view_dir);
	float spec_pow = mix(24.0, 64.0, wet_spec);
	float spec_amt = (wet_spec * 0.65 + snow_mask * 0.22 + rock_mask * 0.08);
	vec3 spec = sun_color * pow(max(dot(n, half_dir), 0.0), spec_pow) * spec_amt * direct_shadow;

	vec3 color = albedo * (ambient + direct) + spec;

	// Height-based valley mist + aerial perspective
	float dist = length(CAMERA_POSITION_WORLD - v_world);
	float height_factor = exp(-max(v_world.y, 0.0) * 0.014);
	float valley_mist = (1.0 - exp(-dist * 0.00065)) * height_factor * 0.48;
	color = mix(color, mist_color, clamp(valley_mist, 0.0, 0.55));
	float aerial = 1.0 - exp(-pow(dist * fog_density, 1.5));
	color = mix(color, fog_color, clamp(aerial, 0.0, 0.90));

	ALBEDO = srgb_to_linear(color);
#endif
}
