/* Modes must match the hard-coded branches in the planet TSL shaders.
   Crystalline facets carry alpha below 1 outside the LOD dither, so their depth writes wait for full fade. */
export const PLANET_SUBTYPES = [
  { name: 'rocky',       mode: 8, atmoBase: 1.02, atmoCoeff: 0.015, deferDepthWrite: false },
  { name: 'barren',      mode: 1, atmoBase: 1.02, atmoCoeff: 0,     deferDepthWrite: false },
  { name: 'gas',         mode: 2, atmoBase: 1.03, atmoCoeff: 0.03,  deferDepthWrite: false },
  { name: 'ocean',       mode: 3, atmoBase: 1.02, atmoCoeff: 0.02,  deferDepthWrite: false },
  { name: 'ice',         mode: 4, atmoBase: 1.02, atmoCoeff: 0,     deferDepthWrite: false },
  { name: 'volcanic',    mode: 5, atmoBase: 1.02, atmoCoeff: 0.015, deferDepthWrite: false },
  { name: 'crystalline', mode: 6, atmoBase: 1.02, atmoCoeff: 0,     deferDepthWrite: true  },
  { name: 'fungal',      mode: 7, atmoBase: 1.02, atmoCoeff: 0.01,  deferDepthWrite: false },
  { name: 'evaporite',   mode: 9, atmoBase: 1.02, atmoCoeff: 0,     deferDepthWrite: false },
];
