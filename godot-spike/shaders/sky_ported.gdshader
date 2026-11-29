shader_type sky;

// Port of createSkyDome() in viewer/src/terrainShader.js: gradient + sun glow + sun disc.
// three.js draws a 5200 m back-faced sphere; Godot has a dedicated sky shader stage instead.

uniform vec3 sun_dir = vec3(0.65, 0.45, 0.45);
uniform vec3 zenith = vec3(0.02, 0.15, 0.55);
uniform vec3 horizon = vec3(0.47, 0.71, 0.91);

vec3 srgb_to_linear(vec3 c) {
	c = max(c, vec3(0.0));
	return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

void sky() {
	vec3 d = normalize(EYEDIR);
	float h = clamp(d.y, 0.0, 1.0);
	vec3 col = mix(horizon, zenith, pow(h, 0.52));

	float sun_dot = max(dot(d, normalize(sun_dir)), 0.0);
	col += vec3(1.0, 0.86, 0.62) * pow(sun_dot, 10.0) * 0.38;
	col += vec3(1.0, 0.98, 0.90) * smoothstep(0.9985, 0.9994, sun_dot) * 1.6;

	COLOR = srgb_to_linear(col);
}
