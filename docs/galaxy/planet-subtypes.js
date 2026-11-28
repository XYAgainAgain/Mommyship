/* Modes must match the hard-coded uPlanetMode branches in the planet TSL shaders; 8 is reserved
   for the shape-field successor to rocky. Modes above 7 are never auto-rolled.
   Crystalline facets carry sub-1 alpha outside the LOD dither, so depth writes wait for full fade. */
export const PLANET_SUBTYPES = [
  { name: 'rocky',       mode: 0, atmoBase: 1.02, atmoCoeff: 0.015, deferDepthWrite: false },
  { name: 'barren',      mode: 1, atmoBase: 1.02, atmoCoeff: 0,     deferDepthWrite: false },
  { name: 'gas',         mode: 2, atmoBase: 1.03, atmoCoeff: 0.03,  deferDepthWrite: false },
  { name: 'ocean',       mode: 3, atmoBase: 1.02, atmoCoeff: 0.02,  deferDepthWrite: false },
  { name: 'ice',         mode: 4, atmoBase: 1.02, atmoCoeff: 0,     deferDepthWrite: false },
  { name: 'volcanic',    mode: 5, atmoBase: 1.02, atmoCoeff: 0.015, deferDepthWrite: false },
  { name: 'crystalline', mode: 6, atmoBase: 1.02, atmoCoeff: 0,     deferDepthWrite: true  },
  { name: 'fungal',      mode: 7, atmoBase: 1.02, atmoCoeff: 0.01,  deferDepthWrite: false },
  { name: 'evaporite',   mode: 9, atmoBase: 1.02, atmoCoeff: 0,     deferDepthWrite: false },
];
