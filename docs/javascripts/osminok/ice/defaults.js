/* No imports: the bake worker loads this, and workers get no import map */
export const ICE_DEFAULTS = {
  seed: 42,
  floorDepth: 28,
  // View the scene was tuned at; the engine sets the camera and the kit's uTextDist (m)
  camDepth: 16,
  textDist: 140,
  // Screen half-width ÷ distance ahead when the host passes none (1600 CSS px wide at the 140 m text plane)
  viewSpread: 0.57,
  spanX: 720,
  spanZ: 360,
  zNear: 20,
  zFar: -340,
  // s for the active tube to reach the seafloor at 1× speed
  tubeReachSeconds: 120,
  // Shares of a cycle where the descent, touchdown, and frost river beats end; the rest is the hold
  tubePhaseEnd: 0.62,
  touchPhaseEnd: 0.66,
  riverPhaseEnd: 0.88,
  // Tuned so the hero brinicle at about 40 m stays crisp while far edges melt into waterFar
  baseHaze: [0.0175, 0.0108, 0.0078],
};
