# Earth changes

What each release of the Earth changed, newest first; a raised tile generation gets a line here.

## 1.1.0 (2026-12-29)

- `earth.place(object, { lat, lon })` keeps a three.js object standing on the ground at a place on the globe.
- `earth.onFrame(fn)` runs code each frame, before the picture is drawn.
- `earth.ground.at(x, z)` answers the ground questions at a point in one call.
- `earth.distanceMetres(a, b)`, also exported by itself.
- Switches for optional scenery: `trees`, `grass`, `volcanoes`.
- Reads tile generation 1.

## 1.0.0 (2026-12-28)

- The Earth can be started on its own with `createEarth`.
- Reads tile generation 1.
