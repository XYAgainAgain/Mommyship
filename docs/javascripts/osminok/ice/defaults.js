/* No imports: bake-worker.js loads this */
export const ICE_DEFAULTS = {
  seed: 42,
  floorDepth: 28,
  // m; the view the scene is tuned at
  camDepth: 16,
  textDist: 140,
  // Screen half-width ÷ distance ahead: 1600 CSS px at the 140 m text plane
  viewSpread: 0.57,
  spanX: 720,
  spanZ: 360,
  zNear: 20,
  zFar: -340,
  // At growthSpeed 1
  tubeReachSeconds: 120,
  // Shares of a growth cycle; the rest is the hold
  tubePhaseEnd: 0.62,
  touchPhaseEnd: 0.66,
  riverPhaseEnd: 0.88,
  // 1/m per channel; keeps the hero brinicle at about 40 m crisp
  baseHaze: [0.0175, 0.0108, 0.0078],
};
