import { uniform, clamp } from 'three/tsl';
import { swatch, WATER, depthAtScreen } from '../core/index.js';
import { ICE_DEFAULTS } from './defaults.js';

export const uIceFloor = uniform(28); // m; createIce sets it and restores it on dispose

/* One fog target for every ice material and the backdrop, so distant ice melts into the water with no seam */
export const iceFogDepth = () => clamp(depthAtScreen(), 0, uIceFloor);

export const ICE_HEX = {
  // Ceiling underside
  ceilingLit: 0xC8F0F2,
  ceilingMid: 0x296C80,
  ceilingShadow: 0x0E273C,
  ceilingFarBand: 0x7AD2E0,
  marineIce: 0x458A90,
  algaeBrown: 0x5E5434,
  algaeGreen: 0x43603A,

  // Polar water
  waterNear: 0x1D6E82,
  waterMid: 0x103F60,
  waterFar: 0x071934,

  // Brinicle rope and frost river
  brinicleBright: 0xF0FCFF,
  briniclePale: 0xBCEAF2,
  brinicleShade: 0x6AA8BC,
  frostRiver: 0xF5FDFF,
  // Frosted ice where a brinicle root grows out of the sheet
  rootFrost: 0xB0DCE4,
  rootShade: 0x5A93A6,

  // Seabed
  basaltDark: 0x131418,
  basaltMid: 0x34333A,
  basaltRust: 0x5E3826,
  silt: 0x646A5A,
  crustGreen: 0x2E8A62,
  crustBlue: 0x2C6EA6,
  crustOchre: 0x9C6A2C,
  brinePool: 0x08151F,
  saltRim: 0xB9CDD2,

  // Storm light and the bottom crawlers
  stormLight: 0x8EA6B8,
  flashLight: 0xD6E2FF,
  critterMint: 0x8CF5E0,
  critterPink: 0xFF9AD0,
  critterViolet: 0xB672E4,
};

export const ICE_PALETTE = Object.fromEntries(
  Object.entries(ICE_HEX).map(([k, hex]) => [k, swatch(hex)]),
);

export { ICE_DEFAULTS };

/* Sets the kit's shared WATER uniforms to the under-ice palette and returns a restore() */
export function applyIceWater(hazeScale = 1) {
  const prev = {
    surface: WATER.surface.value.clone(),
    absorb: WATER.absorb.value.clone(),
    floor: WATER.floor.value.clone(),
    haze: WATER.haze.value.clone(),
  };
  const near = swatch(ICE_HEX.waterNear);
  const far = swatch(ICE_HEX.waterFar);
  const floorBase = far.clone().multiplyScalar(0.68);
  WATER.floor.value.set(floorBase.r, floorBase.g, floorBase.b);
  WATER.surface.value.set(
    Math.max(0, near.r - floorBase.r),
    Math.max(0, near.g - floorBase.g),
    Math.max(0, near.b - floorBase.b),
  );
  // Per-channel rates hit #103F60 near mid-water (14 m) and settle toward #071934 below
  WATER.absorb.value.set(0.056, 0.050, 0.028);
  WATER.haze.value.set(
    ICE_DEFAULTS.baseHaze[0] * hazeScale,
    ICE_DEFAULTS.baseHaze[1] * hazeScale,
    ICE_DEFAULTS.baseHaze[2] * hazeScale,
  );

  return function restore() {
    WATER.surface.value.copy(prev.surface);
    WATER.absorb.value.copy(prev.absorb);
    WATER.floor.value.copy(prev.floor);
    WATER.haze.value.copy(prev.haze);
  };
}
