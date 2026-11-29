// Shared helpers for the terragrok Godot spike.
// Ported from viewer/src/terrainShader.js (three.js GLSL) to Godot's shading language.

uniform sampler2D height_tex : filter_linear, repeat_disable; // R32F, viewer metres
uniform sampler2D masks_tex : filter_linear, repeat_disable; // R=riverWet G=lake B=curvatureAO A=moisture
uniform float world_span = 4800.0;
uniform float grid_size = 1024.0;
// Display-space colours, exactly as the three.js shaders receive them.
uniform vec3 sun_dir = vec3(0.65, 0.45, 0.45);
uniform vec3 fog_color = vec3(0.39, 0.63, 0.82);
uniform float fog_density = 0.00044;

// The three.js shaders write display-referred (sRGB) values straight to the framebuffer.
// Godot's ALBEDO / sky COLOR are scene-linear, so every ported output goes through this.
vec3 srgb_to_linear(vec3 c) {
	c = max(c, vec3(0.0));
	return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

float hash21(vec2 p) {
	p = fract(p * vec2(127.1, 311.7));
	p += dot(p, p + 34.53);
	return fract(p.x * p.y);
}

float vnoise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	float a = hash21(i);
	float b = hash21(i + vec2(1.0, 0.0));
	float c = hash21(i + vec2(0.0, 1.0));
	float d = hash21(i + vec2(1.0, 1.0));
	return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// World XZ -> 0..1 across the tile. Raster row 0 sits at z = -span/2 (three.js gets the same
// result with flipY textures plus a flipped v; Godot images are top-row-first so no flip).
vec2 world_to_tile_uv(vec2 xz) {
	return xz / world_span + 0.5;
}

// Node-registered rasters: sample i sits at uv = i / (N - 1), i.e. at texel centre i.
vec2 tile_uv_to_tex_uv(vec2 uv) {
	return (clamp(uv, 0.0, 1.0) * (grid_size - 1.0) + 0.5) / grid_size;
}

bool tile_uv_inside(vec2 uv) {
	return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
}
