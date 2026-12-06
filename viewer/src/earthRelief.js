// How far the bake stretched BedMachine-covered land at a latitude (experiments/earth_ice.py
// relief_factor): k = clip(target / (base * cos lat), 1, kMax), factor = 1 + (k - 1) * c, where
// c = clip(2 * cover - 1, 0, 1): land with cover below a half lies beyond BedMachine and is not
// stretched. The explorer's readout divides by it to show true metres. Pure: no three.js, no DOM.

/** @param {number} latDeg @param {number} cover 0..1 @param {{target:number,kMax:number,base:number}} relief */
export function reliefFactor(latDeg, cover, relief) {
  const c = Math.cos((latDeg * Math.PI) / 180);
  const k = Math.min(relief.kMax, Math.max(1, relief.target / (relief.base * c)));
  const eff = Math.min(1, Math.max(0, 2 * cover - 1));
  return 1 + (k - 1) * eff;
}
