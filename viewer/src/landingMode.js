// Which view the landing page (planet.html) opens on: Earth, or the generated planet.
// Earth when the mode has no planet generator, or when the URL asks for it with ?earth.

export function landingView(appMode, search) {
  if (!appMode.has('planets')) return 'earth';
  return new URLSearchParams(search).has('earth') ? 'earth' : 'planet';
}
