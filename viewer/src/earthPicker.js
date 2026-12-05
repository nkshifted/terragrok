// The "Earth" entry of the globe page: a map of the real planet to click on. Earth is baked,
// not generated (experiments/earth_bake.py), so this does not touch the tectonic globe: it
// opens the explorer on the tile that holds the place picked.
import { EARTH_GRID, EARTH_PLACES, earthTileAt, formatLatLon, lonLatToMerc, mercToLonLat } from './earthGrid.js';

function explorerUrl(tile, lat, lon) {
  return `/index.html?world=${tile.id}&at=${lat.toFixed(4)},${lon.toFixed(4)}`;
}

/** Wires #btn-earth and #earth-overlay (see planet.html). */
export async function setupEarthPicker() {
  const button = document.getElementById('btn-earth');
  const overlay = document.getElementById('earth-overlay');
  const map = document.getElementById('earth-map');
  const marker = document.getElementById('earth-marker');
  const readout = document.getElementById('earth-readout');
  const places = document.getElementById('earth-places');
  if (!button || !overlay) return;

  const manifest = await fetch('/worlds/earth_manifest.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!manifest?.tiles?.length) {
    button.disabled = true;
    button.title = 'Earth has not been baked here yet (experiments/earth_bake.py)';
    return;
  }
  const baked = new Set(manifest.tiles.map(([gi, gj]) => gj * EARTH_GRID + gi));
  const isBaked = (t) => baked.has(t.gj * EARTH_GRID + t.gi);

  const pick = (ev) => {
    const r = map.getBoundingClientRect();
    const u = Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 0.999999);
    const v = Math.min(Math.max((ev.clientY - r.top) / r.height, 0), 0.999999);
    return { u, v, tile: earthTileAt(u, v), ...mercToLonLat(u, v) };
  };

  map.addEventListener('mousemove', (ev) => {
    const p = pick(ev);
    const cell = 100 / EARTH_GRID;
    marker.style.display = 'block';
    marker.style.left = `${p.tile.gi * cell}%`;
    marker.style.top = `${p.tile.gj * cell}%`;
    marker.classList.toggle('sea', !isBaked(p.tile));
    readout.textContent = `${formatLatLon(p.lat, p.lon)} · ${isBaked(p.tile) ? 'click to explore' : 'open sea'}`;
  });
  map.addEventListener('mouseleave', () => {
    marker.style.display = 'none';
    readout.textContent = 'Click anywhere on land to explore it.';
  });
  map.addEventListener('click', (ev) => {
    const p = pick(ev);
    if (isBaked(p.tile)) window.location.href = explorerUrl(p.tile, p.lat, p.lon);
  });

  for (const [name, lat, lon] of EARTH_PLACES) {
    const { u, v } = lonLatToMerc(lon, lat);
    const tile = earthTileAt(u, v);
    if (!isBaked(tile)) continue;
    const a = document.createElement('a');
    a.className = 'earth-place';
    a.textContent = name;
    a.href = explorerUrl(tile, lat, lon);
    places.appendChild(a);
  }

  const close = () => {
    overlay.classList.remove('open');
    // Closed on purpose: a reload should show the generated planet, not the map again
    const url = new URL(window.location.href);
    if (url.searchParams.has('earth')) {
      url.searchParams.delete('earth');
      window.history.replaceState(null, '', `${url.pathname}?${url.searchParams.toString()}`);
    }
  };
  button.addEventListener('click', () => overlay.classList.add('open'));

  // Coming back from exploring Earth (?earth=lat,lon): show the map again, not the generated
  // planet behind it, with a pin where the explorer was
  const back = new URLSearchParams(window.location.search).get('earth');
  if (back != null) {
    overlay.classList.add('open');
    const [lat, lon] = back.split(',').map(Number);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const { u, v } = lonLatToMerc(lon, lat);
      const pin = document.getElementById('earth-pin');
      pin.style.left = `${u * 100}%`;
      pin.style.top = `${v * 100}%`;
      pin.style.display = 'block';
      readout.textContent = `You were at ${formatLatLon(lat, lon)}. Click anywhere on land to explore it.`;
    }
  }
  document.getElementById('earth-close').addEventListener('click', close);
  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay) close();
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') close();
  });
}
