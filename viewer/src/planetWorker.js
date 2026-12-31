// The planet's generation in a Web Worker (terragrok-ul3): at 384 cells a face it takes about two
// seconds, which would freeze the globe page. {id, opts} in, where opts are
// generateTectonicPlanet's; {id, planet} out with the planet's buffers transferred, or {id, error}.
import { generateTectonicPlanet } from './tectonics.js';

self.onmessage = (e) => {
  const { id, opts } = e.data;
  try {
    const planet = generateTectonicPlanet(opts);
    // The faces are views onto a few shared buffers; each buffer is handed over once
    const buffers = new Set();
    for (const f of planet.faces) for (const a of Object.values(f)) if (ArrayBuffer.isView(a)) buffers.add(a.buffer);
    self.postMessage({ id, planet }, [...buffers]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
